import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react'
import type { HuddleLine, HuddleLiveTask } from '@x/shared/dist/huddle.js'
import { liveInstructions } from '@x/spaces-client/dist/huddle-live.js'
import { callState } from '@x/spaces-client/dist/huddle-tools.js'
import { HuddleStage, type HuddleStatusName } from '@/components/spaces/huddle-stage'
import { useHuddleLive, type LiveServerEvent } from '@/hooks/use-huddle-live'
import { answerLine, named, useHuddleWork, type HuddleAnswer, type HuddleCheck } from '@/hooks/use-huddle-work'
import { dueNudge, NUDGE_QUIET_MS } from '@/lib/huddle-quick'
import { HUDDLE_MAX_MS } from '@/lib/huddle-voice'
import { LatencyMeter, latencyText } from '@/lib/huddle-latency'
import { LiveTranscript } from '@/lib/huddle-live-lines'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/lib/toast'

// A huddle on GPT-Live (2026-12-02, exp/huddles-gpt-live, docs/huddles.md):
// the same call as huddle-call.tsx, with OpenAI's GPT-Live as the voice. It
// listens and speaks at once and does the turn-taking, so there is no
// speech-to-text, no voice of our own, no echo rules and no quick lines here.
// When it needs something done it hands it over with no words attached; the
// backend turn (core's huddleTurn with `backend`) reads the transcript, does
// it with the same tools, and its result goes back for GPT-Live to say. The
// task list and the questions to the agent are the classic call's own
// (hooks/use-huddle-work.ts). Answers from the agent are told at a pause, as
// in the classic call.

// GPT-Live takes at most 500 tokens per message; this many characters stays under that.
const MAX_SEND_CHARS = 1800
// The person's words can arrive a moment after the handover: wait this long at most for them.
const WORDS_WAIT_MS = 700
// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1200
// A voice quiet this long has stopped speaking; shorter is a gap between words.
const VOICE_GAP_MS = 500
const VOICE_LOUD = 0.06
// The list and the questions out are told to it this long after they settle.
const STATE_SETTLE_MS = 1500
// What the agent is doing on a question is told at most this often.
const DOING_EVERY_MS = 8000
// GPT-Live-1.1's active rate, for the log's cost line.
const DOLLARS_PER_MINUTE = 0.05

const clip = (text: string) => (text.length > MAX_SEND_CHARS ? `${text.slice(0, MAX_SEND_CHARS - 1)}…` : text)
const median = (xs: readonly number[]) => {
    const s = [...xs].sort((a, b) => a - b)
    return s.length > 0 ? `${s[Math.floor(s.length / 2)]}ms` : '–'
}

export function HuddleLiveCall({ orgId, spaceId, agentId, agentName, briefing, onHangUp, endRef }: {
    orgId: string
    /** Where lookups look; absent, the backend has none. */
    spaceId?: string
    agentId: string
    agentName: string
    briefing: string
    /** `dropped`: titles taken off the list, so they aren't suggested again. */
    onHangUp: (lines: HuddleLine[], tasks: HuddleLiveTask[], dropped: string[]) => void
    /** Set to this call's hang-up, for the window to end the call when it closes. */
    endRef?: MutableRefObject<(() => void) | null>
}) {
    const transcriptRef = useRef(new LiveTranscript())
    const [lines, setLines] = useState<HuddleLine[]>([])
    const linesRef = useRef<HuddleLine[]>([])
    const endedRef = useRef(false)
    const [started, setStarted] = useState(false)
    const [muted, setMuted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    const [speaking, setSpeaking] = useState(false)
    const speakingRef = useRef(false)
    // Handovers being worked on.
    const [working, setWorking] = useState(0)
    const turnsRef = useRef(new Set<string>())
    const lastHeardRef = useRef(0)
    const lastSaidRef = useRef(0)
    // Where the person's words have reached on the call's timeline, and the newest words from either side.
    const heardToMsRef = useRef(0)
    const timelineMsRef = useRef(0)
    // Answers back from the agent, waiting for a pause.
    const answersRef = useRef<Array<HuddleAnswer & { at: number }>>([])
    const doingSentRef = useRef(new Map<string, number>())
    const failedRef = useRef(false)
    // For the hang-up log: numbers only, never what was said.
    const meterRef = useRef(new LatencyMeter())
    const resultMsRef = useRef<number[]>([])
    const toldMsRef = useRef<number[]>([])
    const handoversRef = useRef(0)
    const billedRef = useRef(0)
    // Handovers run one at a time: GPT-Live can hand the same request over twice (seen 2026-12-02),
    // and the second then sees the first's task on the list instead of adding it again.
    const queueRef = useRef<Promise<void>>(Promise.resolve())

    const syncLines = useCallback(() => {
        const next = transcriptRef.current.lines
        linesRef.current = next
        setLines(next)
    }, [])

    const liveRef = useRef<ReturnType<typeof useHuddleLive> | null>(null)
    /** Something for GPT-Live to know (thinking) or to say (commentary); `delegationId` ties it to a handover. */
    const tell = useCallback((kind: 'thinking' | 'commentary', content: string, delegationId: string | null = null) => {
        liveRef.current?.send({ type: `session.${kind}.append`, delegation_id: delegationId, content: clip(content) })
    }, [])

    const onDoing = useCallback((check: HuddleCheck) => {
        const now = Date.now()
        if (!check.doing || now - (doingSentRef.current.get(check.id) ?? 0) < DOING_EVERY_MS) return
        doingSentRef.current.set(check.id, now)
        tell('thinking', `The coding agent is still checking "${check.question}" (${Math.round((now - check.askedAt) / 1000)}s so far); right now: ${check.doing}.`)
    }, [tell])
    const work = useHuddleWork({ orgId, agentId, agentName, linesRef, endedRef, onAnswer: (a) => { answersRef.current.push({ ...a, at: Date.now() }) }, onDoing })
    const { turnState, onEvent: onToolEvent, stopAll, tasksRef, droppedRef, checksRef } = work

    /** A handover: work out what was asked, do it, and send back what to say. */
    const handOver = useCallback(async (id: string, offsetMs: number) => {
        if (endedRef.current) return
        const at = Date.now()
        handoversRef.current++
        setWorking((n) => n + 1)
        const turnId = `live-${id}`
        turnsRef.current.add(turnId)
        const before = queueRef.current
        let release = () => {}
        queueRef.current = new Promise((resolve) => { release = resolve })
        try {
            // The words it was handed over for may still be arriving.
            await Promise.all([before, waitUntil(() => heardToMsRef.current >= offsetMs - 200 || endedRef.current, WORDS_WAIT_MS)])
            if (endedRef.current) return
            const { reply, events } = await window.ipc.invoke('spaces:huddleTurn', {
                agentName, briefing, turnId, backend: true,
                lines: transcriptRef.current.final(),
                ...(spaceId ? { where: { orgId, spaceId, agentId } } : {}),
                ...turnState(Date.now()),
            })
            for (const event of events ?? []) onToolEvent(event)
            if (endedRef.current) return
            tell('commentary', reply.trim() || 'Done.', id)
            resultMsRef.current.push(Date.now() - at)
        } catch (err) {
            if (endedRef.current) return
            const why = err instanceof Error ? humanizeModelError(err.message) : 'it failed'
            tell('commentary', `That didn't work: ${why}. Say so in a few words; don't guess.`, id)
            if (!failedRef.current) toast(why, 'error')
            failedRef.current = true
        } finally {
            release()
            turnsRef.current.delete(turnId)
            setWorking((n) => n - 1)
        }
    }, [agentName, briefing, spaceId, orgId, agentId, turnState, onToolEvent, tell])
    const handOverRef = useRef(handOver)
    useEffect(() => { handOverRef.current = handOver }, [handOver])

    const hangUpRef = useRef<() => void>(() => {})
    const onEvent = useCallback((event: LiveServerEvent) => {
        // Usage counts even after hanging up: the final figure comes with the close.
        const usage = event.usage as { seconds?: number } | undefined
        if (typeof usage?.seconds === 'number') billedRef.current = usage.seconds
        if (endedRef.current) return
        const at = (key: string) => (typeof event[key] === 'number' ? event[key] : 0)
        switch (event.type) {
            case 'session.started':
                setStarted(true)
                return
            case 'session.input_transcript.delta':
            case 'session.output_transcript.delta': {
                const who = event.type === 'session.input_transcript.delta' ? 'you' : 'agent'
                const end = at('end_ms')
                timelineMsRef.current = Math.max(timelineMsRef.current, end)
                if (who === 'you') {
                    heardToMsRef.current = Math.max(heardToMsRef.current, end)
                    lastHeardRef.current = Date.now()
                }
                if (transcriptRef.current.add(who, String(event.delta ?? ''), at('start_ms'), end)) syncLines()
                return
            }
            case 'session.delegation.created': {
                const delegation = event.delegation as { id?: string } | undefined
                if (delegation?.id) void handOverRef.current(delegation.id, at('offset_ms'))
                return
            }
            case 'session.closed': {
                // Not asked for by us (we were not hanging up): GPT-Live ended it.
                const reason = String(event.reason ?? '')
                toast(reason === 'expired' ? 'GPT-Live ended the call: it reached its time limit' : reason === 'content' ? 'GPT-Live ended the call: a safety filter stopped it' : 'GPT-Live ended the call', 'info')
                hangUpRef.current()
                return
            }
            case 'error': {
                const error = event.error as { code?: string; message?: string } | undefined
                console.warn(`[huddle] GPT-Live error ${error?.code ?? ''}: ${error?.message ?? ''}`)
                return
            }
        }
    }, [syncLines])

    const live = useHuddleLive({
        onEvent,
        onLost: (why) => {
            if (endedRef.current) return
            toast(`The huddle ended: ${why}`, 'error')
            hangUpRef.current()
        },
    })
    useEffect(() => { liveRef.current = live })
    const stopLive = live.stop

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        endedRef.current = true
        for (const turnId of turnsRef.current) void window.ipc.invoke('huddle:cancelTurn', { turnId }).catch(() => {})
        stopAll()
        // Its final usage comes with the close, so the log waits for it.
        void stopLive().then(() => logLive({
            waits: latencyText(meterRef.current.report()),
            handovers: handoversRef.current,
            result: median(resultMsRef.current),
            told: median(toldMsRef.current),
            billed: billedRef.current,
        }))
        // Answers that came back but weren't told yet still belong in the transcript.
        onHangUp([...transcriptRef.current.final(), ...answersRef.current.map(answerLine)], named(tasksRef.current), droppedRef.current.map((d) => d.title))
    }, [stopLive, onHangUp, stopAll, tasksRef, droppedRef])
    useEffect(() => {
        hangUpRef.current = hangUp
        if (endRef) endRef.current = hangUp
    }, [hangUp, endRef])

    useEffect(() => {
        let cancelled = false
        void live.start(liveInstructions(agentName, briefing)).then((r) => {
            if (cancelled || r.result === 'stopped' || r.result === 'ok') return
            toast(r.result === 'failed' ? r.error : 'Allow the microphone to start a huddle', 'error')
            endedRef.current = true
            onHangUp([], [], [])
        })
        return () => { cancelled = true }
        // Start once, when the call opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // Who is talking, from the sound itself, every 50 ms; and the wait for each reply.
    const getMicLevel = live.getMicLevel
    const getVoiceLevel = live.getVoiceLevel
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            const now = Date.now()
            const voice = getVoiceLevel()
            meterRef.current.tick(now, getMicLevel(), voice)
            if (voice >= VOICE_LOUD) lastSaidRef.current = now
            const on = now - lastSaidRef.current < VOICE_GAP_MS
            if (on !== speakingRef.current) {
                speakingRef.current = on
                setSpeaking(on)
            }
        }, 50)
        return () => clearInterval(timer)
    }, [started, getMicLevel, getVoiceLevel])

    // At a pause, tell an answer that came back; when a check runs long and the room is quiet, say it's still on it.
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            if (endedRef.current) return
            const now = Date.now()
            const quiet = now - Math.max(lastHeardRef.current, lastSaidRef.current)
            if (answersRef.current.length > 0) {
                if (speakingRef.current || quiet < PAUSE_MS) return
                for (const a of answersRef.current.splice(0)) {
                    transcriptRef.current.addAnswer(answerLine(a).text, timelineMsRef.current)
                    tell('commentary', a.state === 'failed'
                        ? `The coding agent couldn't check "${a.question}": ${a.text}. Tell them in a sentence.`
                        : `Answer from the coding agent to "${a.question}": ${a.text}\nTell them the gist in a sentence or two.`)
                    toldMsRef.current.push(now - a.at)
                }
                syncLines()
                return
            }
            const check = checksRef.current[0]
            if (!check || speakingRef.current || quiet < NUDGE_QUIET_MS) return
            if (!dueNudge(check.askedAt, check.nudges, now)) return
            check.nudges++
            tell('commentary', `The coding agent is still checking "${check.question}" (${Math.round((now - check.askedAt) / 1000)}s so far)${check.doing ? `; right now: ${check.doing}` : ''}. Tell them in a few words that it's still on it.`)
        }, 250)
        return () => clearInterval(timer)
    }, [started, tell, syncLines, checksRef])

    // The list and what is out, as they stand, so it can answer "what's on the list?" without a handover.
    const stateTold = useRef('')
    useEffect(() => {
        if (!started) return
        const timer = setTimeout(() => {
            const state = callState(turnState(Date.now())) || 'The task list is empty and no questions are out.'
            if (state === stateTold.current) return
            stateTold.current = state
            tell('thinking', `Call state now: ${state}`)
        }, STATE_SETTLE_MS)
        return () => clearTimeout(timer)
    }, [started, work.tasks, work.dropped, work.checks, turnState, tell])

    useEffect(() => {
        if (!started) return
        const at = Date.now()
        const timer = setInterval(() => {
            const ms = Date.now() - at
            setElapsed(ms)
            if (ms >= HUDDLE_MAX_MS) {
                toast('Huddles end at 30 minutes', 'info')
                hangUpRef.current()
            }
        }, 1000)
        return () => clearInterval(timer)
    }, [started])

    const toggleMute = () => {
        const next = !muted
        setMuted(next)
        live.setMuted(next)
    }

    const status: HuddleStatusName = !started || !live.connected ? 'starting' : speaking ? 'speaking' : working > 0 ? 'thinking' : 'listening'
    // Counts down to the 30-minute cap, so the limit is in view.
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
    // The orb moves with whoever is talking: the agent's voice, else the mic.
    const level = useCallback(() => (speakingRef.current ? getVoiceLevel() : getMicLevel()), [getVoiceLevel, getMicLevel])

    return (
        <HuddleStage
            agentId={agentId}
            agentName={agentName}
            status={status}
            reconnecting={false}
            started={started}
            muted={muted}
            clock={clock}
            lines={lines}
            notes={work.notes}
            interim=""
            saying=""
            checks={work.checks}
            answered={work.answered}
            tasks={work.tasks}
            dropped={work.dropped}
            taskActions={work.taskActions}
            level={level}
            onStop={work.stopCheck}
            onOpenThread={work.openThread}
            onMute={toggleMute}
            onHangUp={hangUp}
        />
    )
}

/** Resolves when `ok` holds, checked every 50 ms, or after `ms` at most. */
function waitUntil(ok: () => boolean, ms: number): Promise<void> {
    const until = Date.now() + ms
    return new Promise((resolve) => {
        const tick = () => (ok() || Date.now() >= until ? resolve() : void setTimeout(tick, 50))
        tick()
    })
}

/** The call's delays and cost, for measuring against the classic voice: numbers only, never what was said. */
function logLive(m: { waits: string; handovers: number; result: string; told: string; billed: number }) {
    const cost = ((m.billed / 60) * DOLLARS_PER_MINUTE).toFixed(2)
    console.info(`[huddle] GPT-Live · ${m.waits} · ${m.handovers} handovers, result back in ${m.result} · answers told ${m.told} after arriving · ${m.billed}s billed (about $${cost} of voice)`)
}
