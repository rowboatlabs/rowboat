import { useEffect, useSyncExternalStore } from 'react'
import { spaces } from '@x/shared'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { invokeSpace } from '@/lib/spaces-invoke'

// The org chart in the renderer (2026-12-01, "pods, org charts and tasks";
// harbor spec §7 The org chart). One chart per org, as this member may see
// it: the page, the sidebar's space menu, a task's position and a proposal's
// card all read the same store.
//
// The chart is not on any space's log, so there is nothing to fold: Harbor
// says only that it changed (`chart_changed`, to every member) and the app
// reads it again (harbor CONTRACT.md, The org chart). That frame covers a
// batch applied, a holder leaving a pod's space, and a pod's space renamed,
// archived, deleted or made open or private. Two things it does not cover,
// so the store reads again for them too: this member joining or leaving a
// pod's space (`space_added`, `space_removed`), which changes the pods they
// may see, and a task moving, which changes what a position is working on.
// While something is showing the chart it is also read once a minute, for
// the tasks of spaces whose frames this client is not subscribed to.
//
// Who a position reports to, a pod's lead and its positions in order are
// never worked out here: they are the protocol's `reportsTo`, `leadOf` and
// `positionsIn`, the functions Harbor uses.
//
// Since 2026-12-02 (Arjun: "by default each pod is a separate autonomous
// channel, but the user can change that so pods share the same channel") a
// pod is its own record, keyed by `pod.id`, that points at a space, its
// channel (`pod.spaceId`); several pods may share one. Everything here that
// names a pod names its id; whatever needs the space (opening it, its tasks,
// its files, who is in it) reads `pod.spaceId`. Autonomous spaces live
// beside the chart: a pod carries its channel's `autonomous` and `dri`, and
// `setAutonomy` changes them, a setting of the space, never of the pod.

type Chart = spaces.Chart
type Pod = spaces.Pod
type Position = spaces.Position
type Member = spaces.Member

export interface ChartEntry {
    chart: Chart
    loaded: boolean
    /** Why the last read failed, when the store has no chart to show. */
    error?: string
}

export const EMPTY_CHART: Chart = { pods: [], positions: [] }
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

/** The chart Harbor answered with: a read, or what `applyChart` returned. */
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
            if (!Array.isArray(chart?.pods) || !Array.isArray(chart?.positions)) throw new Error('Could not load the org chart')
            noteChart(orgId, chart)
        })
        .catch((err: unknown) => {
            // An older Harbor has no chart: an empty one, and the page says why.
            if (!entries.get(orgId)?.loaded) {
                entries.set(orgId, { chart: EMPTY_CHART, loaded: true, error: err instanceof Error ? err.message : 'Could not load the org chart' })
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
        // Being put in a space, or taken out of one, changes which pods this member may see.
        if (frame.kind === 'chart_changed' || frame.kind === 'space_added' || frame.kind === 'space_removed') return refreshSoon(event.orgId)
        // A pod carries its channel's autonomy and DRI (2026-12-02): a channel made autonomous or regular, or given another DRI.
        if (frame.kind === 'event' && frame.event.type === 'space_autonomy_changed') return refreshSoon(event.orgId)
        // The work that follows a position is worked out when the chart is read: worth a read only while someone is looking at it.
        if (frame.kind === 'event' && frame.event.type === 'task' && (watchers.get(event.orgId) ?? 0) > 0) refreshSoon(event.orgId)
    })
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
}

/**
 * The org chart as this member may see it. `watch` is for a surface that
 * shows the chart's figures (the page): it reads on mount, follows tasks as
 * they move, and reads once a minute. A surface that only needs the pods and
 * positions (the sidebar, a task's position) leaves it off: it reads once,
 * and the frames that say the chart itself changed keep it true.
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
 * Apply a batch of changes, all or none. Harbor's answer carries the chart
 * afterwards, so the store has it before `chart_changed` arrives. A refusal
 * is thrown as Harbor worded it, for whoever asked to show.
 */
export async function applyChart(orgId: string, ops: spaces.ChartOp[], proposal?: { spaceId: string; id: string }): Promise<spaces.SpacesChartApplied> {
    const applied = await window.ipc.invoke('spaces:applyChart', { orgId, ops, ...(proposal ? { proposal } : {}) })
    noteChart(orgId, applied.chart)
    return applied
}

/**
 * Make a space autonomous with `dri` as its DRI, give it another, or
 * (`null`) make it regular (harbor setAutonomy, 2026-12-02). A refusal is
 * thrown as Harbor worded it. The chart reads again, since every pod in the
 * space carries its autonomy and DRI.
 */
export async function setAutonomy(orgId: string, spaceId: string, dri: string | null, charter?: string): Promise<spaces.Space> {
    const { space } = await invokeSpace('spaces:setAutonomy', { orgId, spaceId, dri, ...(charter ? { charter } : {}) })
    void refreshChart(orgId)
    return space
}

// --- what a chart says -----------------------------------------------------------------

export type HolderKind = 'person' | 'agent' | 'open'

/** Whether a position is held by a person, by an agent, or by no one. A holder the roster does not know yet reads as a person. */
export function holderKind(position: Pick<Position, 'holder'>, members: ReadonlyMap<string, Pick<Member, 'kind'>>): HolderKind {
    if (!position.holder) return 'open'
    return members.get(position.holder)?.kind === 'agent' ? 'agent' : 'person'
}

export interface ChartCounts {
    people: number
    agents: number
    open: number
    pods: number
}

/** How many different people and agents hold the positions given, and how many stand open. A member in two pods is one. */
export function countHolders(positions: readonly Pick<Position, 'holder'>[], members: ReadonlyMap<string, Pick<Member, 'kind'>>): Omit<ChartCounts, 'pods'> {
    const people = new Set<string>()
    const agents = new Set<string>()
    let open = 0
    for (const position of positions) {
        const kind = holderKind(position, members)
        if (kind === 'open') open += 1
        else (kind === 'agent' ? agents : people).add(position.holder!)
    }
    return { people: people.size, agents: agents.size, open }
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`

/** "3 people · 10 agents", with "2 open" when positions stand open. */
export function holdersLine(counts: Omit<ChartCounts, 'pods'>): string {
    return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), ...(counts.open > 0 ? [`${counts.open} open`] : [])].join(' · ')
}

/** The page's own line: "3 people · 10 agents · 8 pods". */
export function chartLine(chart: Chart, members: ReadonlyMap<string, Pick<Member, 'kind'>>): string {
    const counts = countHolders(chart.positions, members)
    return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), plural(chart.pods.length, 'pod', 'pods')].join(' · ')
}

/** One row of a pod: a position, or several in a row that share a title. */
export type PositionRow<P extends Pick<Position, 'title' | 'lead' | 'holder'> = Position> =
    | { kind: 'one'; position: P }
    | { kind: 'run'; title: string; positions: P[]; open: number }

/**
 * A pod's positions as rows, in the order given (`positionsIn`: the lead,
 * then as they were made). Neighbours with one title that are not the lead
 * fold into one row, "SDR × 5, 2 open", so a pod of twenty agents doing one
 * job is not twenty boxes.
 */
export function positionRows<P extends Pick<Position, 'title' | 'lead' | 'holder'>>(positions: readonly P[]): PositionRow<P>[] {
    const rows: PositionRow<P>[] = []
    for (const position of positions) {
        const last = rows.at(-1)
        if (!position.lead && last) {
            if (last.kind === 'run' && last.title === position.title) {
                last.positions.push(position)
                if (!position.holder) last.open += 1
                continue
            }
            if (last.kind === 'one' && !last.position.lead && last.position.title === position.title) {
                rows[rows.length - 1] = { kind: 'run', title: position.title, positions: [last.position, position], open: [last.position, position].filter((p) => !p.holder).length }
                continue
            }
        }
        rows.push({ kind: 'one', position })
    }
    return rows
}

/** "SDR × 5, 2 open". */
export function runLabel(run: { title: string; positions: readonly unknown[]; open: number }): string {
    return `${run.title} × ${run.positions.length}${run.open > 0 ? `, ${run.open} open` : ''}`
}

/** What a position's box says it is doing. The dot is a task status, or none for a position with nothing live. */
export interface PositionWork {
    status?: spaces.TaskStatus
    text: string
    /** Live tasks beyond the one named. */
    more: number
}

/**
 * What a position is working on, from what the chart read worked out: the
 * task in hand by its title; a list nobody has started as its count; and
 * "Idle" when nothing live follows it. An open position's tasks wait for
 * whoever holds it next.
 */
export function positionWork(position: Pick<Position, 'holder' | 'liveTasks' | 'current'>): PositionWork {
    const live = position.liveTasks
    if (live === 0 || !position.current) return { text: position.holder ? 'Idle' : 'No tasks waiting', more: 0 }
    if (!position.holder) return { status: 'open', text: `${plural(live, 'task', 'tasks')} waiting`, more: 0 }
    if (position.current.status === 'open' && live > 1) return { status: 'open', text: `${live} open tasks`, more: 0 }
    return { status: position.current.status, text: position.current.title, more: live - 1 }
}

/** The pods under a pod, in name order, as the canvas draws them left to right. */
export function childPods<P extends Pick<Pod, 'id' | 'name' | 'parent'>>(pods: readonly P[], podId: string): P[] {
    return pods.filter((p) => p.parent === podId).sort((a, b) => a.name.localeCompare(b.name))
}

/** The pods with nothing above them that this reader can see, in name order. */
export function topPods<P extends Pick<Pod, 'id' | 'name' | 'parent'>>(pods: readonly P[]): P[] {
    const ids = new Set(pods.map((p) => p.id))
    // A parent that is not in the list (a draft may name one that was since removed) leaves the pod at the top, never lost.
    return pods.filter((p) => !p.parent || !ids.has(p.parent)).sort((a, b) => a.name.localeCompare(b.name))
}

/** Every pod below a pod, at any depth. */
export function podsBelow<P extends Pick<Pod, 'id' | 'parent'>>(pods: readonly P[], podId: string): P[] {
    const out: P[] = []
    const walk = (id: string, depth: number): void => {
        if (depth > 100) return
        for (const pod of pods) {
            if (pod.parent !== id) continue
            out.push(pod)
            walk(pod.id, depth + 1)
        }
    }
    walk(podId, 0)
    return out
}

/** The other positions a position's holder has, anywhere on the chart this reader sees. */
export function otherPositionsOf(chart: Chart, position: Position): Position[] {
    if (!position.holder) return []
    return chart.positions.filter((p) => p.holder === position.holder && p.id !== position.id)
}

/**
 * Who may hold a position (harbor policy.ts canHoldPosition): a person or a
 * team agent still in the org. A personal agent works for its owner alone,
 * and a connection only posts its app's updates.
 */
export function canHoldPosition(member: Pick<Member, 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind' | 'agentConnection'>): boolean {
    if (member.deactivatedAt || member.removedAt) return false
    // Ro stays on old rosters after its retirement (2026-11-24) and can be given nothing.
    if (member.agentKind === 'jev') return false
    if (spaces.isConnectionMember(member)) return false
    return !(member.kind === 'agent' && member.personal === true)
}

/**
 * Who may be a DRI (harbor policy.ts canBeDri): a team agent still in the
 * org. Not a person, since the DRI runs the space with no one stepping in;
 * not a personal agent, which answers only its owner; not a connection,
 * which only posts its app's updates; not Ro, retired 2026-11-24.
 */
export function canBeDri(member: Pick<Member, 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind' | 'agentConnection'>): boolean {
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

// --- who may change it -----------------------------------------------------------------

/** Does this member lead the pod, or one above it? Harbor's `leadsOrAbove`, over the chart this reader sees. */
export function leadsPodOrAbove(chart: Chart, podId: string, memberId: string | undefined): boolean {
    if (!memberId) return false
    let at: string | undefined = podId
    for (let depth = 0; at !== undefined && depth < 100; depth++) {
        if (spaces.leadOf(chart, at)?.holder === memberId) return true
        at = chart.pods.find((p) => p.id === at)?.parent
    }
    return false
}

/**
 * Whether this member may change a pod (harbor policy.ts canManagePod): an
 * admin, or the person who leads it or a pod above it. Harbor is the judge;
 * this only decides what the app offers.
 */
export function canManagePod(chart: Chart, podId: string, self: { memberId: string | undefined; admin: boolean }): boolean {
    return self.admin || leadsPodOrAbove(chart, podId, self.memberId)
}

/** Whether this member can apply any change at all: an admin, or the lead of some pod. Everyone else proposes. */
export function canChangeChart(chart: Chart, self: { memberId: string | undefined; admin: boolean }): boolean {
    return self.admin || (self.memberId !== undefined && chart.positions.some((p) => p.lead && p.holder === self.memberId))
}
