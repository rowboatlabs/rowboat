import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// A huddle on GPT-Live (2026-12-02, exp/huddles-gpt-live): the call with the
// connection stubbed. GPT-Live's transcript becomes the lines; a handover runs
// the backend turn and its result goes back on that handover; answers from the
// agent are told at a pause; a dropped connection is started again with the
// conversation so far; hanging up hands the lines over. The call keeps no
// task list since 2026-12-19: a handover does what was asked in the Space.

type Sent = { type: string; delegation_id?: string | null; content?: string }
const h = vi.hoisted(() => ({
    handlers: null as null | { onEvent: (e: Record<string, unknown> & { type: string }) => void; onLost: (why: string, retry: boolean) => void; onGatewayEnd?: (reason: 'credits' | 'time_limit' | 'restart' | 'connection_lost', final: boolean) => void },
    drops: 0,
    sent: [] as Sent[],
    starts: [] as Array<{ instructions: string; history?: Array<{ role: string; text: string }> }>,
    startFails: false,
    connected: true,
    step: 'mic' as 'mic' | 'calling' | 'joining' | 'starting',
    stopped: 0,
    asked: [] as string[],
    answer: Promise.resolve(''),
    tools: [] as Array<(e: { turnId: string; event: unknown }) => void>,
    agent: null as null | { id: string; name: string; voice?: string },
    voice: 0,
}))

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/huddle-ask', () => ({
    // No warm-up here: these follow the questions' own thread (lib/huddle-ask.test.ts covers it).
    warmHuddleAgent: async () => { throw new Error('not in this test') },
    spokenDoing: () => '',
    stopHuddleQuestion: async () => {},
    postHuddleQuestion: async (input: { question: string }) => {
        h.asked.push(input.question)
        return { thread: { spaceId: 'DM1', rootMessageId: 'Q1' }, offset: 1, messageId: 'M1' }
    },
    waitForHuddleAnswer: () => h.answer,
}))
vi.mock('@/hooks/use-huddle-live', () => ({
    useHuddleLive: (agent: NonNullable<typeof h.agent>, handlers: NonNullable<typeof h.handlers>) => {
        h.handlers = handlers
        h.agent = agent
        return {
            start: async (instructions: string, history?: Array<{ role: string; text: string }>) => {
                h.starts.push({ instructions, ...(history ? { history } : {}) })
                return h.startFails ? { result: 'failed', error: 'no route to OpenAI' } : { result: 'ok' }
            },
            stop: async () => { h.stopped++ },
            drop: () => { h.drops++ },
            send: (event: Sent) => {
                if (!h.connected) return false
                h.sent.push(event)
                return true
            },
            setMuted: vi.fn(),
            connected: h.connected,
            step: h.step,
            getMicLevel: () => 0,
            getVoiceLevel: () => h.voice,
        }
    },
}))

import { HuddleLiveCall } from './huddle-live-call'

beforeAll(() => { MotionGlobalConfig.skipAnimations = true })
afterEach(cleanup)

let turn: (args: Record<string, unknown>) => Promise<{ reply: string; events?: unknown[] }>
const invoke = vi.fn(async (channel: string, args?: unknown) => {
    if (channel === 'spaces:huddleTurn') return turn(args as Record<string, unknown>)
    if (channel === 'huddle:cancelTurn' || channel === 'huddle:setExpanded' || channel === 'huddle:openThread' || channel === 'huddle:warm') return {}
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    h.sent = []
    h.starts = []
    h.startFails = false
    h.connected = true
    h.step = 'mic'
    h.stopped = 0
    h.drops = 0
    h.asked = []
    h.answer = Promise.resolve('')
    h.voice = 0
    turn = async () => ({ reply: 'Done.' })
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
    vi.spyOn(console, 'info').mockImplementation(() => {})
    h.tools = []
    ;(window as unknown as { ipc: unknown }).ipc = {
        invoke,
        on: (channel: string, fn: (e: { turnId: string; event: unknown }) => void) => {
            if (channel === 'huddle:tool') h.tools.push(fn)
            return () => {}
        },
    }
})

const emit = (event: Record<string, unknown> & { type: string }) => act(() => h.handlers!.onEvent(event))
const say = (who: 'you' | 'agent', delta: string, start: number, end: number) =>
    emit({ type: who === 'you' ? 'session.input_transcript.delta' : 'session.output_transcript.delta', delta, start_ms: start, end_ms: end })
const turns = () => invoke.mock.calls.filter((c) => c[0] === 'spaces:huddleTurn').map((c) => c[1] as Record<string, unknown>)
// The opener is said once at the start (2026-12-03); the rest of the tests are about what follows it.
const isOpener = (e: { content?: unknown }) => String(e.content ?? '').startsWith('The call just started')
const commentary = () => h.sent.filter((e) => e.type === 'session.commentary.append' && !isOpener(e))
const thinking = () => h.sent.filter((e) => e.type === 'session.thinking.append')

async function open(onHangUp = vi.fn()) {
    render(<HuddleLiveCall orgId="org-1" spaceId="S1" agentId="A1" agentName="Atlas" briefing="Merged #1402." keyterms={['Priya']} onHangUp={onHangUp} />)
    await waitFor(() => expect(h.starts).toHaveLength(1))
    emit({ type: 'session.started', session: { id: 'live_1' } })
    return onHangUp
}

describe('HuddleLiveCall', () => {
    it('starts GPT-Live with who it is, the briefing and the names, and hands the words over on hang up', async () => {
        const onHangUp = await open()
        expect(h.starts[0]!.instructions).toMatch(/You are Atlas[\s\S]*Merged #1402\.[\s\S]*Priya/)
        expect(h.starts[0]!.history).toBeUndefined()
        say('you', 'Morning.', 0, 600)
        say('agent', 'Morning! What got done?', 900, 2400)
        say('you', 'The search', 2600, 3000)
        say('you', ' page.', 3000, 3400)
        expect(screen.getByText('The search page.')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        expect(onHangUp).toHaveBeenCalledWith([
            { who: 'you', text: 'Morning.' },
            { who: 'agent', text: 'Morning! What got done?' },
            { who: 'you', text: 'The search page.' },
        ], [])
        await waitFor(() => expect(h.stopped).toBe(1))
    })

    const posted = (id: string, what: string, quote: string) => ({ id, type: 'did', tool: 'post_message', label: `Posted a message: ${what}`, quote })

    it('does a handover with the backend turn and the same tools, and sends the result back on it', async () => {
        const onHangUp = await open()
        turn = async () => ({
            reply: 'Started a thread in the channel for the Safari login fix.',
            events: [posted('live-del_1:0', 'Fix Safari login', 'start a thread to fix the login bug on Safari')],
        })
        say('you', 'Can you start a thread to fix the login bug on Safari?', 0, 2500)
        emit({ type: 'session.delegation.created', offset_ms: 2600, delegation: { id: 'del_1', target: 'client' } })
        await waitFor(() => expect(commentary()).toEqual([{ type: 'session.commentary.append', delegation_id: 'del_1', content: 'Started a thread in the channel for the Safari login fix.' }]))
        expect(turns()[0]).toMatchObject({
            agentName: 'Atlas', backend: true, turnId: 'live-del_1', where: { orgId: 'org-1', spaceId: 'S1', agentId: 'A1' },
            lines: [{ who: 'you', text: 'Can you start a thread to fix the login bug on Safari?' }],
        })
        expect(String(turns()[0]!.briefing)).toMatch(/Merged #1402\.[\s\S]*Priya/)
        expect(screen.getByText('Posted a message: Fix Safari login')).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        // The words, and what the call started, for the wrap-up (2026-12-21).
        expect(onHangUp.mock.calls[0]![1]).toEqual(expect.any(Array))
    })

    // 2026-12-19: what was posted is the turn's to say, with where it went; the next handover is told
    // it was done, so GPT-Live handing the same request over twice starts one thread.
    it('shows what a tool did in the Space as it is done, says the turn’s words, and tells the next handover', async () => {
        await open()
        expect(invoke).toHaveBeenCalledWith('huddle:warm', null)
        let finish: (reply: string) => void = () => {}
        turn = () => new Promise((resolve) => { finish = (reply) => resolve({ reply }) })
        say('you', 'Start a thread to fix login.', 0, 1500)
        emit({ type: 'session.delegation.created', offset_ms: 1600, delegation: { id: 'del_1', target: 'client' } })
        await waitFor(() => expect(turns()).toHaveLength(1))
        expect(turns()[0]).not.toHaveProperty('done')
        act(() => { for (const fn of h.tools) fn({ turnId: 'live-del_1', event: posted('live-del_1:0', 'Fix login', 'start a thread to fix login') }) })
        expect(screen.getByText('Posted a message: Fix login')).toBeInTheDocument()
        expect(commentary()).toEqual([])
        act(() => finish('Started a thread in the channel for the login fix.'))
        await waitFor(() => expect(commentary()).toEqual([{ type: 'session.commentary.append', delegation_id: 'del_1', content: 'Started a thread in the channel for the login fix.' }]))

        say('you', 'Start a thread to fix login.', 3000, 4000)
        emit({ type: 'session.delegation.created', offset_ms: 4100, delegation: { id: 'del_2', target: 'client' } })
        await waitFor(() => expect(turns()).toHaveLength(2))
        expect(turns()[1]).toMatchObject({ done: [{ tool: 'post_message', label: 'Posted a message: Fix login', quote: 'start a thread to fix login' }] })
        act(() => finish('That thread is already started.'))
        await waitFor(() => expect(commentary()).toHaveLength(2))
    })

    // Ending by voice (2026-12-10): on a yes, the goodbye is said and the call hangs up once it is over.
    it('says goodbye and hangs up when the backend ends the call, not before the goodbye is over', async () => {
        const onHangUp = await open()
        say('you', 'That is all, bye.', 0, 1200)
        say('agent', 'Want me to end the call?', 1500, 2600)
        say('you', 'Yes.', 2800, 3100)
        turn = async () => ({ reply: 'Bye for now!', events: [{ id: 'live-del_9:0', type: 'end_call' }] })
        emit({ type: 'session.delegation.created', delegation: { id: 'del_9' }, offset_ms: 3100 })
        await waitFor(() => expect(commentary().map((e) => e.content)).toContain('Bye for now!'))
        expect(onHangUp).not.toHaveBeenCalled()
        h.voice = 0.2
        await new Promise((r) => setTimeout(r, 300))
        expect(onHangUp).not.toHaveBeenCalled()
        h.voice = 0
        await waitFor(() => expect(onHangUp).toHaveBeenCalledTimes(1), { timeout: 3000 })
        await waitFor(() => expect(h.stopped).toBe(1))
    })

    it('runs handovers one at a time, so the second sees what the first did', async () => {
        await open()
        let finish = () => {}
        turn = () => new Promise((resolve) => { finish = () => resolve({ reply: 'Started it.' }) })
        say('you', 'Start a thread to fix login.', 0, 1500)
        emit({ type: 'session.delegation.created', offset_ms: 1600, delegation: { id: 'del_1', target: 'client' } })
        emit({ type: 'session.delegation.created', offset_ms: 1700, delegation: { id: 'del_2', target: 'client' } })
        await waitFor(() => expect(turns()).toHaveLength(1))
        await new Promise((r) => setTimeout(r, 50))
        expect(turns()).toHaveLength(1)
        turn = async () => ({ reply: 'That thread is already started.' })
        act(() => finish())
        await waitFor(() => expect(commentary().map((c) => c.delegation_id)).toEqual(['del_1', 'del_2']))
    })

    it('lets the voice know an answer from the agent at once, says it at a pause, and keeps it in the transcript once', async () => {
        const onHangUp = await open()
        let answer: (text: string) => void = () => {}
        h.answer = new Promise((resolve) => { answer = resolve })
        turn = async () => ({ reply: 'Checking CI now.', events: [{ id: 'live-del_1:0', type: 'asked', question: 'Is CI green?' }] })
        say('you', 'Is CI green?', 0, 1000)
        emit({ type: 'session.delegation.created', offset_ms: 1100, delegation: { id: 'del_1', target: 'client' } })
        await waitFor(() => expect(h.asked).toEqual(['Is CI green?']))
        act(() => answer('Yes, all 14 checks passed.'))
        // Known to the voice at once, as context, so it can answer "is it back yet?" before the pause.
        await waitFor(() => expect(thinking().some((c) => /has answered "Is CI green\?": Yes, all 14 checks passed\.\nIt is no longer working on it/.test(c.content ?? ''))).toBe(true))
        const told = () => commentary().some((c) => c.delegation_id === null && /Answer from the full agent to "Is CI green\?": Yes, all 14 checks passed\./.test(c.content ?? ''))
        // Not straight away: they spoke a moment ago, and it waits for a pause.
        await new Promise((r) => setTimeout(r, 400))
        expect(told()).toBe(false)
        await waitFor(() => expect(told()).toBe(true), { timeout: 3000 })
        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        expect(onHangUp.mock.calls[0]![0].filter((l: { who: string }) => l.who === 'answer')).toEqual([{ who: 'answer', text: 'Is CI green? — Yes, all 14 checks passed.' }])
    })

    it('starts a dropped call again with the conversation so far, and tells it what came of a handover from before', async () => {
        const onHangUp = await open()
        say('you', 'Add a task to fix login.', 0, 1500)
        let finish = () => {}
        turn = () => new Promise((resolve) => { finish = () => resolve({ reply: 'Added the login fix.' }) })
        emit({ type: 'session.delegation.created', offset_ms: 1600, delegation: { id: 'del_1', target: 'client' } })
        await waitFor(() => expect(turns()).toHaveLength(1))

        h.connected = false
        act(() => h.handlers!.onLost('the call was disconnected', true))
        expect(await screen.findByText('Reconnecting…')).toBeInTheDocument()
        // Done while the call is down: held until it is back.
        act(() => finish())
        await waitFor(() => expect(h.starts).toHaveLength(2), { timeout: 3000 })
        expect(h.starts[1]!.history).toEqual([
            { role: 'user', text: 'Add a task to fix login.' },
            { role: 'developer', text: expect.stringContaining('same call going on') },
        ])
        expect(commentary()).toEqual([])

        h.connected = true
        emit({ type: 'session.started', session: { id: 'live_2' } })
        // The standup was opened on the first call only: the new one goes on where it was.
        expect(h.sent.filter(isOpener)).toHaveLength(1)
        expect(commentary()).toEqual([{ type: 'session.commentary.append', delegation_id: null, content: 'Before the connection dropped they asked for something; here is what came of it: Added the login fix.' }])
        // The new call's timeline starts after the old one, so its words come after.
        say('you', 'Thanks.', 0, 400)
        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        expect(onHangUp.mock.calls[0]![0]).toEqual([{ who: 'you', text: 'Add a task to fix login.' }, { who: 'you', text: 'Thanks.' }])
    })

    it('says which connect step it is on, each for long enough to read, and shows the call the moment it is up', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const props = { orgId: 'org-1', spaceId: 'S1', agentId: 'A1', agentName: 'Atlas', briefing: '', onHangUp: vi.fn() }
            const { rerender } = render(<HuddleLiveCall {...props} />)
            expect(screen.getByRole('status').textContent).toBe('Getting your mic…')
            // The mic came at once: its words stay up a moment before the next step's.
            h.step = 'calling'
            rerender(<HuddleLiveCall {...props} />)
            expect(screen.getByRole('status').textContent).toBe('Getting your mic…')
            await act(async () => { await vi.advanceTimersByTimeAsync(700) })
            expect(screen.getByRole('status').textContent).toBe('Calling Atlas…')
            h.step = 'joining'
            rerender(<HuddleLiveCall {...props} />)
            await act(async () => { await vi.advanceTimersByTimeAsync(700) })
            expect(screen.getByRole('status').textContent).toBe('Joining…')
            // Up: no waiting on the words.
            h.step = 'starting'
            rerender(<HuddleLiveCall {...props} />)
            emit({ type: 'session.started', session: { id: 'live_1' } })
            await act(async () => { await vi.advanceTimersByTimeAsync(50) })
            expect(screen.getByRole('status').textContent).toBe('Listening')
        } finally {
            vi.useRealTimers()
        }
    })

    it('keeps the voice picked before the call for the whole of it', async () => {
        const props = { orgId: 'org-1', agentId: 'A1', agentName: 'Atlas', briefing: '', onHangUp: vi.fn() }
        const { rerender } = render(<HuddleLiveCall {...props} voice="halo" />)
        await waitFor(() => expect(h.starts).toHaveLength(1))
        expect(h.agent).toEqual({ id: 'A1', name: 'Atlas', voice: 'halo' })
        rerender(<HuddleLiveCall {...props} voice="stone" />)
        expect(h.agent).toEqual({ id: 'A1', name: 'Atlas', voice: 'halo' })
    })

    // Rowboat's gateway (2026-12-02).
    it('ends the huddle when the gateway says credits ran out, and starts a call it lost, or that a restart ends, again', async () => {
        const onHangUp = await open()
        say('you', 'Morning.', 0, 600)
        act(() => h.handlers!.onGatewayEnd!('connection_lost', true))
        expect(h.drops).toBe(1)
        await waitFor(() => expect(h.starts).toHaveLength(2), { timeout: 3000 })
        expect(h.starts[1]!.history?.[0]).toEqual({ role: 'user', text: 'Morning.' })
        expect(onHangUp).not.toHaveBeenCalled()
        emit({ type: 'session.started', session: { id: 'live_2' } })

        // A deploy: the gateway says it is restarting, and the call starts again on the new instance.
        act(() => h.handlers!.onGatewayEnd!('restart', false))
        expect(h.drops).toBe(2)
        await waitFor(() => expect(h.starts).toHaveLength(3), { timeout: 3000 })
        expect(onHangUp).not.toHaveBeenCalled()
        emit({ type: 'session.started', session: { id: 'live_3' } })

        act(() => h.handlers!.onGatewayEnd!('credits', false))
        expect(onHangUp).toHaveBeenCalledTimes(1)
        const { toast } = await import('@/components/kit/toast')
        expect(toast.error).toHaveBeenCalledWith(expect.stringMatching(/out of Rowboat credits/))
    })

    it('ends when something else takes the microphone, without trying again', async () => {
        const onHangUp = await open()
        act(() => h.handlers!.onLost('something else took the microphone', false))
        expect(onHangUp).toHaveBeenCalledTimes(1)
        expect(h.starts).toHaveLength(1)
    })

    it('ends after three tries in a row fail, waiting a little longer each time', async () => {
        const onHangUp = await open()
        vi.useFakeTimers()
        try {
            h.connected = false
            h.startFails = true
            act(() => h.handlers!.onLost('the call was disconnected', true))
            for (const [wait, starts] of [[999, 1], [1, 2], [2000, 3], [3000, 4]] as const) {
                await act(async () => { await vi.advanceTimersByTimeAsync(wait) })
                expect(h.starts).toHaveLength(starts)
            }
            expect(onHangUp).toHaveBeenCalledTimes(1)
        } finally {
            vi.useRealTimers()
        }
    })
})
