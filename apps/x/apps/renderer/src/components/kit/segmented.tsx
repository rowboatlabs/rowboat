import type { ComponentType, SVGProps } from 'react'
import { cn } from '@/lib/utils'

// The app's one segmented control (2026-12-08, "standardised components" in
// rowboat): one choice out of a few, side by side on the recessed track, the
// chosen one on a raised chip. It replaces the ones the app had built by
// hand: the Spaces pages' filters, the Tasks and Calendar views, the Agents
// filter, chat history, the Brain's modes, the Apps tabs, a list's layout,
// agent setup's routes, and the title bar's Spaces | Local.
// Each option is a toggle button (aria-pressed) in a labelled group. A count
// shows beside its label when there is one.

export interface SegmentedOption<T extends string> {
    value: T
    label: string
    count?: number
    /** Any SVG icon: Lucide's, or an inlined set such as the thread kinds' (lib/spaces-thread-kind.ts). */
    icon?: ComponentType<SVGProps<SVGSVGElement>>
    /** Where the product tour points (data-tour-id). */
    tourId?: string
}

export function Segmented<T extends string>({ label, value, options, onChange, size = 'md', className }: {
    /** What the choice is, for screen readers ("Show threads"). */
    label: string
    value: T
    options: ReadonlyArray<SegmentedOption<T>>
    onChange: (value: T) => void
    /** `sm` fits the window's title bar. */
    size?: 'sm' | 'md'
    className?: string
}) {
    return (
        <div role="group" aria-label={label} className={cn('inline-flex flex-wrap rounded-lg bg-muted p-0.5', className)}>
            {options.map((o) => {
                const on = value === o.value
                return (
                    <button
                        key={o.value}
                        type="button"
                        aria-pressed={on}
                        data-tour-id={o.tourId}
                        onClick={() => onChange(o.value)}
                        className={cn(
                            'inline-flex items-center gap-1.5 rounded-md px-3 text-sm transition-[color,background-color,box-shadow] duration-150',
                            size === 'sm' ? 'h-6' : 'h-7',
                            'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
                            on ? 'bg-chip font-medium text-foreground shadow-xs' : 'text-muted-foreground hover:text-foreground',
                        )}
                    >
                        {o.icon && <o.icon aria-hidden className="size-3.5" />}
                        {o.label}
                        {o.count !== undefined && o.count > 0 && <span className="tabular-nums text-muted-foreground">{o.count}</span>}
                    </button>
                )
            })}
        </div>
    )
}
