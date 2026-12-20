import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { MotionGlobalConfig } from 'motion/react'
import type { spaces } from '@x/shared'
import type { HuddleWindowPayload } from '@x/shared/dist/huddle.js'

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('./huddle-call', () => ({
    HuddleCall: (props: { spaceId: string; group?: boolean; team?: Array<{ id: string }>; onHangUp: (lines: unknown[], tasks: unknown[], dropped: string[]) => void }) => {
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

const h = vi.hoisted(() => ({ prestarts: [] as string[], drops: 0, live: false, liveCall: null as null | { voice?: string; agentId: string }, voice: true, callSpace: '', group: null as null | string[], hangUp: null as null | ((lines: unknown[], tasks: unknown[], dropped: string[]) => void), extract: null as null | (() => Promise<unknown>) }))

import { HuddleWindow } from './huddle-window'
import { huddleWindowAgents } from '@/lib/huddle-briefing'

// The huddle window (2026-11-25): start, call, review, post. Posting
// opens the Huddle thread in the main window and closes this one.

beforeAll(() => { MotionGlobalConfig.skipAnimations = true })
afterEach(cleanup)

const payload: HuddleWindowPayload = {
    orgId: 'org-1', selfMemberId: 'gagan', spaceId: 'S1', spaceName: 'general',
    agents: [{ id: 'AGENT1', name: 'Atlas', briefing: 'Merged #1402.' }, { id: 'AGENT3', name: 'Scout', briefing: '' }],
}

const extract = {
    summary: { done: ['Shipped the refresh fix'], broken: ['Thread pane flickers'], asked: [] },
    tasks: [
        { kind: 'pr', title: 'Stop the flicker', detail: 'Throttle the observer.', quote: 'it flickers', asked: false },
        { kind: 'issue', title: 'Android icons are wrong', detail: '', quote: 'file an issue', asked: true },
    ],
}

const posts: Array<Record<string, unknown>> = []
let current: HuddleWindowPayload | null = payload
const invoke = vi.fn(async (channel: string, args: Record<string, unknown>) => {
    if (channel === 'huddle:getPayload') return { payload: current }
    if (channel === 'huddle:liveAvailable') return { available: h.live }
    if (channel === 'huddle:liveVoices') return {
        voices: [{ id: 'marin', label: 'Marin', note: 'North American' }, { id: 'halo', label: 'Halo', note: 'British, feminine' }, { id: 'stone', label: 'Stone', note: 'Irish, masculine' }],
        defaults: { AGENT1: 'marin', AGENT3: 'stone' },
    }
    if (channel === 'huddle:setLayout' || channel === 'huddle:posted') return {}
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
    ;(window as unknown as { ipc: unknown }).ipc = { invoke, on: () => () => {} }
})

/** Start, once the window knows which voice it has (it waits for that). */
const startHuddle = async () => {
    const start = await screen.findByRole('button', { name: /Start huddle/ })
    await waitFor(() => expect(start).toBeEnabled())
    fireEvent.click(start)
}

/** A call that was only talk: no list was kept, so what is picked out is the list. */
const talkAndRead = async () => {
    await startHuddle()
    await waitFor(() => expect(h.hangUp).not.toBeNull())
    await act(async () => h.hangUp!([{ who: 'you', text: 'I shipped the fix. It flickers.' }], [], []))
    await waitFor(() => expect(screen.getAllByTestId('huddle-task')).toHaveLength(2))
}

describe('HuddleWindow', () => {
    it('starts on the first agent and lets you pick another', async () => {
        render(<HuddleWindow />)
        expect(await screen.findByRole('heading', { name: 'Huddle with Atlas' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('radio', { name: 'Scout' }))
        expect(screen.getByRole('heading', { name: 'Huddle with Scout' })).toBeInTheDocument()
        await waitFor(() => expect(screen.getByRole('button', { name: /Start huddle/ })).toBeEnabled())
    })

    // A group is on our own voices even where GPT-Live is offered (2026-12-20), and a task goes to who it was said to.
    it('starts a group of the agents picked, and gives a task picked out to the one they were talking to', async () => {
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
        await act(async () => h.hangUp!([
            { who: 'you', text: 'Morning. It flickers.' }, { who: 'agent', text: 'I have it.', speaker: { id: 'AGENT3', name: 'Scout' } },
            { who: 'you', text: 'And file an issue for the icons.' }, { who: 'agent', text: 'Will do.', speaker: { id: 'AGENT1', name: 'Atlas' } },
        ], [], []))
        await waitFor(() => expect(screen.getAllByTestId('huddle-task')).toHaveLength(2))
        expect(screen.getAllByRole('combobox').map((s) => (s as HTMLSelectElement).value)).toEqual(['AGENT3', 'AGENT1'])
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

    it('picks out tasks, lets you edit and untick them, posts the approved ones and opens the thread', async () => {
        render(<HuddleWindow />)
        await talkAndRead()
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas', transcript: 'You: I shipped the fix. It flickers.' })
        expect(invoke).toHaveBeenCalledWith('huddle:setLayout', { layout: 'review' })
        expect(screen.getByText('Shipped the refresh fix')).toBeInTheDocument()

        fireEvent.change(screen.getByRole('textbox', { name: 'Task 1 title' }), { target: { value: 'Stop the thread pane flicker' } })
        fireEvent.click(screen.getByRole('checkbox', { name: 'Approve task 2' }))
        expect(screen.getByRole('heading', { name: 'One thing to do.' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Approve 1 task' }))

        await waitFor(() => expect(invoke).toHaveBeenCalledWith('huddle:posted', { orgId: 'org-1', spaceId: 'S1', rootMessageId: 'ROOT1' }))
        expect(posts).toHaveLength(2)
        expect(posts[0]).toMatchObject({ orgId: 'org-1', spaceId: 'S1', session: { title: expect.stringMatching(/^Huddle with Atlas · /) } })
        expect(posts[0]!.body).toContain('**Still broken**\n- Thread pane flickers')
        expect(posts[1]).toMatchObject({ threadRoot: 'ROOT1' })
        const tasksBody = posts[1]!.body as string
        expect(tasksBody.startsWith('[@Atlas](#member:AGENT1)')).toBe(true)
        expect(tasksBody).toContain('1. **PR:** Stop the thread pane flicker')
        expect(tasksBody).not.toContain('Android')
    })

    it('posts the summary alone without mentioning the agent', async () => {
        render(<HuddleWindow />)
        await talkAndRead()
        fireEvent.click(screen.getByRole('button', { name: 'Post summary only' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('huddle:posted', expect.objectContaining({ rootMessageId: 'ROOT1' })))
        expect(posts).toHaveLength(1)
        expect(posts[0]!.body).not.toContain('#member:')
    })

    it('adds a task the extractor missed, switches a kind, and removes one', async () => {
        render(<HuddleWindow />)
        await talkAndRead()
        const add = screen.getByRole('textbox', { name: 'Add a task' })
        fireEvent.change(add, { target: { value: 'Add the Mobile line to the PR template' } })
        fireEvent.keyDown(add, { key: 'Enter' })
        expect(screen.getAllByTestId('huddle-task')).toHaveLength(3)
        expect(screen.getByRole('button', { name: 'Approve 3 tasks' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'Remove task 1' }))
        await waitFor(() => expect(screen.getAllByTestId('huddle-task')).toHaveLength(2))
        expect(screen.getByRole('button', { name: 'Approve 2 tasks' })).toBeInTheDocument()
    })
})

describe('a call’s own task list (2026-11-30)', () => {
    const live = [{ id: 't1', kind: 'pr', title: 'Scroll the settings page', detail: '', quote: 'make it scroll', asked: true }]
    const lines = [{ who: 'you', text: 'Make the settings page scroll.' }]
    const callAndHangUp = async (tasks: unknown[], dropped: string[] = [], said: unknown[] = lines) => {
        render(<HuddleWindow />)
        await startHuddle()
        await waitFor(() => expect(h.hangUp).not.toBeNull())
        expect(h.callSpace).toBe('S1')
        await act(async () => h.hangUp!(said, tasks, dropped))
        await screen.findByRole('button', { name: 'Post summary only' })
    }
    beforeEach(() => { h.hangUp = null })
    const titles = () => screen.getAllByRole('textbox', { name: /Task \d title/ }).map((i) => (i as HTMLTextAreaElement).value)

    it('comes first and approved; what the extractor adds is offered under it, unless it was asked for', async () => {
        await callAndHangUp(live)
        expect(await screen.findByText('Shipped the refresh fix')).toBeInTheDocument()
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas', transcript: 'You: Make the settings page scroll.', tasks: live })
        expect(titles()).toEqual(['Scroll the settings page', 'Android icons are wrong'])
        expect(screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-checked'))).toEqual(['true', 'true'])
        expect(screen.getByRole('heading', { name: 'Two things to do.' })).toBeInTheDocument()
        expect(screen.getByText(/Suggested, not agreed in the call/)).toBeInTheDocument()
        expect(screen.getByTestId('huddle-suggestion')).toHaveTextContent('Stop the flicker')
        // Taken up, it joins the list; left off again, it goes back under it.
        fireEvent.click(screen.getByRole('button', { name: 'Add: Stop the flicker' }))
        expect(titles()).toEqual(['Scroll the settings page', 'Stop the flicker', 'Android icons are wrong'])
        fireEvent.click(screen.getByRole('checkbox', { name: 'Approve task 2' }))
        expect(screen.getByTestId('huddle-suggestion')).toBeInTheDocument()
        // What is posted carries no marks of where it came from.
        fireEvent.click(screen.getByRole('button', { name: 'Approve 2 tasks' }))
        await waitFor(() => expect(posts).toHaveLength(2))
        expect(posts[1]!.body).toContain('1. **PR:** Scroll the settings page')
        expect(posts[1]!.body).toContain('2. **Issue:** Android icons are wrong')
    })

    it('without one, what was picked out is the list, as before', async () => {
        await callAndHangUp([])
        expect(invoke).toHaveBeenCalledWith('spaces:extractHuddle', { agentName: 'Atlas', transcript: 'You: Make the settings page scroll.' })
        expect(screen.getAllByRole('checkbox').map((c) => c.getAttribute('aria-checked'))).toEqual(['true', 'true'])
        expect(screen.queryByText(/Suggested/)).toBeNull()
    })

    it('opens the review on the list at once, and what is edited meanwhile stays', async () => {
        let finish!: (v: unknown) => void
        h.extract = () => new Promise((resolve) => { finish = resolve })
        await callAndHangUp(live)
        expect(screen.getByText(/Writing the summary/)).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Approve 1 task' })).toBeDisabled()
        fireEvent.change(screen.getByRole('textbox', { name: 'Task 1 title' }), { target: { value: 'Scroll all settings' } })
        const add = screen.getByRole('textbox', { name: 'Add a task' })
        fireEvent.change(add, { target: { value: 'Stop the flicker' } })
        fireEvent.keyDown(add, { key: 'Enter' })
        await act(async () => finish(extract))
        // Added by hand while it read, so not suggested as well.
        expect(titles()).toEqual(['Scroll all settings', 'Stop the flicker', 'Android icons are wrong'])
        expect(screen.queryByText(/Writing the summary/)).toBeNull()
        expect(screen.getByText('Shipped the refresh fix')).toBeInTheDocument()
        expect(screen.getByRole('button', { name: 'Approve 3 tasks' })).toBeEnabled()
    })

    it('keeps the list when the standup can’t be read, to approve or try again', async () => {
        h.extract = async () => { throw new Error('no credits') }
        await callAndHangUp(live)
        expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t write the summary')
        expect(screen.getByRole('button', { name: 'Approve 1 task' })).toBeEnabled()
        expect(screen.getByRole('button', { name: 'Post summary only' })).toBeDisabled()
        h.extract = null
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        expect(await screen.findByText('Shipped the refresh fix')).toBeInTheDocument()
        expect(screen.queryByRole('alert')).toBeNull()
    })

    it('keeps a call that was only talk when it can’t be read, to try again', async () => {
        h.extract = async () => { throw new Error('no credits') }
        await callAndHangUp([])
        expect(await screen.findByRole('alert')).toHaveTextContent('Couldn’t pick out the tasks')
        h.extract = null
        fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
        await waitFor(() => expect(titles()).toEqual(['Stop the flicker', 'Android icons are wrong']))
        // Picked out, not suggested: there was no list for them to add to.
        expect(screen.getByRole('button', { name: 'Approve 2 tasks' })).toBeEnabled()
        expect(screen.queryByTestId('huddle-suggestion')).toBeNull()
    })

    it('doesn’t suggest again what was taken off the list in the call', async () => {
        await callAndHangUp(live, ['Stop flicker'])
        await screen.findByText('Shipped the refresh fix')
        expect(titles()).toEqual(['Scroll the settings page', 'Android icons are wrong'])
        expect(screen.queryByTestId('huddle-suggestion')).toBeNull()
    })

    it('reviews tasks added by hand in a call where nothing was said', async () => {
        await callAndHangUp(live, [], [])
        expect(invoke.mock.calls.some((c) => c[0] === 'spaces:extractHuddle')).toBe(false)
        expect(screen.getByRole('button', { name: 'Approve 1 task' })).toBeEnabled()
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
            members: [me, arjun, theirs, atlas, gone, personal, local], selfMemberId: 'gagan', roots: [],
            label: (m) => m.displayName, departed: (m) => !!m.removedAt,
        })
        expect(agents.map((a) => [a.name, a.owner])).toEqual([['Atlas', undefined], ['Scout', 'Arjun']])
        expect(agents[0]!.briefing).toContain('Atlas')
    })
})
