import { useSyncExternalStore } from 'react'
import { spaces } from '@x/shared'
import { holdsAbove, positionsBelow } from '@/lib/spaces-chart'

// A draft of chart changes (2026-12-01, "pods, org charts and tasks"; a tree
// of positions with named teams since 2026-12-02, Arjun: "a team is a named
// collection of positions … not every position is part of a named team … a
// named team is a convenience, when a few positions are governed by a
// manager … a named team could default to a separate channel"; "an agent
// can report to another agent"). The chart changes one way, a batch of
// `ChartOp`s applied all or none, so a draft IS that batch: the changes the
// chart has gathered in Plan changes, a proposal under review, a template,
// or the one gesture the chart edited in place sends. Nothing here talks to
// Harbor.
//
// Two functions carry the draft. `applyChartOps` is the lens: the chart as it
// would stand with the changes applied, which is what the canvas draws.
// `diffChartOps` is the pen: the changes that take the chart to a drafted
// one. A gesture is lens, a small edit, pen. A position or a team the draft
// makes goes by its `new:<name>`, which is also its ref in the batch, so the
// same draft is always written the same way. A team the draft names with a
// channel of its own has that channel's id as its own ref, which is how the
// batch names a new team's channel (`space: 'new:<ref>'`).
//
// A position's team and channel are worked out, never stored (harbor
// core.ts Position): the nearest named team at or above it, and that team's
// space, else the org's default space. `settle` works them out again after
// each change, so whatever is said of spaces (who joins, where a manual is,
// whether a member must be in it first) is said of the channel.
//
// Harbor is the judge of a batch (harbor core/chart.ts `plan`).
// `draftProblems` only marks what the app can already see is wrong,
// `applyBlockers` says when this member would be refused for who they are,
// and `reviewDraft` says in words what a batch will do.

type Chart = spaces.Chart
type ChartOp = spaces.ChartOp
type ManualSpec = spaces.ManualSpec
type Member = spaces.Member

/** A position as drafted. Its id is the position's, or the `new:<name>` of one the draft makes. */
export interface DraftPosition extends spaces.Position {
    origin: 'chart' | 'new'
    /** A manual the draft sets: a file to use or to write. null clears it. */
    manualSpec?: ManualSpec | null
}

/**
 * A named team as drafted. Its id is the team's, or the `new:<name>` of one
 * the draft names; its `spaceId` its channel: a space, or the `new:<name>`
 * of the team whose new channel it is (its own, for a team with one).
 */
export interface DraftTeam extends spaces.Team {
    origin: 'chart' | 'new'
}

export interface DraftChart {
    positions: DraftPosition[]
    teams: DraftTeam[]
    defaultSpace?: Chart['defaultSpace']
}

/** A change the lens could not apply, with why: it names something this reader's chart does not have. */
export interface SkippedOp {
    index: number
    op: ChartOp
    why: string
}

/** What the lens needs to know of spaces no team on the chart is in yet: a team named in one, or moved to one. */
export type SpaceFacts = ReadonlyMap<string, { name: string; visibility: spaces.Team['visibility']; archived?: boolean; autonomous?: boolean; dri?: string }>

/** A channel as a team carries it: the space's name and settings, read with it. */
type Channel = Pick<spaces.Team, 'spaceId' | 'spaceName' | 'visibility' | 'archived' | 'autonomous' | 'dri'>

const isRef = (id: string): boolean => id.startsWith('new:')
/** Whether a drafted team has a channel of its own that the batch makes. */
export const ownsChannel = (team: Pick<DraftTeam, 'id' | 'spaceId' | 'origin'>): boolean => team.origin === 'new' && team.spaceId === team.id

const channelFields = (from: Channel): Channel => ({
    spaceId: from.spaceId, spaceName: from.spaceName, visibility: from.visibility, archived: from.archived, autonomous: from.autonomous,
    ...(from.dri ? { dri: from.dri } : {}),
})

/** An existing space as a channel, from a team already in it or from what the app knows of the space. */
function existingChannel(teams: Iterable<Channel>, facts: SpaceFacts, spaceId: string): Channel | undefined {
    for (const team of teams) if (team.spaceId === spaceId) return channelFields(team)
    const fact = facts.get(spaceId)
    if (!fact) return undefined
    return { spaceId, spaceName: fact.name, visibility: fact.visibility, archived: fact.archived === true, autonomous: fact.autonomous === true, ...(fact.dri ? { dri: fact.dri } : {}) }
}

const pad = (n: number, width: number): string => String(n).padStart(width, '0')

/** Who a drafted position or team is attributed to before Harbor has written it. Never sent. */
const DRAFTED = { memberId: 'draft', actingMode: 'direct' as const }

function toDraft(chart: Chart): DraftChart {
    return {
        positions: chart.positions.map((p) => ({ ...p, origin: 'chart' as const })),
        teams: chart.teams.map((t) => ({ ...t, origin: 'chart' as const })),
        ...(chart.defaultSpace ? { defaultSpace: chart.defaultSpace } : {}),
    }
}

/**
 * Work out again what is worked out: a team sharing a new team's channel
 * reads that channel's name and settings, and each position's team and
 * channel are the nearest named team at or above it, else the default
 * space. A position whose manager this reader cannot see keeps what Harbor
 * said, and so do the positions under it.
 */
export function settle(draft: DraftChart): DraftChart {
    const owners = new Map(draft.teams.map((t) => [t.id, t]))
    const teams = draft.teams.map((t): DraftTeam => {
        if (!isRef(t.spaceId)) return t
        const owner = owners.get(t.spaceId)
        if (!owner) return t
        const next: DraftTeam = { ...t, spaceName: owner.name, visibility: owner.visibility, autonomous: owner.autonomous }
        delete next.dri
        return next
    })
    const headed = new Map(teams.map((t) => [t.headId, t]))
    const byId = new Map(draft.positions.map((p) => [p.id, p]))
    const place = (p: DraftPosition): { teamId?: string; spaceId?: string } => {
        let at: DraftPosition | undefined = p
        for (let depth = 0; at && depth < 200; depth++) {
            const team = headed.get(at.id)
            if (team) return { teamId: team.id, spaceId: team.spaceId }
            const up: DraftPosition | undefined = at.reportsTo !== undefined ? byId.get(at.reportsTo) : undefined
            if (!up) {
                // Above here is a position this reader cannot see: Harbor said where this one is.
                if (at.reportsToHidden || at.reportsTo !== undefined) return { ...(at.teamId ? { teamId: at.teamId } : {}), ...(at.spaceId ? { spaceId: at.spaceId } : {}) }
                break
            }
            at = up
        }
        return draft.defaultSpace ? { spaceId: draft.defaultSpace.spaceId } : {}
    }
    const positions = draft.positions.map((p): DraftPosition => {
        const where = place(p)
        if (p.teamId === where.teamId && p.spaceId === where.spaceId) return p
        const { teamId: _t, spaceId: _s, ...rest } = p
        return { ...rest, ...(where.teamId ? { teamId: where.teamId } : {}), ...(where.spaceId ? { spaceId: where.spaceId } : {}) }
    })
    return { ...draft, positions, teams }
}

/**
 * The chart as it would stand with these changes applied, following what
 * Harbor's own planning does with each (harbor core/chart.ts `plan`), but
 * for who may. A change that names something missing is skipped and
 * reported, never thrown: a draft outlives the chart it was made on.
 */
export function applyChartOps(chart: Chart, ops: readonly ChartOp[], facts: SpaceFacts = new Map()): { draft: DraftChart; skipped: SkippedOp[] } {
    const start = toDraft(chart)
    const positions = new Map(start.positions.map((p) => [p.id, p]))
    const teams = new Map(start.teams.map((t) => [t.id, t]))
    const skipped: SkippedOp[] = []
    const taken = (id: string): boolean => positions.has(id) || teams.has(id)
    /** The channel a change names (harbor `channelRef`): a team named earlier in the batch, by its ref, or a space. */
    const channelOf = (ref: string): Channel | string => {
        if (isRef(ref)) {
            const team = teams.get(ref)
            return team ? channelFields(team) : `no team ${ref} earlier in these changes`
        }
        return existingChannel(teams.values(), facts, ref) ?? 'a space you are not a member of'
    }

    ops.forEach((op, index) => {
        const skip = (why: string): void => { skipped.push({ index, op, why }) }
        switch (op.op) {
            case 'create_position': {
                if (op.reportsTo !== undefined && !positions.has(op.reportsTo)) return skip(`no box ${op.reportsTo} on your chart`)
                if (op.ref !== undefined && taken(op.ref)) return skip(`${op.ref} is used twice`)
                const count = op.count ?? 1
                for (let i = 0; i < count; i++) {
                    // A position made without a name still needs one here, to be drawn and edited: its place in the batch, the same every time it is read.
                    let id = op.ref ?? `new:p${pad(index, 3)}-${pad(i, 2)}`
                    while (op.ref === undefined && taken(id)) id = `${id}x`
                    positions.set(id, {
                        id, title: op.title, liveTasks: 0, origin: 'new',
                        ...(op.reportsTo !== undefined ? { reportsTo: op.reportsTo } : {}),
                        ...(op.holder && count === 1 ? { holder: op.holder } : {}),
                        ...(op.manual ? { manualSpec: op.manual } : {}),
                        createdBy: DRAFTED, createdAt: '',
                    })
                }
                return
            }
            case 'update_position': {
                const p = positions.get(op.position)
                if (!p) return skip(`no box ${op.position} on your chart`)
                if (op.reportsTo !== undefined && op.reportsTo !== null && !positions.has(op.reportsTo)) return skip(`no box ${op.reportsTo} on your chart`)
                if (op.reportsTo === p.id) return skip('a box cannot report to itself')
                const next: DraftPosition = { ...p }
                if (op.title !== undefined) next.title = op.title
                if (op.holder !== undefined) {
                    if (op.holder === null) delete next.holder
                    else next.holder = op.holder
                }
                if (op.manual !== undefined) next.manualSpec = op.manual
                if (op.reportsTo !== undefined) {
                    delete next.reportsToHidden
                    if (op.reportsTo === null) delete next.reportsTo
                    else next.reportsTo = op.reportsTo
                }
                positions.set(p.id, next)
                return
            }
            case 'remove_position': {
                const p = positions.get(op.position)
                if (!p) return skip(`no box ${op.position} on your chart`)
                // Its direct reports move up to its manager (a root's become roots), and a team it heads is unnamed.
                for (const r of [...positions.values()]) if (r.reportsTo === p.id) positions.set(r.id, movedUp(r, p))
                for (const t of [...teams.values()]) if (t.headId === p.id) teams.delete(t.id)
                positions.delete(p.id)
                return
            }
            case 'name_team': {
                const head = positions.get(op.position)
                if (!head) return skip(`no box ${op.position} on your chart`)
                const already = [...teams.values()].find((t) => t.headId === head.id)
                if (already) return skip(`${head.title} already heads ${already.name}`)
                if (op.ref !== undefined && taken(op.ref)) return skip(`${op.ref} is used twice`)
                let id = op.ref ?? `new:t${pad(index, 3)}`
                while (op.ref === undefined && taken(id)) id = `${id}x`
                let channel: Channel
                if (op.space !== undefined) {
                    // A shared channel is the space's own: who can find it and whether it is autonomous are set there (harbor refuses them here).
                    if (op.visibility !== undefined || op.autonomous !== undefined) return skip(`${op.name} shares a channel, so its visibility and autonomy are that space's`)
                    const found = channelOf(op.space)
                    if (typeof found === 'string') return skip(found)
                    channel = found
                } else {
                    // Its own new channel, open and autonomous unless asked otherwise. Its DRI is Harbor's to name when it is made.
                    channel = { spaceId: id, spaceName: op.name, visibility: op.visibility ?? 'open', archived: false, autonomous: op.autonomous !== false }
                }
                teams.set(id, { id, headId: head.id, name: op.name, ...channel, ...(op.purpose ? { purpose: op.purpose } : {}), liveTasks: 0, origin: 'new', createdBy: DRAFTED, createdAt: '' })
                return
            }
            case 'update_team': {
                const t = teams.get(op.team)
                if (!t) return skip(`no team ${op.team} on your chart`)
                const moved = op.space !== undefined ? channelOf(op.space) : undefined
                if (typeof moved === 'string') return skip(moved)
                const next: DraftTeam = { ...t, ...(moved ? channelFields(moved) : {}) }
                if (moved && !moved.dri) delete next.dri
                if (op.name !== undefined) next.name = op.name
                if (op.purpose !== undefined) {
                    if (op.purpose === null) delete next.purpose
                    else next.purpose = op.purpose
                }
                teams.set(t.id, next)
                return
            }
            case 'unname_team': {
                if (!teams.delete(op.team)) skip(`no team ${op.team} on your chart`)
                return
            }
        }
    })
    // What a channel is called once the batch is applied (harbor core/chart.ts): a new one after the team it was made
    // for, and one that exists after a team renamed in it, when that team is the only one there and it is not the default space.
    const base = new Map(chart.teams.map((t) => [t.id, t]))
    const list = [...teams.values()]
    for (const t of list) {
        if (ownsChannel(t)) { t.spaceName = t.name; continue }
        const was = base.get(t.id)
        if (!was || was.name === t.name || t.spaceId !== was.spaceId || t.spaceId === chart.defaultSpace?.spaceId) continue
        if (list.some((o) => o.spaceId === t.spaceId && o.id !== t.id)) continue
        t.spaceName = t.name
    }
    return { draft: settle({ ...start, positions: [...positions.values()], teams: list }), skipped }
}

/** A report whose manager is removed reports to that manager's manager, or is a root. */
function movedUp(r: DraftPosition, removed: DraftPosition): DraftPosition {
    const { reportsTo: _up, reportsToHidden: _hidden, ...rest } = r
    return { ...rest, ...(removed.reportsTo !== undefined ? { reportsTo: removed.reportsTo } : {}), ...(removed.reportsToHidden ? { reportsToHidden: true } : {}) }
}

/** The manual a drafted position carries into the batch that makes it. */
const manualOf = (position: DraftPosition): ManualSpec | undefined => position.manualSpec ?? undefined

/** Whether a position's manager changed between the chart and the draft. */
const managerMoved = (p: DraftPosition, was: spaces.Position): boolean => (p.reportsTo ?? null) !== (was.reportsTo ?? null) || (was.reportsToHidden === true && p.reportsToHidden !== true)

/**
 * The changes that take the chart to the draft, in the order a batch needs:
 * teams unnamed, positions made (each after the one it reports to), teams
 * named (each after the team whose new channel it shares), positions changed,
 * teams changed, then positions removed. A report the draft moved up only
 * because its manager is removed is not written: Harbor moves it so.
 */
export function diffChartOps(chart: Chart, draft: DraftChart): ChartOp[] {
    const ops: ChartOp[] = []
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const baseTeams = new Map(chart.teams.map((t) => [t.id, t]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const teams = new Map(draft.teams.map((t) => [t.id, t]))

    // --- teams unnamed, first: a position may then be named another ------------------
    for (const was of chart.teams) if (!teams.has(was.id) && positions.has(was.headId)) ops.push({ op: 'unname_team', team: was.id })

    // --- positions made, each after the one it reports to ----------------------------
    const ordered = <T extends { id: string }>(made: T[], waitsOn: (item: T) => string | undefined): T[] => {
        const placed = new Set<string>()
        const order: T[] = []
        const fresh = new Set(made.map((m) => m.id))
        for (let round = 0; order.length < made.length && round <= made.length; round++) {
            for (const item of made) {
                if (placed.has(item.id)) continue
                const on = waitsOn(item)
                if (on !== undefined && fresh.has(on) && !placed.has(on)) continue
                placed.add(item.id)
                order.push(item)
            }
        }
        // A ring cannot be ordered: it goes as it is, and Harbor says why not.
        for (const item of made) if (!placed.has(item.id)) order.push(item)
        return order
    }
    for (const p of ordered(draft.positions.filter((p) => p.origin === 'new'), (p) => p.reportsTo)) {
        const manual = manualOf(p)
        ops.push({ op: 'create_position', ref: p.id, title: p.title, ...(p.reportsTo !== undefined ? { reportsTo: p.reportsTo } : {}), ...(p.holder ? { holder: p.holder } : {}), ...(manual ? { manual } : {}) })
    }

    // --- teams named, each after the team whose new channel it shares ----------------
    for (const t of ordered(draft.teams.filter((t) => t.origin === 'new'), (t) => (t.spaceId !== t.id ? t.spaceId : undefined))) {
        const shared = { op: 'name_team' as const, position: t.headId, ref: t.id, name: t.name, ...(t.purpose ? { purpose: t.purpose } : {}) }
        ops.push(ownsChannel(t)
            ? { ...shared, visibility: t.visibility, ...(t.autonomous ? {} : { autonomous: false as const }) }
            // A channel shared (2026-12-02): a space, or a new team's channel by that team's ref. Its visibility and autonomy are the space's.
            : { ...shared, space: t.spaceId })
    }

    // --- positions changed ------------------------------------------------------------
    /** Where a report of removed positions lands: the nearest manager above them that stays. */
    const keptAbove = (id: string | undefined): string | undefined => {
        let at = id
        for (let depth = 0; at !== undefined && !positions.has(at) && depth < 200; depth++) at = basePositions.get(at)?.reportsTo
        return at
    }
    for (const p of draft.positions) {
        const was = basePositions.get(p.id)
        if (p.origin !== 'chart' || !was) continue
        // Moved up only because its manager goes: Harbor does that itself on remove_position.
        const implied = was.reportsTo !== undefined && !positions.has(was.reportsTo) && (p.reportsTo ?? undefined) === keptAbove(was.reportsTo)
        const moved = managerMoved(p, was) && !implied
        const retitled = p.title !== was.title
        const rehanded = (p.holder ?? null) !== (was.holder ?? null)
        if (!moved && !retitled && !rehanded && p.manualSpec === undefined) continue
        ops.push({
            op: 'update_position', position: p.id,
            ...(retitled ? { title: p.title } : {}),
            ...(rehanded ? { holder: p.holder ?? null } : {}),
            ...(p.manualSpec !== undefined ? { manual: p.manualSpec } : {}),
            ...(moved ? { reportsTo: p.reportsTo ?? null } : {}),
        })
    }

    // --- teams changed ----------------------------------------------------------------
    for (const t of draft.teams) {
        const was = baseTeams.get(t.id)
        if (t.origin !== 'chart' || !was) continue
        const renamed = t.name !== was.name
        const repurposed = (t.purpose ?? null) !== (was.purpose ?? null)
        const rechanneled = t.spaceId !== was.spaceId
        if (!renamed && !repurposed && !rechanneled) continue
        ops.push({ op: 'update_team', team: t.id, ...(renamed ? { name: t.name } : {}), ...(repurposed ? { purpose: t.purpose ?? null } : {}), ...(rechanneled ? { space: t.spaceId } : {}) })
    }

    // --- positions removed ------------------------------------------------------------
    for (const was of chart.positions) if (!positions.has(was.id)) ops.push({ op: 'remove_position', position: was.id })
    return ops
}

// --- what a draft changes ------------------------------------------------------------------

const positionChanged = (p: DraftPosition, was: spaces.Position | undefined): boolean =>
    !was || p.origin !== 'chart' || p.title !== was.title || p.holder !== was.holder || managerMoved(p, was) || p.manualSpec !== undefined
const teamChanged = (t: DraftTeam, was: spaces.Team | undefined): boolean =>
    !was || t.origin !== 'chart' || t.name !== was.name || (t.purpose ?? null) !== (was.purpose ?? null) || t.spaceId !== was.spaceId

/** The positions and teams a draft makes, changes or removes (removed ones by their ids on the chart). */
export function changedIn(chart: Chart, draft: DraftChart): { positions: Set<string>; teams: Set<string> } {
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const baseTeams = new Map(chart.teams.map((t) => [t.id, t]))
    const positions = new Set<string>()
    const teams = new Set<string>()
    for (const p of draft.positions) if (positionChanged(p, basePositions.get(p.id))) positions.add(p.id)
    const kept = new Set(draft.positions.map((p) => p.id))
    for (const was of chart.positions) if (!kept.has(was.id)) positions.add(was.id)
    for (const t of draft.teams) if (teamChanged(t, baseTeams.get(t.id))) teams.add(t.id)
    const keptTeams = new Set(draft.teams.map((t) => t.id))
    for (const was of chart.teams) if (!keptTeams.has(was.id)) teams.add(was.id)
    return { positions, teams }
}

/** The boxes and team labels the draft made or changed, for the canvas to mark. */
export function pendingIn(chart: Chart, draft: DraftChart): { positions: Set<string>; teams: Set<string> } {
    const changed = changedIn(chart, draft)
    const here = new Set(draft.positions.map((p) => p.id))
    const teamsHere = new Set(draft.teams.map((t) => t.id))
    return { positions: new Set([...changed.positions].filter((id) => here.has(id))), teams: new Set([...changed.teams].filter((id) => teamsHere.has(id))) }
}

// --- gestures ----------------------------------------------------------------------------
//
// Each takes a draft and answers the draft after it, or why it cannot be
// done. A refusal here is one Harbor would give too, said before the batch
// is sent, where the person is still looking at what they dragged. `note` is
// something the gesture did that the person did not ask for in so many words.

export type Gesture = { draft: DraftChart; id?: string; note?: string } | { refused: string }

const NEW_POSITION_TITLE = 'New role'

function freshRef(taken: (id: string) => boolean, stem: string): string {
    // Zero-padded, so positions made in a draft sort in the order they were made (`directReports` orders by id).
    for (let n = 1; ; n++) {
        const id = `new:${stem}${pad(n, 3)}`
        if (!taken(id)) return id
    }
}

const positionOf = (draft: DraftChart, id: string): DraftPosition | undefined => draft.positions.find((p) => p.id === id)
const teamOfDraft = (draft: DraftChart, id: string): DraftTeam | undefined => draft.teams.find((t) => t.id === id)
const withPosition = (draft: DraftChart, id: string, change: (p: DraftPosition) => DraftPosition): DraftChart => settle({ ...draft, positions: draft.positions.map((p) => (p.id === id ? change(p) : p)) })
const withTeam = (draft: DraftChart, id: string, change: (t: DraftTeam) => DraftTeam): DraftChart => settle({ ...draft, teams: draft.teams.map((t) => (t.id === id ? change(t) : t)) })
const takenIn = (draft: DraftChart) => (id: string): boolean => draft.positions.some((p) => p.id === id) || draft.teams.some((t) => t.id === id || t.spaceId === id)

/** Whether a position's channel is archived: nothing in it changes until it is unarchived. */
function changeable(draft: DraftChart, p: DraftPosition | undefined): string | null {
    if (!p) return 'That box is not on the chart any more.'
    const team = p.teamId ? teamOfDraft(draft, p.teamId) : undefined
    if (team?.archived) return `${p.title} is in #${team.spaceName}, which is archived: unarchive it to change it.`
    return null
}

/**
 * A new position reporting to `reportsTo`, or a root at the top of the chart.
 * It is open unless `holder` names who starts in it; a root is held by a
 * person, so the canvas starts one with the person making it.
 */
export function addPosition(draft: DraftChart, reportsTo: string | undefined, fields: { title?: string; holder?: string; manualSpec?: ManualSpec } = {}): Gesture {
    if (reportsTo !== undefined) {
        const no = changeable(draft, positionOf(draft, reportsTo))
        if (no) return { refused: no }
    }
    const id = freshRef(takenIn(draft), 'p')
    const position: DraftPosition = {
        id, title: fields.title ?? NEW_POSITION_TITLE, liveTasks: 0, origin: 'new',
        ...(reportsTo !== undefined ? { reportsTo } : {}),
        ...(fields.holder ? { holder: fields.holder } : {}),
        ...(fields.manualSpec ? { manualSpec: fields.manualSpec } : {}),
        createdBy: DRAFTED, createdAt: '',
    }
    return { draft: settle({ ...draft, positions: [...draft.positions, position] }), id }
}

/** Put a member in a position; whoever had it holds nothing. */
export function fillPosition(draft: DraftChart, positionId: string, memberId: string): Gesture {
    const p = positionOf(draft, positionId)
    const no = changeable(draft, p)
    if (no || !p) return { refused: no ?? '' }
    if (p.holder === memberId) return { draft, id: positionId }
    return { draft: withPosition(draft, positionId, (x) => ({ ...x, holder: memberId })), id: positionId }
}


export function renamePosition(draft: DraftChart, positionId: string, title: string): Gesture {
    const next = title.trim().slice(0, 120)
    const p = positionOf(draft, positionId)
    if (!p) return { refused: 'That box is not on the chart any more.' }
    if (!next || next === p.title) return { draft, id: positionId }
    const no = changeable(draft, p)
    if (no) return { refused: no }
    return { draft: withPosition(draft, positionId, (x) => ({ ...x, title: next })), id: positionId }
}

/** Move a position, with everything under it, to report to another, or to the top of the chart. */
export function movePosition(draft: DraftChart, positionId: string, reportsTo: string | undefined): Gesture {
    const p = positionOf(draft, positionId)
    const no = changeable(draft, p)
    if (no || !p) return { refused: no ?? '' }
    if (reportsTo === undefined) {
        if (p.reportsTo === undefined && !p.reportsToHidden) return { draft, id: positionId }
        return { draft: withPosition(draft, positionId, ({ reportsTo: _up, reportsToHidden: _hidden, ...rest }) => rest), id: positionId }
    }
    if (p.reportsTo === reportsTo) return { draft, id: positionId }
    const to = positionOf(draft, reportsTo)
    if (!to) return { refused: 'That box is not on the chart any more.' }
    if (reportsTo === positionId || positionsBelow(draft.positions, positionId).some((x) => x.id === reportsTo)) return { refused: `${p.title} cannot report to itself or to anyone under it.` }
    const blocked = changeable(draft, to)
    if (blocked) return { refused: blocked }
    return { draft: withPosition(draft, positionId, ({ reportsToHidden: _hidden, ...rest }) => ({ ...rest, reportsTo })), id: positionId }
}

/**
 * Remove a position: its direct reports move up to its manager (a root's
 * become roots), as Harbor does, and a team it heads is unnamed.
 */
export function removePosition(draft: DraftChart, positionId: string): Gesture {
    const p = positionOf(draft, positionId)
    if (!p) return { draft }
    const no = changeable(draft, p)
    if (no) return { refused: no }
    const headed = draft.teams.find((t) => t.headId === positionId)
    if (headed) {
        const sharers = draft.teams.filter((t) => t.id !== headed.id && t.spaceId === headed.id)
        if (ownsChannel(headed) && sharers.length > 0) return { refused: `${sharers.map((t) => t.name).join(', ')} ${sharers.length === 1 ? 'shares' : 'share'} the channel this draft makes for ${headed.name}: move ${sharers.length === 1 ? 'it' : 'them'} first.` }
    }
    return {
        draft: settle({
            ...draft,
            positions: draft.positions.filter((x) => x.id !== positionId).map((x) => (x.reportsTo === positionId ? movedUp(x, p) : x)),
            teams: draft.teams.filter((t) => t.headId !== positionId),
        }),
    }
}


/** Where a team's channel is: its own new one, autonomous unless made regular, or a space or another team's channel it shares. */
export type TeamChannel = { kind: 'own'; visibility?: spaces.Team['visibility']; autonomous?: boolean } | { kind: 'share'; spaceId: string } | { kind: 'team'; teamId: string }

/** The channel a choice names, as a team would carry it; a string says why there is none. */
function channelFor(draft: DraftChart, choice: Exclude<TeamChannel, { kind: 'own' }>, facts: SpaceFacts): Channel | string {
    if (choice.kind === 'team') {
        const other = teamOfDraft(draft, choice.teamId)
        return other ? channelFields(other) : 'That team is not on the chart any more.'
    }
    const channel = existingChannel(draft.teams.filter((t) => !isRef(t.spaceId)), facts, choice.spaceId)
    if (!channel) return 'That space is not one you are a member of.'
    if (channel.archived) return `#${channel.spaceName} is archived: unarchive it to put a team in it.`
    return channel
}

/**
 * Name a team on a position (2026-12-02): it covers the position and
 * everything under it down to the next named team. Its channel is by default
 * one of its own, open and autonomous; or a space, or another team's channel.
 */
export function nameTeam(draft: DraftChart, positionId: string, form: { name: string; purpose?: string; channel: TeamChannel }, facts: SpaceFacts = new Map()): Gesture {
    const head = positionOf(draft, positionId)
    const no = changeable(draft, head)
    if (no || !head) return { refused: no ?? '' }
    const already = draft.teams.find((t) => t.headId === positionId)
    if (already) return { refused: `${head.title} already heads ${already.name}.` }
    const name = form.name.trim().slice(0, 128)
    if (!name) return { refused: 'A team needs a name.' }
    const id = freshRef(takenIn(draft), 't')
    let channel: Channel
    if (form.channel.kind === 'own') channel = { spaceId: id, spaceName: name, visibility: form.channel.visibility ?? 'open', archived: false, autonomous: form.channel.autonomous !== false }
    else {
        const found = channelFor(draft, form.channel, facts)
        if (typeof found === 'string') return { refused: found }
        channel = found
    }
    const purpose = form.purpose?.trim().slice(0, 1000)
    const team: DraftTeam = { id, headId: positionId, name, ...channel, ...(purpose ? { purpose } : {}), liveTasks: 0, origin: 'new', createdBy: DRAFTED, createdAt: '' }
    return { draft: settle({ ...draft, teams: [...draft.teams, team] }), id }
}

/** Rename a team. Its channel follows when the draft makes it for this team, or when this team is the only one there and it is not the default space (harbor). */
export function renameTeam(draft: DraftChart, teamId: string, name: string): Gesture {
    const t = teamOfDraft(draft, teamId)
    if (!t) return { refused: 'That team is not on the chart any more.' }
    const next = name.trim().slice(0, 128)
    if (!next || next === t.name) return { draft, id: teamId }
    if (t.archived) return { refused: `#${t.spaceName} is archived: unarchive it to change ${t.name}.` }
    const alone = !draft.teams.some((o) => o.id !== t.id && o.spaceId === t.spaceId)
    const follows = ownsChannel(t) || (t.origin === 'chart' && alone && t.spaceId !== draft.defaultSpace?.spaceId)
    return { draft: settle({ ...draft, teams: draft.teams.map((o) => (o.id === teamId ? { ...o, name: next, ...(follows ? { spaceName: next } : {}) } : follows && o.spaceId === t.spaceId ? { ...o, spaceName: next } : o)) }), id: teamId }
}

/** What a team is for; empty clears it. */
export function setTeamPurpose(draft: DraftChart, teamId: string, purpose: string): Gesture {
    if (!teamOfDraft(draft, teamId)) return { refused: 'That team is not on the chart any more.' }
    const next = purpose.trim().slice(0, 1000)
    return { draft: withTeam(draft, teamId, ({ purpose: _p, ...rest }) => (next ? { ...rest, purpose: next } : rest)), id: teamId }
}

/**
 * Put a team in another channel (2026-12-02): a space this member is in, or
 * another team's channel. Its holders join it there when the change is
 * applied, manuals are copied, and tasks stay where they are. A team whose
 * new channel other teams in the draft share keeps it: they would be left in
 * a channel nothing makes.
 */
export function moveTeamToChannel(draft: DraftChart, teamId: string, choice: Exclude<TeamChannel, { kind: 'own' }>, facts: SpaceFacts = new Map()): Gesture {
    const t = teamOfDraft(draft, teamId)
    if (!t) return { refused: 'That team is not on the chart any more.' }
    if (t.archived) return { refused: `#${t.spaceName} is archived: unarchive it to change ${t.name}.` }
    const channel = channelFor(draft, choice, facts)
    if (typeof channel === 'string') return { refused: channel }
    if (channel.spaceId === t.spaceId) return { draft, id: teamId }
    if (ownsChannel(t) && draft.teams.some((o) => o.id !== t.id && o.spaceId === t.id)) return { refused: `Other teams share #${t.spaceName}, the channel this draft makes for ${t.name}: move them first.` }
    return { draft: withTeam(draft, teamId, (x) => {
        const next: DraftTeam = { ...x, ...channelFields(channel) }
        if (!channel.dri) delete next.dri
        return next
    }), id: teamId }
}

/** Whether a new team's own channel is open or private, or autonomous. A space that exists keeps its own; teams sharing the new one follow it. */
export function setTeamChannel(draft: DraftChart, teamId: string, set: { visibility?: spaces.Team['visibility']; autonomous?: boolean }): Gesture {
    const t = teamOfDraft(draft, teamId)
    if (!t || !ownsChannel(t)) return { refused: 'Only a channel this draft makes is set here: a space that exists is changed in its settings.' }
    return { draft: withTeam(draft, teamId, (x) => ({ ...x, ...set })), id: teamId }
}

/** Take a team's name off: its positions fall to the next team up, and its space stays. */
export function unnameTeam(draft: DraftChart, teamId: string): Gesture {
    const t = teamOfDraft(draft, teamId)
    if (!t) return { draft }
    if (ownsChannel(t) && draft.teams.some((o) => o.id !== t.id && o.spaceId === t.id)) return { refused: `Other teams share #${t.spaceName}, the channel this draft makes for ${t.name}: move them first.` }
    return { draft: settle({ ...draft, teams: draft.teams.filter((o) => o.id !== teamId) }) }
}

// --- one member above and below themselves ---------------------------------------------------

/**
 * One member holding a box below another box they hold (2026-12-04, Arjun:
 * Ada dragged in twice, managing Scout and reporting to Scout): `upper` is
 * the box above, `lower` the one below it, at any depth.
 */
export interface HolderConflict {
    memberId: string
    upper: string
    lower: string
}

/** The boxes from one up to the top, itself first, as far as this reader can see. */
function chainUp(byId: ReadonlyMap<string, Pick<spaces.Position, 'id' | 'reportsTo'>>, id: string): string[] {
    const out: string[] = []
    let at: string | undefined = id
    for (let depth = 0; at !== undefined && depth < 200; depth++) {
        if (out.includes(at)) break
        out.push(at)
        at = byId.get(at)?.reportsTo
    }
    return out
}

/**
 * Every member who holds a box anywhere below another box they hold: each
 * lower box with the nearest box above it that the same member holds.
 * Harbor refuses such a chart (`<Name> is already above <Name>`); the app
 * says so before a gesture is sent.
 */
export function holderConflicts(chart: Pick<Chart, 'positions'>): HolderConflict[] {
    const byId = new Map(chart.positions.map((p) => [p.id, p]))
    const out: HolderConflict[] = []
    for (const p of chart.positions) {
        if (!p.holder) continue
        const above = chainUp(byId, p.id).slice(1).find((id) => byId.get(id)?.holder === p.holder)
        if (above) out.push({ memberId: p.holder, upper: above, lower: p.id })
    }
    return out
}

const conflictKey = (c: HolderConflict): string => `${c.memberId}/${c.upper}/${c.lower}`

/**
 * What a member is refused, in words, for a conflict a change made: "Ada is
 * already above Scout" when the box that moved or was made is the lower one
 * (Scout holds the box it would report to), "Ada is already below Scout"
 * when it is the upper one, or a box moved in between (Ada's lower box is
 * under Scout's). A box with no one in it is named by its title.
 */
export function conflictWords(after: Pick<Chart, 'positions'>, conflict: HolderConflict, changed: ReadonlySet<string>, nameOf: (memberId: string) => string): string {
    const byId = new Map(after.positions.map((p) => [p.id, p]))
    const path = chainUp(byId, conflict.lower)
    const top = path.indexOf(conflict.upper)
    const between = path.slice(0, top + 1)
    const who = nameOf(conflict.memberId)
    const named = (id: string | undefined): string | undefined => {
        const box = id ? byId.get(id) : undefined
        if (!box) return undefined
        if (box.holder === conflict.memberId) return undefined
        return box.holder ? nameOf(box.holder) : box.title
    }
    const self = `${who} cannot report to ${who}.`
    if (changed.has(conflict.upper)) {
        // Put in a box above one they hold: the box it would sit above is the next one down the path.
        const under = named(between[between.length - 2])
        return under ? `${who} is already below ${under}.` : self
    }
    // The changed box nearest the top, below the upper box: the lower one itself, or one moved in between.
    const moved = [...between].reverse().find((id) => id !== conflict.upper && changed.has(id)) ?? conflict.lower
    if (moved === conflict.lower) {
        const manager = named(path[1])
        return manager ? `${who} is already above ${manager}.` : self
    }
    const middle = named(moved)
    return middle ? `${who} is already below ${middle}.` : self
}

/** The first conflict `after` has that `before` did not, in words; null when the change makes none. */
export function newHolderConflict(before: Pick<Chart, 'positions'>, after: Pick<Chart, 'positions'>, nameOf: (memberId: string) => string): string | null {
    const had = new Set(holderConflicts(before).map(conflictKey))
    const fresh = holderConflicts(after).find((c) => !had.has(conflictKey(c)))
    if (!fresh) return null
    const was = new Map(before.positions.map((p) => [p.id, p]))
    const changed = new Set(after.positions.filter((p) => {
        const b = was.get(p.id)
        return !b || b.holder !== p.holder || (b.reportsTo ?? null) !== (p.reportsTo ?? null)
    }).map((p) => p.id))
    return conflictWords(after, fresh, changed, nameOf)
}

/**
 * Which of a member's boxes is their 2nd, 3rd… role (2026-12-04): their
 * boxes nearest the top first (depth, then id), the first left unmarked.
 */
export function roleOrdinals(chart: Pick<Chart, 'positions'>): Map<string, number> {
    const byId = new Map(chart.positions.map((p) => [p.id, p]))
    const byHolder = new Map<string, Array<{ id: string; depth: number }>>()
    for (const p of chart.positions) {
        if (!p.holder) continue
        byHolder.set(p.holder, [...(byHolder.get(p.holder) ?? []), { id: p.id, depth: chainUp(byId, p.id).length }])
    }
    const out = new Map<string, number>()
    for (const boxes of byHolder.values()) {
        if (boxes.length < 2) continue
        boxes.sort((a, b) => a.depth - b.depth || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
        boxes.forEach((b, at) => { if (at > 0) out.set(b.id, at + 1) })
    }
    return out
}

/** "2nd role", "3rd role", "11th role". */
export function roleLabel(n: number): string {
    const tens = n % 100
    const suffix = tens >= 11 && tens <= 13 ? 'th' : n % 10 === 1 ? 'st' : n % 10 === 2 ? 'nd' : n % 10 === 3 ? 'rd' : 'th'
    return `${n}${suffix} role`
}

// --- problems the app can already see -------------------------------------------------------

export interface DraftProblem {
    text: string
    positionIds?: string[]
    teamId?: string
    /** An open channel the member can join to clear the problem. */
    join?: { spaceId: string; name: string }
}

/** A channel by its name and settings, from a team in it or the default space. */
function channelInfo(chart: Pick<Chart, 'teams' | 'defaultSpace'>, spaceId: string): { name: string; visibility?: spaces.Team['visibility']; archived?: boolean } | undefined {
    const team = chart.teams.find((t) => t.spaceId === spaceId)
    if (team) return { name: team.spaceName, visibility: team.visibility, archived: team.archived }
    if (chart.defaultSpace?.spaceId === spaceId) return { name: chart.defaultSpace.name }
    return undefined
}

/**
 * What is wrong with a draft that the app can see without asking: the rules
 * Harbor checks on a batch (harbor core/chart.ts `plan`): a position at the
 * top is held by a person, no one reports to themselves through the
 * positions under them, nothing in an archived channel changes, and a change
 * is an act in the channel of what it changes, the one it had and the one it
 * gets, so whoever applies it is a member there (an admin too). They are
 * checked on what the draft changes and nothing else, as Harbor does.
 *
 * `memberOf` is the spaces this member is in, given when they would apply the
 * draft themselves; a member who proposes it need not be in them.
 */
export function draftProblems(
    chart: Chart,
    draft: DraftChart,
    members: ReadonlyMap<string, Pick<Member, 'kind' | 'displayName'>>,
    extra: { skipped?: readonly SkippedOp[]; opCount?: number; memberOf?: ReadonlySet<string> } = {},
): DraftProblem[] {
    const problems: DraftProblem[] = []
    const nameOf = (id: string): string => members.get(id)?.displayName ?? id
    const changed = changedIn(chart, draft)
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const baseTeams = new Map(chart.teams.map((t) => [t.id, t]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const teams = new Map(draft.teams.map((t) => [t.id, t]))

    if (extra.memberOf) {
        // The channels the batch acts in, each with the first thing in it the draft changes, to mark.
        const acts = new Map<string, { positionId?: string; teamId?: string }>()
        const act = (spaceId: string | undefined, what: { positionId?: string; teamId?: string }): void => {
            if (spaceId === undefined || isRef(spaceId) || acts.has(spaceId)) return
            acts.set(spaceId, what)
        }
        for (const id of changed.positions) {
            const here = positions.has(id) ? { positionId: id } : {}
            act(basePositions.get(id)?.spaceId, here)
            act(positions.get(id)?.spaceId, here)
        }
        for (const id of changed.teams) {
            act(baseTeams.get(id)?.spaceId, teams.has(id) ? { teamId: id } : {})
            act(teams.get(id)?.spaceId, { teamId: id })
        }
        for (const [spaceId, what] of acts) {
            if (extra.memberOf.has(spaceId)) continue
            const info = channelInfo(draft, spaceId) ?? channelInfo(chart, spaceId)
            const name = info?.name ?? 'its channel'
            problems.push({
                text: `Join #${name} first: a change to the chart is an act in its channel.`,
                ...(what.positionId ? { positionIds: [what.positionId] } : {}),
                ...(what.teamId ? { teamId: what.teamId } : {}),
                ...(info?.visibility === 'open' && !info.archived ? { join: { spaceId, name } } : {}),
            })
        }
    }
    for (const id of changed.positions) {
        const p = positions.get(id)
        if (!p) continue
        const team = p.teamId ? teams.get(p.teamId) : undefined
        if (team?.archived) {
            problems.push({ text: `${p.title} is in #${team.spaceName}, which is archived: unarchive it to change it.`, positionIds: [id] })
            continue
        }
        // A chain of who reports to whom ends at a person. A holder the roster does not know yet is taken for one: Harbor knows.
        if (p.reportsTo === undefined && !p.reportsToHidden && (!p.holder || members.get(p.holder)?.kind === 'agent')) {
            problems.push({ text: `${p.title} is at the top of the chart, so it is held by a person${p.holder ? `: ${nameOf(p.holder)} is an agent.` : ': no one is in it.'}`, positionIds: [id] })
        }
        let up = p.reportsTo
        for (let depth = 0; up !== undefined; depth++) {
            if (up === id || depth > 200) {
                problems.push({ text: `${p.title} would report to itself, through those under it.`, positionIds: [id] })
                break
            }
            up = positions.get(up)?.reportsTo
        }
    }
    // One member above and below themselves (2026-12-04): a conflict the chart did not have.
    const had = new Set(holderConflicts(chart).map(conflictKey))
    const changedNow = new Set(changed.positions)
    for (const c of holderConflicts(draft)) {
        if (had.has(conflictKey(c))) continue
        problems.push({ text: conflictWords(draft, c, changedNow, nameOf), positionIds: [c.lower] })
    }
    for (const skip of extra.skipped ?? []) problems.push({ text: `One of these changes cannot be drawn (${skip.why}). Harbor will refuse it as it is.` })
    const opCount = extra.opCount ?? 0
    if (opCount > spaces.CHART_OPS_MAX) problems.push({ text: `This draft is ${opCount} changes, and one batch carries ${spaces.CHART_OPS_MAX}: apply part of it first.` })
    return problems
}

// --- who can apply it -------------------------------------------------------------------------

/**
 * Why this member cannot apply a draft themselves, following Harbor's rules
 * (policy.ts canManagePosition, canPlaceAtTop): changing a position, or a
 * team named on it, is for an admin or a person who holds a position above
 * it; putting a position under another is for whoever holds that one or a
 * position above it; and the top of the chart is an admin's. Empty means
 * they can; with anything in it the draft is proposed instead. A member who
 * holds a position above one they cannot see is not known to here, so the
 * app may offer Propose where Harbor would have let them apply; it never
 * offers Apply where Harbor would refuse for who they are.
 */
export function applyBlockers(chart: Chart, draft: DraftChart, self: { memberId: string | undefined; admin: boolean }): string[] {
    if (self.admin) return []
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const out = new Set<string>()
    const title = (id: string): string => basePositions.get(id)?.title ?? positions.get(id)?.title ?? 'that box'
    const top = (): void => void out.add('Only an admin can put someone at the top of the chart, or move them from it.')
    const manages = (id: string): void => {
        if (!basePositions.has(id)) return
        if (!holdsAbove(chart, id, self.memberId)) out.add(`Only an admin, or a person above ${title(id)} on the chart, can change it.`)
    }
    const placeUnder = (id: string | undefined): void => {
        if (id === undefined) return top()
        if (!basePositions.has(id)) return
        if (!holdsAbove(chart, id, self.memberId, true)) out.add(`Only an admin, or ${title(id)} or a person above them, can put someone under ${title(id)}.`)
    }
    const wasRoot = (was: spaces.Position): boolean => was.reportsTo === undefined && !was.reportsToHidden
    const keptAbove = (id: string | undefined): string | undefined => {
        let at = id
        for (let depth = 0; at !== undefined && !positions.has(at) && depth < 200; depth++) at = basePositions.get(at)?.reportsTo
        return at
    }
    for (const p of draft.positions) {
        const was = basePositions.get(p.id)
        if (!was) { placeUnder(p.reportsTo); continue }
        if (p.title !== was.title || p.holder !== was.holder || p.manualSpec !== undefined) manages(p.id)
        const implied = was.reportsTo !== undefined && !positions.has(was.reportsTo) && p.reportsTo === keptAbove(was.reportsTo)
        if (managerMoved(p, was) && !implied) {
            // Moving a position is an act of whoever manages where it was and where it goes: its own holder cannot lift it out.
            if (wasRoot(was)) top()
            else manages(p.id)
            placeUnder(p.reportsTo)
        }
    }
    for (const was of chart.positions) {
        if (positions.has(was.id)) continue
        if (wasRoot(was)) top()
        else manages(was.id)
    }
    const changed = changedIn(chart, draft)
    for (const id of changed.teams) {
        const head = draft.teams.find((t) => t.id === id)?.headId ?? chart.teams.find((t) => t.id === id)?.headId
        if (head !== undefined) manages(head)
    }
    return [...out]
}

// --- the review, in words ---------------------------------------------------------------------

export interface ReviewSection {
    title: string
    lines: string[]
}

export interface ReviewContext {
    /** Everyone in the org, for names and kinds. */
    members: ReadonlyMap<string, Pick<Member, 'kind' | 'displayName'>>
    selfId: string | undefined
    /** Whether a member is already in a space, when the app knows; undefined when it does not. */
    inSpace?: (spaceId: string, memberId: string) => boolean | undefined
    /** False when this member will propose the draft: whoever applies it is then someone else, not yet known. */
    applies?: boolean
}

const tasksWords = (n: number): string => `${n} open ${n === 1 ? 'task' : 'tasks'}`

/**
 * What applying a draft will do, in plain words, worked out from the chart
 * and the draft alone (harbor CONTRACT.md, The org chart: What it writes):
 * the channels it makes, the teams that share or move channel, who joins
 * which channel (a holder joins their position's channel, and the head of
 * the team above joins a team's), who is told, the positions that change
 * hands with the open tasks that follow them, the positions that move with
 * what moves under them and the tasks they leave in a channel they leave,
 * the manuals copied or written, and what comes off the chart.
 *
 * There is no dry run, so this is the app's reading and Harbor is the judge.
 * It says only what the app can know: a member joins "if not in it already"
 * where it has no roster to tell, a manual is written unless a file is
 * already at that path, the task counts are the chart's as last read, and
 * "whoever applies this" for a draft that is proposed. One message is posted
 * in each channel where someone other than the member applying was given a
 * position, which notifies the people it names and starts no agent's turn
 * (2026-12-01, Arjun: it is up to the DRI to assign and wake the agents).
 */
export function reviewDraft(chart: Chart, draft: DraftChart, ctx: ReviewContext): ReviewSection[] {
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const baseTeams = new Map(chart.teams.map((t) => [t.id, t]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const teams = new Map(draft.teams.map((t) => [t.id, t]))
    const titleOf = (id: string | undefined): string => (id === undefined ? 'no one' : positions.get(id)?.title ?? basePositions.get(id)?.title ?? 'a box')
    const channelName = (spaceId: string | undefined): string => (spaceId === undefined ? 'no channel' : `#${channelInfo(draft, spaceId)?.name ?? channelInfo(chart, spaceId)?.name ?? 'a space'}`)
    const who = (id: string | undefined): string => (id === undefined ? 'no one' : id === ctx.selfId ? 'You' : ctx.members.get(id)?.displayName ?? id)
    /** Several names in a sentence: "Quill", "Quill and Gagan", "Quill, Gagan and you". */
    const named = (ids: readonly string[]): string => {
        const names = ids.map((id) => (id === ctx.selfId ? 'you' : ctx.members.get(id)?.displayName ?? id))
        return names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    }
    const list = (words: readonly string[]): string => (words.length <= 1 ? words[0] ?? '' : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)
    const applies = ctx.applies !== false
    const sections: ReviewSection[] = []
    const section = (title: string, lines: string[]): void => { if (lines.length > 0) sections.push({ title, lines }) }
    const changed = changedIn(chart, draft)

    // --- channels made ------------------------------------------------------------------------
    // A team named without a channel gets one of its own (2026-12-02): autonomous unless made regular, with the head's
    // holder as its DRI when that is an agent (harbor core/chart.ts write), else none until one is named.
    const made = draft.teams.filter(ownsChannel)
    section('Channels that will be created', made.map((t) => {
        const where = `#${t.name}, ${t.visibility === 'private' ? 'private' : 'open to everyone in the team'}, for the team ${t.name} on ${titleOf(t.headId)}.`
        if (!t.autonomous) return `${where} A regular space: agents there work when they are asked.`
        const head = positions.get(t.headId)?.holder
        return `${where} Autonomous: ${head !== undefined && ctx.members.get(head)?.kind === 'agent' ? `${who(head)}, who heads it, is its DRI.` : 'no agent runs it until one is named its DRI in its settings.'}`
    }))

    // --- teams named, shared, moved -------------------------------------------------------------
    const teamLines: string[] = []
    for (const t of draft.teams) {
        const was = baseTeams.get(t.id)
        const others = draft.teams.filter((o) => o.spaceId === t.spaceId && o.id !== t.id).map((o) => o.name)
        const with_ = others.length > 0 ? ` with ${list(others)}` : ''
        const size = spaces.positionsInTeam(draft, t.id).length
        if (!was) {
            teamLines.push(`${t.name} is named on ${titleOf(t.headId)}, covering ${size} ${size === 1 ? 'box' : 'boxes'}${ownsChannel(t) ? '' : `, in ${channelName(t.spaceId)}${with_}`}.`)
        } else if (t.spaceId !== was.spaceId) {
            // Harbor: its holders join the new channel, a copy of each manual goes with them, and the tasks stay where they are.
            teamLines.push(`${t.name} moves to ${channelName(t.spaceId)}${others.length > 0 ? `, which it will share${with_}` : ''}. Its ${size} ${size === 1 ? 'box moves' : 'boxes move'} there: holders join it and manuals are copied; their open tasks stay in #${was.spaceName}, unassigned.`)
        }
    }
    section('Teams', teamLines)

    // --- who joins which channel -----------------------------------------------------------------
    const arrivals: Array<{ spaceId: string; memberId: string; why: string }> = []
    /** Who the batch puts in a position, by channel: a holder new to the position, or in a channel the position moves to. */
    const seated = new Map<string, string[]>()
    for (const p of draft.positions) {
        const was = basePositions.get(p.id)
        if (!p.holder || p.spaceId === undefined) continue
        if (was && was.holder === p.holder && was.spaceId === p.spaceId) continue
        arrivals.push({ spaceId: p.spaceId, memberId: p.holder, why: `to hold ${p.title}` })
        if (!seated.get(p.spaceId)?.includes(p.holder)) seated.set(p.spaceId, [...(seated.get(p.spaceId) ?? []), p.holder])
    }
    // Membership flows down: the head of the team above is in each team under it. News where the team is new, changes channel, or the head above changes.
    const headAbove = (state: DraftChart | Chart, t: spaces.Team): { teamId?: string; holder?: string } => {
        const up = state.positions.find((p) => p.id === t.headId)?.reportsTo
        const above = up !== undefined ? spaces.teamOf(state, up) : undefined
        if (!above) return {}
        const holder = state.positions.find((p) => p.id === above.headId)?.holder
        return { teamId: above.id, ...(holder ? { holder } : {}) }
    }
    for (const t of draft.teams) {
        const was = baseTeams.get(t.id)
        const above = headAbove(draft, t)
        const wasAbove = was ? headAbove(chart, was) : {}
        if (above.holder !== undefined && (!was || was.spaceId !== t.spaceId || above.teamId !== wasAbove.teamId || above.holder !== wasAbove.holder)) {
            arrivals.push({ spaceId: t.spaceId, memberId: above.holder, why: `as the head of ${teams.get(above.teamId!)?.name ?? 'the team above'}, the team above` })
        }
    }
    const joins: string[] = []
    if (made.length > 0) joins.push(`${applies ? 'You join' : 'Whoever applies this joins'} ${made.length === 1 ? `#${made[0]!.name}` : `each of the ${made.length} new channels`} as its first member.`)
    const joined = new Set<string>()
    const actsIn = new Set<string>()
    for (const id of changed.positions) { const s = positions.get(id)?.spaceId ?? basePositions.get(id)?.spaceId; if (s) actsIn.add(s) }
    for (const id of changed.teams) { const s = teams.get(id)?.spaceId; if (s) actsIn.add(s) }
    for (const { spaceId, memberId, why } of arrivals) {
        const key = `${spaceId}/${memberId}`
        if (joined.has(key)) continue
        joined.add(key)
        const fresh = isRef(spaceId)
        // Whoever applies the batch is the first member of a channel it makes, and already in every channel it acts in (CONTRACT.md, Who may).
        if (memberId === ctx.selfId && applies && (fresh || actsIn.has(spaceId))) continue
        if (!fresh && ctx.inSpace?.(spaceId, memberId) === true) continue
        const known = fresh || ctx.inSpace?.(spaceId, memberId) === false
        joins.push(`${who(memberId)} ${memberId === ctx.selfId ? 'join' : 'joins'} ${channelName(spaceId)} ${why}${known ? '' : ', if not in it already'}.`)
    }
    section('Who joins which channel', joins)

    // --- who is told ------------------------------------------------------------------------------
    const told: string[] = []
    for (const [spaceId, holders] of seated) {
        const others = holders.filter((id) => !(applies && id === ctx.selfId))
        const agents = others.filter((id) => ctx.members.get(id)?.kind === 'agent')
        const people = others.filter((id) => !agents.includes(id))
        const bits: string[] = []
        if (others.length > 0) bits.push(agents.length === 0
            ? `One message in ${channelName(spaceId)} tells ${named(others)}.`
            : `One message in ${channelName(spaceId)} names ${named(others)}${people.length > 0 ? `, and notifies ${named(people)}` : ''}.`)
        if (agents.length > 0) bits.push(`It does not start ${named(agents)}: ${agents.length === 1 ? 'an agent starts' : 'agents start'} when someone gives ${agents.length === 1 ? 'it' : 'them'} a task or mentions ${agents.length === 1 ? 'it' : 'them'}.`)
        if (!isRef(spaceId)) bits.push(`Any open tasks ${holders.length === 1 ? `${named(holders)} already ${holders[0] === ctx.selfId ? 'have' : 'has'}` : 'they already have'} in ${channelName(spaceId)} follow the role.`)
        if (bits.length > 0) told.push(bits.join(' '))
    }
    if (told.length > 0 && !applies) told.push('Whoever applies this is not told of a role they take themselves.')
    section('Who is told', told)

    // --- positions that change hands, and that move -----------------------------------------------
    const hands: string[] = []
    const moves: string[] = []
    for (const p of draft.positions) {
        const was = basePositions.get(p.id)
        if (!was) continue
        // A report moved up only because its manager is removed is said with the removal.
        const implied = was.reportsTo !== undefined && !positions.has(was.reportsTo)
        if (managerMoved(p, was) && !implied) {
            const under = positionsBelow(draft.positions, p.id).length
            const bits = [`${p.title}${p.holder ? ` (${who(p.holder)})` : ''} now reports to ${p.reportsTo === undefined ? 'no one, at the top of the chart' : titleOf(p.reportsTo)}${under > 0 ? `, with the ${under} under it` : ''}.`]
            if (was.spaceId !== p.spaceId) {
                bits.push(`It moves from ${channelName(was.spaceId)} to ${channelName(p.spaceId)}${under > 0 ? ' with what moves with it' : ''}${was.manual && p.manualSpec === undefined ? `; its manual ${was.manual.path} is copied there` : ''}.`)
                if (was.liveTasks > 0) bits.push(`Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'stays' : 'stay'} in ${channelName(was.spaceId)}, with whoever has ${was.liveTasks === 1 ? 'it' : 'them'}, and no longer ${was.liveTasks === 1 ? 'follows' : 'follow'} the role.`)
            }
            moves.push(bits.join(' '))
        }
        if (p.holder !== was.holder) {
            const tasks = was.liveTasks === 0 || was.spaceId !== p.spaceId ? '' : p.holder
                ? ` ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'follows' : 'follow'} the role to them.`
                : ` Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'waits' : 'wait'}, unassigned, for the next holder.`
            hands.push(`${p.title}: ${was.holder ? who(was.holder) : 'no one'} → ${p.holder ? who(p.holder) : 'no one'}.${tasks}`)
        }
    }
    section('Who replaces whom', hands)
    section('Who moves', moves)

    // --- positions made -------------------------------------------------------------------------
    const byManager = new Map<string, DraftPosition[]>()
    for (const p of draft.positions) if (p.origin === 'new') byManager.set(p.reportsTo ?? '', [...(byManager.get(p.reportsTo ?? '') ?? []), p])
    const makes: string[] = []
    for (const [manager, made] of byManager) {
        const titles = new Map<string, { n: number; holders: string[] }>()
        for (const p of made) {
            const at = titles.get(p.title) ?? { n: 0, holders: [] }
            at.n += 1
            if (p.holder) at.holders.push(who(p.holder))
            titles.set(p.title, at)
        }
        const words = [...titles].map(([title, at]) => `${title}${at.n > 1 ? ` × ${at.n}` : ''}${at.holders.length > 0 ? ` (${at.holders.join(', ')})` : ''}`)
        makes.push(`${manager ? `Reporting to ${titleOf(manager)}` : 'At the top of the chart'}: ${words.join(', ')}.`)
    }
    section('New on the chart', makes)

    // --- manuals written -------------------------------------------------------------------------
    const manuals = new Set<string>()
    for (const p of draft.positions) {
        const spec = p.manualSpec
        if (spec && 'content' in spec) manuals.add(`${spec.path} in ${channelName(p.spaceId)}`)
    }
    section('Manuals written', manuals.size > 6 ? [`${manuals.size} manuals, one for each job, as files in their channels. A file already at that path is used as it is.`] : [...manuals].map((m) => `${m}, unless a file is already at that path.`))

    // --- other changes ---------------------------------------------------------------------------
    const other: string[] = []
    for (const t of draft.teams) {
        const was = baseTeams.get(t.id)
        if (!was) continue
        if (t.name !== was.name) {
            other.push(t.spaceName !== was.spaceName && t.spaceId === was.spaceId
                ? `${was.name} is renamed ${t.name}, and so is its channel #${was.spaceName}.`
                : `${was.name} is renamed ${t.name}. Its channel ${channelName(t.spaceId)} keeps its name.`)
        }
        if ((t.purpose ?? null) !== (was.purpose ?? null)) other.push(t.purpose ? `What ${t.name} is for changes.` : `What ${t.name} is for is cleared.`)
    }
    for (const p of draft.positions) {
        const was = basePositions.get(p.id)
        if (was && p.title !== was.title) other.push(`${was.title} is renamed ${p.title}.`)
    }
    section('Other changes', other)

    // --- what comes off -----------------------------------------------------------------------------
    const off: string[] = []
    for (const was of chart.teams) {
        if (teams.has(was.id)) continue
        off.push(`${was.name} is unnamed: its people join the team above, or the default team. Its channel #${was.spaceName}, with its messages, files and tasks, stays.`)
    }
    for (const was of chart.positions) {
        if (positions.has(was.id)) continue
        const reports = chart.positions.filter((p) => p.reportsTo === was.id && positions.has(p.id)).length
        const stays = was.liveTasks === 1 ? 'stays' : 'stay'
        off.push(`${was.title} is removed.${reports > 0 ? ` Its ${reports} ${reports === 1 ? 'report' : 'reports'} now report to ${was.reportsTo ? titleOf(was.reportsTo) : 'no one, at the top of the chart'}.` : ''}${was.liveTasks === 0 ? '' : was.holder ? ` Its ${tasksWords(was.liveTasks)} ${stays} with ${who(was.holder)}.` : ` Its ${tasksWords(was.liveTasks)} ${stays} in ${channelName(was.spaceId)}, unassigned.`}`)
    }
    section('Taken off the chart', off)
    return sections
}

// --- undoing a batch that was applied --------------------------------------------------------

/** What applied a gesture: the chart before it, the draft its batch was written from, and Harbor's answer. */
export interface AppliedGesture {
    before: Chart
    /** The draft the batch was written from: what it made goes by its `new:<name>`. */
    draft: DraftChart
    /** The chart Harbor answered with, after the batch. */
    after: Chart
    /** The id Harbor gave each `new:<name>` (spaces.SpacesChartApplied `created`). */
    created: { positions: Record<string, string>; teams: Record<string, string> }
}

/**
 * The batch that undoes an applied one (2026-12-02, Arjun: the chart is
 * edited in place, and each small act has Undo). It is the pen again: the
 * chart as it came back, with what the gesture touched put back as it was,
 * diffed into changes. Only what the gesture changed is put back, so a change
 * someone else made meanwhile is left alone. What it made is removed (it has
 * an id now, `created`); what it removed is made again, with new ids, since
 * Harbor cannot bring back an id. Membership a batch gave, manuals it copied
 * and tasks it moved stay as they are: undo puts the chart back, not
 * everything applying it did.
 */
export function inverseChartOps(applied: AppliedGesture): ChartOp[] {
    const { before, after, created } = applied
    const real = (id: string): string => created.positions[id] ?? created.teams[id] ?? id
    const changed = changedIn(before, applied.draft)
    const touchedPositions = new Set([...changed.positions].map(real))
    const touchedTeams = new Set([...changed.teams].map(real))
    const beforePositions = new Map(before.positions.map((p) => [p.id, p]))
    const afterPositions = new Map(after.positions.map((p) => [p.id, p]))
    const beforeTeams = new Map(before.teams.map((t) => [t.id, t]))
    const afterTeams = new Map(after.teams.map((t) => [t.id, t]))
    const target = toDraft(after)
    const taken = new Set<string>()
    const fresh = (stem: string): string => {
        const id = freshRef((ref) => taken.has(ref), stem)
        taken.add(id)
        return id
    }
    // What is made again goes by a new name in the batch.
    const remade = new Map<string, string>()
    for (const id of touchedPositions) if (beforePositions.has(id) && !afterPositions.has(id)) remade.set(id, fresh('u'))
    const idOf = (id: string | undefined): string | undefined => (id === undefined ? undefined : remade.get(id) ?? id)

    let positions = target.positions
    for (const id of touchedPositions) {
        const was = beforePositions.get(id)
        const now = afterPositions.get(id)
        const up = idOf(was?.reportsTo)
        if (!was && now) positions = positions.filter((p) => p.id !== id)
        else if (was && !now) {
            const { manual: _manual, current: _current, reportsTo: _up, teamId: _t, spaceId: _s, ...rest } = was
            // A manual is a file in the channel, which a removed position leaves where it was.
            positions = [...positions, { ...rest, id: remade.get(id)!, origin: 'new', ...(up ? { reportsTo: up } : {}), ...(was.manual ? { manualSpec: { assetId: was.manual.assetId } } : {}) }]
        } else if (was && now) {
            const { holder: _holder, reportsTo: _up, reportsToHidden: _hidden, ...rest } = now
            positions = positions.map((p) => (p.id !== id ? p : { ...rest, origin: 'chart', title: was.title, ...(was.holder ? { holder: was.holder } : {}), ...(up ? { reportsTo: up } : {}), ...(was.reportsToHidden ? { reportsToHidden: true } : {}) }))
        }
    }
    let teams = target.teams
    for (const id of touchedTeams) {
        const was = beforeTeams.get(id)
        const now = afterTeams.get(id)
        if (!was && now) teams = teams.filter((t) => t.id !== id)
        else if (was && !now) {
            // Named again in the space it had, which stays when a name is taken off.
            teams = [...teams, { ...was, id: fresh('ut'), headId: idOf(was.headId)!, origin: 'new' }]
        } else if (was && now) {
            const { purpose: _p, dri: _d, ...rest } = now
            teams = teams.map((t) => (t.id !== id ? t : { ...rest, origin: 'chart', name: was.name, spaceId: was.spaceId, spaceName: was.spaceName, ...(was.purpose ? { purpose: was.purpose } : {}) }))
        }
    }
    return diffChartOps(after, settle({ ...target, positions, teams }))
}

/**
 * Whether a batch is one to ask about before it is applied in place
 * (2026-12-02): it removes a position, moves one with everything under it,
 * moves a team to another channel, or takes a team's name off, each of which
 * moves people, manuals or tasks between channels that Undo does not move back.
 */
export function isBigChange(ops: readonly ChartOp[]): boolean {
    return ops.some((op) => (op.op === 'remove_position' && !isRef(op.position))
        || (op.op === 'update_position' && op.reportsTo !== undefined)
        || (op.op === 'update_team' && op.space !== undefined)
        || (op.op === 'unname_team' && !isRef(op.team)))
}

/**
 * Whether a gesture's batch is one to ask about before it is applied in place
 * (2026-12-03): a big change (`isBigChange`), except a box with no one under
 * it reconnected within its channel, which only changes whom it reports to.
 * Moving a box with others under it, or into another channel, moves people,
 * manuals or tasks with it, and still asks.
 */
export function needsConfirm(chart: Chart, draft: DraftChart, ops: readonly ChartOp[]): boolean {
    if (!isBigChange(ops)) return false
    return ops.some((op) => {
        if (op.op !== 'update_position' || op.reportsTo === undefined) return isBigChange([op])
        const was = chart.positions.find((p) => p.id === op.position)
        const now = draft.positions.find((p) => p.id === op.position)
        if (!was || !now) return true
        return chart.positions.some((p) => p.reportsTo === was.id) || was.spaceId !== now.spaceId
    })
}

/**
 * What a batch adds up to, in the chart's own words (2026-12-03: no
 * "position" in the app): "2 people or agents added, 1 team and 1 change".
 */
export function chartOpsWords(ops: readonly ChartOp[]): string {
    const n = spaces.summarizeChartOps(ops)
    const parts = [
        ...(n.positions > 0 ? [`${n.positions} ${n.positions === 1 ? 'box' : 'boxes'} added`] : []),
        ...(n.teams > 0 ? [`${n.teams} ${n.teams === 1 ? 'team' : 'teams'}`] : []),
        ...(n.changes > 0 ? [`${n.changes} ${n.changes === 1 ? 'change' : 'changes'}`] : []),
        ...(n.removals > 0 ? [`${n.removals} ${n.removals === 1 ? 'removal' : 'removals'}`] : []),
    ]
    if (parts.length <= 1) return parts[0] ?? 'no changes'
    return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

// --- the draft's history -------------------------------------------------------------------------

/** A draft with its undo and redo: each entry is the whole batch at that point. */
export interface DraftHistory {
    ops: ChartOp[]
    past: ChartOp[][]
    future: ChartOp[][]
}

export const emptyHistory = (ops: ChartOp[] = []): DraftHistory => ({ ops, past: [], future: [] })

/** A new batch after a gesture. One that changed nothing leaves the history alone. */
export function pushHistory(history: DraftHistory, ops: ChartOp[]): DraftHistory {
    if (JSON.stringify(ops) === JSON.stringify(history.ops)) return history
    return { ops, past: [...history.past, history.ops].slice(-100), future: [] }
}

export function undoHistory(history: DraftHistory): DraftHistory {
    const last = history.past.at(-1)
    if (!last) return history
    return { ops: last, past: history.past.slice(0, -1), future: [history.ops, ...history.future] }
}

export function redoHistory(history: DraftHistory): DraftHistory {
    const [next, ...rest] = history.future
    if (!next) return history
    return { ops: next, past: [...history.past, history.ops], future: rest }
}

// --- the draft a member has open ----------------------------------------------------------------
//
// One draft per org, kept for the session and not on disk: a member can leave
// the chart to read a space and come back to what they were drafting, and a
// proposal's card opens the chart on its changes by starting one here. A
// relaunch starts clean, since the chart may have moved under a draft kept
// longer than that.

export interface DraftSession {
    history: DraftHistory
    /** The proposal these changes came from, sent back with whatever is applied so its card says so. */
    proposal?: spaces.ChartProposal
}

const sessions = new Map<string, DraftSession>()
const sessionListeners = new Set<() => void>()

function setSession(orgId: string, session: DraftSession | null): void {
    if (session) sessions.set(orgId, session)
    else sessions.delete(orgId)
    for (const l of sessionListeners) l()
}

/** Open a draft on these changes: none for a blank one, a template's, or a proposal's. Replaces the draft there was. */
export function startDraft(orgId: string, ops: spaces.ChartOp[] = [], proposal?: spaces.ChartProposal): void {
    setSession(orgId, { history: emptyHistory(ops), ...(proposal ? { proposal } : {}) })
}

export function changeDraft(orgId: string, change: (history: DraftHistory) => DraftHistory): void {
    const session = sessions.get(orgId)
    if (!session) return
    const history = change(session.history)
    if (history !== session.history) setSession(orgId, { ...session, history })
}

/** Close the draft: applied, proposed or discarded. */
export function endDraft(orgId: string): void {
    if (sessions.has(orgId)) setSession(orgId, null)
}

export function getDraftSession(orgId: string): DraftSession | null {
    return sessions.get(orgId) ?? null
}

/** The draft this member has open on an org's chart, or null while they are only reading it. */
export function useDraftSession(orgId: string | null | undefined): DraftSession | null {
    return useSyncExternalStore(
        (listener) => { sessionListeners.add(listener); return () => { sessionListeners.delete(listener) } },
        () => (orgId ? sessions.get(orgId) ?? null : null),
    )
}

/** Forget every draft: tests, and nothing else. */
export function resetDraftSessions(): void {
    sessions.clear()
}
