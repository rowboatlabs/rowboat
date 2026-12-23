import { Fragment } from 'react'
import { Check, ChevronDown, ListFilter } from 'lucide-react'
import { Button, TextButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { STREAM_FILTERS, type StreamFilter } from '@/lib/spaces-stream-filter'
import { cn } from '@/lib/utils'

/**
 * The slim strip above a channel's messages (2026-12-23, "my sessions" in
 * rowboat). At rest it is only the picker, quiet at the right. With a filter
 * on, the whole strip tints and says in words what is hidden, how many it
 * shows, and offers the way back, so a filtered channel never reads as a
 * quiet one.
 */
export function StreamFilterBar({ filter, onChange, count }: { filter: StreamFilter; onChange: (next: StreamFilter) => void; count: number }) {
    const current = STREAM_FILTERS.find((f) => f.value === filter) ?? STREAM_FILTERS[0]!
    const on = filter !== 'all'
    return (
        <div role="region" aria-label="Channel filter"
            className={cn('flex h-8 shrink-0 items-center gap-2 px-3 text-sm', on ? 'border-b border-border bg-selected' : '')}>
            {on && (
                <span role="status" className="min-w-0 truncate text-foreground">
                    <ListFilter aria-hidden className="mr-1.5 inline size-3.5 align-[-2px] text-ink-secondary" />
                    Showing only {filter === 'mine' ? 'your sessions' : 'sessions'}
                    <span className="text-muted-foreground tabular-nums"> · {count}</span>
                </span>
            )}
            {on && <TextButton onClick={() => onChange('all')}>Show everything</TextButton>}
            <span className="flex-1" />
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <Button variant="ghost" size="xs" aria-label={`Show: ${current.label}`} aria-pressed={on || undefined}>
                        {!on && <ListFilter aria-hidden />}
                        {current.label}
                        <ChevronDown aria-hidden />
                    </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="min-w-56">
                    <DropdownMenuLabel>Show in this channel</DropdownMenuLabel>
                    {STREAM_FILTERS.map((f, i) => (
                        <Fragment key={f.value}>
                            {i === 1 && <DropdownMenuSeparator />}
                            <DropdownMenuItem onSelect={() => onChange(f.value)} aria-checked={f.value === filter} role="menuitemradio">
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
        </div>
    )
}
