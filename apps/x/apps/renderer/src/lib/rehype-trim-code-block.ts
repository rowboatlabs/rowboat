type HastNode = { type: string; tagName?: string; value?: string; children?: HastNode[] }

/**
 * A fenced block's code without the newline the Markdown parser leaves after
 * its last line (2026-12-15, spaces-ux plans/code-block-copy.md). Streamdown
 * takes the code's text as it is: the block drew an empty numbered line under
 * the last one, and its Copy put a newline at the end, so a shell command
 * pasted into a terminal ran before it could be read or edited. One newline
 * goes; a blank line the author meant to keep before the fence stays.
 */
export function rehypeTrimCodeBlock() {
    const visit = (node: HastNode) => {
        if (node.type === 'element' && node.tagName === 'pre') {
            const code = node.children?.find((c) => c.type === 'element' && c.tagName === 'code')
            const last = code?.children?.at(-1)
            if (last?.type === 'text' && last.value?.endsWith('\n')) last.value = last.value.slice(0, -1)
            return
        }
        for (const child of node.children ?? []) visit(child)
    }
    return (tree: HastNode) => visit(tree)
}
