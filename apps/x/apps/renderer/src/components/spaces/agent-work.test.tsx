import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))

import { noteTasks, resetTaskStore } from '@/lib/spaces-tasks'
import { MemberProfilePopover } from './atoms'
import { SpaceMembersProvider, SpaceProfilesProvider } from './member-text'
import { SpaceNavContext, SpaceRefsProvider } from './space-nav'
import { later, members, names, task } from './task-fixtures.test-util'

// An agent's work on its profile (2026-12-30), opened by a member who neither owns the agent nor is an admin.

let listed: spaces.Task[]
let fails: boolean
const invoke = vi.fn(async (channel: string): Promise<unknown> => {
    if (channel === 'spaces:listTasks') {
        if (fails) throw new Error('no such space')
        return { tasks: listed, refs: [] }
    }
    return {}
})
const onOpenTask = vi.fn()
const onOpenMessage = vi.fn()

function open(id = 'bot', { spaceId = 'S1' } = {}) {
    render(
        <SpaceMembersProvider members={names} spaceNames={new Map([['S1', 'release']])}>
            <SpaceProfilesProvider members={members} here={new Set()} selfId="gagan">
                <SpaceRefsProvider refs={{ orgId: 'org', orgAddress: 'org.test', spaceId }}>
                    <SpaceNavContext.Provider value={{ onOpenFile: vi.fn(), onOpenTask, onOpenMessage }}>
                        <MemberProfilePopover id={id}><button>Open profile</button></MemberProfilePopover>
                    </SpaceNavContext.Provider>
                </SpaceRefsProvider>
            </SpaceProfilesProvider>
        </SpaceMembersProvider>,
    )
    fireEvent.click(screen.getByRole('button', { name: 'Open profile' }))
}

afterEach(cleanup)
beforeEach(() => {
    resetTaskStore()
    vi.clearAllMocks()
    fails = false
    listed = [
        task({ id: 'T1', title: 'Verify payment retries', status: 'blocked', blocked: 'Waiting for Arjun to send a sample', assignee: 'bot', reviewer: 'gagan', threadRoot: 'R1' }),
        task({ id: 'T2', title: 'Check the changelog', status: 'in_review', assignee: 'arjun', reviewer: 'bot' }),
        task({ id: 'T3', title: 'Tag the build', status: 'done', result: 'Tagged v2', assignee: 'bot', finishedAt: new Date().toISOString(), outputs: [{ title: 'The tag', url: 'https://example.com/v2' }] }),
        task({ id: 'T4', title: 'Someone else’s', assignee: 'arjun' }),
    ]
    Object.defineProperty(window, 'ipc', { configurable: true, value: { invoke, on: () => () => {} } })
})

describe('an agent’s work on its profile', () => {
    it('says what it has, what it reviews and what it finished in this space', async () => {
        open()
        const work = await screen.findByRole('region', { name: 'Work' })
        expect(work).toHaveTextContent('Work in #release')
        const assigned = await within(work).findByRole('region', { name: 'Assigned' })
        expect(assigned).toHaveTextContent('Waiting for Arjun to send a sample')
        expect(assigned).toHaveTextContent('Reviewer Gagan')
        expect(within(work).getByRole('region', { name: 'Needs its review' })).toHaveTextContent('From Arjun')
        const finished = within(work).getByRole('region', { name: 'Recently finished' })
        expect(finished).toHaveTextContent('Tagged v2')
        expect(within(finished).getByRole('link', { name: 'The tag' })).toHaveAttribute('href', 'https://example.com/v2')
        expect(work).not.toHaveTextContent('Someone else’s')
    })

    it('opens the task, and closes the profile over it', async () => {
        open()
        fireEvent.click(await screen.findByRole('button', { name: 'Verify payment retries' }))
        expect(onOpenTask).toHaveBeenCalledWith('T1')
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('opens the thread the work came from', async () => {
        open()
        fireEvent.click(await screen.findByRole('button', { name: 'Open thread' }))
        expect(onOpenMessage).toHaveBeenCalledWith('org', 'S1', 'R1')
    })

    it('follows a task that moves while it is open', async () => {
        open()
        await screen.findByRole('region', { name: 'Assigned' })
        act(() => noteTasks('org', [task({ id: 'T1', title: 'Verify payment retries', status: 'in_review', assignee: 'bot', reviewer: 'gagan', updatedAt: later(5) })]))
        expect(screen.getByRole('region', { name: 'Assigned' })).toHaveTextContent('Waiting for Gagan to review')
    })

    it('says so when there is nothing', async () => {
        listed = []
        open()
        expect(await screen.findByText(/No open tasks/)).toBeInTheDocument()
    })

    it('shows a failed read as failed, without the tasks read before, and tries again', async () => {
        noteTasks('org', listed)
        fails = true
        open()
        expect(await screen.findByRole('alert')).toHaveTextContent('Could not load its tasks')
        expect(screen.queryByText('Verify payment retries')).not.toBeInTheDocument()
        fails = false
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        expect(await screen.findByText('Verify payment retries')).toBeInTheDocument()
    })

    it('is not on a person’s profile, nor where there is no space to read', () => {
        open('arjun')
        expect(screen.queryByRole('region', { name: 'Work' })).not.toBeInTheDocument()
        cleanup()
        open('bot', { spaceId: '' })
        expect(screen.queryByRole('region', { name: 'Work' })).not.toBeInTheDocument()
        expect(invoke).not.toHaveBeenCalledWith('spaces:listTasks', expect.anything())
    })
})
