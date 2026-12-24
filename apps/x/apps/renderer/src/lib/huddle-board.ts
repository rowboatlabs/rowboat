import { spaces } from '@x/shared'
import type { HuddleBoardShape } from '@x/shared/dist/huddle.js'

// The whiteboard in a GPT-Live huddle (2026-12-24, Arjun: "whiteboard something while I'm on the call, and
// the agent can see it … and the agent can draw back as well"; docs/huddles.md). What the backend is told
// about the board, and what it drew turned into Excalidraw skeletons for convertToExcalidrawElements. Kept
// apart from the editor, which loads as its own chunk, so it can be tested without one.

/** A new board for the call: named for when it started, so the Space's boards say which huddle drew it. */
export function huddleBoardPath(agentName: string, at = new Date()): string {
    const when = at.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }).replace(/,/g, '')
    return spaces.whiteboardPathForName(`Huddle with ${agentName} ${when}`) ?? spaces.DEFAULT_WHITEBOARD_PATH
}

/** The fields of an Excalidraw element this reads. */
export interface BoardElementLike {
    id: string
    type: string
    x: number
    y: number
    width: number
    height: number
    isDeleted?: boolean
    text?: string
    containerId?: string | null
    startBinding?: { elementId: string } | null
    endBinding?: { elementId: string } | null
}

/** An Excalidraw element skeleton, loosely typed: the board component hands these to convertToExcalidrawElements. */
export type BoardSkeleton = Record<string, unknown> & { type: string; x: number; y: number; id: string }

type Box = { x: number; y: number; width: number; height: number }

const MAX_LINES = 150
const MAX_TEXT = 80

const clip = (text: string, max: number) => {
    const flat = text.replace(/\s+/g, ' ').trim()
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
const round = (n: number) => Math.round(n)

/**
 * Every live shape on the board, one a line: its id, what it is, its box and its words, with arrows by
 * the shapes they join. A shape's words are its bound text. Empty for an empty board.
 */
export function boardSummary(elements: readonly BoardElementLike[]): string {
    const live = elements.filter((e) => !e.isDeleted)
    const byId = new Map(live.map((e) => [e.id, e]))
    const words = new Map<string, string>()
    for (const e of live) if (e.type === 'text' && e.containerId && e.text?.trim()) words.set(e.containerId, e.text)
    const name = (id: string | undefined) => {
        const e = id ? byId.get(id) : undefined
        if (!e) return null
        const said = words.get(e.id) ?? e.text
        return said?.trim() ? `${e.id} "${clip(said, 30)}"` : e.id
    }
    const lines: string[] = []
    for (const e of live) {
        // A shape's own words are said with it.
        if (e.type === 'text' && e.containerId && byId.has(e.containerId)) continue
        const box = `(${round(e.x)}, ${round(e.y)}, ${round(Math.abs(e.width))} × ${round(Math.abs(e.height))})`
        const said = words.get(e.id) ?? (e.type === 'text' ? e.text : undefined)
        let line = `- ${e.id}: ${e.type === 'freedraw' ? 'hand-drawn stroke' : e.type} ${box}${said?.trim() ? ` "${clip(said, MAX_TEXT)}"` : ''}`
        if (e.type === 'arrow' || e.type === 'line') {
            const from = name(e.startBinding?.elementId)
            const to = name(e.endBinding?.elementId)
            if (from || to) line += ` from ${from ?? 'nothing'} to ${to ?? 'nothing'}`
        }
        lines.push(line)
    }
    if (lines.length > MAX_LINES) return [...lines.slice(0, MAX_LINES), `- …and ${lines.length - MAX_LINES} more`].join('\n')
    return lines.join('\n')
}

const COLORS: Record<NonNullable<HuddleBoardShape['color']>, string> = {
    black: '#1e1e1e',
    gray: '#868e96',
    red: '#e03131',
    orange: '#f08c00',
    yellow: '#e8a400',
    green: '#2f9e44',
    blue: '#1971c2',
    purple: '#9c36b5',
}

const SIZES = { box: { width: 180, height: 80 }, ellipse: { width: 170, height: 90 }, diamond: { width: 190, height: 110 } } as const
const TEXT_SIZE = 20
// Free space starts this far right of what is on the board; what is placed there is stacked this far apart.
const GAP_X = 120
const GAP_Y = 60

const textBox = (text: string, x: number, y: number): Box => {
    const rows = text.split('\n')
    return { x, y, width: Math.max(...rows.map((r) => r.length)) * TEXT_SIZE * 0.55, height: rows.length * TEXT_SIZE * 1.25 }
}

/** Where a ray from a box's centre towards a point leaves the box. */
function edgeToward(box: Box, toward: { x: number; y: number }): { x: number; y: number } {
    const cx = box.x + box.width / 2
    const cy = box.y + box.height / 2
    const dx = toward.x - cx
    const dy = toward.y - cy
    if (dx === 0 && dy === 0) return { x: cx, y: cy }
    const sx = dx === 0 ? Infinity : box.width / 2 / Math.abs(dx)
    const sy = dy === 0 ? Infinity : box.height / 2 / Math.abs(dy)
    const s = Math.min(sx, sy)
    return { x: cx + dx * s, y: cy + dy * s }
}

const centre = (b: Box) => ({ x: b.x + b.width / 2, y: b.y + b.height / 2 })

export interface DrawingPlan {
    skeletons: BoardSkeleton[]
    /** The ids of what was drawn, to bring into view. */
    ids: string[]
    /** Arrows left out because an end was no shape. */
    skipped: number
}

/**
 * What the backend drew, as skeletons. Shapes with no place given go in free space to the right of what
 * is on the board, one under another, so they never land on the person's drawing. An arrow's ends are a
 * ref from this drawing, else a shape on the board by id, else by its words; an arrow between two new
 * shapes is bound to them, so it follows when they are moved. `newId` makes ids (tests pass their own).
 */
export function planDrawing(
    shapes: readonly HuddleBoardShape[],
    existing: readonly BoardElementLike[],
    newId: () => string = () => Math.random().toString(36).slice(2, 12),
): DrawingPlan {
    const live = existing.filter((e) => !e.isDeleted)
    const bounds = live.length > 0
        ? { right: Math.max(...live.map((e) => e.x + Math.abs(e.width))), top: Math.min(...live.map((e) => e.y)) }
        : { right: -GAP_X, top: 0 }
    let freeY = bounds.top
    const freeX = bounds.right + GAP_X
    const place = ({ width, height }: { width: number; height: number }, x?: number, y?: number): Box => {
        if (x !== undefined && y !== undefined) return { x, y, width, height }
        const box = { x: freeX, y: freeY, width, height }
        freeY += height + GAP_Y
        return box
    }

    const skeletons: BoardSkeleton[] = []
    const ids: string[] = []
    const refs = new Map<string, { id: string; box: Box }>()
    for (const s of shapes) {
        if (s.kind === 'arrow') continue
        const id = newId()
        const color = s.color ? COLORS[s.color] : COLORS.black
        if (s.kind === 'text') {
            const text = (s.text ?? '').trim()
            if (!text) continue
            const box = place(textBox(text, 0, 0), s.x, s.y)
            skeletons.push({ type: 'text', id, x: box.x, y: box.y, text, fontSize: TEXT_SIZE, strokeColor: color })
            ids.push(id)
            if (s.ref) refs.set(s.ref, { id, box })
            continue
        }
        const kind = s.kind === 'box' ? 'rectangle' : s.kind
        const size = { width: s.width ?? SIZES[s.kind].width, height: s.height ?? SIZES[s.kind].height }
        const box = place(size, s.x, s.y)
        const text = s.text?.trim()
        skeletons.push({
            type: kind, id, ...box, strokeColor: color,
            ...(kind === 'rectangle' ? { roundness: { type: 3 } } : {}),
            ...(text ? { label: { text, fontSize: TEXT_SIZE, strokeColor: color } } : {}),
        })
        ids.push(id)
        if (s.ref) refs.set(s.ref, { id, box })
    }

    const norm = (t: string) => t.toLowerCase().replace(/\s+/g, ' ').trim()
    const words = new Map<string, string>()
    for (const e of live) if (e.type === 'text' && e.containerId && e.text?.trim()) words.set(e.containerId, e.text)
    const onBoard = (said: string): { id: string; box: Box } | null => {
        const byId = live.find((e) => e.id === said && !(e.type === 'text' && e.containerId))
        const hit = byId ?? live.find((e) => !(e.type === 'text' && e.containerId) && norm(words.get(e.id) ?? e.text ?? '') === norm(said))
        return hit ? { id: hit.id, box: { x: hit.x, y: hit.y, width: Math.abs(hit.width), height: Math.abs(hit.height) } } : null
    }
    const end = (said: string | undefined) => {
        if (!said) return null
        const ref = refs.get(said)
        return ref ? { ...ref, fresh: true } : (() => { const hit = onBoard(said); return hit ? { ...hit, fresh: false } : null })()
    }

    let skipped = 0
    for (const s of shapes) {
        if (s.kind !== 'arrow') continue
        const from = end(s.from)
        const to = end(s.to)
        if (!from || !to || from.id === to.id) {
            skipped++
            continue
        }
        const a = edgeToward(from.box, centre(to.box))
        const b = edgeToward(to.box, centre(from.box))
        const id = newId()
        const color = s.color ? COLORS[s.color] : COLORS.black
        const text = s.text?.trim()
        skeletons.push({
            type: 'arrow', id, x: a.x, y: a.y, width: b.x - a.x, height: b.y - a.y,
            points: [[0, 0], [b.x - a.x, b.y - a.y]], strokeColor: color,
            ...(text ? { label: { text, fontSize: 16, strokeColor: color } } : {}),
            // Bound only between shapes drawn now: convertToExcalidrawElements binds within its own batch.
            ...(from.fresh && to.fresh ? { start: { id: from.id }, end: { id: to.id } } : {}),
        })
        ids.push(id)
    }
    return { skeletons, ids, skipped }
}
