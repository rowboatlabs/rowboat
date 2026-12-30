import type { RailSelection } from '@/lib/spaces-selection'
import type { ShortcutId } from '@/lib/shortcuts'

// What the ⌘K palette can land on. The palette emits one of these; App maps
// it onto the same entry points the sidebar, the Go menu, and the tour use,
// so every route records history and honours the section gates.

export type PaletteSectionKey =
    | 'home'
    | 'spaces'
    | 'email'
    | 'code'
    | 'meetings'
    | 'brain'
    | 'apps'
    | 'bg-tasks'
    | 'projects'
    | 'chat-history'
    | 'live-notes'
    | 'graph'
    | 'settings'

export interface PaletteSection {
    key: PaletteSectionKey
    label: string
    /** Other names people call it — matched at a discount to the label. */
    keywords: readonly string[]
    /** Its Go shortcut, from the app's one list (lib/shortcuts.ts, 2026-12-12). */
    shortcut?: ShortcutId
}

/** Ordered as the Go menu and the sidebar are (Assistant, ⌘1, has no section here). */
export const PALETTE_SECTIONS: readonly PaletteSection[] = [
    { key: 'email', label: 'Email', keywords: ['mail', 'inbox'], shortcut: 'email' },
    { key: 'meetings', label: 'Meetings', keywords: ['calls', 'recordings', 'transcripts'], shortcut: 'meetings' },
    { key: 'home', label: 'Todo', keywords: ['home', 'today'], shortcut: 'todo' },
    { key: 'brain', label: 'Brain', keywords: ['knowledge', 'notes', 'files'], shortcut: 'brain' },
    { key: 'projects', label: 'Projects', keywords: ['workspaces', 'code', 'coding', 'sessions', 'worktrees'], shortcut: 'projects' },
    { key: 'bg-tasks', label: 'Background agents', keywords: ['agents', 'tasks', 'automations'], shortcut: 'agents' },
    { key: 'apps', label: 'Apps', keywords: ['mini apps'], shortcut: 'apps' },
    { key: 'spaces', label: 'Spaces', keywords: ['servers', 'channels', 'messages'], shortcut: 'spaces' },
    { key: 'chat-history', label: 'Chat history', keywords: ['chats', 'conversations', 'history'] },
    { key: 'live-notes', label: 'Live notes', keywords: ['live'] },
    { key: 'graph', label: 'Graph', keywords: ['knowledge graph', 'team', 'agents'] },
    { key: 'settings', label: 'Settings', keywords: ['preferences', 'account', 'config'] },
]

export type PaletteDestination =
    | { kind: 'section'; section: PaletteSectionKey }
    /** A space (shared or direct), optionally a selection inside it and a message to land on. */
    | { kind: 'space'; orgId: string; spaceId: string; rail?: RailSelection; messageId?: string }
    | { kind: 'activity'; orgId: string }
    /** A person without a DM yet: the org creates the DM on first use, then it opens. */
    | { kind: 'person'; orgId: string; memberId: string }
    | { kind: 'chat'; sessionId: string }
    /** A code-mode chat: the Code section, focused on this session. */
    | { kind: 'code-session'; sessionId: string }
    /** A Brain note or file, by workspace path. */
    | { kind: 'note'; path: string }
    /** A command the open view offers (a note's backlinks, 2026-12-22 sprint B4); App runs it. */
    | { kind: 'command'; id: string }

/** What the palette searches. `all` is Spotlight; the rest narrow it. Tab cycles. */
export type PaletteScope = 'all' | 'spaces' | 'chats' | 'brain' | 'code'

export const PALETTE_SCOPES: readonly { key: PaletteScope; label: string }[] = [
    { key: 'all', label: 'All' },
    { key: 'spaces', label: 'Spaces' },
    { key: 'chats', label: 'Chats' },
    { key: 'brain', label: 'Brain' },
    { key: 'code', label: 'Projects' },
]

/** A command the open view puts in the palette while it shows (2026-12-22, sprint B4). */
export interface PaletteCommand {
    id: string
    label: string
    keywords: readonly string[]
    /** Its keys, as the view's "?" sheet lists them. */
    keys: readonly string[]
    /** `note` (the default) belongs to the open note and leads the palette; `brain` works from anywhere
     *  (today's note, 2026-12-23 sprint B5): found by typing, and listed under Brain's scope. */
    group?: 'note' | 'brain'
}
