import { describe, expect, it } from 'vitest'
import { emailCommands, type EmailCommandContext } from './email-commands'
import { emailShortcuts, filterEmailShortcuts, SHORTCUT_CATEGORIES } from './email-shortcuts'

const ids = (list: { id: string }[]) => list.map((s) => s.id)

describe('emailShortcuts', () => {
  it.each([true, false])('lists every Mod+K command\'s keys (isMac=%s)', (isMac) => {
    const sheet = emailShortcuts(isMac)
    const listed = new Set(sheet.flatMap((s) => [s.keys, s.alt].filter(Boolean).map((k) => k!.join(' '))))
    // Every context the palette knows, so no conditional command slips past.
    const contexts: EmailCommandContext[] = [false, true].flatMap((inComposer) => [0, 3].map((picked) => ({
      hasTarget: true, targetImportant: false, targetUnread: true, targetVip: false, targetVipDomain: false, threadOpen: true, threadMessages: 3, threadAttachments: 2, inComposer, inDrafts: false, canUndo: true,
      picked, listRows: 5, outboxCount: 1, targetUnsubscribe: true,
      tabs: ['VIP', 'Receipts', 'Important', 'Everything else', 'All mail'], activeSplit: 'Receipts', targetDomain: 'acme.com', searchQuery: 'invoice',
    })))
    for (const ctx of contexts) {
      for (const command of emailCommands(ctx, isMac)) {
        if (command.badge.length === 0) continue
        // The go-to-tab commands are one row on the sheet, 1–9.
        const badge = /^[1-9]$/.test(command.badge.join(' ')) ? '1–9' : command.badge.join(' ')
        expect(listed, `${command.id}: ${command.badge.join(' ')}`).toContain(badge)
      }
    }
  })

  it('puts every shortcut in a known category, once', () => {
    const sheet = emailShortcuts(true)
    expect(new Set(ids(sheet)).size).toBe(sheet.length)
    for (const s of sheet) expect(SHORTCUT_CATEGORIES).toContain(s.category)
  })
})

describe('filterEmailShortcuts', () => {
  const sheet = emailShortcuts(true)

  it('keeps everything for an empty query', () => {
    expect(filterEmailShortcuts(sheet, '  ')).toHaveLength(sheet.length)
  })

  it('matches a single character by key only', () => {
    expect(ids(filterEmailShortcuts(sheet, 'h'))).toEqual(['snooze'])
    expect(ids(filterEmailShortcuts(sheet, '#'))).toEqual(['trash'])
    expect(ids(filterEmailShortcuts(sheet, 'v'))).toEqual(['vip'])
    expect(ids(filterEmailShortcuts(sheet, 'O'))).toEqual(['open', 'toggle-message'])
    expect(ids(filterEmailShortcuts(sheet, 'x'))).toEqual(['select'])
    expect(ids(filterEmailShortcuts(sheet, 'm'))).toEqual(['move-to-split'])
  })

  it('matches sequences with or without the space', () => {
    expect(ids(filterEmailShortcuts(sheet, 'g s'))).toEqual(['go-snoozed'])
    expect(ids(filterEmailShortcuts(sheet, 'gd'))).toEqual(['go-drafts'])
    expect(ids(filterEmailShortcuts(sheet, 'g v'))).toEqual(['go-vip'])
    expect(ids(filterEmailShortcuts(sheet, 'gr'))).toEqual(['go-reminders'])
    expect(ids(filterEmailShortcuts(sheet, 'cmd shift r'))).toEqual(['remind'])
    expect(ids(filterEmailShortcuts(sheet, 'shift tab'))).toEqual(['prev-view'])
  })

  it('matches modifiers by name on either platform', () => {
    expect(ids(filterEmailShortcuts(sheet, 'cmd k'))).toEqual(['palette'])
    expect(ids(filterEmailShortcuts(emailShortcuts(false), 'ctrl enter'))).toEqual(['send'])
  })

  it('matches labels, keywords and categories', () => {
    expect(ids(filterEmailShortcuts(sheet, 'snooz'))).toEqual(['snooze', 'undo', 'go-snoozed'])
    expect(ids(filterEmailShortcuts(sheet, 'delete'))).toEqual(['trash'])
    expect(ids(filterEmailShortcuts(sheet, 'follow up'))).toEqual(['remind', 'go-reminders'])
    expect(ids(filterEmailShortcuts(sheet, 'triage'))).toHaveLength(14)
    expect(ids(filterEmailShortcuts(sheet, 'outbox'))).toEqual(['retry-outbox', 'go-outbox'])
    expect(ids(filterEmailShortcuts(sheet, 'vip'))).toEqual(['vip', 'vip-domain', 'go-vip', 'next-view'])
    expect(ids(filterEmailShortcuts(sheet, 'batch'))).toEqual(['select', 'select-down', 'select-up', 'select-all'])
  })
})
