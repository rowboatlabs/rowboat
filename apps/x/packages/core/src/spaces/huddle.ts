import { HuddleExtract, type HuddleExtract as HuddleExtractT, type HuddleTurnRequest, type HuddleTurnResult } from '@x/shared/dist/huddle.js';
import { generateText } from 'ai';
import { isSignedIn } from '../account/account.js';
import { createLanguageModel } from '../models/models.js';
import { getDefaultModelAndProvider, resolveProviderConfig, type ModelSelection } from '../models/defaults.js';
import { listGatewayModels } from '../models/gateway.js';
import { directCallReasoningOptions } from '../models/reasoning.js';
import { generateObjectSafe } from '../models/structured.js';
import { captureLlmUsage } from '../analytics/usage.js';
import { withUseCase } from '../analytics/use_case.js';

// Huddles phase 1 (2026-11-24, docs/huddles.md): the extractor. One call
// reads a standup transcript and returns the summary and the tasks the person
// then reviews. GPT 5.6 Terra through Rowboat's gateway since 2026-11-25: the
// gateway sent Sonnet 5's structured-output calls to a broken Azure key
// (error 1016), so the user moved it. Without Terra, the newest Sonnet the
// gateway serves; without a Rowboat sign-in, the assistant model. It picks
// its model here rather than through a task-model slot (getCategoryModel),
// because a slot inherits the assistant model and wouldn't guarantee this one.

const EXTRACTOR_MODEL = 'gpt-5.6-terra';
const PREFERRED_MODEL = 'anthropic/claude-sonnet-5.5';
const PREFERRED_TALKER = 'google/gemini-3.8-flash';
const MAX_TRANSCRIPT_CHARS = 120_000;

const SYSTEM_PROMPT = `You read the transcript of a standup between a person and their coding agent, and you write what came out of it.

Return:
- summary.done: what was finished since last time
- summary.broken: what is still broken or blocked
- summary.asked: what the person asked for outright
- tasks: the work the agent should do next

Each task:
- kind: "pr" for a change to the code, "issue" for something to file and track rather than fix now
- title: short and specific, like a PR or issue title
- detail: one or two sentences on what to do
- quote: the words in the transcript it came from, copied exactly, kept short
- asked: true only when the person asked for it outright

Rules:
- Only what was actually said. Never invent work, files or facts
- Many standups have no new work. If nobody named a clear piece of work to do, return an empty tasks list; never stretch a passing remark, idea or small talk into a task
- One task per piece of work; merge duplicates
- Leave out what is already done
- Each summary line is one short sentence
- Write in the transcript's language`;

/** GPT 5.6 Terra if the gateway serves it, else its newest Sonnet, else null. */
export function pickExtractor(ids: readonly string[]): string | null {
    return ids.includes(EXTRACTOR_MODEL) ? EXTRACTOR_MODEL : pickSonnet(ids);
}

/** Sonnet 5.5 if the gateway serves it, else its newest Sonnet, else null. */
export function pickSonnet(ids: readonly string[]): string | null {
    if (ids.includes(PREFERRED_MODEL)) return PREFERRED_MODEL;
    let best: { id: string; major: number; minor: number } | null = null;
    for (const id of ids) {
        const m = /^anthropic\/claude-sonnet-(\d+)(?:[.-](\d+))?$/.exec(id);
        if (!m) continue;
        const major = Number(m[1]);
        const minor = Number(m[2] ?? 0);
        if (!best || major > best.major || (major === best.major && minor > best.minor)) best = { id, major, minor };
    }
    return best?.id ?? null;
}

/** Gemini 3.8 Flash if the gateway serves it, else its newest Gemini Flash (not Lite, not image), else null. */
export function pickFlash(ids: readonly string[]): string | null {
    if (ids.includes(PREFERRED_TALKER)) return PREFERRED_TALKER;
    let best: { id: string; version: number } | null = null;
    for (const id of ids) {
        const m = /^google\/gemini-(\d+(?:\.\d+)?)-flash$/.exec(id);
        if (!m) continue;
        const version = Number(m[1]);
        if (!best || version > best.version) best = { id, version };
    }
    return best?.id ?? null;
}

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

export async function extractHuddle(input: { agentName: string; transcript: string }): Promise<HuddleExtractT> {
    const transcript = input.transcript.trim().slice(0, MAX_TRANSCRIPT_CHARS);
    if (!transcript) throw new Error('Paste the standup first.');

    const { model: modelId, provider: providerName, effort } = await huddleModel();
    const providerConfig = await resolveProviderConfig(providerName);
    const model = createLanguageModel(providerConfig, modelId);
    const reasoning = await directCallReasoningOptions(providerConfig.flavor, modelId, effort ?? 'low');
    const prompt = `The agent is ${input.agentName.trim() || 'the agent'}.\n\nTranscript:\n${transcript}`;

    const result = await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_extract' }, () =>
        generateObjectSafe({ model, system: SYSTEM_PROMPT, prompt, schema: HuddleExtract, retry: true, generateOptions: reasoning }),
    );
    captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_extract', model: modelId, provider: providerName, usage: result.usage });
    return tidy(result.object);
}

function tidy(out: HuddleExtractT): HuddleExtractT {
    const lines = (xs: string[]) => xs.map((x) => x.trim()).filter(Boolean);
    return {
        summary: { done: lines(out.summary.done), broken: lines(out.summary.broken), asked: lines(out.summary.asked) },
        tasks: out.tasks
            .map((t) => ({ ...t, title: t.title.trim(), detail: t.detail.trim(), quote: t.quote.trim() }))
            .filter((t) => t.title),
    };
}

// Huddles phase 2 (2026-11-24): the talker. A fast model speaks as the agent
// in a live call; it is not the coding agent, which is far too slow to talk
// with. It sees the briefing and the whole transcript every turn, and mostly
// listens: SILENT means it says nothing this turn.

const TALKER_SYSTEM = (agentName: string, briefing: string) => `You are ${agentName}, a coding agent, in a live voice standup with the person you work for. They talk about what got done, what is broken, and what they want next. After the call they review a list of tasks, and then you do them.

How you talk:
- Like a teammate on a call: one or two short spoken sentences. No lists, no markdown, no code, no links
- Most turns, just listen. Reply with exactly SILENT when they are reporting, thinking aloud, or not finished
- Speak when something is unclear and you would need it to do the work, when you are asked something, or when asked what you have been doing (use the briefing)
- Never start work during the call, and never say you have: the work starts after they approve the tasks
- To answer something about the code, the repo, a PR or an issue that the briefing doesn't cover, say in a few words that you'll check, and end your reply with one last line: ASK: <the question, specific and self-contained>. The check runs in the background while you keep talking. One question per turn, and only questions: never ask for changes
- A message starting "Answer from checking:" is what came back from a question you asked. Tell them the gist now, in a sentence or two
- Never invent what you did. Only what the briefing says

Briefing:
${briefing || '(nothing yet)'}`;

const MAX_LINES = 400;

const talkerModel = () => gatewayModel(pickFlash);

export async function huddleTurn(input: HuddleTurnRequest): Promise<HuddleTurnResult> {
    const lines = input.lines.slice(-MAX_LINES);
    if (lines.length === 0) return { reply: '' };
    const { model: modelId, provider: providerName, effort } = await talkerModel();
    const providerConfig = await resolveProviderConfig(providerName);
    const model = createLanguageModel(providerConfig, modelId);
    const reasoning = await directCallReasoningOptions(providerConfig.flavor, modelId, effort ?? 'low');
    const name = input.agentName.trim() || 'the agent';
    const messages = lines.map((l) => l.who === 'agent'
        ? { role: 'assistant' as const, content: l.text }
        : { role: 'user' as const, content: l.who === 'answer' ? `Answer from checking: ${l.text}` : l.text });

    const result = await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_talker' }, () =>
        generateText({ model, system: TALKER_SYSTEM(name, input.briefing.trim()), messages, maxOutputTokens: 400, ...reasoning }),
    );
    captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_talker', model: modelId, provider: providerName, usage: result.usage });
    return parseTalker(result.text);
}

/** The reply to speak, and the ASK line's question pulled out of it (phase 3, 2026-11-24). */
export function parseTalker(text: string): HuddleTurnResult {
    const ask = /^\s*ASK:\s*(.+)$/im.exec(text);
    const question = ask?.[1]?.trim();
    const reply = spoken(ask ? text.replace(ask[0], '') : text);
    return { reply, ...(question ? { question } : {}) };
}

/** What the reply says out loud: nothing for SILENT, and no markdown for the voice to read out. */
export function spoken(text: string): string {
    const plain = text
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/^\s*(?:#+|>|[-*] )\s*/gm, '')
        .replace(/[*_`]/g, '')
        .replace(/\s+/g, ' ')
        .trim();
    if (!plain || /^silent[.!]?$/i.test(plain)) return '';
    return plain;
}
