import { describe, expect, it } from 'vitest'
import { opensShortcutSheet, SPACES_SHORTCUT_CATEGORIES, spacesShortcuts } from './spaces-shortcuts'

// 2026-12-26, plans/keyboard-shortcuts-modal.md.
const key = (key: string, mods: { meta?: boolean; ctrl?: boolean; alt?: boolean } = {}, target: Element | null = document.body) =>
    ({ key, metaKey: !!mods.meta, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, target })

describe('spacesShortcuts', () => {
    it('puts every shortcut in a listed category, with unique ids', () => {
        const all = spacesShortcuts(true)
        expect(new Set(all.map((s) => s.id)).size).toBe(all.length)
        for (const s of all) expect(SPACES_SHORTCUT_CATEGORIES).toContain(s.category)
    })

    it('writes ⌘ on a Mac and Ctrl elsewhere', () => {
        const bold = (mac: boolean) => spacesShortcuts(mac).find((s) => s.id === 'bold')!.keys
        expect(bold(true)).toEqual(['⌘', 'B'])
        expect(bold(false)).toEqual(['Ctrl', 'B'])
    })

    it('lists the composer chords the toolbar titles show', () => {
        const keys = Object.fromEntries(spacesShortcuts(true).map((s) => [s.id, s.keys.join('')]))
        expect(keys).toMatchObject({ bold: '⌘B', italic: '⌘I', strike: '⌘⇧X', code: '⌘E', codeblock: '⌘⌥⇧C', ordered: '⌘⇧7', bullet: '⌘⇧8', quote: '⌘⇧9' })
    })
})

describe('opensShortcutSheet', () => {
    it('opens on ⌘/ (Ctrl+/ off a Mac), even from a text field', () => {
        const box = document.createElement('div')
        box.setAttribute('contenteditable', 'true')
        expect(opensShortcutSheet(key('/', { meta: true }, box), true)).toBe(true)
        expect(opensShortcutSheet(key('/', { ctrl: true }), false)).toBe(true)
        expect(opensShortcutSheet(key('/', { ctrl: true }), true)).toBe(false)
        expect(opensShortcutSheet(key('/'), true)).toBe(false)
    })

    it('opens on ? only outside text fields, menus and dialogs', () => {
        expect(opensShortcutSheet(key('?'), true)).toBe(true)
        for (const html of ['<input>', '<textarea></textarea>', '<div contenteditable="true"><p></p></div>', '<div role="menu"><span></span></div>', '<div role="dialog"><span></span></div>']) {
            const host = document.createElement('div')
            host.innerHTML = html
            const target = host.querySelector('p, span') ?? host.firstElementChild!
            expect(opensShortcutSheet(key('?', {}, target), true)).toBe(false)
        }
    })
})
