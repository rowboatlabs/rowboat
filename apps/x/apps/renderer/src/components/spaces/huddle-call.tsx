import { useCallback, useEffect, useRef, useState } from 'react'
import { Lock, Mic, MicOff, PhoneOff } from 'lucide-react'
import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { Button } from '@/components/ui/button'
import { useHuddleListener } from '@/hooks/use-huddle-listener'
import { useVoiceTTS } from '@/hooks/useVoiceTTS'
import { HUDDLE_MAX_MS, isBargeIn, isEcho, sentences, spokenSoFar } from '@/lib/huddle-voice'
import { toast } from '@/lib/toast'
import { humanizeModelError } from '@/lib/billing-error'
import { cn } from '@/lib/utils'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the call. One turn: the
// person speaks, a second of quiet ends it, the talker (a fast model speaking
// as the agent) replies or stays quiet, and its reply is spoken sentence by
// sentence. Talking over it stops it, and the transcript keeps only what it
// got out. Hanging up hands the transcript to phase 1's review step. Only
// the person ends the call; it ends itself at 30 minutes.

type Status = 'starting' | 'listening' | 'thinking' | 'speaking'

export function HuddleCall({ agentName, briefing, onHangUp }: {
    agentName: string
    briefing: string
    onHangUp: (lines: HuddleLine[]) => void
}) {
    const tts = useVoiceTTS()
    const [lines, setLines] = useState<HuddleLine[]>([])
    const linesRef = useRef<HuddleLine[]>([])
    const [interim, setInterim] = useState('')
    const [thinking, setThinking] = useState(false)
    const [muted, setMuted] = useState(false)
    const [started, setStarted] = useState(false)
    const [elapsed, setElapsed] = useState(0)
    const turnRef = useRef(0)
    // What the agent is saying now, and since when: echo checks and cut-ins.
    const speakingRef = useRef<{ text: string; since: number } | null>(null)
    const endedRef = useRef(false)
    const talkerFailedRef = useRef(false)

    const push = useCallback((line: HuddleLine) => {
        linesRef.current = [...linesRef.current, line]
        setLines(linesRef.current)
    }, [])

    const speaking = tts.state !== 'idle'
    const speakingNowRef = useRef(false)
    useEffect(() => {
        speakingNowRef.current = speaking
        if (!speaking) speakingRef.current = null
    }, [speaking])

    const cutIn = useCallback(() => {
        const now = speakingRef.current
        if (!now) return
        tts.cancel()
        speakingRef.current = null
        // The transcript keeps only the part it actually said.
        const all = linesRef.current
        const last = all[all.length - 1]
        if (last?.who === 'agent') {
            linesRef.current = [...all.slice(0, -1), { who: 'agent', text: spokenSoFar(last.text, Date.now() - now.since) }]
            setLines(linesRef.current)
        }
    }, [tts])

    const takeTurn = useCallback(async () => {
        const turn = ++turnRef.current
        setThinking(true)
        try {
            const { reply } = await window.ipc.invoke('spaces:huddleTurn', { agentName, briefing, lines: linesRef.current })
            // The person spoke again while it thought: that newer turn answers instead.
            if (turn !== turnRef.current || endedRef.current) return
            if (!reply) return
            push({ who: 'agent', text: reply })
            speakingRef.current = { text: reply, since: Date.now() }
            for (const s of sentences(reply)) tts.speak(s)
        } catch (err) {
            if (!talkerFailedRef.current) toast(err instanceof Error ? humanizeModelError(err.message) : `${agentName} couldn’t answer`, 'error')
            talkerFailedRef.current = true
        } finally {
            if (turn === turnRef.current) setThinking(false)
        }
    }, [agentName, briefing, push, tts])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        endedRef.current = true
        turnRef.current++
        tts.cancel()
        listener.stop()
        onHangUp(linesRef.current)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onHangUp, tts])

    const listener = useHuddleListener({
        onInterim: (text) => {
            const now = speakingRef.current
            if (now && speakingNowRef.current) {
                if (isBargeIn(text, now.text)) cutIn()
                else return
            }
            setInterim(text)
        },
        onUtterance: (text) => {
            setInterim('')
            const now = speakingRef.current
            if (now && speakingNowRef.current && isEcho(text, now.text)) return
            push({ who: 'you', text })
            void takeTurn()
        },
        onStolen: () => {
            toast('The huddle ended: something else took the microphone', 'error')
            hangUp()
        },
    })

    useEffect(() => {
        let cancelled = false
        void listener.start().then((result) => {
            if (cancelled) return
            if (result === 'ok') { setStarted(true); return }
            toast(result === 'mic-denied' ? 'Allow the microphone to start a huddle' : 'Voice needs a Rowboat sign-in or a Deepgram key', 'error')
            endedRef.current = true
            onHangUp([])
        })
        return () => { cancelled = true }
        // Start once, when the call opens.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    // hangUp changes identity on renders (useVoiceTTS returns a fresh object),
    // so the timer reads it through a ref: depending on it restarted the timer
    // every second and the clock never moved (2026-11-25, user report).
    const hangUpRef = useRef(hangUp)
    useEffect(() => { hangUpRef.current = hangUp }, [hangUp])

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
        listener.setMuted(next)
        if (next) setInterim('')
    }

    const status: Status = !started ? 'starting' : speaking ? 'speaking' : thinking ? 'thinking' : 'listening'
    // Counts down to the 30-minute cap, so the limit is in view.
    const left = Math.max(0, HUDDLE_MAX_MS - elapsed)
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')} left`

    return (
        <div className="flex flex-col gap-4">
            <div className="flex items-center justify-between text-xs text-muted-foreground">
                <span className="tabular-nums">{clock}</span>
                <span className="flex items-center gap-1.5"><Lock className="size-3" /> Only you can see this until you hang up</span>
            </div>

            <div className="flex flex-col items-center gap-3 py-4">
                <div
                    className={cn(
                        'flex size-20 items-center justify-center rounded-full bg-violet-600 text-2xl font-semibold text-white transition-shadow',
                        status === 'speaking' && 'ring-4 ring-violet-400/50',
                    )}
                    aria-hidden="true"
                >
                    {agentName.slice(0, 1).toUpperCase()}
                </div>
                <div className="text-sm font-medium" role="status" aria-live="polite">
                    {agentName} · {status === 'starting' ? 'connecting…' : status === 'speaking' ? 'speaking' : status === 'thinking' ? 'thinking…' : muted ? 'you’re muted' : 'listening'}
                </div>
            </div>

            <section aria-label="Captions" className="flex h-56 flex-col gap-2 overflow-y-auto rounded-lg border p-3 text-sm">
                {lines.length === 0 && !interim && <p className="text-muted-foreground">Start talking: what got done, what’s broken, what you want next.</p>}
                {lines.map((l, i) => (
                    <div key={i}>
                        <span className={cn('mr-1.5 text-xs font-semibold', l.who === 'you' ? 'text-blue-600' : 'text-violet-600')}>{l.who === 'you' ? 'You' : agentName}</span>
                        {l.text}
                    </div>
                ))}
                {interim && <div className="text-muted-foreground"><span className="mr-1.5 text-xs font-semibold text-blue-600">You</span>{interim}</div>}
            </section>

            <div className="flex items-center justify-center gap-3">
                <Button variant="outline" size="icon" onClick={toggleMute} aria-label={muted ? 'Unmute' : 'Mute'} aria-pressed={muted} disabled={!started}>
                    {muted ? <MicOff className="size-4" /> : <Mic className="size-4" />}
                </Button>
                <Button variant="destructive" onClick={hangUp} disabled={!started}>
                    <PhoneOff className="size-4" /> Hang up
                </Button>
            </div>
            <p className="text-center text-xs text-muted-foreground">Open mic · {agentName} speaks up when something is unclear</p>
        </div>
    )
}
