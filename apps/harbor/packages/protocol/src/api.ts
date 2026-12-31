import { z } from 'zod';
import { App, AppDataEntry, AppDataKey, AppDataScope, AppId, AppPatch, AppVersion, NewApp } from './app.js';
import { SlackSuggestion, ReviewSlackSuggestion, SlackPeoplePreview, SlackProfileLink, LinkSlackProfileInput, StartSlackImportInput, SlackImportJob, SlackImportPreview } from './slack-import.js';
import { BlobInfo } from './blob.js';
import {
  Asset,
  ChangeSet,
  CreateAsset,
  CreateAssetResult,
  DeleteAssetResult,
  MoveAssetResult,
  ProposeChange,
  ProposeChangeResult,
  ReadAssetResult,
  RestoreAssetResult,
} from './changeset.js';
import { CalendarEntryPatch, CalendarOccurrence, NewCalendarEntry } from './calendar.js';
import { NewTask, TaskPatch, TaskRefInfo } from './task.js';
import { ApplyChart, ProposeChart, SetAutonomy } from './chart.js';
import { Reporting, SetReportsTo } from './reporting.js';
import { ActingMode, CalendarEntry, CalendarEntryId, Chart, ChartProposal, PositionId, TeamId, Task, TaskId, TaskStatus, AgentCredential, AgentHook, AgentSignal, SignalNote, AgentKey, AgentKeySecret, AgentListing, Attribution, InvitePolicy, Member, MemberRole, Membership, Message, OrgModel, OrgModelKey, OrgSettings, SecretName, SessionMark, ReactionEmoji, Space, SpaceKind, SpaceVisibility, SuperAgent, PlatformInstance, Topic, UpdateAgentProfile, UpdateProfile,
  AgentHosting,
  HostingEnvVar,
  HostingConsole,
  HostingDeviceSignIn,
  HostingExecution,
  HostingFileEntry,
  HostingLogLine,
  HostingMachine,
  HostingPowerAction,
  HostingSkill,
  HostingTrigger,
  HostingSize, HostingSpend, HostingUsage, LlmProvider,
} from './core.js';
import { AssetId, AssetPath, BlobHash, ChangeSetId, MemberId, MessageId, SpaceId, StreamOffset, TopicId } from './ids.js';
import {
  AcceptInvite,
  AcceptInviteResult,
  CreateInvite,
  CreateInviteResult,
  ResolveInvite,
  ResolveInviteResult,
} from './invite.js';
import { StreamEvent } from './events.js';
import { Approval, ApprovalClose, ApprovalDecision, ApprovalId, ApprovalRequest } from './approval.js';
import { ConnectorCapabilities, Invocation, InvocationId, InvocationOptionValues, InvocationUpdate, SpaceTeam, TEAM_DAYS_MAX } from './invocation.js';
import { SearchKind, SearchResults } from './search.js';
import { SpaceGraph } from './graph.js';
import { LinkPreview } from './link-preview.js';
import { SlackChannel, SlackId, SlackMirror, SlackStatus } from './slack.js';
import {
  CONNECTION_NAME_MAX,
  CONNECTION_TRIGGERS_MAX,
  ConnectionApp,
  ConnectionAppSlug,
  ConnectionAgentAccess,
  ConnectionCall,
  ConnectionCallStatus,
  ConnectionDelivery,
  ConnectionEvent,
  ConnectionTool,
  ConnectionToolSlug,
  ConnectionEventOutcome,
  ConnectionId,
  ConnectionTriggerInput,
  ConnectionTriggerType,
  SpaceConnection,
} from './connection.js';

/** The most threads one graph read returns. */
export const GRAPH_THREAD_LIMIT_MAX = 2000;

// The render face (spec §9): REST + the live stream in events.ts. Member token
// auth on every route. Shapes here are v0 — Latitude items (pagination, ETags,
// unread counters) may be added without a contract round as long as existing
// fields keep their meaning. The admin surface (/internal/*) is deliberately
// NOT in this package — it is control-plane-facing (spec §4).

/**
 * Poll creation (the Discord create-request asymmetry: a duration in, an
 * expiry out — the org stamps `expiresAt` from its own clock). Answer ids are
 * server-assigned. The message's `body` must carry a plain-markdown fallback
 * rendering of the poll (question + numbered options) so poll-blind clients
 * still show it; poll-aware clients render the card instead.
 */
export const NewPoll = z.object({
  question: z.string().trim().min(1).max(300),
  answers: z
    .array(z.object({ text: z.string().trim().min(1).max(55), emoji: ReactionEmoji.optional() }))
    .min(2)
    .max(10),
  /** Hours until the poll closes. Default 24, max 32 days — Discord's bounds. */
  durationHours: z.number().int().min(1).max(768).optional(),
  allowMultiselect: z.boolean().optional(),
});

/**
 * A secret for the members the message mentions (2026-11-04): the value is
 * sealed apart from the message and the log, and only they read it back
 * (`readMessageSecret`). Neither the body nor the summary may contain it, so
 * a value pasted into the text too is refused rather than shown.
 */
export const NewMessageSecret = z.object({ name: SecretName, value: z.string().min(1).max(8_192) });

const NewMessage = z.object({
  /**
   * Present = a reply into the flat thread under this root (the org
   * normalizes a reply's id to its root, Slack-style); absent = a new root
   * message in the space's one stream. Posting a message never creates a
   * container — a topic exists only via createTopic.
   */
  threadRoot: MessageId.optional(),
  /**
   * In place of `threadRoot`: a reply in this calendar entry's thread
   * (2026-11-28, "channel calendar" in rowboat). An entry with no thread yet
   * gets one first, its card posted as a new root by this author, so there
   * is one thread per entry however many members post about it at once.
   */
  calendarEntryId: CalendarEntryId.optional(),
  /**
   * In place of `threadRoot`: a reply in this task's thread (2026-12-01,
   * "pods, org charts and tasks" in rowboat), as `calendarEntryId` is for an
   * entry. A task with no thread yet gets one first, its card posted as a new
   * root by this author.
   */
  taskId: TaskId.optional(),
  /** Reply-to-activity-row provenance (root posts only): the change-set this message answers. */
  anchorChangeSetId: ChangeSetId.optional(),
  body: z.string().min(1).max(65_536),
  /** A short version of a long body, shown first with "Show more" (2026-10-25). */
  summary: z.string().min(1).max(1_000).optional(),
  /** Present = this message carries a poll (immutable once posted; editMessage refuses). */
  poll: NewPoll.optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
  /**
   * Options picked for agents this message mentions (spec §8 Invocation
   * options), keyed by the agent's member id. They land on that agent's
   * invocation, uninterpreted; values for an agent the message does not
   * invoke are ignored (it invokes the agents it mentions, and in a DM with
   * an agent, that agent: spec §8, 2026-09-30).
   */
  agentOptions: z.record(MemberId, InvocationOptionValues).optional(),
  /**
   * A message meant for the people in its space (spec §8, 2026-10-27): it
   * continues no agent's conversation, and Ro tags no agent for it. A message
   * that mentions nobody otherwise invokes the agent it follows up
   * (CONTRACT.md: a thread reply, and since 2026-12-02 any message in a space
   * where a person is alone with its agent). Mentions still invoke. Honored
   * on a new root message since 2026-12-02.
   */
  peopleOnly: z.boolean().optional(),
  /**
   * Secrets for the members this message mentions (2026-11-04), who are its
   * readers from then on (Message.secrets). A message that mentions no one
   * (outside a DM) cannot carry one. Names are unique. Immutable once posted.
   */
  secrets: z.array(NewMessageSecret).max(10).optional(),
  /**
   * Start a session with this root (2026-11-05, Message.session): `/session
   * fix thread nav` posts the title as the body and marks it in one step. A
   * reply cannot carry one.
   */
  session: SessionMark.optional(),
});

/**
 * A listTopics entry: the row plus its root message (reply chips, parent
 * cards, unread anchors all need it) and the computed activity stamp the rail
 * sorts by (newest reply, else the root's post time). The rootMessage's
 * `reactions` are the at-post snapshot (not folded live) — this field is
 * title/parent material, not a message listing.
 */
export const TopicListing = Topic.extend({
  rootMessage: Message.nullable(),
  lastActivityAt: z.iso.datetime(),
});
export type TopicListing = z.infer<typeof TopicListing>;

/**
 * One space in the unread snapshot (read state, 2026-09-09). Counts exclude
 * the member's own messages and tombstones; `threads` lists only FOLLOWED
 * threads with live replies past the member's mark.
 */
export const UnreadSpace = z.object({
  spaceId: SpaceId,
  /** The space's current head offset. */
  head: StreamOffset,
  /** The member's stream mark (0 = never marked). */
  readOffset: StreamOffset,
  /** Roots after readOffset, not the member's, not deleted. */
  unreadRoots: z.number().int().nonnegative(),
  /**
   * Messages addressed to the member (a mention token naming them, or @here)
   * past the mark: unread roots plus the unread replies in followed threads.
   * The sidebar's number; `unreadRoots` is its bold.
   */
  unreadMentions: z.number().int().nonnegative(),
  threads: z.array(
    z.object({
      rootMessageId: MessageId,
      readOffset: StreamOffset,
      lastReplyOffset: StreamOffset,
      /** Live replies after readOffset, not the member's own. */
      unreadReplies: z.number().int().positive(),
      /** Of those, the ones addressed to the member. */
      unreadMentions: z.number().int().nonnegative(),
    }),
  ),
  /** The threads the member unfollowed here (2026-12-07): the app leaves them out. Absent from older orgs. */
  unfollowed: z.array(MessageId).default([]),
});
export type UnreadSpace = z.infer<typeof UnreadSpace>;

export const UnreadSnapshot = z.object({ spaces: z.array(UnreadSpace) });

/**
 * Where a member stands with a thread (2026-12-07, "follow and notify" in
 * rowboat; YouTube's subscribe and bell): `unfollowed` = the thread is out of
 * their world (the app does not draw it, it never badges, no reply pings;
 * an @-mention still reaches them), `followed` = shown, quiet, `notify` =
 * shown, and every reply pings and badges (what `following` meant before).
 * A thread they hold nothing on is `followed`.
 */
export const ThreadFollowState = z.enum(['unfollowed', 'followed', 'notify']);
export type ThreadFollowState = z.infer<typeof ThreadFollowState>;

/**
 * Where a thread stands for the member asking (2026-11-05): `needs_you` when
 * an agent in it waits on a person or it has replies they haven't read,
 * `working` while an agent's turn is queued or running, else `idle`. A
 * waiting agent wins over a working one; unread replies only show as
 * `needs_you` once no agent is still working.
 */
export const ThreadStatus = z.enum(['needs_you', 'working', 'idle']);
export type ThreadStatus = z.infer<typeof ThreadStatus>;

/** One of the member's threads (myThreads): its root, its topic when named, where it lives, and where it stands. */
export const ThreadListing = z.object({
  spaceId: SpaceId,
  spaceName: z.string(),
  spaceKind: SpaceKind,
  root: Message,
  /** Present when the thread is a discussion. */
  topic: Topic.optional(),
  status: ThreadStatus,
  /** Replies past the member's thread mark, not their own. */
  unreadReplies: z.number().int().nonnegative(),
  /** Of those, the ones addressed to the member. */
  unreadMentions: z.number().int().nonnegative(),
  /** The newest reply's time, else the root's. The list's order, newest first. */
  lastActivityAt: z.iso.datetime(),
});
export type ThreadListing = z.infer<typeof ThreadListing>;
export type UnreadSnapshot = z.infer<typeof UnreadSnapshot>;

/**
 * Activity (2026-09-10, the unread arc's layer 3): everything that involves
 * the member, across every space and DM they are in, newest first. Not a
 * table fanned out on write (Slack, Discord, GitHub) but a query over facts
 * the org already keeps — the stamped mentions, the follow rows, the DM
 * kind, the reactions (Zulip's Mentions/Inbox views work this way) — so
 * edits, deletes and the backfill stay consistent for free and there is no
 * second source of truth beside the read marks. Kinds, in the priority a
 * single message resolves to: `mention` (a token named you) > `here` >
 * `dm` (a message in your DM) > `reply` (in a thread you follow); plus
 * `reaction` (on a message of yours, folded per message and emoji).
 */
export const ActivityKind = z.enum(['mention', 'here', 'dm', 'reply', 'reaction']);
export type ActivityKind = z.infer<typeof ActivityKind>;

export const ActivityItem = z.object({
  /** Stable identity: `m:<messageId>` for message kinds, `r:<messageId>:<emoji>` for a reaction. */
  id: z.string(),
  kind: ActivityKind,
  spaceId: SpaceId,
  spaceKind: SpaceKind,
  spaceName: z.string(),
  /** The thread the message lives in (absent = a stream root). */
  threadRootId: MessageId.optional(),
  /** The message the item is about: theirs for message kinds, yours for a reaction. */
  message: Message,
  /** Who did it: the author for message kinds; every reactor, newest first, for a reaction. */
  actors: z.array(Attribution),
  emoji: z.string().optional(),
  at: z.iso.datetime(),
  /**
   * Message kinds: the message is past your stream mark (a root) or your
   * thread mark (a reply) — reading in place clears it, one read-state
   * truth. Reactions use their event offsets against that same mark.
   * Legacy activity-seen timestamps remain honored for older clients.
   */
  unread: z.boolean(),
});
export type ActivityItem = z.infer<typeof ActivityItem>;

export const ActivityPage = z.object({
  items: z.array(ActivityItem),
  /** Present when older items exist: pass it back as `cursor`. */
  nextCursor: z.string().optional(),
  /** Your activity-seen mark (reactions before it are read); null = never marked. */
  seenAt: z.iso.datetime().nullable(),
  /** Display names for every member on the page (actors and mention tokens), from the org roster the caller may see. */
  names: z.record(MemberId, z.string()),
});
export type ActivityPage = z.infer<typeof ActivityPage>;

export const routes = {
  // --- identity ------------------------------------------------------------
  /** Who am I on this org — the client's only source of its own memberId under OAuth. */
  // --- the web app's session (2026-10-12) ------------------------------------
  /**
   * Turn the caller's bearer into Harbor's session cookie, so a browser can
   * call every face with credentials and no bearer, and load blobs with a
   * plain <img> (CONTRACT.md). The cookie is HttpOnly, Secure, SameSite=Lax,
   * scoped to the deployment's apex so one cookie covers every org on it, and
   * expires with the token. The bearer must come in the header.
   */
  createSession: {
    method: 'POST',
    path: '/v1/session',
    response: z.object({ ok: z.literal(true), expiresAt: z.iso.datetime().optional() }),
  },
  /** Clear the session cookie. Idempotent, and needs no credential. */
  deleteSession: {
    method: 'DELETE',
    path: '/v1/session',
    response: z.object({ ok: z.literal(true) }),
  },
  me: {
    method: 'GET',
    path: '/v1/me',
    response: z.object({ member: Member }),
  },
  /**
   * Your own display name and title (spec §4 Member profile, 2026-10-19).
   * Only you edit your profile; an agent member's name is its owner's choice
   * at creation, so agents are refused. Unchanged fields are a no-op.
   */
  updateMe: {
    method: 'PUT',
    path: '/v1/me',
    request: UpdateProfile,
    response: z.object({ member: Member }),
  },
  // --- profile images (2026-10-02) -------------------------------------------
  /**
   * Your own avatar. The body is the image itself (PNG, JPEG, WebP or GIF,
   * at most 1 MiB; the org sniffs the bytes and ignores the content-type).
   * The member comes back with `avatarUrl` set: an absolute URL on this org
   * that any member may read with their bearer (getImage). Clients send a
   * small square; the org never resizes.
   */
  setAvatar: {
    method: 'PUT',
    path: '/v1/me/avatar',
    response: z.object({ member: Member }),
  },
  /** Back to the initial. Idempotent. */
  clearAvatar: {
    method: 'DELETE',
    path: '/v1/me/avatar',
    response: z.object({ member: Member }),
  },
  /** The org's logo, or nothing when none is set. Any member. */
  getOrgLogo: {
    method: 'GET',
    path: '/v1/org/logo',
    response: z.object({ logoUrl: z.string().url().optional() }),
  },
  /** Set the org's logo — admins only. Same body rules as setAvatar. */
  setOrgLogo: {
    method: 'PUT',
    path: '/v1/org/logo',
    response: z.object({ logoUrl: z.string().url() }),
  },
  /** Remove the org's logo — admins only. Idempotent. */
  clearOrgLogo: {
    method: 'DELETE',
    path: '/v1/org/logo',
    response: z.object({ logoUrl: z.string().url().optional() }),
  },
  /** The org's settings (2026-10-19): who may invite, and whether Ro is on (2026-10-30). Any member reads them. */
  getOrgSettings: {
    method: 'GET',
    path: '/v1/org/settings',
    response: z.object({ settings: OrgSettings }),
  },
  /**
   * Change the org's settings — admins only (spec §4 Roles, 2026-10-19).
   * Fields left out stay as they are; an unchanged value is a no-op. Every
   * member's connections get an updated member or directory frame.
   */
  updateOrgSettings: {
    method: 'PATCH',
    path: '/v1/org/settings',
    request: z.object({ invitePolicy: InvitePolicy.optional() }),
    response: z.object({ settings: OrgSettings }),
  },
  /**
   * The org's own model key (2026-12-20), admins only: absent until one is
   * set. Never the key, only its last characters.
   */
  getOrgModelKey: {
    method: 'GET',
    path: '/v1/org/model-key',
    response: z.object({ modelKey: OrgModelKey.optional() }),
  },
  /**
   * Set the org's OpenRouter key, or the model its space agents run on, or
   * both; admins only. A `key` is checked with OpenRouter before it is kept.
   * With no `model`, a new key gets one chosen from what it reaches. A
   * `model` must be one the key reaches that can call tools. A secret, so
   * render face only (CONTRACT.md, secrets).
   */
  setOrgModelKey: {
    method: 'PUT',
    path: '/v1/org/model-key',
    request: z.object({ key: z.string().trim().min(1).max(512).optional(), model: z.string().trim().min(1).max(200).optional() })
      .refine((v) => v.key !== undefined || v.model !== undefined, 'a key or a model is required'),
    response: z.object({ modelKey: OrgModelKey }),
  },
  /** Forget the org's key, admins only: its space agents run on Rowboat's gateway again. Idempotent. */
  clearOrgModelKey: {
    method: 'DELETE',
    path: '/v1/org/model-key',
    response: z.object({}),
  },
  /** The models the org's key reaches that can call tools, read from OpenRouter now; admins only. */
  listOrgModels: {
    method: 'GET',
    path: '/v1/org/model-key/models',
    response: z.object({ models: z.array(OrgModel) }),
  },
  /**
   * An avatar's or logo's bytes: a stream or a 302 to a short-lived presigned
   * URL, exactly as getBlob. Readable by every member of the org; hash-keyed,
   * so cacheable forever.
   */
  getImage: {
    method: 'GET',
    path: '/v1/images/:hash',
    params: z.object({ hash: BlobHash }),
    response: z.never(),
  },
  // --- link cards (2026-12-09) ------------------------------------------------
  /**
   * The card for an https link in a message: Harbor fetches the page, since
   * a browser can't read another site (link-preview.ts reads it). Any member
   * of the org. Addresses that resolve to a private or internal network, and
   * ports other than 443, are refused as a null preview, as is anything that
   * reads as nothing: a card is decoration, never an error.
   */
  linkPreview: {
    method: 'GET',
    path: '/v1/link-preview',
    query: z.object({ url: z.string().max(2048) }),
    response: z.object({ preview: LinkPreview.nullable() }),
  },
  // --- spaces & membership -------------------------------------------------
  /**
   * The spaces you are a member of. Default = SHARED spaces only (today's
   * shape, unchanged). `includeDirect` adds your direct messages — opt-in so
   * a pre-DM client never renders a DM as a space. Any present value counts
   * as true (coerce semantics, like every flag here).
   */
  listSpaces: {
    method: 'GET',
    path: '/v1/spaces',
    query: z.object({ includeDirect: z.coerce.boolean().optional() }),
    response: z.object({
      spaces: z.array(Space),
      /**
       * The org is a group chat (spec §4, 2026-10-07): one shared space and
       * no DMs, the same answer for every member. Clients show it as one
       * conversation; DMs are off until a second space. Absent from orgs
       * that predate it.
       */
      groupChat: z.boolean().optional(),
    }),
  },
  /**
   * Direct messages (2026-09-07): a DM is a `direct` space between exactly
   * two members — same substrate, fixed membership (see SpaceKind). Get-or-
   * create, idempotent: the org keys DMs on the sorted participant pair, so
   * two members can only ever have one; `created` says whether this call
   * made it. No invite and no acceptance — the org is the trust boundary,
   * as inside one Slack workspace. The other participant learns of the space
   * by a `space_added` live frame (events.ts) and on their next listing.
   * Your own id opens your self-DM (2026-09-08: one participant, one
   * membership, notes to self); unknown members refuse (`not_found`).
   */
  openDirect: {
    method: 'POST',
    path: '/v1/direct',
    request: z.object({ memberId: MemberId }),
    response: z.object({ space: Space, created: z.boolean() }),
  },
  /**
   * Push notifications (2026-09-07; CONTRACT.md, the push bullet): a member's device
   * registers its Expo push token and the member's notify level in one
   * idempotent call — the phone re-registers on every start and on every
   * preference change. Level is per MEMBER (all their devices); tokens are
   * per device. Org-scoped like everything: each org pushes for its own
   * spaces.
   */
  registerPush: {
    method: 'POST',
    path: '/v1/push/register',
    request: z.object({
      token: z.string().min(1).max(200),
      level: z.enum(['off', 'mentions', 'dms', 'all']),
    }),
    response: z.object({ ok: z.literal(true) }),
  },
  /** Sign-out: forget one device token (the member's level stays). */
  unregisterPush: {
    method: 'POST',
    path: '/v1/push/unregister',
    request: z.object({ token: z.string().min(1).max(200) }),
    response: z.object({ ok: z.literal(true) }),
  },
  getSlackProfile: { method: 'GET', path: '/v1/spaces/:spaceId/messages/:messageId/slack-profile', params: z.object({ spaceId: z.string(), messageId: z.string() }), response: SlackProfileLink },
  linkSlackProfile: { method: 'PUT', path: '/v1/spaces/:spaceId/messages/:messageId/slack-profile', params: z.object({ spaceId: z.string(), messageId: z.string() }), request: LinkSlackProfileInput, response: SlackProfileLink },
  listSlackSuggestions: { method: 'GET', path: '/v1/imports/slack/suggestions', response: z.object({ suggestions: z.array(SlackSuggestion) }) },
  reviewSlackSuggestion: { method: 'POST', path: '/v1/imports/slack/suggestions/review', request: ReviewSlackSuggestion, response: z.object({ reviewed: z.literal(true) }) },
  previewSlackPeople: { method: 'POST', path: '/v1/imports/slack/people', request: StartSlackImportInput, response: SlackPeoplePreview },
  startSlackImport: { method: 'POST', path: '/v1/imports/slack/jobs', request: StartSlackImportInput, response: SlackImportJob },
  listSlackImports: { method: 'GET', path: '/v1/imports/slack/jobs', response: z.object({ jobs: z.array(SlackImportJob) }) },
  getSlackImport: { method: 'GET', path: '/v1/imports/slack/jobs/:jobId', params: z.object({ jobId: z.string() }), response: SlackImportJob },
  retrySlackImport: { method: 'POST', path: '/v1/imports/slack/jobs/:jobId/retry', params: z.object({ jobId: z.string() }), response: SlackImportJob },
  previewSlackImport: {
    method: 'PUT',
    path: '/v1/imports/slack/preview',
    // Raw ZIP body; no persistent upload or import job is created.
    response: SlackImportPreview,
  },
  browseSpaces: {
    method: 'GET',
    path: '/v1/spaces/browse',
    response: z.object({ spaces: z.array(z.object({ space: Space, joined: z.boolean() })) }),
  },
  joinSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/join',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ space: Space, membership: Membership }),
  },
  createSpace: {
    method: 'POST',
    path: '/v1/spaces',
    request: z.object({
      name: z.string().min(1).max(128),
      visibility: SpaceVisibility.default('private'),
      /**
       * An autonomous space (2026-12-02): its DRI, a team agent added as a
       * member, and the charter written to CHARTER.md. Left out, the space
       * is regular. Being made DRI starts no turn. With no `dri`, the
       * space's own agent, made with it, is its DRI (Arjun, 2026-12-02): any
       * person's act since 2026-12-20, as the new space's agent is theirs.
       */
      autonomous: z.object({ dri: MemberId.optional(), charter: z.string().trim().min(1).max(20_000).optional() }).optional(),
    }),
    response: z.object({ space: Space }),
  },
  /**
   * Rename a space. Any member may rename (Slack channel semantics); direct
   * spaces refuse — their label derives from the participants. An identical
   * name is an idempotent no-op (no event). Everyone else learns by the
   * durable `space_renamed` event on the space's log.
   */
  renameSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/rename',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ name: z.string().min(1).max(128), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Archive and unarchive a shared space (spec §6, 2026-10-13): an admin
   * act, refused on a DM. An archived space refuses every write that would
   * add to it — messages, reactions, topics, files, joins, invites — with
   * `forbidden`; reads, read marks and leaving still work. Archiving an
   * archived space (or unarchiving a live one) is a no-op with no event.
   * Members learn by `space_archived` / `space_unarchived` on the log.
   */
  archiveSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/archive',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  unarchiveSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/unarchive',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Turn the space graph on or off (spec §8 Space graph, 2026-11-12): an
   * admin act, refused on a DM, and `invalid_request` to turn on where the
   * server has no Jev key. On: Harbor starts judging the space's threads
   * with Jev. Off: it stops and the derived rows are deleted. An unchanged
   * value is a no-op with no event; a change is `space_graph_changed`.
   */
  setSpaceGraph: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/graph',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ enabled: z.boolean(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Turn the space's own agent on or off (spec §8 The space agent,
   * 2026-12-02): an org admin's act, refused on a DM, and `invalid_request`
   * to turn on where the server has no model for it or the admin has no
   * Rowboat account to bill. On: Harbor makes the agent, a member the admin
   * owns, joins it to the space and answers its mentions itself. Off: the
   * agent is deleted like any managed agent; its messages keep their author.
   * An unchanged value is a no-op with no event; a change is
   * `space_agent_changed`. `name` names the agent when turning it on
   * (default: the space's name plus "agent"); ignored otherwise. `homeOnly`
   * (2026-12-19), with `enabled: true`, sets or clears `Space.agentHomeOnly`
   * on an agent that is on or being turned on; left out, it is left as it is.
   * `proactive` (2026-12-24) does the same for `Space.agentProactive`.
   */
  setSpaceAgent: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/agent',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ enabled: z.boolean(), name: z.string().max(128).optional(), homeOnly: z.boolean().optional(), proactive: z.boolean().optional(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Read the space graph: any member. Without `about`, the threads that
   * weigh most (all of them up to `limit`), with their edges and the
   * entities those name. With `about`, an entity's id or a topic, member or
   * reference by name: only its threads, strongest edge first. Nothing
   * matching, or a graph that is off, answers with empty lists and the
   * status that says why.
   */
  getSpaceGraph: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/graph',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      about: z.string().min(1).max(400).optional(),
      limit: z.coerce.number().int().positive().max(GRAPH_THREAD_LIMIT_MAX).optional(),
    }),
    response: SpaceGraph,
  },
  /**
   * The apps a space can connect (spec §8 Space connections, 2026-11-28):
   * any org member. `available` is false on a server without the control
   * plane, where the list is empty and no space can connect anything.
   */
  listConnectionApps: {
    method: 'GET',
    path: '/v1/connections/apps',
    query: z.object({ search: z.string().max(100).optional(), limit: z.coerce.number().int().positive().max(200).optional() }),
    response: z.object({ apps: z.array(ConnectionApp), available: z.boolean(), /** More apps matched than were returned: narrow the search. */ truncated: z.boolean().optional() }),
  },
  /** The kinds of event one app can send, each with the config its setup needs: any org member. */
  listConnectionTriggers: {
    method: 'GET',
    path: '/v1/connections/apps/:app/triggers',
    params: z.object({ app: ConnectionAppSlug }),
    response: z.object({ triggers: z.array(ConnectionTriggerType) }),
  },
  /**
   * A space's connections: any member of the space. A `pending` one is
   * checked with the control plane on the way, so it reads `active` once its
   * person has authorised the app. `filterAvailable` says whether this server
   * has Jev to decide what is worth a post.
   */
  listSpaceConnections: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/connections',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ connections: z.array(SpaceConnection), available: z.boolean(), filterAvailable: z.boolean() }),
  },
  /**
   * Connect an app to a shared space: an org admin who is a member of it,
   * refused on a DM. Makes the connection `pending`, with its member in the
   * space, and answers the address where the person authorises the app; what
   * it listens for is set afterwards with `updateSpaceConnection`. What it
   * uses bills to the caller's Rowboat account, so a caller without one is
   * refused.
   */
  createSpaceConnection: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/connections',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      app: ConnectionAppSlug,
      /** Defaults to the app's name. */
      name: z.string().max(CONNECTION_NAME_MAX).optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ connection: SpaceConnection, authorizeUrl: z.string().url() }),
  },
  /**
   * A new address to authorise a connection's app: for one still `pending`
   * whose first address lapsed, or a `failed` one whose authorisation expired.
   * An org admin. The connection is `pending` again until it is authorised.
   */
  authorizeSpaceConnection: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/connections/:connectionId/authorize',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ connection: SpaceConnection, authorizeUrl: z.string().url() }),
  },
  /**
   * The live view of a browser connection's browser (2026-12-07): any person
   * in the space, never an agent, while the connection is `active`. Whoever
   * holds the address controls the logged-in browser without any card, so it
   * is answered only to a person asking for it, on the render face alone,
   * and changes nothing about the connection (unlike authorising it again).
   */
  openConnectionBrowser: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/connections/:connectionId/browser',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    request: z.object({}),
    response: z.object({ url: z.string().url(), expiresAt: z.string().optional() }),
  },
  /**
   * Change a connection: an org admin. A field left out is left alone.
   * `triggers` replaces the whole set and needs the connection `active`
   * (`invalid_request` before its app is authorised); each is checked against
   * the app's own list. `filter` is "only post what matters"; `paused` drops
   * what arrives.
   */
  updateSpaceConnection: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/connections/:connectionId',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    request: z.object({
      name: z.string().min(1).max(CONNECTION_NAME_MAX).optional(),
      triggers: z.array(ConnectionTriggerInput).max(CONNECTION_TRIGGERS_MAX).optional(),
      filter: z.boolean().optional(),
      paused: z.boolean().optional(),
      /** What agents may do with the connected app (tools, 2026-12-01); needs the connection `active` to turn on. */
      agentAccess: ConnectionAgentAccess.optional(),
      /** Whether each change an agent makes waits on a person's OK (2026-12-07). */
      askBeforeChanges: z.boolean().optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ connection: SpaceConnection }),
  },
  /**
   * The actions a connection's app offers (tools, 2026-12-01): any member of
   * the space, while the connection's `agentAccess` is not `off`
   * (`forbidden` otherwise). `search` is a few words on what is wanted;
   * each tool carries the schema of its arguments.
   */
  listConnectionTools: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/connections/:connectionId/tools',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    query: z.object({ search: z.string().max(200).optional(), limit: z.coerce.number().int().positive().max(25).optional() }),
    response: z.object({ tools: z.array(ConnectionTool) }),
  },
  /**
   * Run one of a connection's actions as the connected account: any member
   * of the space. A read-only action runs at once (`done`). Any other needs
   * `agentAccess: 'write'` and a person's OK: called by an agent from the
   * thread it is working in (`threadRootId`, with a `reason`), it raises an
   * approval card there and answers `pending`; once a person allows it,
   * Harbor runs it, and the same call with `approvalId` answers its result.
   * Each run bills to whoever connected the app.
   */
  callConnectionTool: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/connections/:connectionId/tools/call',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    request: z.object({
      /** The action and its arguments; left out when reading a decided write with `approvalId`. */
      tool: ConnectionToolSlug.optional(),
      arguments: z.record(z.string(), z.unknown()).optional(),
      /** The thread the caller is working in: where a write's card goes, and who a read is recorded as asked by. */
      threadRootId: MessageId.optional(),
      /** Why, for the card; required with a write. */
      reason: z.string().max(1000).optional(),
      /** A write asked for earlier: answers `pending`, `denied`, or its result. */
      approvalId: ApprovalId.optional(),
    }),
    response: z.object({
      status: ConnectionCallStatus,
      successful: z.boolean().optional(),
      data: z.unknown().optional(),
      error: z.string().optional(),
      approval: Approval.optional(),
    }),
  },
  /** How a connection's tools were used, newest first: an org admin. Who called which action and what came of it, never arguments or results. */
  listConnectionCalls: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/connections/:connectionId/calls',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    query: z.object({ limit: z.coerce.number().int().positive().max(200).optional() }),
    response: z.object({ calls: z.array(ConnectionCall) }),
  },
  /**
   * Disconnect: an org admin. The app's authorisation and its triggers are
   * removed on the control plane, and the connection's member leaves the
   * space, deactivated; what it posted stays. Idempotent.
   */
  deleteSpaceConnection: {
    method: 'DELETE',
    path: '/v1/spaces/:spaceId/connections/:connectionId',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    response: z.object({}),
  },
  /**
   * What a connection received, newest first: an org admin, to see what the
   * filter skipped. Harbor keeps the most recent few hundred per connection.
   */
  listConnectionEvents: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/connections/:connectionId/events',
    params: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
    query: z.object({ outcome: ConnectionEventOutcome.optional(), limit: z.coerce.number().int().positive().max(200).optional() }),
    response: z.object({ events: z.array(ConnectionEvent) }),
  },
  /**
   * The control plane's delivery of one event. Pre-auth: the request is
   * signed with the key Harbor and the control plane share
   * (`x-rowboat-timestamp`, `x-rowboat-signature`), and `ref` names the
   * connection. Answers once the event is durably taken. `taken` is false
   * when there was nothing new to take: a redelivery of an `id` already
   * taken, or an event dropped for a paused connection, an archived space or
   * a trigger the connection no longer has; the control plane bills only what
   * was taken. A connection that is gone answers HTTP 410 with `not_found`,
   * which tells the control plane to stop sending; 410 and not 404, so a
   * proxy's 404 during a deploy is never read as "this connection is gone".
   */
  receiveConnectionEvent: {
    method: 'POST',
    path: '/v1/connections/events', // pre-auth allowed
    request: ConnectionDelivery,
    response: z.object({ ok: z.literal(true), taken: z.boolean() }),
  },
  // --- Slack channels (spec §8 Slack channels, 2026-12-10) ---------------------------
  /**
   * Whether this server has Rowboat's Slack app (`available`), the caller's
   * connected Slack identities, and the Slack workspaces the org installed the
   * app in. Any org member.
   */
  getSlack: {
    method: 'GET',
    path: '/v1/slack',
    response: SlackStatus,
  },
  /**
   * Connect the caller's own Slack identity: answers the address where they
   * sign in with Slack. Nobody connects anyone else. Connecting again in the
   * same Slack workspace replaces the token; a Slack user already connected to
   * another member of the org is refused when Slack sends them back.
   */
  connectSlack: {
    method: 'POST',
    path: '/v1/slack/connect',
    request: z.object({}),
    response: z.object({ authorizeUrl: z.string().url() }),
  },
  /**
   * Install the app in a Slack workspace (org admins only): answers the
   * address where the admin adds it. The same sign-in connects the admin's
   * own identity there.
   */
  installSlack: {
    method: 'POST',
    path: '/v1/slack/install',
    request: z.object({}),
    response: z.object({ authorizeUrl: z.string().url() }),
  },
  /**
   * Where Slack sends the browser back (pre-auth: the signed `state` names
   * the org, the member and what was asked). Answers an HTML page saying what
   * happened.
   */
  slackOAuthCallback: {
    method: 'GET',
    path: '/v1/slack/oauth/callback', // pre-auth allowed
    query: z.object({ code: z.string().optional(), state: z.string().optional(), error: z.string().optional() }),
  },
  /** Disconnect the caller's identity in one Slack workspace; the token is revoked at Slack. Idempotent. */
  disconnectSlack: {
    method: 'DELETE',
    path: '/v1/slack/identities/:workspaceId',
    params: z.object({ workspaceId: SlackId }),
    response: z.object({}),
  },
  /** Remove the app from one of the org's Slack workspaces (org admins only). Refused while a space mirrors one of its channels. Idempotent. */
  removeSlackInstall: {
    method: 'DELETE',
    path: '/v1/slack/installs/:workspaceId',
    params: z.object({ workspaceId: SlackId }),
    response: z.object({}),
  },
  /** The channels an admin can mirror from one installed workspace, optionally narrowed by name (org admins only). */
  listSlackChannels: {
    method: 'GET',
    path: '/v1/slack/installs/:workspaceId/channels',
    params: z.object({ workspaceId: SlackId }),
    query: z.object({ search: z.string().max(100).optional() }),
    response: z.object({ channels: z.array(SlackChannel) }),
  },
  /**
   * Slack's Events API (pre-auth: Slack's signature over the raw body is the
   * credential). Answers Slack's URL check with its challenge, and every
   * event with 200 once it is handled or deliberately dropped.
   */
  receiveSlackEvent: {
    method: 'POST',
    path: '/v1/slack/events', // pre-auth allowed
    response: z.object({ ok: z.literal(true) }).or(z.object({ challenge: z.string() })),
  },
  /** The Slack channel a space mirrors, if any; any member of the space. `available` false = this server has no Slack app. */
  getSlackMirror: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/slack',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ mirror: SlackMirror.nullable(), available: z.boolean() }),
  },
  /**
   * Mirror a Slack channel to a shared space (org admins who are members of
   * it; DMs refuse). The app must be installed in the workspace and its bot in
   * the channel; a public channel it is not in is joined. Replaces the
   * space's current mirror. A channel mirrored to another space is refused.
   */
  setSlackMirror: {
    method: 'PUT',
    path: '/v1/spaces/:spaceId/slack',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ workspaceId: SlackId, channelId: SlackId, actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ mirror: SlackMirror }),
  },
  /** Stop mirroring (org admins who are members of the space). The mirror's member leaves; its posts stay. Idempotent. */
  removeSlackMirror: {
    method: 'DELETE',
    path: '/v1/spaces/:spaceId/slack',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({}),
  },
  /**
   * Change a shared space's visibility (spec §4 Roles, 2026-10-19): an admin
   * act by a member of the space, refused on a DM and on an archived space.
   * The same value is a no-op with no event; a change appends
   * `space_visibility_changed`. Every org member gets an updated member or directory frame, so
   * browse listings move; making a space private also sends `space_removed`
   * to every org member not in it, ending any reading subscription.
   */
  setSpaceVisibility: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/visibility',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ visibility: SpaceVisibility, actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Make a space a default space, or take it off the defaults (spec §5
   * answer 3, 2026-10-19): everyone who accepts an invite to the org joins
   * every default space. An admin act, on a shared open space only — a
   * private space or a DM refuses with `invalid_request`, so an invite is
   * never a back door into either; taking a flag off is allowed on any
   * shared space. The admin need not be a member. Archived spaces refuse.
   * Setting the flag a space already has is a no-op with no event. Members
   * learn by `space_default_changed` on the log.
   */
  setDefaultSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/default',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({ isDefault: z.boolean(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ space: Space }),
  },
  /**
   * Delete a shared space (spec §6, 2026-10-14): an admin act, refused on a
   * DM, allowed on an archived space. The space and every row that hangs off
   * it go in one statement (the cascade, migration 039); blob bytes no other
   * space or image of the org uses go after the commit. No body: no event
   * survives to carry an attribution. Former members (every org member, for
   * an open space) get `space_removed`. Deleting a deleted space is
   * `not_found`. The client confirms by name; the server does not ask.
   */
  deleteSpace: {
    method: 'DELETE',
    path: '/v1/spaces/:spaceId',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ deleted: z.literal(true) }),
  },
  listMembers: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/members',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ members: z.array(Member) }),
  },
  /**
   * Agent members and their keys (spec §4 Agent members, 2026-09-29). Render
   * face only: a key is a secret, and a secret never passes through a tool.
   * listAgents answers with the agents the caller manages — their own, or
   * every agent for an admin.
   */
  listAgents: {
    method: 'GET',
    path: '/v1/agents',
    response: z.object({ agents: z.array(AgentListing) }),
  },
  /**
   * Add an agent: the caller becomes its owner and gets its first key, the
   * one time the secret is shown. `kind` and `connection` must be a pair in
   * AGENT_PAIRS (2026-09-30; absent = custom/contract, as before). A platform
   * connection (HARBOR_RUN_CONNECTIONS) needs the platform's `credential`,
   * which Harbor checks with the platform before anything is created, and
   * seals; any other connection takes none.
   */
  createAgent: {
    method: 'POST',
    path: '/v1/agents',
    request: z.object({
      displayName: z.string().trim().min(1).max(128),
      kind: z.string().min(1).max(32).default('custom'),
      connection: z.string().min(1).max(32).default('contract'),
      credential: z.string().min(1).max(512).optional(),
      /** The platform instance the agent is (INSTANCE_CONNECTIONS only, 2026-10-05). */
      instance: z.string().min(1).max(128).optional(),
      /** Only the owner may use it (spec §4 Agent members, 2026-10-26); absent = a channel agent, as before. */
      personal: z.boolean().default(false),
      /** A super agent's setup card this completes (2026-11-02): its owner only; the agent joins the card's space. */
      request: ApprovalId.optional(),
    }),
    response: z.object({ agent: Member, key: AgentKeySecret }),
  },
  /**
   * The Add flow's platform setup (2026-11-02, through Harbor so it works on
   * the web): the instances a pasted key reaches on a platform whose agent is
   * an instance (INSTANCE_CONNECTIONS: Agent37 instances, Maritime agents), and
   * making a new one where the platform allows (Agent37). A person only,
   * render face only; the key is used for this call and kept nowhere.
   */
  listSetupInstances: {
    method: 'POST',
    path: '/v1/setup/:connection/instances',
    params: z.object({ connection: z.string().min(1).max(32) }),
    request: z.object({ key: z.string().min(1).max(512) }),
    response: z.object({ instances: z.array(PlatformInstance) }),
  },
  createSetupInstance: {
    method: 'POST',
    path: '/v1/setup/:connection/instances/new',
    params: z.object({ connection: z.string().min(1).max(32) }),
    request: z.object({
      key: z.string().min(1).max(512),
      kind: z.string().min(1).max(32),
      name: z.string().trim().min(1).max(128),
      monthlyBudgetUsd: z.number().nonnegative().max(100_000),
      autoSleep: z.boolean().default(true),
    }),
    response: z.object({ instance: PlatformInstance }),
  },
  /**
   * The kinds of agent this Harbor creates on Rowboat's own platform account
   * (spec §8 Maritime, 2026-10-26): MARITIME_AGENTS when the deployment has the
   * platform key, none otherwise. What the app's Create button offers.
   */
  managedAgentKinds: {
    method: 'GET',
    path: '/v1/agents/managed',
    /** `billed` (2026-11-04): what it creates bills to its creator's Rowboat plan; `upgradeUrl` is where that plan is changed. */
    response: z.object({ kinds: z.array(z.string()), billed: z.literal(true).optional(), upgradeUrl: z.url().optional() }),
  },
  /**
   * Create a managed agent (spec §8 Maritime, 2026-10-26): Rowboat's own
   * account on the platform runs it. The caller becomes its owner and gets its
   * first key as with createAgent; the agent's hosting starts `deploying` and
   * the listing shows it move to `ready`. `kind` is one of MARITIME_AGENTS.
   * Claude Code needs the person's `anthropicApiKey`, which goes straight to
   * the agent's environment on the platform and is kept nowhere else; `env`
   * adds variables the same way. Render face only. Refused with
   * `invalid_request` when this Harbor runs no managed hosting, or when the
   * platform refuses (its own sentence, such as a plan limit).
   */
  createManagedAgent: {
    method: 'POST',
    path: '/v1/agents/managed',
    request: z.object({
      displayName: z.string().trim().min(1).max(128),
      kind: z.string().min(1).max(32),
      anthropicApiKey: z.string().min(1).max(512).optional(),
      env: z.array(z.object({ key: z.string().regex(/^[A-Z_][A-Z0-9_]{0,63}$/), value: z.string().max(4096), secret: z.boolean().optional() })).max(20).optional(),
      /** A personal agent, as on createAgent (spec §4 Agent members, 2026-10-27). */
      personal: z.boolean().default(false),
      /** A super agent's setup card this completes, as on createAgent (2026-11-02). */
      request: ApprovalId.optional(),
    }),
    response: z.object({ agent: Member, key: AgentKeySecret, hosting: AgentHosting }),
  },
  /**
   * Delete a managed agent's hosting: the owner or an admin. Its keys are
   * revoked at once and its hosting marked `deleting`; the platform's
   * resources go in the background and the listing shows `deleted` once the
   * platform confirms. The member stays, to be removed like any member.
   */
  deleteManagedAgent: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting',
    params: z.object({ agentId: MemberId }),
    response: z.object({ hosting: AgentHosting }),
  },
  /**
   * Delete an agent its owner made, whatever runs it (2026-11-13): retired as
   * a managed agent is (deleteManagedAgent), and a managed one's hosting goes
   * too. The owner only. Render face only, like keys.
   */
  deleteAgent: {
    method: 'DELETE',
    path: '/v1/agents/:agentId',
    params: z.object({ agentId: MemberId }),
    response: z.object({ agent: Member, hosting: AgentHosting.optional() }),
  },
  /**
   * Managing a managed agent's VM (spec §8 Maritime, the management area,
   * 2026-10-27): the owner or an admin, on a hosting that is `ready`, through
   * Harbor with the deployment's own platform key. Render face only. Each
   * answers `not_found` for an agent Rowboat does not host and
   * `invalid_request` with the platform's own sentence when it refuses.
   * getHosting is the page's one read: the hosting, the machine as the
   * platform sees it, and the environment with secrets' values withheld.
   */
  getHosting: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting',
    params: z.object({ agentId: MemberId }),
    response: z.object({ hosting: AgentHosting, machine: HostingMachine.optional(), env: z.array(HostingEnvVar), spend: HostingSpend.optional(), usage: HostingUsage.optional() }),
  },
  /**
   * The owner's own provider key for a managed agent (2026-10-27): the end of
   * its trial. The key goes to the agent's environment on the platform and
   * nowhere else; Harbor keeps the provider and the key's last characters.
   * `provider` is one of `LLM_PROVIDERS[kind]`; `model` is the runtime's
   * default from then on. Answers the hosting as it now stands: `own`, with
   * the trial closed. Also how a key is replaced.
   */
  setHostingLlm: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hosting/llm',
    params: z.object({ agentId: MemberId }),
    request: z.object({ provider: LlmProvider, apiKey: z.string().min(8).max(512), model: z.string().max(128).optional() }),
    response: z.object({ hosting: AgentHosting }),
  },
  /** Set one environment variable, creating or replacing it; `secret` is kept by the platform and never read back. A restart or reload applies it. */
  setHostingEnv: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hosting/env/:key',
    params: z.object({ agentId: MemberId, key: z.string().regex(/^[A-Z_][A-Z0-9_]{0,255}$/) }),
    request: z.object({ value: z.string().max(4096), secret: z.boolean().optional() }),
    response: z.object({ env: z.array(HostingEnvVar) }),
  },
  deleteHostingEnv: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/env/:key',
    params: z.object({ agentId: MemberId, key: z.string().regex(/^[A-Z_][A-Z0-9_]{0,255}$/) }),
    response: z.object({ env: z.array(HostingEnvVar) }),
  },
  /** `restart` reboots the VM, `sleep` snapshots it, `wake` restores it, `reload` applies environment variables without a reboot. */
  hostingPower: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/power',
    params: z.object({ agentId: MemberId }),
    request: z.object({ action: HostingPowerAction }),
    response: z.object({ machine: HostingMachine }),
  },
  /**
   * The machine's size (2026-11-04): what it has, the memory sizes the platform
   * allows with each one's estimated monthly cost, and the disk ceiling, all
   * read from the platform. Setting it (the owner or an admin, on an agent
   * that bills to its owner's plan) resizes the machine and restarts it, since
   * a new size applies on the next boot; `invalid_request` with the reason
   * when the plan or the platform refuses.
   */
  getHostingSize: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/size',
    params: z.object({ agentId: MemberId }),
    response: z.object({ size: HostingSize }),
  },
  setHostingSize: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hosting/size',
    params: z.object({ agentId: MemberId }),
    request: z.object({ memMb: z.number().int().positive(), diskGb: z.number().int().positive() }),
    response: z.object({ size: HostingSize }),
  },
  /** Run one shell command on the VM, detached: the answer is the execution to read until it ends. Not a shell: nothing persists between commands. */
  runHostingCommand: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/commands',
    params: z.object({ agentId: MemberId }),
    request: z.object({ command: z.string().min(1).max(8192), timeoutSeconds: z.number().int().min(1).max(3600).optional() }),
    response: z.object({ execution: HostingExecution }),
  },
  getHostingCommand: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/commands/:executionId',
    params: z.object({ agentId: MemberId, executionId: z.string().min(1).max(128) }),
    response: z.object({ execution: HostingExecution }),
  },
  cancelHostingCommand: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/commands/:executionId',
    params: z.object({ agentId: MemberId, executionId: z.string().min(1).max(128) }),
    response: z.object({ execution: HostingExecution }),
  },
  /** A console into the VM (2026-10-30): the platform's terminal socket and a short-lived token that opens it, as root, for the owner or an admin. Each call mints a new token. */
  openHostingConsole: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/console',
    params: z.object({ agentId: MemberId }),
    response: z.object({ console: HostingConsole }),
  },
  /** A sign-in to a plan made from the Terminal (2026-10-30), which Harbor cannot see happen: asked, Harbor has the runtime say whether one is there, and records what it finds. */
  checkHostingSignIn: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/sign-in',
    params: z.object({ agentId: MemberId }),
    response: z.object({ hosting: AgentHosting, signedIn: z.boolean() }),
  },
  /** A device sign-in started on the VM (2026-12-05): the page to open and the code to enter; `checkHostingSignIn` then finds it. */
  startHostingSignIn: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/sign-in/device',
    params: z.object({ agentId: MemberId }),
    response: z.object({ signIn: HostingDeviceSignIn }),
  },
  /** The sign-in removed from the VM: the agent has no model access until its owner signs in again or adds a key. */
  revokeHostingSignIn: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/sign-in',
    params: z.object({ agentId: MemberId }),
    response: z.object({ hosting: AgentHosting }),
  },
  /** The VM's logs as the platform keeps them, newest first; `before` pages back by the platform's cursor. */
  getHostingLogs: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/logs',
    params: z.object({ agentId: MemberId }),
    query: z.object({ limit: z.coerce.number().int().min(1).max(500).optional(), before: z.string().max(128).optional(), level: z.string().max(32).optional() }),
    response: z.object({ logs: z.array(HostingLogLine), nextBefore: z.string().max(128).optional() }),
  },
  /** The VM's files: a directory listing, a text file's content, writing a text file, a new directory, a move, a deletion. */
  listHostingFiles: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/files',
    params: z.object({ agentId: MemberId }),
    query: z.object({ path: z.string().max(2048).optional() }),
    response: z.object({ path: z.string(), entries: z.array(HostingFileEntry) }),
  },
  readHostingFile: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/files/content',
    params: z.object({ agentId: MemberId }),
    query: z.object({ path: z.string().min(1).max(2048) }),
    /** Text only, up to 1 MB; `truncated` when the file was longer. */
    response: z.object({ path: z.string(), content: z.string(), truncated: z.boolean() }),
  },
  writeHostingFile: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hosting/files/content',
    params: z.object({ agentId: MemberId }),
    request: z.object({ path: z.string().min(1).max(2048), content: z.string().max(1_000_000) }),
    response: z.object({ ok: z.literal(true) }),
  },
  makeHostingDir: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/files/mkdir',
    params: z.object({ agentId: MemberId }),
    request: z.object({ path: z.string().min(1).max(2048) }),
    response: z.object({ ok: z.literal(true) }),
  },
  moveHostingFile: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/files/move',
    params: z.object({ agentId: MemberId }),
    request: z.object({ from: z.string().min(1).max(2048), to: z.string().min(1).max(2048) }),
    response: z.object({ ok: z.literal(true) }),
  },
  deleteHostingFile: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/files',
    params: z.object({ agentId: MemberId }),
    query: z.object({ path: z.string().min(1).max(2048) }),
    response: z.object({ ok: z.literal(true) }),
  },
  /** Skills on a Hermes agent: the VM's and, with `q`, the platform catalog's matches; install by name; remove. Other kinds answer `invalid_request`. */
  listHostingSkills: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/skills',
    params: z.object({ agentId: MemberId }),
    query: z.object({ q: z.string().max(200).optional() }),
    response: z.object({ skills: z.array(HostingSkill) }),
  },
  installHostingSkill: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/skills',
    params: z.object({ agentId: MemberId }),
    request: z.object({ name: z.string().min(1).max(256) }),
    response: z.object({ skills: z.array(HostingSkill) }),
  },
  removeHostingSkill: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/skills/:name',
    params: z.object({ agentId: MemberId, name: z.string().min(1).max(256) }),
    response: z.object({ skills: z.array(HostingSkill) }),
  },
  /** Triggers the platform fires on a Hermes agent: a cron schedule and the prompt it sends; the agent's reply goes where the prompt tells it, through its Spaces tools. */
  listHostingTriggers: {
    method: 'GET',
    path: '/v1/agents/:agentId/hosting/triggers',
    params: z.object({ agentId: MemberId }),
    response: z.object({ triggers: z.array(HostingTrigger) }),
  },
  createHostingTrigger: {
    method: 'POST',
    path: '/v1/agents/:agentId/hosting/triggers',
    params: z.object({ agentId: MemberId }),
    request: z.object({ type: z.string().min(1).max(32), config: z.record(z.string(), z.unknown()), enabled: z.boolean().optional() }),
    response: z.object({ triggers: z.array(HostingTrigger) }),
  },
  updateHostingTrigger: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hosting/triggers/:triggerId',
    params: z.object({ agentId: MemberId, triggerId: z.string().min(1).max(128) }),
    request: z.object({ config: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional() }),
    response: z.object({ triggers: z.array(HostingTrigger) }),
  },
  deleteHostingTrigger: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hosting/triggers/:triggerId',
    params: z.object({ agentId: MemberId, triggerId: z.string().min(1).max(128) }),
    response: z.object({ triggers: z.array(HostingTrigger) }),
  },
  /**
   * Replace a platform agent's credential (spec §8 Connectors, 2026-09-30).
   * Owner only; checked with the platform before it is saved; clears a
   * rejection. Render face only, like keys: a secret never passes through a tool.
   */
  setAgentCredential: {
    method: 'PUT',
    path: '/v1/agents/:agentId/credential',
    params: z.object({ agentId: MemberId }),
    request: z.object({ secret: z.string().min(1).max(512) }),
    response: z.object({ credential: AgentCredential }),
  },
  /**
   * Test a platform agent's saved credential (2026-12-15, Grok Bot's Send
   * test): its owner only. A Grok Bot's routine is woken with no work. 200
   * when the far side took it; otherwise invalid_request saying what to fix.
   */
  testAgentCredential: {
    method: 'POST',
    path: '/v1/agents/:agentId/credential/test',
    params: z.object({ agentId: MemberId }),
    response: z.object({ ok: z.literal(true) }),
  },
  /**
   * Rename an agent (spec §4 Agent members, amended 2026-10-21): its owner
   * only, app only like the rest of an agent's settings. Folded to one line,
   * at least one character; the same name is a no-op. No event: rosters carry
   * it on the next read, as a person's rename does.
   */
  renameAgent: {
    method: 'PUT',
    path: '/v1/agents/:agentId/name',
    params: z.object({ agentId: MemberId }),
    request: z.object({ displayName: z.string().max(128) }),
    response: z.object({ agent: Member }),
  },
  /**
   * Set an agent's description and instructions (spec §4 Agent members,
   * 2026-10-29): its owner only, like its name. A field left out is left
   * alone; an empty one clears it. Render face only, like renameAgent.
   */
  setAgentProfile: {
    method: 'PUT',
    path: '/v1/agents/:agentId/profile',
    params: z.object({ agentId: MemberId }),
    request: UpdateAgentProfile,
    response: z.object({ agent: Member }),
  },
  /**
   * Switch an agent between channel and personal (spec §4 Agent members,
   * amended 2026-10-27): its owner only, app only like its name. The same
   * value is a no-op. No event, as with a rename: rosters carry it on the
   * next read. Work already queued for it finishes; the rule applies to what
   * is asked of it after.
   */
  setAgentPersonal: {
    method: 'PUT',
    path: '/v1/agents/:agentId/personal',
    params: z.object({ agentId: MemberId }),
    request: z.object({ personal: z.boolean() }),
    response: z.object({ agent: Member }),
  },
  /**
   * Make an agent a super agent, change what it may do, or make it an
   * ordinary agent again with `null` (spec §4 Agent members, 2026-11-02):
   * admins only, for an agent with an owner, app only. The same value is a
   * no-op. No event, as with personal: rosters carry it on the next read.
   */
  setAgentSuper: {
    method: 'PUT',
    path: '/v1/agents/:agentId/super',
    params: z.object({ agentId: MemberId }),
    request: z.object({ superAgent: SuperAgent.nullable() }),
    response: z.object({ agent: Member }),
  },
  /** Another key for an agent (rotation: create, switch, revoke the old one). Owner only. */
  createAgentKey: {
    method: 'POST',
    path: '/v1/agents/:agentId/keys',
    params: z.object({ agentId: MemberId }),
    response: z.object({ key: AgentKeySecret }),
  },
  /** Revoke a key: the owner, or an admin — the off switch. Idempotent. */
  revokeAgentKey: {
    method: 'POST',
    path: '/v1/agents/:agentId/keys/:keyId/revoke',
    params: z.object({ agentId: MemberId, keyId: z.string().min(1).max(64) }),
    response: z.object({ key: AgentKey }),
  },
  /**
   * The connector's operations (spec §8 Invoking agent members, 2026-09-30):
   * called on an agent's own key, about that agent's invocations only. Not
   * tools for the model — the connector acknowledges and reports; the agent
   * acts through the ordinary routes and tools.
   */
  listAgentInvocations: {
    method: 'GET',
    path: '/v1/agent/invocations',
    /** `approvals`: decisions on the agent's approvals it has not yet confirmed applying (spec §8 part 4). */
    response: z.object({ invocations: z.array(Invocation), approvals: z.array(Approval).default([]) }),
  },
  acknowledgeInvocation: {
    method: 'POST',
    path: '/v1/agent/invocations/:invocationId/ack',
    params: z.object({ invocationId: InvocationId }),
    query: z.object({ steers: InvocationId.optional() }),
    response: z.object({ invocation: Invocation }),
  },
  updateInvocation: {
    method: 'POST',
    path: '/v1/agent/invocations/:invocationId/update',
    params: z.object({ invocationId: InvocationId }),
    request: InvocationUpdate,
    response: z.object({ invocation: Invocation }),
  },
  /**
   * Raise an approval on one of the agent's working invocations (spec §8
   * part 4, 2026-10-01): posts the agent's card in the invocation's thread,
   * with the approval riding on it, and shows the invocation waiting. Raising
   * the same requestKey again returns the first.
   */
  requestApproval: {
    method: 'POST',
    path: '/v1/agent/invocations/:invocationId/approvals',
    params: z.object({ invocationId: InvocationId }),
    request: ApprovalRequest,
    response: z.object({ approval: Approval, message: Message }),
  },
  /** The connector passed a decision to its agent: it leaves the listing. Idempotent. */
  applyApproval: {
    method: 'POST',
    path: '/v1/agent/approvals/:approvalId/applied',
    params: z.object({ approvalId: ApprovalId }),
    response: z.object({ approval: Approval }),
  },
  /** The connector closes an approval its agent no longer waits on (it expired, or the turn went). A settled one is returned as it is. */
  closeApproval: {
    method: 'POST',
    path: '/v1/agent/approvals/:approvalId/close',
    params: z.object({ approvalId: ApprovalId }),
    request: ApprovalClose,
    response: z.object({ approval: Approval }),
  },
  declareCapabilities: {
    method: 'POST',
    path: '/v1/agent/capabilities',
    request: ConnectorCapabilities,
    response: z.object({ capabilities: ConnectorCapabilities }),
  },
  /**
   * What an agent's connector declared — the composer's options, whether Stop
   * is offered — and the defaults its owner set for those options, which the
   * composer shows preselected (spec §8, 2026-10-01). Any org member.
   */
  getAgentCapabilities: {
    method: 'GET',
    path: '/v1/agents/:agentId/capabilities',
    params: z.object({ agentId: MemberId }),
    response: z.object({ capabilities: ConnectorCapabilities, defaults: InvocationOptionValues.default({}) }),
  },
  /**
   * Set an agent's option defaults (spec §8 Invocation options, 2026-10-01):
   * its owner only, for options its connector declared, each a declared
   * choice or a toggle's value. Replaces them all; `{}` clears them. Harbor
   * fills them into an invocation whose invoker picked none. App only.
   */
  setAgentOptionDefaults: {
    method: 'PUT',
    path: '/v1/agents/:agentId/option-defaults',
    params: z.object({ agentId: MemberId }),
    request: z.object({ defaults: InvocationOptionValues }),
    response: z.object({ defaults: InvocationOptionValues }),
  },
  /**
   * Point a platform agent's alerts at a space (spec §8 Alerts, 2026-10-03):
   * its owner only, a space the agent is a member of. Mints a new secret
   * address every time, shown this once (the old one stops working); pasted
   * into the service's webhook settings. Render face only, like keys.
   */
  setAgentHook: {
    method: 'PUT',
    path: '/v1/agents/:agentId/hook',
    params: z.object({ agentId: MemberId }),
    request: z.object({ spaceId: SpaceId }),
    response: z.object({ hook: AgentHook, url: z.string().url() }),
  },
  /** Turn a platform agent's alerts off: its address stops working. Owner only. Idempotent. */
  clearAgentHook: {
    method: 'DELETE',
    path: '/v1/agents/:agentId/hook',
    params: z.object({ agentId: MemberId }),
    response: z.object({}),
  },
  /**
   * The service's webhook delivery (spec §8 Alerts, 2026-10-03). Pre-auth:
   * the secret in the address is the credential. Any JSON body; the agent's
   * connector says what it means, and `posted` is false for an event it
   * leaves unsaid.
   */
  receiveAgentHook: {
    method: 'POST',
    path: '/v1/hooks/:agentId/:token', // pre-auth allowed
    params: z.object({ agentId: MemberId, token: z.string().min(1).max(128) }),
    response: z.object({ posted: z.boolean() }),
  },
  /**
   * An agent's signal (2026-12-17, Muse): the public address it checks for
   * work, made on first read. Its owner only, since the address is the
   * secret; only an agent Harbor never calls (WATCH_CONNECTION) has one.
   */
  getAgentSignal: {
    method: 'GET',
    path: '/v1/agents/:agentId/signal',
    params: z.object({ agentId: MemberId }),
    response: z.object({ signal: AgentSignal }),
  },
  /** A new address for the signal, when the old one leaked: the old one stops working at once. Owner only. */
  replaceAgentSignal: {
    method: 'POST',
    path: '/v1/agents/:agentId/signal/replace',
    params: z.object({ agentId: MemberId }),
    response: z.object({ signal: AgentSignal }),
  },
  /**
   * Test the signal: the note says work waits until the agent next reads its
   * work (list_my_invocations), which is recorded as the test's answer. Owner only.
   */
  testAgentSignal: {
    method: 'POST',
    path: '/v1/agents/:agentId/signal/test',
    params: z.object({ agentId: MemberId }),
    response: z.object({ signal: AgentSignal }),
  },
  /**
   * The signal's public address (2026-12-17). Pre-auth: the token is the
   * address. `since` is the cursor the last read gave; without it, no events
   * and the current cursor. An unknown token is not_found; more than twenty
   * reads a minute is rate_limited with Retry-After.
   */
  readSignal: {
    method: 'GET',
    path: '/v1/signals/:token', // pre-auth allowed
    params: z.object({ token: z.string().min(1).max(128) }),
    query: z.object({ since: z.string().max(64).optional() }),
    response: SignalNote,
  },
  /**
   * A space's team (2026-12-09): who asked which agent for work there over
   * the last `days`, any reader of the space. Every invocation that was
   * delivered counts, a correction and an answer too; a refused one does
   * not, since it asked no one for anything.
   */
  getSpaceTeam: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/team',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({ days: z.coerce.number().int().positive().max(TEAM_DAYS_MAX).optional() }),
    response: SpaceTeam,
  },
  /** A space's invocations, newest first (a thread's, with threadRootId): the working indicators and refused lines. */
  listInvocations: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/invocations',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({ threadRootId: MessageId.optional() }),
    response: z.object({ invocations: z.array(Invocation) }),
  },
  /**
   * Decide an approval (spec §8 part 4): any person who can see it, acting
   * directly. Never an agent and never a tool, so a person's assistant cannot
   * either. The first decision wins; a deny may carry a note to the model.
   */
  decideApproval: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/approvals/:approvalId/decide',
    params: z.object({ spaceId: SpaceId, approvalId: ApprovalId }),
    request: ApprovalDecision.extend({ actingMode: ActingMode }),
    response: z.object({ approval: Approval }),
  },
  /** Cancel a queued invocation (its invoker), or stop a running one (its invoker or an admin, when the connector can stop). */
  cancelInvocation: {
    method: 'POST',
    path: '/v1/invocations/:invocationId/cancel',
    params: z.object({ invocationId: InvocationId }),
    response: z.object({ invocation: Invocation }),
  },
  /**
   * Add existing org members, people or agents, to a shared space the caller
   * is in (spec §4 Roles, 2026-09-29). Each one added gets a `joined` event
   * with `by`, and a `space_added` frame. Anyone already in is a no-op;
   * `memberships` answers for every id asked, in the order asked.
   */
  addMembers: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/members',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      memberIds: z.array(MemberId).min(1).max(100),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ memberships: z.array(Membership) }),
  },
  /**
   * Remove a member from a shared space (spec §4 Roles, 2026-10-19): an
   * admin act by a member of the space, refused on a DM, allowed on an
   * archived one. Appends a `removed` membership event with `by`; the
   * removed member's connections get `space_removed`. Someone not in the
   * space is a no-op (`removed: false`); removing yourself is refused —
   * leave instead.
   */
  removeMember: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/members/:memberId/remove',
    params: z.object({ spaceId: SpaceId, memberId: MemberId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ removed: z.boolean() }),
  },
  /**
   * The org roster: every member of the org, people and agents, sorted by
   * display name (spec §5 answer 4, built 2026-09-29 — inside one org the org
   * is the trust boundary, as inside one Slack workspace). Until then it was
   * bounded to people sharing a space with the caller. Both faces use it: the
   * app's pickers (New message, Add people, mentions) and the agent's
   * `list_members` resolve a name to a memberId here.
   */
  listOrgMembers: {
    method: 'GET',
    path: '/v1/members',
    response: z.object({
      members: z.array(Member),
      /**
       * The agents holding a live connection now (local agents, 2026-10-28):
       * only agents whose connector holds their own key, since an agent
       * Harbor runs is always reachable. Kept fresh by `agent_presence`.
       * Absent from servers before it.
       */
      online: z.array(MemberId).optional(),
      /** People with recent client activity and no manual away override (2026-11-05); member_presence keeps this fresh. */
      onlinePeople: z.array(MemberId).optional(),
    }),
  },
  /**
   * Remove a member, person or agent, from the org (spec §4 Roles,
   * 2026-10-19): admins only, never yourself, never Jev. The member leaves
   * every shared space (a `removed` event with `by` on each, and
   * `space_removed`), their push tokens go, keys of the agent and of agents
   * they own are revoked, an admin becomes a member, and `removedAt` is
   * stamped. Their DMs keep the membership, as with a deleted account. Their
   * sign-in is `not_a_member` until an invite they accept reactivates the
   * same row. Removing a removed member is a no-op. Every member's
   * connections get an updated member or directory frame.
   */
  removeOrgMember: {
    method: 'POST',
    path: '/v1/members/:memberId/remove',
    params: z.object({ memberId: MemberId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ member: Member }),
  },
  /**
   * Promote or demote an admin (spec §4 Roles, 2026-10-19): admins only.
   * Agents are never admins; the org always keeps one, so demoting its last
   * admin — yourself included — is refused. The same role is a no-op. Every
   * member's connections get an updated member or directory frame.
   */
  setMemberRole: {
    method: 'POST',
    path: '/v1/members/:memberId/role',
    params: z.object({ memberId: MemberId }),
    request: z.object({ role: MemberRole, actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ member: Member }),
  },
  /**
   * Make a person a guest, or a full member again (spec §4 Guests,
   * 2026-12-10): admins only. An admin is demoted first; an agent is never a
   * guest. The same value is a no-op. A new guest keeps the spaces they are
   * in. The org's connections get an updated member frame.
   */
  setMemberGuest: {
    method: 'POST',
    path: '/v1/members/:memberId/guest',
    params: z.object({ memberId: MemberId }),
    request: z.object({ guest: z.boolean(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ member: Member }),
  },
  leaveSpace: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/leave',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ left: z.literal(true) }),
  },

  // --- invites -------------------------------------------------------------
  /**
   * An invite to the org, listing any spaces the caller is in (spec §4
   * Invites, amended 2026-10-19). Any org member may create one; a listed
   * DM refuses with `invalid_request`, a listed space the caller is not in
   * or one that is archived with `forbidden`. Accepting joins the listed
   * spaces and the org's defaults.
   */
  createInvite: {
    method: 'POST',
    path: '/v1/invites',
    request: CreateInvite,
    response: CreateInviteResult,
  },
  resolveInvite: {
    method: 'POST',
    path: '/v1/invites/resolve', // pre-auth allowed
    request: ResolveInvite,
    response: ResolveInviteResult,
  },
  acceptInvite: {
    method: 'POST',
    path: '/v1/invites/accept',
    request: AcceptInvite,
    response: AcceptInviteResult,
  },

  // --- assets --------------------------------------------------------------
  /**
   * Files are addressed by id (2026-09-14, Google-Docs style): every call
   * below takes an assetId that came from a listing, a create, a search hit,
   * or a link. The path is a display property on the record — the tree's
   * label — changed only by moveAsset and named only by createAsset, the one
   * call that runs before an id exists. Namespace ops are property updates
   * (history and bytes never move); only content edits bump versions; each
   * op appends one attributed change-set (op: move|delete|restore) and its
   * feed event. Deleted files freeze in place, listable via includeDeleted,
   * restorable while their path is free among the living.
   */
  listAssets: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/assets',
    params: z.object({ spaceId: SpaceId }),
    /** Default = live files only. includeDeleted adds the trash. */
    query: z.object({ includeDeleted: z.coerce.boolean().optional() }),
    response: z.object({ entries: z.array(Asset) }),
  },
  createAsset: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/assets',
    params: z.object({ spaceId: SpaceId }),
    request: CreateAsset,
    response: CreateAssetResult, // occupied path = invalid_request
  },
  moveAsset: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/assets/move',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      assetId: AssetId,
      toPath: AssetPath,
      /** Version you last read — stale = conflict, same discipline as propose. */
      baseVersion: z.number().int().positive(),
      reason: z.string().max(1_000).optional(),
      threadRootId: MessageId.optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: MoveAssetResult, // 200 for both outcomes; occupied destination = invalid_request
  },
  deleteAsset: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/assets/delete',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      assetId: AssetId,
      baseVersion: z.number().int().positive(),
      reason: z.string().max(1_000).optional(),
      threadRootId: MessageId.optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: DeleteAssetResult,
  },
  restoreAsset: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/assets/restore',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      /** A trash entry's id (listAssets includeDeleted). */
      assetId: AssetId,
      reason: z.string().max(1_000).optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: RestoreAssetResult, // occupied path = invalid_request ("move the current file first")
  },
  /**
   * Pin a file to the top of the space's Files, or unpin it (2026-12-21). A
   * property of the file, not a change to it: no version, no change-set; an
   * `asset_pinned` event tells the space. Pinning what is already pinned is a
   * no-op. Only live files can be pinned; deleting one keeps its pin for a
   * restore.
   */
  pinAsset: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/assets/pin',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      assetId: AssetId,
      pinned: z.boolean(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ assetId: AssetId, pinned: z.boolean() }),
  },
  readAsset: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/assets/:assetId',
    params: z.object({ spaceId: SpaceId, assetId: AssetId }),
    query: z.object({
      /** Omit for the current version; set for time-travel reads. */
      version: z.coerce.number().int().positive().optional(),
    }),
    response: ReadAssetResult,
  },
  proposeChange: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/changes',
    params: z.object({ spaceId: SpaceId }),
    request: ProposeChange,
    response: ProposeChangeResult, // 200 for all three outcomes, including conflict
  },
  assetHistory: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/history',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      assetId: AssetId.optional(), // omit for the whole space's change log
      beforeOffset: z.coerce.number().int().nonnegative().optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
    }),
    response: z.object({ changeSets: z.array(ChangeSet) }),
  },
  diff: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/diff',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      assetId: AssetId,
      from: z.coerce.number().int().nonnegative(),
      to: z.coerce.number().int().positive(),
    }),
    response: z.object({ unified: z.string() }),
  },

  // --- blobs ---------------------------------------------------------------
  /**
   * Phase 1 of every upload (spec §6): put the bytes, get the address. Body is
   * the RAW BYTES, not JSON. Required header `x-blob-sha256`: the client-
   * computed address — the org recomputes and refuses a mismatch, so a
   * truncated or corrupted body can never be stored under a healthy name.
   * `content-type` is advisory; the org sniffs well-known types and stores its
   * own verdict. Idempotent by construction (same bytes → same hash → no-op).
   * Referencing the hash (a message's blob link, or proposeChange's blob
   * variant) is phase 2 — until then the blob is an orphan awaiting GC (§12).
   */
  uploadBlob: {
    method: 'PUT',
    path: '/v1/spaces/:spaceId/blobs',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ blob: BlobInfo }),
  },
  /**
   * The bytes back: a stream (disk-driver orgs) or a 302 to a short-lived
   * presigned URL (S3-family orgs) — clients just follow the redirect; which
   * driver an org runs is never observable in client code. Membership-gated;
   * hash-keyed means immutable, so responses are cacheable forever. Sniffed
   * images serve inline; everything else is forced `attachment` + nosniff.
   * `name` only shapes the download filename — never storage.
   */
  getBlob: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/blobs/:hash',
    params: z.object({ spaceId: SpaceId, hash: BlobHash }),
    // download=1 serves as an attachment, so a link saves the file (2026-10-12, the web app).
    query: z.object({ name: z.string().max(255).optional(), download: z.literal('1').optional() }),
    response: z.never(),
  },

  // --- feed ----------------------------------------------------------------
  /** The rail: topic rows with their root messages, sorted by lastActivityAt desc. */
  listTopics: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/topics',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({ includeArchived: z.coerce.boolean().optional() }),
    response: z.object({ topics: z.array(TopicListing) }),
  },
  /**
   * The space's one stream: ROOT messages only (replies live behind their
   * reply chips), windowed newest-first (returned oldest-first for
   * rendering): without `beforeOffset` the LATEST `limit` messages — never
   * the full history. Page back by passing the oldest received offset.
   * `hasMore` = older roots exist below the window. Message offsets ride the
   * space's one event sequence, so they are strictly increasing and are the
   * cursor (no timestamp ties). `topics` carries the rows annotating this
   * page's roots — the stream's badge decoration, one batched fetch.
   */
  /**
   * Windows (2026-09-14, load-around): a page is the NEWEST `limit` rows by
   * default. `beforeOffset` pages back (rows below it), `afterOffset` pages
   * forward (rows above it), and `aroundOffset` lands on a row — up to half
   * the limit on each side of it, the row itself included when it exists in
   * this window's set. At most one of the three. `hasMore` says whether older
   * rows exist below the page; `hasMoreAfter` whether newer ones exist above
   * it (always false for the newest page). A client that lands on an old
   * row and pages both ways is Zulip's anchor / Discord's `around`; the
   * offset is the space's event offset every message already carries.
   */
  listStream: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/stream',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      beforeOffset: z.coerce.number().int().positive().optional(),
      afterOffset: z.coerce.number().int().nonnegative().optional(),
      aroundOffset: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
      /**
       * `true` = the inline view (2026-10-25): every reply lists with the
       * roots at its own offset, so a page is the space's conversation in
       * time order. Absent or `false` = roots only, as ever.
       */
      replies: z.enum(['true', 'false']).transform((v) => v === 'true').optional(),
    }),
    response: z.object({
      messages: z.array(Message),
      topics: z.array(Topic),
      /**
       * With `replies`: the roots this page's replies belong to that the page
       * does not hold, so a client can name each reply's thread; `topics`
       * covers them too. Empty otherwise, and absent from older orgs.
       */
      threadRoots: z.array(Message).default([]),
      hasMore: z.boolean(),
      /** Newer rows exist above this page. Optional on the wire so a client reading an older org treats absence as false. */
      hasMoreAfter: z.boolean().optional(),
      /** The caller's stream mark (0 = never marked) — the New divider's anchor. */
      readOffset: StreamOffset,
      /**
       * The log events the page shows as lines between its messages, oldest
       * first (2026-09-29): membership in v1. Each belongs to the page
       * holding the next message after it; the newest page also takes those
       * after its newest message. Absent from older orgs.
       */
      events: z.array(StreamEvent).default([]),
    }),
  },
  /**
   * One flat thread: the root, its topic row (null = a plain thread), and the
   * replies — same window semantics as the stream. A reply's id in the path
   * resolves to its root (Slack-style), and the response's `root` says where
   * you landed.
   */
  listThread: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/threads/:rootMessageId',
    params: z.object({ spaceId: SpaceId, rootMessageId: MessageId }),
    query: z.object({
      beforeOffset: z.coerce.number().int().positive().optional(),
      afterOffset: z.coerce.number().int().nonnegative().optional(),
      aroundOffset: z.coerce.number().int().positive().optional(),
      limit: z.coerce.number().int().positive().max(200).optional(),
    }),
    response: z.object({
      root: Message,
      topic: Topic.nullable(),
      messages: z.array(Message),
      hasMore: z.boolean(),
      hasMoreAfter: z.boolean().optional(),
      /** The caller's mark in this thread, followed or not; null = never read nor followed. */
      readOffset: StreamOffset.nullable(),
      /** The bell: `state === 'notify'`. */
      following: z.boolean(),
      /** Absent from older orgs: read as `notify` when `following`, else `followed`. */
      state: ThreadFollowState.optional(),
    }),
  },
  /**
   * One message by id, live-folded (reactions, poll votes) — what a message
   * link resolves through: a reply names its thread via `threadRoot`, so the
   * app can land in the thread and scroll to it.
   */
  getMessage: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/messages/:messageId',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    response: z.object({ message: Message }),
  },
  /**
   * Post a message: a stream root (no threadRoot) or a reply (threadRoot).
   * Never creates a topic. A reply to an archived topic's thread revives it —
   * the 'unarchived' topic event narrates (Gmail semantics: activity returns
   * a conversation to the rail).
   */
  postMessage: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages',
    params: z.object({ spaceId: SpaceId }),
    request: NewMessage,
    /** `invocations`: the agents this message invoked, or refused to (spec §8) — absent from older orgs. */
    response: z.object({ message: Message, invocations: z.array(Invocation).default([]) }),
  },
  /**
   * A secret a message handed the caller (2026-11-04): the value as
   * `text/plain`, `cache-control: no-store`, only to its readers (anyone
   * else, the author included, gets not_found). Gone once the message is
   * deleted.
   */
  readMessageSecret: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/messages/:messageId/secrets/:name',
    params: z.object({ spaceId: SpaceId, messageId: MessageId, name: z.string() }),
    response: z.never(),
  },
  /**
   * Author-only tombstone (the content plane is role-flat, so deleter ==
   * author — spec §4). The body is redacted everywhere it lives (message row
   * AND the stored message event) and a message_deleted event goes on the
   * log. Idempotent — re-deleting is a 200 no-op with no event. Returns the
   * tombstoned message. POST like leaveSpace: the acting mode rides the body.
   */
  deleteMessage: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages/:messageId/delete',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    request: z.object({
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ message: Message }),
  },
  /**
   * Author-only body rewrite (editor == author, exactly deletion's posture).
   * The body is replaced everywhere it lives (message row AND the stored
   * message event — an edit's point is that the old text is gone, replay
   * included) and a message_edited event goes on the log. Tombstones refuse
   * (invalid_request); an identical body is a 200 no-op with no event.
   * Activity is not bumped — editing must not resurface a quiet topic.
   */
  editMessage: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages/:messageId/edit',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    request: z.object({
      body: z.string().min(1).max(65_536),
      /** The summary (2026-10-25): absent = keep it, a string = replace it, null = remove it. */
      summary: z.string().min(1).max(1_000).nullable().optional(),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ message: Message }),
  },
  /**
   * Toggle a reaction (Slack semantics: any member, any message, one per
   * member+emoji). Idempotent — re-adding or re-removing is a 200 no-op with
   * no event. The response carries the message with reactions folded in, so
   * the caller renders without waiting for the live frame. Tombstones take no
   * new reactions (removes still work, so cleanup stays possible).
   */
  reactToMessage: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages/:messageId/reactions',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    request: z.object({
      emoji: ReactionEmoji,
      action: z.enum(['add', 'remove']),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ message: Message }),
  },
  // --- the space calendar (2026-11-28, "channel calendar" in rowboat) ----------
  /**
   * The entries that happen in [from, to), and each time they do: a repeating
   * entry's occurrences are computed for the range (calendar.ts
   * `expandOccurrences`), so a reader needs no recurrence arithmetic. Deleted
   * entries are left out. The range is at most CALENDAR_RANGE_DAYS_MAX days.
   * Readable wherever the space is.
   */
  listCalendarEntries: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/calendar',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
    response: z.object({ entries: z.array(CalendarEntry), occurrences: z.array(CalendarOccurrence) }),
  },
  /**
   * One calendar of every space the member is in (2026-12-19, "common cal and
   * tasks" in rowboat, Arjun: "calendar and tasks across all channels"):
   * `listCalendarEntries` over all of them at once, each entry naming its
   * space. Spaces they are in, direct messages included, and not archived
   * ones: an open space they have not joined is not on it.
   */
  allCalendarEntries: {
    method: 'GET',
    path: '/v1/calendar',
    query: z.object({ from: z.iso.datetime({ offset: true }), to: z.iso.datetime({ offset: true }) }),
    response: z.object({ entries: z.array(CalendarEntry), occurrences: z.array(CalendarOccurrence) }),
  },
  /**
   * Put an entry on the space's calendar. Any member may, and may tag any
   * members of the space. Tagging someone other than yourself tells them:
   * Harbor posts the entry's card as you, mentioning them, as a new root, or
   * as a reply when `threadRoot` names the entry's thread. That is `message`,
   * with the agents it invoked. An entry that tags no one else posts nothing.
   * Nothing happens when the entry starts.
   */
  createCalendarEntry: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/calendar',
    params: z.object({ spaceId: SpaceId }),
    request: NewCalendarEntry,
    response: z.object({ entry: CalendarEntry, message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  /**
   * Change an entry: any member may, whoever created it. Only the fields
   * present change, and a change that changes nothing is a no-op with no
   * event. A new time, or newly tagged members, is told in the entry's thread
   * to the tagged members it concerns, other than you (`message`); an entry
   * with no thread gets its card first.
   */
  updateCalendarEntry: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/calendar/:entryId',
    params: z.object({ spaceId: SpaceId, entryId: CalendarEntryId }),
    request: CalendarEntryPatch,
    response: z.object({ entry: CalendarEntry, message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  /**
   * Delete an entry: any member may. It leaves the calendar and its card says
   * so; the tagged members other than you are told in its thread
   * (`message`). Deleting twice is a no-op. POST like deleteMessage: the
   * acting mode rides the body.
   */
  deleteCalendarEntry: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/calendar/:entryId/delete',
    params: z.object({ spaceId: SpaceId, entryId: CalendarEntryId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ entry: CalendarEntry, message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ---------------
  /**
   * A space's tasks, newest first, at most TASK_LIST_MAX: all of them, or
   * those in the `status`es named (comma-separated), or one `assignee`'s.
   * `refs` says what this reader may know of every task those name as a
   * parent or wait on. Readable wherever the space is.
   */
  listTasks: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/tasks',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      status: z.string().transform((v) => v.split(',').filter(Boolean)).pipe(z.array(TaskStatus).max(6)).optional(),
      assignee: MemberId.optional(),
    }),
    response: z.object({ tasks: z.array(Task), refs: z.array(TaskRefInfo) }),
  },
  /**
   * One task, with what this reader may know of the tasks it names (`refs`)
   * and of the tasks that are part of it (`children`: those naming it as
   * their parent, in this space or any other the reader can read).
   */
  getTask: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/tasks/:taskId',
    params: z.object({ spaceId: SpaceId, taskId: TaskId }),
    response: z.object({ task: Task, refs: z.array(TaskRefInfo), children: z.array(TaskRefInfo) }),
  },
  /**
   * Open a task in a space. Any member may, for any member of the space.
   * Giving it to someone other than yourself tells them: Harbor posts the
   * task's card as you, mentioning the assignee, as a new root, or as a reply
   * when `threadRoot` names the task's thread. That is `message`, with the
   * agents it invoked. A task for yourself, or for no one, posts nothing. A
   * `parent` or `waitsOn` task must be one you can read.
   */
  createTask: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/tasks',
    params: z.object({ spaceId: SpaceId }),
    request: NewTask,
    response: z.object({ task: Task, message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  /**
   * Change a task: any member may, with two exceptions. A task with a
   * reviewer is marked done by that reviewer alone, and its reviewer is
   * changed only by the reviewer, the task's creator or an admin. Only the
   * fields present change; a change that changes nothing is a no-op with no
   * event. `done` needs a `result` and `blocked` a reason. What concerns
   * someone other than you is told in the task's thread (`message`): a new
   * assignee, the reviewer when it is ready for review, and the creator and
   * assignee when it is done, cancelled, blocked or sent back; `note` rides
   * that message. A task with no thread gets its card first.
   */
  updateTask: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/tasks/:taskId',
    params: z.object({ spaceId: SpaceId, taskId: TaskId }),
    request: TaskPatch,
    response: z.object({ task: Task, message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  /**
   * Take a task no one has: you become its assignee and it is in progress.
   * Decided inside the space's lock, so of two members taking at once one
   * gets it. `taken` is false when someone else already has it, with the
   * task as it stands: an outcome, not an error. Taking your own task again
   * is a no-op.
   */
  takeTask: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/tasks/:taskId/take',
    params: z.object({ spaceId: SpaceId, taskId: TaskId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ task: Task, taken: z.boolean(), message: Message.optional(), invocations: z.array(Invocation).default([]) }),
  },
  /**
   * The member's own tasks in every space they are in: the live ones
   * assigned to them, and the ones waiting for their review, newest first,
   * at most TASK_LIST_MAX.
   */
  myTasks: {
    method: 'GET',
    path: '/v1/tasks',
    response: z.object({ tasks: z.array(Task), refs: z.array(TaskRefInfo) }),
  },
  /**
   * Everyone's tasks that are still to be done (not done or cancelled), in
   * every space the member is in, newest first, at most TASK_LIST_MAX
   * (2026-12-19, "common cal and tasks" in rowboat): `myTasks` without the
   * "mine". The same spaces as `allCalendarEntries`. With `finishedSince`
   * (2026-12-20, Arjun in rowboat: the common Tasks tab should show what a
   * channel's does, "not filtering for just what is not done") the tasks
   * marked done or cancelled at or after that instant come too, so a board
   * across spaces has its Done column without reading every task ever closed.
   */
  allTasks: {
    method: 'GET',
    path: '/v1/tasks/all',
    query: z.object({ finishedSince: z.iso.datetime({ offset: true }).optional() }),
    response: z.object({ tasks: z.array(Task), refs: z.array(TaskRefInfo) }),
  },
  // --- autonomous spaces and the chart (2026-12-02, "autonomous channels") --------
  /**
   * Make a space autonomous with an agent as its DRI, give it another DRI,
   * or (`dri: null`) make it regular again. Any member of a shared space may,
   * as any member renames it. The DRI is a team agent of the org, never
   * someone's personal agent, and joins the space if it is not in it. Being
   * made DRI starts no turn: the DRI starts when something reaches it. With
   * `charter`, CHARTER.md is written as the caller when the space has none.
   * Setting what the space already has is a no-op with no event.
   */
  setAutonomy: {
    method: 'PUT',
    path: '/v1/spaces/:spaceId/autonomy',
    params: z.object({ spaceId: SpaceId }),
    request: SetAutonomy,
    response: z.object({ space: Space }),
  },
  // --- spaces that report to spaces (2026-12-18, "channel agents joining other channels") ---
  /**
   * Name the space this one reports to, or (`spaceId: null`) report to none.
   * An org admin's act, a person in both spaces: it lets the reporting
   * space's own agent read the space reported to. While it is set, that
   * agent is in the space reported to as a visitor, there to report and to
   * answer; nothing joins the reporting space.
   * `agent` picks the agent in the space reported to that reports go to; without it, that space's own agent. Refused for a DM,
   * an archived space, and a loop. Setting what the space already has is a
   * no-op with no event.
   */
  setReportsTo: {
    method: 'PUT',
    path: '/v1/spaces/:spaceId/reports-to',
    params: z.object({ spaceId: SpaceId }),
    request: SetReportsTo,
    response: z.object({ space: Space }),
  },
  /**
   * Who a space reports to and who reports to it, for any member of it. A
   * space reported to that the reader cannot read is told by its id alone.
   */
  getReporting: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/reporting',
    params: z.object({ spaceId: SpaceId }),
    response: Reporting,
  },
  // --- the org chart (2026-12-01, "pods, org charts and tasks" in rowboat; positions and teams 2026-12-02) ---
  /**
   * The org chart as the caller may see it: the positions whose channels
   * they can read, each with whom it reports to and the work that follows
   * it, the named teams whose channels they can read, each with its
   * channel's name, autonomy and DRI, and the default team's channel. A
   * position under one the caller cannot read says only `reportsToHidden`.
   * Any org member may ask. Read it again on a `chart_changed` frame.
   */
  getChart: {
    method: 'GET',
    path: '/v1/chart',
    response: Chart,
  },
  /**
   * Apply a batch of chart changes, in order, all or none. A person's act,
   * made directly: an agent proposes instead (proposeChart). The caller must
   * be an admin, or hold a position above every position the batch changes
   * (at or above where it adds one), and be a member of the channel of what
   * it changes; a root position is an admin's to make or move. `created`
   * maps each `ref` in the batch to the id it was given, positions' and
   * teams' apart, and `chart` is the chart afterwards.
   */
  applyChart: {
    method: 'POST',
    path: '/v1/chart',
    request: ApplyChart,
    response: z.object({ chart: Chart, created: z.object({ positions: z.record(z.string(), PositionId), teams: z.record(z.string(), TeamId) }) }),
  },
  /**
   * Propose chart changes for a person to apply: any member of the space,
   * person or agent. The changes are checked as applying them would be, but
   * for who may, so a proposal that could never apply is refused with why.
   * Harbor posts the proposal's card in the space as the proposer (`message`),
   * as a new root or as a reply when `threadRoot` names a thread; the card
   * mentions no one. Nothing on the chart changes until a person applies it.
   */
  proposeChart: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/chart-proposals',
    params: z.object({ spaceId: SpaceId }),
    request: ProposeChart,
    response: z.object({ proposal: ChartProposal, message: Message, invocations: z.array(Invocation).default([]) }),
  },
  /**
   * Dismiss an open proposal: a person in its space, acting directly, or
   * whoever proposed it. Dismissing one that is already applied or dismissed
   * is a no-op that answers it as it stands.
   */
  dismissChartProposal: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/chart-proposals/:proposalId/dismiss',
    params: z.object({ spaceId: SpaceId, proposalId: MessageId }),
    request: z.object({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ proposal: ChartProposal }),
  },
  /**
   * Toggle a vote on a poll answer (reaction semantics: per-(member, answer),
   * idempotent no-op on re-add/re-remove). Single-select polls MOVE a vote —
   * adding while another answer holds yours removes that one atomically (a
   * `removed` then an `added` event under one lock). Closed polls (`endedAt`
   * set or `expiresAt` passed) and tombstones refuse. Any acting mode may
   * vote (parity, 2026-09-09): a vote cast by a member's agent IS that
   * member's vote — attribution says how it happened, never who else.
   * Returns the message with the poll's votes (and reactions) folded.
   */
  votePoll: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages/:messageId/poll/votes',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    request: z.object({
      answerId: z.number().int().min(1),
      action: z.enum(['add', 'remove']),
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ message: Message }),
  },
  /**
   * End a poll early — author-only, like deletion (the content plane stays
   * role-flat); the author's agent counts as the author (parity,
   * 2026-09-09). Sets `endedAt` and emits `poll_ended`. Ending a poll that is
   * already closed (early-ended or naturally expired) is a 200 no-op with no
   * event. Natural expiry needs no call — clients compute it from `expiresAt`.
   */
  endPoll: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/messages/:messageId/poll/end',
    params: z.object({ spaceId: SpaceId, messageId: MessageId }),
    request: z.object({
      actingMode: ActingMode,
      agentName: z.string().max(64).optional(),
    }),
    response: z.object({ message: Message }),
  },
  /**
   * The deliberate ceremony: annotate a thread with a stated goal. Two modes,
   * exactly one of rootMessageId | body:
   *   - promote: `rootMessageId` names an existing thread's root (a reply's
   *     id is refused — promote the root); at most one topic per root.
   *   - from scratch: `body` posts a new root into the stream, then annotates
   *     it — nothing is ever born outside the stream.
   */
  createTopic: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/topics',
    params: z.object({ spaceId: SpaceId }),
    request: z
      .object({
        rootMessageId: MessageId.optional(),
        title: z.string().min(1).max(256),
        body: z.string().min(1).max(65_536).optional(),
        /** Attach a space file at birth (a live asset's id). */
        documentAssetId: AssetId.optional(),
        actingMode: ActingMode,
        agentName: z.string().max(64).optional(),
      })
      .superRefine((v, ctx) => {
        if ((v.rootMessageId === undefined) === (v.body === undefined)) {
          ctx.addIssue({ code: 'custom', message: 'exactly one of rootMessageId (promote) or body (from scratch)' });
        }
      }),
    response: z.object({ topic: Topic, rootMessage: Message }),
  },
  /**
   * One-row lifecycle ops on the annotation — none can touch a message.
   * `remove` deletes the row ("convert back to thread"); the conversation
   * stays in the stream untouched, and re-promoting later is lossless.
   * `attach_document` links one live space file (Topic.documentAssetId) —
   * replacing any earlier link; `detach_document` clears it. Both are
   * idempotent (no event when nothing changes).
   */
  /**
   * Archive or unarchive a plain thread (2026-11-03, "archive threads" in
   * Main): sets the root's `archived` without naming it. A thread with a
   * topic archives through manageTopic instead (`invalid_request` here), so
   * there is one flag per thread. Same-state calls are no-ops with no event.
   */
  archiveThread: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/threads/:rootMessageId/archive',
    params: z.object({ spaceId: SpaceId, rootMessageId: MessageId }),
    request: z.object({ archived: z.boolean(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ root: Message }),
  },
  /** The space's archived plain threads: their roots, newest activity first. Archived topics are listTopics'. */
  /**
   * Mark a thread as a session, retitle it, or unmark it (`session: null`)
   * (2026-11-05, Message.session). Any member who can write may. A reply's
   * id, or a root that has a topic, is `invalid_request`: a discussion is
   * never a session. Same-state calls are no-ops with no event. Ending a
   * session is archiveThread.
   */
  setSession: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/threads/:rootMessageId/session',
    params: z.object({ spaceId: SpaceId, rootMessageId: MessageId }),
    request: z.object({ session: SessionMark.nullable(), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ root: Message }),
  },
  /**
   * The member's threads in every space they are in (2026-11-05, "coding
   * session: threads" in Main): the ones they started (with replies, or a
   * session) or follow, newest activity first, at most 200. Active by
   * default; `archived=true` lists the archived and ended ones instead.
   */
  myThreads: {
    method: 'GET',
    path: '/v1/threads',
    query: z.object({ archived: z.enum(['true', 'false']).transform((v) => v === 'true').optional() }),
    response: z.object({ threads: z.array(ThreadListing) }),
  },
  listArchivedThreads: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/archived-threads',
    params: z.object({ spaceId: SpaceId }),
    response: z.object({ threads: z.array(Message) }),
  },
  manageTopic: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/topics/:topicId',
    params: z.object({ spaceId: SpaceId, topicId: TopicId }),
    request: z.discriminatedUnion('action', [
      z.object({ action: z.literal('retitle'), title: z.string().min(1).max(256), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
      z.object({ action: z.literal('archive'), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
      z.object({ action: z.literal('unarchive'), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
      z.object({ action: z.literal('remove'), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
      z.object({ action: z.literal('attach_document'), assetId: AssetId, actingMode: ActingMode, agentName: z.string().max(64).optional() }),
      z.object({ action: z.literal('detach_document'), actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    ]),
    response: z.object({ topic: Topic }),
  },

  // --- read state ----------------------------------------------------------
  /**
   * Read marks (2026-09-09): per-member cursors the org owns, so every device
   * agrees. Two scopes: the space's STREAM (no threadRootId) and one FOLLOWED
   * thread (threadRootId; a reply's id resolves to its root). The unit is the
   * space's event offset — the same integer that pages and replays — never a
   * timestamp. Marks only advance: a lower offset is a 200 no-op returning
   * the stored mark; an offset past the space's head is refused. Posting
   * directly advances the author's own mark (Slack/Mattermost posture; an
   * agent's post does not). A thread takes a mark whether or not the member
   * follows it (2026-09-11 — until then an unfollowed thread refused marks,
   * which left @here-in-thread, DM-thread and unfollowed-thread Activity rows
   * unread forever): following governs badges, counts and notifications, the
   * mark governs what is read. Every accepted mark is echoed to the member's
   * other connections as a `read_mark` frame (events.ts).
   */
  markRead: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/read',
    params: z.object({ spaceId: SpaceId }),
    request: z.object({
      /** Absent = the stream; present = a thread (a reply's id resolves to its root). */
      threadRootId: MessageId.optional(),
      offset: StreamOffset,
    }),
    /** The stored mark after the call (never lower than before). */
    response: z.object({ readOffset: StreamOffset }),
  },
  /**
   * Follow or unfollow a thread. Only followed threads count toward unread
   * and badge (v1 tracks followed threads only); a mark can sit on any thread. Which acts follow
   * automatically is org behaviour, not client convention — provisional rules
   * today: replying follows, and a root's author follows from the first reply
   * on. Unfollowing keeps the mark, so re-following never floods.
   */
  followThread: {
    method: 'POST',
    path: '/v1/spaces/:spaceId/threads/:rootMessageId/follow',
    params: z.object({ spaceId: SpaceId, rootMessageId: MessageId }),
    // `state` (2026-12-07) sets the follow and the bell together; an older
    // client's `following` is the bell alone (notify ↔ followed). One of the two.
    request: z
      .object({ following: z.boolean().optional(), state: ThreadFollowState.optional() })
      .refine((r) => (r.following === undefined) !== (r.state === undefined), 'send exactly one of following, state'),
    response: z.object({ following: z.boolean(), state: ThreadFollowState, readOffset: StreamOffset }),
  },
  /**
   * The unread snapshot: one call at boot and on reconnect, every space the
   * member is in (DMs included) with its cursor, unread roots, and the
   * followed threads that currently have unread replies. Clients fold live
   * frames on top between snapshots.
   */
  unread: {
    method: 'GET',
    path: '/v1/unread',
    response: UnreadSnapshot,
  },
  /**
   * Activity: everything that involves the member, newest first, cursor
   * paged (the first time-ordered cross-space pager — `cursor` is opaque,
   * from the previous page's `nextCursor`). `kinds` narrows to a
   * comma-separated subset; `spaceId` to one space; `unread=true` to what
   * the conversation read marks say is unread (legacy reaction seen marks are also honored).
   */
  activity: {
    method: 'GET',
    path: '/v1/activity',
    query: z.object({
      kinds: z
        .string()
        .transform((s) => s.split(',').filter(Boolean))
        .pipe(z.array(ActivityKind))
        .optional(),
      spaceId: SpaceId.optional(),
      unread: z
        .enum(['true', 'false'])
        .transform((v) => v === 'true')
        .optional(),
      cursor: z.string().optional(),
      limit: z.coerce.number().int().positive().max(100).optional(),
    }),
    response: ActivityPage,
  },
  /**
   * The member has looked at Activity through `at`: reactions at or before
   * it read as seen. Monotone — an older `at` is a no-op returning the mark.
   * Message kinds are never marked here; their read state is the space's.
   */
  markActivitySeen: {
    method: 'POST',
    path: '/v1/activity/seen',
    request: z.object({ at: z.iso.datetime() }),
    response: z.object({ seenAt: z.iso.datetime() }),
  },
  /**
   * Mark everything read (2026-09-11): every space the member is in — or the
   * one named — reads through its head, every thread holding an Activity row
   * for them (a mention, an @here, a reply in a DM, a reply in a thread they
   * follow) reads through its newest reply, and reactions read as seen. The
   * same marks single reads move, all at once, so Activity, the badges and
   * every device agree afterwards. Marks only advance: idempotent, and each
   * mark that moved echoes as a `read_mark` frame. `threads` = marks moved.
   */
  readAll: {
    method: 'POST',
    path: '/v1/activity/read-all',
    request: z.object({ spaceId: SpaceId.optional() }),
    response: z.object({
      spaces: z.array(z.object({ spaceId: SpaceId, readOffset: StreamOffset })),
      threads: z.number().int().nonnegative(),
      seenAt: z.iso.datetime(),
    }),
  },

  // --- search ---------------------------------------------------------------
  /**
   * Space search (search.ts): categorized top-N over messages, topics, and
   * assets. `q` is free text (AND-ed words, each prefix-matched, member
   * names expand to their mentions) and filters (from:, mentions:, in:, has:,
   * which narrow messages only); `kinds` narrows the categories searched
   * (default all); `limit` caps each category independently.
   */
  search: {
    method: 'GET',
    path: '/v1/spaces/:spaceId/search',
    params: z.object({ spaceId: SpaceId }),
    query: z.object({
      q: z.string().min(1).max(512),
      kinds: z
        .string()
        .transform((s) => s.split(','))
        .pipe(z.array(SearchKind))
        .optional(),
      limit: z.coerce.number().int().positive().max(50).optional(),
    }),
    response: SearchResults,
  },
  /**
   * The org's search (search.ts, 2026-12-10): the same query over every
   * space and DM the caller is a member of here, each hit carrying its
   * `spaceId`. `spaceId` narrows it to one space, the per-space route's answer
   * (an open space the caller browses included).
   */
  searchOrg: {
    method: 'GET',
    path: '/v1/search',
    query: z.object({
      q: z.string().min(1).max(512),
      spaceId: SpaceId.optional(),
      kinds: z
        .string()
        .transform((s) => s.split(','))
        .pipe(z.array(SearchKind))
        .optional(),
      limit: z.coerce.number().int().positive().max(50).optional(),
    }),
    response: SearchResults,
  },

  // --- the agent face, one call over this face (2026-12-10) ------------------
  /**
   * Run one agent-face tool (mcp.ts `mcpTools`) as the caller, through the
   * same path /mcp takes: for the huddle's backend, which runs in the desktop
   * app or the browser and gets the space agent's tools. /mcp takes a bearer
   * only; this takes the web app's session cookie too. A person acts as their
   * agent (`agentName` is the "via" label); an agent's own key acts as itself.
   * A tool's own failure is `isError`, not an HTTP error.
   */
  callTool: {
    method: 'POST',
    path: '/v1/tools/:name',
    params: z.object({ name: z.string().min(1).max(64) }),
    request: z.object({
      arguments: z.record(z.string(), z.unknown()).optional(),
      agentName: z.string().min(1).max(64).optional(),
    }),
    response: z.object({ text: z.string(), isError: z.boolean() }),
  },

  // --- server apps (spec §8 Server apps, 2026-12-26) ------------------------
  /**
   * The org's apps, drafts included, newest change first: any member who
   * browses the org, person or agent. A guest is told of none.
   */
  listApps: {
    method: 'GET',
    path: '/v1/apps',
    response: z.object({ apps: z.array(App) }),
  },
  /**
   * Make an app: its first version, a draft. `tools` names the agent-face
   * tools it may call, each one an app may be given (mcp.ts `appToolNames`).
   */
  createApp: {
    method: 'POST',
    path: '/v1/apps',
    request: NewApp.extend({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ app: App }),
  },
  /** One version of an app with its document: the one turned on, else the newest, unless `version` names another. */
  getApp: {
    method: 'GET',
    path: '/v1/apps/:appId',
    params: z.object({ appId: AppId }),
    query: z.object({ version: z.coerce.number().int().positive().optional() }),
    response: z.object({ app: App, version: AppVersion, html: z.string() }),
  },
  /**
   * The app's next version: the newest one with what is sent changed. It is
   * a draft; the version turned on stays as it is. Nothing changed is a no-op.
   */
  updateApp: {
    method: 'POST',
    path: '/v1/apps/:appId/versions',
    params: z.object({ appId: AppId }),
    request: AppPatch.extend({ actingMode: ActingMode, agentName: z.string().max(64).optional() }),
    response: z.object({ app: App }),
  },
  /** Delete an app with its versions and what it stored: an admin, or whoever made it. */
  deleteApp: {
    method: 'DELETE',
    path: '/v1/apps/:appId',
    params: z.object({ appId: AppId }),
    response: z.object({}),
  },
  /**
   * Turn one version on for every member, or with `version: null` turn the
   * app off: an admin, a person acting directly. Not an agent-face tool: it
   * is a person's OK that a page may act as whoever opens it.
   */
  enableApp: {
    method: 'PUT',
    path: '/v1/apps/:appId/enabled',
    params: z.object({ appId: AppId }),
    request: z.object({ version: z.number().int().positive().nullable(), actingMode: ActingMode }),
    response: z.object({ app: App }),
  },
  /**
   * One tool call an app makes for the person using it, answered as
   * `callTool` answers. `version` is the version they have open; the tool
   * must be one that version lists. The act is the caller's, through their
   * agent, with the app's name as the "via" label. People only: an app is a
   * page a person is looking at.
   */
  callApp: {
    method: 'POST',
    path: '/v1/apps/:appId/call',
    params: z.object({ appId: AppId }),
    request: z.object({
      version: z.number().int().positive(),
      tool: z.string().min(1).max(64),
      arguments: z.record(z.string(), z.unknown()).optional(),
    }),
    response: z.object({ text: z.string(), isError: z.boolean() }),
  },
  /** What an app has stored, in the store everyone shares or the caller's own; one key when `key` is given. */
  listAppData: {
    method: 'GET',
    path: '/v1/apps/:appId/data',
    params: z.object({ appId: AppId }),
    query: z.object({ scope: AppDataScope.optional(), key: AppDataKey.optional() }),
    response: z.object({ entries: z.array(AppDataEntry) }),
  },
  /** Store a JSON value under a key. The last write wins. */
  setAppData: {
    method: 'PUT',
    path: '/v1/apps/:appId/data/:key',
    params: z.object({ appId: AppId, key: AppDataKey }),
    request: z.object({ value: z.unknown(), scope: AppDataScope.optional() }),
    response: z.object({ entry: AppDataEntry }),
  },
  /** Remove a key. Idempotent. */
  deleteAppData: {
    method: 'DELETE',
    path: '/v1/apps/:appId/data/:key',
    params: z.object({ appId: AppId, key: AppDataKey }),
    query: z.object({ scope: AppDataScope.optional() }),
    response: z.object({}),
  },

  // --- live ----------------------------------------------------------------
  /** WebSocket upgrade. Frames: events.ts ClientFrame / ServerFrame. One socket per org. */
  live: {
    method: 'GET',
    path: '/v1/live',
    response: z.never(),
  },
} as const;

export type Routes = typeof routes;

/** Latest durable offset per space — lets a client decide whether replay is needed. */
export const SpaceHeads = z.record(SpaceId, StreamOffset);
export type SpaceHeads = z.infer<typeof SpaceHeads>;
