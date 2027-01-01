import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { MessageEditBox } from './edit-box'
import { SpaceProfilesProvider } from './member-text'

// The inline editor mounts a real TipTap instance, a portalled mention menu
// and a layout-effect placement pass. These pin that it comes up clean and
// renders the body it was handed — the app-level check this can't do is
// whether it *looks* right, but a crash or an empty box shows up here.

afterEach(cleanup)

const member = (id: string, displayName: string) => ({ id, displayName, role: 'member' }) as unknown as spaces.Member

function mount(initial: string, onChange = vi.fn()) {
    const utils = render(
        <SpaceProfilesProvider members={[member('01HAAA', 'Harsh')]} here={new Set()} selfId="01HAAA">
            <MessageEditBox initial={initial} onChange={onChange} onSave={vi.fn()} onCancel={vi.fn()} />
        </SpaceProfilesProvider>,
    )
    return { ...utils, onChange }
}

describe('MessageEditBox', () => {
    it('mounts with the body already in the editor', () => {
        mount('hello @Harsh')
        expect(document.querySelector('.ProseMirror')?.textContent).toBe('hello @Harsh')
    })

    it('emits the baseline once on mount, so an untouched draft compares equal', () => {
        const { onChange } = mount('hello @Harsh')
        expect(onChange).toHaveBeenCalledWith('hello @Harsh')
    })

    it('keeps the composer surface: the formatting bar and the growth cap', () => {
        mount('hi')
        expect(screen.getByLabelText(/Bold/i)).toBeTruthy()
        // The edit variant lifts the composer's 10rem cap to half the window.
        expect(document.querySelector('.space-composer.space-composer-edit')).toBeTruthy()
    })

    it('shows no mention menu until an @ is typed', () => {
        mount('hello @Harsh')
        expect(document.querySelector('[data-slot="mention-menu"]')).toBeNull()
    })

    it('renders an empty body without crashing (an image-only message)', () => {
        mount('')
        expect(document.querySelector('.ProseMirror')?.textContent).toBe('')
    })

    it('Enter on a typed fence line opens a code block instead of saving', () => {
        const onSave = vi.fn()
        // The escaped form is how a literal ``` line is stored — a paragraph, not a fence.
        render(
            <SpaceProfilesProvider members={[]} here={new Set()} selfId="01HAAA">
                <MessageEditBox initial={'\\`\\`\\`'} onChange={vi.fn()} onSave={onSave} onCancel={vi.fn()} />
            </SpaceProfilesProvider>,
        )
        const pm = document.querySelector('.ProseMirror')!
        expect(pm.querySelector('pre')).toBeNull()
        fireEvent.keyDown(pm, { key: 'Enter' })
        expect(onSave).not.toHaveBeenCalled()
        expect(pm.querySelector('pre')).toBeTruthy()
    })

    // 2026-12-10: the composer's keys (ChatKeys), with Enter as the save.
    function mountKeys(initial: string) {
        const onSave = vi.fn()
        const onChange = vi.fn()
        render(
            <SpaceProfilesProvider members={[]} here={new Set()} selfId="01HAAA">
                <MessageEditBox initial={initial} onChange={onChange} onSave={onSave} onCancel={vi.fn()} />
            </SpaceProfilesProvider>,
        )
        return { pm: document.querySelector('.ProseMirror')!, onSave, onChange }
    }

    it.each([['prose', 'hello'], ['a code block', '```\nx = 1\n```']])('Enter saves from %s', (_name, initial) => {
        const { pm, onSave } = mountKeys(initial)
        fireEvent.keyDown(pm, { key: 'Enter' })
        expect(onSave).toHaveBeenCalledTimes(1)
    })

    it('Ctrl/⌘+Enter and Shift+Enter break the line instead of saving', () => {
        const { pm, onSave, onChange } = mountKeys('hello')
        fireEvent.keyDown(pm, { key: 'Enter', ctrlKey: true })
        fireEvent.keyDown(pm, { key: 'Enter', shiftKey: true })
        expect(onSave).not.toHaveBeenCalled()
        expect(pm.querySelectorAll('br:not(.ProseMirror-trailingBreak)').length).toBe(2)
        expect(onChange).toHaveBeenCalled()
    })

    // 2026-12-19, plans/message-edit-focus.md: the ⋯ menu handed the focus back
    // to its trigger after the box mounted, so the box claims it a frame later.
    it('takes the focus at the end and scrolls itself into view once open', async () => {
        const scrolled = vi.fn()
        const original = Element.prototype.scrollIntoView
        Element.prototype.scrollIntoView = scrolled
        // jsdom has no layout; TipTap's focus measures the caret to scroll to it.
        const rects = () => [new DOMRect()] as unknown as DOMRectList
        Range.prototype.getClientRects = rects
        Range.prototype.getBoundingClientRect = () => new DOMRect()
        try {
            const outside = document.createElement('button')
            document.body.appendChild(outside)
            mount('fix the typo')
            outside.focus()
            await vi.waitFor(() => expect(document.activeElement?.closest('.space-composer-edit')).toBeTruthy())
            const sel = window.getSelection()!
            expect(sel.anchorOffset).toBe('fix the typo'.length)
            expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ block: 'nearest' }))
            outside.remove()
        } finally {
            Element.prototype.scrollIntoView = original
            delete (Range.prototype as Partial<Range>).getClientRects
            delete (Range.prototype as Partial<Range>).getBoundingClientRect
        }
    })
})

