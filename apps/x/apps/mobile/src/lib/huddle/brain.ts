import { z } from 'zod';
import { HuddleSummary, transcriptText, type HuddleLine, type HuddleToolEvent, type HuddleTurnRequest, type HuddleTurnResult } from '@x/shared/dist/huddle.js';
import { HuddleThread } from '@x/spaces-client/dist/huddle-thread.js';
import type { HuddleSpaces } from '@x/spaces-client/dist/huddle-spaces.js';
import { EXTRACTOR_SYSTEM, MAX_STEPS, emptyRecap, extractorPrompt, pickExtractor, pickFlash, recapOf, talkerTurn } from '@x/spaces-client/dist/huddle-talker.js';
import { huddleTools, type HuddleTool } from '@x/spaces-client/dist/huddle-tools.js';
import type { SpacesClient } from '@/lib/spaces/client';

import { apiError, rowboatFetch, type TokenGetter } from './rowboat-api';

// A huddle's backend and extractor on the phone (2026-12-12): what the web's
// huddle-brain.ts does in the page, over the same model gateway and as the
// same person. What they are told and what the tools do is spaces-client's,
// shared with the desktop and the web; calling the model is each app's own
// (docs/huddles.md). The phone calls the gateway's OpenAI-style chat route
// directly rather than through the AI SDK: a GPT-Live call's backend needs no
// streaming (GPT-Live says the result), and plain requests need no stream
// polyfills on Hermes.

type ChatMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string | null; tool_calls?: ToolCall[] }
  | { role: 'tool'; tool_call_id: string; content: string };
type ToolCall = { id: string; type: 'function'; function: { name: string; arguments: string } };
type Completion = { choices?: Array<{ message?: { content?: string | null; tool_calls?: ToolCall[] } }> };

// The web's: low effort, so a handover answers in about a second.
const LOW_EFFORT = { reasoning: { effort: 'low' } };

let ids: Promise<string[]> | null = null;
function modelIds(getToken: TokenGetter): Promise<string[]> {
  ids ??= rowboatFetch(getToken, 'llm/models')
    .then(async (response) => {
      if (!response.ok) throw await apiError(response, 'Couldn’t list the models');
      const body = (await response.json()) as { data: Array<{ id: string }> };
      return body.data.map((m) => m.id);
    })
    .catch((err: unknown) => {
      ids = null;
      throw err;
    });
  return ids;
}

/** Reads the gateway's models now, so the first handover doesn't wait for the list (the desktop's huddle:warm). */
export function warmBrain(getToken: TokenGetter): void {
  void modelIds(getToken).catch(() => {});
}

async function pick(getToken: TokenGetter, choose: (ids: readonly string[]) => string | null): Promise<string> {
  const id = choose(await modelIds(getToken));
  if (!id) throw new Error('No model for huddles is available right now');
  return id;
}

async function complete(getToken: TokenGetter, use: string, body: Record<string, unknown>, signal?: AbortSignal): Promise<NonNullable<Completion['choices']>[number]['message']> {
  const response = await rowboatFetch(getToken, 'llm/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-rowboat-use-case': 'copilot_chat', 'x-rowboat-sub-use-case': use },
    body: JSON.stringify({ ...body, ...LOW_EFFORT }),
    ...(signal ? { signal } : {}),
  });
  if (!response.ok) throw await apiError(response, 'The huddle’s model didn’t answer');
  const json = (await response.json()) as Completion;
  return json.choices?.[0]?.message ?? {};
}

/** A tool as the chat route takes it: its input schema as JSON Schema. */
function toolSpec(name: string, tool: HuddleTool) {
  const { $schema: _drop, ...parameters } = z.toJSONSchema(tool.inputSchema, { io: 'input' }) as Record<string, unknown>;
  return { type: 'function' as const, function: { name, description: tool.description, parameters } };
}

/**
 * One backend turn of a GPT-Live call: reads the transcript, does what was
 * asked with the shared tools, and returns what to say. `onEvent` hears each
 * thing a tool did as it is done, so the call can tell the voice at once.
 */
export async function huddleTurn(
  getToken: TokenGetter,
  input: HuddleTurnRequest,
  opts: { client?: SpacesClient; onEvent?: (event: HuddleToolEvent) => void; signal?: AbortSignal } = {},
): Promise<HuddleTurnResult> {
  const turn = talkerTurn(input);
  if (!turn) return { reply: '' };
  const model = await pick(getToken, pickFlash);
  const events: HuddleToolEvent[] = [];
  const tools = huddleTools({
    input,
    lines: turn.lines,
    ...(opts.client ? { client: opts.client } : {}),
    emit: (event) => {
      if (opts.signal?.aborted) return;
      const full = { ...event, id: `${input.turnId ?? 'turn'}:${events.length}` } as HuddleToolEvent;
      events.push(full);
      opts.onEvent?.(full);
    },
  });
  const specs = Object.entries(tools).map(([name, tool]) => toolSpec(name, tool));
  // The phone sends no whiteboard (2026-12-24), so every message is words; one with a picture would be its text.
  const words = turn.messages.map((m): ChatMessage => (typeof m.content === 'string' ? { role: m.role, content: m.content } : { role: m.role, content: m.content.map((p) => (p.type === 'text' ? p.text : '')).join('') }));
  const messages: ChatMessage[] = [{ role: 'system', content: turn.system }, ...words];
  const said: string[] = [];
  for (let step = 0; step < MAX_STEPS; step++) {
    const last = step === MAX_STEPS - 1;
    const message = await complete(getToken, 'huddle_talker', {
      model,
      messages,
      // A group's back-and-forth is one turn, so it gets more room (talkerTurn says how much, 2026-12-22).
      max_tokens: turn.maxTokens,
      // The last step answers in words.
      ...(last ? {} : { tools: specs }),
    }, opts.signal);
    const text = message?.content?.trim();
    if (text) said.push(text);
    const calls = message?.tool_calls ?? [];
    if (calls.length === 0) break;
    messages.push({ role: 'assistant', content: message?.content ?? null, tool_calls: calls });
    for (const call of calls) {
      messages.push({ role: 'tool', tool_call_id: call.id, content: await runTool(tools[call.function.name], call.function.arguments) });
    }
    if (opts.signal?.aborted) break;
  }
  return { reply: said.join(' '), ...(events.length > 0 ? { events } : {}) };
}

async function runTool(tool: HuddleTool | undefined, args: string): Promise<string> {
  if (!tool) return 'There is no such tool.';
  let parsed: unknown;
  try {
    parsed = JSON.parse(args || '{}');
  } catch {
    return 'Those arguments weren’t valid JSON.';
  }
  const input = tool.inputSchema.safeParse(parsed);
  if (!input.success) return `Those arguments don’t fit: ${input.error.message.slice(0, 300)}`;
  try {
    return await tool.execute(input.data);
  } catch (err) {
    return `That failed: ${err instanceof Error ? err.message : String(err)}`;
  }
}

const JSON_ONLY = 'Return ONLY a single valid JSON value that matches the requested schema. No prose, no markdown fences, no explanations.';

/**
 * The call's recap. 2026-12-19: it read out tasks the call's list missed too, for the review;
 * both went (docs/huddles.md), and what is asked for is done in the Space during the call.
 */
export async function extractHuddle(getToken: TokenGetter, input: { agentName: string; transcript: string }): Promise<HuddleSummary> {
  const asked = extractorPrompt(input);
  if (!asked) throw new Error('There is nothing to read.');
  const model = await pick(getToken, pickExtractor);
  const schema = z.toJSONSchema(HuddleSummary, { io: 'input' });
  const read = async (system: string): Promise<HuddleSummary | null> => {
    const message = await complete(getToken, 'huddle_extract', {
      model,
      messages: [{ role: 'system', content: system }, { role: 'user', content: asked.prompt }],
      response_format: { type: 'json_schema', json_schema: { name: 'huddle', schema } },
    });
    const raw = (message?.content ?? '').trim().replace(/^```(?:json)?\s*|\s*```$/g, '');
    try {
      const out = HuddleSummary.safeParse(JSON.parse(raw));
      return out.success ? out.data : null;
    } catch {
      return null;
    }
  };
  // Asked once more when what came back wasn't the JSON it was asked for, as on the desktop.
  const object = (await read(EXTRACTOR_SYSTEM)) ?? (await read(`${EXTRACTOR_SYSTEM}\n\n${JSON_ONLY}`));
  if (!object) throw new Error('The summary came back unreadable.');
  return recapOf(object);
}

/**
 * What hanging up does (2026-12-19, the desktop's hungUp in huddle-window.tsx): the recap is
 * written and posted as the huddle's record, with nothing to approve. One that says nothing is
 * not posted. True when it was posted.
 */
/** Writes the recap and posts it unless empty; the recap comes back for the wrap-up (2026-12-21). */
// Since 2026-12-23 the recap is the huddle's card, posted during the call when it needed one
// (spaces-client's huddle-thread.ts): finishing it edits the card, or posts it, or takes it down.
export async function postRecap(getToken: TokenGetter, spaces: HuddleSpaces, input: { spaceId: string; agent: { id: string; name: string }; lines: readonly HuddleLine[]; card?: HuddleThread }): Promise<{ posted: boolean; summary: HuddleSummary | null }> {
  const card = input.card ?? new HuddleThread(spaces, input.spaceId, input.agent);
  const summary = await extractHuddle(getToken, { agentName: input.agent.name, transcript: transcriptText(input.agent.name, [...input.lines]) })
    .catch((err: unknown) => {
      console.warn('[huddle] no recap written:', err instanceof Error ? err.message : err);
      return null;
    });
  const id = await card.finish(summary);
  return { posted: !!id && !!summary && !emptyRecap(summary), summary };
}
