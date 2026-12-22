import { z } from 'zod';
import { MemberId, MessageId, SpaceId, Ulid } from './ids.js';

// Space connections (spec §8 Space connections, 2026-11-28, "channel has
// direct connections" in the rowboat space): an admin connects an app to a
// shared space, and what happens there is posted in the space by the
// connection itself, a member of its own. The app is reached through Composio
// on the deployment's control plane, which holds the app's authorisation and
// receives its events; Harbor holds what the space chose and decides what is
// worth a post.

export const ConnectionId = Ulid;
export type ConnectionId = z.infer<typeof ConnectionId>;

/** An app's slug as Composio names it (`linear`, `github`): lowercase, digits, `_` and `-`. */
export const ConnectionAppSlug = z.string().regex(/^[a-z0-9_-]{1,64}$/, 'expected an app slug');
/** A trigger type's slug as Composio names it (`LINEAR_ISSUE_CREATED_TRIGGER`). */
export const ConnectionTriggerSlug = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'expected a trigger slug');

/** An app a space can connect: one whose events the control plane can deliver. */
export const ConnectionApp = z.object({
  slug: ConnectionAppSlug,
  name: z.string().min(1).max(128),
  logo: z.string().url().optional(),
  description: z.string().max(2000).optional(),
  /** How many kinds of event it can send. */
  triggersCount: z.number().int().nonnegative(),
  /** How many actions an agent could run on it (2026-12-01); absent from a server that predates tools. */
  toolsCount: z.number().int().nonnegative().optional(),
});
export type ConnectionApp = z.infer<typeof ConnectionApp>;

/**
 * One kind of event an app can send. `config` is the JSON Schema of what the
 * trigger needs to be set up (a team, a repository), passed through from
 * Composio so a client can draw the form; `{}` or no properties = nothing to fill.
 */
export const ConnectionTriggerType = z.object({
  slug: ConnectionTriggerSlug,
  name: z.string().min(1).max(200),
  description: z.string().max(4000).default(''),
  config: z.record(z.string(), z.unknown()).default({}),
  /** Whether the app pushes the event or it is polled for (a polled event lags by its interval). */
  delivery: z.enum(['webhook', 'poll']).optional(),
});
export type ConnectionTriggerType = z.infer<typeof ConnectionTriggerType>;

/** A trigger a connection listens for, with the values its config was given. */
export const ConnectionTrigger = z.object({
  slug: ConnectionTriggerSlug,
  name: z.string().min(1).max(200),
  config: z.record(z.string(), z.unknown()).default({}),
});
export type ConnectionTrigger = z.infer<typeof ConnectionTrigger>;

/** What a client sends to choose a trigger: the server names it from the app's own list. */
export const ConnectionTriggerInput = z.object({
  slug: ConnectionTriggerSlug,
  config: z.record(z.string(), z.unknown()).default({}),
});
export type ConnectionTriggerInput = z.infer<typeof ConnectionTriggerInput>;

/**
 * `pending`: made, waiting for a person to authorise the app at the address
 * `createSpaceConnection` returned. `active`: authorised; it posts what its
 * triggers send. `failed`: the authorisation was refused, or has since expired
 * or been revoked; `problem` says which, and authorising again repairs it.
 */
export const ConnectionStatus = z.enum(['pending', 'active', 'failed']);
export type ConnectionStatus = z.infer<typeof ConnectionStatus>;

/**
 * Whether the members of the space may use the connected app through this
 * connection (spec §8 Space connections, tools, 2026-12-01). `off`: it only
 * posts. `read`: any member, in practice their agents, may run the app's
 * read-only actions. `write`: reads as before, and any other action runs
 * once a person in the space allows it on an approval card. Whoever calls
 * acts as the connected account.
 */
export const ConnectionAgentAccess = z.enum(['off', 'read', 'write']);
export type ConnectionAgentAccess = z.infer<typeof ConnectionAgentAccess>;

export const CONNECTION_NAME_MAX = 64;
/**
 * A mail domain as written in a Mail connection's list: lowercase, no `@`
 * ("acme.com"). A sender at a subdomain ("eu.acme.com") counts as the domain.
 */
export const MailDomain = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/, 'expected a domain such as acme.com');
export const MAIL_DOMAINS_MAX = 50;

/**
 * What a Mail connection lets in and what it does with it (2026-12-21, Arjun:
 * "the email should have an allowed domains and only emails from those
 * domains should be allowed", "or the user can choose allow any domains").
 * `from`: `any`, or only senders at these domains; mail from anyone else is
 * kept as skipped, never posted. `toAgent`: each email posted is handed to
 * the space's own agent (else its DRI) as a turn in its thread, so it can
 * answer on its own.
 */
export const MailPolicy = z.object({
  from: z.union([z.literal('any'), z.object({ domains: z.array(MailDomain).min(1).max(MAIL_DOMAINS_MAX) })]),
  toAgent: z.boolean(),
});
export type MailPolicy = z.infer<typeof MailPolicy>;

/** Where a new Mail connection starts (2026-12-21, Arjun: "@rowboatmail.com should be selected by default"). */
export const DEFAULT_MAIL_POLICY: MailPolicy = { from: { domains: ['rowboatmail.com'] }, toAgent: false };

/** Whether an address ("Ada <ada@eu.acme.com>" or a bare one) is let in by a policy's `from`. */
export function mailSenderAllowed(from: MailPolicy['from'], sender: string): boolean {
  if (from === 'any') return true;
  const address = (/<([^>]+)>/.exec(sender)?.[1] ?? sender).trim().toLowerCase();
  const at = address.lastIndexOf('@');
  if (at < 1) return false;
  const domain = address.slice(at + 1);
  return from.domains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

/** The most triggers one connection listens for. */
export const CONNECTION_TRIGGERS_MAX = 20;

export const SpaceConnection = z.object({
  id: ConnectionId,
  spaceId: SpaceId,
  /** The member that posts its updates: an agent of kind `connection`, in this space only (core.ts CONNECTION_KIND). */
  memberId: MemberId,
  app: z.object({ slug: ConnectionAppSlug, name: z.string().min(1).max(128), logo: z.string().url().optional() }),
  /** What the space calls it ("Linear – Eng"); also its member's display name. */
  name: z.string().min(1).max(CONNECTION_NAME_MAX),
  status: ConnectionStatus,
  /** Why it is `failed`, in a sentence a person can act on. */
  problem: z.string().max(500).optional(),
  triggers: z.array(ConnectionTrigger).max(CONNECTION_TRIGGERS_MAX),
  /**
   * "Only post what matters to this space": each event is put to Jev, and
   * one it scores below the line is kept as skipped instead of posted. Off,
   * or on a server without Jev, every event is posted.
   */
  filter: z.boolean(),
  /** Paused: events that arrive are dropped, neither posted nor kept. */
  paused: z.boolean(),
  /** What agents may do with the connected app; `off` from a server that predates tools. */
  agentAccess: ConnectionAgentAccess.default('off'),
  /**
   * With `agentAccess` `write`: whether each change waits on an approval card
   * (true), or runs as soon as an agent asks (false), which an org admin
   * chooses for a connection whose agents should act on their own, such as a
   * space's browser (2026-12-07). True from a server that predates it.
   */
  askBeforeChanges: z.boolean().default(true),
  /**
   * The space's email address, for a Mail connection (2026-12-10, Arjun: "give
   * each channel its own mail address"): mail to it is posted in the space,
   * and agents send from it. Absent for every other app.
   */
  address: z.string().max(320).optional(),
  /** A Mail connection's senders and hand-off (2026-12-21); absent for every other app. */
  mailPolicy: MailPolicy.optional(),
  /** Who connected it; what it uses bills to their Rowboat account. */
  createdBy: MemberId,
  createdAt: z.string(),
  /** Events posted and skipped over the last seven days, from the events Harbor keeps. */
  posted: z.number().int().nonnegative(),
  skipped: z.number().int().nonnegative(),
  lastEventAt: z.string().optional(),
});
export type SpaceConnection = z.infer<typeof SpaceConnection>;

/**
 * `pending`: taken, not yet decided. `posted`: in the space, as `messageId`.
 * `skipped`: Jev scored it below the line (`score`). `failed`: it could not
 * be posted after several tries.
 */
export const ConnectionEventOutcome = z.enum(['pending', 'posted', 'skipped', 'failed']);
export type ConnectionEventOutcome = z.infer<typeof ConnectionEventOutcome>;

/** One event a connection received, as the space's admins review it: what it was about, never its payload. */
export const ConnectionEvent = z.object({
  id: z.string().min(1).max(256),
  trigger: ConnectionTriggerSlug,
  title: z.string().max(200).optional(),
  url: z.string().max(2000).optional(),
  outcome: ConnectionEventOutcome,
  /** Jev's probability that it was worth a post, when the filter was asked. */
  score: z.number().min(0).max(1).optional(),
  messageId: MessageId.optional(),
  receivedAt: z.string(),
});
export type ConnectionEvent = z.infer<typeof ConnectionEvent>;

/**
 * An event as the control plane delivers it to `receiveConnectionEvent`:
 * `ref` is the connection's id, `id` is stable across redeliveries (Harbor
 * takes each once), and `data` is the trigger's own payload.
 */
export const ConnectionDelivery = z.object({
  id: z.string().min(1).max(256),
  ref: ConnectionId,
  triggerId: z.string().min(1).max(256),
  triggerSlug: ConnectionTriggerSlug,
  receivedAt: z.string().optional(),
  data: z.unknown(),
});
export type ConnectionDelivery = z.infer<typeof ConnectionDelivery>;

/**
 * The space's browser asking a person to sign in (2026-12-07, Arjun: "can the
 * agent not give me the link to the browser tab when it needs me to sign
 * in"): rides the card the browser connection posts in the agent's thread.
 * It carries no address: a person who presses the card's button gets the
 * live view from `openConnectionBrowser`, so the address that controls the
 * logged-in browser never passes through an agent or sits in the thread.
 * Written once.
 */
export const BrowserLoginCard = z.object({
  connectionId: ConnectionId,
  /** The site to sign in to, as the agent named it ("linkedin.com"). */
  site: z.string().min(1).max(200),
  /** The agent waiting on it, mentioned when the person says they are done. */
  agentId: MemberId,
});
export type BrowserLoginCard = z.infer<typeof BrowserLoginCard>;

/** An action of a connected app, as Composio names it (`LINEAR_CREATE_LINEAR_ISSUE`). */
export const ConnectionToolSlug = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'expected a tool slug');

/**
 * One action a connected app offers. `input` is the JSON Schema of its
 * arguments, passed through from Composio. `readOnly` is Composio's own
 * marking: anything not marked read-only counts as a write.
 */
export const ConnectionTool = z.object({
  slug: ConnectionToolSlug,
  name: z.string().min(1).max(200),
  description: z.string().max(8000).default(''),
  input: z.record(z.string(), z.unknown()).default({}),
  readOnly: z.boolean(),
});
export type ConnectionTool = z.infer<typeof ConnectionTool>;

/** The largest arguments one call may carry, serialised. */
export const CONNECTION_CALL_ARGUMENTS_MAX = 64 * 1024;

/**
 * `done`: it ran; `successful` and `data` are the app's answer (`error` when
 * the app refused the action). `pending`: a write, waiting on the approval
 * card `approval` names. `denied`: a person denied it, or the card was
 * closed.
 */
export const ConnectionCallStatus = z.enum(['done', 'pending', 'denied']);
export type ConnectionCallStatus = z.infer<typeof ConnectionCallStatus>;

/** One use of a connection's tools, as the space's admins review it: who, which action, what came of it; never its arguments or its result. */
export const ConnectionCall = z.object({
  id: Ulid,
  tool: ConnectionToolSlug,
  toolName: z.string().max(200).optional(),
  readOnly: z.boolean(),
  /** The member that called: an agent, or a person through their assistant. */
  calledBy: MemberId,
  /** The person whose request the agent was working on, when it called from a turn. */
  askedBy: MemberId.optional(),
  /** Who allowed or denied a write. */
  decidedBy: MemberId.optional(),
  status: ConnectionCallStatus,
  successful: z.boolean().optional(),
  at: z.string(),
});
export type ConnectionCall = z.infer<typeof ConnectionCall>;
