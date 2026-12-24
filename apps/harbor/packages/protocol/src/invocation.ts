import { z } from 'zod';
import { SecretName, SpaceKind } from './core.js';
import { MemberId, MessageId, SpaceId } from './ids.js';

// The agent contracts (spec §8 Invoking agent members, 2026-09-30). Every
// agent member — whatever runs it: a Hermes or OpenClaw gateway, Claude Code,
// Codex, Replicas — is reached through these objects. Harbor decides when an
// agent is invoked and holds the queue; a connector, the adapter for one kind
// of agent, only carries an invocation out and reports back. The operations
// that move these objects land on the wire (api.ts, CONTRACT.md) with the
// Harbor build that serves them.

export const InvocationId = z.string().min(1).max(64);
export type InvocationId = z.infer<typeof InvocationId>;

/**
 * Where an invocation is. `queued` waits in Harbor behind the conversation's
 * running one; `pending` is delivered and not yet acknowledged; `working` is
 * acknowledged; `waiting` needs a person (an approval, an answer) before it
 * can go on; then `done`, `failed` or `cancelled`. `refused` was never
 * delivered (see InvocationRefusal).
 */
export const InvocationState = z.enum(['queued', 'pending', 'working', 'waiting', 'done', 'failed', 'cancelled', 'refused']);
export type InvocationState = z.infer<typeof InvocationState>;

/** Why a mention created no work: the invoker shares no space with the agent, or too many agent hand-offs led here. */
export const InvocationRefusal = z.object({
  reason: z.enum(['not_permitted', 'hop_limit']),
  message: z.string().max(280),
});
export type InvocationRefusal = z.infer<typeof InvocationRefusal>;

/** A connector-declared option's key: what the invocation's `options` record is keyed by. */
export const InvocationOptionKey = z.string().regex(/^[a-z][a-z0-9_]{0,31}$/);

/**
 * An option a connector offers on its invocations — a choice list or a
 * toggle, such as Environment, Plan first, or Model. The composer shows the
 * mentioned agent's options; Harbor passes the picked values through without
 * interpreting them. Nothing here is specific to coding: where a coding
 * agent's work runs is its connector's to resolve (spec §8), and an
 * Environment option is just one input to that.
 */
export const InvocationOption = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('select'),
    key: InvocationOptionKey,
    label: z.string().min(1).max(64),
    choices: z.array(z.object({ id: z.string().min(1).max(256), label: z.string().min(1).max(128) })).min(1).max(100),
  }),
  z.object({ type: z.literal('toggle'), key: InvocationOptionKey, label: z.string().min(1).max(64) }),
]);
export type InvocationOption = z.infer<typeof InvocationOption>;

/** Values picked for a connector's declared options: a choice's id, or a toggle's on/off. */
export const InvocationOptionValues = z.record(InvocationOptionKey, z.union([z.string().max(256), z.boolean()]));
export type InvocationOptionValues = z.infer<typeof InvocationOptionValues>;

// A committed progress line, identified across snapshots and live frames (2026-11-01).
export const InvocationActivity = z.object({
  id: z.string(),
  at: z.iso.datetime(),
  state: z.enum(['working', 'waiting']),
  activity: z.string().max(200),
});
export type InvocationActivity = z.infer<typeof InvocationActivity>;

export const Invocation = z.object({
  id: InvocationId,
  /** The agent member invoked. With `ownAgent`, the person whose own agent it is. */
  agentId: MemberId,
  /**
   * The work is for a person's own agent, run by the org (2026-12-24, spec §8
   * Your Rowboat on the server): `agentId` is that person, not an agent
   * member, and what the turn posts is theirs, attributed "via Rowboat". No
   * connector outside Harbor is ever sent one. A client that does not know
   * the field shows the person's name where it shows an agent's.
   */
  ownAgent: z.literal(true).optional(),
  /** The conversation: a thread. Each connector maps it to one session of its own. */
  conversation: z.object({ spaceId: SpaceId, threadRootId: MessageId }),
  /** The message that invoked the agent. Its author is the invoker. */
  trigger: z.object({
    messageId: MessageId,
    authorId: MemberId,
    body: z.string(),
    /** The secrets the message hands this agent among its readers, by name (2026-11-04): it reads each with readMessageSecret. */
    secrets: z.array(SecretName).optional(),
  }),
  /** Where it happened. A DM's name is a placeholder: label it by the other member. */
  where: z.object({
    spaceKind: SpaceKind,
    spaceName: z.string(),
    /**
     * The position the agent holds whose channel is this space, when it
     * holds one (2026-12-01): its title, whether it heads a named team
     * (`lead`, 2026-12-02), and the path of its manual, a file in the space,
     * which the agent reads before it works. Holding several there, it is
     * the one highest on the chart.
     */
    position: z.object({ title: z.string(), lead: z.boolean(), manual: z.string().optional() }).optional(),
    /**
     * When the space is autonomous (2026-12-02): its DRI, and whether its
     * charter, CHARTER.md, is there for the agent to read before it works.
     */
    autonomy: z.object({ dri: MemberId.optional(), charter: z.boolean() }).optional(),
    /**
     * When the space mirrors a Slack channel (spec §8 Slack channels,
     * 2026-12-10): everything the agent posts there also goes to that
     * channel, which may be shared with another company.
     */
    slack: z.object({ channelName: z.string(), shared: z.boolean() }).optional(),
    /**
     * When the agent is a visitor here (2026-12-18, Membership.visitingFrom):
     * the space it is the agent of. `reports` says that space reports to
     * this one (2026-12-19: an agent added to a space by hand visits it and
     * reports nothing there), and then `reportsTo` is the agent its reports
     * go to here, when there is one.
     */
    visiting: z.object({
      home: z.object({ spaceId: SpaceId, name: z.string() }),
      reports: z.boolean(),
      reportsTo: MemberId.optional(),
    }).optional(),
  }),
  /** Agent hand-offs that led here: 0 for a person's mention. Harbor refuses past its limit. */
  depth: z.number().int().nonnegative(),
  /** The values the invoker picked for the connector's declared options. */
  options: InvocationOptionValues.optional(),
  /**
   * The agent's instructions from its owner (Member.instructions, 2026-10-29),
   * as they are when the invocation reaches its connector: only on what the
   * connector receives (its live frame and its listing), never on what a
   * space sees. A connector gives them to its agent as best it can: a system
   * prompt where the agent takes one, else ahead of the request.
   */
  instructions: z.string().optional(),
  /** Set when this invocation is a person's answer to one that is waiting in the same conversation. */
  answers: InvocationId.optional(),
  /**
   * Set when this invocation steers the one working in the same conversation
   * (2026-11-05): delivered at once for the connector to fold into that turn,
   * and finished with it. Never the conversation's turn itself.
   */
  steers: InvocationId.optional(),
  /** The connector confirmed that the running agent accepted this correction (2026-11-29). */
  foldedAt: z.iso.datetime().optional(),
  state: InvocationState,
  /** One ephemeral line: what it is doing ("Running tests"), or what it waits for. */
  activity: z.string().max(200).optional(),
  // Only on people's snapshots: Harbor memory, never stored with the invocation (2026-11-01).
  activityHistory: z.array(InvocationActivity).optional(),
  /** The connector's own view of the run ("Open in Replicas"). Harbor keeps no traces. */
  link: z.string().url().optional(),
  error: z.string().max(1000).optional(),
  refusal: InvocationRefusal.optional(),
  /** Someone asked to stop it while it ran; the connector stops and reports cancelled. */
  stopRequested: z.boolean().optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type Invocation = z.infer<typeof Invocation>;

/** How far back a space's team goes when no span is asked for, and the furthest it can be asked for. */
export const TEAM_DAYS_DEFAULT = 30;
export const TEAM_DAYS_MAX = 365;

/**
 * Who asked which agent for work in a space (2026-12-09, Arjun, "agents
 * shortcut" in rowboat: "which other agents are they connected to. Like
 * oss-pm always invokes claude code"). One link per pair that happened:
 * `fromId` is the invoker, a person or an agent, `agentId` the agent
 * invoked, `count` how many invocations since `since`, `lastAt` the newest.
 * Counted from what happened, never from the org chart or from who is in
 * the space: an agent beside another reports to no one by being there.
 */
export const SpaceTeam = z.object({
  since: z.iso.datetime(),
  links: z.array(z.object({ fromId: MemberId, agentId: MemberId, count: z.number().int().positive(), lastAt: z.iso.datetime() })),
});
export type SpaceTeam = z.infer<typeof SpaceTeam>;

/**
 * What a connector reports about an invocation it acknowledged. Every
 * connector reports `working` and an end state; `waiting` says what it needs
 * from a person; activity and link are optional, sent by connectors whose
 * agent has the detail.
 */
export const InvocationUpdate = z.discriminatedUnion('state', [
  z.object({ state: z.literal('queued'), steers: InvocationId }),
  z.object({ state: z.literal('working'), folded: z.literal(true).optional(), activity: z.string().max(200).optional(), link: z.string().url().optional() }),
  z.object({ state: z.literal('waiting'), activity: z.string().max(200) }),
  z.object({ state: z.literal('done') }),
  z.object({ state: z.literal('failed'), steers: InvocationId.optional(), error: z.string().max(1000).optional() }),
  z.object({ state: z.literal('cancelled') }),
]);
export type InvocationUpdate = z.infer<typeof InvocationUpdate>;

/**
 * What a connector's agent offers beyond the contract's floor, declared when
 * it connects and again whenever it changes. Absent means no: Harbor offers
 * Stop on a running invocation only to a connector that declared it, and the
 * composer shows only declared options. Steering (2026-11-05) is the same
 * shape: a connector that declared it gets the conversation's next message
 * while its turn works, marked `steers`; one that did not keeps queueing.
 */
export const ConnectorCapabilities = z.object({
  stop: z.boolean().default(false),
  steer: z.boolean().default(false),
  options: z.array(InvocationOption).max(8).default([]),
});
export type ConnectorCapabilities = z.infer<typeof ConnectorCapabilities>;
