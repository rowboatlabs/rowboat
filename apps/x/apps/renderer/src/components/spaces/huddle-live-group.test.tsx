import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A group on GPT-Live (2026-12-23), with the calls stubbed: who gets the floor, what each agent is told,
// and what ends up in the transcript.

type Handlers = { event: (id: string, e: Record<string, unknown> & { type: string }) => void; down: (id: string, why: string) => void }
type Sent = { id: string; type: string; content?: string; delegation_id?: string | null }
const h = vi.hoisted(() => ({ on: null as Handlers | null, sent: [] as Sent[], floors: [] as string[], level: 0, start: { result: 'ok' } as { result: string; error?: string }, connects: [] as string[], closed: 0 }))

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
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

const turn = vi.fn<(args: Record<string, unknown>) => Promise<{ reply: string }>>(async () => ({ reply: 'Made the task.' }))
beforeEach(() => {
    h.sent = []; h.floors = []; h.level = 0; h.start = { result: 'ok' }; h.connects = []; h.closed = 0
    turn.mockClear()
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as { ipc: unknown }).ipc = {
        invoke: async (channel: string, args: Record<string, unknown>) => (channel === 'spaces:huddleTurn' ? turn(args) : {}),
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

    it('runs a handover for the agent with the floor only, and gives it the result', async () => {
        await open()
        emit('P', 'session.delegation.created', { delegation: { id: 'd0' }, offset_ms: 0 })
        emit('M', 'session.delegation.created', { delegation: { id: 'd1' }, offset_ms: 0 })
        await waitFor(() => expect(cues('M')).toContain('Made the task.'))
        expect(turn).toHaveBeenCalledTimes(1)
        expect(turn.mock.calls[0]![0]).toMatchObject({ agentName: 'Mimi', focus: 'M', backend: true })
    })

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
