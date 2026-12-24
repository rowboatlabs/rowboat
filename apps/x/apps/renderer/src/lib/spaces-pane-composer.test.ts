import { afterEach, describe, expect, it } from 'vitest'
import { paneComposer } from './spaces-pane-composer'

afterEach(() => { document.body.innerHTML = '' })

// Two panes, each with its own composer, and an edit box open in the thread.
function panes() {
    document.body.innerHTML = `
        <main>
            <section id="stream">
                <div id="s-row"></div>
                <div class="space-composer"><div id="s-composer" contenteditable="true"></div></div>
            </section>
            <aside id="thread">
                <div id="t-row"><div class="space-composer space-composer-edit"><div id="t-edit" contenteditable="true"></div></div></div>
                <div class="space-composer"><div id="t-composer" contenteditable="true"></div></div>
            </aside>
        </main>`
    return (id: string) => document.getElementById(id)
}

describe('paneComposer', () => {
    it('finds the composer of the row\'s own pane, the stream\'s or the thread\'s', () => {
        const $ = panes()
        expect(paneComposer($('s-row'))).toBe($('s-composer'))
        expect(paneComposer($('t-row'))).toBe($('t-composer'))
    })

    it('skips an open edit box, which shares the composer\'s class', () => {
        const $ = panes()
        expect(paneComposer($('t-edit'))).toBe($('t-composer'))
    })

    it('returns null with no row or no composer above it', () => {
        expect(paneComposer(null)).toBeNull()
        document.body.innerHTML = '<div><div id="lone"></div></div>'
        expect(paneComposer(document.getElementById('lone'))).toBeNull()
    })
})
