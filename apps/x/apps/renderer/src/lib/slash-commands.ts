import type { Editor, Range } from '@tiptap/core'
import { rankItems } from '@/lib/command-palette/rank'

// The note editor's "/" menu (2026-12-23, sprint B6): "/" on an empty line
// opens a short list of blocks to turn the line into, filtered as you type
// ("/h2", "/todo", "/table"). Each command first removes the typed "/query".

export interface SlashCommand {
    id: 'h1' | 'h2' | 'h3' | 'bullet' | 'numbered' | 'task' | 'quote' | 'code' | 'divider' | 'table' | 'callout'
    label: string
    /** What it writes, shown beside it: "##", "- [ ]". */
    hint: string
    keywords: string[]
    run: (editor: Editor, range: Range) => void
}

export const SLASH_COMMANDS: readonly SlashCommand[] = [
    { id: 'h1', label: 'Heading 1', hint: '#', keywords: ['h1', 'title', 'heading'], run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 1 }).run() },
    { id: 'h2', label: 'Heading 2', hint: '##', keywords: ['h2', 'subtitle', 'heading'], run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 2 }).run() },
    { id: 'h3', label: 'Heading 3', hint: '###', keywords: ['h3', 'heading'], run: (e, r) => e.chain().focus().deleteRange(r).setNode('heading', { level: 3 }).run() },
    { id: 'bullet', label: 'Bullet list', hint: '-', keywords: ['ul', 'unordered', 'list', 'bullets'], run: (e, r) => e.chain().focus().deleteRange(r).toggleBulletList().run() },
    { id: 'numbered', label: 'Numbered list', hint: '1.', keywords: ['ol', 'ordered', 'list', 'numbers'], run: (e, r) => e.chain().focus().deleteRange(r).toggleOrderedList().run() },
    { id: 'task', label: 'Task list', hint: '- [ ]', keywords: ['todo', 'checkbox', 'checklist', 'task'], run: (e, r) => e.chain().focus().deleteRange(r).toggleTaskList().run() },
    { id: 'quote', label: 'Quote', hint: '>', keywords: ['blockquote', 'citation'], run: (e, r) => e.chain().focus().deleteRange(r).toggleBlockquote().run() },
    { id: 'code', label: 'Code block', hint: '```', keywords: ['code', 'snippet', 'pre', 'monospace'], run: (e, r) => e.chain().focus().deleteRange(r).toggleCodeBlock().run() },
    { id: 'divider', label: 'Divider', hint: '---', keywords: ['hr', 'rule', 'separator', 'line'], run: (e, r) => e.chain().focus().deleteRange(r).setHorizontalRule().run() },
    { id: 'table', label: 'Table', hint: '3 × 3', keywords: ['grid', 'columns', 'rows'], run: (e, r) => e.chain().focus().deleteRange(r).insertTable({ rows: 3, cols: 3, withHeaderRow: true }).run() },
    // A GitHub-style alert (> [!NOTE]): plain markdown that GitHub and Obsidian
    // draw as a callout. The editor shows it as a quote for now.
    {
        id: 'callout',
        label: 'Callout',
        hint: '> [!NOTE]',
        keywords: ['note', 'alert', 'admonition', 'info', 'tip', 'warning'],
        run: (e, r) => e.chain().focus().deleteRange(r).insertContent({
            type: 'blockquote',
            content: [
                { type: 'paragraph', content: [{ type: 'text', text: '[!NOTE]' }] },
                { type: 'paragraph' },
            ],
        }).run(),
    },
]

/** The commands for what follows the "/", best match first; all of them, in order, for nothing typed. */
export function filterSlashCommands(query: string, commands: readonly SlashCommand[] = SLASH_COMMANDS): SlashCommand[] {
    const q = query.trim()
    if (!q) return [...commands]
    return rankItems(q, commands, { texts: (c) => [c.label, c.id, ...c.keywords], priority: (c) => commands.indexOf(c) }).map((r) => r.item)
}

/**
 * The "/query" being typed, when the cursor's block is a top-level paragraph
 * holding only it: "/" on an empty line, then letters, digits and at most one
 * space ("/bullet list"). Anything else in the line, or a "/" in the middle of
 * text (a path, a date), is not a command.
 */
export function slashQuery(blockText: string, cursorOffset: number): string | null {
    if (cursorOffset !== blockText.length) return null
    const m = /^\/([a-z0-9]*(?: [a-z0-9]*)?)$/i.exec(blockText)
    return m ? m[1]! : null
}
