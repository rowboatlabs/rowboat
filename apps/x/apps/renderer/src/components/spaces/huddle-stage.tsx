import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, ChevronUp, CircleAlert, ListPlus, ListX, Mic, MicOff, PencilLine, Phone, Search } from 'lucide-react'
import type { HuddleLine, HuddleLiveTask } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Button, RowButton, TextButton } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { HuddleOrb, OrbFace } from '@/components/spaces/huddle-orb'
import { HuddleStatus, HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { HuddleTaskList, type HuddleAnswered, type HuddleCheckView, type HuddleTaskActions } from '@/components/spaces/huddle-panel'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import type { HuddleQuestionThread } from '@/lib/huddle-ask'
import type { OrbMode } from '@/lib/huddle-orb'
import type { LiveStep } from '@/hooks/use-huddle-live'
import { shortDoing, taskCount } from '@/lib/huddle-words'
import { cn } from '@/lib/utils'

// What the call looks like (2026-12-01, direction A on the design canvas):
// the orb, the words being said now in large type with the older ones fading
// behind them, what the agent is checking, and the tasks in one row that
// opens where it is. Full view gives the tasks a panel of their own. The
// call itself is huddle-call.tsx.

/** Something the talker did, shown among the words where it did it: before line `at`. */
export type HuddleNote = { id: string; at: number; kind: 'added' | 'edited' | 'removed' | 'lookup' | 'stopped'; text: string }

export type HuddleStatusName = 'starting' | 'listening' | 'thinking' | 'speaking'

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
    answered: readonly HuddleAnswered[]
    tasks: readonly HuddleLiveTask[]
    dropped: readonly HuddleLiveTask[]
    taskActions: HuddleTaskActions
    /** How loud it is now, 0 to 1. */
    level: () => number
    onStop: (questionId: string) => void
    onOpenThread: (thread: HuddleQuestionThread) => void
    onMute: () => void
    onHangUp: () => void
    /**
     * A group huddle (2026-12-17, Arjun: "manually focussing on an agent when talking and moving focus to
     * another agent when talking to it"): the agents on the call, one in focus. `agentId` and `agentName`
     * are the one in focus, so the orb and the name move with it.
     */
    group?: { members: ReadonlyArray<{ id: string; name: string }>; focus: string; onFocus: (id: string) => void }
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
    const { agentId, agentName, status, started, muted, clock, tasks, dropped, checks } = props
    const wide = useHuddleWide()
    const [open, setOpen] = useState(false)
    // The panel has room in full view, so there it starts open.
    const [panel, setPanel] = useState(true)
    const compact = open && !wide

    const orb: OrbMode = status === 'starting' ? 'connecting' : status
    const step = useSteady(status === 'starting' && !props.reconnecting ? props.step : undefined, STEP_MIN_MS)
    const state = status === 'starting' ? (props.reconnecting ? 'Reconnecting…' : step ? stepText(step, agentName) : 'Connecting…')
        : status === 'thinking' ? 'Thinking'
        : status === 'speaking' ? 'Speaking'
        : checks.length > 0 ? 'Looking into it'
        : muted ? 'You’re muted' : 'Listening'

    const list = <HuddleTaskList tasks={tasks} dropped={dropped} {...props.taskActions} />
    const stage = (
        <>
            <div
                className="huddle-move relative shrink-0 transition-[height]"
                style={{ height: wide ? 'min(340px, 38vh)' : compact ? '108px' : 'min(240px, 33vh)' }}
            >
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
            {props.group && <FocusChips {...props.group} compact={compact} />}
            <Words {...props} wide={wide} compact={compact} />
            <Checks {...props} wide={wide} />
        </>
    )
    const time = <span className="px-1 text-sm tabular-nums text-muted-foreground" title="Private until you hang up. Huddles end at 30 minutes." aria-label={`${clock} left`}>{clock}</span>

    if (!wide) {
        return (
            <div className="flex min-h-0 flex-1 flex-col">
                <HuddleTitleBar right={time} />
                {stage}
                <section
                    aria-label="Tasks"
                    onKeyDown={(e) => { if (e.key === 'Escape') setOpen(false) }}
                    className={cn('huddle-move mx-5 flex shrink-0 basis-[52px] flex-col overflow-hidden bg-card transition-[flex-grow,border-radius]', open ? 'min-h-0 grow-[1000] shrink rounded-3xl' : 'grow-0 rounded-2xl')}
                >
                    <RowButton type="button" onClick={() => setOpen(!open)} aria-expanded={open} className="flex h-[52px] shrink-0 items-center gap-2.5 px-4">
                        <span className="shrink-0 text-base font-semibold tracking-[-0.01em]">{taskCount(tasks.length)}</span>
                        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{open ? '' : tasks[tasks.length - 1]?.title}</span>
                        <ChevronUp className={cn('huddle-move size-4 shrink-0 text-muted-foreground transition-transform', open && 'rotate-180')} strokeWidth={2.2} />
                    </RowButton>
                    {open && (
                        <motion.div className="flex min-h-0 flex-1 flex-col px-4" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.24, delay: 0.08 }}>
                            {list}
                        </motion.div>
                    )}
                </section>
                <Controls started={started} muted={muted} onMute={props.onMute} onHangUp={props.onHangUp} className="py-6" />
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
                        {taskCount(tasks.length)}
                    </Button>
                </>}
            />
            <div className={cn('huddle-move flex min-h-0 flex-1 flex-col transition-[padding]', panel ? 'pr-[400px]' : 'pr-0')}>
                {stage}
                <Controls wide started={started} muted={muted} onMute={props.onMute} onHangUp={props.onHangUp} className="pb-9 pt-5" />
            </div>
            <AnimatePresence initial={false}>
                {panel && (
                    <motion.section
                        key="tasks"
                        aria-label="Tasks"
                        className="absolute bottom-4 right-4 top-[68px] flex w-96 flex-col rounded-3xl bg-card px-5"
                        initial={{ opacity: 0, x: 32 }}
                        animate={{ opacity: 1, x: 0 }}
                        exit={{ opacity: 0, x: 32 }}
                        transition={{ duration: 0.42, ease: [0.32, 0.72, 0, 1] }}
                    >
                        <SectionTitle className="mb-3.5 mt-5 shrink-0">Tasks</SectionTitle>
                        {list}
                    </motion.section>
                )}
            </AnimatePresence>
        </div>
    )
}

/** Who is on a group huddle: tap one to talk to it; saying its name does the same. */
function FocusChips({ members, focus, onFocus, compact }: NonNullable<HuddleStageProps['group']> & { compact: boolean }) {
    return (
        <div className={cn('flex shrink-0 flex-wrap justify-center gap-1.5 px-6', compact ? 'pt-1.5' : 'pt-3')} role="radiogroup" aria-label="Talking to">
            {members.map((m) => (
                <RowButton
                    key={m.id}
                    type="button"
                    role="radio"
                    aria-checked={m.id === focus}
                    selected={m.id === focus}
                    onClick={() => onFocus(m.id)}
                    title={m.id === focus ? `Talking to ${m.name}` : `Talk to ${m.name}, or say “${m.name}, …”`}
                    className={cn('flex h-8 w-auto items-center gap-1.5 pl-1 pr-3 text-sm', m.id === focus ? 'font-medium' : 'text-muted-foreground')}
                >
                    <OrbFace id={m.id} name={m.name} className="size-6" />
                    {m.name}
                </RowButton>
            ))}
        </div>
    )
}

/** Mute and hang up. */
function Controls({ wide, started, muted, onMute, onHangUp, className }: { wide?: boolean; started: boolean; muted: boolean; onMute: () => void; onHangUp: () => void; className?: string }) {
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

type Item = { key: string; who: 'you' | 'agent'; text: string } | { key: string; who: 'answer'; question: string } | { key: string; who: 'notes'; notes: HuddleNote[] }

/** The words in order, what the talker did where it did it, and what is being said right now last. */
function itemsOf({ lines, notes, interim, saying, status }: Pick<HuddleStageProps, 'lines' | 'notes' | 'interim' | 'saying' | 'status'>): Item[] {
    const out: Item[] = []
    // What it did between two lines is one row of its own, apart from the words (2026-12-05).
    const notesAt = (from: number, to = from) => {
        const here = notes.filter((note) => note.at >= from && note.at <= to)
        if (here.length > 0) out.push({ key: here[0]!.id, who: 'notes', notes: here })
    }
    lines.forEach((l, i) => {
        notesAt(i)
        if (l.who === 'answer') out.push({ key: `l${i}`, who: 'answer', question: l.text.split(' — ')[0] ?? l.text })
        else out.push({ key: `l${i}`, who: l.who, text: l.text })
    })
    notesAt(lines.length, Infinity)
    const reply = [...lines].reverse().find((l) => l.who === 'agent')
    if (interim) out.push({ key: `l${lines.length}`, who: 'you', text: interim })
    // A quick line is heard but is not in the transcript, so it is only here while it sounds.
    else if (status === 'speaking' && saying && !reply?.text.includes(saying)) out.push({ key: 'saying', who: 'agent', text: saying })
    return out
}

const NOTE_ICONS = { added: ListPlus, edited: PencilLine, removed: ListX, lookup: Search, stopped: ListX } as const

/** The conversation: what is being said now is large, the rest fades behind it and scrolls. */
function Words(props: HuddleStageProps & { wide: boolean; compact: boolean }) {
    const { agentName, lines, notes, interim, saying, status, answered, wide, compact, onOpenThread } = props
    const all = useMemo(() => itemsOf({ lines, notes, interim, saying, status }), [lines, notes, interim, saying, status])
    const last = all.reduce((found, item, i) => (item.who === 'you' || item.who === 'agent' ? i : found), -1)
    // Over the open tasks there is room for what is being said now, and only that.
    const items = compact ? all.slice(last, last + 1) : all
    const current = compact ? 0 : last
    const scrollRef = useRef<HTMLDivElement>(null)
    const pinnedRef = useRef(true)
    const sizeRef = useRef('')
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (el && pinnedRef.current) el.scrollTop = el.scrollHeight
    }, [items, compact])
    // The box is resized as the tasks open; it stays on the newest words meanwhile.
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
                            {compact ? 'Start talking.' : <>Start talking: what got done,<br />what’s broken, and what’s next.</>}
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
                                <span className="sr-only">{item.who === 'you' ? 'You: ' : `${agentName}: `}</span>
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
    return <Icon aria-hidden="true" className={cn('size-3 shrink-0', kind === 'added' && 'text-[var(--huddle-accent)]')} />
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
