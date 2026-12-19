import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

// The grid library is stubbed as in space-calendar-view.test.tsx: each event
// is a button, and the props are kept so a test can say which dates show.
const grid = vi.hoisted(() => {
    const held = { props: {} as Record<string, unknown>, keep: (props: Record<string, unknown>) => { held.props = props } }
    return held
})
vi.mock('@fullcalendar/react', async () => {
    const { forwardRef, useImperativeHandle } = await import('react')
    const api = { today: vi.fn(), prev: vi.fn(), next: vi.fn(), changeView: vi.fn() }
    return {
        default: forwardRef(function FullCalendarStub(props: Record<string, unknown>, ref) {
            grid.keep({ ...props, api })
            useImperativeHandle(ref, () => ({ getApi: () => api }))
            const events = props.events as Array<{ id: string; title: string; start: string; end: string; extendedProps: unknown }>
            return (
                <div data-testid="grid">
                    {events.map((event) => (
                        <button key={event.id} type="button" onClick={(e) => (props.eventClick as (info: unknown) => void)({
                            event: { ...event, start: new Date(event.start), end: new Date(event.end) }, el: e.currentTarget, jsEvent: e, view: {},
                        })}>{event.title}</button>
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
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/hooks/use-spaces', () => ({ useSpaceLive: () => {}, useSpaceNames: () => new Map([['S1', 'launch'], ['S2', 'docs'], ['S3', 'shelved'], ['D1', 'Gagan']]) }))
vi.mock('@/hooks/use-space-members', () => ({
    useOrgRoster: () => [{ id: 'me', displayName: 'Arjun', kind: 'human', role: 'member' }, { id: 'gagan', displayName: 'Gagan', kind: 'human', role: 'member' }],
}))

import { noteCalendarEntries, resetCalendarStore } from '@/lib/spaces-calendar'
import { ActivityCalendar } from './activity-calendar'

// The Activity page's Calendar tab (2026-12-19, "common cal and tasks"): one
// read for every space, each event opened in its own space, nothing written.

const org = { id: 'org', memberId: 'me', address: 'org.test', name: 'Org', spaces: [{ id: 'S1' }, { id: 'S2' }, { id: 'S3', archived: true }], directs: [{ id: 'D1' }], directLabels: {} } as unknown as OrgWithSpaces
const at = (day: number, hour: number) => new Date(2026, 11, day, hour)
const entry = (id: string, spaceId: string, title: string, patch: Partial<spaces.CalendarEntry> = {}): spaces.CalendarEntry => ({
    id, spaceId, title, allDay: false, start: at(2, 15).toISOString(), end: at(2, 16).toISOString(), timeZone: 'UTC', attendees: ['gagan'],
    createdBy: { memberId: 'gagan', actingMode: 'direct' }, createdAt: '2026-11-28T10:00:00.000Z', ...patch,
})

let listed: spaces.CalendarEntry[]
let fails = false
const invoke = vi.fn(async (channel: string): Promise<unknown> => {
    if (channel !== 'spaces:allCalendar') throw new Error(`unexpected ${channel}`)
    if (fails) throw new Error('not found')
    return { entries: listed, occurrences: [] }
})
const [onOpenEntry, onOpenThread] = [vi.fn(), vi.fn()]

async function mount() {
    render(<ActivityCalendar org={org} tabs={<nav>the tabs</nav>} onOpenEntry={onOpenEntry} onOpenThread={onOpenThread} />)
    act(() => (grid.props.datesSet as (info: unknown) => void)({ start: at(1, 0), end: at(8, 0), view: { title: 'December 2026' } }))
    await waitFor(() => expect(invoke).toHaveBeenCalledTimes(1))
}

afterEach(cleanup)
beforeEach(() => {
    resetCalendarStore()
    localStorage.clear()
    vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
    invoke.mockClear()
    onOpenEntry.mockClear()
    onOpenThread.mockClear()
    fails = false
    listed = [entry('E1', 'S1', 'Launch review', { threadRoot: 'ROOT' }), entry('E2', 'S2', 'Docs sweep'), entry('E3', 'D1', 'Catch up')]
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})

describe('Activity calendar', () => {
    it('asks once for every space and draws them on one grid, under the Activity page’s tabs', async () => {
        await mount()
        expect(invoke).toHaveBeenCalledWith('spaces:allCalendar', { orgId: 'org', from: at(1, 0).toISOString(), to: at(8, 0).toISOString() })
        expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Activity')
        expect(screen.getByText('the tabs')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Docs sweep' })).toBeInTheDocument())
        expect(screen.getByRole('button', { name: 'Launch review' })).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Catch up' })).toBeInTheDocument()
        // It reads and opens: nothing on the grid can be dragged, stretched or added.
        expect(grid.props.editable).toBeUndefined()
        expect(grid.props.selectable).toBeUndefined()
        expect(grid.props.dateClick).toBeUndefined()
        expect(screen.queryByRole('button', { name: /New event/ })).toBeNull()
    })

    it('an event says which space it is in, and opens there or on its thread', async () => {
        await mount()
        fireEvent.click(await screen.findByRole('button', { name: 'Launch review' }))
        const popover = await screen.findByRole('dialog', { name: 'Launch review' })
        expect(popover).toHaveTextContent('#launch')
        expect(popover).toHaveTextContent('Added by Gagan')
        fireEvent.click(screen.getByRole('button', { name: 'Open thread' }))
        expect(onOpenThread).toHaveBeenCalledWith('S1', 'ROOT')

        fireEvent.click(screen.getByRole('button', { name: 'Catch up' }))
        // A direct message is named for the person, with no #.
        fireEvent.click(await screen.findByRole('button', { name: 'Open in Gagan' }))
        expect(onOpenEntry).toHaveBeenCalledWith('D1', 'E3')
        expect(screen.queryByRole('button', { name: 'Open thread' })).toBeNull()
    })

    it('leaves out an archived space’s events, even ones a space’s own calendar put in the store', async () => {
        noteCalendarEntries('org', 'S3', [entry('E9', 'S3', 'Old plan')])
        await mount()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Docs sweep' })).toBeInTheDocument())
        expect(screen.queryByRole('button', { name: 'Old plan' })).toBeNull()
    })

    it('drops an event its space no longer has, and says so when the read fails', async () => {
        noteCalendarEntries('org', 'S2', [entry('E8', 'S2', 'Cancelled since')])
        await mount()
        await waitFor(() => expect(screen.getByRole('button', { name: 'Docs sweep' })).toBeInTheDocument())
        expect(screen.queryByRole('button', { name: 'Cancelled since' })).toBeNull()
        cleanup()

        resetCalendarStore()
        invoke.mockClear()
        fails = true
        await mount()
        expect(await screen.findByText('Could not load the calendar')).toBeInTheDocument()
    })
})
