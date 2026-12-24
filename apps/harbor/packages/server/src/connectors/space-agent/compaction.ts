import {
  DEFAULT_COMPACTION_SETTINGS,
  contextTokens,
  estimateTokens,
  prepareCompaction,
  shouldCompact,
  summarize,
  summaryMessage,
  type FileOf,
  type Summarize,
} from '@rowboat/agent-runtime/dist/runtime/compaction.js';
import type { IContextResolver } from '@rowboat/agent-runtime/dist/runtime/context-resolver.js';
import type { IModelRegistry } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { ITurnRepo } from '@rowboat/agent-runtime/dist/runtime/repo.js';
import { capToolResults } from '@rowboat/agent-runtime/dist/runtime/tool-results.js';
import { reduceTurn, stripProviderContinuation, type ConversationMessage, type ModelDescriptor } from '@rowboat/agent-runtime/dist/turns.js';
import type { z } from 'zod';

// A long thread is compacted, not forgotten (2026-12-23, "rowboat harness" in
// rowboat; plans/harness-context-and-memory.md row 7). Until now a thread's
// chain of turns was cut after twenty and the agent began again with nothing,
// rereading the thread with its tools; and a thread that outgrew the model's
// window before that failed its turn.
//
// The rules are pi's, in @rowboat/agent-runtime's compaction.ts: when the
// context the provider last reported is over the window less 16,384 tokens,
// the older part of the conversation becomes a summary and the newest 20,000
// tokens stay word for word. Nothing is removed from the turns' own records.
//
// What is Harbor's:
//   - When. pi checks before the next prompt, and the person waits while the
//     summary is written (opencode measures 30 to 60 seconds for one). Here
//     the same check runs once a turn has ended and its reply is posted, in
//     the gap a chat has between messages; Hermes (`prepare_ahead`) and
//     opencode (`precompute`) write theirs ahead for the same reason. A
//     message that arrives while a summary is being written starts its turn
//     from the chain as it is, and that summary is thrown away as stale.
//   - The twenty turns. A chain is still ended there, because each turn
//     start reads every turn of its chain; but the next turn now starts from
//     all of it as it was last sent, summarized only if pi's rule says so.
//   - The window. Harbor does not know which model answers on the gateway
//     ("Auto") nor an org's own model's window, so one number stands for
//     them until it does. A deployment that names a model of its own names
//     its window too (models.ts, HARBOR_SPACE_AGENT_MODEL_WINDOW).

type Message = z.infer<typeof ConversationMessage>;

// The window compaction is measured against when the deployment names none:
// the smallest among the models space agents run on today (Rowboat's gateway
// serves a larger one).
export const CONTEXT_WINDOW = 200_000;
/** After this many turns a chain is ended and the next turn starts from what it held. */
export const MAX_CHAINED_TURNS = 20;

/** What the next turn of a thread starts from in place of its chain. */
export interface Compacted {
  /** The summary, when one was written, and the messages kept: the next turn's context. */
  context: Message[];
  /** The chain's last turn when this was worked out: it holds only while that is still the thread's last. */
  replaces: string;
  tokensBefore: number;
  summarized: boolean;
}

export interface CompactInput {
  repo: ITurnRepo;
  /** The thread's last turn, and how many turns its chain has. */
  lastTurnId: string;
  chained: number;
  model: z.infer<typeof ModelDescriptor>;
  registry: IModelRegistry;
  /** The model's window, where the deployment says it; else CONTEXT_WINDOW. */
  contextWindow?: number;
  /** The resolver the turns themselves use, so what is kept is what was sent. */
  resolver: IContextResolver;
  signal: AbortSignal;
}

// The files a call read or changed, for the lists pi keeps under a summary.
const fileOf: FileOf = (toolName, args) => {
  const path = (args as { path?: unknown } | undefined)?.path;
  if (typeof path !== 'string' || !path) return undefined;
  if (toolName === 'file_read' || toolName === 'read_document') return { path, change: false };
  if (toolName === 'file_write' || toolName === 'file_edit') return { path, change: true };
  return undefined;
};

/**
 * What a thread's next turn should start from, or nothing when its chain can
 * go on as it is. Rejects when the summary could not be written: the caller
 * leaves the thread as it was, and the check is made again after its next turn.
 */
export async function compactThread(input: CompactInput): Promise<Compacted | undefined> {
  const state = reduceTurn(await input.repo.read(input.lastTurnId));
  const lastCall = [...state.modelCalls].reverse().find((call) => call.response !== undefined);
  const reported = contextTokens(lastCall?.usage);
  const ended = input.chained >= MAX_CHAINED_TURNS;
  const window = input.contextWindow ?? CONTEXT_WINDOW;
  // Most turns end here: one read of the turn that just finished, and no more.
  if (reported !== undefined && !shouldCompact(reported, window) && !ended) return undefined;

  // The conversation as the next turn would be sent it: older tool results trimmed and long ones cut, as
  // the loop sends them, and without what only the model that wrote a message can be handed back.
  const projection = stripProviderContinuation(capToolResults(await input.resolver.resolve({ previousTurnId: input.lastTurnId }, input.model)));
  // A provider that reports no usage is estimated, as pi estimates when it has none.
  const tokensBefore = reported ?? projection.reduce((sum, message) => sum + estimateTokens(message), 0);
  const plan = shouldCompact(tokensBefore, window) ? prepareCompaction(projection, DEFAULT_COMPACTION_SETTINGS) : undefined;
  if (!plan) {
    // Under the window, or with nothing older than what would be kept: the chain is ended at twenty turns and otherwise goes on.
    return ended ? { context: projection, replaces: input.lastTurnId, tokensBefore, summarized: false } : undefined;
  }
  const summary = await summarize(plan, { summarize: summarizer(input), signal: input.signal, fileOf });
  return { context: [summaryMessage(summary), ...plan.kept], replaces: input.lastTurnId, tokensBefore, summarized: true };
}

/** The summary call, made on the thread's own model as pi makes it: one user message in, its text out. */
function summarizer(input: Pick<CompactInput, 'model' | 'registry'>): Summarize {
  return async ({ systemPrompt, prompt, signal }) => {
    const model = await input.registry.resolve(input.model);
    const messages = model.encodeMessages([{ role: 'user', content: prompt }]);
    for await (const event of model.stream({ systemPrompt, messages, tools: [], parameters: {}, signal })) {
      if (event.type !== 'completed') continue;
      // pi's getSummarizationFailure: a summary that stopped at the length limit is partial, and must not become the checkpoint.
      if (event.finishReason === 'length') throw new Error('the summary hit the model’s length limit and is incomplete');
      const content = event.message.content;
      if (typeof content === 'string') return content;
      if (content.some((part) => part.type === 'tool-call')) throw new Error('the summary call tried to use a tool');
      return content.filter((part) => part.type === 'text').map((part) => part.text).join('\n');
    }
    throw new Error('the summary call ended without an answer');
  };
}
