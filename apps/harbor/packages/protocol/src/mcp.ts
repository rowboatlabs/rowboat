import { z } from 'zod';
import { SlackSuggestion, ReviewSlackSuggestion, SlackPeoplePreview, SlackProfileLink, LinkSlackProfileInput, StartSlackImportInput, SlackImportJob, SlackImportPreview, SlackPreviewInput } from './slack-import.js';
import { MENTION_GRAMMAR } from './mentions.js';
import { APP_AUTHORING_GUIDE, App, AppDataEntry, AppDataKey, AppDataScope, AppId, AppPatch, AppVersion, NewApp } from './app.js';
import { ActivityKind, NewPoll, ThreadListing } from './api.js';
import { CalendarEntryPatch, CalendarOccurrence, NewCalendarEntry } from './calendar.js';
import { NewTask, TaskPatch, TaskRefInfo } from './task.js';
import { CHARTER_MAX, ChartTemplateId } from './chart.js';
import { Reporting } from './reporting.js';
import {
  Asset,
  ChangeSet,
  CreateAssetResult,
  DeleteAssetResult,
  MoveAssetResult,
  ProposeChangeResult,
  ReadAssetResult,
  RestoreAssetResult,
} from './changeset.js';
import { Attribution, CalendarEntry, CalendarEntryId, CHART_OPS_MAX, Chart, ChartOp, ChartProposal, Task, TaskId, TaskStatus, InvitePolicy, Member, SecretName, SuperAgentResult, MemberRole, Membership, Message, OrgSettings, SessionMark, ReactionEmoji, Space, SpaceKind, SpaceVisibility, Topic, UpdateProfile } from './core.js';
import { AssetId, AssetPath, BlobHash, MemberId, MessageId, SpaceId, TopicId } from './ids.js';
import { CreateInviteResult, MAX_INVITE_SPACES } from './invite.js';
import { Invocation, InvocationId, InvocationOptionValues, InvocationRefusal, InvocationState } from './invocation.js';
import { SearchKind, SearchLimit, SearchResults } from './search.js';
import { SpaceGraph } from './graph.js';
import { Approval } from './approval.js';
import { SlackChannel, SlackId, SlackMirror } from './slack.js';
import {
  CONNECTION_NAME_MAX,
  CONNECTION_TRIGGERS_MAX,
  ConnectionApp,
  ConnectionAppSlug,
  ConnectionAgentAccess,
  ConnectionCall,
  ConnectionCallStatus,
  ConnectionEvent,
  ConnectionEventOutcome,
  ConnectionTool,
  ConnectionToolSlug,
  ConnectionId,
  ConnectionTriggerInput,
  ConnectionTriggerType,
  SpaceConnection,
} from './connection.js';

// Decision 5 (CONTRACT.md): the agent face — direct projections of the core
// operations; the MCP server attributes every call as the token's member with
// actingMode 'agent' (or 'scheduled' when the client declares it). Two
// properties are load-bearing (spec §9):
//   1. Semantics live in the tool design — list_spaces makes discovery
//      mechanical (space ids + file listings in one call, no README-link
//      convention required), read_asset bundles recent history, and a
//      propose_change conflict returns current content + history, so ANY
//      well-behaved agent gets read-before-write and retry for free.
//   2. Rowboat's own agent uses these exact tools — no privileged path.
// The agent navigates the same conversation model as the UI (annotation model
// 2026-09-01): one stream of root messages, flat threads behind reply chips,
// topics as archivable annotation rows on threads.
//
// PARITY (2026-09-09): the agent face projects EVERY member operation the
// render face has — identity, roster, DMs, space lifecycle, invites, message
// edit/delete/react, polls (create, vote, end), file restore/history/diff,
// versioned reads. An agent acting for a member can do whatever that member
// can do in the app; attribution (actingMode + agentName) records how, never
// who else. The earlier "agents are silent / don't react / don't vote" posture
// is retired — guidance about WHEN to act lives in the agent's skill, not in
// the tool surface.
//
// NOTE: `reason` is REQUIRED here though optional on the render face. The spec's
// convention ("agents essentially always attach a why") is enforced where only
// agents call.

export interface McpToolDef<In extends z.ZodType, Out extends z.ZodType> {
  name: string;
  description: string;
  input: In;
  output: Out;
}

function tool<In extends z.ZodType, Out extends z.ZodType>(t: McpToolDef<In, Out>): McpToolDef<In, Out> {
  return t;
}

// --- identity & people --------------------------------------------------------

export const whoami = tool({
  name: 'whoami',
  description:
    'Who your person is on this org: their memberId, display name, and role, plus the org itself ' +
    '(name and address — the host every link on this org is minted on, e.g. a file link ' +
    'https://<address>/s/<spaceId>/a/<assetId>). Use it to recognise their own messages and ' +
    'reactions in what you read, and to open their notes-to-self DM (open_direct with their own memberId).',
  input: z.object({}),
  output: z.object({ member: Member, org: z.object({ name: z.string(), address: z.string() }) }),
});

export const updateProfile = tool({
  name: 'update_profile',
  description:
    "Change your person's own display name or title (what they do, e.g. \"Design lead\") on this org. " +
    'Pass only what changes; an empty title removes it. Only when they ask — it is how every teammate ' +
    'sees them. Availability can set manualAway, custom status with expiry, notification pauses and a timezone schedule. Nobody can change anyone else’s profile.',
  input: UpdateProfile,
  output: z.object({ member: Member }),
});

export const listMembers = tool({
  name: 'list_members',
  description:
    'People and agents, with names. Omit spaceId for the whole org roster, sorted by display name. ' +
    "Pass spaceId for that space's members only. This is how a name becomes a memberId — match displayName " +
    '(case-insensitive, first name is usually enough); if several match, say so and ask. ' +
    'Messages and reactions carry memberIds only; resolve them here before naming anyone.',
  input: z.object({ spaceId: SpaceId.optional() }),
  output: z.object({ members: z.array(Member) }),
});

// --- spaces & membership --------------------------------------------------------

export const listSpaces = tool({
  name: 'list_spaces',
  description:
    'List the spaces you are a member of on this org, each with its file listing. ' +
    'Call this first: it resolves a space name (e.g. "Roadboard") to the spaceId every other ' +
    'tool needs, and lists every file with its assetId (what read_asset and every file tool take) ' +
    'and its path (the display name). Discovery is mechanical — never guess a spaceId or an assetId. ' +
    'Shared spaces only by default; pass includeDirect to ' +
    'also list your direct messages (kind "direct": a private conversation with exactly one other ' +
    'member — its participants are listed; label it by the other member, its name is a placeholder). ' +
    "A DM flagged self: true is your person's own notes-to-self space (they are its only participant) — " +
    'the right place for "save this for me". Every other tool works on a DM exactly as on a space.',
  input: z.object({
    /** Also list the member's direct messages (kind 'direct'). Default false: pre-DM skills never see one. */
    includeDirect: z.boolean().optional(),
  }),
  output: z.object({
    spaces: z.array(
      z.object({
        id: SpaceId,
        name: z.string(),
        kind: SpaceKind,
        visibility: SpaceVisibility.default('private'),
        /** Direct spaces only: the member ids (one = a self-DM). */
        participants: z.array(MemberId).optional(),
        /** Direct spaces only: true when the caller is the only participant — their notes to self. */
        self: z.boolean().optional(),
        memberCount: z.number().int().nonnegative(),
        /** Every live file: its id (what every file tool takes), its path (the display name), version, and blob metadata for binaries. */
        assets: z.array(Asset.omit({ state: true })),
      }),
    ),
    /** The org is a group chat (spec §4, 2026-10-07): one space, DMs off until a second space. */
    groupChat: z.boolean(),
  }),
});

export const openDirect = tool({
  name: 'open_direct',
  description:
    'Open the direct message with one member (get-or-create: two people only ever have one DM, ' +
    'so calling this for an existing DM just returns it). Returns the DM as a space — use its ' +
    'spaceId with post_message, read_stream, files, exactly like any space. Opening a new DM ' +
    'needs no acceptance; the other person simply sees it. Get the memberId from list_members; ' +
    "your person's own memberId (whoami) opens their notes-to-self.",
  input: z.object({ memberId: MemberId }),
  output: z.object({ space: Space, created: z.boolean() }),
});

/** Browsers need file discovery without joining (spec §5, 2026-09-23). */
export const listAssets = tool({
  name: 'list_assets',
  description: 'List files in a readable space, including an open space you have not joined. Returns asset IDs for read_asset, asset_history and diff. Set includeDeleted to also list trashed files.',
  input: z.object({ spaceId: SpaceId, includeDeleted: z.boolean().optional() }),
  output: z.object({ entries: z.array(Asset) }),
});

export const getSlackProfile = tool({ name: 'get_slack_profile', description: 'Read the legacy Slack author and optional Rowboat profile link for an imported message. Requires space membership.', input: z.object({ spaceId: z.string(), messageId: z.string() }), output: SlackProfileLink });
export const linkSlackProfile = tool({ name: 'link_slack_profile', description: 'As an organization admin, link a Slack sender to an active organization member or unlink with memberId null. A linked member joins this space if listed on the exported channel roster.', input: z.object({ spaceId: z.string(), messageId: z.string() }).extend(LinkSlackProfileInput.shape), output: SlackProfileLink });
export const previewSlackPeople = tool({ name: 'preview_slack_people', description: 'As an organization admin, review Slack senders and email suggestions before confirming individual member links.', input: StartSlackImportInput, output: SlackPeoplePreview });
export const startSlackImport = tool({ name: 'start_slack_import', description: 'As an organization admin, import selected Slack channels as private spaces. Each explicitly confirmed link adds the member where the Slack roster includes them. Poll get_slack_import for progress. Supply the same workspace domain and existingChannels append to add unseen messages to your previous destinations.', input: StartSlackImportInput, output: SlackImportJob });
export const listSlackSuggestions = tool({ name: 'list_slack_suggestions', description: 'As an organization admin, review pending and dismissed email matches for imported spaces you belong to.', input: z.object({}), output: z.object({ suggestions: z.array(SlackSuggestion) }) });
export const reviewSlackSuggestion = tool({ name: 'review_slack_suggestion', description: 'As an organization admin, approve, dismiss or reopen an individual Slack sender suggestion.', input: ReviewSlackSuggestion, output: z.object({ reviewed: z.literal(true) }) });
export const listSlackImports = tool({ name: 'list_slack_imports', description: 'List your most recent Slack import jobs.', input: z.object({}), output: z.object({ jobs: z.array(SlackImportJob) }) });
export const getSlackImport = tool({ name: 'get_slack_import', description: 'Read progress and destinations of your Slack import job.', input: z.object({ jobId: z.string() }), output: SlackImportJob });
export const retrySlackImport = tool({ name: 'retry_slack_import', description: 'Retry a failed Slack import job, retaining already completed channels.', input: z.object({ jobId: z.string() }), output: SlackImportJob });

export const previewSlackImport = tool({
  name: 'preview_slack_import',
  description: 'Preview a Slack JSON export ZIP supplied as base64 (maximum 100 MiB). Returns channel summaries and warnings; creates no spaces, memberships or messages and does not retain the archive.',
  input: SlackPreviewInput,
  output: SlackImportPreview,
});

export const browseSpaces = tool({
  name: 'browse_spaces',
  description: 'Browse this org’s shared open spaces, including those already joined. Read any result without joining; call join_space before posting or other actions. Private spaces and DMs are never listed.',
  input: z.object({}),
  output: z.object({ spaces: z.array(z.object({ space: Space, joined: z.boolean() })) }),
});

export const joinSpace = tool({
  name: 'join_space',
  description: 'Join a shared open space as your person before posting or other actions. Repeated joins are a no-op. Private spaces and DMs cannot be self-joined.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ space: Space, membership: Membership }),
});

export const createSpace = tool({
  name: 'create_space',
  description:
    'Create a new shared space (a channel: one message stream plus a file folder). Your person ' +
    'becomes its first member. Visibility defaults to private (invite required); open spaces allow org members to browse and self-join. Check list_spaces and browse_spaces ' +
    'first so you do not create a duplicate of a space that already exists. Pass `autonomous` ({dri, charter?}) ' +
    'to make an autonomous space: a team agent as its DRI, which runs it, and the charter written to CHARTER.md. ' +
    'Leave `dri` out to have the space\'s own agent run it (it is your person\'s, and bills to them).',
  input: z.object({
    name: z.string().min(1).max(128),
    visibility: SpaceVisibility.default('private'),
    autonomous: z.object({ dri: MemberId.optional(), charter: z.string().trim().min(1).max(CHARTER_MAX).optional() }).optional(),
  }),
  output: z.object({ space: Space }),
});

export const renameSpace = tool({
  name: 'rename_space',
  description:
    'Rename a shared space (any member may; direct messages refuse — a DM is named by the other ' +
    'person). An identical name is a no-op.',
  input: z.object({ spaceId: SpaceId, name: z.string().min(1).max(128) }),
  output: z.object({ space: Space }),
});

export const archiveSpace = tool({
  name: 'archive_space',
  description:
    'Archive a shared space (admins only; DMs refuse). An archived space stays readable but ' +
    'refuses new messages, files and members until unarchived. Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ space: Space }),
});

export const setSpaceGraph = tool({
  name: 'set_space_graph',
  description:
    'Turn a shared space\'s knowledge graph on or off (admins only; DMs refuse). While on, the server sends the ' +
    'space\'s messages to Jev, a decision model, to be classified; turning it off deletes what was derived. ' +
    'Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, enabled: z.boolean() }),
  output: z.object({ space: Space }),
});

export const setSpaceAgent = tool({
  name: 'set_space_agent',
  description:
    'Turn a shared space\'s own agent on or off (org admins only; DMs refuse). While on, the space has an agent ' +
    'Rowboat runs for it, which anyone in the space can mention; it belongs to, and its model calls bill to, ' +
    'whoever turned it on. `name` names it when turning it on (default: the space\'s name plus "agent"). ' +
    'Turning it off deletes that agent. `homeOnly`, with enabled true, says who may ask it in a space that is not its ' +
    'own: true for only its owner, this space\'s members and the agent it reports to; false for anyone there. ' +
    '`proactive`, with enabled true, says whether it looks in on the space on its own: true and, fifteen minutes after ' +
    'something new is said there, it reads it and does what it finds needs doing, often nothing; ' +
    'false (the default) and it works only when asked. ' +
    'Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, enabled: z.boolean(), name: z.string().max(128).optional(), homeOnly: z.boolean().optional(), proactive: z.boolean().optional() }),
  output: z.object({ space: Space }),
});

export const readGraph = tool({
  name: 'read_graph',
  description:
    'What a space knows about something, from its knowledge graph: the threads about it, who did the work, the pull ' +
    'requests and topics they touch. Pass `about` (a topic, a person or agent\'s name, or a reference like "#1234") to ' +
    'get its threads, strongest first; omit it for the space\'s heaviest threads. Each thread carries what kind it is, ' +
    'whether it is resolved, whether a decision was made and its importance, as judged by Jev; each edge carries its ' +
    'events, so recent work can be told from old. Weigh edges with strength × events, newest counting most. Read a ' +
    'thread itself with read_thread. `status` says when the graph is off or still building.',
  input: z.object({ spaceId: SpaceId, about: z.string().min(1).max(400).optional(), limit: z.number().int().positive().max(200).optional() }),
  output: SpaceGraph,
});

// --- space connections (spec §8 Space connections, 2026-11-28) -------------------

export const listConnections = tool({
  name: 'list_connections',
  description:
    'The apps connected to a space (Linear, GitHub, …): each posts what happens there as its own member. Shows what ' +
    'each listens for, whether it filters to what matters, and how many events it posted and skipped this week.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ connections: z.array(SpaceConnection), available: z.boolean(), filterAvailable: z.boolean() }),
});

export const listConnectionApps = tool({
  name: 'list_connection_apps',
  description: 'The apps a space can connect, optionally narrowed by a search word. `available` false = this server connects none.',
  input: z.object({ search: z.string().max(100).optional(), limit: z.number().int().positive().max(200).optional() }),
  output: z.object({ apps: z.array(ConnectionApp), available: z.boolean(), truncated: z.boolean().optional() }),
});

export const listConnectionTriggers = tool({
  name: 'list_connection_triggers',
  description:
    'The kinds of event one app can send to a space, each with the JSON Schema of the config it needs (a team, a ' +
    'repository). Read this before update_connection so every trigger gets the config it requires.',
  input: z.object({ app: ConnectionAppSlug }),
  output: z.object({ triggers: z.array(ConnectionTriggerType) }),
});

export const createConnection = tool({
  name: 'create_connection',
  description:
    'Connect an app to a shared space (org admins only; DMs refuse). Returns the connection, still pending, and an ' +
    '`authorizeUrl`: give it to your person to authorise the app, then check list_connections until it is active and ' +
    'set what it listens for with update_connection. What it uses bills to your person\'s Rowboat account. Only when ' +
    'your person asked for it.',
  input: z.object({ spaceId: SpaceId, app: ConnectionAppSlug, name: z.string().max(CONNECTION_NAME_MAX).optional() }),
  output: z.object({ connection: SpaceConnection, authorizeUrl: z.string().url() }),
});

export const authorizeConnection = tool({
  name: 'authorize_connection',
  description:
    'A new address to authorise a connection\'s app (org admins only): for a pending one whose address lapsed, or a ' +
    'failed one whose authorisation expired. Give the address to your person.',
  input: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
  output: z.object({ connection: SpaceConnection, authorizeUrl: z.string().url() }),
});

export const updateConnection = tool({
  name: 'update_connection',
  description:
    'Change a space connection (org admins only): its name, the triggers it listens for (`triggers` replaces the ' +
    'whole set and needs the connection active), `filter` (only post what matters to the space, judged by Jev) and ' +
    '`paused`, `agentAccess`, and `askBeforeChanges` (false: with `write` access, changes run without an approval ' +
    'card; only when your person asked for it). A field left out is left alone.',
  input: z.object({
    spaceId: SpaceId,
    connectionId: ConnectionId,
    name: z.string().min(1).max(CONNECTION_NAME_MAX).optional(),
    triggers: z.array(ConnectionTriggerInput).max(CONNECTION_TRIGGERS_MAX).optional(),
    filter: z.boolean().optional(),
    paused: z.boolean().optional(),
    agentAccess: ConnectionAgentAccess.optional(),
    askBeforeChanges: z.boolean().optional(),
  }),
  output: z.object({ connection: SpaceConnection }),
});

export const listConnectionTools = tool({
  name: 'list_connection_tools',
  description:
    'The actions you can run on an app connected to a space (see list_connections: its `agentAccess` must be `read` or ' +
    '`write`). Pass `search` with a few words on what you want to do. Each tool has its slug, the JSON Schema of its ' +
    'arguments, and `readOnly`: read-only tools run at once, any other needs a person\'s approval unless the ' +
    'connection\'s `askBeforeChanges` is false.',
  input: z.object({ spaceId: SpaceId, connectionId: ConnectionId, search: z.string().max(200).optional(), limit: z.number().int().positive().max(25).optional() }),
  output: z.object({ tools: z.array(ConnectionTool) }),
});

export const callConnectionTool = tool({
  name: 'call_connection_tool',
  description:
    'Run an action on an app connected to a space, as the space\'s connected account (not yours, and not your ' +
    'person\'s). Get the tool\'s slug and argument schema from list_connection_tools first. A read-only tool answers ' +
    '`done` with the app\'s `data`. Any other tool changes the app: pass `threadRootId` (the thread you are working ' +
    'in) and a `reason`. On a connection whose `askBeforeChanges` is false it runs at once and answers `done`. ' +
    'Otherwise it answers `pending` with an approval card posted in that thread; say you asked and end ' +
    'your turn. When a person allows it, Harbor runs it and you are asked to carry on: call again with only ' +
    '`approvalId` to read the result. Say which connection you used when you answer. Each run bills to whoever ' +
    'connected the app.',
  input: z.object({
    spaceId: SpaceId,
    connectionId: ConnectionId,
    tool: ConnectionToolSlug.optional(),
    arguments: z.record(z.string(), z.unknown()).optional(),
    threadRootId: MessageId.optional(),
    reason: z.string().max(1000).optional(),
    approvalId: z.string().min(1).max(64).optional(),
  }),
  output: z.object({
    status: ConnectionCallStatus,
    successful: z.boolean().optional(),
    data: z.unknown().optional(),
    error: z.string().optional(),
    approval: Approval.optional(),
  }),
});

export const listConnectionCalls = tool({
  name: 'list_connection_calls',
  description: 'How a space connection\'s tools were used, newest first (org admins only): who called which action, who asked, who allowed it, and whether it ran.',
  input: z.object({ spaceId: SpaceId, connectionId: ConnectionId, limit: z.number().int().positive().max(200).optional() }),
  output: z.object({ calls: z.array(ConnectionCall) }),
});

export const deleteConnection = tool({
  name: 'delete_connection',
  description:
    'Disconnect an app from a space (org admins only): its authorisation and triggers are removed and it stops ' +
    'posting; what it posted stays. Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, connectionId: ConnectionId }),
  output: z.object({}),
});

// --- Slack channels (spec §8 Slack channels, 2026-12-10) ---------------------------
// Connecting a person's own Slack identity and installing the app are a person
// signing in to Slack in a browser, so they are render-face only (AGENTS.md, parity).

export const getSlackMirror = tool({
  name: 'get_slack_mirror',
  description:
    'The Slack channel a space mirrors, if any. In a mirrored space everything posted goes to that Slack channel, ' +
    'which may be shared with another company: write there as you would in that channel.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ mirror: SlackMirror.nullable(), available: z.boolean() }),
});

export const listSlackChannels = tool({
  name: 'list_slack_channels',
  description:
    'The channels of a Slack workspace the org installed Rowboat in that a space can mirror (org admins only). ' +
    '`member` false on a private or shared channel means someone must invite the Rowboat app to it first.',
  input: z.object({ workspaceId: SlackId, search: z.string().max(100).optional() }),
  output: z.object({ channels: z.array(SlackChannel) }),
});

export const setSlackMirror = tool({
  name: 'set_slack_mirror',
  description:
    'Mirror a Slack channel to a shared space (org admins only): from then on what is said in either appears in the ' +
    'other, threads matched, and everything posted in the space leaves the org for that channel. Only when your ' +
    'person asked for it.',
  input: z.object({ spaceId: SpaceId, workspaceId: SlackId, channelId: SlackId }),
  output: z.object({ mirror: SlackMirror }),
});

export const removeSlackMirror = tool({
  name: 'remove_slack_mirror',
  description: 'Stop mirroring a space\'s Slack channel (org admins only); what was posted stays on both sides. Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({}),
});

export const listConnectionEvents = tool({
  name: 'list_connection_events',
  description:
    'What a space connection received, newest first (org admins only): each event\'s title, whether it was posted or ' +
    'skipped, and the score the filter gave it. Use `outcome: "skipped"` to review what the filter left out.',
  input: z.object({ spaceId: SpaceId, connectionId: ConnectionId, outcome: ConnectionEventOutcome.optional(), limit: z.number().int().positive().max(200).optional() }),
  output: z.object({ events: z.array(ConnectionEvent) }),
});

export const unarchiveSpace = tool({
  name: 'unarchive_space',
  description: 'Unarchive a shared space so it accepts writes again (admins only). A live space is a no-op.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ space: Space }),
});

export const deleteSpace = tool({
  name: 'delete_space',
  description:
    'Permanently delete a shared space (admins only; DMs refuse): every message, file and ' +
    'membership in it, with no undo. Only when your person explicitly asked to delete this ' +
    'space by name — never to tidy up, and never as a step toward something else. To take a ' +
    'space out of use while keeping it, use archive_space.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ deleted: z.literal(true) }),
});

export const setSpaceVisibility = tool({
  name: 'set_space_visibility',
  description:
    "Change a shared space's visibility (admins only, in a space they are in; DMs and archived " +
    'spaces refuse). open: any org member can find, read and join it. private: members only, and ' +
    'nobody else can see it. The same value is a no-op. Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, visibility: SpaceVisibility }),
  output: z.object({ space: Space }),
});

export const addMembers = tool({
  name: 'add_members',
  description:
    'Add existing org members, people or agents, to a shared space your person is in. Take ' +
    'memberIds from list_members. Anyone already in is a no-op. Direct messages cannot be added to. ' +
    "Someone else's personal agent (personal: true) can be added only by its owner. " +
    'Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, memberIds: z.array(MemberId).min(1).max(100) }),
  output: z.object({ memberships: z.array(Membership) }),
});

export const removeMember = tool({
  name: 'remove_member',
  description:
    'Remove someone, person or agent, from a shared space (admins only, in a space they are in; ' +
    'DMs refuse). Take the memberId from list_members. To take your person out, use leave_space. ' +
    'Someone not in the space is a no-op. Only when your person explicitly asked to remove them.',
  input: z.object({ spaceId: SpaceId, memberId: MemberId }),
  output: z.object({ removed: z.boolean() }),
});

export const removeOrgMember = tool({
  name: 'remove_org_member',
  description:
    'Remove someone, person or agent, from the whole org (admins only; never your person). They ' +
    'leave every shared space and can no longer sign in; their messages stay, attributed. A new ' +
    'invite brings the same member back. Only when your person explicitly asked to remove this ' +
    'person from the org by name — never as a step toward something else.',
  input: z.object({ memberId: MemberId }),
  output: z.object({ member: Member }),
});

export const setMemberRole = tool({
  name: 'set_member_role',
  description:
    "Make a person an admin, or a member again (admins only). Agents can't be admins, and the org " +
    'always keeps one admin. The same role is a no-op. Only when your person asked for it.',
  input: z.object({ memberId: MemberId, role: MemberRole }),
  output: z.object({ member: Member }),
});

export const setMemberGuest = tool({
  name: 'set_member_guest',
  description:
    'Make a person a guest, or a full member again (admins only). A guest is in the spaces they ' +
    "were invited to and nowhere else: they can't browse or join other spaces, see only the people " +
    "in their spaces, and can't invite, create spaces or add agents. An admin or an agent can't be " +
    'a guest. The same value is a no-op. Only when your person asked for it.',
  input: z.object({ memberId: MemberId, guest: z.boolean() }),
  output: z.object({ member: Member }),
});

export const getOrgSettings = tool({
  name: 'get_org_settings',
  description: "The org's settings: invitePolicy says who may create invite links (members, or admins only).",
  input: z.object({}),
  output: z.object({ settings: OrgSettings }),
});

export const setInvitePolicy = tool({
  name: 'set_invite_policy',
  description:
    'Set who may create invite links: members (anyone) or admins (admins only). Admins only. ' +
    'The same value is a no-op. Only when your person asked for it.',
  input: z.object({ invitePolicy: InvitePolicy }),
  output: z.object({ settings: OrgSettings }),
});


export const leaveSpace = tool({
  name: 'leave_space',
  description:
    'Remove your person from a shared space. Direct messages cannot be left. Only when they ' +
    'explicitly asked to leave — rejoining needs a fresh invite.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ left: z.literal(true) }),
});

export const setDefaultSpace = tool({
  name: 'set_default_space',
  description:
    'Make a shared open space a default space, or take it off the defaults (admins only). ' +
    'Everyone who accepts an invite to the org joins every default space. Private spaces and ' +
    'DMs cannot be defaults. Only when your person asked for it.',
  input: z.object({ spaceId: SpaceId, isDefault: z.boolean() }),
  output: z.object({ space: Space }),
});

export const createInvite = tool({
  name: 'create_invite',
  description:
    "Make an invite link to the org (any member may, unless the org's invite policy is admins only). " +
    'The person who accepts joins the org, its ' +
    'default spaces, and any spaceIds listed — each one a shared space your person is in. Returns ' +
    'the link to share — delivery is up to your person (paste it in a DM, an email, wherever they ' +
    'said). The org may cap expiresInHours. guest: true invites a guest (admins only, at least one ' +
    'space): they join only the listed spaces, and see nothing else of the org.',
  input: z.object({
    spaceIds: z.array(SpaceId).max(MAX_INVITE_SPACES).optional(),
    /** One space, the form before 2026-10-19: the same as `spaceIds: [spaceId]`. */
    spaceId: SpaceId.optional(),
    expiresInHours: z.number().int().positive().max(24 * 30).optional(),
    guest: z.boolean().optional(),
  }),
  output: CreateInviteResult,
});

// --- reading ------------------------------------------------------------------

/**
 * How a read answers (2026-12-15). `json`, the default, is the objects the
 * apps render from. `text` is one line per message: time, author, text and
 * the ids an agent needs to go further. A 100-message read is ~22% message
 * text as JSON; in a SlackBench ablation on desktop @rowboat, text read 2.3x
 * fewer characters and ~20% fewer input tokens for the same answers.
 */
export const ReadFormat = z.enum(['json', 'text']);
export type ReadFormat = z.infer<typeof ReadFormat>;
const FORMAT_HINT = ' Pass `format: "text"` to get one line per message (time, author, text, ids) instead of full objects: far fewer tokens, for when you are reading rather than acting on one message\'s fields.';
/**
 * Rowboat's own agents (the desktop assistant and each space's agent) read
 * as text unless they ask for JSON (2026-12-15); other agents keep the JSON
 * default. One place, so both hosts agree on which tools and on the default.
 */
export const textReadToolNames: ReadonlySet<string> = new Set(['read_stream', 'read_thread', 'search_space']);
export function preferTextReads(name: string, args: Record<string, unknown>): Record<string, unknown> {
  return textReadToolNames.has(name) && args.format === undefined ? { ...args, format: 'text' } : args;
}

/** A read answered as text: the lines, and the same paging flags as the JSON answer. */
export const TextRead = z.object({
  format: z.literal('text'),
  text: z.string(),
  truncated: z.boolean(),
  truncatedAfter: z.boolean(),
});

export const readStream = tool({
  name: 'read_stream',
  description:
    "A window of the space's message stream: ROOT messages only, newest window first, returned " +
    'oldest first (default 50). Each message carries `replyCount` — a nonzero count means a flat ' +
    'thread hangs under it (read_thread). `topics` holds the annotation rows for these roots ' +
    "(a stated goal + archived flag). When `truncated` is true, older messages exist — pass " +
    '`beforeOffset` (the oldest offset you received) to page back before summarising. To read ' +
    'around one message (a link, an activity item), pass its `offset` as `aroundOffset`; ' +
    '`truncatedAfter` then says newer messages exist above the window (page forward with `afterOffset`). ' +
    'Pass `includeReplies` to read the whole conversation in time order: every reply lists at its own ' +
    'offset, with `threadRoot` naming its thread.' + FORMAT_HINT,
  input: z.object({
    spaceId: SpaceId,
    /** Page back: only messages with offset below this. */
    beforeOffset: z.number().int().positive().optional(),
    /** Page forward: only messages with offset above this. */
    afterOffset: z.number().int().nonnegative().optional(),
    /** Land on a message: half the window on each side of this offset. */
    aroundOffset: z.number().int().positive().optional(),
    limit: z.number().int().positive().max(200).optional(),
    /** Also list every reply at its own offset (the conversation in time order); each carries `threadRoot`. */
    includeReplies: z.boolean().optional(),
    /** `text`: one line per message instead of full objects (2026-12-15). Default `json`. */
    format: ReadFormat.optional(),
  }),
  output: z.union([z.object({
    messages: z.array(Message),
    topics: z.array(Topic),
    /** True when older messages exist beyond the returned window. */
    truncated: z.boolean(),
    /** True when newer messages exist above the returned window (only after aroundOffset / afterOffset). */
    truncatedAfter: z.boolean(),
  }), TextRead]),
});

export const readThread = tool({
  name: 'read_thread',
  description:
    'Read one flat thread: the root message, its topic row (null = a plain untitled thread; its ' +
    'documentAssetId, when set, is the file the discussion is about — read_asset it for context), and ' +
    'the replies (each attributed to its member and acting mode), oldest first (at most 50 per page). ' +
    'Use this to catch up before replying or to answer questions about a conversation. A reply id ' +
    'resolves to its root. When `truncated` is true, pass `beforeOffset` to page back before ' +
    'summarising a whole thread; `aroundOffset` lands on one reply, `afterOffset` pages forward.' + FORMAT_HINT,
  input: z.object({
    spaceId: SpaceId,
    /** The thread root message id (from read_stream, list_topics, or a message link). */
    rootMessageId: MessageId,
    beforeOffset: z.number().int().positive().optional(),
    afterOffset: z.number().int().nonnegative().optional(),
    aroundOffset: z.number().int().positive().optional(),
    limit: z.number().int().positive().max(200).optional(),
    /** `text`: one line per message instead of full objects (2026-12-15). Default `json`. */
    format: ReadFormat.optional(),
  }),
  output: z.union([z.object({
    root: Message,
    topic: Topic.nullable(),
    messages: z.array(Message),
    truncated: z.boolean(),
    truncatedAfter: z.boolean(),
  }), TextRead]),
});

export const searchSpace = tool({
  name: 'search_space',
  description:
    'Search a space, or every space and DM you are in when spaceId is omitted: messages, topic titles, ' +
    'and files (by extracted content or filename), ' +
    'returned as independently-ranked lists, plus threads: the message matches grouped by thread, a thread ' +
    'whose name (discussion or session title) matches first, then the ones with most matches. Query words are AND-ed; a word that is a ' +
    "member's name also matches @-mentions of them. Filters narrow message hits and work alone: " +
    'from:<name>, mentions:<name> (me is you), in:<thread title>, has:link|image|file; a ' +
    'filtered query returns messages only. Every hit names its spaceId; message hits name their thread ' +
    '(threadRootId — feed it to read_thread for context); asset hits carry the assetId for ' +
    'read_asset and the path for display. A truncated flag means more hits existed than limit — refine the query ' +
    'rather than raising the limit. Use before posting a new root to avoid duplicating a ' +
    'conversation, and to locate files without listing everything.' + FORMAT_HINT,
  input: z.object({
    /** One space; omit it to search every space you are in (2026-12-10). Every hit says which. */
    spaceId: SpaceId.optional(),
    query: z.string().min(1).max(512),
    /** Narrow to specific categories; omit for all three. */
    kinds: z.array(SearchKind).optional(),
    /** Per-category cap, default 10. */
    limit: SearchLimit.optional(),
    /** `text`: one line per message instead of full objects (2026-12-15). Default `json`. */
    format: ReadFormat.optional(),
  }),
  output: z.union([SearchResults, z.object({
    format: z.literal('text'),
    text: z.string(),
    truncated: SearchResults.shape.truncated,
  })]),
});

// --- messages -----------------------------------------------------------------

export const postMessage = tool({
  name: 'post_message',
  description:
    'Post a message: provide threadRoot (a root message id) to reply in that flat thread; omit it ' +
    'to post a new root into the stream. Posting never creates a topic (use create_topic to give a ' +
    'thread a goal). Replying to an archived topic revives it. Attach a `poll` to post a poll ' +
    '(question + 2–10 answers; the body must still carry a plain-text rendering of it for clients ' +
    'that cannot show the card). Works on a DM exactly as on a space. When the body is long (more than ' +
    'a few lines: a plan, research, a report), also pass `summary`: one or two lines with the outcome, ' +
    'which people see first, with "Show more" for the full body. Pass `session: {title}` on a new root ' +
    'to start a session (short-lived work someone ends when done) when your person asks for one. ' +
    'To say something about a calendar entry, pass calendarEntryId in place of threadRoot: the message ' +
    'goes in that entry\'s one thread, which is started with the entry\'s card if it has none. ' +
    'To say something about a task, pass taskId the same way: the message goes in that task\'s one thread. ' +
    MENTION_GRAMMAR,
  input: z.object({
    spaceId: SpaceId,
    threadRoot: MessageId.optional(),
    /** In place of threadRoot: reply in this calendar entry's thread, starting it if there is none (2026-11-28). */
    calendarEntryId: CalendarEntryId.optional(),
    /** In place of threadRoot: reply in this task's thread, starting it if there is none (2026-12-01). */
    taskId: TaskId.optional(),
    body: z.string().min(1).max(65_536),
    /** One or two lines with the outcome of a long body; shown first (2026-10-25). */
    summary: z.string().min(1).max(1_000).optional(),
    poll: NewPoll.optional(),
    /** Options for agents the message mentions, keyed by agent member id (their declared options; see get_invocations). */
    agentOptions: z.record(MemberId, InvocationOptionValues).optional(),
    /** Start a session with this new root (2026-11-05): its title. Not on a reply. */
    session: SessionMark.optional(),
  }),
  output: z.object({
    messageId: MessageId,
    threadRoot: MessageId.optional(),
    /** Agents this message invoked, or was refused (spec §8): say so if a hand-off was refused. */
    invocations: z.array(z.object({ agentId: MemberId, state: InvocationState, refusal: InvocationRefusal.optional() })).optional(),
  }),
});

/** Agent invocations in a space (spec §8), for "is it still working?" and "why didn't it answer?". */
export const getInvocations = tool({
  name: 'get_invocations',
  description:
    'Agent invocations in a space, newest first: which agent was asked, by whom, and its state ' +
    '(queued, pending, working, waiting on a person, done, failed, cancelled, refused), with any ' +
    'activity line. Pass threadRootId for one thread.',
  input: z.object({ spaceId: SpaceId, threadRootId: MessageId.optional() }),
  output: z.object({ invocations: z.array(Invocation) }),
});

export const stopInvocation = tool({
  name: 'stop_invocation',
  description:
    'Cancel an agent invocation your person queued, or stop a running one (your person invoked it, ' +
    'or is an admin) when the agent can be stopped. Only when they asked for it.',
  input: z.object({ invocationId: InvocationId }),
  output: z.object({ invocation: Invocation }),
});

/**
 * An agent's inbox on the agent face (2026-12-09, Grok Bot as an agent): what
 * the contract's REST routes (listAgentInvocations, acknowledge, update) give
 * a connector, for an agent that reaches Spaces only through MCP. A wake says
 * only that there is work; the run finds it here, so nothing it is asked to
 * do arrives through the wake itself.
 */
export const listMyInvocations = tool({
  name: 'list_my_invocations',
  description:
    'What you have been asked to do and have not finished: each invocation is a message that mentioned you ' +
    '(its thread, its author, its text). Start each one with update_invocation state working, read its thread ' +
    'with read_thread, reply in that thread with post_message, then set it done (or failed, with why). ' +
    'Call this whenever you are woken or check in. Each comes with `thread`, the recent conversation as text, ' +
    'so you can usually answer without reading the thread again.',
  input: z.object({}),
  // The recent conversation with each (2026-12-17, Muse): one call gives a woken agent all it needs to answer.
  output: z.object({ invocations: z.array(Invocation.extend({ thread: z.string().optional() })) }),
});

export const updateInvocation = tool({
  name: 'update_invocation',
  description:
    'Report on one of your invocations: working (you started; an optional activity line people see), ' +
    'waiting (you need a person; say what for), done (after you replied in its thread) or failed (with the error). ' +
    'Working on a new invocation claims it. Pass `reply` with done to post your answer in its thread and finish in one call.',
  input: z.object({
    invocationId: InvocationId,
    state: z.enum(['working', 'waiting', 'done', 'failed']),
    activity: z.string().max(200).optional(),
    error: z.string().max(1000).optional(),
    /** Your answer, posted in the invocation's thread before it is set done (2026-12-17, Muse). Only with done. */
    reply: z.string().min(1).max(65_536).optional(),
  }),
  output: z.object({ invocation: Invocation }),
});

export const editMessage = tool({
  name: 'edit_message',
  description:
    "Rewrite the body of one of your person's own messages in place (author-only: you act as " +
    'them, so their messages and nothing else). The old text is gone everywhere; the message ' +
    'shows an edited mark. Poll messages and deleted messages refuse. Pass `summary` to replace the ' +
    "message's summary, or null to remove it; leave it out to keep it. Returns the updated message. " +
    MENTION_GRAMMAR,
  input: z.object({
    spaceId: SpaceId,
    messageId: MessageId,
    body: z.string().min(1).max(65_536),
    summary: z.string().min(1).max(1_000).nullable().optional(),
  }),
  output: z.object({ message: Message }),
});

export const deleteMessage = tool({
  name: 'delete_message',
  description:
    "Delete one of your person's own messages (author-only). The body is redacted everywhere; " +
    'the row stays as a tombstone so the thread keeps its shape. Idempotent. Only when asked — ' +
    'this cannot be undone.',
  input: z.object({ spaceId: SpaceId, messageId: MessageId }),
  output: z.object({ message: Message }),
});

export const react = tool({
  name: 'react',
  description:
    'Add or remove an emoji reaction on any message, as your person (one per member per emoji; ' +
    're-adding is a no-op). Pass the emoji character itself ("👍"), never a :name:. Pinning is ' +
    'the 📌 reaction. Returns the message with reactions folded in.',
  input: z.object({
    spaceId: SpaceId,
    messageId: MessageId,
    emoji: ReactionEmoji,
    action: z.enum(['add', 'remove']),
  }),
  output: z.object({ message: Message }),
});

// --- the space calendar (2026-11-28, "channel calendar" in rowboat) -----------

/** What a calendar write answers: the entry, and the message Harbor posted about it, if any. */
const CalendarWriteResult = z.object({
  entry: CalendarEntry,
  /** The message Harbor posted to tell the tagged members, when there was someone to tell. */
  messageId: MessageId.optional(),
  /** Agents that message invoked, or was refused (spec §8): say so if one was refused. */
  invocations: z.array(z.object({ agentId: MemberId, state: InvocationState, refusal: InvocationRefusal.optional() })).optional(),
});

export const listCalendarEntries = tool({
  name: 'list_calendar_entries',
  description:
    "A space's calendar: the entries that happen between `from` and `to` (default: the next 30 days from now), " +
    'and `occurrences`, each time they happen in that range with repeats already worked out. An entry is ' +
    'what a member, person or agent, said they plan to do and when; nothing enforces it. `threadRoot` on an ' +
    'entry is the one thread about it (read_thread). Leave `spaceId` out for one calendar of every space you ' +
    'are in; each entry names its space (`spaceId`).',
  input: z.object({
    spaceId: SpaceId.optional(),
    /** ISO 8601 instants, e.g. 2026-12-01T00:00:00Z. At most 400 days apart. */
    from: z.iso.datetime({ offset: true }).optional(),
    to: z.iso.datetime({ offset: true }).optional(),
  }),
  output: z.object({ entries: z.array(CalendarEntry), occurrences: z.array(CalendarOccurrence) }),
});

export const createCalendarEntry = tool({
  name: 'create_calendar_entry',
  description:
    "Put an entry on a space's calendar: something planned, with a title and a time. Use it for your own " +
    'scheduled or recurring work too, so people can see what you do and when. An entry is a record only: ' +
    'nothing runs and nobody is reminded when it starts, so add your own entry once the schedule that will ' +
    'actually run it exists. `start` and `end` are ISO 8601 instants with an offset ' +
    '(2026-12-01T09:00:00-08:00). Leave `end` out for work that starts at a time and takes as long as it ' +
    'takes, which is most of what an agent schedules; give one only when the length is real, as a meeting\'s ' +
    'is. For an all-day entry pass allDay and dates (YYYY-MM-DD, end = its last day, or left out for one day). ' +
    '`timeZone` is the IANA zone the times are meant in (the person\'s if you know it, else UTC); a repeat ' +
    'keeps its wall-clock time in that zone. `recurrence` repeats it: {freq: daily|weekly|monthly, interval?, ' +
    'weekdays? (weekly; 0 = Sunday to 6 = Saturday), until? (YYYY-MM-DD)}. `attendees` tags members of the ' +
    'space by member id: tagging anyone but yourself posts the entry\'s card in the space mentioning them, ' +
    'which notifies people and starts a turn for agents; an entry that tags no one else posts nothing. ' +
    'When the entry comes out of a thread, pass that thread as `threadRoot`, so what follows about it ' +
    'stays there. The one entry that runs something is a wake-up for the space\'s own agent: with ' +
    '`wakesSpaceAgent` true, on a timed entry in a space that has an agent, that agent starts a turn each ' +
    'time the entry starts, with the title and description as what to do. It starts with no memory of ' +
    'earlier turns and no message is posted, so write the description as complete instructions. ' +
    'If it can\'t be run after three tries, the space\'s agent says so in the space.',
  input: NewCalendarEntry.omit({ actingMode: true, agentName: true }).extend({ spaceId: SpaceId }),
  output: CalendarWriteResult,
});

export const updateCalendarEntry = tool({
  name: 'update_calendar_entry',
  description:
    'Change a calendar entry (entryId from list_calendar_entries, or the `calendarEntry` on its card): pass ' +
    'only what changes; null clears the description, the repeat, or the end time. Any member may change any entry. A ' +
    'repeating entry changes as a whole series. A new time, or newly tagged members, is told in the ' +
    "entry's thread to the tagged members it concerns. Keep your own entries current: move or delete one " +
    'when the plan changes. `wakesSpaceAgent` false stops an entry waking the space\'s agent; true makes it a wake-up.',
  input: CalendarEntryPatch.omit({ actingMode: true, agentName: true }).extend({ spaceId: SpaceId, entryId: CalendarEntryId }),
  output: CalendarWriteResult,
});

export const deleteCalendarEntry = tool({
  name: 'delete_calendar_entry',
  description:
    'Delete a calendar entry: it leaves the calendar, its card says so, and the tagged members other than ' +
    'you are told in its thread. A repeating entry is deleted as a whole series.',
  input: z.object({ spaceId: SpaceId, entryId: CalendarEntryId }),
  output: CalendarWriteResult,
});

// --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ---------------

/** What a task write answers: the task, and the message Harbor posted about it, if any. */
const TaskWriteResult = z.object({
  task: Task,
  /** The message Harbor posted in the task's thread to tell who the change concerns, when there was one. */
  messageId: MessageId.optional(),
  /** Agents that message invoked, or was refused (spec §8): say so if one was refused. */
  invocations: z.array(z.object({ agentId: MemberId, state: InvocationState, refusal: InvocationRefusal.optional() })).optional(),
});

export const listTasks = tool({
  name: 'list_tasks',
  description:
    "A space's tasks, newest first: work members asked for, who has each (`assignee`), and where it stands " +
    '(`status`: open, in_progress, blocked, in_review, done, cancelled). Narrow with `status` (a list) or ' +
    '`assignee` (a member id). A task with no assignee is open for any member to take (take_task). `refs` ' +
    'says what you may know of the tasks these name as `parent` or `waitsOn`: a title and status, or just ' +
    'the ids when the task is in a space you cannot read. A task waits while any task it waits on is not ' +
    'done or cancelled. `threadRoot` on a task is the one thread about it (read_thread). Leave `spaceId` out ' +
    "for everyone's tasks that are not done or cancelled in every space you are in; `status` and `assignee` " +
    'narrow one space only. Across spaces, `finishedSince` (an ISO 8601 instant) adds the tasks finished or ' +
    'cancelled since then.',
  input: z.object({
    spaceId: SpaceId.optional(),
    status: z.array(TaskStatus).max(6).optional(),
    assignee: MemberId.optional(),
    finishedSince: z.iso.datetime({ offset: true }).optional(),
  }),
  output: z.object({ tasks: z.array(Task), refs: z.array(TaskRefInfo) }),
});

export const listMyTasks = tool({
  name: 'list_my_tasks',
  description:
    'Your own tasks in every space you are in: the ones assigned to you that are not done or cancelled, and ' +
    'the ones waiting for your review (`status` in_review with you as `reviewer`). Start here when you ' +
    'wake up to work on your own schedule. `refs` is as in list_tasks.',
  input: z.object({}),
  output: z.object({ tasks: z.array(Task), refs: z.array(TaskRefInfo) }),
});

export const readTask = tool({
  name: 'read_task',
  description:
    'One task in full, with `refs` (what you may know of its parent and the tasks it waits on) and ' +
    '`children` (the tasks that are part of it, in this space or others you can read). Read its thread ' +
    '(`threadRoot`, via read_thread) for the hand-offs and the conversation so far before you work on it.',
  input: z.object({ spaceId: SpaceId, taskId: TaskId }),
  output: z.object({ task: Task, refs: z.array(TaskRefInfo), children: z.array(TaskRefInfo) }),
});

export const createTask = tool({
  name: 'create_task',
  description:
    'Open a task in a space: a piece of work with a `title`, and a `description` that says what done looks ' +
    'like. `assignee` gives it to a member of the space by member id: giving it to anyone but yourself posts ' +
    "the task's card in the space mentioning them, which notifies a person and starts a turn for an agent; " +
    'a task for yourself or for no one posts nothing. Leave `assignee` out for work any member may take. ' +
    '`reviewer` names the one member who may mark it done. `parent` ({spaceId, taskId}) makes it part of a ' +
    'larger task, and `waitsOn` lists tasks that must finish first; both may be in another space you can ' +
    'read. `due` is a date (YYYY-MM-DD) and a record only. When the task comes out of a thread, pass that ' +
    'thread as `threadRoot`, so what follows about it stays there. To give work to a member of another ' +
    'space, open the task in that space (join it first if it is open).',
  input: NewTask.omit({ actingMode: true, agentName: true }).extend({ spaceId: SpaceId }),
  output: TaskWriteResult,
});

export const updateTask = tool({
  name: 'update_task',
  description:
    'Change a task (taskId from list_tasks, list_my_tasks, or the `task` on its card): pass only what ' +
    'changes; null clears the description, assignee, reviewer, parent or due date. Set `status` as the work ' +
    'moves: in_progress when you start, blocked with `blocked` (why, and who you need) when you cannot go on, ' +
    'in_review when it has a reviewer and is ready for them, done with `result` (what came of it) when it is ' +
    'finished. Add what it produced to `outputs` ({title, url}: a pull request, a file, a page). Hand it on ' +
    'by setting `assignee`, and say in `note` what is done, what is left and where the outputs are: the ' +
    "note goes in the task's thread with the change. A task that has a reviewer is marked done only by " +
    'that reviewer, who may also send it back by setting in_progress with a `note`. The members a change ' +
    'concerns, other than you, are told in the thread.',
  input: TaskPatch.omit({ actingMode: true, agentName: true }).extend({ spaceId: SpaceId, taskId: TaskId }),
  output: TaskWriteResult,
});

export const takeTask = tool({
  name: 'take_task',
  description:
    'Take a task that has no assignee: you become its assignee and it is in progress. `taken` is false when ' +
    'another member already has it (the task comes back as it stands): leave it to them. Taking a task you ' +
    'already have changes nothing.',
  input: z.object({ spaceId: SpaceId, taskId: TaskId }),
  output: TaskWriteResult.extend({ taken: z.boolean() }),
});

// --- autonomous spaces (2026-12-02, "autonomous channels") ----------------------

export const setAutonomy = tool({
  name: 'set_autonomy',
  description:
    'Make a shared space autonomous with an agent as its DRI, give it another DRI, or pass dri: null to make it a ' +
    'regular space again. Any member of the space may. The DRI is a team agent (never a personal agent) and joins ' +
    'the space if it is not in it; being made DRI does not start it. The DRI runs the space: it is told of every ' +
    'message that mentions no one, every task opened for no one, and every task that is done, blocked or ready for ' +
    'review. Pass `charter` to write CHARTER.md, what the space is for and how it runs, when the space has none; ' +
    'one already there is edited as any file (read_asset, propose_change).',
  input: z.object({ spaceId: SpaceId, dri: MemberId.nullable(), charter: z.string().trim().min(1).max(CHARTER_MAX).optional() }),
  output: z.object({ space: Space }),
});

// --- spaces that report to spaces (2026-12-18, "channel agents joining other channels") ---

export const setReportsTo = tool({
  name: 'set_reports_to',
  description:
    'Name the shared space a space reports to (`reportsTo`), or pass reportsTo: null for it to report to none. Only ' +
    'a person who is an org admin and a member of both spaces may. While it is set, the reporting space\'s own ' +
    'agent is in the space reported to as a visitor: it reports there and answers for its space, and does its own work at home. Pass ' +
    '`agent` to pick the agent in the space reported to that reports go to (a team agent that is a member of it); ' +
    'without it, that space\'s own agent.',
  input: z.object({ spaceId: SpaceId, reportsTo: SpaceId.nullable(), agent: MemberId.optional() }),
  output: z.object({ space: Space }),
});

export const readReporting = tool({
  name: 'read_reporting',
  description:
    'Who a space reports to and who reports to it. `reportsTo` is the space it reports to, with `to`, the agent ' +
    'reports go to there as it stands now. `reports` are the spaces that report to it, each with its own `agent`. ' +
    'A space reported to that you cannot read is given by its id alone. For any member of the space.',
  input: z.object({ spaceId: SpaceId }),
  output: Reporting,
});

export const readChart = tool({
  name: 'read_chart',
  description:
    'The org chart as you may see it: one tree of positions. Each position is a job: a `title`, the `holder` ' +
    '(a member id, or absent when it is open), `reportsTo` (the position it reports to; absent at the top, and ' +
    '`reportsToHidden` when you cannot see it), its `manual` (a file in its channel saying what the job owns and ' +
    'how to do it: read it with read_asset), its channel (`spaceId`), and the work that follows it (`liveTasks`, ' +
    '`current`). People and agents report alike. `teams` are names on a manager\'s position (`headId`), covering ' +
    'it and everything under it down to the next named team; each has a channel (`spaceId`, `spaceName`), which may ' +
    'be autonomous (`autonomous`) and run by its DRI (`dri`). Positions under no named team are the default team, ' +
    'whose channel is `defaultSpace`. Find your own positions by your member id in `holder`, and read their manuals ' +
    'before you work in their channels.',
  input: z.object({}),
  output: Chart,
});

export const proposeChart = tool({
  name: 'propose_chart',
  description:
    'Propose changes to the org chart for a person to apply; nothing changes until they do. Pass `ops`, a ' +
    'list applied in order, all or none: ' +
    '{op: "create_position", ref?: "new:<name>", title, reportsTo?, holder?, manual?, count?} adds positions under ' +
    '`reportsTo` (none: at the top, which a person must hold); ' +
    '{op: "update_position", position, title?, holder?, manual?, reportsTo?} renames, fills (holder), empties ' +
    '(holder: null) or moves it with everything under it (reportsTo; null puts it at the top); ' +
    '{op: "remove_position", position} deletes it, and its reports then report to its manager; ' +
    '{op: "name_team", position, ref?, name, purpose?, space?, visibility?, autonomous?: false} names a team on a ' +
    'manager\'s position: its channel is a new autonomous space named after it (its DRI is the head when that is a ' +
    'team agent), or a regular one with autonomous: false, or, with `space`, an existing space id you are a member of ' +
    'or the ref of a team named earlier in the list; ' +
    '{op: "update_team", team, name?, purpose?, space?} renames it, or moves it to another channel; ' +
    '{op: "unname_team", team} takes the name off and leaves its space. ' +
    'A `position` or `team` is an id from read_chart, or the `ref` of something made earlier in the same list. A ' +
    '`manual` is {assetId} for a file already in the position\'s channel, or {path, content} to write one. A holder ' +
    'is a person or a team agent, never a personal agent. In place of `ops`, pass `template` ("startup") with ' +
    '`leads`, the member id of the person who will hold its top positions. The proposal is posted as a card in ' +
    '`spaceId` (in `threadRoot` when you pass the thread you were asked in), with your `note`. The card mentions no ' +
    'one: say in the thread who should review it.',
  input: z.object({
    spaceId: SpaceId,
    ops: z.array(ChartOp).min(1).max(CHART_OPS_MAX).optional(),
    template: ChartTemplateId.optional(),
    leads: MemberId.optional(),
    note: z.string().min(1).max(2_000).optional(),
    threadRoot: MessageId.optional(),
  }),
  output: z.object({
    proposal: ChartProposal,
    messageId: MessageId,
    invocations: z.array(z.object({ agentId: MemberId, state: InvocationState, refusal: InvocationRefusal.optional() })).optional(),
  }),
});

export const votePoll = tool({
  name: 'vote_poll',
  description:
    "Cast or withdraw your person's vote on a poll answer (answerId from the message's poll.answers). " +
    "A vote you cast IS your person's vote — only do it when they told you their choice. " +
    'Single-select polls move the vote; closed polls refuse.',
  input: z.object({
    spaceId: SpaceId,
    messageId: MessageId,
    answerId: z.number().int().min(1),
    action: z.enum(['add', 'remove']),
  }),
  output: z.object({ message: Message }),
});

export const endPoll = tool({
  name: 'end_poll',
  description:
    "Close one of your person's own polls early (author-only). Already-closed polls are a no-op. " +
    'Natural expiry needs no call.',
  input: z.object({ spaceId: SpaceId, messageId: MessageId }),
  output: z.object({ message: Message }),
});

// --- topics (UI: "Discussions") -------------------------------------------------

export const listTopics = tool({
  name: 'list_topics',
  description:
    "The space's topics — threads a member deliberately annotated with a stated goal — sorted by " +
    'last activity, newest first. Each entry carries the root message (its replyCount is the thread ' +
    'size). Archived topics are off the rail but fully readable; pass includeArchived to see them. ' +
    'Read the thread via read_thread with rootMessageId.',
  input: z.object({
    spaceId: SpaceId,
    includeArchived: z.boolean().optional(),
  }),
  output: z.object({
    topics: z.array(
      Topic.extend({
        rootMessage: Message.nullable(),
        lastActivityAt: z.iso.datetime(),
      }),
    ),
  }),
});

export const createTopic = tool({
  name: 'create_topic',
  description:
    'Give a thread a title (the UI calls it a Discussion), putting it on the rail. Provide ' +
    'rootMessageId to title an existing thread (use its root, not a reply), or body to post a new ' +
    'root message and title it in one step — exactly one of the two. Titles are goals ' +
    '("Decide: launch cut"), not summaries. At most one topic per thread. Pass documentAssetId ' +
    "(a live file's id from list_spaces) to make the discussion about that file — the UI " +
    'opens it beside the thread. ' +
    MENTION_GRAMMAR,
  input: z.object({
    spaceId: SpaceId,
    rootMessageId: MessageId.optional(),
    title: z.string().min(1).max(256),
    body: z.string().min(1).max(65_536).optional(),
    documentAssetId: AssetId.optional(),
  }),
  output: z.object({ topic: Topic, rootMessageId: MessageId }),
});

export const manageTopic = tool({
  name: 'manage_topic',
  description:
    'One-row lifecycle ops on a topic: retitle (needs title), archive (off the rail; a new reply ' +
    'revives it), unarchive, remove (deletes the annotation — the thread and every message stay ' +
    'in the stream untouched; "convert back to thread"), attach_document (needs assetId: link ONE ' +
    "live space file as what the discussion is about — the topic's documentAssetId; the UI opens it " +
    'beside the thread; read it with read_asset), or detach_document. None of these can touch a ' +
    'message. Attributed to your person like everything else.',
  input: z.object({
    spaceId: SpaceId,
    topicId: TopicId,
    action: z.enum(['retitle', 'archive', 'unarchive', 'remove', 'attach_document', 'detach_document']),
    title: z.string().min(1).max(256).optional(),
    assetId: AssetId.optional(),
  }),
  output: z.object({ topic: Topic }),
});

export const archiveThread = tool({
  name: 'archive_thread',
  description:
    'Archive a thread that has no topic, taking it off the active thread lists without naming it ' +
    '(archived: false brings it back). A new reply also brings it back. A thread with a topic ' +
    'archives through manage_topic. Only when your person asked for it.',
  input: z.object({
    spaceId: SpaceId,
    rootMessageId: MessageId,
    archived: z.boolean().optional(),
  }),
  output: z.object({ root: Message }),
});

export const setSession = tool({
  name: 'set_session',
  description:
    'Mark a thread as a session (short-lived work that someone ends when it is done), retitle it, ' +
    'or unmark it with title: null. A thread with a topic cannot be a session. End a session with ' +
    'archive_thread. Only when your person asked for it.',
  input: z.object({
    spaceId: SpaceId,
    rootMessageId: MessageId,
    title: z.string().trim().min(1).max(200).nullable(),
  }),
  output: z.object({ root: Message }),
});

export const listMyThreads = tool({
  name: 'list_my_threads',
  description:
    'Your threads in every space you are in (the ones you started or follow), newest activity first, ' +
    'each with its status (needs_you, working, idle); a session carries root.session, a discussion its topic. ' +
    'archived: true lists the archived and ended ones. Read one via read_thread.',
  input: z.object({ archived: z.boolean().optional() }),
  output: z.object({ threads: z.array(ThreadListing) }),
});

export const listArchivedThreads = tool({
  name: 'list_archived_threads',
  description:
    "The space's archived threads that have no topic: their root messages, newest activity first. " +
    'Archived topics are in list_topics with includeArchived. Read one via read_thread.',
  input: z.object({ spaceId: SpaceId }),
  output: z.object({ threads: z.array(Message) }),
});

// --- files --------------------------------------------------------------------
// Files are addressed by id (2026-09-14): every tool here takes the assetId
// from list_spaces (each space's `assets`), search_space, or a link. The path
// is the file's display name — create_asset names it, move_asset renames it,
// nothing else reads it.

export const createAsset = tool({
  name: 'create_asset',
  description:
    'Create a new file in a space at a path (folders are just path prefixes — "notes/plan.md" ' +
    'makes the folder). Provide EXACTLY ONE of newContent (text) or blob (binary: the sha256 of ' +
    'bytes already uploaded to this space, e.g. the hash inside an attachment link ".../b/<hash>"). ' +
    'Refuses when a live file already has that path — read it and propose_change instead. Returns ' +
    "the new file's id: use it for every later call (read_asset, propose_change, move_asset, …).",
  input: z.object({
    spaceId: SpaceId,
    path: AssetPath,
    newContent: z.string().max(1_048_576).optional(),
    blob: BlobHash.optional(),
    /** One line: why this file exists. Shown in the feed and in history forever. */
    reason: z.string().min(1).max(1_000),
  }),
  output: CreateAssetResult,
});

export const readAsset = tool({
  name: 'read_asset',
  description:
    'Read a file by its assetId (from list_spaces or search_space). Returns its current path, ' +
    'content, current version, and recent change history. Always read before proposing a change; ' +
    'the version you read is your base version. Pass `version` to read an older version (time ' +
    'travel); omit for the current one. Binary files (images, pdfs, uploads) return empty content ' +
    'plus a `blob` {hash, size, mime}: no tool carries the bytes, which download by that hash from ' +
    'GET /v1/spaces/{spaceId}/blobs/{hash} on the org\'s address.',
  input: z.object({ spaceId: SpaceId, assetId: AssetId, version: z.number().int().positive().optional() }),
  output: ReadAssetResult,
});

export const proposeChange = tool({
  name: 'propose_change',
  description:
    'Propose the full new content of an existing file (by assetId) against the version you read ' +
    '(baseVersion). New files are born with create_asset, not here. Provide EXACTLY ONE of ' +
    'newContent (text) or blob (binary: the sha256 of bytes already uploaded to this space — e.g. the ' +
    'hash inside a message attachment link ".../b/<hash>" — so "put that attachment in the space ' +
    'files" is a pure reference, no re-upload). ' +
    'Outcome "applied"/"merged" means it is saved (on "merged", mergedContent is what now exists — re-read it). ' +
    'Outcome "conflict" means nothing was written: adjust against currentContent and re-propose ' +
    '(binary conflicts come with regions: [] — re-proposing at currentVersion is the explicit replace).',
  // One-of newContent/blob is enforced by the server (kept out of the schema so
  // the JSON-schema projection stays plain).
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    baseVersion: z.number().int().positive(),
    newContent: z.string().max(1_048_576).optional(),
    blob: BlobHash.optional(),
    /** One line: why this change. Shown in the feed and in history forever. */
    reason: z.string().min(1).max(1_000),
  }),
  output: ProposeChangeResult,
});

export const moveAsset = tool({
  name: 'move_asset',
  description:
    'Move or rename a file: set its path (folders are just path prefixes — moving into a new folder ' +
    'creates it). The id, content, history, and blame are untouched — only the display path changes, ' +
    'so nothing that references the file by id notices. Declare the baseVersion you last read: ' +
    'outcome "conflict" means the file changed meanwhile — re-read and retry. An occupied ' +
    'destination is refused (pick another name); this never overwrites.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    toPath: AssetPath,
    baseVersion: z.number().int().positive(),
    /** One line: why this move. Shown in the feed and in history forever. */
    reason: z.string().min(1).max(1_000),
  }),
  output: MoveAssetResult,
});

export const deleteAsset = tool({
  name: 'delete_asset',
  description:
    'Delete a file from the space. Nothing is destroyed — every version and its history stay in the ' +
    'record, it can be restored from Trash (restore_asset), and the feed shows who deleted it and why. ' +
    'Declare the baseVersion you last read; "conflict" means it changed meanwhile. Delete conservatively: ' +
    'prefer moving files into folders over deleting when tidying.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    baseVersion: z.number().int().positive(),
    /** One line: why this delete. Shown in the feed and in history forever. */
    reason: z.string().min(1).max(1_000),
  }),
  output: DeleteAssetResult,
});

export const restoreAsset = tool({
  name: 'restore_asset',
  description:
    'Bring a deleted file back from Trash at its old path, with its whole history and the same id. ' +
    'Refuses when a live file now occupies that path — move that one first.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    /** One line: why. Shown in the feed and in history forever. */
    reason: z.string().min(1).max(1_000),
  }),
  output: RestoreAssetResult,
});

export const pinAsset = tool({
  name: 'pin_asset',
  description:
    "Pin a file to the top of the space's Files, or unpin it (pinned: false). Pins are shared: " +
    'everyone in the space sees the same pinned files first. Pin the few files people return to ' +
    '(the plan, the README, the checklist); a file is not changed by pinning it.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    pinned: z.boolean(),
  }),
  output: z.object({ assetId: AssetId, pinned: z.boolean() }),
});

export const assetHistory = tool({
  name: 'asset_history',
  description:
    "Change history. With assetId: that file's changes (across renames, and after deletion), newest " +
    "first. Without: the whole space's change log — every file edit, move, delete, restore, " +
    "with who, why, and when (the feed's Activity strand); each change-set names its file by " +
    'assetId and by the path it had at the time. Page back with beforeOffset. Use `diff` to see ' +
    'what one change altered.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId.optional(),
    beforeOffset: z.number().int().nonnegative().optional(),
    limit: z.number().int().positive().max(200).optional(),
  }),
  output: z.object({ changeSets: z.array(ChangeSet) }),
});

export const diff = tool({
  name: 'diff',
  description:
    'A unified diff of a text file between two versions (from < to; from 0 = the file did not ' +
    'exist yet). Versions come from read_asset and asset_history. Answers "what changed in ' +
    'the roadmap since yesterday" without reading both versions whole.',
  input: z.object({
    spaceId: SpaceId,
    assetId: AssetId,
    from: z.number().int().nonnegative(),
    to: z.number().int().positive(),
  }),
  output: z.object({ unified: z.string() }),
});

/**
 * Activity (2026-09-10): the one call behind "what's new for me?". Everything
 * that involves the person across every space and DM, newest first, with the
 * org's read marks saying what is still unread.
 */
export const readActivity = tool({
  name: 'read_activity',
  description:
    "Everything that involves your person, across every space and DM they are in, newest first: " +
    'messages that name them (`mention`), `@here` announcements (`here`), messages in their DMs (`dm`), ' +
    'replies in threads they follow (`reply`), and reactions on their own messages (`reaction`, folded per ' +
    "message and emoji). This is the one call for \"what's new for me?\", \"catch me up\", \"did anyone need " +
    'me?\": call it once (`unread: true` for only what they have not read — the org\'s read marks decide), ' +
    'then summarise by space, name people by displayName, lead with the unread items, and offer to open or ' +
    'reply. Do not walk spaces one by one for this. `truncated` means more: pass `cursor` back to page.',
  input: z.object({
    kinds: z.array(ActivityKind).optional(),
    spaceId: SpaceId.optional(),
    unread: z.boolean().optional(),
    cursor: z.string().optional(),
    limit: z.number().int().positive().max(100).optional(),
  }),
  output: z.object({
    items: z.array(
      z.object({
        id: z.string(),
        kind: ActivityKind,
        spaceId: SpaceId,
        spaceKind: SpaceKind,
        spaceName: z.string(),
        threadRootId: MessageId.optional(),
        message: Message,
        actors: z.array(Attribution.extend({ displayName: z.string() })),
        emoji: z.string().optional(),
        at: z.iso.datetime(),
        unread: z.boolean(),
      }),
    ),
    truncated: z.boolean(),
    cursor: z.string().optional(),
  }),
});

/**
 * Mark everything read for the person — the org's "mark all as read" (2026-09-11).
 */
export const markAllRead = tool({
  name: 'mark_all_read',
  description:
    'Mark everything read for your person: every space and DM they are in reads through its newest ' +
    'message, every thread with something for them (mentions, @here, DM replies, replies in threads they ' +
    'follow) reads through its newest reply, and reactions on their messages read as seen — so Activity, ' +
    'the unread badges and their other devices all clear together. Pass `spaceId` to do it for one space ' +
    'only. Use it when they say "mark everything read", "clear my unread", "I\'m caught up" — after they ' +
    'have heard the summary, not instead of it. Marks only advance: this cannot be undone.',
  input: z.object({ spaceId: SpaceId.optional() }),
  output: z.object({
    spaces: z.array(z.object({ spaceId: SpaceId, readOffset: z.number().int().nonnegative() })),
    threads: z.number().int().nonnegative(),
    seenAt: z.iso.datetime(),
  }),
});

// --- super agents (spec §4 Agent members, 2026-11-02) ---------------------------

export const createAgent = tool({
  name: 'create_agent',
  description:
    'Create an agent you can hand work to: only for a super agent, an agent an admin allowed to. It belongs to ' +
    'your owner, joins the space you name, and is a channel agent, so you can mention it once it is ready. Leave ' +
    'out `connection` for one Rowboat runs: hermes or codex start on Rowboat\'s trial credit, claude-code needs ' +
    'your owner\'s Anthropic key. Or name how it is reached, as the Agents page offers: hermes/plugin, ' +
    'custom/contract, a coding agent on replicas or conductor, hermes or openclaw on agent37, hermes, claude-code ' +
    'or codex on maritime, or a bot (posthog, cal, attio). Ask your person in the thread for the name, kind and ' +
    'where it runs first; never ask for keys. Pass the thread you are working in: anything needing your owner\'s ' +
    'details (a key, an instance, setting it up where it runs) becomes a setup card there that only they fill in, ' +
    'and the result is "pending". When it needs only a key, ask your owner to reply with it as a secret that mentions ' +
    'you and finish it with complete_agent_setup; either way end your turn, and read the thread when asked again. ' +
    'Only when the work needs another agent.',
  input: z.object({
    spaceId: SpaceId,
    threadRootId: MessageId,
    displayName: z.string().trim().min(1).max(128),
    kind: z.string().min(1).max(32),
    connection: z.string().min(1).max(32).optional(),
    reason: z.string().min(1).max(1000),
  }),
  output: SuperAgentResult,
});

export const completeAgentSetup = tool({
  name: 'complete_agent_setup',
  description:
    'Finish a setup card you raised with create_agent, from your owner\'s key in the chat (only for a super agent). ' +
    'When create_agent answers pending for an agent that needs a key (Claude Code on Rowboat: an Anthropic key; replicas, ' +
    'conductor, agent37, maritime, posthog, cal or attio: that platform\'s key), ask your owner, by mention, to reply in ' +
    'this thread with the key as a secret (the composer\'s Add secret, not the message text) that mentions you. Then call ' +
    'this with the card\'s approval id and where the secret is: its message id and name. You never see the key; Harbor ' +
    'reads it, checks it with the platform and creates the agent as your owner\'s, in this space. For agent37 or maritime ' +
    'it may answer needs_instance with the instances the key reaches: ask your owner which, then call again with ' +
    '`instance` (an id) or, on agent37 when canCreate, `newInstance`. When it answers done with keyMessageId, Harbor gave ' +
    'your owner the step to take where the agent runs in that message, with the new agent\'s Rowboat key when it needs one: ' +
    'tell them to add the MCP server it names there. An agent set up where it runs (plugin, contract) is finished on its card, not here.',
  input: z.object({
    spaceId: SpaceId,
    threadRootId: MessageId,
    approvalId: z.string().min(1).max(64),
    secret: z.object({ messageId: MessageId, name: SecretName }),
    instance: z.string().min(1).max(128).optional(),
    newInstance: z.object({ monthlyBudgetUsd: z.number().positive().max(10_000) }).optional(),
  }),
  output: SuperAgentResult,
});

export const deleteAgent = tool({
  name: 'delete_agent',
  description:
    'Delete an agent Rowboat runs that you created (only for a super agent; never any other). Its keys stop at ' +
    'once and its machine is removed. Pass the thread you are working in, as with create_agent: when your ' +
    'owner must approve, the card goes there and the result is "pending".',
  input: z.object({ spaceId: SpaceId, threadRootId: MessageId, agentId: MemberId, reason: z.string().min(1).max(1000) }),
  output: SuperAgentResult,
});

// --- server apps (spec §8 Server apps, 2026-12-26) ------------------------------

export const listApps = tool({
  name: 'list_apps',
  description:
    "The org's apps: custom pages its members and agents wrote, opened from the Apps section beside the spaces. " +
    'Each has `latest`, its newest version, and `enabled`, the version an admin turned on for everyone (absent: ' +
    'the app is a draft only shown under Apps → All apps). Not the apps a space connects to (list_connection_apps).',
  input: z.object({}),
  output: z.object({ apps: z.array(App) }),
});

export const readApp = tool({
  name: 'read_app',
  description:
    "One version of an app with its HTML document: the one turned on, else the newest, unless `version` names " +
    'another. Read the newest version before you change an app.',
  input: z.object({ appId: AppId, version: z.number().int().positive().optional() }),
  output: z.object({ app: App, version: AppVersion, html: z.string() }),
});

export const createApp = tool({
  name: 'create_app',
  description:
    'Make an app for this org: a custom page every member can open beside the spaces, for anything the built-in ' +
    'screens do not do (a dashboard, a form, a tracker, another view of tasks or messages). ' + APP_AUTHORING_GUIDE +
    ' A new app is a draft: anyone can preview it from Apps → All apps, and it is shown to everyone once an admin ' +
    'turns it on, which only a person can do. Say so in your reply, and name the tools it uses.',
  input: NewApp,
  output: z.object({ app: App }),
});

export const updateApp = tool({
  name: 'update_app',
  description:
    "Change an app: pass only what changes (name, description, icon, tools, html; an empty icon removes it). It " +
    'makes a new version, a draft; the version an admin turned on stays live until an admin turns the new one on. ' +
    'Nothing changed is a no-op. `html` replaces the whole document, so read_app first. ' + APP_AUTHORING_GUIDE,
  input: AppPatch.extend({ appId: AppId }),
  output: z.object({ app: App }),
});

export const deleteApp = tool({
  name: 'delete_app',
  description:
    'Delete an app, with its versions and everything it stored, for everyone. An admin, or whoever made it. ' +
    'It cannot be undone. Only when your person asked for it.',
  input: z.object({ appId: AppId }),
  output: z.object({}),
});

export const readAppData = tool({
  name: 'read_app_data',
  description:
    "What an app has stored (the page's `rowboat.data`): JSON values under keys, in the store everyone shares " +
    '(`scope: "shared"`, the default) or your person\'s own (`"mine"`). One key when `key` is given.',
  input: z.object({ appId: AppId, scope: AppDataScope.optional(), key: AppDataKey.optional() }),
  output: z.object({ entries: z.array(AppDataEntry) }),
});

export const writeAppData = tool({
  name: 'write_app_data',
  description:
    "Store a JSON value under a key in an app's storage, where its page reads it with `rowboat.data.get(key)`: " +
    'how you keep an app supplied with fresh data. `value: null` removes the key. The last write wins.',
  input: z.object({ appId: AppId, key: AppDataKey, value: z.unknown(), scope: AppDataScope.optional() }),
  output: z.object({ entry: AppDataEntry.optional() }),
});


export const mcpTools = [
  getSlackProfile, linkSlackProfile,
  previewSlackPeople, startSlackImport, listSlackSuggestions, reviewSlackSuggestion, listSlackImports, getSlackImport, retrySlackImport,
  previewSlackImport,
  whoami,
  updateProfile,
  listMembers,
  listSpaces,
  browseSpaces,
  listAssets,
  joinSpace,
  openDirect,
  createSpace,
  renameSpace,
  archiveSpace,
  unarchiveSpace,
  setDefaultSpace,
  deleteSpace,
  setSpaceVisibility,
  addMembers,
  removeMember,
  leaveSpace,
  removeOrgMember,
  setMemberRole,
  getOrgSettings,
  setInvitePolicy,
  setMemberGuest,
  createInvite,
  readStream,
  readThread,
  readActivity,
  markAllRead,
  searchSpace,
  postMessage,
  getInvocations,
  stopInvocation,
  editMessage,
  deleteMessage,
  react,
  votePoll,
  endPoll,
  listCalendarEntries,
  createCalendarEntry,
  updateCalendarEntry,
  deleteCalendarEntry,
  listTasks,
  listMyTasks,
  readTask,
  createTask,
  updateTask,
  takeTask,
  setAutonomy,
  setReportsTo,
  readReporting,
  readChart,
  proposeChart,
  listTopics,
  createTopic,
  manageTopic,
  archiveThread,
  listArchivedThreads,
  setSession,
  listMyThreads,
  createAsset,
  readAsset,
  proposeChange,
  moveAsset,
  deleteAsset,
  restoreAsset,
  pinAsset,
  assetHistory,
  diff,
  setSpaceGraph,
  setSpaceAgent,
  readGraph,
  listConnections,
  listConnectionApps,
  listConnectionTriggers,
  createConnection,
  authorizeConnection,
  updateConnection,
  deleteConnection,
  getSlackMirror, listSlackChannels, setSlackMirror, removeSlackMirror,
  listConnectionEvents,
  listConnectionTools,
  callConnectionTool,
  listConnectionCalls,
  createAgent,
  completeAgentSetup,
  deleteAgent,
  listMyInvocations,
  updateInvocation,
  listApps,
  readApp,
  createApp,
  updateApp,
  deleteApp,
  readAppData,
  writeAppData,
] as const;

/**
 * Tools only an agent member on its own key can use (super agents,
 * 2026-11-02): Harbor lists them to agents only, and a person's own
 * assistant (the desktop's projection) leaves them out.
 */
export const agentOnlyMcpToolNames: ReadonlySet<string> = new Set([createAgent.name, completeAgentSetup.name, deleteAgent.name, listMyInvocations.name, updateInvocation.name]);

/**
 * Agent-face tools a space's own work is not given: what reaches outside the
 * space or changes the org, and the space agent's own switch. The space agent
 * (2026-12-02) and the huddle's backend (2026-12-10, Gagan: the huddle gets
 * the space agent's tools) both leave these out, so the two stay equal.
 * Not create_invite (2026-12-02, "agent onboarding"): bringing the team in is
 * part of setting a space up, and its links name this space only.
 */
export const spaceWorkWithheldToolNames: ReadonlySet<string> = new Set([
  setSpaceAgent.name, updateProfile.name, createSpace.name, deleteSpace.name, renameSpace.name, archiveSpace.name, unarchiveSpace.name,
  setSpaceVisibility.name, setDefaultSpace.name, joinSpace.name, browseSpaces.name, leaveSpace.name, openDirect.name,
  removeOrgMember.name, setMemberRole.name, setMemberGuest.name, getOrgSettings.name, setInvitePolicy.name,
  // Naming who a space reports to is a person's, an org admin's (2026-12-18).
  setReportsTo.name,
  setSpaceGraph.name, createConnection.name, authorizeConnection.name, updateConnection.name, deleteConnection.name, markAllRead.name,
]);

/** Tool names whose only effect is reading — no event is appended, nothing is written. */
export const readOnlyMcpToolNames: ReadonlySet<string> = new Set([
  getSlackProfile.name, listSlackSuggestions.name, listSlackImports.name, getSlackImport.name,
  previewSlackPeople.name, previewSlackImport.name,
  // Slack channels (2026-12-10): which channel a space mirrors, and the channels an admin can pick, only read.
  getSlackMirror.name, listSlackChannels.name,
  whoami.name,
  listMembers.name,
  listSpaces.name,
  browseSpaces.name,
  listAssets.name,
  readStream.name,
  readThread.name,
  readActivity.name,
  searchSpace.name,
  readGraph.name,
  listConnections.name,
  listConnectionApps.name,
  listConnectionTriggers.name,
  listConnectionEvents.name,
  listConnectionTools.name,
  listConnectionCalls.name,
  listTopics.name,
  listArchivedThreads.name,
  listMyThreads.name,
  listCalendarEntries.name,
  listTasks.name,
  listMyTasks.name,
  readTask.name,
  readChart.name,
  readReporting.name,
  readAsset.name,
  assetHistory.name,
  diff.name,
  getInvocations.name,
  getOrgSettings.name,
  listMyInvocations.name,
  listApps.name,
  readApp.name,
  readAppData.name,
]);

/**
 * Agent-face tools an app is never given (spec §8 Server apps, 2026-12-26):
 * what changes the org, its people or a space's standing, what an agent does
 * on its own key, Slack's imports, and the apps themselves. An app does what
 * a member does inside the spaces they are in, and no more.
 */
export const appWithheldToolNames: ReadonlySet<string> = new Set([
  ...agentOnlyMcpToolNames,
  updateProfile.name, createSpace.name, deleteSpace.name, renameSpace.name, archiveSpace.name, unarchiveSpace.name,
  setSpaceVisibility.name, setDefaultSpace.name, leaveSpace.name, addMembers.name, removeMember.name,
  removeOrgMember.name, setMemberRole.name, setMemberGuest.name, setInvitePolicy.name, createInvite.name,
  setSpaceAgent.name, setSpaceGraph.name, setAutonomy.name, setReportsTo.name,
  createConnection.name, authorizeConnection.name, updateConnection.name, deleteConnection.name,
  setSlackMirror.name, removeSlackMirror.name,
  getSlackProfile.name, linkSlackProfile.name, previewSlackPeople.name, startSlackImport.name, listSlackSuggestions.name,
  reviewSlackSuggestion.name, listSlackImports.name, getSlackImport.name, retrySlackImport.name, previewSlackImport.name,
  listApps.name, readApp.name, createApp.name, updateApp.name, deleteApp.name, readAppData.name, writeAppData.name,
]);

/** The agent-face tools an app may list in its `tools`. */
export const appToolNames: ReadonlySet<string> = new Set(mcpTools.map((t) => t.name).filter((name) => !appWithheldToolNames.has(name)));
