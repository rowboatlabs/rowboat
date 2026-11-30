import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Loader2, Plus, X as XIcon } from 'lucide-react'
import type { HuddleExtract, HuddleTask } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Button } from '@/components/ui/button'
import { HuddleTitleBar, KindPill } from '@/components/spaces/huddle-parts'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { thingsToDo } from '@/lib/huddle-words'
import { cn } from '@/lib/utils'

// The huddle's review (2026-11-24, docs/huddles.md; its own screen in the
// huddle window since 2026-11-25; redrawn 2026-12-01): what came of the call
// and the tasks, each approved, edited or dropped before anything is posted.
// In full view the two sit side by side.

/** `suggested`: picked out after the call, not agreed during it. */
export type HuddleDraft = HuddleTask & { key: number; approved: boolean; suggested?: boolean }

export function HuddleReview({ agentName, spaceName, minutes, summary, drafts, reading, onRetry, posting, onChange, onPost, onDiscard }: {
    agentName: string
    spaceName: string
    /** How long the call was. */
    minutes: number
    summary: HuddleExtract['summary']
    drafts: HuddleDraft[]
    /** The standup is still being read for the summary and anything missed, or couldn't be. */
    reading: 'reading' | 'failed' | null
    onRetry: () => void
    posting: boolean
    onChange: (drafts: HuddleDraft[]) => void
    onPost: (withTasks: boolean) => void
    onDiscard: () => void
}) {
    const wide = useHuddleWide()
    const [newTask, setNewTask] = useState('')
    const update = (key: number, patch: Partial<HuddleDraft>) => onChange(drafts.map((d) => (d.key === key ? { ...d, ...patch } : d)))
    const remove = (key: number) => onChange(drafts.filter((d) => d.key !== key))
    const addTask = () => {
        const title = newTask.trim()
        if (!title) return
        const key = drafts.reduce((max, d) => Math.max(max, d.key), -1) + 1
        onChange([...drafts, { key, kind: 'pr', title, detail: '', quote: '', asked: true, approved: true }])
        setNewTask('')
    }
    const approved = drafts.filter((d) => d.approved && d.title.trim())
    // Not agreed in the call, and not taken up here: offered under the list.
    const offered = drafts.filter((d) => d.suggested && !d.approved)
    const listed = drafts.filter((d) => !offered.includes(d))

    const head = (
        <header>
            <p className={cn('text-muted-foreground', wide ? 'text-sm' : 'text-[13px]')}>
                Huddle with {agentName} · {minutes} {minutes === 1 ? 'minute' : 'minutes'}
            </p>
            <h1 className={cn('font-semibold', wide ? 'mt-2 text-5xl leading-[52px] tracking-[-0.04em]' : 'mt-1 text-[30px] leading-9 tracking-[-0.03em]')}>{thingsToDo(approved.length)}</h1>
            {reading === 'reading' && (
                <div role="status" className={cn(wide ? 'mt-8 text-[17px]' : 'mt-3 text-sm')}>
                    <Shimmer duration={1.6}>Writing the summary and looking for anything missed…</Shimmer>
                </div>
            )}
            {reading === 'failed' && (
                <div role="alert" className="mt-4 flex items-center justify-between gap-4 text-sm text-muted-foreground">
                    {drafts.length > 0 ? 'Couldn’t write the summary. Your tasks are here, and can be approved without it.' : 'Couldn’t pick out the tasks. Nothing is lost; try again, or add them here.'}
                    <button type="button" onClick={onRetry} disabled={posting} className="h-9 shrink-0 rounded-full bg-muted px-4 font-medium text-foreground transition-colors hover:bg-[var(--huddle-pill)]">Try again</button>
                </div>
            )}
            <SummaryView summary={summary} wide={wide} />
        </header>
    )

    const tasks = (
        <section aria-label="Tasks" className="flex min-w-0 flex-col">
            <div className={cn('bg-card', wide ? 'rounded-3xl px-6' : 'rounded-[20px] px-[18px]')}>
                <AnimatePresence initial={false}>
                    {listed.map((d, i) => (
                        <motion.div
                            key={d.key}
                            layout="position"
                            initial={{ opacity: 0, y: 6 }}
                            animate={{ opacity: 1, y: 0 }}
                            exit={{ opacity: 0 }}
                            transition={{ duration: 0.24, ease: [0.32, 0.72, 0, 1] }}
                            data-testid="huddle-task"
                            className={cn('group flex items-start border-b', wide ? 'gap-4 py-[18px]' : 'gap-3.5 py-4')}
                        >
                            <button
                                type="button"
                                role="checkbox"
                                aria-checked={d.approved}
                                aria-label={`Approve task ${i + 1}`}
                                onClick={() => update(d.key, { approved: !d.approved })}
                                className={cn(
                                    'grid shrink-0 place-items-center rounded-full transition-colors active:scale-95', wide ? 'size-6' : 'size-[22px]',
                                    d.approved ? 'bg-[var(--huddle-accent)] text-[var(--huddle-accent-ink)]' : 'border-[1.5px] border-muted-foreground/60 hover:border-foreground',
                                )}
                            >
                                {d.approved && <Check className="size-3.5" strokeWidth={3.2} />}
                            </button>
                            <div className={cn('flex min-w-0 flex-1 flex-col gap-0.5 transition-opacity', !d.approved && 'opacity-50')}>
                                <textarea
                                    value={d.title}
                                    rows={1}
                                    onChange={(e) => update(d.key, { title: e.target.value.replace(/\n/g, ' ') })}
                                    onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.currentTarget.blur() } }}
                                    aria-label={`Task ${i + 1} title`}
                                    className={cn('field-sizing-content w-full resize-none rounded-sm bg-transparent font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40', wide ? 'text-[17px] leading-6' : 'text-[15px] leading-[21px]')}
                                />
                                <textarea
                                    value={d.detail}
                                    rows={1}
                                    onChange={(e) => update(d.key, { detail: e.target.value })}
                                    aria-label={`Task ${i + 1} detail`}
                                    placeholder="Add a note"
                                    className={cn('field-sizing-content w-full resize-none rounded-sm bg-transparent text-muted-foreground outline-none', !d.detail && 'hidden group-focus-within:block', 'placeholder:text-muted-foreground/70 focus-visible:ring-2 focus-visible:ring-ring/40', wide ? 'text-sm leading-5' : 'text-[13px] leading-[18px]')}
                                />
                                {(d.quote || d.suggested) && (
                                    <p className={cn('text-muted-foreground', wide ? 'text-sm leading-5' : 'text-[13px] leading-[18px]')}>
                                        {d.quote && `“${d.quote}”`}{d.quote && d.suggested && ' · '}{d.suggested && 'Suggested, not agreed in the call'}
                                    </p>
                                )}
                            </div>
                            <div className="flex shrink-0 items-center">
                                <KindPill n={i + 1} kind={d.kind} onChange={(kind) => update(d.key, { kind })} />
                                <button
                                    type="button"
                                    onClick={() => remove(d.key)}
                                    aria-label={`Remove task ${i + 1}`}
                                    title="Remove"
                                    className="-mr-2 grid h-[26px] w-8 place-items-center rounded-full text-muted-foreground transition-colors hover:text-foreground"
                                >
                                    <XIcon className="size-3.5" />
                                </button>
                            </div>
                        </motion.div>
                    ))}
                </AnimatePresence>
                <label className={cn('flex cursor-text items-center text-muted-foreground', wide ? 'h-[60px] gap-[19px] pl-[3px]' : 'h-[52px] gap-4 pl-[3px]')}>
                    <Plus className="size-4 shrink-0" strokeWidth={2.2} />
                    <input
                        value={newTask}
                        onChange={(e) => setNewTask(e.target.value)}
                        onKeyDown={(e) => { if (e.key === 'Enter' && !e.nativeEvent.isComposing) { e.preventDefault(); addTask() } }}
                        placeholder="Add a task"
                        aria-label="Add a task"
                        className={cn('min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground', wide ? 'text-[17px]' : 'text-[15px]')}
                    />
                </label>
            </div>
            {offered.length > 0 && (
                <div className={cn('mt-5', wide ? 'px-6' : 'px-[18px]')} role="group" aria-label="You may also want">
                    <p className={cn('text-muted-foreground', wide ? 'text-sm' : 'text-[13px]')}>You may also want</p>
                    {offered.map((d) => (
                        <div key={d.key} data-testid="huddle-suggestion" className="flex items-center gap-3">
                            <span className={cn('min-w-0 flex-1 truncate', wide ? 'text-[17px]' : 'text-[15px]')} title={d.quote ? `“${d.quote}”` : d.detail}>{d.title}</span>
                            <button type="button" onClick={() => update(d.key, { approved: true })} aria-label={`Add: ${d.title}`} className={cn('h-11 shrink-0 px-2 font-medium text-[var(--huddle-accent)] transition-opacity hover:opacity-75', wide ? 'text-[15px]' : 'text-sm')}>
                                Add
                            </button>
                        </div>
                    ))}
                </div>
            )}
        </section>
    )

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <HuddleTitleBar />
            <div className="min-h-0 flex-1 overflow-y-auto">
                {wide ? (
                    <div className="mx-auto grid max-w-[1200px] grid-cols-[minmax(0,5fr)_minmax(0,8fr)] items-start gap-x-[6vw] px-10 pb-10 pt-[6vh]">
                        {head}
                        {tasks}
                    </div>
                ) : (
                    <div className="flex flex-col gap-7 px-7 pb-6 pt-2">
                        <div className="px-3">{head}</div>
                        {tasks}
                    </div>
                )}
            </div>
            <footer className={cn('flex shrink-0 items-center gap-2', wide ? 'mx-auto w-full max-w-[1200px] px-10 pb-9 pt-4' : 'px-7 pb-7 pt-3')}>
                <Button variant="ghost" onClick={onDiscard} disabled={posting} className={cn('mr-auto h-12 rounded-full px-3 text-muted-foreground', wide && '-ml-3 text-[15px]')}>Discard</Button>
                <Button variant="ghost" onClick={() => onPost(false)} disabled={posting || reading !== null} className={cn('h-12 rounded-full px-4', wide && 'text-[15px]')}>Post summary only</Button>
                <Button
                    onClick={() => onPost(true)}
                    disabled={posting || reading === 'reading' || approved.length === 0}
                    title={`Posts to ${spaceName} and hands them to ${agentName}`}
                    className={cn('h-12 rounded-full px-6 text-[15px] font-semibold tracking-[-0.01em]', wide && 'h-[52px] px-8 text-base')}
                >
                    {posting && <Loader2 className="size-4 animate-spin" />}
                    Approve {approved.length} {approved.length === 1 ? 'task' : 'tasks'}
                </Button>
            </footer>
        </div>
    )
}

function SummaryView({ summary, wide }: { summary: HuddleExtract['summary']; wide: boolean }) {
    const parts: Array<[string, string[]]> = [['Done', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]]
    const shown = parts.filter(([, lines]) => lines.length > 0)
    if (shown.length === 0) return null
    return (
        <motion.section aria-label="Summary" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3 }} className={cn('flex flex-col', wide ? 'mt-9 gap-6' : 'mt-4 gap-2.5')}>
            {shown.map(([title, lines]) => (
                <div key={title} className={cn(!wide && 'grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 text-sm leading-[21px]')}>
                    <h2 className={cn('text-muted-foreground', wide && 'text-sm font-medium')}>{title}</h2>
                    <ul className={cn('flex flex-col', wide ? 'mt-1 gap-1 text-[17px] leading-[25px]' : 'gap-0.5')}>
                        {lines.map((l, i) => <li key={i}>{l}</li>)}
                    </ul>
                </div>
            ))}
        </motion.section>
    )
}
