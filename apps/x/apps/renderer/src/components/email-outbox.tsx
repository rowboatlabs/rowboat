import { createContext, useContext, useEffect, useState } from 'react'
import { CloudOff, Paperclip, PenLine, RotateCw, Trash2, TriangleAlert } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/kit/button'
import { Spinner } from '@/components/kit/page'
import { outboxState, type OutboxItemInfo } from '@/lib/email-outbox'

// The outbox in the email view (2026-12-19, 16:00 IST email cycle): a queued
// message shows in its thread as if sent, with a chip saying what it is
// waiting for and a banner to Retry now, Edit draft or Discard. The Outbox
// view (g o) lists every queued message, new ones included. Core owns the
// queue (knowledge/email/outbox.ts); the view's context carries it here so
// the thread card doesn't need it threaded through every row.

export interface OutboxActions {
  items: OutboxItemInfo[]
  online: boolean
  retry: (queueId: string) => void
  edit: (queueId: string) => void
  discard: (queueId: string) => void
}

export const OutboxContext = createContext<OutboxActions | null>(null)

export function useOutbox(): OutboxActions | null {
  return useContext(OutboxContext)
}

/** navigator.onLine, kept current by the browser's online/offline events. */
export function useOnline(): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === 'undefined' ? true : navigator.onLine !== false))
  useEffect(() => {
    const on = () => setOnline(true)
    const off = () => setOnline(false)
    window.addEventListener('online', on)
    window.addEventListener('offline', off)
    return () => {
      window.removeEventListener('online', on)
      window.removeEventListener('offline', off)
    }
  }, [])
  return online
}

function chipTone(tone: 'pending' | 'waiting' | 'stopped'): string | false {
  return tone === 'waiting' ? 'gmail-outbox-chip-waiting' : tone === 'stopped' && 'gmail-outbox-chip-stopped'
}

function StatusIcon({ tone, sending }: { tone: 'pending' | 'waiting' | 'stopped'; sending: boolean }) {
  if (sending) return <Spinner size="sm" />
  if (tone === 'stopped') return <TriangleAlert className="size-3.5 shrink-0" />
  return <CloudOff className="size-3.5 shrink-0" />
}

/** The banner's actions: Retry now, Edit draft, Discard. */
export function OutboxBanner({ item, online, onRetry, onEdit, onDiscard }: {
  item: OutboxItemInfo
  online: boolean
  onRetry: () => void
  onEdit: () => void
  onDiscard: () => void
}) {
  const state = outboxState(item, online)
  const busy = item.status === 'sending'
  return (
    <div className={cn('gmail-outbox-banner', state.tone === 'stopped' && 'gmail-outbox-banner-stopped')} role="status">
      <StatusIcon tone={state.tone} sending={busy} />
      <span className="min-w-0 flex-1">{state.detail}</span>
      {!busy && (
        <>
          <Button type="button" size="xs" disabled={!state.canRetry} onClick={onRetry}>
            <RotateCw className="size-3.5" />{item.lastErrorKind === 'ambiguous' && item.status === 'failed' ? 'Send anyway' : 'Retry now'}
          </Button>
          <Button type="button" variant="outline" size="xs" onClick={onEdit}><PenLine className="size-3.5" />Edit draft</Button>
          <Button type="button" variant="ghost" size="xs" onClick={onDiscard}><Trash2 className="size-3.5" />Discard</Button>
        </>
      )}
    </div>
  )
}

/** A queued message in its thread: shown as sent, with its status chip and banner. */
export function OutboxMessageCard({ item }: { item: OutboxItemInfo }) {
  const outbox = useOutbox()
  if (!outbox) return null
  const state = outboxState(item, outbox.online)
  return (
    <div className="gmail-message gmail-message-expanded gmail-message-outbox" data-outbox-id={item.queueId}>
      <div className="gmail-message-avatar gmail-message-avatar-self">Me</div>
      <div className="gmail-message-main">
        <div className="gmail-message-meta">
          <div className="gmail-message-from"><strong>Me</strong><span>to {item.to}</span></div>
          <span className={cn('gmail-outbox-chip', chipTone(state.tone))}>
            <StatusIcon tone={state.tone} sending={item.status === 'sending'} />{state.chip}
          </span>
        </div>
        <div className="gmail-outbox-body">{item.bodyText}</div>
        {item.attachmentCount > 0 && (
          <div className="gmail-outbox-attachments"><Paperclip size={12} />{item.attachmentCount} attachment{item.attachmentCount === 1 ? '' : 's'}</div>
        )}
        <OutboxBanner
          item={item}
          online={outbox.online}
          onRetry={() => outbox.retry(item.queueId)}
          onEdit={() => outbox.edit(item.queueId)}
          onDiscard={() => outbox.discard(item.queueId)}
        />
      </div>
    </div>
  )
}

/** The Outbox view (g o): every queued message, oldest first. */
export function OutboxList({ onRetryAll }: { onRetryAll: () => void }) {
  const outbox = useOutbox()
  if (!outbox) return null
  const { items, online } = outbox
  return (
    <div className="gmail-list" aria-label="Outbox">
      <section className="gmail-section">
        <div className="gmail-list-header">
          <span>Outbox{online ? '' : ' · Offline'}</span>
          <span className="flex items-center gap-2">
            {items.length} message{items.length === 1 ? '' : 's'}
            {items.some((i) => i.status !== 'sending') && (
              <Button type="button" variant="outline" size="xs" onClick={onRetryAll}><RotateCw className="size-3.5" />Retry all</Button>
            )}
          </span>
        </div>
        {items.length === 0 && (
          <div className="gmail-caughtup">Nothing waiting to send. Messages sent while offline wait here until the network is back.</div>
        )}
        {items.map((item) => {
          const state = outboxState(item, online)
          return (
            <div key={item.queueId} className="gmail-outbox-row" data-outbox-id={item.queueId}>
              <div className="gmail-outbox-row-head">
                <strong className="min-w-0 truncate">{item.subject || '(No subject)'}</strong>
                <span className={cn('gmail-outbox-chip', chipTone(state.tone))}>
                  <StatusIcon tone={state.tone} sending={item.status === 'sending'} />{state.chip}
                </span>
              </div>
              <div className="gmail-outbox-row-to">to {item.to}{item.attachmentCount > 0 ? ` · ${item.attachmentCount} attachment${item.attachmentCount === 1 ? '' : 's'}` : ''}</div>
              <div className="gmail-outbox-row-snippet">{item.bodyText}</div>
              <OutboxBanner
                item={item}
                online={online}
                onRetry={() => outbox.retry(item.queueId)}
                onEdit={() => outbox.edit(item.queueId)}
                onDiscard={() => outbox.discard(item.queueId)}
              />
            </div>
          )
        })}
      </section>
    </div>
  )
}
