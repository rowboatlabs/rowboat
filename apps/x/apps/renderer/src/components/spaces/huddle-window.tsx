import { useEffect, useMemo, useRef, useState } from 'react'
// Tailwind, the theme and the base styles, for the huddle's own window.
import '@/App.css'
import '@/styles/huddle.css'
import { AnimatePresence } from 'motion/react'
import { AudioLines, ChevronDown } from 'lucide-react'
import { transcriptText, type HuddleLine, type HuddleSummary, type HuddleWindowPayload } from '@x/shared/dist/huddle.js'
import { Button, RowButton } from '@/components/kit/button'
import { Segmented } from '@/components/kit/segmented'
import { Toaster, toast } from '@/components/kit/toast'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { HuddleCall } from '@/components/spaces/huddle-call'
import { HuddleLiveCall } from '@/components/spaces/huddle-live-call'
import { HuddleLiveGroup } from '@/components/spaces/huddle-live-group'
import { HuddleOrb, OrbFace } from '@/components/spaces/huddle-orb'
import { HuddleStep, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import type { HuddleStartedItem } from '@/components/spaces/huddle-stage'
import { HuddleWrapUp } from '@/components/spaces/huddle-wrap-up'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useVoiceInputAvailable } from '@/hooks/use-voice-available'
import { huddleThread, type HuddleThread } from '@/lib/huddle-thread'
import { huddleAccent } from '@/lib/huddle-orb'
import { cn } from '@/lib/utils'
import { dropPrestarted, liveKey, prestartLive } from '@/lib/huddle-live-connection'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { Checkbox } from '@/components/kit/input'
import { useConfirm } from '@/components/kit/use-confirm'
import { MAX_ROOM } from '@x/spaces-client/dist/huddle-room.js'
import { liveInstructions } from '@x/spaces-client/dist/huddle-live.js'
import { buildGroupBriefing, huddleGroupName, huddleGroupTeam } from '@x/spaces-client/dist/huddle-briefing.js'
import { emptyRecap } from '@x/spaces-client/dist/huddle-talker.js'

// The huddle window (2026-11-25, the user: "i want huddle to be a separate
// window, … clean, minimal animations … professional"): the whole huddle in
// a window of its own (main's huddle-window.ts). Start: pick the agent, then
// call. The call: phase 2's voice call. Hanging up ends it: the extractor
// writes the recap, it is posted in the Space, and the wrap-up shows it with
// what the call handed off, until Done closes the window (2026-12-21, Gagan).
// Until 2026-12-19 a review came first, where the call's tasks were approved
// (Arjun: "It should just be a huddle"); what is asked for is now done during
// the call, so the wrap-up only shows it. Closing the window mid-call hangs up instead, so a call is never lost
// to a stray click.

type Step = 'start' | 'call' | 'ending' | 'wrapup'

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

// A group on GPT-Live (2026-12-23, feat/group-huddles-gpt-live): a prototype, so only on the desktop. On in the dev app; in a build, for whoever sets localStorage 'huddle:groupLive' to '1' ('0' turns it off in dev).
const GROUP_LIVE_KEY = 'huddle:groupLive'
const groupLiveOn = (): boolean => {
    try {
        const set = localStorage.getItem(GROUP_LIVE_KEY)
        return LOCAL_RUNTIME && (set === null ? import.meta.env.MODE === 'development' : set === '1')
    } catch { return false }
}

// "Don't show this again" on the note that more agents cost more (2026-12-23, Gagan).
const COST_NOTE_KEY = 'huddle:groupCostNote'
const costNoteOff = (): boolean => {
    try { return localStorage.getItem(COST_NOTE_KEY) === 'off' } catch { return false }
}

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
        ? { agent: { id: GROUP_ID, name: huddleGroupName(groupAgents), briefing: buildGroupBriefing(spaceName, groupAgents) }, team: huddleGroupTeam(groupAgents) }
        : null), [grouped, groupAgents, spaceName])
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
    const voice = useVoiceInputAvailable()
    // null until known, so a quick Start doesn't begin on the classic voice where GPT-Live is offered.
    const [liveOffered, setLiveOffered] = useState<boolean | null>(null)
    useEffect(() => { void window.ipc.invoke('huddle:liveAvailable', null).then((r) => setLiveOffered(r.available)).catch(() => setLiveOffered(false)) }, [])
    const liveReady = liveOffered === true
    // A group is always on our own speech loop, where each agent has its voice and they take turns (huddle-room.ts).
    const engine: Voice = liveReady && !grouped ? 'live' : 'classic'
    // The prototype, until it fails to start once: the group then goes to the speech loop.
    const [groupLiveFailed, setGroupLiveFailed] = useState(false)
    const groupLive = liveReady && !groupLiveFailed && !!groupCall && groupLiveOn()
    // Which voice a group gets and why, while this is a prototype: the two sound alike from the outside.
    useEffect(() => {
        if (step === 'call' && grouped) console.info(`[huddle] group of ${groupAgents.length} on ${groupLive ? 'GPT-Live' : 'the speech loop'} (turned on: ${groupLiveOn()}, offered: ${liveReady}, failed to start: ${groupLiveFailed})`)
    }, [step, grouped, groupAgents.length, groupLive, liveReady, groupLiveFailed])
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
    const [wrapUp, setWrapUp] = useState<{ summary: HuddleSummary | null; items: HuddleStartedItem[]; minutes: number } | null>(null)
    const callStartRef = useRef(0)
    useEffect(() => { if (step === 'call') callStartRef.current = Date.now() }, [step])
    // The call's one thread in the Space (2026-12-23, Gagan: everything "under a single huddle card"): made
    // on Start, posted when the call first needs it, and its recap at hang-up.
    const [card, setCard] = useState<HuddleThread | null>(null)
    const endCallRef = useRef<(() => void) | null>(null)

    const layout = step === 'call' ? 'call' : 'lobby'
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

    /**
     * The call is over. What was said is written up and posted as the huddle's
     * record, with nothing to approve: it is what the next huddle looks up as
     * "last time". A recap that can't be written or posted is not worth keeping
     * the person for; what they asked for was done in the call.
     */
    const hungUp = (lines: HuddleLine[], items: HuddleStartedItem[] = []) => {
        endCallRef.current = null
        if (!lines.some((l) => l.who === 'you')) {
            void card?.finish(null).catch(() => {})
            setStep('start')
            return
        }
        setStep('ending')
        const minutes = Math.max(1, Math.round((Date.now() - callStartRef.current) / 60_000))
        void (async () => {
            let summary: HuddleSummary | null = null
            try {
                summary = await window.ipc.invoke('spaces:extractHuddle', { agentName: agent.name, transcript: transcriptText(agent.name, lines) })
            } catch (err) {
                console.warn('[huddle] no recap written:', err instanceof Error ? err.message : err)
            }
            try {
                await (card ?? huddleThread(orgId, spaceId, agent)).finish(summary)
            } catch (err) {
                console.warn('[huddle] no recap posted:', err instanceof Error ? err.message : err)
            }
            // Nothing to recap and nothing handed off: nothing to show either.
            if ((!summary || emptyRecap(summary)) && items.length === 0) return window.close()
            setWrapUp({ summary, items, minutes })
            setStep('wrapup')
        })()
    }
    const { confirm, dialog: costDialog } = useConfirm()
    const start = async () => {
        // Each agent is a GPT-Live call of its own, billed for the whole huddle (2026-12-23, Gagan: "when the
        // no of agents go beyond 2, we give a small warning that this could cost more", "as a pop up").
        const n = groupAgents.length
        if (groupLive && n > 2 && !costNoteOff()) {
            let never = false
            const yes = await confirm({
                title: 'More agents cost more',
                description: `A huddle with ${n} agents uses about ${n} times the credits of one.`,
                children: (
                    <label className="flex cursor-pointer items-center gap-2.5 text-sm">
                        <Checkbox onChange={(e) => { never = e.target.checked }} />
                        Don’t show this again
                    </label>
                ),
                confirmLabel: 'Start huddle',
            })
            if (!yes) return
            // Kept only once they go ahead: a cancelled start has settled nothing.
            if (never) try { localStorage.setItem(COST_NOTE_KEY, 'off') } catch { /* private mode: asked again */ }
        }
        setCard(huddleThread(orgId, spaceId, { id: agent.id, name: agent.name }))
        setStep('call')
    }
    const openThread = (thread: { spaceId: string; rootMessageId: string }) => {
        void window.ipc.invoke('huddle:openThread', { orgId, ...thread }).catch(() => toast.error('Couldn’t open the thread'))
    }

    return (
        <div className="huddle-agent contents" style={huddleAccent(agent.id)}>
        {costDialog}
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
                                {grouped ? `Pick two to ${MAX_ROOM}. Just talk and the right one answers, or ask them to talk it over.` : `Talk through your day. Ask for a thread or a task and it’s started in ${spaceName}.`}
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
                        <Button size="xl" pill className={wide ? 'w-[300px]' : 'w-full max-w-[344px]'} onClick={() => void start()} disabled={!canStart}>
                            Start huddle
                        </Button>
                        {!canStart && liveOffered !== null && <p className="text-sm text-muted-foreground">Voice needs a Rowboat sign-in or a Deepgram key.</p>}
                    </div>
                </HuddleStep>
            )}

            {step === 'call' && (
                <HuddleStep id="call">
                    {groupLive
                        ? <HuddleLiveGroup orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} agents={groupAgents} team={groupCall.team} keyterms={payload.keyterms} picks={picks} self={{ id: payload.selfMemberId, name: payload.self?.name ?? 'You', avatarUrl: payload.self?.avatarUrl }} warm={warm} {...(card ? { card } : {})} onHangUp={hungUp}
                            onUnavailable={(why) => { console.warn(`[huddle] group on GPT-Live didn't start, on the speech loop instead: ${why}`); setGroupLiveFailed(true) }} endRef={endCallRef} />
                        : engine === 'live'
                        ? <HuddleLiveCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} {...(team ? { team } : {})} warm={warm} {...(card ? { card } : {})} {...(liveVoice ? { voice: liveVoice } : {})} onHangUp={hungUp} endRef={endCallRef} />
                        : <HuddleCall orgId={orgId} spaceId={spaceId} agentId={agent.id} agentName={agent.name} briefing={agent.briefing} keyterms={payload.keyterms} {...(team ? { team } : {})} {...(groupCall ? { group: true, self: { id: payload.selfMemberId, name: payload.self?.name ?? 'You', avatarUrl: payload.self?.avatarUrl } } : {})} warm={warm} {...(card ? { card } : {})} onHangUp={hungUp} endRef={endCallRef} />}
                </HuddleStep>
            )}

            {step === 'ending' && (
                <HuddleStep id="ending">
                    <HuddleTitleBar />
                    <div className="flex flex-1 flex-col items-center justify-center px-8 pb-12 text-center" role="status">
                        <HuddleOrb id={agent.id} name={agent.name} mode="thinking" className={wide ? 'w-[min(440px,48vh)]' : 'w-[min(304px,42vh)]'} />
                        <Shimmer className="text-xl font-semibold tracking-[-0.02em]" duration={1.6}>Wrapping up…</Shimmer>
                    </div>
                </HuddleStep>
            )}

            {step === 'wrapup' && wrapUp && (
                <HuddleStep id="wrapup">
                    <HuddleWrapUp agentName={agent.name} minutes={wrapUp.minutes} summary={wrapUp.summary} items={wrapUp.items} onOpenThread={openThread} onDone={() => window.close()} />
                </HuddleStep>
            )}
        </AnimatePresence>
        </div>
    )
}
