import { useEffect, useRef, useState } from 'react'
// The app's theme tokens and base styles: this window loads only index.css otherwise.
import '@/App.css'
import '@/styles/huddle.css'
import { AnimatePresence } from 'motion/react'
import { AudioLines, ChevronDown } from 'lucide-react'
import { sameTask, transcriptText, type HuddleExtract, type HuddleLine, type HuddleLiveTask, type HuddleWindowPayload } from '@x/shared/dist/huddle.js'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleCall } from '@/components/spaces/huddle-call'
import { HuddleLiveCall } from '@/components/spaces/huddle-live-call'
import { HuddleOrb } from '@/components/spaces/huddle-orb'
import { HuddleStep, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { HuddleReview, type HuddleDraft } from '@/components/spaces/huddle-review'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { postHuddle } from '@/lib/huddle-post'
import { huddleAccent } from '@/lib/huddle-orb'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/lib/toast'
import { avatarColorClass, initials } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window, … clean, minimal animations … professional"): the whole huddle in
// a window of its own (main's huddle-window.ts). Start: pick the agent, then
// call. The call: phase 2's voice call. Then the
// extractor reads it and the review approves the tasks; posting opens the
// Huddle thread in the main window and closes this one. Closing the window
// mid-call hangs up instead, so a long standup is never lost to a stray click.

const EMPTY_SUMMARY: HuddleExtract['summary'] = { done: [], broken: [], asked: [] }

type Step = 'start' | 'call' | 'extracting' | 'review' | 'posting'

// Which voice a huddle uses (2026-12-02, exp/huddles-gpt-live): GPT-Live, offered
// where Rowboat's gateway serves it or config/openai-live.json has a key, is the
// default (the user, 2026-12-02: "gpt live is the default"); Classic stays one
// click away and a pick is remembered. A new key, so picks made while GPT-Live
// was an experiment don't hold the old default in place.
type Voice = 'classic' | 'live'
const VOICE_KEY = 'huddle:voiceEngine'
const savedVoice = (): Voice => { try { return localStorage.getItem(VOICE_KEY) === 'classic' ? 'classic' : 'live' } catch { return 'live' } }

// GPT-Live's voice, picked before the call and kept per agent (2026-12-02, the user: "the voice picker
// should be available before starting the call … it should have a default voice … once a voice is
// picked, it cannot be changed in the middle of the call"). Only a pick that isn't the default is kept,
// so the default follows openai-live.json.
const PICKS_KEY = 'huddle:liveVoicePicks'
type VoiceList = { voices: Array<{ id: string; label: string; note: string }>; defaults: Record<string, string> }
const savedPicks = (): Record<string, string> => {
    try {
        const raw = JSON.parse(localStorage.getItem(PICKS_KEY) ?? '{}') as unknown
        return raw && typeof raw === 'object' ? Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {}
    } catch {
        return {}
    }
}

export function HuddleWindow() {
    const [payload, setPayload] = useState<HuddleWindowPayload | null | undefined>(undefined)
    useEffect(() => {
        document.title = 'Huddle'
        window.ipc.invoke('huddle:getPayload', null).then((r) => setPayload(r.payload)).catch(() => setPayload(null))
    }, [])

    return (
        <div className="huddle-window flex h-screen flex-col overflow-hidden bg-background text-foreground antialiased">
            {payload === null && (
                <div className="flex flex-1 flex-col">
                    <HuddleTitleBar />
                    <p className="m-auto text-[13px] text-muted-foreground">This huddle has ended. Start a new one from a space.</p>
                </div>
            )}
            {payload && <Huddle payload={payload} />}
            <Toaster position="bottom-center" />
        </div>
    )
}

function Huddle({ payload }: { payload: HuddleWindowPayload }) {
    const { orgId, spaceId, spaceName, agents } = payload
    const [agentId, setAgentId] = useState(agents[0]!.id)
    const agent = agents.find((a) => a.id === agentId) ?? agents[0]!
    const [step, setStep] = useState<Step>('start')
    // Kept for a read that has to be tried again, with the list agreed in the call and what was taken off it.
    const transcriptRef = useRef('')
    const [summary, setSummary] = useState<HuddleExtract['summary'] | null>(null)
    // The review opens on the call's list while the standup is still being read (2026-11-30).
    const [reading, setReading] = useState<'reading' | 'failed' | null>(null)
    const liveTasksRef = useRef<HuddleLiveTask[]>([])
    const droppedRef = useRef<string[]>([])
    const [drafts, setDrafts] = useState<HuddleDraft[]>([])
    const voice = useVoiceInputAvailable()
    const [liveReady, setLiveReady] = useState(false)
    const [chosen, setChosen] = useState<Voice>(savedVoice)
    useEffect(() => { void window.ipc.invoke('huddle:liveAvailable', null).then((r) => setLiveReady(r.available)).catch(() => {}) }, [])
    const engine: Voice = liveReady ? chosen : 'classic'
    const choose = (next: Voice) => {
        setChosen(next)
        try { localStorage.setItem(VOICE_KEY, next) } catch { /* private mode: not remembered */ }
    }
    const canStart = engine === 'live' || voice
    const [voiceList, setVoiceList] = useState<VoiceList | null>(null)
    useEffect(() => {
        if (!liveReady) return
        void window.ipc.invoke('huddle:liveVoices', { agents: agents.map(({ id, name }) => ({ id, name })) }).then(setVoiceList).catch(() => {})
    }, [liveReady, agents])
    const [picks, setPicks] = useState<Record<string, string>>(savedPicks)
    const defaultVoice = voiceList?.defaults[agentId]
    const picked = picks[agentId]
    const liveVoice = picked && voiceList?.voices.some((v) => v.id === picked) ? picked : defaultVoice
    const pickVoice = (id: string) => {
        const next = { ...picks }
        if (id === defaultVoice) delete next[agentId]
        else next[agentId] = id
        setPicks(next)
        try { localStorage.setItem(PICKS_KEY, JSON.stringify(next)) } catch { /* private mode: not remembered */ }
    }
    const wide = useHuddleWide()
    const callAtRef = useRef(0)
    const [minutes, setMinutes] = useState(0)
    const endCallRef = useRef<(() => void) | null>(null)

    const layout = step === 'call' ? 'call' : step === 'review' || step === 'posting' ? 'review' : 'lobby'
    useEffect(() => { void window.ipc.invoke('huddle:setLayout', { layout }).catch(() => {}) }, [layout])

    // Closing the window mid-call hangs up rather than throwing the call away.
    useEffect(() => {
        if (step !== 'call') return
        const onBeforeUnload = (e: BeforeUnloadEvent) => {
            if (!endCallRef.current) return
            e.preventDefault()
            e.returnValue = false
            endCallRef.current()
        }
        window.addEventListener('beforeunload', onBeforeUnload)
        return () => window.removeEventListener('beforeunload', onBeforeUnload)
    }, [step])

    const read = (text: string) => window.ipc.invoke('spaces:extractHuddle', { agentName: agent.name, transcript: text, ...(liveTasksRef.current.length > 0 ? { tasks: liveTasksRef.current } : {}) })
        // Taken off the list in the call: not suggested again.
        .then((out) => ({ ...out, tasks: out.tasks.filter((t) => !droppedRef.current.some((title) => sameTask(title, t.title))) }))

    /**
     * Reads the standup. With a list from the call the review is open already,
     * and what this adds is a suggestion (2026-11-30); with none, what is
     * picked out is the list. One that fails leaves the review to try again from.
     */
    const pickOut = async () => {
        const agreed = liveTasksRef.current.length > 0
        setReading('reading')
        try {
            const out = await read(transcriptRef.current)
            setSummary(out.summary)
            setDrafts((drafts) => {
                const from = drafts.reduce((max, d) => Math.max(max, d.key), -1) + 1
                const found = out.tasks.filter((t) => !drafts.some((d) => sameTask(d.title, t.title)))
                return [...drafts, ...found.map((t, i) => ({ ...t, key: from + i, approved: !agreed || t.asked, ...(agreed ? { suggested: true } : {}) }))]
            })
            setReading(null)
        } catch (err) {
            // The gateway refuses with a bare 403 when credits run out (2026-11-25); say so.
            toast(err instanceof Error ? humanizeModelError(err.message) : 'Couldn’t read the standup', 'error')
            setReading('failed')
        }
        setStep('review')
    }

    const hungUp = (lines: HuddleLine[], tasks: HuddleLiveTask[], dropped: string[]) => {
        endCallRef.current = null
        setMinutes(Math.max(1, Math.round((Date.now() - callAtRef.current) / 60_000)))
        liveTasksRef.current = tasks
        droppedRef.current = dropped
        const spoke = lines.some((l) => l.who === 'you')
        if (!spoke && tasks.length === 0) {
            setStep('start')
            return
        }
        transcriptRef.current = transcriptText(agent.name, lines)
        setSummary(EMPTY_SUMMARY)
        setDrafts(tasks.map(({ kind, title, detail, quote, asked }, key) => ({ kind, title, detail, quote, asked, key, approved: true })))
        setStep(tasks.length > 0 ? 'review' : 'extracting')
        if (spoke) void pickOut()
    }

    const post = async (withTasks: boolean) => {
        if (!summary) return
        setStep('posting')
        try {
            const tasks = withTasks
                ? drafts.filter((d) => d.approved && d.title.trim()).map((d) => ({ kind: d.kind, title: d.title.trim(), detail: d.detail.trim(), quote: d.quote, asked: d.asked }))
                : []
            const rootMessageId = await postHuddle({ orgId, spaceId, agent: { id: agent.id, name: agent.name }, summary, tasks })
            await window.ipc.invoke('huddle:posted', { orgId, spaceId, rootMessageId })
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Couldn’t post the huddle', 'error')
            setStep('review')
        }
    }

    return (
        <div className="huddle-agent contents" style={huddleAccent(agent.id)}>
        <AnimatePresence mode="wait" initial={false}>
            {step === 'start' && (
                <HuddleStep id="start">
                    <HuddleTitleBar />
                    {/* Too short a window scrolls this, rather than letting it run into the controls under it (2026-12-02). */}
                    <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-8">
                        <div className="my-auto flex flex-col items-center py-4 text-center">
                            <HuddleOrb id={agent.id} name={agent.name} className={wide ? 'w-[min(440px,42vh)]' : 'w-[min(304px,38vh)]'} />
                            <h1 className={cn('font-semibold', wide ? 'mt-1 text-[44px] leading-[50px] tracking-[-0.035em]' : '-mt-3 text-[26px] leading-8 tracking-[-0.025em]')}>Huddle with {agent.name}</h1>
                            <p className={cn('text-muted-foreground', wide ? 'mt-3 text-[17px] leading-[25px]' : 'mt-2 max-w-[260px] text-sm leading-5')}>
                                Talk through your day. Nothing starts until you approve it.
                            </p>
                            {agents.length > 1 && (
                                <div className={cn('flex flex-wrap justify-center gap-2', wide ? 'mt-9' : 'mt-6')} role="radiogroup" aria-label="Your agent">
                                    {agents.map((a) => (
                                        <button
                                            key={a.id}
                                            type="button"
                                            role="radio"
                                            aria-checked={a.id === agent.id}
                                            onClick={() => setAgentId(a.id)}
                                            className={cn(
                                                'flex h-11 items-center gap-2 rounded-full pl-2 pr-4 text-sm transition-colors',
                                                a.id === agent.id ? 'bg-[var(--huddle-pill)] font-medium' : 'text-muted-foreground hover:text-foreground',
                                            )}
                                        >
                                            <span className={cn('grid size-7 place-items-center rounded-full text-[11px] font-semibold', avatarColorClass(a.id))} aria-hidden="true">{initials(a.name)}</span>
                                            {a.name}
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                    <div className={cn('flex shrink-0 flex-col items-center gap-3 px-7 pt-2', wide ? 'pb-[8vh]' : 'pb-7')}>
                        {liveReady && (
                            // Compact (2026-12-02, the user: "decrease the size of the voice section"): short labels on
                            // the switch, and only the voice's name on the picker; its accent is in the list.
                            <div className="flex flex-wrap items-center justify-center gap-1.5 text-xs">
                                <div className="flex h-8 items-center rounded-full bg-[var(--huddle-pill)] p-0.5" role="radiogroup" aria-label="Voice engine">
                                    {(['live', 'classic'] as const).map((v) => (
                                        <button
                                            key={v}
                                            type="button"
                                            role="radio"
                                            aria-checked={engine === v}
                                            aria-label={v === 'classic' ? 'Classic voice' : 'GPT-Live'}
                                            title={v === 'classic' ? 'Classic voice' : 'GPT-Live'}
                                            onClick={() => choose(v)}
                                            className={cn('h-7 whitespace-nowrap rounded-full px-3 transition-colors', engine === v ? 'bg-background font-medium shadow-sm' : 'text-muted-foreground hover:text-foreground')}
                                        >
                                            {v === 'classic' ? 'Classic' : 'GPT-Live'}
                                        </button>
                                    ))}
                                </div>
                                {engine === 'live' && voiceList && voiceList.voices.length > 0 && liveVoice && (
                                    <label className="relative flex h-8 items-center gap-1.5 rounded-full bg-[var(--huddle-pill)] pl-3 pr-2.5 transition-colors focus-within:ring-2 focus-within:ring-ring hover:text-foreground">
                                        <AudioLines className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                        <span className="font-medium">{voiceList.voices.find((v) => v.id === liveVoice)?.label ?? liveVoice}</span>
                                        <ChevronDown className="size-3 text-muted-foreground" aria-hidden="true" />
                                        {/* The system's menu, over the pill: the list says how each sounds. */}
                                        <select
                                            aria-label={`${agent.name}’s voice`}
                                            value={liveVoice}
                                            onChange={(e) => pickVoice(e.target.value)}
                                            className="absolute inset-0 cursor-pointer appearance-none rounded-full opacity-0"
                                        >
                                            {voiceList.voices.map((v) => (
                                                <option key={v.id} value={v.id}>{v.label} · {v.note}{v.id === defaultVoice ? ' · default' : ''}</option>
                                            ))}
                                        </select>
                                    </label>
                                )}
                            </div>
                        )}
                        <Button className={cn('rounded-full font-semibold tracking-[-0.01em] transition-transform active:scale-[0.98]', wide ? 'h-14 w-[300px] text-[17px]' : 'h-[52px] w-full max-w-[344px] text-base')} onClick={() => { callAtRef.current = Date.now(); setStep('call') }} disabled={!canStart}>
                            Start huddle
                        </Button>
                        {!canStart && <p className="text-xs text-muted-foreground">Voice needs a Rowboat sign-in or a Deepgram key.</p>}
                    </div>
                </HuddleStep>
            )}

            {step === 'call' && (
                <HuddleStep id="call">
                    {engine === 'live'
                        ? <HuddleLiveCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} {...(liveVoice ? { voice: liveVoice } : {})} onHangUp={hungUp} endRef={endCallRef} />
                        : <HuddleCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} onHangUp={hungUp} endRef={endCallRef} />}
                </HuddleStep>
            )}

            {step === 'extracting' && (
                <HuddleStep id="extracting">
                    <HuddleTitleBar />
                    <div className="flex flex-1 flex-col items-center justify-center px-8 pb-12 text-center" role="status">
                        <HuddleOrb id={agent.id} name={agent.name} mode="thinking" className={wide ? 'w-[min(440px,48vh)]' : 'w-[min(304px,42vh)]'} />
                        <Shimmer className="text-lg font-semibold tracking-[-0.02em]" duration={1.6}>Picking out tasks…</Shimmer>
                    </div>
                </HuddleStep>
            )}

            {(step === 'review' || step === 'posting') && summary && (
                <HuddleStep id="review">
                    <HuddleReview
                        agentName={agent.name}
                        spaceName={spaceName}
                        minutes={minutes}
                        summary={summary}
                        drafts={drafts}
                        reading={reading}
                        onRetry={() => void pickOut()}
                        posting={step === 'posting'}
                        onChange={setDrafts}
                        onPost={(withTasks) => void post(withTasks)}
                        onDiscard={() => window.close()}
                    />
                </HuddleStep>
            )}
        </AnimatePresence>
        </div>
    )
}
