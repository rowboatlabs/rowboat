import { afterEach, describe, expect, it, vi } from 'vitest'
import { focusStreamAfterThread, replyBoxEscape } from './spaces-thread-escape'

afterEach(() => { document.body.innerHTML = ''; vi.restoreAllMocks() })

const frame = () => new Promise((r) => requestAnimationFrame(() => r(null)))
const rect = (top: number, bottom: number) => ({ top, bottom, height: bottom - top, left: 0, right: 100, width: 100, x: 0, y: top, toJSON: () => ({}) }) as DOMRect

function stream(rowTop: number) {
    document.body.innerHTML = `
        <div id="scroller" style="overflow-y: auto">
            <div id="row" data-mid="root" tabindex="0">Mocks</div>
        </div>
        <div class="space-composer"><div id="composer" contenteditable="true"></div></div>`
    const scroller = document.getElementById('scroller')!
    Object.defineProperty(scroller, 'scrollHeight', { value: 2000 })
    Object.defineProperty(scroller, 'clientHeight', { value: 500 })
    scroller.getBoundingClientRect = () => rect(0, 500)
    document.getElementById('row')!.getBoundingClientRect = () => rect(rowTop, rowTop + 60)
}

describe('replyBoxEscape (2026-12-22)', () => {
    it('closes from an empty box and only lets go of a draft', () => {
        expect(replyBoxEscape('')).toBe('close')
        expect(replyBoxEscape('  \n')).toBe('close')
        expect(replyBoxEscape('half a reply')).toBe('blur')
    })
})

describe('focusStreamAfterThread', () => {
    it('focuses the thread\'s message when it is on screen', async () => {
        stream(200)
        focusStreamAfterThread('root')
        await frame()
        expect(document.activeElement?.id).toBe('row')
    })

    it('falls back to the stream composer when the message is scrolled away', async () => {
        stream(900)
        focusStreamAfterThread('root')
        await frame()
        expect(document.activeElement?.id).toBe('composer')
    })

    it('leaves focus the reader already put somewhere', async () => {
        stream(200)
        const input = document.createElement('input')
        document.body.appendChild(input)
        focusStreamAfterThread('root')
        input.focus()
        await frame()
        expect(document.activeElement).toBe(input)
    })
})
