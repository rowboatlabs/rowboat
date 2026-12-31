import { useMemo } from 'react'
import { ArrowLeft, ArrowRight, Clock, FileText, Hash, Lock, MessagesSquare, PenTool } from 'lucide-react'
import { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useSpaceFeeds } from '@/hooks/use-spaces'
import { useOrgListings } from '@/hooks/use-space-boards'
import { railOfPlace, useRecentPlaces, type RecentPlace } from '@/lib/spaces-recents'
import type { RailSelection } from '@/lib/spaces-selection'
import { SHORTCUTS } from '@/lib/shortcuts'
import { IconButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/kit/tooltip'
import { Keys } from '@/components/keys'
import { MemberAvatar } from './atoms'
import { useI18n } from '@/i18n'

// ‹ › and the history menu, Slack's group at the left of the top bar
// (2026-12-11, "navigation history" in rowboat). The host owns the history:
// on the web it is the browser's (web/app.tsx), on the desktop App.tsx's own
// stack. The menu lists the places this install opened (lib/spaces-recents).

/** How many places the menu shows. */
const SHOWN = 12

interface Row {
    key: string
    place: RecentPlace
    label: string
    icon: React.ReactNode
}

/** The history menu: the org's recent places, newest first, the one on screen left out. */
export function SpacesHistoryMenu({ org, current, onOpen, size }: {
    org: OrgWithSpaces
    /** The place on screen, by spaceId and rail: not offered. */
    current?: { spaceId: string; rail: RailSelection }
    onOpen: (spaceId: string, rail: RailSelection) => void
    /** 'lg': the desktop's title bar, beside its own ‹ ›. */
    size?: 'md' | 'lg'
}) {
    const { t, locale } = useI18n()
    const all = useRecentPlaces()
    const feedOf = useSpaceFeeds()
    const places = useMemo(() => all.filter((p) => p.orgId === org.id), [all, org.id])
    // File names come from the spaces' listings; only the spaces a recent file is in are loaded.
    const fileSpaces = useMemo(() => [...new Set(places.filter((p) => p.kind === 'file').map((p) => p.spaceId))], [places])
    const listings = useOrgListings(useMemo(() => [{ id: org.id, spaceIds: fileSpaces }], [org.id, fileSpaces]))

    const rows = useMemo(() => {
        const spaceOf = new Map([...org.spaces, ...org.directs].map((s) => [s.id, s]))
        const currentKey = current ? keyOf(org.id, current.spaceId, current.rail) : null
        const out: Row[] = []
        for (const place of places) {
            if (out.length >= SHOWN) break
            const space = spaceOf.get(place.spaceId)
            // A space left or deleted since is not a place to go back to.
            if (!space || space.archived) continue
            const key = keyOf(place.orgId, place.spaceId, railOfPlace(place))
            if (key === currentKey) continue
            const direct = space.kind === 'direct'
            const where = direct ? (org.directLabels[space.id] ?? t('nav.directMessage')) : `#${space.name}`
            if (place.kind === 'space') {
                const other = direct ? (space.participants ?? []).find((p) => p !== org.memberId) : undefined
                out.push({
                    key, place, label: direct ? where : space.name,
                    icon: other
                        ? <MemberAvatar id={other} name={where} orgId={org.id} size="sm" className="size-4" />
                        : space.visibility !== 'open' || direct ? <Lock /> : <Hash />,
                })
            } else if (place.kind === 'thread') {
                const topic = feedOf(place.orgId, place.spaceId).topics.find((t) => t.rootMessageId === place.rootMessageId)
                out.push({ key, place, label: topic ? topic.title : t('nav.threadIn', { where }), icon: <MessagesSquare /> })
            } else {
                const entry = listings.get(org.id)?.get(place.spaceId)?.find((e) => e.id === place.assetId)
                // Trashed since: the listing no longer has it.
                if (!entry && listings.get(org.id)?.get(place.spaceId)?.length) continue
                const name = entry ? (place.board ? spaces.whiteboardDisplayName(entry.path) : entry.path.split('/').pop() ?? entry.path) : t('nav.fileIn', { where })
                out.push({ key, place, label: name, icon: place.board ? <PenTool /> : <FileText /> })
            }
        }
        return out
    }, [places, org, current, feedOf, listings, t, locale])

    return (
        <DropdownMenu>
            <Tooltip delayDuration={500}>
                <TooltipTrigger asChild>
                    <DropdownMenuTrigger asChild>
                        <IconButton type="button" size={size} label={t('nav.history')}>
                            <Clock className={size === 'lg' ? 'size-5' : undefined} />
                        </IconButton>
                    </DropdownMenuTrigger>
                </TooltipTrigger>
                <TooltipContent side="bottom">{t('nav.history')}</TooltipContent>
            </Tooltip>
            <DropdownMenuContent align="start" className="w-72 max-h-[70vh] overflow-y-auto">
                <DropdownMenuLabel>{t('nav.recent')}</DropdownMenuLabel>
                {rows.length === 0 ? (
                    <DropdownMenuItem disabled>{t('nav.nothingYet')}</DropdownMenuItem>
                ) : rows.map((row) => (
                    <DropdownMenuItem key={row.key} onSelect={() => onOpen(row.place.spaceId, railOfPlace(row.place))}>
                        {row.icon}
                        <span className="truncate">{row.label}</span>
                    </DropdownMenuItem>
                ))}
            </DropdownMenuContent>
        </DropdownMenu>
    )
}

function keyOf(orgId: string, spaceId: string, rail: RailSelection): string {
    if (rail.kind === 'thread' || (rail.kind === 'discussions' && rail.rootMessageId)) return `${orgId}/${spaceId}/t/${rail.rootMessageId}`
    if (rail.kind === 'file' || rail.kind === 'whiteboard') return `${orgId}/${spaceId}/a/${rail.assetId}`
    return `${orgId}/${spaceId}`
}

/** ← → and the history menu, for the web's top bar. */
export function SpacesNavGroup({ canBack, canForward, onBack, onForward, ...menu }: {
    canBack: boolean
    canForward: boolean
    onBack: () => void
    onForward: () => void
} & Parameters<typeof SpacesHistoryMenu>[0]) {
    const { t } = useI18n()
    return (
        <div className="spaces-nav flex items-center gap-0.5">
            <NavButton label={t('common.back')} keys={SHORTCUTS.goBack} disabled={!canBack} onClick={onBack}><ArrowLeft /></NavButton>
            <NavButton label={t('common.forward')} keys={SHORTCUTS.goForward} disabled={!canForward} onClick={onForward}><ArrowRight /></NavButton>
            <SpacesHistoryMenu {...menu} />
        </div>
    )
}

function NavButton({ label, keys, disabled, onClick, children }: {
    label: string
    keys: readonly string[]
    disabled: boolean
    onClick: () => void
    children: React.ReactNode
}) {
    return (
        <Tooltip delayDuration={500}>
            <TooltipTrigger asChild>
                {/* A disabled button gets no pointer events: the span keeps the tooltip. */}
                <span className="inline-flex">
                    <IconButton type="button" label={label} disabled={disabled} onClick={onClick}>{children}</IconButton>
                </span>
            </TooltipTrigger>
            <TooltipContent side="bottom" className="flex items-center gap-2">
                {label} <Keys keys={keys} tone="dark" />
            </TooltipContent>
        </Tooltip>
    )
}
