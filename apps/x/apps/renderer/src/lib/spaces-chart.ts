import { useEffect, useSyncExternalStore } from 'react'
import { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { invokeSpace } from '@/lib/spaces-invoke'

// The chart in the renderer (2026-12-02, "autonomous channels"; harbor spec
// §5 Autonomous spaces): every autonomous space this member can read, its
// DRI, its other members and what each has in hand. One chart per org, read
// from Harbor and never edited: a space is made autonomous, given a DRI or
// joined through the ordinary acts, and the chart reads again.
//
// Harbor says only that it changed (`chart_changed`, to every member: a
// space made autonomous or regular, a DRI named or gone, an autonomous space
// renamed, archived or deleted). Two things it does not say, so the store
// reads again for them too: this member joining or leaving a space
// (`space_added`, `space_removed`), and members or tasks moving. While the
// chart is showing it is also read on a task or a membership change and once
// a minute.

type Chart = spaces.Chart
type ChartMember = spaces.ChartMember
type Member = spaces.Member

export interface ChartEntry {
    chart: Chart
    loaded: boolean
    /** Why the last read failed, when the store has no chart to show. */
    error?: string
}

export const EMPTY_CHART: Chart = { spaces: [] }
const EMPTY: ChartEntry = { chart: EMPTY_CHART, loaded: false }
const REFRESH_MS = 60_000
const DEBOUNCE_MS = 400

const entries = new Map<string, ChartEntry>()
const listeners = new Set<() => void>()
const inFlight = new Map<string, Promise<void>>()
/** Orgs whose chart moved while a read was in the air: that read may be older than the change. */
const stale = new Set<string>()
const pending = new Map<string, ReturnType<typeof setTimeout>>()
/** How many surfaces are showing each org's chart now, figures and all: the page, not the sidebar. */
const watchers = new Map<string, number>()

function emit(): void {
    for (const l of listeners) l()
}

/** The chart Harbor answered with. */
export function noteChart(orgId: string, chart: Chart): void {
    entries.set(orgId, { chart, loaded: true })
    emit()
}

export function refreshChart(orgId: string): Promise<void> {
    const running = inFlight.get(orgId)
    if (running) {
        stale.add(orgId)
        return running
    }
    const run = window.ipc.invoke('spaces:getChart', { orgId })
        .then((chart) => {
            // The store is drawn from on the next render: an answer that is not a chart must fail here, as a read that failed, not there.
            if (!Array.isArray(chart?.spaces)) throw new Error('Could not load the chart')
            noteChart(orgId, chart)
        })
        .catch((err: unknown) => {
            // An older Harbor has no chart: an empty one, and the page says why.
            if (!entries.get(orgId)?.loaded) {
                entries.set(orgId, { chart: EMPTY_CHART, loaded: true, error: err instanceof Error ? err.message : 'Could not load the chart' })
                emit()
            }
        })
        .finally(() => {
            inFlight.delete(orgId)
            if (stale.delete(orgId)) void refreshChart(orgId)
        })
    inFlight.set(orgId, run)
    return run
}

/** Read again shortly: several frames about one change are one read. Only for an org something has asked about. */
function refreshSoon(orgId: string): void {
    if (!entries.has(orgId) || pending.has(orgId)) return
    pending.set(orgId, setTimeout(() => {
        pending.delete(orgId)
        void refreshChart(orgId)
    }, DEBOUNCE_MS))
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if (!('frame' in event)) return
        const frame = event.frame
        // Being put in a space, or taken out of one, changes which autonomous spaces this member may see.
        if (frame.kind === 'chart_changed' || frame.kind === 'space_added' || frame.kind === 'space_removed') return refreshSoon(event.orgId)
        if (frame.kind === 'event' && frame.event.type === 'space_autonomy_changed') return refreshSoon(event.orgId)
        // Who is in a space and what they have in hand are worked out when the chart is read: worth a read only while someone is looking at it.
        if (frame.kind === 'event' && (frame.event.type === 'task' || frame.event.type === 'membership') && (watchers.get(event.orgId) ?? 0) > 0) refreshSoon(event.orgId)
    })
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/**
 * The chart as this member may see it. `watch` is for a surface that shows
 * it (the page): it reads on mount, follows tasks and members as they move,
 * and reads once a minute. Without it the chart is read once, and the frames
 * that say it changed keep it true.
 */
export function useChart(orgId: string | null | undefined, watch = true): ChartEntry {
    const entry = useSyncExternalStore(subscribe, () => (orgId ? entries.get(orgId) ?? EMPTY : EMPTY))
    useEffect(() => {
        if (!orgId) return
        wire()
        const known = entries.has(orgId)
        if (!known) entries.set(orgId, EMPTY)
        if (!known || watch) void refreshChart(orgId)
        if (!watch) return
        watchers.set(orgId, (watchers.get(orgId) ?? 0) + 1)
        const timer = setInterval(() => {
            if (document.visibilityState === 'visible') void refreshChart(orgId)
        }, REFRESH_MS)
        return () => {
            clearInterval(timer)
            watchers.set(orgId, Math.max(0, (watchers.get(orgId) ?? 1) - 1))
        }
    }, [orgId, watch])
    return entry
}

/** The chart the store holds now, for code outside a component. */
export function getChart(orgId: string): Chart {
    return entries.get(orgId)?.chart ?? EMPTY_CHART
}

/** Forget everything: tests, and nothing else. */
export function resetChartStore(): void {
    entries.clear()
    inFlight.clear()
    stale.clear()
    for (const timer of pending.values()) clearTimeout(timer)
    pending.clear()
    watchers.clear()
}

// --- writing ---------------------------------------------------------------------------

/**
 * Make a space autonomous with `dri` as its DRI, give it another, or
 * (`null`) make it regular (harbor setAutonomy). A refusal is thrown as
 * Harbor worded it. The chart reads again on the frame that follows.
 */
export async function setAutonomy(orgId: string, spaceId: string, dri: string | null, charter?: string): Promise<spaces.Space> {
    const { space } = await invokeSpace('spaces:setAutonomy', { orgId, spaceId, dri, ...(charter ? { charter } : {}) })
    void refreshChart(orgId)
    return space
}

// --- what a chart says -----------------------------------------------------------------

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** How many different people and agents are in the chart's spaces, DRIs included. A member in two spaces is one. */
export function chartCounts(chart: Chart, members: ReadonlyMap<string, Pick<Member, 'kind'>>): { people: number; agents: number } {
    const people = new Set<string>()
    const agents = new Set<string>()
    for (const space of chart.spaces) {
        for (const m of [...(space.dri ? [space.dri] : []), ...space.members]) (members.get(m.memberId)?.kind === 'agent' ? agents : people).add(m.memberId)
    }
    return { people: people.size, agents: agents.size }
}

/** The page's own line: "4 autonomous spaces · 3 people · 9 agents". */
export function chartLine(chart: Chart, members: ReadonlyMap<string, Pick<Member, 'kind'>>): string {
    const counts = chartCounts(chart, members)
    return [plural(chart.spaces.length, 'autonomous space', 'autonomous spaces'), plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents')].join(' · ')
}

/** What a member's box says they are doing. The dot is a task status, or none when nothing is live. */
export interface MemberWork {
    status?: spaces.TaskStatus
    text: string
    /** Live tasks beyond the one named. */
    more: number
}

/** What a member has in hand in a space: the task by its title, a list nobody has started as its count, or "Idle". */
export function memberWork(member: Pick<ChartMember, 'liveTasks' | 'current'>): MemberWork {
    const live = member.liveTasks
    if (live === 0 || !member.current) return { text: 'Idle', more: 0 }
    if (member.current.status === 'open' && live > 1) return { status: 'open', text: `${live} open tasks`, more: 0 }
    return { status: member.current.status, text: member.current.title, more: live - 1 }
}

/**
 * Who may be a DRI (harbor policy.ts canBeDri): a team agent still in the
 * org. Not a person, since the DRI runs the space with no one stepping in;
 * not a personal agent, which answers only its owner; not a connection,
 * which only posts its app's updates; not Ro, retired 2026-11-24.
 */
export function canBeDri(member: Pick<Member, 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind'>): boolean {
    if (member.kind !== 'agent' || member.personal === true || member.deactivatedAt || member.removedAt) return false
    if (member.agentKind === 'jev') return false
    return !spaces.isConnectionMember(member)
}

/**
 * The agents a space can be given as DRI (2026-12-02): team agents, and of
 * the space agents only the space's own, since each works only in its space
 * (harbor spec §8 The space agent). A space being made has none yet.
 */
export function driChoices<M extends Pick<Member, 'id' | 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind' | 'agentConnection'>>(roster: readonly M[], space?: { agentId?: string }): M[] {
    return roster.filter((m) => canBeDri(m) && (!spaces.isSpaceAgent(m) || m.id === space?.agentId))
}
