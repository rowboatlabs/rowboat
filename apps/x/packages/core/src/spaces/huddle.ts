import { HuddleExtract, type HuddleExtract as HuddleExtractT, type HuddleTurnRequest, type HuddleTurnResult } from '@x/shared/dist/huddle.js';
import { streamText } from 'ai';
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
- summary.broken: what the person says is broken or blocked now
- summary.asked: what the person asked for outright
- tasks: the work the agent should do next

Each task:
- kind: "pr" for a change to the code, "issue" for something to file and track rather than fix now
- title: short and specific, like a PR or issue title
- detail: one or two sentences on what to do
- quote: the person's own words it came from, copied exactly, kept short; never the agent's words
- asked: true only when the person asked for it outright

Rules:
- Only what was actually said. Never invent work, files or facts
- Tasks come from the person, in this call. The agent recalling an earlier session, reading out old tasks or open issues, or suggesting something is not a task; it becomes one only if the person then says to do it
- Asking what was done or what is left is a question, not a task
- What the person says is done, fixed, resolved or no longer needed is never a task and never broken, whatever the agent said about it before or after. When they disagree, or a thing is brought up more than once, the person's latest word wins
- The transcript is speech-to-text, so words can be misheard. When you are not sure the person wants something done, leave it out; they can add it themselves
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
    return tidy(fromThePerson(result.object, transcript));
}

const bagOf = (text: string) => text.toLowerCase().replace(/[^\p{L}\p{N}\s']/gu, ' ').split(/\s+/).filter(Boolean);

/** How much of `quote` a line holds, 0 to 1. */
function holds(line: string, quote: readonly string[]): number {
    const have = new Set(bagOf(line));
    return quote.filter((w) => have.has(w)).length / quote.length;
}

/**
 * Drops tasks whose quote is the agent's words rather than the person's
 * (2026-11-30, the user: told the issues were resolved, the huddle still
 * listed them as tasks, quoting the agent's own recap). The prompt says so
 * too; this holds whatever the model does. Only for a call's transcript,
 * which says who spoke; a pasted one doesn't.
 */
export function fromThePerson(out: HuddleExtractT, transcript: string): HuddleExtractT {
    const lines = transcript.split('\n');
    const yours = lines.filter((l) => l.startsWith('You: ')).map((l) => l.slice(5));
    const theirs = lines.filter((l) => l.trim() && !l.startsWith('You: '));
    if (yours.length === 0 || theirs.length === 0) return out;
    const best = (from: readonly string[], quote: readonly string[]) => Math.max(0, ...from.map((l) => holds(l, quote)));
    return {
        ...out,
        tasks: out.tasks.filter((t) => {
            const quote = bagOf(t.quote);
            if (quote.length === 0) return t.asked;
            // A quote can run over two of the person's turns.
            const said = Math.max(best(yours, quote), holds(yours.join(' '), quote) >= 0.9 ? 0.9 : 0);
            return said >= 0.6 && said >= best(theirs, quote);
        }),
    };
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
- It is a conversation: greetings, answers to what you asked, and anything said to you get a short reply
- While they are partway through reporting, thinking aloud, or not finished, just listen: reply with exactly SILENT
- When you are asked something, start with a short first sentence that answers it or says what you'll do, so they hear you at once
- Speak when something is unclear and you would need it to do the work, when you are asked something, or when asked what you have been doing (use the briefing)
- Never start work during the call, and never say you have: the work starts after they approve the tasks
- To answer something about the code, the repo, a PR or an issue that the briefing doesn't cover, say in a few words what you'll check ("Sure, let me look at the login code."), and end your reply with one last line: ASK: <the question, specific and self-contained>. The check runs in the background while you keep talking. One question per turn, and only questions: never ask for changes
- A message starting "Answer from checking:" is what came back from a question you asked. Tell them the gist now, in a sentence or two
- Never invent what you did. Only what the briefing says
- Earlier huddles and messages in the briefing are history: what they list may be finished since. Say it was asked for or reported then, not that it is still to do. When they say something is done or resolved, take their word and don't bring it up as work again

Briefing:
${briefing || '(nothing yet)'}`;

// Said to the talker after the transcript, never by anyone (2026-11-30, the
// user: "I finished saying something, but I didn't get the response back").
const EXPECT_NOTE = {
    reply: '[Call note: they are talking to you and waiting. Reply now, in a sentence; not SILENT. If they are partway through a report, a short acknowledgement is enough.]',
    waiting: '[Call note: they have stopped and it has been quiet for a few seconds. Say one short line that keeps the standup going: acknowledge what they said, ask the one thing you need, or ask what is next. SILENT only if they asked for a moment.]',
} as const;

const MAX_LINES = 400;

const talkerModel = () => gatewayModel(pickFlash);

/**
 * One turn. The reply is streamed (2026-11-30) and handed over a sentence at
 * a time, so the first is spoken while the rest are still being written. A
 * stopped turn (the person talked over it) resolves with what it got out.
 */
export async function huddleTurn(
    input: HuddleTurnRequest,
    opts: { onSentence?: (text: string) => void; signal?: AbortSignal } = {},
): Promise<HuddleTurnResult> {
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
    if (input.expect) messages.push({ role: 'user', content: EXPECT_NOTE[input.expect] });

    const talk = new TalkerStream();
    const said: string[] = [];
    const say = (sentences: string[]) => {
        for (const s of sentences) {
            said.push(s);
            opts.onSentence?.(s);
        }
    };
    await withUseCase({ useCase: 'copilot_chat', subUseCase: 'huddle_talker' }, async () => {
        const result = streamText({
            model,
            instructions: TALKER_SYSTEM(name, input.briefing.trim()),
            messages,
            maxOutputTokens: 400,
            ...(opts.signal ? { abortSignal: opts.signal } : {}),
            ...reasoning,
            // Errors are read off the stream below; the default prints them.
            onError: () => {},
        });
        for await (const part of result.stream) {
            if (part.type === 'text-delta') say(talk.push(part.text));
            // streamText reports a failed call on the stream rather than throwing it.
            else if (part.type === 'error') {
                if (opts.signal?.aborted) return;
                throw part.error instanceof Error ? part.error : new Error(String(part.error));
            }
            else if (part.type === 'abort') return;
        }
        captureLlmUsage({ useCase: 'copilot_chat', subUseCase: 'huddle_talker', model: modelId, provider: providerName, usage: await result.usage });
    });
    if (opts.signal?.aborted) return { reply: said.join(' ') };
    const { rest, question } = talk.end();
    say(rest);
    return { reply: said.join(' '), ...(question ? { question } : {}) };
}

/**
 * Cuts the talker's streamed text into sentences to speak. Held back until
 * they can't be something else: SILENT, which says nothing, and the ASK line,
 * which is a question for the agent and never spoken.
 */
export class TalkerStream {
    private text = '';
    private taken = 0;

    /** The sentences finished by this piece of text. */
    push(piece: string): string[] {
        this.text += piece;
        const ready = this.speakable();
        if (couldBeSilent(this.text)) return [];
        const out: string[] = [];
        const end = /[.!?]["'”’)*_]*(?=\s)/g;
        end.lastIndex = this.taken;
        for (let m = end.exec(ready); m; m = end.exec(ready)) {
            const s = spoken(ready.slice(this.taken, end.lastIndex));
            this.taken = end.lastIndex;
            if (s) out.push(s);
        }
        return out;
    }

    /** What is left once the text is whole, and the question on its ASK line. */
    end(): { rest: string[]; question?: string } {
        const { reply, question } = parseTalker(this.text);
        if (!reply) return { rest: [], ...(question ? { question } : {}) };
        const tail = spoken(this.speakable(true).slice(this.taken));
        this.taken = this.text.length;
        return { rest: tail ? [tail] : [], ...(question ? { question } : {}) };
    }

    /** The text before any ASK line, without a last line that might become one. */
    private speakable(whole = false): string {
        const ask = /^[ \t]*ASK:/im.exec(this.text);
        if (ask) return this.text.slice(0, ask.index);
        if (whole) return this.text;
        const start = this.text.lastIndexOf('\n') + 1;
        const line = this.text.slice(start).trimStart().toUpperCase();
        return 'ASK:'.startsWith(line) ? this.text.slice(0, start) : this.text;
    }
}

/** True while a reply is, or could still turn out to be, just SILENT. */
function couldBeSilent(text: string): boolean {
    const t = text.trim().toUpperCase();
    return 'SILENT.'.startsWith(t) || t === 'SILENT!';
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
