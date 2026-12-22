import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { SlackAppDialog } from './slack-app-dialog'

// The org's Slack workspaces, for its admins (harbor spec §8 Slack channels,
// 2026-12-10), against a stand-in for Harbor's routes: each install with its
// state, adding the app through Slack in the browser, and removing it, which
// Harbor refuses while a space mirrors one of its channels.

const ACME = { id: 'T0123ACME', name: 'Acme', domain: 'acme.slack.com' }
const install = (over: Partial<spaces.SlackInstall> = {}): spaces.SlackInstall => ({ workspace: ACME, status: 'active', installedBy: 'arjun', installedAt: '2026-12-10T00:00:00.000Z', ...over })
const AUTHORIZE = 'https://slack.com/oauth/v2/authorize?state=install'

let server: { installs: spaces.SlackInstall[] }
let refusals: Record<string, string>
type Args = Record<string, unknown>
const invoke = vi.fn(async (channel: string, args: Args) => {
    if (refusals[channel]) throw new Error(refusals[channel])
    switch (channel) {
        case 'spaces:getSlack': return { available: true, identities: [], installs: [...server.installs] }
        case 'spaces:installSlack': return { authorizeUrl: AUTHORIZE }
        case 'spaces:removeSlackInstall':
            server.installs = server.installs.filter((i) => i.workspace.id !== args.workspaceId)
            return {}
    }
    throw new Error(`unexpected ${channel}`)
})

let n = 0
let orgId: string
let open: ReturnType<typeof vi.spyOn>
const show = () => render(<SlackAppDialog org={{ id: orgId, name: 'Rowboat' }} names={new Map([['arjun', 'Arjun']])} onClose={vi.fn()} />)
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

beforeEach(() => {
    orgId = `org-${++n}`
    server = { installs: [install()] }
    refusals = {}
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    open = vi.spyOn(window, 'open').mockReturnValue(null)
})
afterEach(() => {
    cleanup()
    open.mockRestore()
})

describe('the org’s Slack workspaces', () => {
    it('lists each install with who added it, and one Slack broke as needing adding again', async () => {
        server.installs = [install(), install({ workspace: { id: 'T0456GLOBEX', name: 'Globex', domain: 'globex.slack.com' }, status: 'broken', installedBy: 'gone' })]
        show()
        const acme = await screen.findByRole('listitem', { name: 'Acme' })
        expect(within(acme).getByText(/acme\.slack\.com · Added by Arjun/)).toBeInTheDocument()
        expect(within(acme).queryByText('Needs adding again')).not.toBeInTheDocument()
        const globex = screen.getByRole('listitem', { name: 'Globex' })
        expect(within(globex).getByText('Needs adding again')).toBeInTheDocument()
        expect(within(globex).getByText(/Added by a former member/)).toBeInTheDocument()
        fireEvent.click(within(globex).getByRole('button', { name: 'Add again' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith(AUTHORIZE, '_blank', 'noopener,noreferrer'))
    })

    it('adds the app through Slack in the browser', async () => {
        server.installs = []
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Add to Slack' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith(AUTHORIZE, '_blank', 'noopener,noreferrer'))
        expect(sent('spaces:installSlack')).toEqual([{ orgId }])
        expect(await screen.findByText('Finish in your browser, then come back.')).toBeInTheDocument()
        server.installs = [install()]
        fireEvent.focus(window)
        expect(await screen.findByRole('listitem', { name: 'Acme' })).toBeInTheDocument()
    })

    it('removes one after a confirmation, and shows Harbor’s refusal while a space mirrors it', async () => {
        refusals['spaces:removeSlackInstall'] = '#customer-acme is mirrored to support: stop it first'
        show()
        fireEvent.click(within(await screen.findByRole('listitem', { name: 'Acme' })).getByRole('button', { name: 'Remove' }))
        const confirm = await screen.findByRole('alertdialog', { name: 'Remove Rowboat from Acme?' })
        fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
        expect(await within(confirm).findByRole('alert')).toHaveTextContent('#customer-acme is mirrored to support: stop it first')

        refusals = {}
        fireEvent.click(within(confirm).getByRole('button', { name: 'Remove' }))
        await waitFor(() => expect(screen.queryByRole('listitem', { name: 'Acme' })).not.toBeInTheDocument())
        expect(sent('spaces:removeSlackInstall')).toEqual([{ orgId, workspaceId: ACME.id }, { orgId, workspaceId: ACME.id }])
    })
})
