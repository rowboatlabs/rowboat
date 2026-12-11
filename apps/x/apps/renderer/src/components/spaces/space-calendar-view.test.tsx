import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type React from 'react'

// The grid library is stubbed: it draws nothing a test could read in jsdom,
// and what matters here is what the view hands it and does with what it
// hands back. The stub draws each event as a button and keeps the props, so
// a test can drag, stretch and select by calling them.
const grid = vi.hoisted(() => {
    const held = { props: {} as Record<string, unknown>, keep: (props: Record<string, unknown>) => { held.props = props } }
    return held
})
vi.mock('@fullcalendar/react', async () => {
    const { forwardRef, useImperativeHandle } = await import('react')
    const api = { today: vi.fn(), prev: vi.fn(), next: vi.fn(), changeView: vi.fn(), gotoDate: vi.fn(), unselect: vi.fn(), getDate: () => new Date(2026, 11, 1) }
    return {
        default: forwardRef(function FullCalendarStub(props: Record<string, unknown>, ref) {
            grid.keep({ ...props, api })
            useImperativeHandle(ref, () => ({ getApi: () => api }))
            const events = props.events as Array<{ id: string; title: string; start: string; end: string; allDay: boolean; extendedProps: unknown }>
            return (
                <div data-testid="grid">
                    {events.map((event) => (
                        <button key={event.id} type="button" onClick={(e) => (props.eventClick as (info: unknown) => void)({
                            event: { ...event, start: new Date(event.start), end: new Date(event.end) }, el: e.currentTarget, jsEvent: e, view: {},
                        })}>{event.title} @ {event.start}</button>
                    ))}
                </div>
            )
        }),
    }
})
vi.mock('@fullcalendar/react/daygrid', () => ({ default: {} }))
vi.mock('@fullcalendar/react/timegrid', () => ({ default: {} }))
vi.mock('@fullcalendar/react/interaction', () => ({ default: {} }))
vi.mock('@fullcalendar/react/themes/classic', () => ({ default: {} }))
vi.mock('@fullcalendar/react/skeleton.css', () => ({}))
vi.mock('@fullcalendar/react/themes/classic/theme.css', () => ({}))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceLive: () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))

import { toast } from '@/components/kit/toast'
import { resetCalendarStore, withoutEnd } from '@/lib/spaces-calendar'
import { SpaceMembersProvider } from './member-text'
import { SpaceCalendarView } from './space-calendar-view'
import { clearToasts } from '@/test/toast'

// The Calendar tab (2026-11-28): what it reads, draws and writes.

const names = new Map([['arjun', 'Arjun'], ['tushar', 'Tushar'], ['pm', 'OSS PM']])
const members = [...names].map(([id, displayName]) => ({ id, displayName, kind: id === 'pm' ? 'agent' : 'human', role: 'member' }) as spaces.Member)
const space = { id: 'S1', name: 'oss', kind: 'shared' } as spaces.Space
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute)
const entry = (patch: Partial<spaces.CalendarEntry> = {}): spaces.CalendarEntry => ({
    id: '01HZZZZZZZZZZZZZZZZZZZZZZA', spaceId: 'S1', title: 'Roadmap review', allDay: false,
    start: at(1, 15).toISOString(), end: at(1, 16).toISOString(), timeZone: 'UTC', attendees: ['arjun', 'tushar'],
    createdBy: { memberId: 'tushar', actingMode: 'direct' }, createdAt: '2026-11-28T10:00:00.000Z', ...patch,
})

let listed: spaces.CalendarEntry[]
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>): Promise<unknown> => {
    if (channel === 'spaces:listCalendar') return { entries: listed, occurrences: [] }
    if (channel === 'spaces:updateCalendarEntry') {
        // As Harbor answers: the fields sent, and no end at all once it is taken away with null.
        const { end, ...patch } = args
        const updated = { ...(end === null ? withoutEnd(listed[0]!) : listed[0]!), ...patch, ...(typeof end === 'string' ? { end } : {}), updatedAt: new Date().toISOString() }
        return { entry: updated, message: { id: 'M9' } }
    }
    if (channel === 'spaces:createCalendarEntry') {
        const created = withoutEnd(entry({ id: '01HZZZZZZZZZZZZZZZZZZZZZZN', title: String(args.title), start: String(args.start) }))
        return { entry: { ...created, ...(typeof args.end === 'string' ? { end: args.end } : {}) } }
    }
    if (channel === 'spaces:deleteCalendarEntry') return { entry: { ...listed[0]!, deletedAt: new Date().toISOString() } }
    if (channel === 'spaces:postMessage') return { message: { id: 'M2', threadRoot: 'ROOT' } }
    throw new Error(`unexpected ${channel}`)
})
const calls = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

const onOpenThread = vi.fn()
async function mount(props: Partial<Parameters<typeof SpaceCalendarView>[0]> = {}) {
    render(
        <SpaceMembersProvider members={names}>
            <SpaceCalendarView orgId="org" space={space} spaceLabel="#oss" members={members} selfMemberId="arjun" writable onOpenThread={onOpenThread} {...props} />
        </SpaceMembersProvider>,
    )
    // The grid says which dates it shows; the view asks Harbor for them.
    act(() => (grid.props.datesSet as (info: unknown) => void)({ start: at(1, 0), end: at(8, 0), view: { title: 'December 2026' } }))
    await waitFor(() => expect(calls('spaces:listCalendar')).toHaveLength(1))
}

afterEach(cleanup)
beforeEach(() => {
    resetCalendarStore()
    localStorage.clear()
    // Radix measures the dialog's switch and select with a ResizeObserver, which jsdom does not have.
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    invoke.mockClear()
    onOpenThread.mockClear()
    clearToasts()
    listed = [entry()]
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

describe('the Calendar tab', () => {
    it('asks for the dates the grid shows and draws what is planned in them', async () => {
        listed = [entry(), entry({ id: '01HZZZZZZZZZZZZZZZZZZZZZZB', title: 'Triage', start: at(1, 9).toISOString(), end: at(1, 9, 30).toISOString(), recurrence: { freq: 'daily', interval: 1 } })]
        await mount()
        expect(calls('spaces:listCalendar')[0]).toEqual({ orgId: 'org', spaceId: 'S1', from: at(1, 0).toISOString(), to: at(8, 0).toISOString() })
        expect(await screen.findByRole('heading', { name: 'December 2026' })).toBeInTheDocument()
        expect(await screen.findAllByRole('button', { name: /^Triage @/ })).toHaveLength(7)
        expect(screen.getAllByRole('button', { name: /^Roadmap review @/ })).toHaveLength(1)
    })

    it('a click on an event shows what it is, who added it, and opens its thread', async () => {
        listed = [entry({ threadRoot: 'ROOT' })]
        await mount()
        fireEvent.click(await screen.findByRole('button', { name: /^Roadmap review @/ }))
        expect(await screen.findByText('Added by Tushar')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Open thread' }))
        expect(onOpenThread).toHaveBeenCalledWith('ROOT')
    })

    it('an event with no thread takes a first update, which starts it and opens it', async () => {
        await mount()
        fireEvent.click(await screen.findByRole('button', { name: /^Roadmap review @/ }))
        fireEvent.change(await screen.findByLabelText('Post an update'), { target: { value: 'moved to the big room' } })
        fireEvent.click(screen.getByRole('button', { name: 'Post' }))
        await waitFor(() => expect(onOpenThread).toHaveBeenCalledWith('ROOT'))
        expect(calls('spaces:postMessage')[0]).toEqual({ orgId: 'org', spaceId: 'S1', calendarEntryId: listed[0]!.id, body: 'moved to the big room' })
    })

    it('dragging a block moves the entry and says Harbor told the people it tags; a refusal puts the block back', async () => {
        await mount()
        const revert = vi.fn()
        const drop = (to: Date) => (grid.props.eventDrop as (info: unknown) => void)({
            event: { start: to, end: new Date(to.getTime() + 3_600_000), allDay: false, extendedProps: { entry: listed[0] } },
            oldEvent: { start: at(1, 15), end: at(1, 16), allDay: false, extendedProps: { entry: listed[0] } },
            revert,
        })
        act(() => drop(at(2, 16)))
        await waitFor(() => expect(toast.success).toHaveBeenCalledWith('Event moved · posted in #oss'))
        expect(calls('spaces:updateCalendarEntry')[0]).toEqual({ orgId: 'org', spaceId: 'S1', entryId: listed[0]!.id, start: at(2, 16).toISOString(), end: at(2, 17).toISOString() })
        expect(revert).not.toHaveBeenCalled()

        invoke.mockImplementationOnce(async () => { throw new Error('This space is archived') })
        act(() => drop(at(3, 10)))
        await waitFor(() => expect(revert).toHaveBeenCalled())
        expect(toast.error).toHaveBeenCalledWith('This space is archived')
    })

    it('a stretch dragged out on the grid opens a new event over it, with the end that was drawn', async () => {
        await mount()
        act(() => (grid.props.select as (info: unknown) => void)({ start: at(3, 14), end: at(3, 15, 30), allDay: false, view: { type: 'timeGridWeek' } }))
        expect(await screen.findByRole('dialog', { name: 'New event' })).toBeInTheDocument()
        expect(screen.getByLabelText('Start time')).toHaveValue('14:00')
        expect(screen.getByLabelText('End time')).toHaveValue('15:30')
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Planning' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(calls('spaces:createCalendarEntry')).toHaveLength(1))
        expect(calls('spaces:createCalendarEntry')[0]).toMatchObject({ title: 'Planning', allDay: false, start: at(3, 14).toISOString(), end: at(3, 15, 30).toISOString(), attendees: ['arjun'] })
        expect(calls('spaces:createCalendarEntry')[0]).toHaveProperty('timeZone')
        // A click is not a short drag: the grid only calls a stretch a selection once the pointer has moved.
        expect(grid.props.selectMinDistance).toBeGreaterThan(0)
    })

    it('a click on the grid opens a new event that only starts then, and it is created with no end', async () => {
        await mount()
        const click = grid.props.dateClick as (info: unknown) => void
        act(() => click({ date: at(3, 14, 30), allDay: false, view: { type: 'timeGridWeek' } }))
        expect(await screen.findByLabelText('Start time')).toHaveValue('14:30')
        expect(screen.queryByLabelText('End time')).not.toBeInTheDocument()
        fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Nightly sweep' } })
        fireEvent.click(screen.getByRole('button', { name: 'Create' }))
        await waitFor(() => expect(calls('spaces:createCalendarEntry')).toHaveLength(1))
        expect(calls('spaces:createCalendarEntry')[0]).toMatchObject({ title: 'Nightly sweep', allDay: false, start: at(3, 14, 30).toISOString() })
        expect(calls('spaces:createCalendarEntry')[0]).not.toHaveProperty('end')
        await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())

        // A day in the month has no hour to click: nine o'clock, as a start.
        act(() => click({ date: at(5, 0), allDay: true, view: { type: 'dayGridMonth' } }))
        expect(await screen.findByLabelText('Start time')).toHaveValue('09:00')
        expect(screen.getByLabelText('Start date')).toHaveValue('2026-12-05')
        expect(screen.queryByLabelText('End time')).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))

        // The all-day row of the week is a day, not a time.
        act(() => click({ date: at(6, 0), allDay: true, view: { type: 'timeGridWeek' } }))
        expect(await screen.findByLabelText('End date')).toHaveValue('2026-12-06')
        expect(screen.queryByLabelText('Start time')).not.toBeInTheDocument()
    })

    it('an event with no end keeps none when dragged, gets one when stretched, and loses its dates’ end when dropped on an hour', async () => {
        const task = withoutEnd(entry({ start: at(1, 9).toISOString() }))
        listed = [task]
        await mount()
        const moved = (kind: 'eventDrop' | 'eventResize', event: Record<string, unknown>) => act(() => (grid.props[kind] as (info: unknown) => void)({
            event: { extendedProps: { entry: listed[0] }, ...event },
            oldEvent: { start: at(1, 9), end: null, allDay: false, extendedProps: { entry: listed[0] } },
            revert: vi.fn(),
        }))
        // The grid hands a dragged block no end when it has none of its own.
        moved('eventDrop', { start: at(2, 11), end: null, allDay: false })
        await waitFor(() => expect(calls('spaces:updateCalendarEntry')).toHaveLength(1))
        expect(calls('spaces:updateCalendarEntry')[0]).toEqual({ orgId: 'org', spaceId: 'S1', entryId: task.id, start: at(2, 11).toISOString() })

        moved('eventResize', { start: at(1, 9), end: at(1, 10, 30), allDay: false })
        await waitFor(() => expect(calls('spaces:updateCalendarEntry')).toHaveLength(2))
        expect(calls('spaces:updateCalendarEntry')[1]).toEqual({ orgId: 'org', spaceId: 'S1', entryId: task.id, start: at(1, 9).toISOString(), end: at(1, 10, 30).toISOString() })

        // An all-day event dropped on an hour starts then: the drop named a time, not a length.
        listed = [entry({ id: '01HZZZZZZZZZZZZZZZZZZZZZZD', allDay: true, start: '2026-12-01', end: '2026-12-02' })]
        moved('eventDrop', { start: at(3, 15), end: null, allDay: false })
        await waitFor(() => expect(calls('spaces:updateCalendarEntry')).toHaveLength(3))
        expect(calls('spaces:updateCalendarEntry')[2]).toEqual({ orgId: 'org', spaceId: 'S1', entryId: listed[0]!.id, allDay: false, start: at(3, 15).toISOString(), end: null })
    })

    it('folds a crowded slot: two side by side, the rest behind "+N more", and no end means half an hour of height', async () => {
        await mount()
        expect(grid.props.eventMaxStack).toBe(2)
        expect(grid.props.defaultTimedEventDuration).toEqual({ minutes: 30 })
        const classOf = grid.props.eventClass as (info: unknown) => string
        const task = withoutEnd(entry())
        expect(classOf({ event: { allDay: false, extendedProps: { entry: task } }, isPast: false })).toContain('is-start-only')
        expect(classOf({ event: { allDay: false, extendedProps: { entry: entry() } }, isPast: false })).not.toContain('is-start-only')
    })

    it('a chip says its compact time in the month, and leaves it to the gutter in the week and day', async () => {
        await mount()
        const draw = grid.props.eventContent as (info: unknown) => React.ReactElement
        const info = (type: string) => ({ event: { title: 'Roadmap review', start: at(1, 15), end: at(1, 16), allDay: false, extendedProps: { entry: entry() } }, isStart: true, view: { type } })
        const chip = (type: string) => render(<SpaceMembersProvider members={names}>{draw(info(type))}</SpaceMembersProvider>).container
        expect(chip('dayGridMonth')).toHaveTextContent('3pm')
        expect(chip('timeGridWeek')).not.toHaveTextContent('3 PM')
        expect(chip('timeGridDay')).toHaveTextContent('Roadmap review')
    })

    it('draws the stretch being selected, which has no event behind it yet, as its times alone', async () => {
        await mount()
        const draw = grid.props.eventContent as (info: unknown) => React.ReactElement
        const { container } = render(draw({ event: { title: '', start: at(3, 14), end: at(3, 15), allDay: false, extendedProps: {} }, isStart: true, isMirror: true }))
        expect(container).toHaveTextContent('2 PM – 3 PM')
    })

    it('remembers the view chosen', async () => {
        await mount()
        fireEvent.click(screen.getByRole('button', { name: 'Week' }))
        expect((grid.props.api as { changeView: ReturnType<typeof vi.fn> }).changeView).toHaveBeenCalledWith('timeGridWeek')
        cleanup()
        invoke.mockClear()
        await mount()
        expect(grid.props.initialView).toBe('timeGridWeek')
    })

    it('is read-only for someone who cannot write here: no new event, no dragging, no edit', async () => {
        listed = [entry({ threadRoot: 'ROOT' })]
        await mount({ writable: false })
        expect(screen.queryByRole('button', { name: 'New event' })).not.toBeInTheDocument()
        expect(grid.props.editable).toBe(false)
        expect(grid.props.selectable).toBe(false)
        fireEvent.click(await screen.findByRole('button', { name: /^Roadmap review @/ }))
        expect(await screen.findByRole('button', { name: 'Open thread' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Edit' })).not.toBeInTheDocument()
    })
})
