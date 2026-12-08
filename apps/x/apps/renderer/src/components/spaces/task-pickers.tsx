import { useMemo, useState } from 'react'
import { Check, ChevronDown, Plus, X } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { TaskStatusPill } from '@/components/spaces/task-card'
import { isDeparted, isRetiredAgent, memberLabel } from '@/lib/spaces-direct'
import { taskRefKey } from '@/lib/spaces-tasks'
import { cn } from '@/lib/utils'
import { SearchField } from '@/components/kit/search-field'

// The two things a task names (2026-12-01, "pods, org charts and tasks"): a
// member of the space, as its assignee or its reviewer, and other tasks, as
// the one it is part of or the ones it waits on. The new-task dialog and the
// task view pick them the same way.

/** One member of the space, or no one. People and agents are one list: a task is asked of either. */
export function MemberPicker({ orgId, members, value, onChange, label, placeholder = 'No one', clearLabel = 'No one', searchLabel = 'Search this space', disabled = false, exclude, className }: {
    orgId: string
    members: readonly spaces.Member[]
    value: string | undefined
    /** undefined clears it. */
    onChange: (memberId: string | undefined) => void
    /** What is being picked, for assistive tech: "Assignee". */
    label: string
    placeholder?: string
    /** The row that clears the choice; null leaves it out, for a pick that must name someone. */
    clearLabel?: string | null
    /** What the search box says it searches: a position's holder is picked from the whole org, not one space (2026-12-01). */
    searchLabel?: string
    disabled?: boolean
    /** A member who cannot be picked here: the one who already has it, in a hand-off. */
    exclude?: string
    className?: string
}) {
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const chosen = members.find((m) => m.id === value)
    const candidates = useMemo(() => {
        const q = query.trim().toLowerCase()
        // Someone who has left, or a retired agent, cannot be asked for anything.
        return members.filter((m) => m.id !== exclude && !isDeparted(m) && !isRetiredAgent(m) && (!q || m.displayName.toLowerCase().includes(q)))
    }, [members, query, exclude])
    const pick = (memberId: string | undefined) => { onChange(memberId); setOpen(false) }
    return (
        <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery('') }}>
            <PopoverTrigger asChild>
                <Button type="button" variant="outline" size="sm" aria-label={label} disabled={disabled}
                    className={cn('h-8 max-w-full justify-between gap-2 px-2 text-sm font-normal', className)}>
                    {value ? (
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                            <MemberAvatar orgId={orgId} avatarUrl={chosen?.avatarUrl} id={value} name={chosen ? memberLabel(chosen) : value} size="sm" agent={chosen?.kind === 'agent'} agentKind={chosen?.agentKind} />
                            <span className="truncate">{chosen ? memberLabel(chosen) : value}</span>
                        </span>
                    ) : <span className="truncate text-muted-foreground">{placeholder}</span>}
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 rounded-xl p-0">
                <div className="p-2">
                    <Input autoFocus value={query} placeholder={searchLabel} aria-label={searchLabel} className="h-8 text-base" onChange={(e) => setQuery(e.target.value)} />
                </div>
                <div role="listbox" aria-label={label} className="max-h-60 overflow-y-auto border-t border-border p-1.5">
                    {clearLabel !== null && !query.trim() && (
                        <button type="button" role="option" aria-selected={!value} onClick={() => pick(undefined)}
                            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base text-muted-foreground hover:bg-accent/60', !value && 'bg-accent')}>
                            <span className="flex-1">{clearLabel}</span>
                            {!value && <Check className="size-3.5" />}
                        </button>
                    )}
                    {candidates.length === 0 && <div className="px-2 py-5 text-center text-sm text-muted-foreground">No one matches.</div>}
                    {candidates.map((m) => (
                        <button key={m.id} type="button" role="option" aria-selected={m.id === value} onClick={() => pick(m.id)}
                            className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base hover:bg-accent/60', m.id === value && 'bg-accent')}>
                            <MemberAvatar orgId={orgId} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                            <span className="min-w-0 flex-1 truncate">{memberLabel(m)}</span>
                            {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                            {m.id === value && <Check className="size-3.5 shrink-0" />}
                        </button>
                    ))}
                </div>
            </PopoverContent>
        </Popover>
    )
}

/**
 * The tasks a task names, as chips, with a picker over this space's tasks.
 * One (`multiple` false: the task it is part of) or several (the ones it
 * waits on). A named task in another space, which an agent may have set,
 * is shown and can be taken off, but only this space's are offered: the
 * dialog knows no others.
 */
export function TaskRefPicker({ tasks, refs, value, onChange, multiple, label, addLabel, exclude, disabled = false, onOpenTask }: {
    /** The space's tasks, to pick from. */
    tasks: readonly spaces.Task[]
    /** What the reader may know of tasks named already. */
    refs: readonly spaces.TaskRefInfo[]
    value: readonly spaces.TaskRef[]
    onChange: (next: spaces.TaskRef[]) => void
    multiple: boolean
    label: string
    addLabel: string
    /** A task that cannot be named: the task itself. */
    exclude?: string
    disabled?: boolean
    /** Makes each chip a link to its task. */
    onOpenTask?: (ref: spaces.TaskRef) => void
}) {
    const [open, setOpen] = useState(false)
    const [query, setQuery] = useState('')
    const known = useMemo(() => new Map(refs.map((r) => [taskRefKey(r), r])), [refs])
    const chosen = new Set(value.map(taskRefKey))
    const candidates = useMemo(() => {
        const q = query.trim().toLowerCase()
        return tasks.filter((t) => t.id !== exclude && (!q || t.title.toLowerCase().includes(q))).slice(0, 50)
    }, [tasks, query, exclude])
    const toggle = (task: spaces.Task) => {
        const ref = { spaceId: task.spaceId, taskId: task.id }
        if (!multiple) { onChange(chosen.has(taskRefKey(ref)) ? [] : [ref]); setOpen(false); return }
        onChange(chosen.has(taskRefKey(ref)) ? value.filter((v) => taskRefKey(v) !== taskRefKey(ref)) : [...value, ref])
    }
    return (
        <div role="group" aria-label={label} className="flex min-w-0 flex-wrap items-center gap-1.5">
            {value.map((ref) => {
                const info = known.get(taskRefKey(ref))
                const title = info?.title ?? 'A task you can’t see'
                return (
                    <span key={taskRefKey(ref)} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 pl-2.5 pr-1 text-sm">
                        {info?.status && <span aria-hidden="true" className="space-task-dot" data-status={info.status} />}
                        {onOpenTask && info?.title
                            ? <button type="button" className="truncate hover:underline" onClick={() => onOpenTask(ref)}>{title}</button>
                            : <span className={cn('truncate', !info?.title && 'text-muted-foreground')}>{title}</span>}
                        {!disabled && (
                            <button type="button" aria-label={`Remove ${title}`} onClick={() => onChange(value.filter((v) => taskRefKey(v) !== taskRefKey(ref)))}
                                className="inline-flex size-5 shrink-0 items-center justify-center rounded-full text-muted-foreground hover:bg-accent hover:text-foreground">
                                <X className="size-3" />
                            </button>
                        )}
                    </span>
                )
            })}
            {disabled && value.length === 0 && <span className="text-sm text-muted-foreground">None</span>}
            {!disabled && (multiple || value.length === 0) && (
                <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery('') }}>
                    <PopoverTrigger asChild>
                        <Button type="button" variant="outline" size="sm" className="h-7 gap-1 rounded-full px-2.5 text-sm font-normal text-muted-foreground">
                            <Plus className="size-3.5" />{addLabel}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-80 rounded-xl p-0">
                        <div className="p-2">
                            <SearchField autoFocus value={query} placeholder="Search this space’s tasks" onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                        </div>
                        <div role="listbox" aria-multiselectable={multiple} aria-label={label} className="max-h-60 overflow-y-auto border-t border-border p-1.5">
                            {candidates.length === 0 && <div className="px-2 py-5 text-center text-sm text-muted-foreground">{tasks.length <= (exclude ? 1 : 0) ? 'No other tasks in this space yet.' : 'No task matches.'}</div>}
                            {candidates.map((t) => {
                                const on = chosen.has(taskRefKey({ spaceId: t.spaceId, taskId: t.id }))
                                return (
                                    <button key={t.id} type="button" role="option" aria-selected={on} onClick={() => toggle(t)}
                                        className={cn('flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-base hover:bg-accent/60', on && 'bg-accent')}>
                                        <span className="min-w-0 flex-1 truncate">{t.title}</span>
                                        <TaskStatusPill status={t.status} className="h-5 border-0 bg-transparent px-0 text-xs text-muted-foreground" />
                                        {on && <Check className="size-3.5 shrink-0" />}
                                    </button>
                                )
                            })}
                        </div>
                    </PopoverContent>
                </Popover>
            )}
        </div>
    )
}
