import { SpaceAccessContext } from '@/lib/spaces-access'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/lib/toast', () => ({ toast: vi.fn() }))
vi.mock('@/hooks/use-models', () => ({ useModels: () => ({ groups: [], reasoningByKey: {}, defaultModel: null, catalogByProvider: {}, refresh: vi.fn() }) }))

import { InvocationLines, SpaceInvocationsProvider } from './invocation-lines'
import { AgentOptionsCaret } from './agent-chip'
import { AgentPicksContext, type AgentPicks } from './agent-picks'
import { FollowUpLine } from './follow-up-line'
import { composerExtensions, composerMarkdown } from './composer-editor'
import { EditorContent, useEditor, type Editor } from '@tiptap/react'
import { useEffect } from 'react'
import { SpaceMembersProvider, SpaceProfilesProvider } from './member-text'
import { SpaceRefsProvider } from './space-nav'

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

const names = new Map([['echo', 'Echo'], ['harsh', 'Harsh']])
function lines(list: spaces.Invocation[], viewer: { selfId: string; isAdmin?: boolean; member?: boolean }, orgId = `org-${Math.random()}`) {
    return render(
        <SpaceAccessContext.Provider value={{ member: viewer.member ?? true, writable: viewer.member ?? true, archived: false, join: () => {}, joining: false }}>
        <SpaceMembersProvider members={names}>
            <SpaceInvocationsProvider byMessage={new Map([['m1', list]])} orgId={orgId} selfId={viewer.selfId} isAdmin={viewer.isAdmin ?? false}>
                <InvocationLines messageId="m1" />
            </SpaceInvocationsProvider>
        </SpaceMembersProvider>
        </SpaceAccessContext.Provider>,
    )
}

// The line under a message that invoked an agent (Harbor spec §8, 2026-09-30).
describe('InvocationLines', () => {
    it('keeps invocation status visible without mutation controls in a preview', async () => {
        lines([invocation('q', 'queued'), invocation('w', 'working')], { selfId: 'harsh', isAdmin: true, member: false })
        expect(screen.getByText('Echo will get to this next')).toBeInTheDocument()
        await screen.findByText('Echo is typing…')
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })

    it('says what the agent is doing, and nothing once it is done', () => {
        const { container } = lines(
            [
                invocation('a', 'working', { activity: 'Running tests' }),
                invocation('b', 'waiting', { activity: 'Approve the migration?' }),
                invocation('c', 'refused', { refusal: { reason: 'hop_limit', message: 'Too many agent hand-offs.' } }),
                invocation('d', 'queued'),
                invocation('e', 'done'),
            ],
            { selfId: 'gagan' },
        )
        expect(screen.getByText('Echo is working · Running tests')).toBeInTheDocument()
        expect(screen.getByText('Echo is waiting: Approve the migration?')).toBeInTheDocument()
        expect(screen.getByText('Echo didn’t take this: Too many agent hand-offs.')).toBeInTheDocument()
        expect(screen.getByText('Echo will get to this next')).toBeInTheDocument()
        expect(container.querySelector('[data-invocation="done"]')).toBeNull()
        // Not the invoker, not an admin: no Cancel, no Stop.
        expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })

    it('lets the invoker cancel what is queued', async () => {
        lines([invocation('q', 'queued')], { selfId: 'harsh' })
        fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:cancelInvocation', expect.objectContaining({ invocationId: 'q' })))
    })

    it('offers Stop to an admin only when the agent can stop', async () => {
        stop = true
        lines([invocation('w', 'working')], { selfId: 'ramnique', isAdmin: true })
        fireEvent.click(await screen.findByRole('button', { name: 'Stop' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:cancelInvocation', expect.objectContaining({ invocationId: 'w' })))
        cleanup()
        stop = false
        lines([invocation('w2', 'working')], { selfId: 'harsh' })
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getAgentCapabilities', expect.anything()))
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
    })

    // A message folded into the running turn (steers, 2026-11-05): says so, cancellable until taken, never stopped on its own.
    it('says a steer is being added, then folded in, with Cancel while pending and no Stop of its own', async () => {
        stop = true
        lines([invocation('s1', 'pending', { steers: 'turn' }), invocation('s2', 'working', { steers: 'turn', foldedAt: new Date().toISOString() })], { selfId: 'harsh' })
        expect(screen.getByText('Adding this to what Echo is doing')).toBeInTheDocument()
        expect(screen.getByText('Echo folded this into its current turn')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Cancel' })).toBeInTheDocument()
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('spaces:getAgentCapabilities', expect.anything()))
        expect(screen.queryByRole('button', { name: 'Stop' })).toBeNull()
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
        fireEvent.click(await screen.findByTitle('Echo Env'))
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
        expect(await screen.findByTitle('Coder Env')).toHaveTextContent('Env: web-app')
        const plan = screen.getByRole('button', { name: 'Plan first' })
        expect(plan).toHaveAttribute('aria-pressed', 'true')
        fireEvent.click(plan)
        expect(onChange).toHaveBeenLastCalledWith({ coder: { plan_first: false } })
        fireEvent.click(screen.getByTitle('Coder Env'))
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
        const pill = await screen.findByTitle('Claude Model')
        expect(pill).toHaveTextContent('Model: default')
        expect(screen.queryByTitle('Claude Effort')).toBeNull() // no separate effort pill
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
                <InvocationLines messageId="m1" />
            </SpaceInvocationsProvider>
        </SpaceMembersProvider>
    }

    it('opens on focus with earlier activity and preserves the current line formatting', async () => {
        render(tree(3))
        const trigger = screen.getByRole('button', { name: 'Echo activity for this turn' })
        fireEvent.focus(trigger)
        const region = await screen.findByRole('region', { name: 'Echo activity history' })
        expect(region.textContent).toContain('Echo is running step 1')
        expect(region.textContent).toContain('Echo is running step 3')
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
