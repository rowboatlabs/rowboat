import { CalendarDays, Repeat } from 'lucide-react'
import { spaces } from '@x/shared'
import { TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { MemberAvatar } from '@/components/spaces/atoms'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNav, useSpaceRefs } from '@/components/spaces/space-nav'
import { noteCalendarEntries, useCalendarEntry, viewerTimeZone, withoutEnd } from '@/lib/spaces-calendar'
import { cn } from '@/lib/utils'
import { getIntlLocale, useI18n } from '@/i18n'

// A calendar event as people read it (2026-11-28, harbor spec §7 The space
// calendar): its day as a tile, its title, when, how it repeats, who it is
// for. One summary drawn in two places, the card on the message Harbor
// posted for the event and the popover that opens from the grid, so an event
// looks the same wherever it is met. Times are shown on the reader's own
// clock; the text Harbor wrote on the message names them in the event's zone,
// and is what agents and older clients read instead of this.

type Entry = spaces.CalendarEntry

/** The day an entry first falls on, on the reader's clock. */
function firstDay(entry: Entry): Date {
    return entry.allDay ? new Date(`${entry.start}T12:00:00`) : new Date(entry.start)
}

/** The event's time in words, without its repeat (which has a line of its own), on the reader's clock. */
function eventWhen(entry: Entry): string {
    return spaces.describeCalendarWhen({ allDay: entry.allDay, start: entry.start, ...(entry.end ? { end: entry.end } : {}), timeZone: entry.timeZone }, { timeZone: viewerTimeZone() })
}

function DayTile({ entry, muted }: { entry: Entry; muted: boolean }) {
    const day = firstDay(entry)
    return (
        <div aria-hidden="true" className={cn('flex h-11 w-11 shrink-0 flex-col items-center justify-center overflow-hidden rounded-lg border border-border bg-background', muted && 'opacity-60')}>
            <span className="text-2xs font-semibold uppercase leading-none tracking-wide text-link">{day.toLocaleDateString(getIntlLocale(), { month: 'short' })}</span>
            <span className="mt-0.5 text-lg font-semibold leading-none tabular-nums">{day.getDate()}</span>
        </div>
    )
}

/**
 * Title, time, repeat, description and the members it is for. With an
 * `occurrence`, one turn of a repeat clicked on the grid, the day and time
 * shown are that turn's, not the first's.
 */
export function EventSummary({ entry: whole, occurrence }: { entry: Entry; occurrence?: spaces.CalendarOccurrence }) {
    const names = useMemberNames()
    // One turn of a repeat has the entry's own shape: no end when the entry has none.
    const entry: Entry = occurrence ? { ...withoutEnd(whole), start: occurrence.start, ...(occurrence.end ? { end: occurrence.end } : {}) } : whole
    const { t } = useI18n()
    const cancelled = entry.deletedAt !== undefined
    const repeats = spaces.describeRecurrence(whole)
    return (
        <div className="flex min-w-0 gap-3">
            <DayTile entry={entry} muted={cancelled} />
            <div className="min-w-0 flex-1">
                <div className={cn('text-base font-semibold leading-snug [overflow-wrap:anywhere]', cancelled && 'text-muted-foreground line-through')}>{entry.title}</div>
                <div className="mt-0.5 text-sm leading-snug text-muted-foreground">
                    {cancelled ? <span className="font-medium text-ink-secondary">{t('calendar.cancelledPrefix')}</span> : null}
                    {eventWhen(entry)}
                </div>
                {repeats && !cancelled && (
                    <div className="mt-0.5 flex items-center gap-1 text-sm text-muted-foreground"><Repeat aria-hidden="true" className="size-3 shrink-0" />{t('calendar.repeatsPrefix', { rule: repeats })}</div>
                )}
                {entry.description && !cancelled && (
                    <p className="mt-2 whitespace-pre-wrap text-sm leading-relaxed text-foreground [overflow-wrap:anywhere]">{entry.description}</p>
                )}
                {entry.attendees.length > 0 && (
                    <ul aria-label={t('calendar.forAria')} className="mt-2 flex flex-wrap gap-x-3 gap-y-1">
                        {entry.attendees.map((id) => (
                            <li key={id} className="flex min-w-0 items-center gap-1.5 text-sm">
                                <MemberAvatar id={id} name={names.get(id) ?? id} size="sm" />
                                <span className="truncate">{names.get(id) ?? id}</span>
                            </li>
                        ))}
                    </ul>
                )}
            </div>
        </div>
    )
}

/** The card on the message Harbor posted for an event. It replaces the body, which is the card's text for agents and older clients. */
export function CalendarCard({ entry: posted }: { entry: Entry }) {
    const refs = useSpaceRefs()
    const { t } = useI18n()
    const nav = useSpaceNav()
    // The entry as it stands: a card posted last week shows today's time.
    const entry = useCalendarEntry(refs?.orgId, posted)
    return (
        <Card data-calendar-card variant="soft" size="sm" className="mt-1 w-full max-w-md">
            <EventSummary entry={entry} />
            {nav?.onOpenCalendar && !entry.deletedAt && (
                <TextButton type="button" variant="link" onClick={() => {
                    // The calendar opens on this event's day: it has to know the event before it has asked for any range.
                    if (refs?.orgId) noteCalendarEntries(refs.orgId, entry.spaceId, [entry])
                    nav.onOpenCalendar?.(entry.id)
                }}
                    className="mt-2.5 inline-flex min-h-7 items-center gap-1.5 text-sm font-medium">
                    <CalendarDays aria-hidden="true" className="size-3.5" />{t('calendar.openInCalendar')}
                </TextButton>
            )}
        </Card>
    )
}
