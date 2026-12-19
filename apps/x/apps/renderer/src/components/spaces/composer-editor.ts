import { Extension, InputRule, Node, mergeAttributes, type Editor, type Command } from '@tiptap/core'
import { Fragment, Slice, type Mark, type Node as ProseMirrorNode, type NodeType, type Schema } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection, type Transaction } from '@tiptap/pm/state'
import { findWrapping } from '@tiptap/pm/transform'
import StarterKit from '@tiptap/starter-kit'
import Link from '@tiptap/extension-link'
import Image from '@tiptap/extension-image'
import Placeholder from '@tiptap/extension-placeholder'
import { Markdown } from 'tiptap-markdown'
import { mentionToken, type MentionRef } from '@x/shared/dist/spaces.js'
import { ReactNodeViewRenderer } from '@tiptap/react'
import { pillText, type MentionAttrs } from '@/components/spaces/composer-mention'
import { MentionView } from '@/components/spaces/mention-view'

// The Spaces composer's TipTap setup. The editor is the input surface only —
// markdown stays the wire format: tiptap-markdown parses drafts/seeds INTO
// the doc, and composerMarkdown() serializes the doc back out on every
// update, so everything downstream of the composer (drafts, slash commands,
// @rowboat detection, buildBody) keeps operating on the same markdown string
// a textarea used to hold. StarterKit's input rules give the editor behavior
// of `**bold**` converting live as you type.

/**
 * 2026-11-05: Clear formatting — the selection's marks (links included) come
 * off and its blocks (lists, quotes, code) go back to plain paragraphs; with
 * only a caret, its block resets and typing continues unformatted.
 */
export function clearFormatting(editor: Editor): boolean {
    return editor.chain().focus().unsetAllMarks().clearNodes().command(({ tr }) => {
        tr.setStoredMarks([])
        return true
    }).run()
}

/**
 * ⌘⇧U asks the editor's formatting bar to open its link popover (2026-12-16,
 * spaces-ux plans/composer-formatting-shortcuts.md). ⌘K is the app's search
 * everywhere, claimed before the editor, so the link takes Slack's chord. The
 * popover's state is the bar's, so the key is an event on the editor's DOM;
 * the bar marks it handled, and with no bar listening the key is left alone.
 */
export const OPEN_LINK_EVENT = 'spaces:open-link'

/**
 * the conversation formatting chords on top of TipTap's defaults (⌘B/⌘I bold/italic,
 * ⌘E code, ⌘⇧7/8 ordered/bullet come built in).
 */
const ChatFormatKeys = Extension.create({
    name: 'chatFormatKeys',
    addKeyboardShortcuts() {
        return {
            'Mod-Shift-u': () => {
                const asked = new CustomEvent(OPEN_LINK_EVENT, { cancelable: true })
                this.editor.view.dom.dispatchEvent(asked)
                return asked.defaultPrevented
            },
            'Mod-Shift-x': () => this.editor.commands.toggleStrike(),
            'Mod-Shift-c': () => this.editor.commands.toggleCode(),
            'Mod-Shift-9': () => this.editor.commands.toggleBlockquote(),
            'Mod-Alt-Shift-c': () => this.editor.commands.toggleCodeBlock(),
            'Mod-\\': () => clearFormatting(this.editor),
        }
    },
})

/**
 * Shift+Enter writes a plain newline, not CommonMark's backslash escape.
 *
 * tiptap-markdown serializes a hard break as `\` followed by a newline, which
 * only reads as a line break while the paragraph keeps going: the moment the
 * next line opens a block of its own (`- item`, `# heading`, `> quote`), the
 * backslash has nothing to escape and renders as itself. That is where the
 * trailing backslashes in sent messages came from, and every plain-text
 * surface off the same body (copies, quotes, excerpts, thread titles, the
 * text handed to @rowboat) showed them unconditionally. A newline carries the
 * break instead — the composer parses one straight back to a hard break
 * (markdown-it `breaks`), and so does every renderer of a space body. Inside
 * a table a newline would end the row, so those keep the HTML break.
 */
function serializeHardBreak(
    state: { write(text: string): void; inTable?: boolean },
    node: ProseMirrorNode,
    parent: ProseMirrorNode,
    index: number,
): void {
    for (let i = index + 1; i < parent.childCount; i++) {
        if (parent.child(i).type !== node.type) {
            state.write(state.inTable ? '<br>' : '\n')
            return
        }
    }
}

// 2026-09-29: Chat newlines are hard breaks; isolate code from surrounding
// prose instead of letting the block command convert the entire paragraph.
function chatCodeBlock(fallback: Command, attrs?: { language: string }): Command {
    return (props) => {
        const { state, tr, dispatch } = props
        const { $from, $to, empty } = state.selection
        if ($from.depth !== 1 || !$from.sameParent($to) || $from.parent.type.name !== 'paragraph') {
            return fallback(props)
        }
        const paragraph = $from.parent
        let from = $from.parentOffset
        let to = $to.parentOffset
        if (empty) {
            let lineStart = 0
            let lineEnd = paragraph.content.size
            let hasBreak = false
            paragraph.forEach((child, offset) => {
                if (child.type.name !== 'hardBreak') return
                hasBreak = true
                if (offset < from) lineStart = offset + child.nodeSize
                else if (lineEnd === paragraph.content.size) lineEnd = offset
            })
            if (hasBreak) {
                from = lineStart
                to = lineEnd
            }
        }
        const code = paragraph.textBetween(from, to, '\n', '\n')
        let before = paragraph.content.cut(0, from)
        let after = paragraph.content.cut(to)
        if (before.lastChild?.type.name === 'hardBreak') before = before.cut(0, before.size - 1)
        if (after.firstChild?.type.name === 'hardBreak') after = after.cut(1)
        const blocks: ProseMirrorNode[] = []
        if (before.size) blocks.push(paragraph.copy(before))
        const codeAt = $from.before() + blocks.reduce((size, node) => size + node.nodeSize, 0)
        blocks.push(state.schema.nodes.codeBlock!.create(attrs, code ? state.schema.text(code) : null))
        if (after.size) blocks.push(paragraph.copy(after))
        if (dispatch) {
            tr.replaceWith($from.before(), $from.after(), blocks)
            tr.setSelection(TextSelection.create(tr.doc, codeAt + 1 + code.length))
            tr.setStoredMarks([])
        }
        return true
    }
}

// 2026-09-29: Override the kit-owned nodes so chat line boundaries and
// Markdown serialization agree without registering duplicate extensions.
const ChatStarterKit = StarterKit.extend({
    addExtensions() {
        return (this.parent?.() ?? []).map((extension) =>
            extension.name === 'hardBreak'
                ? extension.extend({
                    addStorage: () => ({ markdown: { serialize: serializeHardBreak, parse: {} } }),
                    // 2026-12-10: the new-line keys are ChatKeys' (below).
                    addKeyboardShortcuts: () => ({}),
                })
                : extension.name === 'codeBlock'
                    ? extension.extend({
                        addCommands() {
                            const parent = this.parent!()
                            return {
                                ...parent,
                                toggleCodeBlock: (attrs) => chatCodeBlock(parent.toggleCodeBlock!(attrs), attrs),
                            }
                        },
                    })
                    : extension,
        )
    },
})

function refOf(attrs: MentionAttrs): MentionRef {
    if (attrs.kind === 'member' || attrs.kind === 'space') return { kind: attrs.kind, id: attrs.id ?? '', label: attrs.label }
    return { kind: attrs.kind }
}

/**
 * A mention as ONE node (the Discord/Slack composer shape): an inline atom
 * carrying kind + id + label, rendered as a pill, deleted in one backspace,
 * serialized to the wire's link token (`[@Name](#member:<id>)`, `[@here](#here)`,
 * `[@rowboat](#rowboat)`, `[#Name](#space:<id>)` — protocol mentions.ts) and
 * parsed back from it, so drafts, seeds, and the inline edit box round-trip.
 * The autocomplete inserts it; nothing ever rewrites typed text into an address.
 */
export const MentionNode = Node.create({
    name: 'mention',
    group: 'inline',
    inline: true,
    atom: true,
    selectable: false,
    // Above Link (1000): markdown-it hands the parser `<a href="#member:…">`,
    // and the link mark must not claim it first.
    priority: 1001,
    addAttributes() {
        return { kind: { default: 'member' }, id: { default: null }, label: { default: '' } }
    },
    parseHTML() {
        return [
            // Rule priority (ProseMirror's, not TipTap's): mark rules are
            // collected before node rules at equal priority, so without this
            // the Link mark would claim the anchor first.
            {
                tag: 'a[href^="#member:"]',
                priority: 1001,
                getAttrs: (el) => {
                    const a = el as HTMLAnchorElement
                    const id = decodeURIComponent((a.getAttribute('href') ?? '').slice('#member:'.length))
                    return id ? { kind: 'member', id, label: (a.textContent ?? '').replace(/^@/, '') } : false
                },
            },
            {
                tag: 'a[href^="#space:"]',
                priority: 1001,
                getAttrs: (el) => {
                    const a = el as HTMLAnchorElement
                    const id = decodeURIComponent((a.getAttribute('href') ?? '').slice('#space:'.length))
                    return id ? { kind: 'space', id, label: (a.textContent ?? '').replace(/^#/, '') } : false
                },
            },
            { tag: 'a[href="#here"]', priority: 1001, getAttrs: () => ({ kind: 'here', id: null, label: 'here' }) },
            { tag: 'a[href="#rowboat"]', priority: 1001, getAttrs: () => ({ kind: 'rowboat', id: null, label: 'rowboat' }) },
            {
                tag: 'span[data-mention]',
                priority: 1001,
                getAttrs: (el) => ({
                    kind: el.getAttribute('data-mention'),
                    id: el.getAttribute('data-id') || null,
                    label: el.getAttribute('data-label') ?? '',
                }),
            },
        ]
    },
    renderHTML({ node, HTMLAttributes }) {
        const attrs = node.attrs as MentionAttrs
        return [
            'span',
            mergeAttributes(HTMLAttributes, {
                'data-mention': attrs.kind,
                'data-id': attrs.id ?? '',
                'data-label': pillText(attrs).slice(1),
                class: 'composer-mention',
            }),
            pillText(attrs),
        ]
    },
    renderText({ node }) {
        return pillText(node.attrs as MentionAttrs)
    },
    // 2026-12-05: drawn by a React view, so an agent's pill carries the caret to its options (agent-chip.tsx).
    addNodeView() {
        return ReactNodeViewRenderer(MentionView, { as: 'span' })
    },
    addStorage() {
        return {
            markdown: {
                serialize(state: { write(text: string): void }, node: ProseMirrorNode) {
                    state.write(mentionToken(refOf(node.attrs as MentionAttrs)))
                },
                parse: {
                    // handled by markdown-it (a link) + parseHTML above
                },
            },
        }
    },
})

// ---------------------------------------------------------------------------
// Fenced code. Markdown nodes come from input rules and the toolbar; a fence
// typed or pasted as TEXT is just backticks in a paragraph, and the
// serializer escapes those (\`\`\`), so the posted message showed the
// backticks instead of a code block. Three paths make a real codeBlock node
// of it: a plain-text paste (clipboardTextParser — the fence's lines land
// verbatim, blank lines included), an HTML paste whose lines arrived as
// paragraphs (transformPasted), and a fence line typed at the caret
// (openFenceLine / closeFenceLine, which ChatKeys wires to Enter and
// Shift+Enter). The prose around a fence stays literal, as every paste does.
// ---------------------------------------------------------------------------

interface FenceOpen {
    /** The fence marker (``` or ~~~, possibly longer); the closer must match it. */
    marker: string
    language: string
}

/** A line that opens a fence: the marker, then an optional info string whose first word is the language. */
function matchFenceOpen(line: string): FenceOpen | null {
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*([^\s`]*)[^`]*$/.exec(line)
    return m ? { marker: m[1]!, language: m[2]! } : null
}

/** A line that closes a fence: the opener's character, at least as many of them, nothing else. */
function isFenceClose(line: string, marker?: string): boolean {
    const m = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line)
    if (!m) return false
    return !marker || (m[1]![0] === marker[0] && m[1]!.length >= marker.length)
}

/**
 * How far a pasted slice opens at an edge: into a paragraph (the default
 * parser's shape — the first line joins the paragraph the caret is in),
 * never into a code block, whose text must not merge into prose.
 */
function edgeDepth(node: ProseMirrorNode | undefined, paragraph: NodeType, max: number): number {
    return node && node.type === paragraph ? Math.min(max, 1) : 0
}

/**
 * Pasted text as blocks with its fences made real: each closed fence becomes
 * a codeBlock holding its lines verbatim (blank lines included); every other
 * line is a paragraph, exactly as ProseMirror's own text parser lays it out.
 * Null when there is no closed fence — the default parser keeps its job.
 */
export function parseFencedText(text: string, schema: Schema, marks: readonly Mark[] = []): Slice | null {
    const codeBlock = schema.nodes.codeBlock
    const paragraph = schema.nodes.paragraph
    if (!codeBlock || !paragraph) return null
    const lines = text.replace(/\r\n?/g, '\n').split('\n')
    const blocks: ProseMirrorNode[] = []
    let fenced = false
    for (let i = 0; i < lines.length; i++) {
        const line = lines[i]!
        const open = matchFenceOpen(line)
        let close = -1
        if (open) {
            for (let j = i + 1; j < lines.length; j++) {
                if (isFenceClose(lines[j]!, open.marker)) {
                    close = j
                    break
                }
            }
        }
        if (open && close >= 0) {
            const code = lines.slice(i + 1, close).join('\n')
            blocks.push(codeBlock.create({ language: open.language || null }, code ? schema.text(code) : null))
            fenced = true
            i = close
        } else if (line) {
            blocks.push(paragraph.create(null, schema.text(line, marks)))
        }
    }
    if (!fenced) return null
    return new Slice(Fragment.from(blocks), edgeDepth(blocks[0], paragraph, 1), edgeDepth(blocks[blocks.length - 1], paragraph, 1))
}

type PasteUnit =
    | { kind: 'line'; nodes: ProseMirrorNode[]; text: string; block: number }
    | { kind: 'block'; node: ProseMirrorNode }

/**
 * The same conversion for a slice already parsed: an HTML paste (a code
 * editor, a rendered page) delivers fence lines as paragraphs, or as one
 * paragraph broken by hard breaks. Top-level paragraphs read as lines, a
 * closed fence's lines fold into a codeBlock, and the lines around it
 * regroup as they came. Untouched when no closed fence is found.
 */
export function fenceSlice(slice: Slice, schema: Schema): Slice {
    const codeBlock = schema.nodes.codeBlock
    const paragraph = schema.nodes.paragraph
    const hardBreak = schema.nodes.hardBreak
    if (!codeBlock || !paragraph) return slice
    const units: PasteUnit[] = []
    slice.content.forEach((node, _offset, index) => {
        if (node.type !== paragraph) {
            units.push({ kind: 'block', node })
            return
        }
        let nodes: ProseMirrorNode[] = []
        const flush = () => {
            units.push({ kind: 'line', nodes, text: nodes.map((n) => n.text ?? '').join(''), block: index })
            nodes = []
        }
        node.forEach((child) => {
            if (hardBreak && child.type === hardBreak) flush()
            else nodes.push(child)
        })
        flush()
    })
    const out: PasteUnit[] = []
    let fenced = false
    for (let i = 0; i < units.length; i++) {
        const unit = units[i]!
        const open = unit.kind === 'line' ? matchFenceOpen(unit.text) : null
        let close = -1
        if (open) {
            for (let j = i + 1; j < units.length; j++) {
                const u = units[j]!
                if (u.kind === 'line' && isFenceClose(u.text, open.marker)) {
                    close = j
                    break
                }
            }
        }
        if (open && close >= 0) {
            const code = units
                .slice(i + 1, close)
                .map((u) => (u.kind === 'line' ? u.text : u.node.textBetween(0, u.node.content.size, '\n')))
                .join('\n')
            out.push({ kind: 'block', node: codeBlock.create({ language: open.language || null }, code ? schema.text(code) : null) })
            fenced = true
            i = close
        } else {
            out.push(unit)
        }
    }
    if (!fenced) return slice
    // Lines regroup as they came: consecutive lines from one source paragraph
    // rejoin with hard breaks; lines from different ones stay apart.
    const blocks: ProseMirrorNode[] = []
    let para: ProseMirrorNode[] | null = null
    let paraBlock = -1
    const flushPara = () => {
        if (para) blocks.push(paragraph.create(null, para))
        para = null
    }
    for (const unit of out) {
        if (unit.kind === 'block') {
            flushPara()
            blocks.push(unit.node)
        } else if (para && unit.block === paraBlock && hardBreak) {
            para.push(hardBreak.create(), ...unit.nodes)
        } else {
            flushPara()
            para = [...unit.nodes]
            paraBlock = unit.block
        }
    }
    flushPara()
    return new Slice(
        Fragment.from(blocks),
        edgeDepth(blocks[0], paragraph, slice.openStart),
        edgeDepth(blocks[blocks.length - 1], paragraph, slice.openEnd),
    )
}

/**
 * Enter or Shift+Enter on a line that is only an opening fence (```, ```ts):
 * the line becomes a real code block with the caret inside — what typing a
 * fence in a chat means. Only at the end of a top-level paragraph; anywhere
 * else the keys keep their meaning. False = not handled.
 */
export function openFenceLine(editor: Editor): boolean {
    const { state } = editor
    const { $from, empty } = state.selection
    const codeBlock = state.schema.nodes.codeBlock
    if (!empty || !codeBlock || $from.depth !== 1 || $from.parent.type !== state.schema.nodes.paragraph) return false
    if ($from.parentOffset !== $from.parent.content.size) return false
    // The caret's line: whatever follows the paragraph's last hard break.
    let lineStart = 0
    $from.parent.forEach((child, offset) => {
        if (child.type.name === 'hardBreak') lineStart = offset + child.nodeSize
    })
    const open = matchFenceOpen($from.parent.textBetween(lineStart, $from.parentOffset))
    if (!open) return false
    const block = codeBlock.create({ language: open.language || null })
    const tr = state.tr
    if (lineStart === 0) {
        // The paragraph IS the fence line: it becomes the code block.
        tr.replaceWith($from.before(), $from.after(), block)
        tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1))
    } else {
        // A fence typed under prose: cut the line (and the break before it),
        // open the block right after the paragraph.
        tr.delete($from.start() + lineStart - 1, $from.pos)
        const at = tr.mapping.map($from.after())
        tr.insert(at, block)
        tr.setSelection(TextSelection.create(tr.doc, at + 1))
    }
    editor.view.dispatch(tr.scrollIntoView())
    return true
}

/**
 * Enter or Shift+Enter at the end of a code block whose last line is only a
 * closing fence: the fence line goes and the caret leaves the block — typed
 * markdown's way out (Enter then sends, 2026-12-10). False = not handled.
 */
export function closeFenceLine(editor: Editor): boolean {
    const { state } = editor
    const { $from, empty } = state.selection
    const paragraph = state.schema.nodes.paragraph
    if (!empty || !paragraph || $from.parent.type.name !== 'codeBlock') return false
    if ($from.parentOffset !== $from.parent.content.size) return false
    const text = $from.parent.textContent
    const newline = text.lastIndexOf('\n')
    if (!isFenceClose(text.slice(newline + 1))) return false
    // The caret lands in the paragraph after the block — the empty one the
    // editor keeps after a trailing block (StarterKit's TrailingNode) when
    // there is one, a fresh one otherwise.
    const after = $from.after()
    const next = state.doc.nodeAt(after)
    const emptyNext = !!next && next.type === paragraph && next.content.size === 0
    const tr = state.tr
    if (newline < 0 && emptyNext) {
        // Nothing but the closer: the block goes.
        tr.delete($from.before(), after)
        tr.setSelection(TextSelection.create(tr.doc, $from.before() + 1))
    } else if (newline < 0) {
        // Nothing but the closer, nothing after: the block reverts to a paragraph.
        tr.delete($from.start(), $from.pos)
        tr.setBlockType($from.start(), $from.start(), paragraph)
    } else {
        tr.delete($from.start() + newline, $from.pos)
        const at = tr.mapping.map(after)
        if (!emptyNext) tr.insert(at, paragraph.create())
        tr.setSelection(TextSelection.create(tr.doc, at + 1))
    }
    editor.view.dispatch(tr.scrollIntoView())
    return true
}

/**
 * A pasted slice that opens into a code block at either edge, closed there.
 * ProseMirror re-opens every external paste as far as it goes, and its range
 * fitter then pours an open code block's text into the paragraph the caret
 * sits in ("here's the error:" + a pasted block became one line of prose).
 * Closed, the block lands as a block — after the paragraph, or splitting it.
 */
function closeCodeEdges(slice: Slice, schema: Schema): Slice {
    const codeBlock = schema.nodes.codeBlock
    if (!codeBlock) return slice
    const openStart = slice.openStart && slice.content.firstChild?.type === codeBlock ? 0 : slice.openStart
    const openEnd = slice.openEnd && slice.content.lastChild?.type === codeBlock ? 0 : slice.openEnd
    if (openStart === slice.openStart && openEnd === slice.openEnd) return slice
    return new Slice(slice.content, openStart, openEnd)
}

/** The paste hooks above, as an extension — ahead of the defaults so a text paste reaches parseFencedText first. */
const CodeFences = Extension.create({
    name: 'codeFences',
    priority: 1000,
    addProseMirrorPlugins() {
        return [
            new Plugin({
                key: new PluginKey('codeFences'),
                props: {
                    // Null declines: ProseMirror falls through to its own text
                    // parser when there is no fence (the prop's runtime contract).
                    clipboardTextParser: (text, $context) => parseFencedText(text, this.editor.schema, $context.marks()) as Slice,
                    transformPasted: (slice) => fenceSlice(slice, this.editor.schema),
                    handlePaste: (view, event, slice) => {
                        // The editor's own copies carry their open depths on
                        // purpose (a code selection pasted into prose pastes as
                        // text); only what came from outside closes.
                        if (event.clipboardData?.getData('text/html').includes('data-pm-slice')) return false
                        const closed = closeCodeEdges(slice, this.editor.schema)
                        if (closed === slice) return false
                        // The default paste's own dispatch, with the metas the paste rules key on.
                        view.dispatch(view.state.tr.replaceSelection(closed).scrollIntoView().setMeta('paste', true).setMeta('uiEvent', 'paste'))
                        return true
                    },
                },
            }),
        ]
    },
})

// ---------------------------------------------------------------------------
// Sending and multi-line keys, Slack's (2026-12-10, measured key by key in
// Slack's web composer; the markdown stays ours). Enter sends from anywhere,
// a code block included. Shift, Mod or Alt+Enter starts a new line in the
// block the caret is in, and the same key on enough empty lines leaves it:
// a list on one empty item, a quote or code block on two empty lines (which
// go). Backspace on a quote's empty last line moves that line out under it.
// A new line in prose is a hard break, not a paragraph: on screen they are
// the same, and a break keeps the wire markdown one newline per line.
// ---------------------------------------------------------------------------

/** The caret lands in a paragraph at `at`: the editor's empty one already there (StarterKit's TrailingNode), else a new one. */
function landBelow(tr: Transaction, at: number): void {
    const paragraph = tr.doc.type.schema.nodes.paragraph!
    const next = tr.doc.nodeAt(at)
    if (!(next && next.type === paragraph && next.content.size === 0)) tr.insert(at, paragraph.create())
    tr.setSelection(TextSelection.create(tr.doc, at + 1))
}

/** Clear a range selection first, as typing over one does. */
function deleteSelectionFirst(tr: Transaction): void {
    if (!tr.selection.empty) tr.deleteSelection()
}

/** New line in a code block; at its end on two empty lines, they go and the caret leaves. */
function codeNewLine(tr: Transaction): void {
    const { $from } = tr.selection
    const block = $from.parent
    if ($from.parentOffset !== block.content.size || !block.textContent.endsWith('\n\n')) {
        tr.insertText('\n')
        return
    }
    const before = $from.before()
    tr.delete($from.pos - 2, $from.pos)
    if (tr.doc.nodeAt(before)!.content.size === 0) {
        // Nothing but the empty lines: the block goes.
        tr.delete(before, before + 2)
        landBelow(tr, before)
        return
    }
    landBelow(tr, before + tr.doc.nodeAt(before)!.nodeSize)
}

/**
 * New line in a quote's paragraph. At its end, on an empty line right after
 * another (a line being what lies between hard breaks), the two empty lines
 * go and the caret leaves the quote; a quote left with nothing goes too.
 * False = not at such a line: the caller breaks the line.
 */
function quoteExit(tr: Transaction): boolean {
    const { $from } = tr.selection
    const para = $from.parent
    if ($from.depth < 2 || $from.node(-1).type.name !== 'blockquote') return false
    if ($from.parentOffset !== para.content.size || $from.index(-1) !== $from.node(-1).childCount - 1) return false
    const isBreak = (n: ProseMirrorNode | null | undefined) => n?.type.name === 'hardBreak'
    const last = para.lastChild
    const prev = para.childCount > 1 ? para.child(para.childCount - 2) : null
    // Two empty lines: "…<br><br>" or a paragraph that is only "<br>".
    const trailing = isBreak(last) && isBreak(prev) ? 2 : isBreak(last) && para.childCount === 1 ? 1 : 0
    if (!trailing) return false
    const quoteDepth = $from.depth - 1
    const quoteStart = $from.before(quoteDepth)
    tr.delete($from.pos - trailing, $from.pos)
    const quote = tr.doc.nodeAt(quoteStart)!
    if (quote.textContent === '' && quote.childCount === 1 && quote.firstChild!.childCount === 0) {
        tr.delete(quoteStart, quoteStart + quote.nodeSize)
        landBelow(tr, quoteStart)
    } else {
        landBelow(tr, quoteStart + quote.nodeSize)
    }
    return true
}

/** Shift/Mod/Alt+Enter: a new line in the caret's block, or out of it (above). Always handled. */
export function chatNewLine(editor: Editor): boolean {
    // A typed opening fence becomes a code block (markdown's own way in).
    if (editor.state.selection.empty && openFenceLine(editor)) return true
    if (editor.state.selection.empty && closeFenceLine(editor)) return true
    const { $from } = editor.state.selection
    if ($from.parent.type.name === 'codeBlock') {
        return editor.chain().command(({ tr }) => {
            deleteSelectionFirst(tr)
            codeNewLine(tr)
            return true
        }).scrollIntoView().run()
    }
    if (editor.isActive('listItem')) {
        return editor.chain().command(({ tr }) => {
            deleteSelectionFirst(tr)
            return true
        }).command(({ tr, commands }) => {
            const { $from: at } = tr.selection
            return at.parent.content.size === 0 && at.parentOffset === 0 ? commands.liftListItem('listItem') : commands.splitListItem('listItem')
        }).scrollIntoView().run() || true
    }
    let left = false
    editor.chain().command(({ tr }) => {
        deleteSelectionFirst(tr)
        left = quoteExit(tr)
        return true
    }).run()
    if (left) {
        editor.view.dispatch(editor.state.tr.scrollIntoView())
        return true
    }
    // 2026-11-07: tiptap's setHardBreak never asks the view to scroll, so in
    // a box at its max height the caret dropped below the fold. Bring it in.
    return editor.chain().setHardBreak().scrollIntoView().run()
}

/**
 * Backspace at a quote's edge, as Slack's: on the quote's empty last line,
 * the line leaves the quote; at the start of the line right under a quote,
 * that line joins the quote's last line. False = neither.
 */
export function quoteLineBackspace(editor: Editor): boolean {
    const { $from, empty } = editor.state.selection
    if (!empty) return false
    if ($from.parentOffset === 0 && $from.parent.type.name === 'paragraph' && $from.depth === 1 && $from.index(0) > 0) {
        const above = editor.state.doc.child($from.index(0) - 1)
        if (above.type.name === 'blockquote') return editor.commands.joinTextblockBackward()
        return false
    }
    if ($from.depth < 2 || $from.node(-1).type.name !== 'blockquote') return false
    const para = $from.parent
    if ($from.parentOffset !== para.content.size || para.lastChild?.type.name !== 'hardBreak') return false
    if ($from.index(-1) !== $from.node(-1).childCount - 1) return false
    const quoteStart = $from.before($from.depth - 1)
    const tr = editor.state.tr.delete($from.pos - 1, $from.pos)
    landBelow(tr, quoteStart + tr.doc.nodeAt(quoteStart)!.nodeSize)
    editor.view.dispatch(tr.scrollIntoView())
    return true
}

/**
 * Enter: the caller's send. A line that is only an opening fence opens the
 * block instead (nobody sends a bare ```), and a typed closing fence goes
 * before the message does. Held back mid-composition (IME). `submit` false =
 * the host has nothing to send it to; the key then does nothing.
 */
export function chatEnter(editor: Editor, submit: () => void): boolean {
    if (editor.view.composing) return false
    if (editor.state.selection.empty && openFenceLine(editor)) return true
    if (editor.state.selection.empty) closeFenceLine(editor)
    submit()
    return true
}

/**
 * `- `, `* `, `1. ` or `> ` typed at the start of a line under prose opens
 * that block, as at the start of the box (2026-12-10). A new line in prose is
 * a hard break, not a paragraph, and the kit's own rules only see a
 * paragraph's start; Slack's lines are each their own block. The line splits
 * off its paragraph at the break and is wrapped. Top-level paragraphs only.
 */
const lineStartBlockRule = new InputRule({
    // The text before the caret reads a hard break as "\n" (its renderText)
    // and any other leaf as "%leaf%"; the handler checks it is a break.
    find: /(?:\n|%leaf%)([-+*]|\d+[.)]|>)\s$/,
    handler: ({ state, range, match }) => {
        const $start = state.doc.resolve(range.from)
        if ($start.depth !== 1 || $start.parent.type.name !== 'paragraph') return null
        if ($start.nodeAfter?.type.name !== 'hardBreak') return null
        const tr = state.tr
        tr.delete(range.from, range.to)
        tr.split(range.from)
        tr.setSelection(TextSelection.create(tr.doc, range.from + 2))
        const marker = match[1]!
        const { nodes } = state.schema
        const [type, attrs] = marker === '>' ? [nodes.blockquote!, null]
            : /\d/.test(marker) ? [nodes.orderedList!, { start: parseInt(marker, 10) }]
                : [nodes.bulletList!, null]
        const block = tr.selection.$from.blockRange()
        const wrapping = block && findWrapping(block, type, attrs)
        if (block && wrapping) tr.wrap(block, wrapping)
    },
})

export interface ChatKeysOptions {
    /** Enter's send. Read on every press, so a host can keep it in a ref. */
    onSubmit: () => void
}

const ChatKeys = Extension.create<ChatKeysOptions>({
    name: 'chatKeys',
    // Ahead of StarterKit's keymaps (list, code block, hard break) and the
    // core Enter/Backspace: these keys are the chat's. A host's own
    // handleKeyDown (an open popup) still runs before any keymap.
    priority: 1000,
    addOptions() {
        return { onSubmit: () => {} }
    },
    addInputRules() {
        return [lineStartBlockRule]
    },
    addKeyboardShortcuts() {
        const newLine = () => chatNewLine(this.editor)
        // Tab stays in the box outside lists (indent there), as in Slack.
        const tab = () => !this.editor.isActive('listItem')
        return {
            Enter: () => chatEnter(this.editor, () => this.options.onSubmit()),
            'Shift-Enter': newLine,
            'Mod-Enter': newLine,
            'Ctrl-Enter': newLine,
            'Alt-Enter': newLine,
            Backspace: () => quoteLineBackspace(this.editor),
            Tab: tab,
            'Shift-Tab': tab,
        }
    },
})

/**
 * The chat editor's extension set. `getPlaceholder` is read per render so a
 * changing placeholder prop never needs an editor rebuild; `onSubmit` is
 * Enter's send (or save), likewise read per press.
 */
export function composerExtensions(getPlaceholder: () => string, onSubmit: () => void = () => {}) {
    return [
        ChatKeys.configure({ onSubmit }),
        // 2026-11-05: No underline — markdown can't carry it, and links pasted
        // from web pages and docs arrive wrapped in underline styling that
        // (inclusive, unlike the link) ran on into whatever was typed next,
        // looking like the link itself and outliving an unlink.
        ChatStarterKit.configure({ link: false, underline: false }),
        // 2026-09-29: Typing after a pasted link must start ordinary text.
        Link.extend({ inclusive: false }).configure({ openOnClick: false, autolink: true }),
        MentionNode,
        // Pasted GIF/image links become the image itself (matches what the
        // message will show); serializes back to ![](url).
        Image,
        Placeholder.configure({ placeholder: () => getPlaceholder() }),
        Markdown.configure({
            html: false,
            breaks: true,
            tightLists: true,
            // Pastes stay literal text — a pasted `*` must not turn italic.
            // (Fences are the one exception: CodeFences makes them code blocks.)
            transformPastedText: false,
            transformCopiedText: false,
        }),
        CodeFences,
        ChatFormatKeys,
    ]
}

/** The doc as wire markdown (tiptap-markdown's serializer), sans trailing newlines. */
export function composerMarkdown(editor: Editor): string {
    const storage = editor.storage as unknown as { markdown: { getMarkdown: () => string } }
    return storage.markdown.getMarkdown().replace(/\n+$/, '')
}

/** The caret's text block up to the caret — what the @/:emoji: triggers match against. */
export interface CaretContext {
    text: string
    /** The caret's document position (deleting a trigger counts back from here). */
    from: number
}

/**
 * null when autocompletes have no business firing: a range selection, a code
 * block or inline-code caret (the same guards the notes editor uses).
 */
export function caretContext(editor: Editor): CaretContext | null {
    const { selection } = editor.state
    if (!selection.empty) return null
    const { $from } = selection
    if (!$from.parent.isTextblock || $from.parent.type.name === 'codeBlock') return null
    if (editor.isActive('code')) return null
    // Leaf nodes (hard breaks, images) read as newlines so an "@" right
    // after a Shift+Enter still sits on a word boundary, like in a textarea.
    return { text: $from.parent.textBetween(0, $from.parentOffset, '\n', '\n'), from: selection.from }
}
