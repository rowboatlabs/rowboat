import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrgSettingsView } from './org-settings-view'
import { parseDomains } from '@/lib/spaces-org-settings'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

// The org settings page (2026-12-21): an admin changes each org-wide choice
// in place; any other member reads them and changes nothing.

const { role } = vi.hoisted(() => ({ role: { current: 'admin' } }))
vi.mock('@/hooks/use-space-members', async original => ({
    ...await original<typeof import('@/hooks/use-space-members')>(),
    useOrgRoster: () => [{ id: 'me', role: role.current, kind: 'human', displayName: 'Me' }],
}))
vi.mock('@/hooks/use-spaces', () => ({ refreshSpacesOrgs: async () => {} }))

const org = { id: 'org', memberId: 'me', name: 'Rowboat', address: 'org.test', directs: [],
    spaces: [{ id: 's1', name: 'Engineering', agentId: 'a1' }, { id: 's2', name: 'Design' }] } as unknown as OrgWithSpaces
let settings: Record<string, unknown>
const invoke = vi.fn()

beforeEach(() => {
    settings = { invitePolicy: 'members', allowedEmailDomains: [], newSpaceAgent: true, guestsAllowed: true, spaceCreation: 'members', agentCreation: 'members' }
    invoke.mockImplementation(async (channel: string, args: { settings?: Record<string, unknown> }) => {
        if (channel === 'spaces:getOrgSettings') return { settings }
        if (channel === 'spaces:updateOrgSettings') { settings = { ...settings, ...args.settings }; return { settings } }
        return {}
    })
    ;(window as unknown as { ipc: { invoke: typeof invoke } }).ipc = { invoke }
})
afterEach(() => { cleanup(); invoke.mockReset(); role.current = 'admin' })

describe('parseDomains', () => {
    it('reads a pasted list: commas or spaces, an @ dropped, lowercase, once each', () => {
        expect(parseDomains(' @Acme.com, acme.com  beta.io,,')).toEqual(['acme.com', 'beta.io'])
        expect(parseDomains('')).toEqual([])
    })
})

describe('OrgSettingsView', () => {
    it('lets an admin change who can create spaces, guests and the email domains', async () => {
        render(<OrgSettingsView org={org} />)
        const spaces = await screen.findByRole('group', { name: 'Who can create spaces' })
        fireEvent.click(spaces.querySelector('button[data-on="false"]')!)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateOrgSettings', { orgId: 'org', settings: { spaceCreation: 'admins' } }))

        fireEvent.click(screen.getByRole('switch', { name: 'Allow guests' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateOrgSettings', { orgId: 'org', settings: { guestsAllowed: false } }))

        fireEvent.change(screen.getByRole('textbox', { name: 'Allowed email domains' }), { target: { value: 'Acme.com, @beta.io' } })
        fireEvent.click(screen.getByRole('button', { name: 'Save' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:updateOrgSettings', { orgId: 'org', settings: { allowedEmailDomains: ['acme.com', 'beta.io'] } }))
    })

    it('shows each space’s agent and turns one on', async () => {
        render(<OrgSettingsView org={org} />)
        expect(screen.getByRole('switch', { name: 'Engineering’s agent' })).toBeChecked()
        fireEvent.click(screen.getByRole('switch', { name: 'Design’s agent' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:setSpaceAgent', { orgId: 'org', spaceId: 's2', enabled: true }))
    })

    it('shows a member the settings with nothing to change', async () => {
        role.current = 'member'
        render(<OrgSettingsView org={org} />)
        expect(await screen.findByText(/Only an admin can change these/)).toBeVisible()
        expect(screen.queryByRole('group', { name: 'Who can create spaces' })).toBeNull()
        expect(screen.getByRole('switch', { name: 'Allow guests' })).toBeDisabled()
        expect(screen.getByRole('switch', { name: 'Design’s agent' })).toBeDisabled()
        expect(screen.queryByRole('button', { name: 'Save' })).toBeNull()
    })
})
