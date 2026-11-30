import type { CSSProperties, ReactNode } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { avatarColorClass, initials } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'

// The huddle window's shared pieces (2026-11-25, the user: "clean, minimal
// animations … make it look professional"): the title bar the window drags
// by, and the agent's face, which breathes while it speaks.

const drag = { WebkitAppRegion: 'drag' } as CSSProperties
const noDrag = { WebkitAppRegion: 'no-drag' } as CSSProperties

/** The window's title bar: room for the traffic lights, a title, and controls on the right. */
export function HuddleTitleBar({ title, detail, right, divided }: { title: string; detail?: string; right?: ReactNode; divided?: boolean }) {
    return (
        <header style={drag} className={cn('flex h-12 shrink-0 items-center gap-3 pl-[86px] pr-4 select-none', divided && 'border-b border-border/60')}>
            <div className="min-w-0 flex-1 truncate text-[13px]">
                <span className="font-medium text-foreground">{title}</span>
                {detail && <span className="text-muted-foreground"> · {detail}</span>}
            </div>
            {right && <div style={noDrag} className="flex shrink-0 items-center gap-2">{right}</div>}
        </header>
    )
}

export type FaceState = 'idle' | 'listening' | 'thinking' | 'speaking'

/** The agent's face. Speaking: soft rings move out from it. Nothing else moves. */
export function HuddleFace({ id, name, state = 'idle', size = 'lg' }: { id: string; name: string; state?: FaceState; size?: 'md' | 'lg' | 'xl' }) {
    const reduce = useReducedMotion()
    const dims = size === 'xl' ? 'size-36 text-4xl' : size === 'lg' ? 'size-24 text-2xl' : 'size-16 text-lg'
    return (
        <div className={cn('relative grid place-items-center', size === 'xl' ? 'size-52' : size === 'lg' ? 'size-32' : 'size-20')} aria-hidden="true">
            <AnimatePresence>
                {state === 'speaking' && !reduce && [0, 1].map((i) => (
                    <motion.span
                        key={i}
                        className={cn('absolute rounded-full border border-foreground/20', dims)}
                        initial={{ scale: 1, opacity: 0.7 }}
                        animate={{ scale: 1.5, opacity: 0 }}
                        exit={{ opacity: 0, transition: { duration: 0.2 } }}
                        transition={{ duration: 2, repeat: Infinity, delay: i, ease: 'easeOut' }}
                    />
                ))}
            </AnimatePresence>
            <motion.div
                className={cn('relative grid place-items-center rounded-full font-semibold', dims, avatarColorClass(id))}
                animate={{ scale: state === 'speaking' && !reduce ? 1.04 : 1, opacity: state === 'thinking' ? 0.85 : 1 }}
                transition={{ type: 'spring', stiffness: 220, damping: 22 }}
            >
                {initials(name)}
            </motion.div>
        </div>
    )
}

/** A line of status under the face that crossfades when it changes. */
export function HuddleStatus({ children, id }: { children: ReactNode; id: string }) {
    return (
        <div className="relative h-5 w-full overflow-hidden text-center text-[13px] text-muted-foreground" role="status" aria-live="polite">
            <AnimatePresence mode="wait" initial={false}>
                <motion.div
                    key={id}
                    initial={{ opacity: 0, y: 3 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -3 }}
                    transition={{ duration: 0.16, ease: 'easeOut' }}
                >
                    {children}
                </motion.div>
            </AnimatePresence>
        </div>
    )
}

/** Fades a step of the window in as it replaces the last one. */
export function HuddleStep({ id, children, className }: { id: string; children: ReactNode; className?: string }) {
    return (
        <motion.div
            key={id}
            className={cn('flex min-h-0 flex-1 flex-col', className)}
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.22, ease: [0.2, 0.7, 0.2, 1] }}
        >
            {children}
        </motion.div>
    )
}

