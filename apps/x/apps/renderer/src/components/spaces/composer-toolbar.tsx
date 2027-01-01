import { useEffect, useRef, useState, type RefObject } from 'react'
import { useEditorState, type Editor } from '@tiptap/react'
import {
    BoldIcon, CodeIcon, CodeSquareIcon, ItalicIcon, LinkIcon, ListIcon, ListOrderedIcon, QuoteIcon, RemoveFormattingIcon, StrikethroughIcon,
} from 'lucide-react'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { cn } from '@/lib/utils'
import { isMac } from '@/lib/shortcuts'
import { clearFormatting, OPEN_LINK_EVENT } from '@/components/spaces/composer-editor'
import { insertLink, toggleCodeBlock, toggleInline, toggleLinePrefix, type FormatResult } from '@/lib/spaces-format'

// The conversation formatting bar over a markdown textarea (the space composer
// and the message editor). The wire format is plain markdown, so every button
// is a TEXT transform on (value, selection) — no document model, no editor
// swap; the `@`/`:emoji:`/slash machinery underneath never notices. The
// transforms themselves live in lib/spaces-format.ts; this wires them to a
// textarea.

const mod = isMac ? '⌘' : 'Ctrl+'

interface ToolDef {
    key: string
    title: string
    icon: typeof BoldIcon
    run: (value: string, start: number, end: number) => FormatResult
}

const GROUPS: ToolDef[][] = [
    [
        { key: 'bold', title: `Bold (${mod}B)`, icon: BoldIcon, run: (v, s, e) => toggleInline(v, s, e, '**') },
        { key: 'italic', title: `Italic (${mod}I)`, icon: ItalicIcon, run: (v, s, e) => toggleInline(v, s, e, '*') },
        { key: 'strike', title: `Strikethrough (${mod}⇧X)`, icon: StrikethroughIcon, run: (v, s, e) => toggleInline(v, s, e, '~~') },
    ],
    // The link button lives between the groups (its popover renders separately).
    [
        { key: 'ordered', title: `Ordered list (${mod}⇧7)`, icon: ListOrderedIcon, run: (v, s, e) => toggleLinePrefix(v, s, e, 'ordered') },
        { key: 'bullet', title: `Bulleted list (${mod}⇧8)`, icon: ListIcon, run: (v, s, e) => toggleLinePrefix(v, s, e, 'bullet') },
    ],
    [
        { key: 'quote', title: `Blockquote (${mod}⇧9)`, icon: QuoteIcon, run: (v, s, e) => toggleLinePrefix(v, s, e, 'quote') },
    ],
    [
        { key: 'code', title: `Code (${mod}E)`, icon: CodeIcon, run: (v, s, e) => toggleInline(v, s, e, '`') },
        { key: 'codeblock', title: `Code block (${mod}⌥⇧C)`, icon: CodeSquareIcon, run: toggleCodeBlock },
    ],
]

/**
 * The bar itself. `onCaret` lets an owner that tracks the caret (the composer
 * drives its autocompletes off it) stay in sync with the restored selection.
 */
export function FormattingToolbar({ textareaRef, value, onChange, onCaret, className }: {
    textareaRef: RefObject<HTMLTextAreaElement | null>
    value: string
    onChange: (next: string) => void
    onCaret?: (pos: number) => void
    className?: string
}) {
    const [linkOpen, setLinkOpen] = useState(false)
    // The selection as it stood when the link popover opened — its inputs
    // steal focus, so the live selection is gone by submit time.
    const [linkCtx, setLinkCtx] = useState<{ start: number; end: number; text: string; url: string }>({ start: 0, end: 0, text: '', url: '' })

    const apply = (run: ToolDef['run']) => {
        const el = textareaRef.current
        if (!el) return
        const start = el.selectionStart ?? value.length
        const end = el.selectionEnd ?? start
        const r = run(value, Math.min(start, end), Math.max(start, end))
        onChange(r.next)
        requestAnimationFrame(() => {
            const node = textareaRef.current
            if (!node) return
            node.focus()
            node.setSelectionRange(r.selStart, r.selEnd)
            onCaret?.(r.selEnd)
        })
    }

    const openLink = () => {
        const el = textareaRef.current
        const start = el?.selectionStart ?? value.length
        const end = el?.selectionEnd ?? start
        setLinkCtx({ start: Math.min(start, end), end: Math.max(start, end), text: value.slice(Math.min(start, end), Math.max(start, end)), url: '' })
        setLinkOpen(true)
    }

    const submitLink = () => {
        const url = linkCtx.url.trim()
        if (!url) return
        const withScheme = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`
        const r = insertLink(value, linkCtx.start, linkCtx.end, withScheme, linkCtx.text.trim() || undefined)
        onChange(r.next)
        setLinkOpen(false)
        requestAnimationFrame(() => {
            const node = textareaRef.current
            if (!node) return
            node.focus()
            node.setSelectionRange(r.selStart, r.selEnd)
            onCaret?.(r.selEnd)
        })
    }

    const button = (t: ToolDef) => (
        <Tooltip key={t.key} delayDuration={400}>
            <TooltipTrigger asChild>
                <IconButton
                    type="button"
                    label={t.title}
                    // Keep the textarea focused (and its selection alive) through the click.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => apply(t.run)}
                >
                    <t.icon />
                </IconButton>
            </TooltipTrigger>
            <TooltipContent side="top">{t.title}</TooltipContent>
        </Tooltip>
    )

    const separator = <span className="mx-1 h-4 w-px shrink-0 bg-border" />

    return (
        <div className={cn('flex items-center', className)}>
            {GROUPS[0]!.map(button)}
            {separator}
            <Popover open={linkOpen} onOpenChange={setLinkOpen}>
                <PopoverTrigger asChild>
                    <IconButton
                        type="button"
                        label="Link"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={openLink}
                    >
                        <LinkIcon />
                    </IconButton>
                </PopoverTrigger>
                <PopoverContent align="start" sideOffset={6} className="w-72 p-2.5">
                    <div className="flex flex-col gap-2">
                        <Input
                            placeholder="Text"
                            value={linkCtx.text}
                            onChange={(e) => setLinkCtx((c) => ({ ...c, text: e.target.value }))}
                            size="md"
                        />
                        <Input
                            autoFocus
                            placeholder="Link"
                            value={linkCtx.url}
                            onChange={(e) => setLinkCtx((c) => ({ ...c, url: e.target.value }))}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault()
                                    submitLink()
                                }
                            }}
                            size="md"
                        />
                        <div className="flex justify-end gap-1.5">
                            <Button type="button" variant="outline" size="sm" onClick={() => setLinkOpen(false)}>
                                Cancel
                            </Button>
                            <Button type="button" size="sm" disabled={!linkCtx.url.trim()} onClick={submitLink}>
                                Add
                            </Button>
                        </div>
                    </div>
                </PopoverContent>
            </Popover>
            {separator}
            {GROUPS[1]!.map(button)}
            {separator}
            {GROUPS[2]!.map(button)}
            {separator}
            {GROUPS[3]!.map(button)}
        </div>
    )
}

// ---------------------------------------------------------------------------
// The same bar, driven by a TipTap editor: real commands with pressed states
// instead of string transforms. Both mention surfaces — the composer and the
// inline message editor — use this one; FormattingToolbar above is the
// textarea-era version, now without a caller.
// ---------------------------------------------------------------------------

type RichToolKey = 'bold' | 'italic' | 'strike' | 'ordered' | 'bullet' | 'quote' | 'code' | 'codeblock' | 'clear'

interface RichToolDef {
    key: RichToolKey
    title: string
    icon: typeof BoldIcon
    run: (editor: Editor) => void
}

const LINK_TITLE = `Link (${mod}⇧U)`

const RICH_GROUPS: RichToolDef[][] = [
    [
        { key: 'bold', title: `Bold (${mod}B)`, icon: BoldIcon, run: (e) => e.chain().focus().toggleBold().run() },
        { key: 'italic', title: `Italic (${mod}I)`, icon: ItalicIcon, run: (e) => e.chain().focus().toggleItalic().run() },
        { key: 'strike', title: `Strikethrough (${mod}⇧X)`, icon: StrikethroughIcon, run: (e) => e.chain().focus().toggleStrike().run() },
    ],
    [
        { key: 'ordered', title: `Ordered list (${mod}⇧7)`, icon: ListOrderedIcon, run: (e) => e.chain().focus().toggleOrderedList().run() },
        { key: 'bullet', title: `Bulleted list (${mod}⇧8)`, icon: ListIcon, run: (e) => e.chain().focus().toggleBulletList().run() },
    ],
    [
        { key: 'quote', title: `Blockquote (${mod}⇧9)`, icon: QuoteIcon, run: (e) => e.chain().focus().toggleBlockquote().run() },
    ],
    [
        { key: 'code', title: `Code (${mod}E)`, icon: CodeIcon, run: (e) => e.chain().focus().toggleCode().run() },
        { key: 'codeblock', title: `Code block (${mod}⌥⇧C)`, icon: CodeSquareIcon, run: (e) => e.chain().focus().toggleCodeBlock().run() },
    ],
    [
        { key: 'clear', title: `Clear formatting (${mod}\\)`, icon: RemoveFormattingIcon, run: (e) => { clearFormatting(e) } },
    ],
]

export function RichFormattingToolbar({ editor, className }: { editor: Editor | null; className?: string }) {
    const [linkOpen, setLinkOpen] = useState(false)
    // The selection as it stood when the link popover opened — its inputs
    // steal focus, so the live selection is gone by submit time.
    const [linkText, setLinkText] = useState('')
    const [linkUrl, setLinkUrl] = useState('')
    const active = useEditorState({
        editor,
        selector: ({ editor: ed }) =>
            ed
                ? {
                      bold: ed.isActive('bold'),
                      italic: ed.isActive('italic'),
                      strike: ed.isActive('strike'),
                      link: ed.isActive('link'),
                      ordered: ed.isActive('orderedList'),
                      bullet: ed.isActive('bulletList'),
                      quote: ed.isActive('blockquote'),
                      code: ed.isActive('code'),
                      codeblock: ed.isActive('codeBlock'),
                  }
                : null,
    })
    // The popover opens from the button or from ⌘⇧U in the editor (OPEN_LINK_EVENT).
    // On a link with nothing selected it takes the whole link, so its text and
    // address both show and Save re-addresses it, as clicking it would.
    const openLink = (ed: Editor) => {
        if (ed.state.selection.empty && ed.isActive('link')) ed.commands.extendMarkRange('link')
        const { from, to } = ed.state.selection
        setLinkText(ed.state.doc.textBetween(from, to, ' '))
        setLinkUrl((ed.getAttributes('link').href as string | undefined) ?? '')
        setLinkOpen(true)
    }
    const openLinkRef = useRef(openLink)
    useEffect(() => { openLinkRef.current = openLink })
    useEffect(() => {
        if (!editor) return
        const dom = editor.view.dom
        const onAsk = (e: Event) => {
            e.preventDefault()
            openLinkRef.current(editor)
        }
        dom.addEventListener(OPEN_LINK_EVENT, onAsk)
        return () => dom.removeEventListener(OPEN_LINK_EVENT, onAsk)
    }, [editor])
    if (!editor) return null

    const submitLink = () => {
        const url = linkUrl.trim()
        if (!url) return
        const href = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`
        if (active?.link) {
            // Re-addressing an existing link keeps its text.
            editor.chain().focus().extendMarkRange('link').setLink({ href }).run()
        } else {
            // Replace the selection (or insert at the caret) with linked text,
            // then a plain space so typing continues unlinked.
            editor.chain().focus().insertContent([
                { type: 'text', text: linkText.trim() || href, marks: [{ type: 'link', attrs: { href } }] },
                { type: 'text', text: ' ' },
            ]).run()
        }
        setLinkOpen(false)
    }

    // 2026-11-05: A link (typed or pasted) can be taken off again; its text stays.
    const removeLink = () => {
        editor.chain().focus().extendMarkRange('link').unsetLink().run()
        setLinkOpen(false)
    }

    const button = (t: RichToolDef) => {
        // Clear formatting is an action, never a state the selection is in.
        const pressed = t.key === 'clear' ? false : (active?.[t.key] ?? false)
        return (
        <Tooltip key={t.key} delayDuration={400}>
            <TooltipTrigger asChild>
                <IconButton
                    type="button"
                    label={t.title}
                    aria-pressed={pressed}
                    // Keep the editor focused (and its selection alive) through the click.
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => t.run(editor)}
                >
                    <t.icon />
                </IconButton>
            </TooltipTrigger>
            <TooltipContent side="top">{t.title}</TooltipContent>
        </Tooltip>
        )
    }

    const separator = <span className="mx-1 h-4 w-px shrink-0 bg-border" />

    return (
        <div className={cn('flex items-center', className)}>
            {RICH_GROUPS[0]!.map(button)}
            {separator}
            <Popover open={linkOpen} onOpenChange={setLinkOpen}>
                {/* Its tooltip names the chord, as the other buttons' do (2026-12-16). */}
                <Tooltip delayDuration={400}>
                    <TooltipTrigger asChild>
                        <PopoverTrigger asChild>
                            <IconButton
                                type="button"
                                label={LINK_TITLE}
                                aria-pressed={active?.link ?? false}
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => openLink(editor)}
                            >
                                <LinkIcon />
                            </IconButton>
                        </PopoverTrigger>
                    </TooltipTrigger>
                    <TooltipContent side="top">{LINK_TITLE}</TooltipContent>
                </Tooltip>
                {/* Closing it, by Esc, Cancel or Add, puts the caret back in the editor where it was,
                    not on the link button, so typing carries on (2026-12-16). */}
                <PopoverContent align="start" sideOffset={6} className="w-72 p-2.5"
                    onCloseAutoFocus={(e) => { e.preventDefault(); editor.commands.focus() }}>
                    <div className="flex flex-col gap-2">
                        <Input
                            placeholder="Text"
                            value={linkText}
                            onChange={(e) => setLinkText(e.target.value)}
                            size="md"
                        />
                        <Input
                            autoFocus
                            placeholder="Link"
                            value={linkUrl}
                            onChange={(e) => setLinkUrl(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                    e.preventDefault()
                                    submitLink()
                                }
                            }}
                            size="md"
                        />
                        <div className="flex justify-end gap-1.5">
                            {active?.link ? (
                                <Button type="button" variant="ghost" size="sm" className="mr-auto" onClick={removeLink}>
                                    Unlink
                                </Button>
                            ) : null}
                            <Button type="button" variant="outline" size="sm" onClick={() => setLinkOpen(false)}>
                                Cancel
                            </Button>
                            <Button type="button" size="sm" disabled={!linkUrl.trim()} onClick={submitLink}>
                                {active?.link ? 'Save' : 'Add'}
                            </Button>
                        </div>
                    </div>
                </PopoverContent>
            </Popover>
            {separator}
            {RICH_GROUPS[1]!.map(button)}
            {separator}
            {RICH_GROUPS[2]!.map(button)}
            {separator}
            {RICH_GROUPS[3]!.map(button)}
            {separator}
            {RICH_GROUPS[4]!.map(button)}
        </div>
    )
}
