import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronUp, CircleAlert, ListX, Mic, MicOff, PenTool, Phone, Search } from 'lucide-react'
import type { HuddleItem, HuddleLine } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Button, Pressable, RowButton, TextButton } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { HuddleOrb } from '@/components/spaces/huddle-orb'
import { MemberAvatar } from '@/components/spaces/atoms'
import { HuddleStatus, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { useProfileImage } from '@/hooks/use-profile-image'
import type { HuddleQuestionThread } from '@/lib/huddle-ask'
import { huddleAccent, type OrbMode } from '@/lib/huddle-orb'
import type { LiveStep } from '@/hooks/use-huddle-live'
import { shortDoing, startedCount } from '@/lib/huddle-words'
import { cn } from '@/lib/utils'

// What the call looks like (2026-12-01, direction A on the design canvas):
// the orb, the words being said now in large type with the older ones fading
// behind them, what the agent is checking, and the list of what the call has
// started in one row that opens where it is; full view gives it a panel of its
// own. The call's task list went on 2026-12-19, when what is asked for began
// to be done in the Space as it is asked, and came back the next day as this
// list (Gagan: "i still want whatever task was added to show within the call
// just like we had before"): the tasks made and threads started, which are
// real already, so it shows them and opens them and changes nothing. The call
// itself is huddle-call.tsx.

/** Something the talker did, shown among the words where it did it: before line `at`. */
export type HuddleNote = { id: string; at: number; kind: 'lookup' | 'did' | 'stopped'; text: string }

/** A question out with the agent. `agentName`: who it went to, in a call with the manager (exp/huddle-manager). */
export type HuddleCheckView = { id: string; question: string; askedAt: number; doing?: string; thread?: HuddleQuestionThread; agentName?: string }

/** A question that is no longer out: answered, failed, or stopped. */
export type HuddleAnswered = {
    id: string
    question: string
    state: 'answered' | 'failed' | 'stopped'
    /** The answer, or why there is none. */
    text: string
    /** Who answered, in a call with the manager. */
    agentName?: string
    thread?: HuddleQuestionThread
}

export type HuddleStatusName = 'starting' | 'listening' | 'thinking' | 'speaking'

/** The person on the call, as their tile shows them. */
export type HuddleSelf = { id: string; name: string; avatarUrl?: string | undefined }

export type HuddleStageProps = {
    agentId: string
    agentName: string
    status: HuddleStatusName
    /** It was connected before: a lost socket, not the first connect. */
    reconnecting: boolean
    /** Where the first connect has got to; absent, it just says it is connecting. */
    step?: LiveStep
    started: boolean
    muted: boolean
    /** Time left, mm:ss. */
    clock: string
    lines: readonly HuddleLine[]
    notes: readonly HuddleNote[]
    /** Their words of the turn so far. */
    interim: string
    /** What is sounding now, a reply's sentence or a quick line. */
    saying: string
    checks: readonly HuddleCheckView[]
    /** The tasks made and threads started in this call, oldest first. */
    items: ReadonlyArray<HuddleItem & { id: string }>
    answered: readonly HuddleAnswered[]
    /** How loud it is now, 0 to 1. */
    level: () => number
    onStop: (questionId: string) => void
    onOpenThread: (thread: HuddleQuestionThread) => void
    onMute: () => void
    onHangUp: () => void
    /**
     * A group huddle (2026-12-20, Gagan: "a Google Meet kind of UI … I want to see each agent speaking with
     * each other"): everyone on the call as a tile. `talking`: whose voice is sounding; `focus`: who they
     * were last talking to, or tapped, and who answers when it isn't plain who should.
     */
    group?: { members: ReadonlyArray<{ id: string; name: string }>; focus?: string; talking: string | null; onFocus: (id: string) => void; orgId?: string; self?: HuddleSelf }
    /**
     * The call's whiteboard (2026-12-24, Arjun: "whiteboard something while I'm on the call"): a button by
     * mute, and while it is open the board fills the window with the call in a column beside it.
     */
    board?: { open: boolean; onToggle: () => void; pane: ReactNode }
}

// Each connect step's words stay up at least this long, so a step that finishes at once (the mic, most
// of the time) is read rather than flickered past. Only the words wait: the call goes on, and when it is
// up the stage shows it at once (2026-12-07).
const STEP_MIN_MS = 600

function stepText(step: LiveStep, agentName: string): string {
    switch (step) {
        case 'mic': return 'Getting your mic…'
        case 'calling': return `Calling ${agentName}…`
        case 'joining': return 'Joining…'
        case 'starting': return 'Almost there…'
    }
}

/** `value`, but each change waits until the one before has shown for `ms`. */
function useSteady<T>(value: T, ms: number): T {
    const [shown, setShown] = useState(value)
    // When the shown value went up; the first counts from mount.
    const sinceRef = useRef(0)
    useEffect(() => { sinceRef.current = Date.now() }, [])
    useEffect(() => {
        if (Object.is(value, shown)) return
        const wait = sinceRef.current + ms - Date.now()
        const timer = setTimeout(() => {
            sinceRef.current = Date.now()
            setShown(value)
        }, Math.max(0, wait))
        return () => clearTimeout(timer)
    }, [value, shown, ms])
    return shown
}

export function HuddleStage(props: HuddleStageProps) {
    const { agentId, agentName, status, started, muted, clock, checks, items } = props
    // With the board open the call is a column beside it, laid out as the small window is.
    const fullView = useHuddleWide()
    const beside = !!props.board?.open && fullView
    const wide = fullView && !beside
    const [open, setOpen] = useState(false)
    // The panel has room in full view, so there it starts open.
    const [panel, setPanel] = useState(true)
    const compact = open && !wide

    const orb: OrbMode = status === 'starting' ? 'connecting' : status
    const step = useSteady(status === 'starting' && !props.reconnecting ? props.step : undefined, STEP_MIN_MS)
    const state = status === 'starting' ? (props.reconnecting ? 'Reconnecting…' : step ? stepText(step, agentName) : 'Connecting…')
        : status === 'thinking' ? 'Thinking'
        : status === 'speaking' ? (props.group ? `${props.group.members.find((m) => m.id === props.group?.talking)?.name ?? 'Someone'} is speaking` : 'Speaking')
        : checks.length > 0 ? 'Looking into it'
        : muted ? 'You’re muted' : props.group ? 'Listening. Just talk, no names needed.' : 'Listening'

    const list = <Started items={items} onOpenThread={props.onOpenThread} />
    const stage = props.group ? (
        <>
            <Room {...props} group={props.group} wide={wide} compact={compact} />
            <HuddleStatus id={state} className={cn('shrink-0 px-6 text-center text-sm', compact ? 'pt-1.5' : 'pt-3')}>
                {status === 'thinking' || status === 'starting' ? <Shimmer as="span" duration={1.6}>{state}</Shimmer> : state}
            </HuddleStatus>
            <Words {...props} wide={wide} compact={compact} />
            <Checks {...props} wide={wide} />
        </>
    ) : (
        <>
            <div className="huddle-move relative shrink-0 transition-[height]" style={{ height: wide ? 'min(340px, 38vh)' : compact ? '108px' : 'min(240px, 33vh)' }}>
                <div className={cn('huddle-move absolute left-1/2 top-1/2 -translate-x-1/2 -translate-y-1/2 transition-transform', compact && 'scale-50')}>
                    <HuddleOrb id={agentId} name={agentName} mode={orb} muted={muted} level={props.level} className={wide ? 'w-[min(440px,49vh)]' : 'w-[min(304px,42vh)]'} />
                </div>
            </div>
            <div className={cn('relative flex shrink-0 justify-center px-6 text-center', compact ? 'items-baseline gap-1.5 pt-1 text-sm' : 'flex-col items-center')}>
                <div className={cn('font-semibold', compact ? '' : wide ? 'text-3xl leading-8 tracking-[-0.025em]' : 'text-2xl leading-6 tracking-[-0.02em]')}>{agentName}</div>
                {compact && <span className="text-muted-foreground" aria-hidden="true">·</span>}
                <HuddleStatus id={state} className={compact ? '' : wide ? 'mt-1 text-base' : 'mt-0.5 text-sm'}>
                    {status === 'thinking' || status === 'starting' ? <Shimmer as="span" duration={1.6}>{state}</Shimmer> : state}
                </HuddleStatus>
            </div>
            <Words {...props} wide={wide} compact={compact} />
            <Checks {...props} wide={wide} />
        </>
    )
    const time = <span className="px-1 text-sm tabular-nums text-muted-foreground" title="Huddles end at 30 minutes." aria-label={`${clock} left`}>{clock}</span>

    if (beside) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                <HuddleTitleBar right={time} />
                <div className="flex min-h-0 flex-1 gap-3 px-3 pb-3">
                    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden rounded-3xl border border-border bg-background">{props.board?.pane}</div>
                    <div className="flex min-h-0 w-[380px] shrink-0 flex-col">
                        {stage}
                        <Controls started={started} muted={muted} onMute={props.onMute} onHangUp={props.onHangUp} board={props.board} className="py-5" />
                    </div>
                </div>
            </div>
        )
    }

    if (!wide) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                <HuddleTitleBar right={time} />
                {stage}
                <section
                    aria-label="Started in this call"
                    onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
                    className={cn('huddle-move mx-5 flex shrink-0 basis-[52px] flex-col overflow-hidden bg-card transition-[flex-grow,border-radius]', open ? 'min-h-0 grow-[1000] shrink rounded-3xl' : 'grow-0 rounded-2xl')}
                >
                    <RowButton type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex h-[52px] shrink-0 items-center gap-2.5 px-4">
                        <span className="shrink-0 text-base font-semibold tracking-[-0.01em]">{startedCount(items.length)}</span>
                        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{open ? '' : items[items.length - 1]?.title}</span>
                        <ChevronUp className={cn('huddle-move size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} strokeWidth={2.2} />
                    </RowButton>
                    {open && (
                        <motion.div className="flex min-h-0 flex-1 flex-col px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.24, delay: 0.08 }}>
                            {list}
                        </motion.div>
                    )}
                </section>
                <Controls started={started} muted={muted} onMute={props.onMute} onHangUp={props.onHangUp} board={props.board} className="py-6" />
            </div>
        )
    }

    return (
        <div className="relative flex min-h-0 flex-1 flex-col overflow-hidden">
            <HuddleTitleBar
                className="h-[68px] pr-4"
                right={<>
                    {time}
                    <Button type="button" variant="secondary" size="lg" pill onClick={() => setPanel(!panel)} aria-expanded={panel} className="mx-1">
                        {startedCount(items.length)}
                    </Button>
                </>}
            />
            <div className={cn('huddle-move flex min-h-0 flex-1 flex-col transition-[padding]', panel ? 'pr-[400px]' : 'pr-0')}>
                {stage}
                <Controls wide started={started} muted={muted} onMute={props.onMute} onHangUp={props.onHangUp} board={props.board} className="pb-9 pt-5" />
            </div>
            <AnimatePresence initial={false}>
                {panel && (
                    <motion.section
                        key="started"
                        aria-label="Started in this call"
                        className="absolute bottom-4 right-4 top-[68px] flex w-96 flex-col rounded-3xl bg-card px-5"
                        initial={{ opacity: 0, x: 32 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 32 }}
                        transition={{ duration: 0.42, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <SectionTitle className="mb-3.5 mt-5 shrink-0">Started in this call</SectionTitle>
                        {list}
                    </motion.section>
                )}
            </AnimatePresence>
        </div>
    )
}

const silent = () => 0

/** Moves with the person's voice, so they see they are heard before any words come back. Kept out of React, as the orb is. */
function VoiceRing({ level }: { level: () => number }) {
    const ref = useRef<HTMLSpanElement>(null)
    useEffect(() => {
        let raf = 0
        let shown = 0
        const step = () => {
            raf = requestAnimationFrame(step)
            shown += (level() - shown) * 0.25
            if (!ref.current) return
            ref.current.style.transform = `scale(${1 + Math.min(0.28, shown * 0.4)})`
            ref.current.style.opacity = String(Math.min(0.3, shown * 1.5))
        }
        raf = requestAnimationFrame(step)
        return () => cancelAnimationFrame(raf)
    }, [level])
    return <span ref={ref} aria-hidden="true" className="absolute inset-0 rounded-full bg-foreground opacity-0" />
}

/** Everyone on a group huddle, the person too: whoever is talking is lit. Tap an agent to talk to it next. */
function Room({ group, status, muted, started, interim, level, checks, wide, compact }: HuddleStageProps & { group: NonNullable<HuddleStageProps['group']>; wide: boolean; compact: boolean }) {
    const { members, focus, talking, onFocus, orgId, self } = group
    const photo = useProfileImage(orgId, self?.avatarUrl)
    const tiles = members.length + 1
    const tile = cn(
        'huddle-move relative flex min-w-0 flex-col items-center justify-center overflow-hidden rounded-2xl bg-card transition-[height,box-shadow]',
        compact ? 'h-14' : wide ? (tiles > 3 ? 'h-[min(220px,23vh)]' : 'h-[min(320px,36vh)]') : tiles > 4 ? 'h-[min(112px,14vh)]' : 'h-[min(148px,18vh)]',
    )
    const orb = compact ? 'w-14' : wide ? (tiles > 3 ? 'w-[min(200px,21vh)]' : 'w-[min(280px,32vh)]') : tiles > 4 ? 'w-[min(104px,13vh)]' : 'w-[min(140px,17vh)]'
    const label = cn('absolute flex max-w-[calc(100%-16px)] items-center gap-1.5 text-sm', compact ? 'bottom-1' : 'bottom-2 left-3')
    // As big as an agent's sphere, which is two thirds of its orb's square.
    const face = compact ? 'size-7' : wide ? (tiles > 3 ? 'size-[min(132px,14vh)]' : 'size-[min(186px,21vh)]') : tiles > 4 ? 'size-[min(68px,8.6vh)]' : 'size-[min(92px,11vh)]'
    const youTalk = interim !== ''
    return (
        <div
            role="group"
            aria-label="On the call"
            className={cn('mx-auto grid w-full shrink-0 gap-2', compact ? 'px-5' : wide ? 'max-w-[900px] px-10' : 'px-5 pt-1')}
            // Exception: the columns follow how many are on the call.
            style={{ gridTemplateColumns: `repeat(${compact ? tiles : wide ? (tiles > 4 ? 3 : tiles) : 2}, minmax(0, 1fr))` }}
        >
            {members.map((m) => {
                const speaks = status === 'speaking' && talking === m.id
                const looking = checks.some((c) => c.agentName === m.name)
                const mode: OrbMode = status === 'starting' ? 'connecting' : speaks ? 'speaking' : looking || (status === 'thinking' && focus === m.id) ? 'thinking' : 'listening'
                return (
                    // Exception (kit/button): a tile on a call, the orb is its surface and the ring says who is talking.
                    <Pressable
                        key={m.id}
                        type="button"
                        onClick={() => onFocus(m.id)}
                        disabled={!started}
                        aria-pressed={focus === m.id}
                        aria-label={`${m.name}${speaks ? ', speaking' : looking ? ', checking something' : ''}`}
                        title={`Talk to ${m.name} next`}
                        style={huddleAccent(m.id)}
                        className={cn(tile, speaks && 'ring-2 ring-inset ring-[var(--huddle-accent)]')}
                    >
                        <HuddleOrb id={m.id} name={m.name} mode={mode} level={speaks ? level : silent} className={cn(orb, !compact && '-mt-3')} />
                        <span className={label}>
                            <span className={cn('truncate', speaks || focus === m.id ? 'font-semibold' : 'text-muted-foreground')}>{m.name}</span>
                            {looking && !compact && <span className="shrink-0 text-muted-foreground">· checking</span>}
                        </span>
                    </Pressable>
                )
            })}
            <div aria-label={`You${muted ? ', muted' : youTalk ? ', speaking' : ''}`} role="img" className={cn(tile, !wide && !compact && tiles % 2 === 1 && 'col-span-2', youTalk && 'ring-2 ring-inset ring-foreground')}>
                {/* The tile takes its colour from their own photo, as a video call's does with the camera off. */}
                {photo && <img src={photo} alt="" className="absolute inset-0 size-full scale-125 object-cover opacity-25 blur-2xl" />}
                <span className={cn('relative mb-3 grid place-items-center', face)}>
                    {!muted && started && status !== 'speaking' && <VoiceRing level={level} />}
                    <MemberAvatar id={self?.id ?? 'you'} name={self?.name ?? 'You'} agent={false} {...(orgId ? { orgId } : {})} {...(self?.avatarUrl ? { avatarUrl: self.avatarUrl } : {})}
                        className={cn('relative size-full rounded-full', compact ? 'text-2xs' : 'text-2xl', muted && 'opacity-60')} />
                </span>
                <span className={label}>
                    {muted && <MicOff className="size-3.5 shrink-0" strokeWidth={2} />}
                    <span className={youTalk ? 'font-semibold' : 'text-muted-foreground'}>You</span>
                </span>
            </div>
        </div>
    )
}

/** What the call has started in the Space: each task and thread, who it went to, and a way to it. Nothing here changes one. */
/** A task made or a thread started in the call, as its list and the wrap-up show it. */
export type HuddleStartedItem = HuddleItem & { id: string }

/** The call's list of what it started; the wrap-up shows the same list (2026-12-21). */
export function Started({ items, onOpenThread, tooltip = 'Opens in the main window; the call goes on' }: Pick<HuddleStageProps, 'items' | 'onOpenThread'> & { tooltip?: string }) {
    if (items.length === 0) {
        return <p className="pb-3.5 pt-1 text-sm text-muted-foreground">Ask for a task or a thread, and it shows here as it is started.</p>
    }
    return (
        <div className="flex min-h-0 flex-1 flex-col overflow-y-auto pb-2">
            {items.map((item) => {
                const what = item.kind === 'task' ? (item.to ? `Task · assigned to ${item.to}` : 'Task · not assigned') : (item.to ? `Thread · for ${item.to}` : 'Thread')
                const root = item.rootMessageId
                return (
                    <div key={item.id} data-testid="huddle-started" className="flex shrink-0 items-start gap-2 border-t py-3">
                        <div className="min-w-0 flex-1">
                            <p className="line-clamp-2 text-base font-medium leading-5">{item.title}</p>
                            <p className="mt-0.5 truncate text-sm leading-[18px] text-muted-foreground">{what}</p>
                        </div>
                        {root && (
                            <Button type="button" variant="ghost" size="sm" onClick={() => onOpenThread({ spaceId: item.spaceId, rootMessageId: root })} aria-label={`Open: ${item.title}`} tooltip={tooltip} className="shrink-0">
                                Open
                            </Button>
                        )}
                    </div>
                )
            })}
        </div>
    )
}

/** Mute and hang up. */
function Controls({ wide, started, muted, onMute, onHangUp, board, className }: { wide?: boolean; started: boolean; muted: boolean; onMute: () => void; onHangUp: () => void; board?: HuddleStageProps['board']; className?: string }) {
    const round = cn('grid place-items-center rounded-full transition-colors disabled:opacity-40', wide ? 'size-16' : 'size-14')
    const icon = wide ? 'size-6' : 'size-[22px]'
    return (
        <div className={cn('flex shrink-0 justify-center', wide ? 'gap-4' : 'gap-3', className)}>
            <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                onClick={onMute}
                disabled={!started}
                aria-label={muted ? 'Unmute' : 'Mute'}
                aria-pressed={muted}
                title={muted ? 'Unmute' : 'Mute'}
                className={cn(round, muted ? 'bg-foreground text-background' : 'bg-muted text-foreground hover:bg-[var(--huddle-pill)]')}
            >
                {muted ? <MicOff className={icon} strokeWidth={1.9} /> : <Mic className={icon} strokeWidth={1.9} />}
            </motion.button>
            {board && (
                <motion.button
                    type="button"
                    whileTap={{ scale: 0.94 }}
                    onClick={board.onToggle}
                    disabled={!started}
                    aria-label={board.open ? 'Close the whiteboard' : 'Whiteboard'}
                    aria-pressed={board.open}
                    title={board.open ? 'Close the whiteboard' : 'Whiteboard'}
                    className={cn(round, board.open ? 'bg-foreground text-background' : 'bg-muted text-foreground hover:bg-[var(--huddle-pill)]')}
                >
                    <PenTool className={icon} strokeWidth={1.9} />
                </motion.button>
            )}
            <motion.button
                type="button"
                whileTap={{ scale: 0.94 }}
                onClick={onHangUp}
                disabled={!started}
                aria-label="Hang up"
                title="Hang up"
                className={cn(round, 'bg-destructive text-on-color hover:bg-destructive/90')}
            >
                <Phone className={cn(icon, 'rotate-[135deg]')} strokeWidth={1.9} />
            </motion.button>
        </div>
    )
}

const SHOWN_CHECKS = 2

/** What the agent is looking into: one line each, with a way to stop it. */
function Checks({ agentName, checks, onStop, onOpenThread, wide }: HuddleStageProps & { wide: boolean }) {
    return (
        <div className={cn('flex shrink-0 flex-col', wide ? 'items-center px-10' : 'px-9 pb-2')}>
            <AnimatePresence initial={false}>
                {checks.slice(0, SHOWN_CHECKS).map((c) => {
                    const thread = c.thread
                    const doing = `${c.agentName ? `${c.agentName}: ` : ''}${c.doing ? shortDoing(c.doing) : c.question}`
                    return (
                        <motion.div
                            key={c.id}
                            role="status"
                            aria-label={`Checking: ${c.question}`}
                            initial={{ opacity: 0, height: 0 }}
                            animate={{ opacity: 1, height: 40 }}
                            exit={{ opacity: 0, height: 0 }}
                            transition={{ duration: 0.26, ease: [0.32, 0.72, 0, 1] }}
                            className={cn('flex min-w-0 max-w-full items-center gap-3 overflow-hidden text-muted-foreground', wide ? 'text-base' : 'text-sm')}
                        >
                            <span className="size-4 shrink-0 animate-spin rounded-full border-2 border-[var(--huddle-pill)] border-t-[var(--huddle-accent)] motion-reduce:animate-none" aria-hidden="true" />
                            {thread ? (
                                <TextButton type="button" variant="muted" onClick={() => onOpenThread(thread)} tooltip={`${c.question}\nOpen the thread`} className="min-w-0 truncate">{doing}</TextButton>
                            ) : (
                                <span className="min-w-0 truncate" title={`Asked ${c.agentName ?? agentName}: ${c.question}`}>{doing}</span>
                            )}
                            <span className="-ml-2 shrink-0 tabular-nums">· <Since at={c.askedAt} /></span>
                            <Button type="button" variant="ghost" size={wide ? 'default' : 'sm'} onClick={() => onStop(c.id)} aria-label={`Stop checking: ${c.question}`} className={cn('shrink-0', !wide && 'ml-auto')}>
                                Stop
                            </Button>
                        </motion.div>
                    )
                })}
            </AnimatePresence>
            {checks.length > SHOWN_CHECKS && <p className="pb-1 text-sm text-muted-foreground">and {checks.length - SHOWN_CHECKS} more</p>}
        </div>
    )
}

/** How long ago, counting up. */
function Since({ at }: { at: number }) {
    const [now, setNow] = useState(() => Date.now())
    useEffect(() => {
        const timer = setInterval(() => setNow(Date.now()), 1000)
        return () => clearInterval(timer)
    }, [])
    const s = Math.max(0, Math.round((now - at) / 1000))
    return <>{s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${s % 60}s`}</>
}

type Item = { key: string; who: 'you' | 'agent'; text: string; name?: string } | { key: string; who: 'answer'; question: string } | { key: string; who: 'notes'; notes: HuddleNote[] }

/** The words in order, what the talker did where it did it, and what is being said right now last. */
function itemsOf({ lines, notes, interim, saying, status }: Pick<HuddleStageProps, 'lines' | 'notes' | 'interim' | 'saying' | 'status'>, talker?: string): Item[] {
    const out: Item[] = []
    // What it did between two lines is one row of its own, apart from the words (2026-12-05).
    const notesAt = (from: number, to = from) => {
        const here = notes.filter((note) => note.at >= from && note.at <= to)
        if (here.length > 0) out.push({ key: here[0]!.id, who: 'notes', notes: here })
    }
    lines.forEach((l, i) => {
        notesAt(i)
        if (l.who === 'answer') out.push({ key: `l${i}`, who: 'answer', question: l.text.split(' — ')[0] ?? l.text })
        else out.push({ key: `l${i}`, who: l.who, text: l.text, ...(l.speaker ? { name: l.speaker.name } : {}) })
    })
    notesAt(lines.length, Infinity)
    const reply = [...lines].reverse().find((l) => l.who === 'agent')
    if (interim) out.push({ key: `l${lines.length}`, who: 'you', text: interim })
    // A quick line is heard but is not in the transcript, so it is only here while it sounds.
    else if (status === 'speaking' && saying && !reply?.text.includes(saying)) out.push({ key: 'saying', who: 'agent', text: saying, ...(talker ? { name: talker } : {}) })
    return out
}

const NOTE_ICONS = { lookup: Search, did: Check, stopped: ListX } as const

/** The conversation: what is being said now is large, the rest fades behind it and scrolls. */
function Words(props: HuddleStageProps & { wide: boolean; compact: boolean }) {
    const { agentName, lines, notes, interim, saying, status, answered, group, wide, compact, onOpenThread } = props
    const talker = group?.members.find((m) => m.id === group.talking)?.name
    const all = useMemo(() => itemsOf({ lines, notes, interim, saying, status }, talker), [lines, notes, interim, saying, status, talker])
    const last = all.reduce((found, item, i) => (item.who === 'you' || item.who === 'agent' ? i : found), -1)
    // Over the open list there is room for what is being said now, and only that.
    const items = compact ? all.slice(last, last + 1) : all
    const current = compact ? 0 : last
    const scrollRef = useRef<HTMLDivElement>(null)
    const pinnedRef = useRef(true)
    const sizeRef = useRef('')
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && pinnedRef.current) el.scrollTop = el.scrollHeight
    }, [items, compact])
    // The box is resized with the window; it stays on the newest words meanwhile.
    useEffect(() => {
        const el = scrollRef.current
        if (!el || typeof ResizeObserver === 'undefined') return
        const observer = new ResizeObserver(() => { if (pinnedRef.current) el.scrollTop = el.scrollHeight })
        observer.observe(el)
        return () => observer.disconnect()
    }, [])

    return (
        <section aria-label="Captions" className={cn('huddle-move flex min-h-0 flex-col transition-[flex-grow]', compact ? 'shrink-0 grow-0 basis-[76px]' : 'mt-2 grow basis-[76px]')}>
            <div
                ref={scrollRef}
                onScroll={(e) => {
                    const el = e.currentTarget
                    // Only their own scrolling lets go of the newest words; a box or text that changed size does not.
                    const size = `${el.clientHeight}/${el.scrollHeight}`
                    const resized = size !== sizeRef.current
                    sizeRef.current = size
                    if (resized && pinnedRef.current) {
                        el.scrollTop = el.scrollHeight
                        return
                    }
                    pinnedRef.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
                }}
                className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', wide ? 'px-10' : 'px-8', compact ? 'items-center justify-center' : 'huddle-words')}
            >
                <div className={cn('flex w-full flex-col', wide ? 'mx-auto mt-auto max-w-[700px] items-center gap-3.5 pb-3 pt-14 text-center' : compact ? 'm-auto items-center py-2 text-center text-balance' : 'mt-auto gap-2.5 pb-4 pt-12')}>
                    {items.length === 0 && (
                        <p className={cn('w-full text-center leading-relaxed text-muted-foreground', wide ? 'text-lg' : 'text-base')}>
                            Start talking: what got done, what’s broken,<br />or what you want started in the channel.
                        </p>
                    )}
                    {items.map((item, i) => {
                        if (item.who === 'notes') return <Notes key={item.key} notes={item.notes} wide={wide} />
                        if (item.who === 'answer') {
                            // With the manager, the line names who answered (use-huddle-work's answerLine).
                            const answer = answered.filter((a) => (a.agentName ? `${a.agentName}, on ${a.question}` : a.question) === item.question).at(-1)
                            return <Answer key={item.key} question={item.question} answer={answer} onOpenThread={onOpenThread} />
                        }
                        const now = i === current
                        return (
                            <p
                                key={item.key}
                                className={cn(
                                    'whitespace-pre-line break-words transition-colors duration-300',
                                    now
                                        ? cn('font-semibold', compact ? 'line-clamp-3 text-lg leading-[23px] tracking-[-0.015em]' : sizeOf(item.text, wide), wide && 'text-balance')
                                        : cn(wide ? 'text-xl leading-[27px]' : 'text-lg leading-[23px]', item.who === 'you' ? 'text-muted-foreground' : 'text-muted-foreground'),
                                )}
                            >
                                {/* Several talk in a group huddle, so each line says whose it is. */}
                                {group && !compact
                                    ? <span className="block text-sm font-medium tracking-normal text-muted-foreground">{item.who === 'you' ? 'You' : item.name ?? agentName}</span>
                                    : <span className="sr-only">{item.who === 'you' ? 'You: ' : `${item.name ?? agentName}: `}</span>}
                                {item.text}
                            </p>
                        )
                    })}
                </div>
            </div>
        </section>
    )
}

/** A long turn is set smaller, so it stays on screen. */
function sizeOf(text: string, wide: boolean): string {
    if (text.length > 160) return wide ? 'text-2xl leading-[31px] tracking-[-0.015em]' : 'text-lg leading-6 tracking-[-0.01em]'
    return wide ? 'text-4xl leading-10 tracking-[-0.025em]' : 'text-2xl leading-[29px] tracking-[-0.02em]'
}

function NoteIcon({ kind }: { kind: HuddleNote['kind'] }) {
    const Icon = NOTE_ICONS[kind]
    return <Icon aria-hidden="true" className={cn('size-3 shrink-0', kind === 'did' && 'text-[var(--huddle-accent)]')} />
}

/**
 * What the talker did, as small chips on a row of their own (2026-12-05, Gagan:
 * tool calls were "merged within the conversation"; keep them "clean and
 * minimal"). A chip is outlined, not filled, so the words stay what you read.
 */
function Notes({ notes, wide }: { notes: readonly HuddleNote[]; wide: boolean }) {
    return (
        <motion.ul aria-label="What it did" initial={{ opacity: 0, y: 2 }} animate={{ opacity: 1, y: 0 }} className={cn('flex max-w-full flex-wrap gap-1.5 py-0.5', wide && 'justify-center')}>
            {notes.map((note) => (
                <li key={note.id} data-testid="huddle-note" className="inline-flex h-6 max-w-full items-center gap-1.5 rounded-full border border-[var(--huddle-pill)] px-2.5 text-sm leading-none text-muted-foreground">
                    <NoteIcon kind={note.kind} />
                    <span className="min-w-0 truncate">{note.text}</span>
                </li>
            ))}
        </motion.ul>
    )
}

/** A question that came back, where it did; its answer opens under it. */
function Answer({ question, answer, onOpenThread }: { question: string; answer?: HuddleAnswered; onOpenThread: (thread: HuddleQuestionThread) => void }) {
    const [open, setOpen] = useState(false)
    const failed = answer?.state === 'failed'
    const Icon = failed ? CircleAlert : Check
    const thread = answer?.thread
    return (
        <motion.div data-testid="huddle-answer" initial={{ opacity: 0 }} animate={{ opacity: 1 }} className="flex max-w-full flex-col gap-1 text-sm text-muted-foreground">
            <div className="flex max-w-full items-center gap-2">
                <Icon className="size-3.5 shrink-0" />
                <TextButton type="button" variant="muted" onClick={() => setOpen(!open)} aria-expanded={open} disabled={!answer} tooltip={question} className="min-w-0 truncate">
                    {failed ? 'Couldn’t check' : 'Checked'}: {question}
                </TextButton>
                {thread && <Button type="button" variant="ghost" size="xs" onClick={() => onOpenThread(thread)} tooltip="Opens in the main window; the call goes on" className="shrink-0">Open thread</Button>}
            </div>
            {open && answer && <p className="whitespace-pre-line break-words pl-[22px] text-left leading-relaxed">{answer.text}</p>}
        </motion.div>
    )
}
