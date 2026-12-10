import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { RailSelection } from '@/lib/spaces-selection'
import { SpaceContentTabs } from './space-content-tabs'

vi.mock('@/lib/spaces-read-state', () => ({
    useReadStateVersion: () => 0,
    streamBadge: () => ({ unread: 4, forYou: 1 }),
}))
// Three threads need you: two here, one elsewhere; a working one here doesn't count.
vi.mock('@/lib/spaces-my-threads', async (actual) => ({
    ...(await actual<typeof import('@/lib/spaces-my-threads')>()),
    useMyThreads: () => ({ loaded: true, threads: [
        { spaceId: 'space', status: 'needs_you' },
        { spaceId: 'space', status: 'needs_you' },
        { spaceId: 'space', status: 'working' },
        { spaceId: 'other', status: 'needs_you' },
    ] }),
}))
// Tasks waiting on you here (2026-12-10): the count is lib/spaces-my-tasks.ts's, tested there.
const waiting = vi.hoisted(() => ({ count: 2, args: [] as unknown[] }))
vi.mock('@/lib/spaces-my-tasks', () => ({
    useWaitingOnYou: (...args: unknown[]) => { waiting.args = args; return waiting.count },
}))
afterEach(() => { cleanup(); waiting.count = 2 })

const entries: spaces.SpacesAssetEntry[] = [
    { id: 'old', path: 'README.md', version: 1, updatedAt: '2026-09-10T10:00:00Z' },
    { id: 'new', path: 'decisions/launch.md', version: 2, updatedAt: '2026-09-15T10:00:00Z' },
    { id: 'deleted', path: 'deleted.md', version: 3, updatedAt: '2026-09-16T10:00:00Z', state: 'deleted' },
]
function mount({ direct = false, selection = { kind: 'general' } as RailSelection } = {}) {
    const onSelect = vi.fn()
    render(<SpaceContentTabs orgId="org" spaceId="space" selfMemberId="me" direct={direct} entries={entries}
        unreadAssetIds={new Set(['new', 'deleted'])} selection={selection} onSelect={onSelect} />)
    return onSelect
}
const tab = (label: string) => screen.getByRole('button', { name: new RegExp(`^${label}`) })

describe('space content tabs', () => {
    it('navigates straight to each view, with no hover menu', () => {
        const onSelect = mount()
        fireEvent.pointerEnter(tab('Threads'), { pointerType: 'mouse' })
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
        fireEvent.click(tab('Threads'))
        expect(onSelect).toHaveBeenLastCalledWith({ kind: 'discussions' })
        fireEvent.click(tab('Files'))
        expect(onSelect).toHaveBeenLastCalledWith({ kind: 'files' })
        fireEvent.click(tab('Calendar'))
        expect(onSelect).toHaveBeenLastCalledWith({ kind: 'calendar' })
        fireEvent.click(tab('Tasks'))
        expect(onSelect).toHaveBeenLastCalledWith({ kind: 'tasks' })
        fireEvent.click(tab('Messages'))
        expect(onSelect).toHaveBeenLastCalledWith({ kind: 'general' })
    })

    it('counts this space\'s threads that need you, and live unread files', () => {
        mount()
        expect(tab('Messages')).toHaveAccessibleName('Messages 4 unread · 1 for you')
        expect(tab('Threads')).toHaveAccessibleName('Threads 2 unread · 2 for you')
        expect(tab('Files')).toHaveAccessibleName('Files 1 unread · none for you')
    })

    it('uses DM badges in a direct conversation', () => {
        mount({ direct: true })
        expect(tab('Threads')).toHaveAccessibleName('Threads 2 unread · all for you')
    })

    it.each([
        [{ kind: 'general' }, 'Messages'],
        // A thread opened from the stream or the rail is Messages' (2026-12-07); Threads is the list.
        [{ kind: 'thread', rootMessageId: 'root-old' }, 'Messages'],
        [{ kind: 'thread', rootMessageId: 'root-old', focus: true }, 'Messages'],
        [{ kind: 'discussions', rootMessageId: 'root-old' }, 'Threads'],
        [{ kind: 'whiteboard', assetId: 'board' }, 'Files'],
        [{ kind: 'calendar', entryId: 'entry' }, 'Calendar'],
        [{ kind: 'tasks', taskId: 'task' }, 'Tasks'],
    ] as [RailSelection, string][])('marks the view %o belongs to as current', (selection, label) => {
        mount({ selection })
        expect(tab(label)).toHaveAttribute('aria-current', 'page')
        expect(screen.getAllByRole('button').filter((button) => button.getAttribute('aria-current') === 'page')).toHaveLength(1)
    })

    it('shows every tab when there is no layout to measure', () => {
        mount()
        expect(screen.queryByRole('button', { name: /more views/i })).not.toBeInTheDocument()
        expect(tab('Tasks')).toBeInTheDocument()
    })

    describe('folding into More (2026-12-07)', () => {
        // Each tab 80px wide, the More chip 90px: the slot's width decides how many fit.
        function layout(slotWidth: number) {
            const width = (el: HTMLElement) => el.classList.contains('spaces-tabs-slot') ? slotWidth
                : el.dataset.measure === 'tab' ? 80 : el.dataset.measure === 'more' ? 90 : 0
            vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(function (this: HTMLElement) { return width(this) })
            vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockImplementation(function (this: HTMLElement) { return width(this) })
            vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
            vi.spyOn(HTMLElement.prototype, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList)
        }
        afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

        it('folds Tasks and Calendar from the right, keeping Messages and Threads', () => {
            layout(350)
            mount()
            expect(tab('Messages')).toBeInTheDocument()
            expect(tab('Threads')).toBeInTheDocument()
            expect(tab('Files')).toBeInTheDocument()
            expect(screen.queryByRole('button', { name: /^Calendar/ })).not.toBeInTheDocument()
            expect(screen.getByRole('button', { name: 'More views' })).toBeInTheDocument()
        })

        it('names the More chip after a folded view that is open, and marks it current', () => {
            layout(350)
            mount({ selection: { kind: 'tasks' } })
            const more = screen.getByRole('button', { name: 'Tasks, more views' })
            expect(more).toHaveAttribute('aria-current', 'page')
            expect(more).toHaveTextContent('Tasks')
        })
    })

    it('counts the tasks waiting on you on the Tasks tab, and says so (2026-12-10)', () => {
        mount()
        expect(waiting.args).toEqual(['org', 'space', 'me'])
        expect(tab('Tasks')).toHaveAccessibleName('Tasks 2 tasks waiting on you')
        cleanup()
        waiting.count = 1
        mount()
        expect(tab('Tasks')).toHaveAccessibleName('Tasks 1 task waiting on you')
    })

    it('shows no badge on Tasks when nothing waits on you', () => {
        waiting.count = 0
        mount()
        expect(tab('Tasks')).toHaveAccessibleName('Tasks')
    })
})
