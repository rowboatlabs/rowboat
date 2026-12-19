import { afterEach, describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { caretContext, clearFormatting, closeFenceLine, composerExtensions, composerMarkdown, OPEN_LINK_EVENT, openFenceLine, quoteLineBackspace } from './composer-editor'

// The composer's contract: what the editor holds serializes back to the
// exact markdown the wire (and every downstream consumer: drafts, slash
// commands, @rowboat detection) expects. These tests pin that round trip.

let editors: Editor[] = []

function makeEditor(content = ''): Editor {
    const editor = new Editor({
        element: document.createElement('div'),
        extensions: composerExtensions(() => ''),
        content,
    })
    editors.push(editor)
    return editor
}

afterEach(() => {
    for (const e of editors) e.destroy()
    editors = []
})

/** A Backspace keydown at the caret — ProseMirror deletes an atom before the caret itself (no native editing in jsdom). */
function backspace(editor: Editor): void {
    editor.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Backspace', keyCode: 8, bubbles: true, cancelable: true }))
}

describe('markdown round trip', () => {
    const cases: [string, string][] = [
        ['plain text', 'hello world'],
        ['bold', '**bold** text'],
        ['italic', 'an *italic* word'],
        ['strike', '~~gone~~ now'],
        ['inline code', 'run `npm test` now'],
        ['link', '[docs](https://example.com)'],
        ['bullet list', '- one\n- two'],
        ['ordered list', '1. one\n2. two'],
        ['blockquote', '> quoted'],
        ['code block', '```\nconst x = 1\nconst y = 2\n```'],
        ['image', '![](https://example.com/cat.gif)'],
        ['two paragraphs', 'first\n\nsecond'],
        ['line break', 'first\nsecond'],
        ['slash command draft', '/ask how do I ship this'],
        ['mention text (prose)', '@Ada Lovelace can you look?'],
        ['member mention token', '[@Ada Lovelace](#member:01HADA) can you look?'],
        ['here token', 'standup [@here](#here)'],
        ['rowboat token', '[@rowboat](#rowboat) summarise this'],
        ['space token', 'see [#General](#space:01HSPACEGENERAL0000000000) for that'],
    ]
    it.each(cases)('%s', (_name, md) => {
        expect(composerMarkdown(makeEditor(md))).toBe(md)
    })

    it('serializes an empty doc to the empty string', () => {
        expect(composerMarkdown(makeEditor(''))).toBe('')
    })
})

describe('formatting commands produce wire markdown', () => {
    it('toggleBold', () => {
        const e = makeEditor('hello')
        e.chain().selectAll().toggleBold().run()
        expect(composerMarkdown(e)).toBe('**hello**')
    })

    it('toggleStrike', () => {
        const e = makeEditor('hello')
        e.chain().selectAll().toggleStrike().run()
        expect(composerMarkdown(e)).toBe('~~hello~~')
    })

    it('toggleBulletList', () => {
        const e = makeEditor('hello')
        e.chain().selectAll().toggleBulletList().run()
        expect(composerMarkdown(e)).toBe('- hello')
    })

    it('toggleBlockquote', () => {
        const e = makeEditor('hello')
        e.chain().selectAll().toggleBlockquote().run()
        expect(composerMarkdown(e)).toBe('> hello')
    })

    it('toggleCodeBlock turns the paragraph into a fence', () => {
        const e = makeEditor('hello')
        e.chain().selectAll().toggleCodeBlock().run()
        expect(composerMarkdown(e)).toBe('```\nhello\n```')
    })

    it('text typed inside a code block keeps literal markdown characters', () => {
        const e = makeEditor('```\nhello\n```')
        e.chain().focus('end').insertContent({ type: 'text', text: ' *raw*' }).run()
        expect(composerMarkdown(e)).toBe('```\nhello *raw*\n```')
    })

    it('a mention token parses to ONE atom node and serializes back to the same token', () => {
        const body = 'hey [@Ada Lovelace](#member:01HADA) and [@here](#here), [@rowboat](#rowboat) go'
        const editor = makeEditor(body)
        const mentions: Array<{ kind: string; id: string | null; label: string }> = []
        editor.state.doc.descendants((node) => {
            if (node.type.name === 'mention') mentions.push(node.attrs as { kind: string; id: string | null; label: string })
        })
        expect(mentions).toEqual([
            { kind: 'member', id: '01HADA', label: 'Ada Lovelace' },
            { kind: 'here', id: null, label: 'here' },
            { kind: 'rowboat', id: null, label: 'rowboat' },
        ])
        expect(composerMarkdown(editor)).toBe(body)
    })

    it('a space token is ONE atom node showing #Name, serialized back to the same token', () => {
        const body = 'moved to [#General](#space:01HSPACEGENERAL0000000000) today'
        const editor = makeEditor(body)
        const mentions: Array<{ kind: string; id: string | null; label: string }> = []
        editor.state.doc.descendants((node) => {
            if (node.type.name === 'mention') mentions.push(node.attrs as { kind: string; id: string | null; label: string })
        })
        expect(mentions).toEqual([{ kind: 'space', id: '01HSPACEGENERAL0000000000', label: 'General' }])
        expect(editor.view.dom.querySelector('[data-mention="space"]')?.textContent).toBe('#General')
        expect(composerMarkdown(editor)).toBe(body)
    })

    it('a space pill goes in one backspace, like a member pill', () => {
        const spacePill = makeEditor('see [#General](#space:01HSPACEGENERAL0000000000)')
        spacePill.commands.focus('end')
        backspace(spacePill)
        expect(composerMarkdown(spacePill)).toBe('see ')
        const memberPill = makeEditor('hey [@Ada](#member:01HADA)')
        memberPill.commands.focus('end')
        backspace(memberPill)
        expect(composerMarkdown(memberPill)).toBe('hey ')
    })

    it('Shift+Enter serializes as a newline, never a backslash escape', () => {
        const e = makeEditor('one')
        e.chain().focus('end').setHardBreak().insertContent({ type: 'text', text: 'two' }).run()
        expect(composerMarkdown(e)).toBe('one\ntwo')
    })

    it('Shift+Enter scrolls the caret into view, so a full box follows the new line', () => {
        const e = makeEditor('one')
        e.commands.focus('end')
        let scrolled = false
        e.on('transaction', ({ transaction }) => { scrolled ||= transaction.scrolledIntoView })
        e.view.dom.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', keyCode: 13, shiftKey: true, bubbles: true, cancelable: true }))
        expect(scrolled).toBe(true)
        e.commands.insertContent('two')
        expect(composerMarkdown(e)).toBe('one\ntwo')
    })

    it('a break before a line that opens a block leaves no stray backslash', () => {
        // CommonMark's `\` hard break renders as itself once the next line
        // starts a list/heading/quote — the case that put backslashes in
        // sent messages.
        const e = makeEditor('Plan:')
        e.chain().focus('end').setHardBreak().insertContent({ type: 'text', text: '- one' }).run()
        expect(composerMarkdown(e)).toBe('Plan:\n- one')
    })

    it('a break inside a list item indents the continuation', () => {
        const e = makeEditor('- one')
        e.chain().focus('end').setHardBreak().insertContent({ type: 'text', text: 'two' }).run()
        expect(composerMarkdown(e)).toBe('- one\n  two')
    })

    it('a bare @name stays text — nothing rewrites prose into an address', () => {
        const editor = makeEditor('@Ada Lovelace can you look?')
        let nodes = 0
        editor.state.doc.descendants((node) => {
            if (node.type.name === 'mention') nodes += 1
        })
        expect(nodes).toBe(0)
        expect(composerMarkdown(editor)).toBe('@Ada Lovelace can you look?')
    })
})

// jsdom has no ClipboardEvent; ProseMirror's paste entry points only hand
// the event to handlePaste, so any Event stands in.
const pasteEvent = () => new Event('paste') as unknown as ClipboardEvent
const nodeNames = (e: Editor) => e.state.doc.content.content.map((n) => n.type.name)
/** Keystrokes at the caret. (Any transaction lets StarterKit's TrailingNode add its empty paragraph after a trailing block.) */
const type = (e: Editor, text: string) => e.view.dispatch(e.state.tr.insertText(text))

describe('formatting boundaries', () => {
    it.each(['text', 'html'])('typing after a pasted %s link stays outside the link', (format) => {
        const e = makeEditor('')
        e.commands.focus('end')
        if (format === 'text') e.view.pasteText('https://example.com', pasteEvent())
        else e.view.pasteHTML('<a href="https://example.com">docs</a>', pasteEvent())
        type(e, ' normal text')
        expect(e.state.doc.firstChild!.lastChild!.marks).toEqual([])
        expect(e.view.dom.querySelector('a')?.textContent).toBe(format === 'text' ? 'https://example.com' : 'docs')
    })

    it('a link pasted with underline styling (docs, web pages) leaves no underline to type on into, and unlinks to plain text', () => {
        const e = makeEditor('')
        e.commands.focus('end')
        e.view.pasteHTML('<b style="font-weight:normal" id="docs-internal-guid-1"><a href="https://example.com"><span style="text-decoration:underline">docs</span></a></b>', pasteEvent())
        type(e, ' more')
        expect(e.state.doc.firstChild!.lastChild!.marks).toEqual([])
        expect(e.view.dom.querySelector('u')).toBeNull()
        e.chain().setTextSelection(2).extendMarkRange('link').unsetLink().run()
        expect(composerMarkdown(e)).toBe('docs more')
        expect(e.view.dom.innerHTML).toBe('<p>docs more</p>')
    })

    it('clear formatting strips the selection to plain paragraphs — marks, links, lists, quotes — and keeps mentions', () => {
        const e = makeEditor('- **bold** [docs](https://example.com) `code`\n\n> *quoted* [@Ada Lovelace](#member:01HADA)')
        e.commands.selectAll()
        clearFormatting(e)
        expect(composerMarkdown(e)).toBe('bold docs code\n\nquoted [@Ada Lovelace](#member:01HADA)')
    })

    it('clear formatting at a caret resets its block, and typing continues unformatted', () => {
        const code = makeEditor('intro\n\n```\nx = 1\n```')
        code.commands.focus('end')
        clearFormatting(code)
        expect(composerMarkdown(code)).toBe('intro\n\nx = 1')
        const bold = makeEditor('')
        bold.chain().focus().toggleBold().run()
        clearFormatting(bold)
        type(bold, 'plain')
        expect(composerMarkdown(bold)).toBe('plain')
    })

    it('editing inside a link preserves its formatting', () => {
        const e = makeEditor('[docs](https://example.com)')
        e.commands.setTextSelection(3)
        type(e, 'X')
        expect(composerMarkdown(e)).toBe('[doXcs](https://example.com)')
    })

    it('opens an empty code block after prose and allows prose after it', () => {
        const e = makeEditor('intro')
        e.chain().focus('end').toggleCodeBlock().run()
        type(e, 'code')
        e.commands.exitCode()
        type(e, 'after')
        expect(composerMarkdown(e)).toBe('intro\n\n```\ncode\n```\n\nafter')
    })

    it('formats only the current line after Shift+Enter', () => {
        const e = makeEditor('intro')
        e.chain().focus('end').setHardBreak().run()
        type(e, 'code')
        e.commands.toggleCodeBlock()
        expect(composerMarkdown(e)).toBe('intro\n\n```\ncode\n```')
        e.commands.toggleCodeBlock()
        expect(composerMarkdown(e)).toBe('intro\n\ncode')
    })

    it('opens an empty code block on a blank line after Shift+Enter', () => {
        const e = makeEditor('intro')
        e.chain().focus('end').setHardBreak().toggleCodeBlock().run()
        type(e, 'code')
        expect(composerMarkdown(e)).toBe('intro\n\n```\ncode\n```')
    })

    it('the code block shortcut preserves prose above and below the current line', () => {
        const e = makeEditor('**intro**\ncode\n*after*')
        e.commands.setTextSelection(9)
        e.commands.keyboardShortcut('Mod-Alt-Shift-c')
        expect(composerMarkdown(e)).toBe('**intro**\n\n```\ncode\n```\n\n*after*')
    })

    it('converts selected text while preserving surrounding prose', () => {
        const e = makeEditor('intro\ncode\nafter')
        e.commands.setTextSelection({ from: 7, to: 11 })
        e.commands.toggleCodeBlock()
        expect(composerMarkdown(e)).toBe('intro\n\n```\ncode\n```\n\nafter')
        e.commands.undo()
        expect(composerMarkdown(e)).toBe('intro\ncode\nafter')
    })
})

describe('fenced code', () => {
    it('a plain-text paste with a fence becomes a code block — lines, blank lines and the language kept, the prose around it literal', () => {
        const e = makeEditor('')
        e.commands.focus('end')
        e.view.pasteText('Try this:\n```ts\nconst a = 1\n\nconst b = *2*\n```\nthen run it', pasteEvent())
        expect(nodeNames(e)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
        expect(composerMarkdown(e)).toBe('Try this:\n\n```ts\nconst a = 1\n\nconst b = *2*\n```\n\nthen run it')
    })

    it('a pasted fence alone is one code block, and one pasted after typed text lands under it', () => {
        const alone = makeEditor('')
        alone.commands.focus('end')
        alone.view.pasteText('```\nconst x = 1\nconst y = 2\n```', pasteEvent())
        expect(composerMarkdown(alone)).toBe('```\nconst x = 1\nconst y = 2\n```')
        const after = makeEditor('hello')
        after.commands.focus('end')
        after.view.pasteText('```\ncode\n```', pasteEvent())
        expect(composerMarkdown(after)).toBe('hello\n\n```\ncode\n```')
        // Mid-sentence, the block splits the paragraph rather than merging into it.
        const mid = makeEditor('hello world')
        mid.commands.setTextSelection(6)
        mid.view.pasteText('```\ncode\n```', pasteEvent())
        expect(nodeNames(mid)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
    })

    it('a pasted <pre> block (a rendered page, a code editor) stays a block after typed text too', () => {
        const e = makeEditor('here is the error:')
        e.commands.focus('end')
        e.view.pasteHTML('<pre><code class="language-sh">npm ERR! code 1</code></pre>', pasteEvent())
        expect(composerMarkdown(e)).toBe('here is the error:\n\n```sh\nnpm ERR! code 1\n```')
    })

    it('an unclosed fence, and text without one, paste as before — literal lines', () => {
        const open = makeEditor('')
        open.commands.focus('end')
        open.view.pasteText('```\ncode', pasteEvent())
        expect(composerMarkdown(open)).toBe('\\`\\`\\`\n\ncode')
        const plain = makeEditor('')
        plain.commands.focus('end')
        plain.view.pasteText('line1\nline2', pasteEvent())
        expect(composerMarkdown(plain)).toBe('line1\n\nline2')
    })

    it('an HTML paste whose fence lines arrived as paragraphs, or as one paragraph of hard breaks, folds into a code block', () => {
        const paragraphs = makeEditor('')
        paragraphs.commands.focus('end')
        paragraphs.view.pasteHTML('<p><strong>bold</strong> intro</p><p>```</p><p>x = 1</p><p>```</p>', pasteEvent())
        expect(composerMarkdown(paragraphs)).toBe('**bold** intro\n\n```\nx = 1\n```')
        const breaks = makeEditor('')
        breaks.commands.focus('end')
        breaks.view.pasteHTML('<p>see:<br>```py<br>print(1)<br>```<br>done</p>', pasteEvent())
        expect(nodeNames(breaks)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
        expect(composerMarkdown(breaks)).toBe('see:\n\n```py\nprint(1)\n```\n\ndone')
    })

    it('openFenceLine turns a typed ```lang line into a code block, alone or under prose', () => {
        const alone = makeEditor('\\`\\`\\`js')
        alone.commands.focus('end')
        expect(openFenceLine(alone)).toBe(true)
        expect(nodeNames(alone)).toEqual(['codeBlock', 'paragraph'])
        type(alone, 'let a')
        expect(composerMarkdown(alone)).toBe('```js\nlet a\n```')
        const under = makeEditor('intro')
        under.chain().focus('end').setHardBreak().run()
        type(under, '```')
        expect(openFenceLine(under)).toBe(true)
        expect(nodeNames(under)).toEqual(['paragraph', 'codeBlock', 'paragraph'])
        type(under, 'x')
        expect(composerMarkdown(under)).toBe('intro\n\n```\nx\n```')
    })

    it('openFenceLine leaves any other line alone', () => {
        const e = makeEditor('not a fence')
        e.commands.focus('end')
        expect(openFenceLine(e)).toBe(false)
        expect(composerMarkdown(e)).toBe('not a fence')
    })

    it('closeFenceLine on a typed closing ``` leaves the block for the paragraph after it; a code line stays code', () => {
        const e = makeEditor('```\nhello\n```')
        e.commands.focus('end')
        type(e, '\n```')
        expect(closeFenceLine(e)).toBe(true)
        // The editor's own trailing paragraph is reused, not doubled.
        expect(nodeNames(e)).toEqual(['codeBlock', 'paragraph'])
        type(e, 'after')
        expect(composerMarkdown(e)).toBe('```\nhello\n```\n\nafter')
        const code = makeEditor('```\nhello\n```')
        code.commands.focus('end')
        expect(closeFenceLine(code)).toBe(false)
        expect(composerMarkdown(code)).toBe('```\nhello\n```')
    })

    it('closeFenceLine on a block holding nothing but the closer drops the block', () => {
        const e = makeEditor('```\n```')
        e.commands.focus('end')
        type(e, '```')
        expect(nodeNames(e)).toEqual(['codeBlock', 'paragraph'])
        expect(closeFenceLine(e)).toBe(true)
        expect(nodeNames(e)).toEqual(['paragraph'])
        expect(composerMarkdown(e)).toBe('')
    })
})

describe('caretContext', () => {
    it('reports the text before the caret in the current block', () => {
        const e = makeEditor('hello @ro')
        e.commands.focus('end')
        expect(caretContext(e)).toEqual({ text: 'hello @ro', from: e.state.selection.from })
    })

    it('reads a hard break as a newline, so "@" after Shift+Enter sits on a word boundary', () => {
        const e = makeEditor('hello')
        e.chain().focus('end').setHardBreak().insertContent({ type: 'text', text: '@ro' }).run()
        expect(caretContext(e)?.text).toBe('hello\n@ro')
    })

    it('is null for a range selection and inside code', () => {
        const e = makeEditor('hello')
        e.commands.selectAll()
        expect(caretContext(e)).toBeNull()
        const code = makeEditor('```\nx\n```')
        code.commands.focus('end')
        expect(caretContext(code)).toBeNull()
    })
})

// 2026-12-10: Slack's sending and multi-line keys, measured key by key in
// Slack's web composer. Keys go through the real keymaps (keydown events).
describe('sending and multi-line keys (Slack parity)', () => {
    function keyed(content = '') {
        let sent = 0
        let at = ''
        const editor = new Editor({
            element: document.createElement('div'),
            extensions: composerExtensions(() => '', () => {
                sent += 1
                at = composerMarkdown(editor)
            }),
            content,
        })
        editors.push(editor)
        editor.commands.focus('end')
        return { editor, sent: () => sent, sentText: () => at }
    }
    const keyCodes: Record<string, number> = { Enter: 13, Backspace: 8, Tab: 9 }
    function press(e: Editor, key: string, mods: { shift?: boolean; ctrl?: boolean; alt?: boolean } = {}): boolean {
        const ev = new KeyboardEvent('keydown', { key, keyCode: keyCodes[key], shiftKey: !!mods.shift, ctrlKey: !!mods.ctrl, altKey: !!mods.alt, bubbles: true, cancelable: true })
        e.view.dom.dispatchEvent(ev)
        return ev.defaultPrevented
    }
    const shiftEnter = (e: Editor, times = 1) => { for (let i = 0; i < times; i++) press(e, 'Enter', { shift: true }) }

    it.each([
        ['prose', 'hello'],
        ['a quote', '> quoted'],
        ['a list', '- item'],
        ['a code block', '```\nconst x = 1\n```'],
    ])('Enter sends from %s, leaving the text as it was', (_name, md) => {
        const k = keyed(md)
        expect(press(k.editor, 'Enter')).toBe(true)
        expect(k.sent()).toBe(1)
        expect(k.sentText()).toBe(md)
    })

    it.each([['Shift', { shift: true }], ['Ctrl/⌘', { ctrl: true }], ['Alt', { alt: true }]] as const)('%s+Enter starts a new line and never sends', (_name, mods) => {
        const k = keyed('one')
        press(k.editor, 'Enter', mods)
        type(k.editor, 'two')
        expect(k.sent()).toBe(0)
        expect(composerMarkdown(k.editor)).toBe('one\ntwo')
    })

    it('Shift+Enter over a selection replaces it with the new line', () => {
        const k = keyed('one two')
        k.editor.commands.setTextSelection({ from: 4, to: 5 })
        shiftEnter(k.editor)
        expect(composerMarkdown(k.editor)).toBe('one\ntwo')
    })

    it('Enter on a line that is only an opening fence opens the block instead of sending', () => {
        const k = keyed('\\`\\`\\`ts')
        press(k.editor, 'Enter')
        expect(k.sent()).toBe(0)
        expect(nodeNames(k.editor)).toEqual(['codeBlock', 'paragraph'])
        type(k.editor, 'let a')
        expect(composerMarkdown(k.editor)).toBe('```ts\nlet a\n```')
    })

    it('Enter after a typed closing fence sends without the fence line', () => {
        const k = keyed('```\nhello\n```')
        type(k.editor, '\n```')
        press(k.editor, 'Enter')
        expect(k.sent()).toBe(1)
        expect(k.sentText()).toBe('```\nhello\n```')
    })

    describe('a quote', () => {
        it('Shift+Enter continues it; the third press, on two empty lines, leaves without them', () => {
            const k = keyed('> this')
            shiftEnter(k.editor)
            type(k.editor, 'more')
            expect(composerMarkdown(k.editor)).toBe('> this\n> more')
            shiftEnter(k.editor, 2)
            expect(nodeNames(k.editor)).toEqual(['blockquote', 'paragraph'])
            expect(composerMarkdown(k.editor)).toBe('> this\n> more')
            shiftEnter(k.editor)
            type(k.editor, 'after')
            expect(composerMarkdown(k.editor)).toBe('> this\n> more\n\nafter')
        })

        it('an empty quote (just "> ") goes after two more presses', () => {
            const k = keyed('')
            k.editor.commands.toggleBlockquote()
            shiftEnter(k.editor, 2)
            expect(nodeNames(k.editor)).toEqual(['paragraph'])
            type(k.editor, 'plain')
            expect(composerMarkdown(k.editor)).toBe('plain')
        })

        it('Shift+Enter mid-line splits the line inside the quote', () => {
            const k = keyed('> abcd')
            k.editor.commands.setTextSelection(4)
            shiftEnter(k.editor, 3)
            // Not at the quote's end: the lines stay, however many are empty.
            expect(composerMarkdown(k.editor)).toBe('> ab\n> \n> \n> cd')
        })

        it('Backspace on its empty last line moves the caret out under it', () => {
            const k = keyed('> this')
            shiftEnter(k.editor)
            press(k.editor, 'Backspace')
            type(k.editor, 'after')
            expect(composerMarkdown(k.editor)).toBe('> this\n\nafter')
        })

        it('Backspace at the start of the line under it joins that line to its last line', () => {
            const k = keyed('> q\n\np')
            k.editor.commands.setTextSelection(k.editor.state.doc.child(0).nodeSize + 1)
            press(k.editor, 'Backspace')
            expect(composerMarkdown(k.editor)).toBe('> qp')
        })

        it('Backspace anywhere else is the editor\'s own (not handled here)', () => {
            const k = keyed('> this')
            expect(quoteLineBackspace(k.editor)).toBe(false)
            shiftEnter(k.editor)
            type(k.editor, 'x')
            expect(quoteLineBackspace(k.editor)).toBe(false)
        })
    })

    describe('a code block', () => {
        it('Shift+Enter adds a line; the third press, on two empty lines, leaves without them', () => {
            const k = keyed('```\ncode\n```')
            shiftEnter(k.editor)
            type(k.editor, 'more')
            expect(composerMarkdown(k.editor)).toBe('```\ncode\nmore\n```')
            shiftEnter(k.editor, 3)
            type(k.editor, 'after')
            expect(composerMarkdown(k.editor)).toBe('```\ncode\nmore\n```\n\nafter')
        })

        it('an empty block goes after two empty lines', () => {
            const k = keyed('')
            k.editor.commands.toggleCodeBlock()
            shiftEnter(k.editor, 3)
            expect(nodeNames(k.editor)).toEqual(['paragraph'])
        })
    })

    describe('a list', () => {
        it('Shift+Enter makes the next item; on an empty one it leaves the list', () => {
            const k = keyed('- a')
            shiftEnter(k.editor)
            type(k.editor, 'b')
            shiftEnter(k.editor, 2)
            type(k.editor, 'after')
            expect(composerMarkdown(k.editor)).toBe('- a\n- b\n\nafter')
        })

        it('Shift+Enter mid-item splits it', () => {
            const k = keyed('- abcd')
            k.editor.commands.setTextSelection(5)
            shiftEnter(k.editor)
            expect(composerMarkdown(k.editor)).toBe('- ab\n- cd')
        })

        it('Tab indents an item', () => {
            const k = keyed('- a\n- b')
            expect(press(k.editor, 'Tab')).toBe(true)
            expect(composerMarkdown(k.editor)).toBe('- a\n  - b')
        })
    })

    // Input rules run on typed text only: insertText through the view's handleTextInput.
    function typeKeys(e: Editor, text: string) {
        for (const ch of text) {
            const { from, to } = e.state.selection
            const handled = e.view.someProp('handleTextInput', (f) => f(e.view, from, to, ch, () => e.state.tr.insertText(ch, from, to)))
            if (!handled) e.view.dispatch(e.state.tr.insertText(ch, from, to))
        }
    }

    it.each([
        ['- ', 'Checklist:\n\n- Merge\n- Deploy\n\nDone?'],
        ['1. ', 'Checklist:\n\n1. Merge\n2. Deploy\n\nDone?'],
    ])('"%s" typed on a new line under prose starts a list, whose items continue on Shift+Enter', (marker, want) => {
        const k = keyed('')
        typeKeys(k.editor, 'Checklist:')
        shiftEnter(k.editor)
        typeKeys(k.editor, `${marker}Merge`)
        shiftEnter(k.editor)
        typeKeys(k.editor, 'Deploy')
        shiftEnter(k.editor, 2)
        typeKeys(k.editor, 'Done?')
        expect(composerMarkdown(k.editor)).toBe(want)
    })

    it('"> " typed on a new line under prose starts a quote', () => {
        const k = keyed('')
        typeKeys(k.editor, 'Harsh asked:')
        shiftEnter(k.editor)
        typeKeys(k.editor, '> ship tonight?')
        expect(nodeNames(k.editor)).toEqual(['paragraph', 'blockquote', 'paragraph'])
        expect(composerMarkdown(k.editor)).toBe('Harsh asked:\n\n> ship tonight?')
    })

    it('"- " after anything but a line break stays text', () => {
        const k = keyed('')
        typeKeys(k.editor, 'a - b')
        expect(composerMarkdown(k.editor)).toBe('a - b')
    })

    it('Tab outside a list stays in the box and changes nothing', () => {
        const k = keyed('ab')
        expect(press(k.editor, 'Tab')).toBe(true)
        expect(composerMarkdown(k.editor)).toBe('ab')
    })
})

// ⌘⇧U asks the formatting bar for its link popover (2026-12-16, spaces-ux plans/composer-formatting-shortcuts.md).
describe('⌘⇧U', () => {
    const press = (editor: Editor) => {
        const key = new KeyboardEvent('keydown', { key: 'U', code: 'KeyU', keyCode: 85, ctrlKey: true, shiftKey: true, bubbles: true, cancelable: true })
        editor.view.dom.dispatchEvent(key)
        return key.defaultPrevented
    }

    it('asks the bar for the link popover, and takes the key when the bar answers', () => {
        const editor = makeEditor('see the docs')
        let asked = 0
        editor.view.dom.addEventListener(OPEN_LINK_EVENT, (e) => { asked++; e.preventDefault() })
        expect(press(editor)).toBe(true)
        expect(asked).toBe(1)
        expect(composerMarkdown(editor)).toBe('see the docs')
    })

    it('leaves the key alone when no bar is listening', () => {
        const editor = makeEditor('see the docs')
        expect(press(editor)).toBe(false)
    })
})
