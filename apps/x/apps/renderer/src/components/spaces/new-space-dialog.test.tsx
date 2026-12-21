import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { NewSpaceDialog } from './new-space-dialog'

afterEach(cleanup)

const me = { id: 'me', displayName: 'Arjun', role: 'admin', kind: 'human' } as spaces.Member
const harsh = { id: 'harsh', displayName: 'Harsh', role: 'member', kind: 'human' } as spaces.Member
const ram = { id: 'ram', displayName: 'Ramnique', role: 'member', kind: 'human' } as spaces.Member
const guest = { id: 'visitor', displayName: 'Visitor', role: 'member', kind: 'human', guest: true } as spaces.Member
const replicas = { id: 'replicas', displayName: 'Replicas', role: 'member', kind: 'agent' } as spaces.Member
let made = { id: 'NEW', name: 'launch', kind: 'shared', visibility: 'private', createdAt: '' } as spaces.Space

const invoke = vi.fn(async (channel: string, args: { memberIds?: string[] }) => {
    if (channel === 'spaces:listOrgMembers') return { members: [me, harsh, ram, guest, replicas] }
    if (channel === 'spaces:listMembers') return { members: [me] }
    if (channel === 'spaces:listDirectory') return { spaces: [] }
    if (channel === 'spaces:createSpace') return { space: made }
    if (channel === 'spaces:addMembers') return { memberships: (args.memberIds ?? []).map((memberId) => ({ spaceId: 'NEW', memberId, joinedAt: '' })) }
    throw new Error(`unexpected ${channel}`)
})

let n = 0
const org = (): OrgWithSpaces => ({ id: `org-${++n}`, name: 'rowboat', spaces: [], directs: [], memberId: 'me' }) as unknown as OrgWithSpaces

beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

async function toPeopleStep(onCreated = vi.fn(), onOpenChange = vi.fn()) {
    render(<NewSpaceDialog org={org()} open onOpenChange={onOpenChange} onCreated={onCreated} />)
    const dialog = await screen.findByRole('dialog', { name: 'Create a space' })
    expect(within(dialog).getByText('Step 1 of 2')).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: 'Next' })).toBeDisabled()
    fireEvent.change(within(dialog).getByRole('textbox', { name: 'Name' }), { target: { value: 'launch' } })
    expect(within(dialog).getByText('122')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Next' }))
    expect(within(dialog).getByText('Step 2 of 2')).toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create' }))
    await screen.findByRole('dialog', { name: /Add people or agents to/ })
    return { onCreated, onOpenChange }
}

// Slack's steps (2026-12-21): name, then kind and visibility, then who to add.
describe('NewSpaceDialog', () => {
    it('adds every person in the org but not its agents, guests or you, then opens the space', async () => {
        const { onCreated } = await toPeopleStep()
        const all = await screen.findByRole('radio', { name: /Add all 2 people in rowboat/ })
        expect(all).toBeChecked()
        fireEvent.click(screen.getByRole('button', { name: 'Add' }))
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made))
        expect(invoke).toHaveBeenCalledWith('spaces:addMembers', expect.objectContaining({ spaceId: 'NEW', memberIds: ['harsh', 'ram'] }))
    })

    it('adds specific people and agents, and Skip for now adds no one', async () => {
        const { onCreated } = await toPeopleStep()
        fireEvent.click(await screen.findByRole('radio', { name: /Add specific people or agents/ }))
        expect(screen.queryByRole('button', { name: 'Add' })).toBeNull()
        fireEvent.click(await screen.findByRole('button', { name: 'Add Replicas' }))
        fireEvent.click(screen.getByRole('button', { name: 'Add Harsh' }))
        fireEvent.click(screen.getByRole('button', { name: 'Add 2' }))
        await waitFor(() => expect(onCreated).toHaveBeenCalledWith(made))
        expect(invoke).toHaveBeenCalledWith('spaces:addMembers', expect.objectContaining({ memberIds: ['replicas', 'harsh'] }))

        cleanup()
        invoke.mockClear()
        const skipped = await toPeopleStep()
        fireEvent.click(screen.getByRole('button', { name: 'Skip for now' }))
        expect(skipped.onCreated).toHaveBeenCalledWith(made)
        expect(invoke).not.toHaveBeenCalledWith('spaces:addMembers', expect.anything())
    })

    // The channel agent (2026-12-21): Harbor made it with the space, so it is shown as already here, never offered.
    it('shows the channel agent as already here, and does not offer it', async () => {
        const plain = made
        made = { ...made, agentId: 'launch-agent' }
        try {
            await toPeopleStep()
            const here = screen.getByLabelText('Already here')
            expect(here).toHaveTextContent('launch agent')
            expect(here).toHaveTextContent('Channel agent · answers when mentioned')
            fireEvent.click(screen.getByRole('radio', { name: /Add specific people or agents/ }))
            expect(screen.queryByRole('button', { name: 'Add launch agent' })).toBeNull()
        } finally { made = plain }
    })

    it('shows no channel agent when Harbor made none', async () => {
        await toPeopleStep()
        expect(screen.queryByLabelText('Already here')).toBeNull()
    })
})
