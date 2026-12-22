import type { SheetShortcut } from '@/lib/email-shortcuts'

// The to-do list's "?" cheat sheet as data (2026-12-22, sprint T3), as email's
// is (lib/email-shortcuts): one list the sheet filters and a test holds to the
// Mod+K palette (lib/todo-commands), whose commands replay these keys.

export type TodoShortcutCategory = 'Triage' | 'Navigation' | 'Command & search'

export const TODO_SHORTCUT_CATEGORIES: TodoShortcutCategory[] = ['Triage', 'Navigation', 'Command & search']

export interface TodoShortcut extends SheetShortcut {
  category: TodoShortcutCategory
}

export function todoShortcuts(isMac: boolean): TodoShortcut[] {
  const mod = isMac ? '⌘' : 'Ctrl'
  const alt = isMac ? '⌥' : 'Alt'
  return [
    { id: 'complete', category: 'Triage', label: 'Complete / reopen', keys: ['X'], keywords: ['done', 'check', 'tick', 'finish'] },
    { id: 'edit', category: 'Triage', label: 'Edit the to-do', keys: ['E'], keywords: ['rename', 'change', 'text'] },
    { id: 'dismiss', category: 'Triage', label: 'Dismiss (archives it)', keys: ['#'], alt: ['Delete'], keywords: ['delete', 'remove', 'archive'] },
    { id: 'move-up', category: 'Triage', label: 'Move up', keys: [alt, '↑'], keywords: ['reorder', 'priority'] },
    { id: 'move-down', category: 'Triage', label: 'Move down', keys: [alt, '↓'], keywords: ['reorder'] },
    { id: 'undo', category: 'Triage', label: 'Undo complete, dismiss or move', keys: ['Z'], keywords: ['revert'] },
    { id: 'new', category: 'Triage', label: 'New to-do', keys: ['N'], keywords: ['add', 'create'] },

    { id: 'next', category: 'Navigation', label: 'Next to-do', keys: ['J'], alt: ['↓'], keywords: ['down'] },
    { id: 'prev', category: 'Navigation', label: 'Previous to-do', keys: ['K'], alt: ['↑'], keywords: ['up'] },
    // Was plain J until T3 gave J to the cursor (2026-12-22, agreed with the DRI).
    { id: 'next-waiting', category: 'Navigation', label: 'Next thread waiting on you', keys: ['Shift', 'J'], keywords: ['needs you', 'answer', 'queue'] },
    { id: 'clear', category: 'Navigation', label: 'Clear the cursor', keys: ['Esc'] },

    { id: 'composer', category: 'Command & search', label: 'Ask Rowboat (the composer)', keys: ['C'], keywords: ['chat', 'compose', 'write'] },
    { id: 'palette', category: 'Command & search', label: 'All commands', keys: [mod, 'K'], keywords: ['palette'] },
    { id: 'help', category: 'Command & search', label: 'Keyboard shortcuts', keys: ['?'], keywords: ['help', 'cheat sheet'] },
  ]
}
