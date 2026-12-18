import { describe, expect, it } from 'vitest'
import { instantSearch, mergeSearchResults, scoreThread, type SearchableThread } from './email-instant-search'

const t = (threadId: string, over: Partial<SearchableThread> = {}, body = '', date = '2026-12-18T09:00:00Z'): SearchableThread => ({
  threadId, subject: '', from: '', preview: '', date, messages: [{ body, date }], ...over,
})

describe('scoreThread', () => {
  it('needs every word', () => {
    const thread = t('a', { subject: 'Q1 roadmap review', from: 'Priya Shah <priya@acme.com>' })
    expect(scoreThread(thread, 'roadmap priya')).toBeGreaterThan(0)
    expect(scoreThread(thread, 'roadmap marcus')).toBe(0)
    expect(scoreThread(thread, '   ')).toBe(0)
  })
  it('weighs subject and people over the body, and word starts over infixes', () => {
    const inSubject = t('s', { subject: 'Invoice 4821' })
    const inBody = t('b', {}, 'see the invoice attached')
    expect(scoreThread(inSubject, 'invoice')).toBeGreaterThan(scoreThread(inBody, 'invoice'))
    expect(scoreThread(t('w', { subject: 'road trip' }), 'road')).toBeGreaterThan(scoreThread(t('i', { subject: 'railroad' }), 'road'))
  })
  it('ignores case', () => {
    expect(scoreThread(t('a', { subject: 'ROADMAP' }), 'roadMap')).toBeGreaterThan(0)
  })
})

describe('instantSearch', () => {
  it('ranks by score, then newest first, and drops duplicates', () => {
    const older = t('old', { subject: 'roadmap' }, '', '2026-12-01T00:00:00Z')
    const newer = t('new', { subject: 'roadmap' }, '', '2026-12-10T00:00:00Z')
    const weak = t('weak', {}, 'the roadmap is in the doc', '2026-12-17T00:00:00Z')
    const ids = instantSearch([weak, older, newer, newer, t('none', { subject: 'lunch' })], 'roadmap').map((x) => x.threadId)
    expect(ids).toEqual(['new', 'old', 'weak'])
  })
})

describe('mergeSearchResults', () => {
  it('keeps instant hits first and adds only new server results', () => {
    const merged = mergeSearchResults([{ threadId: 'a' }, { threadId: 'b' }], [{ threadId: 'b' }, { threadId: 'c' }])
    expect(merged.map((x) => x.threadId)).toEqual(['a', 'b', 'c'])
  })
})
