import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/lib/spaces-access', () => ({ canActInSpace: () => true, isSpaceArchived: () => false }))
vi.mock('@/components/spaces/atoms', () => ({
    MemberAvatar: () => <span data-testid="avatar" />,
    AgentBadge: ({ agentKind }: { agentKind?: string }) => <span data-testid="agent-kind">{agentKind}</span>,
}))
vi.mock('@/components/spaces/space-markdown', () => ({ SpaceMarkdown: ({ body }: { body: string }) => <div data-testid="markdown">{body}</div> }))

import { ChartPositionPanel, positionTasks } from './chart-position-panel'
import { resetTaskStore } from '@/lib/spaces-tasks'
import { chartOf, memberMap, position, sampleChart, team } from '@/lib/spaces-chart-fixtures.test-util'
import { task } from './task-fixtures.test-util'

// A position's panel (2026-12-01): the job, who holds it, who that reports
// to, its manual, and the work that follows it.

const NOW = Date.parse('2026-12-01T12:00:00.000Z')
const tasks: spaces.Task[] = [
    task({ id: 'T1', spaceId: 's-frontend', title: 'Build the login screen', status: 'in_progress', position: 'p-fe-1' }),
    task({ id: 'T2', spaceId: 's-frontend', title: 'Fix the footer', status: 'open', position: 'p-fe-1' }),
    task({ id: 'T3', spaceId: 's-frontend', title: 'Ship the navbar', status: 'done', position: 'p-fe-1', finishedAt: '2026-11-29T12:00:00.000Z' }),
    task({ id: 'T4', spaceId: 's-frontend', title: 'Ancient history', status: 'done', position: 'p-fe-1', finishedAt: '2026-11-01T12:00:00.000Z' }),
    task({ id: 'T5', spaceId: 's-frontend', title: 'Someone else’s', status: 'in_progress', position: 'p-fe-lead' }),
    task({ id: 'T6', spaceId: 's-frontend', title: 'No position', status: 'open' }),
]
const invoke = vi.fn(async (channel: string, _args?: unknown): Promise<unknown> => {
    if (channel === 'spaces:listTasks') return { tasks, refs: [] }
    if (channel === 'spaces:readAsset') return { id: 'a-fe', path: 'manuals/frontend-engineer.md', content: '# Frontend Engineer\n\nOwns the screens.', version: 1, recentHistory: [] }
    throw new Error(`unexpected ${channel}`)
})
const handlers = { onClose: vi.fn(), onOpenPosition: vi.fn(), onOpenSpace: vi.fn(), onOpenFile: vi.fn(), onOpenTask: vi.fn() }
function mount(positionId: string, chart: spaces.Chart = sampleChart()) {
    return render(<ChartPositionPanel orgId="org" chart={chart} position={chart.positions.find((p) => p.id === positionId)!} members={memberMap()} selfId="arjun" {...handlers} />)
}
const field = (label: string) => screen.getByText(label, { selector: 'dt' }).nextElementSibling as HTMLElement

beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true, now: NOW })
    resetTaskStore()
    invoke.mockClear()
    for (const fn of Object.values(handlers)) fn.mockClear()
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke } })
})
afterEach(() => {
    cleanup()
    vi.useRealTimers()
})

describe('a position’s panel', () => {
    it('says the job, who holds it with an agent’s kind, whom it reports to, and its team and channel', async () => {
        mount('p-fe-1')
        expect(screen.getByRole('heading', { name: 'Frontend Engineer' })).toBeInTheDocument()
        expect(within(field('Who')).getByText('Scout')).toBeInTheDocument()
        expect(within(field('Who')).getByTestId('agent-kind')).toHaveTextContent('claude-code')
        const above = within(field('Reports to')).getByRole('button')
        expect(above).toHaveTextContent('Frontend Lead · Tushar · frontend')
        fireEvent.click(above)
        expect(handlers.onOpenPosition).toHaveBeenCalledWith('p-fe-lead')
        // What else the holder holds, anywhere on the chart.
        expect(within(field('Also on the chart as')).getByRole('button')).toHaveTextContent('Backend Lead · backend')
        // Its team opens its channel: the space, not the team.
        fireEvent.click(screen.getByRole('button', { name: 'frontend' }))
        expect(handlers.onOpenSpace).toHaveBeenCalledWith('s-frontend')
    })

    it('lists who reports to it (2026-12-02)', () => {
        mount('p-fe-lead')
        expect(within(field('Reports')).getAllByRole('button').map((b) => b.textContent)).toEqual(['Frontend Engineer · Scout · frontend', 'Frontend Engineer · Quill · frontend'])
        cleanup()
        mount('p-fe-1')
        expect(screen.queryByText('Reports', { selector: 'dt' })).toBeNull()
    })

    it('says the holder runs the channel when they are its DRI, and names a channel the team shares (2026-12-02)', () => {
        const { unmount } = mount('p-fe-1')
        expect(field('Who').querySelector('[data-position-dri]')).toHaveTextContent('DRI')
        unmount()
        // Scout holds the Backend Lead too, in a regular channel.
        const again = mount('p-be-lead')
        expect(field('Who').querySelector('[data-position-dri]')).toBeNull()
        again.unmount()
        const chart = sampleChart()
        const shared = chartOf(chart.positions, [...chart.teams, team('web', 'p-pa', { spaceId: 's-frontend', spaceName: 'frontend' })], chart.defaultSpace)
        mount('p-pa', shared)
        expect(screen.getByRole('button', { name: /web in #frontend/ })).toHaveAttribute('title', 'Open #frontend')
    })

    it('reports to its manager, to no one at the top, and to someone the reader cannot see; one in no team is in the default channel', () => {
        const { unmount } = mount('p-fe-lead')
        expect(field('Reports to')).toHaveTextContent('Product Manager · you · product')
        unmount()
        const top = mount('p-ops')
        expect(field('Reports to')).toHaveTextContent('No one: it is at the top of the chart')
        expect(screen.getByRole('button', { name: '#general' })).toHaveAttribute('title', 'Open #general')
        top.unmount()
        mount('f-lead', chartOf([position('f-lead', undefined, { title: 'Finance Lead', holder: 'priya', reportsToHidden: true })], []))
        expect(field('Reports to')).toHaveTextContent('someone you can’t see')
    })

    it('says which of its holder’s roles a box is, after their first (2026-12-04)', () => {
        const { unmount } = mount('p-fe-1')
        expect(field('Who').querySelector('[data-role-ordinal]')).toHaveTextContent('2nd role')
        unmount()
        mount('p-be-lead')
        expect(field('Who').querySelector('[data-role-ordinal]')).toBeNull()
    })

    it('says no one is in an empty box from before, without calling it open (2026-12-03)', () => {
        mount('p-sdr-3')
        expect(field('Who')).toHaveTextContent('No one')
        expect(screen.getByRole('complementary')).not.toHaveTextContent(/\bopen\b(?! tasks?)|seat|vacan|position/i)
        expect(screen.queryByText('Also on the chart as')).toBeNull()
        expect(screen.getByText(/No manual/)).toBeInTheDocument()
    })

    it('reads the manual from the position’s channel, shows it as Markdown, and links to the file', async () => {
        mount('p-fe-1')
        expect(screen.getByText('manuals/frontend-engineer.md')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByTestId('markdown')).toHaveTextContent('Owns the screens.'))
        expect(invoke).toHaveBeenCalledWith('spaces:readAsset', { orgId: 'org', spaceId: 's-frontend', assetId: 'a-fe' })
        fireEvent.click(screen.getByRole('button', { name: 'Open the file' }))
        expect(handlers.onOpenFile).toHaveBeenCalledWith('s-frontend', 'a-fe')
    })

    it('lists the channel’s tasks that follow this position: what is live, and what was done this week', async () => {
        mount('p-fe-1')
        const working = screen.getByRole('region', { name: 'Working on' })
        await waitFor(() => expect(within(working).getAllByRole('listitem')).toHaveLength(2))
        expect(within(working).getAllByRole('button').map((b) => b.textContent)).toEqual(['Build the login screen', 'Fix the footer'])
        const done = screen.getByRole('region', { name: 'Done this week' })
        expect(within(done).getAllByRole('button').map((b) => b.textContent)).toEqual(['Ship the navbar'])
        fireEvent.click(within(working).getByRole('button', { name: 'Build the login screen' }))
        expect(handlers.onOpenTask).toHaveBeenCalledWith('s-frontend', 'T1')
    })

    it('closes', () => {
        mount('p-fe-1')
        fireEvent.click(screen.getByRole('button', { name: 'Close' }))
        expect(handlers.onClose).toHaveBeenCalled()
    })
})

describe('positionTasks', () => {
    it('keeps a position’s own tasks, the one in hand first, and only the last week of what was done', () => {
        const { working, done } = positionTasks([...tasks].reverse(), 'p-fe-1', NOW)
        expect(working.map((t) => t.id)).toEqual(['T1', 'T2'])
        expect(done.map((t) => t.id)).toEqual(['T3'])
    })
})
