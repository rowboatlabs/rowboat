import { useMemo } from 'react'
import { Check, Circle } from 'lucide-react'
import type { spaces } from '@x/shared'
import { huddleTaskStatuses, parseHuddleTasks } from '@/lib/huddle-tasks'
import { cn } from '@/lib/utils'

// Huddles phase 3 (2026-11-24, docs/huddles.md): under the message that handed
// a huddle's tasks to the agent, each task and whether it's done yet, with the
// link the agent gave. Read from the thread; nothing is stored.

export function HuddleTaskCard({ message, replies }: { message: spaces.Message; replies: readonly spaces.Message[] }) {
    const parsed = useMemo(() => parseHuddleTasks(message.body), [message.body])
    const statuses = useMemo(
        () => (parsed ? huddleTaskStatuses(parsed.tasks, parsed.agentId, replies, message.offset) : []),
        [parsed, replies, message.offset],
    )
    if (!parsed) return null
    const doneCount = statuses.filter((s) => s.done).length
    return (
        <section aria-label="Huddle tasks" className="mx-4 my-2 overflow-hidden rounded-xl border text-sm">
            <div className="border-b bg-muted/40 px-3 py-2 text-xs font-semibold text-muted-foreground">
                Tasks · {doneCount} of {statuses.length} done
            </div>
            <ul>
                {statuses.map((s) => (
                    <li key={s.n} className="flex items-start gap-2.5 border-b px-3 py-2 last:border-b-0" data-testid="huddle-task-status">
                        {s.done
                            ? <Check className="mt-0.5 size-4 shrink-0 text-green-600" aria-label="Done" />
                            : <Circle className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-label="To do" />}
                        <div className="min-w-0 flex-1">
                            <div className={cn('font-medium', s.done && 'text-muted-foreground')}>{s.title}</div>
                            {s.link && <a href={s.link} target="_blank" rel="noreferrer" className="text-xs text-blue-600 hover:underline">{s.link}</a>}
                        </div>
                        <span className="shrink-0 rounded px-1.5 py-0.5 text-[11px] font-semibold bg-muted">{s.kind === 'pr' ? 'PR' : 'Issue'}</span>
                    </li>
                ))}
            </ul>
        </section>
    )
}
