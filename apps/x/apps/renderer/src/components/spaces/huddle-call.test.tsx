import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { MotionGlobalConfig } from 'motion/react'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the call's turn-taking, with
// the mic and the voice stubbed. A finished turn goes to the talker; its reply
// is spoken sentence by sentence; talking over it stops it and keeps only what
// it said; echo of its own words is ignored; hanging up hands over the lines.

const h = vi.hoisted(() => ({
    handlers: null as null | { onInterim: (t: string) => void; onUtterance: (t: string) => void; onStolen: () => void },
    spoken: [] as string[],
    voices: [] as Array<string | undefined>,
    cancels: 0,
    clips: [] as string[],
    stopped: [] as string[],
    askedWith: [] as number[],
    doing: null as null | ((a: string) => void),
    tool: null as null | ((e: { turnId: string; event: unknown }) => void),
    connected: true,
    onItemStart: null as null | ((t: string) => void),
    sentence: null as null | ((e: { turnId: string; text: string }) => void),
    ttsState: 'idle' as 'idle' | 'speaking',
    asked: [] as string[],
    threads: [] as Array<string | undefined>,
    warm: null as null | (() => Promise<{ thread: { spaceId: string; rootMessageId: string } }>),
    answer: Promise.resolve(''),
}))

vi.mock('@/components/kit/toast', () => import('@/test/toast'))
vi.mock('@/lib/huddle-ask', () => ({
    // No warm-up unless a test gives one: the rest follow the questions' own thread.
    warmHuddleAgent: () => (h.warm ? h.warm() : Promise.reject(new Error('no warm-up'))),
    spokenDoing: (a: string) => (a === 'Read pane.tsx' ? 'Still on it, I’m reading pane.tsx now.' : ''),
    stopHuddleQuestion: async (input: { messageId: string }) => { h.stopped.push(input.messageId) },
    postHuddleQuestion: async (input: { question: string; lines?: unknown[]; thread?: { spaceId: string; rootMessageId: string } }) => {
        h.asked.push(input.question)
        h.askedWith.push(input.lines?.length ?? 0)
        h.threads.push(input.thread?.rootMessageId)
        return { thread: input.thread ?? { spaceId: 'DM1', rootMessageId: `Q${h.asked.length}` }, offset: h.asked.length, messageId: `M${h.asked.length}` }
    },
    waitForHuddleAnswer: (input: { onDoing?: (a: string) => void }) => { h.doing = input.onDoing ?? null; return h.answer },
}))
vi.mock('@/hooks/use-huddle-listener', () => ({
    useHuddleListener: (handlers: NonNullable<typeof h.handlers>) => {
        h.handlers = handlers
        return { start: async () => 'ok', stop: vi.fn(), setMuted: vi.fn(), listening: true, connected: h.connected, timing: () => ({ engine: 'flux', wordLagMs: 250 }), getLevel: () => 0 }
    },
}))
vi.mock('@/hooks/useVoiceTTS', () => ({
    useVoiceTTS: (options: { onItemStart: (t: string) => void }) => {
        h.onItemStart = options.onItemStart
        return {
            state: h.ttsState,
            speak: (t: string, voice?: string) => { h.spoken.push(t); h.voices.push(voice) },
            cancel: () => { h.cancels++ },
            speakUrl: (_url: string, t: string) => { h.clips.push(t) },
            getLevel: () => 0,
        }
    },
}))

import { HuddleCall } from './huddle-call'

beforeAll(() => { MotionGlobalConfig.skipAnimations = true })
afterEach(cleanup)

let reply = ''
let question: string | undefined
/** What a turn did, besides asking. */
let events: unknown[] = []
/** Set to hold a turn's answer back. */
let slow: Promise<{ reply: string; events?: unknown[] }> | null = null
const invoke = vi.fn(async (channel: string, args?: unknown) => {
    if (channel === 'spaces:huddleTurn') return slow ?? { reply, events: [...events, ...(question ? [{ id: `ask-${question}`, type: 'asked', question }] : [])] }
    if (channel === 'huddle:clip') return { audioBase64: encodeURIComponent((args as { text: string }).text), mimeType: 'audio/mpeg' }
    if (channel === 'huddle:cancelTurn' || channel === 'huddle:setExpanded' || channel === 'huddle:openThread') return {}
    throw new Error(`unexpected ${channel}`)
})

beforeEach(() => {
    invoke.mockClear()
    h.spoken = []
    h.voices = []
    h.cancels = 0
    h.ttsState = 'idle'
    h.asked = []
    h.threads = []
    h.warm = null
    // The floating call's width; jsdom's default (1024) would be full view.
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 400 })
    question = undefined
    slow = null
    h.clips = []
    h.stopped = []
    h.askedWith = []
    events = []
    h.connected = true
    h.sentence = null
    vi.spyOn(console, 'info').mockImplementation(() => {})
    ;(window as unknown as { ipc: unknown }).ipc = {
        invoke,
        on: (channel: string, fn: NonNullable<typeof h.sentence>) => {
            if (channel === 'huddle:sentence') h.sentence = fn
            if (channel === 'huddle:tool') h.tool = fn as never
            return () => {}
        },
    }
})

const turns = () => invoke.mock.calls.filter((c) => c[0] === 'spaces:huddleTurn').map((c) => c[1] as { turnId: string; lines: Array<{ who: string; text: string }> })
const ready = () => waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
const hangUp = () => fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))

describe('HuddleCall', () => {
    it('answers a finished turn with the briefing and transcript, sentence by sentence, and hands the lines over on hang up', async () => {
        const onHangUp = vi.fn()
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="Merged #1402." onHangUp={onHangUp} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())

        reply = 'Got it. Is that on web too?'
        act(() => h.handlers!.onUtterance('The thread pane flickers.'))
        await waitFor(() => expect(h.spoken).toEqual(['Got it.', 'Is that on web too?']))
        expect(invoke).toHaveBeenCalledWith('spaces:huddleTurn', {
            agentName: 'Atlas', briefing: 'Merged #1402.', lines: [{ who: 'you', text: 'The thread pane flickers.' }], turnId: expect.any(String),
        })
        expect(screen.getByText('Is that on web too?', { exact: false })).toBeInTheDocument()

        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        expect(onHangUp).toHaveBeenCalledWith([
            { who: 'you', text: 'The thread pane flickers.' },
            { who: 'agent', text: 'Got it. Is that on web too?' },
        ], [], [])
    })

    it('counts down from 30 minutes while the call re-renders (2026-11-25: it was stuck)', async () => {
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        expect(screen.getByLabelText('30:00 left')).toBeInTheDocument()
        await waitFor(() => expect(screen.getByLabelText(/^29:5[0-8] left$/)).toBeInTheDocument(), { timeout: 3500 })
    })

    it('gives the tasks a panel of their own in full view, and the button goes back', async () => {
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await ready()
        expect(screen.queryByRole('heading', { name: 'Tasks' })).toBeNull()
        fireEvent.click(screen.getByRole('button', { name: 'Full view' }))
        expect(invoke).toHaveBeenCalledWith('huddle:setExpanded', { expanded: true })

        Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1440 })
        act(() => { window.dispatchEvent(new Event('resize')) })
        expect(screen.getByRole('heading', { name: 'Tasks' })).toBeInTheDocument()
        fireEvent.click(screen.getByRole('button', { name: 'No tasks yet' }))
        await waitFor(() => expect(screen.queryByRole('heading', { name: 'Tasks' })).toBeNull())
        fireEvent.click(screen.getByRole('button', { name: 'Exit full view' }))
        expect(invoke).toHaveBeenCalledWith('huddle:setExpanded', { expanded: false })
    })

    it('shows what is being said now, with the words before it behind', async () => {
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await ready()
        expect(screen.getByText(/Start talking: what got done/)).toBeInTheDocument()
        reply = 'Got it.'
        act(() => h.handlers!.onUtterance('The thread pane flickers.'))
        await waitFor(() => expect(screen.getByText('Got it.')).toBeInTheDocument())
        const words = () => [...screen.getByRole('region', { name: 'Captions' }).querySelectorAll('p')]
        expect(words().map((w) => w.textContent)).toEqual(['You: The thread pane flickers.', 'Atlas: Got it.'])
        expect(words().map((w) => w.className.includes('font-semibold'))).toEqual([false, true])
        act(() => h.handlers!.onInterim('and the icons'))
        expect(words().at(-1)!.textContent).toBe('You: and the icons')
        // Over the open tasks, only what is being said now.
        fireEvent.click(screen.getByRole('button', { name: /No tasks yet/ }))
        expect(words().filter((w) => w.textContent !== 'You approve these after the call.').map((w) => w.textContent)).toEqual(['You: and the icons'])
    })

    it('says it is connecting until it can hear, so nobody talks to a call that isn’t listening (2026-11-30)', async () => {
        h.connected = false
        const { rerender } = render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await ready()
        expect(screen.getByText('Connecting…')).toBeInTheDocument()
        h.connected = true
        rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing=" " onHangUp={vi.fn()} />)
        expect(await screen.findByText('Listening')).toBeInTheDocument()
        h.connected = false
        rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        expect(await screen.findByText('Reconnecting…')).toBeInTheDocument()
    })

    it('stays quiet when the talker says nothing', async () => {
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        reply = ''
        act(() => h.handlers!.onUtterance('So yesterday I mostly did reviews.'))
        await waitFor(() => expect(turns()).toHaveLength(1))
        expect(h.spoken).toEqual([])
    })

    it('stops when talked over and ignores its own words coming back', async () => {
        const onHangUp = vi.fn()
        const { rerender } = render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        reply = 'I merged the refresh fix yesterday and I am looking at the flicker next.'
        act(() => h.handlers!.onUtterance('What did you do?'))
        await waitFor(() => expect(h.spoken.length).toBeGreaterThan(0))

        h.ttsState = 'speaking'
        rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
        act(() => h.onItemStart!('I merged the refresh fix yesterday and I am looking at the flicker next.'))
        act(() => h.handlers!.onUtterance('merged the refresh fix yesterday'))
        expect(turns()).toHaveLength(1)

        act(() => h.handlers!.onInterim('wait hold on a second'))
        expect(h.cancels).toBe(1)

        fireEvent.click(screen.getByRole('button', { name: /Hang up/ }))
        const lines = onHangUp.mock.calls[0]![0] as Array<{ who: string; text: string }>
        expect(lines[1]!.who).toBe('agent')
        expect(lines[1]!.text.endsWith('…')).toBe(true)
    })

    it('asks a huddle’s questions in one thread, so the agent answers them in one session (2026-11-25)', async () => {
        h.answer = new Promise(() => {})
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        reply = 'Let me check.'
        question = 'Where is the thread pane rendered?'
        act(() => h.handlers!.onUtterance('Where do we render the thread pane?'))
        await waitFor(() => expect(h.asked).toHaveLength(1))
        question = 'Is the Android icon set generated at build time?'
        act(() => h.handlers!.onUtterance('And the Android icons, are they generated?'))
        await waitFor(() => expect(h.asked).toHaveLength(2))
        expect(h.threads).toEqual([undefined, 'Q1'])
    })

    it('wakes the agent when the call starts, and asks in its thread without waiting for the warm-up’s reply (2026-12-10)', async () => {
        h.answer = new Promise(() => {})
        h.warm = async () => ({ thread: { spaceId: 'DM1', rootMessageId: 'W1' } })
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        reply = 'Let me check.'
        question = 'Where is the thread pane rendered?'
        act(() => h.handlers!.onUtterance('Where do we render the thread pane?'))
        await waitFor(() => expect(h.asked).toHaveLength(1))
        expect(h.threads).toEqual(['W1'])
    })

    it('checks a question once when the talker asks it again while it is still out (2026-11-25)', async () => {
        h.answer = new Promise(() => {})
        render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
        await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
        reply = 'Let me check.'
        question = 'How are messages rendered in the iOS app?'
        act(() => h.handlers!.onUtterance('How do we render messages?'))
        await waitFor(() => expect(h.asked).toHaveLength(1))
        question = 'How does the iOS app render messages?'
        act(() => h.handlers!.onUtterance('Can you check how we render them now?'))
        await waitFor(() => expect(turns()).toHaveLength(2))
        expect(h.asked).toHaveLength(1)
    })

    it('checks a code question with the agent in the background and tells the answer at the next pause (phase 3)', async () => {
        vi.useFakeTimers({ shouldAdvanceTime: true })
        try {
            const onHangUp = vi.fn()
            render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
            await waitFor(() => expect(screen.getByRole('button', { name: /Hang up/ })).toBeEnabled())
            let answer!: (text: string) => void
            h.answer = new Promise((resolve) => { answer = resolve })
            reply = 'Let me check.'
            question = 'Is the resize observer throttled?'
            act(() => h.handlers!.onUtterance('Is the observer throttled?'))
            await waitFor(() => expect(h.asked).toEqual(['Is the resize observer throttled?']))
            expect(screen.getByRole('status', { name: 'Checking: Is the resize observer throttled?' })).toBeInTheDocument()

            question = undefined
            reply = 'It isn’t throttled, so that’s likely the flicker.'
            await act(async () => { answer('No, it updates on every event.') })
            await act(async () => { await vi.advanceTimersByTimeAsync(2000) })
            await waitFor(() => expect(turns()).toHaveLength(2))
            const lines = turns()[1]!.lines
            expect(lines[lines.length - 1]).toEqual({ who: 'answer', text: 'Is the resize observer throttled? — No, it updates on every event.' })
            await waitFor(() => expect(h.spoken).toContain('It isn’t throttled, so that’s likely the flicker.'))
        } finally {
            vi.useRealTimers()
        }
    })

    describe('streamed replies (2026-11-30)', () => {
        it('speaks each sentence as it is written, as one line, and not again when the turn ends', async () => {
            const onHangUp = vi.fn()
            render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
            await ready()
            let finish!: (r: { reply: string }) => void
            slow = new Promise((resolve) => { finish = resolve })
            act(() => h.handlers!.onUtterance('What broke?'))
            await waitFor(() => expect(turns()).toHaveLength(1))
            const { turnId } = turns()[0]!
            act(() => h.sentence!({ turnId, text: 'The pane.' }))
            expect(h.spoken).toEqual(['The pane.'])
            act(() => h.sentence!({ turnId: 'another', text: 'Not mine.' }))
            act(() => h.sentence!({ turnId, text: 'It flickers.' }))
            await act(async () => finish({ reply: 'The pane. It flickers.' }))
            expect(h.spoken).toEqual(['The pane.', 'It flickers.'])
            hangUp()
            expect(onHangUp).toHaveBeenCalledWith([{ who: 'you', text: 'What broke?' }, { who: 'agent', text: 'The pane. It flickers.' }], [], [])
        })

        it('keeps the sentences it finished when talked over, and drops the rest of the turn', async () => {
            const onHangUp = vi.fn()
            const view = <HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />
            const { rerender } = render(view)
            await ready()
            slow = new Promise(() => {})
            act(() => h.handlers!.onUtterance('What broke?'))
            await waitFor(() => expect(turns()).toHaveLength(1))
            const { turnId } = turns()[0]!
            act(() => { h.sentence!({ turnId, text: 'The pane.' }); h.sentence!({ turnId, text: 'It flickers whenever you resize it.' }) })
            h.ttsState = 'speaking'
            rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing=" " onHangUp={onHangUp} />)
            act(() => { h.onItemStart!('The pane.'); h.onItemStart!('It flickers whenever you resize it.') })
            act(() => h.handlers!.onInterim('wait'))
            expect(h.cancels).toBe(1)
            expect(invoke).toHaveBeenCalledWith('huddle:cancelTurn', { turnId })
            act(() => h.sentence!({ turnId, text: 'Too late.' }))
            expect(h.spoken).not.toContain('Too late.')
            hangUp()
            const lines = onHangUp.mock.calls[0]![0] as Array<{ who: string; text: string }>
            expect(lines[1]).toEqual({ who: 'agent', text: 'The pane. It…' })
            // What they were saying when they hung up is kept.
            expect(lines[2]).toEqual({ who: 'you', text: 'wait' })
        })

        it('takes back a turn when the person goes on talking before it is answered', async () => {
            render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
            await ready()
            slow = new Promise(() => {})
            act(() => h.handlers!.onUtterance('So the pane'))
            await waitFor(() => expect(turns()).toHaveLength(1))
            act(() => h.handlers!.onInterim('flickers'))
            expect(invoke).toHaveBeenCalledWith('huddle:cancelTurn', { turnId: turns()[0]!.turnId })
            act(() => h.handlers!.onUtterance('flickers on resize.'))
            await waitFor(() => expect(turns()).toHaveLength(2))
            expect(turns()[1]!.lines.map((l) => l.text)).toEqual(['So the pane', 'flickers on resize.'])
        })

        it('carries on through "yeah, okay", but takes it as the answer to its question', async () => {
            const { rerender } = render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
            await ready()
            reply = 'I merged it.'
            act(() => h.handlers!.onUtterance('What did you do?'))
            await waitFor(() => expect(h.spoken).toEqual(['I merged it.']))
            h.ttsState = 'speaking'
            rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing=" " onHangUp={vi.fn()} />)
            act(() => { h.handlers!.onInterim('yeah okay'); h.handlers!.onUtterance('Yeah, okay.') })
            expect(h.cancels).toBe(0)
            expect(turns()).toHaveLength(1)

            h.ttsState = 'idle'
            rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
            reply = 'Is it on web too?'
            act(() => h.handlers!.onUtterance('Anything else to ask me about this one?'))
            await waitFor(() => expect(h.spoken).toContain('Is it on web too?'))
            h.ttsState = 'speaking'
            rerender(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing=" " onHangUp={vi.fn()} />)
            act(() => h.handlers!.onUtterance('Yes.'))
            await waitFor(() => expect(turns()).toHaveLength(3))
        })
    })

    describe('quick responses (2026-11-30)', () => {
        const begin = async (onHangUp = vi.fn()) => {
            render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
            await ready()
            // One clip after another, each a few ticks.
            for (let i = 0; i < 20; i++) await act(async () => { await vi.advanceTimersByTimeAsync(5) })
            expect(invoke.mock.calls.filter((c) => c[0] === 'huddle:clip')).toHaveLength(11)
        }
        const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
        beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
        afterEach(() => { vi.useRealTimers() })

        it('says a quick line when a question takes longer than a moment, and keeps it out of the transcript', async () => {
            const onHangUp = vi.fn()
            await begin(onHangUp)
            slow = new Promise(() => {})
            act(() => h.handlers!.onUtterance('Why does the pane flicker?'))
            await pass(500)
            expect(h.clips).toEqual([])
            await pass(300)
            expect(h.clips).toEqual(['Okay, let me see.'])
            await pass(8000)
            expect(h.clips).toEqual(['Okay, let me see.', 'Just a second, I’m still with you.'])
            hangUp()
            expect(onHangUp).toHaveBeenCalledWith([{ who: 'you', text: 'Why does the pane flicker?' }], [], [])
        })

        it('says nothing extra when the reply is quick', async () => {
            await begin()
            reply = 'It re-renders.'
            act(() => h.handlers!.onUtterance('Why does the pane flicker?'))
            await pass(10_000)
            expect(h.spoken).toEqual(['It re-renders.'])
            expect(h.clips).toEqual([])
        })

        it('stays quiet while the person is only reporting, or has started talking again', async () => {
            await begin()
            slow = new Promise(() => {})
            act(() => h.handlers!.onUtterance('Yesterday I mostly did reviews.'))
            await pass(9000)
            expect(h.clips).toEqual([])
            act(() => h.handlers!.onUtterance('Can you check the pane?'))
            await pass(300)
            act(() => h.handlers!.onInterim('I mean the'))
            await pass(2000)
            expect(h.clips).toEqual([])
        })

        it('hands back the floor when it said it would see and had nothing to add', async () => {
            await begin()
            let finish!: (r: { reply: string }) => void
            slow = new Promise((resolve) => { finish = resolve })
            act(() => h.handlers!.onUtterance('What else did I do?'))
            await pass(800)
            await act(async () => finish({ reply: '' }))
            expect(h.clips).toEqual(['Okay, let me see.', 'Okay, go on.'])
        })

        it('says so when it couldn’t answer a question', async () => {
            await begin()
            slow = Promise.reject(new Error('Not enough credits'))
            slow.catch(() => {})
            act(() => h.handlers!.onUtterance('What broke?'))
            await pass(100)
            expect(h.clips).toEqual(['Sorry, I couldn’t answer that just now.'])
        })

        it('says it is still looking while a check runs and the room is quiet, then stops', async () => {
            await begin()
            let answer!: (text: string) => void
            h.answer = new Promise((resolve) => { answer = resolve })
            reply = 'Let me look at the pane code.'
            question = 'Why does the thread pane flicker?'
            act(() => h.handlers!.onUtterance('Why does the pane flicker?'))
            await waitFor(() => expect(h.asked).toHaveLength(1))
            await pass(6000)
            expect(h.clips).toEqual([])
            // Talking about something else: no interruptions.
            act(() => h.handlers!.onInterim('meanwhile I fixed the icons'))
            await pass(3000)
            expect(h.clips).toEqual([])
            reply = ''
            question = undefined
            act(() => h.handlers!.onUtterance('Meanwhile I fixed the icons.'))
            await pass(5000)
            expect(h.clips).toEqual(['Still looking into it, give me a few seconds.'])
            await pass(13_000)
            expect(h.clips).toHaveLength(2)
            expect(h.clips[1]).toBe('Still on it, this one is taking a bit longer.')
            reply = 'It re-renders on every event.'
            await act(async () => { answer('No throttle.') })
            await pass(2000)
            expect(h.spoken).toContain('It re-renders on every event.')
            await pass(60_000)
            expect(h.clips).toHaveLength(2)
        })
    })

    describe('a turn is never left without a reply (2026-11-30)', () => {
        const pass = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms) })
        const begin = async () => {
            render(<HuddleCall orgId="org-1" agentId="A1" agentName="Atlas" briefing="" onHangUp={vi.fn()} />)
            await ready()
            for (let i = 0; i < 20; i++) await pass(5)
        }
        const expects = () => turns().map((t) => (t as { expect?: string }).expect)
        beforeEach(() => { vi.useFakeTimers({ shouldAdvanceTime: true }) })
        afterEach(() => { vi.useRealTimers() })

        it('expects a reply to an answer, as in the reported call', async () => {
            await begin()
            reply = 'Doing well, thanks. How is it going with you?'
            act(() => h.handlers!.onUtterance('Yo. How are you?'))
            await pass(50)
            reply = ''
            act(() => h.handlers!.onUtterance('Yeah. I’m good, man.'))
            await pass(50)
            expect(expects()).toEqual(['reply', 'reply'])
            // Even a talker that says nothing doesn't leave them hanging.
            expect(h.clips).toEqual(['Okay, go on.'])
        })

        it('picks a quiet turn up once, after a few seconds of nobody speaking', async () => {
            await begin()
            reply = ''
            act(() => h.handlers!.onUtterance('Yesterday I shipped the fix.'))
            await pass(3000)
            expect(expects()).toEqual([undefined])
            await pass(2000)
            expect(expects()).toEqual([undefined, 'waiting'])
            await pass(30_000)
            expect(turns()).toHaveLength(2)
        })

        it('leaves a person who goes on reporting alone', async () => {
            await begin()
            reply = ''
            act(() => h.handlers!.onUtterance('Yesterday I shipped the fix.'))
            await pass(3000)
            act(() => h.handlers!.onInterim('And then I'))
            await pass(3000)
            act(() => h.handlers!.onUtterance('And then I reviewed two PRs.'))
            await pass(3000)
            expect(expects()).toEqual([undefined, undefined])
        })

        it('answers after a stray sound took the turn back and nothing followed', async () => {
            await begin()
            slow = new Promise(() => {})
            act(() => h.handlers!.onUtterance('What broke?'))
            await pass(100)
            act(() => h.handlers!.onInterim('the'))
            slow = null
            reply = 'The pane.'
            await pass(6000)
            expect(expects()).toEqual(['reply', 'waiting'])
            expect(h.spoken).toEqual(['The pane.'])
        })

        it('says nothing while muted', async () => {
            await begin()
            reply = ''
            act(() => h.handlers!.onUtterance('Yesterday I shipped the fix.'))
            await pass(100)
            fireEvent.click(screen.getByRole('button', { name: 'Mute' }))
            await pass(10_000)
            expect(turns()).toHaveLength(1)
        })
    })

    describe('tools (2026-11-30)', () => {
        const task = (id: string, title: string) => ({ id, kind: 'pr', title, detail: '', quote: 'do it', asked: true })
        const begin = async (onHangUp = vi.fn()) => {
            render(<HuddleCall orgId="org-1" spaceId="S1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
            await ready()
        }
        const say = async (text: string, n: number) => {
            act(() => h.handlers!.onUtterance(text))
            await waitFor(() => expect(turns()).toHaveLength(n))
            await act(async () => {})
        }

        it('keeps the list as the talker changes it, shows it, sends it each turn, and hands it over', async () => {
            const onHangUp = vi.fn()
            await begin(onHangUp)
            reply = 'Added.'
            events = [{ id: 'e1', type: 'task_added', task: task('t1', 'Scroll the settings page') }, { id: 'e2', type: 'task_added', task: task('t2', 'Android icons') }]
            await say('Make the settings page scroll and fix the icons.', 1)
            expect(screen.getByText('Added: Scroll the settings page')).toBeInTheDocument()
            expect(screen.getByText('2 tasks')).toBeInTheDocument()
            expect(turns()[0]).toMatchObject({ where: { orgId: 'org-1', spaceId: 'S1', agentId: 'A1' } })
            expect(turns()[0]).not.toHaveProperty('tasks')

            events = [{ id: 'e3', type: 'task_removed', taskId: 't2' }, { id: 'e4', type: 'task_edited', taskId: 't1', patch: { kind: 'issue' } }]
            await say('Drop the icons, and make the other an issue.', 2)
            expect((turns()[1] as unknown as { tasks: Array<{ id: string }> }).tasks.map((t) => t.id)).toEqual(['t1', 't2'])
            expect(screen.getByText('Removed: Android icons')).toBeInTheDocument()
            expect(screen.getByText('1 task')).toBeInTheDocument()
            hangUp()
            expect(onHangUp.mock.calls[0]![1]).toEqual([{ ...task('t1', 'Scroll the settings page'), kind: 'issue' }])
        })

        it('counts something that arrives live and again with the result once, and keeps it if the turn is taken back', async () => {
            const onHangUp = vi.fn()
            await begin(onHangUp)
            let finish!: (r: { reply: string; events: unknown[] }) => void
            slow = new Promise((resolve) => { finish = resolve })
            const added = { id: 'T:0', type: 'task_added', task: task('t1', 'Scroll the settings page') }
            act(() => h.handlers!.onUtterance('Make the settings page scroll.'))
            await waitFor(() => expect(turns()).toHaveLength(1))
            act(() => h.tool!({ turnId: turns()[0]!.turnId, event: added }))
            expect(screen.getByText('1 task')).toBeInTheDocument()
            act(() => h.handlers!.onInterim('and also'))
            await act(async () => finish({ reply: 'Added.', events: [added] }))
            expect(screen.getByText('1 task')).toBeInTheDocument()
            expect(screen.getAllByText('Added: Scroll the settings page')).toHaveLength(1)
            hangUp()
            expect(onHangUp.mock.calls[0]![1]).toHaveLength(1)
        })

        it('shows a lookup where it happened', async () => {
            await begin()
            reply = 'Arjun reported it.'
            events = [{ id: 'l1', type: 'lookup', label: 'Searched the space for “icons”' }]
            await say('Who reported the icons?', 1)
            expect(screen.getByText('Searched the space for “icons”')).toBeInTheDocument()
        })

        it('asks with what was just said, tells the talker what is out, and stops one it no longer wants', async () => {
            h.answer = new Promise(() => {})
            await begin()
            reply = 'Let me check.'
            question = 'Why does the pane flicker?'
            await say('Why does the pane flicker?', 1)
            await waitFor(() => expect(h.asked).toHaveLength(1))
            expect(h.askedWith[0]).toBeGreaterThan(0)
            act(() => h.doing!('Read pane.tsx'))
            question = undefined
            events = [{ id: 'c1', type: 'cancelled', questionId: 'q1' }]
            await say('Never mind that.', 2)
            expect((turns()[1] as unknown as { checks: unknown[] }).checks).toEqual([{ id: 'q1', question: 'Why does the pane flicker?', seconds: expect.any(Number), doing: 'Read pane.tsx' }])
            expect(h.stopped).toEqual(['M1'])
            await waitFor(() => expect(screen.queryByRole('status', { name: /^Checking:/ })).toBeNull())
            expect(screen.getByText('Stopped checking: Why does the pane flicker?')).toBeInTheDocument()
        })

        it('tells a cancelled question’s late answer to nobody', async () => {
            let answer!: (t: string) => void
            h.answer = new Promise((resolve) => { answer = resolve })
            const onHangUp = vi.fn()
            await begin(onHangUp)
            reply = 'Let me check.'
            question = 'Why?'
            await say('Why does it flicker?', 1)
            await waitFor(() => expect(h.asked).toHaveLength(1))
            question = undefined
            reply = 'Okay.'
            events = [{ id: 'c1', type: 'cancelled', questionId: 'q1' }]
            await say('Never mind.', 2)
            await act(async () => answer('Late.'))
            hangUp()
            expect(JSON.stringify(onHangUp.mock.calls[0]![0])).not.toContain('Late.')
        })

        it('says it heard when it acted without a word', async () => {
            await begin()
            await waitFor(() => expect(invoke.mock.calls.filter((c) => c[0] === 'huddle:clip')).toHaveLength(11))
            reply = ''
            events = [{ id: 'e1', type: 'task_added', task: task('t1', 'Scroll') }]
            await say('Make it scroll.', 1)
            expect(h.clips).toHaveLength(1)
        })

        it('says what the agent is really doing when a check runs long', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true })
            try {
                h.answer = new Promise(() => {})
                await begin()
                for (let i = 0; i < 20; i++) await act(async () => { await vi.advanceTimersByTimeAsync(5) })
                reply = 'Let me check.'
                question = 'Why?'
                await say('Why does it flicker?', 1)
                await waitFor(() => expect(h.asked).toHaveLength(1))
                act(() => h.doing!('Read pane.tsx'))
                question = undefined
                await act(async () => { await vi.advanceTimersByTimeAsync(27_000) })
                expect(h.clips).toEqual(['Still looking into it, give me a few seconds.'])
                expect(h.spoken).toContain('Still on it, I’m reading pane.tsx now.')
            } finally {
                vi.useRealTimers()
            }
        })
    })

    describe('panel (2026-11-30)', () => {
        const task = (id: string, title: string) => ({ id, kind: 'pr', title, detail: '', quote: 'do it', asked: true })
        type Sent = { tasks?: Array<{ id: string; kind: string; title: string }>; dropped?: unknown; stopped?: unknown }
        const sent = (n: number) => turns()[n] as unknown as Sent
        const begin = async (onHangUp = vi.fn()) => {
            render(<HuddleCall orgId="org-1" spaceId="S1" agentId="A1" agentName="Atlas" briefing="" onHangUp={onHangUp} />)
            await ready()
            return onHangUp
        }
        const say = async (text: string, n: number) => {
            act(() => h.handlers!.onUtterance(text))
            await waitFor(() => expect(turns()).toHaveLength(n))
            await act(async () => {})
        }
        const openPanel = () => fireEvent.click(screen.getByRole('button', { name: /tasks?( yet)?/, expanded: false }))

        it('changes the list by hand; the talker and the review get it as changed', async () => {
            const onHangUp = await begin()
            reply = 'Added.'
            events = [{ id: 'e1', type: 'task_added', task: task('t1', 'Scroll the settings page') }, { id: 'e2', type: 'task_added', task: task('t2', 'Android icons') }]
            await say('Make the settings page scroll and fix the icons.', 1)
            openPanel()
            fireEvent.change(screen.getByRole('textbox', { name: 'Task 1 title' }), { target: { value: 'Scroll all settings' } })
            fireEvent.click(screen.getByRole('button', { name: 'Task 1 kind: PR' }))
            fireEvent.click(screen.getByRole('button', { name: 'Remove task 2' }))
            const add = screen.getByRole('textbox', { name: 'Add a task' })
            fireEvent.change(add, { target: { value: 'Dark mode logo' } })
            fireEvent.keyDown(add, { key: 'Enter' })
            expect(screen.getAllByTestId('huddle-live-task')).toHaveLength(2)
            events = []
            await say('What else.', 2)
            expect(sent(1).tasks).toMatchObject([{ id: 't1', kind: 'issue', title: 'Scroll all settings' }, { title: 'Dark mode logo' }])
            expect(sent(1).dropped).toEqual([{ title: 'Android icons', said: 1 }])
            hangUp()
            expect(onHangUp.mock.calls[0]![1].map((t: { title: string }) => t.title)).toEqual(['Scroll all settings', 'Dark mode logo'])
            expect(onHangUp.mock.calls[0]![2]).toEqual(['Android icons'])
        })

        it('puts back a task taken off by voice or by hand', async () => {
            const onHangUp = await begin()
            reply = 'Okay.'
            events = [{ id: 'e1', type: 'task_added', task: task('t1', 'Android icons') }]
            await say('Fix the icons.', 1)
            events = [{ id: 'e2', type: 'task_removed', taskId: 't1' }]
            await say('Drop that.', 2)
            openPanel()
            fireEvent.click(screen.getByRole('button', { name: 'Put back: Android icons' }))
            expect(screen.queryByRole('button', { name: /Put back/ })).toBeNull()
            hangUp()
            expect(onHangUp.mock.calls[0]![1]).toMatchObject([{ title: 'Android icons', quote: 'do it' }])
            expect(onHangUp.mock.calls[0]![2]).toEqual([])
        })

        it('does not bring back by its late result a task just removed by hand', async () => {
            const onHangUp = await begin()
            let finish!: (r: { reply: string; events: unknown[] }) => void
            slow = new Promise((resolve) => { finish = resolve })
            const added = { id: 'T:0', type: 'task_added', task: task('t1', 'Android icons') }
            act(() => h.handlers!.onUtterance('Fix the icons.'))
            await waitFor(() => expect(turns()).toHaveLength(1))
            act(() => h.tool!({ turnId: turns()[0]!.turnId, event: added }))
            openPanel()
            fireEvent.click(screen.getByRole('button', { name: 'Remove task 1' }))
            await act(async () => finish({ reply: 'Added.', events: [added] }))
            hangUp()
            expect(onHangUp.mock.calls[0]![1]).toEqual([])
        })

        it('gives an emptied title back, and never tells the talker of a nameless task', async () => {
            const onHangUp = await begin()
            reply = 'Added.'
            events = [{ id: 'e1', type: 'task_added', task: task('t1', 'Android icons') }]
            await say('Fix the icons.', 1)
            openPanel()
            const title = screen.getByRole('textbox', { name: 'Task 1 title' })
            fireEvent.focus(title)
            fireEvent.change(title, { target: { value: '' } })
            events = []
            await say('And then.', 2)
            expect(sent(1).tasks).toBeUndefined()
            fireEvent.blur(title)
            expect(title).toHaveValue('Android icons')
            hangUp()
            expect(onHangUp.mock.calls[0]![1]).toHaveLength(1)
        })

        it('shows what the agent is doing, opens its thread, and stops it', async () => {
            h.answer = new Promise(() => {})
            await begin()
            reply = 'Let me check.'
            question = 'Why does the pane flicker?'
            await say('Why does the pane flicker?', 1)
            await waitFor(() => expect(h.asked).toHaveLength(1))
            act(() => h.doing!('Read apps/x/src/pane.tsx'))
            const check = screen.getByRole('status', { name: 'Checking: Why does the pane flicker?' })
            expect(check).toHaveTextContent('Read pane.tsx')
            fireEvent.click(screen.getByRole('button', { name: 'Read pane.tsx' }))
            expect(invoke).toHaveBeenCalledWith('huddle:openThread', { orgId: 'org-1', spaceId: 'DM1', rootMessageId: 'Q1' })
            fireEvent.click(screen.getByRole('button', { name: 'Stop checking: Why does the pane flicker?' }))
            expect(h.stopped).toEqual(['M1'])
            await waitFor(() => expect(screen.queryByRole('status', { name: /^Checking:/ })).toBeNull())
            expect(screen.getByText('You stopped: Why does the pane flicker?')).toBeInTheDocument()
            question = undefined
            await say('Anyway.', 2)
            expect(sent(1).stopped).toEqual(['Why does the pane flicker?'])
        })

        it('keeps an answer where it was told, to read and to open', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true })
            try {
                let answer!: (t: string) => void
                h.answer = new Promise((resolve) => { answer = resolve })
                await begin()
                reply = 'Let me check.'
                question = 'Is it throttled?'
                await say('Is it throttled?', 1)
                await waitFor(() => expect(h.asked).toHaveLength(1))
                question = undefined
                await act(async () => answer('No, it updates on every event.'))
                await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
                expect(screen.getByTestId('huddle-answer')).toHaveTextContent('Checked: Is it throttled?')
                fireEvent.click(screen.getByRole('button', { name: 'Checked: Is it throttled?' }))
                expect(screen.getByText('No, it updates on every event.')).toBeInTheDocument()
                fireEvent.click(screen.getByRole('button', { name: 'Open thread' }))
                expect(invoke).toHaveBeenCalledWith('huddle:openThread', { orgId: 'org-1', spaceId: 'DM1', rootMessageId: 'Q1' })
            } finally {
                vi.useRealTimers()
            }
        })

        it('shows why a question has no answer', async () => {
            vi.useFakeTimers({ shouldAdvanceTime: true })
            try {
                h.answer = Promise.reject(new Error('Atlas is offline'))
                h.answer.catch(() => {})
                await begin()
                reply = 'Let me check.'
                question = 'Why?'
                await say('Why does it flicker?', 1)
                question = undefined
                await act(async () => { await vi.advanceTimersByTimeAsync(2500) })
                fireEvent.click(screen.getByRole('button', { name: 'Couldn’t check: Why?' }))
                expect(screen.getByText('Atlas is offline')).toBeInTheDocument()
            } finally {
                vi.useRealTimers()
            }
        })
    })
})

// A group huddle as a room (2026-12-20): one reply is a script, each part in its agent's voice.
describe('HuddleCall with a group', () => {
    const team = [{ id: 'A1', name: 'ios-parity agent', about: 'iOS', mine: true }, { id: 'A2', name: 'mimi', about: 'design' }]
    const onHangUp = vi.fn()
    const call = () => <HuddleCall orgId="org-1" agentId="huddle-group" agentName="ios-parity agent and mimi" briefing="b" team={team} group onHangUp={onHangUp} />
    /** The next sentence begins to sound. */
    const sound = (text: string, view: { rerender: (ui: ReturnType<typeof call>) => void }) => {
        h.ttsState = 'speaking'
        act(() => h.onItemStart!(text))
        view.rerender(call())
    }
    const tile = (name: RegExp) => screen.getByRole('button', { name })
    beforeEach(() => { onHangUp.mockClear(); reply = '[mimi] Offline first. [ios-parity agent] Push taps come first, mimi.' })

    it('gives each agent its own voice, and writes a line only once it is heard', async () => {
        const view = render(call())
        await ready()
        act(() => h.handlers!.onUtterance('Can you two talk over what to add?'))
        await waitFor(() => expect(h.spoken).toEqual(['Offline first.', 'Push taps come first, mimi.']))
        expect(new Set(h.voices).size).toBe(2)
        expect(h.voices).not.toContain(undefined)
        expect(screen.queryByText('Offline first.')).toBeNull()

        sound('Offline first.', view)
        expect(screen.getByText('Offline first.')).toBeInTheDocument()
        expect(screen.queryByText('Push taps come first, mimi.')).toBeNull()
        expect(tile(/^mimi, speaking/)).toBeInTheDocument()
        sound('Push taps come first, mimi.', view)
        expect(tile(/^ios-parity agent, speaking/)).toBeInTheDocument()

        hangUp()
        expect(onHangUp.mock.calls[0]![0]).toEqual([
            { who: 'you', text: 'Can you two talk over what to add?' },
            { who: 'agent', text: 'Offline first.', speaker: { id: 'A2', name: 'mimi' } },
            { who: 'agent', text: 'Push taps come first, mimi.', speaker: { id: 'A1', name: 'ios-parity agent' } },
        ])
    })

    it('stops the back-and-forth when the person cuts in, and keeps none of what was not said', async () => {
        const view = render(call())
        await ready()
        act(() => h.handlers!.onUtterance('Talk it over.'))
        await waitFor(() => expect(h.spoken).toHaveLength(2))
        sound('Offline first.', view)
        reply = ''
        act(() => h.handlers!.onInterim('hold on the login bug'))
        expect(h.cancels).toBe(1)
        hangUp()
        expect(JSON.stringify(onHangUp.mock.calls[0]![0])).not.toContain('Push taps')
    })

    it('shows the person as themselves, and says when they are muted', async () => {
        render(<HuddleCall orgId="org-1" agentId="huddle-group" agentName="both" briefing="b" team={team} group self={{ id: 'ME', name: 'Gagan Patel' }} onHangUp={onHangUp} />)
        await ready()
        expect(within(screen.getByRole('img', { name: 'You' })).getByTitle('Gagan Patel')).toHaveTextContent('GP')
        fireEvent.click(screen.getByRole('button', { name: /mute/i }))
        expect(screen.getByRole('img', { name: 'You, muted' })).toBeInTheDocument()
    })

    it('sends who they were last talking to, and a tap on a tile changes it', async () => {
        reply = ''
        render(call())
        await ready()
        fireEvent.click(tile(/^mimi/))
        act(() => h.handlers!.onUtterance('What are you on?'))
        await waitFor(() => expect(turns()).toHaveLength(1))
        expect(turns()[0]).toMatchObject({ focus: 'A2', team })
    })
})
