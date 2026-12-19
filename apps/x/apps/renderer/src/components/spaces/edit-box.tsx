import { useEffect, useRef, useState, type ReactNode } from 'react'
import { EditorContent, useEditor } from '@tiptap/react'
import type { EditorView } from '@tiptap/pm/view'
import { composerExtensions, composerMarkdown } from '@/components/spaces/composer-editor'
import { RichFormattingToolbar } from '@/components/spaces/composer-toolbar'
import { MentionMenu, useMentionAutocomplete } from '@/components/spaces/mention-autocomplete'
import '@/styles/space-composer.css'

/**
 * The inline message editor — the composer's surface (same TipTap nodes,
 * markdown input rules, toolbar and @mention popup, off the same pane refs)
 * minus the send-only machinery (attachments, slash commands, drafts,
 * scheduling). Enter saves and the other keys are the composer's
 * (ChatKeys: Shift+Enter breaks a line or leaves a block), Escape cancels.
 * It focuses itself at the end and scrolls into view when it opens. The
 * host owns the draft string (onChange fires with the doc's markdown on
 * every edit) and renders its own Save/Cancel row; extra rows inside the
 * bordered box (image thumbnails) ride in as children.
 */
export function MessageEditBox({ initial, onChange, onSave, onCancel, children }: {
    /** The starting markdown — mentions already resolved to display names. */
    initial: string
    /**
     * Fires with the doc's markdown on every edit, and once on mount with the
     * editor's own serialization of `initial` — TipTap normalizes markdown as
     * it parses, so that first value is the baseline an untouched draft
     * compares equal to.
     */
    onChange: (markdown: string) => void
    onSave: () => void
    onCancel: () => void
    children?: ReactNode
}) {
    // The menu anchors to this box; state (not a ref) so it re-renders once
    // the node exists and the menu can measure against it.
    const [box, setBox] = useState<HTMLDivElement | null>(null)
    const keydownRef = useRef<(view: EditorView, event: KeyboardEvent) => boolean>(() => false)
    const onChangeRef = useRef(onChange)
    const onSaveRef = useRef(onSave)
    const editor = useEditor({
        // Enter's save reads the ref on the key press, never during render.
        // eslint-disable-next-line react-hooks/refs
        extensions: composerExtensions(() => 'Add a message', () => onSaveRef.current()),
        content: initial,
        autofocus: 'end',
        editorProps: {
            handleKeyDown: (view, event) => keydownRef.current(view, event),
        },
        onUpdate: ({ editor: ed }) => onChangeRef.current(composerMarkdown(ed)),
    })
    const mention = useMentionAutocomplete(editor)

    const handleKeyDown = (_view: EditorView, e: KeyboardEvent): boolean => {
        if (mention.onKeyDown(e)) return true
        if (e.key === 'Escape') {
            onCancel()
            return true
        }
        return false
    }

    // Callbacks read through refs, re-pointed after every render, so the
    // create-once editor always sees current state (the composer's pattern).
    useEffect(() => {
        keydownRef.current = handleKeyDown
        onChangeRef.current = onChange
        onSaveRef.current = onSave
    })

    // The baseline, once the editor exists: what `initial` serializes back to
    // untouched. onUpdate never fires for the initial content.
    useEffect(() => {
        if (editor) onChangeRef.current(composerMarkdown(editor))
    }, [editor])

    // The box takes the focus and comes into view once it is on screen
    // (2026-12-19, plans/message-edit-focus.md). `autofocus` alone lost to
    // whatever ran after mount: the ⋯ menu handed the focus back to its
    // trigger, so the first keys typed went nowhere. One frame later every
    // opener has settled. `nearest` leaves a fully visible box where it is and
    // lifts one clipped under the composer just enough to show its Save row.
    // It runs again when the focus first lands: the editor then scrolls its
    // caret into view instantly, which cut a smooth scroll short and left the
    // Save row of a long message below the fold (seen in QA).
    useEffect(() => {
        if (!editor || !box) return
        const reveal = () => {
            const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
            box.scrollIntoView?.({ block: 'nearest', behavior: still ? 'auto' : 'smooth' })
        }
        let again = 0
        const onFocus = () => { again = requestAnimationFrame(reveal) }
        box.addEventListener('focusin', onFocus, { once: true })
        const frame = requestAnimationFrame(() => {
            if (editor.isDestroyed) return
            if (!box.contains(document.activeElement)) editor.commands.focus('end')
            reveal()
        })
        return () => {
            cancelAnimationFrame(frame)
            cancelAnimationFrame(again)
            box.removeEventListener('focusin', onFocus)
        }
    }, [editor, box])

    return (
        <div ref={setBox} className="rounded-2xl border border-border bg-background">
            {mention.show && <MentionMenu anchor={box} candidates={mention.candidates} index={mention.index} onPick={mention.pick} />}
            <RichFormattingToolbar editor={editor} className="px-2 pt-1.5" />
            <EditorContent editor={editor} className="space-composer space-composer-edit" />
            {children}
        </div>
    )
}
