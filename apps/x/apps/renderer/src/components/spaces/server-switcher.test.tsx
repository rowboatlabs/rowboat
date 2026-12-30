import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ServerSwitcher } from './server-switcher'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

const { servers } = vi.hoisted(() => ({ servers: [
    { id: 'one', memberId: 'me', name: 'Rowboat', address: 'one.test', spaces: [{ id: 'main', name: 'Main' }], directs: [] },
    { id: 'two', name: 'Founders', address: 'two.test', spaces: [{ id: 'main', name: 'Main' }], directs: [] },
    { id: 'empty', name: 'New server', address: 'new.test', spaces: [], directs: [] },
] }))
const { role } = vi.hoisted(() => ({ role: { current: 'member' } }))
vi.mock('@/hooks/use-space-members', async original => ({
    ...await original<typeof import('@/hooks/use-space-members')>(),
    useOrgRoster: () => [{ id: 'me', role: role.current, kind: 'human', displayName: 'Me' }],
}))
vi.mock('@/hooks/use-spaces', () => ({
    useSpacesOrgs: () => ({ orgs: servers, refresh: async () => {} }),
}))
vi.mock('@/components/spaces/atoms', () => ({
    OrgMonogram: () => <span>RS</span>,
}))
// The dialogs are hosted once in App; the switcher only asks for one by intent.
const { openServerDialog } = vi.hoisted(() => ({ openServerDialog: vi.fn() }))
vi.mock('@/lib/server-dialog', () => ({ openServerDialog }))
// The web app has no local runtime (lib/feature-flags.ts); the desktop does.
const { flags } = vi.hoisted(() => ({ flags: { local: true } }))
vi.mock('@/lib/feature-flags', async original => ({
    ...await original<typeof import('@/lib/feature-flags')>(),
    get LOCAL_RUNTIME() { return flags.local },
}))
afterEach(() => { cleanup(); role.current = 'member'; flags.local = true })
function setup() {
    const onOpenSpace = vi.fn()
    render(<ServerSwitcher org={servers[0] as unknown as OrgWithSpaces} onOpenSpace={onOpenSpace} />)
    fireEvent.keyDown(screen.getByRole('button', { name: 'Switch server: Rowboat' }), { key: 'Enter' })
    return onOpenSpace
}
describe('ServerSwitcher', () => {
    it('hosts removal in the org menu and allows cancelling', () => {
        setup()
        // A group chat says what removing does: this device only, you stay in the group.
        fireEvent.click(screen.getByRole('menuitem', { name: 'Remove server' }))
        expect(screen.getByRole('alertdialog')).toBeVisible()
        expect(screen.getByText('Remove Rowboat?')).toBeVisible()
        expect(screen.getByText(/removes the server from this device/)).toBeVisible()
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        expect(screen.queryByRole('alertdialog')).toBeNull()
        fireEvent.keyDown(screen.getByRole('button', { name: 'Switch server: Rowboat' }), { key: 'Enter' })
        expect(screen.getByRole('menuitem', { name: 'Remove server' })).toBeVisible()
    })
    it('offers no Remove server on the web, which keeps no list of servers to remove from (2026-12-10)', () => {
        flags.local = false
        setup()
        expect(screen.getByRole('menuitem', { name: /Create an organization/ })).toBeVisible()
        expect(screen.queryByRole('menuitem', { name: 'Remove server' })).toBeNull()
    })
    it('switches servers even when their space IDs match', () => {
        const onOpenSpace = setup()
        fireEvent.click(screen.getByRole('menuitem', { name: /Founders/ }))
        expect(onOpenSpace).toHaveBeenCalledWith('two', 'main')
    })
    it('allows selecting an empty server', () => {
        const onOpenSpace = setup()
        fireEvent.click(screen.getByRole('menuitem', { name: /New server/ }))
        expect(onOpenSpace).toHaveBeenCalledWith('empty', '')
    })
    it('hides Slack import from organization members', () => {
        setup()
        expect(screen.queryByRole('menuitem', { name: 'Import from Slack' })).toBeNull()
    })
    it('opens the Slack import directly below Create an organization for admins', async () => {
        role.current = 'admin'
        setup()
        const items = screen.getAllByRole('menuitem')
        const create = screen.getByRole('menuitem', { name: 'Create an organization' })
        const item = screen.getByRole('menuitem', { name: 'Import from Slack' })
        expect(items[items.indexOf(create) + 1]).toBe(item)
        fireEvent.click(item)
        expect(await screen.findByRole('dialog', { name: 'Import from Slack' })).toBeVisible()
        expect(screen.getByRole('button', { name: 'Browse files' })).toBeVisible()
    })
    it('offers admins the org’s Slack workspaces where the server has the Slack app (harbor spec §8 Slack channels, 2026-12-10)', async () => {
        const invoke = vi.fn(async (channel: string) => {
            if (channel === 'spaces:getSlack') return { available: true, identities: [], installs: [] }
            throw new Error(`unexpected ${channel}`)
        })
        Object.assign(window, { ipc: { invoke, on: () => () => {} } })
        try {
            setup()
            expect(screen.queryByRole('menuitem', { name: 'Slack workspaces' })).toBeNull()
            // A member's menu never asks.
            expect(invoke).not.toHaveBeenCalledWith('spaces:getSlack', expect.anything())
            cleanup()

            role.current = 'admin'
            setup()
            await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getSlack', { orgId: 'one' }))
            fireEvent.click(await screen.findByRole('menuitem', { name: 'Slack workspaces' }))
            expect(await screen.findByRole('dialog', { name: 'Slack' })).toBeVisible()
            expect(screen.getByText('Rowboat isn’t in any Slack workspace yet.')).toBeVisible()
        } finally {
            Object.assign(window, { ipc: undefined })
        }
    })
    it.each(['create', 'join'] as const)('asks the app-level host for the %s dialog', (kind) => {
        setup()
        fireEvent.click(screen.getByRole('menuitem', { name: kind === 'create' ? 'Create an organization' : 'Join a server' }))
        expect(openServerDialog).toHaveBeenCalledWith({ kind })
    })
})
