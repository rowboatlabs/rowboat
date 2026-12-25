import type { ActivityKind, LinkPreview, SessionMark } from '@rowboat/spaces-protocol';
import type {
  CalendarEntry,
  ChartProposal,
  Task,
  TaskStatus,
  AgentCredential,
  AgentHook,
  AgentHosting,
  AgentKey,
  SuperAgent,
  Attribution,
  ConnectorCapabilities,
  Approval,
  ApprovalState,
  Invocation,
  SpaceTeam,
  InvocationOptionValues,
  InvocationState,
  BlobInfo,
  ChangeSet,
  InvitePolicy,
  Member,
  MemberRole,
  OrgModelKey,
  OrgSettings,
  Membership,
  MentionStamps,
  Message,
  Space,
  SpaceEvent,
  Topic,
} from '@rowboat/spaces-protocol';
import type { SearchQuery } from './search.js';
import type { GraphTopicCategory } from '@rowboat/spaces-protocol';
import type { ConnectionAgentAccess, ConnectionCallStatus, ConnectionEventOutcome, ConnectionStatus, ConnectionTrigger } from '@rowboat/spaces-protocol';
import type { ThreadJudgment } from './graph/questions.js';

// Data-access boundary. The stub implements it in memory (memory-store.ts); the
// real Harbor's Postgres driver replaces that one file. The service core owns
// all orchestration and never reaches around this interface.
//
// Atomicity contract: every read-decide-write sequence runs inside
// withSpaceLock(spaceId). In memory that is a per-space async mutex; in
// Postgres it becomes a transaction with the space row locked.

/**
 * An asset as stored — the inode model (migration 007): `id` is the storage
 * identity (version rows and change-sets key on it, forever), `path` is the
 * product identity and a mutable property, unique among the living. Nothing
 * relocates on move/delete/restore; only these fields change.
 */
/**
 * One page of a message list, always returned oldest first. `beforeOffset`
 * = the newest `limit` rows below it (paging back); `afterOffset` = the
 * oldest `limit` rows above it (paging forward); neither = the newest
 * `limit` rows. Both exclusive. The service composes an "around" window
 * from one of each.
 */
/** A trigger a connection listens for, with the id of its instance on the control plane. */
export interface StoredConnectionTrigger extends ConnectionTrigger {
  triggerId: string;
}

/**
 * A space connection as stored (spec §8 Space connections, 2026-11-28): what
 * the wire shows, plus the app's account on the control plane, who its use
 * bills to, and its gateway key, sealed.
 */
export interface StoredConnection {
  id: string;
  spaceId: string;
  memberId: string;
  app: { slug: string; name: string; logo?: string };
  name: string;
  status: ConnectionStatus;
  problem?: string;
  accountId?: string;
  triggers: StoredConnectionTrigger[];
  filter: boolean;
  paused: boolean;
  agentAccess: ConnectionAgentAccess;
  /** With `write`: whether a change waits on an approval card (2026-12-07). */
  askBeforeChanges: boolean;
  /** A Mail connection's address (2026-12-10). */
  address?: string;
  customer: string;
  sealedKey?: string;
  createdBy: string;
  createdAt: string;
}

/** Rowboat's Slack app installed in one of the org's Slack workspaces (spec §8 Slack channels, 2026-12-10). */
export interface StoredSlackInstall {
  teamId: string;
  teamName: string;
  domain: string;
  botUserId: string;
  sealedBotToken: string;
  status: import('@rowboat/spaces-protocol').SlackLinkStatus;
  installedBy: string;
  installedAt: string;
}

/** A member's own Slack identity in one Slack workspace; the token sealed, never on the wire. */
export interface StoredSlackIdentity {
  memberId: string;
  teamId: string;
  teamName: string;
  domain: string;
  userId: string;
  name: string;
  image?: string;
  sealedToken: string;
  status: import('@rowboat/spaces-protocol').SlackLinkStatus;
  connectedAt: string;
}

/** A shared space mirroring one Slack channel. */
export interface StoredSlackMirror {
  spaceId: string;
  teamId: string;
  channelId: string;
  channelName: string;
  shared: boolean;
  memberId: string;
  status: import('@rowboat/spaces-protocol').SlackMirrorStatus;
  problem?: string;
  createdBy: string;
  createdAt: string;
}

/** A message in a mirrored space and its Slack counterpart; `rootId` is its Rowboat thread's root when it is a reply. */
export interface StoredSlackMessage {
  spaceId: string;
  messageId: string;
  rootId?: string;
  direction: 'in' | 'out';
  teamId: string;
  domain: string;
  channelId: string;
  ts: string;
  threadTs?: string;
  permalink?: string;
}

/** A message in a mirrored space waiting to go to Slack. */
export interface StoredSlackOutbound {
  spaceId: string;
  messageId: string;
  queuedAt: string;
  attempts: number;
  nextAt: string;
  /** The author's own token could not post there: the bot sends it. */
  viaBot: boolean;
}

/** One event Slack sent, taken and waiting to be posted. */
export interface StoredSlackInbound {
  eventId: string;
  receivedAt: string;
  envelope: unknown;
  attempts: number;
}

/** One event a connection received. `payload` is kept only while the event is `pending`. */
export interface StoredConnectionEvent {
  connectionId: string;
  spaceId: string;
  eventId: string;
  triggerSlug: string;
  receivedAt: string;
  outcome: ConnectionEventOutcome;
  score?: number;
  title?: string;
  url?: string;
  /** What ties it to other events about the same thing (connections/payload.ts subjectOf). */
  subject?: string;
  messageId?: string;
  rootMessageId?: string;
  payload?: unknown;
  attempts: number;
}

/** One use of a connection's tools. `result` is kept only for a write that ran, for the agent that asked to read. */
export interface StoredConnectionCall {
  id: string;
  connectionId: string;
  spaceId: string;
  tool: string;
  toolName?: string;
  readOnly: boolean;
  calledBy: string;
  askedBy?: string;
  decidedBy?: string;
  approvalId?: string;
  status: ConnectionCallStatus;
  successful?: boolean;
  result?: unknown;
  at: string;
}

/** One judged thread of a space graph: Jev's judgment and the thread's edges, as of `fingerprint`. */

export interface StoredGraphThread {
  spaceId: string;
  rootMessageId: string;
  /** What was judged: the thread's live messages and the candidates found in them. A different value means judge again. */
  fingerprint: string;
  /** The offset of the thread's newest message when it was judged: a cheap "is this stale" for reads. */
  lastOffset: number;
  judgedAt: string;
  judgment: ThreadJudgment;
}

/** A candidate topic Jev has judged. `real` under the bar = refused, kept so it is not asked about again. */
export interface StoredGraphTopic {
  spaceId: string;
  key: string;
  label: string;
  category: GraphTopicCategory;
  real: number;
  /** Threads it occurred in when judged. */
  threads: number;
  /** Jev judged it the same thing as this topic, which carries its edges. */
  aliasOf?: string;
}

export interface MessageWindow {
  beforeOffset?: number;
  afterOffset?: number;
  limit?: number;
}

export interface AssetRecord {
  id: string;
  path: string;
  version: number;
  updatedAt: string;
  state: 'live' | 'deleted';
  /** Present when the head version is binary. */
  blob?: BlobInfo;
  /** The attribution of the change-set that produced the head version (listings only). */
  lastEditedBy?: Attribution;
  /** Pinned to the top of Files (2026-12-21): who and when. */
  pinned?: { by: Attribution; at: string };
}

/** One version's stored data: exactly one side is populated (spec §6: one namespace, one log). */
export interface AssetVersionData {
  content: string | null;
  blob: BlobInfo | null;
}

/**
 * Notify level (push.ts): what a member wants pushed, org-wide.
 */
export type PushLevel = 'off' | 'mentions' | 'dms' | 'all';

/** Spaces authorize reads through their own upload registries because blob bytes
 * are shared across the deployment (2026-11-24, orgs return). */
export interface StoredSpaceBlob {
  spaceId: string;
  hash: string;
  size: number;
  mime: string;
  /** Pixel dimensions for sniffed images (BlobInfo doc) — display hint, may be absent. */
  width?: number;
  height?: number;
  uploadedBy: string;
  uploadedAt: string;
}

/** An image the whole org may read (core/images.ts): an avatar or the logo. */
export interface StoredOrgImage {
  hash: string;
  size: number;
  mime: string;
  width?: number;
  height?: number;
  uploadedBy: string;
  uploadedAt: string;
}

export interface StoredInvite {
  token: string;
  /** The spaces it lists, in the order given; empty = the org and its default spaces only (2026-10-19). */
  spaceIds: string[];
  createdBy: string;
  createdAt: string;
  expiresAt?: string;
  revoked: boolean;
  /** A guest invite (2026-12-10): joins only its listed spaces, and a new member comes in as a guest. */
  guest?: boolean;
}

/**
 * The stored name of every direct space — a constant placeholder, never
 * displayed: clients label a DM by its other participant's current name.
 */
export const DIRECT_SPACE_NAME = 'Direct message';
/** A person's Home (`Space.home`, 2026-12-25): a direct space, so a placeholder too, and the one a client that knows no Home would show. */
export const HOME_SPACE_NAME = 'Home';

/**
 * A DM's identity: its sorted participant ids, JSON-encoded (unambiguous for
 * any member id). Both drivers key their uniqueness guard on exactly this
 * string, and `participants` on the wire is its decoding.
 */
export function directKeyFor(participants: readonly string[]): string {
  return JSON.stringify([...participants].sort());
}

/** A durable, offsetted fact as stored — exactly what WS replay sends. */
/** An agent key as stored: its metadata plus the SHA-256 of the secret (never the secret). */
export interface StoredAgentKey extends AgentKey {
  hash: string;
}

/** A platform credential as stored (spec §8 Connectors, 2026-09-30): what its owner sees, plus the sealed secret. */
export interface StoredAgentCredential extends AgentCredential {
  agentId: string;
  sealed: string;
  sealedScope?: string;
}

/**
 * A managed agent's hosting as stored (spec §8 Maritime, 2026-10-26): what its
 * owner sees, plus the row's own id, the member it is bound to once that
 * exists, the end-user key Rowboat named the agent by on the platform, and
 * what was asked for.
 */
export interface StoredAgentHosting extends AgentHosting {
  id: string;
  agentId?: string;
  externalUserId: string;
  kind: string;
  displayName: string;
  /** The Rowboat account the agent bills to (2026-11-04), when the deployment bills: its owner's subject at the issuer. */
  billingCustomer?: string;
}

/** An alert hook as stored (spec §8 Alerts, 2026-10-03): what its owner sees, plus the hash of its secret. */
/** An agent's signal as stored (2026-12-17, Muse): its token and what its page shows. */
export interface StoredAgentSignal {
  agentId: string;
  token: string;
  createdAt: string;
  polledAt?: string;
  testedAt?: string;
  testAnsweredAt?: string;
}

export interface StoredAgentHook extends AgentHook {
  agentId: string;
  tokenHash: string;
}

export interface StoredEvent {
  offset: number;
  at: string;
  event: SpaceEvent;
}

/**
 * A reaction as stored: keyed (spaceId, messageId, emoji, by.memberId) — one
 * per member+emoji, Slack semantics.
 */
export interface StoredReaction {
  offset: number;
  spaceId: string;
  messageId: string;
  emoji: string;
  by: Attribution;
  at: string;
}

/**
 * A poll vote as stored: keyed (spaceId, messageId, answerId, by.memberId) —
 * the reactions shape with an answer id in the emoji's seat. The poll
 * definition itself rides on the message row; votes fold in on reads.
 */
export interface StoredPollVote {
  spaceId: string;
  messageId: string;
  answerId: number;
  by: Attribution;
  at: string;
}

/** A message search hit: the row plus a raw-body excerpt (mentions unresolved). */
export interface MessageSearchRow {
  message: Message;
  snippet: string;
}

/** An asset search hit: snippet present only for extracted-content matches. */
export interface AssetSearchRow {
  spaceId: string;
  record: AssetRecord;
  snippet?: string;
}

/**
 * A thread in a search (2026-12-11): its root, how many of its messages
 * matched, the newest one's id, and whether its name matched.
 */
export interface ThreadSearchRow {
  root: Message;
  matches: number;
  bestId?: string;
  titleMatch: boolean;
  /** The newest match, else the root's last activity. */
  at: string;
}

/**
 * Where a search looks: one space, or every space a member is in, in this
 * org (2026-12-10, the org's search). The member's spaces are worked out in
 * the query itself, so no list of space ids crosses into the store.
 */
export type SearchScope = { spaceId: string } | { memberId: string };

/** A member's row for one thread: the follow flag and the cursor (read state, 2026-09-09). */
export interface ActivityQuery {
  spaceIds: string[];
  /** Absent = every kind. */
  kinds?: ReadonlySet<ActivityKind>;
  /** Strictly older than this (at, then item id) — the page cursor. */
  before?: { at: string; id: string };
  limit: number;
  unreadOnly: boolean;
}

export interface ActivityRow {
  /** `m:<messageId>` or `r:<messageId>:<emoji>` — the sort tiebreak and the cursor. */
  id: string;
  kind: ActivityKind;
  spaceId: string;
  message: Message;
  /** The author, or every reactor newest first. */
  actors: Attribution[];
  emoji?: string;
  at: string;
  unread: boolean;
}

export interface ThreadReadMark {
  /** The bell: every reply pings and badges. */
  following: boolean;
  /** Out of the member's world (2026-12-07); never also following. */
  unfollowed: boolean;
  readOffset: number;
}

/** One space's numbers in the unread snapshot. */
export interface UnreadSpaceRow {
  spaceId: string;
  head: number;
  readOffset: number;
  unreadRoots: number;
  /** Mentions in the unread roots only; the snapshot adds its threads'. */
  unreadRootMentions: number;
}

/** One followed thread with unread replies — the unread snapshot's thread entry. */
export interface UnreadThreadRow {
  spaceId: string;
  rootMessageId: string;
  readOffset: number;
  lastReplyOffset: number;
  /** Live replies past readOffset, not the member's own. Always ≥ 1 in a listing. */
  unreadReplies: number;
  /** Of those, the ones addressed to the member (a token naming them, or @here). */
  unreadMentions: number;
}

/**
 * A position as stored (2026-12-01; one tree since 2026-12-02): whom it
 * reports to is stored, and `manual` is the file's id in its channel. Its
 * channel and the work that follows it are worked out on read.
 */
export interface StoredPosition {
  id: string;
  title: string;
  reportsTo?: string;
  holder?: string;
  manual?: string;
  createdBy: Attribution;
  createdAt: string;
  updatedBy?: Attribution;
  updatedAt?: string;
}

/** A named team as stored (2026-12-02): a name on its head position, and its channel. */
export interface StoredTeam {
  id: string;
  headId: string;
  name: string;
  spaceId: string;
  purpose?: string;
  createdBy: Attribution;
  createdAt: string;
  updatedBy?: Attribution;
  updatedAt?: string;
}

/** Where one run of a wake-up is: waiting (or waiting to be retried), running, or ended. */
export type WakeUpRunStatus = 'pending' | 'running' | 'completed' | 'failed' | 'cancelled';

/** A wake-up's next start and latest run: Harbor's own bookkeeping, read by the worker's tests and never sent to a client. */
export interface WakeUpState {
  nextRunAt?: string;
  lastRun?: { scheduledFor: string; status: WakeUpRunStatus; error?: string; updatedAt: string };
}

/** One start of a wake-up that came due, as the worker carries it out (migration 078). */
export interface StoredWakeUpRun {
  id: string;
  spaceId: string;
  entryId: string;
  scheduledFor: string;
  attempts: number;
}

type SlackSuggestion = import('@rowboat/spaces-protocol').SlackSuggestion;
export type StoredSlackSuggestion = Omit<SlackSuggestion, 'destinations'> & SlackSuggestion['destinations'][number];

export interface StoredSlackJob {
  ownerId: string;
  key: string;
  job: import('@rowboat/spaces-protocol').SlackImportJob;
  payload: import('./imports/slack.js').SlackPreview | null;
}

export interface Store {
  getSlackProfileLink(spaceId: string, workspace: string, userId: string): Promise<string | undefined>;
  putSlackProfileLink(spaceId: string, workspace: string, userId: string, memberId: string | null): Promise<void>;
  saveSlackCandidates(spaceId: string, workspace: string, people: import('./imports/slack.js').SlackEmailCandidate[]): Promise<void>;
  slackSuggestions(actorId: string, key?: import('@rowboat/spaces-protocol').ReviewSlackSuggestion): Promise<StoredSlackSuggestion[]>;
  setSlackSuggestionDismissed(spaceId: string, workspace: string, userId: string, match: StoredSlackSuggestion | null): Promise<void>;
  resolveSlackSuggestion(spaceId: string, workspace: string, userId: string): Promise<void>;
  setSlackRoster(spaceId: string, memberIds: string[]): Promise<void>;
  onSlackRoster(spaceId: string, workspace: string, userId: string): Promise<boolean>;
  getSlackJobByKey(key: string): Promise<StoredSlackJob | undefined>;
  putSlackJob(record: StoredSlackJob): Promise<void>;
  getSlackJob(id: string): Promise<StoredSlackJob | undefined>;
  listSlackJobs(ownerId?: string): Promise<StoredSlackJob[]>;
  getSlackSource(ownerId: string, workspace: string, channelId: string): Promise<string | undefined>;
  putSlackSource(ownerId: string, workspace: string, channelId: string, spaceId: string): Promise<void>;
  // members (org-level)
  getMember(id: string): Promise<Member | undefined>;
  putMember(member: Member): Promise<void>;
  patchAvailability(id: string, patch: NonNullable<Member['availability']>): Promise<void>;
  /** Switch an agent between channel and personal (2026-10-27): the one write of the flag after creation. */
  setAgentPersonal(id: string, personal: boolean): Promise<void>;
  /** Make an agent a super agent or an ordinary one again (2026-11-02): the one write of the setting. */
  setAgentSuper(id: string, superAgent: SuperAgent | null): Promise<void>;
  /** An agent's description (its title) and instructions, both whole: null clears one (2026-10-29). */
  setAgentProfile(id: string, profile: { title: string | null; instructions: string | null }): Promise<void>;
  recordProfileEmail(memberId: string, email: string | null): Promise<void>;
  reviewEmails(): Promise<{ id: string; email: string }[]>;
  /** The email a person signs in with, lowercased, as their last sign-in gave it; undefined when it gave none. */
  getProfileEmail(memberId: string): Promise<string | undefined>;
  /** The whole org roster — operator-side reads only (the mentions backfill). */
  listAllMembers(): Promise<Member[]>;
  /**
   * The ids of everyone in a space with this member, DMs included, and the
   * member's own: all a guest sees of the org (spec §4 Guests, 2026-12-10).
   */
  listMemberIdsSharingSpaceWith(memberId: string): Promise<Set<string>>;
  /** Make a person a guest or a full member again; a guest is never an admin, so the caller has checked the role. */
  setMemberGuest(memberId: string, guest: boolean): Promise<void>;
  /** A person's switch for their own agent on the server (2026-12-24): whether it answers a message that mentions them. */
  setMemberAnswersMentions(memberId: string, on: boolean): Promise<void>;
  /** A person's switch for their own agent on the server as a whole (2026-12-24 as Home; the one switch since 2026-12-25). */
  setMemberHome(memberId: string, on: boolean): Promise<void>;
  /** A person's switch for their agent looking at their spaces unasked (2026-12-25). */
  setMemberProactive(memberId: string, on: boolean): Promise<void>;
  // People's own agents' looks across their spaces (2026-12-24, connectors/own-agent/looks.ts): one row per person.
  /** Something was said in a space: every person in it whose agent looks unasked (`proactive`), but the author, is owed a look at `dueAt`, unless one is already owed. */
  noteLookActivity(input: { spaceId: string; authorId: string; dueAt: string; sinceAt: string; at: string }): Promise<void>;
  listDueLooks(now: string, lockedBefore: string, limit: number): Promise<Array<{ memberId: string; dueAt: string }>>;
  /** Take a due look in one statement: clears `due_at`, sets the lock, answers the time it has read up to. Undefined when another worker took it. */
  claimLook(input: { memberId: string; expected: string; lockedBefore: string; at: string }): Promise<{ sinceAt: string } | undefined>;
  /** End a look: release the lock, and with `readTo` move on how far it has read. */
  settleLook(input: { memberId: string; lockedAt: string; readTo?: string; at: string }): Promise<void>;
  getLook(memberId: string): Promise<{ dueAt?: string; sinceAt: string; lockedAt?: string } | undefined>;
  /** What was said in these spaces in a stretch of time by anyone but one member, newest first. */
  listMessagesSaidSince(input: { spaceIds: string[]; after: string; upTo: string; exceptAuthor: string; limit: number }): Promise<Message[]>;
  /** A space's roster in join order — one statement (2026-09-22). */
  listSpaceMembers(spaceId: string): Promise<Member[]>;
  /**
   * Every member who shares a space (DMs included) with `memberId`, plus the
   * member themself — one statement (2026-09-22). The store answers the
   * question; whether discovery is bounded this way is the core's rule
   * (spaces.ts listOrgMembers; spec §5, open spaces).
   */

  // identity mapping — (issuer, subject) → member (spec §4: the token proves
  // WHO; this table says which member that is). Written only by the invite
  // ceremony (and seeding); the oidc auth driver reads, never creates.
  getMemberByIdentity(iss: string, sub: string): Promise<Member | undefined>;
  /** The identities that resolve to a member (2026-11-04: billing finds the owner's Rowboat account by its subject). */
  listIdentitiesOf(memberId: string): Promise<Array<{ iss: string; sub: string }>>;
  putIdentity(iss: string, sub: string, memberId: string): Promise<void>;
  /**
   * Account deletion (2026-10-08, revised 2026-10-13): the person behind a
   * member leaves for good. Stamps deactivated_at and drops the avatar — the
   * name stays, so attribution reads — deletes their push tokens, and
   * revokes the keys of agents they own. The identity row stays: it is what
   * refuses the next sign-in (policy.ts canSignIn). Idempotent.
   */
  deactivateMember(memberId: string, at: string): Promise<void>;
  /**
   * An admin removes a member from the org (spec §4 Roles, 2026-10-19): the
   * row stays, stamped removed_at, and an admin's role drops to member so a
   * removed admin never counts toward, or comes back as, an admin. Push
   * tokens go; keys of the member (an agent) and of agents they own are
   * revoked. The identity row stays: it is how an invite finds the same row
   * again (reactivateMember). Idempotent.
   */
  removeMemberFromOrg(memberId: string, at: string): Promise<void>;
  /** Clear removed_at: the same identity accepted an invite (2026-10-19). */
  reactivateMember(memberId: string): Promise<void>;
  /**
   * Set the admin bit. Demoting the org's last active admin answers
   * 'last_admin' and writes nothing, decided under a row lock so two admins
   * demoting each other cannot both pass (spec §4 Roles: at least one admin).
   */
  setMemberRole(memberId: string, role: MemberRole): Promise<'ok' | 'last_admin'>;

  // org settings (2026-10-19): one row per org once an admin sets one; no row = the defaults.
  getOrgSettings(): Promise<OrgSettings>;
  setInvitePolicy(policy: InvitePolicy, by: string, at: string): Promise<void>;

  // the org's own model key (2026-12-20, migration 090): one row while a key is set.
  getOrgModelKey(): Promise<StoredOrgModelKey | undefined>;
  putOrgModelKey(key: StoredOrgModelKey): Promise<void>;
  deleteOrgModelKey(): Promise<void>;
  /** Ro on or off for the org (spec §8 Jev, 2026-10-30). */

  // spaces — `kind` (migration 014) rides the row; a direct space also
  // stores its direct key, and putSpace MUST refuse a second direct space
  // with the same key (the get-or-create race guard the service relies on).
  putSpace(space: Space): Promise<void>;
  getSpace(id: string): Promise<Space | undefined>;
  /** Shared spaces only unless `includeDirect` — the listing's compatibility posture (api.ts). */
  browseSpaces(memberId: string): Promise<Array<{ space: Space; joined: boolean }>>;
  listSpacesFor(memberId: string, opts?: { includeDirect?: boolean }): Promise<Space[]>;
  /** Every space on the org, DMs included — operator-side reads only (the mentions backfill). */
  listAllSpaces(): Promise<Space[]>;
  /** The org's default spaces (spec §5 answer 3), oldest first — archived ones included; the caller skips them. */
  listDefaultSpaces(): Promise<Space[]>;
  /** How many spaces of each kind the org holds — what makes it a group chat (policy.ts isGroupChat). */
  countSpacesByKind(): Promise<{ shared: number; direct: number }>;
  /** The space a space's own agent is the agent of (Space.agentId), if it is one. */
  getSpaceOfAgent(agentId: string): Promise<Space | undefined>;
  /** The DM whose participants encode to `directKey` (directKeyFor), if it exists. Never a person's Home, which has its one participant's key too. */
  getDirectSpace(directKey: string): Promise<Space | undefined>;
  /** A person's Home (`Space.home`, 2026-12-25), if they ever turned their own agent on. */
  getHomeSpace(memberId: string): Promise<Space | undefined>;

  // membership
  getMembership(spaceId: string, memberId: string): Promise<Membership | undefined>;
  listMemberships(spaceId: string): Promise<Membership[]>;
  /** The spaces that report to this one (Space.reportsTo, 2026-12-18), oldest first. */
  listSpacesReportingTo(spaceId: string): Promise<Space[]>;
  putMembership(membership: Membership): Promise<void>;
  /** Delete the space row; every space-keyed table cascades from it (migration 039). */
  deleteSpace(spaceId: string): Promise<void>;
  deleteMembership(spaceId: string, memberId: string): Promise<void>;

  // push (push.ts): per-device Expo tokens, per-member notify level.
  // A token is org-scoped and unique; re-registering moves it to its member.
  putPushToken(memberId: string, token: string, updatedAt: string): Promise<void>;
  /** Operator-side prune (push.ts): Expo names a dead device by token alone. */
  deletePushToken(token: string): Promise<void>;
  /** A member forgetting one of THEIR devices — a token registered to someone else is left alone. */
  deleteMemberPushToken(memberId: string, token: string): Promise<void>;
  listPushTokens(memberId: string): Promise<string[]>;
  setPushLevel(memberId: string, level: PushLevel): Promise<void>;
  /** Absent = the member never registered — treat as the default ('dms'). */
  getPushLevel(memberId: string): Promise<PushLevel | undefined>;

  // assets — id-keyed (the id IS the wire identity, 2026-09-14); every
  // version's data is kept; version 0 reads as { content: '', blob: null }
  listAssets(spaceId: string, includeDeleted: boolean): Promise<AssetRecord[]>;
  /** The live occupant of a path, if any — what create and move check before claiming a name. */
  getLiveAssetByPath(spaceId: string, path: string): Promise<AssetRecord | undefined>;
  getAssetById(spaceId: string, assetId: string): Promise<AssetRecord | undefined>;
  /** Insert the assets row (its first version arrives via putAssetVersion). */
  createAsset(spaceId: string, record: AssetRecord): Promise<void>;
  getAssetVersion(spaceId: string, assetId: string, version: number): Promise<AssetVersionData | undefined>;
  /** Writes the version row and bumps the head (version, updatedAt, head blob). */
  putAssetVersion(spaceId: string, assetId: string, version: number, data: AssetVersionData, updatedAt: string): Promise<void>;
  setAssetPath(spaceId: string, assetId: string, path: string, updatedAt: string): Promise<void>;
  setAssetState(spaceId: string, assetId: string, state: 'live' | 'deleted', updatedAt: string): Promise<void>;
  /** Pin (with who and when) or unpin (null); the file's version and updatedAt stay as they are. */
  setAssetPinned(spaceId: string, assetId: string, pinned: { by: Attribution; at: string } | null): Promise<void>;

  // uploaded blobs (space-scoped registry; bytes live in the BlobStore)
  /** First write wins — re-uploading the same bytes never changes the recorded mime/uploader. */
  putSpaceBlob(blob: StoredSpaceBlob): Promise<void>;
  getSpaceBlob(spaceId: string, hash: string): Promise<StoredSpaceBlob | undefined>;
  /** Every hash a space has registered — read before the space is deleted, while the rows exist. */
  listSpaceBlobHashes(spaceId: string): Promise<string[]>;
  /** Of `hashes`, the ones no space of this org and no profile image or logo still uses: bytes safe to delete. */
  unreferencedBlobs(hashes: string[]): Promise<string[]>;

  // profile images (org-scoped registry; bytes live in the BlobStore)
  /** First write wins, as putSpaceBlob. */
  putOrgImage(image: StoredOrgImage): Promise<void>;
  getOrgImage(hash: string): Promise<StoredOrgImage | undefined>;
  /** The org's logo hash, or undefined when none is set. */
  getOrgLogo(): Promise<string | undefined>;
  /** null clears it. */
  setOrgLogo(hash: string | null, by: string, at: string): Promise<void>;

  // change log (append-only). ChangeSet.assetId is the lineage key: per-file
  // history is a filter instead of a chain walk.
  appendChangeSet(changeSet: ChangeSet): Promise<void>;
  getChangeSet(spaceId: string, id: string): Promise<ChangeSet | undefined>;
  /** Newest first. `assetId` filters to one file's lineage; `beforeOffset` pages backwards. */
  listChangeSets(
    spaceId: string,
    opts: { assetId?: string; beforeOffset?: number; limit: number },
  ): Promise<ChangeSet[]>;

  // topics & messages — the annotation model (migration 011): messages form
  // one stream per space with a write-once threadRoot pointer; a topic is one
  // row pointing at a root, holding title + archived, and never any messages.
  getTopic(spaceId: string, topicId: string): Promise<Topic | undefined>;
  /** The topic annotating this thread, if one exists (rootMessageId is unique). */
  getTopicByRoot(spaceId: string, rootMessageId: string): Promise<Topic | undefined>;
  /**
   * Insert or update (retitle / archive flips) — the row is the whole object
   * EXCEPT the document link, which only setTopicDocument writes.
   */
  putTopic(topic: Topic): Promise<void>;
  /** Point the topic at one asset (by id) or clear it (null). Reads carry it as Topic.documentAssetId. */
  setTopicDocument(spaceId: string, topicId: string, assetId: string | null): Promise<void>;
  /** "Convert back to thread": the row goes, the messages never knew it existed. */
  deleteTopic(spaceId: string, topicId: string): Promise<void>;
  listTopics(spaceId: string, includeArchived: boolean): Promise<Topic[]>;
  getMessage(spaceId: string, messageId: string): Promise<Message | undefined>;
  /**
   * The stream: ROOT messages only (threadRoot null), oldest first. With
   * opts: the NEWEST `limit` roots whose offset is below `beforeOffset`
   * (when given) — still returned oldest first.
   */
  listStream(spaceId: string, opts?: MessageWindow): Promise<Message[]>;
  /** The inline view (2026-10-25): every message, roots and replies, by offset, same window semantics as listStream. */
  listConversation(spaceId: string, opts?: MessageWindow): Promise<Message[]>;
  /** One flat thread's replies (threadRoot = rootMessageId), same window semantics as listStream. */
  listThread(spaceId: string, rootMessageId: string, opts?: MessageWindow): Promise<Message[]>;
  listMessagesBySpace(spaceId: string): Promise<Message[]>;
  appendMessage(message: Message): Promise<void>;
  /** A message's sealed secrets (2026-11-04), written with it; the message row keeps only names and readers. */
  putMessageSecrets(spaceId: string, messageId: string, secrets: Array<{ name: string; sealed: string }>): Promise<void>;
  /** One sealed secret, if the message still has it. */
  getMessageSecret(spaceId: string, messageId: string, name: string): Promise<string | undefined>;
  /**
   * Recompute a root's reply denorm (replyCount = live replies, lastReplyAt =
   * newest reply, replyAuthors = who replied) from the truth. Called inside the space lock whenever a
   * reply is appended or tombstoned — recompute beats deltas because deletes
   * and replays can't drift it.
   */
  refreshReplyStats(spaceId: string, rootMessageId: string): Promise<void>;
  /** A plain thread's archive flag (archiveThread, 2026-11-03) on its root. */
  setThreadArchived(spaceId: string, rootMessageId: string, archived: boolean): Promise<void>;
  /** The space's archived roots, newest activity first. */
  listArchivedRoots(spaceId: string): Promise<Message[]>;
  /** A session's mark (Message.session, 2026-11-05) on its root; null clears it. */
  setThreadSession(spaceId: string, rootMessageId: string, session: SessionMark | null): Promise<void>;
  /**
   * A member's threads in these spaces (myThreads, 2026-11-05): live roots
   * they posted that have replies or are sessions, and roots they follow,
   * newest activity first, at most `limit`. Archived ones too; the caller sorts them.
   */
  listMemberThreadRoots(memberId: string, spaceIds: string[], limit: number): Promise<Message[]>;
  /** The invocations still in flight in these spaces (queued, pending, working, waiting): where each thread's agents stand. */
  listOpenInvocationStates(spaceIds: string[]): Promise<Array<{ spaceId: string; threadRootId: string; state: InvocationState }>>;
  /**
   * Tombstone: blanks the row's body and summary, drops its secrets (2026-11-04), and sets deletedAt — and redacts the
   * stored `message` event the same way. That event rewrite is the one
   * mutation the log allows: a deleted body must be unrecoverable, replay
   * included. The message_deleted event itself is appended by the service.
   */
  markMessageDeleted(spaceId: string, messageId: string, deletedAt: string): Promise<void>;
  /** Body, summary (absent = none) + the re-stamped addresses (mentions.ts), row and stored event alike; search text follows them. */
  markMessageEdited(spaceId: string, messageId: string, body: string, editedAt: string, stamps: MentionStamps, summary?: string): Promise<void>;
  /** Stamps only (the backfill): derived data, no content change, no event. */
  restampMessage(spaceId: string, messageId: string, stamps: MentionStamps): Promise<void>;

  // search — one space or a member's spaces (SearchScope), per kind (the
  // contract categorizes; see protocol search.ts for ordering semantics).
  // Tombstones never match (their bodies are blank); deleted assets are
  // filtered, not de-indexed.
  /** Body matches, newest first: by offset in one space, by postedAt across spaces. */
  searchMessages(scope: SearchScope, query: SearchQuery, limit: number): Promise<MessageSearchRow[]>;
  /** Title matches, best first. */
  searchTopics(scope: SearchScope, query: SearchQuery, limit: number): Promise<Topic[]>;
  /** Live assets by extracted content or path; path matches rank first. */
  searchAssets(scope: SearchScope, query: SearchQuery, limit: number): Promise<AssetSearchRow[]>;
  /** Message matches grouped by thread, with the threads whose name matches: name matches first, then most matches, then newest. */
  searchThreads(scope: SearchScope, query: SearchQuery, limit: number): Promise<ThreadSearchRow[]>;

  // reactions — per-(member, emoji) toggles on messages
  getReaction(spaceId: string, messageId: string, emoji: string, memberId: string): Promise<StoredReaction | undefined>;
  putReaction(reaction: StoredReaction): Promise<void>;
  deleteReaction(spaceId: string, messageId: string, emoji: string, memberId: string): Promise<void>;
  /** Oldest first (fold order). */
  listReactionsByMessage(spaceId: string, messageId: string): Promise<StoredReaction[]>;
  /** All reactions on the given messages (one page's fold), oldest first. */
  listReactionsForMessages(spaceId: string, messageIds: string[]): Promise<StoredReaction[]>;

  // link cards (2026-12-20, migration 091): what Harbor fetched for a message's links, beside the message, never in it
  /** Upsert: a later fetch of the same link (after an edit) replaces the card. */
  putLinkPreviews(spaceId: string, messageId: string, previews: LinkPreview[], at: string): Promise<void>;
  /** Every stored card on the given messages; the caller orders them by the body. */
  listLinkPreviewsForMessages(spaceId: string, messageIds: string[]): Promise<Array<{ messageId: string; preview: LinkPreview }>>;

  // poll votes — per-(member, answer) toggles, mirroring reactions
  getPollVote(spaceId: string, messageId: string, answerId: number, memberId: string): Promise<StoredPollVote | undefined>;
  putPollVote(vote: StoredPollVote): Promise<void>;
  deletePollVote(spaceId: string, messageId: string, answerId: number, memberId: string): Promise<void>;
  /** Oldest first (fold order). */
  listPollVotesByMessage(spaceId: string, messageId: string): Promise<StoredPollVote[]>;
  /** Bulk fold for a page of messages (mirrors listReactionsForMessages), oldest first. */
  listPollVotesForMessages(spaceId: string, messageIds: string[]): Promise<StoredPollVote[]>;
  /**
   * Early close: stamps `endedAt` on the message row's poll. The stored
   * `message` event keeps its at-post poll — replay folds the `poll_ended`
   * event instead (nothing to redact here, unlike deletion/editing).
   */
  markPollEnded(spaceId: string, messageId: string, endedAt: string): Promise<void>;

  // invites
  putInvite(invite: StoredInvite): Promise<void>;
  getInvite(token: string): Promise<StoredInvite | undefined>;

  // read state (2026-09-09) — per-member cursors in offsets, never on the log.
  // Stream marks: one per (space, member). Thread marks: one per (space,
  // root, member), existing only for threads the member follows (or once
  // followed — `following` false keeps the cursor).
  /** The member's stream mark; 0 = never marked. */
  getStreamReadMark(spaceId: string, memberId: string): Promise<number>;
  /** Monotone upsert — greatest(stored, offset). Returns the stored mark. */
  advanceStreamReadMark(spaceId: string, memberId: string, offset: number, at: string): Promise<number>;
  getThreadReadMark(spaceId: string, rootMessageId: string, memberId: string): Promise<ThreadReadMark | undefined>;
  /** Create the row (mark 0) or flip `following` on the existing one; the mark survives an unfollow. */
  setThreadFollowing(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    following: boolean,
    at: string,
  ): Promise<ThreadReadMark>;
  /** Set the follow and the bell together (2026-12-07): one write, the mark untouched. */
  setThreadFollowState(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    state: { following: boolean; unfollowed: boolean },
    at: string,
  ): Promise<ThreadReadMark>;
  /**
   * Monotone upsert — greatest(stored, offset). A thread the member does not
   * follow takes a mark too (the row is created with `following: false`):
   * reading clears Activity there, while badges and counts stay followed-only.
   */
  advanceThreadReadMark(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    offset: number,
    at: string,
  ): Promise<number>;
  /**
   * The unread snapshot's per-space numbers for every space named, in one
   * round trip (2026-12-07): head, the member's stream mark (0 = never
   * marked), roots past it that are neither the member's nor tombstoned, and
   * of those the ones addressed to them (a mention token naming them, or
   * @here). Spaces come back in the order given.
   */
  listUnreadSpaceCounts(memberId: string, spaceIds: string[]): Promise<UnreadSpaceRow[]>;
  /**
   * Followed threads with ≥1 live reply past the member's mark by someone
   * else, across the spaces named in one round trip (2026-12-07), newest
   * activity first within each space.
   */
  listUnreadFollowedThreads(memberId: string, spaceIds: string[]): Promise<UnreadThreadRow[]>;
  /** The threads the member unfollowed in these spaces (2026-12-07). */
  listUnfollowedThreads(memberId: string, spaceIds: string[]): Promise<Array<{ spaceId: string; rootMessageId: string }>>;
  /** Members following a thread (notifications, 2026-09-10): who a reply in it is told about. */
  listThreadFollowers(spaceId: string, rootMessageId: string): Promise<string[]>;

  // activity (2026-09-10): the member's feed as a query over the facts above
  /**
   * Everything involving the member in the given spaces, newest first, at
   * most `limit` rows, older than `before` when given. Message kinds resolve
   * by priority (mention > here > dm > reply); reactions fold per (message,
   * emoji). `unread` is decided here — marks for messages, the seen mark for
   * reactions — so `unreadOnly` pages correctly.
   */
  listActivity(memberId: string, query: ActivityQuery): Promise<ActivityRow[]>;
  /**
   * "Mark everything read" for threads (2026-09-11): every thread in `spaceIds`
   * holding an Activity row for the member — a mention, an @here, a reply in a
   * DM, a reply in a thread they follow — takes a mark at its newest live reply
   * (created unfollowed when no row exists). Returns only the marks that moved.
   */
  readAllThreads(memberId: string, spaceIds: string[], at: string): Promise<Array<{ spaceId: string; rootMessageId: string; readOffset: number }>>;
  getActivitySeenAt(memberId: string): Promise<string | undefined>;
  /** Monotone: an older `at` leaves the mark; returns the mark that stands. */
  advanceActivitySeenAt(memberId: string, at: string): Promise<string>;
  /** Every mark the member holds in the space (leave / removal). */
  deleteReadMarks(spaceId: string, memberId: string): Promise<void>;

  // event log (one durable sequence per space, offsets start at 1)
  head(spaceId: string): Promise<number>;
  /** `offset` must be head+1 — the caller allocates inside the space lock. */
  appendEvent(spaceId: string, stored: StoredEvent): Promise<void>;
  listEventsAfter(spaceId: string, afterOffset: number): Promise<StoredEvent[]>;

  // --- agent keys (spec §4 Agent members, 2026-09-29) ---
  /** Agent members, by display name: every one, or those `ownerId` owns. */
  listAgents(ownerId: string | null): Promise<Member[]>;
  putAgentKey(key: StoredAgentKey): Promise<void>;
  getAgentKey(id: string): Promise<StoredAgentKey | undefined>;
  getAgentKeyByHash(hash: string): Promise<StoredAgentKey | undefined>;
  listAgentKeys(agentIds: string[]): Promise<AgentKey[]>;
  /** Stamp revocation once; a revoked key stays revoked at its first time. */
  revokeAgentKey(id: string, at: string): Promise<void>;
  /** Record use, at most once per `since` window, so authentication rarely writes. */
  touchAgentKey(id: string, at: string, since: string): Promise<void>;

  // --- connectors Harbor runs (spec §8 Connectors, 2026-09-30) ---
  /** Agent members whose connection is one of these. */
  listAgentsByConnection(connections: readonly string[]): Promise<Member[]>;
  getAgentCredential(agentId: string): Promise<StoredAgentCredential | undefined>;
  listAgentCredentials(agentIds: string[]): Promise<StoredAgentCredential[]>;
  /** Set or replace an agent's credential; a replacement clears its rejection. */
  putAgentCredential(credential: StoredAgentCredential): Promise<void>;
  /** Mark it rejected by its platform; true only the first time, until it is replaced. */
  rejectAgentCredential(agentId: string, at: string, reason: string): Promise<boolean>;
  getAgentHook(agentId: string): Promise<StoredAgentHook | undefined>;
  listAgentHooks(agentIds: string[]): Promise<StoredAgentHook[]>;
  /** Set or replace an agent's hook; a replacement's secret is the only one that works. */
  putAgentHook(hook: StoredAgentHook): Promise<void>;
  deleteAgentHook(agentId: string): Promise<void>;
  /** An agent's signal (2026-12-17), by its agent or by its token. */
  getAgentSignal(agentId: string): Promise<StoredAgentSignal | undefined>;
  getAgentSignalByToken(token: string): Promise<StoredAgentSignal | undefined>;
  /** Make or replace an agent's signal: a new token and a fresh record. */
  putAgentSignal(signal: StoredAgentSignal): Promise<void>;
  /** The agent checked its signal: recorded only when the last record is older than `before`, so a check every few seconds writes rarely. */
  touchAgentSignal(agentId: string, at: string, before: string): Promise<void>;
  /** A test sent (answered cleared), or answered (only a test still waiting). */
  testAgentSignal(agentId: string, at: string): Promise<void>;
  answerAgentSignalTest(agentId: string, at: string): Promise<void>;
  deleteAgentSignal(agentId: string): Promise<void>;
  /** A connector's own record for one thread (its shape is the connector's). */
  getConnectionThread(agentId: string, spaceId: string, threadRootId: string): Promise<unknown | undefined>;
  putConnectionThread(agentId: string, spaceId: string, threadRootId: string, data: unknown, at: string): Promise<void>;
  /** The agents whose connector records name this platform workspace (Replicas workspace identity, 2026-12-10). */
  findConnectionWorkspace(workspaceId: string): Promise<string[]>;
  /**
   * The space agent's turns (spec §8 The space agent, 2026-12-02): the agent
   * loop's append-only event list per turn. `create` is false when the turn
   * exists; `append` is false when it doesn't. Events come back in order.
   */
  createAgentTurn(spaceId: string, turnId: string, event: unknown): Promise<boolean>;
  readAgentTurn(turnId: string): Promise<unknown[]>;
  appendAgentTurn(turnId: string, events: unknown[]): Promise<boolean>;
  deleteAgentTurn(turnId: string): Promise<void>;
  /** The agent key a connector hands its agent's workspaces: which key, and its sealed secret. */
  getConnectorKey(agentId: string): Promise<{ keyId: string; sealed: string; sealedScope: string } | undefined>;
  putConnectorKey(agentId: string, keyId: string, sealed: string, at: string): Promise<void>;

  // --- managed agents (spec §8 Maritime, 2026-10-26) ---
  getAgentHosting(agentId: string): Promise<StoredAgentHosting | undefined>;
  getHosting(id: string): Promise<StoredAgentHosting | undefined>;
  listAgentHostings(agentIds: string[]): Promise<StoredAgentHosting[]>;
  /** Every hosting row in one of these states: what the worker drives. */
  listHostingsByStatus(statuses: readonly string[]): Promise<StoredAgentHosting[]>;
  /** Insert or replace a hosting row by its id. */
  putHosting(hosting: StoredAgentHosting): Promise<void>;

  // --- invocations (spec §8 Invoking agent members, 2026-09-30) ---
  /** A new invocation, with its triggering message's offset: the queue's order. */
  insertInvocation(invocation: Invocation, messageOffset: number): Promise<void>;
  /** Replace an existing invocation's state and object, by id. */
  putInvocation(invocation: Invocation): Promise<void>;
  getInvocation(id: string): Promise<Invocation | undefined>;
  /** One agent's invocations in the given states, oldest first. */
  listInvocationsForAgent(agentId: string, states: InvocationState[]): Promise<Invocation[]>;
  /** Every person's own agent's invocations in these states (2026-12-24, Invocation.ownAgent), oldest first: what Harbor's runner of them picks up. */
  listOwnAgentInvocations(states: InvocationState[]): Promise<Invocation[]>;
  /** One agent's invocations in one conversation, in the order their messages were posted. */
  listConversationInvocations(agentId: string, spaceId: string, threadRootId: string): Promise<Invocation[]>;
  /** Conversations where a message is queued behind a working turn last heard from before `before`. */
  listSilentConversations(before: string): Promise<Array<{ agentId: string; spaceId: string; threadRootId: string }>>;
  /** A space's invocations (one thread's, when given), newest message first. */
  listSpaceInvocations(spaceId: string, threadRootId: string | null, limit: number): Promise<Invocation[]>;
  /** A space's delivered invocations since a time, counted by who asked which agent, most asked first (getSpaceTeam, 2026-12-09). */
  countSpaceInvocations(spaceId: string, since: string): Promise<SpaceTeam['links']>;
  /** The hand-off depth an agent a message mentions is invoked at (spec §8 Jev, 2026-10-07); 0 when none was recorded. */
  getMessageHops(spaceId: string, messageId: string): Promise<number>;
  putMessageHops(spaceId: string, messageId: string, depth: number): Promise<void>;
  /** Whether two members share a shared (not direct) space. */
  sharesSharedSpace(a: string, b: string): Promise<boolean>;

  // --- approvals (spec §8 part 4, 2026-10-01) ---
  insertApproval(approval: Approval): Promise<void>;
  /** Replace an existing approval's state and object, by id. */
  putApproval(approval: Approval): Promise<void>;
  getApproval(id: string): Promise<Approval | undefined>;
  getApprovalByRequest(invocationId: string, requestKey: string): Promise<Approval | undefined>;
  /** An invocation's approvals from its connector in the given states, oldest first: not a super agent's requests (2026-11-02). */
  listInvocationApprovals(invocationId: string, states: ApprovalState[]): Promise<Approval[]>;
  /** One agent's decided connector approvals its connector has not confirmed applying, oldest first. */
  listUnappliedDecisions(agentId: string): Promise<Approval[]>;
  /** The approvals riding on these messages (their cards). */
  listApprovalsForMessages(spaceId: string, messageIds: string[]): Promise<Approval[]>;

  // --- the space agents' check-ins (2026-12-24, "Home" in rowboat; connectors/space-agent/check-ins.ts) ---
  /**
   * Something was said in a space whose own agent is proactive, in that
   * message's own transaction: the agent is owed a look at `dueAt`, unless
   * one is already owed sooner. The caller decides whether the space is one
   * (core/space-agent.ts `said`).
   */
  noteCheckInActivity(input: { spaceId: string; offset: number; dueAt: string; at: string }): Promise<void>;
  /** The org's checks that have come due, earliest first; one whose check is running is left out until `lockedBefore` passes its lock. */
  listDueCheckIns(now: string, lockedBefore: string, limit: number): Promise<Array<{ spaceId: string; dueAt: string }>>;
  /** Take a due check, in one statement: only if it is still due at `expected` and no check is running. Answers how far the agent has read; undefined when another worker took it. */
  claimCheckIn(input: { spaceId: string; expected: string; lockedBefore: string; at: string }): Promise<{ sinceOffset: number } | undefined>;
  /** Release a check taken at `lockedAt`. `readTo` moves how far the agent has read; without it the next check reads from where this one began. */
  settleCheckIn(input: { spaceId: string; lockedAt: string; readTo?: number; at: string }): Promise<void>;
  /** A space's check-in row, for tests: Harbor's own bookkeeping, never on the wire. */
  getCheckIn(spaceId: string): Promise<{ dueAt?: string; sinceOffset: number; lockedAt?: string } | undefined>;

  // --- the space agent's wake-ups (2026-12-05; rules and runs since 2026-12-07) ---
  /** Keep an entry's rule: the next start it is owed, or null when it will not run again. Called in the entry's own write. */
  putWakeUp(spaceId: string, entryId: string, nextRunAt: string | null, at: string): Promise<void>;
  deleteWakeUp(spaceId: string, entryId: string): Promise<void>;
  /** The org's rules whose next start has come, earliest first, in spaces that have an agent and aren't archived. */
  listDueWakeUps(now: string, limit: number): Promise<Array<{ spaceId: string; entryId: string; nextRunAt: string }>>;
  /**
   * Take a due rule, in one statement: move it on to `next` only if it is
   * still at `expected`, and with it record the run for that start when
   * `runId` is given. False when another worker took it first.
   */
  advanceWakeUp(input: { spaceId: string; entryId: string; expected: string; next: string | null; runId: string | null; at: string }): Promise<boolean>;
  /**
   * Lock the next run that is ready for this worker, earliest first, and
   * count the attempt. Skips an entry that has a run going, so one entry
   * never runs twice at once.
   */
  claimWakeUpRun(workerId: string, now: string): Promise<StoredWakeUpRun | undefined>;
  /** Release a run: ended, or pending again from `notBefore` for a retry. */
  settleWakeUpRun(id: string, patch: { status: WakeUpRunStatus; error?: string; turnId?: string; notBefore?: string }, at: string): Promise<void>;
  /** End the runs whose worker went away mid-turn (locked before `lockedBefore`): never run again, since they may have half-acted. */
  failStaleWakeUpRuns(lockedBefore: string, error: string, at: string): Promise<number>;
  /** Each entry's next start and latest run. */
  listWakeUpStates(spaceId: string, entryIds: string[]): Promise<Map<string, WakeUpState>>;

  // --- the space calendar (2026-11-28, "channel calendar" in rowboat) ---
  /** Write an entry as it now stands, new or changed. */
  putCalendarEntry(entry: CalendarEntry): Promise<void>;
  getCalendarEntry(spaceId: string, id: string): Promise<CalendarEntry | undefined>;
  /**
   * The live entries that could happen between two dates (YYYY-MM-DD): those
   * starting before `before` that end on or after `onOrAfter`, or repeat
   * until then. A coarse cut; the caller computes the occurrences.
   */
  listCalendarEntries(spaceId: string, onOrAfter: string, before: string): Promise<CalendarEntry[]>;
  /** `listCalendarEntries` over several spaces at once (2026-12-19, "common cal and tasks"). */
  listCalendarEntriesIn(spaceIds: string[], onOrAfter: string, before: string): Promise<CalendarEntry[]>;
  /** These entries as they stand, deleted ones included: what their cards show. */
  listCalendarEntriesByIds(spaceId: string, ids: string[]): Promise<CalendarEntry[]>;

  // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ---
  /** Write a task as it now stands, new or changed. */
  putTask(task: Task): Promise<void>;
  getTask(spaceId: string, id: string): Promise<Task | undefined>;
  /** A space's tasks, newest first: all, or those in these statuses, or one assignee's. */
  listTasks(spaceId: string, filter: { statuses?: readonly TaskStatus[]; assignee?: string }, limit: number): Promise<Task[]>;
  /** These tasks as they stand: what their cards show. */
  listTasksByIds(spaceId: string, ids: string[]): Promise<Task[]>;
  /** The tasks naming this one as their parent, in any of the org's spaces, oldest first. */
  listTaskChildren(parentSpaceId: string, parentTaskId: string, limit: number): Promise<Task[]>;
  /** A member's own tasks in these spaces, newest first: live ones assigned to them, and ones in review they review. */
  listTasksForMember(memberId: string, spaceIds: string[], limit: number): Promise<Task[]>;
  /**
   * The tasks not done or cancelled in these spaces, whoever has them, newest
   * first (2026-12-19, "common cal and tasks"). With `finishedSince` (an ISO
   * instant in UTC), also the ones that reached an end at or after it
   * (2026-12-20).
   */
  listLiveTasks(spaceIds: string[], limit: number, finishedSince?: string): Promise<Task[]>;
  /** How many tasks in each of these spaces are not done or cancelled. */
  countLiveTasks(spaceIds: string[]): Promise<Map<string, number>>;
  /** The tasks in a space that follow any of these positions, whatever their status. */
  listTasksByPositions(spaceId: string, positionIds: string[]): Promise<Task[]>;
  /** The live tasks in these spaces that follow a position, newest first: what the chart shows as each position's work. */
  listLiveTasksWithPosition(spaceIds: string[], limit: number): Promise<Task[]>;

  // --- the org chart (2026-12-01, "pods, org charts and tasks" in rowboat; positions and teams 2026-12-02) ---
  /** Every position of the org. */
  listPositions(): Promise<StoredPosition[]>;
  putPosition(position: StoredPosition): Promise<void>;
  deletePosition(id: string): Promise<void>;
  /** Every named team of the org. */
  listTeams(): Promise<StoredTeam[]>;
  /** The named teams whose channel is this space. */
  listTeamsIn(spaceId: string): Promise<StoredTeam[]>;
  putTeam(team: StoredTeam): Promise<void>;
  deleteTeam(id: string): Promise<void>;
  putChartProposal(proposal: ChartProposal): Promise<void>;
  getChartProposal(spaceId: string, id: string): Promise<ChartProposal | undefined>;
  /** These proposals as they stand: what their cards show. */
  listChartProposalsByIds(spaceId: string, ids: string[]): Promise<ChartProposal[]>;
  /**
   * One transaction holding the org's chart lock, so chart changes run one
   * at a time. `lockSpaces` then takes the space locks a change needs, in a
   * fixed order, before it writes anything: a writer inside one space's lock
   * never waits on a row this transaction already wrote.
   */
  withChartLock<T>(fn: () => Promise<T>): Promise<T>;
  /** Inside withChartLock only. */
  lockSpaces(spaceIds: string[]): Promise<void>;

  getAgentCapabilities(agentId: string): Promise<ConnectorCapabilities | undefined>;
  /** The defaults an agent's owner set for its declared options (spec §8, 2026-10-01). */
  getAgentOptionDefaults(agentId: string): Promise<InvocationOptionValues | undefined>;
  putAgentOptionDefaults(agentId: string, defaults: InvocationOptionValues, by: string, at: string): Promise<void>;
  putAgentCapabilities(agentId: string, capabilities: ConnectorCapabilities, at: string): Promise<void>;
  /** Membership events with offset in (afterOffset, upToOffset], or to the head when upToOffset is null — the stream's join lines. */
  listMembershipEvents(spaceId: string, afterOffset: number, upToOffset: number | null): Promise<StoredEvent[]>;

  // one-time passes (the mentions backfill): a ledger so a pass that rewrites
  // content runs exactly once per org, not on every boot
  backfillDone(id: string): Promise<boolean>;
  markBackfillDone(id: string, at: string): Promise<void>;

  // space connections (spec §8 Space connections, 2026-11-28): settings and received events, never part of the log
  // Slack channels (spec §8 Slack channels, 2026-12-10).
  listSlackInstalls(): Promise<StoredSlackInstall[]>;
  getSlackInstall(teamId: string): Promise<StoredSlackInstall | undefined>;
  putSlackInstall(install: StoredSlackInstall): Promise<void>;
  deleteSlackInstall(teamId: string): Promise<void>;
  listSlackIdentities(memberId: string): Promise<StoredSlackIdentity[]>;
  getSlackIdentity(memberId: string, teamId: string): Promise<StoredSlackIdentity | undefined>;
  /** Who in this org holds a Slack user, broken or not. */
  findSlackIdentityByUser(teamId: string, userId: string): Promise<StoredSlackIdentity | undefined>;
  /** Every identity in one Slack workspace (Slack revoking tokens there names users). */
  listSlackIdentitiesIn(teamId: string): Promise<StoredSlackIdentity[]>;
  putSlackIdentity(identity: StoredSlackIdentity): Promise<void>;
  deleteSlackIdentity(memberId: string, teamId: string): Promise<void>;
  getSlackMirror(spaceId: string): Promise<StoredSlackMirror | undefined>;
  /** The mirror of a channel, in this org. */
  findSlackMirror(teamId: string, channelId: string): Promise<StoredSlackMirror | undefined>;
  listSlackMirrors(): Promise<StoredSlackMirror[]>;
  putSlackMirror(mirror: StoredSlackMirror): Promise<void>;
  deleteSlackMirror(spaceId: string): Promise<void>;
  /** Records that a message and a Slack message are the same one; false when either side already had a match (a redelivery). */
  putSlackMirrorMessage(row: StoredSlackMessage): Promise<boolean>;
  /** The Slack counterparts of these messages. */
  listSlackMirrorMessages(spaceId: string, messageIds: readonly string[]): Promise<StoredSlackMessage[]>;
  /** The message a Slack message is, by its ts. */
  findSlackMirrorMessage(spaceId: string, ts: string): Promise<string | undefined>;
  /** The Rowboat thread a Slack thread is: its root's, or the first mirrored message's in it. */
  findSlackThreadRoot(spaceId: string, threadTs: string): Promise<string | undefined>;
  /** The Slack thread a Rowboat thread is: its root's ts, or the first of its messages that reached Slack. */
  findSlackThreadTs(spaceId: string, rootId: string): Promise<string | undefined>;
  enqueueSlackOutbound(spaceId: string, messageId: string, at: string): Promise<void>;
  /** The outbound messages due by `now`, oldest first, in this org. */
  listDueSlackOutbound(now: string, limit: number): Promise<StoredSlackOutbound[]>;
  deleteSlackOutbound(spaceId: string, messageId: string): Promise<void>;
  retrySlackOutbound(spaceId: string, messageId: string, attempts: number, nextAt: string, viaBot?: boolean): Promise<void>;
  /** Takes one of Slack's events once; false for an event id already taken (a redelivery). */
  insertSlackInbound(eventId: string, envelope: unknown, at: string): Promise<boolean>;
  /** The events taken and not yet posted, oldest first. */
  listSlackInbound(limit: number): Promise<StoredSlackInbound[]>;
  deleteSlackInbound(eventId: string): Promise<void>;
  retrySlackInbound(eventId: string, attempts: number): Promise<void>;
  /** The spaces imported from a Slack workspace (by its domain) in this org, for linking a connected identity's history. */
  listSlackImportSpaces(workspace: string): Promise<string[]>;
  putConnection(connection: StoredConnection): Promise<void>;
  /** This org's connection, or undefined: the id alone must never reach another org's. */
  getConnection(id: string): Promise<StoredConnection | undefined>;
  listConnections(spaceId: string): Promise<StoredConnection[]>;
  /** Every connection in the org, for the worker. */
  listAllConnections(): Promise<StoredConnection[]>;
  deleteConnection(id: string): Promise<void>;
  /** Take an event once: false when this connection already has its id. Keeps the newest `keep` per connection. */
  insertConnectionEvent(event: StoredConnectionEvent, keep: number): Promise<boolean>;
  /** Events not yet decided, oldest first, across the org. */
  listPendingConnectionEvents(limit: number): Promise<StoredConnectionEvent[]>;
  /** Record an event's outcome, or one more failed try; anything but `pending` drops its payload. */
  settleConnectionEvent(event: Pick<StoredConnectionEvent, 'connectionId' | 'eventId' | 'outcome' | 'attempts'> & Partial<Pick<StoredConnectionEvent, 'score' | 'messageId' | 'rootMessageId'>>): Promise<void>;
  listConnectionEvents(connectionId: string, opts: { outcome?: ConnectionEventOutcome; limit: number }): Promise<StoredConnectionEvent[]>;
  /** Per connection: events posted and skipped since `since`, and when the last one arrived. */
  connectionCounts(connectionIds: string[], since: string): Promise<Map<string, { posted: number; skipped: number; lastEventAt?: string }>>;
  /** The thread a connection last posted in about a subject. */
  findConnectionThread(connectionId: string, subject: string): Promise<string | undefined>;
  /** Record a use of a connection's tools, or what became of one (the same id); keeps the newest `keep` per connection. */
  putConnectionCall(call: StoredConnectionCall, keep: number): Promise<void>;
  getConnectionCallByApproval(approvalId: string): Promise<StoredConnectionCall | undefined>;
  listConnectionCalls(connectionId: string, limit: number): Promise<StoredConnectionCall[]>;
  // the space graph (spec §8 Space graph, 2026-11-12): derived rows, rewritten whole, never part of the log
  listGraphThreads(spaceId: string): Promise<StoredGraphThread[]>;
  putGraphThread(thread: StoredGraphThread): Promise<void>;
  deleteGraphThread(spaceId: string, rootMessageId: string): Promise<void>;
  listGraphTopics(spaceId: string): Promise<StoredGraphTopic[]>;
  putGraphTopic(topic: StoredGraphTopic): Promise<void>;
  /** How many live messages the space had when its vocabulary was last judged. */
  getGraphVocabulary(spaceId: string): Promise<{ messages: number } | undefined>;
  putGraphVocabulary(spaceId: string, messages: number, at: string): Promise<void>;
  /** Everything derived for the space: turning the graph off deletes it. */
  clearGraph(spaceId: string): Promise<void>;

  // atomicity
  withSpaceLock<T>(spaceId: string | string[], fn: () => Promise<T>): Promise<T>;
}

/** The org's model key as stored: what the wire shows of it, and the key sealed (sealing.ts). */
export interface StoredOrgModelKey extends OrgModelKey {
  sealed: string;
}
