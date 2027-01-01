import { afterEach, describe, expect, it } from 'vitest'
import { opensEdit } from './spaces-edit-gesture'

afterEach(() => { document.body.innerHTML = '' })

function row(html: string) {
    document.body.innerHTML = `<div data-mid="m1"><div id="body"><p id="p">Pushed the fix ${html}</p></div></div>`
    return (sel: string) => document.querySelector(sel)
}

describe('opensEdit (2026-12-21)', () => {
    it('opens on blank space, where the browser selected only whitespace', () => {
        const $ = row('')
        expect(opensEdit($('#body'), '')).toBe(true)
        expect(opensEdit($('#p'), '\n\n \n')).toBe(true)
    })

    it('leaves a double-clicked word to the browser', () => {
        const $ = row('')
        expect(opensEdit($('#p'), 'fix')).toBe(false)
    })

    it.each([
        ['a link', '<a id="t" href="#">pr</a>'],
        ['a button (reaction chip, toolbar, copy)', '<button id="t"><span>👍</span></button>'],
        ['a role=button', '<span role="button"><b id="t">x</b></span>'],
        ['an image', '<img id="t" alt="">'],
        ['a code block', '<pre><code id="t">  x = 1</code></pre>'],
        ['inline code', '<code id="t">npm test</code>'],
        ['a card (the hover toolbar, embeds)', '<div data-slot="card"><span id="t"></span></div>'],
        ['an open editor', '<div contenteditable="true"><p id="t"></p></div>'],
    ])('ignores a double-click on %s', (_name, html) => {
        const $ = row(html)
        expect(opensEdit($('#t'), '')).toBe(false)
    })

    it('ignores a target that is not an element', () => {
        expect(opensEdit(null, '')).toBe(false)
    })
})
