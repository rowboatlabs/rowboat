import { describe, expect, it } from 'vitest'
import { cycleInboxView, inboxTabs, inboxViewRows, liveUnreadCount, splitIdOf, vipCandidate } from './email-views'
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

// Custom splits (2026-12-19).
describe('split tabs', () => {
  const tabs = inboxTabs(['news', 'team'])

  it('puts the splits after VIP and before the classifier’s sections', () => {
    expect(tabs).toEqual(['vip', 'split:news', 'split:team', 'important', 'other', 'all'])
    expect(inboxTabs()).toEqual(['vip', 'important', 'other', 'all'])
    expect(splitIdOf('split:news')).toBe('news')
    expect(splitIdOf('vip')).toBeNull()
  })

  it('walks the splits with Tab and Shift+Tab, wrapping', () => {
    expect(cycleInboxView('vip', 1, tabs)).toBe('split:news')
    expect(cycleInboxView('split:team', 1, tabs)).toBe('important')
    expect(cycleInboxView('vip', -1, tabs)).toBe('all')
    expect(cycleInboxView('important', -1, tabs)).toBe('split:team')
    expect(cycleInboxView('snoozed', 1, tabs)).toBe('vip')
  })

  it('lists a split’s rows from both sections, Important first', () => {
    const split = (x: { threadId: string }) => (['b', 'd'].includes(x.threadId) ? 'news' : null)
    expect(ids(inboxViewRows('split:news', { ...rows, splitOf: split }))).toEqual(['b', 'd'])
    expect(ids(inboxViewRows('split:gone', { ...rows, splitOf: split }))).toEqual([])
  })
})

describe('liveUnreadCount', () => {
  const thread = (threadId: string, unread: boolean, inSplit: boolean) => ({ threadId, unread, inSplit })

  it('starts from core’s ids and follows what changed here', () => {
    const loaded = [thread('a', false, true), thread('b', true, false), thread('c', true, true)]
    // a was read here, b moved out, c is new here, z is beyond the loaded pages.
    expect(liveUnreadCount(['a', 'b', 'z'], loaded, (t) => t.inSplit, new Set())).toBe(2)
    // A row leaving under an undo window no longer counts.
    expect(liveUnreadCount(['a', 'b', 'z'], loaded, (t) => t.inSplit, new Set(['z']))).toBe(1)
  })
})
