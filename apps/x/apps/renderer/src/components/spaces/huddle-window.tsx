import { useEffect, useMemo, useRef, useState } from 'react'
// Tailwind, the theme and the base styles, for the huddle's own window.
import '@/App.css'
import '@/styles/huddle.css'
import { AnimatePresence } from 'motion/react'
import { AudioLines, ChevronDown } from 'lucide-react'
import { sameTask, transcriptText, type HuddleExtract, type HuddleLine, type HuddleLiveTask, type HuddleWindowPayload } from '@x/shared/dist/huddle.js'
import { Button, RowButton } from '@/components/kit/button'
import { Segmented } from '@/components/kit/segmented'
import { Toaster } from '@/components/kit/toast'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleCall } from '@/components/spaces/huddle-call'
import { HuddleLiveCall } from '@/components/spaces/huddle-live-call'
import { HuddleOrb, OrbFace } from '@/components/spaces/huddle-orb'
import { HuddleStep, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { HuddleReview, type HuddleDraft } from '@/components/spaces/huddle-review'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { postHuddle } from '@/lib/huddle-post'
import { huddleAccent } from '@/lib/huddle-orb'
import { humanizeModelError } from '@/lib/billing-error'
import { toast } from '@/components/kit/toast'
import { cn } from '@/lib/utils'
import { dropPrestarted, liveKey, prestartLive } from '@/lib/huddle-live-connection'
import { MAX_ROOM, taskAgent } from '@x/spaces-client/dist/huddle-room.js'
import { liveInstructions } from '@x/spaces-client/dist/huddle-live.js'
import { buildGroupBriefing, huddleGroupName, huddleGroupTeam } from '@x/spaces-client/dist/huddle-briefing.js'

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window, … clean, minimal animations … professional"): the whole huddle in
// a window of its own (main's huddle-window.ts). Start: pick the agent, then
// call. The call: phase 2's voice call. Then the
// extractor reads it and the review approves the tasks; posting opens the
// Huddle thread in the main window and closes this one. Closing the window
// mid-call hangs up instead, so a long standup is never lost to a stray click.

const EMPTY_SUMMARY: HuddleExtract['summary'] = { done: [], broken: [], asked: [] }

type Step = 'start' | 'call' | 'extracting' | 'review' | 'posting'

// Which voice a huddle uses (2026-12-02, exp/huddles-gpt-live): GPT-Live wherever
// it is offered (Rowboat's gateway serves it, or config/openai-live.json has a
// key), else the classic speech loop. Nothing on screen names either or offers a
// choice (the user, 2026-12-02: "we're not gonna tell anything to the user about
// this. It's just huddle for now").
type Voice = 'classic' | 'live'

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
                    <p className="m-auto text-sm text-muted-foreground">This huddle has ended. Start a new one from a space.</p>
                </div>
            )}
            {payload && <Huddle payload={payload} />}
            <Toaster position="bottom-center" />
        </div>
    )
}

// The manager (exp/huddle-manager, 2026-12-10): offered first, before your agents, when the space
// has cloud agents to manage. Picking an agent is the huddle as before.
const MANAGER_ID = 'huddle-manager'
// A group huddle (2026-12-17, Arjun: "huddle with multiple agents at once, in a single huddle"): the
// agents picked on the start screen, all on one call, each with its own voice and tile (2026-12-20). The
// id is the call's, for its colours; each agent keeps its own.
const GROUP_ID = 'huddle-group'

function Huddle({ payload }: { payload: HuddleWindowPayload }) {
    const { orgId, spaceId, spaceName, manager } = payload
    const agents = useMemo(() => (manager ? [{ id: MANAGER_ID, name: manager.name, briefing: manager.briefing }, ...payload.agents] : payload.agents), [manager, payload.agents])
    const [agentId, setAgentId] = useState((payload.agents.find((a) => !a.owner) ?? payload.agents[0]!).id)
    const chosen = agents.find((a) => a.id === agentId) ?? agents[0]!
    // Group or one agent; in a group, the agents picked, in the order picked.
    const [grouped, setGrouped] = useState(false)
    const [members, setMembers] = useState<string[]>([])
    const groupAgents = useMemo(() => members.map((id) => payload.agents.find((a) => a.id === id)).filter((a): a is HuddleWindowPayload['agents'][number] => !!a), [members, payload.agents])
    const groupCall = useMemo(() => (grouped && groupAgents.length >= 2
        ? { agent: { id: GROUP_ID, name: huddleGroupName(groupAgents), briefing: buildGroupBriefing(groupAgents) }, team: huddleGroupTeam(groupAgents) }
        : null), [grouped, groupAgents])
    const toggleMember = (id: string) => setMembers((now) => (now.includes(id) ? now.filter((m) => m !== id) : now.length < MAX_ROOM ? [...now, id] : now))
    // The call's agent: the one picked, or the group as one.
    const agent = groupCall?.agent ?? chosen
    // Yours (and the manager) and the channel agents others own, as two tabs (2026-12-10, Gagan:
    // "maybe tab, like one is mine, and then a shared ... before you start the call").
    const mine = agents.filter((a) => !('owner' in a && a.owner))
    const shared = agents.filter((a) => 'owner' in a && a.owner)
    const [groupTab, setGroupTab] = useState<'mine' | 'shared'>('mine')
    const tab: 'mine' | 'shared' = grouped ? groupTab : shared.some((a) => a.id === chosen.id) ? 'shared' : 'mine'
    // The manager has its own team: it isn't one of a group's agents.
    const shown = (tab === 'shared' ? shared : mine).filter((a) => !grouped || a.id !== MANAGER_ID)
    const pickTab = (next: 'mine' | 'shared') => {
        if (grouped) return setGroupTab(next)
        const first = (next === 'shared' ? shared : mine)[0]
        if (first && next !== tab) setAgentId(first.id)
    }
    // Someone else's agent isn't woken at the start: each warm-up is a run on its owner's setup.
    const warm = !('owner' in agent && agent.owner)
    const team = groupCall ? groupCall.team : agent.id === MANAGER_ID ? manager?.team : undefined
    const [step, setStep] = useState<Step>('start')
    // Kept for a read that has to be tried again, with the list agreed in the call and what was taken off it.
    const transcriptRef = useRef('')
    const linesRef = useRef<HuddleLine[]>([])
    const [summary, setSummary] = useState<HuddleExtract['summary'] | null>(null)
    // The review opens on the call's list while the standup is still being read (2026-11-30).
    const [reading, setReading] = useState<'reading' | 'failed' | null>(null)
    const liveTasksRef = useRef<HuddleLiveTask[]>([])
    const droppedRef = useRef<string[]>([])
    const [drafts, setDrafts] = useState<HuddleDraft[]>([])
    const voice = useVoiceInputAvailable()
    // null until known, so a quick Start doesn't begin on the classic voice where GPT-Live is offered.
    const [liveOffered, setLiveOffered] = useState<boolean | null>(null)
    useEffect(() => { void window.ipc.invoke('huddle:liveAvailable', null).then((r) => setLiveOffered(r.available)).catch(() => setLiveOffered(false)) }, [])
    const liveReady = liveOffered === true
    // A group is always on our own speech loop, where each agent has its voice and they take turns (huddle-room.ts).
    const engine: Voice = liveReady && !grouped ? 'live' : 'classic'
    const canGroup = voice && payload.agents.length >= 2
    const canStart = liveOffered !== null && (engine === 'live' || voice) && (!grouped || !!groupCall)
    const [voiceList, setVoiceList] = useState<VoiceList | null>(null)
    useEffect(() => {
        if (!liveReady) return
        void window.ipc.invoke('huddle:liveVoices', { agents: agents.map(({ id, name }) => ({ id, name })) }).then(setVoiceList).catch(() => {})
    }, [liveReady, agents])
    const [picks, setPicks] = useState<Record<string, string>>(savedPicks)
    const defaultVoice = voiceList?.defaults[agent.id]
    const picked = picks[agent.id]
    const liveVoice = picked && voiceList?.voices.some((v) => v.id === picked) ? picked : defaultVoice
    const pickVoice = (id: string) => {
        const next = { ...picks }
        if (id === defaultVoice) delete next[agent.id]
        else next[agent.id] = id
        setPicks(next)
        try { localStorage.setItem(PICKS_KEY, JSON.stringify(next)) } catch { /* private mode: not remembered */ }
    }
    // The call is made while the start screen shows, so Start finds it up (2026-12-07, Gagan: "makes
    // sense, yeah build"): connecting is ~3.5 s of round trips that can't overlap a click. It has no mic
    // until Start and hangs up on its own after a minute (lib/huddle-live-connection.ts). A different
    // agent or voice makes another; the window closing hangs it up.
    const liveInstructionsFor = liveReady && voiceList ? liveInstructions(agent.name, agent.briefing, payload.keyterms, !!team) : null
    useEffect(() => {
        // A group takes no call made ahead: one made for a single agent is hung up.
        if (grouped) return dropPrestarted()
        if (step !== 'start' || !liveInstructionsFor || !liveVoice) return
        // A quick run through the agents or voices makes only the one that is settled on.
        const timer = setTimeout(() => prestartLive(liveKey(agent.id, liveVoice, liveInstructionsFor), {
            instructions: liveInstructionsFor, agent: { id: agent.id, name: agent.name }, voice: liveVoice,
        }), 300)
        return () => clearTimeout(timer)
    }, [step, liveInstructionsFor, liveVoice, agent.id, agent.name, grouped])
    useEffect(() => {
        window.addEventListener('pagehide', dropPrestarted)
        return () => {
            window.removeEventListener('pagehide', dropPrestarted)
            dropPrestarted()
        }
    }, [])
    const wide = useHuddleWide()
    const callAtRef = useRef(0)
    const [minutes, setMinutes] = useState(0)
    const endCallRef = useRef<(() => void) | null>(null)

    const layout = step === 'call' ? 'call' : step === 'review' || step === 'posting' ? 'review' : 'lobby'
    useEffect(() => { void window.ipc.invoke('huddle:setLayout', { layout }).catch(() => { /* Best effort: the window keeps its layout */ }) }, [layout])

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
                // With the manager, a suggestion goes to your first agent on the team until you change it.
                const doer = team ? (team.find((m) => m.mine) ?? team[0])?.id : undefined
                // In a group, to the agent they were talking to when they said it.
                const doerOf = (quote: string) => (groupCall && taskAgent(linesRef.current, quote)) || doer
                return [...drafts, ...found.map((t, i) => ({ ...t, ...(doer ? { agentId: doerOf(t.quote) } : {}), key: from + i, approved: !agreed || t.asked, ...(agreed ? { suggested: true } : {}) }))]
            })
            setReading(null)
        } catch (err) {
            // The gateway refuses with a bare 403 when credits run out (2026-11-25); say so.
            toast.error(err instanceof Error ? humanizeModelError(err.message) : 'Couldn’t read the standup')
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
        linesRef.current = lines
        setSummary(EMPTY_SUMMARY)
        setDrafts(tasks.map(({ kind, title, detail, quote, asked, agentId }, key) => ({ kind, title, detail, quote, asked, ...(agentId ? { agentId } : {}), key, approved: true })))
        setStep(tasks.length > 0 ? 'review' : 'extracting')
        if (spoke) void pickOut()
    }

    const post = async (withTasks: boolean) => {
        if (!summary) return
        setStep('posting')
        try {
            const tasks = withTasks
                ? drafts.filter((d) => d.approved && d.title.trim()).map((d) => ({ kind: d.kind, title: d.title.trim(), detail: d.detail.trim(), quote: d.quote, asked: d.asked, ...(d.agentId ? { agentId: d.agentId } : {}) }))
                : []
            const rootMessageId = await postHuddle({ orgId, spaceId, agent: { id: agent.id, name: agent.name }, summary, tasks, ...(team ? { team } : {}) })
            await window.ipc.invoke('huddle:posted', { orgId, spaceId, rootMessageId })
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Couldn’t post the huddle')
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
                            {groupCall ? (
                                <div className={cn('flex flex-wrap items-center justify-center', wide ? 'mb-6 gap-4' : 'mb-8 gap-2')} aria-hidden="true">
                                    {groupAgents.map((a) => <OrbFace key={a.id} id={a.id} name={a.name} className={wide ? 'size-32' : groupAgents.length > 3 ? 'size-16' : 'size-24'} />)}
                                </div>
                            ) : <HuddleOrb id={agent.id} name={agent.name} className={wide ? 'w-[min(440px,42vh)]' : 'w-[min(304px,38vh)]'} />}
                            {/* Exception (kit/page): a huddle's hero title, whose 30–60px size follows the window and is the design. */}
                            <h1 className={cn('font-semibold', wide ? 'mt-1 text-6xl leading-[50px] tracking-[-0.035em]' : '-mt-3 text-3xl leading-8 tracking-[-0.025em]')}>{grouped ? 'Group huddle' : `Huddle with ${agent.name}`}</h1>
                            <p className={cn('text-muted-foreground', wide ? 'mt-3 text-lg leading-[25px]' : 'mt-2 max-w-[260px] text-base leading-5')}>
                                {grouped ? `Pick two to ${MAX_ROOM}. Just talk and the right one answers, or ask them to talk it over.` : 'Talk through your day. Nothing starts until you approve it.'}
                            </p>
                            {canGroup && (
                                <Segmented className={wide ? 'mt-9' : 'mt-6'} label="Who’s on the call" value={grouped ? 'group' : 'one'} onChange={(next) => setGrouped(next === 'group')}
                                    options={[{ value: 'one', label: 'One agent' }, { value: 'group', label: 'Group' }]} />
                            )}
                            {mine.length > 0 && shared.length > 0 && (
                                <Segmented className={canGroup ? 'mt-4' : wide ? 'mt-9' : 'mt-6'} label="Whose agents" value={tab} onChange={pickTab}
                                    options={[{ value: 'mine', label: 'Mine' }, { value: 'shared', label: `Shared · ${shared.length}` }]} />
                            )}
                            {(shown.length > 1 || shared.length > 0) && (
                                <div className={cn('flex max-h-[30vh] flex-wrap justify-center gap-2 overflow-y-auto', mine.length > 0 && shared.length > 0 || canGroup ? 'mt-4' : wide ? 'mt-9' : 'mt-6')} role={grouped ? 'group' : 'radiogroup'} aria-label={grouped ? 'Agents on the call' : tab === 'shared' ? 'Shared agents' : 'Your agent'}>
                                    {shown.map((a) => {
                                        const on = grouped ? members.includes(a.id) : a.id === chosen.id
                                        return (
                                        <RowButton
                                            key={a.id}
                                            type="button"
                                            role={grouped ? 'checkbox' : 'radio'}
                                            aria-checked={on}
                                            onClick={() => (grouped ? toggleMember(a.id) : setAgentId(a.id))}
                                            selected={on}
                                            className={cn(
                                                'flex h-11 w-auto items-center gap-2 pl-2 pr-4 text-base',
                                                on ? 'font-medium' : 'text-muted-foreground',
                                            )}
                                        >
                                            <OrbFace id={a.id} name={a.name} className="size-7" />
                                            {a.name}
                                            {'owner' in a && a.owner && <span className="text-sm font-normal text-muted-foreground">· {a.owner}’s</span>}
                                        </RowButton>
                                        )
                                    })}
                                </div>
                            )}
                        </div>
                    </div>
                    <div className={cn('flex shrink-0 flex-col items-center gap-3 px-7 pt-2', wide ? 'pb-[8vh]' : 'pb-7')}>
                        {engine === 'live' && voiceList && voiceList.voices.length > 0 && liveVoice && (
                            // Compact (2026-12-02, the user: "decrease the size of the voice section"): only the
                            // voice's name on the picker; its accent is in the list.
                            <div className="flex flex-wrap items-center justify-center gap-1.5 text-sm">
                                <label className="relative flex h-8 items-center gap-1.5 rounded-full bg-[var(--huddle-pill)] pl-3 pr-2.5 transition-colors focus-within:ring-2 focus-within:ring-ring hover:text-foreground">
                                    <AudioLines className="size-3.5 text-muted-foreground" aria-hidden="true" />
                                    <span className="font-medium">{voiceList.voices.find((v) => v.id === liveVoice)?.label ?? liveVoice}</span>
                                    <ChevronDown className="size-3 text-muted-foreground" aria-hidden="true" />
                                    {/* Exception (kit/field): the system's menu, invisible over the pill that draws it; the list says how each sounds. */}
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
                            </div>
                        )}
                        <Button size="xl" pill className={wide ? 'w-[300px]' : 'w-full max-w-[344px]'} onClick={() => {
                            callAtRef.current = Date.now()
                            setStep('call')
                        }} disabled={!canStart}>
                            Start huddle
                        </Button>
                        {!canStart && liveOffered !== null && <p className="text-sm text-muted-foreground">Voice needs a Rowboat sign-in or a Deepgram key.</p>}
                    </div>
                </HuddleStep>
            )}

            {step === 'call' && (
                <HuddleStep id="call">
                    {engine === 'live'
                        ? <HuddleLiveCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} {...(team ? { team } : {})} warm={warm} {...(liveVoice ? { voice: liveVoice } : {})} onHangUp={hungUp} endRef={endCallRef} />
                        : <HuddleCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} {...(team ? { team } : {})} {...(groupCall ? { group: true, self: { id: payload.selfMemberId, name: payload.self?.name ?? 'You', avatarUrl: payload.self?.avatarUrl } } : {})} warm={warm} onHangUp={hungUp} endRef={endCallRef} />}
                </HuddleStep>
            )}

            {step === 'extracting' && (
                <HuddleStep id="extracting">
                    <HuddleTitleBar />
                    <div className="flex flex-1 flex-col items-center justify-center px-8 pb-12 text-center" role="status">
                        <HuddleOrb id={agent.id} name={agent.name} mode="thinking" className={wide ? 'w-[min(440px,48vh)]' : 'w-[min(304px,42vh)]'} />
                        <Shimmer className="text-xl font-semibold tracking-[-0.02em]" duration={1.6}>Picking out tasks…</Shimmer>
                    </div>
                </HuddleStep>
            )}

            {(step === 'review' || step === 'posting') && summary && (
                <HuddleStep id="review">
                    <HuddleReview
                        agentName={agent.name}
                        {...(team ? { team } : {})}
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
