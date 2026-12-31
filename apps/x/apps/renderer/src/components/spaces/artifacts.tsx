import { useEffect } from 'react'
import { ArrowLeft, Bot, ChevronDown, ChevronRight, FileText } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton, Pressable, RowButton } from '@/components/kit/button'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import type { ArtifactGroup } from '@/lib/spaces-conventions'
import { attributionLabel, formatFeedTime } from '@/lib/spaces-presentation'
import { PaneHeader, Spinner } from '@/components/kit/page'
import { useI18n } from '@/i18n'

// Files changed here: the space files a thread's change-sets touched, grouped by
// file. A one-line stamp under the thread's opener opens the pane, which takes the
// thread's column (2026-12-16, "files changed here" in rowboat): the rail that once
// sat beside the thread was unmounted in August, and the stamp toggled nothing.
function FileTile() {
    return (
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-md bg-muted text-muted-foreground">
            <FileText className="size-3.5" />
        </span>
    )
}

export function FoldIntoFileButton({ entries, onPick, busy }: {
    entries: spaces.SpacesAssetEntry[]
    onPick: (file: { assetId: string; path: string }) => void
    busy?: boolean
}) {
    const { t } = useI18n()
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy}
                    tooltip={t('artifacts.foldTooltip')}
                >
                    {busy ? <Spinner size="xs" /> : <Bot />} {t('artifacts.foldBtn')} <ChevronDown className="size-3 text-muted-foreground" />
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="max-h-72 overflow-y-auto">
                <DropdownMenuLabel className="text-sm text-muted-foreground">{t('artifacts.foldLabel')}</DropdownMenuLabel>
                <DropdownMenuSeparator />
                {entries.length === 0 && <DropdownMenuItem disabled>{t('thread.noFilesInSpace')}</DropdownMenuItem>}
                {entries.map((e) => (
                    <DropdownMenuItem key={e.id} onClick={() => onPick({ assetId: e.id, path: e.path })}>
                        <FileText className="size-3.5 mr-2 text-muted-foreground" /> <code className="text-sm">{e.path}</code>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

/** The files a thread changed, one per row, newest first. A row opens the file the way the Files tab does. */
export function ThreadFilesPane({ groups, entries, memberNames, working, onOpenFile, onBack }: {
    groups: ArtifactGroup[]
    entries: spaces.SpacesAssetEntry[]
    memberNames: Map<string, string>
    working: boolean
    /** Opens a changed file by its asset id. */
    onOpenFile: (assetId: string) => void
    onBack: () => void
}) {
    // Esc goes back to the thread, as the thread's own Esc goes back to Messages.
    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return
            const t = e.target as HTMLElement | null
            if (t?.closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
            onBack()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [onBack])
    const { t } = useI18n()
    const newestFirst = [...groups].sort((x, y) => y.latest.committedAt.localeCompare(x.latest.committedAt))
    return (
        <div className="flex h-full min-h-0 flex-col bg-background">
            <PaneHeader size="split" className="gap-1.5">
                <IconButton size="sm" className="shrink-0" onClick={onBack} label={t('artifacts.backToThread')} tooltip={t('artifacts.backToThreadEsc')}>
                    <ArrowLeft />
                </IconButton>
                <span className="min-w-0 truncate pl-1 text-base font-semibold text-foreground">{t('artifacts.filesChangedHere')}</span>
                <span className="shrink-0 text-sm text-muted-foreground">{groups.length}</span>
            </PaneHeader>
            <div className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto px-2 py-2">
                {newestFirst.map((g) => {
                    const deleted = entries.find((e) => e.id === g.assetId)?.state === 'deleted'
                    return (
                        <RowButton
                            key={g.assetId}
                            disabled={deleted}
                            onClick={() => onOpenFile(g.assetId)}
                            title={deleted ? t('artifacts.inTrashTitle', { path: g.assetPath }) : t('files.openItemAria', { title: g.assetPath })}
                            className="flex items-center gap-2.5 px-2 py-1.5"
                        >
                            <FileTile />
                            <span className="min-w-0 flex-1">
                                <span className="block truncate text-sm text-foreground">{g.assetPath}</span>
                                <span className="block truncate text-xs text-muted-foreground">
                                    {deleted ? t('artifacts.inTrashPrefix') : ''}{attributionLabel(g.latest.attribution, memberNames)} · {formatFeedTime(g.latest.committedAt)}
                                </span>
                            </span>
                        </RowButton>
                    )
                })}
                {working && (
                    <div className="flex items-center gap-2 px-2 py-1.5 text-sm text-muted-foreground"><Spinner size="xs" /> {t('artifacts.agentWorking')}</div>
                )}
            </div>
        </div>
    )
}

/** One-line stamp under a topic's opener: what it produced, and the way into the rail. */
export function ArtifactsSummary({ groups, working, onOpenFiles, entries, onFold, folding }: {
    groups: ArtifactGroup[]
    working: boolean
    /** Opens the files pane in the thread's column. */
    onOpenFiles: () => void
    entries: spaces.SpacesAssetEntry[]
    onFold: (file: { assetId: string; path: string }) => void
    folding: boolean
}) {
    const { t } = useI18n()
    return (
        <div className="mt-1.5 flex min-w-0 items-center gap-2 px-1">
            {/* Exception (kit/button): a line of metadata styled like the reply count, not an action
                (2026-12-16, "files changed here" in rowboat). As a Button it never shrank, so a long
                file list widened the thread and it scrolled sideways. It opens the files pane. */}
            <Pressable
                onClick={onOpenFiles}
                title={t('artifacts.showFilesChanged')}
                className="flex min-w-0 items-center gap-1.5 rounded-sm px-1 py-0.5 text-left text-xs text-ink-secondary transition-colors hover:text-foreground"
            >
                <FileText className="size-3 shrink-0" />
                {groups.length === 0 ? (
                    <span>{t('artifacts.noFilesChanged')}</span>
                ) : (
                    <span className="min-w-0 truncate">
                        <span className="font-semibold">{groups.length === 1 ? t('artifacts.oneFileChanged') : t('artifacts.manyFilesChanged', { count: groups.length })}</span>
                        <span> · {groups.map((g) => g.assetPath).join(', ')}</span>
                    </span>
                )}
                {working && <Spinner size="xs" className="shrink-0" />}
                <ChevronRight className="size-3 shrink-0" />
            </Pressable>
            {groups.length === 0 && <FoldIntoFileButton entries={entries} onPick={onFold} busy={folding} />}
        </div>
    )
}
