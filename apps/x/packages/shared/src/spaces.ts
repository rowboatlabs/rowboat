export { MAX_SLACK_ZIP_BYTES, type SlackSuggestion, type ReviewSlackSuggestion, type SlackPeoplePreview, type SlackImportJob, type SlackImportPreview } from '@rowboat/spaces-protocol';
export { blobDownloadName } from '@rowboat/spaces-protocol';
// Which links in a message get a card (2026-12-20): the one rule, shared with Harbor, which fetches a message's cards when it is posted.
export { MAX_UNFURLS, previewUrls } from '@rowboat/spaces-protocol';
import { z } from 'zod';
import { JEV_KIND, addressesRowboat, addressesServerRowboat, aloneWithSpaceAgent, mapMentionTokens, mentionsAsText, parseMentions, parseOrgUrl, takesUnaddressed } from '@rowboat/spaces-protocol';
export { aloneWithSpaceAgent, takesUnaddressed } from '@rowboat/spaces-protocol';
export { Availability, NotificationSchedule, currentStatus, notificationsPaused } from '@rowboat/spaces-protocol';
export { LLM_PROVIDERS, ownerSetsUp, setupTakesKeyInChat } from '@rowboat/spaces-protocol';
// The space graph (harbor spec §8 Space graph, 2026-11-12): the one computation of an edge's weight, so the app and the server agree.
export { weighGraph, GRAPH_HALF_LIFE_DAYS } from '@rowboat/spaces-protocol';
// The space calendar (harbor spec §7 The space calendar, 2026-11-28): the one computation of a repeat's occurrences, so the grid and the server agree.
export { expandOccurrences, describeCalendarWhen, describeRecurrence, dateInZone, nextDate, zonedToUtc } from '@rowboat/spaces-protocol';
export type { CalendarEntry, CalendarRecurrence, CalendarOccurrence, NewCalendarEntry, CalendarEntryPatch } from '@rowboat/spaces-protocol';
// Tasks (harbor spec §7 Tasks, 2026-12-01, "pods, org charts and tasks"): the one computation of whether a task still waits, so the app and the server agree.
export { taskWaitsOn, taskIsLive } from '@rowboat/spaces-protocol';
export type { Task, TaskStatus, TaskRef, TaskOutput, TaskRefInfo, NewTask, TaskPatch } from '@rowboat/spaces-protocol';
// The org chart (harbor spec §5 The org chart and teams, 2026-12-01; a tree of positions with named teams since 2026-12-02): the questions asked of a chart, answered by the protocol so the app and the server agree.
export { reportsTo, directReports, rootPositions, teamHeadedBy, positionsAbove, teamOf, positionsInTeam, teamsUnder, summarizeChartOps, describeChartOps, chartTemplate, CHART_TEMPLATES, CHART_OPS_MAX } from '@rowboat/spaces-protocol';
export type { Chart, Position, PositionId, Team, TeamId, ChartOp, ChartRef, ManualSpec, ChartProposal, ChartTemplateId, ChartTemplateInfo } from '@rowboat/spaces-protocol';
// Autonomous spaces (harbor spec §5 Autonomous spaces, 2026-12-02, "autonomous channels").
export { CHARTER_PATH, CHARTER_MAX } from '@rowboat/spaces-protocol';
// Spaces that report to spaces (harbor spec §5, 2026-12-18): the one answer to which agent hears a space's reports, so the app and the server agree.
export { REPORTS_TO_DEPTH_MAX, reportsToAgent } from '@rowboat/spaces-protocol';
export type { SetAutonomy } from '@rowboat/spaces-protocol';
export type { SpaceGraph, GraphThread, GraphEntity, GraphEdge, GraphThreadKind, GraphEntityKind, GraphRelation, WeighedEdge, GraphWeightOptions } from '@rowboat/spaces-protocol';
export type { SpaceTeam } from '@rowboat/spaces-protocol';
// Space connections (harbor spec §8 Space connections, 2026-11-28): the one test of whether a member is a connection's, so every picker and label agrees with the server.
export { isConnectionMember, CONNECTION_KIND, CONNECTION_NAME_MAX, CONNECTION_TRIGGERS_MAX } from '@rowboat/spaces-protocol';
// The space agent's default name (2026-12-02): what the settings field shows before it is turned on.
export { defaultSpaceAgentName, isSpaceAgent } from '@rowboat/spaces-protocol';
export type { SpaceConnection, ConnectionApp, ConnectionTriggerType, ConnectionTrigger, ConnectionTriggerInput, ConnectionEvent, ConnectionEventOutcome, ConnectionStatus } from '@rowboat/spaces-protocol';
// Tools (harbor spec §8 Space connections, tools, 2026-12-01): what agents may do with a connected app, its actions, and the record of their use.
export type { ConnectionAgentAccess, ConnectionTool, ConnectionCall, ConnectionCallStatus, ApprovalAction, BrowserLoginCard } from '@rowboat/spaces-protocol';
// Slack channels (harbor spec §8 Slack channels, 2026-12-10): a person's own Slack identities, the org's installs of Rowboat's Slack app, and the channel a space mirrors.
export { SLACK_CONNECTION, slackPermalink } from '@rowboat/spaces-protocol';
export type { SlackWorkspace, SlackIdentity, SlackInstall, SlackChannel, SlackMirror, SlackStatus, SlackLinkStatus, SlackMirrorStatus, SlackSource } from '@rowboat/spaces-protocol';
import type {
  CalendarEntry,
  Chart,
  ChartProposal,
  Task,
  TaskRefInfo,
  AcceptInviteResult,
  AgentCredential,
  AgentHook,
  AgentSignal,
  AgentHosting,
  PlatformInstance,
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
  HostingFunding,
  HostingLlm,
  HostingSpend,
  HostingUsage,
  HostingSize,
  HostingTrial,
  LlmProvider,
  AgentKey,
  AgentKeySecret,
  AgentListing,
  Asset,
  ConnectorCapabilities,
  Approval,
  ApprovalChoice,
  ApprovalState,
  Invocation,
  InvocationActivity,
  InvocationOption,
  InvocationOptionValues,
  InvocationState,
  BlobInfo,
  ChangeSet,
  CreateAssetResult,
  DeleteAssetResult,
  MoveAssetResult,
  RestoreAssetResult,
  ConflictRegion,
  CreateInviteResult,
  Member,
  Membership,
  MembershipEvent,
  OrgModel,
  OrgModelKey,
  OrgSettings,
  Message,
  Poll,
  PollAnswer,
  PollEnd,
  PollVote,
  PollVoteGroup,
  ProposeChangeResult,
  Reaction,
  ReactionGroup,
  ReadAssetResult,
  ResolveInviteResult,
  SearchKind,
  SearchResults,
  StreamEvent,
  MessageSearchHit,
  ThreadSearchHit,
  TopicSearchHit,
  AssetSearchHit,
  ServerFrame,
  Space,
  Topic,
  TopicListing,
  ThreadListing,
  ThreadStatus,
  UnreadSnapshot,
  UnreadSpace,
  ActivityItem,
  ActivityKind,
  ActivityPage,
} from '@rowboat/spaces-protocol';

// Renderer-facing surface for Spaces. The wire contract's single source of
// truth is @rowboat/spaces-protocol (see apps/harbor/CONTRACT.md) — this file
// only re-exports the types the UI needs and defines the app-local envelopes
// (org records, the IPC event wrapper). Protocol-shaped payloads cross IPC via
// z.custom<T>() like the turn spine does: deep validation already happens in
// core's client (responses) and the org's server (requests).

export type {
  AcceptInviteResult,
  AgentCredential,
  AgentHook,
  AgentSignal,
  AgentHosting,
  PlatformInstance,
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
  HostingFunding,
  HostingLlm,
  HostingSpend,
  HostingUsage,
  HostingSize,
  HostingTrial,
  LlmProvider,
  AgentKey,
  AgentKeySecret,
  AgentListing,
  Asset,
  ConnectorCapabilities,
  Approval,
  ApprovalChoice,
  ApprovalState,
  Invocation,
  InvocationActivity,
  InvocationOption,
  InvocationOptionValues,
  InvocationState,
  BlobInfo,
  ChangeSet,
  CreateAssetResult,
  DeleteAssetResult,
  MoveAssetResult,
  RestoreAssetResult,
  ConflictRegion,
  CreateInviteResult,
  Member,
  Membership,
  MembershipEvent,
  OrgModel,
  OrgModelKey,
  OrgSettings,
  Message,
  Poll,
  PollAnswer,
  PollEnd,
  PollVote,
  PollVoteGroup,
  ProposeChangeResult,
  Reaction,
  ReactionGroup,
  ReadAssetResult,
  ResolveInviteResult,
  SearchKind,
  SearchResults,
  StreamEvent,
  MessageSearchHit,
  ThreadSearchHit,
  TopicSearchHit,
  AssetSearchHit,
  ServerFrame,
  Space,
  Topic,
  TopicListing,
  ThreadListing,
  ThreadStatus,
};

/** The unread snapshot (read state, 2026-09-09): org-owned cursors in offsets. */
export type SpacesUnreadSnapshot = UnreadSnapshot;
export type SpacesUnreadSpace = UnreadSpace;

/** Activity (layer 3, 2026-09-10): everything that involves the member, newest first — the org's query, paged. */
export type SpacesActivityPage = ActivityPage;
export type SpacesActivityItem = ActivityItem;
export type SpacesActivityKind = ActivityKind;

/**
 * Poll creation as the renderer sends it (the wire's `NewPoll` block on
 * postMessage): the org assigns answer ids and turns the duration into an
 * expiry. Mirrored here as a plain interface — protocol-shaped payloads
 * cross IPC via z.custom<T>() like everything else in this file.
 */
export interface SpacesNewPollInput {
  question: string;
  answers: Array<{ text: string; emoji?: string }>;
  /** Hours until the poll closes. Default 24, max 768 (32 days). */
  durationHours?: number;
  allowMultiselect?: boolean;
}

/** An org this install is signed into — the renderer's view (auth details stay in core). */
export const SpacesOrgSummary = z.object({
  id: z.string(),
  name: z.string(),
  address: z.string(),
  baseUrl: z.string(),
  /** Who we are on this org (org-scoped identity, spec §4). */
  memberId: z.string(),
  /** `session` = a managed org riding the Rowboat account session (one session, two uses — 2026-09-14). */
  authKind: z.enum(['dev', 'oauth', 'session']),
  /** Present = the org needs a re-login (refresh dead, or no Rowboat session). Visible and gentle, never silent. */
  authError: z.string().optional(),
});
export type SpacesOrgSummary = z.infer<typeof SpacesOrgSummary>;

/** A space file as listings describe it: the id is what every operation takes; the path is its display name (tree label). */
export interface SpacesAssetEntry {
  id: string;
  path: string;
  version: number;
  updatedAt: string;
  /** Present when the head version is binary (spec §6). */
  blob?: BlobInfo;
  /** Present only on trash entries (listAssets includeDeleted); absent = live. */
  state?: 'deleted';
  /** Who made the head version (2026-12-17, Files view's "Last edited by"); absent from an older org. */
  lastEditedBy?: ChangeSet['attribution'];
  /** Pinned to the top of the space's Files (2026-12-21): who pinned it, and when. */
  pinned?: { by: ChangeSet['attribution']; at: string };
}

/** A stream page: roots (and every reply, in the inline view), plus the topic rows annotating this page's threads. */
export interface SpacesStreamPage {
  messages: Message[];
  topics: Topic[];
  /** The roots this page's replies belong to and it does not hold (2026-10-25); absent from an older org. */
  threadRoots?: Message[];
  /** Older roots exist below the returned window (listStream is windowed, newest-first). */
  hasMore: boolean;
  /** Newer roots exist above it — only after an around / after page; absent on an older org. */
  hasMoreAfter?: boolean;
  /** The caller's stream mark (0 = never marked) — the New divider's anchor. */
  readOffset: number;
  /** Join and leave lines between the page's messages (2026-09-29); empty from an older org. */
  events: StreamEvent[];
}

/** One flat thread: the root, its annotation (null = a plain thread), windowed replies. */
export interface SpacesThreadPage {
  root: Message;
  topic: Topic | null;
  messages: Message[];
  hasMore: boolean;
  hasMoreAfter?: boolean;
  /** The caller's mark in this thread; null = not following (no mark is kept). */
  readOffset: number | null;
  /** The bell (since 2026-12-07); before, the only follow there was. */
  following: boolean;
  /** Follow and the bell together (2026-12-07); absent from older orgs. */
  state?: 'unfollowed' | 'followed' | 'notify';
}

export interface SpacesPostResult {
  message: Message;
  /** The agents the message invoked, or was refused to (Harbor spec §8, 2026-09-30); absent from older orgs. */
  invocations?: Invocation[];
}

/** What a calendar write answers (harbor createCalendarEntry, 2026-11-28): the entry, and the message Harbor posted about it, if any. */
export interface SpacesCalendarWrite {
  entry: CalendarEntry;
  message?: Message;
  invocations?: Invocation[];
}

/** What a task write answers (harbor createTask, 2026-12-01): the task, and the message Harbor posted about it, if any. */
export interface SpacesTaskWrite {
  task: Task;
  message?: Message;
  invocations?: Invocation[];
}

/** Tasks as a reader is given them (harbor listTasks, myTasks, 2026-12-01): `refs` is what they may know of the tasks those name. */
export interface SpacesTaskList {
  tasks: Task[];
  refs: TaskRefInfo[];
}


/** What applying chart changes answers (harbor applyChart, 2026-12-01): the chart afterwards, and the id each `new:<name>` in the batch was given, positions' and teams' apart (2026-12-02). */
export interface SpacesChartApplied {
  chart: Chart;
  created: { positions: Record<string, string>; teams: Record<string, string> };
}

/** What proposing chart changes answers (harbor proposeChart, 2026-12-01): the proposal, and its card in the space. */
export interface SpacesChartProposed {
  proposal: ChartProposal;
  message: Message;
  invocations?: Invocation[];
}

/** Promote (rootMessageId) or post + annotate (body) — exactly one of the two. */
export interface SpacesCreateTopicInput {
  rootMessageId?: string;
  title: string;
  body?: string;
}

export type SpacesManageTopicAction =
  | { action: 'retitle'; title: string }
  | { action: 'archive' }
  | { action: 'unarchive' }
  | { action: 'remove' }
  /** Link one live space file (by id) as what the discussion is about (replaces any earlier link). */
  | { action: 'attach_document'; assetId: string }
  | { action: 'detach_document' };

/**
 * What the renderer may propose. actingMode is deliberately absent: everything
 * a human does in the app is 'direct'; agent/scheduled writes go through the
 * org's MCP face, never through this IPC surface.
 */
export interface SpacesProposeInput {
  assetId: string;
  baseVersion: number;
  /** Text variant. Exactly one of newContent / blob (contract decision 1, amended). */
  newContent?: string;
  /** Binary variant: the hash of bytes already uploaded via spaces:uploadBlob. */
  blob?: string;
  reason?: string;
}

/** Birth: the one call that names a file by path (it has no id yet). Exactly one of newContent / blob. */
export interface SpacesCreateInput {
  path: string;
  newContent?: string;
  blob?: string;
  reason?: string;
}

/** Envelope for 'spaces:events' pushes: which org the live frame came from. */
/**
 * One thread where this member's Rowboat is working (or waiting to) on a
 * space mention — the agent-activity feed's unit (core/spaces/agent-activity).
 * `running` = a live turn was created from, or steered with, a mention in the
 * thread; `queued` = the mention waits in the session's pending queue.
 */
export interface SpaceAgentActivity {
  spaceId: string;
  threadRootId: string;
  state: 'queued' | 'running';
  /** The thread's agent session — the chip's click target. */
  sessionId: string;
  /** The live turn, when running. */
  turnId?: string;
}

/**
 * A local agent this computer runs (Harbor spec §4 Agent members, 2026-10-28):
 * its owner's Claude Code or Codex, as a Spaces agent. Its key, folder and
 * approval policy stay on this computer (core/spaces/local-agents.ts); this
 * is what the app shows, without the key.
 */
export interface SpacesLocalAgent {
  orgId: string;
  agentId: string;
  kind: 'claude-code' | 'codex';
  /** Where it works. */
  cwd: string;
  /** How it answers its own tool calls: code mode's policies. */
  policy: 'ask' | 'auto-approve-reads' | 'yolo';
  /** This computer's connection for it. */
  status: 'connecting' | 'online' | 'offline' | 'error';
  error?: string;
}

// What rides 'spaces:events': the org's live frames (per-space subscription
// + member-addressed), and the agent-activity feed — the WHOLE list for the
// org on every change, replaced wholesale by the renderer (queue-changed's
// posture: small by nature).
export type SpacesBusEvent =
  | { orgId: string; frame: ServerFrame }
  | { orgId: string; agentActivity: SpaceAgentActivity[] };

// ---------------------------------------------------------------------------
// Whiteboard — the app-side vocabulary inside the org's opaque `payload`
// (contract amendment 2026-08-31: the org relays whiteboard frames without
// inspecting them, so THIS file, not the protocol, owns these shapes and
// Excalidraw upgrades never touch the Harbor contract).
//
// clientId is a random per-pane id: one member can hold the same board open
// in two windows or on two machines, and the relay echoes every frame back to
// the sender's own subscription — receivers drop frames whose clientId is
// their own, and key collaborator presence on clientId, never memberId.
// ---------------------------------------------------------------------------

/** One collaborator's live pointer, Excalidraw-shaped (`Collaborator.pointer` + selection). */
export interface SpacesWhiteboardCursor {
  x: number;
  y: number;
  tool: 'pointer' | 'laser';
  button: 'up' | 'down';
  /** Excalidraw appState.selectedElementIds — renders remote selection highlights. */
  selectedElementIds: Record<string, boolean>;
}

export type SpacesWhiteboardPayload =
  /**
   * Scene traffic. Diff frames carry only elements whose version advanced
   * since the sender's last broadcast; `syncAll` frames carry the full scene
   * including tombstones (the periodic self-heal, and the answer to
   * `scene_request`). Elements are Excalidraw's — opaque to every layer but
   * the whiteboard pane, which restores + reconciles them.
   */
  | { t: 'scene'; clientId: string; syncAll: boolean; elements: unknown[] }
  /** A joiner asking peers for a full scene (Excalidraw's new-user → SCENE_INIT). */
  | { t: 'scene_request'; clientId: string }
  | { t: 'cursor'; clientId: string; cursor: SpacesWhiteboardCursor }
  | { t: 'idle'; clientId: string; state: 'active' | 'idle' | 'away' };

/** Boards live under this asset prefix; the rail and the header button both key on it. */
export const WHITEBOARD_DIR = 'whiteboards';
export const WHITEBOARD_EXT = '.excalidraw';
/** The board the header button opens, created on first use. */
export const DEFAULT_WHITEBOARD_PATH = `${WHITEBOARD_DIR}/board${WHITEBOARD_EXT}`;

/**
 * Snapshots at or below this many UTF-8 bytes store as TEXT assets (the
 * contract caps text at 1MB); above it they fall back to a blob version. One
 * number for every writer — the pane and the agent's whiteboard tools — so a
 * board never flips transport depending on who saved it last.
 */
export const WHITEBOARD_TEXT_SNAPSHOT_MAX_BYTES = 900_000;

/**
 * A just-created board's snapshot — the same single-line shape the pane
 * saves, so creating via the rail's "+" and the pane's first save write
 * byte-identical content for an empty scene (identical proposes merge clean).
 */
export const EMPTY_WHITEBOARD_CONTENT = JSON.stringify({
  type: 'excalidraw',
  version: 2,
  source: 'rowboat',
  elements: [],
  appState: {},
  files: {},
});

export function isWhiteboardPath(path: string): boolean {
  return path.startsWith(`${WHITEBOARD_DIR}/`) && path.endsWith(WHITEBOARD_EXT);
}

/** "whiteboards/roadmap.excalidraw" → "roadmap" (display name for rails/tabs). */
export function whiteboardDisplayName(path: string): string {
  const base = path.slice(path.lastIndexOf('/') + 1);
  return base.endsWith(WHITEBOARD_EXT) ? base.slice(0, -WHITEBOARD_EXT.length) : base;
}

/** A typed board name → its asset path; null when nothing usable remains. One cleaner for every create surface. */
export function whiteboardPathForName(name: string): string | null {
  const cleaned = name.trim().replace(/\//g, '-').replace(/\.excalidraw$/i, '').trim();
  return cleaned ? `${WHITEBOARD_DIR}/${cleaned}${WHITEBOARD_EXT}` : null;
}

// ---------------------------------------------------------------------------
// Mentions — the protocol's link-token grammar (mentions.ts) is the ONLY
// parser; these are the app's rendering faces of it, shared by the renderer
// and the phone. Nothing here reads a mention out of a name: a token carries
// the member id, the roster supplies the current name.
// ---------------------------------------------------------------------------

export {
  addressesRowboat,
  addressesServerRowboat,
  SERVER_ROWBOAT_TOKEN,
  mapMentionTokens,
  mentionToken,
  mentionsAsText,
  parseMentions,
  relabelMentions,
  MENTION_TOKEN_RE,
  // The org link grammar (protocol ids.ts): builders and the one parser.
  orgUrl,
  spaceUrl,
  assetUrl,
  messageUrl,
  memberUrl,
  parseOrgUrl,
  onServer,
} from '@rowboat/spaces-protocol';
export type { MentionRef, MentionStamps, OrgLink } from '@rowboat/spaces-protocol';

/**
 * What people see for the `#rowboat` address: the author's own Rowboat on
 * their computer. Named apart from it so a member called "rowboat" is never
 * mistaken for it (2026-12-11, PR #1614); the wire token stays
 * `[@rowboat](#rowboat)`. Here so the desktop and the phone say the same.
 */
export const LOCAL_AGENT_HANDLE = 'rowboat-local';

/**
 * `@manager`: what people may type for a space's own agent (2026-12-24, Arjun:
 * "create a alias called @manager for the space agent ... any channel which
 * has a space agent will get this alias"). A composer alias, not an address:
 * picking it inserts the agent's ordinary member token, so Harbor and the wire
 * are unchanged and the alias follows whichever agent the space has. Here so
 * the desktop, the web app and the phone say the same.
 */
export const MANAGER_HANDLE = 'manager';

/** Whether an `@` query is heading for `@manager`: a prefix of it, at least one letter. */
export function queriesManager(query: string): boolean {
  const q = query.toLowerCase();
  return q.length > 0 && MANAGER_HANDLE.startsWith(q);
}

/** Does the body deliberately address @rowboat — a token, never the bare word (spec §8)? The one on the author's computer: the server's is the org's to answer. */
export function containsRowboatAddress(body: string): boolean {
  return addressesRowboat(body);
}

/**
 * What people see and type for the author's own agent on the server
 * (2026-12-24, harbor spec §8 Your Rowboat on the server; wire token
 * `[@rowboat](#rowboat-server)`): plain `rowboat`, beside `rowboat-local`,
 * the one on their computer. Here so the desktop, the web app and the phone
 * say the same.
 */
export const SERVER_AGENT_HANDLE = 'rowboat';

/** Does the body deliberately address the author's own agent on the server? */
export function containsServerRowboatAddress(body: string): boolean {
  return addressesServerRowboat(body);
}

/** Does the body mention anyone: a member, @here or Ro? A reply that does follows up no agent (Harbor spec §8, 2026-10-27). */
export function mentionsAnyone(body: string): boolean {
  const stamps = parseMentions(body);
  return stamps.members.length > 0 || stamps.here || stamps.rowboat;
}

/**
 * The agent a person's message goes to when it mentions nobody (Harbor spec
 * §8, 2026-10-27; Invocations.followedUp is the same rule). Harbor decides;
 * the composer shows the same answer so the person can see it and send to
 * people only instead.
 *
 * - Alone in a shared space with its own agent (2026-12-02, "agent
 *   onboarding" in rowboat): that agent, root or reply. Pass the space, and
 *   the space's roster as `members`.
 * - In a thread (`threadRootId`): the agent the person most recently invoked
 *   there, a refused invocation and Ro aside, else (2026-12-02) the agent
 *   that wrote the root, if it takes unaddressed messages. Amended
 *   2026-11-05 ("reply ux" in Main): only while that conversation is the
 *   thread's latest, so `thread` (its messages oldest first, root included)
 *   must end, Ro's cc lines aside, in the agent's message or the person's to
 *   it.
 */
export function followUpAgentId(
  invocations: Iterable<Invocation>,
  threadRootId: string | undefined,
  memberId: string,
  members: ReadonlyMap<string, Partial<Pick<Member, 'kind' | 'agentKind' | 'agentConnection' | 'personal' | 'ownerId' | 'deactivatedAt' | 'removedAt'>>>,
  thread: ReadonlyArray<{ id: string; author: { memberId: string } }>,
  space?: { kind?: string; agentId?: string | undefined },
): string | undefined {
  if (space?.agentId && aloneWithSpaceAgent(space, [...members].map(([id, m]) => ({ ...m, id })), memberId)) return space.agentId;
  if (threadRootId === undefined) return undefined;
  const mine: Invocation[] = [];
  let latest: Invocation | undefined;
  for (const i of invocations) {
    if (i.conversation.threadRootId !== threadRootId || i.trigger.authorId !== memberId) continue;
    mine.push(i);
    if (i.state === 'refused') continue;
    if (members.get(i.agentId)?.agentKind === JEV_KIND) continue;
    if (!latest || i.createdAt > latest.createdAt) latest = i;
  }
  const rootAuthor = thread[0]?.id === threadRootId ? thread[0].author.memberId : undefined;
  const agentId = latest?.agentId ?? (rootAuthor && takesUnaddressed(members.get(rootAuthor), memberId) ? rootAuthor : undefined);
  if (!agentId) return undefined;
  let previous: (typeof thread)[number] | undefined;
  for (let n = thread.length - 1; n >= 0 && !previous; n--) {
    if (members.get(thread[n]!.author.memberId)?.agentKind !== JEV_KIND) previous = thread[n];
  }
  if (!previous) return undefined;
  if (previous.author.memberId === agentId) return agentId;
  const toAgent = previous.author.memberId === memberId && mine.some((i) => i.agentId === agentId && i.trigger.messageId === previous.id);
  return toAgent ? agentId : undefined;
}

/**
 * For markdown surfaces without the chip renderer (the phone): tokens become
 * "**@Name**" / "**#Space**". Ids resolve through the roster (and the space
 * listing, when given); an id the maps no longer know keeps the token's label.
 */
export function decorateMentions(body: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  return mapMentionTokens(body, (ref) => {
    if (ref.kind === 'member') return `**@${memberNames.get(ref.id) ?? ref.label}**`;
    if (ref.kind === 'space') return `**#${spaceNames?.get(ref.id) ?? ref.label}**`;
    return `**@${ref.kind}**`;
  });
}

/**
 * For plain-text surfaces (titles, crumbs, quotes, forwards, copied text,
 * notification bodies): tokens become "@Name" / "#Space", no markup.
 */
export function resolveMentions(body: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  return mentionsAsText(body, memberNames, spaceNames);
}


// 2026-11-26: both clients count skipped channels as processed and distinguish live work from committed history.
export function slackAccountStatus(deactivated: boolean | null) {
  if (deactivated === null) return 'Slack status unknown';
  return deactivated ? 'Deactivated in Slack' : 'Active in Slack';
}

// 2026-12-06: preview warnings are expected in any real export and need no action,
// so both clients show one calm note with plain-language counts, not codes and paths.
const SLACK_IMPORT_NOTES: Record<string, string> = {
  unsupported_subtype: 'channel events such as joins and topic changes',
  unknown_author: 'people from outside the workspace, kept under their Slack ID',
  unavailable_file: 'files Slack no longer links to, kept as their names',
  unsupported_file: 'direct messages and other files that aren’t channels',
  missing_parent: 'replies whose thread began before the export',
  missing_text: 'messages with no text',
};

export function slackImportNotes(warnings: readonly { code: string }[]) {
  const counts = new Map<string, number>();
  for (const { code } of warnings) {
    const label = SLACK_IMPORT_NOTES[code] ?? 'other records Slack exported in a form Rowboat can’t read';
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, count]) => ({ label, count })).sort((a, b) => b.count - a.count);
}

// 2026-12-06: the channel step opens by saying what it lists and what importing does,
// so the list reads as "here they are", not as a form to fill in.
export function slackImportChannelsIntro(count: number) {
  return {
    title: count === 1 ? 'Here’s the channel from your Slack export' : `Here are the ${count} channels from your Slack export`,
    detail: 'We’ll import the ones you select, each as its own space, with its messages and threads.',
  };
}

// 2026-12-06: a job is named by its channels and start time, so two imports from the
// same workspace never look alike in the progress list.
export function slackImportJobTitle(job: import('@rowboat/spaces-protocol').SlackImportJob) {
  const names = job.channels.map(channel => `#${channel.name}`);
  const channels = names.length <= 2 ? names.join(' and ') : `${names.slice(0, 2).join(', ')} and ${names.length - 2} more`;
  const started = new Date(job.createdAt);
  return { channels: channels || 'No channels', started: Number.isNaN(started.getTime()) ? '' : `Started ${started.toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' })}` };
}

// 2026-12-06: one word per channel in the progress list; "skipped" means it was imported before.
export function slackImportChannelState(job: import('@rowboat/spaces-protocol').SlackImportJob, channel: import('@rowboat/spaces-protocol').SlackImportJob['channels'][number]) {
  if (channel.status === 'imported') return { label: 'Imported', tone: 'done' as const };
  if (channel.status === 'skipped') return { label: 'Already imported', tone: 'muted' as const };
  if (job.currentChannel?.id === channel.id && job.status !== 'failed') return { label: 'Importing', tone: 'active' as const };
  return { label: job.status === 'failed' ? 'Not imported' : 'Waiting', tone: job.status === 'failed' ? 'error' as const : 'muted' as const };
}

export function slackImportProgress(job: import('@rowboat/spaces-protocol').SlackImportJob) {
  const finished = job.channels.filter(channel => channel.status !== 'pending').length;
  const total = job.channels.length;
  const current = job.channels.find(channel => channel.id === job.currentChannel?.id);
  const processed = job.currentChannel?.processed ?? 0;
  const status = { queued: 'Import queued', running: 'Importing', failed: 'Import interrupted', completed: 'Import complete' }[job.status];
  const count = `${finished} of ${total} ${total === 1 ? 'channel' : 'channels'} processed`;
  const detail = current
    ? `#${current.name} · ${processed.toLocaleString()} of ${current.messages.toLocaleString()} messages checked`
    : undefined;
  const fraction = current && current.messages > 0 ? processed / current.messages : 0;
  return { status, count, detail, percent: total ? Math.min(job.status === 'completed' ? 100 : 99, Math.floor((finished + fraction) / total * 100)) : 0 };
}

// ---------------------------------------------------------------------------
// Message links (2026-12-11, Ramnique in rowboat: a pasted message link read
// as just "message"). Slack's way: the link reads as "Arjun in #general" and
// a quote card of the message sits under the post. Each reader's client loads
// the message with its own access, so a reader outside the space gets the
// plain link and nothing of the message. These are the faces both the
// renderer and the phone draw from.
// ---------------------------------------------------------------------------

/** Quote cards under one message, at most — a body full of links stays a message, not a wall of cards. */
export const MAX_MESSAGE_LINK_CARDS = 3;

export interface MessageLinkRef {
  url: string;
  orgAddress: string;
  spaceId: string;
  messageId: string;
}

/** The message links in a body worth a card, in order and once each: code and image embeds are skipped. */
export function messageLinks(body: string, limit = MAX_MESSAGE_LINK_CARDS): MessageLinkRef[] {
  const stripped = body
    .replace(/```[\s\S]*?(?:```|$)/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const found: MessageLinkRef[] = [];
  for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
    const url = m[0].replace(/[.,;:!?]+$/, '');
    const link = parseOrgUrl(url);
    if (link?.kind !== 'message') continue;
    if (found.some((f) => f.messageId === link.messageId)) continue;
    found.push({ url, orgAddress: link.orgAddress, spaceId: link.spaceId, messageId: link.messageId });
    if (found.length >= limit) break;
  }
  return found;
}

/**
 * The thread a message link opens (2026-12-16, Arjun in rowboat: a link to a
 * thread showed its root in the channel and left the thread shut). A reply
 * opens the thread it is in; a root with replies opens its own thread; a lone
 * root has no thread and lands in the stream (undefined).
 */
export function messageLinkThread(message: { id: string; threadRoot?: string | undefined; replyCount?: number | undefined }): string | undefined {
  if (message.threadRoot !== undefined) return message.threadRoot;
  return (message.replyCount ?? 0) > 0 ? message.id : undefined;
}

/** Where a linked message lives, as its link and card say it: "#general", or a DM. */
export function messageLinkPlace(space: { name: string; direct: boolean } | null): string | null {
  if (!space) return null;
  return space.direct ? 'a direct message' : `#${space.name}`;
}

/** The link's own text once the message has loaded: "Arjun in #general" (Slack's wording). */
export function messageLinkLabel(author: string, place: string | null): string {
  return place ? `${author} in ${place}` : `Message from ${author}`;
}

/**
 * A linked message's text for its card: mentions as names, images out, a
 * link as its label, Markdown emphasis and headings dropped, so the card reads
 * as the words. The card clamps its lines; this only trims the ends.
 */
export function messageLinkExcerpt(body: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): string {
  return mentionsAsText(body, memberNames, spaceNames)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^#{1,6}\s+/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/```[a-z]*\n?/gi, '')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// Opening a thread, the same on every client (2026-12-15, the long-thread
// jumping on iOS): one page of the newest replies, never the whole thread.
// The reader lands on their first unread reply, else on the newest; a first
// unread older than that page is read again as the page around it. Older and
// newer replies are paged in as the reader scrolls to either end. Harbor
// answers at most 50 a page (CONTRACT.md, amended 2026-12-15).

/** Replies a desktop/web page asks for: Harbor's cap. */
export const THREAD_PAGE_WEB = 50;
/** Replies a phone page asks for: a phone screen holds fewer, and each mounted row costs. */
export const THREAD_PAGE_MOBILE = 30;

export type ThreadLanding =
  /** The newest reply: nothing unread. */
  | { kind: 'latest' }
  /** The first unread reply, which this page holds. */
  | { kind: 'reply'; offset: number }
  /** The first unread reply is older than this page: read the page around `offset` (`aroundOffset`) and land on its first reply. */
  | { kind: 'around'; offset: number };

/**
 * Where a thread opens, from its newest page. Unread is the replies past the
 * reader's mark that someone else wrote: your own replies are never news. A
 * thread never read (no mark) opens at the newest reply.
 */
export function threadLanding(
  page: { messages: readonly { offset: number; author: { memberId: string }; deletedAt?: string | undefined }[]; hasMore: boolean; readOffset: number | null },
  me: string,
): ThreadLanding {
  const mark = page.readOffset;
  if (mark === null) return { kind: 'latest' };
  const unread = page.messages.find((m) => m.offset > mark && !m.deletedAt && m.author.memberId !== me);
  const oldest = page.messages[0];
  // The page starts past the mark, and there is more below it: the first unread is down there.
  if (page.hasMore && oldest && oldest.offset > mark + 1) return { kind: 'around', offset: mark + 1 };
  return unread ? { kind: 'reply', offset: unread.offset } : { kind: 'latest' };
}
