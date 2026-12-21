import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { AddMembersDialog } from './add-members-dialog'

afterEach(cleanup)

const ram = { id: 'ramnique', displayName: 'Ramnique', role: 'member', kind: 'human' } as spaces.Member
const harsh = { id: 'harsh', displayName: 'Harsh', role: 'member', kind: 'human' } as spaces.Member
const replicas = { id: '01HREPL', displayName: 'Replicas', role: 'member', kind: 'agent' } as spaces.Member
const space = { id: 'S1', name: 'payments', kind: 'shared', visibility: 'private', createdAt: '' } as spaces.Space
const org = { id: 'org-1', name: 'Rowboat Labs', spaces: [space], directs: [], memberId: 'ramnique' } as unknown as OrgWithSpaces

const invoke = vi.fn(async (channel: string, args: { memberIds?: string[] }) => {
    if (channel === 'spaces:listOrgMembers') return { members: [harsh, ram, replicas] }
    if (channel === 'spaces:listMembers') return { members: [ram] }
    if (channel === 'spaces:addMembers') return { memberships: (args.memberIds ?? []).map((memberId) => ({ spaceId: 'S1', memberId, joinedAt: '' })) }
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

// "Add people" (2026-09-29): the org roster minus who is already in the space,
// several at once, agents marked.
describe('AddMembersDialog', () => {
    it('offers everyone not already in the space, marks agents, and adds the picked ones', async () => {
        const onOpenChange = vi.fn()
        render(<AddMembersDialog org={org} space={space} members={[ram]} open onOpenChange={onOpenChange} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Harsh/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Ramnique/ })).not.toBeInTheDocument()
        expect(screen.getByRole('checkbox', { name: /Replicas/ })).toHaveTextContent('Agent')

        fireEvent.click(screen.getByRole('checkbox', { name: /Replicas/ }))
        fireEvent.click(screen.getByRole('checkbox', { name: /Harsh/ }))
        expect(screen.getByRole('checkbox', { name: /Harsh/ })).toHaveAttribute('aria-checked', 'true')
        fireEvent.click(screen.getByRole('button', { name: 'Add 2' }))

        await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false))
        expect(invoke).toHaveBeenCalledWith('spaces:addMembers', { orgId: 'org-1', spaceId: 'S1', memberIds: ['01HREPL', 'harsh'] })
    })

    // Slack's rule (harbor spec §4 Guests, 2026-12-18): a member adds a guest to a private space, only an admin to an open one.
    it('offers a guest in a private space, and in an open one only to an admin', async () => {
        const visitor = { id: 'visitor', displayName: 'Visitor', role: 'member', kind: 'human', guest: true } as spaces.Member
        const original = invoke.getMockImplementation()!
        invoke.mockImplementation(async (channel, args) => channel === 'spaces:listOrgMembers' ? { members: [harsh, ram, visitor] } : original(channel, args))
        try {
            render(<AddMembersDialog org={org} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
            await waitFor(() => expect(screen.getByRole('checkbox', { name: /Visitor/ })).toBeInTheDocument())
            cleanup()
            const openSpace = { ...space, id: 'S2', visibility: 'open' } as spaces.Space
            render(<AddMembersDialog org={{ ...org, id: 'org-2', spaces: [openSpace] } as OrgWithSpaces} space={openSpace} members={[ram]} open onOpenChange={vi.fn()} />)
            await waitFor(() => expect(screen.getByRole('checkbox', { name: /Harsh/ })).toBeInTheDocument())
            expect(screen.queryByRole('checkbox', { name: /Visitor/ })).not.toBeInTheDocument()
        } finally {
            invoke.mockImplementation(original)
        }
    })

    it('never offers a deleted account (2026-10-13)', async () => {
        const gone = { id: 'gone', displayName: 'Gone', role: 'member', kind: 'human', deactivatedAt: '2026-10-13T00:00:00.000Z' } as spaces.Member
        invoke.mockImplementationOnce(async (channel: string) => {
            if (channel === 'spaces:listOrgMembers') return { members: [gone, harsh, ram] }
            throw new Error(`unexpected ${channel}`)
        })
        const org2 = { ...org, id: 'org-2' } as OrgWithSpaces
        render(<AddMembersDialog org={org2} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Harsh/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Gone/ })).not.toBeInTheDocument()
    })

    it('never offers a space connection’s member, as people or as agents (harbor spec §8 Space connections, 2026-11-28)', async () => {
        const linear = { id: 'conn', displayName: 'Linear – Eng', role: 'member', kind: 'agent', agentKind: 'connection', agentConnection: 'composio' } as spaces.Member
        invoke.mockImplementation(async (channel: string) => {
            if (channel === 'spaces:listOrgMembers') return { members: [harsh, ram, replicas, linear] }
            throw new Error(`unexpected ${channel}`)
        })
        const org3 = { ...org, id: 'org-3' } as OrgWithSpaces
        const { unmount } = render(<AddMembersDialog org={org3} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Replicas/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Linear/ })).not.toBeInTheDocument()
        unmount()

        render(<AddMembersDialog kind="agents" org={org3} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Replicas/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Linear/ })).not.toBeInTheDocument()
    })

    it('limits the agent picker to owned agents and preserves the add route', async () => {
        render(<AddMembersDialog kind="agents" org={org} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Replicas/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Harsh|Scout/ })).not.toBeInTheDocument()
        fireEvent.click(screen.getByRole('checkbox', { name: /Replicas/ }))
        fireEvent.click(screen.getByRole('button', { name: 'Add' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:addMembers', { orgId: org.id, spaceId: space.id, memberIds: [replicas.id] }))
    })

    it('keeps agents out of the people picker', async () => {
        render(<AddMembersDialog kind="people" org={org} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Harsh/ })).toBeInTheDocument())
        expect(screen.queryByRole('checkbox', { name: /Replicas|Scout/ })).not.toBeInTheDocument()
    })

    it('adds nobody until someone is picked', async () => {
        render(<AddMembersDialog org={org} space={space} members={[ram]} open onOpenChange={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('checkbox', { name: /Harsh/ })).toBeInTheDocument())
        expect(screen.getByRole('button', { name: 'Add' })).toBeDisabled()
    })
})
