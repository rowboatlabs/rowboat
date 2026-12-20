import { useMemo, useState } from 'react'
import { AlarmClock, AlarmClockOff } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { Command, CommandItem, CommandList } from '@/components/kit/command'
import { Input } from '@/components/kit/input'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Keys } from '@/components/keys'
import { Switch } from '@/components/kit/switch'
import { formatSnoozeTime, parseCustomSnooze, snoozeOptions, toDateTimeLocal, type SnoozeOption } from '@/lib/email-snooze'

// The `h` picker (2026-12-18, Superhuman-style snooze): quick picks, chosen
// with ↑/↓ and Enter (the kit's Command) or their number key, and a custom
// date and time. On a snoozed thread it also offers to wake it now.
type PickerProps = {
  /** Set when the thread is already snoozed (the Snoozed view). */
  snoozedUntil?: string | null
  /** The same picker for another "when" (schedule send, 2026-12-18): its title, picks and button. */
  title?: string
  optionsFor?: (now: Date) => SnoozeOption[]
  submitLabel?: string
  /** Follow-up reminders (2026-12-19) reuse it: the title over a set time, and the row that clears it. */
  currentPrefix?: string
  clearLabel?: string
  /** Extra controls under the custom time (the reminder's "only if no reply"). */
  children?: React.ReactNode
  onPick: (until: Date) => void
  onUnsnooze?: () => void
}

export function SnoozePicker({ open, onOpenChange, ...props }: PickerProps & {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="sm"
        aria-describedby={undefined}
        className="font-sans"
        // Keys stay in here: a composer around this picker (schedule send) sends on Mod+Enter.
        onKeyDown={(event) => event.stopPropagation()}
      >
        {/* Dialog content unmounts on close, so each open starts fresh. */}
        <PickerBody {...props} />
      </DialogContent>
    </Dialog>
  )
}

function PickerBody({
  snoozedUntil, title = 'Snooze until…', optionsFor = snoozeOptions, submitLabel = 'Snooze',
  currentPrefix = 'Snoozed until', clearLabel = 'Unsnooze now', children, onPick, onUnsnooze,
}: PickerProps) {
  // "Now" is fixed for as long as the picker is open, so the list holds still.
  const [now] = useState(() => new Date())
  const [custom, setCustom] = useState(() => toDateTimeLocal(new Date(now.getTime() + 60 * 60 * 1000)))

  const options = useMemo(() => optionsFor(now), [now, optionsFor])
  const customDate = parseCustomSnooze(custom, now)
  const rows = options.length + (onUnsnooze ? 1 : 0)

  const choose = (index: number) => {
    if (index < options.length) onPick(options[index].until)
    else onUnsnooze?.()
  }

  // ↑/↓ and Enter come from Command; the number keys pick directly.
  const onKeyDown = (event: React.KeyboardEvent) => {
    if (event.target instanceof HTMLInputElement) return
    if (/^[1-9]$/.test(event.key) && Number(event.key) <= rows) {
      event.preventDefault()
      choose(Number(event.key) - 1)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <DialogTitle className="text-lg font-semibold">
        {snoozedUntil ? `${currentPrefix} ${formatSnoozeTime(new Date(snoozedUntil), now)}` : title}
      </DialogTitle>
      {/* Focusable, so the dialog focuses it on open (the first thing it can) and
          the arrows and number keys work at once; no autoFocus, so the dialog
          still knows what had focus before and gives it back on close. */}
      <Command
        tabIndex={0}
        label={title.replace(/…$/, '')}
        onKeyDown={onKeyDown}
        className="h-auto bg-transparent outline-none"
      >
        <CommandList>
          {options.map((option, index) => (
            <CommandItem key={option.id} value={option.id} onSelect={() => choose(index)} className="h-9 gap-3 text-sm">
              <AlarmClock className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">{option.label}</span>
              <span className="text-xs text-muted-foreground">{formatSnoozeTime(option.until, now)}</span>
              <Keys keys={[String(index + 1)]} />
            </CommandItem>
          ))}
          {onUnsnooze && (
            <CommandItem value="unsnooze" onSelect={() => choose(options.length)} className="h-9 gap-3 text-sm">
              <AlarmClockOff className="size-4 shrink-0 text-muted-foreground" />
              <span className="flex-1 truncate">{clearLabel}</span>
              <Keys keys={[String(options.length + 1)]} />
            </CommandItem>
          )}
        </CommandList>
      </Command>
      <form
        className="flex items-center gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (customDate) onPick(customDate)
        }}
      >
        <Input
          type="datetime-local"
          aria-label="Custom time"
          value={custom}
          min={toDateTimeLocal(now)}
          onChange={(event) => setCustom(event.target.value)}
          className="flex-1"
        />
        <Button type="submit" size="sm" disabled={!customDate}>{submitLabel}</Button>
      </form>
      {children}
    </div>
  )
}

/**
 * Under the reminder picker (2026-12-19): on, the reminder only comes if
 * nobody else writes first (Superhuman's "if no reply"); off, it always does.
 */
export function ReminderTriggerToggle({ trigger, onChange }: {
  trigger: 'no_reply' | 'always'
  onChange: (trigger: 'no_reply' | 'always') => void
}) {
  return (
    <label className="flex items-center justify-between gap-3 text-sm">
      <span>
        Only if no one replies
        <span className="block text-xs text-muted-foreground">
          {trigger === 'no_reply' ? 'A reply from anyone else cancels it.' : 'It comes back whatever happens.'}
        </span>
      </span>
      <Switch
        aria-label="Only if no one replies"
        checked={trigger === 'no_reply'}
        onCheckedChange={(on) => onChange(on ? 'no_reply' : 'always')}
      />
    </label>
  )
}
