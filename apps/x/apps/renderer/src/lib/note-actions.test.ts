import { describe, expect, it } from 'vitest'
import { folderLabel, folderOf, moveTargets, movedPath, noteDialogs, noteName, renameProblem, wikiLinkFor } from './note-actions'

// The open note's actions (2026-12-23, sprint B6).
describe('note actions', () => {
    it('names a note’s folder, file name and new place', () => {
        expect(folderOf('knowledge/Notes/Plan.md')).toBe('knowledge/Notes')
        expect(folderOf('knowledge/Plan.md')).toBe('knowledge')
        expect(noteName('knowledge/Notes/Q4 plan.md')).toBe('Q4 plan')
        expect(movedPath('knowledge/Notes/Plan.md', 'knowledge/Projects/Launch')).toBe('knowledge/Projects/Launch/Plan.md')
        expect(movedPath('knowledge/Notes/Plan.md', 'knowledge')).toBe('knowledge/Plan.md')
    })

    it('writes the [[link]] the editor resolves', () => {
        expect(wikiLinkFor('knowledge/Notes/Q4 plan.md')).toBe('[[Notes/Q4 plan]]')
        expect(wikiLinkFor('knowledge/Ada.md')).toBe('[[Ada]]')
    })

    it('offers every other folder, the top first, skipping hidden ones', () => {
        const dirs = ['knowledge/Notes', 'knowledge/Notes/Daily', 'knowledge/.trash', 'knowledge/People', 'knowledge/People/.cache', 'bases']
        expect(moveTargets(dirs, 'knowledge/Notes/Plan.md')).toEqual(['knowledge', 'knowledge/Notes/Daily', 'knowledge/People'])
        expect(moveTargets(dirs, 'knowledge/Plan.md')).toEqual(['knowledge/Notes', 'knowledge/Notes/Daily', 'knowledge/People'])
        expect(moveTargets(['knowledge/Area 10', 'knowledge/Area 2', 'knowledge/area 1'], 'knowledge/Area 2/x.md')).toEqual(['knowledge', 'knowledge/area 1', 'knowledge/Area 10'])
        expect(folderLabel('knowledge')).toBe('Brain (top level)')
        expect(folderLabel('knowledge/Notes/Daily')).toBe('Notes / Daily')
    })

    it('refuses a name that would move or hide the note', () => {
        expect(renameProblem('Q4 plan')).toBeNull()
        expect(renameProblem('  ')).toMatch(/needs a name/)
        expect(renameProblem('a/b')).toMatch(/Move/)
        expect(renameProblem('..')).toMatch(/dot/)
        expect(renameProblem('.hidden')).toMatch(/dot/)
    })

    it('keeps one dialog open at a time, for one note', () => {
        noteDialogs.open('move', 'knowledge/a.md')
        expect(noteDialogs.get()).toEqual({ kind: 'move', path: 'knowledge/a.md' })
        noteDialogs.open('rename', 'knowledge/a.md')
        expect(noteDialogs.get()?.kind).toBe('rename')
        noteDialogs.close()
        expect(noteDialogs.get()).toBeNull()
    })
})
