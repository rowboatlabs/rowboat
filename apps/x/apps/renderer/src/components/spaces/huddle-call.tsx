import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Loader2, Lock, Maximize2, Mic, MicOff, Minimize2, PhoneOff } from 'lucide-react'
import type { HuddleLine } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleFace, HuddleStatus, HuddleTitleBar, type FaceState } from '@/components/spaces/huddle-parts'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useHuddleListener } from '@/hooks/use-huddle-listener'
import { useVoiceTTS } from '@/hooks/useVoiceTTS'
import { HUDDLE_MAX_MS, isBargeIn, isEcho, sentences, spokenSoFar } from '@/lib/huddle-voice'
import { postHuddleQuestion, waitForHuddleAnswer, type HuddleQuestionThread } from '@/lib/huddle-ask'
import { toast } from '@/lib/toast'
import { humanizeModelError } from '@/lib/billing-error'
import { cn } from '@/lib/utils'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the call. One turn: the
// person speaks, a second of quiet ends it, the talker (a fast model speaking
// as the agent) replies or stays quiet, and its reply is spoken sentence by
// sentence. Talking over it stops it, and the transcript keeps only what it
// got out. Hanging up hands the transcript to phase 1's review step. Only
// the person ends the call; it ends itself at 30 minutes.
//
// Phase 3 (2026-11-24): when the talker needs the code to answer, it says so
// and hands back a question; the agent checks it in the background (in the
// owner's DM, read-only) while the call goes on, and the answer joins the
// transcript at the next pause — never over the person — for the talker to tell.

type Status = 'starting' | 'listening' | 'thinking' | 'speaking'

// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1500

export function HuddleCall({ orgId, agentId, agentName, spaceName, briefing, onHangUp, endRef }: {
    orgId: string
    agentId: string
    agentName: string
    /** Shown in the title bar. */
    spaceName?: string
    briefing: string
    onHangUp: (lines: HuddleLine[]) => void
    /** Set to this call's hang-up, for the window to end the call when it closes. */
    endRef?: MutableRefObject<(() => void) | null>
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
    const thinkingRef = useRef(false)
    const lastHeardRef = useRef(0)
    // Answers back from the agent, waiting for a pause; and the questions still out.
    const answersRef = useRef<HuddleLine[]>([])
    const [checking, setChecking] = useState<string[]>([])
    const asksRef = useRef(new AbortController())
    // This huddle's thread in the DM with the agent, once its first question is posted.
    const threadRef = useRef<Promise<HuddleQuestionThread> | null>(null)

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

    const checkingRef = useRef<string[]>([])
    useEffect(() => { checkingRef.current = checking }, [checking])
    const ask = useCallback((question: string) => {
        // The talker can ask the same thing twice in a row; one check answers both (2026-11-25).
        if (checkingRef.current.some((q) => isEcho(question, q))) return
        checkingRef.current = [...checkingRef.current, question]
        setChecking((q) => [...q, question])
        const done = (text: string) => {
            setChecking((q) => { const i = q.indexOf(question); return i < 0 ? q : [...q.slice(0, i), ...q.slice(i + 1)] })
            if (!endedRef.current) answersRef.current.push({ who: 'answer', text })
        }
        const agent = { id: agentId, name: agentName }
        const signal = asksRef.current.signal
        // One thread for the whole huddle, so one agent session: the first question starts it, and
        // the rest wait for it to exist before replying in it (2026-11-25).
        const prior = threadRef.current
        const posted = (async () => postHuddleQuestion({ orgId, agent, question, thread: (await prior?.catch(() => undefined)) ?? undefined }))()
        if (!prior) {
            const started = posted.then((p) => p.thread)
            threadRef.current = started
            // A first question that never got posted leaves no thread: the next one starts it.
            started.catch(() => { if (threadRef.current === started) threadRef.current = null })
        }
        void posted
            .then((p) => waitForHuddleAnswer({ orgId, agent, thread: p.thread, after: p.offset, signal }))
            .then((answer) => done(`${question} — ${answer}`))
            .catch((err) => done(`${question} — couldn’t check: ${err instanceof Error ? err.message : 'no answer'}`))
    }, [orgId, agentId, agentName])

    const takeTurn = useCallback(async () => {
        const turn = ++turnRef.current
        setThinking(true)
        thinkingRef.current = true
        try {
            const { reply, question } = await window.ipc.invoke('spaces:huddleTurn', { agentName, briefing, lines: linesRef.current })
            // The person spoke again while it thought: that newer turn answers instead.
            if (turn !== turnRef.current || endedRef.current) return
            if (question) ask(question)
            if (!reply) return
            push({ who: 'agent', text: reply })
            speakingRef.current = { text: reply, since: Date.now() }
            for (const s of sentences(reply)) tts.speak(s)
        } catch (err) {
            if (!talkerFailedRef.current) toast(err instanceof Error ? humanizeModelError(err.message) : `${agentName} couldn’t answer`, 'error')
            talkerFailedRef.current = true
        } finally {
            if (turn === turnRef.current) {
                setThinking(false)
                thinkingRef.current = false
            }
        }
    }, [agentName, briefing, push, tts, ask])

    const hangUp = useCallback(() => {
        if (endedRef.current) return
        endedRef.current = true
        turnRef.current++
        tts.cancel()
        listener.stop()
        asksRef.current.abort()
        // Answers that came back but weren't told yet still belong in the transcript.
        onHangUp([...linesRef.current, ...answersRef.current])
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [onHangUp, tts])

    const listener = useHuddleListener({
        onInterim: (text) => {
            lastHeardRef.current = Date.now()
            const now = speakingRef.current
            if (now && speakingNowRef.current) {
                if (isBargeIn(text, now.text)) cutIn()
                else return
            }
            setInterim(text)
        },
        onUtterance: (text) => {
            lastHeardRef.current = Date.now()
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
    useEffect(() => {
        hangUpRef.current = hangUp
        if (endRef) endRef.current = hangUp
    }, [hangUp, endRef])

    // Tell a waiting answer at the next pause: nobody speaking, nothing being thought.
    // takeTurn changes identity with tts too, so it is read through a ref; a
    // dependency would restart this check on every caption update (2026-11-25).
    const takeTurnRef = useRef(takeTurn)
    useEffect(() => { takeTurnRef.current = takeTurn }, [takeTurn])
    useEffect(() => {
        if (!started) return
        const timer = setInterval(() => {
            if (endedRef.current || answersRef.current.length === 0) return
            if (speakingNowRef.current || thinkingRef.current || Date.now() - lastHeardRef.current < PAUSE_MS) return
            for (const line of answersRef.current.splice(0)) push(line)
            void takeTurnRef.current()
        }, 500)
        return () => clearInterval(timer)
    }, [started, push])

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
    const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`
    const face: FaceState = status === 'starting' ? 'idle' : status
    const statusText = status === 'starting' ? 'Connecting…'
        : status === 'thinking' ? <Shimmer duration={1.6}>Thinking…</Shimmer>
        : status === 'speaking' ? 'Speaking'
        : muted ? 'You’re muted' : 'Listening'
    const statusKey = muted && status === 'listening' ? 'muted' : status

    // Full view (2026-11-25): the window decides by its width; the button asks main to maximize or restore.
    const wide = useHuddleWide()
    const titleBar = (
        <HuddleTitleBar
            title={`Huddle with ${agentName}`}
            detail={spaceName}
            divided={wide}
            right={<>
                <span title="Only you can see this until you hang up" className="text-muted-foreground"><Lock className="size-3.5" aria-label="Private until you hang up" /></span>
                <span className="min-w-[38px] text-right text-xs tabular-nums text-muted-foreground" title="Huddles end at 30 minutes" aria-label={`${clock} left`}>{clock}</span>
                <button
                    type="button"
                    onClick={() => void window.ipc.invoke('huddle:setExpanded', { expanded: !wide }).catch(() => {})}
                    aria-label={wide ? 'Exit full view' : 'Full view'}
                    title={wide ? 'Exit full view' : 'Full view'}
                    className="-mr-1 grid size-7 place-items-center rounded-md text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                >
                    {wide ? <Minimize2 className="size-3.5" /> : <Maximize2 className="size-3.5" />}
                </button>
            </>}
        />
    )
    const controls = (
        <CallControls wide={wide} started={started} muted={muted} onMute={toggleMute} onHangUp={hangUp} />
    )

    if (!wide) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                {titleBar}
                <div className="flex shrink-0 flex-col items-center gap-2 pb-4 pt-2">
                    <HuddleFace id={agentId} name={agentName} state={face} />
                    <div className="text-[15px] font-semibold tracking-tight">{agentName}</div>
                    <HuddleStatus id={statusKey}>{statusText}</HuddleStatus>
                </div>
                <Captions agentName={agentName} lines={lines} interim={interim} checking={checking} />
                <div className="shrink-0 border-t border-border/60 px-6 py-4">{controls}</div>
            </div>
        )
    }

    // What is being said right now, large under the face: your words as they
    // come in, or the agent's line while it speaks.
    const lastLine = lines[lines.length - 1]
    const now = interim ? { who: 'you' as const, text: interim } : status === 'speaking' && lastLine?.who === 'agent' ? { who: 'agent' as const, text: lastLine.text } : null

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            {titleBar}
            <motion.div
                className="grid min-h-0 flex-1 grid-cols-[minmax(0,1fr)_minmax(340px,420px)]"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                transition={{ duration: 0.2 }}
            >
                <div className="relative flex min-h-0 flex-col bg-[radial-gradient(ellipse_at_50%_38%,var(--muted)_0%,transparent_62%)]">
                    <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-3 px-10">
                        <HuddleFace id={agentId} name={agentName} state={face} size="xl" />
                        <div className="text-2xl font-semibold tracking-tight">{agentName}</div>
                        <HuddleStatus id={statusKey}>{statusText}</HuddleStatus>
                        <div className="mt-4 flex h-24 w-full max-w-2xl items-start justify-center text-center">
                            <AnimatePresence mode="wait" initial={false}>
                                {now ? (
                                    <motion.p
                                        key={now.who}
                                        initial={{ opacity: 0, y: 4 }}
                                        animate={{ opacity: 1, y: 0 }}
                                        exit={{ opacity: 0 }}
                                        transition={{ duration: 0.18 }}
                                        className={cn('line-clamp-3 text-lg leading-relaxed', now.who === 'you' ? 'text-muted-foreground' : 'text-foreground/90')}
                                    >
                                        {now.text}
                                    </motion.p>
                                ) : (
                                    <motion.p key="hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="text-[13px] text-muted-foreground">
                                        Open mic · {agentName} speaks up when something is unclear
                                    </motion.p>
                                )}
                            </AnimatePresence>
                        </div>
                    </div>
                    <div className="flex w-full shrink-0 flex-col items-center gap-4 px-10 pb-8">
                        <CheckingList agentName={agentName} checking={checking} />
                        {controls}
                    </div>
                </div>
                <aside aria-label="Transcript" className="flex min-h-0 flex-col border-l border-border/60">
                    <div className="flex h-11 shrink-0 items-center gap-2 px-6">
                        <span className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Transcript</span>
                        {started && <span className="size-1.5 animate-pulse rounded-full bg-red-500" aria-label="Live" title="Live" />}
                    </div>
                    <Captions agentName={agentName} lines={lines} interim={interim} checking={[]} />
                </aside>
            </motion.div>
        </div>
    )
}

/** Mute and hang up. In full view they're larger and labelled. */
function CallControls({ wide, started, muted, onMute, onHangUp }: { wide: boolean; started: boolean; muted: boolean; onMute: () => void; onHangUp: () => void }) {
    const round = wide ? 'size-14' : 'size-11'
    const icon = wide ? 'size-5' : 'size-[18px]'
    const label = (text: string) => wide && <span className="text-[11px] text-muted-foreground">{text}</span>
    return (
        <div className={cn('flex items-start justify-center', wide ? 'gap-8' : 'gap-4')}>
            <div className="flex flex-col items-center gap-1.5">
                <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={onMute}
                    disabled={!started}
                    aria-label={muted ? 'Unmute' : 'Mute'}
                    aria-pressed={muted}
                    title={muted ? 'Unmute' : 'Mute'}
                    className={cn(
                        'grid place-items-center rounded-full transition-colors disabled:opacity-40', round,
                        muted ? 'bg-foreground text-background' : 'bg-muted text-foreground hover:bg-muted/70',
                    )}
                >
                    {muted ? <MicOff className={icon} /> : <Mic className={icon} />}
                </motion.button>
                {label(muted ? 'Unmute' : 'Mute')}
            </div>
            <div className="flex flex-col items-center gap-1.5">
                <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={onHangUp}
                    disabled={!started}
                    aria-label="Hang up"
                    title="Hang up"
                    className={cn('grid place-items-center rounded-full bg-red-500 text-white transition-colors hover:bg-red-600 disabled:opacity-40', wide ? 'h-14 w-20' : 'h-11 w-16')}
                >
                    <PhoneOff className={icon} />
                </motion.button>
                {label('Hang up')}
            </div>
        </div>
    )
}

/** Questions out with the agent, while it checks the code. */
function CheckingList({ agentName, checking }: { agentName: string; checking: readonly string[] }) {
    return (
        <div className="flex w-full max-w-md flex-col gap-2">
            <AnimatePresence initial={false}>
                {checking.map((q) => (
                    <motion.div
                        key={q}
                        initial={{ opacity: 0, y: 6 }}
                        animate={{ opacity: 1, y: 0 }}
                        exit={{ opacity: 0, y: -4 }}
                        transition={{ duration: 0.18 }}
                        role="status"
                        className="flex items-center gap-3 rounded-xl border border-border/60 bg-background/80 px-4 py-3 text-[13px] shadow-sm backdrop-blur"
                    >
                        <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" />
                        <div className="min-w-0">
                            <div className="font-medium">{agentName} is checking the code</div>
                            <div className="truncate text-xs text-muted-foreground">{q}</div>
                        </div>
                    </motion.div>
                ))}
            </AnimatePresence>
        </div>
    )
}

type Group = { who: 'you' | 'agent'; text: string } | { who: 'answer'; question: string }

/** Lines in a row from the same speaker read as one turn. */
function groupLines(lines: readonly HuddleLine[]): Group[] {
    const out: Group[] = []
    for (const l of lines) {
        if (l.who === 'answer') {
            out.push({ who: 'answer', question: l.text.split(' — ')[0] ?? l.text })
            continue
        }
        const last = out[out.length - 1]
        if (last && last.who === l.who) last.text = `${last.text} ${l.text}`
        else out.push({ who: l.who, text: l.text })
    }
    return out
}

/** The live transcript: speaker, then what they said; it follows the newest line unless you scroll up. */
function Captions({ agentName, lines, interim, checking }: { agentName: string; lines: readonly HuddleLine[]; interim: string; checking: readonly string[] }) {
    const groups = useMemo(() => groupLines(lines), [lines])
    const scrollRef = useRef<HTMLDivElement>(null)
    const pinnedRef = useRef(true)
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && pinnedRef.current) el.scrollTop = el.scrollHeight
    }, [groups, interim, checking])
    const lastIsYou = groups[groups.length - 1]?.who === 'you'
    const empty = groups.length === 0 && !interim

    return (
        <section aria-label="Captions" className="relative min-h-0 flex-1">
            <div
                ref={scrollRef}
                onScroll={(e) => {
                    const el = e.currentTarget
                    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
                }}
                className="h-full overflow-y-auto px-6 pb-4 pt-2 [mask-image:linear-gradient(to_bottom,transparent,black_28px)]"
            >
                {empty && (
                    <p className="pt-6 text-center text-[13px] leading-relaxed text-muted-foreground">
                        Start talking: what got done,<br />what’s broken, and what’s next.
                    </p>
                )}
                {groups.map((g, i) => g.who === 'answer' ? (
                    <motion.div key={i} initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="mb-4 flex items-center gap-2 text-xs text-muted-foreground">
                        <Check className="size-3.5 shrink-0" />
                        <span className="truncate">Checked the code: {g.question}</span>
                    </motion.div>
                ) : (
                    <motion.div key={i} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} transition={{ duration: 0.18 }} className="mb-4">
                        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{g.who === 'you' ? 'You' : agentName}</div>
                        <p className="text-[14px] leading-relaxed text-foreground/90">
                            {g.text}
                            {interim && i === groups.length - 1 && lastIsYou && <span className="text-muted-foreground"> {interim}</span>}
                        </p>
                    </motion.div>
                ))}
                {interim && !lastIsYou && (
                    <div className="mb-4">
                        <div className="mb-1 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">You</div>
                        <p className="text-[14px] leading-relaxed text-muted-foreground">{interim}</p>
                    </div>
                )}
                {checking.map((q) => (
                    <motion.div key={q} initial={{ opacity: 0, y: 4 }} animate={{ opacity: 1, y: 0 }} role="status" className="mb-3 flex items-center gap-2 rounded-lg bg-muted/60 px-3 py-2 text-xs text-muted-foreground">
                        <Loader2 className="size-3.5 shrink-0 animate-spin" />
                        <span className="truncate"><span className="font-medium text-foreground/80">Checking the code</span> · {q}</span>
                    </motion.div>
                ))}
            </div>
        </section>
    )
}
