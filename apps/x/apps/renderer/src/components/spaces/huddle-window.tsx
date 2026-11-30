import { useEffect, useRef, useState } from 'react'
// The app's theme tokens and base styles: this window loads only index.css otherwise.
import '@/App.css'
import { AnimatePresence } from 'motion/react'
import { ArrowLeft, Phone } from 'lucide-react'
import { sameTask, transcriptText, type HuddleExtract, type HuddleLine, type HuddleLiveTask, type HuddleWindowPayload } from '@x/shared/dist/huddle.js'
import { Button } from '@/components/ui/button'
import { Toaster } from '@/components/ui/sonner'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleCall } from '@/components/spaces/huddle-call'
import { HuddleFace, HuddleStep, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { HuddleReview, type HuddleDraft } from '@/components/spaces/huddle-review'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { postHuddle } from '@/lib/huddle-post'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/lib/toast'
import { cn } from '@/lib/utils'

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window, … clean, minimal animations … professional"): the whole huddle in
// a window of its own (main's huddle-window.ts). Start: pick the agent, then
// call or paste a standup. The call: phase 2's voice call. Then the
// extractor reads it and the review approves the tasks; posting opens the
// Huddle thread in the main window and closes this one. Closing the window
// mid-call hangs up instead, so a long standup is never lost to a stray click.

const EMPTY_SUMMARY: HuddleExtract['summary'] = { done: [], broken: [], asked: [] }

type Step = 'start' | 'paste' | 'call' | 'extracting' | 'review' | 'posting'

export function HuddleWindow() {
    const [payload, setPayload] = useState<HuddleWindowPayload | null | undefined>(undefined)
    useEffect(() => {
        document.title = 'Huddle'
        window.ipc.invoke('huddle:getPayload', null).then((r) => setPayload(r.payload)).catch(() => setPayload(null))
    }, [])

    return (
        <div className="flex h-screen flex-col overflow-hidden bg-background text-foreground antialiased">
            {payload === null && (
                <div className="flex flex-1 flex-col">
                    <HuddleTitleBar title="Huddle" />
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
    const [transcript, setTranscript] = useState('')
    const [summary, setSummary] = useState<HuddleExtract['summary'] | null>(null)
    // With a list from the call, the review opens on it while the standup is still being read (2026-11-30).
    const [reading, setReading] = useState<'reading' | 'failed' | null>(null)
    // The list agreed in the call, kept for a read that has to be tried again.
    const liveTasksRef = useRef<HuddleLiveTask[]>([])
    const droppedRef = useRef<string[]>([])
    const [drafts, setDrafts] = useState<HuddleDraft[]>([])
    const voice = useVoiceInputAvailable()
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

    /** With no list from the call, what is picked out is the list, as it always was. */
    const extract = async (text: string, back: Step) => {
        if (!text.trim()) return
        setStep('extracting')
        try {
            const out = await read(text)
            setSummary(out.summary)
            setDrafts(out.tasks.map((t, key) => ({ ...t, key, approved: true })))
            setReading(null)
            setStep('review')
        } catch (err) {
            // The gateway refuses with a bare 403 when credits run out (2026-11-25); say so.
            toast(err instanceof Error ? humanizeModelError(err.message) : 'Couldn’t read the standup. Try again.', 'error')
            setStep(back)
        }
    }

    /** The call's own list is on the review already; what reading it adds is a suggestion (2026-11-30). */
    const addSuggestions = async (text: string) => {
        setReading('reading')
        try {
            const out = await read(text)
            setSummary(out.summary)
            setDrafts((drafts) => {
                const from = drafts.reduce((max, d) => Math.max(max, d.key), -1) + 1
                const extras = out.tasks.filter((t) => !drafts.some((d) => sameTask(d.title, t.title)))
                return [...drafts, ...extras.map((t, i) => ({ ...t, key: from + i, approved: t.asked, suggested: true }))]
            })
            setReading(null)
        } catch (err) {
            toast(err instanceof Error ? humanizeModelError(err.message) : 'Couldn’t read the standup', 'error')
            setReading('failed')
        }
    }

    const hungUp = (lines: HuddleLine[], tasks: HuddleLiveTask[], dropped: string[]) => {
        endCallRef.current = null
        liveTasksRef.current = tasks
        droppedRef.current = dropped
        const spoke = lines.some((l) => l.who === 'you')
        if (!spoke && tasks.length === 0) {
            setStep('start')
            return
        }
        const text = transcriptText(agent.name, lines)
        // Kept, so a failed read can be retried.
        setTranscript(text)
        if (tasks.length === 0) {
            void extract(text, 'paste')
            return
        }
        setSummary(EMPTY_SUMMARY)
        setDrafts(tasks.map(({ kind, title, detail, quote, asked }, key) => ({ kind, title, detail, quote, asked, key, approved: true })))
        setStep('review')
        if (spoke) void addSuggestions(text)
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
        <AnimatePresence mode="wait" initial={false}>
            {step === 'start' && (
                <HuddleStep id="start">
                    <HuddleTitleBar title="Huddle" detail={spaceName} />
                    <div className="flex flex-1 flex-col items-center justify-center px-8 text-center">
                        <HuddleFace id={agent.id} name={agent.name} />
                        <h1 className="mt-3 text-lg font-semibold tracking-tight">Huddle with {agent.name}</h1>
                        <p className="mt-1.5 max-w-[290px] text-[13px] leading-relaxed text-muted-foreground">
                            Talk through your standup. When you hang up, {agent.name} picks out the tasks for you to approve.
                        </p>
                        {agents.length > 1 && (
                            <div className="mt-6 flex flex-wrap justify-center gap-1.5" role="radiogroup" aria-label="Your agent">
                                {agents.map((a) => (
                                    <button
                                        key={a.id}
                                        type="button"
                                        role="radio"
                                        aria-checked={a.id === agent.id}
                                        onClick={() => setAgentId(a.id)}
                                        className={cn(
                                            'rounded-full border px-3 py-1 text-xs font-medium transition-colors',
                                            a.id === agent.id ? 'border-foreground bg-foreground text-background' : 'text-muted-foreground hover:border-foreground/40 hover:text-foreground',
                                        )}
                                    >
                                        {a.name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                    <div className="flex shrink-0 flex-col items-center gap-3 px-8 pb-8">
                        <Button className="h-10 w-full rounded-full" onClick={() => setStep('call')} disabled={!voice}>
                            <Phone className="size-4" /> Start huddle
                        </Button>
                        {!voice && <p className="text-xs text-muted-foreground">Voice needs a Rowboat sign-in or a Deepgram key.</p>}
                        <button type="button" onClick={() => { liveTasksRef.current = []; droppedRef.current = []; setStep('paste') }} className="text-xs text-muted-foreground underline-offset-4 transition-colors hover:text-foreground hover:underline">
                            Paste a transcript instead
                        </button>
                    </div>
                </HuddleStep>
            )}

            {step === 'paste' && (
                <HuddleStep id="paste">
                    <HuddleTitleBar title="Paste a standup" detail={spaceName} />
                    <div className="flex min-h-0 flex-1 flex-col gap-3 px-6 pb-6 pt-2">
                        <textarea
                            autoFocus
                            value={transcript}
                            onChange={(e) => setTranscript(e.target.value)}
                            aria-label="Standup transcript"
                            placeholder="What got done, what’s broken, what you want next…"
                            className="min-h-0 flex-1 resize-none rounded-xl border bg-transparent p-4 text-[13px] leading-relaxed outline-none transition-colors placeholder:text-muted-foreground focus-visible:border-foreground/40"
                        />
                        <div className="flex items-center gap-2">
                            <Button variant="ghost" onClick={() => setStep('start')} className="text-muted-foreground"><ArrowLeft className="size-4" /> Back</Button>
                            <Button className="ml-auto" onClick={() => void extract(transcript, 'paste')} disabled={!transcript.trim()}>Pick out tasks</Button>
                        </div>
                    </div>
                </HuddleStep>
            )}

            {step === 'call' && (
                <HuddleStep id="call">
                    <HuddleCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} spaceName={spaceName} briefing={agent.briefing} keyterms={payload.keyterms} onHangUp={hungUp} endRef={endCallRef} />
                </HuddleStep>
            )}

            {step === 'extracting' && (
                <HuddleStep id="extracting">
                    <HuddleTitleBar title="Huddle" detail={spaceName} />
                    <div className="flex flex-1 flex-col items-center justify-center gap-2 px-8 text-center" role="status">
                        <HuddleFace id={agent.id} name={agent.name} state="thinking" size="md" />
                        <Shimmer className="text-sm font-medium" duration={1.6}>Picking out tasks…</Shimmer>
                        <p className="text-xs text-muted-foreground">{agent.name} is reading the standup</p>
                    </div>
                </HuddleStep>
            )}

            {(step === 'review' || step === 'posting') && summary && (
                <HuddleStep id="review">
                    <HuddleReview
                        agentName={agent.name}
                        spaceName={spaceName}
                        summary={summary}
                        drafts={drafts}
                        reading={reading}
                        onRetry={() => void addSuggestions(transcript)}
                        posting={step === 'posting'}
                        onChange={setDrafts}
                        onPost={(withTasks) => void post(withTasks)}
                        onDiscard={() => window.close()}
                    />
                </HuddleStep>
            )}
        </AnimatePresence>
    )
}
