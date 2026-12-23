import { writeFileSync } from 'node:fs'
import { afterAll, describe, expect, it } from 'vitest'
import { parseNote, type NoteEntry } from '@x/shared/dist/note-index.js'
import { rankNotes } from './note-search'
import { buildNoteGraph } from './note-graph'

// B3 (2026-12-22): per-keystroke and per-change costs of the renderer's reads
// of the note index on 5,000 notes. Bounds are loose for CI; set
// NOTE_INDEX_BENCH_OUT to keep the numbers.

const NOTES = 5000
const folders = ['People', 'Projects', 'Orgs', 'Topics', 'Inbox']
const words = ['roadmap', 'hiring', 'budget', 'design', 'launch', 'review', 'planning', 'customer', 'research', 'notes']
const nameOf = (i: number) => `${words[i % words.length]} ${words[Math.floor(i / words.length) % words.length]} ${i}`
const notes = new Map<string, NoteEntry>()
const rel: string[] = []
for (let i = 0; i < NOTES; i++) {
    const folder = folders[i % folders.length]!
    const name = nameOf(i)
    const p = `knowledge/${folder}/${name}.md`
    const links = [1, 7, 31].map((k) => `[[${folders[((i + k) % NOTES) % folders.length]}/${nameOf((i + k) % NOTES)}]]`).join(' ')
    notes.set(p, parseNote(p, `---\naliases: [${name.toUpperCase()}]\n---\n# ${name}\n## ${words[(i * 3) % words.length]} goals\n## Next steps\n${links}\n`, i))
    rel.push(`${folder}/${name}.md`)
}
const paths = [...notes.keys()]

const results: Record<string, number> = {}
const median = (fn: () => void, runs = 15) => {
    const times: number[] = []
    for (let r = 0; r < runs; r++) {
        const t = performance.now()
        fn()
        times.push(performance.now() - t)
    }
    times.sort((a, b) => a - b)
    return Math.round(times[Math.floor(runs / 2)]! * 100) / 100
}

afterAll(() => {
    if (process.env.NOTE_INDEX_BENCH_OUT) writeFileSync(process.env.NOTE_INDEX_BENCH_OUT, JSON.stringify(results, null, 2))
})

describe('note index reads (5,000 notes)', () => {
    it('ranks a [[ query within a frame', () => {
        rankNotes('warm', rel, notes, 12) // fill the per-note cache, as the first keystroke does
        results.before_wiki_substring_ms = median(() => rel.filter((p) => p.toLowerCase().includes('road')).slice(0, 12))
        for (const q of ['r', 'road', 'roadmap hir', 'rdmp', 'next steps']) {
            results[`after_wiki_rank_${q.replace(/\s/g, '_')}_ms`] = median(() => rankNotes(q, rel, notes, 12))
        }
        expect(rankNotes('roadmap hir', rel, notes, 12)[0]?.path).toMatch(/^.*roadmap hiring/)
        for (const [k, v] of Object.entries(results)) if (k.startsWith('after_wiki')) expect(v, k).toBeLessThan(40)
    })

    it('builds the graph from memory', () => {
        results.after_graph_build_ms = median(() => buildNoteGraph(paths, notes), 7)
        const g = buildNoteGraph(paths, notes)
        results.graph_edges = g.edges.length
        expect(g.edges.length).toBeGreaterThan(NOTES)
        expect(results.after_graph_build_ms).toBeLessThan(250)
    })
})
