import type { ActivityKind, App, AppDataEntry, AppVersion, Attribution, LinkPreview, SessionKind, SessionMark } from '@rowboat/spaces-protocol';
import type { ActivityQuery, ActivityRow, StoredSlackIdentity, StoredSlackInbound, StoredSlackInstall, StoredSlackMessage, StoredSlackMirror, StoredSlackOutbound } from './store.js';
import type { GraphTopicCategory } from '@rowboat/spaces-protocol';
import type { BrowserLoginCard, ConnectionAgentAccess, ConnectionCallStatus, ConnectionEventOutcome, ConnectionStatus } from '@rowboat/spaces-protocol';
import type { ThreadJudgment } from './graph/questions.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type {
  AgentKey,
  SuperAgent,
  BlobInfo,
  ConnectorCapabilities,
  Approval,
  CalendarEntry,
  ChartProposal,
  Task,
  TaskStatus,
  ApprovalState,
  Invocation,
  SpaceTeam,
  InvocationOptionValues,
  InvocationState,
  ChangeSet,
  InvitePolicy,
  Member,
  MemberRole,
  OrgSettings,
  Membership,
  MentionStamps,
  Message,
  MessageSecrets,
  Poll,
  Space,
  Topic,
} from '@rowboat/spaces-protocol';
import { migrate } from './migrations.js';
import { sortActivity } from './activity-sort.js';
import { extractSearchText, HAS_PATTERNS, searchTextFor, snippetAround, toPathPatterns, toTsQueryParams, tsquerySql, type SearchQuery } from './search.js';
import type { SqlDb, SqlExecutor } from './sql.js';
import {
  type MessageWindow, type PushLevel,
  directKeyFor,
  type AssetRecord,
  type AssetSearchRow,
  type AssetVersionData,
  type MessageSearchRow,
  type SearchScope,
  type ThreadSearchRow,
  type Store,
  type StoredAgentCredential,
  type StoredOrgModelKey,
  StoredAgentHosting,
  type StoredAgentHook,
  type StoredAgentSignal,
  type StoredAgentKey,
  type StoredEvent,
  type StoredInvite,
  type StoredPollVote,
  type StoredReaction,
  type StoredSpaceBlob,
  type StoredPosition,
  type StoredTeam,
  type StoredOrgImage,
  type StoredAppVersion,
  type ThreadReadMark,
  type UnreadThreadRow,
  type UnreadSpaceRow,
  type StoredGraphThread,
  type StoredConnection,
  type StoredWakeUpRun,
  type WakeUpRunStatus,
  type WakeUpState,
  type StoredConnectionCall,
  type StoredConnectionEvent,
  type StoredConnectionTrigger,
  type StoredGraphTopic,
} from './store.js';

// The real Harbor's storage: mergeable text lives inline in Postgres (≤1MB,
// riding the log rows); binary versions carry {hash, size, mime} pointing into
// the content-addressed BlobStore (spec §6). Current state, history, feed, and
// the event stream are projections of the append-only log.
//
// Atomicity: withSpaceLock = one transaction holding a per-space advisory
// lock; every store call inside the callback runs on that transaction via
// AsyncLocalStorage. Timestamps stay ISO-8601 text end to end — what the
// contract carries is exactly what's stored. "offset" is reserved in SQL, so
// columns are stream_offset.
//
// Schema lives in migrations.ts (versioned, append-only); init() applies it.

interface MemberRow {
  availability: Member['availability'];
  id: string;
  display_name: string;
  title: string | null;
  avatar_url: string | null;
  role: Member['role'];
  kind: Member['kind'];
  owner_id: string | null;
  agent_kind: string | null;
  agent_connection: string | null;
  agent_instance: string | null;
  personal: boolean;
  guest: boolean;
  super_agent: SuperAgent | null;
  instructions: string | null;
  deactivated_at: string | null;
  removed_at: string | null;
}

interface AgentKeyRow {
  id: string;
  agent_id: string;
  hash: string;
  created_by: string;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function rowToAgentKey(r: AgentKeyRow): StoredAgentKey {
  return {
    id: r.id,
    agentId: r.agent_id,
    hash: r.hash,
    createdBy: r.created_by,
    createdAt: r.created_at,
    ...(r.last_used_at !== null ? { lastUsedAt: r.last_used_at } : {}),
    ...(r.revoked_at !== null ? { revokedAt: r.revoked_at } : {}),
  };
}

interface AgentCredentialRow {
  agent_id: string;
  sealed: string;
  sealed_scope: string;
  hint: string;
  set_by: string;
  set_at: string;
  rejected_at: string | null;
  rejected_reason: string | null;
}

function rowToAgentCredential(r: AgentCredentialRow): StoredAgentCredential {
  return {
    agentId: r.agent_id,
    sealed: r.sealed, sealedScope: r.sealed_scope,
    hint: r.hint,
    setBy: r.set_by,
    setAt: r.set_at,
    ...(r.rejected_at !== null ? { rejectedAt: r.rejected_at } : {}),
    ...(r.rejected_reason !== null ? { rejectedReason: r.rejected_reason } : {}),
  };
}

interface AgentHostingRow {
  id: string;
  agent_id: string | null;
  provider: string;
  status: string;
  external_id: string | null;
  external_user_id: string;
  kind: string;
  display_name: string;
  error: string | null;
  funding: string;
  trial_ends_at: string | null;
  trial_closed_at: string | null;
  trial_closed_reason: string | null;
  llm_provider: string | null;
  llm_key_hint: string | null;
  llm_model: string | null;
  llm_set_by: string | null;
  llm_set_at: string | null;
  created_by: string;
  requested_by: string | null;
  billing_customer: string | null;
  created_at: string;
  updated_at: string;
}

function rowToAgentHosting(r: AgentHostingRow): StoredAgentHosting {
  const trial: StoredAgentHosting['trial'] = r.trial_ends_at !== null
    ? {
        endsAt: r.trial_ends_at,
        ...(r.trial_closed_at !== null ? { closedAt: r.trial_closed_at } : {}),
        ...(r.trial_closed_reason !== null ? { closedReason: r.trial_closed_reason as NonNullable<StoredAgentHosting['trial']>['closedReason'] } : {}),
      }
    : undefined;
  const llm: StoredAgentHosting['llm'] = r.llm_provider !== null && r.llm_set_by !== null && r.llm_set_at !== null
    ? {
        provider: r.llm_provider as NonNullable<StoredAgentHosting['llm']>['provider'],
        keyHint: r.llm_key_hint ?? '',
        ...(r.llm_model !== null ? { model: r.llm_model } : {}),
        setBy: r.llm_set_by,
        setAt: r.llm_set_at,
      }
    : undefined;
  return {
    id: r.id,
    ...(r.agent_id !== null ? { agentId: r.agent_id } : {}),
    provider: r.provider as StoredAgentHosting['provider'],
    status: r.status as StoredAgentHosting['status'],
    ...(r.external_id !== null ? { externalId: r.external_id } : {}),
    externalUserId: r.external_user_id,
    kind: r.kind,
    displayName: r.display_name,
    ...(r.error !== null ? { error: r.error } : {}),
    funding: r.funding as StoredAgentHosting['funding'],
    ...(trial ? { trial } : {}),
    ...(llm ? { llm } : {}),
    createdBy: r.created_by,
    ...(r.requested_by !== null ? { requestedBy: r.requested_by } : {}),
    ...(r.billing_customer !== null ? { billingCustomer: r.billing_customer } : {}),
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

const HOSTING_COLUMNS =
  'id, agent_id, provider, status, external_id, external_user_id, kind, display_name, error, funding, trial_ends_at, trial_closed_at, trial_closed_reason, llm_provider, llm_key_hint, llm_model, llm_set_by, llm_set_at, created_by, requested_by, billing_customer, created_at, updated_at';

function rowToMember(r: MemberRow): Member {
  return {
    id: r.id,
    ...(r.availability && Object.keys(r.availability).length ? { availability: r.availability } : {}),
    displayName: r.display_name,
    ...(r.title !== null ? { title: r.title } : {}),
    ...(r.avatar_url !== null ? { avatarUrl: r.avatar_url } : {}),
    role: r.role,
    kind: r.kind,
    ...(r.owner_id !== null ? { ownerId: r.owner_id } : {}),
    ...(r.agent_kind !== null ? { agentKind: r.agent_kind } : {}),
    ...(r.agent_connection !== null ? { agentConnection: r.agent_connection } : {}),
    ...(r.agent_instance !== null ? { agentInstance: r.agent_instance } : {}),
    ...(r.personal ? { personal: true } : {}),
    ...(r.guest ? { guest: true } : {}),
    ...(r.super_agent ? { superAgent: r.super_agent } : {}),
    ...(r.instructions !== null ? { instructions: r.instructions } : {}),
    ...(r.deactivated_at !== null ? { deactivatedAt: r.deactivated_at } : {}),
    ...(r.removed_at !== null ? { removedAt: r.removed_at } : {}),
  };
}

interface SpaceRow {
  id: string;
  name: string;
  created_at: string;
  kind: Space['kind'];
  visibility: Space['visibility'];
  direct_key: string | null;
  archived: boolean;
  graph: boolean;
  is_default: boolean;
  autonomous: boolean;
  dri: string | null;
  agent_id: string | null;
  reports_to: string | null;
  reports_to_agent: string | null;
  agent_home_only: boolean;
  agent_proactive: boolean;
}

interface MembershipRow {
  space_id: string;
  member_id: string;
  joined_at: string;
  visiting_from: string | null;
}

function rowToMembership(r: MembershipRow): Membership {
  return { spaceId: r.space_id, memberId: r.member_id, joinedAt: r.joined_at, ...(r.visiting_from !== null ? { visitingFrom: r.visiting_from } : {}) };
}

function rowToSpace(r: SpaceRow): Space {
  return {
    id: r.id,
    name: r.name,
    createdAt: r.created_at,
    kind: r.kind,
    visibility: r.visibility,
    archived: r.archived,
    graph: r.graph,
    isDefault: r.is_default,
    autonomous: r.autonomous,
    ...(r.dri !== null ? { dri: r.dri } : {}),
    ...(r.agent_id !== null ? { agentId: r.agent_id } : {}),
    ...(r.agent_home_only ? { agentHomeOnly: true } : {}),
    ...(r.agent_proactive ? { agentProactive: true } : {}),
    ...(r.reports_to !== null ? { reportsTo: { spaceId: r.reports_to, ...(r.reports_to_agent !== null ? { agent: r.reports_to_agent } : {}) } } : {}),
    ...(r.kind === 'direct' && r.direct_key !== null ? { participants: JSON.parse(r.direct_key) as string[] } : {}),
  };
}

interface ChangeSetRow {
  id: string;
  space_id: string;
  asset_id: string;
  asset_path: string;
  base_version: number;
  result_version: number;
  attribution: ChangeSet['attribution'];
  reason: string | null;
  thread_root_id: string | null;
  blob: BlobInfo | null;
  op: ChangeSet['op'] | null;
  moved_from: string | null;
  committed_at: string;
  stream_offset: number;
}

function rowToChangeSet(r: ChangeSetRow): ChangeSet {
  return {
    id: r.id,
    spaceId: r.space_id,
    assetId: r.asset_id,
    assetPath: r.asset_path,
    baseVersion: r.base_version,
    resultVersion: r.result_version,
    attribution: r.attribution,
    ...(r.reason !== null ? { reason: r.reason } : {}),
    ...(r.thread_root_id !== null ? { threadRootId: r.thread_root_id } : {}),
    ...(r.blob !== null && r.blob !== undefined ? { blob: r.blob } : {}),
    ...(r.op !== null && r.op !== undefined ? { op: r.op } : {}),
    ...(r.moved_from !== null && r.moved_from !== undefined ? { movedFrom: r.moved_from } : {}),
    committedAt: r.committed_at,
    offset: r.stream_offset,
  };
}

interface TopicRow {
  id: string;
  space_id: string;
  root_message_id: string;
  title: string;
  created_by: Topic['createdBy'];
  created_at: string;
  archived: boolean;
  /** The linked file's id (migration 019), null when nothing is attached. */
  document_asset_id: string | null;
}

const TOPIC_SELECT = `select t.* from topics t`;

function rowToTopic(r: TopicRow): Topic {
  return {
    id: r.id,
    spaceId: r.space_id,
    rootMessageId: r.root_message_id,
    title: r.title,
    createdBy: r.created_by,
    createdAt: r.created_at,
    archived: r.archived,
    ...(r.document_asset_id !== null && r.document_asset_id !== undefined ? { documentAssetId: r.document_asset_id } : {}),
  };
}

interface MessageRow {
  id: string;
  space_id: string;
  thread_root: string | null;
  author: Message['author'];
  body: string;
  posted_at: string;
  reply_count: number;
  last_reply_at: string | null;
  last_reply_offset: number | null;
  reply_authors?: string[] | null;
  anchor_change_set_id: string | null;
  deleted_at: string | null;
  edited_at: string | null;
  poll: Poll | null;
  approval?: Approval | null;
  calendar_entry?: CalendarEntry | null;
  task?: Task | null;
  chart_proposal?: ChartProposal | null;
  browser_login?: BrowserLoginCard | null;
  stream_offset: number;
  mentions: string[] | null;
  mentions_here: boolean | null;
  mentions_rowboat: boolean | null;
  summary?: string | null;
  people_only?: boolean | null;
  archived?: boolean | null;
  session_title?: string | null;
  session_kind?: SessionKind | null;
  secrets?: MessageSecrets | null;
}

/** What search indexes for a message: its summary (2026-10-25) and its body. */
/** The two parameters tsquerySql reads, in its placeholder order. */
function tsqueryArgs(query: SearchQuery): [string[], string[]] {
  const { groups, wholes } = toTsQueryParams(query);
  return [groups, wholes];
}

function withSummary(body: string, summary: string | undefined): string {
  return summary ? `${summary}\n${body}` : body;
}

interface PositionRow { id: string; reports_to: string | null; holder: string | null; data: Omit<StoredPosition, 'id' | 'reportsTo' | 'holder'> }
interface TeamRow { id: string; head_id: string; space_id: string; data: Omit<StoredTeam, 'id' | 'headId' | 'spaceId'> }

function rowToPosition(r: PositionRow): StoredPosition {
  return { ...r.data, id: r.id, ...(r.reports_to !== null ? { reportsTo: r.reports_to } : {}), ...(r.holder !== null ? { holder: r.holder } : {}) };
}

function rowToTeam(r: TeamRow): StoredTeam {
  return { ...r.data, id: r.id, headId: r.head_id, spaceId: r.space_id };
}

function rowToMessage(r: MessageRow): Message {
  return {
    id: r.id,
    spaceId: r.space_id,
    ...(r.thread_root !== null ? { threadRoot: r.thread_root } : {}),
    author: r.author,
    body: r.body,
    ...(r.summary ? { summary: r.summary } : {}),
    postedAt: r.posted_at,
    offset: r.stream_offset,
    replyCount: r.reply_count,
    ...(r.last_reply_at !== null ? { lastReplyAt: r.last_reply_at } : {}),
    ...(r.last_reply_offset !== null && r.last_reply_offset !== undefined ? { lastReplyOffset: r.last_reply_offset } : {}),
    replyAuthors: r.reply_authors ?? [],
    ...(r.anchor_change_set_id !== null ? { anchorChangeSetId: r.anchor_change_set_id } : {}),
    ...(r.deleted_at !== null ? { deletedAt: r.deleted_at } : {}),
    ...(r.edited_at !== null ? { editedAt: r.edited_at } : {}),
    // Live reaction state is folded in by the service on reads; rows carry none.
    reactions: [],
    // The poll definition rides the row; live votes fold in on reads too.
    ...(r.poll !== null && r.poll !== undefined ? { poll: r.poll } : {}),
    // An approval card's approval as raised; the current one folds in on reads (spec §8 part 4).
    ...(r.approval !== null && r.approval !== undefined ? { approval: r.approval } : {}),
    // A calendar entry's card keeps the entry as posted; the current one folds in on reads (2026-11-28).
    ...(r.calendar_entry ? { calendarEntry: r.calendar_entry } : {}),
    // A task's card keeps the task as posted; the current one folds in on reads (2026-12-01).
    ...(r.task ? { task: r.task } : {}),
    // A chart proposal's card keeps the proposal as posted; the current one folds in on reads (2026-12-01).
    ...(r.chart_proposal ? { chartProposal: r.chart_proposal } : {}),
    ...(r.browser_login ? { browserLogin: r.browser_login } : {}),
    ...(r.people_only ? { peopleOnly: true as const } : {}),
    ...(r.secrets ? { secrets: r.secrets } : {}),
    ...(r.archived ? { archived: true as const } : {}),
    ...(r.session_title ? { session: { title: r.session_title, ...(r.session_kind ? { kind: r.session_kind } : {}) } } : {}),
    mentions: r.mentions ?? [],
    mentionsHere: r.mentions_here ?? false,
    mentionsRowboat: r.mentions_rowboat ?? false,
  };
}

interface ReactionRow {
  stream_offset: number | string;
  space_id: string;
  message_id: string;
  emoji: string;
  attribution: StoredReaction['by'];
  at: string;
}

function rowToReaction(r: ReactionRow): StoredReaction {
  return {
    offset: Number(r.stream_offset),
    spaceId: r.space_id,
    messageId: r.message_id,
    emoji: r.emoji,
    by: r.attribution,
    at: r.at,
  };
}

interface PollVoteRow {
  space_id: string;
  message_id: string;
  answer_id: number;
  attribution: StoredPollVote['by'];
  at: string;
}

function rowToPollVote(r: PollVoteRow): StoredPollVote {
  return {
    spaceId: r.space_id,
    messageId: r.message_id,
    answerId: r.answer_id,
    by: r.attribution,
    at: r.at,
  };
}

interface AssetRow {
  id: string;
  path: string;
  version: number;
  updated_at: string;
  state: AssetRecord['state'];
  blob: BlobInfo | null;
  pinned_at: string | null;
  pinned_by: Attribution | null;
}

/** The implicit org of every pre-multi-org deployment (migration 003 default). */
export const DEFAULT_ORG_ID = 'org-default';

interface SlackMessageRow { space_id: string; message_id: string; root_id: string | null; direction: string; team_id: string; domain: string; channel_id: string; ts: string; thread_ts: string | null; permalink: string | null }
function slackMessageOf(r: SlackMessageRow): StoredSlackMessage {
  return {
    spaceId: r.space_id, messageId: r.message_id, ...(r.root_id ? { rootId: r.root_id } : {}), direction: r.direction as StoredSlackMessage['direction'],
    teamId: r.team_id, domain: r.domain, channelId: r.channel_id, ts: r.ts, ...(r.thread_ts ? { threadTs: r.thread_ts } : {}), ...(r.permalink ? { permalink: r.permalink } : {}),
  };
}
interface SlackInstallRow { team_id: string; team_name: string; domain: string; bot_user_id: string; sealed_bot_token: string; status: string; installed_by: string; installed_at: string }
function slackInstallOf(r: SlackInstallRow): StoredSlackInstall {
  return { teamId: r.team_id, teamName: r.team_name, domain: r.domain, botUserId: r.bot_user_id, sealedBotToken: r.sealed_bot_token, status: r.status as StoredSlackInstall['status'], installedBy: r.installed_by, installedAt: r.installed_at };
}
interface SlackIdentityRow { member_id: string; team_id: string; team_name: string; domain: string; user_id: string; name: string; image: string | null; sealed_token: string; status: string; connected_at: string }
function slackIdentityOf(r: SlackIdentityRow): StoredSlackIdentity {
  return {
    memberId: r.member_id, teamId: r.team_id, teamName: r.team_name, domain: r.domain, userId: r.user_id, name: r.name,
    ...(r.image ? { image: r.image } : {}), sealedToken: r.sealed_token, status: r.status as StoredSlackIdentity['status'], connectedAt: r.connected_at,
  };
}
interface SlackMirrorRow { space_id: string; team_id: string; channel_id: string; channel_name: string; shared: boolean; member_id: string; status: string; problem: string | null; created_by: string; created_at: string }
function slackMirrorOf(r: SlackMirrorRow): StoredSlackMirror {
  return {
    spaceId: r.space_id, teamId: r.team_id, channelId: r.channel_id, channelName: r.channel_name, shared: r.shared, memberId: r.member_id,
    status: r.status as StoredSlackMirror['status'], ...(r.problem ? { problem: r.problem } : {}), createdBy: r.created_by, createdAt: r.created_at,
  };
}

interface ConnectionRow {
  id: string;
  space_id: string;
  member_id: string;
  app_slug: string;
  app_name: string;
  app_logo: string | null;
  name: string;
  status: ConnectionStatus;
  problem: string | null;
  account_id: string | null;
  triggers: StoredConnectionTrigger[];
  filter: boolean;
  paused: boolean;
  agent_access: ConnectionAgentAccess;
  ask_before_changes: boolean;
  address: string | null;
  customer: string;
  sealed_key: string | null;
  created_by: string;
  created_at: string;
}

function connectionOf(r: ConnectionRow): StoredConnection {
  return {
    id: r.id,
    spaceId: r.space_id,
    memberId: r.member_id,
    app: { slug: r.app_slug, name: r.app_name, ...(r.app_logo !== null ? { logo: r.app_logo } : {}) },
    name: r.name,
    status: r.status,
    ...(r.problem !== null ? { problem: r.problem } : {}),
    ...(r.account_id !== null ? { accountId: r.account_id } : {}),
    triggers: r.triggers,
    filter: r.filter,
    paused: r.paused,
    agentAccess: r.agent_access,
    askBeforeChanges: r.ask_before_changes,
    ...(r.address !== null && r.address !== undefined ? { address: r.address } : {}),
    customer: r.customer,
    ...(r.sealed_key !== null ? { sealedKey: r.sealed_key } : {}),
    createdBy: r.created_by,
    createdAt: r.created_at,
  };
}

interface ConnectionCallRow {
  id: string;
  connection_id: string;
  space_id: string;
  tool: string;
  tool_name: string | null;
  read_only: boolean;
  called_by: string;
  asked_by: string | null;
  decided_by: string | null;
  approval_id: string | null;
  status: ConnectionCallStatus;
  successful: boolean | null;
  result: unknown;
  at: string;
}

function connectionCallOf(r: ConnectionCallRow): StoredConnectionCall {
  return {
    id: r.id,
    connectionId: r.connection_id,
    spaceId: r.space_id,
    tool: r.tool,
    ...(r.tool_name !== null ? { toolName: r.tool_name } : {}),
    readOnly: r.read_only,
    calledBy: r.called_by,
    ...(r.asked_by !== null ? { askedBy: r.asked_by } : {}),
    ...(r.decided_by !== null ? { decidedBy: r.decided_by } : {}),
    ...(r.approval_id !== null ? { approvalId: r.approval_id } : {}),
    status: r.status,
    ...(r.successful !== null ? { successful: r.successful } : {}),
    ...(r.result !== null && r.result !== undefined ? { result: r.result } : {}),
    at: r.at,
  };
}

interface ConnectionEventRow {
  connection_id: string;
  space_id: string;
  event_id: string;
  trigger_slug: string;
  received_at: string;
  outcome: ConnectionEventOutcome;
  score: number | null;
  title: string | null;
  url: string | null;
  subject: string | null;
  message_id: string | null;
  root_message_id: string | null;
  payload: unknown;
  attempts: number;
}

function connectionEventOf(r: ConnectionEventRow): StoredConnectionEvent {
  return {
    connectionId: r.connection_id,
    spaceId: r.space_id,
    eventId: r.event_id,
    triggerSlug: r.trigger_slug,
    receivedAt: r.received_at,
    outcome: r.outcome,
    ...(r.score !== null ? { score: Number(r.score) } : {}),
    ...(r.title !== null ? { title: r.title } : {}),
    ...(r.url !== null ? { url: r.url } : {}),
    ...(r.subject !== null ? { subject: r.subject } : {}),
    ...(r.message_id !== null ? { messageId: r.message_id } : {}),
    ...(r.root_message_id !== null ? { rootMessageId: r.root_message_id } : {}),
    ...(r.payload !== null && r.payload !== undefined ? { payload: r.payload } : {}),
    attempts: Number(r.attempts),
  };
}

export class PgStore implements Store {
  async recordProfileEmail(memberId: string, email: string | null) {
    if (email === null) {
      await this.sql.query('delete from profile_emails where org_id=$1 and member_id=$2', [this.orgId, memberId]);
      return;
    }
    await this.sql.query(`insert into profile_emails(org_id,member_id,email)
      select org_id,id,$3 from members where org_id=$1 and id=$2 and removed_at is null and deactivated_at is null
      on conflict (org_id,member_id) do update set email=excluded.email
      where profile_emails.email is distinct from excluded.email`, [this.orgId, memberId, email]);
  }
  async getProfileEmail(memberId: string): Promise<string | undefined> {
    return (await this.sql.query<{ email: string | null }>('select email from profile_emails where org_id = $1 and member_id = $2', [this.orgId, memberId]))[0]?.email ?? undefined;
  }
  async reviewEmails(): Promise<{ id: string; email: string }[]> {
    return this.sql.query('select member_id as id, email from profile_emails where org_id=$1 and email is not null', [this.orgId]);
  }
  async saveSlackCandidates(spaceId: string, workspace: string, people: import('./imports/slack.js').SlackEmailCandidate[]) {
    await this.sql.query(`insert into slack_suggestions(org_id,space_id,workspace,user_id,email_hash,name,deactivated)
      select $1,$2,$3,x."userId",x.hash,x.name,x.deactivated from jsonb_to_recordset($4::jsonb)
        as x("userId" text, hash text, name text, deactivated boolean)
      where x.hash is not null or exists (select 1 from slack_suggestions p
        where p.space_id=$2 and p.workspace=$3 and p.user_id=x."userId")
      on conflict(space_id,workspace,user_id) do update set
        email_hash=excluded.email_hash, name=excluded.name, deactivated=excluded.deactivated`,
      [this.orgId, spaceId, workspace, JSON.stringify(people)]);
  }
  async setSlackRoster(spaceId: string, memberIds: string[]) {
    await this.sql.query('update slack_import_sources set member_ids=$3::jsonb where org_id=$1 and space_id=$2',
      [this.orgId, spaceId, JSON.stringify(memberIds)]);
  }
  async onSlackRoster(spaceId: string, workspace: string, userId: string) {
    const rows = await this.sql.query('select 1 from slack_import_sources where org_id=$1 and space_id=$2 and workspace=$3 and member_ids ? $4',
      [this.orgId, spaceId, workspace, userId]);
    return rows.length > 0;
  }
  async slackSuggestions(actorId: string, key?: import('@rowboat/spaces-protocol').ReviewSlackSuggestion) {
    type Suggestion = import('./store.js').StoredSlackSuggestion;
    const args = key ? [this.orgId, actorId, key.destinations.map(d => d.spaceId), key.workspace, key.userId] : [this.orgId, actorId];
    const target = key ? 'and p.space_id=any($3::text[]) and p.workspace=$4 and p.user_id=$5' : '';
    const dismissed = await this.sql.query<{ match: Suggestion }>(`
      select p.dismissed_match as match from slack_suggestions p join memberships a on a.space_id=p.space_id and a.member_id=$2
      where p.org_id=$1 and p.dismissed_match is not null ${target}
      order by p.dismissed_match->>'spaceName',p.space_id,p.workspace,p.user_id`, args);
    const current = await this.sql.query<Suggestion>(`
      with pending as (select p.* from slack_suggestions p
        join memberships a on a.space_id=p.space_id and a.member_id=$2
        where p.org_id=$1 and p.email_hash is not null and p.dismissed_match is null ${target}
          and not exists (select 1 from slack_profile_links l where (l.space_id,l.workspace,l.user_id)=(p.space_id,p.workspace,p.user_id))),
      eligible as (select e.email,min(e.member_id) member_id from profile_emails e
        join members m on m.org_id=e.org_id and m.id=e.member_id
        where e.org_id=$1 and m.kind='human' and m.deactivated_at is null and m.removed_at is null
        and e.email is not null group by e.email having count(*)=1),
      digests as materialized (select w.workspace,e.*,encode(sha256(convert_to(w.workspace || chr(10) || e.email,'UTF8')),'hex') hash
        from (select distinct workspace from pending) w cross join eligible e)
      select p.space_id as "spaceId",p.workspace,p.user_id as "userId",coalesce(p.name,p.user_id) as name,p.deactivated,
        e.email,e.member_id as "memberId",m.display_name as "memberName",s.name as "spaceName",s.archived,false as dismissed,
        src.member_ids ? p.user_id as "onRoster"
      from pending p join digests e on e.workspace=p.workspace and e.hash=p.email_hash
      join members m on m.org_id=p.org_id and m.id=e.member_id
      join profile_emails v on v.org_id=m.org_id and v.member_id=m.id and v.email=e.email
      join spaces s on s.id=p.space_id join slack_import_sources src on src.space_id=s.id and src.workspace=p.workspace
      order by s.name,p.space_id,p.workspace,p.user_id ${key ? 'for share of m,v' : ''}`,
      args);
    return [...current, ...dismissed.map(row => row.match)];
  }
  async setSlackSuggestionDismissed(spaceId: string, workspace: string, userId: string, match: import('./store.js').StoredSlackSuggestion | null) {
    await this.sql.query('update slack_suggestions set dismissed_match=$5::jsonb where org_id=$1 and space_id=$2 and workspace=$3 and user_id=$4',
      [this.orgId, spaceId, workspace, userId, match ? JSON.stringify({ ...match, dismissed: true }) : null]);
  }
  async resolveSlackSuggestion(spaceId: string, workspace: string, userId: string) {
    await this.sql.query('update slack_suggestions set email_hash=null,dismissed_match=null where org_id=$1 and space_id=$2 and workspace=$3 and user_id=$4',
      [this.orgId, spaceId, workspace, userId]);
  }
  async getSlackProfileLink(spaceId: string, workspace: string, userId: string): Promise<string | undefined> {
    return (await this.sql.query<{member_id: string}>('select member_id from slack_profile_links where space_id=$1 and workspace=$2 and user_id=$3', [spaceId, workspace, userId]))[0]?.member_id;
  }
  async putSlackProfileLink(spaceId: string, workspace: string, userId: string, memberId: string | null): Promise<void> {
    if (memberId === null) { await this.sql.query('delete from slack_profile_links where space_id=$1 and workspace=$2 and user_id=$3', [spaceId, workspace, userId]); return; }
    await this.sql.query('insert into slack_profile_links(space_id,workspace,user_id,member_id,org_id) values($1,$2,$3,$4,$5) on conflict(space_id,workspace,user_id) do update set member_id=excluded.member_id', [spaceId,workspace,userId,memberId,this.orgId]);
  }
  async getSlackJobByKey(key: string): Promise<import('./store.js').StoredSlackJob | undefined> {
    const rows = await this.sql.query<{id:string}>('select id from slack_import_jobs where dedupe_key=$1 and org_id=$2', [key,this.orgId]);
    return rows[0] ? this.getSlackJob(rows[0].id) : undefined;
  }
  async putSlackJob(r: import('./store.js').StoredSlackJob): Promise<void> {
    await this.sql.query(`insert into slack_import_jobs(id, owner_id, dedupe_key, job, payload, org_id) values ($1,$2,$3,$4::jsonb,$5::jsonb,$6)
      on conflict(id) do update set job=excluded.job, payload=excluded.payload`, [r.job.id, r.ownerId, r.key, JSON.stringify(r.job), r.payload ? JSON.stringify(r.payload) : null,this.orgId]);
  }
  async getSlackJob(id: string): Promise<import('./store.js').StoredSlackJob | undefined> {
    const rows = await this.sql.query<{owner_id:string;dedupe_key:string;job:import('@rowboat/spaces-protocol').SlackImportJob;payload:import('./imports/slack.js').SlackPreview|null}>('select * from slack_import_jobs where id=$1 and org_id=$2',[id,this.orgId]);
    const r=rows[0]; return r ? {ownerId:r.owner_id,key:r.dedupe_key,job:r.job,payload:r.payload} : undefined;
  }
  async listSlackJobs(ownerId?: string): Promise<import('./store.js').StoredSlackJob[]> {
    const rows = await this.sql.query<{owner_id:string;dedupe_key:string;job:import('@rowboat/spaces-protocol').SlackImportJob}>(ownerId === undefined
      ? `select owner_id,dedupe_key,job from slack_import_jobs where org_id=$1 and job->>'status' in ('queued','running') order by job->>'createdAt' limit 20`
      : `select owner_id,dedupe_key,job from slack_import_jobs where owner_id=$1 and org_id=$2 order by (job->>'status' in ('queued','running')) desc, job->>'createdAt' desc limit 100`, ownerId === undefined ? [this.orgId] : [ownerId,this.orgId]);
    return rows.map(r=>({ownerId:r.owner_id,key:r.dedupe_key,job:r.job,payload:null}));
  }
  async getSlackSource(ownerId:string, workspace:string, channelId:string): Promise<string|undefined> {
    return (await this.sql.query<{space_id:string}>('select space_id from slack_import_sources where owner_id=$1 and workspace=$2 and channel_id=$3 and org_id=$4',[ownerId,workspace,channelId,this.orgId]))[0]?.space_id;
  }
  async putSlackSource(ownerId:string, workspace:string, channelId:string, spaceId:string): Promise<void> {
    await this.sql.query('insert into slack_import_sources(owner_id,workspace,channel_id,space_id,org_id) values($1,$2,$3,$4,$5)',[ownerId,workspace,channelId,spaceId,this.orgId]);
  }

  private readonly als = new AsyncLocalStorage<SqlExecutor>();

  /**
   * One instance per org over a shared SqlDb: the Store interface stays the
   * per-org view HarborService has always seen; org scoping lives in the
   * queries here. Space-scoped tables key off globally-unique ULIDs and are
   * deliberately unscoped.
   */
  constructor(
    private readonly db: SqlDb,
    private readonly orgId: string = DEFAULT_ORG_ID,
  ) {}

  async init(): Promise<void> {
    await migrate(this.db);
    // Messages/topics backfilled by migration 012 itself (generated columns);
    // assets need code (extraction is TypeScript), so boot fills what's
    // missing. Org-agnostic on purpose: only the boot-time store runs init(),
    // and derived search rows are repair work, not a permission surface.
    await this.backfillAssetSearch();
  }

  /**
   * (Re)derive asset_search rows from asset heads: every live asset missing a
   * row — or, with `all`, every live asset (re-extraction after the extractor
   * learns a new file type). Idempotent; safe to run any time.
   */
  async backfillAssetSearch(all = false): Promise<number> {
    const rows = await this.sql.query<{ space_id: string; id: string; path: string; version: number }>(
      `select a.space_id, a.id, a.path, a.version from assets a
       where a.state = 'live' and a.version > 0
       ${all ? '' : 'and not exists (select 1 from asset_search s where s.space_id = a.space_id and s.asset_id = a.id)'}`,
      [],
    );
    for (const r of rows) {
      const v = await this.sql.query<{ content: string | null }>(
        'select content from asset_versions where space_id = $1 and asset_id = $2 and version = $3',
        [r.space_id, r.id, r.version],
      );
      const content = v[0]?.content;
      await this.upsertAssetSearch(r.space_id, r.id, content != null ? extractSearchText(r.path, content) : '', new Date().toISOString());
    }
    return rows.length;
  }

  private async upsertAssetSearch(spaceId: string, assetId: string, extracted: string, updatedAt: string): Promise<void> {
    await this.sql.query(
      `insert into asset_search (space_id, asset_id, extracted, updated_at) values ($1, $2, $3, $4)
       on conflict (space_id, asset_id) do update set extracted = excluded.extracted, updated_at = excluded.updated_at`,
      [spaceId, assetId, extracted, updatedAt],
    );
  }

  /** The active executor: the lock's transaction inside withSpaceLock, the pool outside. */
  private get sql(): SqlExecutor {
    return this.als.getStore() ?? this.db;
  }

  async withSpaceLock<T>(spaceId: string | string[], fn: () => Promise<T>): Promise<T> {
    return this.db.withTransaction(async (tx) => {
      // A sender approval can cover several channels. Consistent ordering avoids competing approvals deadlocking (PR #1381, 2026-12-04).
      for (const id of Array.isArray(spaceId) ? [...new Set(spaceId)].sort() : [spaceId]) {
        await tx.query('select pg_advisory_xact_lock(hashtext($1))', [id]);
      }
      return this.als.run(tx, fn);
    });
  }

  /**
   * One transaction for an org-level write that spans this store and the
   * caller's own statements (directory.ts createOrg, 2026-09-22): the
   * store's executor is bound to it — withSpaceLock's trick without the
   * space lock — and the same transaction is handed to the caller, so
   * everything commits or nothing does.
   */
  async transaction<T>(fn: (tx: SqlExecutor) => Promise<T>): Promise<T> {
    return this.db.withTransaction((tx) => this.als.run(tx, () => fn(tx)));
  }

  // --- members ---------------------------------------------------------------

  async getMember(id: string): Promise<Member | undefined> {
    const rows = await this.sql.query<MemberRow>(
      'select id, display_name, title, avatar_url, role, kind, owner_id, agent_kind, agent_connection, agent_instance, personal, guest, super_agent, instructions, deactivated_at, removed_at, availability from members where org_id = $1 and id = $2',
      [this.orgId, id],
    );
    return rows[0] ? rowToMember(rows[0]) : undefined;
  }

  async listAllMembers(): Promise<Member[]> {
    const rows = await this.sql.query<MemberRow>(
      'select id, display_name, title, avatar_url, role, kind, owner_id, agent_kind, agent_connection, agent_instance, personal, guest, super_agent, instructions, deactivated_at, removed_at, availability from members where org_id = $1 order by id',
      [this.orgId],
    );
    return rows.map(rowToMember);
  }

  async listSpaceMembers(spaceId: string): Promise<Member[]> {
    const rows = await this.sql.query<MemberRow>(
      `select m.id, m.display_name, m.title, m.avatar_url, m.role, m.kind, m.owner_id, m.agent_kind, m.agent_connection, m.agent_instance, m.personal, m.guest, m.super_agent, m.instructions, m.deactivated_at, m.removed_at, m.availability from memberships ms
       join members m on m.org_id = $1 and m.id = ms.member_id
       where ms.space_id = $2
       order by ms.joined_at, ms.member_id`,
      [this.orgId, spaceId],
    );
    return rows.map(rowToMember);
  }

  async patchAvailability(id: string, patch: NonNullable<Member['availability']>): Promise<void> {
    await this.sql.query('update members set availability = availability || $3::jsonb where org_id = $1 and id = $2', [this.orgId, id, JSON.stringify(patch)]);
  }

  async putMember(member: Member): Promise<void> {
    // Kind, owner, and an agent's kind, connection and personal flag are
    // written once here and never updated: a person never becomes an agent or
    // back, ownership has no transfer yet, and reaching an agent another way
    // is a new agent (spec §4 Agent members, 2026-09-29, 2026-09-30 and
    // 2026-10-26). Personal changes only through setAgentPersonal (2026-10-27),
    // so an upsert from a stale copy never flips it. Guest is the same
    // (2026-12-10): written when the member is made, changed by setMemberGuest.
    await this.sql.query(
      `insert into members (org_id, id, display_name, title, avatar_url, role, kind, owner_id, agent_kind, agent_connection, agent_instance, personal, guest) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       on conflict (org_id, id) do update set display_name = excluded.display_name, title = excluded.title, avatar_url = excluded.avatar_url, role = excluded.role`,
      [this.orgId, member.id, member.displayName, member.title ?? null, member.avatarUrl ?? null, member.role, member.kind, member.ownerId ?? null, member.agentKind ?? null, member.agentConnection ?? null, member.agentInstance ?? null, member.personal === true, member.guest === true],
    );
  }

  async listMemberIdsSharingSpaceWith(memberId: string): Promise<Set<string>> {
    const rows = await this.sql.query<{ member_id: string }>(
      `select distinct theirs.member_id from memberships mine
       join spaces s on s.id = mine.space_id and s.org_id = $1
       join memberships theirs on theirs.space_id = mine.space_id
       where mine.member_id = $2`,
      [this.orgId, memberId],
    );
    return new Set([memberId, ...rows.map((r) => r.member_id)]);
  }

  async setMemberGuest(memberId: string, guest: boolean): Promise<void> {
    await this.sql.query(`update members set guest = $3 where org_id = $1 and id = $2`, [this.orgId, memberId, guest]);
  }

  async setAgentProfile(id: string, profile: { title: string | null; instructions: string | null }): Promise<void> {
    await this.sql.query(`update members set title = $3, instructions = $4 where org_id = $1 and id = $2 and kind = 'agent'`, [this.orgId, id, profile.title, profile.instructions]);
  }

  async setAgentPersonal(id: string, personal: boolean): Promise<void> {
    await this.sql.query(`update members set personal = $3 where org_id = $1 and id = $2 and kind = 'agent'`, [this.orgId, id, personal]);
  }

  async setAgentSuper(id: string, superAgent: SuperAgent | null): Promise<void> {
    await this.sql.query(`update members set super_agent = $3 where org_id = $1 and id = $2 and kind = 'agent'`, [this.orgId, id, superAgent ? JSON.stringify(superAgent) : null]);
  }

  async getMemberByIdentity(iss: string, sub: string): Promise<Member | undefined> {
    const rows = await this.sql.query<MemberRow>(
      `select m.id, m.display_name, m.title, m.avatar_url, m.role, m.kind, m.owner_id, m.agent_kind, m.agent_connection, m.agent_instance, m.personal, m.guest, m.super_agent, m.instructions, m.deactivated_at, m.removed_at, m.availability from member_identities mi
       join members m on m.org_id = mi.org_id and m.id = mi.member_id
       where mi.org_id = $1 and mi.iss = $2 and mi.sub = $3`,
      [this.orgId, iss, sub],
    );
    return rows[0] ? rowToMember(rows[0]) : undefined;
  }

  async listIdentitiesOf(memberId: string): Promise<Array<{ iss: string; sub: string }>> {
    const rows = await this.sql.query<{ iss: string; sub: string }>('select iss, sub from member_identities where org_id = $1 and member_id = $2 order by iss, sub', [this.orgId, memberId]);
    return rows.map((r) => ({ iss: r.iss, sub: r.sub }));
  }

  async putIdentity(iss: string, sub: string, memberId: string): Promise<void> {
    await this.sql.query(
      `insert into member_identities (org_id, iss, sub, member_id) values ($1, $2, $3, $4)
       on conflict (org_id, iss, sub) do update set member_id = excluded.member_id`,
      [this.orgId, iss, sub, memberId],
    );
  }

  async deactivateMember(memberId: string, at: string): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.query(
        `update members set avatar_url = null, deactivated_at = coalesce(deactivated_at, $3)
         where org_id = $1 and id = $2`,
        [this.orgId, memberId, at],
      );
      await tx.query('delete from profile_emails where org_id = $1 and member_id = $2', [this.orgId, memberId]);
      await tx.query('delete from push_tokens where org_id = $1 and member_id = $2', [this.orgId, memberId]);
      await tx.query(
        `update agent_keys set revoked_at = coalesce(revoked_at, $3)
         where org_id = $1 and agent_id in (select id from members where org_id = $1 and owner_id = $2)`,
        [this.orgId, memberId, at],
      );
    });
  }

  async removeMemberFromOrg(memberId: string, at: string): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.query(
        `update members set role = 'member', removed_at = coalesce(removed_at, $3)
         where org_id = $1 and id = $2`,
        [this.orgId, memberId, at],
      );
      await tx.query('delete from profile_emails where org_id = $1 and member_id = $2', [this.orgId, memberId]);
      await tx.query('delete from push_tokens where org_id = $1 and member_id = $2', [this.orgId, memberId]);
      await tx.query(
        `update agent_keys set revoked_at = coalesce(revoked_at, $3)
         where org_id = $1 and agent_id in (select id from members where org_id = $1 and (id = $2 or owner_id = $2))`,
        [this.orgId, memberId, at],
      );
    });
  }

  async reactivateMember(memberId: string): Promise<void> {
    await this.sql.query('update members set removed_at = null where org_id = $1 and id = $2', [this.orgId, memberId]);
  }

  async setMemberRole(memberId: string, role: MemberRole): Promise<'ok' | 'last_admin'> {
    return this.transaction(async (tx) => {
      if (role === 'member') {
        // Lock the active admins' rows: two admins demoting each other at
        // once serialize here, and the second sees one admin left.
        const admins = await tx.query<{ id: string }>(
          `select id from members
           where org_id = $1 and role = 'admin' and removed_at is null and deactivated_at is null
           for update`,
          [this.orgId],
        );
        if (admins.some((a) => a.id === memberId) && admins.length <= 1) return 'last_admin';
      }
      await tx.query('update members set role = $3 where org_id = $1 and id = $2', [this.orgId, memberId, role]);
      return 'ok';
    });
  }

  async getOrgSettings(): Promise<OrgSettings> {
    const rows = await this.sql.query<{ invite_policy: InvitePolicy }>(
      'select invite_policy from org_settings where org_id = $1',
      [this.orgId],
    );
    return { invitePolicy: rows[0]?.invite_policy ?? 'members' };
  }



  async setInvitePolicy(policy: InvitePolicy, by: string, at: string): Promise<void> {
    await this.sql.query(
      `insert into org_settings (org_id, invite_policy, set_by, set_at) values ($1, $2, $3, $4)
       on conflict (org_id) do update set invite_policy = excluded.invite_policy, set_by = excluded.set_by, set_at = excluded.set_at`,
      [this.orgId, policy, by, at],
    );
  }

  async getOrgModelKey(): Promise<StoredOrgModelKey | undefined> {
    const rows = await this.sql.query<{ provider: 'openrouter'; sealed: string; hint: string; model: string; set_by: string; set_at: string }>(
      'select provider, sealed, hint, model, set_by, set_at from org_model_keys where org_id = $1',
      [this.orgId],
    );
    const r = rows[0];
    return r ? { provider: r.provider, sealed: r.sealed, keyHint: r.hint, model: r.model, setBy: r.set_by, setAt: r.set_at } : undefined;
  }

  async putOrgModelKey(key: StoredOrgModelKey): Promise<void> {
    await this.sql.query(
      `insert into org_model_keys (org_id, provider, sealed, hint, model, set_by, set_at) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (org_id) do update set provider = excluded.provider, sealed = excluded.sealed, hint = excluded.hint, model = excluded.model,
         set_by = excluded.set_by, set_at = excluded.set_at`,
      [this.orgId, key.provider, key.sealed, key.keyHint, key.model, key.setBy, key.setAt],
    );
  }

  async deleteOrgModelKey(): Promise<void> {
    await this.sql.query('delete from org_model_keys where org_id = $1', [this.orgId]);
  }

  // --- spaces ----------------------------------------------------------------

  async putSpace(space: Space): Promise<void> {
    // ON CONFLICT names the primary key only: a second direct space with the
    // same direct_key trips the partial unique index (migration 014) and
    // raises — the service treats that as "lost the race, re-read". Name,
    // archive and visibility (2026-10-19) change; kind never does, and the
    // schema keeps a DM private.
    await this.sql.query(
      `insert into spaces (org_id, id, name, created_at, kind, visibility, direct_key, archived, is_default, graph, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive) values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17)
       on conflict (id) do update set name = excluded.name, archived = excluded.archived, graph = excluded.graph, is_default = excluded.is_default, visibility = excluded.visibility,
         autonomous = excluded.autonomous, dri = excluded.dri, agent_id = excluded.agent_id,
         reports_to = excluded.reports_to, reports_to_agent = excluded.reports_to_agent, agent_home_only = excluded.agent_home_only, agent_proactive = excluded.agent_proactive`,
      [
        this.orgId,
        space.id,
        space.name,
        space.createdAt,
        space.kind,
        space.visibility,
        space.kind === 'direct' ? directKeyFor(space.participants ?? []) : null,
        space.archived,
        space.isDefault === true, space.graph === true,
        space.autonomous === true, space.dri ?? null, space.agentId ?? null,
        space.reportsTo?.spaceId ?? null, space.reportsTo?.agent ?? null, space.agentHomeOnly === true,
        space.agentProactive === true,
      ],
    );
  }

  async getSpace(id: string): Promise<Space | undefined> {
    // Org-scoped on purpose: this is what makes a foreign org's space ids
    // (and invite tokens, which resolve through here) not_found.
    const rows = await this.sql.query<SpaceRow>(
      'select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces where org_id = $1 and id = $2',
      [this.orgId, id],
    );
    return rows[0] ? rowToSpace(rows[0]) : undefined;
  }

  async browseSpaces(memberId: string): Promise<Array<{ space: Space; joined: boolean }>> {
    const rows = await this.sql.query<SpaceRow & { joined: boolean }>(
      `select s.id, s.name, s.created_at, s.kind, s.visibility, s.direct_key, s.archived, s.graph, s.is_default, s.autonomous, s.dri, s.agent_id, s.reports_to, s.reports_to_agent, s.agent_home_only, s.agent_proactive,
        exists (select 1 from memberships m where m.space_id = s.id and m.member_id = $2) as joined
       from spaces s where s.org_id = $1 and s.kind = 'shared' and s.visibility = 'open'
       order by lower(s.name), s.id`,
      [this.orgId, memberId],
    );
    return rows.map((r) => ({ space: rowToSpace(r), joined: r.joined }));
  }

  async listSpacesFor(memberId: string, opts: { includeDirect?: boolean } = {}): Promise<Space[]> {
    const rows = await this.sql.query<SpaceRow>(
      `select s.id, s.name, s.created_at, s.kind, s.visibility, s.direct_key, s.archived, s.graph, s.is_default, s.autonomous, s.dri, s.agent_id, s.reports_to, s.reports_to_agent, s.agent_home_only, s.agent_proactive from spaces s
       join memberships m on m.space_id = s.id
       where s.org_id = $1 and m.member_id = $2 and ($3::boolean or s.kind <> 'direct')
       order by s.created_at, s.id`,
      [this.orgId, memberId, opts.includeDirect === true],
    );
    return rows.map(rowToSpace);
  }

  async listAllSpaces(): Promise<Space[]> {
    const rows = await this.sql.query<SpaceRow>(
      'select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces where org_id = $1 order by created_at, id',
      [this.orgId],
    );
    return rows.map(rowToSpace);
  }

  async listDefaultSpaces(): Promise<Space[]> {
    const rows = await this.sql.query<SpaceRow>(
      'select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces where org_id = $1 and is_default order by created_at, id',
      [this.orgId],
    );
    return rows.map(rowToSpace);
  }

  async countSpacesByKind(): Promise<{ shared: number; direct: number }> {
    const rows = await this.sql.query<{ shared: string; direct: string }>(
      `select count(*) filter (where kind = 'shared') as shared, count(*) filter (where kind = 'direct') as direct
         from spaces where org_id = $1`,
      [this.orgId],
    );
    return { shared: Number(rows[0]?.shared ?? 0), direct: Number(rows[0]?.direct ?? 0) };
  }

  async getSpaceOfAgent(agentId: string): Promise<Space | undefined> {
    const rows = await this.sql.query<SpaceRow>(
      'select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces where org_id = $1 and agent_id = $2',
      [this.orgId, agentId],
    );
    return rows[0] ? rowToSpace(rows[0]) : undefined;
  }

  async getDirectSpace(directKey: string): Promise<Space | undefined> {
    const rows = await this.sql.query<SpaceRow>(
      `select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces
       where org_id = $1 and kind = 'direct' and direct_key = $2`,
      [this.orgId, directKey],
    );
    return rows[0] ? rowToSpace(rows[0]) : undefined;
  }

  // --- memberships -----------------------------------------------------------

  async getMembership(spaceId: string, memberId: string): Promise<Membership | undefined> {
    const rows = await this.sql.query<MembershipRow>(
      'select space_id, member_id, joined_at, visiting_from from memberships where space_id = $1 and member_id = $2',
      [spaceId, memberId],
    );
    return rows[0] ? rowToMembership(rows[0]) : undefined;
  }

  async listMemberships(spaceId: string): Promise<Membership[]> {
    const rows = await this.sql.query<MembershipRow>(
      'select space_id, member_id, joined_at, visiting_from from memberships where space_id = $1 order by joined_at, member_id',
      [spaceId],
    );
    return rows.map(rowToMembership);
  }

  async listSpacesReportingTo(spaceId: string): Promise<Space[]> {
    const rows = await this.sql.query<SpaceRow>(
      'select id, name, created_at, kind, visibility, direct_key, archived, graph, is_default, autonomous, dri, agent_id, reports_to, reports_to_agent, agent_home_only, agent_proactive from spaces where org_id = $1 and reports_to = $2 order by created_at, id',
      [this.orgId, spaceId],
    );
    return rows.map(rowToSpace);
  }

  async putMembership(membership: Membership): Promise<void> {
    await this.sql.query(
      `insert into memberships (space_id, member_id, joined_at, visiting_from) values ($1, $2, $3, $4)
       on conflict (space_id, member_id) do nothing`,
      [membership.spaceId, membership.memberId, membership.joinedAt, membership.visitingFrom ?? null],
    );
  }

  async deleteSpace(spaceId: string): Promise<void> {
    await this.sql.query('delete from spaces where org_id = $1 and id = $2', [this.orgId, spaceId]);
  }

  async deleteMembership(spaceId: string, memberId: string): Promise<void> {
    await this.sql.query('delete from memberships where space_id = $1 and member_id = $2', [spaceId, memberId]);
  }

  // --- push (CONTRACT.md, the push bullet) -----------------------------------

  async putPushToken(memberId: string, token: string, updatedAt: string): Promise<void> {
    await this.sql.query(
      `insert into push_tokens (org_id, token, member_id, updated_at) values ($1, $2, $3, $4)
       on conflict (org_id, token) do update set member_id = excluded.member_id, updated_at = excluded.updated_at`,
      [this.orgId, token, memberId, updatedAt],
    );
  }

  async deletePushToken(token: string): Promise<void> {
    await this.sql.query('delete from push_tokens where org_id = $1 and token = $2', [this.orgId, token]);
  }

  async deleteMemberPushToken(memberId: string, token: string): Promise<void> {
    await this.sql.query('delete from push_tokens where org_id = $1 and member_id = $2 and token = $3', [
      this.orgId,
      memberId,
      token,
    ]);
  }

  async listPushTokens(memberId: string): Promise<string[]> {
    const rows = await this.sql.query<{ token: string }>(
      'select token from push_tokens where org_id = $1 and member_id = $2 order by updated_at',
      [this.orgId, memberId],
    );
    return rows.map((r) => r.token);
  }

  async setPushLevel(memberId: string, level: PushLevel): Promise<void> {
    await this.sql.query(
      `insert into push_prefs (org_id, member_id, level) values ($1, $2, $3)
       on conflict (org_id, member_id) do update set level = excluded.level`,
      [this.orgId, memberId, level],
    );
  }

  async getPushLevel(memberId: string): Promise<PushLevel | undefined> {
    const rows = await this.sql.query<{ level: string }>(
      'select level from push_prefs where org_id = $1 and member_id = $2',
      [this.orgId, memberId],
    );
    return rows[0]?.level as PushLevel | undefined;
  }

  // --- assets ----------------------------------------------------------------

  private assetRow(r: AssetRow): AssetRecord {
    return {
      id: r.id,
      path: r.path,
      version: r.version,
      updatedAt: r.updated_at,
      state: r.state,
      ...(r.blob !== null && r.blob !== undefined ? { blob: r.blob } : {}),
      ...(r.pinned_at && r.pinned_by ? { pinned: { by: r.pinned_by, at: r.pinned_at } } : {}),
    };
  }

  private readonly assetSelect = `select a.id, a.path, a.version, a.updated_at, a.state, v.blob, a.pinned_at, a.pinned_by from assets a
       join asset_versions v on v.space_id = a.space_id and v.asset_id = a.id and v.version = a.version`;

  async listAssets(spaceId: string, includeDeleted: boolean): Promise<AssetRecord[]> {
    // Head blob metadata rides on the head version's row (one fetch, spec §6).
    // Who made that version rides along too (2026-12-17, Files view's "Last
    // edited by"): the content change-set that produced it, never a move,
    // delete or restore, which keep the version they found (op is set).
    const rows = await this.sql.query<AssetRow & { last_edited_by: Attribution | null }>(
      `select a.id, a.path, a.version, a.updated_at, a.state, v.blob, a.pinned_at, a.pinned_by, e.attribution as last_edited_by from assets a
       join asset_versions v on v.space_id = a.space_id and v.asset_id = a.id and v.version = a.version
       left join lateral (
         select c.attribution from change_sets c
          where c.space_id = a.space_id and c.asset_id = a.id and c.result_version = a.version and c.op is null
          order by c.stream_offset desc limit 1
       ) e on true
       where a.space_id = $1 ${includeDeleted ? '' : "and a.state = 'live'"} order by a.path`,
      [spaceId],
    );
    return rows.map((r) => ({
      ...this.assetRow(r),
      ...(r.last_edited_by ? { lastEditedBy: r.last_edited_by } : {}),
    }));
  }

  async getLiveAssetByPath(spaceId: string, path: string): Promise<AssetRecord | undefined> {
    const rows = await this.sql.query<AssetRow>(
      `${this.assetSelect} where a.space_id = $1 and a.path = $2 and a.state = 'live'`,
      [spaceId, path],
    );
    return rows[0] ? this.assetRow(rows[0]) : undefined;
  }

  async getAssetById(spaceId: string, assetId: string): Promise<AssetRecord | undefined> {
    const rows = await this.sql.query<AssetRow>(
      `${this.assetSelect} where a.space_id = $1 and a.id = $2`,
      [spaceId, assetId],
    );
    return rows[0] ? this.assetRow(rows[0]) : undefined;
  }

  async createAsset(spaceId: string, record: AssetRecord): Promise<void> {
    await this.sql.query(
      'insert into assets (space_id, id, path, version, updated_at, state) values ($1, $2, $3, $4, $5, $6)',
      [spaceId, record.id, record.path, record.version, record.updatedAt, record.state],
    );
  }

  async getAssetVersion(spaceId: string, assetId: string, version: number): Promise<AssetVersionData | undefined> {
    if (version === 0) return { content: '', blob: null };
    const rows = await this.sql.query<{ content: string | null; blob: BlobInfo | null }>(
      'select content, blob from asset_versions where space_id = $1 and asset_id = $2 and version = $3',
      [spaceId, assetId, version],
    );
    const r = rows[0];
    return r ? { content: r.content, blob: r.blob ?? null } : undefined;
  }

  async putAssetVersion(spaceId: string, assetId: string, version: number, data: AssetVersionData, updatedAt: string): Promise<void> {
    await this.sql.query(
      'update assets set version = $3, updated_at = $4 where space_id = $1 and id = $2',
      [spaceId, assetId, version, updatedAt],
    );
    await this.sql.query(
      'insert into asset_versions (space_id, asset_id, version, content, blob) values ($1, $2, $3, $4, $5::jsonb)',
      [spaceId, assetId, version, data.content, data.blob ? JSON.stringify(data.blob) : null],
    );
    // The search row rides the same transaction as the version write (inside
    // withSpaceLock), so head content and its index can never disagree.
    // Binary heads index as '' — findable by filename via the path predicate.
    const paths = await this.sql.query<{ path: string }>('select path from assets where space_id = $1 and id = $2', [
      spaceId,
      assetId,
    ]);
    const path = paths[0]?.path ?? '';
    await this.upsertAssetSearch(spaceId, assetId, data.content !== null ? extractSearchText(path, data.content) : '', updatedAt);
  }

  async setAssetPath(spaceId: string, assetId: string, path: string, updatedAt: string): Promise<void> {
    await this.sql.query('update assets set path = $3, updated_at = $4 where space_id = $1 and id = $2', [
      spaceId,
      assetId,
      path,
      updatedAt,
    ]);
  }

  async setAssetState(spaceId: string, assetId: string, state: 'live' | 'deleted', updatedAt: string): Promise<void> {
    await this.sql.query('update assets set state = $3, updated_at = $4 where space_id = $1 and id = $2', [
      spaceId,
      assetId,
      state,
      updatedAt,
    ]);
  }

  async setAssetPinned(spaceId: string, assetId: string, pinned: { by: Attribution; at: string } | null): Promise<void> {
    await this.sql.query('update assets set pinned_at = $3, pinned_by = $4 where space_id = $1 and id = $2', [
      spaceId,
      assetId,
      pinned?.at ?? null,
      pinned ? JSON.stringify(pinned.by) : null,
    ]);
  }

  // --- uploaded blobs --------------------------------------------------------

  async putSpaceBlob(blob: StoredSpaceBlob): Promise<void> {
    // do nothing on conflict: first write wins (mime/uploader stay stable).
    await this.sql.query(
      `insert into space_blobs (space_id, hash, size, mime, width, height, uploaded_by, uploaded_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (space_id, hash) do nothing`,
      [blob.spaceId, blob.hash, blob.size, blob.mime, blob.width ?? null, blob.height ?? null, blob.uploadedBy, blob.uploadedAt],
    );
  }

  async listSpaceBlobHashes(spaceId: string): Promise<string[]> {
    const rows = await this.sql.query<{ hash: string }>('select hash from space_blobs where space_id = $1', [spaceId]);
    return rows.map((r) => r.hash);
  }

  async unreferencedBlobs(hashes: string[]): Promise<string[]> {
    if (hashes.length === 0) return [];
    // Since 2026-11-09 all orgs share the same content-addressed bytes.
    const rows = await this.sql.query<{ hash: string }>(
      `select h.hash from unnest($1::text[]) as h(hash)
       where not exists (select 1 from space_blobs b where b.hash = h.hash)
         and not exists (select 1 from org_images i where i.hash = h.hash)
         and not exists (select 1 from org_logos l where l.hash = h.hash)`,
      [hashes],
    );
    return rows.map((r) => r.hash);
  }

  // --- server apps (spec §8 Server apps, 2026-12-26) --------------------------

  private appFrom(r: AppRow): App {
    const version = (p: 'l' | 'e'): AppVersion => ({
      version: Number(r[`${p}_version`]),
      name: r[`${p}_name`]!,
      description: r[`${p}_description`]!,
      ...(r[`${p}_icon`] ? { icon: r[`${p}_icon`]! } : {}),
      tools: r[`${p}_tools`]!,
      by: r[`${p}_by`]!,
      at: r[`${p}_at`]!,
    });
    return {
      id: r.id,
      createdBy: r.created_by,
      createdAt: r.created_at,
      latest: version('l'),
      ...(r.e_version !== null && r.enabled_by !== null && r.enabled_at !== null
        ? { enabled: { ...version('e'), enabledBy: r.enabled_by, enabledAt: r.enabled_at } }
        : {}),
    };
  }

  private async selectApps(where: string, params: unknown[]): Promise<App[]> {
    const cols = (p: 'l' | 'e') => ['version', 'name', 'description', 'icon', 'tools', 'by', 'at'].map((c) => `${p}.${c} as ${p}_${c}`).join(', ');
    const rows = await this.sql.query<AppRow>(
      `select a.id, a.created_by, a.created_at, a.enabled_by, a.enabled_at, ${cols('l')}, ${cols('e')}
       from org_apps a
       join org_app_versions l on l.org_id = a.org_id and l.app_id = a.id and l.version = a.latest_version
       left join org_app_versions e on e.org_id = a.org_id and e.app_id = a.id and e.version = a.enabled_version
       where a.org_id = $1 ${where}
       order by a.updated_at desc, a.id desc`,
      [this.orgId, ...params],
    );
    return rows.map((r) => this.appFrom(r));
  }

  listApps(): Promise<App[]> {
    return this.selectApps('', []);
  }

  async getApp(id: string): Promise<App | undefined> {
    return (await this.selectApps('and a.id = $2', [id]))[0];
  }

  async countApps(): Promise<number> {
    const rows = await this.sql.query<{ n: number | string }>('select count(*) as n from org_apps where org_id = $1', [this.orgId]);
    return Number(rows[0]?.n ?? 0);
  }

  private async selectAppVersion(sql: SqlExecutor, id: string, version: number | 'latest'): Promise<StoredAppVersion | undefined> {
    const rows = await sql.query<{ version: number | string; name: string; description: string; icon: string | null; tools: string[]; html: string; by: Attribution; at: string }>(
      `select v.version, v.name, v.description, v.icon, v.tools, v.html, v.by, v.at from org_app_versions v
       where v.org_id = $1 and v.app_id = $2 and v.version = ${version === 'latest' ? '(select latest_version from org_apps where org_id = $1 and id = $2)' : '$3'}`,
      version === 'latest' ? [this.orgId, id] : [this.orgId, id, version],
    );
    const r = rows[0];
    if (!r) return undefined;
    return { version: Number(r.version), name: r.name, description: r.description, ...(r.icon ? { icon: r.icon } : {}), tools: r.tools, html: r.html, by: r.by, at: r.at };
  }

  getAppVersion(id: string, version: number): Promise<StoredAppVersion | undefined> {
    return this.selectAppVersion(this.sql, id, version);
  }

  private async insertAppVersion(sql: SqlExecutor, id: string, v: StoredAppVersion): Promise<void> {
    await sql.query(
      `insert into org_app_versions (org_id, app_id, version, name, description, icon, tools, html, by, at)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10)`,
      [this.orgId, id, v.version, v.name, v.description, v.icon ?? null, JSON.stringify(v.tools), v.html, JSON.stringify(v.by), v.at],
    );
  }

  async createApp(app: { id: string; createdBy: string; createdAt: string }, first: StoredAppVersion): Promise<void> {
    await this.transaction(async (tx) => {
      await tx.query(
        `insert into org_apps (org_id, id, created_by, created_at, updated_at, latest_version) values ($1, $2, $3, $4, $4, $5)`,
        [this.orgId, app.id, app.createdBy, app.createdAt, first.version],
      );
      await this.insertAppVersion(tx, app.id, first);
    });
  }

  async addAppVersion(id: string, next: (latest: StoredAppVersion) => Omit<StoredAppVersion, 'version'> | undefined): Promise<StoredAppVersion | undefined | 'missing'> {
    return this.transaction(async (tx) => {
      // The row lock is what makes two changes made at once take turns.
      const locked = await tx.query('select id from org_apps where org_id = $1 and id = $2 for update', [this.orgId, id]);
      if (locked.length === 0) return 'missing';
      const latest = await this.selectAppVersion(tx, id, 'latest');
      if (!latest) return 'missing';
      const change = next(latest);
      if (!change) return undefined;
      const written: StoredAppVersion = { ...change, version: latest.version + 1 };
      await this.insertAppVersion(tx, id, written);
      await tx.query('update org_apps set latest_version = $3, updated_at = $4 where org_id = $1 and id = $2', [this.orgId, id, written.version, written.at]);
      return written;
    });
  }

  async setAppEnabled(id: string, version: number | null, by: string, at: string): Promise<void> {
    await this.sql.query(
      `update org_apps set enabled_version = $3, enabled_by = $4, enabled_at = $5, updated_at = $6 where org_id = $1 and id = $2`,
      [this.orgId, id, version, version === null ? null : by, version === null ? null : at, at],
    );
  }

  async deleteApp(id: string): Promise<void> {
    await this.sql.query('delete from org_apps where org_id = $1 and id = $2', [this.orgId, id]);
  }

  async listAppData(appId: string, owner: string, key?: string): Promise<AppDataEntry[]> {
    const rows = await this.sql.query<{ key: string; value: unknown; updated_by: string; updated_at: string }>(
      `select key, value, updated_by, updated_at from org_app_data
       where org_id = $1 and app_id = $2 and owner = $3 ${key === undefined ? '' : 'and key = $4'} order by key`,
      key === undefined ? [this.orgId, appId, owner] : [this.orgId, appId, owner, key],
    );
    return rows.map((r) => ({ key: r.key, value: r.value, updatedBy: r.updated_by, updatedAt: r.updated_at }));
  }

  async countAppData(appId: string, owner: string): Promise<number> {
    const rows = await this.sql.query<{ n: number | string }>('select count(*) as n from org_app_data where org_id = $1 and app_id = $2 and owner = $3', [this.orgId, appId, owner]);
    return Number(rows[0]?.n ?? 0);
  }

  async putAppData(appId: string, owner: string, entry: AppDataEntry): Promise<void> {
    await this.sql.query(
      `insert into org_app_data (org_id, app_id, owner, key, value, updated_by, updated_at) values ($1, $2, $3, $4, $5::jsonb, $6, $7)
       on conflict (org_id, app_id, owner, key) do update set value = excluded.value, updated_by = excluded.updated_by, updated_at = excluded.updated_at`,
      [this.orgId, appId, owner, entry.key, JSON.stringify(entry.value), entry.updatedBy, entry.updatedAt],
    );
  }

  async deleteAppData(appId: string, owner: string, key: string): Promise<void> {
    await this.sql.query('delete from org_app_data where org_id = $1 and app_id = $2 and owner = $3 and key = $4', [this.orgId, appId, owner, key]);
  }

  async putOrgImage(image: StoredOrgImage): Promise<void> {
    await this.sql.query(
      `insert into org_images (org_id, hash, size, mime, width, height, uploaded_by, uploaded_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8) on conflict (org_id, hash) do nothing`,
      [this.orgId, image.hash, image.size, image.mime, image.width ?? null, image.height ?? null, image.uploadedBy, image.uploadedAt],
    );
  }

  async getOrgImage(hash: string): Promise<StoredOrgImage | undefined> {
    const rows = await this.sql.query<{
      hash: string;
      size: number | string;
      mime: string;
      width: number | null;
      height: number | null;
      uploaded_by: string;
      uploaded_at: string;
    }>('select * from org_images where org_id = $1 and hash = $2', [this.orgId, hash]);
    const r = rows[0];
    if (!r) return undefined;
    return {
      hash: r.hash,
      size: Number(r.size),
      mime: r.mime,
      ...(r.width !== null && r.height !== null ? { width: Number(r.width), height: Number(r.height) } : {}),
      uploadedBy: r.uploaded_by,
      uploadedAt: r.uploaded_at,
    };
  }

  async getOrgLogo(): Promise<string | undefined> {
    const rows = await this.sql.query<{ hash: string }>('select hash from org_logos where org_id = $1', [this.orgId]);
    return rows[0]?.hash;
  }

  async setOrgLogo(hash: string | null, by: string, at: string): Promise<void> {
    if (hash === null) {
      await this.sql.query('delete from org_logos where org_id = $1', [this.orgId]);
      return;
    }
    await this.sql.query(
      `insert into org_logos (org_id, hash, set_by, set_at) values ($1, $2, $3, $4)
       on conflict (org_id) do update set hash = excluded.hash, set_by = excluded.set_by, set_at = excluded.set_at`,
      [this.orgId, hash, by, at],
    );
  }

  async getSpaceBlob(spaceId: string, hash: string): Promise<StoredSpaceBlob | undefined> {
    const rows = await this.sql.query<{
      space_id: string;
      hash: string;
      size: number | string;
      mime: string;
      width: number | null;
      height: number | null;
      uploaded_by: string;
      uploaded_at: string;
    }>('select * from space_blobs where space_id = $1 and hash = $2', [spaceId, hash]);
    const r = rows[0];
    if (!r) return undefined;
    return {
      spaceId: r.space_id,
      hash: r.hash,
      // bigint arrives as string under node-postgres, number under PGlite.
      size: Number(r.size),
      mime: r.mime,
      ...(r.width !== null && r.height !== null ? { width: Number(r.width), height: Number(r.height) } : {}),
      uploadedBy: r.uploaded_by,
      uploadedAt: r.uploaded_at,
    };
  }

  // --- change log ------------------------------------------------------------

  async appendChangeSet(changeSet: ChangeSet): Promise<void> {
    await this.sql.query(
      `insert into change_sets (id, space_id, asset_id, asset_path, base_version, result_version, attribution, reason, thread_root_id, blob, op, moved_from, committed_at, stream_offset)
       values ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9, $10::jsonb, $11, $12, $13, $14)`,
      [
        changeSet.id,
        changeSet.spaceId,
        changeSet.assetId,
        changeSet.assetPath,
        changeSet.baseVersion,
        changeSet.resultVersion,
        JSON.stringify(changeSet.attribution),
        changeSet.reason ?? null,
        changeSet.threadRootId ?? null,
        changeSet.blob ? JSON.stringify(changeSet.blob) : null,
        changeSet.op ?? null,
        changeSet.movedFrom ?? null,
        changeSet.committedAt,
        changeSet.offset,
      ],
    );
  }

  async getChangeSet(spaceId: string, id: string): Promise<ChangeSet | undefined> {
    const rows = await this.sql.query<ChangeSetRow>(
      'select * from change_sets where space_id = $1 and id = $2',
      [spaceId, id],
    );
    return rows[0] ? rowToChangeSet(rows[0]) : undefined;
  }

  async listChangeSets(
    spaceId: string,
    opts: { assetId?: string; beforeOffset?: number; limit: number },
  ): Promise<ChangeSet[]> {
    const conditions = ['space_id = $1'];
    const params: unknown[] = [spaceId];
    if (opts.assetId !== undefined) {
      params.push(opts.assetId);
      conditions.push(`asset_id = $${params.length}`);
    }
    if (opts.beforeOffset !== undefined) {
      params.push(opts.beforeOffset);
      conditions.push(`stream_offset < $${params.length}`);
    }
    params.push(opts.limit);
    const rows = await this.sql.query<ChangeSetRow>(
      `select * from change_sets where ${conditions.join(' and ')} order by stream_offset desc limit $${params.length}`,
      params,
    );
    return rows.map(rowToChangeSet);
  }

  // --- topics & messages -----------------------------------------------------

  async getTopic(spaceId: string, topicId: string): Promise<Topic | undefined> {
    const rows = await this.sql.query<TopicRow>(`${TOPIC_SELECT} where t.space_id = $1 and t.id = $2`, [spaceId, topicId]);
    return rows[0] ? rowToTopic(rows[0]) : undefined;
  }

  async setTopicDocument(spaceId: string, topicId: string, assetId: string | null): Promise<void> {
    await this.sql.query('update topics set document_asset_id = $3 where space_id = $1 and id = $2', [spaceId, topicId, assetId]);
  }

  async putTopic(topic: Topic): Promise<void> {
    await this.sql.query(
      `insert into topics (id, space_id, root_message_id, title, created_by, created_at, archived, search_text)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7, $8)
       on conflict (id) do update set
         title = excluded.title, archived = excluded.archived, search_text = excluded.search_text`,
      [
        topic.id,
        topic.spaceId,
        topic.rootMessageId,
        topic.title,
        JSON.stringify(topic.createdBy),
        topic.createdAt,
        topic.archived,
        searchTextFor(topic.title),
      ],
    );
  }

  async deleteTopic(spaceId: string, topicId: string): Promise<void> {
    await this.sql.query('delete from topics where space_id = $1 and id = $2', [spaceId, topicId]);
  }

  async getTopicByRoot(spaceId: string, rootMessageId: string): Promise<Topic | undefined> {
    const rows = await this.sql.query<TopicRow>(
      `${TOPIC_SELECT} where t.space_id = $1 and t.root_message_id = $2`,
      [spaceId, rootMessageId],
    );
    return rows[0] ? rowToTopic(rows[0]) : undefined;
  }

  async listTopics(spaceId: string, includeArchived: boolean): Promise<Topic[]> {
    const rows = await this.sql.query<TopicRow>(
      `${TOPIC_SELECT} where t.space_id = $1 ${includeArchived ? '' : 'and t.archived = false'}
       order by t.created_at desc, t.id desc`,
      [spaceId],
    );
    return rows.map(rowToTopic);
  }

  async getMessage(spaceId: string, messageId: string): Promise<Message | undefined> {
    const rows = await this.sql.query<MessageRow>(
      'select * from messages where space_id = $1 and id = $2',
      [spaceId, messageId],
    );
    return rows[0] ? rowToMessage(rows[0]) : undefined;
  }

  /** Shared window shape: NEWEST `limit` rows below `beforeOffset`, returned oldest first. */
  private async windowMessages(where: string, params: unknown[], opts?: MessageWindow): Promise<Message[]> {
    if (opts?.beforeOffset !== undefined) {
      params.push(opts.beforeOffset);
      where += ` and stream_offset < $${params.length}`;
    }
    if (opts?.afterOffset !== undefined) {
      params.push(opts.afterOffset);
      where += ` and stream_offset > $${params.length}`;
    }
    let sql = `select * from messages where ${where} order by stream_offset`;
    if (opts?.limit !== undefined) {
      params.push(opts.limit);
      // Paging forward takes the OLDEST rows above the edge; every other page the newest below it.
      sql =
        opts.afterOffset !== undefined
          ? `select * from messages where ${where} order by stream_offset limit $${params.length}`
          : `select * from (select * from messages where ${where} order by stream_offset desc limit $${params.length}) w order by stream_offset`;
    }
    const rows = await this.sql.query<MessageRow>(sql, params);
    return rows.map(rowToMessage);
  }

  async listStream(spaceId: string, opts?: MessageWindow): Promise<Message[]> {
    return this.windowMessages('space_id = $1 and thread_root is null', [spaceId], opts);
  }

  async listConversation(spaceId: string, opts?: MessageWindow): Promise<Message[]> {
    return this.windowMessages('space_id = $1', [spaceId], opts);
  }

  async listThread(spaceId: string, rootMessageId: string, opts?: MessageWindow): Promise<Message[]> {
    return this.windowMessages('space_id = $1 and thread_root = $2', [spaceId, rootMessageId], opts);
  }

  async listMessagesBySpace(spaceId: string): Promise<Message[]> {
    const rows = await this.sql.query<MessageRow>(
      'select * from messages where space_id = $1 order by stream_offset',
      [spaceId],
    );
    return rows.map(rowToMessage);
  }

  // --- the space graph ----------------------------------------------------------

  // --- space connections (spec §8 Space connections, 2026-11-28) ---------------------
  // Space-keyed like the graph's rows, so unscoped where a space id leads; a
  // lookup by the connection's own id joins its space to stay inside the org.

  // --- Slack channels (spec §8 Slack channels, 2026-12-10) ----------------------------

  async listSlackInstalls(): Promise<StoredSlackInstall[]> {
    return (await this.sql.query<SlackInstallRow>('select * from slack_installs where org_id = $1 order by installed_at, team_id', [this.orgId])).map(slackInstallOf);
  }

  async getSlackInstall(teamId: string): Promise<StoredSlackInstall | undefined> {
    const [row] = await this.sql.query<SlackInstallRow>('select * from slack_installs where org_id = $1 and team_id = $2', [this.orgId, teamId]);
    return row ? slackInstallOf(row) : undefined;
  }

  async putSlackInstall(i: StoredSlackInstall): Promise<void> {
    await this.sql.query(
      `insert into slack_installs (org_id, team_id, team_name, domain, bot_user_id, sealed_bot_token, status, installed_by, installed_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9)
       on conflict (org_id, team_id) do update set team_name = excluded.team_name, domain = excluded.domain, bot_user_id = excluded.bot_user_id,
         sealed_bot_token = excluded.sealed_bot_token, status = excluded.status, installed_by = excluded.installed_by, installed_at = excluded.installed_at`,
      [this.orgId, i.teamId, i.teamName, i.domain, i.botUserId, i.sealedBotToken, i.status, i.installedBy, i.installedAt],
    );
  }

  async deleteSlackInstall(teamId: string): Promise<void> {
    await this.sql.query('delete from slack_installs where org_id = $1 and team_id = $2', [this.orgId, teamId]);
  }

  async listSlackIdentities(memberId: string): Promise<StoredSlackIdentity[]> {
    return (await this.sql.query<SlackIdentityRow>('select * from slack_identities where org_id = $1 and member_id = $2 order by connected_at, team_id', [this.orgId, memberId])).map(slackIdentityOf);
  }

  async getSlackIdentity(memberId: string, teamId: string): Promise<StoredSlackIdentity | undefined> {
    const [row] = await this.sql.query<SlackIdentityRow>('select * from slack_identities where org_id = $1 and member_id = $2 and team_id = $3', [this.orgId, memberId, teamId]);
    return row ? slackIdentityOf(row) : undefined;
  }

  async findSlackIdentityByUser(teamId: string, userId: string): Promise<StoredSlackIdentity | undefined> {
    const [row] = await this.sql.query<SlackIdentityRow>('select * from slack_identities where org_id = $1 and team_id = $2 and user_id = $3', [this.orgId, teamId, userId]);
    return row ? slackIdentityOf(row) : undefined;
  }

  async listSlackIdentitiesIn(teamId: string): Promise<StoredSlackIdentity[]> {
    return (await this.sql.query<SlackIdentityRow>('select * from slack_identities where org_id = $1 and team_id = $2', [this.orgId, teamId])).map(slackIdentityOf);
  }

  async putSlackIdentity(i: StoredSlackIdentity): Promise<void> {
    await this.sql.query(
      `insert into slack_identities (org_id, member_id, team_id, team_name, domain, user_id, name, image, sealed_token, status, connected_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (org_id, member_id, team_id) do update set team_name = excluded.team_name, domain = excluded.domain, user_id = excluded.user_id,
         name = excluded.name, image = excluded.image, sealed_token = excluded.sealed_token, status = excluded.status, connected_at = excluded.connected_at`,
      [this.orgId, i.memberId, i.teamId, i.teamName, i.domain, i.userId, i.name, i.image ?? null, i.sealedToken, i.status, i.connectedAt],
    );
  }

  async deleteSlackIdentity(memberId: string, teamId: string): Promise<void> {
    await this.sql.query('delete from slack_identities where org_id = $1 and member_id = $2 and team_id = $3', [this.orgId, memberId, teamId]);
  }

  async getSlackMirror(spaceId: string): Promise<StoredSlackMirror | undefined> {
    const [row] = await this.sql.query<SlackMirrorRow>('select * from slack_mirrors where org_id = $1 and space_id = $2', [this.orgId, spaceId]);
    return row ? slackMirrorOf(row) : undefined;
  }

  async findSlackMirror(teamId: string, channelId: string): Promise<StoredSlackMirror | undefined> {
    const [row] = await this.sql.query<SlackMirrorRow>('select * from slack_mirrors where org_id = $1 and team_id = $2 and channel_id = $3', [this.orgId, teamId, channelId]);
    return row ? slackMirrorOf(row) : undefined;
  }

  async listSlackMirrors(): Promise<StoredSlackMirror[]> {
    return (await this.sql.query<SlackMirrorRow>('select * from slack_mirrors where org_id = $1 order by created_at, space_id', [this.orgId])).map(slackMirrorOf);
  }

  async putSlackMirror(m: StoredSlackMirror): Promise<void> {
    await this.sql.query(
      `insert into slack_mirrors (space_id, org_id, team_id, channel_id, channel_name, shared, member_id, status, problem, created_by, created_at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       on conflict (space_id) do update set team_id = excluded.team_id, channel_id = excluded.channel_id, channel_name = excluded.channel_name,
         shared = excluded.shared, member_id = excluded.member_id, status = excluded.status, problem = excluded.problem,
         created_by = excluded.created_by, created_at = excluded.created_at`,
      [m.spaceId, this.orgId, m.teamId, m.channelId, m.channelName, m.shared, m.memberId, m.status, m.problem ?? null, m.createdBy, m.createdAt],
    );
  }

  async deleteSlackMirror(spaceId: string): Promise<void> {
    await this.sql.query('delete from slack_mirrors where org_id = $1 and space_id = $2', [this.orgId, spaceId]);
    await this.sql.query('delete from slack_outbox where space_id = $1', [spaceId]);
  }

  async putSlackMirrorMessage(r: StoredSlackMessage): Promise<boolean> {
    const rows = await this.sql.query<{ ts: string }>(
      `insert into slack_mirror_messages (space_id, message_id, root_id, direction, team_id, domain, channel_id, ts, thread_ts, permalink)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) on conflict do nothing returning ts`,
      [r.spaceId, r.messageId, r.rootId ?? null, r.direction, r.teamId, r.domain, r.channelId, r.ts, r.threadTs ?? null, r.permalink ?? null],
    );
    return rows.length > 0;
  }

  async listSlackMirrorMessages(spaceId: string, messageIds: readonly string[]): Promise<StoredSlackMessage[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.sql.query<SlackMessageRow>('select * from slack_mirror_messages where space_id = $1 and message_id = any($2::text[])', [spaceId, [...messageIds]]);
    return rows.map(slackMessageOf);
  }

  async findSlackMirrorMessage(spaceId: string, ts: string): Promise<string | undefined> {
    return (await this.sql.query<{ message_id: string }>('select message_id from slack_mirror_messages where space_id = $1 and ts = $2', [spaceId, ts]))[0]?.message_id;
  }

  async findSlackThreadRoot(spaceId: string, threadTs: string): Promise<string | undefined> {
    return (await this.sql.query<{ root: string }>(
      `select coalesce(root_id, message_id) as root from slack_mirror_messages where space_id = $1 and (ts = $2 or thread_ts = $2)
       order by (ts = $2) desc, ts limit 1`,
      [spaceId, threadTs],
    ))[0]?.root;
  }

  async findSlackThreadTs(spaceId: string, rootId: string): Promise<string | undefined> {
    return (await this.sql.query<{ thread: string }>(
      `select coalesce(thread_ts, ts) as thread from slack_mirror_messages where space_id = $1 and (message_id = $2 or root_id = $2)
       order by (message_id = $2) desc, ts limit 1`,
      [spaceId, rootId],
    ))[0]?.thread;
  }

  async enqueueSlackOutbound(spaceId: string, messageId: string, at: string): Promise<void> {
    await this.sql.query(
      'insert into slack_outbox (space_id, message_id, queued_at, attempts, next_at) values ($1, $2, $3, 0, $3) on conflict do nothing',
      [spaceId, messageId, at],
    );
  }

  async listDueSlackOutbound(now: string, limit: number): Promise<StoredSlackOutbound[]> {
    const rows = await this.sql.query<{ space_id: string; message_id: string; queued_at: string; attempts: number; next_at: string; via_bot: boolean }>(
      `select o.* from slack_outbox o join spaces s on s.id = o.space_id where s.org_id = $1 and o.next_at <= $2
       order by o.queued_at, o.message_id limit $3`,
      [this.orgId, now, limit],
    );
    return rows.map((r) => ({ spaceId: r.space_id, messageId: r.message_id, queuedAt: r.queued_at, attempts: Number(r.attempts), nextAt: r.next_at, viaBot: r.via_bot === true }));
  }

  async deleteSlackOutbound(spaceId: string, messageId: string): Promise<void> {
    await this.sql.query('delete from slack_outbox where space_id = $1 and message_id = $2', [spaceId, messageId]);
  }

  async retrySlackOutbound(spaceId: string, messageId: string, attempts: number, nextAt: string, viaBot?: boolean): Promise<void> {
    await this.sql.query(
      'update slack_outbox set attempts = $3, next_at = $4, via_bot = coalesce($5, via_bot) where space_id = $1 and message_id = $2',
      [spaceId, messageId, attempts, nextAt, viaBot ?? null],
    );
  }

  async insertSlackInbound(eventId: string, envelope: unknown, at: string): Promise<boolean> {
    const rows = await this.sql.query<{ event_id: string }>(
      'insert into slack_inbox (org_id, event_id, received_at, envelope) values ($1, $2, $3, $4::jsonb) on conflict do nothing returning event_id',
      [this.orgId, eventId, at, JSON.stringify(envelope)],
    );
    return rows.length > 0;
  }

  async listSlackInbound(limit: number): Promise<StoredSlackInbound[]> {
    const rows = await this.sql.query<{ event_id: string; received_at: string; envelope: unknown; attempts: number }>(
      'select event_id, received_at, envelope, attempts from slack_inbox where org_id = $1 order by seq limit $2',
      [this.orgId, limit],
    );
    return rows.map((r) => ({ eventId: r.event_id, receivedAt: r.received_at, envelope: r.envelope, attempts: Number(r.attempts) }));
  }

  async deleteSlackInbound(eventId: string): Promise<void> {
    await this.sql.query('delete from slack_inbox where org_id = $1 and event_id = $2', [this.orgId, eventId]);
  }

  async retrySlackInbound(eventId: string, attempts: number): Promise<void> {
    await this.sql.query('update slack_inbox set attempts = $3 where org_id = $1 and event_id = $2', [this.orgId, eventId, attempts]);
  }

  async listSlackImportSpaces(workspace: string): Promise<string[]> {
    return (await this.sql.query<{ space_id: string }>('select distinct space_id from slack_import_sources where org_id = $1 and workspace = $2', [this.orgId, workspace])).map((r) => r.space_id);
  }

  async putConnection(c: StoredConnection): Promise<void> {
    await this.sql.query(
      `insert into space_connections (id, space_id, member_id, app_slug, app_name, app_logo, name, status, problem, account_id, triggers, filter, paused, customer, sealed_key, created_by, created_at, agent_access, ask_before_changes, address)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20)
       on conflict (id) do update set name = excluded.name, status = excluded.status, problem = excluded.problem, account_id = excluded.account_id,
         triggers = excluded.triggers, filter = excluded.filter, paused = excluded.paused, sealed_key = excluded.sealed_key, agent_access = excluded.agent_access,
         ask_before_changes = excluded.ask_before_changes, address = excluded.address`,
      [c.id, c.spaceId, c.memberId, c.app.slug, c.app.name, c.app.logo ?? null, c.name, c.status, c.problem ?? null, c.accountId ?? null,
        JSON.stringify(c.triggers), c.filter, c.paused, c.customer, c.sealedKey ?? null, c.createdBy, c.createdAt, c.agentAccess, c.askBeforeChanges, c.address ?? null],
    );
  }

  private async connections(where: string, params: unknown[]): Promise<StoredConnection[]> {
    const rows = await this.sql.query<ConnectionRow>(
      `select c.* from space_connections c join spaces s on s.id = c.space_id where s.org_id = $1 and ${where} order by c.created_at, c.id`,
      [this.orgId, ...params],
    );
    return rows.map(connectionOf);
  }

  async getConnection(id: string): Promise<StoredConnection | undefined> {
    return (await this.connections('c.id = $2', [id]))[0];
  }

  async listConnections(spaceId: string): Promise<StoredConnection[]> {
    return this.connections('c.space_id = $2', [spaceId]);
  }

  async listAllConnections(): Promise<StoredConnection[]> {
    return this.connections('true', []);
  }

  async deleteConnection(id: string): Promise<void> {
    await this.sql.query('delete from space_connections c using spaces s where s.id = c.space_id and s.org_id = $1 and c.id = $2', [this.orgId, id]);
  }

  async insertConnectionEvent(e: StoredConnectionEvent, keep: number): Promise<boolean> {
    const inserted = await this.sql.query<{ event_id: string }>(
      `insert into space_connection_events (connection_id, space_id, event_id, trigger_slug, received_at, outcome, score, title, url, subject, message_id, root_message_id, payload, attempts)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14) on conflict (connection_id, event_id) do nothing returning event_id`,
      [e.connectionId, e.spaceId, e.eventId, e.triggerSlug, e.receivedAt, e.outcome, e.score ?? null, e.title ?? null, e.url ?? null, e.subject ?? null,
        e.messageId ?? null, e.rootMessageId ?? null, e.payload === undefined ? null : JSON.stringify(e.payload), e.attempts],
    );
    if (inserted.length === 0) return false;
    // The newest `keep` stay: the list is for reviewing what the filter did lately, not an archive of an app's events.
    await this.sql.query(
      `delete from space_connection_events where connection_id = $1 and outcome <> 'pending' and event_id in (
         select event_id from space_connection_events where connection_id = $1 order by received_at desc, event_id desc offset $2)`,
      [e.connectionId, keep],
    );
    return true;
  }

  async listPendingConnectionEvents(limit: number): Promise<StoredConnectionEvent[]> {
    const rows = await this.sql.query<ConnectionEventRow>(
      `select e.* from space_connection_events e join spaces s on s.id = e.space_id
       where s.org_id = $1 and e.outcome = 'pending' order by e.received_at, e.event_id limit $2`,
      [this.orgId, limit],
    );
    return rows.map(connectionEventOf);
  }

  async settleConnectionEvent(e: Pick<StoredConnectionEvent, 'connectionId' | 'eventId' | 'outcome' | 'attempts'> & Partial<Pick<StoredConnectionEvent, 'score' | 'messageId' | 'rootMessageId'>>): Promise<void> {
    await this.sql.query(
      `update space_connection_events set outcome = $3, attempts = $4, score = coalesce($5, score), message_id = coalesce($6, message_id),
         root_message_id = coalesce($7, root_message_id), payload = case when $3 = 'pending' then payload else null end
       where connection_id = $1 and event_id = $2`,
      [e.connectionId, e.eventId, e.outcome, e.attempts, e.score ?? null, e.messageId ?? null, e.rootMessageId ?? null],
    );
  }

  async listConnectionEvents(connectionId: string, opts: { outcome?: ConnectionEventOutcome; limit: number }): Promise<StoredConnectionEvent[]> {
    const rows = await this.sql.query<ConnectionEventRow>(
      `select * from space_connection_events where connection_id = $1 and ($2::text is null or outcome = $2)
       order by received_at desc, event_id desc limit $3`,
      [connectionId, opts.outcome ?? null, opts.limit],
    );
    return rows.map(connectionEventOf);
  }

  async connectionCounts(connectionIds: string[], since: string): Promise<Map<string, { posted: number; skipped: number; lastEventAt?: string }>> {
    const counts = new Map<string, { posted: number; skipped: number; lastEventAt?: string }>();
    if (connectionIds.length === 0) return counts;
    const rows = await this.sql.query<{ connection_id: string; posted: string | number; skipped: string | number; last_event_at: string | null }>(
      `select connection_id,
         count(*) filter (where outcome = 'posted' and received_at >= $2) as posted,
         count(*) filter (where outcome = 'skipped' and received_at >= $2) as skipped,
         max(received_at) as last_event_at
       from space_connection_events where connection_id = any($1::text[]) group by connection_id`,
      [connectionIds, since],
    );
    for (const r of rows) {
      counts.set(r.connection_id, { posted: Number(r.posted), skipped: Number(r.skipped), ...(r.last_event_at ? { lastEventAt: r.last_event_at } : {}) });
    }
    return counts;
  }

  async findConnectionThread(connectionId: string, subject: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ root_message_id: string }>(
      `select root_message_id from space_connection_events
       where connection_id = $1 and subject = $2 and outcome = 'posted' and root_message_id is not null
       order by received_at desc, event_id desc limit 1`,
      [connectionId, subject],
    );
    return rows[0]?.root_message_id;
  }

  async putConnectionCall(c: StoredConnectionCall, keep: number): Promise<void> {
    await this.sql.query(
      `insert into space_connection_calls (id, connection_id, space_id, tool, tool_name, read_only, called_by, asked_by, decided_by, approval_id, status, successful, result, at)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
       on conflict (id) do update set decided_by = excluded.decided_by, status = excluded.status, successful = excluded.successful, result = excluded.result`,
      [c.id, c.connectionId, c.spaceId, c.tool, c.toolName ?? null, c.readOnly, c.calledBy, c.askedBy ?? null, c.decidedBy ?? null, c.approvalId ?? null,
        c.status, c.successful ?? null, c.result === undefined ? null : JSON.stringify(c.result), c.at],
    );
    await this.sql.query(
      `delete from space_connection_calls where connection_id = $1 and status <> 'pending' and id in (
         select id from space_connection_calls where connection_id = $1 order by at desc, id desc offset $2)`,
      [c.connectionId, keep],
    );
  }

  async getConnectionCallByApproval(approvalId: string): Promise<StoredConnectionCall | undefined> {
    const rows = await this.sql.query<ConnectionCallRow>(
      `select k.* from space_connection_calls k join spaces s on s.id = k.space_id where s.org_id = $1 and k.approval_id = $2`,
      [this.orgId, approvalId],
    );
    return rows[0] ? connectionCallOf(rows[0]) : undefined;
  }

  async listConnectionCalls(connectionId: string, limit: number): Promise<StoredConnectionCall[]> {
    const rows = await this.sql.query<ConnectionCallRow>(
      'select * from space_connection_calls where connection_id = $1 order by at desc, id desc limit $2',
      [connectionId, limit],
    );
    return rows.map(connectionCallOf);
  }

  async listGraphThreads(spaceId: string): Promise<StoredGraphThread[]> {
    const rows = await this.sql.query<{ root_message_id: string; fingerprint: string; last_offset: string | number; judged_at: string; judgment: ThreadJudgment }>(
      'select root_message_id, fingerprint, last_offset, judged_at, judgment from graph_threads where space_id = $1 order by root_message_id',
      [spaceId]);
    return rows.map((r) => ({ spaceId, rootMessageId: r.root_message_id, fingerprint: r.fingerprint, lastOffset: Number(r.last_offset), judgedAt: r.judged_at, judgment: r.judgment }));
  }

  async putGraphThread(thread: StoredGraphThread): Promise<void> {
    await this.sql.query(
      `insert into graph_threads (space_id, root_message_id, fingerprint, last_offset, judged_at, judgment) values ($1, $2, $3, $4, $5, $6)
       on conflict (space_id, root_message_id) do update set fingerprint = excluded.fingerprint, last_offset = excluded.last_offset, judged_at = excluded.judged_at, judgment = excluded.judgment`,
      [thread.spaceId, thread.rootMessageId, thread.fingerprint, thread.lastOffset, thread.judgedAt, JSON.stringify(thread.judgment)]);
  }

  async deleteGraphThread(spaceId: string, rootMessageId: string): Promise<void> {
    await this.sql.query('delete from graph_threads where space_id = $1 and root_message_id = $2', [spaceId, rootMessageId]);
  }

  async listGraphTopics(spaceId: string): Promise<StoredGraphTopic[]> {
    const rows = await this.sql.query<{ key: string; label: string; category: GraphTopicCategory; real: number; threads: number; alias_of: string | null }>(
      'select key, label, category, real, threads, alias_of from graph_topics where space_id = $1 order by key',
      [spaceId]);
    return rows.map((r) => ({ spaceId, key: r.key, label: r.label, category: r.category, real: Number(r.real), threads: Number(r.threads), ...(r.alias_of !== null ? { aliasOf: r.alias_of } : {}) }));
  }

  async putGraphTopic(topic: StoredGraphTopic): Promise<void> {
    await this.sql.query(
      `insert into graph_topics (space_id, key, label, category, real, threads, alias_of) values ($1, $2, $3, $4, $5, $6, $7)
       on conflict (space_id, key) do update set label = excluded.label, category = excluded.category, real = excluded.real, threads = excluded.threads, alias_of = excluded.alias_of`,
      [topic.spaceId, topic.key, topic.label, topic.category, topic.real, topic.threads, topic.aliasOf ?? null]);
  }

  async getGraphVocabulary(spaceId: string): Promise<{ messages: number } | undefined> {
    const rows = await this.sql.query<{ messages: number }>('select messages from graph_vocabulary where space_id = $1', [spaceId]);
    return rows[0] ? { messages: Number(rows[0].messages) } : undefined;
  }

  async putGraphVocabulary(spaceId: string, messages: number, at: string): Promise<void> {
    await this.sql.query(
      `insert into graph_vocabulary (space_id, messages, judged_at) values ($1, $2, $3)
       on conflict (space_id) do update set messages = excluded.messages, judged_at = excluded.judged_at`,
      [spaceId, messages, at]);
  }

  async clearGraph(spaceId: string): Promise<void> {
    await this.sql.query('delete from graph_threads where space_id = $1', [spaceId]);
    await this.sql.query('delete from graph_topics where space_id = $1', [spaceId]);
    await this.sql.query('delete from graph_vocabulary where space_id = $1', [spaceId]);
  }

  // --- search ----------------------------------------------------------------
  // The three GIN lookups (migration 012). Tombstones can't match (blank body
  // → empty tsv); deleted assets are filtered here, never de-indexed. Query
  // strings arrive pre-quoted from toTsQueryParams — no user text ever
  // reaches tsquery syntax.

  /**
   * The search scope as a predicate on `alias.space_id` (2026-12-10). A
   * member's scope is their memberships in this org, joined in the query, so
   * the space list never leaves the database however many spaces they are in.
   */
  private searchScopeSql(scope: SearchScope, alias: string, param: (v: unknown) => string): string {
    if ('spaceId' in scope) return `${alias}.space_id = ${param(scope.spaceId)}`;
    return `${alias}.space_id in (select ms.space_id from memberships ms join spaces s on s.id = ms.space_id
      where ms.member_id = ${param(scope.memberId)} and s.org_id = ${param(this.orgId)})`;
  }

  /** The conditions a message search hit meets: the scope, the words (or, filters alone, any live message), the filters. */
  private messageMatchSql(scope: SearchScope, query: SearchQuery, param: (v: unknown) => string): string[] {
    const where = [this.searchScopeSql(scope, 'm', param)];
    if (query.terms.length > 0) {
      const [groups, wholes] = tsqueryArgs(query);
      where.push(`m.body_tsv @@ ${tsquerySql(param(groups), param(wholes))}`);
    } else {
      // Filters alone: every live message is a candidate (search.ts SearchFilters).
      where.push('m.deleted_at is null');
    }
    const { filters } = query;
    for (const ids of filters.from) where.push(`m.author->>'memberId' = any(${param(ids)}::text[])`);
    for (const ids of filters.mentions) where.push(`m.mentions ?| ${param(ids)}::text[]`);
    for (const fragment of filters.in) {
      const like = param(`%${fragment.replace(/([\\%_])/g, '\\$1')}%`);
      where.push(
        `(exists (select 1 from topics t where t.space_id = m.space_id and t.root_message_id = coalesce(m.thread_root, m.id) and t.title ilike ${like})
          or exists (select 1 from messages r where r.space_id = m.space_id and r.id = coalesce(m.thread_root, m.id) and r.session_title ilike ${like}))`,
      );
    }
    for (const kind of filters.has) where.push(`m.body ~ ${param(HAS_PATTERNS[kind])}`);
    return where;
  }

  async searchMessages(scope: SearchScope, query: SearchQuery, limit: number): Promise<MessageSearchRow[]> {
    if (query.terms.length === 0 && !query.filtered) return [];
    const params: unknown[] = [];
    const param = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = this.messageMatchSql(scope, query, param);
    // Offsets only compare within one space; across spaces, time orders them.
    const order = 'spaceId' in scope ? 'm.stream_offset desc' : 'm.posted_at desc, m.id desc';
    const rows = await this.sql.query<MessageRow>(
      `select m.* from messages m where ${where.join(' and ')}
       order by ${order} limit ${param(limit)}`,
      params,
    );
    return rows.map((r) => ({ message: rowToMessage(r), snippet: snippetAround(r.body, query) }));
  }

  /**
   * Threads (2026-12-11): the message matches grouped by thread root, joined
   * to the threads whose discussion or session title matches the words (the
   * session's through migration 085's index). A filtered query is about
   * messages, so it names nothing.
   */
  async searchThreads(scope: SearchScope, query: SearchQuery, limit: number): Promise<ThreadSearchRow[]> {
    if (query.terms.length === 0 && !query.filtered) return [];
    const params: unknown[] = [];
    const param = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const where = this.messageMatchSql(scope, query, param);
    let named = 'select null::text as space_id, null::text as root_id where false';
    if (!query.filtered && query.terms.length > 0) {
      const [groups, wholes] = tsqueryArgs(query);
      const tsq = tsquerySql(param(groups), param(wholes));
      named = `select t.space_id, t.root_message_id as root_id from topics t
          where ${this.searchScopeSql(scope, 't', param)} and t.title_tsv @@ ${tsq}
        union
        select s.space_id, s.id as root_id from messages s
          where ${this.searchScopeSql(scope, 's', param)} and s.session_title is not null
            and to_tsvector('simple', s.session_title) @@ ${tsq}`;
    }
    const rows = await this.sql.query<MessageRow & { matches: number; best_id: string | null; title_match: boolean; hit_at: string }>(
      `with hits as (
         select m.space_id, coalesce(m.thread_root, m.id) as root_id, m.id, m.posted_at
         from messages m where ${where.join(' and ')}
       ), grouped as (
         select space_id, root_id, count(*)::int as matches, max(posted_at) as last_match_at,
                (array_agg(id order by posted_at desc, id desc))[1] as best_id
         from hits group by space_id, root_id
       ), named as (${named}
       ), threads as (
         select coalesce(g.space_id, n.space_id) as space_id, coalesce(g.root_id, n.root_id) as root_id,
                coalesce(g.matches, 0) as matches, g.last_match_at, g.best_id, (n.root_id is not null) as title_match
         from grouped g full outer join named n on n.space_id = g.space_id and n.root_id = g.root_id
       )
       select r.*, x.matches, x.best_id, x.title_match, coalesce(x.last_match_at, r.last_reply_at, r.posted_at) as hit_at
       from threads x join messages r on r.space_id = x.space_id and r.id = x.root_id
       order by x.title_match desc, x.matches desc, hit_at desc, r.id desc
       limit ${param(limit)}`,
      params,
    );
    return rows.map((r) => ({
      root: rowToMessage(r),
      matches: r.matches,
      ...(r.best_id ? { bestId: r.best_id } : {}),
      titleMatch: r.title_match,
      at: r.hit_at,
    }));
  }

  async searchTopics(scope: SearchScope, query: SearchQuery, limit: number): Promise<Topic[]> {
    if (query.terms.length === 0) return [];
    const params: unknown[] = [];
    const param = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const [groups, wholes] = tsqueryArgs(query);
    const tsq = tsquerySql(param(groups), param(wholes));
    const rows = await this.sql.query<TopicRow>(
      `${TOPIC_SELECT} where ${this.searchScopeSql(scope, 't', param)} and t.title_tsv @@ ${tsq}
       order by ts_rank(t.title_tsv, ${tsq}) desc, t.created_at desc, t.id desc limit ${param(limit)}`,
      params,
    );
    return rows.map(rowToTopic);
  }

  async searchAssets(scope: SearchScope, query: SearchQuery, limit: number): Promise<AssetSearchRow[]> {
    if (query.terms.length === 0) return [];
    const params: unknown[] = [];
    const param = (v: unknown) => {
      params.push(v);
      return `$${params.length}`;
    };
    const [groups, wholes] = tsqueryArgs(query);
    const tsq = tsquerySql(param(groups), param(wholes));
    const paths = `${param(toPathPatterns(query))}::text[]`;
    const rows = await this.sql.query<AssetRow & { space_id: string; extracted: string | null; content_hit: boolean; path_hit: boolean }>(
      `select a.space_id, a.id, a.path, a.version, a.updated_at, a.state, v.blob, s.extracted,
              coalesce(s.tsv @@ ${tsq}, false) as content_hit,
              (a.path ilike all(${paths})) as path_hit
       from assets a
       join asset_versions v on v.space_id = a.space_id and v.asset_id = a.id and v.version = a.version
       left join asset_search s on s.space_id = a.space_id and s.asset_id = a.id
       where ${this.searchScopeSql(scope, 'a', param)} and a.state = 'live'
         and (coalesce(s.tsv @@ ${tsq}, false) or a.path ilike all(${paths}))
       order by (a.path ilike all(${paths})) desc,
                coalesce(ts_rank(s.tsv, ${tsq}), 0) desc,
                a.updated_at desc
       limit ${param(limit)}`,
      params,
    );
    return rows.map((r) => ({
      spaceId: r.space_id,
      record: this.assetRow(r),
      ...(r.content_hit && r.extracted ? { snippet: snippetAround(r.extracted, query) } : {}),
    }));
  }

  async appendMessage(message: Message): Promise<void> {
    await this.sql.query(
      `insert into messages (id, space_id, thread_root, author, body, posted_at, stream_offset, reply_count, last_reply_at, anchor_change_set_id, poll, mentions, mentions_here, mentions_rowboat, search_text, approval, summary, people_only, secrets, session_title, edited_at, deleted_at, calendar_entry, task, chart_proposal, browser_login, session_kind)
       values ($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9, $10, $11::jsonb, $12::jsonb, $13, $14, $15, $16::jsonb, $17, $18, $19::jsonb, $20, $21, $22, $23::jsonb, $24::jsonb, $25::jsonb, $26::jsonb, $27)`,
      [
        message.id,
        message.spaceId,
        message.threadRoot ?? null,
        JSON.stringify(message.author),
        message.body,
        message.postedAt,
        message.offset,
        message.replyCount,
        message.lastReplyAt ?? null,
        message.anchorChangeSetId ?? null,
        message.poll ? JSON.stringify(message.poll) : null,
        JSON.stringify(message.mentions),
        message.mentionsHere,
        message.mentionsRowboat,
        searchTextFor(withSummary(message.body, message.summary)),
        message.approval ? JSON.stringify(message.approval) : null,
        message.summary ?? null,
        message.peopleOnly === true,
        message.secrets ? JSON.stringify(message.secrets) : null,
        message.session?.title ?? null,
        message.editedAt ?? null,
        message.deletedAt ?? null,
        message.calendarEntry ? JSON.stringify(message.calendarEntry) : null,
        message.task ? JSON.stringify(message.task) : null,
        message.chartProposal ? JSON.stringify(message.chartProposal) : null,
        message.browserLogin ? JSON.stringify(message.browserLogin) : null,
        message.session?.kind ?? null,
      ],
    );
  }

  async putMessageSecrets(spaceId: string, messageId: string, secrets: Array<{ name: string; sealed: string }>): Promise<void> {
    for (const x of secrets) {
      await this.sql.query('insert into message_secrets (space_id, message_id, name, sealed) values ($1, $2, $3, $4)', [spaceId, messageId, x.name, x.sealed]);
    }
  }

  async getMessageSecret(spaceId: string, messageId: string, name: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ sealed: string }>(
      'select sealed from message_secrets where space_id = $1 and message_id = $2 and name = $3',
      [spaceId, messageId, name],
    );
    return rows[0]?.sealed;
  }

  async setThreadArchived(spaceId: string, rootMessageId: string, archived: boolean): Promise<void> {
    await this.sql.query('update messages set archived = $3 where space_id = $1 and id = $2', [spaceId, rootMessageId, archived]);
  }

  async listArchivedRoots(spaceId: string): Promise<Message[]> {
    const rows = await this.sql.query<MessageRow>(
      `select * from messages where space_id = $1 and archived
       order by coalesce(last_reply_offset, stream_offset) desc`,
      [spaceId],
    );
    return rows.map(rowToMessage);
  }

  async setThreadSession(spaceId: string, rootMessageId: string, session: SessionMark | null): Promise<void> {
    await this.sql.query('update messages set session_title = $3, session_kind = $4 where space_id = $1 and id = $2', [
      spaceId, rootMessageId, session?.title ?? null, session?.kind ?? null,
    ]);
  }

  async listMemberThreadRoots(memberId: string, spaceIds: string[], limit: number): Promise<Message[]> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<MessageRow>(
      `select m.* from messages m
       where m.space_id = any($1::text[]) and m.thread_root is null and m.deleted_at is null
         and ((m.author->>'memberId' = $2 and (m.reply_count > 0 or m.session_title is not null))
           or exists (select 1 from thread_read_marks t
                      where t.space_id = m.space_id and t.root_message_id = m.id and t.member_id = $2 and t.following))
       order by coalesce(m.last_reply_at, m.posted_at) desc, m.id desc
       limit $3`,
      [spaceIds, memberId, limit],
    );
    return rows.map(rowToMessage);
  }

  async listOpenInvocationStates(spaceIds: string[]): Promise<Array<{ spaceId: string; threadRootId: string; state: InvocationState }>> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{ space_id: string; thread_root_id: string; state: InvocationState }>(
      `select space_id, thread_root_id, state from invocations
       where org_id = $1 and space_id = any($2::text[]) and state in ('queued', 'pending', 'working', 'waiting')`,
      [this.orgId, spaceIds],
    );
    return rows.map((r) => ({ spaceId: r.space_id, threadRootId: r.thread_root_id, state: r.state }));
  }

  async refreshReplyStats(spaceId: string, rootMessageId: string): Promise<void> {
    await this.sql.query(
      `update messages r set
         reply_count = coalesce(s.cnt, 0),
         last_reply_at = s.last_at,
         last_reply_offset = s.last_offset,
         reply_authors = coalesce(a.authors, '[]'::jsonb)
       from (select count(*) filter (where deleted_at is null) as cnt,
                    max(posted_at) as last_at,
                    max(stream_offset) filter (where deleted_at is null) as last_offset
             from messages where space_id = $1 and thread_root = $2) s,
            (select jsonb_agg(author_member_id order by first_offset) as authors
             from (select author_member_id, min(stream_offset) as first_offset
                   from messages where space_id = $1 and thread_root = $2 and deleted_at is null
                   group by author_member_id) f) a
       where r.space_id = $1 and r.id = $2`,
      [spaceId, rootMessageId],
    );
  }

  async markMessageEdited(spaceId: string, messageId: string, body: string, editedAt: string, stamps: MentionStamps, summary?: string): Promise<void> {
    await this.sql.query(
      `update messages set body = $3, edited_at = $4, mentions = $5::jsonb, mentions_here = $6, mentions_rowboat = $7, search_text = $8, summary = $9
       where space_id = $1 and id = $2`,
      [spaceId, messageId, body, editedAt, JSON.stringify(stamps.members), stamps.here, stamps.rowboat, searchTextFor(withSummary(body, summary)), summary ?? null],
    );
    // Rewrite the stored message event too — replay must serve the edit, stamps and summary included.
    await this.sql.query(
      `update events set event = jsonb_set(event, '{message}', ((event->'message') #- '{summary}') || jsonb_build_object(
         'body', $3::text, 'editedAt', $4::text, 'mentions', $5::jsonb, 'mentionsHere', $6::boolean, 'mentionsRowboat', $7::boolean)
         || case when $8::text is null then '{}'::jsonb else jsonb_build_object('summary', $8::text) end)
       where space_id = $1 and event->>'type' = 'message' and event->'message'->>'id' = $2`,
      [spaceId, messageId, body, editedAt, JSON.stringify(stamps.members), stamps.here, stamps.rowboat, summary ?? null],
    );
  }

  async restampMessage(spaceId: string, messageId: string, stamps: MentionStamps): Promise<void> {
    await this.sql.query(
      `update messages set mentions = $3::jsonb, mentions_here = $4, mentions_rowboat = $5 where space_id = $1 and id = $2`,
      [spaceId, messageId, JSON.stringify(stamps.members), stamps.here, stamps.rowboat],
    );
    await this.sql.query(
      `update events set event = jsonb_set(event, '{message}', (event->'message') || jsonb_build_object(
         'mentions', $3::jsonb, 'mentionsHere', $4::boolean, 'mentionsRowboat', $5::boolean))
       where space_id = $1 and event->>'type' = 'message' and event->'message'->>'id' = $2`,
      [spaceId, messageId, JSON.stringify(stamps.members), stamps.here, stamps.rowboat],
    );
  }

  async markMessageDeleted(spaceId: string, messageId: string, deletedAt: string): Promise<void> {
    await this.sql.query(
      `update messages set body = '', summary = null, deleted_at = $3, poll = null, approval = null, calendar_entry = null, task = null, chart_proposal = null, browser_login = null, secrets = null, mentions = '[]'::jsonb, mentions_here = false, mentions_rowboat = false, search_text = ''
       where space_id = $1 and id = $2`,
      [spaceId, messageId, deletedAt],
    );
    // Votes are content too: a member-attributed row must not outlive the poll it was cast on.
    await this.sql.query(`delete from poll_votes where space_id = $1 and message_id = $2`, [spaceId, messageId]);
    // A deleted message hands nothing over any more (2026-11-04).
    await this.sql.query(`delete from message_secrets where space_id = $1 and message_id = $2`, [spaceId, messageId]);
    // Redact the stored message event too — replay must never resurrect the
    // body (nor a poll, which is content the same way).
    await this.sql.query(
      `update events set event = jsonb_set(event, '{message}', ((event->'message') #- '{poll}' #- '{approval}' #- '{calendarEntry}' #- '{task}' #- '{chartProposal}' #- '{browserLogin}' #- '{summary}' #- '{secrets}') || jsonb_build_object(
         'body', '', 'deletedAt', $3::text, 'mentions', '[]'::jsonb, 'mentionsHere', false, 'mentionsRowboat', false))
       where space_id = $1 and event->>'type' = 'message' and event->'message'->>'id' = $2`,
      [spaceId, messageId, deletedAt],
    );
  }

  // --- reactions -------------------------------------------------------------

  async getReaction(
    spaceId: string,
    messageId: string,
    emoji: string,
    memberId: string,
  ): Promise<StoredReaction | undefined> {
    const rows = await this.sql.query<ReactionRow>(
      'select * from reactions where space_id = $1 and message_id = $2 and emoji = $3 and member_id = $4',
      [spaceId, messageId, emoji, memberId],
    );
    return rows[0] ? rowToReaction(rows[0]) : undefined;
  }

  async putReaction(reaction: StoredReaction): Promise<void> {
    await this.sql.query(
      `insert into reactions (space_id, message_id, emoji, member_id, attribution, at, stream_offset)
       values ($1, $2, $3, $4, $5::jsonb, $6, $7)
       on conflict (space_id, message_id, emoji, member_id) do update set attribution = excluded.attribution, at = excluded.at, stream_offset = excluded.stream_offset`,
      [reaction.spaceId, reaction.messageId, reaction.emoji, reaction.by.memberId, JSON.stringify(reaction.by), reaction.at, reaction.offset],
    );
  }

  async deleteReaction(spaceId: string, messageId: string, emoji: string, memberId: string): Promise<void> {
    await this.sql.query(
      'delete from reactions where space_id = $1 and message_id = $2 and emoji = $3 and member_id = $4',
      [spaceId, messageId, emoji, memberId],
    );
  }

  async listReactionsByMessage(spaceId: string, messageId: string): Promise<StoredReaction[]> {
    const rows = await this.sql.query<ReactionRow>(
      'select * from reactions where space_id = $1 and message_id = $2 order by at, member_id',
      [spaceId, messageId],
    );
    return rows.map(rowToReaction);
  }

  async listReactionsForMessages(spaceId: string, messageIds: string[]): Promise<StoredReaction[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.sql.query<ReactionRow>(
      `select * from reactions where space_id = $1 and message_id = any($2::text[]) order by at, member_id`,
      [spaceId, messageIds],
    );
    return rows.map(rowToReaction);
  }

  // --- link cards (migration 091) ----------------------------------------------

  async putLinkPreviews(spaceId: string, messageId: string, previews: LinkPreview[], at: string): Promise<void> {
    for (const preview of previews) {
      await this.sql.query(
        `insert into message_link_previews (space_id, message_id, url, preview, fetched_at) values ($1, $2, $3, $4::jsonb, $5)
         on conflict (space_id, message_id, url) do update set preview = excluded.preview, fetched_at = excluded.fetched_at`,
        [spaceId, messageId, preview.url, JSON.stringify(preview), at],
      );
    }
  }

  async listLinkPreviewsForMessages(spaceId: string, messageIds: string[]): Promise<Array<{ messageId: string; preview: LinkPreview }>> {
    if (messageIds.length === 0) return [];
    const rows = await this.sql.query<{ message_id: string; preview: LinkPreview }>(
      `select message_id, preview from message_link_previews where space_id = $1 and message_id = any($2::text[])`,
      [spaceId, messageIds],
    );
    return rows.map((r) => ({ messageId: r.message_id, preview: r.preview }));
  }

  // --- poll votes ------------------------------------------------------------

  async getPollVote(
    spaceId: string,
    messageId: string,
    answerId: number,
    memberId: string,
  ): Promise<StoredPollVote | undefined> {
    const rows = await this.sql.query<PollVoteRow>(
      'select * from poll_votes where space_id = $1 and message_id = $2 and answer_id = $3 and member_id = $4',
      [spaceId, messageId, answerId, memberId],
    );
    return rows[0] ? rowToPollVote(rows[0]) : undefined;
  }

  async putPollVote(vote: StoredPollVote): Promise<void> {
    await this.sql.query(
      `insert into poll_votes (space_id, message_id, answer_id, member_id, attribution, at)
       values ($1, $2, $3, $4, $5::jsonb, $6)
       on conflict (space_id, message_id, answer_id, member_id) do update set attribution = excluded.attribution, at = excluded.at`,
      [vote.spaceId, vote.messageId, vote.answerId, vote.by.memberId, JSON.stringify(vote.by), vote.at],
    );
  }

  async deletePollVote(spaceId: string, messageId: string, answerId: number, memberId: string): Promise<void> {
    await this.sql.query(
      'delete from poll_votes where space_id = $1 and message_id = $2 and answer_id = $3 and member_id = $4',
      [spaceId, messageId, answerId, memberId],
    );
  }

  async listPollVotesByMessage(spaceId: string, messageId: string): Promise<StoredPollVote[]> {
    const rows = await this.sql.query<PollVoteRow>(
      'select * from poll_votes where space_id = $1 and message_id = $2 order by at, member_id',
      [spaceId, messageId],
    );
    return rows.map(rowToPollVote);
  }

  async listPollVotesForMessages(spaceId: string, messageIds: string[]): Promise<StoredPollVote[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.sql.query<PollVoteRow>(
      `select * from poll_votes where space_id = $1 and message_id = any($2::text[]) order by at, member_id`,
      [spaceId, messageIds],
    );
    return rows.map(rowToPollVote);
  }

  async markPollEnded(spaceId: string, messageId: string, endedAt: string): Promise<void> {
    // The stored message event keeps its at-post poll — replay folds the
    // poll_ended event (nothing to redact, unlike deletion/editing).
    await this.sql.query(
      `update messages set poll = jsonb_set(poll, '{endedAt}', to_jsonb($3::text))
       where space_id = $1 and id = $2 and poll is not null`,
      [spaceId, messageId, endedAt],
    );
  }

  // --- invites ---------------------------------------------------------------

  async putInvite(invite: StoredInvite): Promise<void> {
    // The invite and its list in one transaction: an invite never exists
    // without the spaces it was made to list.
    const write = async () => {
      await this.sql.query(
        `insert into invites (token, org_id, created_by, created_at, expires_at, revoked, guest)
         values ($1, $2, $3, $4, $5, $6, $7)
         on conflict (token) do update set expires_at = excluded.expires_at, revoked = excluded.revoked`,
        [invite.token, this.orgId, invite.createdBy, invite.createdAt, invite.expiresAt ?? null, invite.revoked, invite.guest === true],
      );
      for (const [position, spaceId] of invite.spaceIds.entries()) {
        await this.sql.query(
          `insert into invite_spaces (token, space_id, position) values ($1, $2, $3) on conflict do nothing`,
          [invite.token, spaceId, position],
        );
      }
    };
    if (this.als.getStore()) await write();
    else await this.transaction(write);
  }

  async getInvite(token: string): Promise<StoredInvite | undefined> {
    // Org-scoped: another org's token is not_found here.
    const rows = await this.sql.query<{
      token: string;
      created_by: string;
      created_at: string;
      expires_at: string | null;
      revoked: boolean;
      guest: boolean;
      space_ids: string[];
    }>(
      `select i.token, i.created_by, i.created_at, i.expires_at, i.revoked, i.guest,
         coalesce(array(select l.space_id from invite_spaces l where l.token = i.token order by l.position, l.space_id), '{}') as space_ids
       from invites i where i.org_id = $1 and i.token = $2`,
      [this.orgId, token],
    );
    const r = rows[0];
    if (!r) return undefined;
    return {
      token: r.token,
      spaceIds: r.space_ids,
      createdBy: r.created_by,
      createdAt: r.created_at,
      ...(r.expires_at !== null ? { expiresAt: r.expires_at } : {}),
      revoked: r.revoked,
      ...(r.guest ? { guest: true } : {}),
    };
  }

  // --- event log -------------------------------------------------------------

  // --- read state ------------------------------------------------------------

  async getStreamReadMark(spaceId: string, memberId: string): Promise<number> {
    const rows = await this.sql.query<{ read_offset: number }>(
      'select read_offset from space_read_marks where space_id = $1 and member_id = $2',
      [spaceId, memberId],
    );
    return rows[0]?.read_offset ?? 0;
  }

  async advanceStreamReadMark(spaceId: string, memberId: string, offset: number, at: string): Promise<number> {
    const rows = await this.sql.query<{ read_offset: number }>(
      `insert into space_read_marks (space_id, member_id, read_offset, updated_at) values ($1, $2, $3, $4)
       on conflict (space_id, member_id) do update set
         read_offset = greatest(space_read_marks.read_offset, excluded.read_offset),
         updated_at = case when excluded.read_offset > space_read_marks.read_offset
                           then excluded.updated_at else space_read_marks.updated_at end
       returning read_offset`,
      [spaceId, memberId, offset, at],
    );
    return rows[0]!.read_offset;
  }

  async getThreadReadMark(spaceId: string, rootMessageId: string, memberId: string): Promise<ThreadReadMark | undefined> {
    const rows = await this.sql.query<{ following: boolean; unfollowed: boolean; read_offset: number }>(
      'select following, unfollowed, read_offset from thread_read_marks where space_id = $1 and root_message_id = $2 and member_id = $3',
      [spaceId, rootMessageId, memberId],
    );
    const r = rows[0];
    return r ? { following: r.following, unfollowed: r.unfollowed, readOffset: r.read_offset } : undefined;
  }

  async setThreadFollowing(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    following: boolean,
    at: string,
  ): Promise<ThreadReadMark> {
    // The bell on clears an unfollow (a thread you are belled on is in your world).
    const rows = await this.sql.query<{ following: boolean; unfollowed: boolean; read_offset: number }>(
      `insert into thread_read_marks (space_id, root_message_id, member_id, following, unfollowed, read_offset, updated_at)
       values ($1, $2, $3, $4, false, 0, $5)
       on conflict (space_id, root_message_id, member_id) do update set
         following = excluded.following,
         unfollowed = thread_read_marks.unfollowed and not excluded.following,
         updated_at = excluded.updated_at
       returning following, unfollowed, read_offset`,
      [spaceId, rootMessageId, memberId, following, at],
    );
    return { following: rows[0]!.following, unfollowed: rows[0]!.unfollowed, readOffset: rows[0]!.read_offset };
  }

  async setThreadFollowState(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    state: { following: boolean; unfollowed: boolean },
    at: string,
  ): Promise<ThreadReadMark> {
    const following = state.following && !state.unfollowed;
    const rows = await this.sql.query<{ following: boolean; unfollowed: boolean; read_offset: number }>(
      `insert into thread_read_marks (space_id, root_message_id, member_id, following, unfollowed, read_offset, updated_at)
       values ($1, $2, $3, $4, $5, 0, $6)
       on conflict (space_id, root_message_id, member_id) do update set
         following = excluded.following, unfollowed = excluded.unfollowed, updated_at = excluded.updated_at
       returning following, unfollowed, read_offset`,
      [spaceId, rootMessageId, memberId, following, state.unfollowed, at],
    );
    return { following: rows[0]!.following, unfollowed: rows[0]!.unfollowed, readOffset: rows[0]!.read_offset };
  }

  async listUnfollowedThreads(memberId: string, spaceIds: string[]): Promise<Array<{ spaceId: string; rootMessageId: string }>> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{ space_id: string; root_message_id: string }>(
      `select space_id, root_message_id from thread_read_marks
        where member_id = $1 and space_id = any($2::text[]) and unfollowed
        order by space_id, updated_at desc`,
      [memberId, spaceIds],
    );
    return rows.map((r) => ({ spaceId: r.space_id, rootMessageId: r.root_message_id }));
  }

  async advanceThreadReadMark(
    spaceId: string,
    rootMessageId: string,
    memberId: string,
    offset: number,
    at: string,
  ): Promise<number> {
    // An unfollowed thread takes a mark too (the row starts with following =
    // false); `following` is never touched here — setThreadFollowing owns it.
    const rows = await this.sql.query<{ read_offset: number }>(
      `insert into thread_read_marks (space_id, root_message_id, member_id, following, read_offset, updated_at)
       values ($1, $2, $3, false, $4, $5)
       on conflict (space_id, root_message_id, member_id) do update set
         read_offset = greatest(thread_read_marks.read_offset, excluded.read_offset),
         updated_at = case when excluded.read_offset > thread_read_marks.read_offset
                           then excluded.updated_at else thread_read_marks.updated_at end
       returning read_offset`,
      [spaceId, rootMessageId, memberId, offset, at],
    );
    return rows[0]!.read_offset;
  }

  async listUnreadSpaceCounts(memberId: string, spaceIds: string[]): Promise<UnreadSpaceRow[]> {
    if (spaceIds.length === 0) return [];
    // One statement for every space (2026-12-07): the per-space loop cost five
    // round trips a space, ~150ms for a member in 100 spaces on a local
    // database. Each lateral is the same indexed lookup the loop made.
    const rows = await this.sql.query<{
      space_id: string;
      head: number;
      read_offset: number;
      unread_roots: number;
      unread_root_mentions: number;
    }>(
      `select s.space_id, h.head, coalesce(rm.read_offset, 0) as read_offset,
              c.unread_roots, c.unread_root_mentions
         from unnest($1::text[]) with ordinality as s(space_id, ord)
         left join space_read_marks rm on rm.space_id = s.space_id and rm.member_id = $2
         cross join lateral (
           select coalesce(max(e.stream_offset), 0) as head from events e where e.space_id = s.space_id
         ) h
         cross join lateral (
           select count(*)::int as unread_roots,
                  count(*) filter (where m.mentions_here or m.mentions @> $3::jsonb)::int as unread_root_mentions
             from messages m
            where m.space_id = s.space_id and m.thread_root is null and m.deleted_at is null
              and m.stream_offset > coalesce(rm.read_offset, 0) and m.author_member_id <> $2
         ) c
        order by s.ord`,
      [spaceIds, memberId, JSON.stringify([memberId])],
    );
    return rows.map((r) => ({
      spaceId: r.space_id,
      head: r.head,
      readOffset: r.read_offset,
      unreadRoots: r.unread_roots,
      unreadRootMentions: r.unread_root_mentions,
    }));
  }

  // --- activity (2026-09-10) -------------------------------------------------
  // Two ordered queries — message kinds, then reactions — each cut to the
  // page size, merged and cut again: each source's top N contains the merged
  // top N. Kind and unread are computed in SQL so the filters page correctly.

  async listActivity(memberId: string, q: ActivityQuery): Promise<ActivityRow[]> {
    if (q.spaceIds.length === 0 || q.limit <= 0) return [];
    const kinds = q.kinds ? [...q.kinds] : null;
    const wantMessages = !kinds || kinds.some((k) => k !== 'reaction');
    const wantReactions = !kinds || kinds.includes('reaction');
    const out: ActivityRow[] = [];
    if (wantMessages) {
      const rows = await this.sql.query<MessageRow & { space_kind: string; kind: ActivityKind; unread: boolean }>(
        `select * from (
           select m.*, s.kind as space_kind,
                  case when m.mentions @> $2::jsonb then 'mention'
                       when m.mentions_here then 'here'
                       when s.kind = 'direct' then 'dm'
                       when m.thread_root is not null and t.following then 'reply'
                  end as kind,
                  case when m.thread_root is null then m.stream_offset > coalesce(r.read_offset, 0)
                       else m.stream_offset > coalesce(t.read_offset, 0) end as unread
             from messages m
             join spaces s on s.id = m.space_id
             left join space_read_marks r on r.space_id = m.space_id and r.member_id = $1
             left join thread_read_marks t on t.space_id = m.space_id and t.root_message_id = m.thread_root and t.member_id = $1
            where m.space_id = any($3::text[]) and m.deleted_at is null and m.author_member_id <> $1
         ) x
         where x.kind is not null
           and ($4::text[] is null or x.kind = any($4::text[]))
           and (not $5::boolean or x.unread)
           and ($6::text is null or x.posted_at < $6 or (x.posted_at = $6 and ('m:' || x.id) < $7))
         order by x.posted_at desc, x.id desc
         limit $8`,
        [memberId, JSON.stringify([memberId]), q.spaceIds, kinds, q.unreadOnly, q.before?.at ?? null, q.before?.id ?? null, q.limit],
      );
      for (const r of rows) {
        const message = rowToMessage(r);
        out.push({ id: `m:${message.id}`, kind: r.kind, spaceId: message.spaceId, message, actors: [message.author], at: message.postedAt, unread: r.unread });
      }
    }
    if (wantReactions) {
      const rows = await this.sql.query<{ space_id: string; message_id: string; emoji: string; at: string; actors: Attribution[]; unread: boolean }>(
        `select * from (
           select r.space_id, r.message_id, r.emoji, max(r.at) as at,
                  json_agg(r.attribution order by r.at desc) as actors,
                  bool_or(r.stream_offset > coalesce(case when m.thread_root is null
                    then (select read_offset from space_read_marks where space_id = r.space_id and member_id = $1)
                    else (select read_offset from thread_read_marks where space_id = r.space_id and root_message_id = m.thread_root and member_id = $1)
                  end, 0) and r.at > coalesce((select seen_at from activity_seen where org_id = $7 and member_id = $1), '')) as unread
             from reactions r
             join messages m on m.space_id = r.space_id and m.id = r.message_id
            where r.space_id = any($2::text[]) and r.member_id <> $1 and m.deleted_at is null and m.author_member_id = $1
            group by r.space_id, r.message_id, r.emoji
         ) x
         where (not $3::boolean or x.unread)
           and ($4::text is null or x.at < $4 or (x.at = $4 and ('r:' || x.message_id || ':' || x.emoji) < $5))
         order by x.at desc, x.message_id desc, x.emoji desc
         limit $6`,
        [memberId, q.spaceIds, q.unreadOnly, q.before?.at ?? null, q.before?.id ?? null, q.limit, this.orgId],
      );
      for (const r of rows) {
        const message = await this.getMessage(r.space_id, r.message_id);
        if (!message) continue;
        out.push({ id: `r:${r.message_id}:${r.emoji}`, kind: 'reaction', spaceId: r.space_id, message, actors: r.actors, emoji: r.emoji, at: r.at, unread: r.unread });
      }
    }
    return sortActivity(out).slice(0, q.limit);
  }

  async readAllThreads(memberId: string, spaceIds: string[], at: string): Promise<Array<{ spaceId: string; rootMessageId: string; readOffset: number }>> {
    if (spaceIds.length === 0) return [];
    // One statement: the threads with an Activity row for the member (the
    // same predicate listActivity uses, so the same indexes carry it), each
    // marked at its newest live reply. `following` is never touched.
    const rows = await this.sql.query<{ space_id: string; root_message_id: string; read_offset: number }>(
      `insert into thread_read_marks (space_id, root_message_id, member_id, following, read_offset, updated_at)
       select m.space_id, m.thread_root, $1, false, greatest(max(m.stream_offset), coalesce(r.last_reply_offset, 0)), $4
         from messages m
         join spaces s on s.id = m.space_id
         join messages r on r.space_id = m.space_id and r.id = m.thread_root
         left join thread_read_marks t on t.space_id = m.space_id and t.root_message_id = m.thread_root and t.member_id = $1
        where m.space_id = any($2::text[]) and m.thread_root is not null and m.deleted_at is null
          and m.author_member_id <> $1
          and (m.mentions @> $3::jsonb or m.mentions_here or s.kind = 'direct' or t.following)
        group by m.space_id, m.thread_root, r.last_reply_offset
       on conflict (space_id, root_message_id, member_id) do update set
         read_offset = excluded.read_offset, updated_at = excluded.updated_at
         where excluded.read_offset > thread_read_marks.read_offset
       returning space_id, root_message_id, read_offset`,
      [memberId, spaceIds, JSON.stringify([memberId]), at],
    );
    return rows.map((r) => ({ spaceId: r.space_id, rootMessageId: r.root_message_id, readOffset: r.read_offset }));
  }

  async getActivitySeenAt(memberId: string): Promise<string | undefined> {
    const rows = await this.sql.query<{ seen_at: string }>(
      'select seen_at from activity_seen where org_id = $1 and member_id = $2',
      [this.orgId, memberId],
    );
    return rows[0]?.seen_at;
  }

  async advanceActivitySeenAt(memberId: string, at: string): Promise<string> {
    const rows = await this.sql.query<{ seen_at: string }>(
      `insert into activity_seen (org_id, member_id, seen_at) values ($1, $2, $3)
       on conflict (org_id, member_id) do update set seen_at = greatest(activity_seen.seen_at, excluded.seen_at)
       returning seen_at`,
      [this.orgId, memberId, at],
    );
    return rows[0]!.seen_at;
  }

  async listThreadFollowers(spaceId: string, rootMessageId: string): Promise<string[]> {
    const rows = await this.sql.query<{ member_id: string }>(
      'select member_id from thread_read_marks where space_id = $1 and root_message_id = $2 and following',
      [spaceId, rootMessageId],
    );
    return rows.map((r) => r.member_id);
  }

  async listUnreadFollowedThreads(memberId: string, spaceIds: string[]): Promise<UnreadThreadRow[]> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{
      space_id: string;
      root_message_id: string;
      read_offset: number;
      last_reply_offset: number;
      unread_replies: number;
      unread_mentions: number;
    }>(
      `select t.space_id, t.root_message_id, t.read_offset, r.last_reply_offset, c.unread_replies, c.unread_mentions
         from thread_read_marks t
         join messages r on r.space_id = t.space_id and r.id = t.root_message_id
         cross join lateral (
           select count(*)::int as unread_replies,
                  count(*) filter (where m.mentions_here or m.mentions @> jsonb_build_array(t.member_id))::int as unread_mentions
             from messages m
            where m.space_id = t.space_id and m.thread_root = t.root_message_id
              and m.deleted_at is null and m.stream_offset > t.read_offset
              and m.author_member_id <> t.member_id
         ) c
        where t.space_id = any($1::text[]) and t.member_id = $2 and t.following
          and r.last_reply_offset is not null and r.last_reply_offset > t.read_offset
          and c.unread_replies > 0
        order by t.space_id, r.last_reply_offset desc`,
      [spaceIds, memberId],
    );
    return rows.map((r) => ({
      spaceId: r.space_id,
      rootMessageId: r.root_message_id,
      readOffset: r.read_offset,
      lastReplyOffset: r.last_reply_offset,
      unreadReplies: r.unread_replies,
      unreadMentions: r.unread_mentions,
    }));
  }

  async deleteReadMarks(spaceId: string, memberId: string): Promise<void> {
    await this.sql.query('delete from space_read_marks where space_id = $1 and member_id = $2', [spaceId, memberId]);
    await this.sql.query('delete from thread_read_marks where space_id = $1 and member_id = $2', [spaceId, memberId]);
  }

  // Backfill ledger: rides schema_migrations under a "backfill:" key, one row
  // per org (the schema ledger itself is deployment-wide).
  async backfillDone(id: string): Promise<boolean> {
    const rows = await this.sql.query<{ id: string }>('select id from schema_migrations where id = $1', [`backfill:${id}:${this.orgId}`]);
    return rows.length > 0;
  }

  async markBackfillDone(id: string, at: string): Promise<void> {
    await this.sql.query('insert into schema_migrations (id, applied_at) values ($1, $2) on conflict (id) do nothing', [`backfill:${id}:${this.orgId}`, at]);
  }

  async head(spaceId: string): Promise<number> {
    const rows = await this.sql.query<{ head: number }>(
      'select coalesce(max(stream_offset), 0) as head from events where space_id = $1',
      [spaceId],
    );
    return rows[0]?.head ?? 0;
  }

  async appendEvent(spaceId: string, stored: StoredEvent): Promise<void> {
    // The (space_id, stream_offset) primary key is the gap/duplicate guard —
    // the caller allocates head+1 inside the space lock.
    await this.sql.query(
      'insert into events (space_id, stream_offset, at, event) values ($1, $2, $3, $4::jsonb)',
      [spaceId, stored.offset, stored.at, JSON.stringify(stored.event)],
    );
  }

  async listEventsAfter(spaceId: string, afterOffset: number): Promise<StoredEvent[]> {
    const rows = await this.sql.query<{ stream_offset: number; at: string; event: StoredEvent['event'] }>(
      'select stream_offset, at, event from events where space_id = $1 and stream_offset > $2 order by stream_offset',
      [spaceId, afterOffset],
    );
    return rows.map((r) => ({ offset: r.stream_offset, at: r.at, event: r.event }));
  }

  // --- agent keys ------------------------------------------------------------

  async listAgents(ownerId: string | null): Promise<Member[]> {
    const rows = await this.sql.query<MemberRow>(
      `select id, display_name, title, avatar_url, role, kind, owner_id, agent_kind, agent_connection, agent_instance, personal, guest, super_agent, instructions, deactivated_at, removed_at, availability from members
       where org_id = $1 and kind = 'agent' and ($2::text is null or owner_id = $2)
       order by lower(display_name), id`,
      [this.orgId, ownerId],
    );
    return rows.map(rowToMember);
  }

  async putAgentKey(key: StoredAgentKey): Promise<void> {
    await this.sql.query(
      `insert into agent_keys (org_id, id, agent_id, hash, created_by, created_at) values ($1, $2, $3, $4, $5, $6)`,
      [this.orgId, key.id, key.agentId, key.hash, key.createdBy, key.createdAt],
    );
  }

  async getAgentKey(id: string): Promise<StoredAgentKey | undefined> {
    const rows = await this.sql.query<AgentKeyRow>('select * from agent_keys where org_id = $1 and id = $2', [this.orgId, id]);
    return rows[0] ? rowToAgentKey(rows[0]) : undefined;
  }

  async getAgentKeyByHash(hash: string): Promise<StoredAgentKey | undefined> {
    const rows = await this.sql.query<AgentKeyRow>('select * from agent_keys where org_id = $1 and hash = $2', [this.orgId, hash]);
    return rows[0] ? rowToAgentKey(rows[0]) : undefined;
  }

  async listAgentKeys(agentIds: string[]): Promise<AgentKey[]> {
    if (agentIds.length === 0) return [];
    const rows = await this.sql.query<AgentKeyRow>(
      'select * from agent_keys where org_id = $1 and agent_id = any($2::text[]) order by created_at, id',
      [this.orgId, agentIds],
    );
    return rows.map((r) => {
      const { hash: _hash, ...key } = rowToAgentKey(r);
      return key;
    });
  }

  async revokeAgentKey(id: string, at: string): Promise<void> {
    await this.sql.query('update agent_keys set revoked_at = coalesce(revoked_at, $3) where org_id = $1 and id = $2', [this.orgId, id, at]);
  }

  async touchAgentKey(id: string, at: string, since: string): Promise<void> {
    await this.sql.query(
      'update agent_keys set last_used_at = $3 where org_id = $1 and id = $2 and (last_used_at is null or last_used_at < $4)',
      [this.orgId, id, at, since],
    );
  }

  // --- invocations -------------------------------------------------------------

  async insertInvocation(invocation: Invocation, messageOffset: number): Promise<void> {
    await this.sql.query(
      `insert into invocations (org_id, id, agent_id, space_id, thread_root_id, message_id, message_offset, state, created_at, data)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
      [
        this.orgId,
        invocation.id,
        invocation.agentId,
        invocation.conversation.spaceId,
        invocation.conversation.threadRootId,
        invocation.trigger.messageId,
        messageOffset,
        invocation.state,
        invocation.createdAt,
        JSON.stringify(invocation),
      ],
    );
  }

  async putInvocation(invocation: Invocation): Promise<void> {
    await this.sql.query('update invocations set state = $3, data = $4 where org_id = $1 and id = $2', [
      this.orgId,
      invocation.id,
      invocation.state,
      JSON.stringify(invocation),
    ]);
  }

  async getInvocation(id: string): Promise<Invocation | undefined> {
    const rows = await this.sql.query<{ data: Invocation }>('select data from invocations where org_id = $1 and id = $2', [this.orgId, id]);
    return rows[0]?.data;
  }

  async listInvocationsForAgent(agentId: string, states: InvocationState[]): Promise<Invocation[]> {
    const rows = await this.sql.query<{ data: Invocation }>(
      'select data from invocations where org_id = $1 and agent_id = $2 and state = any($3::text[]) order by created_at, id',
      [this.orgId, agentId, states],
    );
    return rows.map((r) => r.data);
  }

  async listConversationInvocations(agentId: string, spaceId: string, threadRootId: string): Promise<Invocation[]> {
    const rows = await this.sql.query<{ data: Invocation }>(
      `select data from invocations
       where space_id = $1 and thread_root_id = $2 and org_id = $3 and agent_id = $4
       order by message_offset, id`,
      [spaceId, threadRootId, this.orgId, agentId],
    );
    return rows.map((r) => r.data);
  }

  // `updatedAt` is an ISO string in UTC, so it orders as text.
  async listSilentConversations(before: string): Promise<Array<{ agentId: string; spaceId: string; threadRootId: string }>> {
    const rows = await this.sql.query<{ agent_id: string; space_id: string; thread_root_id: string }>(
      `select distinct agent_id, space_id, thread_root_id
       from invocations turn
       where org_id = $1 and state = 'working' and data->>'updatedAt' < $2 and data->>'foldedAt' is null
         and exists (select 1 from invocations next
           where next.org_id = turn.org_id and next.agent_id = turn.agent_id and next.state = 'queued'
             and next.space_id = turn.space_id and next.thread_root_id = turn.thread_root_id)`,
      [this.orgId, before],
    );
    return rows.map((r) => ({ agentId: r.agent_id, spaceId: r.space_id, threadRootId: r.thread_root_id }));
  }

  async listSpaceInvocations(spaceId: string, threadRootId: string | null, limit: number): Promise<Invocation[]> {
    const rows = await this.sql.query<{ data: Invocation }>(
      `select data from invocations
       where space_id = $1 and org_id = $2 and ($3::text is null or thread_root_id = $3)
       order by message_offset desc, id desc limit $4`,
      [spaceId, this.orgId, threadRootId, limit],
    );
    return rows.map((r) => r.data);
  }

  // The invoker is the trigger message's author, kept in the object. `created_at` is an ISO string in UTC, so it orders as text.
  async countSpaceInvocations(spaceId: string, since: string): Promise<SpaceTeam['links']> {
    const rows = await this.sql.query<{ from_id: string; agent_id: string; count: number; last_at: string }>(
      `select data->'trigger'->>'authorId' as from_id, agent_id, count(*)::int as count, max(created_at) as last_at
       from invocations
       where space_id = $1 and org_id = $2 and created_at >= $3 and state <> 'refused'
       group by 1, 2
       order by count desc, from_id, agent_id`,
      [spaceId, this.orgId, since],
    );
    return rows.map((r) => ({ fromId: r.from_id, agentId: r.agent_id, count: r.count, lastAt: r.last_at }));
  }

  // --- approvals (spec §8 part 4, 2026-10-01) ------------------------------------

  async insertApproval(approval: Approval): Promise<void> {
    await this.sql.query(
      `insert into approvals (org_id, id, invocation_id, agent_id, space_id, message_id, request_key, state, applied, created_at, data)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        this.orgId,
        approval.id,
        approval.invocationId,
        approval.agentId,
        approval.conversation.spaceId,
        approval.messageId,
        approval.requestKey,
        approval.state,
        approval.appliedAt !== undefined,
        approval.createdAt,
        JSON.stringify(approval),
      ],
    );
  }

  async putApproval(approval: Approval): Promise<void> {
    await this.sql.query('update approvals set state = $3, applied = $4, data = $5 where org_id = $1 and id = $2', [
      this.orgId,
      approval.id,
      approval.state,
      approval.appliedAt !== undefined,
      JSON.stringify(approval),
    ]);
  }

  async getApproval(id: string): Promise<Approval | undefined> {
    const rows = await this.sql.query<{ data: Approval }>('select data from approvals where org_id = $1 and id = $2', [this.orgId, id]);
    return rows[0]?.data;
  }

  async getApprovalByRequest(invocationId: string, requestKey: string): Promise<Approval | undefined> {
    const rows = await this.sql.query<{ data: Approval }>(
      'select data from approvals where org_id = $1 and invocation_id = $2 and request_key = $3',
      [this.orgId, invocationId, requestKey],
    );
    return rows[0]?.data;
  }

  async listInvocationApprovals(invocationId: string, states: ApprovalState[]): Promise<Approval[]> {
    const rows = await this.sql.query<{ data: Approval }>(
      // A super agent's request is Harbor's to apply, not the connector's, and holds no turn (2026-11-02).
      `select data from approvals where org_id = $1 and invocation_id = $2 and state = any($3::text[]) and not (data ? 'action')
       order by created_at, id`,
      [this.orgId, invocationId, states],
    );
    return rows.map((r) => r.data);
  }

  async listUnappliedDecisions(agentId: string): Promise<Approval[]> {
    const rows = await this.sql.query<{ data: Approval }>(
      `select data from approvals where org_id = $1 and agent_id = $2 and state in ('allowed', 'denied') and not applied and not (data ? 'action')
       order by created_at, id`,
      [this.orgId, agentId],
    );
    return rows.map((r) => r.data);
  }

  async listApprovalsForMessages(spaceId: string, messageIds: string[]): Promise<Approval[]> {
    if (messageIds.length === 0) return [];
    const rows = await this.sql.query<{ data: Approval }>(
      'select data from approvals where space_id = $1 and org_id = $2 and message_id = any($3::text[])',
      [spaceId, this.orgId, messageIds],
    );
    return rows.map((r) => r.data);
  }

  // --- the space agents' check-ins (2026-12-24, "Home" in rowboat) ---

  async noteCheckInActivity(input: { spaceId: string; offset: number; dueAt: string; at: string }): Promise<void> {
    // One statement in the message's own transaction. A row that is already due keeps its time, so a burst of
    // messages is one check, a quarter of an hour after its first.
    await this.sql.query(
      `insert into space_agent_check_ins (org_id, space_id, due_at, since_offset, updated_at)
       values ($1, $2, $4, $3 - 1, $5)
       on conflict (space_id) do update set due_at = excluded.due_at, updated_at = excluded.updated_at
         where space_agent_check_ins.due_at is null`,
      [this.orgId, input.spaceId, input.offset, input.dueAt, input.at],
    );
  }
  async listDueCheckIns(now: string, lockedBefore: string, limit: number): Promise<Array<{ spaceId: string; dueAt: string }>> {
    const rows = await this.sql.query<{ space_id: string; due_at: string }>(
      `select space_id, due_at from space_agent_check_ins
       where org_id = $1 and due_at is not null and due_at <= $2 and (locked_at is null or locked_at < $3)
       order by due_at limit $4`,
      [this.orgId, now, lockedBefore, limit],
    );
    return rows.map((r) => ({ spaceId: r.space_id, dueAt: r.due_at }));
  }
  async claimCheckIn(input: { spaceId: string; expected: string; lockedBefore: string; at: string }): Promise<{ sinceOffset: number } | undefined> {
    const rows = await this.sql.query<{ since_offset: string | number }>(
      `update space_agent_check_ins set due_at = null, locked_at = $4, updated_at = $4
       where space_id = $1 and org_id = $5 and due_at = $2 and (locked_at is null or locked_at < $3)
       returning since_offset`,
      [input.spaceId, input.expected, input.lockedBefore, input.at, this.orgId],
    );
    return rows[0] ? { sinceOffset: Number(rows[0].since_offset) } : undefined;
  }
  async settleCheckIn(input: { spaceId: string; lockedAt: string; readTo?: number; at: string }): Promise<void> {
    await this.sql.query(
      `update space_agent_check_ins set locked_at = null, since_offset = greatest(since_offset, coalesce($3::bigint, since_offset)), updated_at = $4
       where space_id = $1 and org_id = $5 and locked_at = $2`,
      [input.spaceId, input.lockedAt, input.readTo ?? null, input.at, this.orgId],
    );
  }
  async getCheckIn(spaceId: string): Promise<{ dueAt?: string; sinceOffset: number; lockedAt?: string } | undefined> {
    const rows = await this.sql.query<{ due_at: string | null; since_offset: string | number; locked_at: string | null }>(
      'select due_at, since_offset, locked_at from space_agent_check_ins where space_id = $1 and org_id = $2',
      [spaceId, this.orgId],
    );
    const r = rows[0];
    return r ? { ...(r.due_at ? { dueAt: r.due_at } : {}), sinceOffset: Number(r.since_offset), ...(r.locked_at ? { lockedAt: r.locked_at } : {}) } : undefined;
  }

  // --- the space agent's wake-ups (2026-12-05; rules and runs since 2026-12-07) ---

  async putWakeUp(spaceId: string, entryId: string, nextRunAt: string | null, at: string): Promise<void> {
    await this.sql.query(
      `insert into space_agent_wake_ups (org_id, space_id, entry_id, next_run_at, updated_at) values ($1, $2, $3, $4, $5)
       on conflict (space_id, entry_id) do update set next_run_at = excluded.next_run_at, updated_at = excluded.updated_at`,
      [this.orgId, spaceId, entryId, nextRunAt, at],
    );
  }
  async deleteWakeUp(spaceId: string, entryId: string): Promise<void> {
    await this.sql.query('delete from space_agent_wake_ups where space_id = $1 and entry_id = $2', [spaceId, entryId]);
    // Runs not yet started go with it; one that ran stays as its record until the space goes.
    await this.sql.query(`delete from space_agent_wake_runs where space_id = $1 and entry_id = $2 and status = 'pending'`, [spaceId, entryId]);
  }
  async listDueWakeUps(now: string, limit: number): Promise<Array<{ spaceId: string; entryId: string; nextRunAt: string }>> {
    const rows = await this.sql.query<{ space_id: string; entry_id: string; next_run_at: string }>(
      `select w.space_id, w.entry_id, w.next_run_at from space_agent_wake_ups w join spaces s on s.id = w.space_id
       where w.org_id = $1 and w.next_run_at is not null and w.next_run_at <= $2 and s.agent_id is not null and not s.archived
       order by w.next_run_at limit $3`,
      [this.orgId, now, limit],
    );
    return rows.map((r) => ({ spaceId: r.space_id, entryId: r.entry_id, nextRunAt: r.next_run_at }));
  }
  async advanceWakeUp(input: { spaceId: string; entryId: string; expected: string; next: string | null; runId: string | null; at: string }): Promise<boolean> {
    const rows = await this.sql.query<{ taken: number }>(
      `with taken as (
         update space_agent_wake_ups set next_run_at = $4, updated_at = $6
         where space_id = $1 and entry_id = $2 and next_run_at = $3 returning 1
       ), run as (
         insert into space_agent_wake_runs (id, org_id, space_id, entry_id, scheduled_for, status, not_before, created_at, updated_at)
         select $5, $7, $1, $2, $3, 'pending', $6, $6, $6 from taken where $5::text is not null
         on conflict (space_id, entry_id, scheduled_for) do nothing
       )
       select count(*)::int as taken from taken`,
      [input.spaceId, input.entryId, input.expected, input.next, input.runId, input.at, this.orgId],
    );
    return (rows[0]?.taken ?? 0) > 0;
  }
  async claimWakeUpRun(workerId: string, now: string): Promise<StoredWakeUpRun | undefined> {
    const rows = await this.sql.query<{ id: string; space_id: string; entry_id: string; scheduled_for: string; attempts: number }>(
      `update space_agent_wake_runs set status = 'running', worker_id = $2, locked_at = $3, attempts = attempts + 1, updated_at = $3
       where id = (
         select r.id from space_agent_wake_runs r
         where r.org_id = $1 and r.status = 'pending' and r.not_before <= $3
           and not exists (select 1 from space_agent_wake_runs o where o.space_id = r.space_id and o.entry_id = r.entry_id and o.status = 'running')
         order by r.not_before, r.id limit 1 for update skip locked
       ) and status = 'pending'
       returning id, space_id, entry_id, scheduled_for, attempts`,
      [this.orgId, workerId, now],
    );
    const r = rows[0];
    return r ? { id: r.id, spaceId: r.space_id, entryId: r.entry_id, scheduledFor: r.scheduled_for, attempts: r.attempts } : undefined;
  }
  async settleWakeUpRun(id: string, patch: { status: WakeUpRunStatus; error?: string; turnId?: string; notBefore?: string }, at: string): Promise<void> {
    await this.sql.query(
      `update space_agent_wake_runs set status = $2, error = $3, turn_id = coalesce($4, turn_id), not_before = coalesce($5, not_before),
         worker_id = null, locked_at = null, updated_at = $6
       where id = $1 and org_id = $7`,
      [id, patch.status, patch.error ?? null, patch.turnId ?? null, patch.notBefore ?? null, at, this.orgId],
    );
  }
  async failStaleWakeUpRuns(lockedBefore: string, error: string, at: string): Promise<number> {
    const rows = await this.sql.query<{ id: string }>(
      `update space_agent_wake_runs set status = 'failed', error = $3, worker_id = null, locked_at = null, updated_at = $4
       where org_id = $1 and status = 'running' and locked_at < $2 returning id`,
      [this.orgId, lockedBefore, error, at],
    );
    return rows.length;
  }
  async listWakeUpStates(spaceId: string, entryIds: string[]): Promise<Map<string, WakeUpState>> {
    const states = new Map<string, WakeUpState>();
    if (entryIds.length === 0) return states;
    const rules = await this.sql.query<{ entry_id: string; next_run_at: string | null }>(
      'select entry_id, next_run_at from space_agent_wake_ups where space_id = $1 and entry_id = any($2::text[])',
      [spaceId, entryIds],
    );
    for (const r of rules) states.set(r.entry_id, r.next_run_at ? { nextRunAt: r.next_run_at } : {});
    const runs = await this.sql.query<{ entry_id: string; scheduled_for: string; status: WakeUpRunStatus; error: string | null; updated_at: string }>(
      `select distinct on (entry_id) entry_id, scheduled_for, status, error, updated_at from space_agent_wake_runs
       where space_id = $1 and entry_id = any($2::text[]) order by entry_id, scheduled_for desc`,
      [spaceId, entryIds],
    );
    for (const r of runs) {
      states.set(r.entry_id, { ...states.get(r.entry_id), lastRun: { scheduledFor: r.scheduled_for, status: r.status, ...(r.error ? { error: r.error } : {}), updatedAt: r.updated_at } });
    }
    return states;
  }

  // --- the space calendar (2026-11-28, "channel calendar" in rowboat) ------------

  async putCalendarEntry(entry: CalendarEntry): Promise<void> {
    await this.sql.query(
      `insert into calendar_entries (space_id, id, starts, ends, repeats, repeats_until, deleted, data)
       values ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
       on conflict (space_id, id) do update set
         starts = excluded.starts, ends = excluded.ends, repeats = excluded.repeats,
         repeats_until = excluded.repeats_until, deleted = excluded.deleted, data = excluded.data`,
      [
        entry.spaceId,
        entry.id,
        entry.start,
        // An entry with no end (2026-11-30) is over when it starts, as far as the range cut goes.
        entry.end ?? entry.start,
        entry.recurrence !== undefined,
        entry.recurrence?.until ?? null,
        entry.deletedAt !== undefined,
        JSON.stringify(entry),
      ],
    );
  }

  async getCalendarEntry(spaceId: string, id: string): Promise<CalendarEntry | undefined> {
    const rows = await this.sql.query<{ data: CalendarEntry }>('select data from calendar_entries where space_id = $1 and id = $2', [spaceId, id]);
    return rows[0]?.data;
  }

  async listCalendarEntries(spaceId: string, onOrAfter: string, before: string): Promise<CalendarEntry[]> {
    const rows = await this.sql.query<{ data: CalendarEntry }>(
      `select data from calendar_entries
       where space_id = $1 and not deleted and starts < $3
         and case when repeats then repeats_until is null or repeats_until >= $2 else ends >= $2 end
       order by starts, id`,
      [spaceId, onOrAfter, before],
    );
    return rows.map((r) => r.data);
  }

  async listCalendarEntriesIn(spaceIds: string[], onOrAfter: string, before: string): Promise<CalendarEntry[]> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{ data: CalendarEntry }>(
      `select data from calendar_entries
       where space_id = any($1::text[]) and not deleted and starts < $3
         and case when repeats then repeats_until is null or repeats_until >= $2 else ends >= $2 end
       order by starts, id`,
      [spaceIds, onOrAfter, before],
    );
    return rows.map((r) => r.data);
  }

  async listCalendarEntriesByIds(spaceId: string, ids: string[]): Promise<CalendarEntry[]> {
    if (ids.length === 0) return [];
    const rows = await this.sql.query<{ data: CalendarEntry }>('select data from calendar_entries where space_id = $1 and id = any($2::text[])', [spaceId, ids]);
    return rows.map((r) => r.data);
  }

  // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ----------------

  async putTask(task: Task): Promise<void> {
    await this.sql.query(
      `insert into tasks (space_id, id, status, assignee, reviewer, parent_space, parent_id, position, data)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb)
       on conflict (space_id, id) do update set
         status = excluded.status, assignee = excluded.assignee, reviewer = excluded.reviewer,
         parent_space = excluded.parent_space, parent_id = excluded.parent_id, position = excluded.position, data = excluded.data`,
      [task.spaceId, task.id, task.status, task.assignee ?? null, task.reviewer ?? null, task.parent?.spaceId ?? null, task.parent?.taskId ?? null, task.position ?? null, JSON.stringify(task)],
    );
  }

  async getTask(spaceId: string, id: string): Promise<Task | undefined> {
    const rows = await this.sql.query<{ data: Task }>('select data from tasks where space_id = $1 and id = $2', [spaceId, id]);
    return rows[0]?.data;
  }

  async listTasks(spaceId: string, filter: { statuses?: readonly TaskStatus[]; assignee?: string }, limit: number): Promise<Task[]> {
    const rows = await this.sql.query<{ data: Task }>(
      `select data from tasks
       where space_id = $1 and ($2::text[] is null or status = any($2::text[])) and ($3::text is null or assignee = $3)
       order by id desc limit $4`,
      [spaceId, filter.statuses ? [...filter.statuses] : null, filter.assignee ?? null, limit],
    );
    return rows.map((r) => r.data);
  }

  async listTasksByIds(spaceId: string, ids: string[]): Promise<Task[]> {
    if (ids.length === 0) return [];
    const rows = await this.sql.query<{ data: Task }>('select data from tasks where space_id = $1 and id = any($2::text[])', [spaceId, ids]);
    return rows.map((r) => r.data);
  }

  async listTaskChildren(parentSpaceId: string, parentTaskId: string, limit: number): Promise<Task[]> {
    // Org-scoped through the space, as getSpace is: another org's task can never name this one into view.
    const rows = await this.sql.query<{ data: Task }>(
      `select t.data from tasks t join spaces s on s.id = t.space_id
       where s.org_id = $1 and t.parent_space = $2 and t.parent_id = $3
       order by t.id limit $4`,
      [this.orgId, parentSpaceId, parentTaskId, limit],
    );
    return rows.map((r) => r.data);
  }

  async listTasksForMember(memberId: string, spaceIds: string[], limit: number): Promise<Task[]> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{ data: Task }>(
      `select data from tasks
       where space_id = any($2::text[])
         and ((assignee = $1 and status not in ('done', 'cancelled')) or (reviewer = $1 and status = 'in_review'))
       order by id desc limit $3`,
      [memberId, spaceIds, limit],
    );
    return rows.map((r) => r.data);
  }

  async listLiveTasks(spaceIds: string[], limit: number, finishedSince?: string): Promise<Task[]> {
    if (spaceIds.length === 0) return [];
    // When a task ended is `finishedAt` in its JSON; one finished before Harbor recorded that falls back to its
    // last change, as the app's Done log does. Every stamp is toISOString's, so text order is time order.
    const rows = await this.sql.query<{ data: Task }>(
      `select data from tasks
       where space_id = any($1::text[])
         and (status not in ('done', 'cancelled')
           or ($3::text is not null and coalesce(data->>'finishedAt', data->>'updatedAt', data->>'createdAt') >= $3))
       order by id desc limit $2`,
      [spaceIds, limit, finishedSince ?? null],
    );
    return rows.map((r) => r.data);
  }

  async listTasksByPositions(spaceId: string, positionIds: string[]): Promise<Task[]> {
    if (positionIds.length === 0) return [];
    const rows = await this.sql.query<{ data: Task }>('select data from tasks where space_id = $1 and position = any($2::text[]) order by id', [spaceId, positionIds]);
    return rows.map((r) => r.data);
  }

  async countLiveTasks(spaceIds: string[]): Promise<Map<string, number>> {
    const out = new Map<string, number>();
    if (spaceIds.length === 0) return out;
    const rows = await this.sql.query<{ space_id: string; n: string | number }>(
      `select space_id, count(*) as n from tasks where space_id = any($1::text[]) and status not in ('done', 'cancelled') group by space_id`,
      [spaceIds],
    );
    for (const r of rows) out.set(r.space_id, Number(r.n));
    return out;
  }

  async listLiveTasksWithPosition(spaceIds: string[], limit: number): Promise<Task[]> {
    if (spaceIds.length === 0) return [];
    const rows = await this.sql.query<{ data: Task }>(
      `select data from tasks
       where space_id = any($1::text[]) and position is not null and status not in ('done', 'cancelled')
       order by id desc limit $2`,
      [spaceIds, limit],
    );
    return rows.map((r) => r.data);
  }

  // --- the org chart (2026-12-01, "pods, org charts and tasks" in rowboat; positions and teams 2026-12-02) ---

  async listPositions(): Promise<StoredPosition[]> {
    const rows = await this.sql.query<PositionRow>('select id, reports_to, holder, data from positions where org_id = $1 order by id', [this.orgId]);
    return rows.map(rowToPosition);
  }

  async putPosition(position: StoredPosition): Promise<void> {
    const { id, reportsTo, holder, ...data } = position;
    await this.sql.query(
      `insert into positions (id, org_id, reports_to, holder, data) values ($1, $2, $3, $4, $5::jsonb)
       on conflict (id) do update set reports_to = excluded.reports_to, holder = excluded.holder, data = excluded.data`,
      [id, this.orgId, reportsTo ?? null, holder ?? null, JSON.stringify(data)],
    );
  }

  async deletePosition(id: string): Promise<void> {
    await this.sql.query('delete from positions where org_id = $1 and id = $2', [this.orgId, id]);
  }

  async listTeams(): Promise<StoredTeam[]> {
    // Org-scoped through the space, as getSpace is.
    const rows = await this.sql.query<TeamRow>('select t.id, t.head_id, t.space_id, t.data from teams t join spaces s on s.id = t.space_id where s.org_id = $1 order by t.id', [this.orgId]);
    return rows.map(rowToTeam);
  }

  async listTeamsIn(spaceId: string): Promise<StoredTeam[]> {
    const rows = await this.sql.query<TeamRow>('select t.id, t.head_id, t.space_id, t.data from teams t join spaces s on s.id = t.space_id where s.org_id = $1 and t.space_id = $2 order by t.id', [this.orgId, spaceId]);
    return rows.map(rowToTeam);
  }

  async putTeam(team: StoredTeam): Promise<void> {
    const { id, headId, spaceId, ...data } = team;
    await this.sql.query(
      `insert into teams (id, head_id, space_id, data) values ($1, $2, $3, $4::jsonb)
       on conflict (id) do update set space_id = excluded.space_id, data = excluded.data`,
      [id, headId, spaceId, JSON.stringify(data)],
    );
  }

  async deleteTeam(id: string): Promise<void> {
    await this.sql.query('delete from teams where id = $1', [id]);
  }

  async putChartProposal(proposal: ChartProposal): Promise<void> {
    await this.sql.query(
      `insert into chart_proposals (space_id, id, data) values ($1, $2, $3::jsonb)
       on conflict (space_id, id) do update set data = excluded.data`,
      [proposal.spaceId, proposal.id, JSON.stringify(proposal)],
    );
  }

  async getChartProposal(spaceId: string, id: string): Promise<ChartProposal | undefined> {
    const rows = await this.sql.query<{ data: ChartProposal }>('select data from chart_proposals where space_id = $1 and id = $2', [spaceId, id]);
    return rows[0]?.data;
  }

  async listChartProposalsByIds(spaceId: string, ids: string[]): Promise<ChartProposal[]> {
    if (ids.length === 0) return [];
    const rows = await this.sql.query<{ data: ChartProposal }>('select data from chart_proposals where space_id = $1 and id = any($2::text[])', [spaceId, ids]);
    return rows.map((r) => r.data);
  }

  async withChartLock<T>(fn: () => Promise<T>): Promise<T> {
    return this.db.withTransaction(async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', [`chart:${this.orgId}`]);
      return this.als.run(tx, fn);
    });
  }

  async lockSpaces(spaceIds: string[]): Promise<void> {
    // The same lock withSpaceLock takes, in one order for every chart change.
    for (const spaceId of [...new Set(spaceIds)].sort()) await this.sql.query('select pg_advisory_xact_lock(hashtext($1))', [spaceId]);
  }

  async getMessageHops(spaceId: string, messageId: string): Promise<number> {
    const rows = await this.sql.query<{ depth: number }>(
      'select depth from message_hops where space_id = $1 and message_id = $2',
      [spaceId, messageId],
    );
    return rows[0]?.depth ?? 0;
  }
  async putMessageHops(spaceId: string, messageId: string, depth: number): Promise<void> {
    await this.sql.query(
      `insert into message_hops (space_id, message_id, depth) values ($1, $2, $3)
       on conflict (space_id, message_id) do update set depth = excluded.depth`,
      [spaceId, messageId, depth],
    );
  }

  async sharesSharedSpace(a: string, b: string): Promise<boolean> {
    const rows = await this.sql.query<{ shares: boolean }>(
      `select exists (
         select 1 from memberships ma
         join memberships mb on mb.space_id = ma.space_id
         join spaces s on s.id = ma.space_id
         where s.org_id = $1 and s.kind = 'shared' and ma.member_id = $2 and mb.member_id = $3
       ) as shares`,
      [this.orgId, a, b],
    );
    return rows[0]?.shares === true;
  }

  async getAgentCapabilities(agentId: string): Promise<ConnectorCapabilities | undefined> {
    const rows = await this.sql.query<{ data: ConnectorCapabilities }>(
      'select data from agent_capabilities where org_id = $1 and agent_id = $2',
      [this.orgId, agentId],
    );
    return rows[0]?.data;
  }

  async getAgentOptionDefaults(agentId: string): Promise<InvocationOptionValues | undefined> {
    const rows = await this.sql.query<{ data: InvocationOptionValues }>(
      'select data from agent_option_defaults where org_id = $1 and agent_id = $2',
      [this.orgId, agentId],
    );
    return rows[0]?.data;
  }

  async putAgentOptionDefaults(agentId: string, defaults: InvocationOptionValues, by: string, at: string): Promise<void> {
    await this.sql.query(
      `insert into agent_option_defaults (org_id, agent_id, data, set_by, set_at) values ($1, $2, $3, $4, $5)
       on conflict (org_id, agent_id) do update set data = excluded.data, set_by = excluded.set_by, set_at = excluded.set_at`,
      [this.orgId, agentId, JSON.stringify(defaults), by, at],
    );
  }

  async putAgentCapabilities(agentId: string, capabilities: ConnectorCapabilities, at: string): Promise<void> {
    await this.sql.query(
      `insert into agent_capabilities (org_id, agent_id, data, updated_at) values ($1, $2, $3, $4)
       on conflict (org_id, agent_id) do update set data = excluded.data, updated_at = excluded.updated_at`,
      [this.orgId, agentId, JSON.stringify(capabilities), at],
    );
  }

  // --- connectors Harbor runs (spec §8 Connectors, 2026-09-30) ---

  async listAgentsByConnection(connections: readonly string[]): Promise<Member[]> {
    if (connections.length === 0) return [];
    const rows = await this.sql.query<MemberRow>(
      `select id, display_name, title, avatar_url, role, kind, owner_id, agent_kind, agent_connection, agent_instance, personal, guest, super_agent, instructions, deactivated_at, removed_at, availability from members
       where org_id = $1 and kind = 'agent' and deactivated_at is null and removed_at is null and agent_connection = any($2::text[]) order by id`,
      [this.orgId, [...connections]],
    );
    return rows.map(rowToMember);
  }
  async getAgentCredential(agentId: string): Promise<StoredAgentCredential | undefined> {
    const rows = await this.sql.query<AgentCredentialRow>(
      `select agent_id, sealed, sealed_scope, hint, set_by, set_at, rejected_at, rejected_reason from agent_connection_credentials
       where org_id = $1 and agent_id = $2`,
      [this.orgId, agentId],
    );
    return rows[0] ? rowToAgentCredential(rows[0]) : undefined;
  }
  async listAgentCredentials(agentIds: string[]): Promise<StoredAgentCredential[]> {
    if (agentIds.length === 0) return [];
    const rows = await this.sql.query<AgentCredentialRow>(
      `select agent_id, sealed, sealed_scope, hint, set_by, set_at, rejected_at, rejected_reason from agent_connection_credentials
       where org_id = $1 and agent_id = any($2::text[])`,
      [this.orgId, agentIds],
    );
    return rows.map(rowToAgentCredential);
  }
  async getAgentHook(agentId: string): Promise<StoredAgentHook | undefined> {
    return (await this.listAgentHooks([agentId]))[0];
  }
  async listAgentHooks(agentIds: string[]): Promise<StoredAgentHook[]> {
    if (agentIds.length === 0) return [];
    const rows = await this.sql.query<{ agent_id: string; token_hash: string; space_id: string; set_by: string; set_at: string }>(
      'select agent_id, token_hash, space_id, set_by, set_at from agent_hooks where org_id = $1 and agent_id = any($2::text[])',
      [this.orgId, agentIds],
    );
    return rows.map((r) => ({ agentId: r.agent_id, tokenHash: r.token_hash, spaceId: r.space_id, setBy: r.set_by, setAt: r.set_at }));
  }
  async putAgentHook(hook: StoredAgentHook): Promise<void> {
    await this.sql.query(
      `insert into agent_hooks (org_id, agent_id, token_hash, space_id, set_by, set_at) values ($1, $2, $3, $4, $5, $6)
       on conflict (org_id, agent_id) do update set token_hash = excluded.token_hash, space_id = excluded.space_id,
         set_by = excluded.set_by, set_at = excluded.set_at`,
      [this.orgId, hook.agentId, hook.tokenHash, hook.spaceId, hook.setBy, hook.setAt],
    );
  }
  async deleteAgentHook(agentId: string): Promise<void> {
    await this.sql.query('delete from agent_hooks where org_id = $1 and agent_id = $2', [this.orgId, agentId]);
  }
  private async agentSignalWhere(clause: string, value: string): Promise<StoredAgentSignal | undefined> {
    const rows = await this.sql.query<{ agent_id: string; token: string; created_at: string; polled_at: string | null; tested_at: string | null; test_answered_at: string | null }>(
      `select agent_id, token, created_at, polled_at, tested_at, test_answered_at from agent_signals where org_id = $1 and ${clause} = $2`,
      [this.orgId, value],
    );
    const r = rows[0];
    if (!r) return undefined;
    return {
      agentId: r.agent_id,
      token: r.token,
      createdAt: r.created_at,
      ...(r.polled_at !== null ? { polledAt: r.polled_at } : {}),
      ...(r.tested_at !== null ? { testedAt: r.tested_at } : {}),
      ...(r.test_answered_at !== null ? { testAnsweredAt: r.test_answered_at } : {}),
    };
  }
  getAgentSignal(agentId: string): Promise<StoredAgentSignal | undefined> {
    return this.agentSignalWhere('agent_id', agentId);
  }
  getAgentSignalByToken(token: string): Promise<StoredAgentSignal | undefined> {
    return this.agentSignalWhere('token', token);
  }
  async putAgentSignal(signal: StoredAgentSignal): Promise<void> {
    await this.sql.query(
      `insert into agent_signals (org_id, agent_id, token, created_at, polled_at, tested_at, test_answered_at) values ($1, $2, $3, $4, null, null, null)
       on conflict (org_id, agent_id) do update set token = excluded.token, created_at = excluded.created_at,
         polled_at = null, tested_at = null, test_answered_at = null`,
      [this.orgId, signal.agentId, signal.token, signal.createdAt],
    );
  }
  async touchAgentSignal(agentId: string, at: string, before: string): Promise<void> {
    await this.sql.query(
      'update agent_signals set polled_at = $3 where org_id = $1 and agent_id = $2 and (polled_at is null or polled_at < $4)',
      [this.orgId, agentId, at, before],
    );
  }
  async testAgentSignal(agentId: string, at: string): Promise<void> {
    await this.sql.query('update agent_signals set tested_at = $3, test_answered_at = null where org_id = $1 and agent_id = $2', [this.orgId, agentId, at]);
  }
  async answerAgentSignalTest(agentId: string, at: string): Promise<void> {
    await this.sql.query(
      'update agent_signals set test_answered_at = $3 where org_id = $1 and agent_id = $2 and tested_at is not null and test_answered_at is null',
      [this.orgId, agentId, at],
    );
  }
  async deleteAgentSignal(agentId: string): Promise<void> {
    await this.sql.query('delete from agent_signals where org_id = $1 and agent_id = $2', [this.orgId, agentId]);
  }
  async putAgentCredential(credential: StoredAgentCredential): Promise<void> {
    await this.sql.query(
      `insert into agent_connection_credentials (org_id, agent_id, sealed, hint, set_by, set_at, sealed_scope) values ($1, $2, $3, $4, $5, $6, $1)
       on conflict (org_id, agent_id) do update set sealed_scope = excluded.sealed_scope, sealed = excluded.sealed, hint = excluded.hint, set_by = excluded.set_by,
         set_at = excluded.set_at, rejected_at = null, rejected_reason = null`,
      [this.orgId, credential.agentId, credential.sealed, credential.hint, credential.setBy, credential.setAt],
    );
  }
  async rejectAgentCredential(agentId: string, at: string, reason: string): Promise<boolean> {
    const rows = await this.sql.query<{ agent_id: string }>(
      `update agent_connection_credentials set rejected_at = $3, rejected_reason = $4
       where org_id = $1 and agent_id = $2 and rejected_at is null returning agent_id`,
      [this.orgId, agentId, at, reason.slice(0, 280)],
    );
    return rows.length > 0;
  }
  async getConnectionThread(agentId: string, spaceId: string, threadRootId: string): Promise<unknown | undefined> {
    const rows = await this.sql.query<{ data: unknown }>(
      'select data from agent_connection_threads where org_id = $1 and agent_id = $2 and space_id = $3 and thread_root_id = $4',
      [this.orgId, agentId, spaceId, threadRootId],
    );
    return rows[0]?.data;
  }
  async putConnectionThread(agentId: string, spaceId: string, threadRootId: string, data: unknown, at: string): Promise<void> {
    await this.sql.query(
      `insert into agent_connection_threads (org_id, agent_id, space_id, thread_root_id, data, updated_at) values ($1, $2, $3, $4, $5, $6)
       on conflict (org_id, agent_id, space_id, thread_root_id) do update set data = excluded.data, updated_at = excluded.updated_at`,
      [this.orgId, agentId, spaceId, threadRootId, JSON.stringify(data), at],
    );
  }
  async findConnectionWorkspace(workspaceId: string): Promise<string[]> {
    const rows = await this.sql.query<{ agent_id: string }>(
      `select distinct agent_id from agent_connection_threads where org_id = $1 and data ? 'workspaceId' and data->>'workspaceId' = $2`,
      [this.orgId, workspaceId],
    );
    return rows.map((r) => r.agent_id);
  }
  // --- the space agent's turns (spec §8 The space agent, 2026-12-02) -------------
  async createAgentTurn(spaceId: string, turnId: string, event: unknown): Promise<boolean> {
    const rows = await this.sql.query<{ turn_id: string }>(
      `insert into space_agent_turns (org_id, space_id, turn_id, seq, event) values ($1, $2, $3, 0, $4)
       on conflict (org_id, turn_id, seq) do nothing returning turn_id`,
      [this.orgId, spaceId, turnId, JSON.stringify(event)],
    );
    return rows.length > 0;
  }
  async readAgentTurn(turnId: string): Promise<unknown[]> {
    const rows = await this.sql.query<{ event: unknown }>('select event from space_agent_turns where org_id = $1 and turn_id = $2 order by seq', [this.orgId, turnId]);
    return rows.map((r) => r.event);
  }
  async appendAgentTurn(turnId: string, events: unknown[]): Promise<boolean> {
    if (events.length === 0) return true;
    // One statement: the next positions follow the turn's last, in the turn's own space. No rows = no such turn.
    const rows = await this.sql.query<{ seq: number }>(
      `insert into space_agent_turns (org_id, space_id, turn_id, seq, event)
       select $1, t.space_id, $2, t.last + e.ord, e.event
       from (select space_id, max(seq) as last from space_agent_turns where org_id = $1 and turn_id = $2 group by space_id) t,
            jsonb_array_elements($3::jsonb) with ordinality as e(event, ord)
       returning seq`,
      [this.orgId, turnId, JSON.stringify(events)],
    );
    return rows.length > 0;
  }
  async deleteAgentTurn(turnId: string): Promise<void> {
    await this.sql.query('delete from space_agent_turns where org_id = $1 and turn_id = $2', [this.orgId, turnId]);
  }
  async getAgentHosting(agentId: string): Promise<StoredAgentHosting | undefined> {
    const rows = await this.sql.query<AgentHostingRow>(`select ${HOSTING_COLUMNS} from agent_hosting where org_id = $1 and agent_id = $2`, [this.orgId, agentId]);
    return rows[0] ? rowToAgentHosting(rows[0]) : undefined;
  }
  async getHosting(id: string): Promise<StoredAgentHosting | undefined> {
    const rows = await this.sql.query<AgentHostingRow>(`select ${HOSTING_COLUMNS} from agent_hosting where org_id = $1 and id = $2`, [this.orgId, id]);
    return rows[0] ? rowToAgentHosting(rows[0]) : undefined;
  }
  async listAgentHostings(agentIds: string[]): Promise<StoredAgentHosting[]> {
    if (agentIds.length === 0) return [];
    const rows = await this.sql.query<AgentHostingRow>(
      `select ${HOSTING_COLUMNS} from agent_hosting where org_id = $1 and agent_id = any($2::text[]) order by created_at`,
      [this.orgId, agentIds],
    );
    return rows.map(rowToAgentHosting);
  }
  async listHostingsByStatus(statuses: readonly string[]): Promise<StoredAgentHosting[]> {
    if (statuses.length === 0) return [];
    const rows = await this.sql.query<AgentHostingRow>(
      `select ${HOSTING_COLUMNS} from agent_hosting where org_id = $1 and status = any($2::text[]) order by created_at`,
      [this.orgId, [...statuses]],
    );
    return rows.map(rowToAgentHosting);
  }
  async putHosting(h: StoredAgentHosting): Promise<void> {
    await this.sql.query(
      `insert into agent_hosting (org_id, id, agent_id, provider, status, external_id, external_user_id, kind, display_name, error, created_by, created_at, updated_at,
         funding, trial_ends_at, trial_closed_at, trial_closed_reason, llm_provider, llm_key_hint, llm_model, llm_set_by, llm_set_at, requested_by, billing_customer)
       values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24)
       on conflict (org_id, id) do update set agent_id = excluded.agent_id, status = excluded.status, external_id = excluded.external_id,
         display_name = excluded.display_name, error = excluded.error, updated_at = excluded.updated_at,
         funding = excluded.funding, trial_ends_at = excluded.trial_ends_at, trial_closed_at = excluded.trial_closed_at, trial_closed_reason = excluded.trial_closed_reason,
         llm_provider = excluded.llm_provider, llm_key_hint = excluded.llm_key_hint, llm_model = excluded.llm_model, llm_set_by = excluded.llm_set_by, llm_set_at = excluded.llm_set_at,
         billing_customer = excluded.billing_customer`,
      [
        this.orgId, h.id, h.agentId ?? null, h.provider, h.status, h.externalId ?? null, h.externalUserId, h.kind, h.displayName, h.error ?? null, h.createdBy, h.createdAt, h.updatedAt,
        h.funding, h.trial?.endsAt ?? null, h.trial?.closedAt ?? null, h.trial?.closedReason ?? null, h.llm?.provider ?? null, h.llm?.keyHint ?? null, h.llm?.model ?? null, h.llm?.setBy ?? null, h.llm?.setAt ?? null,
        h.requestedBy ?? null, h.billingCustomer ?? null,
      ],
    );
  }
  async getConnectorKey(agentId: string): Promise<{ keyId: string; sealed: string; sealedScope: string } | undefined> {
    const rows = await this.sql.query<{ key_id: string; sealed: string; sealed_scope: string }>(
      'select key_id, sealed, sealed_scope from agent_connector_keys where org_id = $1 and agent_id = $2',
      [this.orgId, agentId],
    );
    return rows[0] ? { keyId: rows[0].key_id, sealed: rows[0].sealed, sealedScope: rows[0].sealed_scope } : undefined;
  }
  async putConnectorKey(agentId: string, keyId: string, sealed: string, at: string): Promise<void> {
    await this.sql.query(
      `insert into agent_connector_keys (org_id, agent_id, key_id, sealed, created_at, sealed_scope) values ($1, $2, $3, $4, $5, $1)
       on conflict (org_id, agent_id) do update set sealed_scope = excluded.sealed_scope, key_id = excluded.key_id, sealed = excluded.sealed, created_at = excluded.created_at`,
      [this.orgId, agentId, keyId, sealed, at],
    );
  }

  // A range scan on the primary key, filtered in the row. Unindexed on
  // purpose (2026-09-29): a page's range is small unless its window spans a
  // long, reply-heavy stretch; the trigger for a partial index on the type is
  // a slow stream load.
  async listMembershipEvents(spaceId: string, afterOffset: number, upToOffset: number | null): Promise<StoredEvent[]> {
    const rows = await this.sql.query<{ stream_offset: number; at: string; event: StoredEvent['event'] }>(
      `select stream_offset, at, event from events
       where space_id = $1 and stream_offset > $2 and ($3::int is null or stream_offset <= $3)
         and event->>'type' = 'membership'
       order by stream_offset`,
      [spaceId, afterOffset, upToOffset],
    );
    return rows.map((r) => ({ offset: r.stream_offset, at: r.at, event: r.event }));
  }
}

/** An app joined to its newest version (`l_`) and the one turned on (`e_`, all null when none is). */
type AppVersionCols<P extends string> = {
  [K in `${P}_version`]: number | string | null;
} & { [K in `${P}_name` | `${P}_description` | `${P}_icon` | `${P}_at`]: string | null } & { [K in `${P}_tools`]: string[] | null } & { [K in `${P}_by`]: Attribution | null };
type AppRow = { id: string; created_by: string; created_at: string; enabled_by: string | null; enabled_at: string | null } & AppVersionCols<'l'> & AppVersionCols<'e'>;
