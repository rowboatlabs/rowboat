import { describe, expect, it } from 'vitest'
import { emailCommands, keyEvents, type EmailCommandContext } from './email-commands'

const base: EmailCommandContext = {
  hasTarget: false, targetImportant: false, targetUnread: false, threadOpen: false, inComposer: false, inDrafts: false, canUndo: false,
}
const ids = (ctx: Partial<EmailCommandContext>) => emailCommands({ ...base, ...ctx }, true).map((c) => c.id)

describe('emailCommands', () => {
  it('offers navigation, compose and search with no thread', () => {
    expect(ids({})).toEqual(['go-inbox', 'go-vip', 'next-view', 'prev-view', 'go-snoozed', 'go-drafts', 'compose', 'search', 'app-search', 'help'])
  })

  it('adds triage for a target and reply for an open thread', () => {
    const list = ids({ hasTarget: true, threadOpen: true, canUndo: true })
    expect(list.slice(0, 11)).toEqual(['archive', 'snooze', 'trash', 'read', 'important', 'vip', 'vip-domain', 'undo', 'reply', 'reply-all', 'forward'])
  })

  it('keeps triage and reply out of Drafts', () => {
    expect(ids({ hasTarget: true, threadOpen: true, inDrafts: true })).not.toContain('archive')
    expect(ids({ hasTarget: true, threadOpen: true, inDrafts: true })).not.toContain('reply')
  })

  it('offers only the composer’s commands while typing', () => {
    expect(ids({ inComposer: true, hasTarget: true, threadOpen: true })).toEqual(['snippet', 'schedule', 'app-search'])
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
