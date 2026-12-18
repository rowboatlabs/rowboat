import { describe, expect, it } from 'vitest'
import { cycleInboxView, inboxViewRows, vipCandidate } from './email-views'
import { neighbourAfterRemoval } from './email-undo'

const t = (threadId: string, vip = false) => ({ threadId, vip })
const rows = {
  needsYou: [t('a', true), t('b')],
  waiting: [t('c', true)],
  other: [t('d'), t('e', true)],
  isVip: (x: { vip: boolean }) => x.vip,
}
const ids = (list: { threadId: string }[]) => list.map((x) => x.threadId)

describe('cycleInboxView', () => {
  it('walks VIP → Important → Everything else → All and wraps', () => {
    expect(cycleInboxView('vip', 1)).toBe('important')
    expect(cycleInboxView('important', 1)).toBe('other')
    expect(cycleInboxView('other', 1)).toBe('all')
    expect(cycleInboxView('all', 1)).toBe('vip')
    expect(cycleInboxView('vip', -1)).toBe('all')
    expect(cycleInboxView('important', -1)).toBe('vip')
  })

  it('enters the cycle from views outside it', () => {
    expect(cycleInboxView('snoozed', 1)).toBe('vip')
    expect(cycleInboxView('drafts', -1)).toBe('all')
    expect(cycleInboxView('reply-ready', 1)).toBe('vip')
  })
})

describe('inboxViewRows', () => {
  it('lists each view', () => {
    expect(ids(inboxViewRows('all', rows))).toEqual(['a', 'b', 'c', 'd', 'e'])
    expect(ids(inboxViewRows('important', rows))).toEqual(['a', 'b', 'c'])
    expect(ids(inboxViewRows('other', rows))).toEqual(['d', 'e'])
    // A VIP thread still in Everything else (before the reload) shows too.
    expect(ids(inboxViewRows('vip', rows))).toEqual(['a', 'c', 'e'])
  })

  it('auto-advances within the active view', () => {
    const vip = inboxViewRows('vip', rows)
    // Archiving the open 'a' in VIP opens 'c', not Important's 'b'.
    expect(neighbourAfterRemoval(vip, 'a')?.threadId).toBe('c')
    expect(neighbourAfterRemoval(vip, 'e')?.threadId).toBe('c')
    expect(neighbourAfterRemoval(inboxViewRows('other', rows), 'd')?.threadId).toBe('e')
  })
})

describe('vipCandidate', () => {
  it('picks the newest sender who is not the user', () => {
    const thread = { from: 'Ana <ana@acme.com>', messages: [{ from: 'Ana <ana@acme.com>' }, { from: 'Bo <bo@beta.io>' }, { from: 'Me <me@self.com>' }] }
    expect(vipCandidate(thread, 'ME@self.com')).toBe('bo@beta.io')
    expect(vipCandidate({ from: 'me@self.com', messages: [{ from: 'me@self.com' }] }, 'me@self.com')).toBe('me@self.com')
    expect(vipCandidate({ messages: [] }, null)).toBe('')
  })
})
