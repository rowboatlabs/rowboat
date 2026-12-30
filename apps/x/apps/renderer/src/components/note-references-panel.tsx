import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Link2 } from 'lucide-react'
import type { NoteRefSnippet, NoteRefSource, NoteReferences } from '@x/shared/dist/note-references.js'
import { RowButton, TextButton } from '@/components/kit/button'
import { Keys } from '@/components/keys'
import { ShortcutSheetDialog } from '@/components/email-shortcuts-dialog'
import { useShortcut } from '@/hooks/use-shortcut'
import { MOVE_NOTE_KEY, NOTE_SHORTCUT_CATEGORIES, noteShortcuts } from '@/lib/note-shortcuts'
import { useNoteIndex } from '@/lib/note-index-store'
import { noteReferencesPanel, useNoteReferencesPanel } from '@/lib/note-references-panel'
import { noteDialogs } from '@/lib/note-actions'
import { SHORTCUTS } from '@/lib/shortcuts'
import { sayFailed } from '@/lib/say-failed'

// Backlinks and unlinked mentions, under the note (B4, 2026-12-22). Main finds
// them over the B3 note index (knowledge:references); the panel asks again
// when the index moves on, so a link written elsewhere shows up here. A
// mention's Link writes `[[note|text]]` into the note that holds it, in main,
// which refuses if that text has moved since it was found.

const SOURCES_SHOWN = 10
const REFRESH_MS = 300

const folderOf = (path: string) => {
    const parts = path.replace(/^knowledge\//, '').split('/')
    return parts.length > 1 ? parts.slice(0, -1).join('/') : ''
}

function Snippet({ snippet }: { snippet: NoteRefSnippet }) {
    const { text, start, end } = snippet
    return (
        <span className="min-w-0 break-words text-sm text-muted-foreground">
            {text.slice(0, start)}
            <mark className="rounded-xs bg-primary/15 px-0.5 text-foreground">{text.slice(start, end)}</mark>
            {text.slice(end)}
        </span>
    )
}

function SourceList({ sources, onOpen, onLink }: {
    sources: NoteRefSource[]
    onOpen: (path: string) => void
    onLink?: (source: NoteRefSource, snippet: NoteRefSnippet) => void
}) {
    const [all, setAll] = useState(false)
    const shown = all ? sources : sources.slice(0, SOURCES_SHOWN)
    return (
        <ul className="flex flex-col gap-1">
            {shown.map((source) => (
                <li key={source.path} data-reference={source.path} className="min-w-0">
                    <RowButton className="flex items-center gap-2 px-2 py-1 text-sm" onClick={() => onOpen(source.path)}>
                        <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                        <span className="truncate font-medium text-foreground">{source.title}</span>
                        {folderOf(source.path) ? <span className="truncate text-xs text-muted-foreground">{folderOf(source.path)}</span> : null}
                    </RowButton>
                    <ul className="flex flex-col gap-1 pb-1 pl-7 pr-2">
                        {source.snippets.map((snippet) => (
                            <li key={`${snippet.line}:${snippet.col}`} className="flex items-start gap-3">
                                <Snippet snippet={snippet} />
                                {onLink ? (
                                    <TextButton
                                        className="ml-auto shrink-0 text-sm"
                                        tooltip={`Turn “${snippet.match}” into a link here`}
                                        onClick={() => onLink(source, snippet)}
                                    >
                                        Link
                                    </TextButton>
                                ) : null}
                            </li>
                        ))}
                        {source.more > 0 ? <li className="text-xs text-muted-foreground">and {source.more} more in this note</li> : null}
                    </ul>
                </li>
            ))}
            {!all && sources.length > SOURCES_SHOWN ? (
                <li className="px-2">
                    <TextButton variant="muted" className="text-sm" onClick={() => setAll(true)}>
                        Show {sources.length - SOURCES_SHOWN} more
                    </TextButton>
                </li>
            ) : null}
        </ul>
    )
}

function Section({ title, count, empty, children }: { title: string; count: number | null; empty: string; children: React.ReactNode }) {
    const [open, setOpen] = useState(true)
    return (
        <section className="flex flex-col gap-1">
            <RowButton className="flex items-center gap-1.5 px-2 py-1 text-xs font-medium text-muted-foreground" aria-expanded={open} onClick={() => setOpen(!open)}>
                {open ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                {title}
                {count !== null ? <span className="tabular-nums">{count}</span> : null}
            </RowButton>
            {open ? (count === 0 ? <p className="px-2 pl-7 text-sm text-muted-foreground">{empty}</p> : children) : null}
        </section>
    )
}

export function NoteReferencesPanel({ path, onOpenNote }: { path: string; onOpenNote: (path: string) => void }) {
    const { open, reveal } = useNoteReferencesPanel()
    const { version } = useNoteIndex()
    const [refs, setRefs] = useState<NoteReferences | null>(null)
    const rootRef = useRef<HTMLElement>(null)
    const seq = useRef(0)

    const load = useCallback(async () => {
        const mine = ++seq.current
        try {
            const next = await window.ipc.invoke('knowledge:references', { path })
            if (seq.current === mine) setRefs(next)
        } catch (err) {
            console.error('[references] lookup failed', err)
        }
    }, [path])

    // Ask again when the note changes or the index moves on (a link or a
    // mention written anywhere), a beat after the last change.
    useEffect(() => {
        if (!open) return
        const timer = setTimeout(() => void load(), refs?.path === path ? REFRESH_MS : 0)
        return () => clearTimeout(timer)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, path, version, load])

    useEffect(() => {
        if (reveal > 0) rootRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
    }, [reveal])

    const link = useCallback(async (source: NoteRefSource, snippet: NoteRefSnippet) => {
        try {
            const { ok } = await window.ipc.invoke('knowledge:linkMention', {
                path: source.path, line: snippet.line, col: snippet.col, match: snippet.match, target: path,
            })
            if (!ok) sayFailed('That note changed since it was read', 'The list is refreshed: try again.')
        } catch (err) {
            sayFailed('Could not link the mention', err)
        }
        void load()
    }, [path, load])

    const current = refs?.path === path ? refs : null
    const linked = current?.backlinks.length ?? null
    const unlinked = current?.mentions.length ?? null

    return (
        <aside ref={rootRef} aria-label="Backlinks and mentions" className="note-references mt-10 flex flex-col gap-2 border-t border-border pt-3" data-note-references>
            <RowButton
                className="flex items-center gap-2 px-2 py-1.5 text-sm font-medium text-muted-foreground"
                aria-expanded={open}
                onClick={() => noteReferencesPanel.toggle()}
            >
                <Link2 className="size-4" />
                <span>Backlinks</span>
                {current ? <span className="text-xs font-normal">{linked} linked · {unlinked} unlinked</span> : null}
                <span className="ml-auto flex items-center gap-2 font-normal">
                    <Keys keys={SHORTCUTS.toggleBacklinks} />
                    {open ? <ChevronDown className="size-4" /> : <ChevronRight className="size-4" />}
                </span>
            </RowButton>
            {open ? (
                current === null ? (
                    <p className="px-2 text-sm text-muted-foreground">Looking for references…</p>
                ) : (
                    <div className="flex flex-col gap-3">
                        <Section title="Linked references" count={linked} empty="No note links here yet.">
                            <SourceList sources={current.backlinks} onOpen={onOpenNote} />
                        </Section>
                        <Section title="Unlinked mentions" count={unlinked} empty="No note names this one without a link.">
                            <SourceList sources={current.mentions} onOpen={onOpenNote} onLink={(s, x) => void link(s, x)} />
                        </Section>
                    </div>
                )
            ) : null}
        </aside>
    )
}

/**
 * A note's keys while one is open: ⌘⇧L shows or hides the panel (from the
 * text too: it is no editing key), and, outside the text, ? opens the notes'
 * sheet (as ⌘K's "Note keyboard shortcuts" does) and m the folder picker
 * (2026-12-23, sprint B6; ⌘K's "Move note to…").
 */
export function NoteKeyboard({ path }: { path: string }) {
    const { sheetOpen } = useNoteReferencesPanel()
    const sheet = useMemo(() => noteShortcuts(), [])
    useShortcut('toggleBacklinks', () => noteReferencesPanel.toggle())
    useEffect(() => {
        const onKey = (event: KeyboardEvent) => {
            if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return
            if (event.key !== '?' && event.key !== MOVE_NOTE_KEY) return
            const el = event.target as HTMLElement | null
            if (el?.isContentEditable || el?.closest?.('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="dialog"]')) return
            event.preventDefault()
            if (event.key === '?') noteReferencesPanel.setSheetOpen(true)
            else noteDialogs.open('move', path)
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [path])
    return (
        <ShortcutSheetDialog
            open={sheetOpen}
            onOpenChange={(o) => noteReferencesPanel.setSheetOpen(o)}
            shortcuts={sheet}
            categories={NOTE_SHORTCUT_CATEGORIES}
            placeholder="Filter by action or key (backlinks, [[)…"
        />
    )
}
