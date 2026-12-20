import { describe, expect, it } from 'vitest'
import { outboxForThread, outboxState, sentSince, type OutboxItemInfo } from './email-outbox'

const NOW = new Date('2026-12-19T10:30:00')
const item = (over: Partial<OutboxItemInfo> = {}): OutboxItemInfo => ({
  queueId: 'q1', threadId: 't1', to: 'priya@acme.com', subject: 'Re: plan', bodyHtml: '<p>Hi</p>', bodyText: 'Hi',
  attachmentCount: 0, queuedAt: NOW.toISOString(), attempts: 1, status: 'queued', nextAttemptAt: NOW.toISOString(), ...over,
})

describe('outboxState', () => {
  it('says Sending… mid-send, with no retry', () => {
    expect(outboxState(item({ status: 'sending' }), true, NOW)).toMatchObject({ chip: 'Sending…', canRetry: false, tone: 'pending' })
  })
  it('says Queued (offline) and waits for the network while offline', () => {
    const s = outboxState(item({ lastErrorKind: 'offline' }), true, NOW)
    expect(s).toMatchObject({ chip: 'Queued (offline)', detail: 'Queued for sending · Waiting for network', tone: 'waiting' })
    expect(outboxState(item({ lastErrorKind: 'transient' }), false, NOW).chip).toBe('Queued (offline)')
  })
  it('says when a transient failure retries', () => {
    const later = new Date(NOW.getTime() + 60 * 60_000).toISOString()
    expect(outboxState(item({ lastErrorKind: 'transient', lastError: 'Backend Error', nextAttemptAt: later }), true, NOW).detail)
      .toMatch(/^Couldn’t reach the mail server · Retrying /)
    expect(outboxState(item({ lastErrorKind: 'transient', lastError: 'x' }), true, NOW).detail).toMatch(/Retrying now$/)
  })
  it('stops on a refusal with its reason', () => {
    expect(outboxState(item({ status: 'failed', lastErrorKind: 'permanent', lastError: 'Recipient rejected' }), true, NOW))
      .toMatchObject({ chip: 'Not sent', detail: 'Not sent: Recipient rejected', tone: 'stopped', canRetry: true })
  })
  it('holds an item taken out to edit until the edit is sent, retried or discarded', () => {
    expect(outboxState(item({ status: 'editing' }), true, NOW)).toMatchObject({ chip: 'Held for edit', canRetry: true })
  })
  it('warns to check Sent when it may have gone', () => {
    const s = outboxState(item({ status: 'failed', lastErrorKind: 'ambiguous' }), true, NOW)
    expect(s.chip).toBe('May have sent')
    expect(s.detail).toMatch(/Check Sent/)
  })
})

describe('outboxForThread', () => {
  it('keeps only the thread’s items, and none for a new message', () => {
    const items = [item(), item({ queueId: 'q2', threadId: 't2' }), item({ queueId: 'q3', threadId: undefined })]
    expect(outboxForThread(items, 't1').map((i) => i.queueId)).toEqual(['q1'])
    expect(outboxForThread(items, undefined)).toEqual([])
  })
})

describe('sentSince', () => {
  it('reports items the drain loop sent, not ones discarded, failed or being edited', () => {
    const prev = [item(), item({ queueId: 'q2' }), item({ queueId: 'q3', status: 'failed' }), item({ queueId: 'q4', status: 'editing' })]
    expect(sentSince(prev, [], new Set(['q2'])).map((i) => i.queueId)).toEqual(['q1'])
    expect(sentSince(prev, prev, new Set())).toEqual([])
  })
})
