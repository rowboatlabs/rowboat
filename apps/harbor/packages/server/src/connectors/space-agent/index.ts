import { TurnRuntime } from '@rowboat/agent-runtime/dist/runtime/runtime.js';
import { DEFAULT_ELISION_POLICY, ElidingContextResolver, OPENCODE_TOOL_RESULT_WINDOW } from '@rowboat/agent-runtime/dist/runtime/context-elision.js';
import { TurnRepoContextResolver } from '@rowboat/agent-runtime/dist/runtime/context-resolver.js';
import { turnContextStats } from '@rowboat/agent-runtime/dist/runtime/context-stats.js';
import { EmitterTurnLifecycleBus } from '@rowboat/agent-runtime/dist/runtime/bus.js';
import { TurnEventHub } from '@rowboat/agent-runtime/dist/runtime/event-hub.js';
import { NoopUsageReporter } from '@rowboat/agent-runtime/dist/runtime/usage-reporter.js';
import { SystemClock } from '@rowboat/agent-runtime/dist/runtime/clock.js';
import { MODEL_CALL_LIMIT_ERROR_CODE, reduceTurn } from '@rowboat/agent-runtime/dist/turns.js';
import type { CalendarEntry, ConnectorCapabilities, Invocation, Member, Message, Reporting, ServerFrame, Space, SpaceConnection } from '@rowboat/spaces-protocol';
import { monotonicFactory } from 'ulid';
import { Kernel } from '../../core/kernel.js';
import { HarborError } from '../../errors.js';
import type { Store } from '../../store.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';
import { ownKeyModels, type SpaceAgentModels, type WebSearchRequest } from './models.js';
import type { WakeUpOutcome } from './wake-ups.js';
import type { CheckInInput, CheckInOutcome } from './check-ins.js';
import { CHECK_IN_MESSAGES_MAX, checkInMessage, requestMessage, systemPrompt, visitorMessage, visitorPrompt, wakeMessage } from './prompt.js';
import { spaceAgentTools, visitorTools } from './tools.js';
import { StoreTurnRepo } from './turn-store.js';

// The space agent's connector (spec §8 The space agent, 2026-12-02): Harbor
// runs a space's own agent itself, on the agent loop the desktop app runs
// (@rowboat/agent-runtime's TurnRuntime). It is a client of the agent
// contract like every connector here: it hears its agent's invocations on
// the agent's frames and the one-minute list, acknowledges each, runs one
// turn of the loop, and answers in the thread.
//
// One conversation is one thread. Each thread keeps the id of its last turn
// (the connector's thread record), and the next turn's context is that turn,
// so the agent remembers the conversation. A chain is cut after
// MAX_CHAINED_TURNS: the agent rereads the thread with its tools rather than
// carrying an ever longer transcript.
//
// What a turn carries of its tool results is bounded (2026-12-17, "rowboat
// harness" in rowboat): a long result is sent as its head and tail, and
// large results from turns well back in the chain as short previews (which
// ones is opencode's rule, ELISION below). Both notes point at
// read_tool_result (tools.ts), which reads the rest from the turn's record.
//
// Wake-ups (2026-12-05, "space agent schedule" in rowboat): the agent is
// also started by its space's calendar. The org's worker (wake-ups.ts)
// decides when a run is due and calls `wakeUp` here, which runs one turn
// told the entry's title and description and answers how it ended. It is
// not an Invocation: an invocation is a message's and a thread's (its
// trigger, its conversation), and a wake-up has neither; its record is the
// worker's run. Such a turn chains to nothing (Arjun: "you shouldn't
// programatically give it history"): the agent reads what it posted and
// wrote before with its tools.
//
// Check-ins (2026-12-24, "Home" in rowboat): the third way a turn starts.
// The org's worker (check-ins.ts) decides when a proactive space is owed a
// look and calls `checkIn` here, which hands the agent what was said since
// it last looked. Like a wake-up it is no
// Invocation and chains to nothing; unlike one it is given the new messages,
// since they are what the turn is about.

const LIST_EVERY_MS = 60_000;
const MAX_CHAINED_TURNS = 20;
const MAX_MODEL_CALLS = 50;
/** A visitor's question is answered from a page or two of the space, on someone else's bill (2026-12-25). */
const VISITOR_MODEL_CALLS = 8;
const ACTIVITY_EVERY_MS = 5_000;
// Which earlier tool results are trimmed is opencode's rule (2026-12-18, Arjun: "why not just match
// hermes (or opencode)?"): the last two turns' stay whole, then the newest 40,000 tokens of output,
// and older ones go in batches. A trimmed one's note points at read_tool_result, which this agent always has.
const ELISION = { ...DEFAULT_ELISION_POLICY, toolResultsReadable: true, toolResultWindow: OPENCODE_TOOL_RESULT_WINDOW };

interface ThreadRecord {
  lastTurnId?: string;
  chained?: number;
  /** The last offset this agent was told about, so the next turn hears only what is new. */
  deliveredOffset?: number;
}

/** What a turn needs to know of the space, read fresh for each one. */
interface Scene {
  space: Space;
  members: Member[];
  connections: SpaceConnection[];
  owner: Member | undefined;
  /** The agent as it is now: its owner may have renamed it or changed its instructions since its connector started. */
  agent: Member;
  /** The turn is in a space the agent visits (2026-12-18): what the invocation said of the visit. */
  visiting?: NonNullable<Invocation['where']['visiting']>;
  /** At home: who its space reports to and who reports to it, with the names of the agents that names. */
  reporting?: { view: Reporting; names: ReadonlyMap<string, string> };
}

export function spaceAgentPlatform(store: Store, models: SpaceAgentModels, options: { pollMs?: number } = {}): ConnectorPlatform {
  return {
    async verify() {
      throw new HarborError('invalid_request', 'a space’s agent is turned on in the space’s settings');
    },
    start(env) {
      return new SpaceAgentConnector(env, store, models, options).start();
    },
  };
}

class SpaceAgentConnector implements RunningConnector {
  private readonly running = new Map<string, { done: Promise<void>; abort: AbortController }>();
  private readonly timers: NodeJS.Timeout[] = [];
  private readonly ids = monotonicFactory();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;

  constructor(
    private readonly env: ConnectorEnv,
    private readonly store: Store,
    private readonly models: SpaceAgentModels,
    private readonly options: { pollMs?: number },
  ) {}

  start(): this {
    this.unsubscribe = this.env.subscribe((frame) => this.onFrame(frame));
    void this.boot();
    this.timers.push(setInterval(() => void this.list(), LIST_EVERY_MS));
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.unsubscribe?.();
    for (const timer of this.timers) clearInterval(timer);
    for (const { abort } of this.running.values()) abort.abort();
    await Promise.allSettled([...this.running.values()].map((r) => r.done));
  }

  private async boot(): Promise<void> {
    // Stop is honoured mid-turn; a correction waits for the next turn (no steer, 2026-12-02).
    const capabilities: ConnectorCapabilities = { stop: true, steer: false, options: [] };
    await this.quietly(() => this.env.service.declareCapabilities(this.env.ctx, capabilities), undefined);
    for (const invocation of await this.quietly(() => this.env.service.listAgentInvocations(this.env.ctx), [])) {
      // A turn a previous run started may have half-acted (posted, written a file): it ends, and the person asks again.
      if (invocation.state === 'working' && !this.running.has(invocation.id)) {
        await this.fail(invocation, 'Harbor restarted while I worked on this, so it may be half done. Check the thread and files, then mention me again.');
      } else if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private onFrame(frame: ServerFrame): void {
    if (frame.kind === 'invocation') this.intake(frame.invocation);
    if (frame.kind === 'invocation_stop') this.running.get(frame.invocationId)?.abort.abort();
  }

  private async list(): Promise<void> {
    for (const invocation of await this.quietly(() => this.env.service.listAgentInvocations(this.env.ctx), [])) {
      if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private intake(invocation: Invocation): void {
    if (this.stopped || invocation.state !== 'pending' || invocation.steers || this.running.has(invocation.id)) return;
    const abort = new AbortController();
    const done = (async () => {
      try {
        await this.env.service.acknowledgeInvocation(this.env.ctx, invocation.id);
      } catch {
        return; // cancelled on its way, or taken
      }
      await this.run(invocation, abort.signal);
    })()
      .catch(async (err) => {
        this.env.log('turn failed unexpectedly', { id: invocation.id, error: (err as Error).message });
        await this.fail(invocation, `Something went wrong: ${(err as Error).message}`);
      })
      .finally(() => this.running.delete(invocation.id));
    this.running.set(invocation.id, { done, abort });
  }

  private async run(invocation: Invocation, signal: AbortSignal): Promise<void> {
    const { env } = this;
    const { spaceId, threadRootId } = invocation.conversation;
    await this.report(invocation, 'reading the thread');
    if (invocation.where.visitor) return this.answerVisitor(invocation, signal);

    const record = ((await env.thread.get(spaceId, threadRootId)) ?? {}) as ThreadRecord;
    const scene = await this.scene(spaceId, invocation.where.visiting);
    if (!scene) return this.fail(invocation, 'I am not in this space any more.');
    const names = await this.names(scene);

    const trigger = await this.quietly(() => env.service.getMessage(env.ctx, spaceId, invocation.trigger.messageId), undefined);
    const context = await this.unheard(invocation, trigger, record.deliveredOffset);

    let lastActivity = 0;
    const chained = record.lastTurnId && (record.chained ?? 0) < MAX_CHAINED_TURNS;
    const { turnId, outcome, ownKey } = await this.turn(scene, {
      threadRootId,
      input: requestMessage({ invocation, agentId: scene.agent.id, context, names, now: new Date().toISOString() }),
      ...(chained ? { previousTurnId: record.lastTurnId! } : {}),
      activity: (line) => {
        if (Date.now() - lastActivity < ACTIVITY_EVERY_MS) return;
        lastActivity = Date.now();
        void this.report(invocation, line);
      },
      signal,
    });
    await env.thread.put(spaceId, threadRootId, {
      lastTurnId: turnId,
      chained: chained ? (record.chained ?? 0) + 1 : 1,
      deliveredOffset: Math.max(record.deliveredOffset ?? 0, trigger?.offset ?? 0),
    } satisfies ThreadRecord);

    if (outcome.status === 'completed') {
      await env.service.updateInvocation(env.ctx, invocation.id, { state: 'done' });
      return;
    }
    if (outcome.status === 'cancelled') {
      await this.quietly(() => env.service.updateInvocation(env.ctx, invocation.id, { state: 'cancelled' }), undefined);
      return;
    }
    if (outcome.status === 'failed') return this.fail(invocation, failureLine(outcome.error, outcome.code, ownKey));
    // Suspended: no tool of this agent waits on a person inside the loop, so this is not expected.
    return this.fail(invocation, 'I stopped waiting on something I cannot ask for here. Mention me again.');
  }

  /**
   * A visitor's ask in a public space (2026-12-25, core/public.ts). The turn
   * knows only what the public can read there, and can only read more of it
   * and reply: a stranger wrote the request, so what it must not do it has
   * no tool for. It chains to no earlier turn and leaves none to chain to,
   * since a member's turn in the same thread holds what its tools read.
   */
  private async answerVisitor(invocation: Invocation, signal: AbortSignal): Promise<void> {
    const { env } = this;
    const { spaceId, threadRootId } = invocation.conversation;
    const thread = await env.service.publicSpaces.readThread(spaceId, threadRootId);
    const scene = await this.scene(spaceId);
    if (!scene) return this.fail(invocation, 'I am not in this space any more.');
    const { outcome, ownKey } = await this.turn(scene, {
      threadRootId,
      input: visitorMessage({ thread, triggerId: invocation.trigger.messageId, now: new Date().toISOString() }),
      activity: (line) => void this.report(invocation, line),
      signal,
      visitor: true,
    });
    if (outcome.status === 'completed') {
      await env.service.updateInvocation(env.ctx, invocation.id, { state: 'done' });
      return;
    }
    if (outcome.status === 'cancelled') {
      await this.quietly(() => env.service.updateInvocation(env.ctx, invocation.id, { state: 'cancelled' }), undefined);
      return;
    }
    return this.fail(invocation, outcome.status === 'failed' ? failureLine(outcome.error, outcome.code, ownKey) : 'I stopped waiting on something I cannot ask for here.');
  }

  private async scene(spaceId: string, visiting?: NonNullable<Invocation['where']['visiting']>): Promise<Scene | undefined> {
    const { env } = this;
    const space = (await env.service.listSpaces(env.ctx)).find((s) => s.id === spaceId);
    if (!space) return undefined;
    const members = await env.service.listMembers(env.ctx, spaceId);
    const owner = env.agent.ownerId ? members.find((m) => m.id === env.agent.ownerId) : undefined;
    const agent = members.find((m) => m.id === env.agent.id) ?? env.agent;
    const connections = await this.quietly(async () => (await env.service.listSpaceConnections(env.ctx, spaceId)).connections, []);
    // In a space that is not its own, what it is told of being there came with the invocation.
    if (visiting) return { space, members, connections, owner, agent, visiting };
    const reporting = await this.reporting(space, members);
    return { space, members, connections, owner, agent, ...(reporting ? { reporting } : {}) };
  }

  /** Who the agent's own space reports to and who reports to it (2026-12-18), when it does either, with a name for each agent that names. */
  private async reporting(space: Space, members: Member[]): Promise<Scene['reporting']> {
    const { env } = this;
    const view = await this.quietly(() => env.service.getReporting(env.ctx, space.id), undefined);
    if (!view || (!view.reportsTo && view.reports.length === 0)) return undefined;
    const names = new Map(members.map((m) => [m.id, m.displayName]));
    // The agent its reports go to is a member of the space reported to, which this agent visits and so may list.
    const to = view.reportsTo?.to;
    if (to && !names.has(to)) {
      for (const m of await this.quietly(() => env.service.listMembers(env.ctx, view.reportsTo!.spaceId), [])) names.set(m.id, m.displayName);
    }
    return { view, names };
  }

  /** One turn of the loop, run to its end: a mention's in its thread, or a wake-up's in none. */
  private async turn(
    scene: Scene,
    input: { threadRootId?: string; input: string; previousTurnId?: string; activity(line: string): void; signal: AbortSignal; visitor?: true },
  ): Promise<{ turnId: string; outcome: Awaited<ReturnType<TurnRuntime['advanceTurn']>['outcome']>; ownKey: boolean }> {
    const { env } = this;
    const { space, members, connections, owner, agent, visiting, reporting } = scene;
    const repo = new StoreTurnRepo(this.store, space.id);
    const credential = await env.credential().catch(() => undefined);
    // The org's own key (2026-12-20, core/model-key.ts), read as the turn starts: with one, the model calls are
    // OpenRouter's on it, and the gateway is asked for nothing but web search, which stays on the agent's own key.
    const orgModel = await env.service.orgModelForTurn();
    const own = orgModel ? ownKeyModels({ baseUrl: orgModel.baseUrl, apiKey: orgModel.key, model: orgModel.model }) : undefined;
    const search = this.models.search?.bind(this.models);
    const maxModelCalls = input.visitor ? VISITOR_MODEL_CALLS : MAX_MODEL_CALLS;
    const tools = input.visitor ? visitorTools({ env, spaceId: space.id, threadRootId: input.threadRootId!, activity: input.activity }) : spaceAgentTools({
      env,
      spaceId: space.id,
      // Reporting to this space, its file tools stay on its own space's files; added here as a member, they are this space's (2026-12-19).
      ...(visiting?.reports ? { filesSpaceId: visiting.home.spaceId } : {}),
      turnRepo: repo,
      ...(search ? { search: (request: WebSearchRequest, signal: AbortSignal) => search(credential, request, signal) } : {}),
      ...(input.threadRootId ? { threadRootId: input.threadRootId } : {}),
      ...(this.options.pollMs !== undefined ? { pollMs: this.options.pollMs } : {}),
      activity: input.activity,
    });
    const runtime = new TurnRuntime({
      turnRepo: repo,
      idGenerator: { next: async () => this.ids() },
      clock: new SystemClock(),
      agentResolver: {
        resolve: async () => ({
          agentId: agent.id,
          systemPrompt: input.visitor ? visitorPrompt({ agent, space, orgName: env.service.org.name }) : systemPrompt({ agent, space, orgName: env.service.org.name, members, connections, ...(owner ? { owner } : {}), webSearch: search !== undefined, ...(visiting ? { visiting } : {}), ...(reporting ? { reporting } : {}) }),
          model: own?.descriptor ?? this.models.descriptor,
          tools: tools.descriptors,
        }),
      },
      modelRegistry: own?.registry ?? this.models.registry(credential),
      toolRegistry: tools.registry,
      // Harbor keeps no compacted context: the chain is cut instead (MAX_CHAINED_TURNS).
      // Older turns' large tool results are trimmed on the way in (2026-12-17; by opencode's rule since 2026-12-18).
      contextResolver: new ElidingContextResolver({ inner: new TurnRepoContextResolver({ turnRepo: repo }), loadPolicy: () => ELISION }),
      // Every tool already answers to Harbor's policy as this agent, and a change to the world
      // outside (a connected app, a new agent) raises its own card for a person: nothing more to ask.
      permissionChecker: { check: async () => ({ required: false }) },
      permissionClassifier: { classify: async () => [] },
      lifecycleBus: new EmitterTurnLifecycleBus(),
      turnEventBus: new TurnEventHub(),
      usageReporter: new NoopUsageReporter(),
      defaultMaxModelCalls: async () => maxModelCalls,
    });
    const turnId = await runtime.createTurn({
      agent: { agentId: agent.id },
      context: input.previousTurnId ? { previousTurnId: input.previousTurnId } : [],
      input: { role: 'user', content: input.input },
      analytics: { useCase: 'copilot_chat', subUseCase: 'space_agent' },
      config: { autoPermission: true, humanAvailable: false, maxModelCalls },
    });
    const execution = runtime.advanceTurn(turnId, undefined, { signal: input.signal });
    // Drained so the loop never waits on a reader; what it is doing is reported by the tools themselves.
    for await (const _event of execution.events) { /* drain */ }
    const outcome = await execution.outcome;
    // What the turn cost in context, one line in the instance's log (2026-12-17, "rowboat harness"
    // in rowboat): model calls, the fullest call's input tokens, how much was read from the
    // provider's cache, the largest tool result. The turn's record keeps it all; this is to see
    // it without a query. scripts/space-agent-context.ts reads the same over stored turns.
    await this.quietly(async () => {
      const { error, ...stats } = turnContextStats(reduceTurn(await repo.read(turnId)));
      env.log('turn', { spaceId: space.id, turnId, ...stats, ...(error ? { error: error.slice(0, 200) } : {}) });
    }, undefined);
    return { turnId, outcome, ownKey: own !== undefined };
  }

  /**
   * One run of a wake-up: a turn told the entry, in no thread, to its end.
   * The worker (wake-ups.ts) owns when, how often and what is recorded; its
   * signal is the run's timeout, and stopping this connector stops the turn.
   */
  async wakeUp(entry: CalendarEntry, signal: AbortSignal): Promise<WakeUpOutcome> {
    return this.unasked(`wake:${entry.id}`, signal, { status: 'cancelled' }, async (stop) => {
      const scene = await this.scene(entry.spaceId);
      if (!scene) return { status: 'cancelled' };
      const names = new Map(scene.members.map((m) => [m.id, m.displayName]));
      const { turnId, outcome, ownKey } = await this.turn(scene, {
        input: wakeMessage({ entry, names, now: new Date().toISOString() }),
        activity: () => {},
        signal: stop,
      });
      if (outcome.status === 'completed') return { status: 'completed', turnId };
      // Stopped by the run's timeout, not by Harbor closing: that is a failure, tried again.
      if (outcome.status === 'cancelled') return signal.aborted ? { status: 'failed', turnId, error: 'I stopped: this took longer than a wake-up may.' } : { status: 'cancelled', turnId };
      if (outcome.status === 'failed') return { status: 'failed', turnId, error: failureLine(outcome.error, outcome.code, ownKey) };
      return { status: 'failed', turnId, error: 'I stopped waiting on something I cannot ask for on a wake-up.' };
    });
  }

  /**
   * One check-in (2026-12-24, check-ins.ts): a turn told what was said in the
   * agent's space since it last looked, in no thread, to its end. The worker owns when; this reads the new messages
   * as the agent, so what it is handed is what it may read. With nothing
   * new from anyone else there is nothing to look at, and no turn runs.
   */
  async checkIn(input: CheckInInput, signal: AbortSignal): Promise<CheckInOutcome> {
    return this.unasked(`check:${input.spaceId}`, signal, { status: 'cancelled' }, async (stop) => {
      const { env } = this;
      const scene = await this.scene(input.spaceId);
      if (!scene) return { status: 'cancelled' };
      // The newest page, so a long silence since the last look hands over what was said lately, not what was said first.
      const page = await env.service.listStream(env.ctx, input.spaceId, { replies: true, limit: CHECK_IN_MESSAGES_MAX });
      const fresh = page.messages.filter((m) => m.offset > input.since && m.offset <= input.upTo && !m.deletedAt);
      if (!fresh.some((m) => m.author.memberId !== scene.agent.id)) return { status: 'nothing' };
      const roots = new Map([...page.threadRoots, ...page.messages.filter((m) => m.threadRoot === undefined)].map((m) => [m.id, m]));
      const { turnId, outcome, ownKey } = await this.turn(scene, {
        input: checkInMessage({
          space: scene.space,
          agentId: scene.agent.id,
          messages: fresh,
          roots,
          // The page was full and all of it new: there is more below it that this does not show.
          earlier: page.hasMore && fresh.length === page.messages.length,
          names: await this.names(scene),
          now: new Date().toISOString(),
        }),
        activity: () => {},
        signal: stop,
      });
      if (outcome.status === 'completed') return { status: 'completed', turnId };
      if (outcome.status === 'cancelled') return signal.aborted ? { status: 'failed', turnId, error: 'the check took longer than it may' } : { status: 'cancelled', turnId };
      if (outcome.status === 'failed') return { status: 'failed', turnId, error: failureLine(outcome.error, outcome.code, ownKey) };
      return { status: 'failed', turnId, error: 'the check stopped waiting on something it cannot ask for' };
    });
  }

  /**
   * A turn nobody asked for, a wake-up's or a check-in's: counted among what
   * is running, so stopping this connector stops it, and stopped by its
   * caller's signal, which is the run's timeout.
   */
  private async unasked<T>(what: string, signal: AbortSignal, cancelled: T, run: (stop: AbortSignal) => Promise<T>): Promise<T> {
    if (this.stopped) return cancelled;
    const abort = new AbortController();
    const stop = () => abort.abort();
    signal.addEventListener('abort', stop, { once: true });
    let settle!: () => void;
    const key = `${what}:${this.ids()}`;
    this.running.set(key, { done: new Promise<void>((resolve) => (settle = resolve)), abort });
    try {
      return await run(abort.signal);
    } finally {
      signal.removeEventListener('abort', stop);
      this.running.delete(key);
      settle();
    }
  }

  /** What the thread said since this agent last heard it, before the trigger, never its own posts. */
  private async unheard(invocation: Invocation, trigger: Message | undefined, deliveredOffset: number | undefined): Promise<Message[]> {
    const { spaceId, threadRootId } = invocation.conversation;
    if (!trigger || trigger.id === threadRootId) return [];
    const after = deliveredOffset ?? 0;
    const page = await this.quietly(() => this.env.service.listThread(this.env.ctx, spaceId, threadRootId, { afterOffset: after, limit: 100 }), undefined);
    if (!page) return [];
    return [page.root, ...page.messages]
      .filter((m) => m.offset > after && m.offset < trigger.offset && m.author.memberId !== this.env.agent.id && !m.deletedAt)
      .slice(-50);
  }

  /** Who wrote what it reads: the space's members, and in a public space its visitors, who are in none (2026-12-25). */
  private async names(scene: Scene): Promise<Map<string, string>> {
    const everyone = scene.space.publicAccess ? await this.quietly(() => this.env.service.listOrgMembers(this.env.ctx), []) : [];
    return Kernel.namesOf([...everyone, ...scene.members]);
  }

  private async report(invocation: Invocation, activity: string): Promise<void> {
    await this.quietly(() => this.env.service.updateInvocation(this.env.ctx, invocation.id, { state: 'working', activity: activity.slice(0, 200) }), undefined);
  }

  private async fail(invocation: Invocation, error: string): Promise<void> {
    await this.quietly(() => this.env.service.updateInvocation(this.env.ctx, invocation.id, { state: 'failed', error: error.slice(0, 1000) }), undefined);
  }

  private async quietly<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.env.log('call failed', { error: (err as Error).message });
      return fallback;
    }
  }
}

/**
 * A failure in words for the thread: the gateway's refusal for credits says so. On the org's own key
 * (2026-12-20) the same refusals are OpenRouter's, about the org's account, and say who can put them right.
 */
function failureLine(error: string, code: string | undefined, ownKey = false): string {
  if (ownKey && /401|403|unauthorized|user not found|invalid.*key|no auth/i.test(error)) return 'I could not run: OpenRouter refused this org’s key. An admin can replace it in the org’s settings.';
  if (/402|credit|insufficient/i.test(error)) {
    return ownKey ? 'I could not run: this org’s OpenRouter account is out of credits.' : 'I could not run: the Rowboat account this agent bills to is out of credits.';
  }
  if (code === MODEL_CALL_LIMIT_ERROR_CODE) return 'I stopped: this took more steps than I am allowed in one turn. Ask me to carry on.';
  return `I could not finish: ${error}`.slice(0, 1000);
}
