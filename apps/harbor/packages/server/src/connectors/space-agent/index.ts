import { TurnRuntime } from '@rowboat/agent-runtime/dist/runtime/runtime.js';
import { TurnRepoContextResolver } from '@rowboat/agent-runtime/dist/runtime/context-resolver.js';
import { EmitterTurnLifecycleBus } from '@rowboat/agent-runtime/dist/runtime/bus.js';
import { TurnEventHub } from '@rowboat/agent-runtime/dist/runtime/event-hub.js';
import { NoopUsageReporter } from '@rowboat/agent-runtime/dist/runtime/usage-reporter.js';
import { SystemClock } from '@rowboat/agent-runtime/dist/runtime/clock.js';
import { MODEL_CALL_LIMIT_ERROR_CODE } from '@rowboat/agent-runtime/dist/turns.js';
import type { CalendarEntry, ConnectorCapabilities, Invocation, Member, Message, ServerFrame, Space, SpaceConnection } from '@rowboat/spaces-protocol';
import { monotonicFactory } from 'ulid';
import { HarborError } from '../../errors.js';
import type { Store } from '../../store.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';
import type { SpaceAgentModels } from './models.js';
import { requestMessage, systemPrompt, wakeMessage } from './prompt.js';
import { spaceAgentTools } from './tools.js';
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
// Wake-ups (2026-12-05, "space agent schedule" in rowboat, Arjun: "I should
// be able to ask the space agent to wake up everyday"): the agent is also
// started by its space's calendar. An entry that `wakesSpaceAgent` starts a
// turn each time it comes up, told the entry's title and description. This
// is the first thing in Harbor that runs on a schedule (spec §7 had
// rejected one), and only this agent gets it: Harbor runs its loop, so
// there is no one to deliver a message to, and a turn can start with
// nothing posted. It is not an Invocation: an invocation is a message's and
// a thread's (its trigger, its conversation), and a wake-up has neither, so
// no thread shows it working and only stopping the connector stops it. Such
// a turn chains to nothing (Arjun: "you shouldn't programatically give it
// history"): the agent reads what it posted and wrote before with its tools.

const LIST_EVERY_MS = 60_000;
const MAX_CHAINED_TURNS = 20;
const MAX_MODEL_CALLS = 50;
const ACTIVITY_EVERY_MS = 5_000;
/** How often the calendar is read for wake-ups that came due. */
const WAKE_EVERY_MS = 30_000;
/**
 * How late a wake-up may still run after Harbor was down over its time: a
 * morning's work is still worth doing at noon, and never twice in a day.
 * An entry due more than once in that time runs once, for its latest time.
 */
const MAX_CATCH_UP_MS = 12 * 60 * 60_000;
/**
 * Where the time the calendar was read through is kept: the connector's own
 * record store, under a name no thread has, so a restart neither repeats a
 * wake-up nor loses one (within MAX_CATCH_UP_MS). Written when a wake-up
 * starts, not on every read: nothing started since it was written, so
 * everything after it is still owed, and a deployment's many idle agents
 * each cost one read every tick and no write.
 */
const WAKE_RECORD = 'wake-ups';

interface ThreadRecord {
  lastTurnId?: string;
  chained?: number;
  /** The last offset this agent was told about, so the next turn hears only what is new. */
  deliveredOffset?: number;
}

interface WakeRecord {
  /** Every wake-up that started before this instant has been run or let go. */
  through: string;
}

/** What a turn needs to know of the space, read fresh for each one. */
interface Scene {
  space: Space;
  members: Member[];
  connections: SpaceConnection[];
  owner: Member | undefined;
  /** The agent as it is now: its owner may have renamed it or changed its instructions since its connector started. */
  agent: Member;
}

export function spaceAgentPlatform(store: Store, models: SpaceAgentModels, options: { pollMs?: number; wakeMs?: number } = {}): ConnectorPlatform {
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
  private waking = false;
  /** The agent's one space, found once: the switch is the only way in or out, and off stops this connector. */
  private wakeSpaceId: string | undefined;
  /** How far the calendar has been read for wake-ups; from WAKE_RECORD on the first read. */
  private wokenThrough: number | undefined;

  constructor(
    private readonly env: ConnectorEnv,
    private readonly store: Store,
    private readonly models: SpaceAgentModels,
    private readonly options: { pollMs?: number; wakeMs?: number },
  ) {}

  start(): this {
    this.unsubscribe = this.env.subscribe((frame) => this.onFrame(frame));
    void this.boot();
    this.timers.push(setInterval(() => void this.list(), LIST_EVERY_MS));
    this.timers.push(setInterval(() => void this.wake(), this.options.wakeMs ?? WAKE_EVERY_MS));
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
    // At once, so the wake-ups a restart ran over are caught up without waiting a tick.
    await this.wake();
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

    const record = ((await env.thread.get(spaceId, threadRootId)) ?? {}) as ThreadRecord;
    const scene = await this.scene(spaceId);
    if (!scene) return this.fail(invocation, 'I am not in this space any more.');
    const names = new Map(scene.members.map((m) => [m.id, m.displayName]));

    const trigger = await this.quietly(() => env.service.getMessage(env.ctx, spaceId, invocation.trigger.messageId), undefined);
    const context = await this.unheard(invocation, trigger, record.deliveredOffset);

    let lastActivity = 0;
    const chained = record.lastTurnId && (record.chained ?? 0) < MAX_CHAINED_TURNS;
    const { turnId, outcome } = await this.turn(scene, {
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
    if (outcome.status === 'failed') return this.fail(invocation, failureLine(outcome.error, outcome.code));
    // Suspended: no tool of this agent waits on a person inside the loop, so this is not expected.
    return this.fail(invocation, 'I stopped waiting on something I cannot ask for here. Mention me again.');
  }

  private async scene(spaceId: string): Promise<Scene | undefined> {
    const { env } = this;
    const space = (await env.service.listSpaces(env.ctx)).find((s) => s.id === spaceId);
    if (!space) return undefined;
    const members = await env.service.listMembers(env.ctx, spaceId);
    const connections = await this.quietly(async () => (await env.service.listSpaceConnections(env.ctx, spaceId)).connections, []);
    const owner = env.agent.ownerId ? members.find((m) => m.id === env.agent.ownerId) : undefined;
    return { space, members, connections, owner, agent: members.find((m) => m.id === env.agent.id) ?? env.agent };
  }

  /** One turn of the loop, run to its end: a mention's in its thread, or a wake-up's in none. */
  private async turn(
    scene: Scene,
    input: { threadRootId?: string; input: string; previousTurnId?: string; activity(line: string): void; signal: AbortSignal },
  ): Promise<{ turnId: string; outcome: Awaited<ReturnType<TurnRuntime['advanceTurn']>['outcome']> }> {
    const { env } = this;
    const { space, members, connections, owner, agent } = scene;
    const tools = spaceAgentTools({
      env,
      spaceId: space.id,
      ...(input.threadRootId ? { threadRootId: input.threadRootId } : {}),
      ...(this.options.pollMs !== undefined ? { pollMs: this.options.pollMs } : {}),
      activity: input.activity,
    });
    const repo = new StoreTurnRepo(this.store, space.id);
    const credential = await env.credential().catch(() => undefined);
    const runtime = new TurnRuntime({
      turnRepo: repo,
      idGenerator: { next: async () => this.ids() },
      clock: new SystemClock(),
      agentResolver: {
        resolve: async () => ({
          agentId: agent.id,
          systemPrompt: systemPrompt({ agent, space, orgName: env.service.org.name, members, connections, ...(owner ? { owner } : {}) }),
          model: this.models.descriptor,
          tools: tools.descriptors,
        }),
      },
      modelRegistry: this.models.registry(credential),
      toolRegistry: tools.registry,
      // Harbor keeps no compacted context: the chain is cut instead (MAX_CHAINED_TURNS).
      contextResolver: new TurnRepoContextResolver({ turnRepo: repo }),
      // Every tool already answers to Harbor's policy as this agent, and a change to the world
      // outside (a connected app, a new agent) raises its own card for a person: nothing more to ask.
      permissionChecker: { check: async () => ({ required: false }) },
      permissionClassifier: { classify: async () => [] },
      lifecycleBus: new EmitterTurnLifecycleBus(),
      turnEventBus: new TurnEventHub(),
      usageReporter: new NoopUsageReporter(),
      defaultMaxModelCalls: async () => MAX_MODEL_CALLS,
    });
    const turnId = await runtime.createTurn({
      agent: { agentId: agent.id },
      context: input.previousTurnId ? { previousTurnId: input.previousTurnId } : [],
      input: { role: 'user', content: input.input },
      analytics: { useCase: 'copilot_chat', subUseCase: 'space_agent' },
      config: { autoPermission: true, humanAvailable: false, maxModelCalls: MAX_MODEL_CALLS },
    });
    const execution = runtime.advanceTurn(turnId, undefined, { signal: input.signal });
    // Drained so the loop never waits on a reader; what it is doing is reported by the tools themselves.
    for await (const _event of execution.events) { /* drain */ }
    return { turnId, outcome: await execution.outcome };
  }

  /**
   * Starts the wake-ups that came due since the calendar was last read. The
   * mark moves before anything runs: a turn that dies with Harbor is not run
   * again, as a mention's is not (boot), since it may have half-acted.
   */
  private async wake(): Promise<void> {
    if (this.stopped || this.waking) return;
    this.waking = true;
    const { env } = this;
    try {
      this.wakeSpaceId ??= (await env.service.listSpaces(env.ctx)).find((s) => s.agentId === env.agent.id)?.id;
      const spaceId = this.wakeSpaceId;
      if (!spaceId) return;
      const now = Date.now();
      const mark = () => env.thread.put(spaceId, WAKE_RECORD, { through: new Date(now).toISOString() } satisfies WakeRecord);
      if (this.wokenThrough === undefined) {
        const record = (await env.thread.get(spaceId, WAKE_RECORD)) as WakeRecord | undefined;
        // The first look owes nothing: only what starts from here on is a wake-up.
        if (!record) await mark();
        this.wokenThrough = record ? Date.parse(record.through) : now;
      }
      const from = Math.max(this.wokenThrough, now - MAX_CATCH_UP_MS);
      if (!(from < now)) return;
      const { entries, occurrences } = await env.service.listCalendarEntries(env.ctx, spaceId, { from: new Date(from).toISOString(), to: new Date(now).toISOString() });
      // The read answers what overlaps the range; a wake-up is owed only for a start inside it, and once however many it missed.
      const due = entries.filter((entry) => entry.wakesSpaceAgent && !entry.deletedAt && occurrences.some((o) => o.entryId === entry.id && Date.parse(o.start) >= from));
      if (due.length > 0) await mark();
      this.wokenThrough = now;
      for (const entry of due) {
        // Still at the last one: this time is let go rather than run beside it.
        if (!this.running.has(wakeKey(entry))) this.startWake(spaceId, entry);
      }
    } catch (err) {
      env.log('reading the calendar for wake-ups failed', { error: (err as Error).message });
    } finally {
      this.waking = false;
    }
  }

  private startWake(spaceId: string, entry: CalendarEntry): void {
    const abort = new AbortController();
    const done = (async () => {
      const scene = await this.scene(spaceId);
      // An archived space refuses every write, so the turn could only spend its owner's credits.
      if (!scene || scene.space.archived) return;
      const names = new Map(scene.members.map((m) => [m.id, m.displayName]));
      const { outcome } = await this.turn(scene, {
        input: wakeMessage({ entry, names, now: new Date().toISOString() }),
        activity: () => {},
        signal: abort.signal,
      });
      // No one is waiting and there is no thread to say it in: a wake-up that failed is in the log only.
      if (outcome.status === 'failed') this.env.log('wake-up failed', { entry: entry.id, error: failureLine(outcome.error, outcome.code) });
    })()
      .catch((err) => this.env.log('wake-up failed unexpectedly', { entry: entry.id, error: (err as Error).message }))
      .finally(() => this.running.delete(wakeKey(entry)));
    this.running.set(wakeKey(entry), { done, abort });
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

/** A wake-up among the running turns, which are otherwise keyed by invocation id. */
function wakeKey(entry: CalendarEntry): string {
  return `wake:${entry.id}`;
}

/** A failure in words for the thread: the gateway's refusal for credits says so. */
function failureLine(error: string, code: string | undefined): string {
  if (/402|credit|insufficient/i.test(error)) return 'I could not run: the Rowboat account this agent bills to is out of credits.';
  if (code === MODEL_CALL_LIMIT_ERROR_CODE) return 'I stopped: this took more steps than I am allowed in one turn. Ask me to carry on.';
  return `I could not finish: ${error}`.slice(0, 1000);
}
