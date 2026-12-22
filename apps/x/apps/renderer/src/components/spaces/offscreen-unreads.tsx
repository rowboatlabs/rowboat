import { useEffect, useState, type RefObject } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { cn } from '@/lib/utils'
import { Button } from '@/components/kit/button'
import { offscreenUnreads, type Offscreen, type RailRow, type RailUnreadKind } from '@/lib/spaces-rail-offscreen'

/**
 * "More unreads" / "Unread mentions" pills on the rail's top and bottom edges
 * (2026-12-21, "shifting sidebar channel positions" in rowboat). Rows say
 * what they hold with `data-rail-unread`; this reads them on scroll, resize
 * and any change to the list, and a pill click scrolls the nearest one in.
 */
export function OffscreenUnreads({ scrollerRef }: { scrollerRef: RefObject<HTMLElement | null> }) {
    const [state, setState] = useState<Offscreen & { foot: number }>({ above: null, below: null, foot: 0 })
    useEffect(() => {
        const scroller = scrollerRef.current
        if (!scroller) return
        let frame = 0
        const measure = () => {
            frame = 0
            const box = scroller.getBoundingClientRect()
            const rows: RailRow[] = []
            for (const el of scroller.querySelectorAll<HTMLElement>('[data-rail-unread]')) {
                // A row inside a shut section (the archived list) is not there to scroll to.
                if (el.closest('[inert]')) continue
                const rect = el.getBoundingClientRect()
                if (rect.height === 0) continue
                const top = rect.top - box.top + scroller.scrollTop
                rows.push({ top, bottom: top + rect.height, kind: el.dataset.railUnread as RailUnreadKind })
            }
            // The pinned foot (Invite people) covers the bottom of the view: a row under it
            // is out of sight, and the bottom pill sits above it rather than on it.
            const foot = scroller.querySelector<HTMLElement>('[data-rail-foot]')?.offsetHeight ?? 0
            const next = { ...offscreenUnreads(rows, scroller.scrollTop, scroller.scrollTop + scroller.clientHeight - foot), foot }
            setState((prev) => (JSON.stringify(prev) === JSON.stringify(next) ? prev : next))
        }
        const schedule = () => { if (!frame) frame = requestAnimationFrame(measure) }
        measure()
        scroller.addEventListener('scroll', schedule, { passive: true })
        const resize = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(schedule)
        resize?.observe(scroller)
        const mutations = new MutationObserver(schedule)
        mutations.observe(scroller, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-rail-unread', 'data-open'] })
        return () => {
            if (frame) cancelAnimationFrame(frame)
            scroller.removeEventListener('scroll', schedule)
            resize?.disconnect()
            mutations.disconnect()
        }
    }, [scrollerRef])
    const scrollTo = (top: number) => scrollerRef.current?.scrollTo({ top, behavior: 'smooth' })
    return <>
        {state.above && <Pill edge="top" mention={state.above.mention} onClick={() => scrollTo(state.above!.target)} />}
        {state.below && <Pill edge="bottom" offset={state.foot} mention={state.below.mention} onClick={() => scrollTo(state.below!.target)} />}
    </>
}

function Pill({ edge, offset = 0, mention, onClick }: { edge: 'top' | 'bottom'; offset?: number; mention: boolean; onClick: () => void }) {
    const Arrow = edge === 'top' ? ArrowUp : ArrowDown
    // The kit's floating pill (overlay, as "jump to latest"); red when one is for you.
    return <Button size="xs" pill variant={mention ? 'destructive' : 'overlay'} onClick={onClick}
        style={edge === 'bottom' ? { bottom: offset + 6 } : undefined}
        className={cn('absolute left-1/2 z-10 -translate-x-1/2', edge === 'top' && 'top-1.5')}>
        <Arrow />
        {mention ? 'Unread mentions' : 'More unreads'}
    </Button>
}
