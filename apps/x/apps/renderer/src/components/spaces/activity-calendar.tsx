import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import FullCalendar from '@fullcalendar/react'
import type { CalendarRef, DatesSetInfo, DayCellInfo, EventClickInfo, EventDisplayInfo } from '@fullcalendar/react'
import './space-calendar-view.css'
import { CalendarDays, ChevronLeft, ChevronRight, ListFilter, MessageSquare } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/kit/popover'
import { Segmented } from '@/components/kit/segmented'
import { ErrorState, Page, SectionTitle, Spinner } from '@/components/kit/page'
import { EventSummary } from '@/components/spaces/calendar-card'
import { SpaceMembersProvider } from '@/components/spaces/member-text'
import { NO_END_MINUTES, PLUGINS, SIDE_BY_SIDE_MAX, getCalendarViews, VIEW_KEY, beside, storedView, type GridView } from '@/components/spaces/calendar-grid'
import { EventBlock } from '@/components/spaces/space-calendar-view'
import { useOrgRoster } from '@/hooks/use-space-members'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { gridEvents, reconcileCalendarAcross, useCalendarEntriesAcross } from '@/lib/spaces-calendar'
import { memberLabel } from '@/lib/spaces-direct'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// One calendar across the server: the Activity page's Calendar tab
// (2026-12-19, Arjun in rowboat, "common cal and tasks": "a common calendar…
// which shows calendar and tasks across all channels", and "everything for
// calendar"). Every event of every space you are in, on the same grid a
// space's own Calendar tab draws (space-calendar-view.tsx), read in one ask
// (harbor allCalendarEntries). It shows everything, not only what tags you: a
// calendar of only your own events would be nearly empty.
//
// It reads and opens; it does not write. An event belongs to a space, and
// here no space is implied, so adding, moving and editing stay in the event's
// own calendar, one click away ("Open in #launch"). Rejected for now: writing
// from here with a channel picker, until someone asks for it.

type Entry = spaces.CalendarEntry
interface Details { entry: Entry; occurrence?: spaces.CalendarOccurrence; rect: DOMRect }
/** A space this client holds no live frames for changes unseen, and so does any space while the socket is down: ask again this often while the tab shows. */
const REFRESH_MS = 60_000

export function ActivityCalendar({ org, active = true, tabs, onOpenEntry, onOpenThread }: {
    org: OrgWithSpaces
    /** False while kept mounted but hidden: nothing is asked. */
    active?: boolean
    /** The Activity page's tabs (ActivityTabs). */
    tabs?: ReactNode
    /** The event in its own space's Calendar tab, where it is changed. */
    onOpenEntry: (spaceId: string, entryId: string) => void
    onOpenThread: (spaceId: string, rootMessageId: string) => void
}) {
    const { t, intlLocale } = useI18n()
    const calendar = useRef<CalendarRef>(null)
    // The spaces Harbor answers for: the ones you are in, direct messages too, less the archived (harbor Calendar.everywhere).
    const spaceIds = useMemo(() => [...org.spaces.filter((s) => !s.archived), ...org.directs].map((s) => s.id), [org.spaces, org.directs])
    const directs = useMemo(() => new Set(org.directs.map((s) => s.id)), [org.directs])
    const entries = useCalendarEntriesAcross(org.id, spaceIds)
    const spaceNames = useSpaceNames(org.id)
    const roster = useOrgRoster(org.id, useMemo(() => org.spaces.map((s) => s.id), [org.spaces]))
    const memberNames = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    const [view, setView] = useState<GridView>(storedView)
    const [title, setTitle] = useState('')
    const [range, setRange] = useState<{ start: Date; end: Date } | null>(null)
    const [loaded, setLoaded] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const [chosen, setChosen] = useState<string[]>([])
    const [details, setDetails] = useState<Details | null>(null)

    const labelOf = useCallback((spaceId: string) => {
        const name = spaceNames.get(spaceId) ?? 'A space'
        return directs.has(spaceId) ? name : `#${name}`
    }, [spaceNames, directs])

    // --- reading -----------------------------------------------------------------
    const load = useCallback((from: Date, to: Date) => {
        const askedAt = new Date().toISOString()
        window.ipc.invoke('spaces:allCalendar', { orgId: org.id, from: from.toISOString(), to: to.toISOString() }).then(
            (read) => { reconcileCalendarAcross(org.id, spaceIds, from, to, askedAt, read.entries); setLoaded(true); setError(null) },
            // An older Harbor has no such read: say so in place, with what the spaces' own calendars already put in the store still drawn.
            (err: unknown) => { setLoaded(true); setError(err instanceof Error ? err.message : t('calendar.loadFailed')) },
        )
    }, [org.id, spaceIds])
    useEffect(() => {
        if (!active || !range) return
        load(range.start, range.end)
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') load(range.start, range.end)
        }, REFRESH_MS)
        return () => clearInterval(timer)
    }, [active, range, load])

    const inRange = useMemo(() => (range ? gridEvents(entries, range.start, range.end) : []), [entries, range])
    // The spaces to narrow to: the ones with something on these dates, and any already picked.
    const options = useMemo(() => {
        const has = new Set(inRange.map((e) => e.extendedProps.entry.spaceId))
        return spaceIds.filter((id) => has.has(id) || chosen.includes(id))
    }, [inRange, spaceIds, chosen])
    const events = useMemo(() => (chosen.length === 0 ? inRange : inRange.filter((e) => chosen.includes(e.extendedProps.entry.spaceId))), [inRange, chosen])

    const onDatesSet = (info: DatesSetInfo) => {
        const mid = new Date((info.start.getTime() + info.end.getTime()) / 2)
        const localizedTitle = info.view.type === 'dayGridMonth'
            ? new Intl.DateTimeFormat(intlLocale, { year: 'numeric', month: 'long' }).format(mid)
            : info.view.type === 'timeGridDay'
                ? new Intl.DateTimeFormat(intlLocale, { year: 'numeric', month: 'long', day: 'numeric', weekday: 'short' }).format(info.start)
                : `${new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric' }).format(info.start)} – ${new Intl.DateTimeFormat(intlLocale, { month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(info.end.getTime() - 1))}`
        setTitle(localizedTitle)
        setRange((current) => (current && current.start.getTime() === info.start.getTime() && current.end.getTime() === info.end.getTime() ? current : { start: info.start, end: info.end }))
    }
    const chooseView = (next: GridView) => {
        setView(next)
        calendar.current?.getApi().changeView(next)
        // The space calendars' own key: someone who plans by week opens every calendar by week.
        try { localStorage.setItem(VIEW_KEY, next) } catch { /* storage is off: the choice lasts the session */ }
    }
    const onEventClick = (info: EventClickInfo) => {
        info.jsEvent.preventDefault()
        const props = info.event.extendedProps as { entry: Entry; occurrence: spaces.CalendarOccurrence }
        setDetails({ entry: props.entry, occurrence: props.occurrence, rect: beside(info.el.getBoundingClientRect(), info.jsEvent.clientX) })
    }

    // The popover shows the entry as the store has it now.
    const shown = details ? entries.find((e) => e.id === details.entry.id) ?? details.entry : null
    const anchor = useMemo(() => ({ current: { getBoundingClientRect: () => details?.rect ?? new DOMRect() } }), [details])

    return (
        <Page label={t('tabs.activity')} title={t('tabs.activity')} tabs={tabs} className="space-calendar" body="fill"
            description="Events in every space you are in."
            toolbar={<>
                <Button variant="outline" size="sm" onClick={() => calendar.current?.getApi().today()}>{t('time.today')}</Button>
                <div className="flex items-center">
                    <IconButton variant="ghost" size="lg" label={t('common.previous')} onClick={() => calendar.current?.getApi().prev()}><ChevronLeft className="size-[18px]" /></IconButton>
                    <IconButton variant="ghost" size="lg" label={t('common.next')} onClick={() => calendar.current?.getApi().next()}><ChevronRight className="size-[18px]" /></IconButton>
                </div>
                <SectionTitle aria-live="polite" className="truncate">{title}</SectionTitle>
                {!loaded && <Spinner size="sm" label={t('common.loading')} className="text-muted-foreground" />}
                <div className="min-w-0 flex-1" />
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button type="button" size="sm" variant="ghost" aria-pressed={chosen.length > 0} aria-label={chosen.length ? t('calendar.spacesChosenAria', { count: chosen.length }) : t('sidebar.spaces')}>
                            <ListFilter className="size-3.5" />{t('sidebar.spaces')}{chosen.length > 0 && <span className="tabular-nums text-muted-foreground">{chosen.length}</span>}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="max-h-80 min-w-48 overflow-y-auto">
                        {options.length === 0 && <DropdownMenuItem disabled>{t('calendar.nothingOnDates')}</DropdownMenuItem>}
                        {/* The menu stays open so several can be picked in one go. */}
                        {options.map((id) => <DropdownMenuCheckboxItem key={id} checked={chosen.includes(id)}
                            onCheckedChange={() => setChosen((now) => (now.includes(id) ? now.filter((x) => x !== id) : [...now, id]))} onSelect={(event) => event.preventDefault()}>
                            {labelOf(id)}
                        </DropdownMenuCheckboxItem>)}
                        {chosen.length > 0 && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={() => setChosen([])}>{t('calendar.showEverySpace')}</DropdownMenuItem>
                        </>}
                    </DropdownMenuContent>
                </DropdownMenu>
                <Segmented label={t('calendar.view')} value={view} options={getCalendarViews()} onChange={chooseView} />
            </>}>
            {error && <ErrorState title={t('calendar.loadFailed')} onRetry={() => { if (range) load(range.start, range.end) }}>{error}</ErrorState>}
            <SpaceMembersProvider members={memberNames} spaceNames={spaceNames}>
                <div className="min-h-0 flex-1">
                    <FullCalendar
                        ref={calendar}
                        plugins={PLUGINS}
                        initialView={view}
                        headerToolbar={false}
                        height="100%"
                        events={events}
                        eventContent={(info: EventDisplayInfo) => <EventBlock info={info} />}
                        eventClass={(info: EventDisplayInfo) => {
                            const entry = (info.event.extendedProps as { entry?: Entry }).entry
                            return cn('space-calendar-block', info.event.allDay ? 'is-all-day' : 'is-timed', entry && !entry.allDay && !entry.end && 'is-start-only', info.isPast && 'is-past', info.view?.type === 'dayGridMonth' && 'in-month')
                        }}
                        dayCellTopContent={(info: DayCellInfo) => <span className={cn('space-calendar-day-number', info.isToday && 'is-today', info.isOther && 'is-other')}>{info.dayNumberText}</span>}
                        dayHeaderInnerClass="space-calendar-day-name"
                    dayHeaderContent={(info) => {
                        const weekday = new Intl.DateTimeFormat(intlLocale, { weekday: 'short' }).format(info.date)
                        if (info.view.type === 'dayGridMonth') return weekday
                        const day = new Intl.DateTimeFormat(intlLocale, { month: 'numeric', day: 'numeric' }).format(info.date)
                        return `${weekday} ${day}`
                    }}
                        moreLinkClass="space-calendar-more"
                        defaultTimedEventDuration={{ minutes: NO_END_MINUTES }}
                        eventMaxStack={SIDE_BY_SIDE_MAX}
                        datesSet={onDatesSet}
                        nowIndicator
                        dayMaxEvents
                        scrollTime="08:00:00"
                        eventClick={onEventClick}
                    />
                </div>

                <Popover open={shown !== null} onOpenChange={(open) => { if (!open) setDetails(null) }}>
                    <PopoverAnchor virtualRef={anchor} />
                    {shown && (
                        <PopoverContent side="right" align="start" collisionPadding={12} className="w-[340px] rounded-xl p-4" aria-label={shown.title}>
                            {/* Which space it is in comes first: here, unlike in a space's own calendar, that is not known. */}
                            <p className="mb-2 truncate text-sm font-medium text-muted-foreground">{labelOf(shown.spaceId)}</p>
                            <EventSummary entry={shown} {...(details?.occurrence && shown.recurrence ? { occurrence: details.occurrence } : {})} />
                            <p className="mt-3 text-sm text-muted-foreground">{t('calendar.addedBy', { name: memberNames.get(shown.createdBy.memberId) ?? shown.createdBy.memberId })}</p>
                            {!shown.deletedAt && (
                                <div className="mt-3 flex flex-col gap-1.5">
                                    <Button variant="outline" size="sm" className="w-full justify-center" onClick={() => { setDetails(null); onOpenEntry(shown.spaceId, shown.id) }}>
                                        <CalendarDays className="size-3.5" />{t('calendar.openIn', { place: labelOf(shown.spaceId) })}
                                    </Button>
                                    {shown.threadRoot && (
                                        <Button variant="ghost" size="sm" className="w-full justify-center" onClick={() => { const root = shown.threadRoot!; setDetails(null); onOpenThread(shown.spaceId, root) }}>
                                            <MessageSquare className="size-3.5" />{t('calendar.openThread')}
                                        </Button>
                                    )}
                                </div>
                            )}
                        </PopoverContent>
                    )}
                </Popover>
            </SpaceMembersProvider>
        </Page>
    )
}
