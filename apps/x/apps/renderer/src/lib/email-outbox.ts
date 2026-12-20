// Outbox (2026-12-19, 16:00 IST email cycle: offline resilience). Core keeps
// the queue (knowledge/email/outbox.ts, email_outbox.json) and its drain loop;
// these are the pure rules for what a queued message says about itself, so
// the thread card, the Outbox view and their tests agree.

import { formatSnoozeTime } from './email-snooze'

export type OutboxStatus = 'queued' | 'sending' | 'failed' | 'editing'
export type OutboxErrorKind = 'offline' | 'transient' | 'ambiguous' | 'permanent'

export interface OutboxItemInfo {
  queueId: string
  threadId?: string
  to: string
  cc?: string
  subject: string
  bodyHtml: string
  bodyText: string
  attachmentCount: number
  queuedAt: string
  attempts: number
  lastError?: string
  lastErrorKind?: OutboxErrorKind
  status: OutboxStatus
  nextAttemptAt: string
}

export type OutboxTone = 'pending' | 'waiting' | 'stopped'

export interface OutboxState {
  /** The chip on the message: "Sending…", "Queued (offline)", "Not sent". */
  chip: string
  /** The banner's sentence. */
  detail: string
  tone: OutboxTone
  /** Retry now makes sense (anything not mid-send). */
  canRetry: boolean
}

/** What a queued message says about itself, given whether this machine is online. */
export function outboxState(item: OutboxItemInfo, online: boolean, now: Date = new Date()): OutboxState {
  if (item.status === 'sending') {
    return { chip: 'Sending…', detail: 'Sending now.', tone: 'pending', canRetry: false }
  }
  if (item.status === 'editing') {
    // Held out of the drain loop since Edit draft; the composer may be open or closed.
    return { chip: 'Held for edit', detail: 'Held while you edit. It stays here until you send the edited copy, retry or discard it.', tone: 'stopped', canRetry: true }
  }
  if (item.status === 'failed') {
    if (item.lastErrorKind === 'ambiguous') {
      return {
        chip: 'May have sent',
        detail: 'The connection dropped while sending. Check Sent before you retry, or it may go twice.',
        tone: 'stopped',
        canRetry: true,
      }
    }
    return { chip: 'Not sent', detail: item.lastError ? `Not sent: ${item.lastError}` : 'Not sent.', tone: 'stopped', canRetry: true }
  }
  if (!online || item.lastErrorKind === 'offline') {
    return { chip: 'Queued (offline)', detail: 'Queued for sending · Waiting for network', tone: 'waiting', canRetry: true }
  }
  const next = new Date(item.nextAttemptAt)
  const when = next.getTime() > now.getTime() + 5_000 ? ` · Retrying ${formatSnoozeTime(next, now)}` : ' · Retrying now'
  const why = item.lastErrorKind === 'ambiguous' ? 'Checking whether it went' : item.lastError ? `Couldn’t reach the mail server` : 'Queued for sending'
  return { chip: 'Queued', detail: `${why}${when}`, tone: 'waiting', canRetry: true }
}

/** Queued items for one thread, oldest first (the order they were written). */
export function outboxForThread(items: OutboxItemInfo[], threadId: string | undefined): OutboxItemInfo[] {
  if (!threadId) return []
  return items.filter((i) => i.threadId === threadId)
}

/**
 * Items that left the outbox between two reads without the user discarding
 * them: the drain loop sent them. Used for the "Sent" toast.
 */
export function sentSince(prev: OutboxItemInfo[], next: OutboxItemInfo[], discarded: Set<string>): OutboxItemInfo[] {
  const still = new Set(next.map((i) => i.queueId))
  return prev.filter((i) => !still.has(i.queueId) && !discarded.has(i.queueId) && i.status !== 'failed' && i.status !== 'editing')
}
