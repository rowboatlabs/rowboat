// Double-click your own message to edit it (2026-12-21,
// plans/double-click-to-edit.md). A double-click on a word selects it — that
// stays the browser's; only a double-click that selected nothing but
// whitespace (blank space in the row: beside a short line, its padding) opens
// the editor. Anything that has its own click or double-click meaning is left
// alone: links, buttons (reaction chips, the hover toolbar, copy), the avatar
// and name, media and cards, code (double-clicked to pick out tokens) and an
// open editor.
const OWN_GESTURE = [
    'a', 'button', 'input', 'textarea', 'select', 'label',
    '[role="button"]', '[role="menuitem"]', '[role="link"]', '[role="checkbox"]',
    '[contenteditable="true"]',
    'img', 'video', 'audio', 'svg',
    'pre', 'code',
    '[data-slot="card"]',
].join(', ')

/** Whether a double-click at `target` inside a message row should open its editor. */
export function opensEdit(target: EventTarget | null, selection: string): boolean {
    if (!(target instanceof Element)) return false
    if (target.closest(OWN_GESTURE)) return false
    return selection.trim() === ''
}
