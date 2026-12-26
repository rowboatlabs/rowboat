import { SlackSuggestion, ReviewSlackSuggestion, SlackPeoplePreview, SlackProfileLink, LinkSlackProfileInput, StartSlackImportInput, SlackImportJob, SlackImportPreview, SlackPreviewInput, Availability } from '@rowboat/spaces-protocol';
import { z } from 'zod';
import { UseCase } from './analytics.js';
import { DeckOutline, DeckOutlineSlide, EditSlideRequest, GenerateDeckOutlineRequest, GenerateSlideRequest } from './deck.js';
import { RelPath, Encoding, Stat, DirEntry, ReaddirOptions, ReadFileResult, WorkspaceChangeEvent, WriteFileOptions, WriteFileResult, RemoveOptions } from './workspace.js';
import { ListToolsResponse } from './mcp.js';
import { LlmProvider, ModelRef, ModelSelection, ReasoningEffort } from './models.js';
import { HuddleSummary, HuddleToolEvent, HuddleTurnRequest, HuddleTurnResult, HuddleWindowPayload } from './huddle.js';
import { AgentScheduleConfig, AgentScheduleEntry } from './agent-schedule.js';
import { AgentScheduleState } from './agent-schedule-state.js';
import { ServiceEvent } from './service-events.js';
import { LiveNoteAgentEvent, LiveNoteSchema } from './live-note.js';
import { NoteIndexCursor, NoteIndexDelta } from './note-index.js';
import { NoteReferences } from './note-references.js';
import { TodoChatBubbleSchema, TodoEvent, TodoItemSchema, TodoListSchema } from './todo.js';
import { HomeThreadSchema } from './home-threads.js';
import {
    BackgroundTaskAgentEvent,
    BackgroundTaskSchema,
    BackgroundTaskSummarySchema,
    TriggersSchema,
} from './background-task.js';
import { UserMessage } from './message.js';
import { RequestedAgent, type TurnBusEvent, type TurnEvent } from './turns.js';
import type { QueuedSessionMessage, SessionBusEvent, SessionIndexEntry, SessionState } from './sessions.js';
import { RowboatApiConfig } from './rowboat-account.js';
import { RecommendationRowSchema, RecommendationSlot } from './recommendation-update.js';
import { ZListToolkitsResponse } from './composio.js';
import { AutoRouteDecision, AutoRouteRequest } from './auto-route.js';
import { FindRequest, FindResult } from './find.js';
import { AppSummarySchema, RegistryRecordSchema, RowboatAppManifestSchema } from './rowboat-app.js';
import { BrowserStateSchema, DisplayMediaRequestSchema, HttpAuthRequestSchema } from './browser-control.js';
import { BillingInfoSchema } from './billing.js';
import { CreditActivatedEventSchema, CreditsStateSchema, ReferralClaimResultSchema } from './credits.js';
import { EmailSnippetSchema, GmailThreadSchema } from './blocks.js';
import { EmailSplitSchema } from './email-splits.js';
import { PermissionDecision, ApprovalPolicy, CodingAgent, type CodeRunFeedEvent } from './code-mode.js';
import { NotificationSettingsSchema } from './notification-settings.js';
import { SidebarSectionIdSchema, SidebarSectionsSchema } from './sidebar-sections.js';
import { TurnLimitsSettingsSchema } from './turn-limits.js';
import { RetentionSettingsSchema, RetentionSettingsUpdateSchema } from './retention.js';
import { CodeProject, CodeSession, CodeSessionStatus, GitRepoInfo, GitStatusFile, CodeAgentModelOptions } from './code-sessions.js';
import { ChannelsConfig, ChannelsStatus } from './channels.js';
import {
    SpacesOrgSummary,
    type SpacesAssetEntry,
    type SpacesBusEvent,
    type SpacesManageTopicAction,
    type SpacesCalendarWrite,
    type SpacesTaskList,
    type SpacesTaskWrite,
    type SpacesChartApplied,
    type SpacesChartProposed,
    type SpacesPostResult,
  SpacesCreateInput,
  SpacesProposeInput,
    type SpacesStreamPage,
    type SpacesThreadPage,
} from './spaces.js';
import type * as SpacesTypes from './spaces.js';

// ============================================================================
// Runtime Validation Schemas (Single Source of Truth)
// ============================================================================

// Everything the in-app composer's onSubmit carries, so a bar question
// behaves exactly like a composer message: mentions and attachments flow
// into the turn, and the per-turn config (search/code/permissions) plus the
// bar's model/effort picks are applied by the app window before submitting.
const QuickAskSubmitPayload = z.object({
  text: z.string(),
  // The composer's @ picks — knowledge files, plus the Spaces objects
  // (shared spaces, people) the message names. Mirrors the renderer's
  // Mention union (prompt-input.tsx).
  mentions: z
    .array(
      z.discriminatedUnion('kind', [
        z.object({
          kind: z.literal('file'),
          id: z.string(),
          path: z.string(),
          displayName: z.string(),
          lineNumber: z.number().optional(),
        }),
        z.object({
          kind: z.literal('space'),
          id: z.string(),
          orgId: z.string(),
          orgName: z.string(),
          spaceId: z.string(),
          displayName: z.string(),
        }),
        z.object({
          kind: z.literal('board'),
          id: z.string(),
          orgId: z.string(),
          orgName: z.string(),
          spaceId: z.string(),
          spaceName: z.string(),
          assetId: z.string(),
          path: z.string(),
          displayName: z.string(),
        }),
        z.object({
          kind: z.literal('member'),
          id: z.string(),
          orgId: z.string(),
          orgName: z.string(),
          memberId: z.string(),
          displayName: z.string(),
        }),
      ]),
    )
    .optional(),
  attachments: z
    .array(
      z.object({
        id: z.string(),
        path: z.string(),
        filename: z.string(),
        mimeType: z.string(),
        isImage: z.boolean(),
        size: z.number(),
        thumbnailUrl: z.string().optional(),
      }),
    )
    .optional(),
  searchEnabled: z.boolean().optional(),
  codeMode: z.enum(['claude', 'codex']).optional(),
  permissionMode: z.enum(['manual', 'auto']).optional(),
  model: ModelRef.nullable().optional(),
  reasoningEffort: ReasoningEffort.nullable().optional(),
});

// Which chat the bar's submits land in (title shown as the bar's
// destination chip) plus recents for its switcher — pushed by the app
// window whenever tabs/runs change.
const QuickAskChatContext = z.object({
  activeRunId: z.string().nullable(),
  activeTitle: z.string().nullable(),
  recent: z.array(z.object({ id: z.string(), title: z.string() })),
});

const KnowledgeSourceScopeSchema = z.object({
  type: z.string(),
  id: z.string(),
  name: z.string().optional(),
  workspaceUrl: z.string().optional(),
});

// Mirrors AgentSlackErrorKind in @x/core/slack/agent-slack-exec. Kept as a
// standalone enum so the renderer can branch on failure cause without
// importing core.
const SlackErrorKindSchema = z.enum([
  'not_installed', 'timeout', 'parse_error',
  'not_authed', 'rate_limited', 'network', 'bad_channel', 'unknown',
]);

const KnowledgeSourceConfigSchema = z.object({
  id: z.string(),
  provider: z.enum(['gmail', 'meeting', 'voice_memo', 'slack', 'spaces', 'github', 'linear']),
  enabled: z.boolean(),
  artifactDir: z.string(),
  syncMode: z.enum(['file', 'poll', 'event', 'manual']).default('file'),
  intervalMs: z.number().int().positive().optional(),
  scopes: z.array(KnowledgeSourceScopeSchema).default([]),
  instructions: z.string().optional(),
  filters: z.record(z.string(), z.unknown()).optional(),
});

// Lifecycle of the client auto-updater (apps/main/src/updater.ts).
// - disabled: dev build — the updater never initializes
// - unsupported: platform can't auto-update (`reason` says why)
// - ready: an update is downloaded and installed; restart switches to it
const UpdaterStatusSchema = z.object({
  state: z.enum(['disabled', 'unsupported', 'idle', 'checking', 'downloading', 'ready', 'error']),
  version: z.string(),
  reason: z.enum(['dev', 'platform', 'not-in-applications']).optional(),
  newVersion: z.string().optional(),
  // Markdown body of the staged update's GitHub release, when known — the
  // restart card renders it verbatim.
  releaseNotes: z.string().optional(),
  error: z.string().optional(),
  lastCheckedAt: z.number().optional(),
});

// Follow-up reminders: `no_reply` only if nobody else writes first.
const ReminderTrigger = z.enum(['no_reply', 'always']);

// One email to send: gmail:sendReply's request, and what gmail:scheduleSend
// queues to send later.
const SendReplyRequest = z.object({
  threadId: z.string().min(1).optional(),
  to: z.string().min(1),
  cc: z.string().optional(),
  bcc: z.string().optional(),
  subject: z.string(),
  bodyHtml: z.string(),
  bodyText: z.string(),
  inReplyTo: z.string().optional(),
  references: z.string().optional(),
  attachments: z
    .array(
      z.object({
        filename: z.string(),
        mimeType: z.string(),
        contentBase64: z.string(),
      }),
    )
    .optional(),
});

// One queued send as the outbox view and the thread show it (no attachment bytes).
const OutboxItemInfo = z.object({
  queueId: z.string(),
  threadId: z.string().optional(),
  to: z.string(),
  cc: z.string().optional(),
  subject: z.string(),
  bodyHtml: z.string(),
  bodyText: z.string(),
  attachmentCount: z.number(),
  queuedAt: z.string(),
  attempts: z.number(),
  lastError: z.string().optional(),
  lastErrorKind: z.enum(['offline', 'transient', 'ambiguous', 'permanent']).optional(),
  status: z.enum(['queued', 'sending', 'failed', 'editing']),
  nextAttemptAt: z.string(),
});

export const ipcSchemas = {
  'app:getVersions': {
    req: z.null(),
    res: z.object({
      chrome: z.string(),
      node: z.string(),
      electron: z.string(),
    }),
  },
  'analytics:bootstrap': {
    req: z.null(),
    res: z.object({
      installationId: z.string(),
      apiUrl: z.string(),
      appVersion: z.string(),
      telemetryOptOut: z.boolean().optional(),
    }),
  },
  'workspace:getRoot': {
    req: z.null(),
    res: z.object({
      root: z.string(),
    }),
  },
  'workspace:exists': {
    req: z.object({
      path: RelPath,
    }),
    res: z.object({
      exists: z.boolean(),
    }),
  },
  'workspace:stat': {
    req: z.object({
      path: RelPath,
    }),
    res: Stat,
  },
  'workspace:readdir': {
    req: z.object({
      path: z.string(), // Empty string allowed for root directory
      opts: ReaddirOptions.optional(),
    }),
    res: z.array(DirEntry),
  },
  'workspace:readFile': {
    req: z.object({
      path: RelPath,
      encoding: Encoding.optional(),
    }),
    res: ReadFileResult,
  },
  'workspace:writeFile': {
    req: z.object({
      path: RelPath,
      data: z.string(),
      opts: WriteFileOptions.optional(),
    }),
    res: WriteFileResult,
  },
  'workspace:mkdir': {
    req: z.object({
      path: RelPath,
      recursive: z.boolean().optional(),
    }),
    res: z.object({
      ok: z.literal(true),
    }),
  },
  'workspace:rename': {
    req: z.object({
      from: RelPath,
      to: RelPath,
      overwrite: z.boolean().optional(),
    }),
    res: z.object({
      ok: z.literal(true),
    }),
  },
  'workspace:copy': {
    req: z.object({
      from: RelPath,
      to: RelPath,
      overwrite: z.boolean().optional(),
    }),
    res: z.object({
      ok: z.literal(true),
    }),
  },
  'workspace:remove': {
    req: z.object({
      path: RelPath,
      opts: RemoveOptions.optional(),
    }),
    res: z.object({
      ok: z.literal(true),
    }),
  },
  // Pick an image from disk for insertion into a document. Returns the bytes
  // rather than a path: the renderer holds them in its edit set until save.
  'workspace:pickImage': {
    req: z.object({}),
    res: z.object({
      picked: z.boolean(),
      name: z.string().optional(),
      /** Lowercase extension without the dot. */
      ext: z.string().optional(),
      dataBase64: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  // Copy a workspace file OUT to a user-chosen location. The destination comes
  // from the OS save dialog, which is also what confirms any overwrite.
  'workspace:exportCopy': {
    req: z.object({
      path: RelPath,
      // The name the save dialog suggests, when the file on disk carries a
      // prefix the user never chose (email attachments, 2026-12-19).
      name: z.string().optional(),
    }),
    res: z.object({
      saved: z.boolean(),
      dest: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  // Copy several workspace files OUT into one folder the user picks, each
  // under its own name; a name already taken there gets " (2)" (the email
  // reader's "Save all attachments", 2026-12-19).
  'workspace:exportCopies': {
    req: z.object({
      files: z.array(z.object({ path: RelPath, name: z.string().min(1) })).min(1),
      title: z.string().optional(),
    }),
    res: z.object({
      saved: z.number(),
      dest: z.string().optional(),
      errors: z.array(z.string()),
    }),
  },
  'workspace:didChange': {
    req: WorkspaceChangeEvent,
    res: z.null(),
  },
  // One-shot deck outline generation for the AI deck builder. Soft errors,
  // like workspace:exportCopy: failures come back as { error } rather than a
  // rejected invoke.
  'deck:generateOutline': {
    req: GenerateDeckOutlineRequest,
    res: z.object({
      outline: DeckOutline.optional(),
      error: z.string().optional(),
    }),
  },
  // Generate ONE slide to insert into an existing deck (Gamma's sparkle).
  // Soft errors like the outline channel: failures come back as { error }.
  'deck:generateSlide': {
    req: GenerateSlideRequest,
    res: z.object({
      slide: DeckOutlineSlide.optional(),
      error: z.string().optional(),
    }),
  },
  // Apply an instruction to ONE existing slide; the response is the slide
  // AFTER the edit, in the same outline schema. Soft errors as above.
  'deck:editSlide': {
    req: EditSlideRequest,
    res: z.object({
      slide: DeckOutlineSlide.optional(),
      error: z.string().optional(),
    }),
  },
  'gmail:getImportant': {
    req: z.object({
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
    }),
    res: z.object({
      threads: z.array(GmailThreadSchema),
      nextCursor: z.string().nullable(),
      categoryCounts: z.record(z.string(), z.number()).optional(),
      // Unread VIP threads across the whole section (core email/vip.ts).
      vipUnreadIds: z.array(z.string()).optional(),
      // Unread ids per custom split, across the whole inbox (core email/splits.ts).
      splitUnreadIds: z.record(z.string(), z.array(z.string())).optional(),
    }),
  },
  'gmail:getEverythingElse': {
    req: z.object({
      cursor: z.string().optional(),
      limit: z.number().int().min(1).max(100).optional(),
      // Restrict to one category (filter pills). Whole-section categoryCounts
      // are returned regardless, so the pills stay populated while filtered.
      category: z.string().optional(),
    }),
    res: z.object({
      threads: z.array(GmailThreadSchema),
      nextCursor: z.string().nullable(),
      categoryCounts: z.record(z.string(), z.number()).optional(),
    }),
  },
  'gmail:triggerSync': {
    req: z.object({}),
    res: z.object({}),
  },
  'gmail:sendReply': {
    req: SendReplyRequest,
    res: z.object({
      messageId: z.string().optional(),
      // The thread it went into, new or not: a follow-up reminder keys on it.
      threadId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'gmail:saveDraft': {
    req: z.object({
      // Existing Gmail draft to update; omitted on first save (creates a new one).
      draftId: z.string().min(1).optional(),
      threadId: z.string().min(1).optional(),
      // Recipients may be blank for a draft (unlike a send).
      to: z.string().optional(),
      cc: z.string().optional(),
      bcc: z.string().optional(),
      subject: z.string(),
      bodyHtml: z.string(),
      bodyText: z.string(),
      inReplyTo: z.string().optional(),
      references: z.string().optional(),
      attachments: z
        .array(
          z.object({
            filename: z.string(),
            mimeType: z.string(),
            contentBase64: z.string(),
          }),
        )
        .optional(),
    }),
    res: z.object({
      draftId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'gmail:deleteDraft': {
    req: z.object({ draftId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:getDrafts': {
    req: z.object({}),
    res: z.object({
      threads: z.array(GmailThreadSchema),
      error: z.string().optional(),
    }),
  },
  'gmail:search': {
    req: z.object({
      query: z.string(),
      limit: z.number().int().positive().optional(),
    }),
    res: z.object({
      threads: z.array(GmailThreadSchema),
      error: z.string().optional(),
    }),
  },
  'gmail:getConnectionStatus': {
    req: z.object({}),
    res: z.object({
      connected: z.boolean(),
      hasRequiredScope: z.boolean(),
      missingScopes: z.array(z.string()),
      email: z.string().nullable(),
    }),
  },
  'gmail:getAccountEmail': {
    req: z.object({}),
    res: z.object({
      email: z.string().nullable(),
    }),
  },
  'gmail:getAccountName': {
    req: z.object({}),
    res: z.object({
      name: z.string().nullable(),
    }),
  },
  // User explicitly flips a thread's importance verdict. Sticky on the thread
  // (re-classification never overrides) and recorded as a correction the
  // importance classifier learns from.
  'gmail:setImportance': {
    req: z.object({
      threadId: z.string().min(1),
      importance: z.enum(['important', 'other']),
    }),
    res: z.object({
      ok: z.boolean(),
      previous: z.enum(['important', 'other']).optional(),
      error: z.string().optional(),
    }),
  },
  // User explicitly picks a thread's category. Sticky on the thread
  // (re-classification never overrides) and recorded as a correction the
  // classifier learns from. Never affects the knowledge-graph verdict.
  'gmail:setCategory': {
    req: z.object({
      threadId: z.string().min(1),
      // Open string: valid ids come from the email label registry (built-ins
      // plus user-defined labels), which the renderer fetches at runtime.
      category: z.string().min(1).max(40),
    }),
    res: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // The label registry: built-in categories plus labels the user defined in
  // their agent instructions. Chips, filter pills, and the correction
  // dropdown all render from this list.
  'gmail:getEmailLabels': {
    req: z.object({}),
    res: z.object({
      labels: z.array(z.object({
        id: z.string(),
        name: z.string(),
        kind: z.enum(['builtin', 'custom']),
      })),
    }),
  },
  // Free-text standing instructions injected into every classification /
  // draft call. Stored at config/email_instructions.md.
  'gmail:getEmailInstructions': {
    req: z.object({}),
    res: z.object({ instructions: z.string() }),
  },
  'gmail:setEmailInstructions': {
    req: z.object({ instructions: z.string().max(8000) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // Archive every "Everything else" thread of one category in a single sweep.
  'gmail:archiveCategory': {
    req: z.object({ category: z.string().min(1) }),
    res: z.object({
      archived: z.number(),
      failed: z.number(),
      error: z.string().optional(),
    }),
  },
  'gmail:archiveThread': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:trashThread': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // Snooze is local to this machine (core knowledge/email/snooze.ts): the
  // thread leaves the inbox until `until` (ISO), then returns on top.
  'gmail:snoozeThread': {
    req: z.object({ threadId: z.string().min(1), until: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:unsnoozeThread': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:getSnoozed': {
    req: z.object({}),
    res: z.object({ threads: z.array(GmailThreadSchema) }),
  },
  // Mute (2026-12-20, core knowledge/email/mute.ts): local list of threads
  // kept out of the inbox; the renderer archives on mute.
  'gmail:muteThread': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // Flush on quit (2026-12-21): undo holds archive/trash/snooze/mute in the
  // renderer for a few seconds, so a quit inside that window would drop them.
  // The email view reports how much it is holding or still sending; while
  // that is non-zero, before-quit asks it to send everything now (main →
  // renderer flushPending) and waits for its pendingFlushed reply.
  'email:heldCount': {
    req: z.object({ count: z.number().int().nonnegative() }),
    res: z.object({}),
  },
  'email:flushPending': {
    req: z.object({ requestId: z.string() }),
    res: z.null(),
  },
  'email:pendingFlushed': {
    req: z.object({ requestId: z.string() }),
    res: z.object({}),
  },
  'gmail:unmuteThread': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:getMutedIds': {
    req: z.object({}),
    res: z.object({ threadIds: z.array(z.string()) }),
  },
  // The Muted view (2026-12-20, `g m`): muted threads with their kept copy,
  // most recently muted first.
  'gmail:getMuted': {
    req: z.object({}),
    res: z.object({ threads: z.array(GmailThreadSchema) }),
  },
  // One-click unsubscribe (2026-12-20, core knowledge/email/unsubscribe.ts).
  // 'browser' hands back the page for the renderer to open.
  'gmail:unsubscribe': {
    req: z.object({ threadId: z.string().min(1) }),
    res: z.object({
      ok: z.boolean(),
      method: z.enum(['one-click', 'mailto', 'browser']).optional(),
      url: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  // Snippets: the composer's quick templates, local to this machine (core
  // knowledge/email/snippets.ts).
  'gmail:getSnippets': {
    req: z.object({}),
    res: z.object({ snippets: z.array(EmailSnippetSchema) }),
  },
  'gmail:saveSnippet': {
    req: z.object({ id: z.string().optional(), name: z.string(), body: z.string() }),
    res: z.object({ ok: z.boolean(), snippet: EmailSnippetSchema.optional(), error: z.string().optional() }),
  },
  'gmail:deleteSnippet': {
    req: z.object({ id: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // VIP senders: addresses and @domains whose threads are always Important,
  // local to this machine (core knowledge/email/vip.ts).
  'gmail:getVips': {
    req: z.object({}),
    res: z.object({ entries: z.array(z.string()) }),
  },
  'gmail:setVip': {
    req: z.object({ entry: z.string().min(1), vip: z.boolean() }),
    res: z.object({ ok: z.boolean(), entries: z.array(z.string()).optional(), error: z.string().optional() }),
  },
  // Custom split inboxes: saved filters shown as tabs after VIP, local to
  // this machine (core knowledge/email/splits.ts, shared email-splits).
  'gmail:getSplits': {
    req: z.object({}),
    res: z.object({ splits: z.array(EmailSplitSchema) }),
  },
  'gmail:saveSplit': {
    req: EmailSplitSchema.partial().extend({ name: z.string() }),
    res: z.object({ ok: z.boolean(), splits: z.array(EmailSplitSchema).optional(), error: z.string().optional() }),
  },
  'gmail:deleteSplit': {
    req: z.object({ id: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), splits: z.array(EmailSplitSchema).optional(), error: z.string().optional() }),
  },
  // Replace the whole list: reorder, move a sender, and their undo.
  'gmail:setSplits': {
    req: z.object({ splits: z.array(EmailSplitSchema) }),
    res: z.object({ ok: z.boolean(), splits: z.array(EmailSplitSchema).optional(), error: z.string().optional() }),
  },
  // Every inbox thread a split claims, for its Archive all (Shift+E).
  'gmail:getSplitThreadIds': {
    req: z.object({ id: z.string().min(1) }),
    res: z.object({ threadIds: z.array(z.string()) }),
  },
  // Schedule send: a local queue that this machine sends from (core
  // knowledge/email/scheduled.ts). `payload` is what gmail:sendReply takes.
  // Outbox (2026-12-19): the composer's send. Sent at once when it can be;
  // offline or a temporary failure leaves it queued on this machine (core
  // knowledge/email/outbox.ts, email_outbox.json) to go when the network is back.
  'gmail:outboxSend': {
    req: z.object({
      payload: SendReplyRequest,
      draftId: z.string().optional(),
      reminder: z.object({ afterMs: z.number().int().positive(), trigger: ReminderTrigger }).optional(),
      /** The renderer knows it is offline (navigator.onLine): queue without trying. */
      offline: z.boolean().optional(),
      /** The outbox item an edited copy replaces. */
      replaces: z.string().optional(),
    }),
    res: z.object({
      status: z.enum(['sent', 'queued', 'failed']),
      messageId: z.string().optional(),
      threadId: z.string().optional(),
      queueId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'gmail:getOutbox': {
    req: z.object({}),
    res: z.object({ items: z.array(OutboxItemInfo) }),
  },
  'gmail:outboxRetry': {
    req: z.object({ queueId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:outboxCancel': {
    req: z.object({ queueId: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // Edit draft: holds the item and hands its message back for the composer.
  'gmail:outboxEdit': {
    req: z.object({ queueId: z.string().min(1) }),
    res: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
      item: z.object({ queueId: z.string(), payload: SendReplyRequest, draftId: z.string().optional() }).optional(),
    }),
  },
  // Try what is queued now: the network came back, or Retry all.
  'gmail:outboxDrain': {
    req: z.object({ force: z.boolean().optional() }),
    res: z.object({ sent: z.number() }),
  },
  'gmail:scheduleSend': {
    req: z.object({
      payload: SendReplyRequest,
      sendAt: z.string().min(1),
      draftId: z.string().optional(),
      // "Remind me if no reply", counted from when it actually sends.
      reminder: z.object({ afterMs: z.number().int().positive(), trigger: ReminderTrigger }).optional(),
    }),
    res: z.object({ ok: z.boolean(), id: z.string().optional(), error: z.string().optional() }),
  },
  'gmail:getScheduled': {
    req: z.object({}),
    res: z.object({
      sends: z.array(z.object({
        id: z.string(),
        sendAt: z.string(),
        draftId: z.string().optional(),
        to: z.string(),
        subject: z.string(),
        status: z.enum(['scheduled', 'sending', 'failed']),
        error: z.string().optional(),
      })),
    }),
  },
  'gmail:cancelScheduled': {
    req: z.object({ id: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:retryScheduled': {
    req: z.object({ id: z.string().min(1) }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  // Follow-up reminders, local to this machine (core knowledge/email/
  // reminders.ts): the thread comes back on top of Important at `remindAt`
  // unless someone else writes first. `thread` and `sent` give the kept copy
  // for a thread the inbox cache does not hold.
  'gmail:setReminder': {
    req: z.object({
      threadId: z.string().min(1),
      remindAt: z.string().min(1),
      trigger: ReminderTrigger,
      thread: GmailThreadSchema.optional(),
      sent: z.object({ to: z.string(), cc: z.string().optional(), subject: z.string(), bodyText: z.string() }).optional(),
    }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:clearReminder': {
    req: z.object({ threadId: z.string().min(1), onlyIfDue: z.boolean().optional() }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:getReminders': {
    req: z.object({}),
    res: z.object({ threads: z.array(GmailThreadSchema) }),
  },
  'gmail:markThreadRead': {
    req: z.object({ threadId: z.string().min(1), read: z.boolean().optional() }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:downloadAttachment': {
    req: z.object({
      messageId: z.string().min(1),
      savedPath: z.string().min(1),
      attachmentId: z.string().optional(),
    }),
    res: z.object({ ok: z.boolean(), error: z.string().optional() }),
  },
  'gmail:saveMessageHeight': {
    req: z.object({
      threadId: z.string().min(1),
      messageId: z.string().min(1),
      height: z.number().int().positive(),
    }),
    res: z.object({}),
  },
  'gmail:searchContacts': {
    req: z.object({
      query: z.string(),
      limit: z.number().int().positive().optional(),
      excludeEmails: z.array(z.string()).optional(),
    }),
    res: z.object({
      contacts: z.array(z.object({
        name: z.string(),
        email: z.string(),
        count: z.number(),
        lastSeenMs: z.number(),
      })),
    }),
  },
  'mcp:listTools': {
    req: z.object({
      serverName: z.string(),
      cursor: z.string().optional(),
    }),
    res: ListToolsResponse,
  },
  'mcp:executeTool': {
    req: z.object({
      serverName: z.string(),
      toolName: z.string(),
      input: z.record(z.string(), z.unknown()),
    }),
    res: z.object({
      result: z.unknown(),
    }),
  },
  // Ephemeral code-run stream (CodeRunFeed): per-event broadcast of a
  // code_agent_run's live ACP activity, keyed by toolCallId. Never persisted —
  // the durable record is the code-run-events-batch tool progress written when
  // the run settles. Typed via z.custom like the other broadcast feeds.
  'codeRun:events': {
    req: z.custom<CodeRunFeedEvent>(),
    res: z.null(),
  },
  // ── New runtime: sessions + turns (session-design.md) ────────────────────
  // Turn-mutating calls return quickly; the renderer follows progress through
  // the turns:events feed and the shared reduceTurn reducer.
  'projects:list': {
    req: z.null(),
    res: z.object({ projects: z.array(z.object({
      id: z.string(), name: z.string(), path: z.string(),
      chats: z.array(z.object({ id: z.string(), title: z.string().optional(), modifiedAt: z.string() })),
    })) }),
  },
  'projects:createChat': {
    req: z.object({ projectId: z.string() }),
    res: z.object({ sessionId: z.string() }),
  },
  'sessions:create': {
    req: z.object({ title: z.string().optional() }),
    res: z.object({ sessionId: z.string() }),
  },
  'sessions:list': {
    req: z.object({}),
    res: z.object({ sessions: z.array(z.custom<SessionIndexEntry>()) }),
  },
  'sessions:get': {
    req: z.object({ sessionId: z.string() }),
    res: z.custom<SessionState>(),
  },
  'sessions:getTurn': {
    // Events are strictly validated at the repository read; typed via
    // z.custom to avoid re-validating potentially large logs per IPC hop.
    req: z.object({ turnId: z.string() }),
    res: z.custom<{ turnId: string; events: Array<z.infer<typeof TurnEvent>> }>(),
  },
  'sessions:sendMessage': {
    req: z.object({
      sessionId: z.string(),
      input: UserMessage,
      config: z.object({
        agent: RequestedAgent,
        useCase: UseCase.optional(),
        subUseCase: z.string().optional(),
        autoPermission: z.boolean().optional(),
        maxModelCalls: z.number().int().positive().optional(),
        reasoningEffort: ReasoningEffort.optional(),
      }),
    }),
    res: z.object({ turnId: z.string() }),
  },
  // Deliver-ASAP send: starts a turn when the session is settled, otherwise
  // queues (ephemeral, main-process memory) — queued messages steer the live
  // turn at its next model-call boundary or promote to a new turn at settle.
  'sessions:sendOrQueueMessage': {
    req: z.object({
      sessionId: z.string(),
      input: UserMessage,
      config: z.object({
        agent: RequestedAgent,
        useCase: UseCase.optional(),
        subUseCase: z.string().optional(),
        autoPermission: z.boolean().optional(),
        maxModelCalls: z.number().int().positive().optional(),
        reasoningEffort: ReasoningEffort.optional(),
      }),
    }),
    res: z.union([
      z.object({ queued: z.literal(false), turnId: z.string() }),
      z.object({ queued: z.literal(true), queueId: z.string() }),
    ]),
  },
  'sessions:listQueued': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ queue: z.array(z.custom<QueuedSessionMessage>()) }),
  },
  'sessions:editQueued': {
    req: z.object({
      sessionId: z.string(),
      queueId: z.string(),
      message: UserMessage,
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:removeQueued': {
    req: z.object({ sessionId: z.string(), queueId: z.string() }),
    res: z.object({ removed: z.custom<QueuedSessionMessage>().nullable() }),
  },
  'sessions:respondToPermission': {
    req: z.object({
      turnId: z.string(),
      toolCallId: z.string(),
      decision: z.enum(['allow', 'deny']),
      metadata: z.json().optional(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:respondToAskHuman': {
    req: z.object({
      turnId: z.string(),
      toolCallId: z.string(),
      answer: z.string(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:stopTurn': {
    req: z.object({
      turnId: z.string(),
      reason: z.string().optional(),
    }),
    // dequeued: pending messages drained by the stop (a stop must not be
    // followed by a queued message auto-starting) — the UI restores their
    // text to the composer.
    res: z.object({
      success: z.literal(true),
      dequeued: z.array(z.custom<QueuedSessionMessage>()),
    }),
  },
  'sessions:resumeTurn': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:setTitle': {
    req: z.object({ sessionId: z.string(), title: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:downloadLog': {
    // Concatenates the session's turn logs into one JSONL for debugging.
    req: z.object({ sessionId: z.string() }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'sessions:delete': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'sessions:events': {
    // Typed via z.custom so the renderer's `on` handler is typed without
    // runtime validation (the broadcast path bypasses preload validation).
    req: z.custom<SessionBusEvent>(),
    res: z.null(),
  },
  // Process-wide turn event spine: every turn's durable events (with file
  // offsets), regardless of who started the turn — session chat, headless
  // background/knowledge runners, spawned sub-agents. Text/reasoning deltas
  // ride the same channel but only reach windows that subscribed to that
  // turn via turns:subscribe.
  'turns:events': {
    req: z.custom<TurnBusEvent>(),
    res: z.null(),
  },
  // Per-window delta subscription: deltas are high-volume and ephemeral, so
  // they cross IPC only for turns this window declared it is watching.
  // Durable events are always broadcast regardless.
  'turns:subscribe': {
    req: z.object({ turnId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'turns:unsubscribe': {
    req: z.object({ turnId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'services:events': {
    req: ServiceEvent,
    res: z.null(),
  },
  'live-note-agent:events': {
    req: LiveNoteAgentEvent,
    res: z.null(),
  },
  'bg-task-agent:events': {
    req: BackgroundTaskAgentEvent,
    res: z.null(),
  },
  'todo:events': {
    req: TodoEvent,
    res: z.null(),
  },
  // ── Home thread registry (the Deck) ──────────────────────────────────────
  // One main-process snapshot of every thread through the attention lens:
  // kind (task/code/chat), status (underway/needs-you/ready/idle), live
  // activity, seen marks and pins. Derived in core/home/threads.ts; the
  // Deck, triage pills, and Skipper's sitrep all read this one feed.
  'home:threads': {
    req: z.object({}),
    res: z.object({ threads: z.array(HomeThreadSchema) }),
  },
  'home:markSeen': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ success: z.boolean() }),
  },
  // The operator's watch flag — a pinned thread keeps its Deck strip even
  // while idle, and takes a 1–9 recall slot.
  'home:setPinned': {
    req: z.object({ sessionId: z.string(), pinned: z.boolean() }),
    res: z.object({ success: z.boolean() }),
  },
  // Snooze a needs-you thread out of the bay. It returns at the chosen time
  // or on new session activity, whichever comes first — a tripwire, never a
  // mute. Default 4 hours.
  'home:snooze': {
    req: z.object({ sessionId: z.string(), hours: z.number().positive().max(168).optional() }),
    res: z.object({ success: z.boolean() }),
  },
  // Dismiss a needs-you thread's claim entirely: no timer, only the
  // activity tripwire returns it. Attention-state only — receipts and the
  // thread itself are untouched.
  'home:dismiss': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ success: z.boolean() }),
  },
  // Push ping: the registry changed — refetch home:threads. Debounced in
  // the tracker; carries no payload by design (the snapshot is the truth).
  'home:threadsChanged': {
    req: z.object({}),
    res: z.null(),
  },
  // The Command Center session — get-or-create the ONE persistent operator
  // conversation. Any turn on it is command-center-framed server-side
  // (sessionCompositionPins), whatever surface sends it.
  'home:commandCenter': {
    req: z.object({}),
    res: z.object({ sessionId: z.string() }),
  },
  // The unified model catalog (core/models/catalog.ts): every connected
  // provider — Rowboat gateway, ChatGPT subscription (codex), BYOK keys,
  // local/custom endpoints — listed the same way, with per-provider status.
  'models:list': {
    req: z.object({
      // Drop this provider's cached list and refetch (Retry / Refresh).
      refreshProvider: z.string().optional(),
    }).nullable(),
    res: z.object({
      providers: z.array(z.object({
        // Provider INSTANCE id — what ModelRef.provider / assistantModel /
        // refreshProvider reference. One instance per flavor today, so it
        // always equals the flavor key; kept distinct so a future
        // multi-instance setup ("openai-work") is additive.
        id: z.string(),
        // Provider TYPE ("openai", "ollama", "rowboat", "codex", …) —
        // drives display naming and credential-field UI.
        flavor: z.string(),
        // 'error' = provider is connected but its model list failed to load.
        status: z.enum(['ok', 'error']),
        error: z.string().optional(),
        models: z.array(z.object({
          id: z.string(),
          name: z.string().optional(),
          // models.dev "supports reasoning/extended thinking" flag; absent =
          // unknown. Gates the composer's reasoning-effort control.
          reasoning: z.boolean().optional(),
        })),
      })),
      // The effective runtime default (what runs when nothing is picked),
      // effort included — it seeds new chats' composer state.
      defaultModel: ModelSelection.nullable(),
    }),
  },
  // The image-model catalog for the settings "Image model" picker: the
  // connected providers that can generate images, each with the models it
  // lists. Every image flavor lists (see getImageModelCatalog for where
  // each one's list comes from) — the picker only ever offers reported
  // models, so a provider that can't list reports status 'error'.
  'models:listImageModels': {
    req: z.null(),
    res: z.object({
      providers: z.array(z.object({
        id: z.string(),
        flavor: z.string(),
        status: z.enum(['ok', 'error']),
        error: z.string().optional(),
        models: z.array(z.string()),
      })),
    }),
  },
  'models:test': {
    req: z.object({
      provider: LlmProvider,
      model: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
      // Capability caveats from the local-model probe (tool support, context
      // window) — the connection still succeeded.
      warnings: z.array(z.string()).optional(),
      capabilities: z.object({
        supportsTools: z.boolean().optional(),
        maxContextLength: z.number().optional(),
      }).optional(),
    }),
  },
  'models:listForProvider': {
    req: z.object({
      provider: LlmProvider,
    }),
    res: z.object({
      success: z.boolean(),
      models: z.array(z.string()).optional(),
      error: z.string().optional(),
    }),
  },
  'llm:getDefaultModel': {
    req: z.null(),
    res: z.object({
      model: z.string(),
      provider: z.string(),
    }),
  },
  'llm:generate': {
    req: z.object({
      prompt: z.string().min(1),
      system: z.string().optional(),
      model: z.string().optional(),
      provider: z.string().optional(),
    }),
    res: z.object({
      text: z.string().optional(),
      model: z.string().optional(),
      provider: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  // Upsert one provider entry (credentials + connection prefs). Model
  // choices are NOT part of a provider — set them via models:updateConfig.
  'models:setProvider': {
    req: z.object({
      id: z.string(),
      provider: LlmProvider,
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Remove a provider entry plus any assistantModel / task override that
  // references it (dangling selections would just error at run time).
  'models:removeProvider': {
    req: z.object({
      id: z.string(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Current model selections plus credential-FREE provider metadata (the
  // renderer never needs keys to render pickers or provider cards). Null
  // assistantModel = not configured yet.
  'models:getConfig': {
    req: z.null(),
    res: z.object({
      // Configured BYOK provider entries, secrets stripped: enough to
      // render manage/edit surfaces (masked key indicator, endpoint).
      providers: z.array(z.object({
        id: z.string(),
        flavor: z.string(),
        baseURL: z.string().optional(),
        hasApiKey: z.boolean(),
      })),
      assistantModel: ModelSelection.nullable(),
      taskModels: z.object({
        knowledgeGraph: ModelSelection.nullable(),
        meetingNotes: ModelSelection.nullable(),
        liveNoteAgent: ModelSelection.nullable(),
        autoPermissionDecision: ModelSelection.nullable(),
        chatTitle: ModelSelection.nullable(),
        backgroundTask: ModelSelection.nullable(),
        subagent: ModelSelection.nullable(),
      }),
      // The generate-image model — a bare ref (image models take no
      // effort). Null = unset: image generation is unavailable.
      imageModel: ModelRef.nullable(),
      deferBackgroundTasks: z.boolean(),
    }),
  },
  // Partial merge of model selections into models.json. Omitted keys are
  // untouched; null clears a key (a cleared task override inherits the
  // assistant model again). taskModels merges per-key.
  'models:updateConfig': {
    req: z.object({
      assistantModel: ModelSelection.nullable().optional(),
      taskModels: z.object({
        knowledgeGraph: ModelSelection.nullable().optional(),
        meetingNotes: ModelSelection.nullable().optional(),
        liveNoteAgent: ModelSelection.nullable().optional(),
        autoPermissionDecision: ModelSelection.nullable().optional(),
        chatTitle: ModelSelection.nullable().optional(),
        backgroundTask: ModelSelection.nullable().optional(),
        subagent: ModelSelection.nullable().optional(),
      }).optional(),
      imageModel: ModelRef.nullable().optional(),
      deferBackgroundTasks: z.boolean().nullable().optional(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // The "Rowboat now recommends…" prompt (core/models/recommendation-update):
  // the per-slot diff between the backend's current recommendation for the
  // provider serving the assistant model and the saved config, offered once
  // per recommendation version. shouldShow false = nothing pending (no
  // assistant, no recommendation for its flavor, already answered, config
  // already matches, or the provider's list failed to load).
  'models:checkRecommendationUpdate': {
    req: z.null(),
    res: z.union([
      z.object({ shouldShow: z.literal(false) }),
      z.object({
        shouldShow: z.literal(true),
        flavor: z.string(),
        providerId: z.string(),
        // Content hash of the recommendation the rows were computed from;
        // echoed back on resolve so a stale dialog can't apply over edits.
        hash: z.string(),
        // The assistant as saved now, for rendering inherit rows.
        assistantModel: ModelSelection,
        rows: z.array(RecommendationRowSchema),
      }),
    ]),
  },
  // The user's answer: `apply` = the checked slots (empty = "Not now").
  // Rows are recomputed main-side before writing; the recommendation is
  // recorded as seen either way. `applied` = the slots actually written.
  'models:resolveRecommendationUpdate': {
    req: z.object({
      flavor: z.string(),
      hash: z.string(),
      apply: z.array(RecommendationSlot),
    }),
    res: z.object({
      applied: z.array(RecommendationSlot),
    }),
  },
  // Record the flavor's current recommendation as seen — the renderer's
  // provider-connect flow calls this right after seeding the initial
  // selection (the Rowboat sign-in path does the same main-side).
  'models:markRecommendationSeen': {
    req: z.object({ flavor: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'oauth:connect': {
    req: z.object({
      provider: z.string(),
      clientId: z.string().optional(),
      clientSecret: z.string().optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'oauth:disconnect': {
    req: z.object({
      provider: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
    }),
  },
  'oauth:list-providers': {
    req: z.null(),
    res: z.object({
      providers: z.array(z.string()),
    }),
  },
  'oauth:getState': {
    req: z.null(),
    res: z.object({
      config: z.record(z.string(), z.object({
        connected: z.boolean(),
        error: z.string().nullable().optional(),
        userId: z.string().optional(),
        clientId: z.string().nullable().optional(),
      })),
    }),
  },
  'account:getRowboat': {
    req: z.null(),
    res: z.object({
      signedIn: z.boolean(),
      accessToken: z.string().nullable(),
    }),
  },
  // The unauthenticated /v1/config bootstrap (service URLs, billing catalog,
  // model recommendations). Independent of sign-in state — main caches the
  // fetch once per app run; null when the API is unreachable. Renderer
  // consumers go through the useRowboatConfig() hook.
  'rowboat:getConfig': {
    req: z.null(),
    res: RowboatApiConfig.nullable(),
  },
  'oauth:didConnect': {
    req: z.object({
      provider: z.string(),
      success: z.boolean(),
      error: z.string().optional(),
      userId: z.string().optional(),
    }),
    res: z.null(),
  },
  // --- "Sign in with ChatGPT" (subscription OAuth via the Codex CLI client) ---
  // Raw tokens are never exposed over IPC — the renderer only sees identity
  // and connection state.
  'chatgpt:getStatus': {
    req: z.null(),
    res: z.object({
      signedIn: z.boolean(),
      email: z.string().optional(),
      accountId: z.string().optional(),
    }),
  },
  // Resolves when the browser flow settles (success, denial, timeout, port
  // busy, exchange failure, cancellation) — same shape as getStatus plus an
  // error string; `cancelled` marks expected teardown (no error toast).
  'chatgpt:signIn': {
    req: z.null(),
    res: z.object({
      signedIn: z.boolean(),
      email: z.string().optional(),
      accountId: z.string().optional(),
      cancelled: z.boolean().optional(),
      error: z.string().optional(),
    }),
  },
  // Abort the pending sign-in attempt: stops the loopback server and settles
  // the in-flight chatgpt:signIn with a cancelled outcome. No-op when idle.
  'chatgpt:cancelSignIn': {
    req: z.null(),
    res: z.object({
      success: z.boolean(),
    }),
  },
  'chatgpt:signOut': {
    req: z.null(),
    res: z.object({
      success: z.boolean(),
    }),
  },
  // Push event (main → renderer): ChatGPT sign-in state changed. Model
  // pickers listen and refresh — subscription models appear/disappear with
  // the session.
  'chatgpt:statusChanged': {
    req: z.object({
      signedIn: z.boolean(),
    }),
    res: z.null(),
  },
  'app:openUrl': {
    req: z.object({
      url: z.string(),
    }),
    res: z.null(),
  },
  // Bring the main app window to the foreground (e.g. the assistant navigated
  // the UI during a call while the user was in another app).
  'app:focusMainWindow': {
    req: z.null(),
    res: z.object({}),
  },
  'app:takeMeetingNotes': {
    req: z.object({
      // Pass the raw calendar event JSON through; renderer adapts to its existing flow.
      event: z.unknown(),
      // When true, the renderer should also open the meeting URL (Zoom/Meet/etc.)
      // in addition to triggering the take-notes flow.
      openMeeting: z.boolean().optional(),
      // Origin recorded in the note frontmatter: 'calendar-sync' (default) for
      // notification/deep-link starts, 'detected' for ambient meeting detection.
      source: z.string().optional(),
    }),
    res: z.null(),
  },
  'app:consumePendingDeepLink': {
    req: z.null(),
    res: z.object({
      url: z.string().nullable(),
    }),
  },
  // Consume-once "the app was just updated" notice. `updatedFrom` is the
  // previously recorded version on the first invoke of the first launch
  // after an update, and null on every other invoke (fresh install,
  // unchanged version, or already consumed this run).
  'app:consumeUpdateInfo': {
    req: z.null(),
    res: z.object({
      version: z.string(),
      updatedFrom: z.string().nullable(),
    }),
  },
  // Main-window unread totals; macOS retains the last badge while it is closed.
  'app:setSpacesDockBadge': {
    req: z.object({
      unread: z.number().int().nonnegative(),
      forYou: z.number().int().nonnegative(),
    }),
    res: z.object({}),
  },
  // --- Client auto-update (apps/main/src/updater.ts) ---
  // Pushed to all windows whenever the updater state changes.
  'updater:status': {
    req: UpdaterStatusSchema,
    res: z.null(),
  },
  'updater:getStatus': {
    req: z.null(),
    res: UpdaterStatusSchema,
  },
  // Kick off a manual check (no-op unless idle/error); progress arrives via
  // updater:status pushes. Returns the snapshot after initiating.
  'updater:check': {
    req: z.null(),
    res: UpdaterStatusSchema,
  },
  'updater:quitAndInstall': {
    req: z.null(),
    res: z.object({}),
  },
  // Tray commands issued before the renderer was ready (mirrors the pending
  // deep-link pull above): the renderer drains this once on mount.
  'app:consumePendingTrayCommand': {
    req: z.null(),
    res: z.object({
      toggleMeetingNotes: z.boolean(),
    }),
  },
  // Main → renderer: tray menu "Start/Stop meeting notes" — runs the same
  // toggle flow as the Meetings header button.
  'app:toggleMeetingNotes': {
    req: z.null(),
    res: z.null(),
  },
  // Main → renderer: native application-menu commands (apps/main/src/menu.ts).
  // One channel for all of them; each routes into the same handler the
  // corresponding in-app control uses. Go-menu navigation is NOT here — it
  // rides the existing deep-link pipeline (app:openUrl / pending-link drain).
  'menu:command': {
    req: z.discriminatedUnion('command', [
      z.object({ command: z.literal('new-chat') }),
      z.object({ command: z.literal('new-note') }),
      z.object({ command: z.literal('new-todo') }),
      z.object({ command: z.literal('open-daily-note') }),
      z.object({ command: z.literal('capture-daily-note') }),
      z.object({ command: z.literal('new-presentation') }),
      z.object({ command: z.literal('undo') }),
      z.object({ command: z.literal('redo') }),
      z.object({ command: z.literal('open-search') }),
      z.object({ command: z.literal('open-about') }),
      z.object({ command: z.literal('toggle-browser') }),
      z.object({ command: z.literal('toggle-full-screen-chat') }),
      z.object({ command: z.literal('go-back') }),
      z.object({ command: z.literal('go-forward') }),
      z.object({
        command: z.literal('open-settings'),
        // Mirrors the renderer's settings-dialog ConfigTab union.
        tab: z.enum([
          'account', 'connections', 'mobile', 'phone', 'models', 'mcp', 'security',
          'code-mode', 'appearance', 'shortcuts', 'notifications',
          'permissions', 'note-tagging', 'advanced', 'help',
        ]).optional(),
      }),
      z.object({
        command: z.literal('export-note'),
        format: z.enum(['md', 'pdf', 'docx']),
      }),
    ]),
    res: z.null(),
  },
  // The ⌥/⌃+Tab section switcher, forwarded from the main process when an
  // embedded page (e.g. the browser <webview>) holds keyboard focus — its
  // keystrokes go to the guest and never reach the app renderer's listeners.
  'shortcuts:switcherKey': {
    req: z.object({
      type: z.enum(['keyDown', 'keyUp']),
      key: z.string(),
      code: z.string(),
      alt: z.boolean(),
      control: z.boolean(),
      shift: z.boolean(),
    }),
    res: z.null(),
  },
  // Launch-at-login (resident app). The OS login-item registry is the source
  // of truth; these read/write it directly rather than a config file.
  'app:getLoginItemSettings': {
    req: z.null(),
    res: z.object({
      openAtLogin: z.boolean(),
    }),
  },
  'app:setLoginItemSettings': {
    req: z.object({
      openAtLogin: z.boolean(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Anonymous product telemetry opt-out (2026-10-13, #415).
  'app:getTelemetrySettings': {
    req: z.null(),
    res: z.object({
      optOut: z.boolean(),
    }),
  },
  'app:setTelemetrySettings': {
    req: z.object({
      optOut: z.boolean(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Local sidebar sections the user turned on (Settings › Sidebar). Setting
  // returns the full map so the renderer's store stays in step. (2026-12-17)
  'app:getSidebarSections': {
    req: z.null(),
    res: SidebarSectionsSchema,
  },
  'app:setSidebarSection': {
    req: z.object({
      section: SidebarSectionIdSchema,
      enabled: z.boolean(),
    }),
    res: SidebarSectionsSchema,
  },
  // Renderer → main: meeting capture state, so the tray menu/tooltip can
  // reflect an active recording.
  'meeting:setRecordingState': {
    req: z.object({
      recording: z.boolean(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Renderer → main: meeting notes finished generating — fire the "notes
  // ready" notification (background only; click opens the note).
  'meeting:notifyNotesReady': {
    req: z.object({
      notePath: z.string(),
      title: z.string(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Main → renderer: the meeting app released the microphone while a
  // recording was running — the call likely ended, auto-stop and summarize.
  'meeting:externalCallEnded': {
    req: z.null(),
    res: z.null(),
  },
  // Renderer → main: assistant voice/video call holds the mic — suppresses
  // ambient meeting detection (it would otherwise see our own capture) and
  // runs the global push-to-talk key hook for the duration of the call.
  'voice:setCallActive': {
    req: z.object({
      active: z.boolean(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // --- Global push-to-talk (right ⌘ on macOS, right Ctrl elsewhere —
  // see ptt-key.ts) ---
  // Push channel: main → app window, a system-wide PTT key transition.
  // 'chord' = another key/click while the talk key was held (it's being used as a
  // modifier, not the talk key) — the renderer cancels the capture.
  'voice:ptt-key': {
    req: z.object({
      type: z.enum(['down', 'up', 'chord']),
      // Ghostwriter chord (⇧ held when the talk key went down): this capture's
      // result should be pasted at the user's cursor.
      paste: z.boolean().optional(),
    }),
    res: z.null(),
  },
  // Health of the global key hook. `eventsSeen` false while `running` means
  // macOS Input Monitoring permission hasn't taken effect — the renderer
  // shows the permission dialog instead of failing silently.
  'ptt:getStatus': {
    req: z.null(),
    res: z.object({
      supported: z.boolean(),
      running: z.boolean(),
      eventsSeen: z.boolean(),
    }),
  },
  // Recreate the event tap after the user grants Input Monitoring (a tap
  // created before the grant stays dead forever).
  'ptt:retryHook': {
    req: z.null(),
    res: z.object({
      running: z.boolean(),
    }),
  },
  'ptt:openInputMonitoringSettings': {
    req: z.null(),
    res: z.object({ success: z.boolean() }),
  },
  // Deep-link to a macOS Privacy & Security pane (permission dialogs and the
  // Settings → Permissions panel). 'notifications' opens the OS notification
  // settings (not under Privacy on either platform).
  'app:openPrivacySettings': {
    req: z.object({
      section: z.enum(['microphone', 'camera', 'screen-recording', 'input-monitoring', 'notifications']),
    }),
    res: z.object({ success: z.boolean() }),
  },
  // Aggregate OS-permission snapshot for Settings → Permissions. States are
  // HONEST: 'unknown' means the OS gives us no way to read it (input
  // monitoring outside a call, notifications, unprobed automation) — the UI
  // must say so rather than fake a verdict. 'not-required' rows are hidden
  // (that permission doesn't exist on this platform).
  'permissions:getStatus': {
    req: z.null(),
    res: z.object({
      platform: z.enum(['darwin', 'win32', 'linux']),
      microphone: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
      camera: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
      screenRecording: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
      inputMonitoring: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
      notifications: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
    }),
  },
  // Fire the OS grant flow for one permission where a programmatic path
  // exists: mic/camera native prompts, or re-arming the input-monitoring
  // key hook (its consent prompt). Returns the state afterwards.
  'permissions:request': {
    req: z.object({
      permission: z.enum(['microphone', 'camera', 'input-monitoring']),
    }),
    res: z.object({
      state: z.enum(['granted', 'denied', 'not-determined', 'restricted', 'unknown', 'not-required']),
    }),
  },
  // Relaunch the app — macOS requires it for a fresh Screen Recording grant
  // to take effect.
  'app:relaunch': {
    req: z.null(),
    res: z.object({}),
  },
  // --- Hover companion (global ⌥⇧Space, own always-on-top window) ---
  // Companion → main: relay a composer submit into the companion's chat.
  'quickAsk:submit': {
    req: QuickAskSubmitPayload,
    res: z.object({}),
  },
  // Push channel: main → app window with the relayed submit.
  'quick-ask:submit': {
    req: QuickAskSubmitPayload,
    res: z.null(),
  },
  // The companion window's current role: `pinned` (the Skipper — the ONE
  // hover surface) or `hidden`. `collapsed` is the Skipper tucked down to
  // just the mascot (voice-to-voice). Pushed on every transition; the
  // invoke covers the load race (the window may finish loading after a
  // transition fired).
  'quickAsk:getMode': {
    req: z.null(),
    res: z.object({
      // Monotonic per push — the renderer echoes it back over
      // quickAsk:modeApplied once that role has PAINTED, and main reveals
      // the window only then (never with the previous role still on screen).
      seq: z.number(),
      mode: z.enum(['hidden', 'pinned']),
      collapsed: z.boolean(),
      // Which surface the pinned role expands to: untuck returns you to the
      // surface you tucked FROM — 'card' (the bar-style text card, for
      // bar-originated sessions; screen share keeps the card, its consent
      // badge rides the card's strip) or 'pill' (only a live CAMERA forces
      // the pill's tiles).
      surface: z.enum(['card', 'pill']),
    }),
  },
  'quick-ask:mode': {
    req: z.object({
      seq: z.number(),
      mode: z.enum(['hidden', 'pinned']),
      collapsed: z.boolean(),
      surface: z.enum(['card', 'pill']),
    }),
    res: z.null(),
  },
  // Companion window → main: the role carried by `seq` is on screen (painted)
  // — main may now show/focus/resize the window for it. Without this ack the
  // window could be revealed mid-transition: the summoned bar's layout for a
  // frame (or, on first creation, for the whole page load) before the
  // Skipper replaced it.
  'quickAsk:modeApplied': {
    req: z.object({ seq: z.number() }),
    res: z.object({}),
  },
  // App window → main: the hover relay listener is registered — a summon
  // that arrived while the app window was (re)loading (or didn't exist: the
  // user closed it, the shortcut recreated it hidden) is delivered now.
  'quickAsk:appReady': {
    req: z.null(),
    res: z.object({}),
  },
  // Bar → main → app window: tuck the text into the mascot. The app starts
  // the voice-preset call (mascot-only floating surface) — or, if a call is
  // already live, just minimizes it to the floating surface.
  'quickAsk:tuck': {
    req: z.null(),
    res: z.object({}),
  },
  'quick-ask:tuck': {
    req: z.null(),
    res: z.null(),
  },
  // App → main: the tuck relay was received and a session is starting —
  // cancel the "nothing answered" text-card fallback (device acquisition can
  // take seconds; the fallback must not flash meanwhile).
  'quickAsk:tuckAck': {
    req: z.null(),
    res: z.object({}),
  },
  // Pill ⇄ tucked-mascot presentation of the pinned role (main resizes the
  // window in place and re-pushes quick-ask:mode).
  'quickAsk:setPinnedCollapsed': {
    req: z.object({ collapsed: z.boolean() }),
    res: z.object({}),
  },
  // Companion → main: per-region click-through. The companion frame is far
  // bigger than anything it paints (a tall transparent stage above the card
  // so popovers can open upward), and transparency is only PAINT — the OS
  // routes a click by the window rect — so the window is click-through by
  // default and the renderer flips it solid while the cursor is actually
  // over painted UI. Without this the invisible stage swallowed every click
  // that landed on it.
  'quickAsk:setInteractive': {
    req: z.object({ interactive: z.boolean() }),
    res: z.object({}),
  },
  // Main → companion: where the cursor is, in the window's own CSS pixels.
  // Main polls it from the OS because mouse events are NOT a reliable
  // witness here: macOS drag regions (the mascot IS one — it's the drag
  // handle) are native views layered over the page, so moves across them
  // never reach the renderer at all. The renderer hit-tests this point and
  // answers on quickAsk:setInteractive.
  'quick-ask:cursor': {
    req: z.object({ x: z.number(), y: z.number() }),
    res: z.null(),
  },
  // Main → companion: the window is being dragged right now. A drag region
  // is a NATIVE affair — on Windows the hit test answers HTCAPTION, on macOS
  // it is a view layered over the page — so the renderer never sees the
  // mousedown and `:active` never fires. Main watches its own 'move' instead
  // and says so, which is what lets the cursor go from grab to grabbing.
  'quick-ask:dragging': {
    req: z.object({ dragging: z.boolean() }),
    res: z.null(),
  },
  // (The old quickAsk:setTextMode / quick-ask:text-mode channels are gone:
  // whether a reply is SPOKEN now follows the question's modality — spoken
  // questions get spoken replies, typed ones stay silent — plus the
  // explicit speaker mute on the Skipper.)
  // Bar → main: jump to the conversation in the app — focuses the app
  // window and tells it to show the chat full-view (no middle pane).
  'quickAsk:openChat': {
    req: z.null(),
    res: z.object({}),
  },
  // Push channel: main → app window for the jump above.
  'quick-ask:open-chat': {
    req: z.null(),
    res: z.null(),
  },
  // App window → main → bar: the destination-chat context (see
  // QuickAskChatContext). Cached in main and replayed on bar load.
  'quickAsk:chatContext': {
    req: QuickAskChatContext,
    res: z.object({}),
  },
  'quick-ask:chat-context': {
    req: QuickAskChatContext,
    res: z.null(),
  },
  // Bar → main → app window: rebind the bar (= the app's active chat tab)
  // to one of the recent chats from the chip's switcher.
  'quickAsk:selectChat': {
    req: z.object({ runId: z.string() }),
    res: z.object({}),
  },
  'quick-ask:select-chat': {
    req: z.object({ runId: z.string() }),
    res: z.null(),
  },
  // Bar → main: start a fresh chat for the next question (the app stays in
  // the background; only the conversation resets).
  'quickAsk:newChat': {
    req: z.null(),
    res: z.object({}),
  },
  // Push channel: main → app window for the reset above.
  'quick-ask:new-chat': {
    req: z.null(),
    res: z.null(),
  },
  // Any window → main: the current global quick-ask chord and whether the
  // OS actually granted it (false = another app owns it — quick-ask is
  // unreachable until the user picks a different chord).
  'quickAsk:getShortcut': {
    req: z.null(),
    res: z.object({
      accelerator: z.string(),
      registered: z.boolean(),
      isDefault: z.boolean(),
    }),
  },
  // Settings → main: rebind the global chord (null = reset to default).
  // Main registers the NEW chord before releasing the old one — a rejected
  // rebind (invalid, system-reserved, or taken by another app) leaves the
  // old binding untouched and comes back ok:false with a human-readable
  // reason for the recorder to show inline.
  'quickAsk:setShortcut': {
    req: z.object({ accelerator: z.string().nullable() }),
    res: z.object({
      ok: z.boolean(),
      accelerator: z.string(),
      registered: z.boolean(),
      error: z.string().nullable(),
    }),
  },
  // Settings → main: the shortcut-recorder modal is capturing keys. While
  // active, main releases the current global chord so pressing it lands in
  // the modal (as keys to display) instead of summoning the quick-ask bar
  // over the recorder. Re-registered when capture ends.
  'quickAsk:setShortcutCaptureActive': {
    req: z.object({ active: z.boolean() }),
    res: z.object({}),
  },
  // Push: main → every window after a successful rebind (or a boot-time
  // registration failure), so the tray tooltip, toast copy, and the bar's
  // hold-to-talk chord detection all follow the one source of truth.
  'quick-ask:shortcut-changed': {
    req: z.object({ accelerator: z.string(), registered: z.boolean() }),
    res: z.null(),
  },
  // --- Theme, across windows ---
  // The setting itself lives in the renderer's localStorage, which every
  // window already shares (one origin, one Electron session), so a freshly
  // loaded utility window paints the right skin with no round trip. These
  // channels carry only the *changes*: utility windows have no ThemeProvider,
  // and a localStorage write in the app window raises no cross-window event
  // they can rely on, so the app window tells main and main tells them.
  // The raw setting travels, not the resolved one — 'system' must resolve
  // per window, against that window's own matchMedia.
  // App window → main, on mount and on every change.
  'theme:set': {
    req: z.object({ theme: z.enum(['light', 'dark', 'system']) }),
    res: z.object({}),
  },
  // Push: main → every OTHER window.
  'theme:changed': {
    req: z.object({ theme: z.enum(['light', 'dark', 'system']) }),
    res: z.null(),
  },
  // --- Ambient meeting detection popup (own always-on-top window) ---
  // Main → popup: the detection to display.
  'meetingDetect:payload': {
    req: z.object({
      title: z.string(),
      message: z.string(),
      // Calendar-linked detections render a solid accent bar; ad-hoc ones a
      // dashed one (Granola's affordance).
      hasCalendarEvent: z.boolean(),
    }),
    res: z.null(),
  },
  // Popup → main: fetch the payload (the push can race listener registration).
  'meetingDetect:getPayload': {
    req: z.null(),
    res: z.object({
      payload: z
        .object({
          title: z.string(),
          message: z.string(),
          hasCalendarEvent: z.boolean(),
        })
        .nullable(),
    }),
  },
  // Popup → main: user clicked a button.
  'meetingDetect:action': {
    req: z.object({
      action: z.enum(['take-notes', 'dismiss']),
    }),
    res: z.object({}),
  },
  'granola:getConfig': {
    req: z.null(),
    res: z.object({
      enabled: z.boolean(),
    }),
  },
  'codeMode:getConfig': {
    req: z.null(),
    res: z.object({
      enabled: z.boolean(),
      approvalPolicy: ApprovalPolicy.optional(),
      // The repo coding work defaults into when none is named — set once in
      // Settings → Code. With exactly one registered project, that project
      // is the implicit default and this stays unset.
      defaultProjectId: z.string().optional(),
    }),
  },
  'codeMode:setConfig': {
    req: z.object({
      enabled: z.boolean(),
      approvalPolicy: ApprovalPolicy.optional(),
      defaultProjectId: z.string().optional(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Answer a mid-run permission request from a code_agent_run coding turn.
  'codeRun:resolvePermission': {
    req: z.object({
      requestId: z.string(),
      decision: PermissionDecision,
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'codeMode:checkAgentStatus': {
    req: z.null(),
    res: z.object({
      claude: z.object({
        installed: z.boolean(),
        signedIn: z.boolean(),
        // Who is signed in, when detectable: email plus the subscription tier
        // ("max", "pro", "enterprise" for Claude; "plus", "go", … for Codex).
        account: z.object({ email: z.string().optional(), plan: z.string().optional() }).optional(),
      }),
      codex: z.object({
        installed: z.boolean(),
        signedIn: z.boolean(),
        account: z.object({ email: z.string().optional(), plan: z.string().optional() }).optional(),
      }),
    }),
  },
  // Download + install an agent's native engine (the Settings "Enable" action).
  // Streams progress over the 'codeMode:engineProgress' push channel while it runs.
  'codeMode:provisionEngine': {
    req: z.object({ agent: z.enum(['claude', 'codex']) }),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  // Push (main -> renderer): engine provisioning progress for the Settings UI.
  'codeMode:engineProgress': {
    req: z.object({
      agent: z.enum(['claude', 'codex']),
      phase: z.enum(['download', 'verify', 'extract', 'done']),
      receivedBytes: z.number().optional(),
      totalBytes: z.number().optional(),
    }),
    res: z.null(),
  },
  // ==========================================================================
  // Code section: project registry + coding sessions
  // ==========================================================================
  'codeProject:add': {
    req: z.object({
      path: z.string(),
    }),
    res: z.object({
      project: CodeProject,
      git: GitRepoInfo,
    }),
  },
  'codeProject:remove': {
    req: z.object({
      projectId: z.string(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'codeProject:list': {
    req: z.null(),
    res: z.object({
      projects: z.array(z.object({
        project: CodeProject,
        git: GitRepoInfo,
      })),
    }),
  },
  'codeProject:branches': {
    req: z.object({ projectId: z.string() }),
    res: z.object({ branches: z.array(z.string()), currentBranch: z.string().nullable() }),
  },
  'codeProject:switchBranch': {
    req: z.object({ projectId: z.string(), branch: z.string().min(1) }),
    res: z.object({ git: GitRepoInfo }),
  },
  'codeSession:baseBranchStatus': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({ canChange: z.boolean(), reason: z.string().nullable(), baseBranch: z.string().nullable() }),
  },
  'codeSession:changeBaseBranch': {
    req: z.object({ sessionId: z.string(), baseBranch: z.string().min(1) }),
    res: z.object({ success: z.literal(true) }),
  },
  'codeSession:create': {
    req: z.object({
      projectId: z.string(),
      title: z.string().optional(),
      agent: CodingAgent,
      // Only an explicit user choice; a quick-created session omits it and
      // follows the composer chip / global setting ("Auto").
      policy: ApprovalPolicy.optional(),
      codeModeEnabled: z.boolean().optional(),
      isolation: z.enum(['in-repo', 'worktree']),
      baseBranch: z.string().min(1).optional(),
      // Reuse this session's workspace instead of creating a worktree.
      workspaceSessionId: z.string().optional(),
      // The coding agent's own model + reasoning effort (ACP engine),
      // re-applied each turn so they stay editable. The copilot LLM is
      // whatever the chat composer picks — same as any other chat.
      agentModel: z.string().optional(),
      agentEffort: z.string().optional(),
    }),
    res: z.object({
      session: CodeSession,
    }),
  },
  'codeSession:list': {
    req: z.null(),
    res: z.object({
      sessions: z.array(CodeSession),
      statuses: z.record(z.string(), CodeSessionStatus),
    }),
  },
  'codeSession:update': {
    req: z.object({
      sessionId: z.string(),
      patch: CodeSession.pick({ title: true, policy: true, agent: true, agentModel: true, agentEffort: true, codeModeEnabled: true }).partial().extend({ clearPolicy: z.boolean().optional() }),
    }),
    res: z.object({
      session: CodeSession,
    }),
  },
  // Live model + effort choices for a coding agent, discovered from the engine
  // (cached per agent in the main process). Mirrors what `/model` would show.
  'codeMode:listModelOptions': {
    req: z.object({ agent: CodingAgent }),
    res: CodeAgentModelOptions,
  },
  // Done is a flag, not a lifecycle change: the worktree, branch and chat are
  // untouched. `done: false` reopens.
  'codeSession:setDone': {
    req: z.object({ sessionId: z.string(), done: z.boolean() }),
    res: z.object({ session: CodeSession }),
  },
  'codeSession:delete': {
    req: z.object({
      sessionId: z.string(),
      removeWorktree: z.boolean().optional(),
      deleteBranch: z.boolean().optional(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'codeSession:stop': {
    req: z.object({
      sessionId: z.string(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'codeSession:gitStatus': {
    req: z.object({
      sessionId: z.string(),
    }),
    res: z.object({
      isRepo: z.boolean(),
      branch: z.string().nullable(),
      hasCommits: z.boolean(),
      files: z.array(GitStatusFile),
    }),
  },
  'codeSession:fileDiff': {
    req: z.object({
      sessionId: z.string(),
      path: z.string(),
    }),
    res: z.object({
      oldText: z.string(),
      newText: z.string(),
      isBinary: z.boolean(),
      tooLarge: z.boolean(),
    }),
  },
  'codeSession:readdir': {
    req: z.object({
      sessionId: z.string(),
      relPath: z.string(),
    }),
    res: z.object({
      entries: z.array(z.object({
        name: z.string(),
        kind: z.enum(['file', 'dir']),
        size: z.number().optional(),
      })),
    }),
  },
  'codeSession:readFile': {
    req: z.object({
      sessionId: z.string(),
      relPath: z.string(),
    }),
    res: z.object({
      content: z.string(),
      isBinary: z.boolean(),
      tooLarge: z.boolean(),
    }),
  },
  'codeSession:mergeBack': {
    req: z.object({
      sessionId: z.string(),
    }),
    res: z.object({
      ok: z.boolean(),
      conflict: z.boolean().optional(),
      message: z.string(),
    }),
  },
  'codeSession:cleanupWorktree': {
    req: z.object({
      sessionId: z.string(),
      deleteBranch: z.boolean(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // main → renderer: live session status transitions from the status tracker.
  'codeSession:status': {
    req: z.object({
      sessionId: z.string(),
      status: CodeSessionStatus,
    }),
    res: z.null(),
  },
  // ==========================================================================
  // Embedded terminal (Code section): one PTY per coding session
  // ==========================================================================
  // Create-or-attach. Returns the scrollback backlog so a remounted view can
  // repaint what happened while it was closed.
  'terminal:ensure': {
    req: z.object({
      id: z.string(),
      cwd: z.string(),
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    res: z.object({
      backlog: z.string(),
      running: z.boolean(),
    }),
  },
  'terminal:input': {
    req: z.object({
      id: z.string(),
      data: z.string(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'terminal:resize': {
    req: z.object({
      id: z.string(),
      cols: z.number().int().positive(),
      rows: z.number().int().positive(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'terminal:dispose': {
    req: z.object({ id: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  // main → renderer streams
  'terminal:data': {
    req: z.object({ id: z.string(), data: z.string() }),
    res: z.null(),
  },
  'terminal:exit': {
    req: z.object({ id: z.string(), exitCode: z.number() }),
    res: z.null(),
  },
  'granola:setConfig': {
    req: z.object({
      enabled: z.boolean(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // ── Caffeinate (keep system awake, like macOS `caffeinate`) ──
  'power:getCaffeinate': {
    req: z.null(),
    res: z.object({ enabled: z.boolean() }),
  },
  'power:setCaffeinate': {
    req: z.object({ enabled: z.boolean() }),
    res: z.object({ enabled: z.boolean() }),
  },
  // Push: main → renderer when caffeinate state changes, so indicators stay live.
  'power:caffeinateChanged': {
    req: z.object({ enabled: z.boolean() }),
    res: z.null(),
  },
  // ── Mobile channels (WhatsApp / Telegram bridge) ─────────────
  'channels:getConfig': {
    req: z.null(),
    res: ChannelsConfig,
  },
  'channels:setConfig': {
    req: ChannelsConfig,
    res: z.object({ success: z.literal(true) }),
  },
  'channels:getStatus': {
    req: z.null(),
    res: ChannelsStatus,
  },
  'channels:whatsappLogout': {
    req: z.null(),
    res: z.object({ success: z.literal(true) }),
  },
  // Push: main → renderer status updates (QR rotation, connect/disconnect).
  'channels:status': {
    req: ChannelsStatus,
    res: z.null(),
  },
  'slack:getConfig': {
    req: z.null(),
    res: z.object({
      enabled: z.boolean(),
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
    }),
  },
  'slack:setConfig': {
    req: z.object({
      enabled: z.boolean(),
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'slack:cliStatus': {
    req: z.null(),
    res: z.object({
      available: z.boolean(),
      version: z.string().optional(),
      source: z.enum(['bundled', 'global', 'path']).optional(),
    }),
  },
  'slack:listWorkspaces': {
    req: z.null(),
    res: z.object({
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
      error: z.string().optional(),
      errorKind: SlackErrorKindSchema.optional(),
    }),
  },
  'slack:importDesktopAuth': {
    req: z.null(),
    res: z.object({
      ok: z.boolean(),
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
      error: z.string().optional(),
      errorKind: SlackErrorKindSchema.optional(),
    }),
  },
  'slack:quitAndImportDesktop': {
    req: z.null(),
    res: z.object({
      ok: z.boolean(),
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
      error: z.string().optional(),
      errorKind: SlackErrorKindSchema.optional(),
    }),
  },
  'slack:parseCurlAuth': {
    req: z.object({ curl: z.string() }),
    res: z.object({
      ok: z.boolean(),
      workspaces: z.array(z.object({ url: z.string(), name: z.string() })),
      error: z.string().optional(),
      errorKind: SlackErrorKindSchema.optional(),
    }),
  },
  'slack:knowledgeStatus': {
    req: z.null(),
    res: z.object({
      cli: z.object({
        available: z.boolean(),
        version: z.string().optional(),
        source: z.enum(['bundled', 'global', 'path']).optional(),
      }),
      sources: z.array(z.object({
        id: z.string(),
        enabled: z.boolean(),
        lastSyncAt: z.string().optional(),
        lastStatus: z.enum(['ok', 'error']).optional(),
        lastError: z.object({ kind: z.string(), message: z.string() }).optional(),
        nextDueAt: z.string().optional(),
      })),
    }),
  },
  'slack:listChannels': {
    req: z.object({
      workspaceUrl: z.string(),
    }),
    res: z.object({
      channels: z.array(z.object({
        id: z.string(),
        name: z.string(),
        isPrivate: z.boolean().optional(),
        isMember: z.boolean().optional(),
      })),
      error: z.string().optional(),
    }),
  },
  'slack:getRecentMessages': {
    req: z.object({
      limit: z.number().int().positive().max(20).optional(),
    }),
    res: z.object({
      enabled: z.boolean(),
      messages: z.array(z.object({
        id: z.string(),
        workspaceName: z.string().optional(),
        workspaceUrl: z.string().optional(),
        channelId: z.string().optional(),
        channelName: z.string().optional(),
        author: z.string().optional(),
        text: z.string(),
        ts: z.string(),
        url: z.string().optional(),
      })),
      error: z.string().optional(),
      errorKind: SlackErrorKindSchema.optional(),
    }),
  },
  'knowledgeSources:getConfig': {
    req: z.null(),
    res: z.object({
      sources: z.array(KnowledgeSourceConfigSchema),
    }),
  },
  'knowledgeSources:upsert': {
    req: KnowledgeSourceConfigSchema,
    res: z.object({
      sources: z.array(KnowledgeSourceConfigSchema),
    }),
  },
  'onboarding:getStatus': {
    req: z.null(),
    res: z.object({
      showOnboarding: z.boolean(),
    }),
  },
  'onboarding:markComplete': {
    req: z.null(),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Composio integration channels
  'composio:is-configured': {
    req: z.null(),
    res: z.object({
      configured: z.boolean(),
    }),
  },
  'composio:set-api-key': {
    req: z.object({
      apiKey: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'composio:initiate-connection': {
    req: z.object({
      toolkitSlug: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      redirectUrl: z.string().optional(),
      connectedAccountId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'composio:get-connection-status': {
    req: z.object({
      toolkitSlug: z.string(),
    }),
    res: z.object({
      isConnected: z.boolean(),
      status: z.string().optional(),
    }),
  },
  'composio:sync-connection': {
    req: z.object({
      toolkitSlug: z.string(),
      connectedAccountId: z.string(),
    }),
    res: z.object({
      status: z.string(),
    }),
  },
  'composio:disconnect': {
    req: z.object({
      toolkitSlug: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
    }),
  },
  'composio:list-connected': {
    req: z.null(),
    res: z.object({
      toolkits: z.array(z.string()),
    }),
  },
  'migration:check-composio-google': {
    req: z.null(),
    res: z.object({
      shouldShow: z.boolean(),
    }),
  },
  // Rowboat Apps (spec §13) — M1 local channels.
  'apps:serverStatus': {
    req: z.object({}),
    res: z.object({
      running: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'apps:list': {
    req: z.object({}),
    res: z.object({
      serverRunning: z.boolean(),
      serverError: z.string().optional(),
      apps: z.array(AppSummarySchema),
    }),
  },
  'apps:get': {
    req: z.object({ folder: z.string() }),
    res: z.object({
      app: AppSummarySchema,
      readme: z.string().optional(),
      rollbackAvailable: z.boolean(),
    }),
  },
  'apps:create': {
    req: z.object({ folder: z.string(), name: z.string(), description: z.string() }),
    res: z.object({ app: AppSummarySchema }),
  },
  'apps:delete': {
    req: z.object({ folder: z.string() }),
    res: z.object({ ok: z.literal(true) }),
  },
  'apps:setTheme': {
    req: z.object({ theme: z.enum(['light', 'dark']) }),
    res: z.object({ ok: z.literal(true) }),
  },
  // Catalog + install/update (spec §12–13).
  'apps:catalogIndex': {
    req: z.object({ force: z.boolean().optional() }),
    res: z.object({ records: z.array(RegistryRecordSchema), stale: z.boolean(), fetchedAt: z.string() }),
  },
  'apps:catalogSearch': {
    req: z.object({ query: z.string() }),
    res: z.object({ records: z.array(RegistryRecordSchema) }),
  },
  // GitHub star counts (catalog ranking) + the signed-in user's starred set.
  'apps:catalogStars': {
    req: z.object({ repos: z.array(z.string()) }),
    res: z.object({
      stars: z.record(z.string(), z.number()),
      starred: z.record(z.string(), z.boolean()),
    }),
  },
  'apps:star': {
    req: z.object({ repo: z.string(), star: z.boolean() }),
    res: z.object({ starred: z.boolean() }),
  },
  'apps:catalogDetail': {
    req: z.object({ name: z.string() }),
    res: z.object({
      record: RegistryRecordSchema,
      manifest: RowboatAppManifestSchema.optional(),
      readme: z.string().optional(),
      installedFolder: z.string().optional(),
    }),
  },
  'apps:install': {
    req: z.object({ name: z.string(), confirmed: z.boolean().optional() }),
    res: z.object({
      status: z.enum(['preview', 'installed']),
      name: z.string().optional(),
      version: z.string().optional(),
      description: z.string().optional(),
      capabilities: z.array(z.string()).optional(),
      agents: z.array(z.string()).optional(),
      app: AppSummarySchema.optional(),
    }),
  },
  'apps:installFromUrl': {
    req: z.object({ url: z.string(), confirmed: z.boolean() }),
    res: z.object({
      status: z.enum(['preview', 'installed']),
      name: z.string().optional(),
      version: z.string().optional(),
      description: z.string().optional(),
      capabilities: z.array(z.string()).optional(),
      agents: z.array(z.string()).optional(),
      updateSource: z.enum(['github', 'none']).optional(),
      app: AppSummarySchema.optional(),
    }),
  },
  'apps:uninstall': {
    req: z.object({ folder: z.string() }),
    res: z.object({ ok: z.literal(true) }),
  },
  'apps:checkUpdate': {
    req: z.object({ folder: z.string() }),
    res: z.object({ current: z.string(), latest: z.string(), updateAvailable: z.boolean() }),
  },
  'apps:update': {
    req: z.object({
      folder: z.string(),
      confirmOverwriteModified: z.boolean().optional(),
      confirmNewCapabilities: z.boolean().optional(),
    }),
    res: z.object({ app: AppSummarySchema }),
  },
  'apps:rollback': {
    req: z.object({ folder: z.string() }),
    res: z.object({ app: AppSummarySchema }),
  },
  // Advisory progress pushes for long-running app operations (§13).
  'apps:progress': {
    req: z.object({ folder: z.string(), step: z.string(), detail: z.string().optional() }),
    res: z.null(),
  },
  'apps:publish': {
    req: z.object({ folder: z.string() }),
    res: z.object({
      status: z.enum(['published', 'pending']),
      repoUrl: z.string(),
      releaseUrl: z.string(),
      prUrl: z.string().optional(),
    }),
  },
  'apps:publishUpdate': {
    req: z.object({ folder: z.string(), increment: z.enum(['patch', 'minor', 'major']) }),
    res: z.object({ version: z.string(), releaseUrl: z.string() }),
  },
  'apps:registerExisting': {
    req: z.object({ name: z.string(), repo: z.string() }),
    res: z.object({ status: z.enum(['published', 'pending']), prUrl: z.string() }),
  },
  // GitHub auth (device flow) — required only for publishing apps (spec §10).
  'githubAuth:start': {
    req: z.object({}),
    res: z.object({ userCode: z.string(), verificationUri: z.string(), expiresIn: z.number() }),
  },
  'githubAuth:poll': {
    req: z.object({}),
    res: z.object({
      status: z.enum(['pending', 'authorized', 'expired', 'denied']),
      login: z.string().optional(),
    }),
  },
  'githubAuth:status': {
    req: z.object({}),
    res: z.object({ signedIn: z.boolean(), login: z.string().optional() }),
  },
  'githubAuth:signOut': {
    req: z.object({}),
    res: z.object({ ok: z.literal(true) }),
  },
  'composio:didConnect': {
    req: z.object({
      toolkitSlug: z.string(),
      success: z.boolean(),
      error: z.string().optional(),
    }),
    res: z.null(),
  },
  // Composio Tools Library channels
  'composio:list-toolkits': {
    req: z.object({}),
    res: ZListToolkitsResponse,
  },
  // Mini Apps: execute a Composio tool by slug (scoped to a connected toolkit).
  'composio:execute-tool': {
    req: z.object({
      toolkitSlug: z.string(),
      toolSlug: z.string(),
      arguments: z.record(z.string(), z.unknown()).optional(),
    }),
    res: z.object({
      successful: z.boolean(),
      data: z.unknown().optional(),
      error: z.string().optional(),
    }),
  },
  // Mini Apps: search Composio tools within a toolkit (returns slugs + schemas).
  'composio:search-tools': {
    req: z.object({
      toolkitSlug: z.string(),
      query: z.string(),
    }),
    res: z.object({
      tools: z.array(z.object({
        slug: z.string(),
        name: z.string(),
        description: z.string().optional(),
      })),
      error: z.string().optional(),
    }),
  },
  // TypeSafe (Jev), the System One judgment API behind the Spaces composer's
  // Auto toggle (2026-09-22). The key lives in ~/.rowboat/config/typesafe.json
  // and never reaches the renderer, which only learns whether one is set.
  'typesafe:isConfigured': {
    req: z.null(),
    res: z.object({ configured: z.boolean() }),
  },
  // Saving verifies the key with one tiny request: a rejected key is refused
  // (error); an unreachable API saves it and says so (warning).
  'typesafe:setApiKey': {
    req: z.object({ apiKey: z.string() }),
    res: z.object({ success: z.boolean(), error: z.string().optional(), warning: z.string().optional() }),
  },
  'typesafe:clearApiKey': {
    req: z.null(),
    res: z.object({ success: z.literal(true) }),
  },
  // Agent schedule channels
  'agent-schedule:getConfig': {
    req: z.null(),
    res: AgentScheduleConfig,
  },
  'agent-schedule:getState': {
    req: z.null(),
    res: AgentScheduleState,
  },
  'agent-schedule:updateAgent': {
    req: z.object({
      agentName: z.string(),
      entry: AgentScheduleEntry,
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  'agent-schedule:deleteAgent': {
    req: z.object({
      agentName: z.string(),
    }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Shell integration channels
  'shell:previewFile': {
    req: z.object({ path: z.string() }),
    res: z.object({ url: z.string(), path: z.string(), name: z.string(), size: z.number(), mtimeMs: z.number() }),
  },
  'shell:releaseFilePreview': {
    req: z.object({ url: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'shell:openPath': {
    req: z.object({ path: z.string() }),
    res: z.object({ error: z.string().optional() }),
  },
  'shell:showItemInFolder': {
    req: z.object({ path: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  'shell:readFileBase64': {
    req: z.object({ path: z.string() }),
    res: z.object({ data: z.string(), mimeType: z.string(), size: z.number() }),
  },
  // Spreadsheet viewer: windowed read of a local .xlsx/.xls/.csv/.tsv file.
  // `path` is the local file; with `space` (a space file, by asset id) or
  // `attachment` (a message blob) it is only the display name.
  'spreadsheet:load': {
    req: z.object({
      path: z.string(),
      space: z.object({ orgId: z.string(), spaceId: z.string(), assetId: z.string(), version: z.number().int().min(1) }).optional(),
      attachment: z.object({ orgId: z.string(), spaceId: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
      sheet: z.string().optional(),
      offset: z.number().int().min(0),
      limit: z.number().int().min(1).max(1000),
    }),
    res: z.object({
      format: z.enum(['xlsx', 'xls', 'csv', 'tsv']),
      sheets: z.array(z.object({
        name: z.string(),
        rowCount: z.number(),
        columnCount: z.number(),
      })),
      activeSheet: z.string(),
      rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
      // Formatted text per cell (dates/currency/percent as Excel shows them)
      display: z.array(z.array(z.string().nullable())),
      // Row 1 of the sheet, for the viewer's pinned-header mode
      firstRow: z.array(z.union([z.string(), z.number(), z.boolean(), z.null()])).nullable(),
      firstRowDisplay: z.array(z.string().nullable()).nullable(),
      offset: z.number(),
      totalRows: z.number(),
      totalColumns: z.number(),
      etag: z.string(),
    }),
  },
  // Spreadsheet viewer: locate cells matching a query in one sheet
  'spreadsheet:find': {
    req: z.object({
      path: z.string(),
      space: z.object({ orgId: z.string(), spaceId: z.string(), assetId: z.string(), version: z.number().int().min(1) }).optional(),
      attachment: z.object({ orgId: z.string(), spaceId: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/) }).optional(),
      sheet: z.string().optional(),
      query: z.string(),
      maxMatches: z.number().int().min(1).max(5000).optional(),
    }),
    res: z.object({
      activeSheet: z.string(),
      matches: z.array(z.object({ row: z.number(), col: z.number() })),
      total: z.number(),
    }),
  },
  // Native dialog channels
  'dialog:openDirectory': {
    req: z.object({
      defaultPath: z.string().optional(),
      title: z.string().optional(),
    }),
    res: z.object({
      path: z.string().nullable(),
    }),
  },
  'dialog:openFiles': {
    req: z.object({
      defaultPath: z.string().optional(),
      title: z.string().optional(),
    }),
    res: z.object({
      paths: z.array(z.string()),
    }),
  },
  // Knowledge version history channels
  'knowledge:history': {
    req: z.object({ path: RelPath }),
    res: z.object({
      commits: z.array(z.object({
        oid: z.string(),
        message: z.string(),
        timestamp: z.number(),
        author: z.string(),
      })),
    }),
  },
  'knowledge:fileAtCommit': {
    req: z.object({ path: RelPath, oid: z.string() }),
    res: z.object({ content: z.string() }),
  },
  'knowledge:restore': {
    req: z.object({ path: RelPath, oid: z.string() }),
    res: z.object({ ok: z.literal(true) }),
  },
  'knowledge:didCommit': {
    req: z.object({}),
    res: z.null(),
  },
  // The Brain's note index (B3, 2026-12-22): the whole index on first read,
  // then only what changed since the cursor the window holds.
  'knowledge:noteIndex': {
    req: z.object({ since: NoteIndexCursor.nullable().optional() }),
    res: NoteIndexDelta,
  },
  // Pushed when the index moves on, so windows ask for the delta.
  'knowledge:noteIndexChanged': {
    req: NoteIndexCursor,
    res: z.null(),
  },
  // A note's backlinks and unlinked mentions (B4, 2026-12-22).
  'knowledge:references': {
    req: z.object({ path: z.string() }),
    res: NoteReferences,
  },
  // Turn one unlinked mention into a [[link]] in the note that holds it. Refused
  // (ok: false) when the text at line:col is no longer the mention.
  'knowledge:linkMention': {
    req: z.object({ path: z.string(), line: z.number(), col: z.number(), match: z.string(), target: z.string() }),
    res: z.object({ ok: z.boolean() }),
  },
  // Today's scratch note (B5, 2026-12-23): opened, made with its date heading
  // on first use. The renderer names the day, its own, not main's UTC guess.
  'knowledge:dailyNote': {
    req: z.object({ date: z.string() }),
    res: z.object({ path: z.string(), created: z.boolean() }),
  },
  // One capture added at the bottom of the day's note, made first if need be.
  'knowledge:captureDaily': {
    req: z.object({ date: z.string(), text: z.string(), time: z.string().optional() }),
    res: z.object({ path: z.string(), created: z.boolean() }),
  },
  // Google Docs linked knowledge files
  'google-docs:getStatus': {
    req: z.null(),
    res: z.object({
      connected: z.boolean(),
      hasRequiredScopes: z.boolean(),
      missingScopes: z.array(z.string()),
    }),
  },
  'google-docs:import': {
    req: z.object({
      fileId: z.string().min(1),
      targetFolder: RelPath,
    }),
    res: z.object({
      path: RelPath,
      doc: z.object({
        id: z.string(),
        name: z.string(),
        url: z.string(),
        modifiedTime: z.string().nullable(),
        owner: z.string().nullable(),
      }),
    }),
  },
  // Managed OAuth-redirect Picker: the Rowboat backend runs the pick with the
  // company Google client; the desktop opens the start URL, waits for the deep
  // link, and imports with the existing managed token. No API key or BYOK creds.
  'google-docs:pickViaManaged': {
    req: z.object({
      targetFolder: RelPath,
    }),
    res: z.object({
      path: RelPath,
      doc: z.object({
        id: z.string(),
        name: z.string(),
        url: z.string(),
        modifiedTime: z.string().nullable(),
        owner: z.string().nullable(),
      }),
    }).nullable(),
  },
  'google-docs:refreshSnapshot': {
    req: z.object({
      path: RelPath,
    }),
    res: z.object({
      ok: z.literal(true),
      syncedAt: z.string(),
    }),
  },
  'google-docs:sync': {
    req: z.object({
      path: RelPath,
      // Overwrite the Google Doc even if it changed remotely since last sync.
      force: z.boolean().optional(),
      // Legacy field from the markdown-link path; ignored by the .docx sync.
      markdown: z.string().optional(),
    }),
    res: z.object({
      synced: z.boolean(),
      syncedAt: z.string().optional(),
      // True when a remote edit was detected and the push was held back.
      conflict: z.boolean().optional(),
      error: z.string().optional(),
    }),
  },
  // Is this local .docx linked to a Google Doc? Drives the sync UI in the viewer.
  'google-docs:getLink': {
    req: z.object({
      path: RelPath,
    }),
    res: z.object({
      link: z.object({
        id: z.string(),
        url: z.string(),
        title: z.string(),
        syncedAt: z.string(),
        remoteModifiedTime: z.string().optional(),
      }).nullable(),
    }),
  },
  // Search channels
  'search:query': {
    req: z.object({
      query: z.string(),
      limit: z.number().optional(),
      types: z.array(z.enum(['knowledge', 'chat'])).optional(),
    }),
    res: z.object({
      results: z.array(z.object({
        type: z.enum(['knowledge', 'chat']),
        title: z.string(),
        preview: z.string(),
        path: z.string(),
      })),
    }),
  },
  // Voice mode channels
  'voice:getConfig': {
    req: z.null(),
    res: z.object({
      deepgram: z.object({ apiKey: z.string() }).nullable(),
      elevenlabs: z.object({ apiKey: z.string(), voiceId: z.string().optional() }).nullable(),
    }),
  },
  'voice:synthesize': {
    req: z.object({
      text: z.string(),
      /** Whose voice, in a group huddle (2026-12-20); absent, the one voice everything else uses. */
      voiceId: z.string().regex(/^[A-Za-z0-9]{1,64}$/).optional(),
    }),
    res: z.object({
      audioBase64: z.string(),
      mimeType: z.string(),
    }),
  },
  // Streaming TTS: main starts the synthesis and pushes audio chunks over
  // 'voice:tts-chunk' as they arrive, so playback can begin on the first
  // chunk instead of after the full body (~0.5-1s earlier first-audio).
  'voice:synthesizeStreamStart': {
    req: z.object({
      requestId: z.string(),
      text: z.string(),
      // A live call (huddles, 2026-11-30): Rowboat's streaming voice route.
      live: z.boolean().optional(),
      /** Whose voice, in a group huddle (2026-12-20); absent, the one voice everything else uses. */
      voiceId: z.string().regex(/^[A-Za-z0-9]{1,64}$/).optional(),
    }),
    res: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'voice:synthesizeStreamCancel': {
    req: z.object({ requestId: z.string() }),
    res: z.object({}),
  },
  // Dictation cleanup: the Spaces composer sends the raw STT transcript and
  // places the returned Slack-ready text (background-agents task model) into
  // the input box as an editable draft. null = unusable input or no usable
  // output — the caller falls back to the raw transcript.
  'voice:formatDictation': {
    req: z.object({ text: z.string() }),
    res: z.object({ text: z.string().nullable() }),
  },
  // Push channel: main → renderer with streaming TTS audio. `done: true`
  // (possibly with a final chunk) ends the stream; `error` aborts it.
  'voice:tts-chunk': {
    req: z.object({
      requestId: z.string(),
      chunkBase64: z.string().optional(),
      done: z.boolean(),
      error: z.string().optional(),
    }),
    res: z.null(),
  },
  // Ensures the OS-level microphone permission is settled before capturing.
  // On first-ever use (macOS) the permission is 'not-determined'; resolving
  // the native prompt up front prevents the in-flight getUserMedia from
  // rejecting on the first mic click.
  'voice:ensureMicAccess': {
    req: z.null(),
    res: z.object({
      granted: z.boolean(),
    }),
  },
  // Same as ensureMicAccess but for the camera — settles the macOS TCC
  // permission before video mode calls getUserMedia({ video: true }).
  'voice:ensureCameraAccess': {
    req: z.null(),
    res: z.object({
      granted: z.boolean(),
    }),
  },
  // Video-mode popout: show/hide the small always-on-top window (user +
  // mascot tiles) that floats over everything for the duration of a screen
  // share, Meet-style.
  'video:setPopout': {
    req: z.object({ show: z.boolean() }),
    res: z.object({}),
  },
  // Main-window renderer pushes the current call state; the main process
  // caches it and relays to the popout window (replayed on popout load).
  'video:popoutState': {
    req: z.object({
      ttsState: z.enum(['idle', 'synthesizing', 'speaking']),
      status: z.enum(['idle', 'listening', 'thinking', 'speaking']).nullable(),
      cameraOn: z.boolean(),
      // User mute: mic audio and frame capture are both paused.
      micMuted: z.boolean(),
      screenSharing: z.boolean(),
      // Output mute: replies are not spoken while set (input mute is micMuted).
      speakerMuted: z.boolean(),
      // High-level "what's happening" while a turn runs ("Searching the
      // web…", "Reasoning…") — tool NAMES only, never arguments.
      activityText: z.string().nullable(),
      // Live transcript of the in-progress utterance.
      interimText: z.string().nullable(),
      // A quick ⌘ tap locked hands-free capture (until the next tap).
      pttLocked: z.boolean(),
      // Latest assistant reply of this call (streaming) — readable in the
      // pill's response panel without switching back to the app.
      responseText: z.string().nullable(),
      questionText: z.string().nullable(),
    }),
    res: z.object({}),
  },
  // Main-window renderer → main: a batch of recording-waveform amplitudes
  // (the voice hook's auto-gained per-frame levels, ~16/s) for the
  // companion's recording bar. Relayed, never cached — a waveform is only
  // meaningful live. (Audio itself can't cross windows; a few numbers a
  // second can.)
  'video:popoutLevels': {
    req: z.object({ levels: z.array(z.number()) }),
    res: z.object({}),
  },
  // Popout → main: grow/shrink the pill window as the response panel
  // opens/closes (height clamped in main).
  'video:popoutResize': {
    req: z.object({ height: z.number() }),
    res: z.object({}),
  },
  // Popout window → fetch the latest cached call state on mount. The
  // did-finish-load replay can race the React listener registration, and the
  // popout must never guess (a wrong camera-on default flashes the user's
  // video before the first state push corrects it).
  'video:getPopoutState': {
    req: z.null(),
    res: z.object({
      state: z
        .object({
          ttsState: z.enum(['idle', 'synthesizing', 'speaking']),
          status: z.enum(['idle', 'listening', 'thinking', 'speaking']).nullable(),
          cameraOn: z.boolean(),
          micMuted: z.boolean(),
          screenSharing: z.boolean(),
          speakerMuted: z.boolean(),
          activityText: z.string().nullable(),
          interimText: z.string().nullable(),
          pttLocked: z.boolean(),
          responseText: z.string().nullable(),
          questionText: z.string().nullable(),
        })
        .nullable(),
    }),
  },
  // Popout control bar → main process → relayed to the app window, which
  // executes the action on the live call. 'expand' additionally focuses the
  // main app window (handled in the main process). 'ptt-down'/'ptt-up' are
  // the on-screen talk button's press/release edges; 'ptt-cancel' discards
  // an open capture without sending (the composer recording bar's ✕).
  'video:popoutAction': {
    req: z.object({
      action: z.enum(['toggle-mic', 'toggle-camera', 'toggle-share', 'toggle-speaker', 'stop-speaking', 'ptt-down', 'ptt-up', 'ptt-cancel', 'end-call', 'expand']),
    }),
    res: z.object({}),
  },
  // Push channel: main → popout window with the latest call state.
  'video:popout-state': {
    req: z.object({
      ttsState: z.enum(['idle', 'synthesizing', 'speaking']),
      status: z.enum(['idle', 'listening', 'thinking', 'speaking']).nullable(),
      cameraOn: z.boolean(),
      micMuted: z.boolean(),
      screenSharing: z.boolean(),
      // Output mute: replies are not spoken while set (input mute is micMuted).
      speakerMuted: z.boolean(),
      // High-level "what's happening" while a turn runs ("Searching the
      // web…", "Reasoning…") — tool NAMES only, never arguments.
      activityText: z.string().nullable(),
      interimText: z.string().nullable(),
      pttLocked: z.boolean(),
      responseText: z.string().nullable(),
      questionText: z.string().nullable(),
    }),
    res: z.null(),
  },
  // Push channel: main → companion with a recording-waveform level batch.
  'video:popout-levels': {
    req: z.object({ levels: z.array(z.number()) }),
    res: z.null(),
  },
  // Push channel: main → app window with a popout control-bar action.
  'video:popout-action': {
    req: z.object({
      action: z.enum(['toggle-mic', 'toggle-camera', 'toggle-share', 'toggle-speaker', 'stop-speaking', 'ptt-down', 'ptt-up', 'ptt-cancel', 'end-call', 'expand']),
    }),
    res: z.null(),
  },
  // Renderer → main: whether a screen share (call or quick-ask) is currently
  // live. Gates the assistant's screen-pointer tool — pointing at a screen
  // the user isn't sharing would be pure confusion — and tears the pointer
  // overlay down the moment the share ends.
  'screenPointer:setShareActive': {
    req: z.object({ active: z.boolean() }),
    res: z.object({}),
  },
  // Push channel: main → pointer-overlay window with the current pointer
  // state. `nonce` re-triggers the ping animation when the assistant points
  // twice at the same spot; coordinates are fractions of the display.
  'screen-pointer:state': {
    req: z.object({
      visible: z.boolean(),
      x: z.number(),
      y: z.number(),
      label: z.string().nullable(),
      nonce: z.number(),
    }),
    res: z.null(),
  },
  // Overlay window → fetch the current pointer state on mount. Same race as
  // video:getPopoutState: the did-finish-load replay can fire before the
  // React listener registers, and a missed push means an invisible pointer.
  'screenPointer:getState': {
    req: z.null(),
    res: z.object({
      state: z
        .object({
          visible: z.boolean(),
          x: z.number(),
          y: z.number(),
          label: z.string().nullable(),
          nonce: z.number(),
        })
        .nullable(),
    }),
  },
  'meeting:checkScreenPermission': {
    req: z.null(),
    res: z.object({
      granted: z.boolean(),
    }),
  },
  'meeting:openScreenRecordingSettings': {
    req: z.null(),
    res: z.object({ success: z.boolean() }),
  },
  'meeting:summarize': {
    req: z.object({
      transcript: z.string(),
      meetingStartTime: z.string().optional(),
      calendarEventJson: z.string().optional(),
    }),
    res: z.object({
      notes: z.string(),
    }),
  },
  // Resolve a meeting's attendees against the knowledge base — returns each
  // attendee's existing person note (or null). Deterministic, no LLM; powers
  // the ambient "Next up" prep card.
  'meeting-prep:resolve': {
    req: z.object({
      attendees: z.array(z.object({
        email: z.string().optional(),
        displayName: z.string().optional(),
        self: z.boolean().optional(),
      })),
      // When provided, the response includes any pre-generated prep note for
      // this calendar event (matched by the eventId stamped in frontmatter).
      eventId: z.string().optional(),
    }),
    res: z.object({
      attendees: z.array(z.object({
        label: z.string(),
        email: z.string().optional(),
        displayName: z.string().optional(),
        note: z.object({
          path: z.string(),
          name: z.string(),
          role: z.string().optional(),
          organization: z.string().optional(),
          markdown: z.string(),
        }).nullable(),
      })),
      organizations: z.array(z.object({
        path: z.string(),
        name: z.string(),
        markdown: z.string(),
      })),
      // The pre-generated prep note (brief + path), if one exists for eventId.
      prepNote: z.object({
        path: z.string(),
        brief: z.string(),
      }).nullable(),
      matchedCount: z.number().int().nonnegative(),
      unmatchedCount: z.number().int().nonnegative(),
    }),
  },
  // Inline task schedule classification
  'export:note': {
    req: z.object({
      markdown: z.string(),
      format: z.enum(['md', 'pdf', 'docx']),
      title: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'inline-task:classifySchedule': {
    req: z.object({
      instruction: z.string(),
    }),
    res: z.object({
      schedule: z.union([
        z.object({ type: z.literal('cron'), expression: z.string(), startDate: z.string(), endDate: z.string(), label: z.string() }),
        z.object({ type: z.literal('window'), cron: z.string(), startTime: z.string(), endTime: z.string(), startDate: z.string(), endDate: z.string(), label: z.string() }),
        z.object({ type: z.literal('once'), runAt: z.string(), label: z.string() }),
      ]).nullable(),
    }),
  },
  'inline-task:process': {
    req: z.object({
      instruction: z.string(),
      noteContent: z.string(),
      notePath: z.string(),
    }),
    res: z.object({
      instruction: z.string(),
      schedule: z.union([
        z.object({ type: z.literal('cron'), expression: z.string(), startDate: z.string(), endDate: z.string() }),
        z.object({ type: z.literal('window'), cron: z.string(), startTime: z.string(), endTime: z.string(), startDate: z.string(), endDate: z.string() }),
        z.object({ type: z.literal('once'), runAt: z.string() }),
      ]).nullable(),
      scheduleLabel: z.string().nullable(),
      response: z.string().nullable(),
    }),
  },
  // Live-note channels
  'live-note:run': {
    req: z.object({
      filePath: z.string(),
      context: z.string().optional(),
    }),
    res: z.object({
      success: z.boolean(),
      runId: z.string().nullable().optional(),
      action: z.enum(['replace', 'no_update']).optional(),
      summary: z.string().nullable().optional(),
      contentAfter: z.string().nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'live-note:get': {
    req: z.object({
      filePath: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      // Fresh, authoritative live-note object from frontmatter, or null when
      // the note is passive. Renderer should use this for display/edit —
      // never a stale cached copy.
      live: LiveNoteSchema.nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'live-note:set': {
    req: z.object({
      filePath: z.string(),
      live: LiveNoteSchema,
    }),
    res: z.object({
      success: z.boolean(),
      live: LiveNoteSchema.nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'live-note:setActive': {
    req: z.object({
      filePath: z.string(),
      active: z.boolean(),
    }),
    res: z.object({
      success: z.boolean(),
      live: LiveNoteSchema.nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'live-note:delete': {
    req: z.object({
      filePath: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'live-note:stop': {
    req: z.object({
      filePath: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'live-note:listNotes': {
    req: z.null(),
    res: z.object({
      notes: z.array(z.object({
        path: RelPath,
        createdAt: z.string().nullable(),
        lastRunAt: z.string().nullable(),
        isActive: z.boolean(),
        objective: z.string(),
      })),
    }),
  },
  // Todo (home to-do list) channels
  'todo:get': {
    req: z.null(),
    res: z.object({
      list: TodoListSchema,
      // Keys of items with a run currently in flight — ephemeral state, never
      // in the file; the renderer overlays spinners from this + todo:events.
      running: z.array(z.string()),
      // Item key → sessionId for items whose thread exists; "open in chat"
      // binds the chat dock to that session.
      sessions: z.record(z.string(), z.string()),
      // Pending planner suggestions (todo/suggestions.md) — accepted onto
      // the list or declined, never auto-added.
      suggestions: z.array(z.string()),
    }),
  },
  // Targeted edits by item id (2026-12-21, sprint T2). They replaced
  // todo:save, which sent the whole list on every edit.
  'todo:update': {
    req: z.object({
      key: z.string(),
      // Line text; its trailing tokens set due/snooze/priority and a
      // missing token clears that field.
      text: z.string().optional(),
      due: z.string().nullable().optional(),
      snoozeUntil: z.string().nullable().optional(),
      priority: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable().optional(),
    }),
    res: z.object({
      success: z.boolean(),
      item: TodoItemSchema.optional(),
      error: z.string().optional(),
    }),
  },
  'todo:toggle': {
    req: z.object({ key: z.string(), checked: z.boolean() }),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  'todo:remove': {
    req: z.object({ key: z.string() }),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  'todo:move': {
    req: z.object({ key: z.string(), targetKey: z.string(), position: z.enum(['before', 'after']) }),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  'todo:addItem': {
    req: z.object({
      text: z.string(),
      // Fire the item's run immediately (composer delegate / @rowboat typed).
      run: z.boolean(),
      // Files given at creation — copied into todo/attachments and linked
      // on the item's line.
      attachments: z.array(z.object({
        path: z.string(),
        name: z.string(),
      })).optional(),
      // Composer model selection (with its paired reasoning effort) —
      // overrides the todo agent's model when the item runs now.
      model: z.object({
        provider: z.string(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
      }).optional(),
      // Chat-parity permission posture for the run: 'auto' (default) uses
      // the permission judge; 'manual' suspends for the user's approval.
      permissionMode: z.enum(['auto', 'manual']).optional(),
      // Code dispatch (the Helm): materialize a real code session on the
      // item's thread before it runs — worktree lane by default, a row in
      // the Code section, status tracking. The agent's code_agent_run then
      // resolves the pin server-side.
      code: z.object({
        projectId: z.string(),
        agent: z.enum(['claude', 'codex']).optional(),
        isolation: z.enum(['in-repo', 'worktree']).optional(),
      }).optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Fire a run for one item, identified by its normalized line text.
  // Fire-and-forget: progress and completion arrive on todo:events.
  // Carries the same model/permission overrides as todo:addItem so the run
  // and retry chips honor the composer's picker instead of silently falling
  // back to the default model.
  'todo:runItem': {
    req: z.object({
      key: z.string(),
      context: z.string().optional(),
      model: z.object({
        provider: z.string(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
      }).optional(),
      permissionMode: z.enum(['auto', 'manual']).optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Stop the live run on one item (or `chat:<sessionId>` thread) — the
  // mistaken-assign escape hatch. The cancelled turn settles as 'Stopped'
  // on todo:events, which clears the spinner.
  'todo:stopRun': {
    req: z.object({
      key: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Home-stream chat threads: a plain message from the home composer starts
  // a copilot session; replies continue it. Events ride todo:events keyed
  // `chat:<sessionId>`.
  'todo:startChat': {
    req: z.object({
      text: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      sessionId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'todo:chatReply': {
    req: z.object({
      sessionId: z.string(),
      message: z.string(),
      attachments: z.array(z.object({
        path: z.string(),
        name: z.string(),
      })).optional(),
      model: z.object({
        provider: z.string(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
      }).optional(),
      // Chat-parity permission posture for the run: 'auto' (default) uses
      // the permission judge; 'manual' suspends for the user's approval.
      permissionMode: z.enum(['auto', 'manual']).optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // The compact bubble lens over any session (stream threads).
  'todo:getSessionConversation': {
    req: z.object({
      sessionId: z.string(),
    }),
    res: z.object({
      bubbles: z.array(TodoChatBubbleSchema),
    }),
  },
  // Add a sub-item under an existing top-level item (one level only).
  'todo:addSubItem': {
    req: z.object({
      parentKey: z.string(),
      text: z.string(),
      run: z.boolean(),
      attachments: z.array(z.object({
        path: z.string(),
        name: z.string(),
      })).optional(),
      model: z.object({
        provider: z.string(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
      }).optional(),
      // Chat-parity permission posture for the run: 'auto' (default) uses
      // the permission judge; 'manual' suspends for the user's approval.
      permissionMode: z.enum(['auto', 'manual']).optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Compact conversation view of an item's session: each turn's user message
  // and the agent's final reply (with todo-report links). Derived, not stored.
  'todo:getConversation': {
    req: z.object({
      key: z.string(),
    }),
    res: z.object({
      sessionId: z.string().nullable(),
      bubbles: z.array(TodoChatBubbleSchema),
    }),
  },
  // Inline comment on an item — the next user message in its session
  // (answers a pending ask-human question when one is waiting). Reopens a
  // checked item. Fire-and-forget like todo:runItem.
  'todo:comment': {
    req: z.object({
      key: z.string(),
      message: z.string(),
      attachments: z.array(z.object({
        path: z.string(),
        name: z.string(),
      })).optional(),
      model: z.object({
        provider: z.string(),
        model: z.string(),
        effort: z.enum(['low', 'medium', 'high']).optional(),
      }).optional(),
      // Chat-parity permission posture for the run: 'auto' (default) uses
      // the permission judge; 'manual' suspends for the user's approval.
      permissionMode: z.enum(['auto', 'manual']).optional(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Archive checked items (receipts intact) to todo/archive/<YYYY-MM>.md.
  'todo:clearCompleted': {
    req: z.null(),
    res: z.object({
      success: z.boolean(),
      archived: z.number().optional(),
      error: z.string().optional(),
    }),
  },
  // Dismiss = move to the archive (never delete); restorable from the
  // "Done & dismissed" section. wasProposed lets the renderer offer the
  // "don't suggest things like this" teaching affordance.
  'todo:dismiss': {
    req: z.object({
      key: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      wasProposed: z.boolean().optional(),
      error: z.string().optional(),
    }),
  },
  // Accept a pending suggestion: it leaves the tray and joins the list
  // (with its via-rowboat badge); recorded as a positive 'kept' signal.
  'todo:acceptSuggestion': {
    req: z.object({
      text: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Decline a pending suggestion: leaves the tray, recorded as 'dismissed'.
  'todo:declineSuggestion': {
    req: z.object({
      text: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // The planner's Home-surface controls: on/off + frequency presets.
  'todo:getPlanner': {
    req: z.null(),
    res: z.object({
      slug: z.string().nullable(),
      active: z.boolean(),
      frequency: z.enum(['morning', 'twice', 'thrice']),
    }),
  },
  'todo:setPlanner': {
    req: z.object({
      active: z.boolean().optional(),
      frequency: z.enum(['morning', 'twice', 'thrice']).optional(),
    }),
    res: z.object({
      slug: z.string().nullable(),
      active: z.boolean(),
      frequency: z.enum(['morning', 'twice', 'thrice']),
    }),
  },
  // "Don't suggest things like this" — writes a rule into the Your-rules
  // section of todo/preferences.md and records the signal.
  'todo:teach': {
    req: z.object({
      text: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Recent archived items (done + dismissed), newest first.
  'todo:listArchived': {
    req: z.null(),
    res: z.object({
      items: z.array(z.object({
        month: z.string(),
        blockIndex: z.number(),
        date: z.string().nullable(),
        item: TodoItemSchema,
      })),
    }),
  },
  // Permanently delete an archived item — the one true delete, only
  // reachable from the archive. Same handle contract as todo:restore.
  'todo:deleteArchived': {
    req: z.object({
      month: z.string(),
      blockIndex: z.number(),
      key: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Bring an archived item back onto the list (unchecked). The
  // (month, blockIndex) handle comes from todo:listArchived; key guards
  // against staleness.
  'todo:restore': {
    req: z.object({
      month: z.string(),
      blockIndex: z.number(),
      key: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  // Background-task channels
  'bg-task:run': {
    req: z.object({
      slug: z.string(),
      context: z.string().optional(),
    }),
    res: z.object({
      success: z.boolean(),
      runId: z.string().nullable().optional(),
      summary: z.string().nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'bg-task:get': {
    req: z.object({
      slug: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      task: BackgroundTaskSchema.nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'bg-task:patch': {
    req: z.object({
      slug: z.string(),
      partial: BackgroundTaskSchema.partial(),
    }),
    res: z.object({
      success: z.boolean(),
      task: BackgroundTaskSchema.nullable().optional(),
      error: z.string().optional(),
    }),
  },
  'bg-task:create': {
    req: z.object({
      name: z.string(),
      instructions: z.string(),
      triggers: TriggersSchema.optional(),
      projectId: z.string().optional(),
      model: z.string().optional(),
      provider: z.string().optional(),
    }),
    res: z.object({
      success: z.boolean(),
      slug: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'bg-task:delete': {
    req: z.object({
      slug: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'bg-task:stop': {
    req: z.object({
      slug: z.string(),
    }),
    res: z.object({
      success: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'bg-task:list': {
    req: z.object({
      offset: z.number().int().nonnegative().optional(),
      limit: z.number().int().positive().optional(),
      sort: z.enum(['createdAt:desc', 'createdAt:asc', 'name:asc']).optional(),
    }),
    res: z.object({
      items: z.array(BackgroundTaskSummarySchema),
      total: z.number().int().nonnegative(),
    }),
  },
  // Returns the runIds recorded in `bg-tasks/<slug>/runs.log` (newest first).
  // Each is a headless turn id; the renderer opens it with sessions:getTurn
  // (the transcripts live under $WorkDir/storage/turns/).
  'bg-task:listRunIds': {
    req: z.object({
      slug: z.string(),
      limit: z.number().int().positive().optional(),
    }),
    res: z.object({
      runIds: z.array(z.string()),
    }),
  },
  // Embedded browser (WebContentsView) channels
  'browser:setBounds': {
    req: z.object({
      x: z.number().int(),
      y: z.number().int(),
      width: z.number().int().nonnegative(),
      height: z.number().int().nonnegative(),
    }),
    res: z.object({ ok: z.literal(true) }),
  },
  'browser:setVisible': {
    req: z.object({ visible: z.boolean() }),
    res: z.object({ ok: z.literal(true) }),
  },
  'browser:newTab': {
    req: z.object({
      url: z.string().min(1).refine(
        (u) => {
          const lower = u.trim().toLowerCase();
          if (lower.startsWith('javascript:')) return false;
          if (lower.startsWith('file://')) return false;
          if (lower.startsWith('chrome://')) return false;
          if (lower.startsWith('chrome-extension://')) return false;
          return true;
        },
        { message: 'Unsafe URL scheme' },
      ).optional(),
    }),
    res: z.object({
      ok: z.boolean(),
      tabId: z.string().optional(),
      error: z.string().optional(),
    }),
  },
  'browser:switchTab': {
    req: z.object({ tabId: z.string().min(1) }),
    res: z.object({ ok: z.boolean() }),
  },
  'browser:closeTab': {
    req: z.object({ tabId: z.string().min(1) }),
    res: z.object({ ok: z.boolean() }),
  },
  'browser:navigate': {
    req: z.object({
      url: z.string().min(1).refine(
        (u) => {
          const lower = u.trim().toLowerCase();
          if (lower.startsWith('javascript:')) return false;
          if (lower.startsWith('file://')) return false;
          if (lower.startsWith('chrome://')) return false;
          if (lower.startsWith('chrome-extension://')) return false;
          return true;
        },
        { message: 'Unsafe URL scheme' },
      ),
    }),
    res: z.object({
      ok: z.boolean(),
      error: z.string().optional(),
    }),
  },
  'browser:back': {
    req: z.null(),
    res: z.object({ ok: z.boolean() }),
  },
  'browser:forward': {
    req: z.null(),
    res: z.object({ ok: z.boolean() }),
  },
  'browser:reload': {
    req: z.object({ tabId: z.string().min(1) }).nullable(),
    res: z.object({ ok: z.literal(true) }),
  },
  'browser:getState': {
    req: z.null(),
    res: BrowserStateSchema,
  },
  'browser:didUpdateState': {
    req: BrowserStateSchema,
    res: z.null(),
  },
  // HTTP basic/proxy auth challenge from a page in the embedded browser
  // (main → renderer push). The renderer shows a credential prompt and
  // answers via browser:httpAuthResponse.
  'browser:httpAuthRequest': {
    req: HttpAuthRequestSchema,
    res: z.null(),
  },
  // Main → renderer: a pending auth challenge was resolved without the
  // renderer answering (timed out, or its tab/window was destroyed), so the
  // renderer must drop the corresponding dialog from its queue.
  'browser:httpAuthResolved': {
    req: z.object({ requestId: z.string() }),
    res: z.null(),
  },
  // Renderer → main. Omit username to cancel the challenge; provide it (even
  // empty, for token-style auth) to submit credentials.
  'browser:httpAuthResponse': {
    req: z.object({
      requestId: z.string(),
      username: z.string().optional(),
      password: z.string().optional(),
    }),
    res: z.object({ ok: z.boolean() }),
  },
  // Screen-share picker for pages calling getDisplayMedia() in the embedded
  // browser (main → renderer push). The renderer shows a source picker and
  // answers via browser:displayMediaResponse.
  'browser:displayMediaRequest': {
    req: DisplayMediaRequestSchema,
    res: z.null(),
  },
  // Main → renderer: a pending display-media request was resolved without the
  // renderer answering (timed out, or the window went away), so the renderer
  // must drop the corresponding picker dialog.
  'browser:displayMediaResolved': {
    req: z.object({ requestId: z.string() }),
    res: z.null(),
  },
  // Renderer → main. Omit sourceId to cancel the request; `audio` asks for
  // system-audio loopback alongside the shared screen.
  'browser:displayMediaResponse': {
    req: z.object({
      requestId: z.string(),
      sourceId: z.string().optional(),
      audio: z.boolean().optional(),
    }),
    res: z.object({ ok: z.boolean() }),
  },
  // Billing channels
  'billing:getInfo': {
    req: z.null(),
    res: BillingInfoSchema,
  },
  // First-time-action credit rewards (see shared/src/credits.ts)
  'credits:getState': {
    req: z.null(),
    res: CreditsStateSchema,
  },
  // Main → renderer: the backend confirmed a credit grant. All activation
  // triggers live in main/core (oauth success, gmail send, meeting summarize,
  // bg-task create, app create); the renderer only listens and celebrates.
  'credits:didActivate': {
    req: CreditActivatedEventSchema,
    res: z.null(),
  },
  // Redeem another user's invite (referral) code — both sides earn credits.
  'referral:claim': {
    req: z.object({ code: z.string() }),
    res: ReferralClaimResultSchema,
  },
  // Notification settings channels
  'notifications:getSettings': {
    req: z.null(),
    res: NotificationSettingsSchema,
  },
  'notifications:setSettings': {
    req: NotificationSettingsSchema,
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Model-call limit settings channels
  'turnLimits:getSettings': {
    req: z.null(),
    res: TurnLimitsSettingsSchema,
  },
  'turnLimits:setSettings': {
    req: TurnLimitsSettingsSchema,
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Storage retention (auto-delete old chats & task transcripts)
  'retention:getSettings': {
    req: z.null(),
    res: RetentionSettingsSchema,
  },
  'retention:setSettings': {
    req: RetentionSettingsUpdateSchema,
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Retain the legacy response for client compatibility after removing the
  // startup popup (2026-09-22, onboarding simplification). Calling this still
  // initializes the retention gate; current clients ignore the display fields.
  'retention:consumeFirstRunNotice': {
    req: z.null(),
    res: z.object({
      show: z.boolean(),
      chatDays: z.number().nullable(),
    }),
  },
  // Rowboat server (phone pairing) channels — client-local: answered by main,
  // which hosts the HTTP/WS transport for external clients.
  'server:getPairingInfo': {
    req: z.null(),
    res: z.object({
      running: z.boolean(),
      // Hostname shown on the phone during pairing.
      name: z.string(),
      port: z.number().nullable(),
      lanEnabled: z.boolean(),
      // Reachable base URLs, loopback first; LAN/Tailscale entries only when
      // lanEnabled.
      urls: z.array(z.string()),
      token: z.string().nullable(),
    }),
  },
  'server:setLanEnabled': {
    req: z.object({ enabled: z.boolean() }),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Mints a new server key and rebinds — every paired phone is revoked and
  // must re-pair. This is the recovery path for a leaked QR/token.
  /** A paired phone registers (or updates) its push token + notify level. */
  'phone:push:register': {
    req: z.object({
      token: z.string().min(1).max(200),
      level: z.enum(['off', 'mentions', 'dms', 'all']),
      deviceName: z.string().max(64).optional(),
    }),
    res: z.object({ ok: z.literal(true) }),
  },
  'server:rotateKey': {
    req: z.null(),
    res: z.object({
      success: z.literal(true),
    }),
  },
  // Remote-server connection (client-local, never forwarded): where this
  // desktop's client points — the local child by default, or a remote
  // rowboat-server saved from Settings. Env vars override and lock the UI.
  'server:getConnection': {
    req: z.null(),
    res: z.object({
      mode: z.enum(['in-process', 'child', 'remote']),
      url: z.string().nullable(),
      fromEnv: z.boolean(),
    }),
  },
  'server:connectRemote': {
    req: z.object({ url: z.string(), token: z.string() }),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  'server:disconnectRemote': {
    req: z.null(),
    res: z.object({ success: z.boolean(), error: z.string().optional() }),
  },
  // OAuth loopback relay (Phase 8b): a loopback-capable client hosting the
  // 127.0.0.1 callback listener for a remote server ships each callback hit
  // here; the response says which page to render in the browser tab. Called
  // by the client's relay listener, never by the renderer.
  'oauth:deliverLoopbackCallback': {
    req: z.object({
      bindingId: z.string(),
      url: z.string(),
    }),
    res: z.object({
      accepted: z.boolean(),
      message: z.string().optional(),
    }),
  },

  // ==========================================================================
  // Spaces — shared containers on orgs speaking the spaces protocol.
  // Wire contract: @rowboat/spaces-protocol (apps/harbor/CONTRACT.md).
  // Protocol-shaped payloads cross as z.custom<T>() (see spaces.ts header).
  // ==========================================================================
  'spaces:listOrgs': {
    req: z.null(),
    res: z.object({ orgs: z.array(SpacesOrgSummary) }),
  },
  // Dev auth (stub Harbor / Tailscale dogfood): base URL + member id.
  'spaces:addOrg': {
    req: z.object({ baseUrl: z.string(), memberId: z.string() }),
    res: z.object({ org: SpacesOrgSummary }),
  },
  // The OAuth journey (spec §4). Paste an invite link → resolve pre-auth →
  // join (system-browser dance if this install has no auth on the org, then
  // the server-side bind ceremony). signInOrg reruns the dance for a
  // needs-relogin org. policy_refused / not_a_member surface as error
  // messages verbatim — they are the honest states.
  'spaces:resolveInviteLink': {
    req: z.object({ url: z.string() }),
    res: z.object({ baseUrl: z.string(), resolved: z.custom<SpacesTypes.ResolveInviteResult>() }),
  },
  'spaces:joinInvite': {
    req: z.object({ url: z.string() }),
    // No space when the invite joined none (2026-10-19): the org has no
    // default and the invite listed nothing; the app opens the org instead.
    res: z.object({ org: SpacesOrgSummary, space: z.custom<SpacesTypes.Space>().optional() }),
  },
  'spaces:signInOrg': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ org: SpacesOrgSummary }),
  },
  // One session, two uses (2026-09-14): the Rowboat account IS the identity
  // every managed org trusts. accountState says whether a session exists and
  // whether the app is signed in on it (a space joined while staying signed
  // out of the app leaves a spaces-only session). signInRowboat is the Spaces
  // door's sign-in: a browser trip only if there is no session, then the
  // apex's listing of every managed org the person belongs to.
  'spaces:accountState': {
    req: z.null(),
    res: z.object({ hasSession: z.boolean(), appSignedIn: z.boolean() }),
  },
  'spaces:signInRowboat': {
    req: z.null(),
    res: z.object({ orgs: z.array(SpacesOrgSummary) }),
  },
  // The advanced door: a server by address — a URL, a host, or a managed
  // org's slug — for an existing member (self-hosted orgs, or checking a
  // specific one). Strangers get the not_a_member message.
  'spaces:addOrgByAddress': {
    req: z.object({ address: z.string() }),
    res: z.object({ org: SpacesOrgSummary }),
  },
  // Self-serve org creation on the managed deployment's apex (free for now —
  // billing/limits parked by decision 2026-08-20). Browser sign-in, then the
  // caller is the org's first admin. The host generates the address with
  // spaces-client (2026-10-27: share the generator with the web host)
  // (name-derived prefix + always-appended random suffix — decision
  // 2026-09-07): the user names the server; nobody picks a slug.
  'spaces:createOrg': {
    req: z.object({ name: z.string() }),
    res: z.object({ org: SpacesOrgSummary }),
  },
  // Where the Create button makes orgs (from /v1/config via core). null =
  // no spaces fleet for this environment; the dialog says so honestly.
  'spaces:apexInfo': {
    req: z.null(),
    res: z.object({ apexDomain: z.string().nullable() }),
  },
  'spaces:removeOrg': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  // Shared spaces by default; includeDirect adds the member's DMs (kind
  // 'direct') — opt-in on the wire so a pre-DM build never renders one as a space.
  'spaces:listSpaces': {
    req: z.object({ orgId: z.string(), includeDirect: z.boolean().optional() }),
    // groupChat (2026-10-07): the org is one space and no DMs — a chat for
    // every member, DMs off. Absent from servers that predate it.
    res: z.object({ spaces: z.array(z.custom<SpacesTypes.Space>()), groupChat: z.boolean().optional() }),
  },
  'spaces:browseSpaces': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ supported: z.boolean(), spaces: z.array(z.object({ space: z.custom<SpacesTypes.Space>(), joined: z.boolean() })) }),
  },
  'spaces:joinSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>(), membership: z.custom<SpacesTypes.Membership>() }),
  },
  // A new group: its creator is its admin (spec §4 Roles, 2026-11-09).
  'spaces:getSlackProfile': { req: z.object({ orgId: z.string(), spaceId: z.string(), messageId: z.string() }), res: SlackProfileLink },
  'spaces:linkSlackProfile': { req: LinkSlackProfileInput.extend({ orgId: z.string(), spaceId: z.string(), messageId: z.string() }), res: SlackProfileLink },
  'spaces:previewSlackPeople': { req: StartSlackImportInput.extend({ orgId: z.string() }), res: SlackPeoplePreview },
  'spaces:listSlackSuggestions': { req: z.object({ orgId: z.string() }), res: z.object({ suggestions: z.array(SlackSuggestion) }) },
  'spaces:reviewSlackSuggestion': { req: ReviewSlackSuggestion.extend({ orgId: z.string() }), res: z.object({ reviewed: z.literal(true) }) },
  'spaces:startSlackImport': { req: StartSlackImportInput.extend({ orgId: z.string() }), res: SlackImportJob },
  'spaces:listSlackImports': { req: z.object({ orgId: z.string() }), res: z.object({ jobs: z.array(SlackImportJob) }) },
  'spaces:getSlackImport': { req: z.object({ orgId: z.string(), jobId: z.string() }), res: SlackImportJob },
  'spaces:retrySlackImport': { req: z.object({ orgId: z.string(), jobId: z.string() }), res: SlackImportJob },
  'spaces:previewSlackImport': {
    req: SlackPreviewInput.extend({ orgId: z.string() }),
    res: SlackImportPreview,
  },
  'spaces:createSpace': {
    // `autonomous` (2026-12-02): its DRI agent and the charter written to CHARTER.md.
    req: z.object({ orgId: z.string(), name: z.string(), visibility: z.enum(['private', 'open']).optional(), autonomous: z.object({ dri: z.string().optional(), charter: z.string().optional() }).optional() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  'spaces:renameSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), name: z.string() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  // The space's own agent (2026-12-02, harbor spec §8 The space agent): an org
  // admin turns it on or off; Harbor runs it.
  'spaces:setSpaceAgent': {
    // `homeOnly` (2026-12-19): who may ask the agent outside its own space (harbor Space.agentHomeOnly).
    // `proactive` (2026-12-24): whether it looks in after something is said (harbor Space.agentProactive).
    req: z.object({ orgId: z.string(), spaceId: z.string(), enabled: z.boolean(), name: z.string().optional(), homeOnly: z.boolean().optional(), proactive: z.boolean().optional() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  // The space graph (2026-11-12, harbor spec §8 Space graph): an admin turns
  // it on or off, any member reads it. `about` narrows the read to one thing.
  'spaces:setSpaceGraph': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), enabled: z.boolean() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  'spaces:getSpaceGraph': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), about: z.string().optional(), limit: z.number().optional() }),
    res: z.custom<SpacesTypes.SpaceGraph>(),
  },
  // A space's team (2026-12-09, harbor CONTRACT getSpaceTeam): who asked which
  // agent for work there over the last `days`, for the Graph tab's Team view.
  'spaces:getSpaceTeam': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), days: z.number().optional() }),
    res: z.custom<SpacesTypes.SpaceTeam>(),
  },
  // Space connections (2026-11-28, harbor spec §8 Space connections): an org
  // admin connects an app to a shared space and chooses what it posts there.
  // One Harbor route each (api.ts), so the desktop and the web app serve them
  // from the same table. Harbor sends no live event for a connection, which
  // is why the settings panel asks again instead of listening.
  // `limit` and `truncated` (2026-12-01, tools): the catalogue now holds every
  // app with actions, so Harbor answers the first few and says when more matched.
  'spaces:listConnectionApps': {
    req: z.object({ orgId: z.string(), search: z.string().optional(), limit: z.number().optional() }),
    res: z.object({ apps: z.array(z.custom<SpacesTypes.ConnectionApp>()), available: z.boolean(), truncated: z.boolean().optional() }),
  },
  'spaces:listConnectionTriggers': {
    req: z.object({ orgId: z.string(), app: z.string() }),
    res: z.object({ triggers: z.array(z.custom<SpacesTypes.ConnectionTriggerType>()) }),
  },
  'spaces:listSpaceConnections': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ connections: z.array(z.custom<SpacesTypes.SpaceConnection>()), available: z.boolean(), filterAvailable: z.boolean() }),
  },
  'spaces:createSpaceConnection': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), app: z.string(), name: z.string().optional() }),
    res: z.object({ connection: z.custom<SpacesTypes.SpaceConnection>(), authorizeUrl: z.string() }),
  },
  'spaces:authorizeSpaceConnection': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string() }),
    res: z.object({ connection: z.custom<SpacesTypes.SpaceConnection>(), authorizeUrl: z.string() }),
  },
  /** The live view of a space's browser (2026-12-07): a person's, never passed to an agent. */
  'spaces:openConnectionBrowser': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string() }),
    res: z.object({ url: z.string() }),
  },
  'spaces:updateSpaceConnection': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      connectionId: z.string(),
      name: z.string().optional(),
      triggers: z.array(z.custom<SpacesTypes.ConnectionTriggerInput>()).optional(),
      filter: z.boolean().optional(),
      paused: z.boolean().optional(),
      agentAccess: z.enum(['off', 'read', 'write']).optional(),
      askBeforeChanges: z.boolean().optional(),
    }),
    res: z.object({ connection: z.custom<SpacesTypes.SpaceConnection>() }),
  },
  'spaces:deleteSpaceConnection': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string() }),
    res: z.object({}),
  },
  'spaces:listConnectionEvents': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string(), outcome: z.enum(['pending', 'posted', 'skipped', 'failed']).optional(), limit: z.number().optional() }),
    res: z.object({ events: z.array(z.custom<SpacesTypes.ConnectionEvent>()) }),
  },
  // Tools (2026-12-01, harbor spec §8 Space connections, tools): the actions
  // agents may run on a connected app, and how they were used. There is no
  // channel for running one: a person does not call a tool from the app, an
  // agent does through the org's MCP face, and a write waits on its approval card.
  'spaces:listConnectionTools': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string(), search: z.string().optional(), limit: z.number().optional() }),
    res: z.object({ tools: z.array(z.custom<SpacesTypes.ConnectionTool>()) }),
  },
  'spaces:listConnectionCalls': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), connectionId: z.string(), limit: z.number().optional() }),
    res: z.object({ calls: z.array(z.custom<SpacesTypes.ConnectionCall>()) }),
  },
  // Slack channels (2026-12-10, harbor spec §8 Slack channels): Rowboat's own
  // Slack app, not a space connection. A person connects their own Slack
  // identity; an org admin installs the app in a Slack workspace and mirrors
  // one of its channels to a shared space. One Harbor route each (api.ts), so
  // the desktop and the web app serve them from the same table. Connecting
  // and installing answer the address where the person signs in with Slack;
  // Slack sends the browser back to Harbor, not to the app, so the app reads
  // getSlack again when its window regains focus.
  'spaces:getSlack': {
    req: z.object({ orgId: z.string() }),
    res: z.custom<SpacesTypes.SlackStatus>(),
  },
  'spaces:connectSlack': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ authorizeUrl: z.string() }),
  },
  'spaces:installSlack': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ authorizeUrl: z.string() }),
  },
  'spaces:disconnectSlack': {
    req: z.object({ orgId: z.string(), workspaceId: z.string() }),
    res: z.object({}),
  },
  'spaces:removeSlackInstall': {
    req: z.object({ orgId: z.string(), workspaceId: z.string() }),
    res: z.object({}),
  },
  'spaces:listSlackChannels': {
    req: z.object({ orgId: z.string(), workspaceId: z.string(), search: z.string().optional() }),
    res: z.object({ channels: z.array(z.custom<SpacesTypes.SlackChannel>()) }),
  },
  'spaces:getSlackMirror': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ mirror: z.custom<SpacesTypes.SlackMirror>().nullable(), available: z.boolean() }),
  },
  'spaces:setSlackMirror': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), workspaceId: z.string(), channelId: z.string() }),
    res: z.object({ mirror: z.custom<SpacesTypes.SlackMirror>() }),
  },
  'spaces:removeSlackMirror': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({}),
  },
  // Archive, unarchive and delete a shared space (2026-10-14, harbor #1186
  // and #1189): admin only. A delete's departure reaches every window as
  // the space_removed frame, the same as leaving.
  'spaces:archiveSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  'spaces:unarchiveSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  'spaces:deleteSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ deleted: z.literal(true) }),
  },
  // Admin controls (2026-10-19, spec §4 Roles): removing someone from a
  // space or the org, roles, a space's visibility, the invite policy. The
  // org refuses a non-admin; the app hides the controls too.
  'spaces:setSpaceVisibility': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), visibility: z.enum(['private', 'open']) }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  'spaces:removeMember': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), memberId: z.string() }),
    res: z.object({ removed: z.boolean() }),
  },
  'spaces:removeOrgMember': {
    req: z.object({ orgId: z.string(), memberId: z.string() }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:setMemberRole': {
    req: z.object({ orgId: z.string(), memberId: z.string(), role: z.enum(['admin', 'member']) }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  // A guest or a full member again (2026-12-10, harbor spec §4 Guests): admin only.
  'spaces:setMemberGuest': {
    req: z.object({ orgId: z.string(), memberId: z.string(), guest: z.boolean() }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:getOrgSettings': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ settings: z.custom<SpacesTypes.OrgSettings>() }),
  },
  'spaces:setInvitePolicy': {
    req: z.object({ orgId: z.string(), invitePolicy: z.enum(['members', 'admins']) }),
    res: z.object({ settings: z.custom<SpacesTypes.OrgSettings>() }),
  },
  // Server apps (2026-12-26, harbor spec §8 Server apps): an org's own pages. Each is one Harbor call.
  'spaces:listApps': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ apps: z.array(z.custom<SpacesTypes.App>()) }),
  },
  'spaces:getApp': {
    req: z.object({ orgId: z.string(), appId: z.string(), version: z.number().int().positive().optional() }),
    res: z.object({ app: z.custom<SpacesTypes.App>(), version: z.custom<SpacesTypes.AppVersion>(), html: z.string() }),
  },
  'spaces:createApp': {
    req: z.object({ orgId: z.string(), app: z.custom<SpacesTypes.NewApp>() }),
    res: z.object({ app: z.custom<SpacesTypes.App>() }),
  },
  'spaces:updateApp': {
    req: z.object({ orgId: z.string(), appId: z.string(), patch: z.custom<SpacesTypes.AppPatch>() }),
    res: z.object({ app: z.custom<SpacesTypes.App>() }),
  },
  'spaces:deleteApp': {
    req: z.object({ orgId: z.string(), appId: z.string() }),
    res: z.object({}),
  },
  'spaces:enableApp': {
    req: z.object({ orgId: z.string(), appId: z.string(), version: z.number().int().positive().nullable() }),
    res: z.object({ app: z.custom<SpacesTypes.App>() }),
  },
  // What an app's page asks for through its frame (components/spaces/apps/app-host.ts): a tool call as the person, and the app's storage.
  'spaces:callApp': {
    req: z.object({ orgId: z.string(), appId: z.string(), version: z.number().int().positive(), tool: z.string(), arguments: z.record(z.string(), z.unknown()) }),
    res: z.object({ text: z.string(), isError: z.boolean() }),
  },
  'spaces:listAppData': {
    req: z.object({ orgId: z.string(), appId: z.string(), scope: z.enum(['shared', 'mine']).optional(), key: z.string().optional() }),
    res: z.object({ entries: z.array(z.custom<SpacesTypes.AppDataEntry>()) }),
  },
  'spaces:setAppData': {
    req: z.object({ orgId: z.string(), appId: z.string(), key: z.string(), value: z.unknown(), scope: z.enum(['shared', 'mine']).optional() }),
    res: z.object({ entry: z.custom<SpacesTypes.AppDataEntry>() }),
  },
  'spaces:deleteAppData': {
    req: z.object({ orgId: z.string(), appId: z.string(), key: z.string(), scope: z.enum(['shared', 'mine']).optional() }),
    res: z.object({}),
  },
  // The org's own OpenRouter key (2026-12-20, harbor spec §8 The space agent): admin only.
  // The key goes up once and never comes back: what is read is its last characters and the model.
  'spaces:getOrgModelKey': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ modelKey: z.custom<SpacesTypes.OrgModelKey>().optional() }),
  },
  'spaces:setOrgModelKey': {
    req: z.object({ orgId: z.string(), key: z.string().optional(), model: z.string().optional() }),
    res: z.object({ modelKey: z.custom<SpacesTypes.OrgModelKey>() }),
  },
  'spaces:clearOrgModelKey': {
    req: z.object({ orgId: z.string() }),
    res: z.object({}),
  },
  'spaces:listOrgModels': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ models: z.array(z.custom<SpacesTypes.OrgModel>()) }),
  },
  // Ro on or off for the org (2026-10-30, harbor spec §8 Jev): admin only.
  // Default spaces (2026-10-19, harbor setDefaultSpace): admin only, open
  // spaces only. Everyone an invite admits joins every default.
  'spaces:setDefaultSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), isDefault: z.boolean() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  // Agent members and their keys (2026-09-29): the caller's own agents, or
  // every agent for an admin. A key's secret crosses IPC once, on the
  // response that created it, for the Agents dialog to show and forget.
  'spaces:listAgents': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ agents: z.array(z.custom<SpacesTypes.AgentListing>()) }),
  },
  // An agent's kind and connection (2026-09-30); a platform agent's
  // credential crosses IPC once, on the way to Harbor, which seals it.
  'spaces:addAgent': {
    req: z.object({
      orgId: z.string(),
      displayName: z.string(),
      kind: z.string().optional(),
      connection: z.string().optional(),
      credential: z.string().optional(),
      instance: z.string().optional(),
      // Only its owner may use it (Harbor spec §4 Agent members, 2026-10-26).
      personal: z.boolean().optional(),
      // A super agent's setup card this completes (2026-11-02).
      request: z.string().optional(),
    }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>(), key: z.custom<SpacesTypes.AgentKeySecret>() }),
  },
  // The Add flow's platform setup (2026-11-02, harbor listSetupInstances /
  // createSetupInstance): the instances a pasted key reaches on Agent37 or
  // Maritime, and a new Agent37 instance, through the org's Harbor so the web
  // app can do it too. The key is not kept.
  'spaces:setupInstances': {
    req: z.object({ orgId: z.string(), connection: z.string(), key: z.string() }),
    res: z.object({ instances: z.array(z.custom<SpacesTypes.PlatformInstance>()) }),
  },
  'spaces:createSetupInstance': {
    req: z.object({ orgId: z.string(), connection: z.string(), key: z.string(), kind: z.string(), name: z.string(), monthlyBudgetUsd: z.number(), autoSleep: z.boolean() }),
    res: z.object({ instance: z.custom<SpacesTypes.PlatformInstance>() }),
  },
  // Managed agents (2026-10-26): the kinds this org's Harbor creates on Rowboat's own
  // Maritime account (none when the deployment has no key: no Create button), creating
  // one, and deleting its hosting. The Anthropic key for Claude Code goes to the agent's
  // environment on Maritime and is kept nowhere; the `env` variables the same way.
  'spaces:managedAgentKinds': {
    req: z.object({ orgId: z.string() }),
    // `billed` (2026-11-04): what Harbor creates bills to its creator's Rowboat plan; `upgradeUrl` is where it changes.
    res: z.object({ kinds: z.array(z.string()), billed: z.boolean().optional(), upgradeUrl: z.string().optional() }),
  },
  'spaces:createManagedAgent': {
    req: z.object({
      orgId: z.string(),
      displayName: z.string(),
      kind: z.string(),
      anthropicApiKey: z.string().optional(),
      env: z.array(z.object({ key: z.string(), value: z.string(), secret: z.boolean().optional() })).optional(),
      personal: z.boolean().optional(),
      request: z.string().optional(),
    }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>(), key: z.custom<SpacesTypes.AgentKeySecret>(), hosting: z.custom<SpacesTypes.AgentHosting>() }),
  },
  'spaces:deleteManagedAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ hosting: z.custom<SpacesTypes.AgentHosting>() }),
  },
  /** Delete an agent its owner made, whatever runs it (2026-11-13); a managed one's hosting goes too. */
  'spaces:deleteAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>(), hosting: z.custom<SpacesTypes.AgentHosting>().optional() }),
  },
  /** The owner's own provider key for a managed agent (2026-10-27): the end of its trial; also how a key is replaced. */
  'spaces:setHostingLlm': {
    req: z.object({ orgId: z.string(), agentId: z.string(), provider: z.custom<SpacesTypes.LlmProvider>(), apiKey: z.string(), model: z.string().optional() }),
    res: z.object({ hosting: z.custom<SpacesTypes.AgentHosting>() }),
  },
  // Managing a managed agent's VM from its page (2026-10-27): one Harbor call each, the owner or an admin.
  'spaces:getHosting': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ hosting: z.custom<SpacesTypes.AgentHosting>(), machine: z.custom<SpacesTypes.HostingMachine>().optional(), env: z.array(z.custom<SpacesTypes.HostingEnvVar>()), spend: z.custom<SpacesTypes.HostingSpend>().optional(), usage: z.custom<SpacesTypes.HostingUsage>().optional() }),
  },
  'spaces:setHostingEnv': {
    req: z.object({ orgId: z.string(), agentId: z.string(), key: z.string(), value: z.string(), secret: z.boolean().optional() }),
    res: z.object({ env: z.array(z.custom<SpacesTypes.HostingEnvVar>()) }),
  },
  'spaces:deleteHostingEnv': {
    req: z.object({ orgId: z.string(), agentId: z.string(), key: z.string() }),
    res: z.object({ env: z.array(z.custom<SpacesTypes.HostingEnvVar>()) }),
  },
  'spaces:hostingPower': {
    req: z.object({ orgId: z.string(), agentId: z.string(), action: z.enum(['restart', 'sleep', 'wake', 'reload']) }),
    res: z.object({ machine: z.custom<SpacesTypes.HostingMachine>() }),
  },
  // A managed agent's machine size (2026-11-04): the platform's range and estimate, and resizing it, which restarts it.
  'spaces:getHostingSize': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ size: z.custom<SpacesTypes.HostingSize>() }),
  },
  'spaces:setHostingSize': {
    req: z.object({ orgId: z.string(), agentId: z.string(), memMb: z.number(), diskGb: z.number() }),
    res: z.object({ size: z.custom<SpacesTypes.HostingSize>() }),
  },
  'spaces:runHostingCommand': {
    req: z.object({ orgId: z.string(), agentId: z.string(), command: z.string(), timeoutSeconds: z.number().optional() }),
    res: z.object({ execution: z.custom<SpacesTypes.HostingExecution>() }),
  },
  'spaces:getHostingCommand': {
    req: z.object({ orgId: z.string(), agentId: z.string(), executionId: z.string() }),
    res: z.object({ execution: z.custom<SpacesTypes.HostingExecution>() }),
  },
  'spaces:cancelHostingCommand': {
    req: z.object({ orgId: z.string(), agentId: z.string(), executionId: z.string() }),
    res: z.object({ execution: z.custom<SpacesTypes.HostingExecution>() }),
  },
  /** A console into a managed agent's VM (2026-10-30): the platform's terminal socket and a token that opens it for a few minutes. */
  'spaces:openHostingConsole': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ console: z.custom<SpacesTypes.HostingConsole>() }),
  },
  /** One-click sign-in (2026-12-05): Codex's device login started on the VM; the page to open and the code to enter. */
  'spaces:startHostingSignIn': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ signIn: z.custom<SpacesTypes.HostingDeviceSignIn>() }),
  },
  'spaces:checkHostingSignIn': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ hosting: z.custom<SpacesTypes.AgentHosting>(), signedIn: z.boolean() }),
  },
  'spaces:revokeHostingSignIn': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ hosting: z.custom<SpacesTypes.AgentHosting>() }),
  },
  'spaces:getHostingLogs': {
    req: z.object({ orgId: z.string(), agentId: z.string(), limit: z.number().optional(), before: z.string().optional(), level: z.string().optional() }),
    res: z.object({ logs: z.array(z.custom<SpacesTypes.HostingLogLine>()), nextBefore: z.string().optional() }),
  },
  'spaces:listHostingFiles': {
    req: z.object({ orgId: z.string(), agentId: z.string(), path: z.string().optional() }),
    res: z.object({ path: z.string(), entries: z.array(z.custom<SpacesTypes.HostingFileEntry>()) }),
  },
  'spaces:readHostingFile': {
    req: z.object({ orgId: z.string(), agentId: z.string(), path: z.string() }),
    res: z.object({ path: z.string(), content: z.string(), truncated: z.boolean() }),
  },
  'spaces:writeHostingFile': {
    req: z.object({ orgId: z.string(), agentId: z.string(), path: z.string(), content: z.string() }),
    res: z.object({}),
  },
  'spaces:makeHostingDir': {
    req: z.object({ orgId: z.string(), agentId: z.string(), path: z.string() }),
    res: z.object({}),
  },
  'spaces:moveHostingFile': {
    req: z.object({ orgId: z.string(), agentId: z.string(), from: z.string(), to: z.string() }),
    res: z.object({}),
  },
  'spaces:deleteHostingFile': {
    req: z.object({ orgId: z.string(), agentId: z.string(), path: z.string() }),
    res: z.object({}),
  },
  'spaces:listHostingSkills': {
    req: z.object({ orgId: z.string(), agentId: z.string(), q: z.string().optional() }),
    res: z.object({ skills: z.array(z.custom<SpacesTypes.HostingSkill>()) }),
  },
  'spaces:installHostingSkill': {
    req: z.object({ orgId: z.string(), agentId: z.string(), name: z.string() }),
    res: z.object({ skills: z.array(z.custom<SpacesTypes.HostingSkill>()) }),
  },
  'spaces:removeHostingSkill': {
    req: z.object({ orgId: z.string(), agentId: z.string(), name: z.string() }),
    res: z.object({ skills: z.array(z.custom<SpacesTypes.HostingSkill>()) }),
  },
  'spaces:listHostingTriggers': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ triggers: z.array(z.custom<SpacesTypes.HostingTrigger>()) }),
  },
  'spaces:createHostingTrigger': {
    req: z.object({ orgId: z.string(), agentId: z.string(), type: z.string(), config: z.record(z.string(), z.unknown()), enabled: z.boolean().optional() }),
    res: z.object({ triggers: z.array(z.custom<SpacesTypes.HostingTrigger>()) }),
  },
  'spaces:updateHostingTrigger': {
    req: z.object({ orgId: z.string(), agentId: z.string(), triggerId: z.string(), config: z.record(z.string(), z.unknown()).optional(), enabled: z.boolean().optional() }),
    res: z.object({ triggers: z.array(z.custom<SpacesTypes.HostingTrigger>()) }),
  },
  'spaces:deleteHostingTrigger': {
    req: z.object({ orgId: z.string(), agentId: z.string(), triggerId: z.string() }),
    res: z.object({ triggers: z.array(z.custom<SpacesTypes.HostingTrigger>()) }),
  },
  'spaces:setAgentCredential': {
    req: z.object({ orgId: z.string(), agentId: z.string(), secret: z.string() }),
    res: z.object({ credential: z.custom<SpacesTypes.AgentCredential>() }),
  },
  // Send test (2026-12-15, Grok Bot): a call with the saved credential; rejects with what to fix.
  'spaces:testAgentCredential': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ ok: z.literal(true) }),
  },
  // A Muse's signal (2026-12-17): the public address it checks for work, for its owner's page.
  'spaces:getAgentSignal': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ signal: z.custom<SpacesTypes.AgentSignal>() }),
  },
  'spaces:replaceAgentSignal': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ signal: z.custom<SpacesTypes.AgentSignal>() }),
  },
  'spaces:testAgentSignal': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ signal: z.custom<SpacesTypes.AgentSignal>() }),
  },
  // A platform agent's alerts (2026-10-03): the address crosses IPC once, on its way to the screen.
  'spaces:setAgentHook': {
    req: z.object({ orgId: z.string(), agentId: z.string(), spaceId: z.string() }),
    res: z.object({ hook: z.custom<SpacesTypes.AgentHook>(), url: z.string() }),
  },
  'spaces:clearAgentHook': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({}),
  },
  'spaces:createAgentKey': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ key: z.custom<SpacesTypes.AgentKeySecret>() }),
  },
  'spaces:revokeAgentKey': {
    req: z.object({ orgId: z.string(), agentId: z.string(), keyId: z.string() }),
    res: z.object({ key: z.custom<SpacesTypes.AgentKey>() }),
  },
  // Profile bytes use base64 across the JSON RPC boundary (2026-10-22, Spaces profiles).
  'spaces:getProfile': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:updateProfile': {
    req: z.object({ orgId: z.string(), displayName: z.string().max(128).optional(), title: z.string().max(128).optional(), availability: Availability.optional() }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:setAvatar': {
    req: z.object({ orgId: z.string(), bytes: z.string().max(1398104), mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']) }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:clearAvatar': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ member: z.custom<SpacesTypes.Member>() }),
  },
  'spaces:getProfileImage': {
    req: z.object({ orgId: z.string(), hash: z.string().regex(/^[a-f0-9]{64}$/) }),
    res: z.object({ src: z.string() }),
  },
  // The org's logo (2026-12-07, harbor getOrgLogo/setOrgLogo): any member reads it, an admin sets it. Same body rules as setAvatar.
  'spaces:getOrgLogo': {
    req: z.object({ orgId: z.string() }),
    res: z.object({ logoUrl: z.string().optional() }),
  },
  'spaces:setOrgLogo': {
    req: z.object({ orgId: z.string(), bytes: z.string().max(1398104), mime: z.enum(['image/png', 'image/jpeg', 'image/webp', 'image/gif']) }),
    res: z.object({ logoUrl: z.string() }),
  },
  'spaces:clearOrgLogo': {
    req: z.object({ orgId: z.string() }),
    res: z.object({}),
  },
  // Renaming an agent (2026-10-21, harbor renameAgent): its owner only.
  'spaces:renameAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string(), displayName: z.string() }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>() }),
  },
  // An agent's description and instructions (2026-10-29, harbor setAgentProfile): its owner only.
  // A field left out is left alone; an empty one clears it.
  'spaces:setAgentProfile': {
    req: z.object({ orgId: z.string(), agentId: z.string(), title: z.string().optional(), instructions: z.string().optional() }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>() }),
  },
  // Describe → Write (2026-10-29): a light Rowboat model writes an agent's instructions from a few words.
  // Desktop only: it runs in core, on the app's own models.
  'spaces:writeAgentInstructions': {
    req: z.object({ name: z.string(), kind: z.string().optional(), brief: z.string() }),
    res: z.object({ instructions: z.string() }),
  },
  // Switching an agent between channel and personal (2026-10-27, harbor setAgentPersonal): its owner only.
  'spaces:setAgentPersonal': {
    req: z.object({ orgId: z.string(), agentId: z.string(), personal: z.boolean() }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>() }),
  },
  // A huddle's recap (docs/huddles.md): the call's transcript → what was done, is broken and was asked for,
  // on GPT 5.6 Terra through Rowboat's gateway. The recap alone since 2026-12-19; it used to return tasks to approve.
  'spaces:extractHuddle': {
    req: z.object({ agentName: z.string(), transcript: z.string() }),
    res: HuddleSummary,
  },
  // Huddles phase 2 (2026-11-24): one turn of the talker in a voice huddle, on the newest Gemini Flash
  // through Rowboat's gateway. Empty reply = it stays quiet. Desktop only.
  'spaces:huddleTurn': {
    req: HuddleTurnRequest,
    // Phase 3 (2026-11-24): a question for the agent to check in the background, when it needs one.
    res: HuddleTurnResult,
  },
  // Faster huddles (2026-11-30): the talker's reply a sentence at a time, so the first is spoken while
  // the rest are written; a turn the person talked over is stopped; and the short lines said while an
  // answer is on its way ("Okay, let me see"), made once per voice and kept on disk.
  'huddle:sentence': {
    req: z.object({ turnId: z.string(), text: z.string() }),
    res: z.null(),
  },
  // What the talker did, as it does it: a task on the list, a lookup, a question for the agent.
  'huddle:tool': {
    req: z.object({ turnId: z.string(), event: HuddleToolEvent }),
    res: z.null(),
  },
  'huddle:cancelTurn': {
    req: z.object({ turnId: z.string() }),
    res: z.object({}),
  },
  // GPT-Live phase 2 (2026-12-02): the talker's model made ready when a call starts, not on its first turn.
  'huddle:warm': {
    req: z.null(),
    res: z.object({}),
  },
  'huddle:clip': {
    req: z.object({ text: z.string().min(1).max(200) }),
    res: z.object({ audioBase64: z.string(), mimeType: z.string() }),
  },
  // Huddles on GPT-Live (2026-12-02, exp/huddles-gpt-live): whether this desktop has an OpenAI key
  // for it, and starting a call. The key stays in main: only the WebRTC offer and answer cross.
  'huddle:liveAvailable': {
    req: z.null(),
    // `via`: Rowboat's gateway (signed in, it serves GPT-Live) or the local key (2026-12-02).
    res: z.object({ available: z.boolean(), via: z.enum(['rowboat', 'local']).optional(), model: z.string().optional(), voice: z.string().optional() }),
  },
  // Rowboat's gateway is ending a GPT-Live call it runs, or has (2026-12-02): out of credits, the time
  // limit, shutting down for a deploy (`restart`), or its socket went (`connection_lost`). On the last
  // two the window starts the call again.
  'huddle:liveClosed': {
    req: z.object({ sessionId: z.string(), reason: z.enum(['credits', 'time_limit', 'restart', 'connection_lost']), final: z.boolean() }),
    res: z.null(),
  },
  // Hanging up a GPT-Live call (2026-12-02): through the gateway, its socket is closed, and the gateway
  // ends the call at OpenAI and bills it. Nothing to do for a call on the local key.
  'huddle:liveEnd': {
    req: z.object({ sessionId: z.string() }),
    res: z.object({}),
  },
  // Who should speak next in a group on GPT-Live when the person names nobody (2026-12-23): yes/no
  // questions, asked over the gateway's socket for that call, which main holds. `scores` is null when
  // nothing could say in time.
  'huddle:decide': {
    req: z.object({ sessionId: z.string(), input: z.string().min(1).max(8000), questions: z.array(z.string().min(1).max(600)).min(1).max(8) }),
    res: z.object({ scores: z.array(z.number().nullable()).nullable(), via: z.enum(['decisions', 'flash']) }),
  },
  // The voices to pick from before a GPT-Live huddle, and each agent's default (2026-12-02).
  'huddle:liveVoices': {
    req: z.object({ agents: z.array(z.object({ id: z.string(), name: z.string() })).max(50) }),
    res: z.object({ voices: z.array(z.object({ id: z.string(), label: z.string(), note: z.string() })), defaults: z.record(z.string(), z.string()) }),
  },
  // Start was pressed (2026-12-05, fix/huddle-connect-latency): main opens the gateway's socket now,
  // so its checks run while the window makes its offer; huddle:liveSession then starts the call on it.
  'huddle:livePrepare': {
    req: z.null(),
    res: z.object({}),
  },
  'huddle:liveSession': {
    req: z.object({
      sdp: z.string().min(1).max(65536),
      instructions: z.string().max(200_000),
      // The conversation so far, when a dropped call is started again (spaces-client's liveHistory).
      history: z.array(z.object({ role: z.enum(['user', 'assistant', 'developer']), text: z.string() })).max(128).optional(),
      // Which agent is talking, for its own voice (2026-12-02).
      agent: z.object({ id: z.string(), name: z.string() }).optional(),
      // The voice picked on the start screen, for the whole call; absent, the agent's default.
      voice: z.string().max(200).optional(),
    }),
    res: z.object({ sessionId: z.string(), sdp: z.string(), model: z.string(), voice: z.string(), via: z.enum(['rowboat', 'local']).optional() }),
  },
  // The huddle window (2026-11-25): its own window for the whole huddle. Main window → main: open it
  // (or bring it forward). Huddle window → main: read what to show, fit the window to a step, open the
  // posted thread in the main window and close.
  'huddle:open': {
    req: HuddleWindowPayload,
    res: z.object({}),
  },
  'huddle:getPayload': {
    req: z.null(),
    res: z.object({ payload: HuddleWindowPayload.nullable() }),
  },
  'huddle:setLayout': {
    req: z.object({ layout: z.enum(['lobby', 'call']) }),
    res: z.object({}),
  },
  // Full view (2026-11-25): maximize the huddle window, or back to the floating call.
  'huddle:setExpanded': {
    req: z.object({ expanded: z.boolean() }),
    res: z.object({}),
  },
  // A thread opened from the call (2026-11-30): in the main window, with the huddle left as it is.
  'huddle:openThread': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), rootMessageId: z.string() }),
    res: z.object({}),
  },

  // Making an agent a super agent, or ordinary again with null (2026-11-02, harbor setAgentSuper): admins only.
  'spaces:setAgentSuper': {
    req: z.object({ orgId: z.string(), agentId: z.string(), superAgent: z.object({ askBeforeCreate: z.boolean(), askBeforeDelete: z.boolean() }).nullable() }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>() }),
  },
  // Add existing org members, people or agents, to a space the caller is in
  // (2026-09-29). They learn of it by the space_added frame.
  'spaces:addMembers': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), memberIds: z.array(z.string()).min(1) }),
    res: z.object({ memberships: z.array(z.custom<SpacesTypes.Membership>()) }),
  },
  // Direct messages: get-or-create the DM with another org member. No
  // invite, no acceptance — the other side learns of it by a space_added
  // frame on 'spaces:events' and shows it in their sidebar.
  'spaces:openDirect': {
    req: z.object({ orgId: z.string(), memberId: z.string() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>(), created: z.boolean() }),
  },
  'spaces:listMembers': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ members: z.array(z.custom<SpacesTypes.Member>()) }),
  },
  // The org roster: every member, people and agents, A–Z — computed by the
  // org (GET /v1/members; the whole org since 2026-09-29).
  'spaces:listOrgMembers': {
    req: z.object({ orgId: z.string() }),
    // `online`: the agents connected now (local agents, 2026-10-28); absent from older servers.
    res: z.object({ members: z.array(z.custom<SpacesTypes.Member>()), online: z.array(z.string()).optional(), onlinePeople: z.array(z.string()).optional() }),
  },
  // An invite to the org (2026-10-19): it lists spaces the caller is in, or
  // none, and accepting also joins the org's default spaces.
  'spaces:createInvite': {
    // `guest` (2026-12-10): an admin's invite for someone outside the team, who joins the listed spaces only.
    req: z.object({ orgId: z.string(), spaceIds: z.array(z.string()).optional(), expiresInHours: z.number().optional(), guest: z.boolean().optional() }),
    res: z.custom<SpacesTypes.CreateInviteResult>(),
  },
  // Pre-auth by design (spec §4): resolvable before the org has been added,
  // so the app can show what's being joined. baseUrl, not orgId.
  'spaces:resolveInvite': {
    req: z.object({ baseUrl: z.string(), token: z.string() }),
    res: z.custom<SpacesTypes.ResolveInviteResult>(),
  },
  'spaces:acceptInvite': {
    req: z.object({ orgId: z.string(), token: z.string() }),
    res: z.custom<SpacesTypes.AcceptInviteResult>(),
  },
  'spaces:listAssets': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), includeDeleted: z.boolean().optional() }),
    res: z.object({ entries: z.array(z.custom<SpacesAssetEntry>()) }),
  },
  // Birth: the one file call that takes a path (occupied path = error).
  'spaces:createAsset': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), input: z.custom<SpacesCreateInput>() }),
    res: z.custom<SpacesTypes.CreateAssetResult>(),
  },
  // Namespace ops by asset id: move/rename, delete-to-trash, restore.
  // Conflict outcomes return as values, same as proposeChange.
  'spaces:moveAsset': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      assetId: z.string(),
      toPath: z.string(),
      baseVersion: z.number(),
      reason: z.string().optional(),
    }),
    res: z.custom<SpacesTypes.MoveAssetResult>(),
  },
  'spaces:deleteAsset': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      assetId: z.string(),
      baseVersion: z.number(),
      reason: z.string().optional(),
    }),
    res: z.custom<SpacesTypes.DeleteAssetResult>(),
  },
  'spaces:restoreAsset': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), assetId: z.string() }),
    res: z.custom<SpacesTypes.RestoreAssetResult>(),
  },
  // Pin a file to the top of the space's Files, or unpin it (2026-12-21): one shared list.
  'spaces:pinAsset': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), assetId: z.string(), pinned: z.boolean() }),
    res: z.object({ assetId: z.string(), pinned: z.boolean() }),
  },
  'spaces:readAsset': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      assetId: z.string(),
      version: z.number().optional(),
    }),
    res: z.custom<SpacesTypes.ReadAssetResult>(),
  },
  // All three outcomes (applied | merged | conflict) return as values — a
  // conflict is a normal result of merge-then-correct, not an error.
  'spaces:proposeChange': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), input: z.custom<SpacesProposeInput>() }),
    res: z.custom<SpacesTypes.ProposeChangeResult>(),
  },
  'spaces:assetHistory': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      assetId: z.string().optional(),
      beforeOffset: z.number().optional(),
      limit: z.number().optional(),
    }),
    res: z.object({ changeSets: z.array(z.custom<SpacesTypes.ChangeSet>()) }),
  },
  'spaces:diff': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      assetId: z.string(),
      from: z.number(),
      to: z.number(),
    }),
    res: z.object({ unified: z.string() }),
  },
  'spaces:listTopics': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), includeArchived: z.boolean().optional() }),
    res: z.object({ topics: z.array(z.custom<SpacesTypes.TopicListing>()) }),
  },
  // Space search: categorized top-N (messages / topics / assets), served by
  // the org's GET /v1/spaces/:spaceId/search. Snippets arrive raw — resolve
  // mentions renderer-side like any message body.
  'spaces:search': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      q: z.string(),
      kinds: z.array(z.enum(['messages', 'topics', 'assets', 'threads'])).optional(),
      /** Per-category cap (org default 10, max 50). */
      limit: z.number().optional(),
    }),
    res: z.custom<SpacesTypes.SearchResults>(),
  },
  // The org's search (2026-12-10): GET /v1/search over every space and DM you
  // are in, each hit naming its space; `spaceId` narrows it to one.
  'spaces:searchOrg': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string().optional(),
      q: z.string(),
      kinds: z.array(z.enum(['messages', 'topics', 'assets', 'threads'])).optional(),
      /** Per-category cap (org default 10, max 50). */
      limit: z.number().optional(),
    }),
    res: z.custom<SpacesTypes.SearchResults>(),
  },
  // The space's one stream: ROOT messages only, windowed newest-first, with
  // the topic rows annotating this page's roots riding along.
  'spaces:listStream': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      /** Page back: only roots below this offset. Absent = the latest page. */
      beforeOffset: z.number().optional(),
      /** The inline view (2026-10-25): every reply lists with the roots. */
      replies: z.boolean().optional(),
      afterOffset: z.number().optional(),
      aroundOffset: z.number().optional(),
      limit: z.number().optional(),
    }),
    res: z.custom<SpacesStreamPage>(),
  },
  // One flat thread: root + topic annotation (null = plain thread) + windowed
  // replies. A reply id resolves to its root on the org.
  /** One message by id — what a message link resolves through (a reply names its thread root). */
  // A secret a message shared with the caller (Harbor spec §8, 2026-11-04): readers only, on reveal.
  'spaces:readMessageSecret': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), messageId: z.string(), name: z.string() }),
    res: z.object({ value: z.string() }),
  },
  'spaces:getMessage': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), messageId: z.string() }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  'spaces:listThread': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      rootMessageId: z.string(),
      beforeOffset: z.number().optional(),
      afterOffset: z.number().optional(),
      aroundOffset: z.number().optional(),
      limit: z.number().optional(),
    }),
    res: z.custom<SpacesThreadPage>(),
  },
  // actingMode is set by main ('direct' — the renderer is the human surface;
  // agents write through the org's MCP face, never through IPC). Posting never
  // creates a topic; threadRoot present = a reply, absent = a stream root.
  'spaces:postMessage': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      threadRoot: z.string().optional(),
      /** In place of threadRoot: a reply in this calendar entry's thread, started with its card when there is none (2026-11-28). */
      calendarEntryId: z.string().optional(),
      /** In place of threadRoot: a reply in this task's thread, started with its card when there is none (2026-12-01). */
      taskId: z.string().optional(),
      anchorChangeSetId: z.string().optional(),
      body: z.string(),
      /** Present = the message carries a poll; body must be its markdown fallback. */
      poll: z.custom<SpacesTypes.SpacesNewPollInput>().optional(),
      /** Options picked for agents the message mentions, keyed by agent member id (2026-09-30). */
      agentOptions: z.record(z.string(), z.record(z.string(), z.union([z.string(), z.boolean()]))).optional(),
      /** A thread reply for the people only: it follows up no agent (Harbor spec §8, 2026-10-27). */
      peopleOnly: z.boolean().optional(),
      /** Secrets for the members the message mentions, its readers (Harbor spec §8, 2026-11-04). */
      secrets: z.array(z.object({ name: z.string(), value: z.string() })).optional(),
      /** Start a session with this root (harbor Message.session, 2026-11-05). */
      session: z.object({ title: z.string() }).optional(),
    }),
    res: z.custom<SpacesPostResult>(),
  },
  // The space calendar (harbor spec §7 The space calendar, 2026-11-28): the
  // entries in a range with each time they happen, and the three writes. A
  // write answers with the message Harbor posted to tell the members the
  // entry tags, when there was anyone to tell. actingMode is main's, as for
  // postMessage.
  'spaces:listCalendar': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), from: z.string(), to: z.string() }),
    res: z.object({ entries: z.array(z.custom<SpacesTypes.CalendarEntry>()), occurrences: z.array(z.custom<SpacesTypes.CalendarOccurrence>()) }),
  },
  // One calendar of every space the member is in (harbor allCalendarEntries, 2026-12-19, "common cal and tasks").
  'spaces:allCalendar': {
    req: z.object({ orgId: z.string(), from: z.string(), to: z.string() }),
    res: z.object({ entries: z.array(z.custom<SpacesTypes.CalendarEntry>()), occurrences: z.array(z.custom<SpacesTypes.CalendarOccurrence>()) }),
  },
  'spaces:createCalendarEntry': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      title: z.string(),
      description: z.string().optional(),
      allDay: z.boolean().optional(),
      start: z.string(),
      /** Left out, a timed event only starts at a time (2026-11-30). */
      end: z.string().optional(),
      timeZone: z.string(),
      recurrence: z.custom<SpacesTypes.CalendarRecurrence>().optional(),
      attendees: z.array(z.string()).optional(),
      threadRoot: z.string().optional(),
    }),
    res: z.custom<SpacesCalendarWrite>(),
  },
  'spaces:updateCalendarEntry': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      entryId: z.string(),
      title: z.string().optional(),
      description: z.string().nullable().optional(),
      allDay: z.boolean().optional(),
      start: z.string().optional(),
      /** null takes a timed event's end away. */
      end: z.string().nullable().optional(),
      timeZone: z.string().optional(),
      recurrence: z.custom<SpacesTypes.CalendarRecurrence>().nullable().optional(),
      attendees: z.array(z.string()).optional(),
    }),
    res: z.custom<SpacesCalendarWrite>(),
  },
  'spaces:deleteCalendarEntry': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), entryId: z.string() }),
    res: z.custom<SpacesCalendarWrite>(),
  },
  // Tasks (harbor spec §7 Tasks, 2026-12-01, "pods, org charts and tasks"): a
  // space's tasks, one task with the tasks that are part of it, the three
  // writes, and the member's own across the org. A write answers with the
  // message Harbor posted to tell the members it concerns, when there was
  // anyone to tell. null clears a field. actingMode is main's, as for
  // postMessage.
  'spaces:listTasks': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), status: z.array(z.custom<SpacesTypes.TaskStatus>()).optional(), assignee: z.string().optional() }),
    res: z.custom<SpacesTaskList>(),
  },
  'spaces:getTask': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), taskId: z.string() }),
    res: z.object({ task: z.custom<SpacesTypes.Task>(), refs: z.array(z.custom<SpacesTypes.TaskRefInfo>()), children: z.array(z.custom<SpacesTypes.TaskRefInfo>()) }),
  },
  'spaces:createTask': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      title: z.string(),
      description: z.string().optional(),
      assignee: z.string().optional(),
      reviewer: z.string().optional(),
      parent: z.custom<SpacesTypes.TaskRef>().optional(),
      waitsOn: z.array(z.custom<SpacesTypes.TaskRef>()).optional(),
      due: z.string().optional(),
      threadRoot: z.string().optional(),
    }),
    res: z.custom<SpacesTaskWrite>(),
  },
  'spaces:updateTask': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      taskId: z.string(),
      title: z.string().optional(),
      description: z.string().nullable().optional(),
      status: z.custom<SpacesTypes.TaskStatus>().optional(),
      assignee: z.string().nullable().optional(),
      reviewer: z.string().nullable().optional(),
      parent: z.custom<SpacesTypes.TaskRef>().nullable().optional(),
      waitsOn: z.array(z.custom<SpacesTypes.TaskRef>()).optional(),
      due: z.string().nullable().optional(),
      outputs: z.array(z.custom<SpacesTypes.TaskOutput>()).optional(),
      result: z.string().optional(),
      blocked: z.string().optional(),
      /** What the member says with the change; written into the task's thread and kept nowhere else. */
      note: z.string().optional(),
    }),
    res: z.custom<SpacesTaskWrite>(),
  },
  // `taken` false is an outcome, not an error: another member has it.
  'spaces:takeTask': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), taskId: z.string() }),
    res: z.custom<SpacesTaskWrite & { taken: boolean }>(),
  },
  'spaces:myTasks': {
    req: z.object({ orgId: z.string() }),
    res: z.custom<SpacesTaskList>(),
  },
  // Everyone's tasks still to be done, in every space the member is in (harbor allTasks, 2026-12-19, "common cal and tasks").
  // `finishedSince` (an ISO instant, 2026-12-20) adds the ones finished or cancelled since then.
  'spaces:allTasks': {
    req: z.object({ orgId: z.string(), finishedSince: z.string().optional() }),
    res: z.custom<SpacesTaskList>(),
  },
  // The org chart (harbor spec §5 The org chart and teams, 2026-12-01): the
  // positions and named teams this member may see, each team with its
  // channel's autonomy and DRI (2026-12-02). Read it again on `chart_changed`.
  // Autonomous spaces (spec §5 Autonomous spaces, 2026-12-02): a space its
  // DRI agent runs, made so, given another DRI or made regular again by any
  // member (`spaces:setAutonomy`).
  'spaces:getChart': {
    req: z.object({ orgId: z.string() }),
    res: z.custom<SpacesTypes.Chart>(),
  },
  // The org chart (harbor spec §5 The org chart and teams, 2026-12-01; a tree
  // of positions with named teams since 2026-12-02): a batch of changes applied all
  // or none, and a proposal of changes, which is a card in a space until a
  // person applies or dismisses it. Applying is a person's direct act, so
  // actingMode is main's, as everywhere here.
  // `proposal` names the proposal these changes came from, which Harbor then marks applied.
  'spaces:applyChart': {
    req: z.object({ orgId: z.string(), ops: z.array(z.custom<SpacesTypes.ChartOp>()), proposal: z.object({ spaceId: z.string(), id: z.string() }).optional() }),
    res: z.custom<SpacesChartApplied>(),
  },
  // `ops`, or a `template` with `leads`, the person who holds its top-level lead positions.
  'spaces:proposeChart': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      ops: z.array(z.custom<SpacesTypes.ChartOp>()).optional(),
      template: z.custom<SpacesTypes.ChartTemplateId>().optional(),
      leads: z.string().optional(),
      note: z.string().optional(),
      threadRoot: z.string().optional(),
    }),
    res: z.custom<SpacesChartProposed>(),
  },
  'spaces:dismissChartProposal': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), proposalId: z.string() }),
    res: z.object({ proposal: z.custom<SpacesTypes.ChartProposal>() }),
  },
  'spaces:setAutonomy': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), dri: z.string().nullable(), charter: z.string().optional() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  // Spaces that report to spaces (harbor spec §5, 2026-12-18): name the space
  // a space reports to and the agent there its reports go to, or (`null`)
  // report to none.
  'spaces:setReportsTo': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), reportsTo: z.string().nullable(), agent: z.string().optional() }),
    res: z.object({ space: z.custom<SpacesTypes.Space>() }),
  },
  // Agent invocations (Harbor spec §8, 2026-09-30): a space's, newest first,
  // for the lines under the messages that invoked an agent; cancel a queued
  // one or stop a running one; an agent's declared capabilities (the
  // composer's options, whether Stop is offered).
  'spaces:listInvocations': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), threadRootId: z.string().optional() }),
    res: z.object({ invocations: z.array(z.custom<SpacesTypes.Invocation>()) }),
  },
  'spaces:cancelInvocation': {
    req: z.object({ orgId: z.string(), invocationId: z.string() }),
    res: z.object({ invocation: z.custom<SpacesTypes.Invocation>() }),
  },
  'spaces:getAgentCapabilities': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    // `defaults`: what the agent's owner set for its options (Harbor spec §8, 2026-10-01).
    res: z.object({ capabilities: z.custom<SpacesTypes.ConnectorCapabilities>(), defaults: z.record(z.string(), z.union([z.string(), z.boolean()])) }),
  },
  // The agent's owner sets defaults for the options its connector declares;
  // Harbor fills them into any invocation whose invoker picked none.
  'spaces:setAgentOptionDefaults': {
    req: z.object({ orgId: z.string(), agentId: z.string(), defaults: z.record(z.string(), z.union([z.string(), z.boolean()])) }),
    res: z.object({ defaults: z.record(z.string(), z.union([z.string(), z.boolean()])) }),
  },
  // The stream composer's Auto toggle (2026-09-22): Jev says whether a draft
  // is a new root or a reply to one of the candidate threads the renderer
  // already holds. A decision, never a post; the composer posts on it.
  'spaces:autoRoute': {
    req: AutoRouteRequest,
    res: AutoRouteDecision,
  },
  // /find (2026-09-24): Jev ranks the candidates the renderer gathered
  // against what the person remembers. A ranking, never a navigation; the
  // renderer lands on the top pick and walks "next" through the rest locally.
  'spaces:findMessage': {
    req: FindRequest,
    res: FindResult,
  },
  // The deliberate ceremony: promote a thread (rootMessageId) or post a new
  // root + annotate it (body) — exactly one of the two, org-enforced.
  'spaces:createTopic': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      rootMessageId: z.string().optional(),
      title: z.string(),
      body: z.string().optional(),
      /** The file this discussion is about, by asset id (Topic.documentAssetId). */
      documentAssetId: z.string().optional(),
    }),
    res: z.object({ topic: z.custom<SpacesTypes.Topic>(), rootMessage: z.custom<SpacesTypes.Message>() }),
  },
  // One-row lifecycle ops on the annotation ('remove' = convert back to
  // thread; the conversation is untouched).
  // A plain thread archived without a name (harbor archiveThread, 2026-11-03);
  // a discussion archives through spaces:manageTopic.
  'spaces:archiveThread': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), rootMessageId: z.string(), archived: z.boolean() }),
    res: z.object({ root: z.custom<SpacesTypes.Message>() }),
  },
  'spaces:listArchivedThreads': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ threads: z.array(z.custom<SpacesTypes.Message>()) }),
  },
  // Sessions and your threads (harbor setSession / myThreads, 2026-11-05):
  // mark, retitle or unmark a thread (null), and the member's threads across
  // the org (active, or archived).
  'spaces:setSession': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), rootMessageId: z.string(), session: z.object({ title: z.string() }).nullable() }),
    res: z.object({ root: z.custom<SpacesTypes.Message>() }),
  },
  'spaces:myThreads': {
    req: z.object({ orgId: z.string(), archived: z.boolean().optional() }),
    res: z.object({ threads: z.array(z.custom<SpacesTypes.ThreadListing>()) }),
  },
  'spaces:manageTopic': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      topicId: z.string(),
      action: z.custom<SpacesManageTopicAction>(),
    }),
    res: z.object({ topic: z.custom<SpacesTypes.Topic>() }),
  },
  // Slack-style reaction toggle — any member, any message. Idempotent on the
  // org (re-add / re-remove is a no-op); actingMode is stamped 'direct' by
  // main like postMessage. Returns the message with reactions folded.
  'spaces:reactToMessage': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      messageId: z.string(),
      emoji: z.string(),
      action: z.enum(['add', 'remove']),
    }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  // Author-only tombstone — the org enforces caller == author; actingMode is
  // stamped 'direct' by main. Returns the tombstone (body '', deletedAt set).
  'spaces:deleteMessage': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      messageId: z.string(),
    }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  // Author-only body rewrite — the org enforces caller == author; identical
  // bodies no-op. Returns the message with editedAt set.
  'spaces:editMessage': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      messageId: z.string(),
      body: z.string(),
    }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  // Poll vote toggle — reaction semantics on the org (idempotent; single-
  // select add MOVES the member's vote); actingMode is stamped 'direct' by
  // main, which is also the rule (agents cannot vote). Returns the message
  // with the poll's votes folded.
  'spaces:votePoll': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      messageId: z.string(),
      answerId: z.number(),
      action: z.enum(['add', 'remove']),
    }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  // End a poll early — author-only on the org; idempotent once closed.
  'spaces:endPoll': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      messageId: z.string(),
    }),
    res: z.object({ message: z.custom<SpacesTypes.Message>() }),
  },
  // Decide an agent's approval card (spec §8 part 4): any person who can see
  // it; actingMode is stamped 'direct' by main, and Harbor refuses agents and
  // a person's assistant. The first decision wins; a note only with a deny.
  'spaces:decideApproval': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      approvalId: z.string(),
      decision: z.enum(['allow_once', 'allow_session', 'allow_always', 'deny']),
      note: z.string().max(1000).optional(),
    }),
    res: z.object({ approval: z.custom<SpacesTypes.Approval>() }),
  },
  // @rowboat in a thread (spec §8): the renderer detected an addressed message
  // it just posted; main routes it into the thread's session (keyed on the
  // permanent root message id, creating one on first use — the queue/steer
  // machinery handles the rest). messageId is the posted feed message,
  // stamped into the turn input as provenance.
  'spaces:invokeRowboat': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      threadRootId: z.string(),
      threadLabel: z.string(),
      spaceName: z.string(),
      messageId: z.string(),
      body: z.string(),
      // Per-turn agent options from the space composer's agent strip (shown
      // when the draft addresses @rowboat). Absent = the assistant's defaults.
      options: z
        .object({
          model: z.object({ provider: z.string(), model: z.string(), effort: z.enum(['low', 'medium', 'high']).optional() }).optional(),
          permissionMode: z.enum(['auto', 'manual']).optional(),
          searchEnabled: z.boolean().optional(),
          codeMode: z.enum(['claude', 'codex']).optional(),
        })
        .optional(),
    }),
    res: z.object({ sessionId: z.string(), queued: z.boolean() }),
  },
  // The thread's session, if any — powers the invoker-only "open the turn"
  // affordance on the presence chip.
  'spaces:topicSession': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), threadRootId: z.string() }),
    res: z.object({ sessionId: z.string().nullable() }),
  },
  // The run behind ONE agent-posted message (core/spaces/response-index):
  // the message row's "Open agent chat". found = open the session at that
  // input; gone = the link's session was deleted since (say so, never fall
  // through to the thread's recreated session); unknown = nothing recorded
  // (pre-index post, or not this member's Rowboat) — the caller may fall
  // back to spaces:topicSession.
  'spaces:responseSession': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), messageId: z.string() }),
    res: z.discriminatedUnion('status', [
      z.object({ status: z.literal('found'), sessionId: z.string(), turnId: z.string(), inputIndex: z.number().int().optional() }),
      z.object({ status: z.literal('gone') }),
      z.object({ status: z.literal('unknown') }),
    ]),
  },
  // The stop square on the working chip: cancel the thread session's live
  // turn without leaving the space. Invoker-only by construction — the
  // topic→session registry is local, so only the member whose Rowboat runs
  // here has anything to stop. stopped:false = nothing was running.
  'spaces:stopRowboat': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), threadRootId: z.string() }),
    res: z.object({ stopped: z.boolean() }),
  },
  // Upload phase 1 (spec §6): bytes in, {hash, size, mime} out. Bytes travel
  // either inline (clipboard pastes — ArrayBuffer over structured clone) or as
  // an absolute file path (drag-drop / picker via electronUtils.getPathForFile)
  // so a 100MB file never crosses IPC — main reads it from disk.
  'spaces:uploadBlob': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      // Base64 — bytes must survive the JSON /rpc hop to the server (a raw
      // ArrayBuffer stringifies to '{}' and uploads an empty blob).
      bytes: z.string().optional(),
      filePath: z.string().optional(),
      /** Display filename (drives the markdown label / mime fallback); never storage. */
      name: z.string(),
      mime: z.string().optional(),
    }),
    res: z.object({ blob: z.custom<SpacesTypes.BlobInfo>() }),
  },
  // Explicit download: main pulls through the content-addressed cache and
  // shows the save dialog. saved:false = the person cancelled.
  'spaces:saveBlob': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      hash: z.string(),
      suggestedName: z.string().optional(),
    }),
    res: z.object({ saved: z.boolean(), path: z.string().optional() }),
  },
  // Save the current file by identity, including documents stored as inline text.
  'spaces:saveAsset': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), assetId: z.string() }),
    res: z.object({ saved: z.boolean(), path: z.string().optional() }),
  },
  // Save an external image (a pasted GIF/image link) to disk. Main fetches
  // the URL — the renderer can't (CORS) — after the save dialog, so a
  // cancel never downloads. https only. saved:false = the person cancelled.
  'spaces:saveImageUrl': {
    req: z.object({ url: z.string() }),
    res: z.object({ saved: z.boolean(), path: z.string().optional() }),
  },
  // OpenGraph metadata for a link card. The host fetches the page — the
  // renderer can't (CORS) — with a size cap and timeout. null preview =
  // nothing usable (not html, too slow, no tags). https only.
  'spaces:linkPreview': {
    req: z.object({ url: z.string() }),
    res: z.object({
      preview: z
        .object({
          url: z.string(),
          title: z.string().optional(),
          description: z.string().optional(),
          imageUrl: z.string().optional(),
          siteName: z.string().optional(),
          favicon: z.string().optional(),
        })
        .nullable(),
    }),
  },
  // Live: renderer subscribes per space; frames arrive on 'spaces:events'
  // wrapped with their orgId. Offset resume mirrors the turn-event spine.
  'spaces:subscribeSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), afterOffset: z.number().optional() }),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:unsubscribeSpace': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  // Read state — org-owned cursors in OFFSETS (2026-09-09). markRead advances
  // the stream mark (no threadRootId) or a thread's — followed or not, since
  // 2026-09-11 — and the org answers with the stored mark. getUnread
  // is the snapshot the renderer folds live frames onto; the org's read_mark
  // member frames arrive on 'spaces:events' like every other frame.
  'spaces:markRead': {
    req: z.object({ orgId: z.string(), spaceId: z.string(), threadRootId: z.string().optional(), offset: z.number() }),
    res: z.object({ readOffset: z.number() }),
  },
  // Follow and notify (2026-12-07): `state` sets both; `following` alone is the bell (older callers).
  'spaces:followThread': {
    req: z.object({
      orgId: z.string(), spaceId: z.string(), rootMessageId: z.string(),
      following: z.boolean().optional(),
      state: z.enum(['unfollowed', 'followed', 'notify']).optional(),
    }),
    res: z.object({ following: z.boolean(), state: z.enum(['unfollowed', 'followed', 'notify']).optional(), readOffset: z.number() }),
  },
  'spaces:getUnread': {
    req: z.object({ orgId: z.string() }),
    res: z.custom<SpacesTypes.SpacesUnreadSnapshot>(),
  },
  // Activity (layer 3, 2026-09-10): the org's feed of everything involving the member.
  'spaces:getActivity': {
    req: z.object({
      orgId: z.string(),
      kinds: z.array(z.custom<SpacesTypes.SpacesActivityKind>()).optional(),
      spaceId: z.string().optional(),
      unread: z.boolean().optional(),
      cursor: z.string().optional(),
      limit: z.number().optional(),
    }),
    res: z.custom<SpacesTypes.SpacesActivityPage>(),
  },
  'spaces:markActivitySeen': {
    req: z.object({ orgId: z.string(), at: z.string() }),
    res: z.object({ seenAt: z.string() }),
  },
  // Mark everything read (2026-09-11): every space (or one) to head, every
  // involved thread to its newest reply, reactions seen — the org moves the
  // marks, the renderer refetches its snapshot.
  'spaces:readAll': {
    req: z.object({ orgId: z.string(), spaceId: z.string().optional() }),
    res: z.object({ spaces: z.array(z.object({ spaceId: z.string(), readOffset: z.number() })), threads: z.number(), seenAt: z.string() }),
  },
  // Scheduled sends and reminders — the main-side queue (core scheduler).
  // 'message' posts to the topic at `at`; 'reminder' notifies the member.
  'spaces:schedule': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      /** The thread to post into; absent = the space's stream. */
      threadRootId: z.string().optional(),
      body: z.string(),
      /** ISO instant to fire at. */
      at: z.string().refine((s) => !Number.isNaN(Date.parse(s)), 'at must be an ISO instant'),
      kind: z.enum(['message', 'reminder']),
    }),
    res: z.object({ id: z.string() }),
  },
  'spaces:listScheduled': {
    req: z.object({ orgId: z.string(), spaceId: z.string() }),
    res: z.object({
      items: z.array(
        z.object({
          id: z.string(),
          kind: z.enum(['message', 'reminder']),
          orgId: z.string(),
          spaceId: z.string(),
          /** The thread the send targets; absent = the space's stream. */
          threadRootId: z.string().optional(),
          body: z.string(),
          at: z.string(),
          createdAt: z.string(),
        }),
      ),
    }),
  },
  'spaces:cancelScheduled': {
    req: z.object({ id: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  // Ephemeral presence from the human surface (viewing / typing / idle), scoped
  // to a thread when set. agent_working is only ever sent by the thread agent.
  // Client wake signal: sleep leaves spaces WebSockets half-open; the desktop
  // calls this on powerMonitor resume so the server bounces every stream.
  'spaces:bounceLive': {
    req: z.null(),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:activity': {
    req: z.object({ orgId: z.string(), active: z.boolean() }),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:presence': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      state: z.enum(['viewing', 'typing', 'idle']),
      threadRootId: z.string().optional(),
      /** The file open in front of the member (2026-12-21). */
      assetId: z.string().optional(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  // Ephemeral whiteboard traffic (scene diffs, cursors, idle) — fire-and-forget
  // like presence: a frame sent while the org socket is down is silently
  // dropped, and the collab loop's periodic full-scene rebroadcast heals the
  // gap. The payload is opaque to the org (contract amendment 2026-08-31);
  // its app-side vocabulary lives in shared/spaces.ts. Incoming whiteboard
  // frames arrive on 'spaces:events' like every other live frame.
  'spaces:whiteboard': {
    req: z.object({
      orgId: z.string(),
      spaceId: z.string(),
      /** The board's asset id — a board IS an asset (whiteboards/<name>.excalidraw is its display path). */
      boardId: z.string(),
      payload: z.custom<SpacesTypes.SpacesWhiteboardPayload>(),
    }),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:events': {
    req: z.custom<SpacesBusEvent>(),
    res: z.null(),
  },
  // Local agents (2026-10-28): the owner's own Claude Code or Codex, run by
  // this computer as a Spaces agent (core/spaces/local-agents.ts). The key
  // never leaves main: adding one creates the member and keeps its key here.
  'spaces:localAgents': {
    req: z.object({}),
    // `defaultCwd`: where a new one works unless its owner picks a folder (code mode's default project, else home).
    res: z.object({ agents: z.array(z.custom<SpacesTypes.SpacesLocalAgent>()), defaultCwd: z.string() }),
  },
  'spaces:addLocalAgent': {
    req: z.object({
      orgId: z.string(),
      displayName: z.string(),
      kind: z.enum(['claude-code', 'codex']),
      cwd: z.string(),
      policy: z.enum(['ask', 'auto-approve-reads', 'yolo']),
    }),
    res: z.object({ agent: z.custom<SpacesTypes.Member>() }),
  },
  // Run an existing local agent here: a new key on this computer, every other one revoked.
  'spaces:connectLocalAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string(), cwd: z.string(), policy: z.enum(['ask', 'auto-approve-reads', 'yolo']) }),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:updateLocalAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string(), cwd: z.string().optional(), policy: z.enum(['ask', 'auto-approve-reads', 'yolo']).optional() }),
    res: z.object({ success: z.literal(true) }),
  },
  'spaces:forgetLocalAgent': {
    req: z.object({ orgId: z.string(), agentId: z.string() }),
    res: z.object({ success: z.literal(true) }),
  },
  // Pushed on every change in what this computer runs, or how its connections are.
  'spaces:localAgentsChanged': {
    req: z.object({ agents: z.array(z.custom<SpacesTypes.SpacesLocalAgent>()) }),
    res: z.null(),
  },
} as const;

// ============================================================================
// Type Helpers
// ============================================================================

export type IPCChannels = {
  [K in keyof typeof ipcSchemas]: {
    req: z.infer<typeof ipcSchemas[K]['req']>;
    res: z.infer<typeof ipcSchemas[K]['res']>;
  };
};

/**
 * Channels that use invoke/handle (request/response pattern)
 * These are channels with non-null responses
 */
export type InvokeChannels = {
  [K in keyof IPCChannels]:
    IPCChannels[K]['res'] extends null ? never : K
}[keyof IPCChannels];

/**
 * Channels that use send/on (fire-and-forget pattern)
 * These are channels with null responses (no response expected)
 */
export type SendChannels = {
  [K in keyof IPCChannels]:
    IPCChannels[K]['res'] extends null ? K : never
}[keyof IPCChannels];

// ============================================================================
// Type Guards
// ============================================================================

export function validateRequest<K extends keyof IPCChannels>(
  channel: K,
  data: unknown
): IPCChannels[K]['req'] {
  const schema = ipcSchemas[channel].req;
  return schema.parse(data) as IPCChannels[K]['req'];
}

export function validateResponse<K extends keyof IPCChannels>(
  channel: K,
  data: unknown
): IPCChannels[K]['res'] {
  const schema = ipcSchemas[channel].res;
  return schema.parse(data) as IPCChannels[K]['res'];
}

/**
 * Push channels (res schema is z.null()) flow server→client and map to the
 * WebSocket event feed; invoke channels map to POST /rpc/{channel}.
 */
export function isPushChannel(channel: keyof IPCChannels): boolean {
  return ipcSchemas[channel].res instanceof z.ZodNull;
}
