import { positionsHeldIn } from './positions.js';
import {
  CHARTER_PATH,
  ConnectorCapabilities,
  JEV_KIND,
  TEAM_DAYS_DEFAULT,
  aloneWithSpaceAgent,
  takesUnaddressed,
  addressesServerRowboat,
  type ActingMode,
  type Approval,
  type ApprovalClose,
  type ApprovalDecision,
  type ApprovalAction,
  type ApprovalRequest,
  type Invocation,
  type InvocationActivity,
  type InvocationOptionValues,
  type InvocationState,
  type InvocationUpdate,
  type Member,
  type Message,
  type ServerFrame,
  type Space,
  type SpaceTeam,
} from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canCancelQueuedInvocation, canDecideApproval, canDecideSuperAgentRequest, canSetOwnAgent, canStopInvocation, enforce, invocationRefusal, isHomeOf } from '../policy.js';
import type { ActorCtx, Kernel } from './kernel.js';
import { homeOnlyFor, visitOf } from './reporting.js';

// Invoking agent members (spec §8, 2026-09-30). Harbor decides and a
// connector carries out: a mention of an agent member, when policy allows it,
// becomes a durable invocation; Harbor holds one per (agent, conversation) at
// a time and queues the rest; the agent's connector acknowledges and reports
// state on the agent's own key. Every state change runs under the space lock
// of the invocation's space, so a post, an acknowledgement and a promotion out
// of the queue never interleave, and every frame leaves after the commit.

/** Delivered and not yet finished: at most one per (agent, conversation), plus answers to a waiting one. */
const LIVE: InvocationState[] = ['pending', 'working', 'waiting'];
const TERMINAL = new Set<InvocationState>(['done', 'failed', 'cancelled', 'refused']);

/**
 * A working invocation that has reported nothing for this long counts as
 * failed when its conversation needs the turn: as a message arrives, or while
 * one waits behind it. Connectors report `working` again as a heartbeat.
 * Pending (delivered to a connector that is away) and waiting (on a person)
 * never time out: durability is the point.
 */
const WORKING_TIMEOUT_MS = 30 * 60 * 1000;

/** How often conversations with a message waiting are checked for a turn gone silent. */
const SILENT_CHECK_MS = 60_000;

/** How many of a space's invocations a listing returns, newest first. */
const LIST_LIMIT = 100;

/**
 * The owner's defaults that still fit what the connector declares (spec §8
 * Invocation options, 2026-10-01): a default for an option it no longer
 * declares, or a choice it no longer offers, is skipped rather than sent.
 */
export function applicableDefaults(capabilities: ConnectorCapabilities, defaults: InvocationOptionValues): InvocationOptionValues {
  const fit: InvocationOptionValues = {};
  for (const option of capabilities.options) {
    const value = defaults[option.key];
    if (value === undefined) continue;
    if (option.type === 'toggle' ? typeof value === 'boolean' : typeof value === 'string' && option.choices.some((c) => c.id === value)) {
      fit[option.key] = value;
    }
  }
  return fit;
}

/** How long after something is said a person's own agent looks across their spaces (2026-12-24): the space agent's quarter hour. */
const LOOK_AFTER_MS = 15 * 60_000;


/** Frames to send once the lock — the transaction — has returned. */
export type InvocationOutbox = Array<
  // `ownAgent`: the work is a person's own agent's (2026-12-24), so the frame goes to Harbor's runner and never to that person's connections.
  { to: 'agent'; memberId: string; frame: ServerFrame; ownAgent?: boolean } | { to: 'space'; spaceId: string; frame: ServerFrame }
>;

/**
 * What runs people's own agents (2026-12-24, spec §8 Your Rowboat on the
 * server; connectors/own-agent/): handed each such invocation as it becomes
 * pending, and a stop. Attached by the runtime where the deployment has a
 * model for it; absent, the address invokes nothing.
 */
export interface OwnAgentRunner {
  deliver(frame: ServerFrame): void;
  /** Why a turn for this person could not be paid for, if it could not: asked when they turn on answering mentions. */
  unpayable(person: Member): Promise<string | undefined>;
}

/**
 * An invocation as people see it (2026-10-29): without its agent's
 * instructions, which are for the agent's connector. Everyone can read them
 * on the agent's profile; they need not ride every state change in a space.
 */
export function forPeople(invocation: Invocation): Invocation {
  if (invocation.instructions === undefined) return invocation;
  const { instructions: _forTheAgent, ...rest } = invocation;
  return rest;
}

export class Invocations {
  // Record only after commit, beside live delivery: rolled-back reports must never
  // enter history, and terminal frames free it on every exit path (2026-11-01).
  private readonly activityHistory = new Map<string, InvocationActivity[]>();

  private timer: NodeJS.Timeout | undefined;
  private checking: Promise<void> | undefined;

  private ownAgents: OwnAgentRunner | undefined;
  private lookAfterMs = LOOK_AFTER_MS;
  private openHome: ((ctx: ActorCtx) => Promise<{ space: Space; created: boolean }>) | undefined;

  constructor(private readonly k: Kernel) {}

  /** `openHome` makes a person's Home, which is Spaces' to do: the facade passes it in. */
  attachOwnAgents(runner: OwnAgentRunner, options: { lookAfterMs?: number; openHome?: (ctx: ActorCtx) => Promise<{ space: Space; created: boolean }> } = {}): void {
    this.ownAgents = runner;
    if (options.lookAfterMs !== undefined) this.lookAfterMs = options.lookAfterMs;
    this.openHome = options.openHome;
  }

  /** Whether this server runs a person's own agent (the `me` route tells clients, so they offer its address only then). */
  get ownAgentsAvailable(): boolean {
    return this.ownAgents !== undefined;
  }

  // --- turns gone silent ---------------------------------------------------------

  /**
   * Check every minute for a message waiting behind a turn gone silent
   * (2026-12-10). Only an arriving message used to check, so one already
   * queued waited for another to come. Not at once: after a restart the
   * connectors first get to report what they picked back up.
   */
  start(everyMs = SILENT_CHECK_MS): void {
    if (this.timer || this.k.readOnly) return;
    this.timer = setInterval(() => {
      this.checking ??= this.failSilent()
        .catch((err) => console.log('[harbor] invocations: silent check failed', (err as Error).message))
        .finally(() => (this.checking = undefined));
    }, everyMs);
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    await this.checking;
  }

  private async failSilent(): Promise<void> {
    if (this.k.readOnly) return;
    const before = new Date(Date.parse(this.k.now()) - WORKING_TIMEOUT_MS).toISOString();
    for (const { agentId, spaceId, threadRootId } of await this.k.store.listSilentConversations(before)) {
      const out: InvocationOutbox = [];
      await this.k.locked(spaceId, () => this.settle(agentId, spaceId, threadRootId, out));
      this.flush(out);
    }
  }

  // --- the trigger: Feed.postMessage calls this inside its space lock ------------

  /**
   * The agents a new message invokes: the agents it mentions, the agent in a
   * DM, and in a shared space the agent a person's unaddressed message goes
   * to (followedUp). Each agent member other than the author gets an
   * invocation: refused (no shared space, personal, or past the hop limit),
   * pending (its conversation is free, or its turn is waiting on a person,
   * which this answers, or its turn is working and the connector steers,
   * which this steers; 2026-11-05), or queued. Edits never invoke. `depth`
   * is the message's hand-off depth (handOffDepth).
   */
  async onMessage(
    ctx: ActorCtx,
    space: Space,
    message: Message,
    agentOptions: Record<string, InvocationOptionValues> | undefined,
    depth: number,
    out: InvocationOutbox,
  ): Promise<Invocation[]> {
    const created: Invocation[] = [];
    // The agents it mentions, and in a DM with an agent that agent, mention or
    // not (spec §8, amended 2026-09-30). The checks below keep a person's DMs
    // and a self-DM out: only an agent that is not the author is invoked.
    const invoked = new Set(message.mentions);
    if (space.kind === 'direct') for (const id of space.participants ?? []) invoked.add(id);
    else {
      const followed = await this.followedUp(ctx, space, message);
      if (followed) invoked.add(followed);
      // In an autonomous space, what is asked of no one is asked of its DRI (2026-12-02).
      else if (await this.unaddressed(space, message)) invoked.add(space.dri!);
    }
    for (const agentId of invoked) {
      if (agentId === message.author.memberId) continue;
      const agent = await this.k.store.getMember(agentId);
      if (agent?.kind !== 'agent') continue;
      const threadRootId = message.threadRoot ?? message.id;
      const shares = space.kind === 'shared' || (await this.k.store.sharesSharedSpace(message.author.memberId, agentId));
      const refusal = invocationRefusal(shares, depth, { agent, authorId: message.author.memberId, homeOnly: await homeOnlyFor(this.k, space, agent, message.author.memberId) });
      const now = this.k.now();
      // The owner's defaults fill what the invoker did not pick: a mention, a DM, an agent's hand-off alike.
      // 2026-12-05: over them, what the agent's last turn in this thread used, so a follow-up that becomes a
      // turn of its own (a steer that missed, or one sent with no picks, as the phone sends) keeps its settings.
      const options = { ...(await this.defaultsFor(agentId)), ...(await this.lastUsed(agentId, space.id, threadRootId)), ...agentOptions?.[agentId] };
      const secrets = message.secrets?.readers.includes(agentId) ? message.secrets.names : [];
      const invocation: Invocation = {
        id: this.k.ulid(),
        agentId,
        conversation: { spaceId: space.id, threadRootId },
        trigger: {
          messageId: message.id,
          authorId: message.author.memberId,
          body: message.body,
          // Names only: the agent reads each value on its own key (2026-11-04).
          ...(secrets.length > 0 ? { secrets } : {}),
        },
        where: { spaceKind: space.kind, spaceName: space.name, ...(await this.positionHeld(space, agentId)), ...(await this.autonomyOf(space)), ...(await visitOf(this.k, space, agentId)), ...(await this.slackOf(space)) },
        depth,
        ...(options && Object.keys(options).length > 0 ? { options } : {}),
        // What its connector gives the agent (2026-10-29); people never see it on an invocation (forPeople).
        ...(agent.instructions && !refusal ? { instructions: agent.instructions } : {}),
        state: 'refused',
        ...(refusal ? { refusal } : {}),
        createdAt: now,
        updatedAt: now,
      };
      if (!refusal) {
        const live = await this.settle(agentId, space.id, threadRootId, out);
        // The conversation's turn: an answer to a waiting one and a steer of a working one ride with it (2026-11-05).
        const turn = live.find((i) => !i.answers && !i.steers);
        if (!turn) invocation.state = 'pending';
        // One waiting on an approval is decided on its card: a mention queues (spec §8 part 4).
        else if (turn.state === 'waiting' && !(await this.hasOpenApproval(turn.id))) Object.assign(invocation, { state: 'pending', answers: turn.id });
        // 2026-11-29: the ordinary invocation check above authorizes steering for personal and team agents.
        // 2026-12-05: picks the running turn already has still steer (the composer sends a thread's picks with
        // every message); one it doesn't have, such as another effort, asks for a turn of its own.
        else if (turn.state === 'working' && !turn.stopRequested && !secrets.length
          && Object.entries(agentOptions?.[agentId] ?? {}).every(([key, value]) => turn.options?.[key] === value)
          && (await this.k.store.getAgentCapabilities(agentId))?.steer) {
          Object.assign(invocation, { state: 'pending', steers: turn.id });
        } else invocation.state = 'queued';
      }
      await this.k.store.insertInvocation(invocation, message.offset);
      this.announce(invocation, out);
      created.push(invocation);
    }
    created.push(...(await this.ownAgentsAsked(ctx, space, message, depth, out)));
    return created;
  }

  /**
   * People's own agents on the server that a message asks (2026-12-24, spec
   * §8 Your Rowboat on the server). Each is its person's to turn on
   * (`Member.home`, the one switch since 2026-12-25, Arjun: Home and
   * `@rowboat` come on together, since Home is where a person connects the
   * tools it works with), and none is asked while that is off. Three ways in:
   *
   * - The author's own, addressed with `[@rowboat](#rowboat-server)` (Arjun:
   *   "when I say @Rowboat, then my personal agent gets invoked").
   * - The author's own, for anything they type in their Home (`Space.home`;
   *   its own space since 2026-12-25, so their notes to self asks nothing).
   *   It is the only other party there, so nothing needs addressing.
   * - The own agent of each person the message mentions who also turned on
   *   answering mentions (`Member.answersMentions`; Arjun: "when other
   *   people mention me, then I can ask it to automatically be invoked on
   *   that"), where that person is in the space. Never the author's own by
   *   a mention of themselves.
   *
   * The work is an invocation like any agent's, so it shows as working,
   * queues behind a turn already running in the thread, can be stopped and
   * says why it failed; but its `agentId` is the person, since the agent is
   * no member: what it does is theirs. Only a message a person typed starts
   * either: never an agent's post, and never a person's agent's own (acting
   * mode `agent`), so own agents cannot start themselves or each other.
   * Nothing refuses it: the address is its person's alone, and the mention
   * is one its person chose to have answered.
   */
  private async ownAgentsAsked(ctx: ActorCtx, space: Space, message: Message, depth: number, out: InvocationOutbox): Promise<Invocation[]> {
    if (!this.ownAgents || ctx.agent || ctx.ownAgent || message.author.actingMode !== 'direct') return [];
    const authorId = message.author.memberId;
    const author = await this.k.store.getMember(authorId);
    if (author?.kind !== 'human') return [];
    const people: string[] = author.home === true && (addressesServerRowboat(message.body) || isHomeOf(space, authorId)) ? [authorId] : [];
    for (const id of message.mentions) {
      if (id === authorId) continue;
      const person = await this.k.store.getMember(id);
      if (person?.kind !== 'human' || !person.home || !person.answersMentions || person.deactivatedAt || person.removedAt) continue;
      // It answers with its person's access, so only where its person is: a mention in a space they are not in reaches them as a notification alone.
      if (await this.k.store.getMembership(space.id, id)) people.push(id);
    }
    const created: Invocation[] = [];
    for (const personId of people) created.push(await this.askOwn(space, message, personId, depth, out));
    return created;
  }

  /** One turn of `personId`'s own agent on `message`, whose author is who asked. Inside the space lock. */
  private async askOwn(space: Space, message: Message, personId: string, depth: number, out: InvocationOutbox): Promise<Invocation> {
    const threadRootId = message.threadRoot ?? message.id;
    const now = this.k.now();
    const invocation: Invocation = {
      id: this.k.ulid(),
      agentId: personId,
      ownAgent: true,
      conversation: { spaceId: space.id, threadRootId },
      trigger: { messageId: message.id, authorId: message.author.memberId, body: message.body },
      where: { spaceKind: space.kind, spaceName: space.name, ...(await this.autonomyOf(space)), ...(await this.slackOf(space)) },
      depth,
      // One turn at a time in a thread: a second ask waits for the first to end (no steering, as for a space's agent).
      state: (await this.settle(personId, space.id, threadRootId, out)).some((i) => !i.answers && !i.steers) ? 'queued' : 'pending',
      createdAt: now,
      updatedAt: now,
    };
    await this.k.store.insertInvocation(invocation, message.offset);
    this.announce(invocation, out);
    return invocation;
  }

  /**
   * A person's switches for their own agent on the server (2026-12-24; one
   * switch over the others since 2026-12-25, Arjun: Home and `@rowboat`
   * should come on together). `home` is the agent itself: their Home,
   * `@rowboat`, their own apps. Whether it answers a message that mentions
   * them and whether it looks at their spaces unasked (`proactive`) are
   * theirs to add, on only while it is: asked for with it off they are
   * refused, and turning it off turns them off, so turning it on again
   * never starts either on its own. All off for everyone until they turn
   * them on. Refused where this server runs no such agent, and where a turn
   * for them could not be paid for, so a switch never stands for turns that
   * would each fail. Turning it off is refused while an app is connected in
   * their Home: nothing stays connected, and billed, behind a switch that
   * reads off.
   */
  async setOwnAgent(ctx: ActorCtx, input: { answersMentions?: boolean; home?: boolean; proactive?: boolean }): Promise<Member> {
    const member = await this.k.store.getMember(ctx.memberId);
    if (!member) throw new HarborError('not_a_member', 'not a member of this org');
    enforce(canSetOwnAgent(ctx, member));
    if (!this.ownAgents) throw new HarborError('invalid_request', 'this server does not run your Rowboat');
    const on = input.home ?? member.home === true;
    if (!on && (input.answersMentions || input.proactive)) throw new HarborError('invalid_request', 'turn on your Rowboat first');
    const next = {
      home: on,
      answersMentions: on && (input.answersMentions ?? member.answersMentions === true),
      proactive: on && (input.proactive ?? member.proactive === true),
    };
    const changed = (Object.keys(next) as Array<keyof typeof next>).filter((key) => next[key] !== (member[key] === true));
    if (changed.length === 0) return member; // idempotent no-op: no write
    this.k.guardWrite();
    if (changed.some((key) => next[key])) {
      const reason = await this.ownAgents.unpayable(member);
      if (reason) throw new HarborError('invalid_request', reason);
    }
    const off = changed.includes('home') && !next.home ? await this.k.store.getHomeSpace(member.id) : undefined;
    if (off && (await this.k.store.listConnections(off.id)).length > 0) throw new HarborError('invalid_request', 'Disconnect the apps in your Home first');
    // Home is made as the agent is first turned on, and found again each time after: it is there before the
    // first look reports in it.
    const home = changed.includes('home') && next.home ? await this.openHome?.(ctx) : undefined;
    if (changed.includes('answersMentions')) await this.k.store.setMemberAnswersMentions(member.id, next.answersMentions);
    if (changed.includes('proactive')) await this.k.store.setMemberProactive(member.id, next.proactive);
    if (changed.includes('home')) await this.k.store.setMemberHome(member.id, next.home);
    // Their own devices learn of it after the switch is written, since Home is listed only while it is on
    // (Spaces.listSpaces): added as it comes on, made now or found again, and removed as it goes off.
    if (home) this.k.hub.publishToMember(member.id, { kind: 'space_added', spaceId: home.space.id, spaceKind: 'shared', by: member.id, at: this.k.now() });
    if (off) this.k.hub.publishToMember(member.id, { kind: 'space_removed', spaceId: off.id, by: member.id, at: this.k.now() });
    const saved = (await this.k.store.getMember(member.id))!;
    await this.k.publishProfile(saved);
    return saved;
  }

  /**
   * Something was said in a space, inside that message's transaction
   * (Feed.postWithin): every person in it whose own agent looks unasked
   * (`Member.proactive`, its own switch since 2026-12-25), but the author, is
   * owed a look by it a quarter of an hour on (2026-12-24, spec §8 Your
   * Rowboat on the server). The store keeps a time already owed, so
   * a burst across a person's spaces is one look. What a person's agent posts
   * is authored by that person, so it never makes their own look due. What
   * carries the look out is connectors/own-agent/looks.ts.
   */
  async said(space: Space, message: Message): Promise<void> {
    if (!this.ownAgents || space.archived) return;
    const at = Date.parse(message.postedAt);
    await this.k.store.noteLookActivity({
      spaceId: space.id,
      authorId: message.author.memberId,
      dueAt: new Date(at + this.lookAfterMs).toISOString(),
      // Just before this message, so the first look reads it.
      sinceAt: new Date(at - 1).toISOString(),
      at: message.postedAt,
    });
  }

  /**
   * The agent a person's message reaches without a mention (spec §8, amended
   * 2026-10-27): a person's own message, acting directly, that mentions
   * nobody (no member, @here or Ro) and is not sent to people only. Only one
   * agent, so a message never starts two, and policy then applies as to a
   * mention.
   *
   * - In a space where its own agent is the only one listening
   *   (aloneWithSpaceAgent, 2026-12-02, "agent onboarding" in rowboat): that
   *   agent, thread or not, as in a DM. A new org's founder talks to it
   *   before learning mentions; a second person ends it.
   * - In a thread: the agent its author most recently invoked there (a
   *   refused invocation never reached it; Ro tags and never converses), else
   *   (2026-12-02) the agent that started the thread, if it takes
   *   unaddressed messages (takesUnaddressed). Amended 2026-11-05 ("reply ux"
   *   in Main): only while that conversation is the thread's latest, so the
   *   message before the reply is the agent's own or the author's to it;
   *   otherwise the reply is to people.
   */
  private async followedUp(ctx: ActorCtx, space: Space, message: Message): Promise<string | undefined> {
    if (message.peopleOnly || ctx.agent || message.author.actingMode !== 'direct') return undefined;
    if (message.mentions.length > 0 || message.mentionsHere || message.mentionsRowboat) return undefined;
    const authorId = message.author.memberId;
    if (space.agentId && aloneWithSpaceAgent(space, await this.k.store.listSpaceMembers(space.id), authorId)) return space.agentId;
    if (!message.threadRoot) return undefined;
    const spaceId = space.id;
    const invocations = await this.k.store.listSpaceInvocations(spaceId, message.threadRoot, LIST_LIMIT);
    let agentId: string | undefined;
    for (const i of invocations) {
      // The author's own agent (2026-12-24) is addressed each time, so a reply it is not named in is not to it.
      if (i.trigger.authorId !== authorId || i.state === 'refused' || i.ownAgent) continue;
      if ((await this.k.store.getMember(i.agentId))?.agentKind === JEV_KIND) continue;
      agentId = i.agentId;
      break;
    }
    const root = await this.k.store.getMessage(spaceId, message.threadRoot);
    if (!agentId && root && takesUnaddressed(await this.k.store.getMember(root.author.memberId), authorId)) agentId = root.author.memberId;
    if (!agentId) return undefined;
    // Ro's cc lines only tag, so they are not the conversation's latest.
    const earlier = (await this.k.store.listThread(spaceId, message.threadRoot, { beforeOffset: message.offset, limit: 10 })).reverse();
    let previous: Message | undefined;
    for (const m of [...earlier, ...(root ? [root] : [])]) {
      if ((await this.k.store.getMember(m.author.memberId))?.agentKind === JEV_KIND) continue;
      previous = m;
      break;
    }
    if (!previous) return undefined;
    if (previous.author.memberId === agentId) return agentId;
    const toAgent = previous.author.memberId === authorId
      && invocations.some((i) => i.agentId === agentId && i.trigger.messageId === previous.id);
    return toAgent ? agentId : undefined;
  }

  /** Send what the lock held back. */
  flush(out: InvocationOutbox): void {
    for (const item of out) {
      if (item.to === 'agent') {
        // A person's own agent is run here: its frames never go to that person's own connections.
        if (item.ownAgent) this.ownAgents?.deliver(item.frame);
        else this.k.hub.publishToMember(item.memberId, item.frame);
      } else {
        if (item.frame.kind === 'invocation_state') {
          const entry = this.recordActivity(item.frame.invocation);
          this.k.hub.publish(item.spaceId, { ...item.frame, ...(entry ? { activityEntry: entry } : {}) });
        } else this.k.hub.publish(item.spaceId, item.frame);
      }
    }
  }

  private recordActivity(invocation: Invocation): InvocationActivity | undefined {
    if (TERMINAL.has(invocation.state)) {
      this.activityHistory.delete(invocation.id);
      return;
    }
    if ((invocation.state !== 'working' && invocation.state !== 'waiting') || !invocation.activity) return;
    const entries = this.activityHistory.get(invocation.id) ?? [];
    const last = entries.at(-1);
    // Connectors repeat their latest line as a heartbeat (2026-11-01).
    if (last?.state === invocation.state && last.activity === invocation.activity) return;
    const entry: InvocationActivity = {
      id: this.k.ulid(), at: invocation.updatedAt, state: invocation.state, activity: invocation.activity,
    };
    entries.push(entry);
    this.activityHistory.set(invocation.id, entries);
    return entry;
  }

  private withActivityHistory(invocation: Invocation): Invocation {
    const visible = forPeople(invocation);
    if (invocation.state !== 'working' && invocation.state !== 'waiting') return visible;
    return { ...visible, activityHistory: [...(this.activityHistory.get(invocation.id) ?? [])] };
  }

  /**
   * The agent's instructions as they are now, on invocations its connector
   * lists (Invocation.instructions, 2026-10-29). A delivered one already
   * carries them from when it became pending; the listing brings an edit made
   * since.
   */
  private async withInstructions(invocations: Invocation[]): Promise<Invocation[]> {
    const found = new Map<string, string | undefined>();
    const out: Invocation[] = [];
    for (const invocation of invocations) {
      if (!found.has(invocation.agentId)) found.set(invocation.agentId, (await this.k.store.getMember(invocation.agentId))?.instructions);
      const instructions = found.get(invocation.agentId);
      out.push(instructions ? { ...invocation, instructions } : invocation);
    }
    return out;
  }

  // --- the connector's operations: on an agent's own key, about its own invocations ---

  /** The agent's delivered, unfinished invocations: what a reconnecting connector picks up. */
  async listForAgent(ctx: ActorCtx): Promise<Invocation[]> {
    this.requireConnector(ctx);
    return this.withInstructions(await this.k.store.listInvocationsForAgent(ctx.memberId, LIVE));
  }

  /** pending → working. Idempotent for one already acknowledged; a cancelled one must be dropped. */
  async acknowledge(ctx: ActorCtx, id: string, gate?: () => Promise<string | undefined>, steers?: string): Promise<Invocation> {
    const found = await this.own(ctx, id);
    const refusal = found.state === 'pending' ? await gate?.() : undefined;
    const out: InvocationOutbox = [];
    const result = await this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getInvocation(id))!;
      if (steers && current.steers !== steers) throw new HarborError('invalid_request', 'This correction is now a separate turn.');
      if (current.state === 'working' || current.state === 'waiting') return current;
      if (current.state !== 'pending') throw new HarborError('invalid_request', `this invocation is ${current.state}: drop it`);
      if (steers) {
        const target = await this.k.store.getInvocation(steers);
        if (target?.state !== 'working' || target.stopRequested) throw new HarborError('invalid_request', 'The turn is no longer accepting corrections.');
      }
      if (refusal) return this.apply(current, { state: 'failed', error: refusal }, out);
      const next: Invocation = { ...current, state: 'working', updatedAt: this.k.now() };
      await this.k.store.putInvocation(next);
      this.announce(next, out);
      return next;
    });
    this.flush(out);
    if (result.state === 'failed') throw new HarborError('invalid_request', result.error ?? 'The invocation failed.');
    return result;
  }

  /** The connector's report: working (a heartbeat, with an activity line), waiting on a person, or an end state. */
  async update(ctx: ActorCtx, id: string, update: InvocationUpdate, onlyPending = false): Promise<Invocation> {
    const found = await this.own(ctx, id);
    const out: InvocationOutbox = [];
    const result = await this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getInvocation(id))!;
      // 2026-11-27: the gateway may have claimed a pending message while Maritime was trying to wake it.
      if (onlyPending && current.state !== 'pending') return current;
      if (update.state === 'failed' && update.steers && (current.steers !== update.steers || current.foldedAt)) {
        return current;
      }
      if (update.state === 'working' && update.folded) {
        if (current.foldedAt) return current;
        if (!current.steers || current.state !== 'working') throw new HarborError('invalid_request', 'Only a claimed correction can be folded.');
        const accepted = { ...current, foldedAt: this.k.now(), updatedAt: this.k.now() };
        await this.k.store.putInvocation(accepted);
        this.announce(accepted, out);
        await this.promote(current.agentId, current.conversation.spaceId, current.conversation.threadRootId, out);
        return (await this.k.store.getInvocation(id))!;
      }
      if (update.state === 'queued') {
        if (current.foldedAt || !current.steers || current.steers !== update.steers || !LIVE.includes(current.state)) {
          throw new HarborError('invalid_request', 'Only a live correction can return to its queue.');
        }
        const queued = await this.queueCorrection(current, out);
        await this.promote(queued.agentId, queued.conversation.spaceId, queued.conversation.threadRootId, out);
        return (await this.k.store.getInvocation(id))!;
      }
      if (TERMINAL.has(current.state) || current.state === 'queued') {
        throw new HarborError('invalid_request', `this invocation is ${current.state}: it takes no reports`);
      }
      return this.apply(current, update, out);
    });
    this.flush(out);
    return result;
  }

  /**
   * The checked half of answering (Feed.postMessage `finishes`, spec §8
   * Connectors, 2026-09-30), run inside the answer's own transaction: the
   * invocation is this agent's, in this thread, and not finished. A replay of
   * an answer finds it done and posts nothing.
   */
  async assertFinishable(ctx: ActorCtx, id: string, spaceId: string, threadRootId: string): Promise<Invocation> {
    const current = await this.own(ctx, id);
    if (current.conversation.spaceId !== spaceId || current.conversation.threadRootId !== threadRootId) {
      throw new HarborError('invalid_request', 'an answer goes in its invocation\'s thread');
    }
    if (current.state !== 'working' && current.state !== 'waiting') {
      throw new HarborError('invalid_request', `this invocation is ${current.state}: it takes no answer`);
    }
    return current;
  }

  /** The other half: done, in the same transaction as the answer. */
  async finishWithin(current: Invocation, out: InvocationOutbox): Promise<Invocation> {
    return this.apply(current, { state: 'done' }, out);
  }

  private async apply(current: Invocation, update: Exclude<InvocationUpdate, { state: 'queued' }>, out: InvocationOutbox): Promise<Invocation> {
    // A heartbeat while an approval is open keeps it waiting: it shows waiting while any is (spec §8 part 4).
    if (update.state === 'working' && current.state === 'waiting' && (await this.hasOpenApproval(current.id))) {
      const held: Invocation = { ...current, ...(update.link ? { link: update.link } : {}), updatedAt: this.k.now() };
      await this.k.store.putInvocation(held);
      this.announce(held, out);
      return held;
    }
    const { activity: _activity, error: _error, ...rest } = current;
    const next: Invocation = { ...rest, state: update.state, updatedAt: this.k.now() };
    if (update.state === 'working' || update.state === 'waiting') {
      if (update.activity) next.activity = update.activity;
    }
    if (update.state === 'working' && update.link) next.link = update.link;
    if (update.state === 'failed' && update.error) next.error = update.error;
    await this.k.store.putInvocation(next);
    this.announce(next, out);
    if (TERMINAL.has(next.state)) {
      await this.cancelOpenApprovals(next);
      await this.promote(next.agentId, next.conversation.spaceId, next.conversation.threadRootId, out);
    }
    return next;
  }


  /** What the connector's agent can do: Stop, and the options the composer offers. Declared again whenever it changes. */
  async declareCapabilities(ctx: ActorCtx, capabilities: ConnectorCapabilities): Promise<ConnectorCapabilities> {
    this.requireConnector(ctx);
    await this.k.store.putAgentCapabilities(ctx.memberId, capabilities, this.k.now());
    return capabilities;
  }

  // --- people's side ---------------------------------------------------------------

  /** The owner's defaults that fit the agent's declared options, as an invocation gets them. */
  /** A space mirroring a Slack channel tells every agent invoked there that what it posts leaves the org (spec §8 Slack channels, 2026-12-10). */
  private async slackOf(space: Space): Promise<{ slack?: NonNullable<Invocation['where']['slack']> }> {
    if (space.kind !== 'shared') return {};
    const mirror = await this.k.store.getSlackMirror(space.id);
    return mirror?.status === 'active' ? { slack: { channelName: mirror.channelName, shared: mirror.shared } } : {};
  }

  /** An autonomous space tells every agent invoked there its DRI, and whether its charter is there to read (2026-12-02). */
  private async autonomyOf(space: Space): Promise<{ autonomy?: NonNullable<Invocation['where']['autonomy']> }> {
    if (space.kind !== 'shared' || !space.autonomous) return {};
    const charter = await this.k.store.getLiveAssetByPath(space.id, CHARTER_PATH);
    return { autonomy: { ...(space.dri ? { dri: space.dri } : {}), charter: charter !== undefined } };
  }

  /**
   * The position the agent holds whose channel is this space, for its
   * connector to tell it (2026-12-01, "pods, org charts and tasks"): its
   * title, whether it heads a named team, and the path of its manual when
   * that file is still there. Holding several there (2026-12-02), it is told
   * of the one highest on the chart.
   */
  private async positionHeld(space: Space, agentId: string): Promise<{ position?: NonNullable<Invocation['where']['position']> }> {
    if (space.kind !== 'shared') return {};
    const held = (await positionsHeldIn(this.k, space.id, agentId))[0];
    if (!held) return {};
    const lead = (await this.k.store.listTeams()).some((t) => t.headId === held.id);
    const manual = held.manual ? await this.k.store.getAssetById(space.id, held.manual) : undefined;
    return { position: { title: held.title, lead, ...(manual && manual.state === 'live' ? { manual: manual.path } : {}) } };
  }

  /**
   * A message an autonomous space's DRI hears though no one asked it
   * (2026-12-02, Arjun: "autonomous channels"; spec §5 Autonomous spaces): a
   * person's new message in the stream, acting directly, that mentions no
   * one (no member, @here or Ro) and is not sent to people only. Its DRI
   * runs the space, so what is said to the space is said to it. A reply in a
   * thread is not: the people in it are talking to each other, or to the
   * agent they last asked (followedUp). Nor is a card Harbor writes for a
   * task, an event or an approval, which says who it is for itself. An
   * agent's message never is, so two agents cannot keep each other going
   * through the DRI.
   */
  private async unaddressed(space: Space, message: Message): Promise<boolean> {
    if (!space.autonomous || !space.dri || message.threadRoot) return false;
    if (message.author.actingMode !== 'direct' || message.author.memberId === space.dri) return false;
    if (message.mentions.length > 0 || message.mentionsHere || message.mentionsRowboat || message.peopleOnly) return false;
    if (message.task || message.calendarEntry || message.approval) return false;
    const author = await this.k.store.getMember(message.author.memberId);
    return author?.kind === 'human';
  }

  private async defaultsFor(agentId: string): Promise<InvocationOptionValues> {
    const defaults = await this.k.store.getAgentOptionDefaults(agentId);
    if (!defaults || Object.keys(defaults).length === 0) return {};
    return applicableDefaults((await this.k.store.getAgentCapabilities(agentId)) ?? ConnectorCapabilities.parse({}), defaults);
  }

  /** The options the agent's latest turn in this conversation ran with, those its connector still offers (2026-12-05). */
  private async lastUsed(agentId: string, spaceId: string, threadRootId: string): Promise<InvocationOptionValues> {
    const last = (await this.k.store.listConversationInvocations(agentId, spaceId, threadRootId)).reverse().find((i) => i.state !== 'refused' && i.options);
    if (!last?.options) return {};
    return applicableDefaults((await this.k.store.getAgentCapabilities(agentId)) ?? ConnectorCapabilities.parse({}), last.options);
  }

  /** The defaults the agent's owner set, as set (the composer preselects those that fit). Any org member. */
  async optionDefaults(agentId: string): Promise<InvocationOptionValues> {
    return (await this.k.store.getAgentOptionDefaults(agentId)) ?? {};
  }

  /** Any org member may read an agent's capabilities: the composer shows its options, the thread its Stop. */
  async capabilities(agentId: string): Promise<ConnectorCapabilities> {
    const agent = await this.k.store.getMember(agentId);
    // A person's own agent (2026-12-24) is Harbor's to run, and its runner always stops a turn when asked.
    if (agent?.kind === 'human' && this.ownAgents) return ConnectorCapabilities.parse({ stop: true });
    if (agent?.kind !== 'agent') throw new HarborError('not_found', 'no such agent');
    return (await this.k.store.getAgentCapabilities(agentId)) ?? ConnectorCapabilities.parse({});
  }

  async listForSpace(ctx: ActorCtx, spaceId: string, threadRootId?: string): Promise<Invocation[]> {
    await this.k.requireReadableSpace(ctx, spaceId);
    return (await this.k.store.listSpaceInvocations(spaceId, threadRootId ?? null, LIST_LIMIT)).map((i) => this.withActivityHistory(i));
  }

  /** Who asked which agent for work in a space over the last `days` (getSpaceTeam, 2026-12-09): whoever may read the space. */
  async teamOfSpace(ctx: ActorCtx, spaceId: string, days: number = TEAM_DAYS_DEFAULT): Promise<SpaceTeam> {
    await this.k.requireReadableSpace(ctx, spaceId);
    const since = new Date(Date.parse(this.k.now()) - days * 86_400_000).toISOString();
    return { since, links: await this.k.store.countSpaceInvocations(spaceId, since) };
  }

  /**
   * Cancel one still waiting to run (queued, or delivered and not yet
   * acknowledged): its invoker's act, done by Harbor alone. Stop one running
   * (working or waiting): its invoker or an admin, when the connector
   * declared it can stop — Harbor asks, and the connector reports cancelled.
   * A finished invocation is returned as it is.
   */
  async cancel(ctx: ActorCtx, id: string): Promise<Invocation> {
    return this.withActivityHistory(await this.cancelInner(ctx, id));
  }

  private async cancelInner(ctx: ActorCtx, id: string): Promise<Invocation> {
    const found = await this.k.store.getInvocation(id);
    if (!found) throw new HarborError('not_found', 'no such invocation');
    await this.k.requireReadableSpace(ctx, found.conversation.spaceId);
    const actor = await this.k.store.getMember(ctx.memberId);
    if (!actor) throw new HarborError('not_a_member', 'not a member of this org');
    const { stop } = await this.capabilities(found.agentId);
    const out: InvocationOutbox = [];
    const result = await this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getInvocation(id))!;
      if (TERMINAL.has(current.state)) return current;
      if (current.state === 'queued' || current.state === 'pending') {
        enforce(canCancelQueuedInvocation(ctx, current));
        const { activity: _activity, ...rest } = current;
        const next: Invocation = { ...rest, state: 'cancelled', updatedAt: this.k.now() };
        await this.k.store.putInvocation(next);
        this.announce(next, out);
        if (current.state === 'pending') await this.promote(next.agentId, next.conversation.spaceId, next.conversation.threadRootId, out);
        return next;
      }
      if (current.steers) throw new HarborError('invalid_request', 'Stop the running turn to cancel a correction it received.');
      enforce(canStopInvocation(actor, current, stop));
      if (current.stopRequested) return current;
      const next: Invocation = { ...current, stopRequested: true, updatedAt: this.k.now() };
      await this.k.store.putInvocation(next);
      this.announce(next, out);
      out.push({ to: 'agent', memberId: next.agentId, frame: { kind: 'invocation_stop', invocationId: next.id }, ...(next.ownAgent ? { ownAgent: true } : {}) });
      return next;
    });
    this.flush(out);
    return result;
  }

  /**
   * Ask an agent to carry on after something it was waiting for outside its
   * turn (spec §8 Space connections, tools, 2026-12-01): a write it asked
   * for through a connection was decided, and `message` says what came of
   * it. The request is the deciding person's, as if they had mentioned the
   * agent under that message, so every rule of a mention applies; where one
   * would refuse (a personal agent, and the person is not its owner),
   * nothing is asked and nothing is recorded. `ownAgent` (2026-12-25): the
   * one that asked was `agentId`'s own agent on the server, which no mention
   * reaches, so its next turn is made here, while its person still has it on.
   */
  async resume(space: Space, message: Message, agentId: string, byMemberId: string, ownAgent = false): Promise<void> {
    const agent = await this.k.store.getMember(agentId);
    if (ownAgent) {
      if (!this.ownAgents || agent?.kind !== 'human' || !agent.home || agent.deactivatedAt || agent.removedAt) return;
      const asked: Message = { ...message, author: { memberId: byMemberId, actingMode: 'direct' } };
      const out: InvocationOutbox = [];
      await this.k.locked(space.id, () => this.askOwn(space, asked, agentId, 0, out));
      this.flush(out);
      return;
    }
    if (agent?.kind !== 'agent' || agent.deactivatedAt) return;
    const shares = space.kind === 'shared' || (await this.k.store.sharesSharedSpace(byMemberId, agentId));
    if (invocationRefusal(shares, 0, { agent, authorId: byMemberId, homeOnly: await homeOnlyFor(this.k, space, agent, byMemberId) })) return;
    const asked: Message = { ...message, mentions: [agentId], author: { memberId: byMemberId, actingMode: 'direct' } };
    const out: InvocationOutbox = [];
    await this.k.locked(space.id, () => this.onMessage({ memberId: byMemberId }, space, asked, undefined, 0, out));
    this.flush(out);
  }

  // --- approvals (spec §8 part 4, 2026-10-01) -----------------------------------------

  /**
   * The checked half of raising an approval, run inside the card's own
   * transaction (Feed.postMessage `approval`): the agent's invocation, in this
   * thread, working or already waiting.
   */
  async assertCanRaise(ctx: ActorCtx, id: string, spaceId: string, threadRootId: string): Promise<Invocation> {
    const current = await this.own(ctx, id);
    if (current.conversation.spaceId !== spaceId || current.conversation.threadRootId !== threadRootId) {
      throw new HarborError('invalid_request', 'an approval goes in its invocation\'s thread');
    }
    if (current.state !== 'working' && current.state !== 'waiting') {
      throw new HarborError('invalid_request', `this invocation is ${current.state}: it can ask for no approval`);
    }
    return current;
  }

  /** The approval a card carries: open, for the invocation's agent and thread. */
  approvalFor(current: Invocation, messageId: string, request: ApprovalRequest, action?: ApprovalAction): Approval {
    const now = this.k.now();
    return {
      id: this.k.ulid(),
      invocationId: current.id,
      agentId: current.agentId,
      conversation: current.conversation,
      messageId,
      requestKey: request.requestKey,
      title: request.title,
      detail: request.detail,
      ...(request.reason ? { reason: request.reason } : {}),
      choices: request.choices,
      ...(action ? { action } : {}),
      state: 'open',
      createdAt: now,
      updatedAt: now,
    };
  }

  /** The other half: the approval is stored with its card, and the invocation waits on it. */
  async raiseWithin(current: Invocation, approval: Approval, out: InvocationOutbox): Promise<void> {
    await this.k.store.insertApproval(approval);
    // A super agent's request holds no turn: the agent says it asked and goes on (2026-11-02).
    if (approval.action) return;
    const held: Invocation = { ...current, state: 'waiting', activity: `Waiting for approval: ${approval.title}`.slice(0, 200), updatedAt: this.k.now() };
    await this.k.store.putInvocation(held);
    this.announce(held, out);
  }

  /** The agent's approval for this request key, if it raised one already. */
  findApproval(invocationId: string, requestKey: string): Promise<Approval | undefined> {
    return this.k.store.getApprovalByRequest(invocationId, requestKey);
  }

  /**
   * A person decides (spec §8 part 4): any person who can see the card, for
   * now, acting directly; never an agent. The first decision wins. The
   * decision goes to the connector, which confirms once its agent has it.
   */
  async decideApproval(ctx: ActorCtx, spaceId: string, id: string, input: ApprovalDecision & { actingMode: ActingMode }): Promise<Approval> {
    enforce(canDecideApproval(ctx, input.actingMode));
    const found = await this.k.store.getApproval(id);
    if (!found || found.conversation.spaceId !== spaceId) throw new HarborError('not_found', 'no such approval');
    if (input.note && input.decision !== 'deny') throw new HarborError('invalid_request', 'a note goes with a deny');
    await this.k.requireMember(ctx, spaceId);
    // A super agent's request is its owner's to decide (2026-11-02). A write through a space connection
    // is any person's in the space, like an ordinary approval: the account is the space's (2026-12-01).
    if (found.action && found.action.kind !== 'connection_tool') {
      const actor = await this.k.store.getMember(ctx.memberId);
      enforce(actor ? canDecideSuperAgentRequest(actor, await this.k.store.getMember(found.agentId)) : { code: 'not_a_member', message: 'not a member of this org' });
    }
    const out: InvocationOutbox = [];
    const result = await this.k.lockedAs(ctx, spaceId, async () => {
      const current = (await this.k.store.getApproval(id))!;
      if (current.state !== 'open') throw new HarborError('invalid_request', `this approval is already ${current.state}`);
      if (!current.choices.includes(input.decision)) throw new HarborError('invalid_request', 'this agent does not offer that choice');
      const at = this.k.now();
      const next: Approval = {
        ...current,
        state: input.decision === 'deny' ? 'denied' : 'allowed',
        decision: input.decision,
        decidedBy: ctx.memberId,
        decidedAt: at,
        ...(input.note ? { note: input.note } : {}),
        updatedAt: at,
      };
      await this.settleApproval(next, out);
      // Harbor applies a super agent's request itself (SuperAgents.apply); its connector never sees it.
      if (!next.action) out.push({ to: 'agent', memberId: next.agentId, frame: { kind: 'approval_decided', approval: next } });
      return next;
    });
    this.flush(out);
    return result;
  }

  /** The connector closes one its agent no longer waits on. A settled one is returned as it is. */
  async closeApproval(ctx: ActorCtx, id: string, close: ApprovalClose): Promise<Approval> {
    const found = await this.ownApproval(ctx, id);
    const out: InvocationOutbox = [];
    const result = await this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getApproval(id))!;
      if (current.state !== 'open') return current;
      const next: Approval = { ...current, state: close.state, updatedAt: this.k.now() };
      await this.settleApproval(next, out);
      return next;
    });
    this.flush(out);
    return result;
  }

  /** The connector passed a decision to its agent: it leaves the listing. Idempotent. */
  async applyApproval(ctx: ActorCtx, id: string): Promise<Approval> {
    const found = await this.ownApproval(ctx, id);
    if (found.state !== 'allowed' && found.state !== 'denied') throw new HarborError('invalid_request', `this approval is ${found.state}: nothing to apply`);
    if (found.appliedAt) return found;
    const next: Approval = { ...found, appliedAt: this.k.now() };
    await this.k.store.putApproval(next);
    return next;
  }

  /**
   * Harbor applied a super agent's request (2026-11-02): what it did goes on
   * the card, and the approval counts as applied. The first outcome stands.
   */
  async recordOutcome(id: string, outcome: NonNullable<Approval['outcome']>): Promise<Approval> {
    const found = await this.k.store.getApproval(id);
    if (!found?.action) throw new HarborError('not_found', 'no such request');
    return this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getApproval(id))!;
      if (current.appliedAt) return current;
      const at = this.k.now();
      const next: Approval = { ...current, outcome, appliedAt: at, updatedAt: at };
      await this.k.store.putApproval(next);
      await this.k.appendNext(next.conversation.spaceId, at, { type: 'approval', approval: next });
      return next;
    });
  }

  /**
   * A super agent's setup card its owner completed by adding the agent
   * (2026-11-02): allowed by them and applied at once, with the agent as its
   * outcome. Only an open card: the first completion stands.
   */
  async fulfilRequest(id: string, by: string, outcome: NonNullable<Approval['outcome']>): Promise<Approval> {
    const found = await this.k.store.getApproval(id);
    if (!found?.action) throw new HarborError('not_found', 'no such request');
    return this.k.locked(found.conversation.spaceId, async () => {
      const current = (await this.k.store.getApproval(id))!;
      if (current.state !== 'open') throw new HarborError('invalid_request', `this request is already ${current.state}`);
      const at = this.k.now();
      const next: Approval = { ...current, state: 'allowed', decision: 'allow_once', decidedBy: by, decidedAt: at, outcome, appliedAt: at, updatedAt: at };
      await this.k.store.putApproval(next);
      await this.k.appendNext(next.conversation.spaceId, at, { type: 'approval', approval: next });
      return next;
    });
  }

  /** Decisions on the agent's approvals its connector has not confirmed applying: the guarantee behind `approval_decided`. */
  async listDecisionsForAgent(ctx: ActorCtx): Promise<Approval[]> {
    this.requireConnector(ctx);
    return this.k.store.listUnappliedDecisions(ctx.memberId);
  }

  /** Store a settled approval, log it for the card, and let its invocation go on when none is left open. Inside the space lock. */
  private async settleApproval(next: Approval, out: InvocationOutbox): Promise<void> {
    await this.k.store.putApproval(next);
    await this.k.appendNext(next.conversation.spaceId, next.updatedAt, { type: 'approval', approval: next });
    const invocation = await this.k.store.getInvocation(next.invocationId);
    if (invocation?.state === 'waiting' && !(await this.hasOpenApproval(invocation.id))) {
      const { activity: _activity, ...rest } = invocation;
      const resumed: Invocation = { ...rest, state: 'working', updatedAt: this.k.now() };
      await this.k.store.putInvocation(resumed);
      this.announce(resumed, out);
    }
  }

  /** An invocation that ends cancels its open approvals. Inside the space lock. */
  private async cancelOpenApprovals(invocation: Invocation): Promise<void> {
    for (const open of await this.k.store.listInvocationApprovals(invocation.id, ['open'])) {
      const next: Approval = { ...open, state: 'cancelled', updatedAt: this.k.now() };
      await this.k.store.putApproval(next);
      await this.k.appendNext(next.conversation.spaceId, next.updatedAt, { type: 'approval', approval: next });
    }
  }

  private async hasOpenApproval(invocationId: string): Promise<boolean> {
    return (await this.k.store.listInvocationApprovals(invocationId, ['open'])).length > 0;
  }

  private async ownApproval(ctx: ActorCtx, id: string): Promise<Approval> {
    this.requireConnector(ctx);
    const found = await this.k.store.getApproval(id);
    if (!found || found.agentId !== ctx.memberId) throw new HarborError('not_found', 'no such approval for this agent');
    return found;
  }

  // --- the queue ---------------------------------------------------------------------

  /** Fail a timed-out turn and let the next queued one run; returns the conversation's live invocations. */
  private async settle(agentId: string, spaceId: string, threadRootId: string, out: InvocationOutbox): Promise<Invocation[]> {
    const now = Date.parse(this.k.now());
    for (const i of await this.k.store.listConversationInvocations(agentId, spaceId, threadRootId)) {
      if (i.foldedAt || i.state !== 'working' || now - Date.parse(i.updatedAt) <= WORKING_TIMEOUT_MS) continue;
      const { activity: _activity, ...rest } = i;
      const failed: Invocation = { ...rest, state: 'failed', error: 'No word from the agent for 30 minutes.', updatedAt: this.k.now() };
      await this.k.store.putInvocation(failed);
      this.announce(failed, out);
    }
    await this.promote(agentId, spaceId, threadRootId, out);
    return (await this.k.store.listConversationInvocations(agentId, spaceId, threadRootId)).filter((i) => LIVE.includes(i.state));
  }

  private async queueCorrection(current: Invocation, out: InvocationOutbox): Promise<Invocation> {
    const { steers, activity, ...rest } = current;
    const queued: Invocation = { ...rest, state: 'queued', updatedAt: this.k.now() };
    await this.k.store.putInvocation(queued);
    this.announce(queued, out);
    return queued;
  }

  /** When no turn is live in the conversation, the first-posted queued invocation becomes pending and is delivered. */
  private async promote(agentId: string, spaceId: string, threadRootId: string, out: InvocationOutbox): Promise<void> {
    const all = await this.k.store.listConversationInvocations(agentId, spaceId, threadRootId);
    // 2026-11-29: terminal reports and timeouts both pass here under the space lock. An unclaimed
    // correction keeps its original log position. A confirmed correction shares its parent's outcome.
    const parents = new Map(all.filter(i => TERMINAL.has(i.state)).map(i => [i.id, i]));
    for (const [index, correction] of all.entries()) {
      const parent = correction.steers && parents.get(correction.steers);
      if (!parent || !LIVE.includes(correction.state)) continue;
      if (correction.state === 'pending') {
        all[index] = await this.queueCorrection(correction, out);
      } else if (correction.foldedAt) {
        const settled = { ...correction, state: parent.state, error: parent.error, updatedAt: this.k.now() };
        await this.k.store.putInvocation(settled);
        this.announce(settled, out);
        all[index] = settled;
      }
    }
    if (all.some((i) => LIVE.includes(i.state) && !i.answers && !i.steers)) return;
    const next = all.find((i) => i.state === 'queued');
    if (!next) return;
    // Delivered with its agent's instructions as they are now: an edit while it queued applies (2026-10-29).
    const { instructions: _queued, ...rest } = next;
    const instructions = (await this.k.store.getMember(agentId))?.instructions;
    const pending: Invocation = { ...rest, ...(instructions ? { instructions } : {}), state: 'pending', updatedAt: this.k.now() };
    await this.k.store.putInvocation(pending);
    this.announce(pending, out);
  }

  /** Tell the space every change; tell the agent when one is ready for it. */
  private announce(invocation: Invocation, out: InvocationOutbox): void {
    const spaceId = invocation.conversation.spaceId;
    out.push({ to: 'space', spaceId, frame: { kind: 'invocation_state', spaceId, invocation: forPeople(invocation) } });
    if (invocation.state === 'pending') out.push({ to: 'agent', memberId: invocation.agentId, frame: { kind: 'invocation', invocation }, ...(invocation.ownAgent ? { ownAgent: true } : {}) });
  }

  /**
   * The depth an agent a new message mentions is invoked at (spec §8). A
   * person's post is 0; an agent's hands work on, one hop deeper than the
   * deepest turn it is running. Jev's tags (`relayOf`, spec §8 Jev,
   * 2026-10-07) complete the mentions of the message they answer, so they
   * take that message's depth: an agent and Jev passing work along still
   * stop at the hop limit.
   */
  async handOffDepth(ctx: ActorCtx, spaceId: string, relayOf?: string): Promise<number> {
    if (relayOf) return this.k.store.getMessageHops(spaceId, relayOf);
    // A person's own agent (2026-12-24) hands work on as an agent does, one hop deeper than its own turn.
    if (!ctx.agent && !ctx.ownAgent) return 0;
    const live = (await this.k.store.listInvocationsForAgent(ctx.memberId, LIVE)).filter((i) => (i.ownAgent === true) === (ctx.ownAgent === true));
    return 1 + live.reduce((max, i) => Math.max(max, i.depth), 0);
  }

  /** One of the calling agent's own invocations, as it stands. */
  ownInvocation(ctx: ActorCtx, id: string): Promise<Invocation> {
    return this.own(ctx, id);
  }

  /** A connector: an agent on its own key, or Harbor's runner of a person's own agent (2026-12-24), which no request can claim to be. */
  private requireConnector(ctx: ActorCtx): void {
    if (!ctx.agent && !ctx.ownAgent) throw new HarborError('forbidden', 'only an agent, on its own key, can do this');
  }

  private async own(ctx: ActorCtx, id: string): Promise<Invocation> {
    this.requireConnector(ctx);
    const found = await this.k.store.getInvocation(id);
    // An agent's key reaches only an agent member's work, and the runner only a person's own agent's.
    if (!found || found.agentId !== ctx.memberId || (found.ownAgent === true) !== (ctx.ownAgent === true)) throw new HarborError('not_found', 'no such invocation for this agent');
    return found;
  }

  /** Every person's own agent's delivered, unfinished work (2026-12-24): what Harbor's runner picks up when it starts, and on its list. */
  listForOwnAgents(): Promise<Invocation[]> {
    return this.k.store.listOwnAgentInvocations(LIVE);
  }
}
