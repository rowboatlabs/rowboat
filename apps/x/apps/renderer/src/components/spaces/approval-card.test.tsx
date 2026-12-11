import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
const roster = vi.hoisted(() => ({ members: [] as spaces.Member[] }))
vi.mock('@/hooks/use-space-members', () => ({ useOrgRoster: () => roster.members }))
vi.mock('@/hooks/use-spaces', () => ({ useSpacesOrgs: () => ({ orgs: [{ id: 'org-1', name: 'Rowboat Labs', spaces: [] }], loading: false, refresh: async () => {} }) }))
vi.mock('@/components/spaces/agents-dialog', () => ({
    AgentsDialog: ({ open, start }: { open: boolean; start: { name: string; approval: { id: string } } }) => (open ? <div>Agents form for {start.approval.id}</div> : null),
}))

import { toast } from '@/components/kit/toast'
import { ApprovalCard } from './approval-card'

const names = new Map([['me', 'Ramnique'], ['harsh', 'Harsh'], ['hermes', 'Hermes']])

const open: spaces.Approval = {
    id: 'ap1',
    invocationId: 'inv1',
    agentId: 'hermes',
    conversation: { spaceId: 'S1', threadRootId: 'R1' },
    messageId: 'M1',
    requestKey: 'k1',
    title: 'Run a command',
    detail: 'rm -rf ./build',
    reason: 'It deletes files',
    choices: ['allow_once', 'allow_session', 'allow_always', 'deny'],
    state: 'open',
    createdAt: '2026-10-01T10:00:00.000Z',
    updatedAt: '2026-10-01T10:00:00.000Z',
}

const decided = (patch: Partial<spaces.Approval>): spaces.Approval => ({ ...open, decidedAt: '2026-10-01T10:01:00.000Z', updatedAt: '2026-10-01T10:01:00.000Z', ...patch })

let reply: spaces.Approval
const invoke = vi.fn<(channel: string, args: Record<string, unknown>) => Promise<{ approval: spaces.Approval }>>(async () => ({ approval: reply }))

afterEach(cleanup)
beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

// The agent's approval card (spec §8 part 4, 2026-10-01).
describe('ApprovalCard', () => {
    it('shows what the agent asks to do, why, and one button per choice it offers', () => {
        render(<ApprovalCard approval={{ ...open, choices: ['allow_once', 'deny'] }} orgId="org-1" selfMemberId="me" memberNames={names} />)
        expect(screen.getByText('Run a command')).toBeInTheDocument()
        expect(screen.getByText('rm -rf ./build')).toBeInTheDocument()
        expect(screen.getByText('Why: It deletes files')).toBeInTheDocument()
        expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow once', 'Deny'])
    })

    it('sends a decision and then says who made it', async () => {
        reply = decided({ state: 'allowed', decision: 'allow_session', decidedBy: 'me' })
        render(<ApprovalCard approval={open} orgId="org-1" selfMemberId="me" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'Allow in this thread' }))
        await screen.findByText(/Allowed in this thread by you/)
        expect(invoke).toHaveBeenCalledWith('spaces:decideApproval', { orgId: 'org-1', spaceId: 'S1', approvalId: 'ap1', decision: 'allow_session' })
        expect(screen.queryByRole('button', { name: 'Allow once' })).toBeNull()
    })

    it('denies with an optional note for the agent', async () => {
        reply = decided({ state: 'denied', decision: 'deny', decidedBy: 'me', note: 'use the clean script' })
        render(<ApprovalCard approval={open} orgId="org-1" selfMemberId="me" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
        fireEvent.change(screen.getByPlaceholderText('Tell Hermes why (optional)'), { target: { value: 'use the clean script' } })
        fireEvent.click(screen.getByRole('button', { name: 'Deny' }))
        await screen.findByText(/Denied by you/)
        expect(invoke).toHaveBeenCalledWith('spaces:decideApproval', { orgId: 'org-1', spaceId: 'S1', approvalId: 'ap1', decision: 'deny', note: 'use the clean script' })
        expect(screen.getByText(/use the clean script/)).toBeInTheDocument()
    })

    it('says when someone else decided first, and keeps the buttons', async () => {
        invoke.mockRejectedValueOnce(new Error('this approval is already allowed'))
        render(<ApprovalCard approval={open} orgId="org-1" selfMemberId="me" memberNames={names} />)
        fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
        await waitFor(() => expect(toast.error).toHaveBeenCalledWith('this approval is already allowed'))
        expect(screen.getByRole('button', { name: 'Allow once' })).toBeEnabled()
    })

    it('shows a settled one as it stands: decided by someone, expired, or cancelled', () => {
        const { rerender } = render(<ApprovalCard approval={decided({ state: 'allowed', decision: 'allow_once', decidedBy: 'harsh' })} orgId="org-1" selfMemberId="me" memberNames={names} />)
        expect(screen.getByText(/Allowed once by Harsh/)).toBeInTheDocument()
        expect(screen.queryAllByRole('button')).toHaveLength(0)
        rerender(<ApprovalCard approval={decided({ state: 'expired' })} orgId="org-1" selfMemberId="me" memberNames={names} />)
        expect(screen.getByText(/Expired: Hermes stopped waiting/)).toBeInTheDocument()
        rerender(<ApprovalCard approval={decided({ state: 'cancelled' })} orgId="org-1" selfMemberId="me" memberNames={names} />)
        expect(screen.getByText(/Cancelled/)).toBeInTheDocument()
    })

    // An agent's change through a space connection (spec §8 Space connections, tools, 2026-12-01): the account is the
    // space's, so anyone here decides it, on a card that shows exactly what will run, and Harbor runs it once allowed.
    describe('a connection’s action', () => {
        const action = {
            kind: 'connection_tool' as const, connectionId: 'C1', connectionName: 'Linear – Eng', appName: 'Linear', tool: 'LINEAR_CREATE_LINEAR_ISSUE', toolName: 'Create issue',
            arguments: { team_id: 'ENG', title: 'Thread pane loses scroll position', priority: 2, labels: ['bug', 'p1'] } as Record<string, unknown>,
        }
        const request: spaces.Approval = {
            ...open, agentId: 'scout', title: 'Create issue in Linear – Eng', detail: 'Linear Scout wants to run Create issue on Linear – Eng.', reason: 'Arjun asked for a ticket',
            choices: ['allow_once', 'deny'], action,
        }
        const allowed = decided({ ...request, state: 'allowed', decision: 'allow_once', decidedBy: 'harsh' })
        const pairs = () => {
            const list = screen.getByLabelText('What it will run with')
            const values = [...list.querySelectorAll('dd')].map((dd) => dd.textContent)
            return [...list.querySelectorAll('dt')].map((dt, i) => [dt.textContent, values[i]])
        }
        beforeEach(() => {
            // The agent is Harsh's; the person looking is not Harsh.
            roster.members = [{ id: 'scout', displayName: 'Linear Scout', role: 'member', kind: 'agent', ownerId: 'harsh' }]
        })

        it('open: shows what will run, argument by argument, and anyone here may allow or deny it, not only the agent’s owner', async () => {
            render(<ApprovalCard approval={request} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('Create issue in Linear – Eng')).toBeInTheDocument()
            expect(screen.getByText('Linear Scout wants to run Create issue on Linear – Eng.')).toBeInTheDocument()
            expect(screen.getByText('Why: Arjun asked for a ticket')).toBeInTheDocument()
            expect(pairs()).toEqual([['team_id', 'ENG'], ['title', 'Thread pane loses scroll position'], ['priority', '2'], ['labels', '["bug","p1"]']])
            expect(screen.queryByText(/Waiting for Harsh/)).toBeNull()
            expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow once', 'Deny'])

            reply = allowed
            fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
            await screen.findByText(/Allowed once by Harsh/)
            expect(invoke).toHaveBeenCalledWith('spaces:decideApproval', { orgId: 'org-1', spaceId: 'S1', approvalId: 'ap1', decision: 'allow_once' })
        })

        it('keeps a long action readable: long values are cut and arguments past the eighth are folded, until asked for', () => {
            const long = 'x'.repeat(400)
            const many = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [`field_${i + 1}`, i === 0 ? long : `value ${i + 1}`]))
            render(<ApprovalCard approval={{ ...request, action: { ...action, arguments: many } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(pairs()).toHaveLength(8)
            expect(pairs()[0]![1]).toBe(`${'x'.repeat(160)}…`)
            fireEvent.click(screen.getByRole('button', { name: 'Show all 11 arguments' }))
            expect(pairs()).toHaveLength(11)
            expect(pairs()[0]![1]).toBe(long)
            expect(screen.getByRole('button', { name: 'Show less' })).toHaveAttribute('aria-expanded', 'true')
            cleanup()

            // Few arguments, one of them long: the button offers the values, not more arguments.
            render(<ApprovalCard approval={{ ...request, action: { ...action, arguments: { body: long } } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            fireEvent.click(screen.getByRole('button', { name: 'Show the full values' }))
            expect(pairs()).toEqual([['body', long]])
            cleanup()

            render(<ApprovalCard approval={{ ...request, action: { ...action, arguments: {} } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('It takes no arguments.')).toBeInTheDocument()
        })

        it('allowed: says it is running until Harbor records what the app answered', () => {
            const justNow = new Date().toISOString()
            render(<ApprovalCard approval={{ ...allowed, decidedAt: justNow, updatedAt: justNow }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText(/Allowed once by Harsh/)).toBeInTheDocument()
            expect(screen.getByText('Running…')).toBeInTheDocument()
            expect(screen.queryAllByRole('button')).toHaveLength(0)
            // What ran stays on the card.
            expect(pairs()[0]).toEqual(['team_id', 'ENG'])
        })

        it('allowed long ago with nothing recorded: says it did not run, as Harbor tells the agent, instead of running forever', () => {
            render(<ApprovalCard approval={allowed} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('It was allowed but did not run.')).toBeInTheDocument()
            expect(screen.queryByText('Running…')).toBeNull()
        })

        it('ran: names the connection it ran on', () => {
            render(<ApprovalCard approval={{ ...allowed, outcome: {} }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('Ran on Linear – Eng.')).toBeInTheDocument()
            expect(screen.queryByText('Running…')).toBeNull()
        })

        it('refused: says the app refused it, in the app’s words', () => {
            render(<ApprovalCard approval={{ ...allowed, outcome: { error: 'Team ENG is archived' } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('Linear refused it: Team ENG is archived')).toBeInTheDocument()
            expect(screen.queryByText(/Ran on/)).toBeNull()
        })

        it('denied: says who denied it and why, and nothing ran', () => {
            render(<ApprovalCard approval={decided({ ...request, state: 'denied', decision: 'deny', decidedBy: 'me', note: 'wrong team' })} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText(/Denied by you/)).toBeInTheDocument()
            expect(screen.getByText(/wrong team/)).toBeInTheDocument()
            expect(screen.queryByText(/Running|Ran on|refused/)).toBeNull()
        })
    })

    // A super agent's request (2026-11-02): its owner decides, and the card says what Harbor did.
    describe('a super agent’s request', () => {
        const request: spaces.Approval = { ...open, agentId: 'boss', title: 'Create a Hermes agent named Helper', choices: ['allow_once', 'deny'], action: { kind: 'create_agent', displayName: 'Helper', agentKind: 'hermes' } }
        beforeEach(() => {
            roster.members = [{ id: 'boss', displayName: 'Boss', role: 'member', kind: 'agent', ownerId: 'harsh' }]
        })

        it('offers the choices to its owner only', () => {
            render(<ApprovalCard approval={request} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.queryByRole('button')).toBeNull()
            expect(screen.getByText('Waiting for Harsh to decide.')).toBeInTheDocument()
            cleanup()
            render(<ApprovalCard approval={request} orgId="org-1" selfMemberId="harsh" memberNames={names} />)
            expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Allow once', 'Deny'])
        })

        it('makes a setup card the owner’s to set up or deny, and says who set it up', () => {
            const setupCard: spaces.Approval = { ...request, title: 'Set up Scout, a Hermes on Agent37', choices: ['deny'], action: { kind: 'create_agent', displayName: 'Scout', agentKind: 'hermes', connection: 'agent37' } }
            render(<ApprovalCard approval={setupCard} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('Waiting for Harsh to set it up.')).toBeInTheDocument()
            cleanup()
            render(<ApprovalCard approval={setupCard} orgId="org-1" selfMemberId="harsh" memberNames={names} />)
            expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Set it up…', 'Deny'])
            // A key-only setup can be finished in the chat instead (2026-12-02); one set up where it runs can't.
            expect(screen.getByText(/Or reply here with the key as a secret that mentions/)).toBeInTheDocument()
            fireEvent.click(screen.getByRole('button', { name: 'Set it up…' }))
            expect(screen.getByText('Agents form for ap1')).toBeInTheDocument()
            cleanup()
            const done = decided({ ...setupCard, state: 'allowed', decision: 'allow_once', decidedBy: 'harsh', appliedAt: '2026-10-01T10:01:00.000Z', outcome: { agentId: 'scout' } })
            render(<ApprovalCard approval={done} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText(/Set up by Harsh/)).toBeInTheDocument()
            expect(screen.getByText('Added Scout to this space.')).toBeInTheDocument()
        })

        it('offers no chat setup for an agent set up where it runs', () => {
            const plugin: spaces.Approval = { ...request, title: 'Set up Scout, a Hermes on its Hermes plugin', choices: ['deny'], action: { kind: 'create_agent', displayName: 'Scout', agentKind: 'hermes', connection: 'plugin' } }
            render(<ApprovalCard approval={plugin} orgId="org-1" selfMemberId="harsh" memberNames={names} />)
            expect(screen.queryByText(/Or reply here with the key/)).not.toBeInTheDocument()
        })

        it('says what was created, or why it could not be', () => {
            const allowed = decided({ ...request, state: 'allowed', decision: 'allow_once', decidedBy: 'harsh', appliedAt: '2026-10-01T10:01:01.000Z' })
            render(<ApprovalCard approval={{ ...allowed, outcome: { agentId: 'helper' } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText(/Created Helper/)).toBeInTheDocument()
            cleanup()
            render(<ApprovalCard approval={{ ...allowed, outcome: { error: 'plan limit reached' } }} orgId="org-1" selfMemberId="me" memberNames={names} />)
            expect(screen.getByText('Could not create Helper: plan limit reached')).toBeInTheDocument()
        })
    })
})
