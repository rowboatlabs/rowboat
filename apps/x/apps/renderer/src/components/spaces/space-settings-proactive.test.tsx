import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

vi.mock('@/lib/spaces-feed', () => ({ subscribeSpacesFeed: () => () => {} }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { SpaceSettings } from './space-settings'

afterEach(cleanup)

const SPACE = '01ARZ3NDEKTSV4RRFFQ69G5FAV'
const me = { id: 'me', displayName: 'Arjun', role: 'admin', kind: 'human' } as spaces.Member
const own = { id: 'eng-agent', displayName: 'eng agent', role: 'member', kind: 'agent', agentKind: 'space' } as spaces.Member
const members = [me, own]
const org = { id: 'org', name: 'Org', memberId: 'me', spaces: [], directs: [] } as unknown as OrgWithSpaces
const base = { id: SPACE, name: 'eng', createdAt: '', kind: 'shared', visibility: 'private', agentId: own.id } as spaces.Space

const invoke = vi.fn(async (channel: string) => {
    switch (channel) {
        case 'spaces:listMembers': case 'spaces:listOrgMembers': return { members }
        case 'spaces:listSpaceConnections': return { connections: [], available: true, filterAvailable: true }
        case 'spaces:setAutonomy': return { space: base }
        case 'spaces:getChart': return { positions: [], teams: [] }
    }
    return {}
})

beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

// Runs the space (2026-12-21, labelled Proactive until 2026-12-24): the switch is the space's autonomy with that agent as DRI; settings no longer say "autonomous" or "DRI".
describe('the Runs the space switch', () => {
    it('makes the space agent the DRI when turned on, and the space regular when turned off', async () => {
        render(<SpaceSettings org={org} space={base} members={members} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        expect(screen.queryByText('Who runs it')).toBeNull()
        const runs = screen.getByRole('switch', { name: /Runs the space/ })
        expect(runs).not.toBeChecked()
        fireEvent.click(runs)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setAutonomy', { orgId: 'org', spaceId: SPACE, dri: own.id }))
        cleanup()
        invoke.mockClear()
        render(<SpaceSettings org={org} space={{ ...base, autonomous: true, dri: own.id }} members={members} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        expect(screen.getByRole('switch', { name: /Runs the space/ })).toBeChecked()
        fireEvent.click(screen.getByRole('switch', { name: /Runs the space/ }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setAutonomy', { orgId: 'org', spaceId: SPACE, dri: null }))
    })

    it('is not there while the space has no agent', () => {
        render(<SpaceSettings org={org} space={{ ...base, agentId: undefined }} members={[me]} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        expect(screen.queryByRole('switch', { name: /Runs the space/ })).toBeNull()
    })
})

// Proactive (2026-12-24, harbor Space.agentProactive): whether the agent looks in after something is said and tells people's Homes. Off by default.
describe('the Proactive switch', () => {
    it('turns the fifteen-minute look on and off, apart from who runs the space', async () => {
        render(<SpaceSettings org={org} space={base} members={members} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        const proactive = screen.getByRole('switch', { name: /^Proactive/ })
        expect(proactive).not.toBeChecked()
        fireEvent.click(proactive)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setSpaceAgent', { orgId: 'org', spaceId: SPACE, enabled: true, proactive: true }))
        expect(invoke).not.toHaveBeenCalledWith('spaces:setAutonomy', expect.anything())
        cleanup()
        invoke.mockClear()
        render(<SpaceSettings org={org} space={{ ...base, agentProactive: true }} members={members} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        expect(screen.getByRole('switch', { name: /^Proactive/ })).toBeChecked()
        expect(screen.getByRole('switch', { name: /Runs the space/ })).not.toBeChecked()
        fireEvent.click(screen.getByRole('switch', { name: /^Proactive/ }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setSpaceAgent', { orgId: 'org', spaceId: SPACE, enabled: true, proactive: false }))
    })

    it('is not there while the space has no agent', () => {
        render(<SpaceSettings org={org} space={{ ...base, agentId: undefined }} members={[me]} onBack={vi.fn()} onShowSidebar={vi.fn()} />)
        expect(screen.queryByRole('switch', { name: /^Proactive/ })).toBeNull()
    })
})
