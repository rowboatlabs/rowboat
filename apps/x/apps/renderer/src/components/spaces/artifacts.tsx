import { useState } from 'react'
import { Bot, ChevronDown, ChevronRight, FileText, PanelRightClose } from 'lucide-react'
import type { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { Button, IconButton, Pressable, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { stripThreadRef, type ArtifactGroup } from '@/lib/spaces-conventions'
import { MemberText } from '@/components/spaces/member-text'
import { attributionLabel, formatFeedTime } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { PaneHeader, Spinner } from '@/components/kit/page'

// Files changed here — output only: the change-sets made from a topic, grouped
// by file with their version span. The rail holds the list + a diff preview;
// a one-line summary under the topic's opener is the stamp and the way in.

function FileTile() {
    return (
        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <FileText className="size-3.5" />
        </span>
    )
}

function versionLabel(g: ArtifactGroup): string {
    return g.fromVersion === 0 ? `new · v${g.toVersion}` : `v${g.fromVersion} → v${g.toVersion}`
}

export function FoldIntoFileButton({ entries, onPick, busy }: {
    entries: spaces.SpacesAssetEntry[]
    onPick: (file: { assetId: string; path: string }) => void
    busy?: boolean
}) {
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    tooltip="Ask your Rowboat to fold this topic’s decision into a file"
                >
                    {busy ? <Spinner size="xs" /> : <Bot />} Fold into file… <ChevronDown className="size-3 text-muted-foreground" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                <DropdownMenuLabel className="text-sm text-muted-foreground">Fold this topic into</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {entries.length === 0 && <DropdownMenuItem disabled>No files in this space yet</DropdownMenuItem>}
                {entries.map((e) => (
                    <DropdownMenuItem key={e.id} onClick={() => onPick({ assetId: e.id, path: e.path })}>
                        <FileText className="size-3.5 mr-2 text-muted-foreground" /> <code className="text-sm">{e.path}</code>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** "Files changed here": the files this topic changed, newest first. A row opens the file; diff opens the dialog. */
export function ArtifactsRail({ org, space, groups, memberNames, working, entries, onFold, folding, onOpenFile, onCollapse }: {
    org: OrgWithSpaces
    space: spaces.Space
    groups: ArtifactGroup[]
    memberNames: Map<string, string>
    working: boolean
    entries: spaces.SpacesAssetEntry[]
    onFold: (file: { assetId: string; path: string }) => void
    folding: boolean
    /** Opens a changed file by its asset id. */
    onOpenFile: (assetId: string) => void
    onCollapse: () => void
}) {
    const [diffView, setDiffView] = useState<{ title: string; unified: string } | null>(null)
    const [diffBusy, setDiffBusy] = useState<string | null>(null)

    const openDiff = async (g: ArtifactGroup) => {
        setDiffBusy(g.assetId)
        try {
            const res = await window.ipc.invoke('spaces:diff', { orgId: org.id, spaceId: space.id, assetId: g.assetId, from: g.fromVersion, to: g.toVersion })
            setDiffView({ title: `${g.assetPath} · ${versionLabel(g)}`, unified: res.unified })
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not load the diff')
        } finally {
            setDiffBusy(null)
        }
    }

    return (
        <aside className="w-80 shrink-0 flex flex-col min-h-0 border-l border-border">
            <PaneHeader size="split" className="gap-2 pl-3.5 pr-1.5">
                <span className="whitespace-nowrap text-sm text-muted-foreground">Files changed here</span>
                <span className="text-sm text-muted-foreground">{groups.length === 0 ? 'none yet' : groups.length}</span>
                <span className="flex-1" />
                <FoldIntoFileButton entries={entries} onPick={onFold} busy={folding} />
                <IconButton type="button" size="sm" label="Hide" tooltip="Hide" onClick={onCollapse}>
                    <PanelRightClose />
                </IconButton>
            </PaneHeader>
            <div className="flex flex-1 min-h-0 flex-col gap-1.5 overflow-y-auto px-2.5 pt-2.5 pb-2">
                {/* Exception (kit/card): the empty state, a dashed placeholder where files will appear. */}
                {groups.length === 0 && !working && (
                    <div className="rounded-lg border border-dashed border-border px-3 py-3 text-sm text-muted-foreground">
                        Nothing changed from this topic yet. Ask @rowboat-local to fold a decision into a file, or pick one above.
                    </div>
                )}
                {groups.map((g) => (
                    <Card key={g.assetId} size="none" interactive className="group/row flex items-center gap-2 px-2.5 py-2">
                        <RowButton type="button" onClick={() => onOpenFile(g.assetId)} className="flex min-w-0 flex-1 items-center gap-2" title="Open the file">
                            <FileTile />
                            <div className="min-w-0 flex-1">
                                <div className="text-sm"><code className="text-sm">{g.assetPath}</code> <span className="text-muted-foreground">{versionLabel(g)}</span></div>
                                <div className="truncate text-xs text-muted-foreground">
                                    {attributionLabel(g.latest.attribution, memberNames)} · {formatFeedTime(g.latest.committedAt)}
                                    {g.latest.reason && stripThreadRef(g.latest.reason) ? <> · “<MemberText text={stripThreadRef(g.latest.reason)} />”</> : ''}
                                </div>
                            </div>
                        </RowButton>
                        {g.fromVersion > 0 && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                tooltip="What this topic changed"
                                onClick={() => void openDiff(g)}
                                className="shrink-0"
                            >
                                {diffBusy === g.assetId ? <Spinner size="xs" /> : 'diff'}
                            </Button>
                        )}
                    </Card>
                ))}
                {working && (
                    <div className="flex items-center gap-2 px-1 py-1 text-sm text-muted-foreground"><Spinner size="xs" /> A Rowboat is working in this topic…</div>
                )}
            </div>
            <Dialog open={diffView !== null} onOpenChange={(open) => !open && setDiffView(null)}>
                <DialogContent size="3xl">
                    <DialogHeader><DialogTitle className="font-mono text-base">{diffView?.title}</DialogTitle></DialogHeader>
                    <div className="max-h-[60vh] overflow-auto rounded-xs border border-border">
                        <UnifiedDiff unified={diffView?.unified ?? ''} />
                    </div>
                </DialogContent>
            </Dialog>
        </aside>
    )
}

/** One-line stamp under a topic's opener: what it produced, and the way into the rail. */
export function ArtifactsSummary({ groups, working, railOpen, onToggleRail, entries, onFold, folding }: {
    groups: ArtifactGroup[]
    working: boolean
    railOpen: boolean
    onToggleRail: () => void
    entries: spaces.SpacesAssetEntry[]
    onFold: (file: { assetId: string; path: string }) => void
    folding: boolean
}) {
    return (
        <div className="mt-1.5 flex min-w-0 items-center gap-2 px-1">
            {/* A line of metadata, not an action (2026-12-16, "files changed here" in rowboat):
                drawn as a Button it never shrank, so a long file list widened the thread and it
                scrolled sideways. Pressable keeps it a real button, styled like the reply count. */}
            <Pressable
                onClick={onToggleRail}
                aria-pressed={railOpen}
                title={railOpen ? 'Hide the files changed here' : 'Show the files changed here'}
                className="flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs text-ink-secondary transition-colors hover:text-foreground"
            >
                <FileText className="size-3 shrink-0" />
                {groups.length === 0 ? (
                    <span>No files changed here yet</span>
                ) : (
                    <span className="min-w-0 truncate">
                        <span className="font-semibold">{groups.length} {groups.length === 1 ? 'file' : 'files'} changed here</span>
                        <span> · {groups.map((g) => g.assetPath).join(', ')}</span>
                    </span>
                )}
                {working && <Spinner size="xs" className="shrink-0" />}
                <ChevronRight className={cn('size-3 shrink-0', railOpen && 'rotate-180')} />
            </Pressable>
            {groups.length === 0 && <FoldIntoFileButton entries={entries} onPick={onFold} busy={folding} />}
        </div>
    )
}

export function UnifiedDiff({ unified }: { unified: string }) {
    const lines = unified.split('\n')
    return (
        <pre className="m-0 whitespace-pre-wrap break-words p-0 font-mono text-sm leading-relaxed">
            {lines.map((line, i) => {
                const kind = line.startsWith('+++') || line.startsWith('---') || line.startsWith('===') ? 'meta'
                    : line.startsWith('@@') ? 'hunk'
                    : line.startsWith('+') ? 'add'
                    : line.startsWith('-') ? 'del'
                    : 'ctx'
                return (
                    <div
                        key={i}
                        className={cn(
                            'px-2.5',
                            kind === 'meta' && 'text-muted-foreground',
                            kind === 'hunk' && 'bg-muted/60 text-muted-foreground',
                            kind === 'add' && 'bg-success/10 text-success',
                            kind === 'del' && 'bg-destructive/10 text-destructive',
                            kind === 'ctx' && 'text-ink-secondary',
                        )}
                    >
                        {line || ' '}
                    </div>
                )
            })}
        </pre>
    )
}
