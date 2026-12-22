import { describe, expect, it } from 'vitest'
import { parseNote } from '@x/shared/dist/note-index.js'
import { buildNoteGraph } from './note-graph'

const map = (files: Record<string, string>) =>
    new Map(Object.entries(files).map(([p, c]) => [p, parseNote(p, c, 1)]))

describe('buildNoteGraph', () => {
    const files = {
        'knowledge/A.md': '# Alpha\n[[B]] [[B|again]] [[People/C]] [[Missing]] [[A]]',
        'knowledge/B.md': '[[A]]',
        'knowledge/People/C.md': '',
        'knowledge/Meetings/standup.md': '[[A]]',
    }
    const paths = Object.keys(files)

    it('draws one undirected edge per linked pair of notes on screen', () => {
        const g = buildNoteGraph(paths, map(files))
        expect(g.edges).toEqual([
            { source: 'knowledge/A.md', target: 'knowledge/B.md' },
            { source: 'knowledge/A.md', target: 'knowledge/People/C.md' },
        ])
        expect(g.nodes.map((n) => n.id)).toEqual(['knowledge/A.md', 'knowledge/B.md', 'knowledge/People/C.md'])
    })

    it('sizes by degree, groups by top folder, and labels by the index title', () => {
        const [a, b, c] = buildNoteGraph(paths, map(files)).nodes
        expect(a).toMatchObject({ label: 'Alpha', degree: 2, radius: 10, group: 'root' })
        expect(b).toMatchObject({ label: 'B', degree: 1, radius: 8 })
        expect(c).toMatchObject({ label: 'C', group: 'People' })
        expect(c!.color).toContain('var(--chart-2)')
    })

    it('keeps the signature when a save changes no link or title', () => {
        const before = buildNoteGraph(paths, map(files)).signature
        const after = buildNoteGraph(paths, map({ ...files, 'knowledge/B.md': 'more prose [[A]]' })).signature
        expect(after).toBe(before)
        const linked = buildNoteGraph(paths, map({ ...files, 'knowledge/B.md': '[[A]] [[People/C]]' })).signature
        expect(linked).not.toBe(before)
        const retitled = buildNoteGraph(paths, map({ ...files, 'knowledge/B.md': '# Beta\n[[A]]' })).signature
        expect(retitled).not.toBe(before)
    })
})
