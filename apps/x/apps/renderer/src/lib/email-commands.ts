// The email view's command palette (2026-12-18, Superhuman-style Mod+K):
// every action by name, with the key that does it. A command runs by
// replaying that key, so the palette and the shortcuts are one behaviour and
// cannot drift; the list here only decides which apply right now.

/** One key press: `mod` is ⌘ on macOS and Ctrl elsewhere. */
export interface KeyStroke {
  key: string
  mod?: boolean
  shift?: boolean
  /** Option on macOS, Alt elsewhere (2026-12-22, the to-do list's ⌥↑/⌥↓). */
  alt?: boolean
}

export type EmailCommandGroup = 'Triage' | 'Reply' | 'Read' | 'Go to' | 'Splits' | 'Compose' | 'Search' | 'Help'

/**
 * What the split commands that have no key of their own do (2026-12-19):
 * they open a dialog, so there is no key to replay and nothing to drift from.
 */
export type EmailSplitAction = 'new-split-domain' | 'new-split-search' | 'manage-splits'

export interface EmailCommand {
  id: string
  group: EmailCommandGroup
  label: string
  /** Extra words fuzzy search matches ("star" finds Mark important). */
  keywords?: string[]
  /** The badge: the keys as the user presses them. */
  badge: string[]
  /** What running it does: replay these keys, or open the app's own search. */
  run: { keys: KeyStroke[]; in: 'list' | 'composer' } | { appSearch: true } | { splitAction: EmailSplitAction }
}

export interface EmailCommandContext {
  /** A thread the triage keys would act on: the open one or the cursor row. */
  hasTarget: boolean
  /** That target is marked important (the label flips). */
  targetImportant: boolean
  /** That target is unread (the label flips). */
  targetUnread: boolean
  /** The target's sender is a VIP by their own address (the label flips). */
  targetVip?: boolean
  /** The target's sender's whole domain is VIP (the label flips). */
  targetVipDomain?: boolean
  /** A thread is open, so reply and forward apply. */
  threadOpen: boolean
  /** How many messages the open thread has: stepping and folding need two. */
  threadMessages?: number
  /** How many files the open thread carries: the attachment commands need one. */
  threadAttachments?: number
  /** Focus was in a composer, where only the composer's own commands apply. */
  inComposer: boolean
  /** The Drafts list, which has no archive, snooze or read state. */
  inDrafts: boolean
  /** An archive, delete or snooze is still undoable. */
  canUndo: boolean
  /** The target's sender offers a way to unsubscribe (2026-12-20, List-Unsubscribe). */
  targetUnsubscribe?: boolean
  /** The target is muted (2026-12-20): the label says unmute. */
  targetMuted?: boolean
  /** The target's follow-up reminder (2026-12-19): the label says set, change or again. */
  targetReminder?: 'none' | 'waiting' | 'due'
  /** Rows picked with x / Shift+J/K / Mod+A (lib/email-selection): triage acts on them, and says how many. */
  picked?: number
  /** Rows on screen to pick from (Mod+A applies). */
  listRows?: number
  /** The cursor row is already picked (x deselects it). */
  targetPicked?: boolean
  /** Messages waiting in the outbox (2026-12-19): offers Retry queued sends. */
  outboxCount?: number
  /** The tab bar, left to right, by name (2026-12-19, lib/email-views inboxTabs): 1–9 go to them. */
  tabs?: string[]
  /** The custom split on screen, by name: offers its Archive all. */
  activeSplit?: string
  /** The target sender's domain, '' for a shared one: offers a split for it. */
  targetDomain?: string
  /** The search on screen: offers a split from it. */
  searchQuery?: string
  /** The contact drawer (2026-12-20, Shift+I) is open: the label says hide. */
  contactOpen?: boolean
}

const k = (key: string, extra: Omit<KeyStroke, 'key'> = {}): KeyStroke => ({ key, ...extra })

export function emailCommands(ctx: EmailCommandContext, isMac: boolean): EmailCommand[] {
  const mod = isMac ? '⌘' : 'Ctrl'
  const appSearch: EmailCommand = {
    id: 'app-search', group: 'Search', label: 'Search the whole app', keywords: ['spotlight', 'everything', 'notes', 'chats'],
    badge: [], run: { appSearch: true },
  }

  // Typing in a reply or a new message: the list keys are off there, so only
  // what the composer itself does is offered.
  if (ctx.inComposer) {
    return [
      { id: 'snippet', group: 'Compose', label: 'Insert snippet', keywords: ['template', 'canned'], badge: [mod, ';'], run: { keys: [k(';', { mod: true })], in: 'composer' } },
      {
        id: 'remind', group: 'Compose', label: 'Remind me if no reply…', keywords: ['follow up', 'reminder', 'nudge', 'bump'],
        badge: [mod, 'Shift', 'R'], run: { keys: [k('R', { mod: true, shift: true })], in: 'composer' },
      },
      {
        id: 'schedule', group: 'Compose', label: 'Send later…', keywords: ['schedule', 'delay', 'tomorrow'],
        badge: [mod, 'Shift', 'Enter'], run: { keys: [k('Enter', { mod: true, shift: true })], in: 'composer' },
      },
      appSearch,
    ]
  }

  const list = (...keys: KeyStroke[]) => ({ keys, in: 'list' as const })
  const out: EmailCommand[] = []

  const picked = ctx.inDrafts ? 0 : (ctx.picked ?? 0)
  if (picked > 0) {
    // A pick: the triage keys act on every picked row, so the labels say so.
    // Shift+V (a whole domain) stays one sender at a time.
    const n = ` ${picked} selected`
    out.push(
      { id: 'archive', group: 'Triage', label: `Archive${n}`, keywords: ['done', 'batch'], badge: ['E'], run: list(k('e')) },
      { id: 'snooze', group: 'Triage', label: `Snooze${n}…`, keywords: ['later', 'postpone', 'batch'], badge: ['H'], run: list(k('h')) },
      { id: 'trash', group: 'Triage', label: `Move${n} to trash`, keywords: ['delete', 'batch'], badge: ['#'], run: list(k('#', { shift: true })) },
      { id: 'read', group: 'Triage', label: `Mark${n} read / unread`, keywords: ['unread', 'read', 'batch'], badge: ['U'], run: list(k('u')) },
      { id: 'important', group: 'Triage', label: `Mark${n} important / not`, keywords: ['star', 'flag', 'priority', 'batch'], badge: ['I'], run: list(k('i')) },
      { id: 'vip', group: 'Triage', label: `Toggle senders of${n} as VIPs`, keywords: ['vip', 'always', 'batch'], badge: ['V'], run: list(k('v')) },
      { id: 'mute', group: 'Triage', label: `Mute${n}`, keywords: ['silence', 'ignore', 'quiet', 'batch'], badge: ['Shift', 'M'], run: list(k('M', { shift: true })) },
      { id: 'select-clear', group: 'Triage', label: 'Clear selection', keywords: ['deselect', 'none'], badge: ['Esc'], run: list(k('Escape')) },
    )
  } else if (ctx.hasTarget && !ctx.inDrafts) {
    out.push(
      { id: 'archive', group: 'Triage', label: 'Archive', keywords: ['done'], badge: ['E'], run: list(k('e')) },
      { id: 'snooze', group: 'Triage', label: 'Snooze…', keywords: ['later', 'postpone'], badge: ['H'], run: list(k('h')) },
      {
        id: 'remind', group: 'Triage',
        label: ctx.targetReminder === 'due' ? 'Remind me again…' : ctx.targetReminder === 'waiting' ? 'Change reminder…' : 'Remind me if no reply…',
        keywords: ['follow up', 'reminder', 'nudge', 'bump'], badge: [mod, 'Shift', 'R'], run: list(k('R', { mod: true, shift: true })),
      },
      { id: 'trash', group: 'Triage', label: 'Move to trash', keywords: ['delete'], badge: ['#'], run: list(k('#', { shift: true })) },
      {
        id: 'read', group: 'Triage', label: ctx.targetUnread ? 'Mark as read' : 'Mark as unread', keywords: ['unread', 'read'],
        badge: ['U'], run: list(k('u')),
      },
      {
        id: 'important', group: 'Triage', label: ctx.targetImportant ? 'Mark not important' : 'Mark important',
        keywords: ['star', 'unstar', 'flag', 'priority'], badge: ['I'], run: list(k('i')),
      },
      {
        id: 'vip', group: 'Triage', label: ctx.targetVip ? 'Remove sender from VIPs' : 'Make sender a VIP',
        keywords: ['vip', 'important', 'always', 'boss'], badge: ['V'], run: list(k('v')),
      },
      {
        id: 'vip-domain', group: 'Triage', label: ctx.targetVipDomain ? 'Remove sender’s domain from VIPs' : 'Make sender’s whole domain VIP',
        keywords: ['vip', 'domain', 'company'], badge: ['Shift', 'V'], run: list(k('V', { shift: true })),
      },
      {
        id: 'mute', group: 'Triage', label: ctx.targetMuted ? 'Unmute thread' : 'Mute thread',
        keywords: ['silence', 'ignore', 'quiet', 'unmute'], badge: ['Shift', 'M'], run: list(k('M', { shift: true })),
      },
    )
    if (ctx.targetUnsubscribe) {
      out.push({
        id: 'unsubscribe', group: 'Triage', label: 'Unsubscribe from mailing list',
        keywords: ['newsletter', 'list', 'stop', 'opt out'], badge: ['Shift', 'U'], run: list(k('U', { shift: true })),
      })
    }
    out.push(
      {
        id: 'move-to-split', group: 'Splits', label: 'Move sender to split…',
        keywords: ['split', 'tab', 'filter', 'route', 'sort'], badge: ['M'], run: list(k('m')),
      },
    )
    if (ctx.targetDomain) {
      out.push({
        id: 'new-split-domain', group: 'Splits', label: `Create split for @${ctx.targetDomain}…`,
        keywords: ['split', 'domain', 'company', 'new', 'tab'], badge: [], run: { splitAction: 'new-split-domain' },
      })
    }
  }
  if (ctx.hasTarget && !ctx.inDrafts) {
    out.push({
      id: 'select', group: 'Triage', label: ctx.targetPicked ? 'Deselect conversation' : 'Select conversation',
      keywords: ['multi', 'batch', 'check', 'pick'], badge: ['X'], run: list(k('x')),
    })
  }
  if (!ctx.inDrafts && (ctx.listRows ?? 0) > 0) {
    out.push({ id: 'select-all', group: 'Triage', label: 'Select all conversations', keywords: ['multi', 'batch', 'all'], badge: [mod, 'A'], run: list(k('a', { mod: true })) })
  }
  if ((ctx.outboxCount ?? 0) > 0) {
    out.push({
      id: 'retry-outbox', group: 'Triage', label: `Retry queued sends (${ctx.outboxCount})`,
      keywords: ['outbox', 'offline', 'resend', 'queued', 'network'], badge: ['Shift', 'O'], run: list(k('O', { shift: true })),
    })
  }
  if (ctx.canUndo) {
    out.push({ id: 'undo', group: 'Triage', label: 'Undo last archive, delete or snooze', keywords: ['revert'], badge: ['Z'], run: list(k('z')) })
  }
  if (ctx.threadOpen && !ctx.inDrafts) {
    out.push(
      { id: 'reply', group: 'Reply', label: 'Reply', badge: ['R'], run: list(k('r')) },
      { id: 'reply-all', group: 'Reply', label: 'Reply all', badge: ['A'], run: list(k('a')) },
      { id: 'forward', group: 'Reply', label: 'Forward', badge: ['F'], run: list(k('f')) },
    )
  }
  // The reading keys (lib/email-reading). o / Enter is left out, as it folds the message n / p chose
  // and a command has no cursor to act on.
  if (ctx.threadOpen && (ctx.threadMessages ?? 0) > 1) {
    out.push(
      { id: 'next-message', group: 'Read', label: 'Next message', keywords: ['conversation', 'down'], badge: ['N'], run: list(k('n')) },
      { id: 'prev-message', group: 'Read', label: 'Previous message', keywords: ['conversation', 'up'], badge: ['P'], run: list(k('p')) },
      { id: 'expand-all', group: 'Read', label: 'Expand all messages', keywords: ['unfold', 'open'], badge: [';'], run: list(k(';')) },
      { id: 'collapse-all', group: 'Read', label: 'Collapse all messages', keywords: ['fold', 'close'], badge: [':'], run: list(k(':', { shift: true })) },
    )
  }
  if (ctx.threadOpen) {
    out.push({
      id: 'toggle-quotes', group: 'Read', label: 'Show / hide quoted text', keywords: ['quote', 'history', 'trimmed', 'wrote'],
      badge: [mod, "'"], run: list(k("'", { mod: true })),
    })
  }
  // The contact drawer (2026-12-20, components/email-contact-drawer): the
  // people on the open thread, or on the cursor row.
  if (ctx.hasTarget && !ctx.inDrafts && picked === 0) {
    out.push({
      id: 'contact', group: 'Read', label: ctx.contactOpen ? 'Hide contact details' : 'Show contact details',
      keywords: ['contact', 'person', 'people', 'sender', 'profile', 'history', 'info', 'who'], badge: ['Shift', 'I'], run: list(k('I', { shift: true })),
    })
  }
  // The attachment keys (lib/email-attachments, 2026-12-19).
  if (ctx.threadOpen && (ctx.threadAttachments ?? 0) > 0) {
    const many = (ctx.threadAttachments ?? 0) > 1
    out.push(
      {
        id: 'preview-attachments', group: 'Read', label: many ? 'View attachments' : 'View attachment',
        keywords: ['attachment', 'files', 'preview', 'open', 'pdf', 'image'], badge: ['Shift', 'A'], run: list(k('A', { shift: true })),
      },
      {
        id: 'save-attachments', group: 'Read', label: many ? `Download all ${ctx.threadAttachments} attachments…` : 'Download attachment…',
        keywords: ['attachment', 'files', 'save', 'download', 'export'], badge: [mod, 'Shift', 'S'], run: list(k('S', { mod: true, shift: true })),
      },
    )
  }
  // Splits (2026-12-19): a split from the search on screen, Archive all in the
  // split on screen, Manage, and one command per tab for its number key.
  if (ctx.searchQuery?.trim()) {
    out.push({
      id: 'new-split-search', group: 'Splits', label: `Create split from search “${ctx.searchQuery.trim()}”`,
      keywords: ['split', 'save', 'filter', 'tab', 'new'], badge: [], run: { splitAction: 'new-split-search' },
    })
  }
  if (ctx.activeSplit && !ctx.inDrafts) {
    out.push({
      id: 'archive-split', group: 'Splits', label: `Archive all in ${ctx.activeSplit}…`,
      keywords: ['split', 'bulk', 'clear', 'done', 'batch'], badge: ['Shift', 'E'], run: list(k('E', { shift: true })),
    })
  }
  out.push({ id: 'manage-splits', group: 'Splits', label: 'Manage splits', keywords: ['split', 'new', 'create', 'edit', 'reorder', 'tab'], badge: [], run: { splitAction: 'manage-splits' } })
  ;(ctx.tabs ?? []).slice(0, 9).forEach((name, i) => {
    out.push({ id: `go-tab-${i + 1}`, group: 'Go to', label: `Go to ${name}`, keywords: ['split', 'tab'], badge: [String(i + 1)], run: list(k(String(i + 1))) })
  })
  out.push(
    { id: 'go-inbox', group: 'Go to', label: 'Go to inbox', keywords: ['all mail'], badge: ['G', 'I'], run: list(k('g'), k('i')) },
    { id: 'go-vip', group: 'Go to', label: 'Go to VIP', keywords: ['vip', 'important people'], badge: ['G', 'V'], run: list(k('g'), k('v')) },
    { id: 'next-view', group: 'Go to', label: 'Next view (VIP, your splits, Important, Everything else, All)', keywords: ['split', 'cycle', 'tab'], badge: ['Tab'], run: list(k('Tab')) },
    { id: 'prev-view', group: 'Go to', label: 'Previous view', keywords: ['split', 'cycle', 'tab'], badge: ['Shift', 'Tab'], run: list(k('Tab', { shift: true })) },
    { id: 'go-snoozed', group: 'Go to', label: 'Go to snoozed', badge: ['G', 'S'], run: list(k('g'), k('s')) },
    { id: 'go-reminders', group: 'Go to', label: 'Go to reminders', keywords: ['follow up', 'waiting'], badge: ['G', 'R'], run: list(k('g'), k('r')) },
    { id: 'go-muted', group: 'Go to', label: 'Go to muted', keywords: ['silenced', 'unmute', 'ignored'], badge: ['G', 'M'], run: list(k('g'), k('m')) },
    { id: 'go-outbox', group: 'Go to', label: 'Go to outbox', keywords: ['queued', 'offline', 'unsent', 'sending'], badge: ['G', 'O'], run: list(k('g'), k('o')) },
    { id: 'go-drafts', group: 'Go to', label: 'Go to drafts', badge: ['G', 'D'], run: list(k('g'), k('d')) },
    { id: 'compose', group: 'Compose', label: 'New message', keywords: ['compose', 'write'], badge: ['C'], run: list(k('c')) },
    { id: 'search', group: 'Search', label: 'Search email', keywords: ['find'], badge: ['/'], run: list(k('/')) },
    appSearch,
    { id: 'help', group: 'Help', label: 'Keyboard shortcuts', keywords: ['help', 'keys'], badge: ['?'], run: list(k('?', { shift: true })) },
  )
  return out
}

/** The keydown events a command replays, in order. */
export function keyEvents(keys: KeyStroke[], isMac: boolean): KeyboardEvent[] {
  return keys.map((s) => new KeyboardEvent('keydown', {
    key: s.key,
    bubbles: true,
    cancelable: true,
    shiftKey: Boolean(s.shift),
    altKey: Boolean(s.alt),
    metaKey: Boolean(s.mod) && isMac,
    ctrlKey: Boolean(s.mod) && !isMac,
  }))
}
