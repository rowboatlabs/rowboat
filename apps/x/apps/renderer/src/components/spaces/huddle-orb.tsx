import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { avatarColorClass, initials } from '@/lib/spaces-presentation'
import { LiquidOrb, agentTint, orbPicture, type OrbMode } from '@/lib/huddle-orb'
import { cn } from '@/lib/utils'

const silent = () => 0

type OrbProps = {
    id: string
    name: string
    mode?: OrbMode
    muted?: boolean
    /** Read every frame, so it stays out of React. */
    level?: () => number
    /** False: a picture of it, for a place that only names the agent or shows how things ended. */
    live?: boolean
    className?: string
}

/** The agent, as the orb; its face where there is no WebGL. The sphere is two thirds of the square it is given. */
export function HuddleOrb({ live = true, className, ...orb }: OrbProps) {
    return (
        <div className={cn('pointer-events-none relative aspect-square [container-type:inline-size]', className)} aria-hidden="true">
            {live ? <LiveOrb {...orb} /> : <OrbPicture id={orb.id} name={orb.name} />}
        </div>
    )
}

function Face({ id, name }: { id: string; name: string }) {
    return <span className={cn('absolute inset-[17%] grid place-items-center rounded-full text-[22cqw] font-semibold', avatarColorClass(id))}>{initials(name)}</span>
}

const isLight = () => !document.documentElement.classList.contains('dark')
const onTheme = (changed: () => void) => {
    const observer = new MutationObserver(changed)
    observer.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] })
    return () => observer.disconnect()
}

function OrbPicture({ id, name }: { id: string; name: string }) {
    const light = useSyncExternalStore(onTheme, isLight)
    const picture = orbPicture(id, light)
    return picture ? <img src={picture} alt="" draggable={false} className="absolute inset-0 size-full" /> : <Face id={id} name={name} />
}

function LiveOrb({ id, name, mode = 'idle', muted = false, level = silent }: Omit<OrbProps, 'live' | 'className'>) {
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
            orb?.frame(ms, { mode, muted, level: level(), tint: agentTint(id), light: isLight(), still: still?.matches ?? false })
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

    return plain ? <Face id={id} name={name} /> : <canvas ref={canvasRef} className="absolute inset-0 size-full" />
}
