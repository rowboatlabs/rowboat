import { onServer } from '@x/shared/dist/spaces.js'
import { invokeSpace } from '@/lib/spaces-invoke'
import { useSpaceAccess, canActInSpace } from '@/lib/spaces-access'
import { FileConflictNotice, useSpaceFileSave } from './file-conflict'
import { splitFrontmatter, joinFrontmatter } from '@/lib/frontmatter'
import { MarkdownEditor } from '@/components/markdown-editor'
import { SpaceDocumentViewer } from './document-viewer'
import { getViewerType } from '@/lib/file-types'
import { isTodoListPath } from '@/lib/todo-list'
import { TodoListView } from './todo-list-view'
import { SpaceCodeFileView } from './code-file-view'
import { isCodePath, isTextMime } from '@/lib/code-file'
import { spaceFileKind, spaceFileKindLabel, spaceFileTitle } from '@/lib/spaces-file-kind'
import { folderOf, useFilesDetailsOpen } from '@/lib/spaces-files-browse'
import { FileGlyph } from './file-glyph'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { ArrowLeft, Check, ChevronDown, ChevronLeft, ChevronUp, Copy, Download, FileText, Image as ImageIcon, Link as LinkIcon, MoreHorizontal, PanelRight, Pencil, Pin, PinOff, RotateCcw, Trash2, Upload, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { RichMarkdownViewer } from '@/components/rich-markdown-viewer'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { MemberText } from '@/components/spaces/member-text'
import {
    attributionLabel, blobAppUrl, blobWireUrl, formatBytes, formatFeedTime, isImageMime,
    isRestorableChangeSet, parseAssetWireUrl, parseBlobAppUrl, resolveSpaceLink, rewriteBlobLinks,
    rewriteRelativeImages, toggleTaskAt,
} from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { copySpaceFile, downloadSpaceFile, spaceFileCopyLabel } from '@/lib/space-file-actions'
import { readSpaceDraft, writeSpaceDraft, type SpaceDraft } from '@/lib/space-drafts'
import { MemberAvatar } from '@/components/spaces/atoms'
import { uploadInputFor } from '@/lib/spaces-upload'
import { peekSpaceAsset, readSpaceAsset } from '@/lib/space-asset-cache'
import { EmptyState, LoadingState, PaneFooter, PaneHeader, Spinner } from '@/components/kit/page'
import { KeyHints } from '@/components/keys'
import { List, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'

// Files: the file column — rendered file
// with one-tap checkboxes, Edit → draft→apply (merged / conflict handled),
// History with diffs and restore-to-version. Supported documents reuse the
// workspace viewers/editors; other binary files retain the download card and
// versioned Replace action.

// ---------------------------------------------------------------------------
// File column: meta line + rendered file; Edit → draft→apply (the novel
// interaction): a draft is explicit, applying is deliberate, a stale base that
// merges shows a notice, a conflict blocks nothing and loses nothing.
// ---------------------------------------------------------------------------

/** The draft outlives this component — it is held by file identity in space-drafts. */
type DraftState = SpaceDraft

export function FileColumn({ org, space, assetId, entries = [], memberNames, refreshTick, onChanged, crumb, onDismiss, onDeleted, onOpenFile, onOpenSpaceFile, onOpenFolder, unreadChanges = [], neighbours, viewers = [], compact = false }: {
    org: OrgWithSpaces
    space: spaces.Space
    /** The file's identity. Its path (name, folder, extension) is the record's — read with the file, refreshed on rename. */
    assetId: string
    /** The space's file list — resolves relative links (images to their blobs, links to their ids). */
    entries?: spaces.SpacesAssetEntry[]
    memberNames: Map<string, string>
    refreshTick: number
    onChanged: () => void
    /** Where the reader came from (a topic) — renders "← <label>" and makes Esc go back there. */
    crumb?: { label: string; onBack: () => void } | null
    /** Opened from Files: the file's folders lead back to the Files page on that folder (2026-12-17). */
    onOpenFolder?: (folder: string) => void
    /** Split only: renders an × that closes the document and returns to Talk. */
    onDismiss?: (() => void) | null
    onDeleted?: () => void
    /** A link in the document was clicked — open that file (of this space) by id. */
    onOpenFile?: (assetId: string) => void
    /** A canonical link to a file in ANOTHER space (by org address — the owner knows whether the reader is in it). */
    onOpenSpaceFile?: (orgAddress: string, spaceId: string, assetId: string) => void
    /** This file's changes by others since the reader's read mark: the banner over the file says who and why. */
    unreadChanges?: spaces.ChangeSet[]
    /** Opened from Files: the files before and after it in its folder, which ← and → step to (2026-12-21). */
    neighbours?: { prev: string | null; next: string | null; index: number; total: number }
    /** Who else has this file open, by member id (2026-12-21): the bar draws them. */
    viewers?: readonly string[]
    /** Beside the chat: the details panel waits to be asked for rather than taking the narrow pane. */
    compact?: boolean
}) {
    const { writable } = useSpaceAccess()
    const draftRef = { orgId: org.id, spaceId: space.id, assetId }
    // A file this session read before paints at once, from that read, while the open reads it again
    // (2026-12-23). Only the version the listing names counts, so a stale read never shows.
    const [asset, setAsset] = useState<spaces.ReadAssetResult | null>(() => {
        const listed = entries.find((e) => e.id === assetId)
        return listed ? peekSpaceAsset(org.id, space.id, assetId, listed.version) : null
    })
    const [missing, setMissing] = useState(false)
    // A draft left open on an earlier mount resumes here — the column paints in
    // edit mode, on that text, before the read comes back.
    const [storedDraft, setDraft] = useState<DraftState | null>(() => writable ? readSpaceDraft(draftRef) : null)
    const draft = writable ? storedDraft : null
    const [applying, setApplying] = useState(false)
    // The details panel (2026-12-21): open until the reader closes it, then closed for the files after,
    // as one remembered choice. Beside the chat it opens only when asked, for this file alone.
    const [detailsPref, setDetailsPref] = useFilesDetailsOpen()
    const [compactDetails, setCompactDetails] = useState(false)
    const detailsOpen = compact ? compactDetails : detailsPref
    const toggleDetails = () => (compact ? setCompactDetails(!compactDetails) : setDetailsPref(!detailsPref))
    // What changed since the reader last read, as it stood when the file opened: reading it here does
    // not move the read mark, so the banner stays until it is dismissed.
    const [news] = useState(() => [...unreadChanges].filter((c) => !c.op && c.assetId === assetId).sort((a, b) => b.resultVersion - a.resultVersion))
    const [newsOpen, setNewsOpen] = useState(true)
    const [diffView, setDiffView] = useState<{ title: string; unified: string; restorable: number | null } | null>(null)
    /** The older version the reader asked to bring back (confirmed in a dialog). */
    const [restoreTarget, setRestoreTarget] = useState<number | null>(null)

    // The first read of an open takes the row's prefetch if one is on its way; every later one
    // (after a change, an apply, a restore) reads afresh.
    const opened = useRef<string | null>(null)
    const load = useCallback(async () => {
        const share = opened.current !== assetId
        opened.current = assetId
        try {
            const res = await readSpaceAsset(org.id, space.id, assetId, { share })
            setAsset(res)
            setMissing(false)
        } catch {
            setAsset(null)
            setMissing(true)
        }
    }, [org.id, space.id, assetId])

    // The display path: the read record's, else the listing's while the read
    // is in flight (so the name paints in the first frame).
    const path = asset?.path ?? entries.find((e) => e.id === assetId)?.path ?? ''

    useEffect(() => {
        void load()
    }, [load, refreshTick])

    // Esc returns to the topic this file was opened from (only when not editing).
    // Opened from Files, Esc goes back there, as the bar's ‹ Files does (2026-12-21).
    const crumbBack = crumb?.onBack ?? (onOpenFolder ? () => onOpenFolder('') : undefined)
    const editing = draft !== null

    // Every keystroke lands in the session's draft memory, so whatever the last
    // painted state was is what an unmount leaves behind. There is no cleanup on
    // unmount by design; clearing is the draft going null (applied, discarded).
    useEffect(() => {
        if (writable) writeSpaceDraft({ orgId: org.id, spaceId: space.id, assetId }, draft)
    }, [org.id, space.id, assetId, draft])
    useEffect(() => {
        if (!crumbBack || editing) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape') return
            const target = e.target as HTMLElement | null
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable)) return
            // An open dialog or menu takes Esc for itself.
            if (e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return
            e.preventDefault()
            crumbBack()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [crumbBack, editing])

    // ← and → step through the folder's files and I shows or hides the details, while reading (2026-12-21).
    useEffect(() => {
        if (editing) return
        const onKey = (e: KeyboardEvent) => {
            if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return
            const target = e.target as HTMLElement | null
            if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) return
            if (target?.closest('[role="dialog"], [role="menu"]')) return
            const to = e.key === 'ArrowLeft' ? neighbours?.prev : e.key === 'ArrowRight' ? neighbours?.next : undefined
            if (to) {
                e.preventDefault()
                onOpenFile?.(to)
            } else if (e.key === 'i') {
                e.preventDefault()
                toggleDetails()
            } else if (e.key === 'e' && canEdit) {
                e.preventDefault()
                beginEdit()
            }
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    })

    const beginEdit = () => {
        if (!canActInSpace(org.id, space.id)) return
        if (!asset) return
        setDraft({ baseVersion: asset.version, text: asset.content, reason: '', conflict: null })
    }

    const apply = async () => {
        if (!canActInSpace(org.id, space.id)) return
        if (!draft) return
        setApplying(true)
        try {
            const result = await invokeSpace('spaces:proposeChange', {
                orgId: org.id,
                spaceId: space.id,
                input: {
                    assetId,
                    baseVersion: draft.baseVersion,
                    newContent: draft.text,
                    ...(draft.reason.trim() ? { reason: draft.reason.trim() } : {}),
                },
            })
            if (result.outcome === 'applied') {
                toast.success(`Applied — now v${result.version}`)
                setDraft(null)
                await load()
                onChanged()
            } else if (result.outcome === 'merged') {
                // The base moved while drafting but the merge was clean: what
                // now exists is mergedContent, not the draft (contract rule).
                toast.success(`Applied with concurrent changes folded in — now v${result.version}`)
                setDraft(null)
                await load()
                onChanged()
            } else {
                setDraft({ ...draft, conflict: result })
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not apply')
        } finally {
            setApplying(false)
        }
    }

    // `restorable` is the version the diff's change-set produced, when going
    // back to it is offered — the history row decides that, so the dialog and
    // the row can never disagree.
    const showDiff = async (from: number, to: number, restorable: number | null) => {
        try {
            const res = await invokeSpace('spaces:diff', { orgId: org.id, spaceId: space.id, assetId, from, to })
            setDiffView({ title: `${path} · v${from} → v${to}`, unified: res.unified, restorable })
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not load the diff')
        }
    }

    // One-tap micro change-set: checkbox ticks in view mode apply directly.
    // The viewer reports the task's index in document order; toggleTaskAt maps
    // it back to the source line (skipping fenced code) and flips it.
    const toggleTask = async (index: number) => {
        if (!canActInSpace(org.id, space.id)) return
        if (!asset) return
        const next = toggleTaskAt(asset.content, index)
        if (next === null) return
        try {
            const result = await invokeSpace('spaces:proposeChange', {
                orgId: org.id,
                spaceId: space.id,
                input: { assetId, baseVersion: asset.version, newContent: next },
            })
            if (result.outcome === 'conflict') toast.error('Someone changed this line at the same time — refresh and retry')
            else {
                await load()
                onChanged()
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not apply')
        }
    }

    const fileKind = spaceFileKind({ path, ...(asset?.blob ? { blob: asset.blob } : {}) })
    const fileName = path.split('/').pop() ?? path
    const blob = asset?.blob ?? null
    const canEdit = writable && !!asset && !blob
    const dir = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : ''

    // What the viewer renders: the org's canonical blob links become app://
    // (images show inline), and relative image references resolve against this
    // file's folder to the blob they name. Task lines are untouched, so task
    // indices in the rendered doc match the source (toggleTask relies on it).
    const entryByPath = useMemo(() => new Map(entries.map((e) => [e.path, e])), [entries])
    const wireRefs = useMemo(
        () => ({ orgId: org.id, orgAddress: org.address, spaceId: space.id }),
        [org.id, org.address, space.id],
    )
    const renderedContent = useMemo(() => {
        if (!asset || asset.blob) return ''
        const withBlobs = rewriteBlobLinks(asset.content, wireRefs)
        return rewriteRelativeImages(withBlobs, dir, (p) => {
            const target = entryByPath.get(p)
            return target?.blob && isImageMime(target.blob.mime)
                ? blobAppUrl({ orgId: org.id, spaceId: space.id }, target.blob.hash)
                : null
        })
    }, [asset, wireRefs, dir, entryByPath, org.id, space.id])

    // Link clicks inside the document: relative links resolve through the
    // listing (path → id) and open the file in-app, GitHub-README style; the
    // contract's canonical asset URLs open by id (here, or in another space
    // the reader is in); blob links download; everything else keeps the
    // default open-in-browser.
    const openLink = (href: string): boolean => {
        const blobRef = parseBlobAppUrl(href)
        if (blobRef) {
            const name = (() => {
                try {
                    return new URL(href).searchParams.get('name') ?? undefined
                } catch {
                    return undefined
                }
            })()
            void invokeSpace('spaces:saveBlob', { ...blobRef, ...(name ? { suggestedName: name } : {}) })
                .then((res) => { if (res.saved) toast.success('Saved') })
                .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not download'))
            return true
        }
        const wire = parseAssetWireUrl(href)
        if (wire) {
            if (onServer(wire.orgAddress, org.address) && wire.spaceId === space.id) onOpenFile?.(wire.assetId)
            else onOpenSpaceFile?.(wire.orgAddress, wire.spaceId, wire.assetId)
            return true
        }
        const relative = resolveSpaceLink(href, dir)
        if (relative) {
            const target = entryByPath.get(relative)
            if (target && target.state !== 'deleted') onOpenFile?.(target.id)
            else toast.error(`No file at ${relative}`)
            return true
        }
        return false
    }

    // Binary "edit": upload a replacement at this path against the current
    // version. A stale base is conflict-or-replace on binaries (contract) —
    // surfaced as a plain toast; retrying after a reload IS the replace.
    const replaceInputRef = useRef<HTMLInputElement | null>(null)
    const [replacing, setReplacing] = useState(false)
    const replaceWith = async (file: File) => {
        if (!asset) return
        setReplacing(true)
        try {
            const uploaded = await invokeSpace('spaces:uploadBlob', {
                orgId: org.id,
                spaceId: space.id,
                ...(await uploadInputFor(file)),
                name: file.name,
                ...(file.type ? { mime: file.type } : {}),
            })
            const result = await invokeSpace('spaces:proposeChange', {
                orgId: org.id,
                spaceId: space.id,
                input: { assetId, baseVersion: asset.version, blob: uploaded.blob.hash, reason: `replace with ${file.name}` },
            })
            if (result.outcome === 'conflict') {
                toast.error(`Someone changed this file meanwhile (now v${result.currentVersion}) — it reloaded; replace again to overwrite`)
            } else {
                toast.success(`Replaced — now v${result.outcome === 'applied' ? result.version : asset.version}`)
            }
            await load()
            onChanged()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not replace')
        } finally {
            setReplacing(false)
        }
    }

    const fileRef = { orgId: org.id, spaceId: space.id, assetId }
    // Pinned to the top of Files (2026-12-21): the listing says so; the bar's menu changes it.
    const pinned = entries.find((e) => e.id === assetId)?.pinned
    const setPinned = (pin: boolean) => {
        invokeSpace('spaces:pinAsset', { orgId: org.id, spaceId: space.id, assetId, pinned: pin }).then(onChanged, (err) => {
            toast.error(err instanceof Error ? err.message : pin ? 'Could not pin' : 'Could not unpin')
        })
    }
    const copyLabel = asset ? spaceFileCopyLabel(asset) : null
    const download = () => downloadSpaceFile(fileRef)

    // Rename/move edits the full path inline where the filename sits. The
    // file keeps its id: the column stays on it, the name refreshes from the
    // reread, an open draft survives.
    const [editingPath, setEditingPath] = useState<string | null>(null)
    const [deleteOpen, setDeleteOpen] = useState(false)
    const commitMove = async () => {
        const toPath = editingPath?.trim()
        setEditingPath(null)
        if (!asset || !toPath || toPath === path) return
        try {
            const res = await invokeSpace('spaces:moveAsset', {
                orgId: org.id, spaceId: space.id, assetId, toPath, baseVersion: asset.version,
            })
            if (res.outcome === 'conflict') {
                toast.error('The file changed meanwhile — it reloaded, try again')
            } else {
                toast.success(`Moved to ${toPath}`)
                onChanged()
            }
            await load()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not move')
        }
    }

    // The id answers to nothing live: the file was moved to Trash (or the
    // link named a file this space never had). Nothing to create here — new
    // files are born through the tree's "New file".
    if (missing && !draft) {
        return (
            <section className="flex-1 min-w-0 flex flex-col">
                <div className="p-8 text-base text-muted-foreground">
                    <p className="mb-3">{path ? <><code className="font-mono text-sm">{path}</code> is not in this space&apos;s files any more.</> : 'This file is not in this space’s files any more.'}</p>
                    <p className="text-sm">If it was deleted, it can be restored from Trash.</p>
                </div>
            </section>
        )
    }

    return (
        <section className="flex-1 min-w-0 min-h-0 flex flex-col border-r border-border">
            {/* The pane's bar (2026-12-21, the Files redesign): 48px, as the design language's pane
                headers are; the way back and the file's name on the left, what you can do on the right. */}
            <PaneHeader size="split" className="gap-1.5 pl-2.5 pr-3 text-sm text-muted-foreground">
                {/* Opened from Files, the way back is the bar's first thing (2026-12-21, the prototype). */}
                {onOpenFolder && !crumb && (
                    <>
                        <Button type="button" variant="ghost" size="sm" tooltip="Back to Files (Esc)" className="shrink-0" onClick={() => onOpenFolder('')}>
                            <ChevronLeft /> Files
                        </Button>
                        <span aria-hidden className="mx-1 h-5 w-px shrink-0 bg-border" />
                    </>
                )}
                {crumb && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={crumb.onBack}
                        tooltip="Back to the topic (Esc)"
                        className="max-w-[16rem] shrink-0"
                    >
                        <ArrowLeft /> <span className="truncate">{crumb.label}</span>
                    </Button>
                )}
                {editingPath !== null ? (
                    <Input
                        variant="inline"
                        size="xs"
                        autoFocus
                        value={editingPath}
                        onChange={(e) => setEditingPath(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === 'Enter') void commitMove()
                            if (e.key === 'Escape') setEditingPath(null)
                        }}
                        onBlur={() => setEditingPath(null)}
                        placeholder="path/to/file.md"
                        className="w-72 font-mono"
                    />
                ) : (
                    // The file's title, not its path (2026-12-17): `.md` is no file type to a reader.
                    // Opened from Files, its folders lead back there.
                    <span className="flex min-w-0 items-center gap-1" title={path}>
                        {/* Its folders, quietly, each one a way into that folder. */}
                        {onOpenFolder && folderOf(path).split('/').filter(Boolean).map((part, i, parts) => (
                            <span key={i} className="flex shrink-0 items-center gap-1">
                                <TextButton type="button" variant="muted" onClick={() => onOpenFolder(parts.slice(0, i + 1).join('/'))}>{part}</TextButton>
                                <span aria-hidden className="text-ink-faint">/</span>
                            </span>
                        ))}
                        {path && <FileGlyph kind={fileKind} path={path} size={18} className="ml-0.5" />}
                        <span className="truncate pl-1 font-semibold text-foreground">{onOpenFolder ? fileName : spaceFileTitle(path)}</span>
                        {draft ? <Badge variant="warning" size="md" pill>Draft</Badge>
                            : asset && <span className="shrink-0 text-xs tabular-nums text-ink-faint">v{asset.version}</span>}
                        {pinned && !draft && <Pin aria-label="Pinned" className="size-3.5 shrink-0 text-muted-foreground" />}
                    </span>
                )}
                <div className="flex-1" />
                {/* Who else has it open (2026-12-21, the prototype's "viewing"). */}
                {viewers.length > 0 && !compact && (
                    <span className="mr-2 flex shrink-0 items-center gap-2 text-xs text-muted-foreground"
                        title={`${viewers.map((id) => memberNames.get(id) ?? id).join(', ')} ${viewers.length === 1 ? 'is' : 'are'} viewing`}>
                        <span className="flex -space-x-1">
                            {viewers.slice(0, 3).map((id) => (
                                <span key={id} className="rounded-md ring-2 ring-background">
                                    <MemberAvatar id={id} name={memberNames.get(id) ?? id} size="sm" />
                                </span>
                            ))}
                        </span>
                        {viewers.length > 3 ? `+${viewers.length - 3} viewing` : 'viewing'}
                    </span>
                )}
                {!draft && asset && (
                    <>
                        {neighbours && (
                            <span className="flex shrink-0 items-center">
                                <IconButton label="Previous file" tooltip="Previous file (←)" size="lg" disabled={!neighbours.prev}
                                    onClick={() => neighbours.prev && onOpenFile?.(neighbours.prev)}>
                                    <ChevronUp />
                                </IconButton>
                                <IconButton label="Next file" tooltip="Next file (→)" size="lg" disabled={!neighbours.next}
                                    onClick={() => neighbours.next && onOpenFile?.(neighbours.next)}>
                                    <ChevronDown />
                                </IconButton>
                                <span aria-hidden className="mx-2 h-5 w-px bg-border" />
                            </span>
                        )}
                        {blob ? (
                            <>
                                <input
                                    ref={replaceInputRef}
                                    type="file"
                                    className="hidden"
                                    onChange={(e) => {
                                        const file = e.target.files?.[0]
                                        if (file) void replaceWith(file)
                                        e.target.value = ''
                                    }}
                                />
                                <Button type="button" variant="outline" size="sm" onClick={() => void download()}>
                                    <Download /> Download
                                </Button>
                                <Button
                                    type="button"
                                    variant="ghost"
                                    size="sm"
                                    disabled={!writable || replacing}
                                    onClick={() => replaceInputRef.current?.click()}
                                >
                                    {replacing ? <Spinner size="xs" /> : <Upload />} Replace
                                </Button>
                            </>
                        ) : (
                            <Button type="button" variant="outline" size="sm" disabled={!writable} onClick={beginEdit}>
                                <Pencil /> {isTodoListPath(path) ? 'Edit as text' : 'Edit'}
                            </Button>
                        )}
                        <Button type="button" variant="outline" size="sm" onClick={() => void copySpacesLink(spaces.assetUrl(org.address, space.id, assetId))}>
                            <LinkIcon /> Copy link
                        </Button>
                        <IconButton
                            label={detailsOpen ? 'Hide details and history' : 'Show details and history'}
                            tooltip={detailsOpen ? 'Hide details (I)' : 'Details and history (I)'}
                            size="lg"
                            aria-pressed={detailsOpen}
                            onClick={toggleDetails}
                        >
                            <PanelRight />
                        </IconButton>
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <IconButton type="button" label="File actions" size="lg">
                                    <MoreHorizontal />
                                </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end">
                                <DropdownMenuItem onClick={() => void download()}>
                                    <Download className="size-3.5 mr-2" /> Download
                                </DropdownMenuItem>
                                {copyLabel && <DropdownMenuItem onClick={() => void copySpaceFile(fileRef)}>
                                    <Copy className="size-3.5 mr-2" /> {copyLabel}
                                </DropdownMenuItem>}
                                <DropdownMenuItem onClick={() => void copySpacesLink(spaces.assetUrl(org.address, space.id, assetId))}>
                                    <LinkIcon className="size-3.5 mr-2" /> Copy link
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={!writable} onClick={() => setPinned(!pinned)}>
                                    {pinned ? <><PinOff className="size-3.5 mr-2" /> Unpin</> : <><Pin className="size-3.5 mr-2" /> Pin to top of Files</>}
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={!writable} onClick={() => setEditingPath(path)}>
                                    <Pencil className="size-3.5 mr-2" /> Rename / move
                                </DropdownMenuItem>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem disabled={!writable} onClick={() => setDeleteOpen(true)}>
                                    <Trash2 className="size-3.5 mr-2" /> Delete…
                                </DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    </>
                )}
                {writable && deleteOpen && asset && (
                    <DeleteAssetDialog
                        orgId={org.id}
                        spaceId={space.id}
                        entry={{ id: assetId, path, version: asset.version, updatedAt: '' }}
                        onClose={() => setDeleteOpen(false)}
                        onDeleted={() => {
                            // The file is gone: its draft has nothing left to apply against.
                            writeSpaceDraft(draftRef, null)
                            onChanged()
                            onDeleted?.()
                        }}
                    />
                )}
                {draft && (
                    <>
                        <Input
                            size="sm"
                            value={draft.reason}
                            placeholder="Why? (optional — shows in history forever)"
                            className="w-80"
                            onChange={(e) => setDraft({ ...draft, reason: e.target.value })}
                        />
                        <Button variant="ghost" size="sm" onClick={() => setDraft(null)}>
                            <X /> Discard
                        </Button>
                        <Button size="sm" disabled={applying} onClick={() => void apply()}>
                            {applying ? <Spinner size="xs" /> : <Check />}
                            Apply{draft.conflict ? ` against v${draft.conflict.currentVersion}` : ''}
                        </Button>
                    </>
                )}
                {onDismiss && !draft && !onOpenFolder && (
                    <IconButton
                        type="button"
                        label="Close the file — the chat takes the width"
                        tooltip="Close the file — the chat takes the width"
                        size="md"
                        onClick={onDismiss}
                    >
                        <X />
                    </IconButton>
                )}
            </PaneHeader>
            {draft?.conflict && (
                <ConflictNotice
                    conflict={draft.conflict}
                    memberNames={memberNames}
                    onUseCurrent={() => {
                        setDraft({
                            baseVersion: draft.conflict!.currentVersion,
                            text: draft.conflict!.currentContent,
                            reason: draft.reason,
                            conflict: null,
                        })
                    }}
                    onRebase={() => setDraft({ ...draft, baseVersion: draft.conflict!.currentVersion })}
                />
            )}
            <div className="flex-1 min-h-0 flex">
                <div className={cn('flex-1 min-w-0 min-h-0 overflow-y-auto', isTodoListPath(path) && !draft && 'flex flex-col')}>
                    {/* What changed since you last read it (2026-12-21, the Files redesign): who, when and
                        why, floating over the top of the file, and the change itself one click away. */}
                    {newsOpen && !draft && asset && news.length > 0 && (() => {
                        const newest = news[0]!
                        const from = Math.min(...news.map((c) => c.baseVersion))
                        const who = memberNames.get(newest.attribution.memberId) ?? newest.attribution.memberId
                        return (
                            <div className="sticky top-3 z-10 mx-auto mt-3 w-full max-w-3xl px-6">
                                <Card variant="toolbar" size="none" className="flex items-center gap-2.5 py-1.5 pl-3 pr-1.5 text-sm">
                                    <MemberAvatar id={newest.attribution.memberId} name={who} size="sm" />
                                    <span className="min-w-0 flex-1 truncate text-muted-foreground">
                                        <span className="font-medium text-foreground">{attributionLabel(newest.attribution, memberNames)}</span>
                                        {from === 0 ? ' added this ' : ' changed this '}{formatFeedTime(newest.committedAt)}
                                        {newest.reason && <> — <span className="text-foreground">{newest.reason}</span></>}
                                        {news.length > 1 && ` · ${news.length} changes since you last read it`}
                                    </span>
                                    {from > 0 && (
                                        <Button variant="outline" size="xs" onClick={() => void showDiff(from, asset.version, null)}>
                                            Show changes
                                        </Button>
                                    )}
                                    <IconButton label="Dismiss" size="sm" onClick={() => setNewsOpen(false)}><X /></IconButton>
                                </Card>
                            </div>
                        )
                    })()}
                    {/* A todo list edits as text: the rich editor would rewrite its lines. */}
                    {draft && /\.md$/i.test(path) && !isTodoListPath(path) ? (
                        <div className="mx-auto w-full max-w-[880px]">
                        <MarkdownEditor
                            content={splitFrontmatter(draft.text).body}
                            frontmatter={splitFrontmatter(draft.text).raw}
                            onFrontmatterChange={(raw) => setDraft({ ...draft, text: joinFrontmatter(raw, splitFrontmatter(draft.text).body), conflict: null })}
                            onChange={(text) => setDraft({ ...draft, text: joinFrontmatter(splitFrontmatter(draft.text).raw, text), conflict: null })}
                            onExport={async (format) => {
                                try {
                                    await invokeSpace('export:note', { markdown: draft.text, format, title: fileName })
                                } catch (err) {
                                    toast.error(err instanceof Error ? err.message : 'Could not export')
                                }
                            }}
                            onImageUpload={async (file) => {
                                const uploaded = await invokeSpace('spaces:uploadBlob', {
                                    orgId: org.id, spaceId: space.id, name: file.name,
                                    ...(await uploadInputFor(file)),
                                    ...(file.type ? { mime: file.type } : {}),
                                })
                                return blobWireUrl(wireRefs, uploaded.blob.hash, file.name)
                            }}
                        />
                        </div>
                    ) : draft ? (
                        // The pane draws the field and keeps its text off the edges; a label, so a click there still lands in it (2026-12-08, kit fields).
                        <label className="block h-full px-5 py-4">
                            <Textarea
                                variant="bare"
                                value={draft.text}
                                spellCheck={false}
                                className="h-full font-mono text-base resize-none"
                                onChange={(e) => setDraft({ ...draft, text: e.target.value, conflict: null })}
                            />
                        </label>
                    ) : asset && !blob && isTodoListPath(path) ? (
                        <TodoListView
                            key={`${org.id}:${space.id}:${assetId}`}
                            orgId={org.id}
                            spaceId={space.id}
                            selfMemberId={org.memberId}
                            assetId={assetId}
                            content={asset.content}
                            version={asset.version}
                            onSaved={() => {
                                void load()
                                onChanged()
                            }}
                        />
                    ) : asset && getViewerType(path) ? (
                        <SpaceDocumentViewer
                            // Keyed by id (a rename keeps the editor and its draft), and by the
                            // viewer type in case a rename changes the extension.
                            key={`${org.id}:${space.id}:${assetId}:${getViewerType(path)}:${['docx', 'pptx'].includes(getViewerType(path)!) ? 'editor' : asset.version}`}
                            orgId={org.id}
                            spaceId={space.id}
                            asset={asset}
                            onChanged={onChanged}
                        />
                    ) : asset && isCodePath(path) && (!blob || isTextMime(blob.mime)) ? (
                        <SpaceCodeFileView orgId={org.id} spaceId={space.id} path={path} content={asset.content} blob={blob} />
                    ) : blob ? (
                        isImageMime(blob.mime) ? (
                            // An image sits on a quiet ground in the middle of the pane, as a viewer shows one (2026-12-21).
                            <div className="flex min-h-full items-center justify-center bg-muted/40 p-10">
                                <img
                                    src={blobAppUrl({ orgId: org.id, spaceId: space.id }, blob.hash)}
                                    alt={fileName}
                                    // Dimensions (upload-time sniff) reserve the exact box
                                    // before the bytes arrive — no layout shift on open.
                                    style={blob.width && blob.height
                                        ? { aspectRatio: `${blob.width} / ${blob.height}`, width: blob.width }
                                        : undefined}
                                    className={cn('max-w-full rounded-md shadow-lg ring-1 ring-border', blob.width && blob.height && 'bg-muted')}
                                />
                            </div>
                        ) : (
                            // A file with no viewer: its sheet, large, and the one thing to do with it.
                            <div className="flex min-h-full flex-col items-center justify-center gap-4 p-10 text-center">
                                <FileGlyph kind="file" path={path} size={96} />
                                <span className="min-w-0">
                                    <span className="block truncate text-base font-medium text-foreground">{fileName}</span>
                                    <span className="block text-sm text-muted-foreground">{blob.mime} · {formatBytes(blob.size)}</span>
                                </span>
                                <Button variant="outline" size="sm" onClick={() => void download()}>
                                    <Download /> Download
                                </Button>
                            </div>
                        )
                    ) : asset ? (
                        <div className="mx-auto w-full max-w-3xl px-8 py-10">
                            <RichMarkdownViewer
                                content={renderedContent}
                                onToggleTask={writable ? (i) => void toggleTask(i) : undefined}
                                onOpenLink={openLink}
                            />
                        </div>
                    ) : (
                        <LoadingState align="center" />
                    )}
                </div>
                {detailsOpen && asset && !draft && (
                    <DetailsPanel
                        org={org}
                        space={space}
                        assetId={assetId}
                        asset={asset}
                        path={path}
                        {...(pinned ? { pinned } : {})}
                        memberNames={memberNames}
                        refreshTick={refreshTick}
                        currentVersion={asset.version}
                        onShowDiff={(from, to, restorable) => void showDiff(from, to, restorable)}
                        onRestore={setRestoreTarget}
                    />
                )}
            </div>
            {/* The keys that work here, as the Files page has them (2026-12-21, the prototype's footer). */}
            {onOpenFolder && !compact && !draft && (
                <PaneFooter>
                    <KeyHints hints={[
                        { keys: ['Esc'], label: 'Back to files' },
                        ...(neighbours ? [{ keys: ['Left', 'Right'], label: 'Previous / next' }] : []),
                        ...(canEdit ? [{ keys: ['E'], label: 'Edit' }] : []),
                        { keys: ['I'], label: 'Details' },
                    ]} />
                    {neighbours && <span className="ml-auto shrink-0 tabular-nums">{neighbours.index} of {neighbours.total}</span>}
                </PaneFooter>
            )}
            <Dialog open={diffView !== null} onOpenChange={(open) => !open && setDiffView(null)}>
                <DialogContent size="3xl">
                    <DialogHeader>
                        <DialogTitle className="font-mono text-base">{diffView?.title}</DialogTitle>
                    </DialogHeader>
                    <pre className="max-h-[60vh] overflow-auto text-sm bg-muted/50 rounded-xs p-3 whitespace-pre-wrap">
                        {diffView?.unified}
                    </pre>
                    {/* Inspecting a diff is usually how someone decides to go back,
                        so the action sits right where that decision is made. */}
                    {diffView?.restorable != null && (
                        <div className="flex justify-end">
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => {
                                    setRestoreTarget(diffView.restorable)
                                    setDiffView(null)
                                }}
                            >
                                <RotateCcw className="size-3 mr-1" /> Restore to v{diffView.restorable}
                            </Button>
                        </div>
                    )}
                </DialogContent>
            </Dialog>
            {writable && restoreTarget !== null && asset && (
                <RestoreVersionDialog
                    orgId={org.id}
                    spaceId={space.id}
                    assetId={assetId}
                    path={path}
                    version={restoreTarget}
                    currentVersion={asset.version}
                    onClose={() => setRestoreTarget(null)}
                    onRestored={async () => {
                        await load()
                        onChanged()
                    }}
                />
            )}
        </section>
    )
}

function ConflictNotice({ conflict, memberNames, onUseCurrent, onRebase }: {
    conflict: Extract<spaces.ProposeChangeResult, { outcome: 'conflict' }>
    memberNames: Map<string, string>
    onUseCurrent: () => void
    onRebase: () => void
}) {
    const lastWriter = conflict.recentHistory[0]
    return (
        <div className="border-b border-border bg-muted/40 px-5 py-2 text-sm space-y-1">
            <div className="font-medium">
                Nothing was saved — {lastWriter ? attributionLabel(lastWriter.attribution, memberNames) : 'someone'} changed
                {' '}the same {conflict.regions.length === 1 ? 'region' : `${conflict.regions.length} regions`} while you were drafting (now v{conflict.currentVersion}).
            </div>
            {conflict.regions.map((region, i) => (
                <div key={i} className="pl-2 border-l-2 border-border">
                    <span className="text-muted-foreground">
                        lines {region.baseStart > region.baseEnd ? `at ${region.baseEnd}+` : `${region.baseStart}–${region.baseEnd}`}:
                    </span>
                    <span className="text-muted-foreground"> theirs </span>
                    <code>{region.current.join(' ⏎ ') || '(deleted)'}</code>
                    <span className="text-muted-foreground"> · yours </span>
                    <code>{region.proposed.join(' ⏎ ') || '(deleted)'}</code>
                </div>
            ))}
            <div className="flex gap-2 pt-1">
                <Button size="xs" variant="outline" onClick={onRebase}>
                    Keep my draft, I&apos;ve folded theirs in
                </Button>
                <Button size="xs" variant="outline" onClick={onUseCurrent}>
                    Start over from v{conflict.currentVersion}
                </Button>
            </div>
        </div>
    )
}

// The panel beside an open file (2026-12-21, the Files redesign in rowboat): what the file is, then
// its history, newest first. A row opens that change's diff; an older one can be restored. It was a
// History panel alone, behind a button; the details were a line in the bar.
function DetailsPanel({ org, space, assetId, asset, path, pinned, memberNames, refreshTick, currentVersion, onShowDiff, onRestore }: {
    org: OrgWithSpaces
    space: spaces.Space
    assetId: string
    asset: spaces.ReadAssetResult
    path: string
    pinned?: spaces.SpacesAssetEntry['pinned']
    memberNames: Map<string, string>
    refreshTick: number
    /** The head — rows at or above it have nothing to restore. */
    currentVersion: number
    onShowDiff: (from: number, to: number, restorable: number | null) => void
    onRestore: (version: number) => void
}) {
    const { writable } = useSpaceAccess()
    const [changeSets, setChangeSets] = useState<spaces.ChangeSet[]>([])

    useEffect(() => {
        let cancelled = false
        void invokeSpace('spaces:assetHistory', { orgId: org.id, spaceId: space.id, assetId, limit: 100 })
            .then((res) => {
                if (!cancelled) setChangeSets(res.changeSets)
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
    }, [org.id, space.id, assetId, refreshTick])

    const kind = spaceFileKind({ path, ...(asset.blob ? { blob: asset.blob } : {}) })
    const folder = folderOf(path)
    const words = asset.blob ? 0 : splitFrontmatter(asset.content).body.split(/\s+/).filter(Boolean).length
    const last = asset.recentHistory[0]
    const created = changeSets.length > 0 ? changeSets[changeSets.length - 1] : null
    const person = (memberId: string) => memberNames.get(memberId) ?? memberId
    const fact = 'grid grid-cols-[5.5rem_minmax(0,1fr)] items-center gap-x-3'
    return (
        <aside aria-label="Details" className="flex w-80 shrink-0 flex-col overflow-y-auto border-l border-border bg-sidebar max-lg:w-72">
            <section className="border-b border-border px-5 pb-5 pt-4">
                <div className="mb-3 text-xs font-medium text-muted-foreground">Details</div>
                <dl className="flex flex-col gap-2.5 text-sm">
                    <div className={fact}>
                        <dt className="text-muted-foreground">Kind</dt>
                        <dd className="flex min-w-0 items-center gap-2 text-foreground">
                            <FileGlyph kind={kind} path={path} size={16} />
                            <span className="truncate">{asset.blob && kind === 'file' ? asset.blob.mime : spaceFileKindLabel(kind)}</span>
                        </dd>
                    </div>
                    <div className={fact}>
                        <dt className="text-muted-foreground">Size</dt>
                        <dd className="truncate tabular-nums text-foreground">
                            {asset.blob
                                ? `${formatBytes(asset.blob.size)}${asset.blob.width && asset.blob.height ? ` · ${asset.blob.width} × ${asset.blob.height}` : ''}`
                                : `${words.toLocaleString()} ${words === 1 ? 'word' : 'words'}`}
                        </dd>
                    </div>
                    <div className={fact}>
                        <dt className="text-muted-foreground">Where</dt>
                        <dd className="truncate text-foreground" title={path}>{folder || 'Files'}</dd>
                    </div>
                    {pinned && (
                        <div className={fact}>
                            <dt className="text-muted-foreground">Pinned</dt>
                            <dd className="flex min-w-0 items-center gap-2 text-foreground">
                                <MemberAvatar id={pinned.by.memberId} name={person(pinned.by.memberId)} size="sm" />
                                <span className="truncate">{person(pinned.by.memberId)}</span>
                            </dd>
                        </div>
                    )}
                    {last && (
                        <div className={fact}>
                            <dt className="text-muted-foreground">Updated</dt>
                            <dd className="flex min-w-0 items-center gap-2 text-foreground">
                                <MemberAvatar id={last.attribution.memberId} name={person(last.attribution.memberId)} size="sm" />
                                <span className="truncate">{formatFeedTime(last.committedAt)}</span>
                            </dd>
                        </div>
                    )}
                    {created && (
                        <div className={fact}>
                            <dt className="text-muted-foreground">Created</dt>
                            <dd className="flex min-w-0 items-center gap-2 text-foreground">
                                <MemberAvatar id={created.attribution.memberId} name={person(created.attribution.memberId)} size="sm" />
                                <span className="truncate">{person(created.attribution.memberId)}</span>
                            </dd>
                        </div>
                    )}
                </dl>
            </section>
            <section aria-label="History" className="flex-1 px-2 pb-4 pt-4">
                <div className="mb-1.5 flex items-baseline justify-between px-3 text-xs font-medium text-muted-foreground">
                    <span>History</span>
                    {changeSets.length > 0 && <span className="font-normal tabular-nums">{changeSets.length === 1 ? '1 change' : `${changeSets.length} changes`}</span>}
                </div>
                {/* A kit list (2026-12-10, "pages look the same"). */}
                {changeSets.length > 0 && <List variant="plain" aria-label="History">{changeSets.map((cs, i) => (
                    <ListRow key={cs.id} size="sm" className="items-start gap-2">
                        <ListRowTarget
                            className="flex min-w-0 flex-1 items-start gap-2.5"
                            onClick={() => onShowDiff(cs.baseVersion, cs.resultVersion, isRestorableChangeSet(cs, currentVersion) ? cs.resultVersion : null)}
                        >
                            <MemberAvatar id={cs.attribution.memberId} name={person(cs.attribution.memberId)} size="sm" className="mt-0.5" />
                            <span className="min-w-0 flex-1">
                                <span className="flex min-w-0 items-center gap-2">
                                    <span className="truncate text-sm font-medium text-foreground">{attributionLabel(cs.attribution, memberNames)}</span>
                                    {i === 0 && <Badge variant="outline" size="sm">Current</Badge>}
                                </span>
                                <div className="mt-0.5 text-xs tabular-nums text-muted-foreground">{formatFeedTime(cs.committedAt)} · v{cs.resultVersion}</div>
                                {cs.op && (
                                    <div className="mt-1 text-sm text-ink-secondary">
                                        {cs.op === 'move' ? `moved from ${cs.movedFrom ?? '…'}` : cs.op === 'delete' ? 'deleted' : 'restored'}
                                    </div>
                                )}
                                {cs.reason && <div className="mt-1 text-sm text-ink-secondary"><MemberText text={cs.reason} /></div>}
                                {!cs.op && !cs.reason && cs.baseVersion === 0 && <div className="mt-1 text-sm text-ink-secondary">Created</div>}
                            </span>
                        </ListRowTarget>
                        {writable && isRestorableChangeSet(cs, currentVersion) && (
                            <ListRowActions reveal>
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="xs"
                                    aria-label={`Restore to v${cs.resultVersion}`}
                                    tooltip={`Bring this file back to v${cs.resultVersion}`}
                                    onClick={() => onRestore(cs.resultVersion)}
                                >
                                    <RotateCcw /> Restore
                                </Button>
                            </ListRowActions>
                        )}
                    </ListRow>
                ))}</List>}
                {changeSets.length === 0 && <EmptyState size="sm" title="No history yet" />}
            </section>
        </aside>
    )
}

// ---------------------------------------------------------------------------
// Restore to a previous version. Going back is an ordinary change-set, not a
// rewind: the old bytes are re-proposed against the head, so every version in
// between survives in history (and the restore itself is restorable).
// ---------------------------------------------------------------------------

export function RestoreVersionDialog({ orgId, spaceId, assetId, path, version, currentVersion, onClose, onRestored }: {
    orgId: string
    spaceId: string
    assetId: string
    /** Display only — the file's name in the confirmation. */
    path: string
    /** The older version whose content becomes the new head. */
    version: number
    /** The head as the reader last saw it — re-read at confirm time. */
    currentVersion: number
    onClose: () => void
    onRestored: () => void
}) {
    const [busy, setBusy] = useState(false)
    const [head, setHead] = useState(currentVersion)
    const fileName = path.split('/').pop() ?? path

    const confirm = async () => {
        setBusy(true)
        try {
            // Read the head immediately before proposing so the base is as
            // fresh as possible: a restore that three-way-merges someone's
            // concurrent edit isn't the verbatim restore that was asked for.
            const current = await invokeSpace('spaces:readAsset', { orgId, spaceId, assetId })
            setHead(current.version)
            const snapshot = await invokeSpace('spaces:readAsset', { orgId, spaceId, assetId, version })
            const result = await invokeSpace('spaces:proposeChange', {
                orgId,
                spaceId,
                input: {
                    assetId,
                    baseVersion: current.version,
                    // Binary versions re-reference the blob they already point
                    // at — the bytes never travel, and nothing is re-uploaded.
                    ...(snapshot.blob ? { blob: snapshot.blob.hash } : { newContent: snapshot.content }),
                    reason: `restore to v${version}`,
                },
            })
            onRestored()
            if (result.outcome === 'conflict') {
                // Someone committed inside that window. Nothing was written;
                // the dialog stays open so confirming again retries on the new head.
                setHead(result.currentVersion)
                toast.error(`${fileName} changed while restoring - it's now v${result.currentVersion}, try again`)
                return
            }
            toast.success(result.outcome === 'merged'
                    ? `Restored v${version} with concurrent changes folded in - now v${result.version}`
                    : `Restored v${version} - now v${result.version}`)
            onClose()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not restore')
        } finally {
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle className="break-words text-base">Restore “{fileName}” to v{version}?</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                        This saves v{version}&rsquo;s content as v{head + 1} for everyone in the space. Nothing is lost -
                        v{head} stays in history, so you can come back to it the same way.
                    </p>
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
                        <Button size="sm" disabled={busy} onClick={() => void confirm()}>
                            {busy ? <Spinner size="xs" className="mr-1" /> : <RotateCcw className="size-3 mr-1" />}
                            Restore v{version}
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

// ---------------------------------------------------------------------------
// Delete → trash. Nothing is destroyed: the file freezes with its history and
// shows up in Trash, restorable while its path stays free.
// ---------------------------------------------------------------------------

export function DeleteAssetDialog({ orgId, spaceId, entry, onClose, onDeleted }: {
    orgId: string
    spaceId: string
    entry: spaces.SpacesAssetEntry
    onClose: () => void
    onDeleted?: () => void
}) {
    const [busy, setBusy] = useState(false)
    const confirm = async () => {
        setBusy(true)
        try {
            const res = await invokeSpace('spaces:deleteAsset', {
                orgId, spaceId, assetId: entry.id, baseVersion: entry.version,
            })
            if (res.outcome === 'conflict') {
                toast.error(`${entry.path} changed meanwhile — review and try again`)
            } else {
                toast.success(`Moved to Trash — restorable any time`)
                onDeleted?.()
            }
            onClose()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not delete')
        } finally {
            setBusy(false)
        }
    }
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle className="break-words text-base">Move “{entry.path}” to Trash?</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                        This removes the file from Space files for everyone. You can restore it from Trash.
                    </p>
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
                        <Button variant="destructive" size="sm" disabled={busy} onClick={() => void confirm()}>
                            {busy ? <Spinner size="xs" className="mr-1" /> : <Trash2 className="size-3 mr-1" />} Move to Trash
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

// A folder is the paths under it, so deleting one moves each of its files to Trash
// (2026-12-23, Gagan in rowboat: there was no way to delete a folder with files in it).
// Harbor deletes one file at a time; a file changed meanwhile is left where it is and
// said, as a single file's delete does.
export function DeleteFolderDialog({ orgId, spaceId, folder, entries, onClose, onDeleted }: {
    orgId: string
    spaceId: string
    folder: string
    /** The live files under the folder, at any depth. */
    entries: spaces.SpacesAssetEntry[]
    onClose: () => void
    onDeleted?: () => void
}) {
    const [busy, setBusy] = useState(false)
    const count = entries.length
    const files = count === 1 ? '1 file' : `${count} files`
    const confirm = async () => {
        setBusy(true)
        let moved = 0
        const kept: string[] = []
        for (const entry of entries) {
            try {
                const res = await invokeSpace('spaces:deleteAsset', { orgId, spaceId, assetId: entry.id, baseVersion: entry.version })
                if (res.outcome === 'conflict') kept.push(entry.path)
                else moved += 1
            } catch {
                // Quiet: a refused delete is counted in kept and said by the toast below.
                kept.push(entry.path)
            }
        }
        setBusy(false)
        if (kept.length === 0) {
            toast.success(`Moved ${moved === 1 ? '1 file' : `${moved} files`} to Trash — restorable any time`)
            onDeleted?.()
        } else {
            toast.error(`${kept.length === 1 ? `${kept[0]} wasn't` : `${kept.length} files weren't`} deleted: changed meanwhile or refused. Try again.`)
        }
        onClose()
    }
    return (
        <Dialog open onOpenChange={(open) => !open && !busy && onClose()}>
            <DialogContent size="sm">
                <DialogHeader>
                    <DialogTitle className="break-words text-base">Move “{folder}” and its {files} to Trash?</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                    <p className="text-sm text-muted-foreground">
                        This removes the folder and everything in it from Space files for everyone. Each file can be restored from Trash.
                    </p>
                    <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={busy} onClick={onClose}>Cancel</Button>
                        <Button variant="destructive" size="sm" disabled={busy || count === 0} onClick={() => void confirm()}>
                            {busy ? <Spinner size="xs" className="mr-1" /> : <Trash2 className="size-3 mr-1" />} Move to Trash
                        </Button>
                    </div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

// ---------------------------------------------------------------------------
// Trash — deleted files, restorable in place while their path is free.
// ---------------------------------------------------------------------------

export function TrashDialog({ org, space, onClose }: {
    org: OrgWithSpaces
    space: spaces.Space
    onClose: () => void
}) {
    const [entries, setEntries] = useState<spaces.SpacesAssetEntry[] | null>(null)
    const [restoring, setRestoring] = useState<string | null>(null)

    const load = useCallback(async () => {
        try {
            const res = await invokeSpace('spaces:listAssets', { orgId: org.id, spaceId: space.id, includeDeleted: true })
            setEntries(res.entries.filter((e) => e.state === 'deleted'))
        } catch {
            setEntries([])
        }
    }, [org.id, space.id])

    useEffect(() => {
        void load()
    }, [load])

    const restore = async (entry: spaces.SpacesAssetEntry) => {
        setRestoring(entry.id)
        try {
            await invokeSpace('spaces:restoreAsset', { orgId: org.id, spaceId: space.id, assetId: entry.id })
            toast.success(`Restored ${entry.path}`)
            await load()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not restore')
        } finally {
            setRestoring(null)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="text-base flex items-center gap-1.5"><Trash2 className="size-3.5" /> Trash</DialogTitle>
                </DialogHeader>
                <div className="max-h-72 space-y-1 overflow-y-auto">
                    {entries === null && <LoadingState size="sm" />}
                    {entries?.length === 0 && <div className="py-2 text-sm text-muted-foreground">Nothing here — deleted files land in this list, restorable any time.</div>}
                    {entries?.map((e) => (
                        <Card key={e.id} size="none" className="flex items-center gap-2 px-2 py-1.5 text-sm">
                            {e.blob && isImageMime(e.blob.mime)
                                ? <ImageIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                : <FileText className="size-3.5 shrink-0 text-muted-foreground" />}
                            <span className="min-w-0 flex-1">
                                <span className="block truncate font-mono">{e.path}</span>
                                <span className="block text-xs text-muted-foreground">deleted {formatFeedTime(e.updatedAt)}{e.blob ? ` · ${formatBytes(e.blob.size)}` : ''}</span>
                            </span>
                            <Button
                                size="xs"
                                variant="outline"
                                className="shrink-0"
                                disabled={restoring !== null}
                                onClick={() => void restore(e)}
                            >
                                {restoring === e.id ? <Spinner size="xs" className="mr-1" /> : <RotateCcw className="size-3 mr-1" />}
                                Restore
                            </Button>
                        </Card>
                    ))}
                </div>
            </DialogContent>
        </Dialog>
    )
}

// ---------------------------------------------------------------------------
// Upload to space files: phase-1 upload each picked file, then a create per
// file at <folder>/<filename> (or a propose against the existing file's id
// when the reader chooses Replace). Folders are keys, not objects — typing
// "design/screens" is what creates the "folder".
// ---------------------------------------------------------------------------

interface UploadRow {
    file: File
    name: string
    status: 'pending' | 'uploading' | 'done' | 'error' | 'cancelled'
    savedPath?: string
    error?: string
}

export function UploadFilesDialog({ org, space, files, entries, defaultFolder, onClose, onDone }: {
    org: OrgWithSpaces
    space: spaces.Space
    files: File[]
    entries: spaces.SpacesAssetEntry[]
    /** Prefill, e.g. the folder of the currently open file. */
    defaultFolder?: string
    onClose: () => void
    onDone: () => void
}) {
    const [folder, setFolder] = useState(defaultFolder ?? '')
    const [choosingFolder, setChoosingFolder] = useState(false)
    const [rows, setRows] = useState<UploadRow[]>(files.map((file) => ({ file, name: file.name, status: 'pending' })))
    const [running, setRunning] = useState(false)
    const fileSave = useSpaceFileSave(org.id, space.id)
    const uploadedHashes = useRef(new Map<File, string>())

    const cleanFolder = folder.trim().replace(/^\/+|\/+$/g, '')
    const destFor = (name: string) => (cleanFolder ? `${cleanFolder}/${name}` : name)

    const upload = async () => {
        setRunning(true)
        let failed = 0
        for (const [i, row] of rows.entries()) {
            if (row.status === 'done' || row.status === 'cancelled') continue
            setRows((prev) => prev.map((r, j) => (j === i ? { ...r, status: 'uploading', error: undefined } : r)))
            try {
                const saved = await fileSave.save({
                    path: destFor(row.name),
                    reason: `upload ${row.name}`,
                    getBlob: async () => {
                        const cached = uploadedHashes.current.get(row.file)
                        if (cached) return cached
                        const uploaded = await invokeSpace('spaces:uploadBlob', {
                            orgId: org.id, spaceId: space.id,
                            ...(await uploadInputFor(row.file)), name: row.name,
                            ...(row.file.type ? { mime: row.file.type } : {}),
                        })
                        uploadedHashes.current.set(row.file, uploaded.blob.hash)
                        return uploaded.blob.hash
                    },
                })
                setRows((prev) => prev.map((r, j) => (j === i ? { ...r, status: saved ? 'done' : 'cancelled', savedPath: saved?.path, error: undefined } : r)))
                if (saved) onDone()
            } catch (err) {
                failed += 1
                const message = err instanceof Error ? err.message : 'upload failed'
                setRows((prev) => prev.map((r, j) => (j === i ? { ...r, status: 'error', error: message } : r)))
            }
        }
        setRunning(false)
        if (failed === 0) {
            onClose()
        }
    }

    return (
        <Dialog open onOpenChange={(open) => !open && !running && onClose()}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle className="text-base">Upload to {space.name}</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                    <div className="flex items-center justify-between gap-2 text-sm text-muted-foreground">
                        <span>Upload to: {cleanFolder || 'Space files'}</span>
                        <TextButton type="button" variant="inherit" disabled={running || rows.some((row) => row.status === 'done')} onClick={() => setChoosingFolder((value) => !value)} className="shrink-0">Change folder</TextButton>
                    </div>
                    {choosingFolder && (
                        <label className="block text-sm text-muted-foreground">
                            Folder (optional)
                            <Input size="sm" value={folder} placeholder="Leave blank for Space files" className="mt-1" disabled={running || rows.some((row) => row.status === 'done')} onChange={(e) => setFolder(e.target.value)} list="space-upload-folders" />
                            <datalist id="space-upload-folders">
                                {[...new Set(entries.flatMap((entry) => {
                                    const parts = entry.path.split('/')
                                    return parts.slice(0, -1).map((_, index) => parts.slice(0, index + 1).join('/'))
                                }))].sort().map((path) => <option key={path} value={path} />)}
                            </datalist>
                            <span className="mt-1 block">Choose an existing folder or type a new folder name.</span>
                        </label>
                    )}
                    <div className="max-h-56 space-y-1 overflow-y-auto">
                        {rows.map((row, i) => (
                            <Card key={i} size="none" className="flex items-center gap-2 px-2 py-1.5 text-sm">
                                {row.status === 'uploading' ? (
                                    <Spinner size="sm" className="shrink-0 text-muted-foreground" />
                                ) : row.status === 'done' ? (
                                    <Check className="size-3.5 shrink-0 text-success" />
                                ) : row.status === 'error' ? (
                                    <X className="size-3.5 shrink-0 text-destructive" />
                                ) : (
                                    <FileText className="size-3.5 shrink-0 text-muted-foreground" />
                                )}
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate font-mono">{row.savedPath ?? destFor(row.name)}{row.status === 'cancelled' ? ' — cancelled' : ''}</span>
                                    {row.error && <span role="alert" className="block break-words text-destructive">{row.error}</span>}
                                </span>
                                <span className="shrink-0 text-muted-foreground">{formatBytes(row.file.size)}</span>
                            </Card>
                        ))}
                    </div>
                    {fileSave.conflict && <FileConflictNotice conflict={fileSave.conflict} onChoose={fileSave.choose} />}
                    {!fileSave.conflict && <div className="flex justify-end gap-2">
                        <Button variant="outline" size="sm" disabled={running} onClick={onClose}>Cancel</Button>
                        <Button size="sm" disabled={running || rows.length === 0} onClick={() => void upload()}>
                            {running ? <Spinner size="xs" className="mr-1" /> : <Upload className="size-3 mr-1" />}
                            Upload {rows.length === 1 ? '' : `${rows.length} files`}
                        </Button>
                    </div>}
                </div>
            </DialogContent>
        </Dialog>
    )
}


