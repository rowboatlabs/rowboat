import { useMemo, useState } from 'react'
import { Check, ChevronDown, Plus, X } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/kit/command'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { AgentBadge, MemberAvatar } from '@/components/spaces/atoms'
import { TaskStatusPill } from '@/components/spaces/task-card'
import { isDeparted, isRetiredAgent, memberLabel } from '@/lib/spaces-direct'
import { taskRefKey } from '@/lib/spaces-tasks'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// The two things a task names (2026-12-01, "pods, org charts and tasks"): a
// member of the space, as its assignee or its reviewer, and other tasks, as
// the one it is part of or the ones it waits on. The new-task dialog and the
// task view pick them the same way.

/** One member of the space, or no one. People and agents are one list: a task is asked of either. */
export function MemberPicker({ orgId, members, value, onChange, label, placeholder, clearLabel, searchLabel, disabled = false, exclude, className }: {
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
    const { t } = useI18n()
    const resolvedPlaceholder = placeholder ?? t('picker.noOne')
    const resolvedClearLabel = clearLabel === undefined ? t('picker.noOne') : clearLabel
    const resolvedSearchLabel = searchLabel ?? t('picker.searchSpace')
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
                <Button type="button" variant="outline" aria-label={label} disabled={disabled}
                    className={cn('max-w-full justify-between', className)}>
                    {value ? (
                        <span className="inline-flex min-w-0 items-center gap-1.5">
                            <MemberAvatar orgId={orgId} avatarUrl={chosen?.avatarUrl} id={value} name={chosen ? memberLabel(chosen) : value} size="sm" agent={chosen?.kind === 'agent'} agentKind={chosen?.agentKind} />
                            <span className="truncate">{chosen ? memberLabel(chosen) : value}</span>
                        </span>
                    ) : <span className="truncate text-muted-foreground">{resolvedPlaceholder}</span>}
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                </Button>
            </PopoverTrigger>
            <PopoverContent align="start" className="w-72 rounded-xl p-0">
                {/* The kit's Command (2026-12-08): arrow keys move through the list and Enter picks, as in every other picker. */}
                <Command shouldFilter={false} label={label}>
                    <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder={resolvedSearchLabel} aria-label={resolvedSearchLabel} />
                    <CommandList label={label} className="max-h-60 p-1.5">
                        <CommandEmpty>{t('picker.noOneMatches')}</CommandEmpty>
                        {resolvedClearLabel !== null && !query.trim() && (
                            <CommandItem value="__clear" aria-checked={!value} onSelect={() => pick(undefined)} className="gap-2 text-base text-muted-foreground">
                                <span className="flex-1">{resolvedClearLabel}</span>
                                {!value && <Check className="size-3.5" />}
                            </CommandItem>
                        )}
                        {candidates.map((m) => (
                            <CommandItem key={m.id} value={m.id} aria-checked={m.id === value} onSelect={() => pick(m.id)} className="gap-2 text-base">
                                <MemberAvatar orgId={orgId} avatarUrl={m.avatarUrl} id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} />
                                <span className="min-w-0 flex-1 truncate">{memberLabel(m)}</span>
                                {m.kind === 'agent' && <AgentBadge agentKind={m.agentKind} agentConnection={m.agentConnection} />}
                                {m.id === value && <Check className="size-3.5 shrink-0" />}
                            </CommandItem>
                        ))}
                    </CommandList>
                </Command>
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
    const { t } = useI18n()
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
                const title = info?.title ?? t('picker.hiddenTask')
                return (
                    <span key={taskRefKey(ref)} className="inline-flex h-7 max-w-full items-center gap-1.5 rounded-full border border-border bg-muted/50 pl-2.5 pr-1 text-sm">
                        {info?.status && <span aria-hidden="true" className="space-task-dot" data-status={info.status} />}
                        {onOpenTask && info?.title
                            ? <TextButton type="button" variant="inherit" className="truncate" onClick={() => onOpenTask(ref)}>{title}</TextButton>
                            : <span className={cn('truncate', !info?.title && 'text-muted-foreground')}>{title}</span>}
                        {!disabled && (
                            <IconButton type="button" size="xs" round label={t('picker.removeItem', { title })} onClick={() => onChange(value.filter((v) => taskRefKey(v) !== taskRefKey(ref)))}>
                                <X />
                            </IconButton>
                        )}
                    </span>
                )
            })}
            {disabled && value.length === 0 && <span className="text-sm text-muted-foreground">{t('common.none')}</span>}
            {!disabled && (multiple || value.length === 0) && (
                <Popover open={open} onOpenChange={(next) => { setOpen(next); if (!next) setQuery('') }}>
                    <PopoverTrigger asChild>
                        <Button type="button" variant="outline" size="sm" pill>
                            <Plus className="size-3.5" />{addLabel}
                        </Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-80 rounded-xl p-0">
                        {/* The kit's Command (2026-12-08): arrow keys move through the list and Enter picks, as in every other picker. */}
                        <Command shouldFilter={false} label={label}>
                            <CommandInput autoFocus value={query} onValueChange={setQuery} placeholder={t('picker.searchSpaceTasks')} aria-label={t('picker.searchSpaceTasks')} />
                            <CommandList label={label} aria-multiselectable={multiple} className="max-h-60 p-1.5">
                                <CommandEmpty>{tasks.length <= (exclude ? 1 : 0) ? t('picker.noOtherTasks') : t('picker.noTaskMatches')}</CommandEmpty>
                                {candidates.map((t) => {
                                    const on = chosen.has(taskRefKey({ spaceId: t.spaceId, taskId: t.id }))
                                    return (
                                        <CommandItem key={t.id} value={t.id} aria-checked={on} onSelect={() => toggle(t)} className="gap-2 text-base">
                                            <span className="min-w-0 flex-1 truncate">{t.title}</span>
                                            <TaskStatusPill status={t.status} plain />
                                            {on && <Check className="size-3.5 shrink-0" />}
                                        </CommandItem>
                                    )
                                })}
                            </CommandList>
                        </Command>
                    </PopoverContent>
                </Popover>
            )}
        </div>
    )
}
