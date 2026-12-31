import type { spaces } from '@x/shared'
import { spaceFileKind, spaceFileTitle, type SpaceFileKind } from '@/lib/spaces-file-kind'
import { folderOf } from '@/lib/spaces-files-browse'
import type { FolderItem } from '@/components/spaces/files-browser'
import { getIntlLocale, t } from '@/i18n'

// Search and the filters over the whole space (2026-12-21, the Files redesign in rowboat, from the
// prototype Gagan picked: "All, Recent, Unread, By agents" and the kinds). Browsing is one folder at a
// time; a query or a filter lists every live file that matches, newest first, with its folder under
// its name, in groups by when it last changed.

export type FilesFilter = 'all' | 'recent' | 'unread' | 'pinned' | 'agents' | 'docs' | 'boards' | 'lists' | 'media'

/** The smart filters, then (after a rule) the kinds, as the prototype Gagan picked has them. */
export function getSmartFilters(): { value: FilesFilter; label: string }[] {
    return [
        { value: 'all', label: t('files.filterAll') },
        { value: 'recent', label: t('files.filterRecents') },
        { value: 'unread', label: t('files.filterUnread') },
        { value: 'pinned', label: t('files.pinned') },
        { value: 'agents', label: t('files.filterByAgents') },
    ]
}
export function getKindFilters(): { value: FilesFilter; label: string }[] {
    return [
        { value: 'docs', label: t('files.filterDocs') },
        { value: 'boards', label: t('files.filterBoards') },
        { value: 'lists', label: t('files.filterLists') },
        { value: 'media', label: t('files.filterMedia') },
    ]
}

export const SMART_FILTERS: { value: FilesFilter; label: string }[] = [
    { value: 'all', label: 'All' },
    { value: 'recent', label: 'Recents' },
    { value: 'unread', label: 'Unread' },
    { value: 'pinned', label: 'Pinned' },
    { value: 'agents', label: 'By agents' },
]
export const KIND_FILTERS: { value: FilesFilter; label: string }[] = [
    { value: 'docs', label: 'Docs' },
    { value: 'boards', label: 'Boards' },
    { value: 'lists', label: 'Lists' },
    { value: 'media', label: 'Media' },
]

const MEDIA = /^(image|video|audio)\//

const DAY = 24 * 60 * 60 * 1000
/** "Recent" is the last week: what a weekly check-in would ask about. */
const RECENT_MS = 7 * DAY

export function matchingFiles(entries: spaces.SpacesAssetEntry[], { text, filter }: { text: string; filter: FilesFilter }, context: {
    unread: ReadonlySet<string>
    /** Whether a member is an agent (the roster's kind): their edits count as an agent's too. */
    isAgent: (memberId: string) => boolean
    now: number
}): FolderItem[] {
    const words = text.trim().toLowerCase().split(/\s+/).filter(Boolean)
    const byAgent = (e: spaces.SpacesAssetEntry) => !!e.lastEditedBy && (e.lastEditedBy.actingMode !== 'direct' || context.isAgent(e.lastEditedBy.memberId))
    const keep = (e: spaces.SpacesAssetEntry, kind: SpaceFileKind) => {
        switch (filter) {
            case 'recent': return context.now - Date.parse(e.updatedAt) < RECENT_MS
            case 'unread': return context.unread.has(e.id)
            case 'pinned': return !!e.pinned
            case 'agents': return byAgent(e)
            case 'docs': return kind === 'page' || (!!e.blob && /pdf|word|document|text|rtf|opendocument/.test(e.blob.mime))
            case 'boards': return kind === 'board'
            case 'lists': return kind === 'todo'
            case 'media': return !!e.blob && MEDIA.test(e.blob.mime)
            default: return true
        }
    }
    return entries
        .filter((e) => !e.state)
        .map((e) => ({ e, kind: spaceFileKind(e) }))
        .filter(({ e, kind }) => keep(e, kind) && words.every((w) => e.path.toLowerCase().includes(w)))
        .map(({ e, kind }): FolderItem => ({ kind, path: e.path, title: spaceFileTitle(e.path), updatedAt: e.updatedAt, entry: e, folder: folderOf(e.path) }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
}

/** Newest-first items into Today, Yesterday, Previous 7 days and Earlier; empty groups are left out. */
export function recencySections(items: FolderItem[], now: number): { label: string; items: FolderItem[] }[] {
    const midnight = new Date(now)
    midnight.setHours(0, 0, 0, 0)
    const today = midnight.getTime()
    const groups: { label: string; from: number; items: FolderItem[] }[] = [
        { label: t('time.today'), from: today, items: [] },
        { label: t('time.yesterday'), from: today - DAY, items: [] },
        { label: t('files.prev7Days'), from: today - 7 * DAY, items: [] },
        { label: t('files.earlier'), from: -Infinity, items: [] },
    ]
    for (const item of items) groups.find((g) => Date.parse(item.updatedAt) >= g.from)!.items.push(item)
    return groups.filter((g) => g.items.length > 0).map(({ label, items }) => ({ label, items }))
}


/** "just now", "12m ago", "5h ago", "3d ago", then the date: when a file last changed, in a column. */
export function changedAgo(iso: string, now: number): string {
    const at = Date.parse(iso)
    if (Number.isNaN(at)) return ''
    const minutes = Math.max(0, Math.floor((now - at) / 60_000))
    if (minutes < 1) return t('files.justNow')
    if (minutes < 60) return t('files.minutesAgo', { count: minutes })
    if (minutes < 24 * 60) return t('files.hoursAgo', { count: Math.floor(minutes / 60) })
    if (minutes < 7 * 24 * 60) return t('files.daysAgoShort', { count: Math.floor(minutes / (24 * 60)) })
    const date = new Date(at)
    return date.toLocaleDateString(getIntlLocale(), { day: 'numeric', month: 'short', ...(date.getFullYear() !== new Date(now).getFullYear() ? { year: 'numeric' } : {}) })
}
