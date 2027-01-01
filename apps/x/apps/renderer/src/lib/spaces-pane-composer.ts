// The composer a message row belongs to: the nearest one up the tree from the
// row, so a reply in the thread pane finds the thread's composer and a stream
// message the stream's, without either pane passing it down (2026-12-19,
// plans/message-edit-focus.md). Edit boxes share the composer's class and are
// skipped.
const COMPOSER = '.space-composer:not(.space-composer-edit) [contenteditable="true"]'

export function paneComposer(row: Element | null): HTMLElement | null {
    for (let el = row?.parentElement; el; el = el.parentElement) {
        const found = el.querySelector<HTMLElement>(COMPOSER)
        if (found) return found
    }
    return null
}
