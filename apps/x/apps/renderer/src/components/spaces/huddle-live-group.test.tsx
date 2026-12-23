import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A group on GPT-Live (2026-12-23), with the calls stubbed: who gets the floor, what each agent is told,
// and what ends up in the transcript.

type Handlers = { event: (id: string, e: Record<string, unknown> & { type: string }) => void; down: (id: string, why: string) => void }
type Sent = { id: string; type: string; content?: string; delegation_id?: string | null }
const h = vi.hoisted(() => ({ on: null as Handlers | null, sent: [] as Sent[], floors: [] as string[], level: 0, start: { result: 'ok' } as { result: string; error?: string }, connects: [] as string[], closed: 0, held: false }))

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/huddle-ask', () => ({
    warmHuddleAgent: async () => { throw new Error('not in this test') },
    spokenDoing: () => '',
    stopHuddleQuestion: async () => {},
    postHuddleQuestion: async () => ({ thread: { spaceId: 'S', rootMessageId: 'Q1' }, offset: 1, messageId: 'M1' }),
    waitForHuddleAnswer: async () => 'One PR is open.',
}))
vi.mock('@/lib/huddle-live-room', () => ({
    ROOM_LOUD: 0.06,
    LiveRoom: class {
        constructor(_members: unknown, _floor: string, on: Handlers) { h.on = on }
        start = async () => h.start
        connect = async (id: string) => { h.connects.push(id) }
        send = (id: string, e: Omit<Sent, 'id'>) => { h.sent.push({ id, ...e }); return true }
        isUp = () => true
        setFloor = (id: string) => { h.floors.push(id) }
        setMuted = () => {}
        setHold = (on: boolean) => { h.held = on }
        get held() { return h.held }
        sessionId = (id: string) => `live-${id}`
        tick = () => ({ level: h.level, unheard: [] })
        getVoiceLevel = () => h.level
        getMicLevel = () => 0
        drop = () => {}
        close = () => { h.closed++ }
    },
}))

import { HuddleLiveGroup } from './huddle-live-group'

beforeAll(() => { MotionGlobalConfig.skipAnimations = true })
afterEach(cleanup)

const turn = vi.fn<(args: Record<string, unknown>) => Promise<{ reply: string; events?: unknown[] }>>(async () => ({ reply: 'Made the task.' }))
const decide = vi.fn<(args: Record<string, unknown>) => Promise<{ scores: number[] | null; via: string }>>()
beforeEach(() => {
    h.sent = []; h.floors = []; h.level = 0; h.start = { result: 'ok' }; h.connects = []; h.closed = 0; h.held = false
    decide.mockReset().mockResolvedValue({ scores: null, via: 'decisions' })
    turn.mockClear()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as { ipc: unknown }).ipc = {
        invoke: async (channel: string, args: Record<string, unknown>) => (channel === 'spaces:huddleTurn' ? turn(args) : channel === 'huddle:decide' ? decide(args) : {}),
        on: () => () => {},
    }
})

const agents = [{ id: 'M', name: 'Mimi', briefing: 'Mimi’s own.' }, { id: 'P', name: 'Pearl', briefing: 'Pearl’s own.' }]
const emit = (id: string, type: string, rest: Record<string, unknown> = {}) => act(() => h.on!.event(id, { type, ...rest }))
const you = (id: string, delta: string) => emit(id, 'session.input_transcript.delta', { delta, end_ms: 100 })
const says = (id: string, delta: string) => emit(id, 'session.output_transcript.delta', { delta, end_ms: 100 })
const cues = (id: string) => h.sent.filter((s) => s.id === id && s.type === 'session.commentary.append').map((s) => s.content!)
/** The voice sounds for a moment, then stops. */
const sound = async (words: () => void) => {
    h.level = 0.5
    await act(() => new Promise((r) => setTimeout(r, 120)))
    words()
    h.level = 0
}

async function open(onHangUp = vi.fn(), onUnavailable = vi.fn()) {
    render(<HuddleLiveGroup orgId="O" spaceId="S" agentId="G" agentName="Mimi and Pearl" briefing="Both." agents={agents} team={agents.map(({ id, name }) => ({ id, name, about: 'code', mine: true }))} onHangUp={onHangUp} onUnavailable={onUnavailable} />)
    await waitFor(() => expect(h.on).not.toBeNull())
    if (h.start.result === 'ok') {
        emit('M', 'session.started')
        emit('P', 'session.started')
    }
    return { onHangUp, onUnavailable }
}

describe('HuddleLiveGroup', () => {
    it('opens with one hello, from the first agent', async () => {
        await open()
        expect(cues('M')).toHaveLength(1)
        expect(cues('P')).toHaveLength(0)
        expect(h.sent.some((s) => s.id === 'P' && s.content?.includes('Mimi has the floor'))).toBe(true)
    })

    it('gives the floor to the agent the person names, with what it missed', async () => {
        await open()
        you('M', 'It flickers. ')
        you('M', 'Pearl, any idea?')
        expect(h.floors).toEqual(['P'])
        const told = h.sent.filter((s) => s.id === 'P').at(-1)!
        expect(told).toMatchObject({ type: 'session.thinking.append' })
        expect(told.content).toContain('The person: It flickers. Pearl, any idea?')
    })

    it('asks whose turn it is when nobody is named, and keeps what the wrong one began to say unheard', async () => {
        decide.mockResolvedValue({ scores: [0.1, 0.9], via: 'decisions' })
        const { onHangUp } = await open()
        you('M', 'Why is the')
        you('M', ' API slow?')
        expect(h.held).toBe(true)
        says('M', 'Let me')
        await waitFor(() => expect(h.floors).toEqual(['P']))
        expect(decide).toHaveBeenCalledTimes(1)
        expect(decide.mock.calls[0]![0]).toMatchObject({ sessionId: 'live-M', input: expect.stringContaining('Person: Why is the API slow?') })
        await waitFor(() => expect(cues('P').at(-1)).toContain('Why is the API slow?'), { timeout: 2000 })
        fireEvent.click(screen.getByRole('button', { name: /hang up|end/i }))
        expect(onHangUp.mock.calls[0]![0]).toEqual([{ who: 'you', text: 'Why is the API slow?' }])
    })

    it('leaves the floor where it is when it isn’t sure, or a name comes first', async () => {
        await open()
        you('M', 'That is good to know.')
        says('M', 'Glad to')
        await waitFor(() => expect(decide).toHaveBeenCalledTimes(1))
        await waitFor(() => expect(h.held).toBe(false))
        expect(h.floors).toEqual([])
        expect(screen.getAllByText(/Glad to/).length).toBeGreaterThan(0)
        you('M', ' What about it,')
        you('M', ' Pearl?')
        expect(h.floors).toEqual(['P'])
        await act(() => new Promise((r) => setTimeout(r, 400)))
        expect(decide).toHaveBeenCalledTimes(1)
    })

    it('passes the floor when an agent turns to the other and goes quiet, and keeps only what was heard', async () => {
        const { onHangUp } = await open()
        you('M', 'Talk it over.')
        await sound(() => says('M', 'I think it is the cache. Pearl, agree?'))
        await waitFor(() => expect(h.floors).toEqual(['P']), { timeout: 2000 })
        expect(cues('P').at(-1)).toContain('Mimi just turned to you')
        says('M', ' And also this.')
        says('P', 'Not quite.')
        fireEvent.click(screen.getByRole('button', { name: /hang up|end/i }))
        expect(onHangUp.mock.calls[0]![0]).toEqual([
            { who: 'you', text: 'Talk it over.' },
            { who: 'agent', text: 'I think it is the cache. Pearl, agree?', speaker: { id: 'M', name: 'Mimi' } },
            { who: 'agent', text: 'Not quite.', speaker: { id: 'P', name: 'Pearl' } },
        ])
        expect(h.closed).toBeGreaterThan(0)
    })

    it('does not bring the other one in when an agent turns to it unasked', async () => {
        await open()
        you('M', 'Mimi, what do you think?')
        await sound(() => says('M', 'Keep it simple. Does that sound right, Pearl?'))
        await waitFor(() => expect(h.sent.some((s) => JSON.stringify(s).includes('brought in'))).toBe(true), { timeout: 2000 })
        expect(h.floors).toEqual([])
        expect(cues('P')).toEqual([])
    })

    it('runs a handover for the agent with the floor only, and gives it the result', async () => {
        await open()
        emit('P', 'session.delegation.created', { delegation: { id: 'd0' }, offset_ms: 0 })
        emit('M', 'session.delegation.created', { delegation: { id: 'd1' }, offset_ms: 0 })
        await waitFor(() => expect(cues('M')).toContain('Made the task.'))
        expect(turn).toHaveBeenCalledTimes(1)
        expect(turn.mock.calls[0]![0]).toMatchObject({ agentName: 'Mimi', focus: 'M', backend: true })
    })

    it('tells an agent the answer to its own check as its own finding', async () => {
        await open()
        turn.mockResolvedValueOnce({ reply: '', events: [{ id: 'e1', type: 'asked', question: 'Any open PRs?', agentId: 'M' }] })
        you('M', 'Any open PRs?')
        emit('M', 'session.delegation.created', { delegation: { id: 'd1' }, offset_ms: 0 })
        await waitFor(() => expect(cues('M').some((c) => c.includes('One PR is open.'))).toBe(true), { timeout: 6000 })
        const told = cues('M').find((c) => c.includes('One PR is open.'))!
        expect(told).toContain('What you looked into "Any open PRs?" is in')
        expect(told).toContain('in the first person')
        expect(String(turn.mock.calls[0]![0].briefing)).toContain('never that Mimi was asked')
    }, 10_000)

    it('starts a dropped call again, and leaves the group to the speech loop when it can’t start', async () => {
        await open()
        act(() => h.on!.down('P', 'gone'))
        await waitFor(() => expect(h.connects).toEqual(['P']), { timeout: 2000 })
        cleanup()
        h.start = { result: 'failed', error: 'busy' }
        const { onUnavailable, onHangUp } = await open()
        await waitFor(() => expect(onUnavailable).toHaveBeenCalledWith('busy'))
        expect(onHangUp).not.toHaveBeenCalled()
    })
})
