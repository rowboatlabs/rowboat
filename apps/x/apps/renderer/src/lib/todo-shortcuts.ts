import type { SheetShortcut } from '@/lib/email-shortcuts'

// The to-do list's "?" cheat sheet as data (2026-12-22, sprint T3), as email's
// is (lib/email-shortcuts): one list the sheet filters and a test holds to the
// Mod+K palette (lib/todo-commands), whose commands replay these keys.

export type TodoShortcutCategory = 'Triage' | 'Views' | 'Navigation' | 'Quick add' | 'Command & search'

export const TODO_SHORTCUT_CATEGORIES: TodoShortcutCategory[] = ['Triage', 'Views', 'Navigation', 'Quick add', 'Command & search']

export interface TodoShortcut extends SheetShortcut {
  category: TodoShortcutCategory
}

export function todoShortcuts(isMac: boolean): TodoShortcut[] {
  const mod = isMac ? '⌘' : 'Ctrl'
  const alt = isMac ? '⌥' : 'Alt'
  return [
    { id: 'complete', category: 'Triage', label: 'Complete / reopen', keys: ['X'], keywords: ['done', 'check', 'tick', 'finish'] },
    { id: 'edit', category: 'Triage', label: 'Edit the to-do', keys: ['E'], keywords: ['rename', 'change', 'text'] },
    // Email's picker and picks (2026-12-22, sprint T6): back in Today on time.
    { id: 'snooze', category: 'Triage', label: 'Snooze: later today, tomorrow, weekend, next week or a time', keys: ['H'], keywords: ['later', 'remind', 'defer', 'postpone', 'unsnooze'] },
    { id: 'dismiss', category: 'Triage', label: 'Dismiss (archives it)', keys: ['#'], alt: ['Delete'], keywords: ['delete', 'remove', 'archive'] },
    { id: 'move-up', category: 'Triage', label: 'Move up', keys: [alt, '↑'], keywords: ['reorder', 'priority'] },
    { id: 'move-down', category: 'Triage', label: 'Move down', keys: [alt, '↓'], keywords: ['reorder'] },
    { id: 'undo', category: 'Triage', label: 'Undo complete, snooze, dismiss or move', keys: ['Z'], keywords: ['revert'] },
    { id: 'new', category: 'Triage', label: 'New to-do', keys: ['N'], keywords: ['add', 'create'] },

    // The tabs (2026-12-22, sprint T5, lib/todo-views).
    { id: 'view-all', category: 'Views', label: 'All: the whole list, as in the file', keys: ['1'], keywords: ['tab', 'view', 'everything'] },
    { id: 'view-today', category: 'Views', label: 'Today: due today, overdue first, and snoozes come back', keys: ['2'], keywords: ['tab', 'view', 'overdue', 'due'] },
    { id: 'view-upcoming', category: 'Views', label: 'Upcoming: later days, and snoozed', keys: ['3'], keywords: ['tab', 'view', 'scheduled', 'later'] },
    { id: 'view-someday', category: 'Views', label: 'Someday: no date', keys: ['4'], keywords: ['tab', 'view', 'backlog', 'undated'] },
    { id: 'view-done', category: 'Views', label: 'Done: checked, and the archive', keys: ['5'], keywords: ['tab', 'view', 'completed', 'archive'] },
    { id: 'next-view', category: 'Views', label: 'Next view', keys: ['Tab'], keywords: ['tab', 'cycle'] },
    { id: 'prev-view', category: 'Views', label: 'Previous view', keys: ['Shift', 'Tab'], keywords: ['tab', 'cycle'] },

    { id: 'next', category: 'Navigation', label: 'Next to-do', keys: ['J'], alt: ['↓'], keywords: ['down'] },
    { id: 'prev', category: 'Navigation', label: 'Previous to-do', keys: ['K'], alt: ['↑'], keywords: ['up'] },
    // Was plain J until T3 gave J to the cursor (2026-12-22, agreed with the DRI).
    { id: 'next-waiting', category: 'Navigation', label: 'Next thread waiting on you', keys: ['Shift', 'J'], keywords: ['needs you', 'answer', 'queue'] },
    { id: 'clear', category: 'Navigation', label: 'Clear the cursor', keys: ['Esc'] },

    // Quick add (2026-12-22, sprint T4): the key, then what the add-row and
    // the box read as you type (lib/todo-quick-add).
    { id: 'quick-add', category: 'Quick add', label: 'New to-do from anywhere in the app', keys: [mod, 'Shift', 'T'], keywords: ['capture', 'add', 'create', 'global'] },
    { id: 'qa-day', category: 'Quick add', label: 'A day: today, tomorrow, fri, next mon, in 2 weeks, dec 28', keys: ['tomorrow'], keywords: ['due', 'date', 'when', 'natural language'] },
    // A time after the day joins the due (2026-12-22, sprint T5).
    { id: 'qa-time', category: 'Quick add', label: 'A time after the day: fri 3pm, tomorrow at 9:30', keys: ['fri 3pm'], keywords: ['due', 'time', 'hour', 'at'] },
    { id: 'qa-priority', category: 'Quick add', label: 'A priority, 1 highest', keys: ['!1'], alt: ['!3'], keywords: ['priority', 'urgent', 'important'] },
    { id: 'qa-quote', category: 'Quick add', label: 'Keep a date as text: quote it', keys: ['"Friday"'], keywords: ['escape', 'literal'] },

    { id: 'composer', category: 'Command & search', label: 'Ask Rowboat (the composer)', keys: ['C'], keywords: ['chat', 'compose', 'write'] },
    { id: 'palette', category: 'Command & search', label: 'All commands', keys: [mod, 'K'], keywords: ['palette'] },
    { id: 'help', category: 'Command & search', label: 'Keyboard shortcuts', keys: ['?'], keywords: ['help', 'cheat sheet'] },
  ]
}
