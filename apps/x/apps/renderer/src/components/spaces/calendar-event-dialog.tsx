import { useMemo, useState } from 'react'
import { Check, Plus, Trash2, X } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/kit/command'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/kit/select'
import { Switch } from '@/components/kit/switch'
import { Textarea } from '@/components/kit/textarea'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { isDeparted, isRetiredAgent, memberLabel } from '@/lib/spaces-direct'
import { draftTimes, viewerTimeZone, type EventDraft, type RepeatChoice } from '@/lib/spaces-calendar'
import { cn } from '@/lib/utils'
import { Spinner } from '@/components/kit/page'
import { getIntlLocale, t, useI18n } from '@/i18n'

// Creating and changing a calendar event (2026-11-28, harbor spec §7 The
// space calendar): Google Calendar's quick form. A title, when, whether it
// repeats, who it is for, and a description. Tagging anyone but yourself is
// what makes Harbor post the event in the space, so the footer says who will
// be told before the person saves, and says nothing when no one will be.

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday']

function repeatLabels(startDate: string): Array<{ value: RepeatChoice; label: string }> {
    const day = new Date(`${startDate || '2026-01-01'}T12:00:00`)
    return [
        { value: 'none', label: t('calendar.repeatNone') },
        { value: 'daily', label: t('calendar.repeatDaily') },
        { value: 'weekly', label: t('calendar.repeatWeeklyOn', { day: day.toLocaleDateString(getIntlLocale(), { weekday: 'long' }) }) },
        { value: 'weekdays', label: t('calendar.repeatWeekdays') },
        { value: 'monthly', label: t('calendar.repeatMonthlyOn', { day: day.getDate() }) },
    ]
}

function Field({ label, htmlFor, children }: { label: string; htmlFor?: string; children: React.ReactNode }) {
    return (
        <div className="flex flex-col gap-1">
            <label htmlFor={htmlFor} className="text-sm font-medium text-muted-foreground">{label}</label>
            {children}
        </div>
    )
}

/** The members an event is for, as chips, with a picker over the space's roster. */
function AttendeePicker({ orgId, members, value, onChange }: {
    orgId: string
    members: readonly spaces.Member[]
    value: string[]
    onChange: (next: string[]) => void
}) {
    const [query, setQuery] = useState('')
    const { t: tr } = useI18n()
    const byId = useMemo(() => new Map(members.map((m) => [m.id, m])), [members])
    const candidates = useMemo(() => {
        const q = query.trim().toLowerCase()
        // Someone who has left, or a retired agent, cannot be told of anything.
        return members.filter((m) => !isDeparted(m) && !isRetiredAgent(m) && (!q || m.displayName.toLowerCase().includes(q)))
    }, [members, query])
    const toggle = (id: string) => onChange(value.includes(id) ? value.filter((x) => x !== id) : [...value, id])
    return (
        <div className="flex flex-wrap items-center gap-1.5">
            {value.map((id) => {
                const member = byId.get(id)
                const name = member ? memberLabel(member) : id
                return (
                    <span key={id} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 pl-1 pr-1 text-sm">
                        <MemberAvatar orgId={orgId} avatarUrl={member?.avatarUrl} id={id} name={name} size="sm" agent={member?.kind === 'agent'} agentKind={member?.agentKind} />
                        <span className="truncate">{name}</span>
                        <IconButton type="button" label={tr('picker.removeItem', { title: name })} onClick={() => toggle(id)}
                            size="xs" round>
                            <X />
                        </IconButton>
                    </span>
                )
            })}
            <Popover onOpenChange={(open) => { if (!open) setQuery('') }}>
                <PopoverTrigger asChild>
                    <Button type="button" variant="outline" size="sm" pill>
                        <Plus />{tr('calendar.addPeopleOrAgents')}
                    </Button>
                </PopoverTrigger>
                <PopoverContent align="start" className="w-72 rounded-xl p-0">
                    {/* The kit's Command (2026-12-08): arrow keys move through the list and Enter picks, as in every other picker. */}
                    <Command shouldFilter={false} label={tr('calendar.peopleAndAgentsInSpace')}>
                        <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder={tr('picker.searchSpace')} aria-label={tr('picker.searchSpace')} />
                        <CommandList label={tr('calendar.peopleAndAgentsInSpace')} aria-multiselectable="true" className="max-h-60 p-1.5">
                        <CommandEmpty>{tr('picker.noOneMatches')}</CommandEmpty>
                        {candidates.map((m) => {
                            const on = value.includes(m.id)
                            return (
                                <CommandItem key={m.id} value={m.id} aria-checked={on} onSelect={() => toggle(m.id)} className="gap-2 text-base">
                                    <MemberAvatar orgId={orgId} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                                    <span className="min-w-0 flex-1 truncate">{memberLabel(m)}</span>
                                    {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                                    <span className={cn('inline-flex size-4 shrink-0 items-center justify-center rounded-xs border', on ? 'border-foreground bg-foreground text-background' : 'border-border')}>
                                        {on && <Check className="size-3" />}
                                    </span>
                                </CommandItem>
                            )
                        })}
                        </CommandList>
                    </Command>
                </PopoverContent>
            </Popover>
        </div>
    )
}

/**
 * Delete, asked twice: the first click turns the button into the question.
 * Deleting tells everyone the event tags at once, and a repeat goes whole,
 * so a slip is not undone by deleting a message.
 */
export function DeleteEventButton({ repeats, disabled, onDelete }: { repeats: boolean; disabled?: boolean; onDelete: () => void | Promise<void> }) {
    const { t: tr } = useI18n()
    const [asking, setAsking] = useState(false)
    if (!asking) {
        return (
            <Button type="button" variant="destructive-ghost" size="sm" disabled={disabled} onClick={() => setAsking(true)}>
                <Trash2 />{tr('common.delete')}
            </Button>
        )
    }
    return (
        <span className="inline-flex items-center gap-1.5 text-sm">
            <span className="text-muted-foreground">{repeats ? tr('calendar.deleteEveryOccurrence') : tr('calendar.deleteThisEvent')}</span>
            <Button type="button" variant="destructive" size="sm" disabled={disabled} onClick={() => { void onDelete() }}>{tr('common.delete')}</Button>
            <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={() => setAsking(false)}>{tr('calendar.keep')}</Button>
        </span>
    )
}

/** Who saving will tell, in words, or nothing when it tells no one. */
function tellLine(names: string[], spaceLabel: string, editing: boolean): string | null {
    if (names.length === 0) return null
    const who = names.length === 1 ? names[0]! : names.length === 2 ? t('calendar.tellWhoTwo', { a: names[0]!, b: names[1]! }) : t('calendar.tellWhoMore', { a: names[0]!, b: names[1]!, more: names.length - 2 })
    return editing ? t('calendar.tellEdit', { who, place: spaceLabel }) : t('calendar.tellNew', { who, place: spaceLabel })
}

export function CalendarEventDialog({ orgId, spaceLabel, members, selfMemberId, initial, editing, onClose, onSave, onDelete }: {
    orgId: string
    /** "#launch", or the other person's name in a DM. */
    spaceLabel: string
    members: readonly spaces.Member[]
    selfMemberId: string | undefined
    initial: EventDraft
    /** The event being changed; absent for a new one. */
    editing?: spaces.CalendarEntry
    onClose: () => void
    /** Saves; a throw keeps the dialog open with what was typed. */
    onSave: (draft: EventDraft) => Promise<void>
    onDelete?: () => Promise<void>
}) {
    const { t: tr } = useI18n()
    const [draft, setDraft] = useState<EventDraft>(initial)
    const [busy, setBusy] = useState<'save' | 'delete' | null>(null)
    const [error, setError] = useState<string | null>(null)
    const set = (patch: Partial<EventDraft>) => { setDraft((d) => ({ ...d, ...patch })); setError(null) }

    const times = draftTimes(draft, editing)
    const canSave = draft.title.trim().length > 0 && times.ok && busy === null
    const names = useMemo(() => new Map(members.map((m) => [m.id, memberLabel(m)])), [members])
    const told = draft.attendees.filter((id) => id !== selfMemberId).map((id) => names.get(id) ?? id)
    const tell = tellLine(told, spaceLabel, editing !== undefined)

    // Moving the start keeps the event's length, as every calendar does.
    const setStartDate = (startDate: string) => {
        if (!startDate || !draft.startDate) return set({ startDate })
        const shift = Math.round((Date.parse(`${startDate}T00:00:00Z`) - Date.parse(`${draft.startDate}T00:00:00Z`)) / 86_400_000)
        const end = new Date(`${draft.endDate || draft.startDate}T00:00:00Z`)
        end.setUTCDate(end.getUTCDate() + shift)
        set({ startDate, endDate: end.toISOString().slice(0, 10) })
    }

    // An all-day event always has its last day; a timed one has an end only once one is added.
    const showEnd = draft.allDay || draft.hasEnd
    // The end starts an hour after the start as it now stands, not as it was when the dialog opened.
    const addEnd = () => {
        const from = new Date(`${draft.startDate}T${draft.startTime}`)
        if (Number.isNaN(from.getTime())) return set({ hasEnd: true })
        const to = new Date(from.getTime() + 3_600_000)
        const pad = (n: number) => String(n).padStart(2, '0')
        set({ hasEnd: true, endDate: `${to.getFullYear()}-${pad(to.getMonth() + 1)}-${pad(to.getDate())}`, endTime: `${pad(to.getHours())}:${pad(to.getMinutes())}` })
    }

    const run = async (kind: 'save' | 'delete', act: () => Promise<void>) => {
        setBusy(kind)
        setError(null)
        try {
            await act()
            onClose()
        } catch (err) {
            setError(err instanceof Error ? err.message : tr('calendar.saveFailed'))
        } finally {
            setBusy(null)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && busy === null) onClose() }}>
            <DialogContent size="lg">
                <DialogHeader>
                    <DialogTitle>{editing ? tr('calendar.editEvent') : tr('calendar.newEvent')}</DialogTitle>
                    <DialogDescription className="sr-only">{editing ? tr('calendar.editEventDesc') : tr('calendar.newEventDesc', { place: spaceLabel })}</DialogDescription>
                </DialogHeader>
                <form className="flex flex-col gap-3.5" onSubmit={(e) => { e.preventDefault(); if (canSave) void run('save', () => onSave(draft)) }}>
                    <Input autoFocus aria-label={tr('tasks.titleLabel')} value={draft.title} maxLength={200} placeholder={tr('calendar.addTitlePlaceholder')} size="lg" onChange={(e) => set({ title: e.target.value })} />

                    <div className="flex flex-col gap-2">
                        {/* Two rows, start over end: four fields on one line do not fit the dialog, and wrap mid-range.
                            A timed event starts with the first row alone (2026-11-30): most of what goes here is work
                            that begins at a time, and an end is added only when the length is real. */}
                        <div className="grid grid-cols-[auto_auto_auto_1fr] items-center gap-x-2 gap-y-2">
                            <span className="pr-1 text-base text-muted-foreground">{tr('calendar.starts')}</span>
                            <Input type="date" aria-label={tr('calendar.startDateAria')} value={draft.startDate} size="md" className="w-auto" onChange={(e) => setStartDate(e.target.value)} />
                            {draft.allDay ? <span /> : <Input type="time" aria-label={tr('calendar.startTimeAria')} value={draft.startTime} step={300} size="md" className="w-auto" onChange={(e) => set({ startTime: e.target.value })} />}
                            {showEnd ? <span /> : (
                                <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={addEnd}>
                                    <Plus />{tr('calendar.addEndTime')}
                                </Button>
                            )}
                            {showEnd && <>
                                <span className="pr-1 text-base text-muted-foreground">{tr('calendar.ends')}</span>
                                <Input type="date" aria-label={tr('calendar.endDateAria')} value={draft.endDate} min={draft.startDate} size="md" className="w-auto" onChange={(e) => set({ endDate: e.target.value })} />
                                {draft.allDay ? <span /> : <Input type="time" aria-label={tr('calendar.endTimeAria')} value={draft.endTime} step={300} size="md" className="w-auto" onChange={(e) => set({ endTime: e.target.value })} />}
                                {draft.allDay ? <span /> : (
                                    <IconButton type="button" variant="ghost" size="lg" className="justify-self-start" label={tr('calendar.removeEndTime')} tooltip={tr('calendar.removeEndTime')} onClick={() => set({ hasEnd: false })}>
                                        <X className="size-3.5" />
                                    </IconButton>
                                )}
                            </>}
                        </div>
                        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                            <label className="flex cursor-pointer items-center gap-2 text-base">
                                <Switch checked={draft.allDay} onCheckedChange={(allDay) => set({ allDay })} />{tr('calendar.allDay')}
                            </label>
                            <Select value={draft.repeat} onValueChange={(repeat) => set({ repeat: repeat as RepeatChoice })}>
                                <SelectTrigger aria-label={tr('calendar.repeatAria')} size="md" className="w-auto min-w-44"><SelectValue /></SelectTrigger>
                                <SelectContent>
                                    {repeatLabels(draft.startDate).map((option) => <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>)}
                                </SelectContent>
                            </Select>
                            {draft.repeat !== 'none' && (
                                <label className="flex items-center gap-2 text-base text-muted-foreground">
                                    {tr('calendar.untilLower')}
                                    <Input type="date" aria-label={tr('calendar.repeatUntilAria')} value={draft.until} min={draft.startDate} size="md" className="w-auto" onChange={(e) => set({ until: e.target.value })} />
                                </label>
                            )}
                        </div>
                        {!draft.allDay && <p className="text-sm text-muted-foreground">{tr('calendar.timeZoneHint', { tz: viewerTimeZone().replace(/_/g, ' ') })}</p>}
                    </div>

                    <Field label={tr('calendar.forAria')}>
                        <AttendeePicker orgId={orgId} members={members} value={draft.attendees} onChange={(attendees) => set({ attendees })} />
                    </Field>

                    <Field label={tr('tasks.description')} htmlFor="calendar-event-description">
                        <Textarea id="calendar-event-description" value={draft.description} maxLength={4000} rows={3} placeholder={tr('calendar.descPlaceholder')} onChange={(e) => set({ description: e.target.value })} />
                    </Field>

                    {(error ?? (!times.ok && draft.title.trim() ? times.problem : null)) && (
                        <p role="alert" className="text-sm text-destructive">{error ?? (!times.ok ? times.problem : '')}</p>
                    )}
                    {tell && <p className="text-sm text-muted-foreground">{tell}{tr('calendar.nothingSentAtStart')}</p>}

                    <DialogFooter className="items-center gap-2 sm:justify-between">
                        {editing && onDelete ? (
                            <DeleteEventButton repeats={editing.recurrence !== undefined} disabled={busy !== null} onDelete={() => run('delete', onDelete)} />
                        ) : <span />}
                        <div className="flex items-center gap-2">
                            <Button type="button" variant="outline" size="sm" disabled={busy !== null} onClick={onClose}>{tr('common.cancel')}</Button>
                            <Button type="submit" size="sm" disabled={!canSave}>
                                {busy === 'save' && <Spinner size="sm" />}{editing ? tr('common.save') : tr('common.create')}
                            </Button>
                        </div>
                    </DialogFooter>
                </form>
            </DialogContent>
        </Dialog>
    )
}
