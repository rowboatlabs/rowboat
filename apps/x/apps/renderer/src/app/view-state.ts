import type { KnowledgeViewMode } from '@/components/knowledge-view'
import type { RailSelection } from '@/lib/spaces-selection'
import type { OrgView } from '@/lib/spaces-navigation'

// The desktop app's page and history types (moved out of App.tsx, 2026-12-12,
// "splitting App.tsx" step 2, for the hooks in src/app that change them).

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
