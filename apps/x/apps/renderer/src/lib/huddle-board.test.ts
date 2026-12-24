import { describe, expect, it } from 'vitest'
import { boardSummary, planDrawing, type BoardElementLike } from '@/lib/huddle-board'

// The whiteboard in a GPT-Live huddle (2026-12-24): what the backend is told, and what it drew as skeletons.

const el = (e: Partial<BoardElementLike> & Pick<BoardElementLike, 'id' | 'type'>): BoardElementLike => ({ x: 0, y: 0, width: 100, height: 50, ...e })

const board = [
    el({ id: 'r1', type: 'rectangle', x: 10, y: 20, width: 180, height: 80 }),
    el({ id: 't1', type: 'text', containerId: 'r1', text: 'Login' }),
    el({ id: 'r2', type: 'ellipse', x: 300, y: 20 }),
    el({ id: 'a1', type: 'arrow', startBinding: { elementId: 'r1' }, endBinding: { elementId: 'r2' } }),
    el({ id: 'gone', type: 'rectangle', isDeleted: true }),
    el({ id: 'f1', type: 'freedraw', x: 0, y: 200, width: 40, height: 40 }),
]

describe('boardSummary', () => {
    it('lists each live shape with its id, box and words, and arrows by what they join', () => {
        const text = boardSummary(board)
        expect(text).toContain('- r1: rectangle (10, 20, 180 × 80) "Login"')
        expect(text).toContain('from r1 "Login" to r2')
        expect(text).toContain('hand-drawn stroke')
        expect(text).not.toContain('t1')
        expect(text).not.toContain('gone')
    })

    it('is empty for an empty board', () => {
        expect(boardSummary([])).toBe('')
    })
})

describe('planDrawing', () => {
    let n = 0
    const id = () => `n${++n}`

    it('places shapes with no place in free space right of the board, one under another', () => {
        n = 0
        const { skeletons } = planDrawing([{ kind: 'box', text: 'API' }, { kind: 'diamond', text: 'Ok?' }], board, id)
        const [a, b] = skeletons
        // Level with the top of what is there (the arrow, at 0).
        expect(a).toMatchObject({ type: 'rectangle', x: 300 + 100 + 120, y: 0, label: { text: 'API' } })
        expect(b).toMatchObject({ type: 'diamond', x: a!.x })
        expect(b!.y).toBeGreaterThan(a!.y + 80)
    })

    it('keeps a place it was given', () => {
        const { skeletons } = planDrawing([{ kind: 'text', text: 'note', x: 5, y: 6 }], [], id)
        expect(skeletons[0]).toMatchObject({ type: 'text', x: 5, y: 6, text: 'note' })
    })

    it('binds an arrow between two new shapes, and points one at a shape on the board by id or words', () => {
        n = 0
        const { skeletons, skipped } = planDrawing([
            { kind: 'box', ref: 'api', text: 'API' },
            { kind: 'box', ref: 'db', text: 'DB' },
            { kind: 'arrow', from: 'api', to: 'db' },
            { kind: 'arrow', from: 'r1', to: 'api' },
            { kind: 'arrow', from: 'login', to: 'db' },
            { kind: 'arrow', from: 'nowhere', to: 'db' },
        ], board, id)
        const arrows = skeletons.filter((s) => s.type === 'arrow')
        expect(arrows).toHaveLength(3)
        expect(arrows[0]).toMatchObject({ start: { id: 'n1' }, end: { id: 'n2' } })
        expect(arrows[1]!.start).toBeUndefined()
        // From the right edge of r1 (x 10..190).
        expect(arrows[1]!.x).toBeCloseTo(190)
        expect(skipped).toBe(1)
    })
})
