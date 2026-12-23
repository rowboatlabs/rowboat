import type { KeyStroke } from '@/lib/email-commands'
import { TODO_VIEWS, type TodoViewId } from '@/lib/todo-views'

// The to-do list's Mod+K palette (2026-12-22, sprint T3), built as email's is
// (lib/email-commands): a command runs by replaying its key, so the palette and
// the shortcuts are one behaviour; this list only decides which apply now.

export type TodoCommandGroup = 'Triage' | 'Views' | 'Navigate' | 'Help'

export const TODO_COMMAND_GROUPS: TodoCommandGroup[] = ['Triage', 'Views', 'Navigate', 'Help']

export interface TodoCommand {
  id: string
  group: TodoCommandGroup
  label: string
  keywords?: string[]
  /** The keys as the user presses them. */
  badge: string[]
  keys: KeyStroke[]
  /** Opens the app's own search instead of replaying a key. */
  appSearch?: true
}

export interface TodoCommandContext {
  /** A row under the cursor, for the triage keys to act on. */
  hasTarget: boolean
  /** That row is checked (the label flips to reopen). */
  targetChecked: boolean
  canMoveUp: boolean
  canMoveDown: boolean
  /** A complete, dismiss or move is still undoable. */
  canUndo: boolean
  /** Threads waiting on an answer, for Shift+J. */
  waiting: number
  /** The view has a composer for C to focus. */
  hasComposer: boolean
  /** The app's search can be opened from here (⌘K is ours on Home, so search is a command). */
  hasAppSearch?: boolean
  /** The row can be snoozed: a top-level, open to-do (2026-12-22, sprint T6). */
  canSnooze?: boolean
  /** It is snoozed already (the label says change). */
  targetSnoozed?: boolean
  /** The tab on screen (2026-12-22, sprint T5): the others are offered. */
  view?: TodoViewId
}

export function todoCommands(ctx: TodoCommandContext, isMac: boolean): TodoCommand[] {
  const alt = isMac ? '⌥' : 'Alt'
  const list: TodoCommand[] = []
  const add = (c: TodoCommand) => list.push(c)

  if (ctx.hasTarget) {
    add(ctx.targetChecked
      ? { id: 'reopen', group: 'Triage', label: 'Reopen', keywords: ['uncheck', 'undone'], badge: ['X'], keys: [{ key: 'x' }] }
      : { id: 'complete', group: 'Triage', label: 'Complete', keywords: ['done', 'check'], badge: ['X'], keys: [{ key: 'x' }] })
    if (!ctx.targetChecked) add({ id: 'edit', group: 'Triage', label: 'Edit', keywords: ['rename'], badge: ['E'], keys: [{ key: 'e' }] })
    if (ctx.canSnooze) add({ id: 'snooze', group: 'Triage', label: ctx.targetSnoozed ? 'Change snooze…' : 'Snooze…', keywords: ['later', 'remind', 'defer', 'postpone', 'unsnooze'], badge: ['H'], keys: [{ key: 'h' }] })
    add({ id: 'dismiss', group: 'Triage', label: 'Dismiss', keywords: ['delete', 'remove', 'archive'], badge: ['#'], keys: [{ key: '#' }] })
    if (ctx.canMoveUp) add({ id: 'move-up', group: 'Triage', label: 'Move up', keywords: ['reorder'], badge: [alt, '↑'], keys: [{ key: 'ArrowUp', alt: true }] })
    if (ctx.canMoveDown) add({ id: 'move-down', group: 'Triage', label: 'Move down', keywords: ['reorder'], badge: [alt, '↓'], keys: [{ key: 'ArrowDown', alt: true }] })
  }
  if (ctx.canUndo) add({ id: 'undo', group: 'Triage', label: 'Undo', keywords: ['revert'], badge: ['Z'], keys: [{ key: 'z' }] })
  add({ id: 'new', group: 'Triage', label: 'New to-do', keywords: ['add', 'create'], badge: ['N'], keys: [{ key: 'n' }] })
  add({ id: 'quick-add', group: 'Triage', label: 'New to-do in a box (from anywhere)', keywords: ['capture', 'quick add'], badge: [isMac ? '⌘' : 'Ctrl', 'Shift', 'T'], keys: [{ key: 'T', mod: true, shift: true }] })

  // The tabs (2026-12-22, sprint T5, lib/todo-views): 1–5 go straight there.
  TODO_VIEWS.forEach((v, i) => {
    if (v.id === ctx.view) return
    add({ id: `view-${v.id}`, group: 'Views', label: `Go to ${v.label}`, keywords: ['tab', 'view', 'filter'], badge: [String(i + 1)], keys: [{ key: String(i + 1) }] })
  })
  add({ id: 'next-view', group: 'Views', label: 'Next view', keywords: ['tab', 'cycle'], badge: ['Tab'], keys: [{ key: 'Tab' }] })
  add({ id: 'prev-view', group: 'Views', label: 'Previous view', keywords: ['tab', 'cycle'], badge: ['Shift', 'Tab'], keys: [{ key: 'Tab', shift: true }] })

  add({ id: 'next', group: 'Navigate', label: 'Next to-do', badge: ['J'], keys: [{ key: 'j' }] })
  add({ id: 'prev', group: 'Navigate', label: 'Previous to-do', badge: ['K'], keys: [{ key: 'k' }] })
  if (ctx.waiting > 0) {
    add({ id: 'next-waiting', group: 'Navigate', label: 'Next thread waiting on you', keywords: ['needs you', 'answer'], badge: ['Shift', 'J'], keys: [{ key: 'J', shift: true }] })
  }
  if (ctx.hasAppSearch) add({ id: 'app-search', group: 'Navigate', label: 'Search everything', keywords: ['find', 'go to', 'open', 'notes', 'chats'], badge: [], keys: [], appSearch: true })
  if (ctx.hasComposer) add({ id: 'composer', group: 'Navigate', label: 'Ask Rowboat', keywords: ['chat', 'compose'], badge: ['C'], keys: [{ key: 'c' }] })

  add({ id: 'help', group: 'Help', label: 'Keyboard shortcuts', keywords: ['cheat sheet'], badge: ['?'], keys: [{ key: '?' }] })
  return list
}
