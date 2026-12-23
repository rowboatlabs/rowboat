import { describe, expect, it } from 'vitest'
import { parseNote, type NoteEntry } from '@x/shared/dist/note-index.js'
import { rankNotes } from './note-search'

const note = (path: string, content: string): NoteEntry => parseNote(path, content, 1)
const index = (...notes: NoteEntry[]) => new Map(notes.map((n) => [n.path, n]))

const notes = index(
    note('knowledge/People/Ada Lovelace.md', '---\naliases: [Countess]\n---\n# Ada Lovelace\n## Analytical Engine\n'),
    note('knowledge/Projects/q4-plan.md', '---\ntitle: Quarterly Roadmap\n---\n## Hiring\n## Budget review\n'),
    note('knowledge/Projects/design-system.md', '# Design System\n'),
    note('knowledge/Inbox/adapter.md', 'notes about the adapter\n'),
)
const paths = ['Inbox/adapter.md', 'People/Ada Lovelace.md', 'Projects/q4-plan.md', 'Projects/design-system.md']

describe('rankNotes', () => {
    it('keeps the caller order, up to the limit, for an empty query', () => {
        expect(rankNotes('', paths, notes, 2).map((m) => m.path)).toEqual(paths.slice(0, 2))
    })

    it('finds a note by its frontmatter title, not only its file name', () => {
        expect(rankNotes('roadmap', paths, notes)[0]).toMatchObject({ path: 'Projects/q4-plan.md', field: 'title' })
    })

    it('finds a note by an alias', () => {
        expect(rankNotes('countess', paths, notes).map((m) => m.path)).toEqual(['People/Ada Lovelace.md'])
    })

    it('ranks a word-start title match above a mid-word one', () => {
        const two = index(note('knowledge/glovebox.md', ''), note('knowledge/Ada Lovelace.md', ''))
        expect(rankNotes('love', ['glovebox.md', 'Ada Lovelace.md'], two).map((m) => m.path)).toEqual(['Ada Lovelace.md', 'glovebox.md'])
    })

    it('matches subsequences ("dsgn" → Design System)', () => {
        expect(rankNotes('dsgn', paths, notes)[0]?.path).toBe('Projects/design-system.md')
    })

    it('falls back to the folder path, then to headings, and says which', () => {
        expect(rankNotes('projects/q4', paths, notes)[0]).toMatchObject({ path: 'Projects/q4-plan.md', field: 'path' })
        expect(rankNotes('budget', paths, notes)[0]).toMatchObject({ path: 'Projects/q4-plan.md', field: 'heading', heading: 'Budget review' })
        expect(rankNotes('analytical', paths, notes)[0]).toMatchObject({ path: 'People/Ada Lovelace.md', field: 'heading' })
    })

    it('puts a title hit ahead of a heading hit', () => {
        const both = index(
            note('knowledge/a.md', '## Hiring\n'),
            note('knowledge/Hiring plan.md', 'x\n'),
        )
        expect(rankNotes('hiring', ['a.md', 'Hiring plan.md'], both).map((m) => m.path)).toEqual(['Hiring plan.md', 'a.md'])
    })

    it('still matches file names before the index has loaded', () => {
        expect(rankNotes('design', paths, undefined).map((m) => m.path)).toEqual(['Projects/design-system.md'])
    })

    it('accepts workspace paths as well as knowledge-relative ones', () => {
        expect(rankNotes('countess', ['knowledge/People/Ada Lovelace.md'], notes)[0]?.path).toBe('knowledge/People/Ada Lovelace.md')
    })

    it('breaks ties by the caller order (recent first)', () => {
        const same = index(note('knowledge/x/Plan.md', ''), note('knowledge/y/Plan.md', ''))
        expect(rankNotes('plan', ['y/Plan.md', 'x/Plan.md'], same).map((m) => m.path)).toEqual(['y/Plan.md', 'x/Plan.md'])
    })
})
