import { useLayoutEffect, useState, type ReactNode, type RefObject } from 'react'
import { cn } from '@/lib/utils'

// The segmented control's parts (kit/segmented.tsx says why there is one look),
// for a control that must lay out its own items: a space's view switcher, which
// folds its tabs into More as the header narrows.

export type SegmentedSize = 'sm' | 'md'

/** The recessed track the items sit on. */
export function segmentedTrack(className?: string) {
    return cn('relative inline-flex flex-wrap rounded-lg bg-muted p-0.5', className)
}

/** One item. Until the chip is placed (no layout yet), the chosen item wears it itself. */
export function segmentedItem({ on, size = 'md' }: { on: boolean; size?: SegmentedSize }, className?: string) {
    return cn(
        'relative z-[1] inline-flex items-center gap-1.5 whitespace-nowrap rounded-md px-3 text-sm transition-[color,background-color,box-shadow] duration-150',
        size === 'sm' ? 'h-6' : 'h-7',
        'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-ring',
        on ? 'font-medium text-foreground' : 'text-muted-foreground hover:text-foreground',
        on && 'bg-chip shadow-xs ring-1 ring-border group-data-[sliding]/segmented:bg-transparent group-data-[sliding]/segmented:shadow-none group-data-[sliding]/segmented:ring-0',
        className,
    )
}

/**
 * The chip under the chosen item ([data-on="true"] in `track`), measured from
 * it so a count that comes and goes resizes it too. It slides only after the
 * first paint: a control should not glide in from the left as a page opens.
 * Put `sliding` on the track as `data-sliding` and render `chip` inside it.
 */
export function useSegmentedChip(track: RefObject<HTMLElement | null>, key: unknown): { chip: ReactNode; sliding: boolean } {
    const [box, setBox] = useState<{ x: number; y: number; width: number; height: number } | null>(null)
    const [animate, setAnimate] = useState(false)
    useLayoutEffect(() => {
        const list = track.current
        if (!list) return
        const measure = () => {
            const on = list.querySelector<HTMLElement>(':scope > [data-on="true"]')
            const next = on && on.offsetWidth > 0 ? { x: on.offsetLeft, y: on.offsetTop, width: on.offsetWidth, height: on.offsetHeight } : null
            setBox((prev) => (prev && next && prev.x === next.x && prev.y === next.y && prev.width === next.width && prev.height === next.height ? prev : next))
        }
        measure()
        const frame = requestAnimationFrame(() => setAnimate(true))
        if (typeof ResizeObserver === 'undefined') return () => cancelAnimationFrame(frame)
        const observer = new ResizeObserver(measure)
        observer.observe(list)
        for (const child of Array.from(list.children)) observer.observe(child)
        return () => { cancelAnimationFrame(frame); observer.disconnect() }
    }, [track, key])
    const chip = box && (
        <span aria-hidden="true" data-slot="segmented-chip"
            className={cn('pointer-events-none absolute top-0 left-0 rounded-md bg-chip shadow-xs ring-1 ring-border',
                animate && 'transition-[transform,width,height] duration-[260ms] ease-[cubic-bezier(.2,.8,.2,1)] motion-reduce:transition-none')}
            style={{ transform: `translate(${box.x}px, ${box.y}px)`, width: box.width, height: box.height }} />
    )
    return { chip, sliding: box !== null }
}

