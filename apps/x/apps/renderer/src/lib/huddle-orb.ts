import type { CSSProperties } from 'react'
import { agentTint, orbTintIndex, type AgentTint } from '@x/spaces-client/dist/huddle-orb-tint.js'
import { orbBegin, orbDraw, orbProgram, orbStep, type OrbInput as SharedOrbInput, type OrbMode, type OrbProgram, type OrbState } from '@x/spaces-client/dist/huddle-orb.js'
import { avatarIndex } from '@/lib/spaces-presentation'

// The huddle's orb (2026-12-01, the user on the design canvas: "the liquid
// one looks so good, we are gonna use that"): silk moving inside glass, drawn
// by one fragment shader. It takes the agent's own metal (spaces-client's ORB_TINTS), and everything
// it shows is eased, so a state change is never a jump. The shader and its easing are spaces-client's
// huddle-orb.ts since 2026-12-14, so the phone runs the same one; this is its canvas.

export type { OrbMode }
// The sixteen metals and which is an agent's live in spaces-client (2026-12-12), so the phone's orb
// takes the same one.
export { agentTint, type AgentTint }

/** The agent's accent, for styles/huddle.css: its identity hue, which the theme sets for both appearances. */
export function huddleAccent(agentId: string): CSSProperties {
    const n = avatarIndex(agentId) + 1
    return { '--huddle-accent': `var(--identity-${n})`, '--huddle-accent-text': `var(--identity-${n}-ink)` } as CSSProperties
}

export type OrbInput = SharedOrbInput & {
    /** Pixels across; left out, the canvas's own size on screen. */
    size?: number
}

export class LiquidOrb {
    private gl: WebGLRenderingContext
    private at: OrbProgram
    private now: OrbState = orbBegin()
    private canvas: HTMLCanvasElement

    /** Null where there is no WebGL; the caller shows the agent's face instead. */
    static on(canvas: HTMLCanvasElement): LiquidOrb | null {
        try {
            const gl = canvas.getContext('webgl', { alpha: true, antialias: false, premultipliedAlpha: true })
            return gl ? new LiquidOrb(canvas, gl) : null
        } catch {
            return null
        }
    }

    private constructor(canvas: HTMLCanvasElement, gl: WebGLRenderingContext) {
        this.canvas = canvas
        this.gl = gl
        this.at = orbProgram(gl)
    }

    /** Starts over, so a picture is the same whatever was drawn before it. */
    begin(): void {
        this.now = orbBegin()
    }

    /** Draws a frame at `ms`, eased from where it was. */
    frame(ms: number, input: OrbInput): void {
        const frame = orbStep(this.now, ms, input)
        const scale = Math.min(2, window.devicePixelRatio || 1)
        const size = input.size ?? Math.round(this.canvas.clientWidth * scale)
        if (size <= 0) return
        if (this.canvas.width !== size || this.canvas.height !== size) {
            this.canvas.width = size
            this.canvas.height = size
        }
        orbDraw(this.gl, this.at, frame, size)
    }
}

const PICTURE_PX = 192
const pictures = new Map<string, string | null>()
let easel: { canvas: HTMLCanvasElement; orb: LiquidOrb | null } | null = null

/**
 * A picture of an agent's orb, for places that only name it. One canvas draws
 * them all, since a browser allows few WebGL contexts and a stream can hold
 * many (2026-12-01). Null where there is no WebGL.
 */
export function orbPicture(agentId: string, light: boolean): string | null {
    const key = `${orbTintIndex(agentId)}:${light}`
    const known = pictures.get(key)
    if (known !== undefined) return known
    if (!easel) {
        const canvas = document.createElement('canvas')
        easel = { canvas, orb: LiquidOrb.on(canvas) }
    }
    const { canvas, orb } = easel
    let picture: string | null = null
    if (orb) {
        orb.begin()
        for (let i = 0; i < 90; i++) orb.frame(i * 16, { mode: 'listening', muted: false, level: 0, tint: agentTint(agentId), light, still: false, size: PICTURE_PX })
        picture = canvas.toDataURL('image/png')
    }
    pictures.set(key, picture)
    return picture
}
