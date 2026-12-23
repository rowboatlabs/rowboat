import { Fragment } from 'react'
import { Check, ChevronDown, ListFilter } from 'lucide-react'
import { Button, TextButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { STREAM_FILTERS, setStreamFilter, useStreamFilter } from '@/lib/spaces-stream-filter'

/**
 * The picker for what every channel shows (2026-12-23, "my sessions" in
 * rowboat): in the web's top bar beside search, in the desktop's space
 * header beside its search. On, it reads as pressed and names the choice.
 */
export function StreamFilterPicker({ orgId }: { orgId: string }) {
    const filter = useStreamFilter(orgId)
    const current = STREAM_FILTERS.find((f) => f.value === filter) ?? STREAM_FILTERS[0]!
    const on = filter !== 'all'
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="sm" aria-label={`Show in every channel: ${current.label}`} aria-pressed={on || undefined}
                    tooltip={on ? undefined : 'What every channel shows'}>
                    <ListFilter aria-hidden />
                    {current.label}
                    <ChevronDown aria-hidden />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-56">
                <DropdownMenuLabel>Show in every channel</DropdownMenuLabel>
                {STREAM_FILTERS.map((f, i) => (
                    <Fragment key={f.value}>
                        {i === 1 && <DropdownMenuSeparator />}
                        <DropdownMenuItem onSelect={() => setStreamFilter(orgId, f.value)} aria-checked={f.value === filter} role="menuitemradio">
                            <span className="flex size-4 items-center justify-center">{f.value === filter && <Check aria-hidden className="size-3.5" />}</span>
                            <span className="flex flex-col">
                                <span>{f.label}</span>
                                <span className="text-xs text-muted-foreground">{f.hint}</span>
                            </span>
                        </DropdownMenuItem>
                    </Fragment>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/**
 * The strip above a channel's messages while a filter is on (2026-12-23):
 * says in words what is hidden, how many it shows, and the way back, so a
 * filtered channel never reads as a quiet one. Nothing at rest.
 */
export function StreamFilterStrip({ orgId, count }: { orgId: string; count: number }) {
    const filter = useStreamFilter(orgId)
    if (filter === 'all') return null
    return (
        <div role="status" aria-label="Channel filter"
            className="flex h-8 shrink-0 items-center gap-2 border-b border-border bg-selected px-3 text-sm">
            <span className="min-w-0 truncate text-foreground">
                <ListFilter aria-hidden className="mr-1.5 inline size-3.5 align-[-2px] text-ink-secondary" />
                Showing only {filter === 'mine' ? 'your sessions' : 'sessions'}
                <span className="text-muted-foreground tabular-nums"> · {count}</span>
            </span>
            <TextButton onClick={() => setStreamFilter(orgId, 'all')}>Show everything</TextButton>
        </div>
    )
}
