import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MotionGlobalConfig } from 'motion/react'
import type { spaces } from '@x/shared'
import type { HuddleWindowPayload } from '@x/shared/dist/huddle.js'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('./huddle-call', () => ({
    HuddleCall: (props: { spaceId: string; group?: boolean; team?: Array<{ id: string }>; onHangUp: (lines: unknown[], items?: unknown[]) => void }) => {
        h.hangUp = props.onHangUp
        h.callSpace = props.spaceId
        h.group = props.group ? (props.team ?? []).map((m) => m.id) : null
        return null
    },
}))
vi.mock('./huddle-live-call', () => ({
    HuddleLiveCall: (props: { voice?: string; agentId: string }) => {
        h.liveCall = { voice: props.voice, agentId: props.agentId }
        return null
    },
}))
vi.mock('./huddle-live-group', () => ({
    HuddleLiveGroup: (props: { onUnavailable: (why: string) => void }) => {
        h.liveGroup = props.onUnavailable
        return null
    },
}))
vi.mock('@/lib/huddle-live-connection', () => ({
    liveKey: (agentId: string, voice: string) => `${agentId}:${voice}`,
    prestartLive: (key: string) => { h.prestarts.push(key) },
    dropPrestarted: () => { h.drops++ },
}))
vi.mock('@/hooks/use-voice-available', () => ({ useVoiceInputAvailable: () => h.voice }))
vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

const h = vi.hoisted(() => ({ prestarts: [] as string[], drops: 0, live: false, liveCall: null as null | { voice?: string; agentId: string }, voice: true, callSpace: '', group: null as null | string[], liveGroup: null as null | ((why: string) => void), hangUp: null as null | ((lines: unknown[], items?: unknown[]) => void), extract: null as null | (() => Promise<unknown>) }))

import { HuddleWindow } from './huddle-window'
import { huddleWindowAgents } from '@/lib/huddle-briefing'

// The huddle window (2026-11-25): start, then the call. Hanging up posts
// the recap and closes the window; since 2026-12-19 there is no review and
// nothing to approve (Arjun: "It should just be a huddle").

beforeAll(() => { MotionGlobalConfig.skipAnimations = true })
afterEach(cleanup)

const payload: HuddleWindowPayload = {
    orgId: 'org-1', selfMemberId: 'gagan', spaceId: 'S1', spaceName: 'general',
    agents: [{ id: 'AGENT1', name: 'Atlas', briefing: 'Merged #1402.' }, { id: 'AGENT3', name: 'Scout', briefing: '' }],
}

const extract = { done: ['Shipped the refresh fix'], broken: ['Thread pane flickers'], asked: [] as string[] }

const posts: Array<Record<string, unknown>> = []
const closed = vi.fn()
let current: HuddleWindowPayload | null = payload
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>) => {
    if (channel === 'huddle:getPayload') return { payload: current }
    if (channel === 'huddle:liveAvailable') return { available: h.live }
    if (channel === 'huddle:liveVoices') return {
        voices: [{ id: 'marin', label: 'Marin', note: 'North American' }, { id: 'halo', label: 'Halo', note: 'British, feminine' }, { id: 'stone', label: 'Stone', note: 'Irish, masculine' }],
        defaults: { AGENT1: 'marin', AGENT3: 'stone' },
    }
    if (channel === 'huddle:setLayout') return {}
    if (channel === 'spaces:extractHuddle') return h.extract ? h.extract() : extract
    if (channel === 'spaces:postMessage') {
        posts.push(args)
        const id = args.threadRoot ? 'REPLY1' : 'ROOT1'
        return { message: { id, offset: posts.length }, invocations: [] }
    }
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    posts.length = 0
    current = payload
    h.voice = true
    h.live = false
    h.liveCall = null
    h.prestarts = []
    h.drops = 0
    localStorage.clear()
    h.extract = null
    h.hangUp = null
    h.group = null
    h.liveGroup = null
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
    closed.mockClear()
    window.close = closed
})

/** Start, once the window knows which voice it has (it waits for that). */
const startHuddle = async () => {
    const start = await screen.findByRole('button', { name: /Start huddle/ })
    await waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)
}

/** Start a call and hang up with what was said. */
const talkAndHangUp = async (lines: unknown[] = [{ who: 'you', text: 'I shipped the fix. It flickers.' }], items: unknown[] = []) => {
    render(<HuddleWindow />)
    await startHuddle()
    await waitFor(() => expect(h.hangUp).not.toBeNull())
    expect(h.callSpace).toBe('S1')
    await act(async () => h.hangUp!(lines, items))
}
const done = async () => fireEvent.click(await screen.findByRole('button', { name: 'Done' }))

describe('HuddleWindow', () => {
    it('starts on the first agent and lets you pick another', async () => {
        render(<HuddleWindow />)
        expect(await screen.findByRole('heading', { name: 'Huddle with Atlas' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('radio', { name: 'Scout' }))
        expect(screen.getByRole('heading', { name: 'Huddle with Scout' })).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('button', { name: /Start huddle/ })).toBeEnabled())
    })

    // A group is on our own voices even where GPT-Live is offered (2026-12-20), and ends in one recap that names them all.
    it('starts a group of the agents picked, and posts one recap for all of them', async () => {
        h.live = true
        render(<HuddleWindow />)
        fireEvent.click(await screen.findByRole('button', { name: 'Group' }))
        expect(screen.queryByRole('combobox')).toBeNull()
        fireEvent.click(screen.getByRole('checkbox', { name: 'Atlas' }))
        expect(screen.getByRole('button', { name: /Start huddle/ })).toBeDisabled()
        fireEvent.click(screen.getByRole('checkbox', { name: 'Scout' }))
        await startHuddle()
        await waitFor(() => expect(h.group).toEqual(['AGENT1', 'AGENT3']))
        expect(h.liveCall).toBeNull()
        await act(async () => h.hangUp!([{ who: 'you', text: 'Morning. It flickers.' }, { who: 'agent', text: 'I have it.', speaker: { id: 'AGENT3', name: 'Scout' } }]))
        await done()
        await waitFor(() => expect(closed).toHaveBeenCalled())
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas and Scout', transcript: 'You: Morning. It flickers.\nScout: I have it.' })
        expect(posts).toHaveLength(1)
        expect(posts[0]!.body).toMatch(/^\*\*Huddle with Atlas and Scout\*\*/)
    })

    // The prototype (2026-12-23): only once it is turned on, and the speech loop if it can't start.
    it('runs a group of two on GPT-Live when that is turned on, and on our own voices when it cannot start', async () => {
        h.live = true
        localStorage.setItem('huddle:groupLive', '1')
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        render(<HuddleWindow />)
        fireEvent.click(await screen.findByRole('button', { name: 'Group' }))
        fireEvent.click(screen.getByRole('checkbox', { name: 'Atlas' }))
        fireEvent.click(screen.getByRole('checkbox', { name: 'Scout' }))
        await startHuddle()
        await waitFor(() => expect(h.liveGroup).not.toBeNull())
        expect(h.group).toBeNull()
        act(() => h.liveGroup!('busy'))
        await waitFor(() => expect(h.group).toEqual(['AGENT1', 'AGENT3']))
    })

    it('says a group of more than two on GPT-Live costs more, before it starts', async () => {
        h.live = true
        localStorage.setItem('huddle:groupLive', '1')
        current = { ...payload, agents: [...payload.agents, { id: 'AGENT4', name: 'Pearl', briefing: '' }] }
        render(<HuddleWindow />)
        fireEvent.click(await screen.findByRole('button', { name: 'Group' }))
        fireEvent.click(screen.getByRole('checkbox', { name: 'Atlas' }))
        fireEvent.click(screen.getByRole('checkbox', { name: 'Scout' }))
        fireEvent.click(screen.getByRole('checkbox', { name: 'Pearl' }))
        await startHuddle()
        const popup = await screen.findByRole('alertdialog', { name: 'More agents cost more' })
        expect(popup).toHaveTextContent('A huddle with 3 agents uses about 3 times the credits of one.')
        fireEvent.click(within(popup).getByRole('button', { name: 'Cancel' }))
        await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull())
        expect(h.liveGroup).toBeNull()
        await startHuddle()
        fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Start huddle' }))
        await waitFor(() => expect(h.liveGroup).not.toBeNull())
        // Said every time, until they tick it away.
        expect(localStorage.getItem('huddle:groupCostNote')).toBeNull()
    })

    it('stops saying so once "Don’t show this again" is ticked and the huddle started', async () => {
        h.live = true
        localStorage.setItem('huddle:groupLive', '1')
        current = { ...payload, agents: [...payload.agents, { id: 'AGENT4', name: 'Pearl', briefing: '' }] }
        const pick = async () => {
            render(<HuddleWindow />)
            fireEvent.click(await screen.findByRole('button', { name: 'Group' }))
            for (const name of ['Atlas', 'Scout', 'Pearl']) fireEvent.click(screen.getByRole('checkbox', { name }))
            await startHuddle()
        }
        await pick()
        const popup = await screen.findByRole('alertdialog')
        fireEvent.click(within(popup).getByRole('checkbox', { name: 'Don’t show this again' }))
        fireEvent.click(within(popup).getByRole('button', { name: 'Start huddle' }))
        await waitFor(() => expect(h.liveGroup).not.toBeNull())
        cleanup()
        h.liveGroup = null
        await pick()
        await waitFor(() => expect(h.liveGroup).not.toBeNull())
        expect(screen.queryByRole('alertdialog')).toBeNull()
    })

    // GPT-Live's voice (2026-12-02): picked before the call, with a default, kept per agent.
    it('offers GPT-Live’s voices before the call, each agent’s default first chosen, and starts the call in the one picked', async () => {
        h.live = true
        render(<HuddleWindow />)
        const picker = await screen.findByRole('combobox', { name: 'Atlas’s voice' })
        expect(picker).toHaveValue('marin')
        expect(screen.getByRole('option', { name: 'Marin · North American · default' })).toBeInTheDocument()
        fireEvent.change(picker, { target: { value: 'halo' } })
        // Another agent has its own default, and Atlas keeps the pick.
        fireEvent.click(screen.getByRole('radio', { name: /Scout/ }))
        expect(screen.getByRole('combobox', { name: 'Scout’s voice' })).toHaveValue('stone')
        fireEvent.click(screen.getByRole('radio', { name: /Atlas/ }))
        expect(screen.getByRole('combobox', { name: 'Atlas’s voice' })).toHaveValue('halo')
        fireEvent.click(screen.getByRole('button', { name: 'Start huddle' }))
        await waitFor(() => expect(h.liveCall).toEqual({ voice: 'halo', agentId: 'AGENT1' }))
        // In the call there is nothing to change it with.
        expect(screen.queryByRole('combobox')).toBeNull()
    })

    // Made while the start screen shows, so Start finds it up (2026-12-07): one for the agent and voice
    // settled on, another when either changes, none for the classic call, and hung up when the window goes.
    it('makes the call ahead for the agent and voice on screen, and lets it go when the window closes', async () => {
        h.live = true
        const { unmount } = render(<HuddleWindow />)
        await waitFor(() => expect(h.prestarts).toEqual(['AGENT1:marin']))
        fireEvent.change(screen.getByRole('combobox', { name: 'Atlas’s voice' }), { target: { value: 'halo' } })
        await waitFor(() => expect(h.prestarts).toEqual(['AGENT1:marin', 'AGENT1:halo']))
        fireEvent.click(screen.getByRole('radio', { name: /Scout/ }))
        await waitFor(() => expect(h.prestarts).toEqual(['AGENT1:marin', 'AGENT1:halo', 'AGENT3:stone']))
        unmount()
        expect(h.drops).toBe(1)
    })

    it('makes no call ahead where the classic call is used', async () => {
        render(<HuddleWindow />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Start huddle/ })).toBeEnabled())
        await new Promise((r) => setTimeout(r, 400))
        expect(h.prestarts).toEqual([])
    })

    it('remembers a picked voice for next time', async () => {
        h.live = true
        localStorage.setItem('huddle:liveVoicePicks', JSON.stringify({ AGENT1: 'stone' }))
        render(<HuddleWindow />)
        expect(await screen.findByRole('combobox', { name: 'Atlas’s voice' })).toHaveValue('stone')
    })

    // Nothing on screen names the voice or offers a choice (2026-12-02): GPT-Live where it is offered, else the classic call.
    it('offers no choice of voice engine, and uses the classic call, with no voice picker, where GPT-Live isn’t offered', async () => {
        h.live = true
        const { unmount } = render(<HuddleWindow />)
        expect(await screen.findByRole('combobox', { name: 'Atlas’s voice' })).toBeInTheDocument()
        expect(screen.queryByRole('radiogroup', { name: /engine/i })).toBeNull()
        expect(screen.queryByText(/GPT-Live|Classic/)).toBeNull()
        unmount()
        h.live = false
        render(<HuddleWindow />)
        // Start is enabled once the check for GPT-Live answers; found before that, it is still disabled.
        await waitFor(() => expect(screen.getByRole('button', { name: /Start huddle/ })).toBeEnabled())
        expect(screen.queryByRole('combobox')).toBeNull()
        h.callSpace = ''
        fireEvent.click(screen.getByRole('button', { name: /Start huddle/ }))
        await waitFor(() => expect(h.callSpace).not.toBe(''))
        expect(h.liveCall).toBeNull()
    })

    it('can’t start when voice isn’t set up', async () => {
        h.voice = false
        render(<HuddleWindow />)
        expect(await screen.findByRole('button', { name: /Start huddle/ })).toBeDisabled()
        expect(await screen.findByText(/Voice needs a Rowboat sign-in/)).toBeInTheDocument()
    })

    it('says so when the huddle is gone', async () => {
        current = null
        render(<HuddleWindow />)
        expect(await screen.findByText(/This huddle has ended/)).toBeInTheDocument()
    })

    it('says where what you ask for is started, and nothing about approving', async () => {
        render(<HuddleWindow />)
        expect(await screen.findByText('Talk through your day. Ask for a thread or a task and it’s started in general.')).toBeInTheDocument()
        expect(screen.queryByText(/approve/i)).toBeNull()
    })
})

// 2026-12-19: hanging up ends the huddle. No review, no task list, no approval. 2026-12-21: a wrap-up
// shows the recap and what was handed off, to read; Done closes the window.
describe('hanging up', () => {
    it('posts the recap on its own, with no tasks and no mention, and closes the window on Done', async () => {
        await talkAndHangUp()
        expect(await screen.findByRole('heading', { name: 'Wrapped up' })).toBeInTheDocument()
        expect(screen.getByText('Thread pane flickers')).toBeInTheDocument()
        expect(closed).not.toHaveBeenCalled()
        await done()
        await waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas', transcript: 'You: I shipped the fix. It flickers.' })
        expect(posts).toHaveLength(1)
        expect(posts[0]).toMatchObject({ orgId: 'org-1', spaceId: 'S1', session: { title: expect.stringMatching(/^Huddle with Atlas · /) } })
        expect(posts[0]!.body).toContain('**Still broken**\n- Thread pane flickers')
        expect(posts[0]!.body).not.toContain('#member:')
        expect(posts[0]!.threadRoot).toBeUndefined()
        // Nothing to review on the way: no checkbox, no approve, and the window never grows for one.
        expect(screen.queryByRole('checkbox')).toBeNull()
        expect(screen.queryByRole('button', { name: /Approve|Post summary/ })).toBeNull()
        expect(invoke.mock.calls.filter((c) => c[0] === 'huddle:setLayout').map((c) => (c[1] as { layout: string }).layout)).not.toContain('review')
    })

    it('says it is wrapping up while the recap is written', async () => {
        let finish!: (v: unknown) => void
        h.extract = () => new Promise((resolve) => { finish = resolve })
        await talkAndHangUp()
        expect(await screen.findByText('Wrapping up…')).toBeInTheDocument()
        expect(closed).not.toHaveBeenCalled()
        await act(async () => finish(extract))
        await done()
        await waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
    })

    it('shows what the call handed off, to open, with nothing to approve', async () => {
        await talkAndHangUp(undefined, [
            { id: 'e1', kind: 'thread', title: 'Fix Safari login', to: 'Claude Code', spaceId: 'S1', rootMessageId: 'R1' },
            { id: 'e2', kind: 'task', title: 'Write the release notes', spaceId: 'S1' },
        ])
        expect(await screen.findByRole('heading', { name: '2 handed off' })).toBeInTheDocument()
        expect(screen.getByText('Thread · for Claude Code')).toBeInTheDocument()
        expect(screen.getByText('Task · not assigned')).toBeInTheDocument()
        expect(screen.queryByRole('checkbox')).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Open: Fix Safari login' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('huddle:openThread', { orgId: 'org-1', spaceId: 'S1', rootMessageId: 'R1' }))
        expect(closed).not.toHaveBeenCalled()
    })

    it('posts nothing when there is nothing to record, and still closes', async () => {
        h.extract = async () => ({ done: [], broken: [], asked: [] })
        await talkAndHangUp([{ who: 'you', text: 'Hey, how are you?' }])
        await waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
        expect(posts).toHaveLength(0)
    })

    it('closes without a recap when it can’t be written, rather than keep you', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        h.extract = async () => { throw new Error('no credits') }
        await talkAndHangUp()
        await waitFor(() => expect(closed).toHaveBeenCalledTimes(1))
        expect(posts).toHaveLength(0)
        expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
        warn.mockRestore()
    })

    it('goes back to the start when nothing was said', async () => {
        await talkAndHangUp([])
        expect(await screen.findByRole('button', { name: /Start huddle/ })).toBeInTheDocument()
        expect(invoke.mock.calls.some((c) => c[0] === 'spaces:extractHuddle')).toBe(false)
        expect(closed).not.toHaveBeenCalled()
    })
})

describe('huddleWindowAgents', () => {
    const me = { id: 'gagan', displayName: 'Gagan', kind: 'human' } as spaces.Member
    const atlas = { id: 'AGENT1', displayName: 'Atlas', kind: 'agent', ownerId: 'gagan' } as spaces.Member
    const theirs = { id: 'AGENT2', displayName: 'Scout', kind: 'agent', ownerId: 'arjun' } as spaces.Member
    const gone = { id: 'AGENT4', displayName: 'Old', kind: 'agent', ownerId: 'gagan', removedAt: '2026-11-01' } as spaces.Member
    // Shared channel agents after yours (exp/huddle-manager, 2026-12-10): not someone else's personal or local agents.
    it('offers your agents that are still here, then the channel agents others own, each with a briefing', () => {
        const personal = { id: 'AGENT5', displayName: 'Private', kind: 'agent', ownerId: 'arjun', personal: true } as spaces.Member
        const local = { id: 'AGENT6', displayName: 'Laptop', kind: 'agent', ownerId: 'arjun', agentConnection: 'local' } as spaces.Member
        const arjun = { id: 'arjun', displayName: 'Arjun', kind: 'human' } as spaces.Member
        const agents = huddleWindowAgents({
            members: [me, arjun, theirs, atlas, gone, personal, local], selfMemberId: 'gagan', roots: [], spaceName: 'general',
            label: (m) => m.displayName, departed: (m) => !!m.removedAt,
        })
        expect(agents.map((a) => [a.name, a.owner])).toEqual([['Atlas', undefined], ['Scout', 'Arjun']])
        expect(agents[0]!.briefing).toContain('Atlas')
    })
})
