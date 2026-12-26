import type { SheetShortcut } from '@/lib/email-shortcuts'

// The Spaces "?" cheat sheet as data (2026-12-26, plans/keyboard-shortcuts-modal.md),
// in the shape email's and the to-do list's sheets use (ShortcutSheetDialog).
// Only keys that work today: the composer's (composer-editor.ts ChatKeys and
// ChatFormatKeys, TipTap's built-ins; the toolbar titles show the same chords),
// the edit box's, the thread pane's Escape, the app's search, and the sheet's
// own. A key from an open PR joins this list in that PR.

export type SpacesShortcutCategory = 'Writing' | 'Formatting' | 'Messages & threads' | 'Search & help'

export const SPACES_SHORTCUT_CATEGORIES: SpacesShortcutCategory[] = ['Writing', 'Formatting', 'Messages & threads', 'Search & help']

export interface SpacesShortcut extends SheetShortcut {
    category: SpacesShortcutCategory
}

export function spacesShortcuts(isMac: boolean): SpacesShortcut[] {
    const mod = isMac ? '⌘' : 'Ctrl'
    const shift = isMac ? '⇧' : 'Shift'
    const alt = isMac ? '⌥' : 'Alt'
    return [
        { id: 'send', category: 'Writing', label: 'Send', keys: ['Enter'], keywords: ['post', 'submit'], inComposer: true },
        { id: 'newline', category: 'Writing', label: 'New line', keys: [shift, 'Enter'], alt: [mod, 'Enter'], keywords: ['line break', 'return'], inComposer: true },
        { id: 'mention', category: 'Writing', label: 'Mention someone or an agent', keys: ['@'], keywords: ['tag', 'invoke', 'person'], inComposer: true },
        { id: 'emoji', category: 'Writing', label: 'Emoji', keys: [':'], keywords: ['smiley', 'reaction'], inComposer: true },
        { id: 'commands', category: 'Writing', label: 'Commands', keys: ['/'], keywords: ['slash', 'action'], inComposer: true },

        { id: 'bold', category: 'Formatting', label: 'Bold', keys: [mod, 'B'], inComposer: true },
        { id: 'italic', category: 'Formatting', label: 'Italic', keys: [mod, 'I'], inComposer: true },
        { id: 'strike', category: 'Formatting', label: 'Strikethrough', keys: [mod, shift, 'X'], inComposer: true },
        // Not ⌘⇧C too: browsers keep it for Inspect element (found in QA).
        { id: 'code', category: 'Formatting', label: 'Inline code', keys: [mod, 'E'], inComposer: true },
        { id: 'codeblock', category: 'Formatting', label: 'Code block', keys: [mod, alt, shift, 'C'], keywords: ['fence', 'snippet'], inComposer: true },
        { id: 'ordered', category: 'Formatting', label: 'Numbered list', keys: [mod, shift, '7'], keywords: ['ordered'], inComposer: true },
        { id: 'bullet', category: 'Formatting', label: 'Bulleted list', keys: [mod, shift, '8'], keywords: ['unordered'], inComposer: true },
        { id: 'quote', category: 'Formatting', label: 'Blockquote', keys: [mod, shift, '9'], keywords: ['quote'], inComposer: true },
        { id: 'clear', category: 'Formatting', label: 'Clear formatting', keys: [mod, '\\'], keywords: ['plain', 'remove'], inComposer: true },

        { id: 'edit-save', category: 'Messages & threads', label: 'Save an edit', keys: ['Enter'], keywords: ['edit', 'message'] },
        { id: 'edit-cancel', category: 'Messages & threads', label: 'Cancel an edit', keys: ['Esc'], keywords: ['edit', 'message'] },
        { id: 'close-thread', category: 'Messages & threads', label: 'Close the thread (focus outside a text box)', keys: ['Esc'], keywords: ['pane', 'back', 'dismiss'] },
        { id: 'menu', category: 'Messages & threads', label: 'Message actions: Tab to a message, then Tab to ⋯', keys: ['Tab'], keywords: ['react', 'pin', 'quote', 'copy', 'link', 'edit', 'delete'] },

        { id: 'search', category: 'Search & help', label: 'Search', keys: [mod, 'K'], keywords: ['find', 'jump'] },
        { id: 'sheet', category: 'Search & help', label: 'Keyboard shortcuts (this sheet)', keys: ['?'], alt: [mod, '/'], keywords: ['help', 'keys', 'cheat'] },
    ]
}

/** Whether a key press opens the sheet: Mod+/ anywhere, `?` outside text fields. */
export function opensShortcutSheet(e: Pick<KeyboardEvent, 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'target'>, isMac: boolean): boolean {
    const mod = isMac ? e.metaKey : e.ctrlKey
    if (e.key === '/' && mod && !e.altKey) return true
    if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return false
    const t = e.target as Element | null
    return !t?.closest?.('input, textarea, select, [contenteditable="true"], [role="dialog"], [role="menu"]')
}
