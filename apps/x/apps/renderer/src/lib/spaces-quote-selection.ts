// Quote what you selected (2026-12-25, plans/quote-reply.md). Quote reply
// always quoted the whole message; with text selected inside that message,
// the menus now offer "Quote selection" and quote just that. A selection
// that starts or ends outside the message (another row, the composer) is not
// this message's, so the whole message is quoted as before.

/** The text selected inside the message row `messageId`, trimmed; '' when none or it leaves the row. */
export function selectionInMessage(messageId: string, selection: Selection | null = window.getSelection()): string {
    if (!selection || selection.isCollapsed || selection.rangeCount === 0) return ''
    const inRow = (node: Node | null) => {
        const el = node instanceof Element ? node : node?.parentElement
        const row = el?.closest('[data-mid]')
        return !!row && row.getAttribute('data-mid') === messageId && !el?.closest('[contenteditable="true"]')
    }
    if (!inRow(selection.anchorNode) || !inRow(selection.focusNode)) return ''
    return selection.toString().trim()
}

/** The quote seeded into a composer: each line as a blockquote line, then the author, then a blank line. */
export function quoteMarkdown(text: string, author: string): string {
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    return `${lines.map((l) => (l.trim() ? `> ${l}` : '>')).join('\n')}\n> — ${author}\n\n`
}
