import { motion } from 'motion/react'
import type { HuddleSummary } from '@x/shared/dist/huddle.js'
import type { HuddleQuestionThread } from '@x/spaces-client/dist/huddle-ask.js'
import { Button } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { HuddleTitleBar } from '@/components/spaces/huddle-parts'
import { Started, type HuddleStartedItem } from '@/components/spaces/huddle-stage'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { cn } from '@/lib/utils'

// The wrap-up after the call (2026-12-21, Gagan: "bring back the wrap up screen we had before, this
// time just show a brief summary, whats tasks were handed off(no task approval or stuff, since we are
// doing it incall)"). The review screen that went on 2026-12-19 (#1781) had the recap and a task list
// to approve; this has the recap and what the call already started, to read and open. Nothing on it
// changes anything: the recap is posted and the work is under way before it shows.

export function HuddleWrapUp({ agentName, minutes, summary, items, onOpenThread, onDone }: {
    agentName: string
    minutes: number
    /** Null when it couldn't be written. */
    summary: HuddleSummary | null
    items: readonly HuddleStartedItem[]
    onOpenThread: (thread: HuddleQuestionThread) => void
    onDone: () => void
}) {
    const wide = useHuddleWide()
    const parts: Array<[string, string[]]> = summary ? [['Done', summary.done], ['Still broken', summary.broken], ['Asked for', summary.asked]] : []
    const shown = parts.filter(([, lines]) => lines.length > 0)
    const handed = items.length
    return (
        <>
            <HuddleTitleBar />
            <div className={cn('flex min-h-0 flex-1 flex-col overflow-y-auto', wide ? 'px-12 pt-6' : 'px-7 pt-2')}>
                <header>
                    <p className={cn('text-muted-foreground', wide ? 'text-base' : 'text-sm')}>
                        Huddle with {agentName} · {minutes} {minutes === 1 ? 'minute' : 'minutes'}
                    </p>
                    {/* Exception (kit/page): the huddle's hero title, 36–60px by design, not a page header. */}
                    <h1 className={cn('font-semibold', wide ? 'mt-2 text-6xl leading-[52px] tracking-[-0.04em]' : 'mt-1 text-4xl leading-9 tracking-[-0.03em]')}>
                        {handed === 0 ? 'Wrapped up' : `${handed} handed off`}
                    </h1>
                </header>
                {shown.length > 0
                    ? (
                        <motion.section aria-label="Summary" initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ duration: 0.3 }} className={cn('flex flex-col', wide ? 'mt-9 gap-6' : 'mt-4 gap-2.5')}>
                            {shown.map(([title, lines]) => (
                                <div key={title} className={cn(!wide && 'grid grid-cols-[92px_minmax(0,1fr)] gap-x-3 text-base leading-[21px]')}>
                                    <SectionTitle size="sm">{title}</SectionTitle>
                                    <ul className={cn('flex flex-col', wide ? 'mt-1 gap-1 text-lg leading-[25px]' : 'gap-0.5')}>
                                        {lines.map((l, i) => <li key={i}>{l}</li>)}
                                    </ul>
                                </div>
                            ))}
                        </motion.section>
                    )
                    : <p className={cn('text-muted-foreground', wide ? 'mt-9 text-lg' : 'mt-4 text-base')}>{summary ? 'Nothing to recap.' : 'Couldn’t write the summary.'}</p>}
                {handed > 0 && (
                    <section aria-label="Handed off" className={cn('flex min-h-0 flex-col', wide ? 'mt-10' : 'mt-6')}>
                        <SectionTitle size="sm">Handed off</SectionTitle>
                        <div className="mt-2 flex min-h-0 flex-col">
                            <Started items={[...items]} onOpenThread={onOpenThread} tooltip="Opens in the main window" />
                        </div>
                    </section>
                )}
            </div>
            <footer className={cn('flex shrink-0 justify-center px-7 pt-3', wide ? 'pb-[6vh]' : 'pb-7')}>
                <Button size="xl" pill className={wide ? 'w-[300px]' : 'w-full max-w-[344px]'} onClick={onDone}>Done</Button>
            </footer>
        </>
    )
}
