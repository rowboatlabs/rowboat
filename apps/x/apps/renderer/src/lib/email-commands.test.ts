import { describe, expect, it } from 'vitest'
import { emailCommands, keyEvents, type EmailCommandContext } from './email-commands'

const base: EmailCommandContext = {
  hasTarget: false, targetImportant: false, targetUnread: false, threadOpen: false, inComposer: false, inDrafts: false, canUndo: false,
}
const ids = (ctx: Partial<EmailCommandContext>) => emailCommands({ ...base, ...ctx }, true).map((c) => c.id)

describe('emailCommands', () => {
  it('offers navigation, compose and search with no thread', () => {
    expect(ids({})).toEqual(['manage-splits', 'go-inbox', 'go-vip', 'next-view', 'prev-view', 'go-snoozed', 'go-reminders', 'go-muted', 'go-outbox', 'go-drafts', 'compose', 'search', 'app-search', 'help'])
  })

  it('adds triage for a target and reply for an open thread', () => {
    const list = ids({ hasTarget: true, threadOpen: true, canUndo: true })
    expect(list.slice(0, 14)).toEqual(['archive', 'snooze', 'remind', 'trash', 'read', 'important', 'vip', 'vip-domain', 'mute', 'move-to-split', 'select', 'undo', 'reply', 'reply-all'])
  })

  it('adds the reading commands for an open thread, stepping only with two messages', () => {
    const long = ids({ hasTarget: true, threadOpen: true, threadMessages: 3 })
    expect(long).toEqual(expect.arrayContaining(['next-message', 'prev-message', 'expand-all', 'collapse-all', 'toggle-quotes']))
    const single = ids({ hasTarget: true, threadOpen: true, threadMessages: 1 })
    expect(single).toContain('toggle-quotes')
    expect(single).not.toContain('next-message')
    expect(ids({ hasTarget: true })).not.toContain('toggle-quotes')
  })

  it('replays Mod+\' for quoted text and Shift+; for collapse all', () => {
    const cmds = emailCommands({ ...base, hasTarget: true, threadOpen: true, threadMessages: 2 }, false)
    expect(cmds.find((c) => c.id === 'toggle-quotes')?.run).toEqual({ keys: [{ key: "'", mod: true }], in: 'list' })
    expect(cmds.find((c) => c.id === 'collapse-all')?.run).toEqual({ keys: [{ key: ':', shift: true }], in: 'list' })
  })

  it('offers the contact drawer for a target, labelled by whether it is open, and not on a pick', () => {
    const cmds = emailCommands({ ...base, hasTarget: true }, true)
    const contact = cmds.find((c) => c.id === 'contact')
    expect(contact?.label).toBe('Show contact details')
    expect(contact?.run).toEqual({ keys: [{ key: 'I', shift: true }], in: 'list' })
    expect(emailCommands({ ...base, hasTarget: true, contactOpen: true }, true).find((c) => c.id === 'contact')?.label).toBe('Hide contact details')
    expect(ids({})).not.toContain('contact')
    expect(ids({ hasTarget: true, picked: 2 })).not.toContain('contact')
    expect(ids({ hasTarget: true, inDrafts: true })).not.toContain('contact')
  })

  it('offers the attachment commands only for an open thread with files', () => {
    expect(ids({ hasTarget: true, threadOpen: true })).not.toContain('preview-attachments')
    const cmds = emailCommands({ ...base, hasTarget: true, threadOpen: true, threadAttachments: 3 }, false)
    expect(cmds.find((c) => c.id === 'preview-attachments')?.run).toEqual({ keys: [{ key: 'A', shift: true }], in: 'list' })
    const save = cmds.find((c) => c.id === 'save-attachments')
    expect(save?.label).toBe('Download all 3 attachments…')
    expect(save?.badge).toEqual(['Ctrl', 'Shift', 'S'])
    expect(emailCommands({ ...base, threadOpen: true, threadAttachments: 1 }, true).find((c) => c.id === 'save-attachments')?.label)
      .toBe('Download attachment…')
  })

  it('acts on a pick, says how many, and offers select all and clear', () => {
    const cmds = emailCommands({ ...base, hasTarget: true, picked: 3, listRows: 9, targetPicked: true }, true)
    expect(cmds.slice(0, 10).map((c) => c.id)).toEqual(['archive', 'snooze', 'trash', 'read', 'important', 'vip', 'mute', 'select-clear', 'select', 'select-all'])
    expect(cmds.find((c) => c.id === 'archive')?.label).toBe('Archive 3 selected')
    expect(cmds.find((c) => c.id === 'select')?.label).toBe('Deselect conversation')
    expect(cmds.find((c) => c.id === 'select-all')?.run).toEqual({ keys: [{ key: 'a', mod: true }], in: 'list' })
    // Drafts can't be picked.
    expect(ids({ hasTarget: true, picked: 3, listRows: 9, inDrafts: true })).not.toContain('select-all')
  })

  it('keeps triage and reply out of Drafts', () => {
    expect(ids({ hasTarget: true, threadOpen: true, inDrafts: true })).not.toContain('archive')
    expect(ids({ hasTarget: true, threadOpen: true, inDrafts: true })).not.toContain('reply')
  })

  it('offers only the composer’s commands while typing', () => {
    expect(ids({ inComposer: true, hasTarget: true, threadOpen: true })).toEqual(['snippet', 'remind', 'schedule', 'app-search'])
  })

  it('offers a follow-up reminder by Mod+Shift+R, labelled for the target’s reminder', () => {
    const label = (targetReminder?: EmailCommandContext['targetReminder']) =>
      emailCommands({ ...base, hasTarget: true, targetReminder }, true).find((c) => c.id === 'remind')
    expect(label()?.label).toBe('Remind me if no reply…')
    expect(label('waiting')?.label).toBe('Change reminder…')
    expect(label('due')?.label).toBe('Remind me again…')
    expect(label()?.badge).toEqual(['⌘', 'Shift', 'R'])
    expect(label()?.run).toEqual({ keys: [{ key: 'R', mod: true, shift: true }], in: 'list' })
    expect(ids({ hasTarget: true, inDrafts: true })).not.toContain('remind')
  })

  it('flips labels to the target’s state, and finds important by "star"', () => {
    const cmds = emailCommands({ ...base, hasTarget: true, targetUnread: true, targetImportant: true }, true)
    expect(cmds.find((c) => c.id === 'read')?.label).toBe('Mark as read')
    const important = cmds.find((c) => c.id === 'important')
    expect(important?.label).toBe('Mark not important')
    expect(important?.keywords).toContain('star')
  })

  it('flips the VIP labels to the sender’s state', () => {
    const label = (ctx: Partial<EmailCommandContext>, id: string) =>
      emailCommands({ ...base, hasTarget: true, ...ctx }, true).find((c) => c.id === id)?.label
    expect(label({}, 'vip')).toBe('Make sender a VIP')
    expect(label({ targetVip: true }, 'vip')).toBe('Remove sender from VIPs')
    expect(label({ targetVipDomain: true }, 'vip-domain')).toBe('Remove sender’s domain from VIPs')
    expect(emailCommands({ ...base, hasTarget: true }, true).find((c) => c.id === 'vip-domain')?.run)
      .toEqual({ keys: [{ key: 'V', shift: true }], in: 'list' })
  })

  it('offers mute (flipping to unmute) and, with a List-Unsubscribe, unsubscribe by Shift+U (2026-12-20)', () => {
    const find = (ctx: Partial<EmailCommandContext>, id: string) =>
      emailCommands({ ...base, hasTarget: true, ...ctx }, true).find((c) => c.id === id)
    expect(find({}, 'mute')?.label).toBe('Mute thread')
    expect(find({ targetMuted: true }, 'mute')?.label).toBe('Unmute thread')
    expect(find({}, 'mute')?.run).toEqual({ keys: [{ key: 'M', shift: true }], in: 'list' })
    expect(find({}, 'unsubscribe')).toBeUndefined()
    expect(find({ targetUnsubscribe: true }, 'unsubscribe')?.run).toEqual({ keys: [{ key: 'U', shift: true }], in: 'list' })
    expect(find({ picked: 3 }, 'mute')?.label).toBe('Mute 3 selected')
    expect(find({ inDrafts: true, targetUnsubscribe: true }, 'unsubscribe')).toBeUndefined()
  })

  it('badges the keys as pressed', () => {
    const cmds = emailCommands({ ...base, inComposer: true }, false)
    expect(cmds[0].badge).toEqual(['Ctrl', ';'])
    expect(emailCommands(base, true).find((c) => c.id === 'go-snoozed')?.badge).toEqual(['G', 'S'])
  })
})

describe('keyEvents', () => {
  it('builds bubbling keydowns with the platform modifier', () => {
    const [mac] = keyEvents([{ key: ';', mod: true }], true)
    expect([mac.key, mac.metaKey, mac.ctrlKey, mac.bubbles]).toEqual([';', true, false, true])
    const [other] = keyEvents([{ key: ';', mod: true }], false)
    expect([other.metaKey, other.ctrlKey]).toEqual([false, true])
    expect(keyEvents([{ key: 'g' }, { key: 'i' }], true).map((e) => e.key)).toEqual(['g', 'i'])
  })
})

describe('emailCommands outbox (2026-12-19)', () => {
  it('offers Retry queued sends only while the outbox has messages, by replaying Shift+O', () => {
    expect(ids({})).not.toContain('retry-outbox')
    const cmds = emailCommands({ ...base, outboxCount: 2 }, true)
    const retry = cmds.find((c) => c.id === 'retry-outbox')
    expect(retry?.label).toBe('Retry queued sends (2)')
    expect(retry?.run).toEqual({ keys: [{ key: 'O', shift: true }], in: 'list' })
    expect(cmds.find((c) => c.id === 'go-outbox')?.run).toEqual({ keys: [{ key: 'g' }, { key: 'o' }], in: 'list' })
    // The composer owns its keys: no list commands there.
    expect(emailCommands({ ...base, outboxCount: 2, inComposer: true }, true).map((c) => c.id)).not.toContain('retry-outbox')
  })

  // Custom splits (2026-12-19).
  it('offers the split commands where they apply', () => {
    const cmds = emailCommands({ ...base, hasTarget: true, targetDomain: 'acme.com', activeSplit: 'Receipts', searchQuery: ' invoice ', tabs: ['VIP', 'Receipts', 'Important'] }, true)
    const byId = new Map(cmds.map((c) => [c.id, c]))
    expect(byId.get('move-to-split')?.run).toEqual({ keys: [{ key: 'm' }], in: 'list' })
    expect(byId.get('new-split-domain')).toMatchObject({ label: 'Create split for @acme.com…', run: { splitAction: 'new-split-domain' } })
    expect(byId.get('new-split-search')).toMatchObject({ label: 'Create split from search “invoice”', run: { splitAction: 'new-split-search' } })
    expect(byId.get('archive-split')).toMatchObject({ label: 'Archive all in Receipts…', badge: ['Shift', 'E'], run: { keys: [{ key: 'E', shift: true }], in: 'list' } })
    expect(byId.get('manage-splits')?.run).toEqual({ splitAction: 'manage-splits' })
    expect(byId.get('go-tab-2')).toMatchObject({ label: 'Go to Receipts', badge: ['2'], run: { keys: [{ key: '2' }], in: 'list' } })
    expect(byId.has('go-tab-4')).toBe(false)
  })

  it('leaves the split commands out where they do not apply', () => {
    const list = ids({ hasTarget: true, targetDomain: '', inDrafts: true, activeSplit: 'Receipts' })
    expect(list).not.toContain('new-split-domain')
    expect(list).not.toContain('new-split-search')
    expect(list).not.toContain('archive-split')
    expect(list).not.toContain('move-to-split')
  })
})
