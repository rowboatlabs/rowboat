// @vitest-environment jsdom
import { Editor } from '@tiptap/core'
import StarterKit from '@tiptap/starter-kit'
import TaskList from '@tiptap/extension-task-list'
import TaskItem from '@tiptap/extension-task-item'
import { TableKit } from '@tiptap/extension-table'
import { afterEach, describe, expect, it } from 'vitest'
import { SLASH_COMMANDS, filterSlashCommands, slashQuery, type SlashCommand } from './slash-commands'

// The note editor's "/" menu (2026-12-23, sprint B6).
describe('slashQuery', () => {
    it('reads "/query" on an otherwise empty line, the cursor at its end', () => {
        expect(slashQuery('/', 1)).toBe('')
        expect(slashQuery('/h2', 3)).toBe('h2')
        expect(slashQuery('/bullet list', 12)).toBe('bullet list')
    })

    it('is no command in text, a path, or with the cursor elsewhere', () => {
        expect(slashQuery('see /usr/bin', 12)).toBeNull()
        expect(slashQuery('/usr/bin', 8)).toBeNull()
        expect(slashQuery('12/25', 5)).toBeNull()
        expect(slashQuery('/h2', 1)).toBeNull()
        expect(slashQuery('/a b c', 6)).toBeNull()
        expect(slashQuery('', 0)).toBeNull()
    })
})

describe('filterSlashCommands', () => {
    it('lists every block for a bare "/", in order', () => {
        expect(filterSlashCommands('').map((c) => c.id)).toEqual(['h1', 'h2', 'h3', 'bullet', 'numbered', 'task', 'quote', 'code', 'divider', 'table', 'callout'])
    })

    it('finds a block by name, id or keyword', () => {
        expect(filterSlashCommands('h2')[0]!.id).toBe('h2')
        expect(filterSlashCommands('todo')[0]!.id).toBe('task')
        expect(filterSlashCommands('hr')[0]!.id).toBe('divider')
        expect(filterSlashCommands('tab')[0]!.id).toBe('table')
        expect(filterSlashCommands('note')[0]!.id).toBe('callout')
        expect(filterSlashCommands('zzzz')).toEqual([])
    })

    it('has one of each, each with a label and a hint', () => {
        expect(new Set(SLASH_COMMANDS.map((c) => c.id)).size).toBe(SLASH_COMMANDS.length)
        for (const c of SLASH_COMMANDS) expect(c.label && c.hint).toBeTruthy()
    })
})

describe('running a command', () => {
    let editor: Editor | null = null
    afterEach(() => { editor?.destroy(); editor = null })

    /** An editor whose second line is "/<query>", the cursor after it, as the menu sees it. */
    function typed(query: string) {
        editor = new Editor({
            extensions: [StarterKit, TaskList, TaskItem.configure({ nested: true }), TableKit],
            content: { type: 'doc', content: [
                { type: 'paragraph', content: [{ type: 'text', text: 'Above' }] },
                { type: 'paragraph', content: [{ type: 'text', text: `/${query}` }] },
            ] },
        })
        const start = editor.state.doc.child(0).nodeSize + 1
        const end = start + query.length + 1
        editor.commands.setTextSelection(end)
        return { editor, range: { from: start, to: end } }
    }
    const run = (id: SlashCommand['id'], query: string = id) => {
        const { editor, range } = typed(query)
        SLASH_COMMANDS.find((c) => c.id === id)!.run(editor, range)
        return editor.getJSON().content!.slice(1)
    }

    it.each([
        ['h1', { type: 'heading', attrs: { level: 1 } }],
        ['h2', { type: 'heading', attrs: { level: 2 } }],
        ['h3', { type: 'heading', attrs: { level: 3 } }],
        ['bullet', { type: 'bulletList' }],
        ['numbered', { type: 'orderedList' }],
        ['task', { type: 'taskList' }],
        ['quote', { type: 'blockquote' }],
        ['code', { type: 'codeBlock' }],
        ['divider', { type: 'horizontalRule' }],
        ['table', { type: 'table' }],
    ] as const)('/%s turns the line into that block, the "/" gone', (id, block) => {
        const [first] = run(id)
        expect(first).toMatchObject(block)
        expect(JSON.stringify(first)).not.toContain('/')
    })

    it('/callout writes a GitHub alert quote with a line to type on', () => {
        const [first] = run('callout', 'note')
        expect(first).toMatchObject({ type: 'blockquote', content: [
            { type: 'paragraph', content: [{ type: 'text', text: '[!NOTE]' }] },
            { type: 'paragraph' },
        ] })
    })

    it('/table makes a 3 × 3 table with a header row', () => {
        const [table] = run('table') as Array<{ content: Array<{ content: Array<{ type: string }> }> }>
        expect(table!.content).toHaveLength(3)
        expect(table!.content[0]!.content).toHaveLength(3)
        expect(table!.content[0]!.content[0]!.type).toBe('tableHeader')
    })

    it('leaves the line above alone', () => {
        const { editor, range } = typed('h2')
        SLASH_COMMANDS.find((c) => c.id === 'h2')!.run(editor, range)
        expect(editor.state.doc.child(0).textContent).toBe('Above')
    })
})
