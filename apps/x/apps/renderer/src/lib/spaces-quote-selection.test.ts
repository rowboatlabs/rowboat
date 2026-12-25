import { afterEach, describe, expect, it } from 'vitest'
import { quoteMarkdown, selectionInMessage } from './spaces-quote-selection'

afterEach(() => { document.body.innerHTML = ''; window.getSelection()!.removeAllRanges() })

function select(from: Node, fromOffset: number, to: Node, toOffset: number) {
    const r = document.createRange()
    r.setStart(from, fromOffset)
    r.setEnd(to, toOffset)
    window.getSelection()!.removeAllRanges()
    window.getSelection()!.addRange(r)
}

// 2026-12-25, plans/quote-reply.md.
describe('selectionInMessage', () => {
    function rows() {
        document.body.innerHTML = '<div data-mid="m1"><p id="a">Monday we freeze the branch.</p></div><div data-mid="m2"><p id="b">Tuesday we ship.</p></div><div class="space-composer"><div contenteditable="true"><p id="c">draft</p></div></div>'
        return (id: string) => document.getElementById(id)!.firstChild!
    }

    it('returns the text selected inside that message', () => {
        const t = rows()
        select(t('a'), 10, t('a'), 16)
        expect(selectionInMessage('m1')).toBe('freeze')
    })

    it('is empty with nothing selected, or a selection in another message', () => {
        const t = rows()
        expect(selectionInMessage('m1')).toBe('')
        select(t('b'), 0, t('b'), 7)
        expect(selectionInMessage('m1')).toBe('')
    })

    it('is empty when the selection runs out of the message or sits in an editor', () => {
        const t = rows()
        select(t('a'), 0, t('b'), 7)
        expect(selectionInMessage('m1')).toBe('')
        document.body.innerHTML = '<div data-mid="m1"><div contenteditable="true"><p id="e">editing</p></div></div>'
        const e = document.getElementById('e')!.firstChild!
        select(e, 0, e, 4)
        expect(selectionInMessage('m1')).toBe('')
    })
})

describe('quoteMarkdown', () => {
    it('quotes each line, keeps blank lines inside the quote, and signs it', () => {
        expect(quoteMarkdown('one\n\ntwo', 'Harsh')).toBe('> one\n>\n> two\n> — Harsh\n\n')
    })
})
