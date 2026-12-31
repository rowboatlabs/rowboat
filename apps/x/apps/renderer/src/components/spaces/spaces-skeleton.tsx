import { Skeleton } from '@/components/kit/skeleton'
import { PaneHeader } from '@/components/kit/page'
import { t } from '@/i18n'

// What the web app paints while it loads (2026-11-09): the shape of the
// screen that is coming — the sidebar's sections and a stream of messages —
// pulsing, instead of a line that says "Loading…". Nothing here is data.
// It wears the screen's own surfaces (2026-12-07, "skeleton colors" in rowboat):
// the rail on the warm canvas, the stream on the inset sheet (spaces.css), so
// the first paint and the loaded screen are one picture. Bars on the canvas
// are bg-selected; bg-accent, the primitive's fill, vanishes on the ground.
// On the web (2026-12-10, "search" in rowboat) it has the top bar too: the
// sidebar toggle, search in the middle, Huddle at the right; and the space's
// tabs sit at the centre of its header, as the loaded screen has them.

const ROW_WIDTHS = ['w-24', 'w-32', 'w-20', 'w-28', 'w-16']

/** A bar on the canvas. */
function RailBar({ className }: { className: string }) {
    return <Skeleton className={`bg-selected ${className}`} />
}

function SidebarSkeleton() {
    const row = (key: number, width: string) => (
        <div key={key} className="flex items-center gap-2.5 px-2 py-2">
            <RailBar className="size-4 rounded-sm" />
            <RailBar className={`h-3 ${width}`} />
        </div>
    )
    const section = (rows: number, offset: number) => (
        <div className="mt-5 flex flex-col gap-0.5">
            <RailBar className="mb-1.5 ml-2 h-2.5 w-14" />
            {Array.from({ length: rows }, (_, i) => row(i, ROW_WIDTHS[(i + offset) % ROW_WIDTHS.length]))}
        </div>
    )
    // The rail's own measures (secondary-rail.tsx: 280 wide, floating, inset 8).
    return (
        <div aria-hidden="true" className="my-2 ml-2 hidden w-[272px] shrink-0 flex-col px-2 sm:flex">
            <div className="flex items-center gap-2 px-1 pb-3 pt-2"><RailBar className="size-7 rounded-md" /><RailBar className="h-4 w-28" /></div>
            {/* Activity and Threads, then Spaces, Agents and People, as the rail lists them. */}
            <div className="flex flex-col gap-0.5">
                {row(0, 'w-16')}{row(1, 'w-16')}
            </div>
            {section(5, 0)}
            {section(2, 2)}
            {section(3, 1)}
            <div className="flex-1" />
            {row(9, 'w-24')}
            <div className="flex items-center gap-2.5 border-t border-border px-2 pb-2 pt-2.5">
                <RailBar className="size-8 rounded-md" />
                <div className="flex flex-col gap-1.5"><RailBar className="h-3 w-24" /><RailBar className="h-2.5 w-16" /></div>
            </div>
        </div>
    )
}

/** A stream of messages, before they arrive. */
export function StreamSkeleton({ rows = 6 }: { rows?: number }) {
    return (
        <div aria-busy="true" aria-label={t('skeleton.loadingMessages')} className="flex flex-col gap-6 px-3 py-4">
            {Array.from({ length: rows }, (_, i) => (
                <div key={i} className="flex gap-3">
                    <Skeleton className="size-9 shrink-0 rounded-sm" />
                    <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
                        <div className="flex items-center gap-2"><Skeleton className="h-3.5 w-28" /><Skeleton className="h-3 w-10" /></div>
                        <Skeleton className={`h-3.5 ${['w-3/4', 'w-1/2', 'w-5/6', 'w-2/3', 'w-1/3', 'w-4/5'][i % 6]}`} />
                        {i % 3 === 0 && <Skeleton className="h-3.5 w-1/4" />}
                    </div>
                </div>
            ))}
        </div>
    )
}

/**
 * The Activity list before it arrives (2026-12-11, "skeleton in activity" in
 * rowboat): a day label, then rows with activity-conversation-row.tsx's
 * measures — the unread gutter, a 32px avatar, the title with the time at the
 * right, and a line or two under it.
 */
export function ActivitySkeleton({ groups = [4, 3] }: { groups?: number[] }) {
    const excerpts = ['w-3/4', 'w-1/2', 'w-5/6', 'w-2/3', 'w-2/5']
    const heads = ['w-48', 'w-40', 'w-56', 'w-36']
    let n = 0
    return (
        <div role="status" aria-busy="true" aria-label={t('skeleton.loadingActivity')}>
            {groups.map((rows, g) => (
                <section key={g} className="mb-4 pt-2" aria-hidden="true">
                    <Skeleton className="mx-3 mb-2.5 mt-1 h-2.5 w-16" />
                    <ul className="flex flex-col">
                        {Array.from({ length: rows }, () => {
                            const i = n++
                            return (
                                <li key={i} className="flex items-start gap-3 rounded-md px-3 py-3">
                                    <span className="h-8 w-1.5 shrink-0" />
                                    <Skeleton className="size-8 shrink-0 rounded-sm" />
                                    <div className="flex min-w-0 flex-1 flex-col gap-2 pt-1">
                                        <div className="flex items-center gap-3">
                                            <Skeleton className={`h-3.5 ${heads[i % heads.length]}`} />
                                            <Skeleton className="ml-auto h-3 w-12" />
                                        </div>
                                        <Skeleton className={`h-3.5 ${excerpts[i % excerpts.length]}`} />
                                        {i % 3 === 0 && <Skeleton className="h-3.5 w-1/3" />}
                                    </div>
                                </li>
                            )
                        })}
                    </ul>
                </section>
            ))}
        </div>
    )
}

/** The recent-activity rail's rows before they arrive: activity-row.tsx's measures. */
export function CompactActivitySkeleton({ rows = 6 }: { rows?: number }) {
    const names = ['w-20', 'w-24', 'w-16', 'w-28']
    const excerpts = ['w-4/5', 'w-3/5', 'w-11/12', 'w-2/3']
    return (
        <ul role="status" aria-busy="true" aria-label={t('skeleton.loadingActivity')} className="flex flex-col gap-0.5">
            {Array.from({ length: rows }, (_, i) => (
                <li key={i} aria-hidden="true" className="flex items-start gap-1.5 px-1.5 py-1.5">
                    <span className="w-1.5 shrink-0" />
                    <Skeleton className="mt-0.5 size-5 shrink-0 rounded-sm" />
                    <div className="flex min-w-0 flex-1 flex-col gap-1.5 pt-0.5">
                        <div className="flex items-center gap-2">
                            <Skeleton className={`h-3 ${names[i % names.length]}`} />
                            <Skeleton className="ml-auto h-2.5 w-8" />
                        </div>
                        <Skeleton className="h-2.5 w-16" />
                        <Skeleton className={`h-3 ${excerpts[i % excerpts.length]}`} />
                    </div>
                </li>
            ))}
        </ul>
    )
}

/** The whole Spaces screen, before the server has answered: sidebar, a space's header, its stream. */
export function SpacesSkeleton({ topBar = false }: { topBar?: boolean }) {
    const sheet = (
        <div className="spaces-sheet flex min-w-0 min-h-0 flex-1 flex-col">
            {topBar ? (
                // The web's header: the space's name, its tabs at the centre, the faces and the board.
                <PaneHeader className="relative gap-4">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="absolute left-1/2 h-8 w-[26rem] -translate-x-1/2 rounded-lg" />
                    <div className="flex-1" />
                    <Skeleton className="h-7 w-20 rounded-md" />
                    <Skeleton className="size-7 rounded-md" />
                </PaneHeader>
            ) : (
                <PaneHeader className="gap-4">
                    <Skeleton className="h-4 w-24" />
                    <Skeleton className="h-8 w-80 rounded-lg" />
                    <div className="flex-1" />
                    <Skeleton className="h-8 w-56 rounded-lg" />
                    <Skeleton className="h-8 w-24 rounded-lg" />
                </PaneHeader>
            )}
            <div className="min-h-0 flex-1 overflow-hidden"><StreamSkeleton rows={7} /></div>
            <div className="px-3 pb-3"><Skeleton className="h-28 w-full rounded-xl bg-fill-soft" /></div>
        </div>
    )
    if (!topBar) {
        return (
            <div role="status" aria-live="polite" aria-label={t('skeleton.loadingSpaces')} className="spaces-surface spaces-canvas flex min-h-0 flex-1">
                <SidebarSkeleton />
                {sheet}
            </div>
        )
    }
    return (
        <div role="status" aria-live="polite" aria-label={t('skeleton.loadingSpaces')} className="spaces-surface spaces-canvas flex min-h-0 flex-1 flex-col">
            {/* The top bar's own grid (spaces-header.css): the toggle, search, Huddle. */}
            <div aria-hidden="true" className="spaces-topbar grid shrink-0 items-center">
                <RailBar className="size-7 rounded-md" />
                <RailBar className="spaces-topbar-search h-[30px] rounded-md" />
                <RailBar className="spaces-topbar-end h-7 w-24 rounded-md" />
            </div>
            <div className="flex min-h-0 flex-1">
                <SidebarSkeleton />
                {sheet}
            </div>
        </div>
    )
}
