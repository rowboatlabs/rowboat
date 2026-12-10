import type { ConnectorCapabilities, Invocation, InvocationOption, InvocationUpdate, ServerFrame } from '@rowboat/spaces-protocol';
import { backgroundWork, eventUuid, lifecycleEvent, type BackgroundWork } from './background.js';
import { HarborError } from '../../errors.js';
import type { ConnectorEnv, RunningConnector } from '../platforms.js';
import { CODING_AGENTS, ReplicasError, THINKING_LEVELS, type AgentEvent, type ReplicasApi, type ReplicasEnvironment, type ReplicasImage } from './api.js';
import { attachmentLinks, environmentTag, requestMarker } from '../common/prompt.js';
import { requestPrompt, sleep } from '../common/request.js';
import { activityOf, failureOf } from '../common/agent-events.js';

// The Replicas connector (spec §8 Connectors, 2026-09-30): one per agent whose
// connection is `replicas`, run by Harbor (connectors/host.ts). A client of the
// agent contract in-process, on its agent's own frames and the one-minute list.
//
// One Rowboat thread is one Replicas workspace and chat: the first mention
// creates the workspace, and later ones send into the same chat. Everything
// after a send is driven by the workspace's event stream (Replicas's SSE),
// with its history as the backstop when the stream drops or Harbor restarts.
// The per-thread record (agent_connection_threads) says what the workspace
// has heard and what is in flight, so a restart settles every working
// invocation without sending anything twice (spec §8 Invocations are durable).
//
// Steering (spec §8, 2026-12-05): a message Harbor delivers with `steers` while
// the thread's turn runs is sent into the same chat, and Replicas adds it to
// that turn. Claude Code reads it at its next tool call, Codex at once, and the
// turn still ends once, answering both (checked live for those two, the only
// kinds that declare it). One that reaches Replicas after its turn ended runs
// there as its own turn, and is followed like any other.
//
// Stop (spec §8, 2026-12-05): interrupting the thread's chat ends its turn,
// and Replicas drops whatever waits in the chat's queue, corrections included.
// The turn's end then reports cancelled. Replicas reports an interrupted turn
// as complete, and sends `chat.interrupted` before it (Codex) or after it
// (Claude Code), so the stop this asked for is what says cancelled.
//
// One note and one limit:
// - Spaces tools inside Replicas: the owner adds our MCP server to the
//   Replicas environment by hand (the Agents dialog shows how). Since
//   2026-12-10 it uses Replicas's workspace identity, not a key: Harbor
//   (identity.ts) acts as the agent whose record here names the workspace, so
//   agents sharing an environment each act as themselves, and workspaces
//   started outside Rowboat get nothing. The record must name the workspace
//   before its agent calls Spaces: it is saved as soon as Replicas answers
//   the create, well before the workspace boots.
// - One Harbor instance: two would both run this connector and could act on
//   the same invocation. The ownership lease that fixes it is on the list in
//   SPEC.md §4 "Running more than one instance".

/** What a turn that posted nothing in Spaces ends with: what to check, for whoever sees it. */
export const SILENT_TURN = 'Finished without posting a reply in Spaces. Check that this agent’s Replicas environment has the rowboat MCP server set to Workspace identity, and no ROWBOAT_AGENT_KEY from another agent.';

const LIST_EVERY_MS = 60_000;
const CAPABILITIES_EVERY_MS = 10 * 60_000;
/** Report working at least this often: Harbor fails a silent turn after 30 minutes. */
const HEARTBEAT_MS = 4 * 60_000;
const ACTIVITY_EVERY_MS = 5_000;
/**
 * How long the connector waits without an event about its own chat before
 * checking the chat and its history directly. A turn can finish before the
 * stream connects (a new workspace refuses the stream while it boots, and a
 * short turn is over in seconds), and Replicas keeps the stream busy with
 * events about other things, so only events about this chat count (found
 * live 2026-10-01). `startWithinMs` is how long a chat with nothing running
 * may go without showing this request before it counts as never started, as
 * Conductor's does (2026-12-10): reports that it is working keep Harbor's own
 * thirty-minute limit away, so the wait needs an end here. Tests shorten all three.
 */
export interface FollowTiming {
  quietMs: number;
  tickMs: number;
  startWithinMs: number;
}
const DEFAULT_TIMING: FollowTiming = { quietMs: 20_000, tickMs: 5_000, startWithinMs: 20 * 60_000 };
/** Reading back through a chat's history for a request: a page (Replicas ends one at about 4 MB, so often far fewer events; live 2026-12-10), and the most pages. */
const HISTORY_PAGE = 500;
const MAX_HISTORY_PAGES = 40;
/** How far Replicas's clock may be from Harbor's when history older than a request is ruled out. */
const CLOCK_MARGIN_MS = 10 * 60_000;
/** How long Replicas trouble is retried before the invocation fails. */
const RETRY_FOR_MS = 5 * 60_000;
/** Coding agents whose steering and Stop through Replicas were checked live (2026-12-05); the others keep queueing and offer no Stop. */
const CHECKED_LIVE = new Set(['claude', 'codex']);
/** How long a correction waits for its turn to reach Replicas (a create returns at once) before it queues behind it. */
const TURN_SENT_WITHIN_MS = 30_000;
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const MAX_IMAGES = 10;
const MAX_IMAGE_BYTES = 20 * 1024 * 1024;
/** Which coding agents Replicas lists models for (GET /v1/agents/{agent}/models); Muse Code's two are documented. */
const LISTS_MODELS = new Set(['claude', 'codex', 'opencode', 'pi']);
const MUSE_MODELS = [{ id: 'muse-spark-1.3', name: 'Muse Spark 1.3' }, { id: 'muse-spark-1.2', name: 'Muse Spark 1.2' }];
const LEVEL_LABELS: Record<string, string> = { low: 'Low', medium: 'Medium', high: 'High', xhigh: 'Extra high', max: 'Max', ultra: 'Ultra', ultracode: 'Ultracode' };
/** Thinking levels a coding agent takes: `ultra` is Codex's and Muse Code's, `ultracode` Claude Code's (Replicas's OpenAPI). */
function levelsFor(codingAgent: string): string[] {
  return THINKING_LEVELS.filter((level) => (level === 'ultra' ? codingAgent === 'codex' || codingAgent === 'muse' : level === 'ultracode' ? codingAgent === 'claude' : true));
}
/** A workspace in Replicas's app: undocumented, confirmed live 2026-09-30 (a direct link opens it for anyone in the Replicas org). */
const workspaceLink = (workspaceId: string) => `https://app.replicas.dev/workspace/${encodeURIComponent(workspaceId)}`;

/** The connector's record for one thread (agent_connection_threads.data). */
export interface ThreadRecord {
  workspaceId?: string;
  chatId?: string;
  environmentId?: string;
  /** The offset of the newest thread message the workspace has heard; its context starts after it. */
  deliveredOffset?: number;
  /** Most recent delivery. Recovery uses it only for the matching working invocation. */
  turn?: {
    invocationId: string;
    triggerMessageId: string;
    /** True from just before the call to Replicas until it returned: a restart in between must check. */
    sending: boolean;
    background?: BackgroundWork;
    /** Replicas's id for the message (a send returns it; a create's first turn has none). */
    replicasMessageId?: string;
  };
}

export class ReplicasConnector implements RunningConnector {
  private readonly running = new Map<string, Promise<void>>();
  /** What this run took on. A working invocation at boot that it did not take on is from before a restart. */
  private readonly takenOn = new Set<string>();
  private readonly aborts = new Set<AbortController>();
  private readonly timers: NodeJS.Timeout[] = [];
  /** Invocations someone asked to stop: each ends cancelled. */
  private readonly stops = new Set<string>();
  /** Those whose chat Replicas was told to interrupt. */
  private readonly interrupted = new Set<string>();
  /** The record each followed invocation's turn is read from: a stop interrupts its chat. */
  private readonly followed = new Map<string, ThreadRecord>();
  /** Each thread's record changes one at a time: a correction writes to it while its turn runs. */
  private readonly writing = new Map<string, Promise<unknown>>();
  private unsubscribe: (() => void) | undefined;
  private stopped = false;
  /** Ends every retry wait at once when the connector stops. */
  private readonly stopping = new AbortController();
  private declared = '';
  private readonly timing: FollowTiming;

  constructor(
    private readonly env: ConnectorEnv,
    private readonly api: () => Promise<ReplicasApi>,
    timing: Partial<FollowTiming> = {},
  ) {
    this.timing = { ...DEFAULT_TIMING, ...timing };
  }

  start(): this {
    this.unsubscribe = this.env.subscribe((frame) => this.onFrame(frame));
    void this.boot();
    this.timers.push(setInterval(() => void this.list(), LIST_EVERY_MS));
    this.timers.push(setInterval(() => void this.declare(), CAPABILITIES_EVERY_MS));
    return this;
  }

  async stop(): Promise<void> {
    this.stopped = true;
    this.stopping.abort();
    this.unsubscribe?.();
    for (const timer of this.timers) clearInterval(timer);
    for (const abort of this.aborts) abort.abort();
    await Promise.allSettled([...this.running.values()]);
  }

  // --- intake -------------------------------------------------------------------------

  private async boot(): Promise<void> {
    await this.declare();
    // Settle what a previous run acknowledged (spec §8), then pick up what waits.
    // A live frame can deliver one first; by the time this list returns, it is working, but it is
    // this run's own turn, not one to settle (sending it again would answer it twice).
    for (const invocation of await this.safe(() => this.env.service.listAgentInvocations(this.env.ctx), [])) {
      if (invocation.state === 'working' && !this.takenOn.has(invocation.id)) {
        // A folded correction is in its turn already, and Harbor settles it with that turn.
        if (invocation.foldedAt) continue;
        if (invocation.stopRequested) this.stops.add(invocation.id);
        this.track(invocation.id, () => (invocation.steers ? this.recoverCorrection(invocation) : this.recover(invocation)));
      } else if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private onFrame(frame: ServerFrame): void {
    if (frame.kind === 'invocation') this.intake(frame.invocation);
    else if (frame.kind === 'invocation_stop') void this.stopInvocation(frame.invocationId);
  }

  private async list(): Promise<void> {
    for (const invocation of await this.safe(() => this.env.service.listAgentInvocations(this.env.ctx), [])) {
      if (invocation.state === 'pending') this.intake(invocation);
    }
  }

  private intake(invocation: Invocation): void {
    if (this.stopped || invocation.state !== 'pending' || this.running.has(invocation.id)) return;
    this.takenOn.add(invocation.id);
    this.track(invocation.id, async () => {
      try {
        await this.env.service.acknowledgeInvocation(this.env.ctx, invocation.id, invocation.steers);
      } catch {
        // Cancelled on its way, or someone else took it; or a correction whose turn ended first,
        // which Harbor delivers again as a turn of its own.
        return;
      }
      if (invocation.answers) return this.answerToQuestion(invocation);
      await this.react(invocation, '👀');
      if (invocation.steers) return this.correct(invocation);
      await this.run(invocation);
    });
  }

  private track(id: string, work: () => Promise<void>): void {
    const done = work()
      .catch((err) => this.env.log('invocation failed unexpectedly', { id, error: (err as Error).message }))
      .finally(() => {
        this.running.delete(id);
        this.stops.delete(id);
        this.interrupted.delete(id);
        this.followed.delete(id);
      });
    this.running.set(id, done);
  }

  /**
   * Stop (spec §8): interrupt the thread's chat once the turn is in Replicas
   * (before that, the turn is never sent); the turn's end reports cancelled.
   * One that waits on a person has nothing running, so it ends now.
   */
  private async stopInvocation(invocationId: string): Promise<void> {
    if (!this.running.has(invocationId)) {
      const mine = (await this.safe(() => this.env.service.listAgentInvocations(this.env.ctx), [])).find((i) => i.id === invocationId);
      if (mine?.state === 'waiting') await this.report(mine, { state: 'cancelled' });
      // A working one this run has not picked up yet carries stopRequested when it does.
      return;
    }
    this.stops.add(invocationId);
    const followed = this.followed.get(invocationId);
    if (followed) await this.interrupt(invocationId, followed);
  }

  /**
   * Ask Replicas to interrupt a stopped invocation's chat, once it takes: asked
   * again while it refuses or had nothing running (a workspace still booting
   * runs the turn later, and that is the moment to stop it).
   */
  private async interrupt(invocationId: string, record: ThreadRecord): Promise<void> {
    if (!this.stops.has(invocationId) || this.interrupted.has(invocationId) || !record.workspaceId || !record.chatId) return;
    const done = await this.safe(async () => (await this.api()).interrupt(record.workspaceId!, record.chatId!), false);
    if (done) this.interrupted.add(invocationId);
  }

  private async cancelled(invocation: Invocation): Promise<void> {
    await this.report(invocation, { state: 'cancelled' });
  }

  // --- one invocation --------------------------------------------------------------------

  private async run(invocation: Invocation, chosenEnvironment?: string): Promise<void> {
    const { spaceId, threadRootId } = invocation.conversation;
    let record = await this.record(spaceId, threadRootId);
    let environmentId = record.environmentId;
    if (!record.workspaceId) {
      const resolved = chosenEnvironment ?? (await this.chooseEnvironment(invocation));
      if (!resolved) return; // asked the person; their answer resumes it
      environmentId = resolved;
    }
    if (this.stops.has(invocation.id)) return this.cancelled(invocation);
    await this.report(invocation, { state: 'working', activity: record.workspaceId ? 'Sending to Replicas' : 'Starting a workspace' });
    const images = await this.images(invocation);
    const planMode = invocation.options?.plan_first === true;
    // Model and effort, as picked in the composer or the owner's defaults (2026-10-08); unpicked is Replicas's default.
    const picks = {
      ...(typeof invocation.options?.model === 'string' ? { model: invocation.options.model } : {}),
      ...(typeof invocation.options?.effort === 'string' ? { thinkingLevel: invocation.options.effort } : {}),
    };

    record = { ...record, ...(environmentId ? { environmentId } : {}), turn: { invocationId: invocation.id, triggerMessageId: invocation.trigger.messageId, sending: true } };
    await this.save(spaceId, threadRootId, record);
    const sent = await this.withReplicas(invocation, async (api) => {
      if (record.workspaceId) {
        try {
          const message = await requestPrompt(this.env, invocation, record.chatId ? record.deliveredOffset : undefined);
          const { messageId, chatId } = await api.send(record.workspaceId, { ...(record.chatId ? { chatId: record.chatId } : {}), message, planMode, ...picks, images });
          return { workspaceId: record.workspaceId, chatId: chatId ?? record.chatId, messageId: messageId ?? undefined };
        } catch (err) {
          if (!(err instanceof ReplicasError && err.gone)) throw err;
          // Replicas deleted the idle workspace (30 days): start a new one for the thread.
          this.env.log('workspace gone; replacing it', { workspaceId: record.workspaceId });
        }
      }
      const message = await requestPrompt(this.env, invocation, undefined);
      const workspace = await api.create({ name: `spaces-${threadRootId}`, environmentId: environmentId!, codingAgent: this.codingAgent(), message, planMode, ...picks, images });
      return { workspaceId: workspace.id, chatId: undefined, messageId: undefined };
    });
    if (!sent) return;
    record = {
      ...record,
      workspaceId: sent.workspaceId,
      ...(sent.chatId ? { chatId: sent.chatId } : sent.workspaceId !== record.workspaceId ? { chatId: undefined } : {}),
      deliveredOffset: await this.offsetOf(spaceId, invocation.trigger.messageId),
      turn: { ...record.turn!, sending: false, ...(sent.messageId ? { replicasMessageId: sent.messageId } : {}) },
    };
    await this.save(spaceId, threadRootId, record);
    await this.follow(invocation, record);
  }

  /** The composer's pick, or the one the message names, or the only environment, or ask the thread (the invocation then waits). */
  private async chooseEnvironment(invocation: Invocation): Promise<string | undefined> {
    const environments = await this.withReplicas(invocation, (api) => api.environments());
    if (!environments) return undefined;
    if (environments.length === 0) {
      await this.fail(invocation, 'This Replicas account has no environments yet: add one on replicas.dev, then mention me again.');
      return undefined;
    }
    const picked = invocation.options?.environment;
    if (typeof picked === 'string' && environments.some((e) => e.id === picked)) return picked;
    const named = environmentTag(invocation.trigger.body);
    if (named) {
      const match = environments.find((e) => e.name.toLowerCase() === named.toLowerCase() || e.id === named);
      if (match) return match.id;
      await this.ask(invocation, environments, named);
      return undefined;
    }
    if (environments.length === 1) return environments[0]!.id;
    await this.ask(invocation, environments);
    return undefined;
  }

  private async ask(invocation: Invocation, environments: ReplicasEnvironment[], unknown?: string): Promise<void> {
    const names = environments.map((e) => e.name).join(', ');
    const example = environments.reduce((a, b) => (b.name.length < a.name.length ? b : a)).name;
    const lead = unknown ? `I don't see an environment called "${unknown}". ` : '';
    const reply = invocation.where.spaceKind === 'direct' ? 'Reply' : `Reply mentioning @${this.env.agent.displayName}`;
    await this.env.service.postMessage(this.env.ctx, invocation.conversation.spaceId, {
      body: `${lead}Which Replicas environment should I use? ${reply} with one of: ${names}. Next time, you can name it in your message: [env:${example}].`,
      threadRoot: invocation.conversation.threadRootId,
      actingMode: 'direct',
    });
    await this.report(invocation, { state: 'waiting', activity: `Which environment? ${names}`.slice(0, 200) });
  }

  /** A reply to "which environment?": delivered at once as an answer to the waiting invocation. */
  private async answerToQuestion(answer: Invocation): Promise<void> {
    await this.report(answer, { state: 'done' });
    const waiting = (await this.safe(() => this.env.service.listAgentInvocations(this.env.ctx), [])).find((i) => i.id === answer.answers);
    if (!waiting || waiting.state !== 'waiting') return;
    const environments = await this.withReplicas(waiting, (api) => api.environments());
    if (!environments) return;
    const text = answer.trigger.body.replace(/\[@[^\]]*\]\(#member:[^)]*\)/g, ' ').trim().toLowerCase();
    const chosen =
      environments.find((e) => e.name.toLowerCase() === text || e.id.toLowerCase() === text) ??
      (environments.filter((e) => text.includes(e.name.toLowerCase())).length === 1 ? environments.find((e) => text.includes(e.name.toLowerCase())) : undefined);
    if (!chosen) return this.ask(waiting, environments, text.slice(0, 60));
    await this.report(waiting, { state: 'working', activity: 'Starting a workspace' });
    // Under its own id, so a stop finds it running.
    this.track(waiting.id, () => this.run(waiting, chosen.id));
  }

  // --- steering ------------------------------------------------------------------------------

  /**
   * A message that steers the thread's running turn: sent into its chat with
   * what the chat has not heard, as a follow-up is. Replicas answers `steered`
   * and adds it to the turn; one it only queued is steered by asking. One sent
   * after the turn ended there starts a turn of its own, which this follows.
   */
  private async correct(correction: Invocation): Promise<void> {
    const { spaceId, threadRootId } = correction.conversation;
    let record = await this.turnInReplicas(correction);
    const chatId = record && (record.chatId ?? (await this.safe(async () => this.chatFor(await this.api(), record!.workspaceId!), undefined)));
    // Its turn never reached Replicas: it waits for that turn to end, then runs as its own.
    if (!record || !chatId) return this.report(correction, { state: 'queued', steers: correction.steers! });
    const workspaceId = record.workspaceId!;
    const message = await requestPrompt(this.env, correction, record.deliveredOffset, true);
    const images = await this.images(correction);
    const sent = await this.withReplicas(correction, async (api) => {
      const { status, messageId } = await api.send(workspaceId, { chatId, message, images });
      const folded = status === 'steered' || (status === 'queued' && messageId !== null && (await api.steer(workspaceId, chatId, messageId)));
      return { folded, messageId: messageId ?? undefined };
    });
    if (!sent) return; // failed already
    const offset = await this.offsetOf(spaceId, correction.trigger.messageId);
    record = await this.patch(spaceId, threadRootId, (r) => ({
      ...r,
      chatId,
      ...(offset !== undefined && offset > (r.deliveredOffset ?? -1) ? { deliveredOffset: offset } : {}),
    }));
    if (sent.folded) return this.report(correction, { state: 'working', folded: true });
    await this.follow(correction, ownTurn(record, correction, sent.messageId));
  }

  /** The thread's record once the turn this corrects is in Replicas; undefined when it does not get there in time. */
  private async turnInReplicas(correction: Invocation): Promise<ThreadRecord | undefined> {
    const { spaceId, threadRootId } = correction.conversation;
    const giveUpAt = Date.now() + TURN_SENT_WITHIN_MS;
    while (!this.stopped) {
      const record = await this.record(spaceId, threadRootId);
      if (record.workspaceId && record.turn && record.turn.invocationId === correction.steers && !record.turn.sending) return record;
      if (Date.now() > giveUpAt) return undefined;
      await sleep(250, this.stopping.signal);
    }
    return undefined;
  }

  /**
   * A correction claimed before a restart (spec §8): still in Replicas's
   * queue, heard in the chat, or never sent. Its marker says which. Heard
   * while its turn is still live means in that turn; heard after it means a
   * turn of its own, which this follows. Never sent, it goes back to Harbor's
   * queue and runs after its turn.
   */
  private async recoverCorrection(correction: Invocation): Promise<void> {
    const record = await this.record(correction.conversation.spaceId, correction.conversation.threadRootId);
    const { workspaceId, chatId } = record;
    const marker = requestMarker(correction.trigger.messageId);
    const where = !workspaceId || !chatId
      ? 'never'
      : await this.withReplicas(correction, async (api) => {
          const queued = (await api.queue(workspaceId, chatId)).find((m) => m.message.includes(marker));
          if (queued) return queued.steered || (await api.steer(workspaceId, chatId, queued.id)) ? 'folded' : 'own';
          return (await this.turnFromHistory(api, record, correction)) ? 'heard' : 'never';
        });
    if (where === undefined) return; // failed already
    if (where === 'never') return this.report(correction, { state: 'queued', steers: correction.steers! });
    const target = (await this.safe(() => this.env.service.listAgentInvocations(this.env.ctx), [])).find((i) => i.id === correction.steers);
    if (where === 'folded' || (where === 'heard' && target?.state === 'working')) return this.report(correction, { state: 'working', folded: true });
    await this.follow(correction, ownTurn(record, correction));
  }

  // --- following the work ------------------------------------------------------------------

  /** Follow the thread's chat on the workspace's event stream until its turn ends, then finish. */
  private async follow(invocation: Invocation, record: ThreadRecord): Promise<void> {
    const events: AgentEvent[] = [];
    let started = false;
    /** The chat's history has shown this request begun: not looked for again. */
    let begun = !!record.turn?.background;
    let idleSince: number | undefined;
    let lastReport = Date.now();
    let lastActivity = '';
    let lastActivityAt = 0;
    let backoff = 1_000;
    const deadline = () => Date.now() + RETRY_FOR_MS;
    let giveUpAt = deadline();
    // Whether it is over, from the chat itself. With nothing running there for `startWithinMs` and no sign of this
    // request, it is: ended, if the stream said it started, else it never will.
    const check = async (api: ReplicasApi): Promise<'finished' | 'never started' | undefined> => {
      const now = await this.meanwhile(api, invocation, record, begun);
      if (now === 'finished') return now;
      if (now === 'running') started = begun = true;
      idleSince = now === 'idle' ? (idleSince ?? Date.now()) : undefined;
      if (idleSince === undefined || Date.now() - idleSince < this.timing.startWithinMs) return undefined;
      return started ? 'finished' : 'never started';
    };
    const link = workspaceLink(record.workspaceId!);
    const settle = async (interrupted = false): Promise<boolean> => {
      const work = await this.finish(invocation, record, events, interrupted);
      if (!work) return true;
      started = begun = true;
      if (work.through && work.through !== record.turn?.background?.through && record.turn) {
        await this.patch(invocation.conversation.spaceId, invocation.conversation.threadRootId, r =>
          r.turn?.invocationId === invocation.id ? { ...r, turn: { ...r.turn, background: work } } : r);
        record = { ...record, turn: { ...record.turn, background: work } };
        events.length = 0;
      }
      const activity = work.tasks[0]?.description || 'Handling the background task result';
      if (activity !== lastActivity) {
        lastActivity = activity;
        await this.report(invocation, { state: 'working', activity, link });
      }
      return false;
    };

    this.followed.set(invocation.id, record);
    await this.report(invocation, { state: 'working', activity: 'Working in Replicas', link });
    // Stopped before its turn reached Replicas: interrupt it now (and again below until Replicas takes it).
    await this.interrupt(invocation.id, record);
    while (!this.stopped) {
      const abort = new AbortController();
      this.aborts.add(abort);
      // The last word about this thread's chat; silence past `quietMs` means check the chat directly.
      let lastOursAt = Date.now();
      let checking = false;
      let overMeanwhile: 'finished' | 'never started' | undefined;
      const tick = setInterval(() => {
        void this.interrupt(invocation.id, record);
        if (Date.now() - lastReport >= HEARTBEAT_MS) {
          lastReport = Date.now();
          void this.report(invocation, { state: 'working', activity: lastActivity || 'Working in Replicas', link });
        }
        if (checking || Date.now() - lastOursAt < this.timing.quietMs) return;
        checking = true;
        void (async () => {
          try {
            overMeanwhile = await check(await this.api());
            if (overMeanwhile) abort.abort();
          } catch {
            // the stream loop deals with Replicas trouble
          } finally {
            lastOursAt = Date.now();
            checking = false;
          }
        })();
      }, this.timing.tickMs);
      try {
        const api = await this.api();
        // What happened while no stream was open shows in the chat's state and history.
        const how = await check(api);
        if (how === 'never started') return this.neverStarted(invocation);
        if (how === 'finished' && await settle()) return;
        giveUpAt = deadline(); // Replicas answered: trouble so far is over
        for await (const event of api.events(record.workspaceId!, abort.signal)) {
          backoff = 1_000;
          giveUpAt = deadline();
          const payload = event.payload ?? {};
          const chatId = typeof payload.chatId === 'string' ? payload.chatId : undefined;
          if (!chatId) continue;
          if (!record.chatId && (event.type === 'chat.turn.accepted' || event.type === 'chat.turn.started')) {
            // A new workspace's chat for this coding agent is this thread's (Replicas adds others, such as "Relay").
            const ours = await this.chatFor(api, record.workspaceId!);
            if (ours === chatId) {
              record = { ...record, chatId };
              this.followed.set(invocation.id, record);
              await this.patch(invocation.conversation.spaceId, invocation.conversation.threadRootId, (r) => ({ ...r, chatId }));
            }
          }
          if (chatId !== record.chatId) continue;
          lastOursAt = Date.now();
          idleSince = undefined; // something runs there, if only what this waits behind
          if (event.type === 'chat.interrupted' && this.stops.has(invocation.id)) return this.cancelled(invocation);
          if (event.type === 'chat.turn.started') {
            const ours = !record.turn?.replicasMessageId || payload.messageId === record.turn.replicasMessageId;
            if (ours) started = true;
            if (ours) await this.interrupt(invocation.id, record);
          } else if (event.type === 'chat.turn.delta' && started) {
            const agentEvent = payload.event as AgentEvent | undefined;
            if (!agentEvent) continue;
            if (lifecycleEvent(agentEvent)) events.push(agentEvent);
            const activity = activityOf(this.env.agent.agentKind ?? '', agentEvent);
            if (activity && activity !== lastActivity && Date.now() - lastActivityAt >= ACTIVITY_EVERY_MS) {
              lastActivity = activity;
              lastActivityAt = lastReport = Date.now();
              await this.report(invocation, { state: 'working', activity, link });
            }
          } else if (event.type === 'chat.turn.completed' && started && payload.processing !== true) {
            if (await settle(payload.isComplete === false)) return;
          }
        }
      } catch (err) {
        if (this.stopped) return;
        if (err instanceof ReplicasError && err.rejectsKey) return this.keyRejected(invocation, err);
        if (err instanceof ReplicasError && err.gone) return this.fail(invocation, 'The Replicas workspace for this thread is gone. Mention me again to start a new one.');
        this.env.log('event stream dropped; reconnecting', { error: (err as Error).message });
      } finally {
        clearInterval(tick);
        this.aborts.delete(abort);
      }
      if (this.stopped) return;
      if (overMeanwhile) continue;
      if (Date.now() > giveUpAt) return this.fail(invocation, 'Lost touch with Replicas for several minutes. Mention me again to pick it back up.');
      await sleep(backoff, this.stopping.signal);
      backoff = Math.min(backoff * 2, 30_000);
    }
  }

  /**
   * On (re)connecting, where this request stands, from the chat's state and
   * history: `finished` only when the chat is idle AND the agent answered after
   * this request's marker (idle alone can mean it hasn't started: queued, or
   * the workspace waking); `running` when the agent has begun on it. Not begun
   * is `waiting` behind other work in the chat, or `idle` when there is none.
   */
  private async meanwhile(api: ReplicasApi, invocation: Invocation, record: ThreadRecord, begun: boolean): Promise<'finished' | 'running' | 'waiting' | 'idle'> {
    const chats = await api.chats(record.workspaceId!);
    if (!record.chatId) {
      const ours = pickChat(chats, this.codingAgent());
      if (!ours) return 'idle'; // not created yet: the stream will say
      record.chatId = ours;
      await this.patch(invocation.conversation.spaceId, invocation.conversation.threadRootId, (r) => ({ ...r, chatId: ours }));
    }
    const chat = chats.find((c) => c.id === record.chatId);
    if (!chat) return 'idle';
    const idle = chat.processing === false;
    // Interrupted and idle is the end, even before it said anything.
    if (idle && this.interrupted.has(invocation.id)) return 'finished';
    if (begun || (await this.turnFromHistory(api, record, invocation))?.length) return idle ? 'finished' : 'running';
    return idle ? 'idle' : 'waiting';
  }

  /**
   * The newest events plus older lifecycle events since the request (or its background
   * checkpoint, 2026-12-10). Return undefined when the marker cannot be found.
   * Read back a page at a time, as far as the request could be: a long turn puts its marker pages back, and looking only at the
   * newest made one that Harbor restarted during read as never started, so its
   * end went unnoticed and its thread waited forever (found live 2026-12-09,
   * when the newest page of a 67-minute turn held its last 28 minutes).
   */
  private async turnFromHistory(api: ReplicasApi, record: ThreadRecord, invocation: Invocation, afterUuid?: string): Promise<AgentEvent[] | undefined> {
    const marker = requestMarker(invocation.trigger.messageId);
    const earliest = Date.parse(invocation.createdAt) - CLOCK_MARGIN_MS;
    const later: AgentEvent[][] = [];
    let cursor: string | undefined;
    // A saved event UUID proves delivery (2026-12-10). Replay to it even if Harbor
    // missed many pages while down; the normal page budget is for finding an unconfirmed request.
    for (let page = 0; afterUuid || page < MAX_HISTORY_PAGES; page++) {
      const { events, before } = await api.history(record.workspaceId!, record.chatId!, HISTORY_PAGE, cursor);

      let at = -1;
      events.forEach((event, i) => {
        const matches = afterUuid ? eventUuid(event) === afterUuid : JSON.stringify(event.payload ?? '').includes(marker);
        if (matches) at = i;
      });
      if (at >= 0) return events.slice(at + 1).concat(...later.reverse());
      later.push(page === 0 ? events : events.filter(lifecycleEvent));
      if (!before || before === cursor || Date.parse(events[0]?.timestamp ?? '') < earliest) return undefined;
      cursor = before;
    }
    return undefined;
  }

  private async neverStarted(invocation: Invocation): Promise<void> {
    if (this.stops.has(invocation.id)) return this.cancelled(invocation);
    await this.fail(invocation, 'Replicas didn\'t start on this within 20 minutes. Mention me again to retry.');
  }

  private async finish(invocation: Invocation, record: ThreadRecord, streamed: AgentEvent[], interrupted: boolean): Promise<BackgroundWork | undefined> {
    if (this.stops.has(invocation.id)) {
      await this.cancelled(invocation);
      return;
    }
    const kind = this.env.agent.agentKind ?? '';
    const previous = record.turn?.background;
    const readHistory = async () => this.turnFromHistory(await this.api(), record, invocation, previous?.through);
    const history = interrupted || kind !== 'claude-code' ? await this.safe(readHistory, undefined) : await readHistory();
    const events = history ?? streamed;
    const failure = failureOf(kind, events) ?? (interrupted ? 'Replicas stopped before finishing this' : undefined);
    if (failure) {
      await this.fail(invocation, failure);
      return;
    }
    if (kind === 'claude-code') {
      const work = backgroundWork(events, previous);
      if (work.tasks.length || work.awaitingReply) return work;
    }
    // A turn that said nothing in Spaces is not done (2026-12-10): replies go only through post_message
    // (2026-12-03), so silence means the environment's Spaces tools are missing or act as another agent,
    // which a DM refuses. A plain done hid it, and a huddle question waited 5 minutes for nothing.
    if (!(await this.spoke(invocation))) {
      await this.fail(invocation, SILENT_TURN);
      return;
    }
    await this.env.service.updateInvocation(this.env.ctx, invocation.id, { state: 'done' });
  }

  /** Whether this agent posted anywhere in the invocation's space since its trigger. Unsure counts as yes: a broken read never fails a turn. */
  private async spoke(invocation: Invocation): Promise<boolean> {
    const { spaceId } = invocation.conversation;
    return this.safe(async () => {
      let after = (await this.env.service.getMessage(this.env.ctx, spaceId, invocation.trigger.messageId)).offset;
      for (;;) {
        const page = await this.env.service.listStream(this.env.ctx, spaceId, { replies: true, afterOffset: after, limit: 100 });
        if (page.messages.some((m) => m.author.memberId === this.env.agent.id)) return true;
        if (!page.hasMoreAfter || page.messages.length === 0) return false;
        after = Math.max(...page.messages.map((m) => m.offset));
      }
    }, true);
  }

  // --- recovery -------------------------------------------------------------------------------

  /** A working invocation from before a restart (spec §8): carry on with it, or send it only if it never arrived. */
  private async recover(invocation: Invocation): Promise<void> {
    const { spaceId, threadRootId } = invocation.conversation;
    let record = await this.record(spaceId, threadRootId);
    const turn = record.turn?.invocationId === invocation.id ? record.turn : undefined;
    if (!turn) return this.run(invocation); // acknowledged, but nothing was sent yet
    if (!turn.sending) return this.follow(invocation, record);
    const arrived = await this.withReplicas(invocation, async (api) => {
      if (!record.workspaceId) {
        const named = (await api.recent(50)).find((w) => w.name === `spaces-${threadRootId}`);
        if (!named) return false;
        record = { ...record, workspaceId: named.id };
      }
      const chats = await api.chats(record.workspaceId!);
      for (const chat of record.chatId ? chats.filter((c) => c.id === record.chatId) : chats) {
        if (await this.turnFromHistory(api, { ...record, chatId: chat.id }, invocation)) {
          record = { ...record, chatId: chat.id };
          return true;
        }
      }
      return false;
    });
    if (arrived === undefined) return; // failed already
    if (!arrived) {
      // Confirmed never delivered: send it now (a found-but-empty workspace just gets the message).
      await this.save(spaceId, threadRootId, { ...record, turn: undefined });
      return this.run(invocation);
    }
    record = { ...record, deliveredOffset: await this.offsetOf(spaceId, invocation.trigger.messageId), turn: { ...turn, sending: false } };
    await this.save(spaceId, threadRootId, record);
    await this.follow(invocation, record);
  }

  // --- what the connector tells Harbor --------------------------------------------------------

  private async declare(): Promise<void> {
    const options: InvocationOption[] = [];
    const environments = await this.safe(async () => (await this.api()).environments(), undefined as ReplicasEnvironment[] | undefined);
    if (environments && environments.length > 1) {
      options.push({ type: 'select', key: 'environment', label: 'Environment', choices: environments.slice(0, 100).map((e) => ({ id: e.id, label: e.name.slice(0, 128) || e.id })) });
    }
    // The model picker (2026-10-08): the coding agent's models on the account, and its thinking levels.
    const agent = this.codingAgent();
    const models = agent === 'muse'
      ? MUSE_MODELS
      : LISTS_MODELS.has(agent)
        ? (await this.safe(async () => (await this.api()).models(agent), undefined as { models: Array<{ id: string; name: string }> } | undefined))?.models ?? []
        : [];
    if (models.length > 0) {
      options.push({ type: 'select', key: 'model', label: 'Model', choices: models.slice(0, 100).map((m) => ({ id: m.id, label: m.name.slice(0, 128) || m.id })) });
    }
    options.push({ type: 'select', key: 'effort', label: 'Effort', choices: levelsFor(agent).map((level) => ({ id: level, label: LEVEL_LABELS[level] ?? level })) });
    options.push({ type: 'toggle', key: 'plan_first', label: 'Plan first' });
    const capabilities: ConnectorCapabilities = { stop: CHECKED_LIVE.has(agent), steer: CHECKED_LIVE.has(agent), options };
    const signature = JSON.stringify(capabilities);
    if (signature === this.declared) return;
    this.declared = signature;
    await this.safe(() => this.env.service.declareCapabilities(this.env.ctx, capabilities), undefined);
  }

  private async report(invocation: Invocation, update: InvocationUpdate): Promise<void> {
    await this.safe(() => this.env.service.updateInvocation(this.env.ctx, invocation.id, update), undefined);
  }

  private async fail(invocation: Invocation, error: string): Promise<void> {
    await this.report(invocation, { state: 'failed', error: error.slice(0, 1000) });
  }

  private async react(invocation: Invocation, emoji: string): Promise<void> {
    await this.safe(
      () => this.env.service.reactToMessage(this.env.ctx, invocation.conversation.spaceId, invocation.trigger.messageId, { emoji, action: 'add', actingMode: 'direct' }),
      undefined,
    );
  }

  /**
   * A call to Replicas for this invocation, retried while Replicas has trouble.
   * Undefined when it failed the invocation: a refused key (the owner is told
   * once), the workspace limit, or anything else Replicas refused.
   */
  private async withReplicas<T>(invocation: Invocation, call: (api: ReplicasApi) => Promise<T>): Promise<T | undefined> {
    const giveUpAt = Date.now() + RETRY_FOR_MS;
    let backoff = 1_000;
    for (;;) {
      try {
        return await call(await this.api());
      } catch (err) {
        if (err instanceof HarborError) {
          await this.fail(invocation, err.message); // e.g. no key stored
          return undefined;
        }
        // Shutting down is not a failure: the invocation stays working, and the next start settles it (spec §8).
        if (this.stopped) return undefined;
        const replicas = err instanceof ReplicasError ? err : new ReplicasError(0, (err as Error).message);
        if (replicas.rejectsKey) {
          await this.keyRejected(invocation, replicas);
          return undefined;
        }
        if (replicas.atCapacity) {
          await this.fail(invocation, 'Replicas already has its limit of 100 active workspaces for this account. Try again later.');
          return undefined;
        }
        if (!replicas.transient || Date.now() > giveUpAt) {
          await this.fail(invocation, `Replicas: ${replicas.message}`);
          return undefined;
        }
        await sleep(backoff, this.stopping.signal);
        if (this.stopped) return undefined;
        backoff = Math.min(backoff * 2, 30_000);
      }
    }
  }

  /** 401/402: fail fast with the reason, and tell the owner once, in their DM with the agent. */
  private async keyRejected(invocation: Invocation, err: ReplicasError): Promise<void> {
    const reason =
      err.status === 402
        ? 'The Replicas account is out of minutes, or its trial has ended.'
        : 'Replicas rejected this agent\'s API key.';
    await this.fail(invocation, `${reason} Its owner needs to replace the key in Agents.`);
    const first = await this.safe(() => this.env.rejectCredential(`${reason} (${err.message})`), false);
    const ownerId = this.env.agent.ownerId;
    if (!first || !ownerId) return;
    await this.safe(async () => {
      const { space } = await this.env.service.openDirect(this.env.ctx, ownerId);
      await this.env.service.postMessage(this.env.ctx, space.id, {
        body: `${reason} Until the key is replaced in Agents, I can't take on work. (${err.message})`,
        actingMode: 'direct',
      });
    }, undefined);
  }

  // --- helpers --------------------------------------------------------------------------------

  private async chatFor(api: ReplicasApi, workspaceId: string): Promise<string | undefined> {
    return pickChat(await this.safe(() => api.chats(workspaceId), []), this.codingAgent());
  }

  private codingAgent(): string {
    return CODING_AGENTS[this.env.agent.agentKind ?? ''] ?? 'claude';
  }

  private async record(spaceId: string, threadRootId: string): Promise<ThreadRecord> {
    return ((await this.env.thread.get(spaceId, threadRootId)) as ThreadRecord | undefined) ?? {};
  }

  private async save(spaceId: string, threadRootId: string, record: ThreadRecord): Promise<void> {
    await this.patch(spaceId, threadRootId, () => record);
  }

  /** Change a thread's record as it is now, after the changes already on their way. */
  private async patch(spaceId: string, threadRootId: string, change: (record: ThreadRecord) => ThreadRecord): Promise<ThreadRecord> {
    const key = `${spaceId}/${threadRootId}`;
    const write = (this.writing.get(key) ?? Promise.resolve())
      .catch(() => undefined)
      .then(async () => {
        const updated = change(await this.record(spaceId, threadRootId));
        await this.env.thread.put(spaceId, threadRootId, updated);
        return updated;
      });
    this.writing.set(key, write);
    try {
      return await write;
    } finally {
      if (this.writing.get(key) === write) this.writing.delete(key);
    }
  }

  private async offsetOf(spaceId: string, messageId: string): Promise<number | undefined> {
    return this.safe(async () => (await this.env.service.getMessage(this.env.ctx, spaceId, messageId)).offset, undefined);
  }

  /** The invoking message's images, for the model to see: a long-lived link where storage gives one, else the bytes. */
  private async images(invocation: Invocation): Promise<ReplicasImage[]> {
    const { spaceId } = invocation.conversation;
    const images: ReplicasImage[] = [];
    for (const { hash, name } of attachmentLinks(invocation.trigger.body, spaceId)) {
      if (images.length >= MAX_IMAGES) break;
      const got = await this.safe(() => this.env.service.downloadBlob(this.env.ctx, spaceId, hash, name, { expiresInSeconds: 6 * 3600 }), undefined);
      if (!got || !IMAGE_TYPES.has(got.blob.mime) || got.blob.size > MAX_IMAGE_BYTES) continue;
      if (got.url) images.push({ type: 'image', source: { type: 'url', url: got.url } });
      else if (got.bytes)
        images.push({
          type: 'image',
          source: { type: 'base64', media_type: got.blob.mime as 'image/png', data: Buffer.from(got.bytes).toString('base64') },
        });
    }
    return images;
  }

  private async safe<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      this.env.log('call failed', { error: (err as Error).message });
      return fallback;
    }
  }
}

/** The thread's record as following a correction's own turn sees it (never saved: the thread's turn stays its own). */
function ownTurn(record: ThreadRecord, correction: Invocation, replicasMessageId?: string): ThreadRecord {
  return {
    ...record,
    turn: { invocationId: correction.id, triggerMessageId: correction.trigger.messageId, sending: false, ...(replicasMessageId ? { replicasMessageId } : {}) },
  };
}

/**
 * A workspace's chat for this coding agent: Replicas opens others beside it
 * (a "Relay" chat, found live 2026-09-30), so match the documented `provider`,
 * or take the only chat there is.
 */
function pickChat(chats: Array<{ id: string; provider?: string }>, codingAgent: string): string | undefined {
  return chats.find((c) => c.provider === codingAgent)?.id ?? (chats.length === 1 ? chats[0]!.id : undefined);
}
