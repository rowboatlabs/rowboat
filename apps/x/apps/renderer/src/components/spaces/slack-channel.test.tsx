import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))

import { useSlackMirrorOf } from '@/hooks/use-slack'
import { SlackChannelPanel } from './slack-channel'
import { SlackMirrorLine } from './slack-mirror-line'

// Space settings → Slack channel (harbor spec §8 Slack channels, 2026-12-10)
// against a stand-in for Harbor's routes: what the panel says in each state a
// space can be in, what it sends when an admin adds the app, picks a channel
// and mirrors it, and how it stops. Since the composer reads the same store,
// its one line is checked here too.

const space = { id: 'S1', name: 'support', createdAt: '2026-12-10T00:00:00.000Z', kind: 'shared', visibility: 'open', isDefault: false, archived: false } as spaces.Space
const ACME = { id: 'T0123ACME', name: 'Acme', domain: 'acme.slack.com' }
const install = (over: Partial<spaces.SlackInstall> = {}): spaces.SlackInstall => ({ workspace: ACME, status: 'active', installedBy: 'arjun', installedAt: '2026-12-10T00:00:00.000Z', ...over })
const CHANNELS: spaces.SlackChannel[] = [
    { id: 'C01GENERAL', name: 'general', private: false, shared: false, member: false },
    { id: 'C02SECRET', name: 'secret', private: true, shared: false, member: false },
    { id: 'C03CUSTOMER', name: 'customer-acme', private: false, shared: true, member: true },
]
const mirrorOf = (channel: spaces.SlackChannel, over: Partial<spaces.SlackMirror> = {}): spaces.SlackMirror => ({
    spaceId: 'S1', workspace: ACME, channel: { id: channel.id, name: channel.name, shared: channel.shared },
    memberId: 'slack-1', status: 'active', createdBy: 'arjun', createdAt: '2026-12-10T00:00:00.000Z', ...over,
})

/** What the stand-in Harbor holds, and what it refuses next (by channel, in Harbor's words). */
let server: { available: boolean; mirror: spaces.SlackMirror | null; installs: spaces.SlackInstall[] }
let refusals: Record<string, string>

type Args = Record<string, unknown>
const invoke = vi.fn(async (channel: string, args: Args) => {
    if (refusals[channel]) throw new Error(refusals[channel])
    switch (channel) {
        case 'spaces:getSlackMirror': return { mirror: server.mirror, available: server.available }
        case 'spaces:getSlack': return { available: server.available, identities: [], installs: [...server.installs] }
        case 'spaces:installSlack': return { authorizeUrl: 'https://slack.com/oauth/v2/authorize?state=install' }
        case 'spaces:listSlackChannels': {
            const needle = typeof args.search === 'string' ? args.search.toLowerCase() : ''
            return { channels: CHANNELS.filter((c) => c.name.includes(needle)) }
        }
        case 'spaces:setSlackMirror': {
            server.mirror = mirrorOf(CHANNELS.find((c) => c.id === args.channelId)!)
            return { mirror: server.mirror }
        }
        case 'spaces:removeSlackMirror':
            server.mirror = null
            return {}
        case 'spaces:listMembers': return { members: [] }
        case 'spaces:listOrgMembers': return { members: [] }
    }
    throw new Error(`unexpected ${channel}`)
})

// A fresh org per test: the Slack stores are kept per org and space for the session.
let n = 0
let orgId: string
let open: ReturnType<typeof vi.spyOn>
const names = new Map([['arjun', 'Arjun']])
const show = (writable = true) => render(<SlackChannelPanel org={{ id: orgId, name: 'Rowboat' }} space={space} names={names} writable={writable} />)
const sent = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, args]) => args)

beforeEach(() => {
    orgId = `org-${++n}`
    server = { available: true, mirror: null, installs: [install()] }
    refusals = {}
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    open = vi.spyOn(window, 'open').mockReturnValue(null)
})
afterEach(() => {
    cleanup()
    open.mockRestore()
})

describe('the Slack channel panel', () => {
    it('says plainly when this server has no Slack app, and offers nothing to press', async () => {
        server.available = false
        show()
        expect(await screen.findByText('This server has no Slack app.')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: /Mirror|Add to Slack/ })).not.toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:getSlackMirror', { orgId, spaceId: 'S1' })
    })

    it('says when it could not be read, and reads it again on request', async () => {
        refusals['spaces:getSlackMirror'] = 'not a member of this space'
        show()
        expect(await screen.findByText('Could not load the Slack channel')).toBeInTheDocument()
        expect(screen.getByText('not a member of this space')).toBeInTheDocument()
        refusals = {}
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        expect(await screen.findByText('This space doesn’t mirror a Slack channel.')).toBeInTheDocument()
    })

    it('with the app in no workspace, prompts to add it; the browser comes back and the read on focus finds it', async () => {
        server.installs = []
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Add to Slack' }))
        await waitFor(() => expect(open).toHaveBeenCalledWith('https://slack.com/oauth/v2/authorize?state=install', '_blank', 'noopener,noreferrer'))
        expect(sent('spaces:installSlack')).toEqual([{ orgId }])
        expect(await screen.findByText('Finish in your browser, then come back.')).toBeInTheDocument()
        // A browser may block the page: the same address is there as a link.
        expect(screen.getByRole('link', { name: /The page did not open/ })).toHaveAttribute('href', 'https://slack.com/oauth/v2/authorize?state=install')

        // Slack sends the browser back to Harbor, not to the app: the window regaining focus reads again.
        server.installs = [install()]
        fireEvent.focus(window)
        expect(await screen.findByRole('button', { name: 'Mirror a channel' })).toBeInTheDocument()
        expect(screen.queryByText('Finish in your browser, then come back.')).not.toBeInTheDocument()
    })

    it('a broken install is no install: it prompts to add the app again', async () => {
        server.installs = [install({ status: 'broken' })]
        show()
        expect(await screen.findByRole('button', { name: 'Add to Slack' })).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Mirror a channel' })).not.toBeInTheDocument()
    })

    it('mirrors a channel: search, a private one waits on /invite, a public one is joined, a shared one says so', async () => {
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Mirror a channel' }))
        const dialog = await screen.findByRole('dialog', { name: 'Mirror a Slack channel' })
        const list = await within(dialog).findByRole('list', { name: 'Channels' })
        expect(sent('spaces:listSlackChannels')).toEqual([{ orgId, workspaceId: ACME.id }])

        // The app is not in a private channel: it is shown, and can't be picked until someone invites it.
        const secret = within(list).getByRole('button', { name: /#secret/ })
        expect(secret).toBeDisabled()
        expect(secret).toHaveTextContent('Private · Type /invite @Rowboat in the channel first')
        // A public one it is not in can be picked: Harbor joins it.
        expect(within(list).getByRole('button', { name: /#general/ })).toBeEnabled()
        expect(within(list).getByRole('button', { name: /#general/ })).toHaveTextContent('Public · Rowboat joins it')
        expect(within(dialog).getByRole('button', { name: 'Check again' })).toBeInTheDocument()

        // The search is the server's.
        fireEvent.change(within(dialog).getByRole('textbox', { name: 'Search channels' }), { target: { value: 'cust' } })
        await waitFor(() => expect(sent('spaces:listSlackChannels')).toContainEqual({ orgId, workspaceId: ACME.id, search: 'cust' }))
        await waitFor(() => expect(within(dialog).queryByRole('button', { name: /#general/ })).not.toBeInTheDocument())

        fireEvent.click(within(dialog).getByRole('button', { name: /#customer-acme/ }))
        expect(await screen.findByText('#customer-acme is shared with another company. They will see what is posted in support.')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Mirror' }))

        expect(await screen.findByRole('group', { name: '#customer-acme' })).toBeInTheDocument()
        expect(sent('spaces:setSlackMirror')).toEqual([{ orgId, spaceId: 'S1', workspaceId: ACME.id, channelId: 'C03CUSTOMER' }])
        const row = screen.getByRole('group', { name: '#customer-acme' })
        expect(within(row).getByText('Mirroring')).toBeInTheDocument()
        expect(within(row).getByText('Acme · Set up by Arjun')).toBeInTheDocument()
        expect(within(row).getByText('Shared with another company: people outside Rowboat read what is posted here.')).toBeInTheDocument()
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    })

    it('shows Harbor’s refusal to mirror in the dialog, as worded', async () => {
        refusals['spaces:setSlackMirror'] = '#general is mirrored to another space'
        show()
        fireEvent.click(await screen.findByRole('button', { name: 'Mirror a channel' }))
        fireEvent.click(await screen.findByRole('button', { name: /#general/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'Mirror' }))
        expect(await screen.findByRole('alert')).toHaveTextContent('#general is mirrored to another space')
        expect(screen.getByRole('dialog', { name: 'Mirror #general' })).toBeInTheDocument()
    })

    it('a failed mirror says what went wrong; changing the channel says what it replaces', async () => {
        server.mirror = mirrorOf(CHANNELS[0]!, { status: 'failed', problem: 'Rowboat was removed from #general. Invite it again, or pick another channel.', createdBy: 'gone' })
        show()
        const row = await screen.findByRole('group', { name: '#general' })
        expect(within(row).getByText('Not mirroring')).toBeInTheDocument()
        expect(within(row).getByRole('alert')).toHaveTextContent('Rowboat was removed from #general. Invite it again, or pick another channel.')
        expect(within(row).getByText('Acme · Set up by a former member')).toBeInTheDocument()

        fireEvent.click(within(row).getByRole('button', { name: 'Change channel' }))
        fireEvent.click(await screen.findByRole('button', { name: /#customer-acme/ }))
        expect(await screen.findByText('This replaces #general.')).toBeInTheDocument()
    })

    it('stops mirroring only after a confirmation', async () => {
        server.mirror = mirrorOf(CHANNELS[0]!)
        show()
        const row = await screen.findByRole('group', { name: '#general' })
        fireEvent.click(within(row).getByRole('button', { name: 'Stop mirroring' }))
        const confirm = await screen.findByRole('alertdialog', { name: 'Stop mirroring #general?' })
        expect(sent('spaces:removeSlackMirror')).toEqual([])
        fireEvent.click(within(confirm).getByRole('button', { name: 'Stop mirroring' }))
        expect(await screen.findByText('This space doesn’t mirror a Slack channel.')).toBeInTheDocument()
        expect(sent('spaces:removeSlackMirror')).toEqual([{ orgId, spaceId: 'S1' }])
    })

    it('an archived space shows its mirror but mirrors nothing new', async () => {
        show(false)
        expect(await screen.findByRole('button', { name: 'Mirror a channel' })).toBeDisabled()
    })
})

describe('the composer’s line', () => {
    it('says where messages go once the space mirrors a channel, and nothing before', async () => {
        const { rerender } = render(<SlackMirrorLine orgId={orgId} spaceId="S1" />)
        expect(screen.queryByRole('note')).not.toBeInTheDocument()

        server.mirror = mirrorOf(CHANNELS[2]!)
        show()
        await screen.findByRole('group', { name: '#customer-acme' })
        rerender(<SlackMirrorLine orgId={orgId} spaceId="S1" />)
        expect(screen.getByRole('note')).toHaveTextContent('Messages here also go to #customer-acme in Slack, shared with another company')
    })

    it('says the new channel when another admin switches the mirror while you write (Harbor swaps its member)', async () => {
        const slackMember = (id: string, name: string, deactivatedAt?: string) =>
            ({ id, displayName: name, kind: 'agent', agentKind: 'connection', agentConnection: 'slack', role: 'member', ...(deactivatedAt ? { deactivatedAt } : {}) }) as spaces.Member
        function Composer({ members }: { members: spaces.Member[] }) {
            useSlackMirrorOf(orgId, 'S1', members, true)
            return <SlackMirrorLine orgId={orgId} spaceId="S1" />
        }
        server.mirror = mirrorOf(CHANNELS[0]!, { memberId: 'slack-1' })
        const { rerender } = render(<Composer members={[slackMember('slack-1', '#general')]} />)
        expect(await screen.findByRole('note')).toHaveTextContent('Messages here also go to #general in Slack')
        // Another admin points the space at the customer channel: the old member leaves and a new one joins.
        server.mirror = mirrorOf(CHANNELS[2]!, { memberId: 'slack-2' })
        rerender(<Composer members={[slackMember('slack-1', '#general', '2026-12-10T01:00:00.000Z'), slackMember('slack-2', '#customer-acme')]} />)
        await waitFor(() => expect(screen.getByRole('note')).toHaveTextContent('Messages here also go to #customer-acme in Slack, shared with another company'))
    })
})
