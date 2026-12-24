import { HuddleSummary, type HuddleSummary as HuddleSummaryT, type HuddleToolEvent, type HuddleTurnRequest, type HuddleTurnResult } from '@x/shared/dist/huddle.js';
import { generateText, isStepCount, streamText } from 'ai';
import { askForNumber, scoresFromNumber, type Decision } from '@x/spaces-client/dist/huddle-live-decide.js';
import { decideOnLiveCall } from '../voice/live.js';
import { isSignedIn } from '../account/account.js';
import { createLanguageModel } from '../models/models.js';
import { getDefaultModelAndProvider, resolveProviderConfig, type ModelSelection } from '../models/defaults.js';
import { listGatewayModels } from '../models/gateway.js';
import { directCallReasoningOptions } from '../models/reasoning.js';
import { generateObjectSafe } from '../models/structured.js';
import { captureLlmUsage } from '../analytics/usage.js';
import { EXTRACTOR_SYSTEM, MAX_STEPS, TalkerStream, extractorPrompt, recapOf, pickExtractor, pickFlash, pickFlashLite, talkerTurn } from '@x/spaces-client/dist/huddle-talker.js';
import { huddleTools } from './huddle-tools.js';
import { getClient } from './orgs.js';
import { withUseCase } from '../analytics/use_case.js';

// What the talker and the extractor are told, shared with the browser (2026-12-01).
export { TalkerStream, pickExtractor, pickFlash, pickSonnet, spoken } from '@x/spaces-client/dist/huddle-talker.js';

// Huddles phase 1 (2026-11-24, docs/huddles.md): the extractor. One call
// reads a call's transcript and returns its recap (the recap alone since
// 2026-12-19; it used to return tasks to approve). GPT 5.6 Terra through Rowboat's gateway since 2026-11-25: the
// gateway sent Sonnet 5's structured-output calls to a broken Azure key
// (error 1016), so the user moved it. Without Terra, the newest Sonnet the
// gateway serves; without a Rowboat sign-in, the assistant model. It picks
// its model here rather than through a task-model slot (getCategoryModel),
// because a slot inherits the assistant model and wouldn't guarantee this one.

// The gateway's ids are read once per process run: a huddle asks for a
// model on every turn, and the list changes far less often than that.
let gatewayIds: Promise<string[]> | null = null;
async function gatewayModelIds(): Promise<string[]> {
    gatewayIds ??= listGatewayModels()
        .then(({ providers }) => providers.flatMap((p) => p.models.map((m) => m.id)))
        .catch((err) => { gatewayIds = null; throw err; });
    return gatewayIds;
}

/** The gateway model `pick` chooses when signed in to Rowboat, else the assistant model. */
async function gatewayModel(pick: (ids: readonly string[]) => string | null): Promise<ModelSelection> {
    if (await isSignedIn()) {
        try {
            const id = pick(await gatewayModelIds());
            if (id) return { provider: 'rowboat', model: id };
        } catch {
            // The listing failed: fall through to the assistant model.
        }
    }
    return getDefaultModelAndProvider();
}

const huddleModel = () => gatewayModel(pickExtractor);

export async function extractHuddle(input: { agentName: string; transcript: string }): Promise<HuddleSummaryT> {
    const asked = extractorPrompt(input);
    if (!asked) throw new Error('There is nothing to read.');

    const { model: modelId, provider: providerName, effort } = await huddleModel();
    const providerConfig = await resolveProviderConfig(providerName);
    const model = createLanguageModel(providerConfig, modelId);
    const reasoning = await directCallReasoningOptions(providerConfig.flavor, modelId, effort ?? 'low');

    const result = await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_extract' }, () =>
        generateObjectSafe({ model, system: EXTRACTOR_SYSTEM, prompt: asked.prompt, schema: HuddleSummary, retry: true, generateOptions: reasoning }),
    );
    captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_extract', model: modelId, provider: providerName, usage: result.usage });
    return recapOf(result.object);
}

const talkerModel = () => gatewayModel(pickFlash);
const deciderModel = () => gatewayModel((ids) => pickFlashLite(ids) ?? pickFlash(ids));

/**
 * Gets the talker's model ready before the first turn needs it (2026-12-02,
 * GPT-Live phase 2): the gateway's model list is fetched once per run, and the
 * first handover otherwise waits for it. Errors are the first turn's to report.
 */
export async function warmHuddle(): Promise<void> {
    await talkerModel().catch(() => {});
}

// Later than this, the agent with the floor is already answering.
const DECIDE_MS = 1_500;

/**
 * Who should speak next in a group on GPT-Live, as each question's likelihood (2026-12-23): from the
 * gateway's decision model, else from Flash-Lite where the gateway has none yet. Null when
 * neither can say in time, and the floor then stays where it is.
 */
export async function decideSpeaker(input: Decision & { sessionId: string }): Promise<{ scores: Array<number | null> | null; via: 'decisions' | 'flash' }> {
    const decision: Decision = { input: input.input, questions: input.questions };
    const scores = await decideOnLiveCall(input.sessionId, decision);
    if (scores !== undefined) return { scores, via: 'decisions' };
    try {
        const { model: modelId, provider: providerName } = await deciderModel();
        const providerConfig = await resolveProviderConfig(providerName);
        const { system, prompt } = askForNumber(decision);
        const result = await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_decide' }, async () => generateText({
            model: createLanguageModel(providerConfig, modelId),
            instructions: system,
            prompt,
            maxRetries: 0,
            abortSignal: AbortSignal.timeout(DECIDE_MS),
            // Least thinking there is, below the 'low' our own scale stops at: it is one number.
            ...(providerConfig.flavor === 'rowboat'
                ? { providerOptions: { openrouter: { reasoning: { effort: 'minimal' } } } }
                : await directCallReasoningOptions(providerConfig.flavor, modelId, 'low')),
        }));
        captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_decide', model: modelId, provider: providerName, usage: result.usage });
        return { scores: scoresFromNumber(result.text, decision.questions.length), via: 'flash' };
    } catch (err) {
        // The kind of failure only: a provider's message can quote what was said.
        console.warn('[huddle] whose turn: no answer', err instanceof Error ? err.name : 'unknown');
        return { scores: null, via: 'flash' };
    }
}

/** The org's client, or none: a huddle talks on without lookups. */
function clientOf(orgId: string): ReturnType<typeof getClient> | undefined {
    try {
        return getClient(orgId);
    } catch {
        return undefined;
    }
}

/**
 * One turn. The reply is streamed (2026-11-30) and handed over a sentence at
 * a time, so the first is spoken while the rest are still being written. It
 * can use its tools on the way (huddle-tools.ts); each is reported as it
 * happens, and all of them with the result. A stopped turn (the person
 * talked over it) resolves with what it got out and what it did.
 */
export async function huddleTurn(
    input: HuddleTurnRequest,
    opts: { onSentence?: (text: string) => void; onEvent?: (event: HuddleToolEvent) => void; signal?: AbortSignal } = {},
): Promise<HuddleTurnResult> {
    const turn = talkerTurn(input);
    if (!turn) return { reply: '' };
    const { model: modelId, provider: providerName, effort } = await talkerModel();
    const providerConfig = await resolveProviderConfig(providerName);
    const model = createLanguageModel(providerConfig, modelId);
    const reasoning = await directCallReasoningOptions(providerConfig.flavor, modelId, effort ?? 'low');
    const talk = new TalkerStream();
    const said: string[] = [];
    const say = (sentences: string[]) => {
        for (const s of sentences) {
            said.push(s);
            opts.onSentence?.(s);
        }
    };
    const events: HuddleToolEvent[] = [];
    const tools = huddleTools({
        input,
        lines: turn.lines,
        ...(input.where ? { client: clientOf(input.where.orgId) } : {}),
        emit: (event) => {
            // A turn that was taken back does nothing more.
            if (opts.signal?.aborted) return;
            const full = { ...event, id: `${input.turnId ?? 'turn'}:${events.length}` } as HuddleToolEvent;
            events.push(full);
            opts.onEvent?.(full);
        },
    });
    await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_talker' }, async () => {
        const result = streamText({
            model,
            instructions: turn.system,
            messages: turn.messages,
            tools,
            stopWhen: isStepCount(MAX_STEPS),
            maxOutputTokens: turn.maxTokens,
            ...(opts.signal ? { abortSignal: opts.signal } : {}),
            ...reasoning,
            // Errors are read off the stream below; the default prints them.
            onError: () => {},
        });
        for await (const part of result.stream) {
            if (part.type === 'text-delta') say(talk.push(part.text));
            // "Sure, let me look" is said before the lookup, not after it.
            else if (part.type === 'tool-call' || part.type === 'finish-step') say(talk.flush());
            // streamText reports a failed call on the stream rather than throwing it.
            else if (part.type === 'error') {
                if (opts.signal?.aborted) return;
                throw part.error instanceof Error ? part.error : new Error(String(part.error));
            }
            else if (part.type === 'abort') return;
        }
        captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_talker', model: modelId, provider: providerName, usage: await result.usage });
    });
    if (!opts.signal?.aborted) say(talk.flush());
    return { reply: said.join(' '), ...(events.length > 0 ? { events } : {}) };
}
