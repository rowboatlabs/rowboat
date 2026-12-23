import { DRAIN_ON_QUIT_CHANNELS } from '@x/shared/dist/email-quit-drain.js';
import { emailQuitDrain, flushAcknowledged, reportHeld } from './email-quit-drain.js';
import { createFilePreview, releaseFilePreview, releaseFilePreviews } from './file-previews.js';
import { listProjects } from '@x/core/dist/projects/projects.js';
import { ipcMain, BrowserWindow, shell, dialog, systemPreferences, desktopCapturer, app, powerSaveBlocker } from 'electron';
import { ipc } from '@x/shared';
import path from 'node:path';
import os from 'node:os';
import {
  connectProvider,
  disconnectProvider,
  listProviders,
} from '@x/core/dist/auth/oauth-flows.js';
import { watcher as watcherCore, workspace } from '@x/core';
import { WorkDir } from '@x/core/dist/config/config.js';
import { workspace as workspaceShared } from '@x/shared';
import * as mcpCore from '@x/core/dist/mcp/mcp.js';
import { stopHeadlessAgent } from '@x/core/dist/runtime/assembly/headless-app.js';
import { serviceBus } from '@x/core/dist/services/service_bus.js';
import type { FSWatcher } from 'chokidar';
import fs from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import z from 'zod';

const execFileAsync = promisify(execFile);

// Active powerSaveBlocker id while Caffeinate is toggled on; null when off.
let caffeinateBlockerId: number | null = null;

import { initPtt, setPttActive, getPttStatus, retryPttHook, openInputMonitoringSettings } from './ptt.js';
import {
  getCompanionMode,
  getModeSeq,
  getExpandedSurface,
  getPopoutState,
  getQuickAskShortcutState,
  onAppReady,
  onModeApplied,
  isPinnedCollapsed,
  relaySummon,
  ackSummon,
  pushChatContext,
  pushPopoutState,
  pushPopoutLevels,
  resizeCompanionPinned,
  setCompanionPinned,
  setPinnedCollapsed,
  setCompanionInteractive,
  setQuickAskShortcut,
  setShortcutCaptureActive,
} from './quick-ask.js';
import { screenPointerService } from './screen-pointer.js';
import { ServiceEvent } from '@x/shared/dist/service-events.js';
import type { SessionBusEvent } from '@x/shared/dist/sessions.js';
import { HUDDLE_ROOM_VOICE_MODEL } from '@x/shared/dist/huddle.js';
import { isDurableTurnEvent } from '@x/shared/dist/turns.js';
import { splitTodoSource } from '@x/shared/dist/todo.js';
import type { ISessions, EmitterSessionBus } from '@x/core/dist/runtime/sessions/index.js';
import type { ITurnEventBus } from '@x/core/dist/runtime/turns/event-hub.js';
import container from '@x/core/dist/di/container.js';
import { forwardRpc, shouldForwardChannel } from './rpc-forwarder.js';
import { getPairingInfo, rotateKey as rotateServerKey, setLanEnabled as setServerLanEnabled, bridgeDeltaSubscribe, bridgeDeltaUnsubscribe, childServerMode, getConnectionInfo, connectRemoteServer, disconnectRemoteServer } from './server-host.js';
import { testModelConnection, listModelsForProvider, generateOneShot } from '@x/core/dist/models/models.js';
import { getImageModelCatalog, getModelCatalog } from '@x/core/dist/models/catalog.js';
import { checkRecommendationUpdate, markRecommendationSeen, resolveRecommendationUpdate } from '@x/core/dist/models/recommendation-update.js';
import { captureProviderConnected, captureProviderDisconnected } from '@x/core/dist/analytics/model-providers.js';
import { getDefaultModelAndProvider } from '@x/core/dist/models/defaults.js';
import { isSignedIn } from '@x/core/dist/account/account.js';
import type { IModelConfigRepo } from '@x/core/dist/models/repo.js';
import type { IOAuthRepo } from '@x/core/dist/auth/repo.js';
import { getChatGPTStatus, signOutChatGPT } from '@x/core/dist/auth/chatgpt-auth.js';
import { signInWithChatGPT, cancelChatGPTSignIn } from '@x/core/dist/auth/chatgpt-signin.js';
import { IGranolaConfigRepo } from '@x/core/dist/knowledge/granola/repo.js';
import { ICodeModeConfigRepo } from '@x/core/dist/code-mode/repo.js';
import { CodePermissionRegistry } from '@x/core/dist/code-mode/acp/permission-registry.js';
import type { CodeRunFeed } from '@x/core/dist/code-mode/feed.js';
import { checkCodeModeAgentStatus } from '@x/core/dist/code-mode/status.js';
import { ensureEngine } from '@x/core/dist/code-mode/acp/engine-provisioner.js';
import type { ICodeProjectsRepo } from '@x/core/dist/code-mode/projects/repo.js';
import type { ICodeSessionsRepo } from '@x/core/dist/code-mode/sessions/repo.js';
import { CodeSessionService } from '@x/core/dist/code-mode/sessions/service.js';
import { CodeSessionStatusTracker } from '@x/core/dist/code-mode/sessions/status-tracker.js';
import { HomeThreadsTracker } from '@x/core/dist/home/threads.js';
import type { CodeModeManager } from '@x/core/dist/code-mode/acp/manager.js';
import * as codeGit from '@x/core/dist/code-mode/git/service.js';
import { readProjectDir, readProjectFile } from '@x/core/dist/code-mode/projects/fs.js';
import { ensureTerminal, writeTerminal, resizeTerminal, disposeTerminal, subscribeTerminalEvents } from '@x/core/dist/terminal/terminal.js';
import type { CodeSession } from '@x/shared/dist/code-sessions.js';
import { invalidateCopilotInstructionsCache } from '@x/core/dist/runtime/assembly/copilot/instructions.js';
import { triggerSync as triggerGranolaSync } from '@x/core/dist/knowledge/granola/sync.js';
import { ISlackConfigRepo } from '@x/core/dist/slack/repo.js';
import { IChannelsConfigRepo } from '@x/core/dist/channels/repo.js';
import { applyChannelsConfig, getChannelsStatus, logoutWhatsApp, subscribeChannelsStatus } from '@x/core/dist/channels/service.js';
import { runAgentSlack, getAgentSlackCliStatus, AgentSlackRunError } from '@x/core/dist/slack/agent-slack-exec.js';
import { knowledgeSourcesRepo } from '@x/core/dist/knowledge/sources/repo.js';
import { rankSlackHomeMessages } from '@x/core/dist/knowledge/sources/rank_slack_home.js';
import { syncSlackKnowledgeSources, triggerSync as triggerSlackKnowledgeSync, getSlackKnowledgeSyncStatus } from '@x/core/dist/knowledge/sources/sync_slack.js';
import { isOnboardingComplete, markOnboardingComplete } from '@x/core/dist/config/note_creation_config.js';
import { loadNotificationSettings, saveNotificationSettings } from '@x/core/dist/config/notification_config.js';
import { loadTurnLimitsSettings, saveTurnLimitsSettings } from '@x/core/dist/config/turn_limits.js';
import { loadRetentionSettings, saveRetentionSettings } from '@x/core/dist/config/retention.js';
import { saveAppSettings } from '@x/core/dist/config/app_settings.js';
import { isLoginItemEnabled, setLoginItemEnabled } from './login_item.js';
import { setSelfCaptureActive } from '@x/core/dist/meetings/detector.js';
import { notifyIfEnabled } from '@x/core/dist/application/notification/notifier.js';
import { consumePendingToggleMeetingNotes, setTrayRecordingState } from './tray.js';
import { setMenuRecordingState } from './menu.js';
import { closeMeetingPopup, getMeetingPopupPayload, handleMeetingPopupAction } from './meeting-popup.js';
import { getHuddlePayload, openHuddleThread, openHuddleWindow, setHuddleExpanded, setHuddleLayout } from './huddle-window.js';

// Ambient meeting detection must ignore Rowboat's own mic use: meeting
// capture and assistant voice/video calls both hold the mic. Either being
// active suppresses "Meeting detected" prompts.
let meetingRecordingActive = false;
let voiceCallActive = false;
function updateSelfCaptureState() {
  setSelfCaptureActive(meetingRecordingActive || voiceCallActive);
}
import * as composioHandler from '@x/core/dist/composio/flows.js';
import { oauthConnectBus, composioConnectBus, chatgptStatusBus } from '@x/core/dist/auth/connector-events.js';
import { subscribeTtsChunks } from '@x/core/dist/voice/tts-bus.js';
import { formatDictation } from '@x/core/dist/voice/format_dictation.js';
import { endLiveSession, liveAvailability, liveVoices, onLiveGatewayEnd, prepareLiveSession, startLiveSession } from '@x/core/dist/voice/live.js';
import * as typesafeClient from '@x/core/dist/typesafe/client.js';
import { routeSpaceMessage } from '@x/core/dist/typesafe/route_message.js';
import { findSpaceMessage } from '@x/core/dist/typesafe/find_message.js';
import * as appsIndexer from '@x/core/dist/apps/indexer.js';
import * as appsServer from '@x/core/dist/apps/server.js';
import * as appsAgents from '@x/core/dist/apps/agents.js';
import { capture, isTelemetryOptedOut, setTelemetryOptedOut } from '@x/core/dist/analytics/posthog.js';
import { loadSidebarSections, setSidebarSection } from '@x/core/dist/config/sidebar_sections.js';
import { recordAppVersion, isVersionUpgrade } from '@x/core/dist/config/app_version.js';
import { getUpdaterStatus, checkForUpdates, quitAndInstallUpdate } from './updater.js';
import { setSpacesDockBadge } from './dock-badge.js';
import * as githubAuth from '@x/core/dist/apps/github-auth.js';
import * as appsStars from '@x/core/dist/apps/stars.js';
import * as appsInstaller from '@x/core/dist/apps/installer.js';
import { registryClient } from '@x/core/dist/apps/registry.js';
import * as appsPublisher from '@x/core/dist/apps/publisher.js';

// D18 install previews awaiting confirmation, keyed by app name.
const appInstallPreviews = new Map<string, Awaited<ReturnType<typeof appsInstaller.previewInstall>>>();
// Last-seen app-set fingerprint; a change invalidates the copilot
// instructions cache (they embed the installed-apps list).
let lastAppsFingerprint: string | null = null;
import { consumePendingDeepLink } from './deeplink.js';
import { qualifyAndDisconnectComposioGoogle } from '@x/core/dist/migrations/composio-google-migration.js';
import { IAgentScheduleRepo } from '@x/core/dist/agent-schedule/repo.js';
import { IAgentScheduleStateRepo } from '@x/core/dist/agent-schedule/state-repo.js';
import { triggerRun as triggerAgentScheduleRun } from '@x/core/dist/agent-schedule/runner.js';
import { search } from '@x/core/dist/search/search.js';
import { resolveMeetingPrep } from '@x/core/dist/knowledge/meeting_prep.js';
import { readPrepNoteForEvent } from '@x/core/dist/knowledge/meeting_prep_brief.js';
import { invalidateKnowledgeIndex } from '@x/core/dist/knowledge/knowledge_index.js';
import { noteIndex, onNoteIndexChange } from '@x/core/dist/knowledge/note_index.js';
import { diskReferencesIO, findReferences } from '@x/core/dist/knowledge/note_references.js';
import { captureToDailyNote, ensureDailyNote, type DailyNoteIO } from '@x/core/dist/knowledge/daily_note.js';
import { linkMentionIn } from '@x/shared/dist/note-references.js';
import { versionHistory, voice } from '@x/core';
import { classifySchedule, processRowboatInstruction } from '@x/core/dist/knowledge/inline_tasks.js';
import { editSlide, generateDeckOutline, generateSlide } from '@x/core/dist/knowledge/deck_outline.js';
import { getBillingInfo } from '@x/core/dist/billing/billing.js';
import { claimReferralCode, getCreditsState, maybeActivateCredit, subscribeCreditActivations } from '@x/core/dist/billing/credits.js';
import { summarizeMeeting } from '@x/core/dist/knowledge/summarize_meeting.js';
import { getAccessToken } from '@x/core/dist/auth/tokens.js';
import { getRowboatConfig } from '@x/core/dist/config/rowboat.js';
import { runLiveNoteAgent } from '@x/core/dist/knowledge/live-note/runner.js';
import { listImportantThreads, listEverythingElseThreads, listSnoozedThreads, listSplitThreadIds, listReminderThreads, saveMessageBodyHeight, setThreadImportance, setThreadCategory } from '@x/core/dist/knowledge/email/store.js';
import { snoozeThread, unsnoozeThread } from '@x/core/dist/knowledge/email/snooze.js';
import { muteThread, unmuteThread, listMutedThreadIds, listMutedThreads } from '@x/core/dist/knowledge/email/mute.js';
import { unsubscribeFromThread } from '@x/core/dist/knowledge/email/unsubscribe.js';
import { remindOnThread, clearReminder } from '@x/core/dist/knowledge/email/reminders.js';
import { listSnippets, saveSnippet, deleteSnippet } from '@x/core/dist/knowledge/email/snippets.js';
import { listVips, setVip } from '@x/core/dist/knowledge/email/vip.js';
import { listSplits, saveSplit, deleteSplit, setSplits } from '@x/core/dist/knowledge/email/splits.js';
import { sendOrQueueLive, listOutbox, outboxItemInfo, retryOutboxItem, cancelOutboxItem, editOutboxItem, drainOutboxNow } from '@x/core/dist/knowledge/email/outbox.js';
import { scheduleSend, listScheduledSends, cancelScheduledSend, retryScheduledSend } from '@x/core/dist/knowledge/email/scheduled.js';
import { getActiveEmailProviderId } from '@x/core/dist/knowledge/email/active-provider.js';
import { triggerEmailSync, sendThreadReply, saveThreadDraft, deleteThreadDraft, listDraftThreads, searchThreads, archiveThread, archiveCategoryThreads, trashThread, markThreadRead, downloadAttachment, getAccountEmail, getAccountName, getConnectionStatus as getEmailConnectionStatus, searchSentContacts, warmSentContacts } from '@x/core/dist/knowledge/email/dispatcher.js';
import { loadEmailInstructions, saveEmailInstructions } from '@x/core/dist/knowledge/email_instructions.js';
import { getEmailLabels, syncCustomLabelsFromInstructions } from '@x/core/dist/knowledge/email_labels.js';
import { searchContacts as searchGmailContacts, warmContactIndex } from '@x/core/dist/knowledge/gmail_contacts.js';
import { getGoogleDocsConnectionStatus, importGoogleDoc, syncGoogleDocDown, syncGoogleDocUp, getGoogleDocLink } from '@x/core/dist/knowledge/google_docs.js';
import { startManagedGooglePick } from '@x/core/dist/knowledge/google-picker-managed.js';
import { liveNoteBus } from '@x/core/dist/knowledge/live-note/bus.js';
import { getInstallationId } from '@x/core/dist/analytics/installation.js';
import { API_URL } from '@x/core/dist/config/env.js';
import {
  fetchLiveNote,
  setLiveNote,
  setLiveNoteActive,
  deleteLiveNote,
  listLiveNotes,
} from '@x/core/dist/knowledge/live-note/fileops.js';
import { runBackgroundTask } from '@x/core/dist/background-tasks/runner.js';
import { runTodoItem, stopTodoRun, commentOnTodoItem, startHomeChat, replyHomeChat, runningItemKeys } from '@x/core/dist/todo/runner.js';
import { getSessionIndex as getTodoSessionIndex } from '@x/core/dist/todo/session-index.js';
import { getConversation as getTodoConversation, deriveConversation as deriveSessionConversation } from '@x/core/dist/todo/conversation.js';
import { recordPlannerSignal, addYourRule as addPlannerRule, listSuggestions as listTodoSuggestions, takeSuggestion as takeTodoSuggestion } from '@x/core/dist/todo/planner-memory.js';
import { getPlannerConfig, setPlannerConfig } from '@x/core/dist/todo/planner-task.js';
import { findItem as findTodoItem } from '@x/core/dist/todo/fileops.js';
import { todoBus } from '@x/core/dist/todo/bus.js';
import {
  readTodo,
  updateItem as updateTodoItem,
  toggleItem as toggleTodoItem,
  removeItem as removeTodoItem,
  moveItem as moveTodoItem,
  addItem as addTodoItem,
  addSubItem as addTodoSubItem,
  clearCompleted as clearTodoCompleted,
  dismissItem as dismissTodoItem,
  listArchived as listTodoArchived,
  restoreItem as restoreTodoItem,
  deleteArchived as deleteTodoArchived,
  importTodoAttachments,
  linksToText as todoLinksToText,
} from '@x/core/dist/todo/fileops.js';
import { backgroundTaskBus } from '@x/core/dist/background-tasks/bus.js';
import {
  fetchTask,
  patchTask,
  createTask,
  deleteTask,
  listTasks,
  readRunIds as readTaskRunIds,
} from '@x/core/dist/background-tasks/fileops.js';

type SlackAuthResult = {
  ok: boolean;
  workspaces: Array<{ url: string; name: string }>;
  error?: string;
  errorKind?: 'not_installed' | 'timeout' | 'parse_error' | 'not_authed' | 'rate_limited' | 'network' | 'bad_channel' | 'unknown';
};

// Run `auth import-desktop`, then read back the workspaces via `auth whoami`.
// Shared by the plain and the quit-Slack-first import handlers.
async function importDesktopAndReadWorkspaces(): Promise<SlackAuthResult> {
  const imported = await runAgentSlack(['auth', 'import-desktop'], { timeoutMs: 20000, parseJson: false });
  if (!imported.ok) {
    return { ok: false, workspaces: [], error: imported.message, errorKind: imported.kind };
  }
  const whoami = await runAgentSlack(['auth', 'whoami'], { timeoutMs: 10000 });
  if (!whoami.ok) {
    return { ok: false, workspaces: [], error: whoami.message, errorKind: whoami.kind };
  }
  const workspaces = parseWhoamiWorkspaces(whoami.data);
  if (workspaces.length === 0) {
    return { ok: false, workspaces: [], error: 'No signed-in Slack workspaces found in the desktop app.', errorKind: 'not_authed' };
  }
  return { ok: true, workspaces };
}

// Windows force-quits Slack so its exclusive Cookies-DB lock releases before
// desktop import (the EBUSY cause). No-op on mac/Linux, where import works with
// Slack open. taskkill exits non-zero when nothing matches — that's fine.
async function quitSlackIfWindows(): Promise<void> {
  if (process.platform !== 'win32') return;
  try {
    await execFileAsync('taskkill', ['/F', '/IM', 'Slack.exe'], { timeout: 10000, windowsHide: true });
  } catch {
    // No running Slack process to kill — nothing to do.
  }
  // Give Windows a moment to release the file handles before we copy them.
  await new Promise(resolve => setTimeout(resolve, 800));
}
import {
  parseWhoamiWorkspaces,
  extractArrayPayload,
  slackMessageText,
  slackMessageAuthor,
  resolveSlackMessageText,
  resolveSlackAuthor,
  slackMessageUrl,
  type SlackHomeChannel,
  type SlackHomeMessage,
} from '@x/core/dist/slack/home-parse.js';
import { browserIpcHandlers } from './browser/ipc.js';
import { spacesIpcHandlers } from './spaces/ipc.js';

/**
 * Convert markdown to a styled HTML document for PDF/DOCX export.
 */
function markdownToHtml(markdown: string, title: string): string {
  // Simple markdown to HTML conversion for export purposes
  let html = markdown
    // Resolve wiki links [[Folder/Note Name]] or [[Folder/Note Name|Display]] to plain text
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, (_match, _path, display) => display.trim())
    .replace(/\[\[([^\]]+)\]\]/g, (_match, linkPath: string) => {
      // Use the last segment (filename) as the display name
      const segments = linkPath.trim().split('/')
      return segments[segments.length - 1]
    })
    // Escape HTML entities (but preserve markdown syntax)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')

  // Headings (must come before other processing)
  html = html.replace(/^######\s+(.+)$/gm, '<h6>$1</h6>')
  html = html.replace(/^#####\s+(.+)$/gm, '<h5>$1</h5>')
  html = html.replace(/^####\s+(.+)$/gm, '<h4>$1</h4>')
  html = html.replace(/^###\s+(.+)$/gm, '<h3>$1</h3>')
  html = html.replace(/^##\s+(.+)$/gm, '<h2>$1</h2>')
  html = html.replace(/^#\s+(.+)$/gm, '<h1>$1</h1>')

  // Bold and italic
  html = html.replace(/\*\*\*(.+?)\*\*\*/g, '<strong><em>$1</em></strong>')
  html = html.replace(/\*\*(.+?)\*\*/g, '<strong>$1</strong>')
  html = html.replace(/\*(.+?)\*/g, '<em>$1</em>')

  // Inline code
  html = html.replace(/`([^`]+)`/g, '<code>$1</code>')

  // Horizontal rules
  html = html.replace(/^---$/gm, '<hr>')

  // Unordered lists
  html = html.replace(/^[-*]\s+(.+)$/gm, '<li>$1</li>')

  // Links
  html = html.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2">$1</a>')

  // Blockquotes
  html = html.replace(/^&gt;\s+(.+)$/gm, '<blockquote>$1</blockquote>')

  // Paragraphs: wrap remaining lines that aren't already wrapped in HTML tags
  html = html.replace(/^(?!<[a-z/])((?!^\s*$).+)$/gm, '<p>$1</p>')

  // Clean up consecutive list items into lists
  html = html.replace(/(<li>.*<\/li>\n?)+/g, (match) => `<ul>${match}</ul>`)

  return `<!DOCTYPE html>
<html><head><meta charset="utf-8"><title>${title}</title>
<style>
  body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 700px; margin: 40px auto; padding: 0 20px; color: #1a1a1a; line-height: 1.6; font-size: 14px; }
  h1 { font-size: 1.8em; margin-top: 1em; } h2 { font-size: 1.4em; margin-top: 1em; } h3 { font-size: 1.2em; }
  code { background: #f4f4f4; padding: 2px 6px; border-radius: 3px; font-size: 0.9em; }
  blockquote { border-left: 3px solid #ddd; margin: 1em 0; padding: 0.5em 1em; color: #555; }
  hr { border: none; border-top: 1px solid #ddd; margin: 2em 0; }
  ul { padding-left: 1.5em; }
  a { color: #0066cc; }
</style></head><body>${html}</body></html>`
}

const previewOwners = new Set<number>();

function resolveShellPath(filePath: string): string {
  if (filePath.startsWith('~')) {
    return path.join(os.homedir(), filePath.slice(1));
  }

  if (path.isAbsolute(filePath)) {
    return filePath;
  }

  return workspace.resolveWorkspacePath(filePath);
}

type InvokeChannels = ipc.InvokeChannels;
type IPCChannels = ipc.IPCChannels;

/**
 * Type-safe handler function for invoke channels
 */
type InvokeHandler<K extends InvokeChannels> = (
  event: Electron.IpcMainInvokeEvent,
  args: IPCChannels[K]['req']
) => IPCChannels[K]['res'] | Promise<IPCChannels[K]['res']>;

/**
 * Type-safe handler registration map
 * Ensures all invoke channels have handlers
 */
type InvokeHandlers = {
  [K in InvokeChannels]: InvokeHandler<K>;
};

// In-flight streaming TTS requests, keyed by renderer-chosen requestId.
const activeTtsStreams = new Map<string, AbortController>();

// Match only real app windows — getAllWindows() can also contain the
// companion window and hidden utility windows (e.g. PDF-export renderers),
// which must not be shown, focused, or sent app events.
export function findMainAppWindow(): BrowserWindow | undefined {
  return BrowserWindow.getAllWindows().find((w) => {
    if (w.isDestroyed()) return false;
    const url = w.webContents.getURL();
    const isAppWindow = url.startsWith('app://') || url.startsWith('http://localhost');
    // Every utility window loads the same bundle with a hash route
    // (#quick-ask, #meeting-detected) — only the hashless window is the real
    // app. Matching anything looser let the quick-ask relay pick the
    // companion window ITSELF as the "app window" and send the question
    // right back to it (bar stuck on "Thinking…").
    return isAppWindow && !url.includes('#');
  });
}

// Global PTT key events go to the app window (it owns the PTT state
// machine) — the popout only mirrors state pushed back to it.
initPtt(() => {
  const main = findMainAppWindow();
  return main ? [main] : [];
});

/**
 * Register all IPC handlers with type safety and runtime validation
 *
 * This function ensures:
 * 1. All invoke channels have handlers (exhaustiveness checking)
 * 2. Handler signatures match channel definitions
 * 3. Request/response payloads are validated at runtime
 */
export function registerIpcHandlers(handlers: InvokeHandlers) {
  // Register each handler with runtime validation
  for (const [channel, handler] of Object.entries(handlers) as [
    InvokeChannels,
    InvokeHandler<InvokeChannels>
  ][]) {
    // Strangler-fig: channels migrated to rowboat-server cross localhost HTTP
    // instead of calling their in-process handler (which stays in the map as
    // the ROWBOAT_FORWARD_MIGRATED=0 kill switch).
    const forwarded = shouldForwardChannel(channel);
    ipcMain.handle(channel, async (event, rawArgs) => {
      // Validate request payload
      const args = ipc.validateRequest(channel, rawArgs);

      // Call handler (or the migrated channel's HTTP twin)
      const call = forwarded ? forwardRpc(channel, args) : Promise.resolve(handler(event, args));
      // A quit waits for held triage actions to reach the mailbox (2026-12-21, flush on quit).
      const result = await (DRAIN_ON_QUIT_CHANNELS.has(channel) ? emailQuitDrain.track(call) : call);

      // Validate response payload
      return ipc.validateResponse(channel, result);
    });
  }
}

// ============================================================================
// Electron-Specific Utilities
// ============================================================================

/**
 * Get application versions (Electron-specific)
 */
function getVersions(): {
  chrome: string;
  node: string;
  electron: string;
} {
  return {
    chrome: process.versions.chrome,
    node: process.versions.node,
    electron: process.versions.electron,
  };
}

// ============================================================================
// Workspace Watcher (with debouncing and lifecycle management)
// ============================================================================

let watcher: FSWatcher | null = null;
const changeQueue = new Set<string>();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;

/**
 * Emit knowledge commit event to all renderer windows
 */
function emitKnowledgeCommitEvent(): void {
  broadcastToWindows('knowledge:didCommit', {});
}

/**
 * Emit workspace change event to all renderer windows
 */
function emitWorkspaceChangeEvent(event: z.infer<typeof workspaceShared.WorkspaceChangeEvent>): void {
  broadcastToWindows('workspace:didChange', event);
  for (const listener of workspaceChangeListeners) {
    listener(event);
  }
}

// Non-window consumers of workspace:didChange — today the rowboat-server WS
// hub, which relays it to paired phones.
const workspaceChangeListeners = new Set<(event: z.infer<typeof workspaceShared.WorkspaceChangeEvent>) => void>();
export function onWorkspaceChange(
  listener: (event: z.infer<typeof workspaceShared.WorkspaceChangeEvent>) => void,
): () => void {
  workspaceChangeListeners.add(listener);
  return () => workspaceChangeListeners.delete(listener);
}

/**
 * Process queued changes and emit events (debounced)
 */
function processChangeQueue(): void {
  if (changeQueue.size === 0) {
    return;
  }

  const paths = Array.from(changeQueue);
  changeQueue.clear();

  if (paths.length === 1) {
    // For single path, try to determine kind from file stats
    const relPath = paths[0]!;
    try {
      const absPath = workspace.resolveWorkspacePath(relPath);
      fs.lstat(absPath)
        .then((stats) => {
          const kind = stats.isDirectory() ? 'dir' : 'file';
          emitWorkspaceChangeEvent({ type: 'changed', path: relPath, kind });
        })
        .catch(() => {
          // File no longer exists (edge case), emit without kind
          emitWorkspaceChangeEvent({ type: 'changed', path: relPath });
        });
    } catch {
      // Invalid path, ignore
    }
  } else {
    // Emit bulkChanged for multiple paths
    emitWorkspaceChangeEvent({ type: 'bulkChanged', paths });
  }
}

/**
 * Queue a path change for debounced emission
 */
function queueChange(relPath: string): void {
  changeQueue.add(relPath);

  if (debounceTimer) {
    clearTimeout(debounceTimer);
  }

  debounceTimer = setTimeout(() => {
    processChangeQueue();
    debounceTimer = null;
  }, 150); // 150ms debounce
}

/**
 * Handle workspace change event from core watcher
 */
function touchesKnowledge(event: z.infer<typeof workspaceShared.WorkspaceChangeEvent>): boolean {
  const hit = (p: string | undefined) => typeof p === 'string' && p.startsWith('knowledge/');
  switch (event.type) {
    case 'created':
    case 'changed':
    case 'deleted':
      return hit(event.path);
    case 'moved':
      return hit(event.from) || hit(event.to);
    case 'bulkChanged':
      return !event.paths || event.paths.some(hit);
    default:
      return false;
  }
}

function handleWorkspaceChange(event: z.infer<typeof workspaceShared.WorkspaceChangeEvent>): void {
  // Any knowledge-base change drops the cached index so the next read rebuilds.
  if (touchesKnowledge(event)) {
    invalidateKnowledgeIndex();
    // The note index re-reads just the paths this event names (B3).
    void noteIndex().apply(event);
  }
  // Debounce 'changed' events, emit others immediately
  if (event.type === 'changed' && event.path) {
    queueChange(event.path);
  } else {
    emitWorkspaceChangeEvent(event);
  }
}

/**
 * Start workspace watcher
 * Watches the user-facing workspace roots recursively and emits change events to renderer
 * 
 * This should be called once when the app starts (from main.ts).
 * The watcher runs as a main-process service and catches all filesystem changes
 * under the watched roots (both from IPC handlers and external changes like
 * terminal/git).
 * 
 * Safe to call multiple times - guards against duplicate watchers.
 */
// Windows hear the note index moved on at most every 100ms: a sync that
// rewrites forty notes is one fetch, not forty (B3, 2026-12-22).
let noteIndexBroadcast: ReturnType<typeof setTimeout> | null = null;
let noteIndexLatest: { epoch: string; version: number } | null = null;
onNoteIndexChange((cursor) => {
  noteIndexLatest = cursor;
  noteIndexBroadcast ??= setTimeout(() => {
    noteIndexBroadcast = null;
    if (noteIndexLatest) broadcastToWindows('knowledge:noteIndexChanged', noteIndexLatest);
  }, 100);
});

export async function startWorkspaceWatcher(): Promise<void> {
  if (watcher) {
    // Watcher already running - safe to ignore subsequent calls
    return;
  }

  watcher = await watcherCore.createWorkspaceWatcher(handleWorkspaceChange);
}

/**
 * Stop workspace watcher
 */
export function stopWorkspaceWatcher(): void {
  if (watcher) {
    watcher.close();
    watcher = null;
  }
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  changeQueue.clear();
}

// The one renderer fan-out: send a payload to every live window on a channel.
// All broadcast feeds (runs, services, sessions, turns, code runs, agent
// status) go through here.
export function broadcastToWindows(channel: string, payload: unknown): void {
  const windows = BrowserWindow.getAllWindows();
  for (const win of windows) {
    if (!win.isDestroyed() && win.webContents) {
      win.webContents.send(channel, payload);
    }
  }
}

/** Reload every window — used after switching servers, so all renderer state refetches. */
export function broadcastReload(): void {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed() && win.webContents) win.webContents.reload();
  }
}

function emitServiceEvent(event: z.infer<typeof ServiceEvent>): void {
  broadcastToWindows('services:events', event);
}

// Connector state pushes now originate in core (oauth-flows/composio/chatgpt
// buses); this watcher relays them to renderer windows.
let terminalEventsWatcher = false;
export function startTerminalEventsWatcher(): void {
  if (terminalEventsWatcher) return;
  terminalEventsWatcher = true;
  subscribeTerminalEvents((e) => broadcastToWindows(e.channel, e.payload));
}

let connectorEventsWatcher = false;
export function startConnectorEventsWatcher(): void {
  if (connectorEventsWatcher) return;
  connectorEventsWatcher = true;
  oauthConnectBus.subscribe((event) => broadcastToWindows('oauth:didConnect', event));
  composioConnectBus.subscribe((event) => broadcastToWindows('composio:didConnect', event));
  chatgptStatusBus.subscribe((event) => broadcastToWindows('chatgpt:statusChanged', event));
  subscribeTtsChunks((event) => broadcastToWindows('voice:tts-chunk', event));
  // GPT-Live through Rowboat's gateway (2026-12-02): the huddle window hears when the gateway ends its call.
  onLiveGatewayEnd((event) => broadcastToWindows('huddle:liveClosed', event));
}

async function requireCodeSession(sessionId: string): Promise<CodeSession> {
  const repo = container.resolve<ICodeSessionsRepo>('codeSessionsRepo');
  const session = await repo.get(sessionId);
  if (!session) {
    throw new Error(`Unknown code session: ${sessionId}`);
  }
  return session;
}

let codeSessionStatusWatcher: (() => void) | null = null;
export async function startCodeSessionStatusWatcher(): Promise<void> {
  if (codeSessionStatusWatcher) {
    return;
  }
  const tracker = container.resolve<CodeSessionStatusTracker>('codeSessionStatusTracker');
  await tracker.start();
  codeSessionStatusWatcher = tracker.onTransition((sessionId, status) => {
    broadcastToWindows('codeSession:status', { sessionId, status });
  });
}

// Home thread registry (the Deck): live status from the turn spine → a
// debounced ping; the renderer refetches home:threads on it.
let homeThreadsWatcher: (() => void) | null = null;
export function startHomeThreadsWatcher(): void {
  if (homeThreadsWatcher) {
    return;
  }
  const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
  tracker.start();
  homeThreadsWatcher = tracker.onChange(() => {
    broadcastToWindows('home:threadsChanged', {});
  });
}

// New runtime: session bus → renderer windows (session-design.md §10).
function emitSessionEvent(event: SessionBusEvent): void {
  broadcastToWindows('sessions:events', event);
}

// Mobile channels: status changes (QR pairing, connect/disconnect) → renderer.
let channelsWatcher: (() => void) | null = null;
export function startChannelsWatcher(): void {
  if (channelsWatcher) return;
  channelsWatcher = subscribeChannelsStatus((status) => {
    broadcastToWindows('channels:status', status);
  });
}

let sessionsWatcher: (() => void) | null = null;
export function startSessionsWatcher(): void {
  if (sessionsWatcher) {
    return;
  }
  const sessionBus = container.resolve<EmitterSessionBus>('sessionBus');
  sessionsWatcher = sessionBus.subscribe((event) => emitSessionEvent(event));
}

// Turn event spine → renderer windows: durable events of every turn the
// runtime executes (session chat, headless background/knowledge runners,
// spawned sub-agents), tagged with sessionId and the event's file offset so
// consumers can join a live turn against a sessions:getTurn snapshot without
// gaps or duplicates. Durable events are broadcast to every window;
// text/reasoning deltas are high-volume and ephemeral, so they are sent only
// to windows that subscribed to that turn via turns:subscribe.
const turnDeltaSubs = new Map<Electron.WebContents, Set<string>>();

export function subscribeTurnDeltas(sender: Electron.WebContents, turnId: string): void {
  let turnIds = turnDeltaSubs.get(sender);
  if (!turnIds) {
    turnIds = new Set();
    turnDeltaSubs.set(sender, turnIds);
    sender.once('destroyed', () => turnDeltaSubs.delete(sender));
  }
  turnIds.add(turnId);
}

export function unsubscribeTurnDeltas(sender: Electron.WebContents, turnId: string): void {
  const turnIds = turnDeltaSubs.get(sender);
  if (!turnIds) {
    return;
  }
  turnIds.delete(turnId);
  if (turnIds.size === 0) {
    turnDeltaSubs.delete(sender);
  }
}

let turnEventsWatcher: (() => void) | null = null;
export function startTurnEventsWatcher(): void {
  if (turnEventsWatcher) {
    return;
  }
  const hub = container.resolve<ITurnEventBus>('turnEventBus');
  turnEventsWatcher = hub.subscribeAll((event) => {
    if (isDurableTurnEvent(event.event)) {
      broadcastToWindows('turns:events', event);
      return;
    }
    for (const [sender, turnIds] of turnDeltaSubs) {
      if (turnIds.has(event.turnId) && !sender.isDestroyed()) {
        sender.send('turns:events', event);
      }
    }
  });
}

// Ephemeral code-run stream: CodeRunFeed → all renderer windows. A direct
// tool→renderer side-channel that bypasses the turn runtime; the durable
// record is the settle-time code-run-events-batch tool progress.
let codeRunFeedWatcher: (() => void) | null = null;
export function startCodeRunFeedWatcher(): void {
  if (codeRunFeedWatcher) {
    return;
  }
  const feed = container.resolve<CodeRunFeed>('codeRunFeed');
  codeRunFeedWatcher = feed.subscribe((event) => {
    broadcastToWindows('codeRun:events', event);
  });
}

// The renderer window is created before the session-index startup scan
// finishes, so an early sessions:list could observe a partially built index
// (the scan runs oldest-first — exactly the newest chats would be missing).
// sessions:list awaits this deferred; main.ts resolves it when the scan
// settles (success or failure, so the list never hangs).
let resolveSessionsIndexReady: () => void;
// Exported for the rowboat-server host, whose sessions:list handler shares
// this gate (main and the hosted transport run on the same core instance).
export const sessionsIndexReady = new Promise<void>((resolve) => {
  resolveSessionsIndexReady = resolve;
});
export function markSessionsIndexReady(): void {
  resolveSessionsIndexReady();
}

// Daily storage-retention sweep (auto-delete old chats & task transcripts).
// Started from main.ts once the session index is ready; the initial run is
// delayed so it never competes with startup. The renderer initializes the
// legacy retention gate without a popup (2026-09-22, onboarding simplification).

let servicesWatcher: (() => void) | null = null;
export async function startServicesWatcher(): Promise<void> {
  if (servicesWatcher) {
    return;
  }
  servicesWatcher = await serviceBus.subscribe(async (event) => {
    emitServiceEvent(event);
  });
}

let liveNoteAgentWatcher: (() => void) | null = null;
export function startLiveNoteAgentWatcher(): void {
  if (liveNoteAgentWatcher) return;
  liveNoteAgentWatcher = liveNoteBus.subscribe((event) => {
    broadcastToWindows('live-note-agent:events', event);
  });
}

let backgroundTaskAgentWatcher: (() => void) | null = null;
export function startBackgroundTaskAgentWatcher(): void {
  if (backgroundTaskAgentWatcher) return;
  backgroundTaskAgentWatcher = backgroundTaskBus.subscribe((event) => {
    broadcastToWindows('bg-task-agent:events', event);
  });
}

let todoWatcher: (() => void) | null = null;
export function startTodoWatcher(): void {
  if (todoWatcher) return;
  todoWatcher = todoBus.subscribe((event) => {
    broadcastToWindows('todo:events', event);
  });
}

export function stopServicesWatcher(): void {
  if (servicesWatcher) {
    servicesWatcher();
    servicesWatcher = null;
  }
}

// ============================================================================
// Handler Implementations
// ============================================================================

// app:consumeUpdateInfo returns `updatedFrom` at most once per app run, so a
// renderer reload doesn't re-show the "updated to vX" card.
let updateNoticeConsumed = false;

/**
 * Register all IPC handlers
 * Add new handlers here as you add channels to IPCChannels
 */
// The workspace's disk for today's note (B5): a missing note reads as null.
const dailyNoteIO: DailyNoteIO = {
  async read(p) {
    try {
      return (await workspace.readFile(p, 'utf8')).data;
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return null;
      throw err;
    }
  },
  async write(p, data) {
    await workspace.writeFile(p, data, { encoding: 'utf8' });
  },
};

export function setupIpcHandlers() {
  // Forward knowledge commit events to renderer for panel refresh
  versionHistory.onCommit(() => emitKnowledgeCommitEvent());

  // Relay backend-confirmed credit grants (first-time-action rewards) to all
  // windows so the UI can update balances and celebrate.
  subscribeCreditActivations((event) => broadcastToWindows('credits:didActivate', event));

  // Pre-warm the email contact indices so the first compose-box keystroke is instant.
  // - warmContactIndex(): synchronous local-snapshot fallback (instant, narrow coverage).
  // - warmSentContacts(): kicks off a background sync of the active provider's
  //   sent mail for full historical coverage of people you've actually emailed.
  warmContactIndex();
  void warmSentContacts();

  registerIpcHandlers({
    'app:getVersions': async () => {
      // args is null for this channel (no request payload)
      return getVersions();
    },
    'app:consumePendingDeepLink': async () => {
      return { url: consumePendingDeepLink() };
    },
    'app:consumeUpdateInfo': async () => {
      const version = app.getVersion();
      if (updateNoticeConsumed) return { version, updatedFrom: null };
      updateNoticeConsumed = true;
      const changedFrom = recordAppVersion(version);
      // Downgrades still restamp (so the next upgrade reports correctly) but
      // don't toast "Updated to vX" or count as a client update.
      const updatedFrom = changedFrom && isVersionUpgrade(changedFrom, version) ? changedFrom : null;
      // 'app_updated' is taken by the in-app apps feature; this is the client itself.
      if (updatedFrom) capture('client_updated', { from: updatedFrom, to: version });
      return { version, updatedFrom };
    },
    'app:setSpacesDockBadge': async (_event, args) => {
      setSpacesDockBadge(args);
      return {};
    },
    'updater:getStatus': async () => {
      return getUpdaterStatus();
    },
    'updater:check': async () => {
      return checkForUpdates();
    },
    'updater:quitAndInstall': async () => {
      quitAndInstallUpdate();
      return {};
    },
    'app:consumePendingTrayCommand': async () => {
      return { toggleMeetingNotes: consumePendingToggleMeetingNotes() };
    },
    'app:getLoginItemSettings': async () => {
      // Dev builds never register a login item (it would point at the dev
      // Electron binary), so report off.
      if (!app.isPackaged) return { openAtLogin: false };
      return { openAtLogin: isLoginItemEnabled() };
    },
    'app:setLoginItemSettings': async (_event, args) => {
      if (app.isPackaged) {
        setLoginItemEnabled(args.openAtLogin);
        // The user has expressed an explicit choice — never re-apply the
        // first-run default over it.
        saveAppSettings({ loginItemRegistered: true });
      }
      return { success: true as const };
    },
    // Anonymous product telemetry opt-out (2026-10-13, #415).
    'app:getTelemetrySettings': async () => {
      return { optOut: isTelemetryOptedOut() };
    },
    'app:setTelemetrySettings': async (_event, args) => {
      setTelemetryOptedOut(args.optOut);
      return { success: true as const };
    },
    'app:getSidebarSections': async () => {
      return loadSidebarSections();
    },
    'app:setSidebarSection': async (_event, args) => {
      const sections = setSidebarSection(args.section, args.enabled);
      // Turning Email on starts indexing now, not at the next 30s tick. (In
      // child-server mode the sync loop lives in the child and picks the
      // setting up on its next tick.)
      if (args.section === 'email' && args.enabled) void triggerEmailSync().catch(() => {});
      return sections;
    },
    'meeting:setRecordingState': async (_event, args) => {
      setTrayRecordingState(args.recording);
      setMenuRecordingState(args.recording);
      meetingRecordingActive = args.recording;
      updateSelfCaptureState();
      // Recording started through another path — a lingering "Take Notes?"
      // popup is stale now.
      if (args.recording) closeMeetingPopup();
      return { success: true as const };
    },
    'voice:setCallActive': async (_event, args) => {
      voiceCallActive = args.active;
      updateSelfCaptureState();
      // The global PTT key hook runs only while a call needs it.
      void setPttActive('call', args.active);
      return { success: true as const };
    },
    'ptt:getStatus': async () => {
      return getPttStatus();
    },
    'ptt:retryHook': async () => {
      return retryPttHook();
    },
    'ptt:openInputMonitoringSettings': async () => {
      return openInputMonitoringSettings();
    },
    'app:relaunch': async () => {
      app.relaunch();
      app.exit(0);
      return {};
    },
    'app:openPrivacySettings': async (_event, args) => {
      if (process.platform === 'win32') {
        // Windows Settings deep links (ms-settings). Sections without a
        // Windows equivalent (screen recording and input monitoring are
        // macOS TCC concepts) report failure, as before.
        const winUris: Partial<Record<typeof args.section, string>> = {
          microphone: 'ms-settings:privacy-microphone',
          camera: 'ms-settings:privacy-webcam',
          notifications: 'ms-settings:notifications',
        };
        const uri = winUris[args.section];
        if (!uri) return { success: false };
        try {
          await shell.openExternal(uri);
          return { success: true };
        } catch {
          return { success: false };
        }
      }
      if (process.platform !== 'darwin') return { success: false };
      // Notification settings live outside the Privacy & Security pane.
      const url = args.section === 'notifications'
        ? 'x-apple.systempreferences:com.apple.Notifications-Settings.extension'
        : `x-apple.systempreferences:com.apple.preference.security?${({
            microphone: 'Privacy_Microphone',
            camera: 'Privacy_Camera',
            'screen-recording': 'Privacy_ScreenCapture',
            'input-monitoring': 'Privacy_ListenEvent',
          } as const)[args.section]}`;
      try {
        await shell.openExternal(url);
        return { success: true };
      } catch {
        return { success: false };
      }
    },
    'permissions:getStatus': async () => {
      const platform = process.platform === 'darwin' ? 'darwin' as const
        : process.platform === 'win32' ? 'win32' as const : 'linux' as const;
      type PermState = ipc.IPCChannels['permissions:getStatus']['res']['microphone'];
      // getMediaAccessStatus exists on darwin and win32 only.
      const media = (kind: 'microphone' | 'camera' | 'screen'): PermState => {
        try {
          return systemPreferences.getMediaAccessStatus(kind) as PermState;
        } catch {
          return 'unknown';
        }
      };
      if (platform === 'linux') {
        // No OS permission gates for any of these under X11; notifications
        // vary by desktop and can't be read.
        return {
          platform,
          microphone: 'not-required', camera: 'not-required', screenRecording: 'not-required',
          inputMonitoring: 'not-required',
          notifications: 'unknown',
        };
      }
      if (platform === 'win32') {
        // Desktop apps are gated by the global "let desktop apps access…"
        // toggles (surfaced through getMediaAccessStatus); everything else
        // needs no permission on Windows.
        return {
          platform,
          microphone: media('microphone'), camera: media('camera'),
          screenRecording: 'not-required',
          inputMonitoring: 'not-required',
          notifications: 'unknown',
        };
      }
      // macOS. Input monitoring has no read API — infer from the key hook:
      // events seen = definitely granted; anything else is honestly unknown
      // (the hook only runs during calls, so absence of events proves
      // nothing). Notifications can't be read at all.
      const ptt = getPttStatus();
      return {
        platform,
        microphone: media('microphone'),
        camera: media('camera'),
        screenRecording: media('screen'),
        inputMonitoring: ptt.eventsSeen ? 'granted' : 'unknown',
        notifications: 'unknown',
      };
    },
    'permissions:request': async (_event, args) => {
      const darwin = process.platform === 'darwin';
      switch (args.permission) {
        case 'microphone':
        case 'camera': {
          if (!darwin) return { state: 'unknown' };
          try {
            const granted = await systemPreferences.askForMediaAccess(args.permission);
            return { state: granted ? 'granted' : 'denied' };
          } catch {
            return { state: 'unknown' };
          }
        }
        case 'input-monitoring': {
          if (!darwin) return { state: 'not-required' };
          // Recreates the uiohook tap: fires the consent prompt if macOS
          // never asked, and revives a tap created before a grant. The
          // status stays unknown until real key events arrive (next call).
          retryPttHook();
          return { state: 'unknown' };
        }
      }
    },
    // --- Theme relay ---
    // The app window owns the setting (localStorage); utility windows have no
    // ThemeProvider and get told. Relayed through main because renderers have
    // no channel to each other. Fire-and-forget: a window that has not loaded
    // yet needs no catch-up push — it reads the same localStorage on mount.
    'theme:set': async (event, args) => {
      const sender = BrowserWindow.fromWebContents(event.sender);
      for (const win of BrowserWindow.getAllWindows()) {
        if (win.isDestroyed() || win === sender) continue;
        win.webContents.send('theme:changed', args);
      }
      return {};
    },
    // --- Hover companion relays ---
    'quickAsk:getShortcut': async () => {
      return getQuickAskShortcutState();
    },
    'quickAsk:setShortcut': async (_event, args) => {
      return setQuickAskShortcut(args.accelerator);
    },
    'quickAsk:setShortcutCaptureActive': async (_event, args) => {
      setShortcutCaptureActive(args.active);
      return {};
    },
    'quickAsk:submit': async (_event, args) => {
      findMainAppWindow()?.webContents.send('quick-ask:submit', args);
      return {};
    },
    'quickAsk:getMode': async () => {
      return {
        seq: getModeSeq(),
        mode: getCompanionMode(),
        collapsed: isPinnedCollapsed(),
        surface: getExpandedSurface(),
      };
    },
    'quickAsk:modeApplied': async (_event, args) => {
      onModeApplied(args.seq);
      return {};
    },
    'quickAsk:appReady': async () => {
      onAppReady();
      return {};
    },
    'quickAsk:tuck': async () => {
      // The card's tuck handle: the SAME relay as the chord (the next pin
      // gets focus; the app window decides HOW to get there — start a voice
      // call, or minimize a live call to the floating surface; a missing or
      // loading app window is waited for; nothing answering falls back).
      relaySummon();
      return {};
    },
    'quickAsk:tuckAck': async () => {
      ackSummon();
      return {};
    },
    'quickAsk:setPinnedCollapsed': async (_event, args) => {
      setPinnedCollapsed(args.collapsed);
      return {};
    },
    'quickAsk:setInteractive': async (_event, args) => {
      setCompanionInteractive(args.interactive);
      return {};
    },
    'quickAsk:chatContext': async (_event, args) => {
      pushChatContext(args);
      return {};
    },
    'quickAsk:selectChat': async (_event, args) => {
      findMainAppWindow()?.webContents.send('quick-ask:select-chat', args);
      return {};
    },
    'quickAsk:newChat': async () => {
      findMainAppWindow()?.webContents.send('quick-ask:new-chat', null);
      return {};
    },
    'quickAsk:openChat': async () => {
      const main = findMainAppWindow();
      if (main) {
        if (main.isMinimized()) main.restore();
        main.show();
        main.focus();
        app.focus({ steal: true });
        main.webContents.send('quick-ask:open-chat', null);
      }
      return {};
    },
    'meeting:notifyNotesReady': async (_event, args) => {
      // Granola-style re-entry point: the note refreshed in place, but the
      // user has usually switched back to the meeting app — the notification
      // brings them back. Suppressed while the app is focused.
      void notifyIfEnabled('meeting_notes_ready', {
        title: 'Meeting notes ready',
        message: `Your notes for "${args.title}" are ready.`,
        link: `rowboat://open?type=file&path=${encodeURIComponent(args.notePath)}`,
        actionLabel: 'Open notes',
        onlyWhenBackground: true,
      });
      return { success: true as const };
    },
    'meetingDetect:getPayload': async () => {
      return { payload: getMeetingPopupPayload() };
    },
    'meetingDetect:action': async (_event, args) => {
      // Captured here because the popup window runs without PostHog.
      capture('meeting_popup_action', { action: args.action });
      handleMeetingPopupAction(args.action);
      return {};
    },
    // The huddle window (2026-11-25, huddle-window.ts).
    'huddle:open': async (_event, args) => {
      openHuddleWindow(args);
      return {};
    },
    'huddle:getPayload': async () => ({ payload: getHuddlePayload() }),
    'huddle:setLayout': async (_event, args) => {
      setHuddleLayout(args.layout);
      return {};
    },
    'huddle:setExpanded': async (_event, args) => {
      setHuddleExpanded(args.expanded);
      return {};
    },
    'huddle:clip': async (_event, args) => voice.synthesizeCachedClip(args.text),
    // Huddles on GPT-Live (2026-12-02, exp/huddles-gpt-live): the key is read and used here only.
    'huddle:liveAvailable': async () => liveAvailability(),
    'huddle:liveVoices': async (_event, args) => liveVoices(args.agents),
    'huddle:livePrepare': async () => {
      await prepareLiveSession().catch(() => {});
      return {};
    },
    'huddle:liveSession': async (_event, args) => startLiveSession(args),
    'huddle:liveEnd': async (_event, args) => {
      endLiveSession(args.sessionId);
      return {};
    },
    'huddle:openThread': async (_event, args) => {
      openHuddleThread(args);
      return {};
    },
    'analytics:bootstrap': async () => {
      return {
        installationId: getInstallationId(),
        apiUrl: API_URL,
        appVersion: app.getVersion(),
        telemetryOptOut: isTelemetryOptedOut(),
      };
    },
    'workspace:getRoot': async () => {
      return workspace.getRoot();
    },
    'workspace:exists': async (_, args) => {
      return workspace.exists(args.path);
    },
    'workspace:stat': async (_event, args) => {
      return workspace.stat(args.path);
    },
    'workspace:readdir': async (_event, args) => {
      return workspace.readdir(args.path, args.opts);
    },
    'workspace:readFile': async (_event, args) => {
      return workspace.readFile(args.path, args.encoding);
    },
    'workspace:writeFile': async (_event, args) => {
      return workspace.writeFile(args.path, args.data, args.opts);
    },
    'workspace:mkdir': async (_event, args) => {
      return workspace.mkdir(args.path, args.recursive);
    },
    'workspace:rename': async (_event, args) => {
      return workspace.rename(args.from, args.to, args.overwrite);
    },
    'workspace:copy': async (_event, args) => {
      return workspace.copy(args.from, args.to, args.overwrite);
    },
    'workspace:remove': async (_event, args) => {
      return workspace.remove(args.path, args.opts);
    },
    'workspace:pickImage': async (event) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = {
        properties: ['openFile' as const],
        filters: [
          { name: 'Images', extensions: ['png', 'jpg', 'jpeg', 'gif', 'bmp', 'webp', 'tiff'] },
        ],
      };
      const result = win
        ? await dialog.showOpenDialog(win, options)
        : await dialog.showOpenDialog(options);
      const filePath = result.filePaths[0];
      if (result.canceled || !filePath) {
        return { picked: false };
      }
      try {
        const bytes = await fs.readFile(filePath);
        const ext = path.extname(filePath).slice(1).toLowerCase();
        if (!ext) {
          return { picked: false, error: 'That file has no extension' };
        }
        return {
          picked: true,
          name: path.basename(filePath),
          ext,
          dataBase64: bytes.toString('base64'),
        };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to read the image';
        return { picked: false, error: message };
      }
    },
    'workspace:exportCopy': async (event, args) => {
      // Same path scoping as every other workspace handler: the source must
      // resolve inside the workspace boundary, and this throws if it does not.
      const sourcePath = workspace.resolveWorkspacePath(args.path);
      const win = BrowserWindow.fromWebContents(event.sender);
      const options = { defaultPath: args.name ? path.basename(args.name) : path.basename(sourcePath) };
      // Electron rejects an explicit null window, so use the modeless overload
      // when the sender has none rather than passing one through.
      const result = win
        ? await dialog.showSaveDialog(win, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) {
        return { saved: false };
      }
      try {
        // The dialog already confirmed any overwrite with the user.
        await fs.copyFile(sourcePath, result.filePath);
        return { saved: true, dest: result.filePath };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to export a copy';
        return { saved: false, error: message };
      }
    },
    'workspace:exportCopies': async (event, args) => {
      // Resolve every source first, so one outside the workspace fails the
      // whole request before a folder is even asked for.
      const sources = args.files.map((f) => ({ src: workspace.resolveWorkspacePath(f.path), name: path.basename(f.name) }));
      const win = BrowserWindow.fromWebContents(event.sender);
      const options: Electron.OpenDialogOptions = {
        title: args.title ?? 'Save to folder',
        defaultPath: app.getPath('downloads'),
        buttonLabel: 'Save here',
        properties: ['openDirectory', 'createDirectory'],
      };
      const result = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options);
      const dir = result.filePaths[0];
      if (result.canceled || !dir) return { saved: 0, errors: [] };
      let saved = 0;
      const errors: string[] = [];
      const taken = new Set<string>();
      for (const { src, name } of sources) {
        // A folder picker confirms no overwrite, so a taken name gets " (n)".
        const ext = path.extname(name);
        const stem = name.slice(0, name.length - ext.length) || name;
        let candidate = name;
        for (let n = 2; taken.has(candidate) || await fs.access(path.join(dir, candidate)).then(() => true, () => false); n++) {
          candidate = `${stem} (${n})${ext}`;
        }
        taken.add(candidate);
        try {
          await fs.copyFile(src, path.join(dir, candidate));
          saved++;
        } catch (err) {
          errors.push(`${name}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      return { saved, dest: dir, errors };
    },
    'deck:generateOutline': async (_event, args) => {
      try {
        const outline = await generateDeckOutline(args);
        return { outline };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to generate the deck outline';
        return { error: message };
      }
    },
    'deck:generateSlide': async (_event, args) => {
      try {
        const slide = await generateSlide(args);
        return { slide };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to generate the slide';
        return { error: message };
      }
    },
    'deck:editSlide': async (_event, args) => {
      try {
        const slide = await editSlide(args);
        return { slide };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to edit the slide';
        return { error: message };
      }
    },
    'gmail:getImportant': async (_event, args) => {
      return listImportantThreads({ cursor: args.cursor, limit: args.limit });
    },
    'gmail:getEverythingElse': async (_event, args) => {
      return listEverythingElseThreads({ cursor: args.cursor, limit: args.limit, category: args.category });
    },
    'gmail:triggerSync': async () => {
      await triggerEmailSync();
      return {};
    },
    'gmail:sendReply': async (_event, args) => {
      const result = await sendThreadReply(args);
      if (!result.error) {
        void maybeActivateCredit('first_email_sent');
      }
      return result;
    },
    'gmail:saveDraft': async (_event, args) => {
      return saveThreadDraft(args);
    },
    'gmail:deleteDraft': async (_event, args) => {
      return deleteThreadDraft(args.draftId);
    },
    'gmail:getDrafts': async () => {
      return listDraftThreads();
    },
    'gmail:search': async (_event, args) => {
      return searchThreads(args.query, { limit: args.limit });
    },
    'gmail:getConnectionStatus': async () => {
      return getEmailConnectionStatus();
    },
    'gmail:getAccountEmail': async () => {
      return { email: await getAccountEmail() };
    },
    'gmail:getAccountName': async () => {
      return { name: await getAccountName() };
    },
    'gmail:setImportance': async (_event, args) => {
      const result = setThreadImportance(args.threadId, args.importance);
      return { ok: result.success, previous: result.previous, error: result.error };
    },
    'gmail:setCategory': async (_event, args) => {
      const result = setThreadCategory(args.threadId, args.category);
      return { ok: result.success, error: result.error };
    },
    'gmail:archiveCategory': async (_event, args) => {
      return archiveCategoryThreads(args.category);
    },
    'gmail:getEmailInstructions': async () => {
      return { instructions: loadEmailInstructions() };
    },
    'gmail:setEmailInstructions': async (_event, args) => {
      const saved = saveEmailInstructions(args.instructions);
      if (!saved.ok) return saved;
      // Extract any custom labels the instructions define so they become
      // valid classifier outputs immediately. Extraction failure shouldn't
      // fail the save — the instructions themselves are already persisted
      // and still steer classification as free text.
      try {
        await syncCustomLabelsFromInstructions(args.instructions);
      } catch (err) {
        console.warn('[EmailLabels] custom label extraction failed:', err);
      }
      return saved;
    },
    'gmail:getEmailLabels': async () => {
      return { labels: getEmailLabels().map(({ id, name, kind }) => ({ id, name, kind })) };
    },
    'gmail:archiveThread': async (_event, args) => {
      return archiveThread(args.threadId);
    },
    'gmail:trashThread': async (_event, args) => {
      return trashThread(args.threadId);
    },
    'gmail:snoozeThread': async (_event, args) => {
      return snoozeThread(args.threadId, args.until);
    },
    'gmail:unsnoozeThread': async (_event, args) => {
      return unsnoozeThread(args.threadId);
    },
    'gmail:getSnoozed': async () => {
      return { threads: listSnoozedThreads() };
    },
    'gmail:muteThread': async (_event, args) => {
      return muteThread(args.threadId);
    },
    'email:heldCount': async (event, args) => {
      reportHeld(event.sender, args.count);
      return {};
    },
    'email:pendingFlushed': async (_event, args) => {
      flushAcknowledged(args.requestId);
      return {};
    },
    'gmail:unmuteThread': async (_event, args) => {
      return unmuteThread(args.threadId);
    },
    'gmail:getMutedIds': async () => {
      return { threadIds: listMutedThreadIds() };
    },
    'gmail:getMuted': async () => {
      return { threads: listMutedThreads() };
    },
    'gmail:unsubscribe': async (_event, args) => {
      return unsubscribeFromThread(args.threadId, { send: sendThreadReply });
    },
    'gmail:setReminder': async (_event, args) => {
      return remindOnThread(args.threadId, { remindAt: args.remindAt, trigger: args.trigger, thread: args.thread, sent: args.sent });
    },
    'gmail:clearReminder': async (_event, args) => {
      return clearReminder(args.threadId, { onlyIfDue: args.onlyIfDue });
    },
    'gmail:getReminders': async () => {
      return { threads: listReminderThreads() };
    },
    'gmail:getSnippets': async () => {
      return { snippets: listSnippets() };
    },
    'gmail:saveSnippet': async (_event, args) => {
      return saveSnippet(args);
    },
    'gmail:deleteSnippet': async (_event, args) => {
      return deleteSnippet(args.id);
    },
    'gmail:getVips': async () => {
      return { entries: listVips() };
    },
    'gmail:setVip': async (_event, args) => {
      return setVip(args.entry, args.vip);
    },
    'gmail:getSplits': async () => {
      return { splits: listSplits() };
    },
    'gmail:saveSplit': async (_event, args) => {
      return saveSplit(args);
    },
    'gmail:deleteSplit': async (_event, args) => {
      return deleteSplit(args.id);
    },
    'gmail:setSplits': async (_event, args) => {
      return setSplits(args.splits);
    },
    'gmail:getSplitThreadIds': async (_event, args) => {
      return { threadIds: listSplitThreadIds(args.id) };
    },
    'gmail:outboxSend': async (_event, args) => {
      return sendOrQueueLive(args);
    },
    'gmail:getOutbox': async () => {
      return { items: listOutbox().map(outboxItemInfo) };
    },
    'gmail:outboxRetry': async (_event, args) => {
      const res = retryOutboxItem(args.queueId);
      if (res.ok) void drainOutboxNow({ force: true });
      return res;
    },
    'gmail:outboxCancel': async (_event, args) => {
      return cancelOutboxItem(args.queueId);
    },
    'gmail:outboxEdit': async (_event, args) => {
      const res = editOutboxItem(args.queueId);
      return res.ok ? { ok: true, item: { queueId: res.item.queueId, payload: res.item.payload, draftId: res.item.draftId } } : res;
    },
    'gmail:outboxDrain': async (_event, args) => {
      return drainOutboxNow({ force: args.force });
    },
    'gmail:scheduleSend': async (_event, args) => {
      const result = scheduleSend({ ...args, provider: await getActiveEmailProviderId() });
      return result.ok ? { ok: true, id: result.send.id } : result;
    },
    'gmail:getScheduled': async () => {
      return {
        sends: listScheduledSends().map((s) => ({
          id: s.id, sendAt: s.sendAt, draftId: s.draftId, to: s.payload.to, subject: s.payload.subject, status: s.status, error: s.error,
        })),
      };
    },
    'gmail:cancelScheduled': async (_event, args) => {
      return cancelScheduledSend(args.id);
    },
    'gmail:retryScheduled': async (_event, args) => {
      return retryScheduledSend(args.id);
    },
    'gmail:markThreadRead': async (_event, args) => {
      return markThreadRead(args.threadId, args.read);
    },
    'gmail:downloadAttachment': async (_event, args) => {
      return downloadAttachment(args);
    },
    'gmail:saveMessageHeight': async (_event, args) => {
      saveMessageBodyHeight(args.threadId, args.messageId, args.height);
      return {};
    },
    'gmail:searchContacts': async (_event, args) => {
      const query = args?.query ?? '';
      const limit = args?.limit;
      const excludeEmails = args?.excludeEmails;

      // Primary source: people you've actually sent mail to (Gmail SENT label,
      // cached + refreshed via the Gmail API). Fallback: local-snapshot index
      // — used only when the SENT index hasn't been populated yet (very first
      // launch, before the background sync finishes).
      const sent = await searchSentContacts(query, { limit, excludeEmails }).catch(() => []);
      if (sent.length > 0) {
        return { contacts: sent };
      }
      const fallback = await searchGmailContacts(query, { limit, excludeEmails });
      return { contacts: fallback };
    },
    'mcp:listTools': async (_event, args) => {
      return mcpCore.listTools(args.serverName, args.cursor);
    },
    'mcp:executeTool': async (_event, args) => {
      return { result: await mcpCore.executeTool(args.serverName, args.toolName, args.input) };
    },
    'codeRun:resolvePermission': async (_event, args) => {
      const registry = container.resolve<CodePermissionRegistry>('codePermissionRegistry');
      registry.resolve(args.requestId, args.decision);
      return { success: true };
    },
    // ── New runtime: sessions + turns ─────────────────────────
    // Thin pass-throughs to the sessions service. sendMessage returns the
    // turnId immediately; the turn advances in the background and the
    // renderer reconciles via the sessions:events feed. Input-routing calls
    // settle with that advance's outcome (the renderer fire-and-forgets).
    // Both old Projects callers and coding callers now use the same registry.
    'projects:list': async () => {
      await sessionsIndexReady;
      await container.resolve<CodeSessionService>('codeSessionService').migrateLegacyProjects();
      const projects = await container.resolve<ICodeProjectsRepo>('codeProjectsRepo').list();
      const sessions = await container.resolve<ICodeSessionsRepo>('codeSessionsRepo').list();
      return { projects: projects.map((project) => ({
        id: project.id, name: project.name, path: project.path,
        chats: sessions.filter((session) => session.projectId === project.id)
          .map((session) => ({ id: session.id, title: session.title, modifiedAt: session.lastActivityAt ?? session.createdAt }))
          .sort((a, b) => b.modifiedAt.localeCompare(a.modifiedAt)),
      })) };
    },
    'projects:createChat': async (_event, args) => {
      await sessionsIndexReady;
      const service = container.resolve<CodeSessionService>('codeSessionService');
      await service.migrateLegacyProjects();
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      let project = await repo.get(args.projectId);
      if (!project) {
        // Old saved links can still carry the pre-unification project id.
        const legacy = (await listProjects(container.resolve<ISessions>('sessions'))).find((p) => p.id === args.projectId);
        if (legacy) project = await repo.add(path.join(WorkDir, legacy.path));
      }
      if (!project) throw new Error('Project folder is no longer available');
      const git = await codeGit.repoInfo(project.path);
      const session = await service.create({ projectId: project.id, agent: 'claude', isolation: git.isGitRepo ? 'worktree' : 'in-repo', codeModeEnabled: git.isGitRepo });
      return { sessionId: session.id };
    },
    'sessions:create': async (_event, args) => {
      const sessionId = await container.resolve<ISessions>('sessions').createSession(args);
      return { sessionId };
    },
    'sessions:list': async () => {
      await sessionsIndexReady;
      return { sessions: container.resolve<ISessions>('sessions').listSessions() };
    },
    'sessions:get': async (_event, args) => {
      return container.resolve<ISessions>('sessions').getSession(args.sessionId);
    },
    'sessions:getTurn': async (_event, args) => {
      return container.resolve<ISessions>('sessions').getTurn(args.turnId);
    },
    'sessions:sendMessage': async (_event, args) => {
      return container.resolve<ISessions>('sessions').sendMessage(args.sessionId, args.input, args.config);
    },
    'sessions:sendOrQueueMessage': async (_event, args) => {
      return container.resolve<ISessions>('sessions').sendOrQueueMessage(args.sessionId, args.input, args.config);
    },
    'sessions:listQueued': async (_event, args) => {
      return { queue: container.resolve<ISessions>('sessions').listQueued(args.sessionId) };
    },
    'sessions:editQueued': async (_event, args) => {
      container.resolve<ISessions>('sessions').editQueued(args.sessionId, args.queueId, args.message);
      return { success: true };
    },
    'sessions:removeQueued': async (_event, args) => {
      const removed = container.resolve<ISessions>('sessions').removeQueued(args.sessionId, args.queueId);
      return { removed: removed ?? null };
    },
    'sessions:respondToPermission': async (_event, args) => {
      await container.resolve<ISessions>('sessions').respondToPermission(args.turnId, args.toolCallId, args.decision, args.metadata);
      return { success: true };
    },
    'sessions:respondToAskHuman': async (_event, args) => {
      await container.resolve<ISessions>('sessions').respondToAskHuman(args.turnId, args.toolCallId, args.answer);
      return { success: true };
    },
    'sessions:stopTurn': async (_event, args) => {
      const { dequeued } = await container.resolve<ISessions>('sessions').stopTurn(args.turnId, args.reason);
      return { success: true, dequeued };
    },
    'sessions:resumeTurn': async (_event, args) => {
      await container.resolve<ISessions>('sessions').resumeTurn(args.sessionId);
      return { success: true };
    },
    'sessions:setTitle': async (_event, args) => {
      await container.resolve<ISessions>('sessions').setTitle(args.sessionId, args.title);
      return { success: true };
    },
    'sessions:delete': async (_event, args) => {
      // An ADOPTED chat is a code session under a plain-chat door: deleting
      // it through the runtime alone would orphan its code meta, stored ACP
      // conversation, workdir sidecar — and leave a ghost row in the Code
      // rail. Route through CodeSessionService.delete, which cleans all of
      // that up (the runtime layer stays ignorant of code-mode). The
      // worktree checkout is deliberately KEPT on disk — an unmerged
      // worktree may hold the only copy of the work; explicit removal
      // stays a Code-rail decision.
      const codeMeta = await container.resolve<ICodeSessionsRepo>('codeSessionsRepo').get(args.sessionId).catch(() => null);
      if (codeMeta) {
        await container.resolve<CodeSessionService>('codeSessionService').delete(args.sessionId, { removeWorktree: false });
      } else {
        await container.resolve<ISessions>('sessions').deleteSession(args.sessionId);
      }
      return { success: true };
    },
    'turns:subscribe': async (event, args) => {
      subscribeTurnDeltas(event.sender, args.turnId);
      // Child-server mode: deltas arrive over the WS feed, so mirror the
      // window's interest onto the wire subscription.
      if (childServerMode()) bridgeDeltaSubscribe(args.turnId);
      return { success: true };
    },
    'turns:unsubscribe': async (event, args) => {
      unsubscribeTurnDeltas(event.sender, args.turnId);
      if (childServerMode()) bridgeDeltaUnsubscribe(args.turnId);
      return { success: true };
    },
    'sessions:downloadLog': async (event, args) => {
      // Concatenate the session's turn logs into one JSONL for debugging.
      const sessions = container.resolve<ISessions>('sessions');
      const state = await sessions.getSession(args.sessionId);
      const win = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showSaveDialog(win!, {
        defaultPath: `${args.sessionId}.jsonl.log`,
        filters: [
          { name: 'Chat Log', extensions: ['log'] },
          { name: 'JSONL', extensions: ['jsonl'] },
          { name: 'All Files', extensions: ['*'] },
        ],
      });
      if (result.canceled || !result.filePath) {
        return { success: false };
      }
      try {
        const lines: string[] = [];
        for (const ref of state.turns) {
          const turn = await sessions.getTurn(ref.turnId);
          for (const turnEvent of turn.events) {
            lines.push(JSON.stringify(turnEvent));
          }
        }
        await fs.writeFile(result.filePath, lines.join('\n') + '\n');
        return { success: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to download chat log';
        return { success: false, error: message };
      }
    },
    'models:list': async (_event, args) => {
      return await getModelCatalog({ refreshProvider: args?.refreshProvider });
    },
    'models:listImageModels': async () => {
      return await getImageModelCatalog();
    },
    'models:test': async (_event, args) => {
      return await testModelConnection(args.provider, args.model);
    },
    'models:listForProvider': async (_event, args) => {
      try {
        const models = await listModelsForProvider(args.provider);
        return { success: true, models };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to list models';
        return { success: false, error: message };
      }
    },
    'llm:getDefaultModel': async () => {
      return await getDefaultModelAndProvider();
    },
    'llm:generate': async (_event, args) => {
      console.log(`[llm:generate] requested provider=${args.provider ?? '(default)'} model=${args.model ?? '(default)'}`);
      const result = await generateOneShot(args);
      console.log(`[llm:generate] -> provider=${result.provider ?? '?'} model=${result.model ?? '?'} chars=${result.text?.length ?? 0}${result.error ? ` error=${result.error}` : ''}`);
      return result;
    },
    'models:getConfig': async () => {
      const repo = container.resolve<IModelConfigRepo>('modelConfigRepo');
      const cfg = await repo.getConfig().catch(() => null);
      const tasks = cfg?.taskModels ?? {};
      return {
        providers: Object.entries(cfg?.providers ?? {}).map(([id, entry]) => ({
          id,
          flavor: entry.flavor,
          ...(entry.baseURL ? { baseURL: entry.baseURL } : {}),
          hasApiKey: Boolean(entry.apiKey),
        })),
        assistantModel: cfg?.assistantModel ?? null,
        taskModels: {
          knowledgeGraph: tasks.knowledgeGraph ?? null,
          meetingNotes: tasks.meetingNotes ?? null,
          liveNoteAgent: tasks.liveNoteAgent ?? null,
          autoPermissionDecision: tasks.autoPermissionDecision ?? null,
          chatTitle: tasks.chatTitle ?? null,
          backgroundTask: tasks.backgroundTask ?? null,
          subagent: tasks.subagent ?? null,
        },
        imageModel: cfg?.imageModel ?? null,
        deferBackgroundTasks: cfg?.deferBackgroundTasks === true,
      };
    },
    'models:setProvider': async (_event, args) => {
      const repo = container.resolve<IModelConfigRepo>('modelConfigRepo');
      await repo.setProvider(args.id, args.provider);
      return { success: true };
    },
    'models:removeProvider': async (_event, args) => {
      const repo = container.resolve<IModelConfigRepo>('modelConfigRepo');
      await repo.removeProvider(args.id);
      return { success: true };
    },
    'models:updateConfig': async (_event, args) => {
      const repo = container.resolve<IModelConfigRepo>('modelConfigRepo');
      await repo.updateConfig(args);
      return { success: true };
    },
    'models:checkRecommendationUpdate': async () => {
      return await checkRecommendationUpdate();
    },
    'models:resolveRecommendationUpdate': async (_event, args) => {
      return await resolveRecommendationUpdate(args);
    },
    'models:markRecommendationSeen': async (_event, args) => {
      await markRecommendationSeen(args.flavor);
      return { success: true };
    },
    'oauth:connect': async (_event, args) => {
      const credentials = args.clientId && args.clientSecret
        ? { clientId: args.clientId.trim(), clientSecret: args.clientSecret.trim() }
        : undefined;
      return await connectProvider(args.provider, credentials);
    },
    'oauth:disconnect': async (_event, args) => {
      return await disconnectProvider(args.provider);
    },
    'oauth:list-providers': async () => {
      return listProviders();
    },
    'oauth:getState': async () => {
      const repo = container.resolve<IOAuthRepo>('oauthRepo');
      const config = await repo.getClientFacingConfig();
      return { config };
    },
    'chatgpt:getStatus': async () => {
      return await getChatGPTStatus();
    },
    'chatgpt:signIn': async () => {
      const result = await signInWithChatGPT();
      if (result.signedIn) {
        // Model lists gate on sign-in state (composer picker, models:list) —
        // push the change so they refresh without polling.
        chatgptStatusBus.publish({ signedIn: true });
        captureProviderConnected('codex');
      }
      return result;
    },
    'chatgpt:cancelSignIn': async () => {
      await cancelChatGPTSignIn();
      return { success: true };
    },
    'chatgpt:signOut': async () => {
      try {
        await signOutChatGPT();
        chatgptStatusBus.publish({ signedIn: false });
        captureProviderDisconnected('codex');
        return { success: true };
      } catch (error) {
        console.error('[ChatGPTAuth] Sign-out failed:', error);
        return { success: false };
      }
    },
    'account:getRowboat': async () => {
      const signedIn = await isSignedIn();
      if (!signedIn) {
        return { signedIn: false, accessToken: null };
      }
      try {
        const accessToken = await getAccessToken();
        return { signedIn: true, accessToken };
      } catch {
        return { signedIn: true, accessToken: null };
      }
    },
    // Unauthenticated /v1/config bootstrap, independent of sign-in (signed-out
    // BYOK users need its model recommendations when connecting a provider).
    // getRowboatConfig caches once per app run; best-effort null on failure.
    'rowboat:getConfig': async () => {
      return await getRowboatConfig().catch(() => null);
    },
    'granola:getConfig': async () => {
      const repo = container.resolve<IGranolaConfigRepo>('granolaConfigRepo');
      const config = await repo.getConfig();
      return { enabled: config.enabled };
    },
    'codeMode:getConfig': async () => {
      const repo = container.resolve<ICodeModeConfigRepo>('codeModeConfigRepo');
      const config = await repo.getConfig();
      return { enabled: config.enabled, approvalPolicy: config.approvalPolicy, defaultProjectId: config.defaultProjectId };
    },
    'codeMode:setConfig': async (_event, args) => {
      const repo = container.resolve<ICodeModeConfigRepo>('codeModeConfigRepo');
      await repo.setConfig({ enabled: args.enabled, approvalPolicy: args.approvalPolicy, defaultProjectId: args.defaultProjectId });
      invalidateCopilotInstructionsCache();
      return { success: true };
    },
    'codeMode:checkAgentStatus': async () => {
      return await checkCodeModeAgentStatus();
    },
    'codeMode:provisionEngine': async (_event, args) => {
      // Download + install the agent's engine, streaming progress back to the
      // requesting window so Settings can show a live bar. 'check' is instant — skip it.
      try {
        await ensureEngine(args.agent, {
          onProgress: (p) => {
            if (p.phase === 'check') return;
            _event.sender.send('codeMode:engineProgress', {
              agent: args.agent,
              phase: p.phase,
              receivedBytes: p.receivedBytes,
              totalBytes: p.totalBytes,
            });
          },
        });
        return { success: true };
      } catch (e) {
        return { success: false, error: e instanceof Error ? e.message : String(e) };
      }
    },
    'codeProject:add': async (_event, args) => {
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      const project = await repo.add(path.isAbsolute(args.path) ? args.path : path.join(WorkDir, args.path));
      const git = await codeGit.repoInfo(project.path);
      return { project, git };
    },
    'codeProject:remove': async (_event, args) => {
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      await repo.remove(args.projectId);
      return { success: true };
    },
    'codeProject:list': async () => {
      await sessionsIndexReady;
      await container.resolve<CodeSessionService>('codeSessionService').migrateLegacyProjects();
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      const projects = await repo.list();
      return {
        projects: await Promise.all(projects.map(async (project) => ({
          project,
          git: await codeGit.repoInfo(project.path),
        }))),
      };
    },
    'codeProject:branches': async (_event, args) => {
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      const project = await repo.get(args.projectId);
      if (!project) throw new Error('Project no longer exists.');
      return codeGit.listBranches(project.path);
    },
    'codeProject:switchBranch': async (_event, args) => {
      const repo = container.resolve<ICodeProjectsRepo>('codeProjectsRepo');
      const project = await repo.get(args.projectId);
      if (!project) throw new Error('Project no longer exists.');
      return { git: await codeGit.switchBranch(project.path, args.branch) };
    },
    'codeSession:baseBranchStatus': async (_event, args) => {
      return container.resolve<CodeSessionService>('codeSessionService').baseBranchStatus(args.sessionId);
    },
    'codeSession:changeBaseBranch': async (_event, args) => {
      await container.resolve<CodeSessionService>('codeSessionService').changeBaseBranch(args.sessionId, args.baseBranch);
      return { success: true };
    },
    'codeSession:create': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      const session = await service.create(args);
      capture('code_session_created', { agent: session.agent });
      return { session };
    },
    'codeSession:list': async () => {
      await sessionsIndexReady;
      await container.resolve<CodeSessionService>('codeSessionService').migrateLegacyProjects();
      const repo = container.resolve<ICodeSessionsRepo>('codeSessionsRepo');
      const tracker = container.resolve<CodeSessionStatusTracker>('codeSessionStatusTracker');
      return { sessions: await repo.list(), statuses: tracker.getStatuses() };
    },
    'codeSession:update': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      return { session: await service.update(args.sessionId, args.patch) };
    },
    'codeMode:listModelOptions': async (_event, args) => {
      const manager = container.resolve<CodeModeManager>('codeModeManager');
      return manager.listModelOptions(args.agent);
    },
    'codeSession:setDone': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      return { session: await service.setDone(args.sessionId, args.done) };
    },
    'codeSession:delete': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      disposeTerminal(args.sessionId);
      await service.delete(args.sessionId, {
        removeWorktree: args.removeWorktree,
        deleteBranch: args.deleteBranch,
      });
      return { success: true };
    },
    'codeSession:stop': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      await service.stop(args.sessionId);
      return { success: true };
    },
    'codeSession:gitStatus': async (_event, args) => {
      const session = await requireCodeSession(args.sessionId);
      const info = await codeGit.repoInfo(session.cwd);
      if (!info.isGitRepo) {
        return { isRepo: false, branch: null, hasCommits: false, files: [] };
      }
      let files = await codeGit.status(session.cwd);
      if (session.worktree && !session.worktree.removedAt && session.worktree.baseBranch) {
        const branchFiles = await codeGit.changedSinceBase(session.cwd, session.worktree.baseBranch);
        const byPath = new Map(branchFiles.map((file) => [file.path, file]));
        for (const file of files) {
          if (!byPath.has(file.path)) byPath.set(file.path, file);
        }
        files = [...byPath.values()];
      }
      return { isRepo: true, branch: info.branch, hasCommits: info.hasCommits, files };
    },
    'codeSession:fileDiff': async (_event, args) => {
      const session = await requireCodeSession(args.sessionId);
      return codeGit.fileDiff(session.cwd, args.path, {
        baseRef: session.worktree && !session.worktree.removedAt ? session.worktree.baseBranch : null,
      });
    },
    'codeSession:readdir': async (_event, args) => {
      const session = await requireCodeSession(args.sessionId);
      return { entries: await readProjectDir(session.cwd, args.relPath) };
    },
    'codeSession:readFile': async (_event, args) => {
      const session = await requireCodeSession(args.sessionId);
      return readProjectFile(session.cwd, args.relPath);
    },
    'codeSession:mergeBack': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      return service.mergeBack(args.sessionId);
    },
    'codeSession:cleanupWorktree': async (_event, args) => {
      const service = container.resolve<CodeSessionService>('codeSessionService');
      try {
        await service.cleanupWorktree(args.sessionId, args.deleteBranch);
        return { success: true };
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to clean up worktree';
        return { success: false, error: message };
      }
    },
    'granola:setConfig': async (_event, args) => {
      const repo = container.resolve<IGranolaConfigRepo>('granolaConfigRepo');
      await repo.setConfig({ enabled: args.enabled });

      // Trigger sync immediately when enabled
      if (args.enabled) {
        triggerGranolaSync();
      }

      return { success: true };
    },
    // ── Caffeinate (keep system awake, like macOS `caffeinate`) ──
    'power:getCaffeinate': async () => {
      return { enabled: caffeinateBlockerId !== null && powerSaveBlocker.isStarted(caffeinateBlockerId) };
    },
    'power:setCaffeinate': async (_event, args) => {
      if (args.enabled) {
        if (caffeinateBlockerId === null || !powerSaveBlocker.isStarted(caffeinateBlockerId)) {
          caffeinateBlockerId = powerSaveBlocker.start('prevent-app-suspension');
        }
      } else if (caffeinateBlockerId !== null) {
        if (powerSaveBlocker.isStarted(caffeinateBlockerId)) {
          powerSaveBlocker.stop(caffeinateBlockerId);
        }
        caffeinateBlockerId = null;
      }
      const enabled = caffeinateBlockerId !== null;
      for (const win of BrowserWindow.getAllWindows()) {
        if (!win.isDestroyed() && win.webContents) {
          win.webContents.send('power:caffeinateChanged', { enabled });
        }
      }
      return { enabled };
    },
    // ── Mobile channels (WhatsApp / Telegram bridge) ─────────────
    'channels:getConfig': async () => {
      return container.resolve<IChannelsConfigRepo>('channelsConfigRepo').getConfig();
    },
    'channels:setConfig': async (_event, args) => {
      await container.resolve<IChannelsConfigRepo>('channelsConfigRepo').setConfig(args);
      await applyChannelsConfig(args);
      return { success: true };
    },
    'channels:getStatus': async () => {
      return getChannelsStatus();
    },
    'channels:whatsappLogout': async () => {
      await logoutWhatsApp();
      return { success: true };
    },
    'slack:getConfig': async () => {
      const repo = container.resolve<ISlackConfigRepo>('slackConfigRepo');
      const config = await repo.getConfig();
      return { enabled: config.enabled, workspaces: config.workspaces };
    },
    'slack:setConfig': async (_event, args) => {
      const repo = container.resolve<ISlackConfigRepo>('slackConfigRepo');
      await repo.setConfig({ enabled: args.enabled, workspaces: args.workspaces });
      // Connecting/disconnecting Slack changes the Copilot's routing (native
      // `slack` skill vs. Composio), so rebuild its cached instructions.
      invalidateCopilotInstructionsCache();
      return { success: true };
    },
    'slack:cliStatus': async () => {
      return await getAgentSlackCliStatus();
    },
    'slack:knowledgeStatus': async () => {
      return {
        cli: await getAgentSlackCliStatus(),
        sources: getSlackKnowledgeSyncStatus(),
      };
    },
    'slack:listWorkspaces': async () => {
      const result = await runAgentSlack(['auth', 'whoami'], { timeoutMs: 10000 });
      if (!result.ok) {
        return { workspaces: [], error: result.message, errorKind: result.kind };
      }
      const workspaces = parseWhoamiWorkspaces(result.data);
      return { workspaces };
    },
    'slack:importDesktopAuth': async () => {
      // Pull xoxc token(s) + cookie from the running/installed Slack desktop
      // app into agent-slack's credential store, then read back the workspaces.
      return await importDesktopAndReadWorkspaces();
    },
    'slack:quitAndImportDesktop': async () => {
      // Windows-only convenience: kill Slack (which locks its Cookies DB) then
      // run the normal desktop import in one click.
      await quitSlackIfWindows();
      return await importDesktopAndReadWorkspaces();
    },
    'slack:parseCurlAuth': async (_event, args) => {
      // Cross-OS fallback to desktop import: the user pastes a "Copy as cURL"
      // request from a signed-in Slack web tab; parse-curl reads it from stdin
      // and extracts the xoxc token + xoxd cookie. No leveldb, no OS keychain.
      const curl = (args.curl ?? '').trim();
      if (!curl) {
        return { ok: false, workspaces: [], error: 'Paste the copied cURL command first.', errorKind: 'unknown' as const };
      }
      const imported = await runAgentSlack(['auth', 'parse-curl'], { timeoutMs: 15000, parseJson: false, input: curl });
      if (!imported.ok) {
        return { ok: false, workspaces: [], error: imported.message, errorKind: imported.kind };
      }
      const whoami = await runAgentSlack(['auth', 'whoami'], { timeoutMs: 10000 });
      if (!whoami.ok) {
        return { ok: false, workspaces: [], error: whoami.message, errorKind: whoami.kind };
      }
      const workspaces = parseWhoamiWorkspaces(whoami.data);
      if (workspaces.length === 0) {
        return { ok: false, workspaces: [], error: 'Tokens were saved but no workspace was found. Double-check the copied request.', errorKind: 'not_authed' as const };
      }
      return { ok: true, workspaces };
    },
    'slack:listChannels': async (_event, args) => {
      const result = await runAgentSlack(['channel', 'list', '--all', '--workspace', args.workspaceUrl, '--limit', '200'], { timeoutMs: 15000 });
      if (!result.ok) {
        return { channels: [], error: result.message };
      }
      const rawChannels = extractArrayPayload(result.data) as Array<{
        id?: string;
        name?: string;
        is_private?: boolean;
        isPrivate?: boolean;
        is_member?: boolean;
        isMember?: boolean;
      }>;
      const channels = rawChannels.map((ch) => ({
        id: ch.id || ch.name || '',
        name: ch.name || ch.id || '',
        isPrivate: ch.is_private ?? ch.isPrivate,
        isMember: ch.is_member ?? ch.isMember,
      })).filter((ch) => ch.id && ch.name);
      return { channels };
    },
    'slack:getRecentMessages': async (_event, args) => {
      const repo = container.resolve<ISlackConfigRepo>('slackConfigRepo');
      const config = await repo.getConfig();
      if (!config.enabled || config.workspaces.length === 0) {
        return { enabled: false, messages: [] };
      }

      const limit = Math.min(Math.max(args.limit ?? 5, 1), 20);
      const messages: SlackHomeMessage[] = [];
      const userNameCache = new Map<string, string>();

      try {
        const knowledgeConfig = knowledgeSourcesRepo.getConfig();
        const slackSource = knowledgeConfig.sources.find(source => source.id === 'slack' && source.provider === 'slack' && source.enabled);
        let channels: SlackHomeChannel[] = (slackSource?.scopes ?? [])
          .filter(scope => scope.type === 'channel')
          .map(scope => ({
            id: scope.id,
            name: scope.name ?? scope.id,
            workspaceUrl: scope.workspaceUrl,
            workspaceName: config.workspaces.find(workspace => workspace.url === scope.workspaceUrl)?.name,
          }));

        if (channels.length === 0) {
          for (const workspace of config.workspaces) {
            const channelList = await runAgentSlack(['channel', 'list', '--workspace', workspace.url, '--limit', '12'], { timeoutMs: 15000 });
            if (!channelList.ok) {
              throw new AgentSlackRunError(channelList.kind, channelList.message);
            }
            const rawChannels = extractArrayPayload(channelList.data);
            for (const raw of rawChannels) {
              if (!raw || typeof raw !== 'object') continue;
              const channel = raw as Record<string, unknown>;
              const id = typeof channel.id === 'string' ? channel.id : undefined;
              const name = typeof channel.name === 'string' ? channel.name : id;
              const isMember = channel.is_member ?? channel.isMember;
              if (!id || !name || isMember === false) continue;
              channels.push({ id, name, workspaceUrl: workspace.url, workspaceName: workspace.name });
            }
          }
        }

        channels = channels.slice(0, 8);

        for (const channel of channels) {
          const commandArgs = ['message', 'list', channel.id, '--limit', '5', '--max-body-chars', '500'];
          if (channel.workspaceUrl) {
            commandArgs.push('--workspace', channel.workspaceUrl);
          }
          const messageList = await runAgentSlack(commandArgs, { timeoutMs: 15000, maxBuffer: 1024 * 1024 });
          if (!messageList.ok) {
            console.warn(`[Slack] Failed to load messages for ${channel.name}: ${messageList.message}`);
            continue;
          }
          const rawMessages = extractArrayPayload(messageList.data);
          for (const raw of rawMessages) {
            if (!raw || typeof raw !== 'object') continue;
            const message = raw as Record<string, unknown>;
            const ts = typeof message.ts === 'string' ? message.ts : undefined;
            const text = slackMessageText(message);
            if (!ts || !text) continue;
            const channelId = typeof message.channel_id === 'string'
              ? message.channel_id
              : typeof message.channel === 'string'
                ? message.channel
                : channel.id;
            const resolvedAuthor = await resolveSlackAuthor(slackMessageAuthor(message), channel.workspaceUrl, userNameCache);
            const resolvedText = await resolveSlackMessageText(text, channel.workspaceUrl, userNameCache);
            messages.push({
              id: `${channel.workspaceUrl ?? 'workspace'}:${channelId}:${ts}`,
              workspaceName: channel.workspaceName,
              workspaceUrl: channel.workspaceUrl,
              channelId,
              channelName: channel.name,
              author: resolvedAuthor,
              text: resolvedText,
              ts,
              url: slackMessageUrl(message, channel.workspaceUrl, channelId, ts),
            });
          }
        }

        const rankedIds = await rankSlackHomeMessages(messages, limit);
        const byId = new Map(messages.map(message => [message.id, message]));
        const rankedMessages = rankedIds
          .map(id => byId.get(id))
          .filter((message): message is SlackHomeMessage => Boolean(message));
        return { enabled: true, messages: rankedMessages };
      } catch (err: unknown) {
        const message = err instanceof Error ? err.message : 'Failed to load Slack messages';
        const errorKind = err instanceof AgentSlackRunError ? err.kind : undefined;
        return { enabled: true, messages: [], error: message, errorKind };
      }
    },
    'knowledgeSources:getConfig': async () => {
      return knowledgeSourcesRepo.getConfig();
    },
    'knowledgeSources:upsert': async (_event, args) => {
      const config = knowledgeSourcesRepo.upsertSource(args);
      if (args.provider === 'slack') {
        // The Copilot prompt lists the selected Slack channels, so refresh it
        // whenever the channel selection changes.
        invalidateCopilotInstructionsCache();
        triggerSlackKnowledgeSync();
        void syncSlackKnowledgeSources().catch(error => {
          console.error('[SlackKnowledge] Immediate sync after settings update failed:', error);
        });
      }
      return config;
    },
    'onboarding:getStatus': async () => {
      // Show onboarding if it hasn't been completed yet
      const complete = isOnboardingComplete();
      return { showOnboarding: !complete };
    },
    'onboarding:markComplete': async () => {
      markOnboardingComplete();
      return { success: true };
    },
    // TypeSafe (Jev) and the Spaces composer's Auto toggle (2026-09-22)
    'typesafe:isConfigured': async () => ({ configured: typesafeClient.isConfigured() }),
    'typesafe:setApiKey': async (_event, args) => typesafeClient.saveApiKey(args.apiKey),
    'typesafe:clearApiKey': async () => {
      typesafeClient.clearApiKey();
      return { success: true as const };
    },
    'spaces:autoRoute': async (_event, args) => routeSpaceMessage(args),
    'spaces:findMessage': async (_event, args) => findSpaceMessage(args),
    // Composio integration handlers
    'composio:is-configured': async () => {
      return composioHandler.isConfigured();
    },
    'composio:set-api-key': async (_event, args) => {
      return composioHandler.setApiKey(args.apiKey);
    },
    'composio:initiate-connection': async (_event, args) => {
      return composioHandler.initiateConnection(args.toolkitSlug);
    },
    'composio:get-connection-status': async (_event, args) => {
      return composioHandler.getConnectionStatus(args.toolkitSlug);
    },
    'composio:sync-connection': async (_event, args) => {
      return composioHandler.syncConnection(args.toolkitSlug, args.connectedAccountId);
    },
    'composio:disconnect': async (_event, args) => {
      return composioHandler.disconnect(args.toolkitSlug);
    },
    'composio:list-connected': async () => {
      return composioHandler.listConnected();
    },
    // Composio Tools Library handlers
    'composio:list-toolkits': async () => {
      return composioHandler.listToolkits();
    },
    'composio:execute-tool': async (_event, args) => {
      return composioHandler.executeTool(args.toolkitSlug, args.toolSlug, args.arguments);
    },
    'composio:search-tools': async (_event, args) => {
      return composioHandler.searchToolsInToolkit(args.toolkitSlug, args.query);
    },
    'migration:check-composio-google': async () => {
      return qualifyAndDisconnectComposioGoogle();
    },
    // Rowboat Apps handlers (spec §13)
    'apps:serverStatus': async () => {
      return appsServer.getServerStatus();
    },
    'apps:list': async () => {
      const status = appsServer.getServerStatus();
      const apps = await appsIndexer.listApps();
      // Keep bundled agents materialized (idempotent; disabled by default).
      for (const app of apps) {
        if (app.agentSlugs.length) await appsAgents.syncAppAgents(app);
      }
      // The copilot instructions embed the installed-apps list. This handler
      // is the one place that sees every change to the app set (installs,
      // deletes, copilot-created folders — the renderer polls it), so refresh
      // the instructions cache when the set actually changes.
      const fingerprint = JSON.stringify(apps.map((a) => [a.folder, a.manifest?.name, a.manifest?.description, a.hasDist]));
      if (fingerprint !== lastAppsFingerprint) {
        lastAppsFingerprint = fingerprint;
        invalidateCopilotInstructionsCache();
      }
      // The copilot builds apps by writing the folder directly — apps:create is
      // never on that path — so the first-app reward triggers off observed
      // state instead: a valid non-installed app means the user built one.
      // Cheap on repeat polls (maybeActivateCredit short-circuits once claimed).
      if (apps.some((a) => a.kind === 'local' && a.status === 'ok')) {
        void maybeActivateCredit('first_app_built');
      }
      return {
        serverRunning: status.running,
        ...(status.error ? { serverError: status.error } : {}),
        apps,
      };
    },
    'apps:get': async (_event, args) => {
      const app = await appsIndexer.getApp(args.folder);
      if (!app) throw new Error(`no such app: ${args.folder}`);
      const readme = await appsIndexer.readAppReadme(args.folder);
      return {
        app,
        ...(readme ? { readme } : {}),
        rollbackAvailable: await appsIndexer.rollbackAvailable(args.folder),
      };
    },
    'apps:create': async (_event, args) => {
      const app = await appsIndexer.createApp(args);
      capture('app_created', { folder: app.folder });
      void maybeActivateCredit('first_app_built');
      return { app };
    },
    'apps:delete': async (_event, args) => {
      await appsIndexer.deleteApp(args.folder);
      // Remove app-owned bg-tasks too — orphaned app--<folder>-- tasks firing
      // against a deleted app was a painful prototype failure mode.
      await appsAgents.deleteAppAgents(args.folder);
      capture('app_deleted', { folder: args.folder });
      return { ok: true as const };
    },
    'apps:setTheme': async (_event, args) => {
      appsServer.setAppsTheme(args.theme);
      return { ok: true as const };
    },
    // GitHub auth (device flow) — publishing only
    // Catalog + install/update (spec §12–13)
    'apps:catalogIndex': async (_event, args) => {
      return registryClient.refreshIndex(args.force);
    },
    'apps:catalogSearch': async (_event, args) => {
      return { records: await registryClient.search(args.query) };
    },
    'apps:catalogStars': async (_event, args) => {
      const [stars, starred] = await Promise.all([
        appsStars.repoStars(args.repos),
        appsStars.starredStatus(args.repos),
      ]);
      return { stars, starred };
    },
    'apps:star': async (_event, args) => {
      const result = await appsStars.setStar(args.repo, args.star);
      capture('app_starred', { repo: args.repo, star: args.star });
      return result;
    },
    'apps:catalogDetail': async (_event, args) => {
      const record = await registryClient.resolve(args.name);
      if (!record) throw new Error(`no such app in the catalog: ${args.name}`);
      let manifest;
      try { manifest = await registryClient.latestManifest(record); } catch { /* best effort */ }
      let readme: string | undefined;
      try {
        const res = await fetch(`https://raw.githubusercontent.com/${record.repo}/HEAD/README.md`);
        if (res.ok) readme = await res.text();
      } catch { /* best effort */ }
      const installed = (await appsIndexer.listApps()).find((a) => a.install?.name === args.name);
      return {
        record,
        ...(manifest ? { manifest } : {}),
        ...(readme ? { readme } : {}),
        ...(installed ? { installedFolder: installed.folder } : {}),
      };
    },
    'apps:install': async (_event, args) => {
      const record = await registryClient.resolve(args.name);
      if (!record) throw new Error(`no such app in the catalog: ${args.name}`);
      if (!args.confirmed) {
        const preview = await appsInstaller.previewInstall(record);
        appInstallPreviews.set(args.name, preview);
        return preview;
      }
      // D18: the confirmed phase checks the bundle against what was previewed.
      const preview = appInstallPreviews.get(args.name) ?? await appsInstaller.previewInstall(record);
      const result = await appsInstaller.installFromRegistry(record, preview);
      appInstallPreviews.delete(args.name);
      // Materialize bundled agents NOW, not on the next apps:list poll — the
      // renderer's post-install enable dialog patches these tasks immediately.
      if (result.app) await appsAgents.syncAppAgents(result.app);
      capture('app_installed', { name: args.name });
      return result;
    },
    'apps:installFromUrl': async (_event, args) => {
      if (!args.confirmed) {
        return appsInstaller.previewUrlInstall(args.url);
      }
      const result = await appsInstaller.confirmUrlInstall(args.url);
      if (result.app) await appsAgents.syncAppAgents(result.app);
      capture('app_installed', { name: result.app.manifest?.name ?? result.app.folder });
      return result;
    },
    'apps:uninstall': async (_event, args) => {
      await appsInstaller.uninstallApp(args.folder);
      capture('app_uninstalled', { folder: args.folder });
      return { ok: true as const };
    },
    'apps:checkUpdate': async (_event, args) => {
      return appsInstaller.checkUpdate(args.folder);
    },
    'apps:update': async (_event, args) => {
      const before = (await appsIndexer.getApp(args.folder))?.manifest?.version;
      const app = await appsInstaller.updateApp(args.folder, {
        confirmOverwriteModified: args.confirmOverwriteModified,
        confirmNewCapabilities: args.confirmNewCapabilities,
      });
      capture('app_updated', { from: before, to: app.manifest?.version });
      return { app };
    },
    'apps:rollback': async (_event, args) => {
      const app = await appsInstaller.rollbackApp(args.folder);
      capture('app_rolled_back', { folder: args.folder });
      return { app };
    },
    'apps:publish': async (event, args) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const result = await appsPublisher.publishApp(args.folder, (step, detail) => {
        win?.webContents.send('apps:progress', { folder: args.folder, step, detail });
      });
      capture('app_published', { firstPublish: true });
      return result;
    },
    'apps:publishUpdate': async (_event, args) => {
      const result = await appsPublisher.publishUpdate(args.folder, args.increment);
      capture('app_published', { version: result.version, firstPublish: false });
      return result;
    },
    'apps:registerExisting': async (_event, args) => {
      return appsPublisher.registerExisting(args.name, args.repo);
    },
    'githubAuth:start': async () => {
      const result = await githubAuth.startDeviceFlow();
      // Surface the code and open GitHub's verification page externally (§10).
      void shell.openExternal(result.verificationUri);
      return result;
    },
    'githubAuth:poll': async () => {
      const result = await githubAuth.pollDeviceFlow();
      console.log(`[GitHubAuth] poll result → ${result.status}`);
      return result;
    },
    'githubAuth:status': async () => {
      return githubAuth.getAuthStatus();
    },
    'githubAuth:signOut': async () => {
      await githubAuth.clearAuth();
      return { ok: true as const };
    },
    // Agent schedule handlers
    'agent-schedule:getConfig': async () => {
      const repo = container.resolve<IAgentScheduleRepo>('agentScheduleRepo');
      try {
        return await repo.getConfig();
      } catch {
        // Return empty config if file doesn't exist
        return { agents: {} };
      }
    },
    'agent-schedule:getState': async () => {
      const repo = container.resolve<IAgentScheduleStateRepo>('agentScheduleStateRepo');
      try {
        return await repo.getState();
      } catch {
        // Return empty state if file doesn't exist
        return { agents: {} };
      }
    },
    'agent-schedule:updateAgent': async (_event, args) => {
      const repo = container.resolve<IAgentScheduleRepo>('agentScheduleRepo');
      await repo.upsert(args.agentName, args.entry);
      // Trigger the runner to pick up the change immediately
      triggerAgentScheduleRun();
      return { success: true };
    },
    'agent-schedule:deleteAgent': async (_event, args) => {
      const repo = container.resolve<IAgentScheduleRepo>('agentScheduleRepo');
      const stateRepo = container.resolve<IAgentScheduleStateRepo>('agentScheduleStateRepo');
      await repo.delete(args.agentName);
      await stateRepo.deleteAgentState(args.agentName);
      return { success: true };
    },
    // Shell integration handlers
    'shell:previewFile': async (event, args) => {
      const sender = event.sender;
      const owner = sender.id;
      if (!previewOwners.has(owner)) {
        previewOwners.add(owner);
        sender.once('destroyed', () => { releaseFilePreviews(owner); previewOwners.delete(owner); });
      }
      const preview = await createFilePreview(owner, resolveShellPath(args.path));
      if (sender.isDestroyed()) releaseFilePreview(owner, preview.url);
      return preview;
    },
    'shell:releaseFilePreview': async (event, args) => {
      releaseFilePreview(event.sender.id, args.url);
      return { success: true };
    },
    'shell:openPath': async (_event, args) => {
      const filePath = resolveShellPath(args.path);
      const error = await shell.openPath(filePath);
      return { error: error || undefined };
    },
    'shell:showItemInFolder': async (_event, args) => {
      const filePath = resolveShellPath(args.path);
      shell.showItemInFolder(filePath);
      return { success: true };
    },
    'shell:readFileBase64': async (_event, args) => {
      const filePath = resolveShellPath(args.path);
      const stat = await fs.stat(filePath);
      if (stat.size > 10 * 1024 * 1024) {
        throw new Error('File too large (>10MB)');
      }
      const buffer = await fs.readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const mimeMap: Record<string, string> = {
        '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
        '.gif': 'image/gif', '.webp': 'image/webp', '.svg': 'image/svg+xml',
        '.bmp': 'image/bmp', '.ico': 'image/x-icon',
        '.wav': 'audio/wav', '.mp3': 'audio/mpeg', '.m4a': 'audio/mp4',
        '.ogg': 'audio/ogg', '.flac': 'audio/flac', '.aac': 'audio/aac',
        '.pdf': 'application/pdf', '.json': 'application/json',
        '.txt': 'text/plain', '.md': 'text/markdown',
      };
      const mimeType = mimeMap[ext] || 'application/octet-stream';
      return { data: buffer.toString('base64'), mimeType, size: stat.size };
    },
    'spreadsheet:load': async (_event, args) => {
      const { loadSheetWindow } = await import('@x/core/dist/spreadsheet/spreadsheet.js');
      const inputPath = args.attachment
        ? await (await import('@x/core/dist/spaces/document-file.js')).materializeAttachment(args.attachment.orgId, args.attachment.spaceId, args.attachment.hash, args.path)
        : args.space
        ? await (await import('@x/core/dist/spaces/document-file.js')).materializeDocument(args.space.orgId, args.space.spaceId, args.space.assetId, args.space.version)
        : args.path;
      const result = await loadSheetWindow(inputPath, args.sheet, args.offset, args.limit);
      return {
        format: result.meta.format,
        sheets: result.meta.sheets,
        activeSheet: result.activeSheet,
        rows: result.rows,
        display: result.display,
        firstRow: result.firstRow,
        firstRowDisplay: result.firstRowDisplay,
        offset: result.offset,
        totalRows: result.totalRows,
        totalColumns: result.totalColumns,
        etag: result.meta.etag,
      };
    },
    'spreadsheet:find': async (_event, args) => {
      const { findInSheet } = await import('@x/core/dist/spreadsheet/spreadsheet.js');
      const inputPath = args.attachment
        ? await (await import('@x/core/dist/spaces/document-file.js')).materializeAttachment(args.attachment.orgId, args.attachment.spaceId, args.attachment.hash, args.path)
        : args.space
        ? await (await import('@x/core/dist/spaces/document-file.js')).materializeDocument(args.space.orgId, args.space.spaceId, args.space.assetId, args.space.version)
        : args.path;
      return await findInSheet(inputPath, args.sheet, args.query, args.maxMatches);
    },
    'dialog:openDirectory': async (event, args) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const defaultPath = args.defaultPath ? resolveShellPath(args.defaultPath) : os.homedir();
      const result = await dialog.showOpenDialog(win!, {
        title: args.title ?? 'Choose work directory',
        defaultPath,
        properties: ['openDirectory', 'createDirectory'],
      });
      if (result.canceled || result.filePaths.length === 0) {
        return { path: null };
      }
      return { path: result.filePaths[0] ?? null };
    },
    'terminal:ensure': async (_event, args) => {
      return ensureTerminal(args.id, args.cwd, args.cols, args.rows);
    },
    'terminal:input': async (_event, args) => {
      writeTerminal(args.id, args.data);
      return { success: true };
    },
    'terminal:resize': async (_event, args) => {
      resizeTerminal(args.id, args.cols, args.rows);
      return { success: true };
    },
    'terminal:dispose': async (_event, args) => {
      disposeTerminal(args.id);
      return { success: true };
    },
    'dialog:openFiles': async (event, args) => {
      const win = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showOpenDialog(win!, {
        title: args.title ?? 'Attach files',
        ...(args.defaultPath ? { defaultPath: resolveShellPath(args.defaultPath) } : {}),
        properties: ['openFile', 'multiSelections'],
      });
      return { paths: result.canceled ? [] : result.filePaths };
    },
    // Knowledge version history handlers
    'knowledge:history': async (_event, args) => {
      const commits = await versionHistory.getFileHistory(args.path);
      return { commits };
    },
    'knowledge:fileAtCommit': async (_event, args) => {
      const content = await versionHistory.getFileAtCommit(args.path, args.oid);
      return { content };
    },
    'knowledge:restore': async (_event, args) => {
      await versionHistory.restoreFile(args.path, args.oid);
      return { ok: true };
    },
    'google-docs:getStatus': async () => {
      return getGoogleDocsConnectionStatus();
    },
    'google-docs:import': async (_event, args) => {
      console.log(`[GoogleDocs] import fileId=${args.fileId} -> ${args.targetFolder}`);
      try {
        const result = await importGoogleDoc(args.fileId, args.targetFolder);
        console.log(`[GoogleDocs] import OK -> ${result.path}`);
        return result;
      } catch (err) {
        console.error('[GoogleDocs] import FAILED:', err instanceof Error ? err.message : err);
        throw err;
      }
    },
    // Managed (rowboat-mode) OAuth-redirect Picker: the Rowboat backend runs the
    // pick with the company Google client; the desktop opens the start URL,
    // waits for the deep link, and imports the picked doc with the existing
    // managed token. No API key, appId, or local credentials.
    'google-docs:pickViaManaged': async (_event, args) => {
      console.log(`[GoogleDocs] managed pick -> ${args.targetFolder}`);
      const result = await startManagedGooglePick(args.targetFolder);
      if (!result) return null;
      console.log(`[GoogleDocs] managed pick import OK -> ${result.path}`);
      return result;
    },
    'google-docs:refreshSnapshot': async (_event, args) => {
      return syncGoogleDocDown(args.path);
    },
    'google-docs:sync': async (_event, args) => {
      return syncGoogleDocUp(args.path, { force: args.force });
    },
    'google-docs:getLink': async (_event, args) => {
      return { link: await getGoogleDocLink(args.path) };
    },
    'knowledge:noteIndex': async (_event, args) => {
      return noteIndex().read(args.since);
    },
    'knowledge:references': async (_event, args) => {
      const index = noteIndex();
      await index.ready();
      const read = async (p: string) => {
        try {
          return (await workspace.readFile(p, 'utf8')).data;
        } catch {
          return null;
        }
      };
      return findReferences(index.entries(), args.path, diskReferencesIO(read));
    },
    'knowledge:linkMention': async (_event, args) => {
      const { data } = await workspace.readFile(args.path, 'utf8');
      const next = linkMentionIn(data, args, args.target);
      if (next === null) return { ok: false };
      await workspace.writeFile(args.path, next, { encoding: 'utf8' });
      return { ok: true };
    },
    // Today's scratch note (B5, 2026-12-23): the read and write for a day run
    // one at a time in core, so quick captures never drop one another.
    'knowledge:dailyNote': async (_event, args) => {
      return ensureDailyNote(dailyNoteIO, args.date);
    },
    'knowledge:captureDaily': async (_event, args) => {
      return captureToDailyNote(dailyNoteIO, args.date, args.text, args.time);
    },
    // Search handler
    'search:query': async (_event, args) => {
      await sessionsIndexReady;
      const sessions = container.resolve<ISessions>('sessions').listSessions()
        .map((s) => ({ sessionId: s.sessionId, title: s.title }));
      return search(args.query, args.limit, args.types, sessions);
    },
    // Inline task schedule classification
    'export:note': async (event, args) => {
      const { markdown, format, title } = args;
      const sanitizedTitle = title.replace(/[/\\?%*:|"<>]/g, '-').trim() || 'Untitled';

      const filterMap: Record<string, Electron.FileFilter[]> = {
        md: [{ name: 'Markdown', extensions: ['md'] }],
        pdf: [{ name: 'PDF', extensions: ['pdf'] }],
        docx: [{ name: 'Word Document', extensions: ['docx'] }],
      };

      const win = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showSaveDialog(win!, {
        defaultPath: `${sanitizedTitle}.${format}`,
        filters: filterMap[format],
      });

      if (result.canceled || !result.filePath) {
        return { success: false };
      }

      const filePath = result.filePath;

      if (format === 'md') {
        await fs.writeFile(filePath, markdown, 'utf8');
        return { success: true };
      }

      if (format === 'pdf') {
        // Render markdown as HTML in a hidden window, then print to PDF
        const htmlContent = markdownToHtml(markdown, sanitizedTitle);
        const hiddenWin = new BrowserWindow({
          show: false,
          width: 800,
          height: 600,
          webPreferences: { offscreen: true },
        });
        await hiddenWin.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(htmlContent)}`);
        // Small delay to ensure CSS/fonts render
        await new Promise(resolve => setTimeout(resolve, 300));
        const pdfBuffer = await hiddenWin.webContents.printToPDF({
          printBackground: true,
          pageSize: 'A4',
        });
        hiddenWin.destroy();
        await fs.writeFile(filePath, pdfBuffer);
        return { success: true };
      }

      if (format === 'docx') {
        const htmlContent = markdownToHtml(markdown, sanitizedTitle);
        const { default: htmlToDocx } = await import('html-to-docx');
        const docxBuffer = await htmlToDocx(htmlContent, undefined, {
          table: { row: { cantSplit: true } },
          footer: false,
          header: false,
        });
        await fs.writeFile(filePath, Buffer.from(docxBuffer as ArrayBuffer));
        return { success: true };
      }

      return { success: false, error: 'Unknown format' };
    },
    'meeting:checkScreenPermission': async () => {
      if (process.platform !== 'darwin') return { granted: true };
      const status = systemPreferences.getMediaAccessStatus('screen');
      console.log('[meeting] Screen recording permission status:', status);
      if (status === 'granted') return { granted: true };
      // Not granted — call desktopCapturer.getSources() to register the app
      // in the macOS Screen Recording list. On first call this shows the
      // native permission prompt (signed apps are remembered across restarts).
      try { await desktopCapturer.getSources({ types: ['screen'] }); } catch { /* ignore */ }
      // Re-check after the native prompt was dismissed
      const statusAfter = systemPreferences.getMediaAccessStatus('screen');
      console.log('[meeting] Screen recording permission status after prompt:', statusAfter);
      return { granted: statusAfter === 'granted' };
    },
    'meeting:openScreenRecordingSettings': async () => {
      await shell.openExternal('x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture');
      return { success: true };
    },
    'meeting:summarize': async (_event, args) => {
      const notes = await summarizeMeeting(args.transcript, args.meetingStartTime, args.calendarEventJson);
      if (notes && notes.trim()) {
        void maybeActivateCredit('first_meeting_note');
      }
      return { notes };
    },
    'meeting-prep:resolve': async (_event, args) => {
      const result = await resolveMeetingPrep(args.attendees);
      const prepNote = args.eventId ? await readPrepNoteForEvent(args.eventId) : null;
      return { ...result, prepNote };
    },
    'inline-task:classifySchedule': async (_event, args) => {
      const schedule = await classifySchedule(args.instruction);
      return { schedule };
    },
    'inline-task:process': async (_event, args) => {
      return await processRowboatInstruction(args.instruction, args.noteContent, args.notePath);
    },
    'voice:getConfig': async () => {
      return voice.getVoiceConfig();
    },
    'voice:synthesize': async (_event, args) => {
      return voice.synthesizeSpeech(args.text, args.voiceId ? { voiceId: args.voiceId, modelId: HUDDLE_ROOM_VOICE_MODEL } : undefined);
    },
    'voice:synthesizeStreamStart': async (event, args) => {
      const { requestId, text, live, voiceId } = args;
      const sender = event.sender;
      const controller = new AbortController();
      activeTtsStreams.set(requestId, controller);
      // Fire-and-forget: chunks are pushed to the renderer as they arrive so
      // playback can begin immediately; the invoke returns once started.
      void voice
        .synthesizeSpeechStream(
          text,
          (chunk) => {
            if (!sender.isDestroyed()) {
              sender.send('voice:tts-chunk', {
                requestId,
                chunkBase64: chunk.toString('base64'),
                done: false,
              });
            }
          },
          controller.signal,
          { live, ...(voiceId ? { voiceId, modelId: HUDDLE_ROOM_VOICE_MODEL } : {}) },
        )
        .then(() => {
          if (!sender.isDestroyed()) {
            sender.send('voice:tts-chunk', { requestId, done: true });
          }
        })
        .catch((err: unknown) => {
          if (!sender.isDestroyed() && !controller.signal.aborted) {
            sender.send('voice:tts-chunk', {
              requestId,
              done: true,
              error: err instanceof Error ? err.message : String(err),
            });
          }
        })
        .finally(() => {
          activeTtsStreams.delete(requestId);
        });
      return { ok: true };
    },
    'voice:synthesizeStreamCancel': async (_event, args) => {
      activeTtsStreams.get(args.requestId)?.abort();
      activeTtsStreams.delete(args.requestId);
      return {};
    },
    'voice:formatDictation': async (_event, args) => {
      return { text: await formatDictation(args.text) };
    },
    'voice:ensureMicAccess': async () => {
      if (process.platform !== 'darwin') return { granted: true };
      const status = systemPreferences.getMediaAccessStatus('microphone');
      console.log('[voice] Microphone permission status:', status);
      if (status === 'granted') return { granted: true };
      // 'not-determined' shows the native TCC prompt and resolves once the
      // user responds; 'denied'/'restricted' resolve false without prompting.
      // Awaiting this here means the triggering mic click proceeds to
      // getUserMedia only after permission is settled — fixing the first
      // click silently failing while the prompt was still up.
      try {
        const granted = await systemPreferences.askForMediaAccess('microphone');
        console.log('[voice] Microphone permission after prompt:', granted);
        return { granted };
      } catch {
        return { granted: false };
      }
    },
    'voice:ensureCameraAccess': async () => {
      if (process.platform !== 'darwin') return { granted: true };
      const status = systemPreferences.getMediaAccessStatus('camera');
      console.log('[video] Camera permission status:', status);
      if (status === 'granted') return { granted: true };
      // Same flow as the microphone: settle the native TCC prompt before the
      // renderer's getUserMedia so the first video click doesn't silently fail.
      try {
        const granted = await systemPreferences.askForMediaAccess('camera');
        console.log('[video] Camera permission after prompt:', granted);
        return { granted };
      } catch {
        return { granted: false };
      }
    },
    'video:setPopout': async (_event, args) => {
      // The call's floating surface is the companion window's pinned role —
      // no separate popout window anymore (see quick-ask.ts).
      setCompanionPinned(args.show);
      return {};
    },
    'video:popoutState': async (_event, args) => {
      pushPopoutState(args);
      return {};
    },
    'video:popoutLevels': async (_event, args) => {
      pushPopoutLevels(args.levels);
      return {};
    },
    'video:popoutResize': async (_event, args) => {
      resizeCompanionPinned(args.height);
      return {};
    },
    'app:focusMainWindow': async () => {
      const main = findMainAppWindow();
      if (main) {
        if (main.isMinimized()) main.restore();
        main.show();
        main.focus();
        // The user is typically in another app (e.g. just left a meeting) —
        // a plain focus() won't take the foreground from it.
        app.focus({ steal: true });
      }
      return {};
    },
    'video:getPopoutState': async () => {
      return { state: getPopoutState() };
    },
    'screenPointer:setShareActive': async (_event, args) => {
      // Gates the assistant's screen-pointer tool and tears the pointer
      // overlay down the moment the share (call or quick-ask) ends.
      screenPointerService.setShareActive(args.active);
      return {};
    },
    'screenPointer:getState': async () => {
      return { state: screenPointerService.getState() };
    },
    'video:popoutAction': async (_event, args) => {
      // Relay a popout control-bar action to the app window, which owns the
      // call (mic, camera, screen capture) and executes it there. 'expand'
      // additionally brings the app window back to the foreground.
      const main = findMainAppWindow();
      if (args.action === 'expand' && main) {
        if (main.isMinimized()) main.restore();
        main.show();
        main.focus();
      }
      main?.webContents.send('video:popout-action', args);
      return {};
    },
    // Live-note handlers
    'live-note:run': async (_event, args) => {
      const result = await runLiveNoteAgent(args.filePath, 'manual', args.context);
      return {
        success: !result.error,
        runId: result.runId,
        action: result.action,
        summary: result.summary,
        contentAfter: result.contentAfter,
        error: result.error,
      };
    },
    'live-note:get': async (_event, args) => {
      try {
        const live = await fetchLiveNote(args.filePath);
        return { success: true, live };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'live-note:set': async (_event, args) => {
      try {
        await setLiveNote(args.filePath, args.live);
        const live = await fetchLiveNote(args.filePath);
        return { success: true, live };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'live-note:setActive': async (_event, args) => {
      try {
        await setLiveNoteActive(args.filePath, args.active);
        const live = await fetchLiveNote(args.filePath);
        return { success: true, live };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'live-note:delete': async (_event, args) => {
      try {
        await deleteLiveNote(args.filePath);
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'live-note:stop': async (_event, args) => {
      try {
        const live = await fetchLiveNote(args.filePath);
        if (!live?.lastRunId) {
          return { success: false, error: 'No active run for this note' };
        }
        // A headless turn (2026-12-14): stopped by the runner that started it. The
        // legacy runs stop this called aborted a key no turn registers, so it did nothing.
        stopHeadlessAgent(live.lastRunId);
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'live-note:listNotes': async () => {
      const notes = await listLiveNotes();
      return { notes };
    },
    // Todo (home to-do list) handlers
    'todo:get': async () => {
      const list = await readTodo();
      return {
        list,
        running: runningItemKeys(),
        sessions: await getTodoSessionIndex(),
        suggestions: await listTodoSuggestions(),
      };
    },
    'todo:acceptSuggestion': async (_event, args) => {
      try {
        const taken = await takeTodoSuggestion(args.text);
        if (!taken) return { success: false, error: 'Suggestion no longer exists' };
        // Accepting confers task-ness: the item joins the list (badge kept),
        // and it is a positive taste signal. Delegated text still waits for
        // the user's explicit go — accepting is not running.
        await addTodoItem(taken, { proposed: true });
        void recordPlannerSignal('kept', taken).catch(() => {});
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:declineSuggestion': async (_event, args) => {
      try {
        const taken = await takeTodoSuggestion(args.text);
        if (!taken) return { success: false, error: 'Suggestion no longer exists' };
        void recordPlannerSignal('dismissed', taken).catch(() => {});
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:getPlanner': async () => {
      return getPlannerConfig();
    },
    'todo:setPlanner': async (_event, args) => {
      return setPlannerConfig(args);
    },
    'todo:update': async (_event, args) => {
      try {
        const { key, ...patch } = args;
        const item = await updateTodoItem(key, patch);
        if (!item) return { success: false, error: 'Item not found' };
        todoBus.publish({ type: 'list_changed' });
        return { success: true, item };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:toggle': async (_event, args) => {
      try {
        const item = await toggleTodoItem(args.key, args.checked);
        if (!item) return { success: false, error: 'Item not found' };
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:remove': async (_event, args) => {
      try {
        const ok = await removeTodoItem(args.key);
        if (!ok) return { success: false, error: 'Item not found' };
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:move': async (_event, args) => {
      try {
        const ok = await moveTodoItem(args.key, args.targetKey, args.position);
        if (!ok) return { success: false, error: 'Cannot move there' };
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:addItem': async (_event, args) => {
      try {
        const links = await importTodoAttachments(args.attachments ?? []);
        // Links go before the text's trailing tokens (sprint T2).
        const item = await addTodoItem(args.text, { links });
        if (args.run || item.delegated) {
          void runTodoItem(item.key, undefined, { model: args.model, autoPermission: args.permissionMode !== 'manual', code: args.code }).catch(() => {});
        }
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:runItem': async (_event, args) => {
      try {
        void runTodoItem(args.key, args.context, { model: args.model, autoPermission: args.permissionMode !== 'manual' }).catch(() => {});
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'home:threads': async () => {
      const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
      return { threads: await tracker.snapshot() };
    },
    'home:markSeen': async (_event, args) => {
      try {
        const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
        await tracker.markSeen(args.sessionId);
        return { success: true };
      } catch {
        return { success: false };
      }
    },
    'home:setPinned': async (_event, args) => {
      try {
        const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
        await tracker.setPinned(args.sessionId, args.pinned);
        return { success: true };
      } catch {
        return { success: false };
      }
    },
    'home:snooze': async (_event, args) => {
      try {
        const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
        await tracker.snooze(args.sessionId, args.hours);
        return { success: true };
      } catch {
        return { success: false };
      }
    },
    'home:dismiss': async (_event, args) => {
      try {
        const tracker = container.resolve<HomeThreadsTracker>('homeThreadsTracker');
        await tracker.dismiss(args.sessionId);
        return { success: true };
      } catch {
        return { success: false };
      }
    },
    'home:commandCenter': async () => {
      const { ensureCommandCenterSession } = await import('@x/core/dist/home/command-center.js');
      const sessionId = await ensureCommandCenterSession(container.resolve<ISessions>('sessions'));
      return { sessionId };
    },
    'todo:stopRun': async (_event, args) => {
      try {
        const stopped = await stopTodoRun(args.key);
        return stopped ? { success: true } : { success: false, error: 'No live run to stop' };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:startChat': async (_event, args) => {
      try {
        const result = await startHomeChat(args.text);
        return result.sessionId
          ? { success: true, sessionId: result.sessionId }
          : { success: false, error: result.error ?? 'Failed to start chat' };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:chatReply': async (_event, args) => {
      try {
        const links = await importTodoAttachments(args.attachments ?? []);
        const message = links.length > 0 ? `${args.message}\n\nAttached: ${todoLinksToText(links)}` : args.message;
        void replyHomeChat(args.sessionId, message, { model: args.model, autoPermission: args.permissionMode !== 'manual' }).catch(() => {});
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:getSessionConversation': async (_event, args) => {
      const { bubbles } = await deriveSessionConversation(container.resolve<ISessions>('sessions'), args.sessionId);
      return { bubbles };
    },
    'todo:addSubItem': async (_event, args) => {
      try {
        const links = await importTodoAttachments(args.attachments ?? []);
        const text = links.length > 0 ? `${args.text} ${todoLinksToText(links)}` : args.text;
        const child = await addTodoSubItem(args.parentKey, text);
        if (!child) return { success: false, error: 'Parent not found' };
        if (args.run || child.delegated) {
          void runTodoItem(child.key, undefined, { model: args.model, autoPermission: args.permissionMode !== 'manual' }).catch(() => {});
        }
        todoBus.publish({ type: 'list_changed' });
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:getConversation': async (_event, args) => {
      return getTodoConversation(container.resolve<ISessions>('sessions'), args.key);
    },
    'todo:comment': async (_event, args) => {
      try {
        const links = await importTodoAttachments(args.attachments ?? []);
        const message = links.length > 0 ? `${args.message}\n\nAttached: ${todoLinksToText(links)}` : args.message;
        void commentOnTodoItem(args.key, message, { model: args.model, autoPermission: args.permissionMode !== 'manual' }).catch(() => {});
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:clearCompleted': async () => {
      try {
        const archived = await clearTodoCompleted();
        todoBus.publish({ type: 'list_changed' });
        return { success: true, archived };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:dismiss': async (_event, args) => {
      try {
        // Dismissing a planner proposal is a learning signal.
        const found = await findTodoItem(args.key).catch(() => null);
        const ok = await dismissTodoItem(args.key);
        if (ok && found?.item.proposed) {
          void recordPlannerSignal('dismissed', found.item.text).catch(() => {});
        }
        todoBus.publish({ type: 'list_changed' });
        return ok ? { success: true, wasProposed: !!found?.item.proposed } : { success: false, error: 'Item not found' };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:teach': async (_event, args) => {
      try {
        // A tray suggestion carries its source token; the rule is about what it says (sprint T6).
        await addPlannerRule(`Don't suggest items like: "${splitTodoSource(args.text).text}"`);
        void recordPlannerSignal('taught', args.text).catch(() => {});
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:listArchived': async () => {
      return { items: await listTodoArchived() };
    },
    'todo:deleteArchived': async (_event, args) => {
      try {
        const ok = await deleteTodoArchived(args.month, args.blockIndex, args.key);
        todoBus.publish({ type: 'list_changed' });
        return ok ? { success: true } : { success: false, error: 'Item moved — refresh and retry' };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'todo:restore': async (_event, args) => {
      try {
        const ok = await restoreTodoItem(args.month, args.blockIndex, args.key);
        todoBus.publish({ type: 'list_changed' });
        return ok ? { success: true } : { success: false, error: 'Item moved — refresh and retry' };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    // Bg-task handlers
    'bg-task:run': async (_event, args) => {
      const result = await runBackgroundTask(args.slug, 'manual', args.context);
      return {
        success: !result.error,
        runId: result.runId,
        summary: result.summary,
        error: result.error,
      };
    },
    'bg-task:get': async (_event, args) => {
      try {
        const task = await fetchTask(args.slug);
        return { success: true, task };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'bg-task:patch': async (_event, args) => {
      try {
        const task = await patchTask(args.slug, args.partial);
        return { success: true, task };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'bg-task:create': async (_event, args) => {
      try {
        const { slug } = await createTask({
          name: args.name,
          instructions: args.instructions,
          ...(args.triggers ? { triggers: args.triggers } : {}),
          ...(args.projectId ? { projectId: args.projectId } : {}),
          ...(args.model ? { model: args.model } : {}),
          ...(args.provider ? { provider: args.provider } : {}),
        });
        void maybeActivateCredit('first_bg_agent');
        return { success: true, slug };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'bg-task:delete': async (_event, args) => {
      try {
        await deleteTask(args.slug);
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'bg-task:stop': async (_event, args) => {
      try {
        const task = await fetchTask(args.slug);
        if (!task?.lastRunId) {
          return { success: false, error: 'No active run for this task' };
        }
        // A headless turn (2026-12-14): stopped by the runner that started it. The
        // legacy runs stop this called aborted a key no turn registers, so it did nothing.
        stopHeadlessAgent(task.lastRunId);
        return { success: true };
      } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    'bg-task:list': async (_event, args) => {
      return listTasks(args);
    },
    'bg-task:listRunIds': async (_event, args) => {
      const runIds = await readTaskRunIds(args.slug, args.limit);
      return { runIds };
    },
    // Billing handler
    'billing:getInfo': async () => {
      return await getBillingInfo();
    },
    // First-time-action credit rewards
    'credits:getState': async () => {
      return await getCreditsState();
    },
    'referral:claim': async (_event, args) => {
      return await claimReferralCode(args.code);
    },
    'notifications:getSettings': async () => {
      return loadNotificationSettings();
    },
    'notifications:setSettings': async (_event, args) => {
      saveNotificationSettings(args);
      return { success: true };
    },
    'turnLimits:getSettings': async () => {
      return await loadTurnLimitsSettings();
    },
    'turnLimits:setSettings': async (_event, args) => {
      await saveTurnLimitsSettings(args);
      return { success: true };
    },
    'retention:getSettings': async () => {
      return await loadRetentionSettings();
    },
    'retention:setSettings': async (_event, args) => {
      await saveRetentionSettings(args);
      return { success: true };
    },
    'retention:consumeFirstRunNotice': async () => {
      const settings = await loadRetentionSettings();
      if (settings.enabled && !settings.noticeShown) {
        await saveRetentionSettings({ noticeShown: true });
        return { show: true, chatDays: settings.chatDays };
      }
      return { show: false, chatDays: settings.chatDays };
    },
    // Rowboat server (phone pairing) — client-local: answered by main, which
    // hosts the transport.
    'server:getPairingInfo': async () => {
      return getPairingInfo();
    },
    'server:setLanEnabled': async (_event, args) => {
      await setServerLanEnabled(args.enabled);
      return { success: true };
    },
    'phone:push:register': async (_event, args) => {
      const { registerPhonePush } = await import('@x/core/dist/spaces/phone-push.js');
      registerPhonePush(args);
      return { ok: true as const };
    },
    'server:rotateKey': async () => {
      await rotateServerKey();
      return { success: true };
    },
    'server:getConnection': async () => getConnectionInfo(),
    'server:connectRemote': async (_event, args) => {
      const result = await connectRemoteServer(args.url, args.token);
      // The renderer's caches all describe the old server — reload every
      // window once the reply has been delivered.
      if (result.success) setTimeout(() => broadcastReload(), 400);
      return result;
    },
    'server:disconnectRemote': async () => {
      const result = await disconnectRemoteServer();
      if (result.success) setTimeout(() => broadcastReload(), 400);
      return result;
    },
    // Server-only channel: the client's relay listener calls it over HTTP
    // (see server-host.ts) — it always forwards, this local stub is
    // unreachable unless forwarding is killed, where the relay can't work
    // anyway.
    'oauth:deliverLoopbackCallback': async () => {
      throw new Error('oauth:deliverLoopbackCallback is served by rowboat-server');
    },
    // Embedded browser handlers (WebContentsView + navigation)
    ...browserIpcHandlers,
    ...spacesIpcHandlers,
  });
}
