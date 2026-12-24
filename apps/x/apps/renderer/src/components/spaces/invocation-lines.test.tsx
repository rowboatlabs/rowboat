import { SpaceAccessContext } from '@/lib/spaces-access'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/hooks/use-models', () => ({ useModels: () => ({ groups: [], reasoningByKey: {}, defaultModel: null, catalogByProvider: {}, refresh: vi.fn() }) }))

import { AgentActivity, CancelRequestItems, InvocationLines, SpaceInvocationsProvider } from './invocation-lines'
import { plainActivity } from '@/hooks/use-message-invocations'
import { DropdownMenu, DropdownMenuContent } from '@/components/kit/dropdown-menu'
import { AgentOptionsCaret } from './agent-chip'
import { AgentPicksContext, type AgentPicks } from './agent-picks'
import { FollowUpLine } from './follow-up-line'
import { composerExtensions, composerMarkdown } from './composer-editor'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { useEffect, type ReactNode } from 'react'
import { SpaceMembersProvider, SpaceProfilesProvider } from './member-text'
import { SpaceRefsProvider } from './space-nav'
import { byHint, queryByHint } from '@/test/hint'

afterEach(cleanup)

const NOW = '2026-09-30T10:00:00.000Z'
const invocation = (id: string, state: spaces.InvocationState, extra: Partial<spaces.Invocation> = {}): spaces.Invocation => ({
    id,
    agentId: 'echo',
    conversation: { spaceId: 'S', threadRootId: 'm1' },
    trigger: { messageId: 'm1', authorId: 'harsh', body: '@Echo go' },
    where: { spaceKind: 'shared', spaceName: 'Payments' },
    depth: 0,
    state,
    createdAt: NOW,
    updatedAt: NOW,
    ...extra,
})

let stop = true
const invoke = vi.fn(async (channel: string, args: { invocationId?: string; agentId?: string }) => {
    if (channel === 'spaces:getAgentCapabilities' && args.agentId === 'coder') {
        return {
            capabilities: {
                stop: false,
                options: [
                    { type: 'select', key: 'environment', label: 'Env', choices: [{ id: 'web', label: 'web-app' }, { id: 'api', label: 'payments-api' }] },
                    { type: 'toggle', key: 'plan_first', label: 'Plan first' },
                ],
            },
            defaults: { environment: 'api', plan_first: true },
        }
    }
    if (channel === 'spaces:getAgentCapabilities' && args.agentId === 'claude') {
        return {
            capabilities: {
                stop: true,
                options: [
                    { type: 'select', key: 'model', label: 'Model', choices: [{ id: 'opus-5-5-1m', label: 'Opus 5.5 (1M)' }, { id: 'haiku-4-5', label: 'Haiku 4.5' }] },
                    { type: 'select', key: 'effort', label: 'Effort', choices: [{ id: 'low', label: 'Low' }, { id: 'max', label: 'Max' }] },
                    { type: 'toggle', key: 'fast_mode', label: 'Fast mode' },
                ],
            },
            defaults: {},
        }
    }
    if (channel === 'spaces:getAgentCapabilities') {
        return { capabilities: { stop, options: [{ type: 'select', key: 'environment', label: 'Env', choices: [{ id: 'api', label: 'payments-api' }] }] } }
    }
    if (channel === 'spaces:cancelInvocation') return { invocation: invocation(args.invocationId!, 'cancelled') }
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

const names = new Map([['echo', 'Echo'], ['harsh', 'Harsh'], ['claude', 'Claude']])
function lines(list: spaces.Invocation[], viewer: { selfId: string; isAdmin?: boolean; member?: boolean }, orgId = `org-${Math.random()}`, node: ReactNode = <InvocationLines messageId="m1" />) {
    return render(
        <SpaceAccessContext.Provider value={{ member: viewer.member ?? true, writable: viewer.member ?? true, archived: false, join: () => {}, joining: false }}>
        <SpaceMembersProvider members={names}>
            <SpaceInvocationsProvider byMessage={new Map([['m1', list]])} orgId={orgId} selfId={viewer.selfId} isAdmin={viewer.isAdmin ?? false}>
                {node}
            </SpaceInvocationsProvider>
        </SpaceMembersProvider>
        </SpaceAccessContext.Provider>,
    )
}
const atEnd = <AgentActivity threadRootId="m1" />

// Under a message, only what needs a person or went wrong (2026-12-07; the whole status before).
describe('InvocationLines', () => {
    it('says only that an agent waits, couldn’t finish, or didn’t take it', () => {
        const { container } = lines(
            [
                invocation('a', 'working', { activity: 'Running tests' }),
                invocation('b', 'waiting', { activity: 'Approve the migration?' }),
                invocation('c', 'refused', { refusal: { reason: 'hop_limit', message: 'Too many agent hand-offs.' } }),
                invocation('d', 'queued'),
                invocation('e', 'done'),
                invocation('f', 'failed', { error: 'out of credit' }),
                invocation('g', 'cancelled'),
                invocation('h', 'working', { steers: 'a', foldedAt: NOW }),
            ],
            { selfId: 'gagan' },
        )
        expect(screen.getByText('Echo is waiting: Approve the migration?')).toBeInTheDocument()
        expect(screen.getByText('Echo didn’t take this: Too many agent hand-offs.')).toBeInTheDocument()
        expect(screen.getByText('Echo couldn’t finish: out of credit')).toBeInTheDocument()
        expect(container.querySelectorAll('[data-invocation]')).toHaveLength(3)
        expect(screen.queryByText(/folded|will get to this|Running tests/)).toBeNull()
    })

    it('names a person’s own agent as theirs when it couldn’t finish (2026-12-24)', () => {
        lines([invocation('o', 'failed', { agentId: 'harsh', ownAgent: true, error: 'no Rowboat account here' })], { selfId: 'harsh' })
        expect(screen.getByText('Harsh’s Rowboat couldn’t finish: no Rowboat account here')).toBeInTheDocument()
    })

    it('keeps the waiting line visible without controls in a preview', () => {
        lines([invocation('w', 'waiting', { activity: 'Which env?' })], { selfId: 'harsh', isAdmin: true, member: false })
        expect(screen.getByText('Echo is waiting: Which env?')).toBeInTheDocument()
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })
})

// At the end of the thread, one row per agent at work in it (2026-12-07).
describe('AgentActivity', () => {
    it('shows each agent at work once, in plain words, and folded follow-ups add nothing', () => {
        const { container } = lines(
            [
                invocation('a', 'working', { activity: 'is running `cd /home/user/x && git show origin/main:src/a.tsx`' }),
                invocation('b', 'queued'),
                invocation('s', 'working', { steers: 'a', foldedAt: NOW }),
                invocation('c', 'pending', { agentId: 'claude' }),
                invocation('d', 'waiting', { agentId: 'harsh-bot' }),
                invocation('e', 'working', { id: 'other', conversation: { spaceId: 'S', threadRootId: 'm9' } }),
            ],
            { selfId: 'gagan' },
            undefined,
            atEnd,
        )
        const rows = container.querySelectorAll('[data-agent-at-work]')
        expect(rows).toHaveLength(2)
        // The words beside the orb (whose no-WebGL face is initials).
        const said = (row: Element) => row.querySelector('.spaces-agent-said')!.textContent!.replace(/\s+/g, ' ')
        expect(said(rows[0]!)).toBe('Echo is looking at the changes')
        expect(rows[0]!.textContent).not.toContain('git show')
        expect(said(rows[1]!)).toBe('Claude is starting')
    })

    it('a person’s own agent reads as theirs, never as the person at work (2026-12-24)', () => {
        // Its invocation names the person as `agentId`: there is no agent member to name.
        const { container } = lines([invocation('o', 'working', { agentId: 'harsh', ownAgent: true })], { selfId: 'gagan' }, undefined, atEnd)
        const row = container.querySelector('[data-agent-at-work]')!
        expect(row.querySelector('.spaces-agent-said')!.textContent!.replace(/\s+/g, ' ')).toBe('Harsh’s Rowboat is working')
    })

    it('offers Stop to an admin only when the agent can stop', async () => {
        stop = true
        lines([invocation('w', 'working')], { selfId: 'ramnique', isAdmin: true }, undefined, atEnd)
        fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:cancelInvocation', expect.objectContaining({ invocationId: 'w' })))
        cleanup()
        stop = false
        lines([invocation('w2', 'working')], { selfId: 'harsh' }, undefined, atEnd)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getAgentCapabilities', expect.anything()))
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })

    it('lets the invoker cancel a request the agent hasn’t picked up, from the message’s menu', async () => {
        const menu = <DropdownMenu open><DropdownMenuContent><CancelRequestItems messageId="m1" /></DropdownMenuContent></DropdownMenu>
        lines([invocation('q', 'queued'), invocation('s', 'pending', { steers: 'turn' }), invocation('w', 'working')], { selfId: 'harsh' }, undefined, menu)
        const items = await screen.findAllByRole('menuitem', { name: 'Cancel request to Echo' })
        expect(items).toHaveLength(2)
        fireEvent.click(items[0]!)
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:cancelInvocation', expect.objectContaining({ invocationId: 'q' })))
    })
})

describe('plainActivity', () => {
    it('reads a command as running one, a path as its file, and nothing as working', () => {
        expect(plainActivity('is running `npm test`')).toBe('Running the tests')
        expect(plainActivity('is running `ls -la`')).toBe('Looking around the project')
        expect(plainActivity('is running `./deploy.sh`')).toBe('Running a command')
        expect(plainActivity('is reading /home/user/workspaces/rowboat/src/invocation-lines.tsx')).toBe('Reading invocation-lines.tsx')
        expect(plainActivity('is editing src/thread-pane.tsx')).toBe('Editing thread-pane.tsx')
        expect(plainActivity('Starting a workspace')).toBe('Starting a workspace')
        expect(plainActivity(undefined)).toBe('Working')
    })

    it('reads a command by what it is for (2026-12-12)', () => {
        expect(plainActivity('is running `cd apps/x && npx tsc -b`')).toBe('Checking types')
        expect(plainActivity('is running `gh pr create --base main`')).toBe('Opening a pull request')
        expect(plainActivity('is running `git push -u origin x`')).toBe('Pushing changes')
        expect(plainActivity('is running `rg -n foo src`')).toBe('Searching the code')
        expect(plainActivity('is running `pnpm vitest run src`')).toBe('Running the tests')
    })

    it('reads a tool by what it does, never by its MCP name (2026-12-12)', () => {
        expect(plainActivity('is using mcp__rowboat__post_message')).toBe('Posting an update')
        expect(plainActivity('Using mcp__rowboat__read_thread')).toBe('Reading the thread')
        expect(plainActivity('is using mcp__rowboat__brand_new_tool')).toBe('Using brand new tool')
        expect(plainActivity('is using mcp__linear__create_issue')).toBe('Using Linear')
        expect(plainActivity('is using mcp__google-calendar__list_events')).toBe('Using Google Calendar')
    })
})

// An agent's options on the caret beside its name (2026-12-05; the strip under the box before).
describe('AgentOptionsCaret', () => {
    const agent = (id: string, displayName: string) => ({ id, displayName, role: 'member', kind: 'agent' }) as spaces.Member
    function caret(member: spaces.Member, picks: Partial<AgentPicks> = {}, node = <AgentOptionsCaret agentId={member.id} />) {
        const onChange = vi.fn()
        vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} unobserve() {} })
        Element.prototype.scrollIntoView ??= () => {}
        render(
            <SpaceRefsProvider refs={{ orgId: `org-caret-${Math.random()}`, orgAddress: 'x', spaceId: 'S' }}>
                <SpaceMembersProvider members={new Map([[member.id, member.displayName]])}>
                    <SpaceProfilesProvider members={[member]} here={new Set()} selfId="harsh">
                        <AgentPicksContext.Provider value={{ values: {}, onChange, lastUsed: () => ({}), ...picks }}>{node}</AgentPicksContext.Provider>
                    </SpaceProfilesProvider>
                </SpaceMembersProvider>
            </SpaceRefsProvider>,
        )
        return onChange
    }

    it('opens an agent’s declared options and reports the pick for this message', async () => {
        const onChange = caret(agent('echo', 'Echo'))
        fireEvent.click(await screen.findByRole('button', { name: "Echo's options" }))
        fireEvent.click(await waitFor(() => byHint('Echo Env')))
        fireEvent.click(await screen.findByRole('option', { name: /payments-api/ }))
        expect(onChange).toHaveBeenCalledWith({ echo: { environment: 'api' } })
    })

    it('shows nothing outside a composer', async () => {
        render(
            <SpaceRefsProvider refs={{ orgId: 'org-caret-none', orgAddress: 'x', spaceId: 'S' }}>
                <SpaceProfilesProvider members={[agent('echo', 'Echo')]} here={new Set()} selfId="harsh">
                    <AgentOptionsCaret agentId="echo" />
                </SpaceProfilesProvider>
            </SpaceRefsProvider>,
        )
        expect(screen.queryByRole('button')).toBeNull()
        expect(invoke).not.toHaveBeenCalled()
    })

    it('shows the usual settings, the thread’s last over the owner’s defaults, and a pick equal to them is no pick', async () => {
        const onChange = caret(agent('coder', 'Coder'), { lastUsed: () => ({ environment: 'web' }) })
        fireEvent.click(await screen.findByRole('button', { name: "Coder's options" }))
        expect(await waitFor(() => byHint('Coder Env'))).toHaveTextContent('Env: web-app')
        const plan = screen.getByRole('button', { name: 'Plan first' })
        expect(plan).toHaveAttribute('aria-pressed', 'true')
        fireEvent.click(plan)
        expect(onChange).toHaveBeenLastCalledWith({ coder: { plan_first: false } })
        fireEvent.click(byHint('Coder Env'))
        fireEvent.click(await screen.findByRole('option', { name: /^web-app/ }))
        expect(onChange).toHaveBeenLastCalledWith({})
    })

    it('marks picks made for this message, and goes back to the usual settings', async () => {
        const onChange = caret(agent('coder', 'Coder'), { values: { coder: { plan_first: false } } })
        const button = await screen.findByRole('button', { name: "Coder's options" })
        expect(button).toHaveAttribute('data-changed')
        expect(button).toHaveAttribute('title', 'Coder: Plan first off')
        fireEvent.click(button)
        expect(await screen.findByRole('button', { name: 'Plan first' })).toHaveAttribute('aria-pressed', 'false')
        fireEvent.click(screen.getByRole('button', { name: 'Back to the usual settings' }))
        expect(onChange).toHaveBeenCalledWith({})
    })

    it('shows Model and Effort as one picker: the model on the pill, its effort on hover', async () => {
        const onChange = caret(agent('claude', 'Claude'))
        fireEvent.click(await screen.findByRole('button', { name: "Claude's options" }))
        const pill = await waitFor(() => byHint('Claude Model'))
        expect(pill).toHaveTextContent('Model: default')
        expect(queryByHint('Claude Effort')).toBeNull() // no separate effort pill
        expect(screen.getByRole('button', { name: 'Fast mode' })).toBeInTheDocument()
        fireEvent.click(pill)
        fireEvent.mouseEnter(await screen.findByRole('option', { name: /Haiku 4.5/ }))
        fireEvent.click(await screen.findByRole('button', { name: 'Max' }))
        expect(onChange).toHaveBeenCalledWith({ claude: { model: 'haiku-4-5', effort: 'max' } })
    })

    it('sits on an agent’s mention in the composer, which still writes the mention as its token', async () => {
        const box: { editor: Editor | null } = { editor: null }
        function Box() {
            const editor = useEditor({ extensions: composerExtensions(() => ''), content: '[@Coder](#member:coder) and [@Harsh](#member:harsh) fix it' })
            useEffect(() => {
                box.editor = editor
            })
            return <EditorContent editor={editor} />
        }
        const onChange = caret(agent('coder', 'Coder'), {}, <Box />)
        fireEvent.click(await screen.findByRole('button', { name: "Coder's options" }))
        fireEvent.click(await screen.findByRole('button', { name: 'Plan first' }))
        expect(onChange).toHaveBeenCalledWith({ coder: { plan_first: false } })
        expect(screen.getAllByRole('button', { name: /options/ })).toHaveLength(1) // a person's pill has none
        expect(composerMarkdown(box.editor!)).toBe('[@Coder](#member:coder) and [@Harsh](#member:harsh) fix it')
    })

    it('sits on the follow-up line, for the agent a reply that mentions no one goes to', async () => {
        caret(agent('echo', 'Echo'), {}, <FollowUpLine agentId="echo" agentName="Echo" peopleOnly={false} onPeopleOnly={vi.fn()} />)
        expect(await screen.findByRole('button', { name: "Echo's options" })).toBeInTheDocument()
    })
})


describe('activity popover', () => {
    const history = (count: number): spaces.InvocationActivity[] => Array.from({ length: count }, (_, i) => ({
        id: String(i), at: NOW, state: 'working', activity: `is running step ${i + 1}`,
    }))
    function tree(count: number, state: spaces.InvocationState = 'working') {
        return <SpaceMembersProvider members={names}>
            <SpaceInvocationsProvider byMessage={new Map([['m1', [invocation('turn-history', state, { activity: `is running step ${count}`, activityHistory: history(count) })]]])} orgId="popover-org" selfId="harsh" isAdmin={false}>
                <AgentActivity threadRootId="m1" />
            </SpaceInvocationsProvider>
        </SpaceMembersProvider>
    }

    it('opens on focus with earlier activity and preserves the current line formatting', async () => {
        render(tree(3))
        const trigger = screen.getByRole('button', { name: 'Echo activity for this turn' })
        fireEvent.focus(trigger)
        const region = await screen.findByRole('region', { name: 'Echo activity history' })
        expect(region.textContent).toContain('Running step 1')
        expect(region.textContent).toContain('Running step 3')
        fireEvent.keyDown(trigger, { key: 'Escape' })
        await waitFor(() => expect(screen.queryByRole('region', { name: 'Echo activity history' })).toBeNull())
    })

    it('follows new entries, holds the position when scrolled up, resumes at the bottom, and closes on completion', async () => {
        const height = vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockReturnValue(1000)
        const client = vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockReturnValue(200)
        try {
            const { rerender } = render(tree(3))
            fireEvent.click(screen.getByRole('button', { name: 'Echo activity for this turn' }))
            const region = await screen.findByRole('region', { name: 'Echo activity history' })
            expect(region.scrollTop).toBe(1000)
            height.mockReturnValue(1200)
            rerender(tree(4))
            expect(region.scrollTop).toBe(1200)
            fireEvent.scroll(region, { target: { scrollTop: 150 } })
            height.mockReturnValue(1400)
            rerender(tree(5))
            expect(region.scrollTop).toBe(150)
            fireEvent.scroll(region, { target: { scrollTop: 1200 } })
            height.mockReturnValue(1600)
            rerender(tree(6))
            expect(region.scrollTop).toBe(1600)
            rerender(tree(6, 'done'))
            expect(screen.queryByRole('region', { name: 'Echo activity history' })).toBeNull()
        } finally {
            height.mockRestore()
            client.mockRestore()
        }
    })
})
