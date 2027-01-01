import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { Check, Pause, Pencil, Play, Plus, X } from 'lucide-react'
import {
  DAILY_EXTENSION, MAX_DAILY_LIMIT, type BackgroundUsage, type UsageCommand, type UsageKind,
} from '@x/shared/dist/background-usage.js'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Input } from '@/components/kit/input'
import { ErrorState, LoadingState } from '@/components/kit/page'
import { SettingsSection } from '@/components/kit/settings'
import { reasonOf } from '@/lib/say-failed'
import { cn } from '@/lib/utils'

type PanelState = { usage?: BackgroundUsage, busy?: boolean, error?: string }
type Controls = {
  usage: BackgroundUsage
  send: (command: UsageCommand) => Promise<boolean>
  disabled: boolean
}

function useBackgroundUsage() {
  const [state, setState] = useState<PanelState>({})
  const request = useRef(0)
  const timer = useRef<number>(undefined)

  const send = useCallback(async (command: UsageCommand) => {
    // 2027-01-01, background usage: a slow poll must never undo a newer pause or limit change.
    window.clearTimeout(timer.current)
    const id = ++request.current
    if (command.type !== 'status') setState(previous => ({ ...previous, busy: true }))
    try {
      const usage = await window.ipc.invoke('usage:background', command)
      if (id !== request.current) return false
      setState({ usage })
      return true
    } catch (error) {
      if (id === request.current) setState(({ usage }) => ({ usage, error: reasonOf(error) }))
      return false
    }
  }, [])

  useEffect(() => {
    if (state.busy || state.error !== undefined) return
    timer.current = window.setTimeout(() => void send({ type: 'status' }), state.usage ? 3000 : 0)
    return () => window.clearTimeout(timer.current)
  }, [state, send])

  return { ...state, send }
}

const tasks: { kind: UsageKind, label: string, color: string }[] = [
  { kind: 'classifier', label: 'Email classification', color: 'bg-chart-1' },
  { kind: 'graph', label: 'Knowledge graph', color: 'bg-chart-5' },
]
const { format } = new Intl.NumberFormat('en-US')
const unavailable = <span><span aria-hidden>—</span><span className="sr-only">Unavailable</span></span>

function TokenBreakdown({ usage }: { usage: BackgroundUsage }) {
  const { byKind, used, limit, extra } = usage
  const maximum = limit ? limit + extra : 0
  const unknown = byKind.classifier.unknown + byKind.graph.unknown
  const noReports = unknown > 0 && unknown === byKind.classifier.calls + byKind.graph.calls
  const series = tasks.map(task => {
    const row = byKind[task.kind]
    const tokens = row.total
    const missing = row.unknown > 0 && row.unknown === row.calls
    const hasSplit = !row.incompleteSplit && !missing && row.input + row.output === tokens
    return { ...task, ...row, tokens, missing, hasSplit }
  })

  return (
    <div className="space-y-3 tabular-nums">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <div className="flex flex-wrap items-baseline gap-x-2">
          <span className="text-3xl font-semibold tracking-tight">{noReports ? unavailable : format(used)}</span>
          <span className="text-base text-ink-secondary">
            {maximum > 0 && <>of {format(maximum)} </>}tokens today
          </span>
        </div>
        {maximum > 0 && !noReports && (
          <span className={cn('text-sm font-medium', used >= maximum ? 'text-warning' : 'text-muted-foreground')}>
            {format(Math.floor(100 * used / maximum))}%
          </span>
        )}
      </div>
      <div className="flex h-2 overflow-hidden rounded-full bg-muted" aria-hidden>
        {series.map(({ kind, tokens, color }) => (
          <div key={kind} className={cn('motion-safe:transition-[width] motion-safe:duration-200', color)}
            style={{ width: `${100 * tokens / Math.max(maximum, used, 1)}%` }} />
        ))}
      </div>
      <table className="w-full text-right text-sm" aria-label="Today's background AI usage by task">
        <thead className="text-xs text-muted-foreground">
          <tr className="[&>th]:pb-1 [&>th]:font-normal">
            <th scope="col" className="text-left">Task</th>
            <th scope="col">Calls</th>
            <th scope="col" className="hidden @[480px]:table-cell">Input</th>
            <th scope="col" className="hidden @[480px]:table-cell">Output</th>
            <th scope="col">Tokens</th>
          </tr>
        </thead>
        <tbody>
          {series.map(row => (
            <tr key={row.kind} className="[&>td]:py-1 [&>td]:pl-2">
              <th scope="row" className="py-1 text-left font-normal">
                <span className="flex items-center gap-2">
                  <span aria-hidden className={cn('size-2 shrink-0 rounded-full', row.color)} />
                  {row.label}
                </span>
              </th>
              <td className="text-ink-secondary">{format(row.calls)}</td>
              <td className="hidden text-ink-secondary @[480px]:table-cell">{row.hasSplit ? format(row.input) : unavailable}</td>
              <td className="hidden text-ink-secondary @[480px]:table-cell">{row.hasSplit ? format(row.output) : unavailable}</td>
              <td className="font-medium">{row.missing ? unavailable : format(row.tokens)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {unknown > 0 && (
        <p className="text-sm text-warning">
          Your provider did not report usage for {format(unknown)} {unknown === 1 ? 'call' : 'calls'}. Those tokens are excluded from the limit.
        </p>
      )}
    </div>
  )
}

function DailyLimit({ usage: { limit, extra }, send, disabled }: Controls) {
  const [draft, setDraft] = useState<string | null>(null)
  const id = useId()
  const edit = useRef<HTMLButtonElement>(null)
  const valid = draft !== null && /^\d+$/.test(draft) && Number(draft) <= MAX_DAILY_LIMIT

  function closeEditor() {
    setDraft(null)
    requestAnimationFrame(() => edit.current?.focus())
  }

  return (
    <form className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t pt-3"
      data-editing-usage-limit={draft !== null || undefined}
      onKeyDown={event => {
        if (event.key === 'Escape' && draft !== null) {
          event.preventDefault()
          event.stopPropagation()
          closeEditor()
        }
      }}
      onSubmit={async event => {
        event.preventDefault()
        if (valid && !disabled && await send({ type: 'setLimit', limit: Number(draft) })) closeEditor()
      }}>
      <span className="text-sm font-medium">Daily token limit</span>
      {draft === null ? (
        <div className="flex flex-wrap items-center gap-2 text-sm tabular-nums">
          <span>{limit ? format(limit) : 'Unlimited'}</span>
          {extra > 0 && <span className="text-success">+{format(extra)} today</span>}
          <IconButton ref={edit} label="Edit limit" tooltip="Edit limit" disabled={disabled} onClick={() => setDraft(String(limit))}>
            <Pencil aria-hidden />
          </IconButton>
        </div>
      ) : (
        <>
          <div className="flex items-center gap-1">
            <Input size="sm" className="w-28 tabular-nums" autoFocus aria-label="Daily token limit" aria-describedby={id}
              type="text" inputMode="numeric" value={draft} readOnly={disabled} aria-invalid={!valid}
              onFocus={event => event.target.select()}
              onChange={event => setDraft(event.target.value.trim())} />
            <IconButton label="Save limit" tooltip="Save limit" variant="default" type="submit" disabled={!valid || disabled}>
              <Check aria-hidden />
            </IconButton>
            <IconButton label="Cancel edit" tooltip="Cancel edit" onClick={closeEditor}>
              <X aria-hidden />
            </IconButton>
          </div>
          <p id={id} className={cn('w-full text-sm', valid ? 'text-muted-foreground' : 'text-destructive')}>
            {valid ? 'Enter 0 for unlimited usage.' : `Enter a whole number from 0 to ${format(MAX_DAILY_LIMIT)}.`}
            {extra > 0 && " Changing this limit clears today's extra tokens."}
          </p>
        </>
      )}
    </form>
  )
}

function UsageControls({ usage: { paused, day }, send, disabled }: Controls) {
  const limited = paused === 'limit'
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <Badge role="status" size="lg" variant={paused ? 'warning' : 'success'}>
          {limited ? 'Limit reached' : paused ? 'Paused' : 'Enabled'}
        </Badge>
        <time dateTime={day} className="text-sm text-muted-foreground">{day}</time>
      </div>
      {limited ? (
        <Button size="sm" disabled={disabled} onClick={() => void send({ type: 'extend' })}>
          <Plus aria-hidden /> Add {format(DAILY_EXTENSION)} today
        </Button>
      ) : paused ? (
        <Button size="sm" disabled={disabled} onClick={() => void send({ type: 'resume' })}>
          <Play aria-hidden /> Resume
        </Button>
      ) : (
        <Button variant="outline" size="sm" disabled={disabled} onClick={() => void send({ type: 'pause' })}>
          <Pause aria-hidden /> Pause
        </Button>
      )}
    </div>
  )
}

export function BackgroundUsagePanel() {
  const { usage, busy, error, send } = useBackgroundUsage()
  const disabled = !!busy || error !== undefined
  const retry = error !== undefined && (
    <ErrorState title="Could not update background usage" size="sm" retryLabel="Refresh"
      onRetry={() => void send({ type: 'status' })}>
      {error}
    </ErrorState>
  )
  if (!usage) return retry || <LoadingState size="sm" label="Loading background usage…" />

  return (
    <SettingsSection title="Background AI usage"
      description="Tokens reported for email classification, note creation and curation.">
      <Card size="lg" className="@container space-y-3">
        {retry}
        <UsageControls usage={usage} send={send} disabled={disabled} />
        <TokenBreakdown usage={usage} />
        <DailyLimit usage={usage} send={send} disabled={disabled} />
      </Card>
      <p className="text-sm text-muted-foreground">
        At the limit, new tasks wait until midnight on the host. Running tasks can exceed the limit.
        Chat, email sync and other AI features keep running.
      </p>
    </SettingsSection>
  )
}
