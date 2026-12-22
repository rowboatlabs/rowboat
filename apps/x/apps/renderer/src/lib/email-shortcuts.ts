// The email view's "?" cheat sheet as data (2026-12-18, 16:00 IST email cycle):
// it was a hand-written dialog whose comment asked to be kept in sync with the
// handlers. One list here lets the sheet filter, and lets a test hold it to the
// Mod+K palette (lib/email-commands), whose commands replay these same keys.

export type EmailShortcutCategory = 'Triage' | 'Select' | 'Navigation' | 'Reading' | 'Reply & compose' | 'Command & search'

export const SHORTCUT_CATEGORIES: EmailShortcutCategory[] = ['Triage', 'Select', 'Navigation', 'Reading', 'Reply & compose', 'Command & search']

/** What a "?" cheat sheet shows and filters: email's here, the to-do list's in lib/todo-shortcuts (2026-12-22). */
export interface SheetShortcut {
  id: string
  category: string
  label: string
  keys: string[]
  alt?: string[]
  keywords?: string[]
  inComposer?: boolean
}

export interface EmailShortcut {
  id: string
  category: EmailShortcutCategory
  label: string
  /** The keys as the user presses them: a chord or a two-key sequence. */
  keys: string[]
  /** An equivalent alternative, shown after "or". */
  alt?: string[]
  /** Extra words the filter matches ("later" finds Snooze). */
  keywords?: string[]
  /** Only inside a reply or a new message. */
  inComposer?: boolean
}

export function emailShortcuts(isMac: boolean): EmailShortcut[] {
  const mod = isMac ? '⌘' : 'Ctrl'
  return [
    { id: 'archive', category: 'Triage', label: 'Archive', keys: ['E'], keywords: ['done'] },
    { id: 'snooze', category: 'Triage', label: 'Snooze', keys: ['H'], keywords: ['later', 'postpone', 'remind'] },
    { id: 'remind', category: 'Triage', label: 'Remind me if no reply (also in the composer)', keys: [mod, 'Shift', 'R'], keywords: ['follow up', 'reminder', 'nudge'] },
    { id: 'trash', category: 'Triage', label: 'Move to trash', keys: ['#'], keywords: ['delete'] },
    { id: 'undo', category: 'Triage', label: 'Undo archive, trash, snooze or mute', keys: ['Z'], keywords: ['revert'] },
    { id: 'retry-outbox', category: 'Triage', label: 'Retry queued sends now', keys: ['Shift', 'O'], keywords: ['outbox', 'offline', 'resend'] },
    { id: 'read', category: 'Triage', label: 'Mark read / unread', keys: ['U'], keywords: ['unread'] },
    { id: 'important', category: 'Triage', label: 'Toggle important (teaches the classifier)', keys: ['I'], keywords: ['star', 'flag', 'priority'] },
    { id: 'vip', category: 'Triage', label: 'Toggle sender as VIP (always important)', keys: ['V'], keywords: ['boss', 'always'] },
    { id: 'vip-domain', category: 'Triage', label: 'Toggle sender’s whole domain as VIP', keys: ['Shift', 'V'], keywords: ['company'] },
    // Custom splits (2026-12-19, lib/email-views inboxTabs).
    { id: 'move-to-split', category: 'Triage', label: 'Move sender to a split', keys: ['M'], keywords: ['split', 'route', 'sort'] },
    { id: 'archive-split', category: 'Triage', label: 'Archive everything in this split', keys: ['Shift', 'E'], keywords: ['split', 'bulk', 'clear'] },
    // Unsubscribe and mute (2026-12-20, shared email-unsubscribe, core email/mute).
    { id: 'unsubscribe', category: 'Triage', label: 'Unsubscribe from the mailing list and archive', keys: ['Shift', 'U'], keywords: ['newsletter', 'list', 'stop', 'opt out'] },
    { id: 'mute', category: 'Triage', label: 'Mute / unmute thread (replies skip the inbox)', keys: ['Shift', 'M'], keywords: ['silence', 'ignore', 'quiet'] },

    // Multi-select (2026-12-19, lib/email-selection): with rows picked, the
    // triage keys above act on all of them. Shift+click and Mod+click on a row
    // pick with the mouse.
    { id: 'select', category: 'Select', label: 'Select / deselect conversation', keys: ['X'], keywords: ['multi', 'batch', 'check', 'pick'] },
    { id: 'select-down', category: 'Select', label: 'Extend selection down', keys: ['Shift', 'J'], alt: ['Shift', '↓'], keywords: ['multi', 'batch', 'range'] },
    { id: 'select-up', category: 'Select', label: 'Extend selection up', keys: ['Shift', 'K'], alt: ['Shift', '↑'], keywords: ['multi', 'batch', 'range'] },
    { id: 'select-all', category: 'Select', label: 'Select every conversation in the list', keys: [mod, 'A'], keywords: ['multi', 'batch', 'all'] },
    { id: 'select-clear', category: 'Select', label: 'Clear selection', keys: ['Esc'], keywords: ['deselect', 'none'] },

    { id: 'next', category: 'Navigation', label: 'Next thread', keys: ['J'], alt: ['↓'], keywords: ['down'] },
    { id: 'prev', category: 'Navigation', label: 'Previous thread', keys: ['K'], alt: ['↑'], keywords: ['up'] },
    { id: 'open', category: 'Navigation', label: 'Open / close thread', keys: ['Enter'], alt: ['O'] },
    { id: 'close', category: 'Navigation', label: 'Close thread / clear search', keys: ['Esc'], keywords: ['back'] },
    { id: 'go-inbox', category: 'Navigation', label: 'Go to inbox', keys: ['G', 'I'], keywords: ['all mail'] },
    { id: 'go-vip', category: 'Navigation', label: 'Go to VIP', keys: ['G', 'V'] },
    { id: 'next-view', category: 'Navigation', label: 'Next view: VIP → your splits → Important → Everything else → All', keys: ['Tab'], keywords: ['split', 'cycle'] },
    { id: 'go-tab', category: 'Navigation', label: 'Go to a split tab by its place in the bar', keys: ['1–9'], keywords: ['split', 'tab', 'number'] },
    { id: 'prev-view', category: 'Navigation', label: 'Previous view', keys: ['Shift', 'Tab'], keywords: ['split', 'cycle'] },
    { id: 'go-snoozed', category: 'Navigation', label: 'Go to snoozed', keys: ['G', 'S'] },
    { id: 'go-reminders', category: 'Navigation', label: 'Go to reminders', keys: ['G', 'R'], keywords: ['follow up'] },
    { id: 'go-muted', category: 'Navigation', label: 'Go to muted (unmute one or many)', keys: ['G', 'M'], keywords: ['silenced', 'ignored'] },
    { id: 'go-outbox', category: 'Navigation', label: 'Go to outbox (messages waiting to send)', keys: ['G', 'O'], keywords: ['queued', 'offline', 'unsent'] },
    { id: 'go-drafts', category: 'Navigation', label: 'Go to drafts', keys: ['G', 'D'] },

    { id: 'next-message', category: 'Reading', label: 'Next message in the thread', keys: ['N'], keywords: ['down', 'conversation'] },
    { id: 'prev-message', category: 'Reading', label: 'Previous message in the thread', keys: ['P'], keywords: ['up', 'conversation'] },
    { id: 'toggle-message', category: 'Reading', label: 'Expand / collapse that message', keys: ['O'], alt: ['Enter'], keywords: ['fold', 'unfold'] },
    { id: 'expand-all', category: 'Reading', label: 'Expand all messages', keys: [';'], keywords: ['unfold', 'open'] },
    { id: 'collapse-all', category: 'Reading', label: 'Collapse all messages', keys: [':'], keywords: ['fold', 'close'] },
    { id: 'toggle-quotes', category: 'Reading', label: 'Show / hide quoted text', keys: [mod, "'"], keywords: ['quote', 'history', 'trimmed', 'wrote'] },
    // The contact drawer (2026-12-20, components/email-contact-drawer).
    { id: 'contact', category: 'Reading', label: 'Contact details, past conversations and shared files', keys: ['Shift', 'I'], keywords: ['contact', 'person', 'people', 'sender', 'profile', 'history', 'info', 'who'] },
    { id: 'preview-attachments', category: 'Reading', label: 'Preview attachments (← / → between files)', keys: ['Shift', 'A'], keywords: ['attachment', 'files', 'pdf', 'image', 'open'] },
    { id: 'save-attachments', category: 'Reading', label: 'Download all attachments', keys: [mod, 'Shift', 'S'], keywords: ['attachment', 'files', 'save', 'export'] },

    { id: 'reply', category: 'Reply & compose', label: 'Reply', keys: ['R'] },
    { id: 'reply-all', category: 'Reply & compose', label: 'Reply all', keys: ['A'] },
    { id: 'forward', category: 'Reply & compose', label: 'Forward', keys: ['F'] },
    { id: 'compose', category: 'Reply & compose', label: 'New message', keys: ['C'], keywords: ['write'] },
    { id: 'send', category: 'Reply & compose', label: 'Send', keys: [mod, 'Enter'], inComposer: true },
    { id: 'schedule', category: 'Reply & compose', label: 'Send later', keys: [mod, 'Shift', 'Enter'], keywords: ['schedule', 'delay'], inComposer: true },
    { id: 'snippet', category: 'Reply & compose', label: 'Insert a snippet', keys: [';'], alt: [mod, ';'], keywords: ['template', 'canned'], inComposer: true },
    { id: 'cc', category: 'Reply & compose', label: 'Add Cc', keys: [mod, 'Shift', 'C'], inComposer: true },
    { id: 'bcc', category: 'Reply & compose', label: 'Add Bcc', keys: [mod, 'Shift', 'B'], inComposer: true },
    { id: 'composer-close', category: 'Reply & compose', label: 'Close composer (saves draft)', keys: ['Esc'], inComposer: true },

    { id: 'palette', category: 'Command & search', label: 'All commands', keys: [mod, 'K'], keywords: ['palette'] },
    { id: 'search', category: 'Command & search', label: 'Search email', keys: ['/'], keywords: ['find'] },
    { id: 'help', category: 'Command & search', label: 'Keyboard shortcuts', keys: ['?'], keywords: ['help', 'cheat sheet'] },
  ]
}

const norm = (s: string) => s.toLowerCase().replace(/\s+/g, '')

/**
 * The shortcuts a filter keeps. A one-character query ("h", "#") matches keys
 * only, or "h" would keep every label with an h in it; longer ones also match
 * the label, keywords and category. Key sequences match with or without the
 * space ("gs", "g s"), and modifiers by name ("cmd k", "ctrl enter").
 */
export function filterEmailShortcuts<T extends SheetShortcut>(shortcuts: T[], query: string): T[] {
  const q = norm(query.replace(/\b(cmd|command|ctrl|control)\b/gi, 'mod'))
  if (!q) return shortcuts
  const keyText = (keys: string[]) => norm(keys.map((key) => (key === '⌘' || key === 'Ctrl' ? 'mod' : key)).join(''))
  return shortcuts.filter((s) => {
    if ([s.keys, s.alt].some((keys) => keys && keyText(keys) === q)) return true
    if (q.length < 2) return false
    return [s.label, s.category, ...(s.keywords ?? [])].some((text) => norm(text).includes(q))
  })
}
