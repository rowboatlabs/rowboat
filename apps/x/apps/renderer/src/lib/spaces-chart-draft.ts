import { useSyncExternalStore } from 'react'
import { spaces } from '@x/shared'
import { leadsPodOrAbove } from '@/lib/spaces-chart'

// A draft of chart changes (2026-12-01, "pods, org charts and tasks"; harbor
// spec §7 The org chart). The chart changes one way, a batch of `ChartOp`s
// applied all or none, so a draft IS that batch: the list of changes the
// canvas has gathered, a proposal under review, or a template. Nothing here
// talks to Harbor.
//
// Two functions carry the draft. `applyChartOps` is the lens: the chart as it
// would stand with the changes applied, which is what the canvas draws.
// `diffChartOps` is the pen: the changes that take the chart to a drafted
// one. A gesture is lens, a small edit, pen. That keeps the batch what Harbor
// accepts without each gesture knowing the rules of a batch: a pod or a
// position the draft made is changed by rewriting the change that makes it,
// a position has one change however often it was touched, and a pod is made
// before the pods under it. Harbor also lets a later change name what an
// earlier one made (a `new:<name>`, a new pod's lead included, since
// 2026-12-01); the pen uses that for the one thing rewriting cannot say: the
// lead a pod is made with, when the draft removes it or sends it elsewhere.
//
// Harbor is the judge of a batch. `draftProblems` only marks what the app can
// already see is wrong, and `reviewDraft` says in words what a batch will do
// to spaces, members and tasks, from what the chart read carries.
//
// A pod points at its channel (2026-12-02, Arjun: "by default each pod is a
// separate autonomous channel, but the user can change that so pods share
// the same channel"). A drafted pod is keyed by its id, which for a pod the
// draft makes is its `new:<name>`; its `spaceId` is its channel: a space
// that exists, or the `new:<name>` of the pod whose new channel it is (its
// own, for a pod with a channel of its own). That is the batch's own way of
// naming a new pod's channel (`space: 'new:<ref>'`), so the pen writes it
// as it stands. Whatever is said of spaces (who joins, where a manual is,
// whether a member must be in it first) is said of the channel, never the pod.

type Chart = spaces.Chart
type ChartOp = spaces.ChartOp
type ManualSpec = spaces.ManualSpec
type Member = spaces.Member

/**
 * A pod as drafted. Its `id` is the `new:<name>` of one the draft makes, and
 * its `spaceId` the channel: a space, or the `new:<name>` of the pod whose
 * new channel it is. A pod the draft puts in an existing space (`adopted`,
 * from `adopt_space`) has a `new:<name>` worked out from the space, since
 * the batch gives it none; the pen names it only if a later change has to.
 */
export interface DraftPod extends spaces.Pod {
    origin: 'chart' | 'new' | 'adopted'
}

const isRef = (id: string): boolean => id.startsWith('new:')
/** Whether a drafted pod makes a channel of its own: the batch makes a space for it. */
export const ownsChannel = (pod: Pick<DraftPod, 'id' | 'spaceId' | 'origin'>): boolean => pod.origin === 'new' && pod.spaceId === pod.id

/**
 * A position as drafted. Its id is the position's, the `new:<name>` of one
 * the draft makes, or `lead:<pod>` for the lead a new pod is made with
 * (`made-with`): that one is part of the change that makes its pod, and is
 * given a name in the batch only when a later change has to point at it.
 */
export interface DraftPosition extends spaces.Position {
    origin: 'chart' | 'new' | 'made-with'
    /** A manual the draft sets: a file to use or to write. null clears it. */
    manualSpec?: ManualSpec | null
}

export interface DraftChart {
    pods: DraftPod[]
    positions: DraftPosition[]
}

/** A change the lens could not apply, with why: it names something this reader's chart does not have. */
export interface SkippedOp {
    index: number
    op: ChartOp
    why: string
}

/** What the lens needs to know of spaces no pod on the chart is in yet: for `adopt_space`, and a pod put in or moved to a space (2026-12-02). */
export type SpaceFacts = ReadonlyMap<string, { name: string; visibility: spaces.Pod['visibility']; archived?: boolean; autonomous?: boolean; dri?: string }>

/** A channel as a pod carries it: the space's name and settings, read with it. */
type Channel = Pick<spaces.Pod, 'spaceId' | 'spaceName' | 'visibility' | 'archived' | 'autonomous' | 'dri'>

const channelFields = (from: Channel): Channel => ({
    spaceId: from.spaceId, spaceName: from.spaceName, visibility: from.visibility, archived: from.archived, autonomous: from.autonomous,
    ...(from.dri ? { dri: from.dri } : {}),
})

/** An existing space as a channel, from a pod already in it or from what the app knows of the space. */
function existingChannel(pods: Iterable<Pick<spaces.Pod, 'spaceId'> & Channel>, facts: SpaceFacts, spaceId: string): Channel | undefined {
    for (const pod of pods) if (pod.spaceId === spaceId) return channelFields(pod)
    const fact = facts.get(spaceId)
    if (!fact) return undefined
    return { spaceId, spaceName: fact.name, visibility: fact.visibility, archived: fact.archived === true, autonomous: fact.autonomous === true, ...(fact.dri ? { dri: fact.dri } : {}) }
}

/** The id a drafted pod in an existing space goes by: worked out from the space, so a batch reads back the same. */
function adoptedId(spaceId: string, taken: (id: string) => boolean): string {
    const stem = `a-${spaceId}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 36)
    let id = `new:${stem}`
    for (let n = 2; taken(id); n++) id = `new:${stem}-${n}`
    return id
}

/** The id of the lead position a new pod is made with. */
export const madeWithId = (podId: string): string => `lead:${podId}`
/** The pod a made-with lead was made with, from its id. */
const madeWithPod = (position: Pick<DraftPosition, 'id' | 'origin'>): string | undefined => (position.origin === 'made-with' ? position.id.slice('lead:'.length) : undefined)

/**
 * The name a batch gives the lead a pod is made with, when a later change
 * has to point at it. Worked out from the pod, so the same draft is always
 * written the same way; a `ChartRef` is 40 characters at most.
 */
function leadRefFor(podId: string, taken: ReadonlySet<string>): string {
    const stem = `lead-${podId.replace(/^new:/, '')}`.replace(/[^A-Za-z0-9_-]/g, '-').slice(0, 36)
    let ref = `new:${stem}`
    for (let n = 2; taken.has(ref); n++) ref = `new:${stem}-${n}`
    return ref
}
const pad = (n: number, width: number): string => String(n).padStart(width, '0')

/** Who a drafted pod or position is attributed to before Harbor has written it. Never sent. */
const DRAFTED = { memberId: 'draft', actingMode: 'direct' as const }

function toDraft(chart: Chart): DraftChart {
    return {
        pods: chart.pods.map((p) => ({ ...p, origin: 'chart' as const })),
        positions: chart.positions.map((p) => ({ ...p, origin: 'chart' as const })),
    }
}

/**
 * The chart as it would stand with these changes applied, following what
 * Harbor's own planning does with each (harbor core/chart.ts `plan`), but
 * for who may. A change that names something missing is skipped and
 * reported, never thrown: a draft outlives the chart it was made on.
 */
export function applyChartOps(chart: Chart, ops: readonly ChartOp[], facts: SpaceFacts = new Map()): { draft: DraftChart; skipped: SkippedOp[] } {
    const draft = toDraft(chart)
    const pods = new Map(draft.pods.map((p) => [p.id, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const skipped: SkippedOp[] = []
    /**
     * The channel a change names (harbor core/chart.ts `channelOf`): the new
     * channel of a pod made earlier in the batch, by its ref, which is that
     * pod's own channel (a pod that shares one passes it on), or a space.
     */
    const channelOf = (ref: string): Channel | string => {
        if (isRef(ref)) {
            const pod = pods.get(ref)
            return pod ? channelFields(pod) : `no pod ${ref} earlier in these changes`
        }
        return existingChannel(pods.values(), facts, ref) ?? 'a space you are not a member of'
    }
    // The names a batch gave the leads its pods were made with (`lead.ref`), for the later changes that point at them.
    const leadRefs = new Map<string, string>()
    const positionId = (ref: string): string => leadRefs.get(ref) ?? ref

    const makeLead = (podId: string, lead: { ref?: string; title?: string; holder?: string; manual?: ManualSpec } | undefined): void => {
        const id = madeWithId(podId)
        if (lead?.ref !== undefined) leadRefs.set(lead.ref, id)
        positions.set(id, {
            id, podId, title: lead?.title ?? 'Lead', lead: true, liveTasks: 0, origin: 'made-with',
            ...(lead?.holder ? { holder: lead.holder } : {}),
            ...(lead?.manual ? { manualSpec: lead.manual } : {}),
            createdBy: DRAFTED, createdAt: '',
        })
    }

    ops.forEach((op, index) => {
        const skip = (why: string): void => { skipped.push({ index, op, why }) }
        switch (op.op) {
            case 'create_pod': {
                if (pods.has(op.ref)) return skip(`${op.ref} is used twice`)
                if (op.lead?.ref !== undefined && (positions.has(op.lead.ref) || leadRefs.has(op.lead.ref))) return skip(`${op.lead.ref} is used twice`)
                if (op.parent !== undefined && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                let channel: Channel
                if (op.space !== undefined) {
                    // A shared channel is the space's own: who can find it and whether it is autonomous are set there (harbor refuses them here).
                    if (op.visibility !== undefined || op.autonomous !== undefined) return skip(`${op.name} shares a channel, so its visibility and autonomy are that space's`)
                    const found = channelOf(op.space)
                    if (typeof found === 'string') return skip(found)
                    channel = found
                } else {
                    // Its own new channel, open and autonomous unless asked otherwise. Its DRI is Harbor's to name when it is made.
                    channel = { spaceId: op.ref, spaceName: op.name, visibility: op.visibility ?? 'open', archived: false, autonomous: op.autonomous !== false }
                }
                pods.set(op.ref, {
                    id: op.ref, name: op.name, ...channel, liveTasks: 0, origin: 'new',
                    ...(op.purpose ? { purpose: op.purpose } : {}),
                    ...(op.parent ? { parent: op.parent } : {}),
                    createdBy: DRAFTED, createdAt: '',
                })
                makeLead(op.ref, op.lead)
                return
            }
            case 'adopt_space': {
                if (op.lead?.ref !== undefined && (positions.has(op.lead.ref) || leadRefs.has(op.lead.ref))) return skip(`${op.lead.ref} is used twice`)
                if (op.parent !== undefined && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                // A space may have other pods already (2026-12-02): this is one more, named after it.
                const channel = existingChannel(pods.values(), facts, op.spaceId)
                if (!channel) return skip('a space you are not a member of')
                const id = adoptedId(op.spaceId, (ref) => pods.has(ref) || positions.has(ref))
                pods.set(id, {
                    id, name: channel.spaceName, ...channel, liveTasks: 0, origin: 'adopted',
                    ...(op.purpose ? { purpose: op.purpose } : {}),
                    ...(op.parent ? { parent: op.parent } : {}),
                    createdBy: DRAFTED, createdAt: '',
                })
                makeLead(id, op.lead)
                return
            }
            case 'update_pod': {
                const pod = pods.get(op.pod)
                if (!pod) return skip(`no pod ${op.pod} on your chart`)
                if (op.parent !== undefined && op.parent !== null && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                const moved = op.space !== undefined ? channelOf(op.space) : undefined
                if (typeof moved === 'string') return skip(moved)
                const next: DraftPod = { ...pod, ...(moved ? channelFields(moved) : {}) }
                if (moved && !moved.dri) delete next.dri
                if (op.name !== undefined) next.name = op.name
                if (op.purpose !== undefined) {
                    if (op.purpose === null) delete next.purpose
                    else next.purpose = op.purpose
                }
                if (op.parent !== undefined) {
                    delete next.parentHidden
                    if (op.parent === null) delete next.parent
                    else next.parent = op.parent
                }
                pods.set(pod.id, next)
                return
            }
            case 'remove_pod': {
                if (!pods.has(op.pod)) return skip(`no pod ${op.pod} on your chart`)
                for (const position of [...positions.values()]) if (position.podId === op.pod) positions.delete(position.id)
                pods.delete(op.pod)
                return
            }
            case 'create_position': {
                if (!pods.has(op.pod)) return skip(`no pod ${op.pod} on your chart`)
                const count = op.count ?? 1
                for (let i = 0; i < count; i++) {
                    // A position made without a name still needs one here, to be drawn and edited: its place in the batch, which is the same every time the batch is read.
                    let id = op.ref ?? `new:p${pad(index, 3)}-${pad(i, 2)}`
                    while (op.ref === undefined && positions.has(id)) id = `${id}x`
                    if (positions.has(id) || leadRefs.has(id)) { skip(`${id} is used twice`); break }
                    positions.set(id, {
                        id, podId: op.pod, title: op.title, lead: false, liveTasks: 0, origin: 'new',
                        ...(op.holder && count === 1 ? { holder: op.holder } : {}),
                        ...(op.manual ? { manualSpec: op.manual } : {}),
                        createdBy: DRAFTED, createdAt: '',
                    })
                }
                return
            }
            case 'update_position': {
                const position = positions.get(positionId(op.position))
                if (!position) return skip(`no position ${op.position} on your chart`)
                if (op.pod !== undefined && !pods.has(op.pod)) return skip(`no pod ${op.pod} on your chart`)
                const next: DraftPosition = { ...position }
                if (op.title !== undefined) next.title = op.title
                if (op.holder !== undefined) {
                    if (op.holder === null) delete next.holder
                    else next.holder = op.holder
                }
                if (op.manual !== undefined) next.manualSpec = op.manual
                if (op.pod !== undefined && op.pod !== next.podId) {
                    next.podId = op.pod
                    // It leads the pod it was in, not the one it goes to.
                    next.lead = false
                }
                if (op.lead) {
                    for (const other of positions.values()) if (other.podId === next.podId && other.lead && other.id !== next.id) positions.set(other.id, { ...other, lead: false })
                    next.lead = true
                }
                positions.set(next.id, next)
                return
            }
            case 'remove_position': {
                if (!positions.delete(positionId(op.position))) skip(`no position ${op.position} on your chart`)
                return
            }
        }
    })
    // What a channel is called once the batch is applied (harbor core/chart.ts): a new one after the pod it was made
    // for, and one that exists after a pod renamed in it, when that pod is the only one there.
    const base = new Map(chart.pods.map((p) => [p.id, p]))
    for (const pod of pods.values()) {
        if (isRef(pod.spaceId)) {
            const owner = pods.get(pod.spaceId)
            if (owner && owner.spaceId === owner.id) pod.spaceName = owner.name
            continue
        }
        const was = base.get(pod.id)
        if (!was || was.name === pod.name || pod.spaceId !== was.spaceId) continue
        if ([...pods.values()].some((p) => p.spaceId === pod.spaceId && p.id !== pod.id)) continue
        for (const p of pods.values()) if (p.spaceId === pod.spaceId) p.spaceName = pod.name
    }
    return { draft: { pods: [...pods.values()], positions: [...positions.values()] }, skipped }
}

/** The manual a drafted position carries into the batch that makes it. */
function manualOf(position: DraftPosition): ManualSpec | undefined {
    return position.manualSpec ?? undefined
}

/**
 * The changes that take the chart to the draft, in the order a batch needs:
 * pods made (each after the pod it is under and the pod whose new channel it
 * shares), positions made, pods changed, positions changed, then what is
 * removed. Every position made is named, so the same draft always reads back
 * with the same ids.
 */
export function diffChartOps(chart: Chart, draft: DraftChart): ChartOp[] {
    const ops: ChartOp[] = []
    const basePods = new Map(chart.pods.map((p) => [p.id, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Map(draft.pods.map((p) => [p.id, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))

    // --- pods made, each after the pod it is under and the one whose channel it shares ---
    const made = draft.pods.filter((p) => p.origin !== 'chart')
    const placed = new Set<string>()
    const order: DraftPod[] = []
    const waitsOn = (id: string | undefined): boolean => {
        const pod = id !== undefined ? pods.get(id) : undefined
        return pod !== undefined && pod.origin !== 'chart' && !placed.has(pod.id)
    }
    for (let round = 0; order.length < made.length && round <= made.length; round++) {
        for (const pod of made) {
            if (placed.has(pod.id)) continue
            if (waitsOn(pod.parent) || (pod.spaceId !== pod.id && waitsOn(pod.spaceId))) continue
            placed.add(pod.id)
            order.push(pod)
        }
    }
    // Pods under each other in a ring cannot be ordered: they go as they are, and Harbor says why not.
    for (const pod of made) if (!placed.has(pod.id)) order.push(pod)
    // Every pod is made with a lead position. It is part of the change that makes the pod, and is named there only
    // when the draft did to it what rewriting that change cannot say: removed it, or sent it to another pod.
    const names = new Set([...draft.pods.map((p) => p.id), ...draft.positions.map((p) => p.id)].filter(isRef))
    /** Pods in a space that exists, made with `adopt_space`: the batch gives them no ref, so one a later change names is made with `create_pod` in that space instead. */
    const adopted: Array<{ at: number; pod: DraftPod }> = []
    const nameLead = (podId: string): string => {
        const ref = leadRefFor(podId, names)
        names.add(ref)
        return ref
    }
    const droppedLeads: string[] = []
    const movedLeads: Array<{ ref: string; position: DraftPosition }> = []
    for (const pod of order) {
        const madeWith = positions.get(madeWithId(pod.id))
        const here = madeWith !== undefined && madeWith.podId === pod.id
        const ref = here ? undefined : nameLead(pod.id)
        const manual = madeWith ? manualOf(madeWith) : undefined
        const lead = madeWith
            ? { ...(ref ? { ref } : {}), title: madeWith.title, ...(madeWith.holder ? { holder: madeWith.holder } : {}), ...(manual ? { manual } : {}) }
            : { ref: ref! }
        if (ref && !madeWith) droppedLeads.push(ref)
        else if (ref && madeWith && pods.has(madeWith.podId)) movedLeads.push({ ref, position: madeWith })
        const shared = { ...(pod.purpose ? { purpose: pod.purpose } : {}), ...(pod.parent ? { parent: pod.parent } : {}), lead }
        if (pod.origin === 'adopted') {
            adopted.push({ at: ops.length, pod })
            ops.push({ op: 'adopt_space', spaceId: pod.spaceId, ...shared })
        } else if (ownsChannel(pod)) {
            ops.push({ op: 'create_pod', ref: pod.id, name: pod.name, visibility: pod.visibility, ...(pod.autonomous ? {} : { autonomous: false as const }), ...shared })
        } else {
            // A channel shared (2026-12-02): a space, or a new pod's channel by that pod's ref. Its visibility and autonomy are the space's.
            ops.push({ op: 'create_pod', ref: pod.id, name: pod.name, space: pod.spaceId, ...shared })
        }
    }

    // --- positions made ----------------------------------------------------------------
    const newLeads: string[] = []
    for (const position of draft.positions) {
        if (position.origin === 'chart' || !pods.has(position.podId)) continue
        // A lead whose own pod the draft dropped after sending it elsewhere is a position made where it now is.
        const home = madeWithPod(position)
        if (home !== undefined && pods.has(home)) continue
        const ref = home !== undefined ? nameLead(home) : position.id
        const manual = manualOf(position)
        ops.push({ op: 'create_position', ref, pod: position.podId, title: position.title, ...(position.holder ? { holder: position.holder } : {}), ...(manual ? { manual } : {}) })
        if (position.lead) newLeads.push(ref)
    }

    // --- pods changed ------------------------------------------------------------------
    for (const pod of draft.pods) {
        const was = basePods.get(pod.id)
        if (pod.origin !== 'chart' || !was) continue
        const reparented = pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)
        const rechanneled = pod.spaceId !== was.spaceId
        if (pod.name === was.name && (pod.purpose ?? null) === (was.purpose ?? null) && !reparented && !rechanneled) continue
        ops.push({
            op: 'update_pod', pod: pod.id,
            ...(pod.name !== was.name ? { name: pod.name } : {}),
            ...((pod.purpose ?? null) !== (was.purpose ?? null) ? { purpose: pod.purpose ?? null } : {}),
            ...(reparented ? { parent: pod.parent ?? null } : {}),
            ...(rechanneled ? { space: pod.spaceId } : {}),
        })
    }

    // --- positions changed -------------------------------------------------------------
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (position.origin !== 'chart' || !was) continue
        const moved = position.podId !== was.podId
        const leads = position.lead && (!was.lead || moved)
        const retitled = position.title !== was.title
        const rehanded = (position.holder ?? null) !== (was.holder ?? null)
        if (!moved && !leads && !retitled && !rehanded && position.manualSpec === undefined) continue
        ops.push({
            op: 'update_position', position: position.id,
            ...(retitled ? { title: position.title } : {}),
            ...(rehanded ? { holder: position.holder ?? null } : {}),
            ...(position.manualSpec !== undefined ? { manual: position.manualSpec } : {}),
            ...(moved ? { pod: position.podId } : {}),
            ...(leads ? { lead: true as const } : {}),
        })
    }
    for (const { ref, position } of movedLeads) ops.push({ op: 'update_position', position: ref, pod: position.podId, ...(position.lead ? { lead: true as const } : {}) })
    for (const id of newLeads) ops.push({ op: 'update_position', position: id, lead: true })

    // --- what is removed: positions whose pod stays, then pods (their positions go with them) ---
    // A lead the pod was made with and the draft removed: Harbor never makes it (CONTRACT.md, Changing it).
    for (const ref of droppedLeads) ops.push({ op: 'remove_position', position: ref })
    for (const was of chart.positions) if (!positions.has(was.id) && pods.has(was.podId)) ops.push({ op: 'remove_position', position: was.id })
    for (const was of chart.pods) if (!pods.has(was.id)) ops.push({ op: 'remove_pod', pod: was.id })

    // A pod put in a space that a later change names, or that is not called what the space is, is made in it by name.
    const named = new Set<string>()
    for (const op of ops) {
        if ((op.op === 'create_pod' || op.op === 'adopt_space') && op.parent) named.add(op.parent)
        if (op.op === 'update_pod') { named.add(op.pod); if (op.parent) named.add(op.parent); if (op.space) named.add(op.space) }
        if (op.op === 'create_pod' && op.space) named.add(op.space)
        if (op.op === 'create_position' || op.op === 'remove_pod') named.add(op.pod)
        if (op.op === 'update_position' && op.pod) named.add(op.pod)
    }
    for (const { at, pod } of adopted) {
        const op = ops[at]
        if (op?.op !== 'adopt_space' || (!named.has(pod.id) && pod.name === pod.spaceName)) continue
        ops[at] = { op: 'create_pod', ref: pod.id, name: pod.name, space: op.spaceId, ...(op.purpose ? { purpose: op.purpose } : {}), ...(op.parent ? { parent: op.parent } : {}), ...(op.lead ? { lead: op.lead } : {}) }
    }
    return ops
}

// --- what a draft changes ------------------------------------------------------------------

const podChanged = (pod: DraftPod, was: spaces.Pod | undefined): boolean =>
    !was || pod.origin !== 'chart' || pod.name !== was.name || (pod.purpose ?? null) !== (was.purpose ?? null) || pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)
    || pod.spaceId !== was.spaceId
const positionChanged = (position: DraftPosition, was: spaces.Position | undefined): boolean =>
    !was || position.origin !== 'chart' || position.title !== was.title || position.holder !== was.holder || position.podId !== was.podId || position.lead !== was.lead || position.manualSpec !== undefined

/**
 * The pods a draft changes, as Harbor counts them (core/chart.ts, `plan.touched`):
 * a pod made, put on the chart, renamed, moved or removed, and a pod a
 * position is made in, changed in, removed from, or moved from or to. Harbor
 * checks its rules on these and on no others, and asks the member applying
 * the batch to be in the space of each one that already exists. A pod that
 * only gains a pod under it is not changed.
 */
export function touchedPods(chart: Chart, draft: DraftChart): Set<string> {
    const basePods = new Map(chart.pods.map((p) => [p.id, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Set(draft.pods.map((p) => p.id))
    const positions = new Set(draft.positions.map((p) => p.id))
    const touched = new Set<string>()
    for (const pod of draft.pods) if (podChanged(pod, basePods.get(pod.id))) touched.add(pod.id)
    for (const was of chart.pods) if (!pods.has(was.id)) touched.add(was.id)
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!positionChanged(position, was)) continue
        touched.add(position.podId)
        if (was) touched.add(was.podId)
    }
    for (const was of chart.positions) if (!positions.has(was.id)) touched.add(was.podId)
    return touched
}

// --- gestures ----------------------------------------------------------------------------
//
// Each takes a draft and answers the draft after it, or why it cannot be
// done. A refusal here is one Harbor would give too, said before the batch
// is sent, where the person is still looking at what they dragged. `note` is
// something the gesture did that the person did not ask for in so many words.

export type Gesture = { draft: DraftChart; id?: string; note?: string } | { refused: string }

const NEW_POD_NAME = 'new-pod'
const NEW_POSITION_TITLE = 'New position'

function freshRef(taken: (id: string) => boolean, stem: string): string {
    // Zero-padded, so positions made in a draft sort in the order they were made (`positionsIn` orders by id).
    for (let n = 1; ; n++) {
        const id = `new:${stem}${pad(n, 3)}`
        if (!taken(id)) return id
    }
}

const withPod = (draft: DraftChart, id: string, change: (pod: DraftPod) => DraftPod): DraftChart => ({ ...draft, pods: draft.pods.map((p) => (p.id === id ? change(p) : p)) })
const withPosition = (draft: DraftChart, id: string, change: (position: DraftPosition) => DraftPosition): DraftChart => ({ ...draft, positions: draft.positions.map((p) => (p.id === id ? change(p) : p)) })
const podOf = (draft: DraftChart, id: string): DraftPod | undefined => draft.pods.find((p) => p.id === id)
/** The channel a pod is in, in the draft: a space's id, or a new pod's ref. */
const spaceOfPod = (draft: DraftChart, podId: string): string | undefined => podOf(draft, podId)?.spaceId
const positionOf = (draft: DraftChart, id: string): DraftPosition | undefined => draft.positions.find((p) => p.id === id)

function changeable(pod: DraftPod | undefined): string | null {
    if (!pod) return 'That pod is not on the chart any more.'
    if (pod.archived) return `${pod.name} is archived: unarchive its space to change it.`
    return null
}

/**
 * A new pod, under `parent` or at the top, with the lead position every pod
 * is made with. Its name is ready to be typed over. The pod above may be
 * archived: a pod under it is not a change to it (harbor core/chart.ts,
 * create_pod names its parent without asking that it take writes).
 *
 * The lead is open unless `leadHolder` names who starts in it. The draft
 * names the person drafting for a top-level pod (2026-12-01, the UI pass):
 * the lead of a top-level pod must be a person, so with an open one every
 * pod dragged to the top of the chart began as "1 problem" before anything
 * was wrong with it. New pod's form has always started the same way.
 */
export function addPod(draft: DraftChart, parent?: string, leadHolder?: string): Gesture {
    if (parent !== undefined && !podOf(draft, parent)) return { refused: 'That pod is not on the chart any more.' }
    const id = freshRef((ref) => draft.pods.some((p) => p.id === ref || p.spaceId === ref), 'pod')
    // Its own channel, open and autonomous (2026-12-02): what Harbor makes for a pod the batch names no space for. "Share a channel with…" changes it.
    const pod: DraftPod = { id, name: NEW_POD_NAME, spaceId: id, spaceName: NEW_POD_NAME, visibility: 'open', archived: false, autonomous: true, liveTasks: 0, origin: 'new', ...(parent ? { parent } : {}), createdBy: DRAFTED, createdAt: '' }
    const lead: DraftPosition = { id: madeWithId(id), podId: id, title: 'Lead', lead: true, liveTasks: 0, origin: 'made-with', ...(leadHolder ? { holder: leadHolder } : {}), createdBy: DRAFTED, createdAt: '' }
    return { draft: { pods: [...draft.pods, pod], positions: [...draft.positions, lead] }, id }
}

/** A new position in a pod: open with a title to type, or filled when a member was dropped on the pod. */
export function addPosition(draft: DraftChart, podId: string, fields: { title?: string; holder?: string; manualSpec?: ManualSpec } = {}): Gesture {
    const no = changeable(podOf(draft, podId))
    if (no) return { refused: no }
    const id = freshRef((ref) => draft.positions.some((p) => p.id === ref), 'p')
    const position: DraftPosition = {
        id, podId, title: fields.title ?? NEW_POSITION_TITLE, lead: false, liveTasks: 0, origin: 'new',
        ...(fields.holder ? { holder: fields.holder } : {}),
        ...(fields.manualSpec ? { manualSpec: fields.manualSpec } : {}),
        createdBy: DRAFTED, createdAt: '',
    }
    return { draft: { ...draft, positions: [...draft.positions, position] }, id }
}

/**
 * Put a member in a position. A member who already holds another position in
 * the same pod swaps with whoever was here, since a member holds one position
 * in a pod; from anywhere else they take it, and whoever had it holds nothing.
 */
export function fillPosition(draft: DraftChart, positionId: string, memberId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    if (position.holder === memberId) return { draft, id: positionId }
    const theirs = draft.positions.find((p) => p.podId === position.podId && p.holder === memberId && p.id !== positionId)
    const set = (p: DraftPosition, holder: string | undefined): DraftPosition => {
        const { holder: _was, ...rest } = p
        return holder ? { ...rest, holder } : rest
    }
    let next = withPosition(draft, positionId, (p) => set(p, memberId))
    if (theirs) next = withPosition(next, theirs.id, (p) => set(p, position.holder))
    return { draft: next, id: positionId }
}

/** Empty a position: its tasks wait with it for the next holder. */
export function emptyPosition(draft: DraftChart, positionId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    return { draft: withPosition(draft, positionId, ({ holder: _holder, ...rest }) => rest), id: positionId }
}

export function renamePosition(draft: DraftChart, positionId: string, title: string): Gesture {
    const next = title.trim().slice(0, 120)
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    if (!next || next === position.title) return { draft, id: positionId }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    return { draft: withPosition(draft, positionId, (p) => ({ ...p, title: next })), id: positionId }
}

export function renamePod(draft: DraftChart, podId: string, name: string): Gesture {
    const next = name.trim().slice(0, 128)
    const pod = podOf(draft, podId)
    const no = changeable(pod)
    if (no || !pod) return { refused: no ?? '' }
    if (!next || next === pod.name) return { draft, id: podId }
    // A pod has its own name since 2026-12-02: one put in a space that exists may be called something else, and is then made in it by name.
    // Its channel follows when the draft makes it for this pod, or when this pod is the only one there (harbor renames it then).
    const alone = !draft.pods.some((p) => p.id !== pod.id && p.spaceId === pod.spaceId)
    const follows = ownsChannel(pod) || (pod.origin === 'chart' && alone)
    return { draft: { ...draft, pods: draft.pods.map((p) => (p.id === podId ? { ...p, name: next, ...(follows ? { spaceName: next } : {}) } : follows && p.spaceId === pod.spaceId ? { ...p, spaceName: next } : p)) }, id: podId }
}

/** What a pod is for; empty clears it. */
export function setPodPurpose(draft: DraftChart, podId: string, purpose: string): Gesture {
    const no = changeable(podOf(draft, podId))
    if (no) return { refused: no }
    const next = purpose.trim().slice(0, 1000)
    return { draft: withPod(draft, podId, ({ purpose: _purpose, ...rest }) => (next ? { ...rest, purpose: next } : rest)), id: podId }
}

/** Whether a new pod's own channel is open or private. A space that exists keeps its own; pods sharing the new one follow it. */
export function setPodVisibility(draft: DraftChart, podId: string, visibility: spaces.Pod['visibility']): Gesture {
    const pod = podOf(draft, podId)
    if (!pod || !ownsChannel(pod)) return { refused: 'Only a channel this draft makes can be set open or private here: a space that exists is changed in its settings.' }
    return { draft: { ...draft, pods: draft.pods.map((p) => (p.spaceId === pod.id ? { ...p, visibility } : p)) }, id: podId }
}

/**
 * Whether a new pod's own channel is autonomous (2026-12-02): it is unless
 * asked otherwise. A space that exists is made autonomous or regular in its
 * settings, and a chart edit never changes that, nor who its DRI is.
 */
export function setPodAutonomous(draft: DraftChart, podId: string, autonomous: boolean): Gesture {
    const pod = podOf(draft, podId)
    if (!pod || !ownsChannel(pod)) return { refused: 'Only a channel this draft makes can be made autonomous or regular here: a space that exists is changed in its settings.' }
    return { draft: { ...draft, pods: draft.pods.map((p) => (p.spaceId === pod.id ? { ...p, autonomous } : p)) }, id: podId }
}

/**
 * Put a pod in another channel (2026-12-02): an existing space, or the
 * channel of another pod (`shareChannel`). Its holders join it there when the
 * draft is applied, its manuals are copied, and its tasks stay where they
 * are. A pod whose new channel other pods in the draft share keeps it: they
 * would be left in a channel nothing makes.
 */
function rechannel(draft: DraftChart, podId: string, channel: Channel): Gesture {
    const pod = podOf(draft, podId)
    const no = changeable(pod)
    if (no || !pod) return { refused: no ?? '' }
    if (pod.spaceId === channel.spaceId) return { draft, id: podId }
    if (channel.archived) return { refused: `#${channel.spaceName} is archived: unarchive it to put a pod in it.` }
    if (ownsChannel(pod) && draft.pods.some((p) => p.id !== pod.id && p.spaceId === pod.id)) return { refused: `Other pods share #${pod.spaceName}, the channel this draft makes for ${pod.name}: move them first.` }
    return { draft: withPod(draft, podId, (p) => {
        // The DRI is the channel's: the one it moves to has its own, or none.
        const next: DraftPod = { ...p, ...channelFields(channel) }
        if (!channel.dri) delete next.dri
        return next
    }), id: podId }
}

/** Put a pod in the channel another pod is in, a new one included: "Share a channel with…". */
export function shareChannel(draft: DraftChart, podId: string, withPodId: string): Gesture {
    const other = podOf(draft, withPodId)
    if (!other) return { refused: 'That pod is not on the chart any more.' }
    return rechannel(draft, podId, channelFields(other))
}

/** Move a pod to a space that exists: "Move to channel…". `facts` says what the app knows of spaces no pod is in. */
export function moveToChannel(draft: DraftChart, podId: string, spaceId: string, facts: SpaceFacts): Gesture {
    const channel = existingChannel(draft.pods.filter((p) => !isRef(p.spaceId)), facts, spaceId)
    if (!channel) return { refused: 'That space is not one you are a member of.' }
    return rechannel(draft, podId, channel)
}

/** Move a position to another pod. It leads the pod it was in, not the one it goes to. */
export function movePosition(draft: DraftChart, positionId: string, podId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    if (position.podId === podId) return { draft, id: positionId }
    const no = changeable(podOf(draft, podId)) ?? changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    // While it leads the pod it was made with, it is that pod's: once another position leads, it moves like any other.
    if (position.origin === 'made-with' && position.lead) return { refused: 'This is the lead a new pod is made with: make another position its lead to move this one.' }
    // A manual named by its file is a file in the space the pod it was in has, and Harbor refuses one from another space;
    // a pod that shares that space can still name it (2026-12-02). A position on the chart needs nothing said: Harbor
    // copies its manual when it moves to another channel. One the draft made goes without.
    const fileElsewhere = position.manualSpec !== undefined && position.manualSpec !== null && 'assetId' in position.manualSpec
        && spaceOfPod(draft, position.podId) !== spaceOfPod(draft, podId)
    const moved = withPosition(draft, positionId, ({ manualSpec, ...rest }) => ({ ...rest, ...(manualSpec !== undefined && !fileElsewhere ? { manualSpec } : {}), podId, lead: false }))
    return { draft: moved, id: positionId, ...(fileElsewhere && position.origin !== 'chart' ? { note: `${position.title} moves without its manual: a manual is a file in one pod's space.` } : {}) }
}

/**
 * Another open position like this one, in the same pod or another. It takes
 * the title, and the manual when the batch can carry it: one the draft
 * writes travels anywhere, and a file is named only for the pod whose space
 * it is in (Harbor refuses a manual from another pod's space). `base` says
 * where a position on the chart has its file: the pod it is in on the chart,
 * which is not where the draft may have moved it. A copy that cannot take
 * the manual goes without, and says so.
 */
export function duplicatePosition(draft: DraftChart, base: Chart, positionId: string, podId?: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    const to = podId ?? position.podId
    const spec = position.manualSpec
    // A file is in a space, so it is named for any pod in that space (2026-12-02), and for no other.
    const space = spaceOfPod(draft, to)
    const basePod = base.positions.find((p) => p.id === positionId)?.podId
    const fileIn = basePod !== undefined ? base.pods.find((p) => p.id === basePod)?.spaceId : undefined
    const manualSpec = spec && 'content' in spec ? spec
        : spec && space === spaceOfPod(draft, position.podId) ? spec
        : spec === undefined && position.manual && space === fileIn ? { assetId: position.manual.assetId }
        : undefined
    const hadManual = (spec !== undefined && spec !== null) || (spec === undefined && position.manual !== undefined)
    const made = addPosition(draft, to, { title: position.title, ...(manualSpec ? { manualSpec } : {}) })
    if ('refused' in made || manualSpec || !hadManual) return made
    return { ...made, note: `The copy of ${position.title} has no manual: a manual is a file in one pod's space.` }
}

/** Would `podId` be under itself if it went under `parent`? */
function wouldLoop(draft: DraftChart, podId: string, parent: string): boolean {
    let up: string | undefined = parent
    for (let depth = 0; up !== undefined && depth <= 100; depth++) {
        if (up === podId) return true
        up = podOf(draft, up)?.parent
    }
    return false
}

/** Move a pod under another, or to the top when `parent` is undefined. */
export function movePod(draft: DraftChart, podId: string, parent: string | undefined): Gesture {
    const pod = podOf(draft, podId)
    const no = changeable(pod)
    if (no || !pod) return { refused: no ?? '' }
    if (parent === undefined) {
        if (pod.parent === undefined && !pod.parentHidden) return { draft, id: podId }
        return { draft: withPod(draft, podId, ({ parent: _parent, parentHidden: _hidden, ...rest }) => rest), id: podId }
    }
    if (pod.parent === parent) return { draft, id: podId }
    // The pod it goes under may be archived: only the pod that moves is changed.
    if (!podOf(draft, parent)) return { refused: 'That pod is not on the chart any more.' }
    if (wouldLoop(draft, podId, parent)) return { refused: `${pod.name} cannot be under itself.` }
    return { draft: withPod(draft, podId, ({ parentHidden: _hidden, ...rest }) => ({ ...rest, parent })), id: podId }
}

/**
 * Make a position its pod's lead. In a pod the draft makes, a position the
 * draft also made trades places with the lead the pod is made with: the two
 * are both new, so the change that makes the pod is rewritten and nothing is
 * left over; the id answered is where the position now is. A position that
 * already exists cannot trade places, so it takes the lead and the open lead
 * the pod was made with is removed in the same batch (Harbor names it by
 * `lead.ref`, 2026-12-01), leaving no empty "Lead" behind. One that was
 * filled keeps its holder and stays, as a position under the new lead.
 */
export function makeLead(draft: DraftChart, positionId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    if (position.lead) return { draft, id: positionId }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    const madeWith = positionOf(draft, madeWithId(position.podId))
    if (madeWith && madeWith.lead && position.origin === 'new') {
        const carry = (from: DraftPosition, onto: DraftPosition): DraftPosition => {
            const { title: _title, holder: _holder, manualSpec: _manual, ...rest } = onto
            return { ...rest, title: from.title, ...(from.holder ? { holder: from.holder } : {}), ...(from.manualSpec !== undefined ? { manualSpec: from.manualSpec } : {}) }
        }
        return {
            draft: { ...draft, positions: draft.positions.map((p) => (p.id === madeWith.id ? carry(position, madeWith) : p.id === position.id ? carry(madeWith, position) : p)) },
            id: madeWith.id,
        }
    }
    const emptySeat = madeWith && madeWith.lead && !madeWith.holder && madeWith.id !== positionId ? madeWith.id : undefined
    const positions = draft.positions.filter((p) => p.id !== emptySeat)
    return { draft: { ...draft, positions: positions.map((p) => (p.podId !== position.podId ? p : p.id === positionId ? { ...p, lead: true } : p.lead ? { ...p, lead: false } : p)) }, id: positionId }
}

export function removePosition(draft: DraftChart, positionId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { draft }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    if (position.lead) return { refused: 'A pod keeps one lead: make another position its lead first.' }
    return { draft: { ...draft, positions: draft.positions.filter((p) => p.id !== positionId) } }
}

/**
 * Take a pod off the chart (its space stays), or drop one the draft made.
 * Positions from other pods that the draft had moved into it go back where
 * the chart has them, so removing a pod never deletes a position by accident.
 * A dropped pod whose new channel others share hands it to the first of
 * them, so the channel is still made (2026-12-02).
 */
export function removePod(draft: DraftChart, base: Chart, podId: string): Gesture {
    const pod = podOf(draft, podId)
    if (!pod) return { draft }
    if (draft.pods.some((p) => p.parent === podId)) return { refused: `${pod.name} has pods under it: move or remove them first.` }
    const was = new Map(base.positions.map((p) => [p.id, p]))
    const stays = new Set(draft.pods.filter((p) => p.id !== podId).map((p) => p.id))
    const positions = draft.positions.flatMap((p): DraftPosition[] => {
        if (p.podId !== podId) return [p]
        const home = was.get(p.id)
        return home && home.podId !== podId && stays.has(home.podId) ? [{ ...p, podId: home.podId, lead: home.lead }] : []
    })
    const sharers = ownsChannel(pod) ? draft.pods.filter((p) => p.id !== podId && p.spaceId === podId) : []
    // Only a pod the draft makes can take a new channel as its own: one on the chart is moved to it by an earlier pod's ref.
    const heir = sharers.find((p) => p.origin === 'new')
    if (sharers.length > 0 && !heir) return { refused: `${sharers.map((p) => p.name).join(', ')} ${sharers.length === 1 ? 'moves' : 'move'} to the channel this draft makes for ${pod.name}: move ${sharers.length === 1 ? 'it' : 'them'} elsewhere first.` }
    const pods = draft.pods.filter((p) => p.id !== podId).map((p) => (heir && p.spaceId === podId ? { ...p, spaceId: heir.id, spaceName: heir.name } : p))
    return { draft: { pods, positions } }
}

// --- undoing a batch that was applied --------------------------------------------------------

/**
 * What applied a gesture: the changes it sent, as `diffChartOps` wrote them,
 * the draft they were written from, and what Harbor answered.
 */
export interface AppliedGesture {
    /** The chart before the batch. */
    before: Chart
    /** The draft the batch was written from: pods and positions it made go by their `new:<name>`. */
    draft: DraftChart
    /** The chart Harbor answered with, after the batch. */
    after: Chart
    /** The id Harbor gave each `new:<name>` (spaces.SpacesChartApplied `created`). */
    created: { pods: Record<string, string>; positions: Record<string, string> }
}

/**
 * The batch that undoes an applied one (2026-12-02, Arjun: the chart is
 * edited in place, and each small act has Undo). It is the pen again: the
 * chart as it came back, with what the gesture touched put back as it was,
 * diffed into changes. Only the pods the gesture changed (`touchedPods`, as
 * Harbor counts them) and their positions are put back, so a change someone
 * else made meanwhile is left alone. What the gesture made is removed (it has
 * an id now, `created`); what it removed is made again, in the channel it was
 * in, with new ids, since Harbor cannot bring back an id. Membership a batch
 * gave, manuals it copied and tasks it moved stay as they are: undo puts the
 * chart back, not everything applying it did.
 */
export function inverseChartOps(applied: AppliedGesture): ChartOp[] {
    const { before, after, created } = applied
    const realPod = (id: string): string => created.pods[id] ?? id
    const touched = new Set([...touchedPods(before, applied.draft)].map(realPod))
    const beforePods = new Map(before.pods.map((p) => [p.id, p]))
    const afterPods = new Map(after.pods.map((p) => [p.id, p]))
    const target = toDraft(after)
    const taken = new Set<string>()
    const fresh = (stem: string): string => {
        const id = freshRef((ref) => taken.has(ref), stem)
        taken.add(id)
        return id
    }
    // A pod made again goes by a new name in the batch, and so do the positions in it.
    const remade = new Map<string, string>()
    const podId = (id: string): string => remade.get(id) ?? id
    let pods = target.pods
    for (const id of touched) {
        const was = beforePods.get(id)
        const now = afterPods.get(id)
        if (!was && now) pods = pods.filter((p) => p.id !== id)
        else if (was && !now) {
            const ref = fresh('undo')
            remade.set(id, ref)
            const { parentHidden: _hidden, ...rest } = was
            pods = [...pods, { ...rest, id: ref, origin: 'new' }]
        } else if (was && now) {
            const { parent: _parent, purpose: _purpose, parentHidden: _hidden, dri: _dri, ...rest } = now
            pods = pods.map((p) => (p.id !== id ? p : {
                ...rest, origin: 'chart',
                name: was.name, spaceId: was.spaceId, spaceName: was.spaceName, visibility: was.visibility, archived: was.archived, autonomous: was.autonomous,
                ...(was.dri ? { dri: was.dri } : {}), ...(was.purpose ? { purpose: was.purpose } : {}), ...(was.parent ? { parent: was.parent } : {}), ...(was.parentHidden ? { parentHidden: true } : {}),
            }))
        }
    }
    // A pod made again under one that was made again: its parent goes by its new name too.
    pods = pods.map((p) => (p.parent !== undefined && remade.has(p.parent) ? { ...p, parent: remade.get(p.parent)! } : p))

    const beforePositions = new Map(before.positions.map((p) => [p.id, p]))
    const afterPositions = new Map(after.positions.map((p) => [p.id, p]))
    const inTouched = (p: spaces.Position | undefined): boolean => p !== undefined && touched.has(p.podId)
    let positions = target.positions
    for (const id of new Set([...beforePositions.keys(), ...afterPositions.keys()])) {
        const was = beforePositions.get(id)
        const now = afterPositions.get(id)
        if (!inTouched(was) && !inTouched(now)) continue
        if (!was && now) positions = positions.filter((p) => p.id !== id)
        else if (was && !now) {
            const home = podId(was.podId)
            // The lead of a pod made again is the lead it is made with.
            const lead = was.lead && home !== was.podId
            const { manual: _manual, current: _current, ...rest } = was
            positions = [...positions, {
                ...rest, id: lead ? madeWithId(home) : fresh('u'), podId: home, origin: lead ? 'made-with' : 'new',
                // A manual is a file in the channel, which a pod taken off the chart leaves where it was.
                ...(was.manual ? { manualSpec: { assetId: was.manual.assetId } } : {}),
            }]
        } else if (was && now) {
            const { holder: _holder, ...rest } = now
            positions = positions.map((p) => (p.id !== id ? p : { ...rest, origin: 'chart', title: was.title, lead: was.lead, podId: podId(was.podId), ...(was.holder ? { holder: was.holder } : {}) }))
        }
    }
    return diffChartOps(after, { pods, positions })
}

/**
 * Whether a batch is one to ask about before it is applied in place
 * (2026-12-02): it takes a pod off the chart, or moves a pod or a position,
 * which moves people, manuals or tasks between channels that Undo does not
 * move back.
 */
export function isBigChange(ops: readonly ChartOp[]): boolean {
    return ops.some((op) => (op.op === 'remove_pod' && !op.pod.startsWith('new:'))
        || (op.op === 'update_pod' && (op.parent !== undefined || op.space !== undefined))
        || (op.op === 'update_position' && op.pod !== undefined))
}

// --- what is pending ------------------------------------------------------------------------

/** The pods and positions the draft made or changed, for the canvas to mark. */
export function pendingIn(chart: Chart, draft: DraftChart): { pods: Set<string>; positions: Set<string> } {
    const basePods = new Map(chart.pods.map((p) => [p.id, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Set<string>()
    const positions = new Set<string>()
    for (const pod of draft.pods) if (podChanged(pod, basePods.get(pod.id))) pods.add(pod.id)
    for (const position of draft.positions) if (positionChanged(position, basePositions.get(position.id))) positions.add(position.id)
    return { pods, positions }
}

// --- problems the app can already see -------------------------------------------------------

export interface DraftProblem {
    text: string
    podId?: string
    positionIds?: string[]
    /** An open pod's space the member can join to clear the problem. */
    join?: { spaceId: string; name: string }
}

/**
 * What is wrong with a draft that the app can see without asking: the rules
 * Harbor checks on a batch (harbor core/chart.ts: "the chart the batch leaves
 * must still be a chart", an archived pod is not changed, and the member
 * applying it is in the space of every pod that already exists and that it
 * changes). They are checked on the pods the draft changes and no others, as
 * Harbor does: something already odd elsewhere on the chart is not this
 * draft's problem and does not get it refused. Harbor is still the judge; a
 * draft with none of these can be refused for what only it knows, and its
 * words are then shown.
 *
 * `memberOf` is the spaces this member is in, given when they would apply the
 * draft themselves; a member who proposes it need not be in the pods.
 */
export function draftProblems(
    chart: Chart,
    draft: DraftChart,
    members: ReadonlyMap<string, Pick<Member, 'kind' | 'displayName'>>,
    extra: { skipped?: readonly SkippedOp[]; opCount?: number; memberOf?: ReadonlySet<string> } = {},
): DraftProblem[] {
    const problems: DraftProblem[] = []
    const nameOf = (id: string): string => members.get(id)?.displayName ?? id
    const touched = touchedPods(chart, draft)
    const drafted = new Map(draft.pods.map((p) => [p.id, p]))
    // Changing a pod is an act in its channel (harbor policy.ts canChangePodIn): an admin too is in it first. It is the
    // channel the pod had on the chart that is asked, once for all the pods there. A pod the draft makes asks nothing of
    // a channel the draft makes too: whoever applies the batch is its first member.
    if (extra.memberOf) {
        const asked = new Set<string>()
        for (const was of chart.pods) {
            if (!touched.has(was.id) || extra.memberOf.has(was.spaceId) || asked.has(was.spaceId)) continue
            asked.add(was.spaceId)
            problems.push({
                text: `Join #${was.spaceName} first: changing a pod is an act in its channel.`,
                ...(drafted.has(was.id) ? { podId: was.id } : {}),
                ...(was.visibility === 'open' && !was.archived ? { join: { spaceId: was.spaceId, name: was.spaceName } } : {}),
            })
        }
        // A pod put in a space that exists, new to the chart or moved there, is put there by one of its members (harbor core/chart.ts channelOf, 2026-12-02).
        for (const pod of draft.pods) {
            if (isRef(pod.spaceId) || extra.memberOf.has(pod.spaceId) || asked.has(pod.spaceId)) continue
            const was = chart.pods.find((p) => p.id === pod.id)
            if (was && was.spaceId === pod.spaceId) continue
            asked.add(pod.spaceId)
            problems.push({
                text: `Join #${pod.spaceName} first: a pod is put in a channel by its members.`,
                podId: pod.id,
                ...(pod.visibility === 'open' && !pod.archived ? { join: { spaceId: pod.spaceId, name: pod.spaceName } } : {}),
            })
        }
    }
    for (const pod of draft.pods) {
        if (!touched.has(pod.id)) continue
        // Harbor changes nothing in an archived pod; taking it off the chart is the one thing it allows, and then it is not here.
        if (pod.archived) {
            problems.push({ text: `${pod.name} is archived: unarchive its space to change it, or take it off the chart.`, podId: pod.id })
            continue
        }
        const inPod = draft.positions.filter((p) => p.podId === pod.id)
        const leads = inPod.filter((p) => p.lead)
        if (leads.length === 0) problems.push({ text: `${pod.name} has no lead position: make one of its positions the lead.`, podId: pod.id })
        if (leads.length > 1) problems.push({ text: `${pod.name} has more than one lead position.`, podId: pod.id, positionIds: leads.map((p) => p.id) })
        const top = pod.parent === undefined && !pod.parentHidden
        const lead = leads[0]
        // A holder the roster does not know yet is taken for a person: Harbor knows, and says so if not.
        if (top && lead && (!lead.holder || members.get(lead.holder)?.kind === 'agent')) {
            problems.push({ text: `${pod.name} is a top-level pod, so its lead must be a person${lead.holder ? `: ${nameOf(lead.holder)} is an agent.` : ': it is open.'}`, podId: pod.id, positionIds: [lead.id] })
        }
        const held = new Map<string, string[]>()
        for (const position of inPod) if (position.holder) held.set(position.holder, [...(held.get(position.holder) ?? []), position.id])
        for (const [memberId, ids] of held) {
            if (ids.length > 1) problems.push({ text: `${nameOf(memberId)} holds ${ids.length} positions in ${pod.name}: a member holds one position in a pod.`, podId: pod.id, positionIds: ids })
        }
    }
    for (const skip of extra.skipped ?? []) problems.push({ text: `One of these changes cannot be drawn (${skip.why}). Harbor will refuse it as it is.` })
    const opCount = extra.opCount ?? 0
    if (opCount > spaces.CHART_OPS_MAX) problems.push({ text: `This draft is ${opCount} changes, and one batch carries ${spaces.CHART_OPS_MAX}: apply part of it first.` })
    return problems
}

// --- who can apply it -------------------------------------------------------------------------

/**
 * Why this member cannot apply a draft themselves, following Harbor's rules
 * (policy.ts canManagePod, canPlaceAtTop): a pod at the top is an admin's to
 * make, move or remove, and every other change is for an admin or whoever
 * leads the pod or one above it, on the chart as it stood. Moving or removing
 * a pod takes managing the pod it was under. Empty means they can; with
 * anything in it the draft is proposed instead.
 *
 * An admin is refused none of these, a pod under one they cannot see
 * included. Being in a pod's space is asked of everyone, and is a problem to
 * fix (`draftProblems`), not a reason to propose. A member who leads a pod
 * above one they cannot see is not known to here, so the app may offer
 * Propose where Harbor would have let them apply; it never offers Apply
 * where Harbor would refuse for who they are.
 */
export function applyBlockers(chart: Chart, draft: DraftChart, self: { memberId: string | undefined; admin: boolean }): string[] {
    if (self.admin) return []
    const basePods = new Map(chart.pods.map((p) => [p.id, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const leads = (podId: string): boolean => leadsPodOrAbove(chart, podId, self.memberId)
    const out = new Set<string>()
    const need = (podId: string | undefined): void => {
        if (podId === undefined) return void out.add('Only an admin can make, move or remove a top-level pod.')
        const was = basePods.get(podId)
        // A pod the draft makes is the member's own once whatever it sits under is.
        if (!was) return need(draft.pods.find((p) => p.id === podId)?.parent)
        if (!leads(podId)) out.add(`Only an admin, or the person who leads ${was.name} or a pod above it, can change it.`)
    }
    /** Moving or removing a pod is for whoever manages the pod it was under: one this member cannot see is one they do not lead. */
    const needAbove = (was: spaces.Pod): void => {
        if (was.parentHidden) out.add(`Only an admin, or the person who leads the pod ${was.name} is under or a pod above it, can move or remove it.`)
        else need(was.parent)
    }
    const draftPods = new Map(draft.pods.map((p) => [p.id, p]))
    for (const pod of draft.pods) {
        const was = basePods.get(pod.id)
        if (!was || pod.origin !== 'chart') { need(pod.parent); continue }
        // Moving a pod to another channel is a change to it, as renaming it is (harbor core/chart.ts update_pod, 2026-12-02).
        if (pod.name !== was.name || (pod.purpose ?? null) !== (was.purpose ?? null) || pod.spaceId !== was.spaceId) need(pod.id)
        if (pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)) {
            // Moving a pod is an act of whoever manages where it was and where it goes.
            needAbove(was)
            need(pod.parent)
        }
    }
    for (const was of chart.pods) if (!draftPods.has(was.id)) needAbove(was)
    const draftPositions = new Map(draft.positions.map((p) => [p.id, p]))
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was) {
            // A position the draft makes in a pod: its own lead is the pod's, anything else is a change to the pod it is in.
            if (position.origin === 'new' || madeWithPod(position) !== position.podId) need(position.podId)
            continue
        }
        if (position.title !== was.title || position.holder !== was.holder || position.podId !== was.podId || position.lead !== was.lead || position.manualSpec !== undefined) {
            need(was.podId)
            if (position.podId !== was.podId) need(position.podId)
        }
    }
    for (const was of chart.positions) if (!draftPositions.has(was.id) && draftPods.has(was.podId)) need(was.podId)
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
 * and the draft alone: the spaces it creates, who joins which space, the
 * positions that change hands with the open tasks that follow them, the
 * manuals copied or written, and what comes off the chart. It says what
 * Harbor does on apply (harbor CONTRACT.md, The org chart: What it writes):
 * a holder joins the pod's channel, the lead of the pod above joins the pods
 * under it, tasks follow a position to its next holder and stay behind when
 * it moves to another channel. Since 2026-12-02 it also says which pods
 * share a channel and which move to another, and who runs a new one.
 *
 * There is no dry run, so this is the app's reading and Harbor is the judge
 * (2026-12-01). It therefore says only what the app can know: a member joins
 * "if not in it already" where it has no roster to tell, a manual is written
 * or copied unless a file is already at that path, the task counts are the
 * chart's as last read, and when the draft is to be proposed the member who
 * applies it is "whoever applies this", not "you". It never says the member
 * applying joins a pod that already exists and that the batch changes: they
 * have to be in it before Harbor takes the batch, which is a problem listed
 * for them to fix (`draftProblems`), not something the batch does.
 *
 * It also says what else a batch sets off: the one message Harbor posts in
 * each pod where someone other than the member applying was put in a
 * position, which notifies the people it names and starts no agent's turn
 * (2026-12-01, Arjun: it is up to the DRI to assign and wake the agents; the
 * review says so, since a person filling a position with an agent may expect
 * it to begin), and that a new holder's own open tasks in the pod follow the
 * position. How many those are the chart does not carry, so no number is
 * given.
 */
export function reviewDraft(chart: Chart, draft: DraftChart, ctx: ReviewContext): ReviewSection[] {
    const basePods = new Map(chart.pods.map((p) => [p.id, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Map(draft.pods.map((p) => [p.id, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const podName = (id: string | undefined): string => (id === undefined ? 'the top' : `#${pods.get(id)?.name ?? basePods.get(id)?.name ?? 'a pod'}`)
    /** A channel by its name: the one a pod in it carries, after the batch, or as the chart had it. */
    const channelName = (spaceId: string): string => `#${draft.pods.find((p) => p.spaceId === spaceId)?.spaceName ?? chart.pods.find((p) => p.spaceId === spaceId)?.spaceName ?? 'a space'}`
    const who = (id: string | undefined): string => (id === undefined ? 'no one' : id === ctx.selfId ? 'You' : ctx.members.get(id)?.displayName ?? id)
    /** Several names in a sentence: "Quill", "Quill and Gagan", "Quill, Gagan and you". */
    const named = (ids: readonly string[]): string => {
        const names = ids.map((id) => (id === ctx.selfId ? 'you' : ctx.members.get(id)?.displayName ?? id))
        return names.length <= 1 ? names[0] ?? '' : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
    }
    const list = (words: readonly string[]): string => (words.length <= 1 ? words[0] ?? '' : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`)
    const leadHolder = (state: ReadonlyMap<string, { podId: string; lead: boolean; holder?: string }>, podId: string): string | undefined => {
        for (const p of state.values()) if (p.podId === podId && p.lead) return p.holder
        return undefined
    }
    /** The other pods in a pod's channel once the batch is applied. */
    const sharing = (pod: DraftPod): DraftPod[] => draft.pods.filter((p) => p.spaceId === pod.spaceId && p.id !== pod.id)
    const sections: ReviewSection[] = []
    const section = (title: string, lines: string[]): void => { if (lines.length > 0) sections.push({ title, lines }) }

    // --- spaces ------------------------------------------------------------------------------
    // A pod the draft makes has a channel of its own unless it shares one (2026-12-02): autonomous unless made regular,
    // with the lead's holder as its DRI when that is an agent (harbor core/chart.ts write), else none until one is named.
    const made = draft.pods.filter(ownsChannel)
    section('Spaces that will be created', made.map((p) => {
        const where = `#${p.name}, ${p.visibility === 'private' ? 'private' : 'open to everyone in the team'}${p.parent ? `, under ${podName(p.parent)}` : ', at the top of the chart'}.`
        if (!p.autonomous) return `${where} A regular space: agents there work when they are asked.`
        const lead = leadHolder(positions, p.id)
        return `${where} Autonomous: ${lead !== undefined && ctx.members.get(lead)?.kind === 'agent' ? `${who(lead)}, who leads it, is its DRI.` : 'no agent runs it until one is named its DRI in its settings.'}`
    }))
    section('Spaces put on the chart', draft.pods.filter((p) => p.origin === 'adopted' && p.name === p.spaceName && sharing(p).length === 0)
        .map((p) => `#${p.name}${p.parent ? `, under ${podName(p.parent)}` : ', at the top of the chart'}. Its messages and files stay as they are.`))

    // --- channels shared and moved (2026-12-02) ----------------------------------------------------
    const channels: string[] = []
    for (const pod of draft.pods) {
        if (ownsChannel(pod)) continue
        const was = basePods.get(pod.id)
        const others = sharing(pod).map((p) => `#${p.name}`)
        const with_ = others.length > 0 ? ` with ${list(others)}` : ''
        if (!was || pod.origin !== 'chart') {
            if (pod.origin === 'adopted' && pod.name === pod.spaceName && others.length === 0) continue
            channels.push(others.length > 0 ? `#${pod.name} will share ${channelName(pod.spaceId)}${with_}.` : `#${pod.name} will be in ${channelName(pod.spaceId)}.`)
        } else if (pod.spaceId !== was.spaceId) {
            // Harbor: its holders join the new channel, a copy of each manual goes with them, and the tasks stay where they are with whoever has them.
            channels.push(`#${pod.name} moves to ${channelName(pod.spaceId)}${others.length > 0 ? `, which it will share${with_}` : ''}. Its holders join it there and its manuals are copied; its tasks stay in #${was.spaceName}.`)
        }
    }
    section('Channels', channels)

    // --- who joins which space -----------------------------------------------------------------
    // Membership is a space's, so it is said once for each channel, however many pods in it a member is put in.
    const touched = touchedPods(chart, draft)
    const arrivals: Array<{ podId: string; memberId: string; why: string }> = []
    /** Who the batch puts in a position, by channel: a holder set on a position that is new, was someone else's, or came from another channel. */
    const seated = new Map<string, string[]>()
    const spaceWas = (podId: string): string | undefined => basePods.get(podId)?.spaceId
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        const space = pods.get(position.podId)?.spaceId
        if (!position.holder || space === undefined) continue
        if (was && was.holder === position.holder && spaceWas(was.podId) === space) {
            // The same holder in the same channel: news only when the position moved to another pod in it, which joins no one.
            continue
        }
        arrivals.push({ podId: position.podId, memberId: position.holder, why: `to hold ${position.title}` })
        if (!seated.get(space)?.includes(position.holder)) seated.set(space, [...(seated.get(space) ?? []), position.holder])
    }
    // Membership flows down: the lead of the pod above is in every pod under it. That is news only where
    // the pod is new to the chart, sits under a different pod or in another channel, or the pod above has a new lead.
    for (const pod of draft.pods) {
        if (pod.parent === undefined) continue
        const above = leadHolder(positions, pod.parent)
        if (above === undefined) continue
        const was = basePods.get(pod.id)
        const placed = !was || pod.origin !== 'chart' || pod.parent !== was.parent || pod.spaceId !== was.spaceId
        const newLead = basePods.has(pod.parent) && touched.has(pod.parent) && leadHolder(basePositions, pod.parent) !== above
        if (placed || newLead) arrivals.push({ podId: pod.id, memberId: above, why: `as the lead of ${podName(pod.parent)}, the pod above` })
    }
    const joins: string[] = []
    const joined = new Set<string>()
    // A new channel is made with whoever applies the batch as its first member: this member, unless they are proposing it.
    const applies = ctx.applies !== false
    if (made.length > 0) joins.push(`${applies ? 'You join' : 'Whoever applies this joins'} ${made.length === 1 ? `#${made[0]!.name}` : `each of the ${made.length} new spaces`} as its first member.`)
    for (const { podId, memberId, why } of arrivals) {
        const pod = pods.get(podId)
        if (!pod) continue
        const key = `${pod.spaceId}/${memberId}`
        if (joined.has(key)) continue
        joined.add(key)
        const fresh = isRef(pod.spaceId)
        // Whoever applies the batch is the first member of a channel it makes, and is already in every channel it puts a pod
        // in or changes a pod in: Harbor takes no such change from a member who is not (CONTRACT.md, Who may).
        if (memberId === ctx.selfId && applies && (fresh || touched.has(podId))) continue
        // In a space that exists, someone the app knows is already there joins nothing.
        if (!fresh && ctx.inSpace?.(pod.spaceId, memberId) === true) continue
        const known = fresh || ctx.inSpace?.(pod.spaceId, memberId) === false
        joins.push(`${who(memberId)} ${memberId === ctx.selfId ? 'join' : 'joins'} ${channelName(pod.spaceId)} ${why}${known ? '' : ', if not in it already'}.`)
    }
    section('Who joins which space', joins)

    // --- who is told, and the work that follows them -----------------------------------------------
    const told: string[] = []
    for (const [spaceId, holders] of seated) {
        // The member applying the batch posts the message, and is not told of a position they gave themselves.
        const others = holders.filter((id) => !(applies && id === ctx.selfId))
        const agents = others.filter((id) => ctx.members.get(id)?.kind === 'agent')
        const people = others.filter((id) => !agents.includes(id))
        const bits: string[] = []
        // People are told by it. Where an agent is among them the sentence says who is notified, since the agent is only named.
        if (others.length > 0) bits.push(agents.length === 0
            ? `One message in ${channelName(spaceId)} tells ${named(others)}.`
            : `One message in ${channelName(spaceId)} names ${named(others)}${people.length > 0 ? `, and notifies ${named(people)}` : ''}.`)
        if (agents.length > 0) bits.push(`It does not start ${named(agents)}: ${agents.length === 1 ? 'an agent starts' : 'agents start'} when someone gives ${agents.length === 1 ? 'it' : 'them'} a task or mentions ${agents.length === 1 ? 'it' : 'them'}.`)
        // A space the batch makes has no tasks yet. In one that exists, the holder may have work there already; how much, the chart does not say.
        if (!isRef(spaceId)) bits.push(`Any open tasks ${holders.length === 1 ? `${named(holders)} already ${holders[0] === ctx.selfId ? 'have' : 'has'}` : 'they already have'} in ${channelName(spaceId)} follow the position.`)
        if (bits.length > 0) told.push(bits.join(' '))
    }
    if (told.length > 0 && !applies) told.push('Whoever applies this is not told of a position they take themselves.')
    section('Who is told', told)

    // --- positions that change hands -------------------------------------------------------------
    const hands: string[] = []
    const moves: string[] = []
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was) continue
        if (position.podId !== was.podId) {
            const bits = [`${position.title} moves from ${podName(was.podId)} to ${podName(position.podId)}${position.holder ? `, with ${who(position.holder)}` : ''}.`]
            const from = spaceWas(was.podId)
            const to = pods.get(position.podId)?.spaceId
            // A file belongs to one space, so a position that changes channel takes a copy, unless the path is taken there.
            // Within one channel its file and its tasks stay as they are (2026-12-02).
            if (from !== to) {
                if (was.manual && position.manualSpec === undefined) bits.push(`Its manual ${was.manual.path} is copied to ${to ? channelName(to) : podName(position.podId)}; a file already at that path there is used as it is.`)
                if (was.liveTasks > 0) bits.push(`Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'stays' : 'stay'} in ${from ? channelName(from) : podName(was.podId)}, unassigned, for anyone to take.`)
            }
            moves.push(bits.join(' '))
        } else if (position.holder !== was.holder) {
            const tasks = was.liveTasks === 0 ? '' : position.holder
                ? ` ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'follows' : 'follow'} the position to them.`
                : ` Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'waits' : 'wait'}, unassigned, for the next holder.`
            hands.push(`${position.title} in ${podName(position.podId)}: ${was.holder ? who(was.holder) : 'open'} → ${position.holder ? who(position.holder) : 'open'}.${tasks}`)
        }
    }
    section('Positions that change hands', hands)
    section('Positions that move pods', moves)

    // --- positions made -------------------------------------------------------------------------
    const newByPod = new Map<string, DraftPosition[]>()
    for (const position of draft.positions) if (position.origin !== 'chart') newByPod.set(position.podId, [...(newByPod.get(position.podId) ?? []), position])
    const makes: string[] = []
    for (const [podId, list] of newByPod) {
        if (!pods.has(podId)) continue
        const titles = new Map<string, { n: number; holders: string[] }>()
        for (const p of list) {
            const at = titles.get(p.title) ?? { n: 0, holders: [] }
            at.n += 1
            if (p.holder) at.holders.push(who(p.holder))
            titles.set(p.title, at)
        }
        const words = [...titles].map(([title, at]) => `${title}${at.n > 1 ? ` × ${at.n}` : ''}${at.holders.length > 0 ? ` (${at.holders.join(', ')}${at.holders.length < at.n ? `, ${at.n - at.holders.length} open` : ''})` : ' (open)'}`)
        makes.push(`${podName(podId)}: ${words.join(', ')}.`)
    }
    section('New positions', makes)

    // --- manuals written -------------------------------------------------------------------------
    const manuals = new Set<string>()
    for (const position of draft.positions) {
        const spec = position.manualSpec
        const pod = pods.get(position.podId)
        if (spec && 'content' in spec && pod) manuals.add(`${spec.path} in ${channelName(pod.spaceId)}`)
    }
    section('Manuals written', manuals.size > 6 ? [`${manuals.size} manuals, one for each job, as files in their pods' channels. A file already at that path is used as it is.`] : [...manuals].map((m) => `${m}, unless a file is already at that path.`))

    // --- other changes ---------------------------------------------------------------------------
    const other: string[] = []
    for (const pod of draft.pods) {
        const was = basePods.get(pod.id)
        if (!was || pod.origin !== 'chart') continue
        if (pod.name !== was.name) {
            // Its channel is renamed with it when it is the only pod there (harbor core/chart.ts, 2026-12-02).
            const alone = sharing(pod).length === 0 && pod.spaceId === was.spaceId
            other.push(alone
                ? `#${was.name} is renamed #${pod.name}, and so is its channel${was.spaceName !== was.name ? ` #${was.spaceName}` : ''}.`
                : `#${was.name} is renamed #${pod.name}. Its channel ${channelName(pod.spaceId)} keeps its name.`)
        }
        if (pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)) other.push(pod.parent ? `#${pod.name} moves under ${podName(pod.parent)}.` : `#${pod.name} becomes a top-level pod.`)
        if ((pod.purpose ?? null) !== (was.purpose ?? null)) other.push(pod.purpose ? `What #${pod.name} is for changes.` : `What #${pod.name} is for is cleared.`)
    }
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was) {
            if (position.origin === 'new' && position.lead) other.push(`${position.title} becomes the lead of ${podName(position.podId)}.`)
            continue
        }
        if (position.title !== was.title) other.push(`${was.title} in ${podName(position.podId)} is renamed ${position.title}.`)
        if (position.lead && (!was.lead || position.podId !== was.podId)) other.push(`${position.title} becomes the lead of ${podName(position.podId)}.`)
    }
    section('Other changes', other)

    // --- what comes off -----------------------------------------------------------------------------
    const off: string[] = []
    for (const was of chart.pods) {
        if (pods.has(was.id)) continue
        const gone = chart.positions.filter((p) => p.podId === was.id && !positions.has(p.id)).length
        off.push(`#${was.name} comes off the chart${gone > 0 ? ` with its ${gone} ${gone === 1 ? 'position' : 'positions'}` : ''}. Its channel #${was.spaceName}, with its messages, files and tasks, stays.`)
    }
    for (const was of chart.positions) {
        if (positions.has(was.id) || !pods.has(was.podId)) continue
        const stays = was.liveTasks === 1 ? 'stays' : 'stay'
        off.push(`${was.title} in ${podName(was.podId)} is removed.${was.liveTasks === 0 ? '' : was.holder ? ` Its ${tasksWords(was.liveTasks)} ${stays} with ${who(was.holder)}.` : ` Its ${tasksWords(was.liveTasks)} ${stays} in ${podName(was.podId)}, unassigned.`}`)
    }
    section('Taken off the chart', off)
    return sections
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
