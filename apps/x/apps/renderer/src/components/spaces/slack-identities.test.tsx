import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/hooks/use-space-members', () => ({ applyProfileUpdate: vi.fn() }))
vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { EditProfile } from './edit-profile'
import { SlackIdentities } from './slack-identities'

// Your Slack identities, in your profile (harbor spec §8 Slack channels,
// 2026-12-10), against a stand-in for Harbor's routes: hidden where the
// server has no Slack app; each connected workspace with the name and picture
// Slack reports; a broken one said plainly, with Reconnect; Connect Slack
// opening Slack's sign-in and finishing when the window regains focus; and
// Disconnect.

const ACME = { id: 'T0123ACME', name: 'Acme', domain: 'acme.slack.com' }
const GLOBEX = { id: 'T0456GLOBEX', name: 'Globex', domain: 'globex.slack.com' }
const identity = (over: Partial<spaces.SlackIdentity> = {}): spaces.SlackIdentity => ({
    workspace: ACME, userId: 'U0789HARSH', name: 'harsh', image: 'https://avatars.slack-edge.com/harsh.png', status: 'active', connectedAt: '2026-12-10T00:00:00.000Z', ...over,
})
const AUTHORIZE = 'https://slack.com/oauth/v2/authorize?state=connect'

let server: { available: boolean; identities: spaces.SlackIdentity[] }
let refusals: Record<string, string>
const member = { id: 'me', displayName: 'Harsh', role: 'member', kind: 'human' } as spaces.Member

type Args = Record<string, unknown>
const invoke = vi.fn(async (channel: string, args: Args) => {
    if (refusals[channel]) throw new Error(refusals[channel])
    switch (channel) {
        case 'spaces:getProfile': return { member }
        case 'spaces:getSlack': return { available: server.available, identities: [...server.identities], installs: [] }
        case 'spaces:connectSlack': return { authorizeUrl: AUTHORIZE }
        case 'spaces:disconnectSlack':
            server.identities = server.identities.filter((i) => i.workspace.id !== args.workspaceId)
            return {}
    }
    throw new Error(`unexpected ${channel}`)
})

// A fresh org per test: the Slack store is kept per org for the session.
let n = 0
let orgId: string
let open: ReturnType<typeof vi.spyOn>
const show = () => render(<SlackIdentities orgId={orgId} />)
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

beforeEach(() => {
    orgId = `org-${++n}`
    server = { available: true, identities: [] }
    refusals = {}
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    open = vi.spyOn(window, 'open').mockReturnValue(null)
})
afterEach(() => {
    cleanup()
    open.mockRestore()
})

describe('your Slack identities', () => {
    it('sits in your profile, below its form, where the server has the Slack app', async () => {
        render(<EditProfile orgId={orgId} orgName="Rowboat" onClose={vi.fn()} />)
        const dialog = await screen.findByRole('dialog', { name: 'Edit profile' })
        expect(await within(dialog).findByRole('heading', { name: 'Slack' })).toBeInTheDocument()
        expect(within(dialog).getByRole('button', { name: 'Connect Slack' })).toBeInTheDocument()
    })

    it('is hidden where the server has no Slack app, or cannot say', async () => {
        server.available = false
        show()
        await waitFor(() => expect(sent('spaces:getSlack')).toEqual([{ orgId }]))
        expect(screen.queryByRole('heading', { name: 'Slack' })).not.toBeInTheDocument()
        cleanup()

        orgId = `org-${++n}`
        refusals['spaces:getSlack'] = 'no such route'
        show()
        await waitFor(() => expect(sent('spaces:getSlack')).toHaveLength(2))
        expect(screen.queryByRole('heading', { name: 'Slack' })).not.toBeInTheDocument()
    })

    it('lists each connected workspace with the name and picture Slack reports, and a broken one plainly, with Reconnect', async () => {
        server.identities = [identity(), identity({ workspace: GLOBEX, name: 'harsh.v', image: undefined, status: 'broken' })]
        show()
        const acme = await screen.findByRole('listitem', { name: 'Acme' })
        expect(within(acme).getByText('harsh')).toBeInTheDocument()
        expect(acme.querySelector('img')).toHaveAttribute('src', 'https://avatars.slack-edge.com/harsh.png')
        expect(within(acme).queryByRole('button', { name: 'Reconnect' })).not.toBeInTheDocument()

        const globex = screen.getByRole('listitem', { name: 'Globex' })
        expect(within(globex).getByText('Slack disconnected this account. Reconnect to post as yourself again.')).toBeInTheDocument()
        fireEvent.click(within(globex).getByRole('button', { name: 'Reconnect' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith(AUTHORIZE, '_blank', 'noopener,noreferrer'))
        expect(sent('spaces:connectSlack')).toEqual([{ orgId }])
    })

    it('connects: Slack’s sign-in opens in the browser, and the read when the window regains focus ends the wait', async () => {
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith(AUTHORIZE, '_blank', 'noopener,noreferrer'))
        expect(await screen.findByText('Finish in your browser, then come back.')).toBeInTheDocument()

        // Nothing changed yet: Check again reads, and it keeps waiting.
        const reads = sent('spaces:getSlack').length
        fireEvent.click(screen.getByRole('button', { name: 'Check again' }))
        await waitFor(() => expect(sent('spaces:getSlack').length).toBe(reads + 1))
        expect(screen.getByText('Finish in your browser, then come back.')).toBeInTheDocument()

        // Slack sends the browser back to Harbor; coming back to the app reads again and finds it.
        server.identities = [identity()]
        fireEvent.focus(window)
        expect(await screen.findByRole('listitem', { name: 'Acme' })).toBeInTheDocument()
        expect(screen.queryByText('Finish in your browser, then come back.')).not.toBeInTheDocument()
    })

    it('shows Harbor’s refusal to start, as worded', async () => {
        refusals['spaces:connectSlack'] = 'Slack is not set up on this server'
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Connect Slack' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('Slack is not set up on this server')
        expect(open).not.toHaveBeenCalled()
    })

    it('disconnects one workspace', async () => {
        server.identities = [identity(), identity({ workspace: GLOBEX })]
        show()
        fireEvent.click(within(await screen.findByRole('listitem', { name: 'Acme' })).getByRole('button', { name: 'Disconnect' }))
        await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Acme' })).not.toBeInTheDocument())
        expect(sent('spaces:disconnectSlack')).toEqual([{ orgId, workspaceId: ACME.id }])
        expect(screen.getByRole('listitem', { name: 'Globex' })).toBeInTheDocument()
    })
})
