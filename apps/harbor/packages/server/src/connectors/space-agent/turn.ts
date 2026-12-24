import { TurnRuntime } from '@rowboat/agent-runtime/dist/runtime/runtime.js';
import { DEFAULT_ELISION_POLICY, ElidingContextResolver, OPENCODE_TOOL_RESULT_WINDOW } from '@rowboat/agent-runtime/dist/runtime/context-elision.js';
import { TurnRepoContextResolver } from '@rowboat/agent-runtime/dist/runtime/context-resolver.js';
import { turnContextStats } from '@rowboat/agent-runtime/dist/runtime/context-stats.js';
import { EmitterTurnLifecycleBus } from '@rowboat/agent-runtime/dist/runtime/bus.js';
import { TurnEventHub } from '@rowboat/agent-runtime/dist/runtime/event-hub.js';
import type { IModelRegistry } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { ITurnRepo } from '@rowboat/agent-runtime/dist/runtime/repo.js';
import type { IToolRegistry } from '@rowboat/agent-runtime/dist/runtime/tool-registry.js';
import { NoopUsageReporter } from '@rowboat/agent-runtime/dist/runtime/usage-reporter.js';
import { SystemClock } from '@rowboat/agent-runtime/dist/runtime/clock.js';
import { MODEL_CALL_LIMIT_ERROR_CODE, reduceTurn, type ModelDescriptor, type ToolDescriptor } from '@rowboat/agent-runtime/dist/turns.js';
import type { z } from 'zod';
import type { Store } from '../../store.js';
import { StoreTurnRepo } from './turn-store.js';

// One turn of the agent loop, run by Harbor to its end (spec §8 The space
// agent, 2026-12-02). Here since 2026-12-25 so the two agents Harbor runs on
// the loop share it: a space's own agent (index.ts) and a person's own agent
// (../own-agent/, spec §8 Your Rowboat on the server). Who the agent is, what
// it is told and what its tools act as are the caller's; the loop, its
// bounds and where a turn is kept are the same for both.

export const MAX_MODEL_CALLS = 50;
// Which earlier tool results are trimmed is opencode's rule (2026-12-18, Arjun: "why not just match
// hermes (or opencode)?"): the last two turns' stay whole, then the newest 40,000 tokens of output,
// and older ones go in batches. A trimmed one's note points at read_tool_result, which these agents always have.
const ELISION = { ...DEFAULT_ELISION_POLICY, toolResultsReadable: true, toolResultWindow: OPENCODE_TOOL_RESULT_WINDOW };

export type TurnOutcome = Awaited<ReturnType<TurnRuntime['advanceTurn']>['outcome']>;

export interface HostedTurnInput {
  store: Store;
  /** The space the turn is kept under (`space_agent_turns`), so it goes when the space does. */
  spaceId: string;
  /** The member the turn is the agent of: a space's agent, or the person whose own agent it is. */
  agentId: string;
  systemPrompt: string;
  model: { descriptor: z.infer<typeof ModelDescriptor>; registry: IModelRegistry };
  /** The turn's tools, given the repository its own results are read back from (read_tool_result). */
  tools(repo: ITurnRepo): { descriptors: Array<z.infer<typeof ToolDescriptor>>; registry: IToolRegistry };
  input: string;
  /** The turn this one carries on from, when the conversation has one. */
  previousTurnId?: string;
  nextId(): string;
  signal: AbortSignal;
  log(message: string, detail?: unknown): void;
}

export async function runHostedTurn(input: HostedTurnInput): Promise<{ turnId: string; outcome: TurnOutcome }> {
  const repo = new StoreTurnRepo(input.store, input.spaceId);
  const tools = input.tools(repo);
  const runtime = new TurnRuntime({
    turnRepo: repo,
    idGenerator: { next: async () => input.nextId() },
    clock: new SystemClock(),
    agentResolver: {
      resolve: async () => ({ agentId: input.agentId, systemPrompt: input.systemPrompt, model: input.model.descriptor, tools: tools.descriptors }),
    },
    modelRegistry: input.model.registry,
    toolRegistry: tools.registry,
    // Harbor keeps no compacted context: the chain is cut instead (the caller's MAX_CHAINED_TURNS).
    // Older turns' large tool results are trimmed on the way in (2026-12-17; by opencode's rule since 2026-12-18).
    contextResolver: new ElidingContextResolver({ inner: new TurnRepoContextResolver({ turnRepo: repo }), loadPolicy: () => ELISION }),
    // Every tool already answers to Harbor's policy as the member it acts as, and a change to the world
    // outside (a connected app, a new agent) raises its own card for a person: nothing more to ask.
    permissionChecker: { check: async () => ({ required: false }) },
    permissionClassifier: { classify: async () => [] },
    lifecycleBus: new EmitterTurnLifecycleBus(),
    turnEventBus: new TurnEventHub(),
    usageReporter: new NoopUsageReporter(),
    defaultMaxModelCalls: async () => MAX_MODEL_CALLS,
  });
  const turnId = await runtime.createTurn({
    agent: { agentId: input.agentId },
    context: input.previousTurnId ? { previousTurnId: input.previousTurnId } : [],
    input: { role: 'user', content: input.input },
    analytics: { useCase: 'copilot_chat', subUseCase: 'space_agent' },
    config: { autoPermission: true, humanAvailable: false, maxModelCalls: MAX_MODEL_CALLS },
  });
  const execution = runtime.advanceTurn(turnId, undefined, { signal: input.signal });
  // Drained so the loop never waits on a reader; what it is doing is reported by the tools themselves.
  for await (const _event of execution.events) { /* drain */ }
  const outcome = await execution.outcome;
  // What the turn cost in context, one line in the instance's log (2026-12-17, "rowboat harness"
  // in rowboat): model calls, the fullest call's input tokens, how much was read from the
  // provider's cache, the largest tool result. The turn's record keeps it all; this is to see
  // it without a query. scripts/space-agent-context.ts reads the same over stored turns.
  try {
    const { error, ...stats } = turnContextStats(reduceTurn(await repo.read(turnId)));
    input.log('turn', { spaceId: input.spaceId, turnId, ...stats, ...(error ? { error: error.slice(0, 200) } : {}) });
  } catch (err) {
    input.log('call failed', { error: (err as Error).message });
  }
  return { turnId, outcome };
}

/**
 * A failure in words for the thread: the gateway's refusal for credits says so. On the org's own key
 * (2026-12-20) the same refusals are OpenRouter's, about the org's account, and say who can put them right.
 */
export function failureLine(error: string, code: string | undefined, ownKey = false): string {
  if (ownKey && /401|403|unauthorized|user not found|invalid.*key|no auth/i.test(error)) return 'I could not run: OpenRouter refused this org’s key. An admin can replace it in the org’s settings.';
  if (/402|credit|insufficient/i.test(error)) {
    return ownKey ? 'I could not run: this org’s OpenRouter account is out of credits.' : 'I could not run: the Rowboat account this agent bills to is out of credits.';
  }
  if (code === MODEL_CALL_LIMIT_ERROR_CODE) return 'I stopped: this took more steps than I am allowed in one turn. Ask me to carry on.';
  return `I could not finish: ${error}`.slice(0, 1000);
}
