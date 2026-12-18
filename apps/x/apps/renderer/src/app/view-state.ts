import type { KnowledgeViewMode } from '@/components/knowledge-view'
import type { RailSelection } from '@/lib/spaces-selection'
import { isOrgView, type OrgView } from '@/lib/spaces-navigation'
import { STREAM_READ_KEY } from '@/hooks/use-space-chat'
import { requestJump } from '@/lib/spaces-jump'
import { railKey } from '@/lib/spaces-selection'

// The desktop app's page and history types, and the functions on view states
// (moved out of App.tsx, 2026-12-12, "splitting App.tsx" steps 2 and 3).

// What the main pane shows (2026-12-12, "structure" in rowboat): one page — a
// section, a file, a background task — or none, the Assistant's full-screen
// chat. It was twelve isXOpen flags beside a selected path and a selected task,
// which closeAllSections reset by hand and four places (the history entry, the
// middle pane, the sidebar, "is it the Assistant?") each re-listed in their own
// order. Now a page can only be one thing, and SECTIONS is where a section is
// described once: the sidebar row it lights.
export type Section =
  | 'home' | 'suggested-topics' | 'meetings' | 'code' | 'live-notes' | 'bg-tasks'
  | 'apps' | 'spaces' | 'email' | 'knowledge' | 'chat-history' | 'graph'
export type Page =
  | { kind: 'section'; section: Section }
  | { kind: 'file'; path: string }
  | { kind: 'task'; name: string }
  | null

/** A snapshot of which view the user is on (a back/forward history entry). */
export type ViewState =
  | { type: 'chat'; runId: string | null }
  | { type: 'file'; path: string }
  | { type: 'graph' }
  | { type: 'task'; name: string }
  | { type: 'suggested-topics' }
  | { type: 'meetings' }
  | { type: 'live-notes' }
  | { type: 'email'; threadId?: string; searchQuery?: string }
  | { type: 'workspace'; path?: string; runId?: string; filePath?: string }
  | { type: 'knowledge-view'; folderPath?: string; mode?: KnowledgeViewMode }
  | { type: 'chat-history' }
  | { type: 'home' }
  | { type: 'code' }
  | { type: 'bg-tasks' }
  | { type: 'apps' }
  | {
      type: 'spaces'
      orgId?: string
      spaceId?: string
      rail?: RailSelection
      /** An org-level surface instead of a space: Activity (layer 3, 2026-09-10). */
      view?: OrgView
      /** Scroll to this message once the pane paints (a notification or Activity click). */
      messageId?: string
      /** Its offset, when the producer fetched the message — the pane can load around it without asking. */
      messageOffset?: number
    }

/** Local or Spaces: the title bar's switch (2026-11-06). */
export type AppMode = 'spaces' | 'local'

/** A view naming a message: the pane consumes the jump once it paints (the thread's when the rail is one, else the stream's). */
export function requestViewJump(view: ViewState): void {
  if (view.type !== 'spaces' || !view.messageId) return
  requestJump({
    topicId: view.rail?.kind === 'thread' ? view.rail.rootMessageId : STREAM_READ_KEY,
    messageId: view.messageId,
    ...(view.messageOffset !== undefined ? { offset: view.messageOffset } : {}),
  })
}

export function viewStatesEqual(a: ViewState, b: ViewState): boolean {
  if (a.type !== b.type) return false
  if (a.type === 'chat' && b.type === 'chat') return a.runId === b.runId
  if (a.type === 'file' && b.type === 'file') return a.path === b.path
  if (a.type === 'task' && b.type === 'task') return a.name === b.name
  if (a.type === 'workspace' && b.type === 'workspace') return (a.path ?? '') === (b.path ?? '') && (a.runId ?? '') === (b.runId ?? '') && (a.filePath ?? '') === (b.filePath ?? '')
  if (a.type === 'knowledge-view' && b.type === 'knowledge-view') return (a.folderPath ?? '') === (b.folderPath ?? '') && (a.mode ?? '') === (b.mode ?? '')
  if (a.type === 'email' && b.type === 'email') return (a.threadId ?? '') === (b.threadId ?? '') && (a.searchQuery ?? '') === (b.searchQuery ?? '')
  if (a.type === 'spaces' && b.type === 'spaces') return (a.orgId ?? '') === (b.orgId ?? '') && (a.spaceId ?? '') === (b.spaceId ?? '') && (a.view ?? '') === (b.view ?? '') && railKey(a.rail) === railKey(b.rail)
  return true // both graph
}

/**
 * Parse a rowboat:// deep link into a ViewState. Returns null if the URL is
 * malformed or names an unknown target.
 *
 * Shape: rowboat://open?type=<file|chat|graph|task|suggested-topics|meetings|live-notes|email>&...
 *   file:             ?type=file&path=knowledge/foo.md
 *   chat:             ?type=chat&runId=abc123        (runId optional)
 *   graph:            ?type=graph
 *   task:             ?type=task&name=daily-brief
 *   suggested-topics: ?type=suggested-topics
 *   meetings:         ?type=meetings
 *   live-notes:       ?type=live-notes
 *   email:            ?type=email
 */
export function parseDeepLink(input: string): ViewState | null {
  const SCHEME = 'rowboat://'
  if (!input.startsWith(SCHEME)) return null
  const rest = input.slice(SCHEME.length)
  const queryIdx = rest.indexOf('?')
  const host = (queryIdx >= 0 ? rest.slice(0, queryIdx) : rest).replace(/\/$/, '')
  if (host !== 'open') return null
  const params = new URLSearchParams(queryIdx >= 0 ? rest.slice(queryIdx + 1) : '')
  switch (params.get('type')) {
    case 'file': {
      const path = params.get('path')
      return path ? { type: 'file', path } : null
    }
    case 'chat':
      return { type: 'chat', runId: params.get('runId') || null }
    case 'graph':
      return { type: 'graph' }
    case 'task': {
      const name = params.get('name')
      return name ? { type: 'task', name } : null
    }
    case 'suggested-topics':
      return { type: 'suggested-topics' }
    case 'meetings':
      return { type: 'meetings' }
    case 'live-notes':
      return { type: 'live-notes' }
    case 'email': {
      const threadId = params.get('threadId')
      return { type: 'email', threadId: threadId || undefined }
    }
    case 'workspace': {
      const path = params.get('path')
      return { type: 'workspace', path: path ?? undefined }
    }
    case 'knowledge-view': {
      const folderPath = params.get('folderPath')
      const mode = params.get('mode')
      return {
        type: 'knowledge-view',
        folderPath: folderPath ?? undefined,
        mode: mode === 'graph' || mode === 'basis' || mode === 'files' ? mode : undefined,
      }
    }
    case 'chat-history':
      return { type: 'chat-history' }
    case 'home':
      return { type: 'home' }
    case 'code':
      return { type: 'code' }
    case 'bg-tasks':
      return { type: 'bg-tasks' }
    case 'apps':
      return { type: 'apps' }
    case 'spaces': {
      // Only the orgId form resolves synchronously here (notifications write
      // it). The org's own landings name the org by ADDRESS and may point at
      // a file, a person, or a message whose thread is unknown — those go
      // through openSpacesLink, which looks things up first.
      const orgId = params.get('orgId')
      const spaceId = params.get('spaceId')
      const view = params.get('view')
      if (orgId && isOrgView(view)) return { type: 'spaces', orgId, view }
      if (!orgId || !spaceId) return { type: 'spaces' }
      const threadRootId = params.get('threadRootId')
      const messageId = params.get('messageId')
      return {
        type: 'spaces',
        orgId,
        spaceId,
        ...(threadRootId ? { rail: { kind: 'thread' as const, rootMessageId: threadRootId } } : {}),
        ...(messageId ? { messageId } : {}),
      }
    }
    default:
      return null
  }
}
