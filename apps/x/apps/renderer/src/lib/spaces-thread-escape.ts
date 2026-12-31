// Escape and the thread pane (2026-12-22, plans/thread-escape-close.md).
// Opening a thread puts the focus in its Reply box, and Escape there did
// nothing; from anywhere else in the pane it closed the pane and dropped the
// focus to <body>. Now an empty Reply box closes the pane, a box with a draft
// lets go of the focus first (the draft is kept; the next Escape closes), and
// the focus lands back in the stream.

/** What Escape in the thread's Reply box does, given its draft. */
export function replyBoxEscape(draft: string): 'close' | 'blur' {
    return draft.trim() === '' ? 'close' : 'blur'
}

function scroller(el: Element): Element | null {
    for (let s = el.parentElement; s; s = s.parentElement) {
        if (s.scrollHeight > s.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(s).overflowY)) return s
    }
    return null
}

/** Whether the row is fully inside what its scroller shows. */
function onScreen(row: Element): boolean {
    const r = row.getBoundingClientRect()
    if (r.height === 0) return false
    const s = scroller(row)
    const box = s ? s.getBoundingClientRect() : { top: 0, bottom: window.innerHeight }
    return r.top >= box.top && r.bottom <= box.bottom
}

/**
 * After the pane closes, hand the focus back to the stream: the thread's root
 * row when it is on screen (where the reader opened it), else the stream's
 * composer. Focus that already went somewhere is left alone.
 */
export function focusStreamAfterThread(rootMessageId: string): void {
    requestAnimationFrame(() => {
        const active = document.activeElement
        if (active && active !== document.body) return
        const row = [...document.querySelectorAll<HTMLElement>(`[data-mid="${CSS.escape(rootMessageId)}"]`)].find((r) => r.tabIndex >= 0 && onScreen(r))
        if (row) return row.focus({ preventScroll: true })
        document.querySelector<HTMLElement>('.space-composer:not(.space-composer-edit) [contenteditable="true"]')?.focus()
    })
}
