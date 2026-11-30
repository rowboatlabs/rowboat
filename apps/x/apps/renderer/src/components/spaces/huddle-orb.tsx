import { useEffect, useRef, useState } from 'react'
import { avatarColorClass, initials } from '@/lib/spaces-presentation'
import { LiquidOrb, agentTint, type OrbMode } from '@/lib/huddle-orb'
import { cn } from '@/lib/utils'

const silent = () => 0

/** The agent, as the orb; its face where there is no WebGL. The sphere is two thirds of the square it is given. */
export function HuddleOrb({ id, name, mode = 'idle', muted = false, level = silent, className }: {
    id: string
    name: string
    mode?: OrbMode
    muted?: boolean
    /** Read every frame, so it stays out of React. */
    level?: () => number
    className?: string
}) {
    const canvasRef = useRef<HTMLCanvasElement>(null)
    const [plain, setPlain] = useState(false)
    const inputRef = useRef({ id, mode, muted, level })
    useEffect(() => { inputRef.current = { id, mode, muted, level } })

    useEffect(() => {
        const canvas = canvasRef.current
        if (!canvas) return
        let orb = LiquidOrb.on(canvas)
        if (!orb) {
            const raf = requestAnimationFrame(() => setPlain(true))
            return () => cancelAnimationFrame(raf)
        }
        const still = window.matchMedia?.('(prefers-reduced-motion: reduce)')
        let raf = 0
        const step = (ms: number) => {
            raf = requestAnimationFrame(step)
            const { id, mode, muted, level } = inputRef.current
            orb?.frame(ms, {
                mode, muted, level: level(), tint: agentTint(id),
                light: !document.documentElement.classList.contains('dark'),
                still: still?.matches ?? false,
            })
        }
        raf = requestAnimationFrame(step)
        // The GPU can take the context away (sleep, a driver reset); it is set up again when it comes back.
        const lost = (e: Event) => { e.preventDefault(); orb = null }
        const restored = () => { orb = LiquidOrb.on(canvas) }
        canvas.addEventListener('webglcontextlost', lost)
        canvas.addEventListener('webglcontextrestored', restored)
        return () => {
            cancelAnimationFrame(raf)
            canvas.removeEventListener('webglcontextlost', lost)
            canvas.removeEventListener('webglcontextrestored', restored)
        }
    }, [])

    return (
        <div className={cn('pointer-events-none relative aspect-square', className)} aria-hidden="true">
            {plain
                ? <span className={cn('absolute inset-[17%] grid place-items-center rounded-full text-3xl font-semibold', avatarColorClass(id))}>{initials(name)}</span>
                : <canvas ref={canvasRef} className="absolute inset-0 size-full" />}
        </div>
    )
}
