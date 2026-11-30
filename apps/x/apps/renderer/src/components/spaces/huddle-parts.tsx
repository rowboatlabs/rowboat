import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import { Maximize2, Minimize2 } from 'lucide-react'
import { useHuddleWide } from '@/hooks/use-huddle-wide'
import { cn } from '@/lib/utils'

// The huddle window's shared pieces (2026-11-25, the user: "clean, minimal
// animations … make it look professional"; redrawn 2026-12-01 from the
// design canvas, around the orb in huddle-orb.tsx).

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

/** The window's title bar: room for the traffic lights, and controls on the right. */
export function HuddleTitleBar({ title, right, className }: { title?: string; right?: ReactNode; className?: string }) {
    return (
        <header style={drag} className={cn('flex h-12 shrink-0 items-center gap-1 pl-[86px] pr-2 select-none', className)}>
            <div className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">{title}</div>
            {right && <div style={noDrag} className="flex shrink-0 items-center gap-1">{right}</div>}
            <ExpandButton />
        </header>
    )
}

/** Full view and back (2026-11-25): main maximizes the window; the layout follows its width. */
function ExpandButton() {
    const wide = useHuddleWide()
    const label = wide ? 'Exit full view' : 'Full view'
    return (
        <button
            type="button"
            style={noDrag}
            onClick={() => void window.ipc.invoke('huddle:setExpanded', { expanded: !wide }).catch(() => {})}
            aria-label={label}
            title={label}
            className="grid size-9 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
        >
            {wide ? <Minimize2 className="size-4" /> : <Maximize2 className="size-3.5" />}
        </button>
    )
}

/** A line of status that crossfades when it changes. */
export function HuddleStatus({ children, id, className }: { children: ReactNode; id: string; className?: string }) {
    return (
        <div className={cn('relative text-muted-foreground', className)} role="status" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
                <motion.div
                    key={id}
                    initial={{ opacity: 0 }}
                    animate={{ opacity: 1 }}
                    exit={{ opacity: 0 }}
                    transition={{ duration: 0.14, ease: 'easeOut' }}
                >
                    {children}
                </motion.div>
            </AnimatePresence>
        </div>
    )
}

/** PR or issue: one button that switches. */
export function KindPill({ kind, n, onChange, className }: { kind: 'pr' | 'issue'; n: number; onChange: (kind: 'pr' | 'issue') => void; className?: string }) {
    const other = kind === 'pr' ? 'issue' : 'pr'
    return (
        <button
            type="button"
            onClick={() => onChange(other)}
            aria-label={`Task ${n} kind: ${kind === 'pr' ? 'PR' : 'Issue'}`}
            title={`Switch to ${other === 'pr' ? 'a PR' : 'an issue'}`}
            className={cn('h-[26px] shrink-0 rounded-full bg-[var(--huddle-pill)] px-2.5 text-xs transition-opacity hover:opacity-75 active:scale-95', className)}
        >
            {kind === 'pr' ? 'PR' : 'Issue'}
        </button>
    )
}

/** Fades a step of the window in as it replaces the last one. */
export function HuddleStep({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
    return (
        <motion.div
            key={id}
            className={cn('flex min-h-0 flex-1 flex-col', className)}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1 }}
            transition={{ duration: 0.28, ease: [0.2, 0.7, 0.2, 1] }}
        >
            {children}
        </motion.div>
    )
}
