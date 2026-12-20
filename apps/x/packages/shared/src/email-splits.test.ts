import { describe, expect, it } from 'vitest'
import { activeSplits, moveSenderToSplit, normalizeSplitFilter, threadMatchesSplit, threadSplitId, type EmailSplit } from './email-splits.js'

const split = (id: string, order: number, filter: Partial<EmailSplit['filter']>, extra: Partial<EmailSplit> = {}): EmailSplit => ({
  id, name: id, order, enabled: true, color: 'muted', filter: normalizeSplitFilter(filter), ...extra,
})
const thread = (from: string, extra: { subject?: string; preview?: string; category?: string } = {}) => ({ from, messages: [{ from }], ...extra })

describe('email split matching', () => {
  it('normalizes filters: valid senders, lowercased terms, no repeats', () => {
    expect(normalizeSplitFilter({ senders: ['Ana <ANA@acme.com>', '@Beta.io', 'nonsense', '@beta.io'], keywords: [' Invoice  Due ', 'invoice due', ''], categories: ['Receipt'] }))
      .toEqual({ senders: ['ana@acme.com', '@beta.io'], keywords: ['invoice due'], categories: ['receipt'] })
  })

  it('matches on any sender, domain, keyword or category', () => {
    const f = normalizeSplitFilter({ senders: ['@acme.com'], keywords: ['invoice'], categories: ['receipt'] })
    expect(threadMatchesSplit(thread('x@mail.acme.com'), f)).toBe(true)
    expect(threadMatchesSplit(thread('x@other.com', { subject: 'Your INVOICE' }), f)).toBe(true)
    expect(threadMatchesSplit(thread('x@other.com', { preview: 'the invoice is attached' }), f)).toBe(true)
    expect(threadMatchesSplit(thread('x@other.com', { category: 'receipt' }), f)).toBe(true)
    expect(threadMatchesSplit(thread('x@other.com', { subject: 'hello', category: 'newsletter' }), f)).toBe(false)
    // A sender anywhere in the thread counts, as for VIPs.
    expect(threadMatchesSplit({ from: 'me@self.com', messages: [{ from: 'me@self.com' }, { from: 'bob@acme.com' }] }, f)).toBe(true)
  })

  it('gives a thread to VIP first, then the first enabled split in order', () => {
    const splits = [
      split('later', 2, { categories: ['newsletter'] }),
      split('first', 1, { senders: ['@acme.com'] }),
      split('off', 0, { senders: ['@acme.com'] }, { enabled: false }),
    ]
    expect(activeSplits(splits).map((s) => s.id)).toEqual(['first', 'later'])
    const news = thread('ann@acme.com', { category: 'newsletter' })
    expect(threadSplitId(news, splits, [])).toBe('first')
    expect(threadSplitId(news, splits, ['@acme.com'])).toBeNull()
    expect(threadSplitId(thread('x@y.com', { category: 'newsletter' }), splits, [])).toBe('later')
    expect(threadSplitId(thread('x@y.com'), splits, [])).toBeNull()
  })

  it('moves a sender between splits, and says when an earlier split still claims them', () => {
    const splits = [split('a', 0, { keywords: ['acme'] }), split('b', 1, { senders: ['ana@acme.com'] }), split('c', 2, { categories: ['receipt'] })]
    const moved = moveSenderToSplit(splits, 'ana@acme.com', 'c')
    expect(moved.splits.map((s) => s.filter.senders)).toEqual([[], [], ['ana@acme.com']])
    // "acme" is in the address, so a's keyword still claims her mail.
    expect(moved.shadowedBy?.id).toBe('a')
    expect(moveSenderToSplit(splits, '@beta.io', 'b').shadowedBy).toBeNull()
  })
})
