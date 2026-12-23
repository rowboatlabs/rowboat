import { describe, expect, it } from 'vitest'
import { accelerator, chordFor, matchesChord } from './shortcuts.js'

// The one registry (2026-12-12, "controls" in rowboat): the menu bar's
// accelerators come from it, as they were written by hand before.
describe('shortcuts', () => {
    it('gives the menu bar the accelerators it had', () => {
        for (const isMac of [true, false]) {
            expect(accelerator('assistant', isMac)).toBe('CmdOrCtrl+1')
            expect(accelerator('spaces', isMac)).toBe('CmdOrCtrl+9')
            expect(accelerator('settings', isMac)).toBe('CmdOrCtrl+,')
            expect(accelerator('newNote', isMac)).toBe('CmdOrCtrl+Shift+N')
            expect(accelerator('quickAddTodo', isMac)).toBe('CmdOrCtrl+Shift+T')
            expect(accelerator('zoomIn', isMac)).toBe('CmdOrCtrl+Plus')
            expect(accelerator('toggleBacklinks', isMac)).toBe('CmdOrCtrl+Shift+L')
            expect(accelerator('openDailyNote', isMac)).toBe('CmdOrCtrl+Shift+J')
            expect(accelerator('captureDailyNote', isMac)).toBe('CmdOrCtrl+Shift+D')
        }
        expect(accelerator('goBack', true)).toBe('Cmd+[')
        expect(accelerator('goBack', false)).toBe('Alt+Left')
    })

    it('takes ⌘ or Ctrl as mod, and the other modifiers exactly', () => {
        const key = (k: string, mods: Partial<Record<'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey', boolean>> = {}) =>
            ({ key: k, metaKey: false, ctrlKey: false, shiftKey: false, altKey: false, ...mods })
        const sidebar = chordFor('toggleSidebar', true)
        expect(matchesChord(key('b', { metaKey: true }), sidebar)).toBe(true)
        expect(matchesChord(key('B', { ctrlKey: true }), sidebar)).toBe(true)
        expect(matchesChord(key('b', { metaKey: true, shiftKey: true }), sidebar)).toBe(false)
        expect(matchesChord(key('b'), sidebar)).toBe(false)
        expect(matchesChord(key('B', { ctrlKey: true, shiftKey: true }), chordFor('toggleWhiteboard', false))).toBe(true)
        expect(matchesChord(key('ArrowLeft', { altKey: true }), chordFor('goBack', false))).toBe(true)
    })
})
