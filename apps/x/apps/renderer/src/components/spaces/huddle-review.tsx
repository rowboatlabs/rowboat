import { useState } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Loader2, Plus, X as XIcon } from 'lucide-react'
import type { HuddleExtract, HuddleTask } from '@x/shared/dist/huddle.js'
import { Shimmer } from '@/components/ai-elements/shimmer'
import { Button } from '@/components/ui/button'
import { Segmented } from '@/components/spaces/atoms'
import { HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { cn } from '@/lib/utils'

// The huddle's review (2026-11-24, docs/huddles.md; its own screen in the
// huddle window since 2026-11-25): the summary, then the tasks the extractor
// picked out, each approved, edited or dropped before anything is posted.

/** `suggested`: picked out after the call, not agreed during it. */
export type HuddleDraft = HuddleTask & { key: number; approved: boolean; suggested?: boolean }

export function HuddleReview({ agentName, spaceName, summary, drafts, reading, onRetry, posting, onChange, onPost, onDiscard }: {
    agentName: string
    spaceName: string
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

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <HuddleTitleBar title="Review" detail={spaceName} divided />
            <div className="min-h-0 flex-1 overflow-y-auto">
                <div className="mx-auto flex max-w-xl flex-col gap-6 px-6 py-6">
                    <header>
                        <h1 className="text-lg font-semibold tracking-tight">What {agentName} picked up</h1>
                        <p className="mt-1 text-[13px] leading-relaxed text-muted-foreground">
                            Approved tasks go to {agentName} in a Huddle thread in {spaceName}. It works through them one at a time.
                        </p>
                    </header>

                    {reading === 'reading' && (
                        <div role="status" className="rounded-xl bg-muted/50 p-4">
                            <Shimmer className="text-[13px]" duration={1.6}>Writing the summary and looking for anything missed…</Shimmer>
                        </div>
                    )}
                    {reading === 'failed' && (
                        <div role="alert" className="flex items-center justify-between gap-3 rounded-xl bg-muted/50 p-4 text-[13px] text-muted-foreground">
                            Couldn’t write the summary. Your tasks are here, and can be approved without it.
                            <Button size="sm" variant="outline" onClick={onRetry} disabled={posting}>Try again</Button>
                        </div>
                    )}
                    <SummaryView summary={summary} />

                    <section aria-label="Tasks" className="flex flex-col gap-2">
                        <div className="flex items-baseline justify-between">
                            <h2 className="text-[11px] font-medium uppercase tracking-wider text-muted-foreground">Tasks</h2>
                            {drafts.length > 0 && <span className="text-xs text-muted-foreground">{approved.length} of {drafts.length} approved</span>}
                        </div>
                        {drafts.length === 0 && (
                            <p className="rounded-lg border border-dashed px-4 py-6 text-center text-[13px] text-muted-foreground">
                                Nothing to do came out of this one. Add a task below, or post the summary on its own.
                            </p>
                        )}
                        <AnimatePresence initial={false}>
                            {drafts.map((d, i) => (
                                <motion.div
                                    key={d.key}
                                    layout
                                    initial={{ opacity: 0, y: 6 }}
                                    animate={{ opacity: 1, y: 0 }}
                                    exit={{ opacity: 0, height: 0, marginTop: -8 }}
                                    transition={{ duration: 0.18 }}
                                    data-testid="huddle-task"
                                    className={cn(
                                        'group flex gap-3 rounded-xl border bg-card p-3.5 transition-opacity',
                                        !d.approved && 'opacity-50',
                                    )}
                                >
                                    <button
                                        type="button"
                                        role="checkbox"
                                        aria-checked={d.approved}
                                        aria-label={`Approve task ${i + 1}`}
                                        onClick={() => update(d.key, { approved: !d.approved })}
                                        className={cn(
                                            'mt-0.5 grid size-[18px] shrink-0 place-items-center rounded-[5px] border transition-colors',
                                            d.approved ? 'border-foreground bg-foreground text-background' : 'border-muted-foreground/50 hover:border-foreground',
                                        )}
                                    >
                                        {d.approved && <Check className="size-3" strokeWidth={3} />}
                                    </button>
                                    <div className="flex min-w-0 flex-1 flex-col gap-1">
                                        <input
                                            value={d.title}
                                            onChange={(e) => update(d.key, { title: e.target.value })}
                                            aria-label={`Task ${i + 1} title`}
                                            className="min-w-0 rounded-sm bg-transparent text-sm font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/40"
                                        />
                                        <textarea
                                            value={d.detail}
                                            onChange={(e) => update(d.key, { detail: e.target.value })}
                                            aria-label={`Task ${i + 1} detail`}
                                            placeholder="What to do"
                                            rows={2}
                                            className="resize-none rounded-sm bg-transparent text-[13px] leading-relaxed text-muted-foreground outline-none placeholder:text-muted-foreground/60 focus-visible:ring-2 focus-visible:ring-ring/40"
                                        />
                                        {d.suggested && <span className="w-fit rounded-full border px-2 py-0.5 text-[11px] text-muted-foreground">Suggested · not agreed in the call</span>}
                                        {d.quote && (
                                            <p className="border-l-2 border-border pl-2.5 text-xs italic leading-relaxed text-muted-foreground">
                                                “{d.quote}”{d.asked && <span className="not-italic"> · you asked for this</span>}
                                            </p>
                                        )}
                                    </div>
                                    <div className="flex shrink-0 flex-col items-end gap-2">
                                        <div aria-label={`Task ${i + 1} kind`} role="group">
                                            <Segmented
                                                size="sm"
                                                value={d.kind}
                                                options={[{ value: 'pr', label: 'PR' }, { value: 'issue', label: 'Issue' }]}
                                                onChange={(kind) => update(d.key, { kind })}
                                            />
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => remove(d.key)}
                                            aria-label={`Remove task ${i + 1}`}
                                            title="Remove"
                                            className="grid size-7 place-items-center rounded-md text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                                        >
                                            <XIcon className="size-3.5" />
                                        </button>
                                    </div>
                                </motion.div>
                            ))}
                        </AnimatePresence>
                        <label className="flex items-center gap-2.5 rounded-xl border border-dashed px-3.5 transition-colors focus-within:border-foreground/40">
                            <Plus className="size-4 shrink-0 text-muted-foreground" />
                            <input
                                value={newTask}
                                onChange={(e) => setNewTask(e.target.value)}
                                onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); addTask() } }}
                                placeholder={`Add a task ${agentName} missed`}
                                aria-label="Add a task"
                                className="h-11 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
                            />
                        </label>
                    </section>
                </div>
            </div>

            <footer className="flex shrink-0 items-center gap-2 border-t border-border/60 px-6 py-3">
                <Button variant="ghost" onClick={onDiscard} disabled={posting} className="mr-auto text-muted-foreground">Discard</Button>
                <Button variant="outline" onClick={() => onPost(false)} disabled={posting || reading !== null}>Post summary only</Button>
                <Button onClick={() => onPost(true)} disabled={posting || reading === 'reading' || approved.length === 0}>
                    {posting && <Loader2 className="size-4 animate-spin" />}
                    Approve {approved.length} {approved.length === 1 ? 'task' : 'tasks'}
                </Button>
            </footer>
        </div>
    )
}

function SummaryView({ summary }: { summary: HuddleExtract['summary'] }) {
    const parts: Array<[string, string[]]> = [['Done', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]]
    const shown = parts.filter(([, lines]) => lines.length > 0)
    if (shown.length === 0) return null
    return (
        <section aria-label="Summary" className="flex flex-col gap-4 rounded-xl bg-muted/50 p-4">
            {shown.map(([heading, lines]) => (
                <div key={heading}>
                    <h2 className="mb-1.5 text-[11px] font-medium uppercase tracking-wider text-muted-foreground">{heading}</h2>
                    <ul className="flex flex-col gap-1">
                        {lines.map((l, i) => (
                            <li key={i} className="flex gap-2 text-[13px] leading-relaxed">
                                <span className="mt-[9px] size-1 shrink-0 rounded-full bg-muted-foreground/60" aria-hidden="true" />
                                {l}
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </section>
    )
}
