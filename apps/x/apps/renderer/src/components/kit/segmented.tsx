import { useRef, type ComponentType, type SVGProps } from 'react'
import { cn } from '@/lib/utils'
import { segmentedItem, segmentedTrack, useSegmentedChip, type SegmentedSize } from '@/components/kit/segmented-parts'

// The app's one segmented control (2026-12-08, "standardised components" in
// rowboat): one choice out of a few, side by side on the recessed track, the
// chosen one on a raised chip. It replaces the ones the app had built by
// hand: the Spaces pages' filters, the Tasks and Calendar views, the Agents
// filter, chat history, the Brain's modes, the Apps tabs, a list's layout,
// agent setup's routes, and the title bar's Spaces | Local.
// Each option is a toggle button (aria-pressed) in a labelled group. A count
// shows beside its label when there is one.
//
// One look (2026-12-12, "controls" in rowboat): a space's view switcher
// (Messages, Threads, Files…) drew its own track and chip in a stylesheet, so
// on Threads or Tasks two differently drawn bars sat one above the other. It
// now builds from these parts, as Segmented does: segmentedTrack and
// segmentedItem, and the chip that slides to the chosen one (useSegmentedChip).

export interface SegmentedOption<T extends string> {
    value: T
    label: string
    count?: number
    /** Any SVG icon: Lucide's, or an inlined set such as the thread kinds' (lib/spaces-thread-kind.ts). */
    icon?: ComponentType<SVGProps<SVGSVGElement>>
    /** Where the product tour points (data-tour-id). */
    tourId?: string
}

export function Segmented<T extends string>({ label, value, options, onChange, size = 'md', iconOnly = false, className }: {
    /** What the choice is, for screen readers ("Show threads"). */
    label: string
    value: T
    options: ReadonlyArray<SegmentedOption<T>>
    onChange: (value: T) => void
    /** `sm` fits the window's title bar. */
    size?: SegmentedSize
    /** Icons alone, each named for a screen reader and on hover (2026-12-21, the Files view's grid and list). */
    iconOnly?: boolean
    className?: string
}) {
    const track = useRef<HTMLDivElement>(null)
    const { chip, sliding } = useSegmentedChip(track, `${value}|${options.length}`)
    return (
        <div ref={track} role="group" aria-label={label} data-sliding={sliding || undefined} className={segmentedTrack(cn('group/segmented', className))}>
            {chip}
            {options.map((o) => {
                const on = value === o.value
                return (
                    <button
                        key={o.value}
                        type="button"
                        aria-pressed={on}
                        aria-label={iconOnly ? o.label : undefined}
                        title={iconOnly ? o.label : undefined}
                        data-on={on}
                        data-tour-id={o.tourId}
                        onClick={() => onChange(o.value)}
                        className={segmentedItem({ on, size }, iconOnly ? 'px-2' : undefined)}
                    >
                        {o.icon && <o.icon aria-hidden className="size-3.5" />}
                        {!iconOnly && o.label}
                        {o.count !== undefined && o.count > 0 && <span className="tabular-nums text-muted-foreground">{o.count}</span>}
                    </button>
                )
            })}
        </div>
    )
}
