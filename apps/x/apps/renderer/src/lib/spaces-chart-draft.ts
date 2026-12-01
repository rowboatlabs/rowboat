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
// position the draft made is changed by rewriting the change that makes it
// (Harbor takes no `update_pod` or `remove_position` on a `new:<name>`), a
// position has one change however often it was touched, and a pod is made
// before the pods under it.
//
// Harbor is the judge of a batch. `draftProblems` only marks what the app can
// already see is wrong, and `reviewDraft` says in words what a batch will do
// to spaces, members and tasks, from what the chart read carries.

type Chart = spaces.Chart
type ChartOp = spaces.ChartOp
type ManualSpec = spaces.ManualSpec
type Member = spaces.Member

/** A pod as drafted. `spaceId` is the `new:<name>` of one the draft makes. */
export interface DraftPod extends spaces.Pod {
    origin: 'chart' | 'new' | 'adopted'
}

/**
 * A position as drafted. Its id is the position's, the `new:<name>` of one
 * the draft makes, or `lead:<pod>` for the lead a new pod is made with,
 * which a batch has no name for (`made-with`).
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

/** What the lens needs to know of spaces that are not pods yet, for `adopt_space`. */
export type SpaceFacts = ReadonlyMap<string, { name: string; visibility: spaces.Pod['visibility']; archived?: boolean }>

/** The id of the lead position a new pod is made with. */
export const madeWithId = (podId: string): string => `lead:${podId}`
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
    const pods = new Map(draft.pods.map((p) => [p.spaceId, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const skipped: SkippedOp[] = []

    const makeLead = (podId: string, lead: { title?: string; holder?: string; manual?: ManualSpec } | undefined): void => {
        const id = madeWithId(podId)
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
                if (op.parent !== undefined && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                pods.set(op.ref, {
                    spaceId: op.ref, name: op.name, visibility: op.visibility ?? 'open', archived: false, liveTasks: 0, origin: 'new',
                    ...(op.purpose ? { purpose: op.purpose } : {}),
                    ...(op.parent ? { parent: op.parent } : {}),
                    createdBy: DRAFTED, createdAt: '',
                })
                makeLead(op.ref, op.lead)
                return
            }
            case 'adopt_space': {
                if (pods.has(op.spaceId)) return skip(`${pods.get(op.spaceId)!.name} is already a pod`)
                if (op.parent !== undefined && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                const space = facts.get(op.spaceId)
                if (!space) return skip('a space you are not a member of')
                pods.set(op.spaceId, {
                    spaceId: op.spaceId, name: space.name, visibility: space.visibility, archived: space.archived === true, liveTasks: 0, origin: 'adopted',
                    ...(op.purpose ? { purpose: op.purpose } : {}),
                    ...(op.parent ? { parent: op.parent } : {}),
                    createdBy: DRAFTED, createdAt: '',
                })
                makeLead(op.spaceId, op.lead)
                return
            }
            case 'update_pod': {
                const pod = pods.get(op.pod)
                if (!pod) return skip(`no pod ${op.pod} on your chart`)
                if (op.parent !== undefined && op.parent !== null && !pods.has(op.parent)) return skip(`no pod ${op.parent} on your chart`)
                const next: DraftPod = { ...pod }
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
                pods.set(pod.spaceId, next)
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
                    if (positions.has(id)) { skip(`${id} is used twice`); break }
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
                const position = positions.get(op.position)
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
                if (!positions.delete(op.position)) skip(`no position ${op.position} on your chart`)
                return
            }
        }
    })
    return { draft: { pods: [...pods.values()], positions: [...positions.values()] }, skipped }
}

/** The manual a drafted position carries into the batch that makes it. */
function manualOf(position: DraftPosition): ManualSpec | undefined {
    return position.manualSpec ?? undefined
}

/**
 * The changes that take the chart to the draft, in the order a batch needs:
 * pods made (each after the pod it is under), positions made, pods changed,
 * positions changed, then what is removed. Every position made is named, so
 * the same draft always reads back with the same ids.
 */
export function diffChartOps(chart: Chart, draft: DraftChart): ChartOp[] {
    const ops: ChartOp[] = []
    const basePods = new Map(chart.pods.map((p) => [p.spaceId, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Map(draft.pods.map((p) => [p.spaceId, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))

    // --- pods made, each after the pod it is under ---------------------------------
    const made = draft.pods.filter((p) => p.origin !== 'chart')
    const placed = new Set<string>()
    const order: DraftPod[] = []
    for (let round = 0; order.length < made.length && round <= made.length; round++) {
        for (const pod of made) {
            if (placed.has(pod.spaceId)) continue
            const under = pod.parent !== undefined ? pods.get(pod.parent) : undefined
            if (under && under.origin !== 'chart' && !placed.has(under.spaceId)) continue
            placed.add(pod.spaceId)
            order.push(pod)
        }
    }
    // Pods under each other in a ring cannot be ordered: they go as they are, and Harbor says why not.
    for (const pod of made) if (!placed.has(pod.spaceId)) order.push(pod)
    for (const pod of order) {
        const madeWith = positions.get(madeWithId(pod.spaceId))
        const manual = madeWith ? manualOf(madeWith) : undefined
        const lead = madeWith ? { title: madeWith.title, ...(madeWith.holder ? { holder: madeWith.holder } : {}), ...(manual ? { manual } : {}) } : undefined
        const shared = { ...(pod.purpose ? { purpose: pod.purpose } : {}), ...(pod.parent ? { parent: pod.parent } : {}), ...(lead ? { lead } : {}) }
        if (pod.origin === 'new') ops.push({ op: 'create_pod', ref: pod.spaceId, name: pod.name, visibility: pod.visibility, ...shared })
        else ops.push({ op: 'adopt_space', spaceId: pod.spaceId, ...shared })
    }

    // --- positions made ----------------------------------------------------------------
    const newLeads: string[] = []
    for (const position of draft.positions) {
        if (position.origin !== 'new' || !pods.has(position.podId)) continue
        const manual = manualOf(position)
        ops.push({ op: 'create_position', ref: position.id, pod: position.podId, title: position.title, ...(position.holder ? { holder: position.holder } : {}), ...(manual ? { manual } : {}) })
        if (position.lead) newLeads.push(position.id)
    }

    // --- pods changed ------------------------------------------------------------------
    for (const pod of draft.pods) {
        const was = basePods.get(pod.spaceId)
        if (pod.origin !== 'chart' || !was) continue
        const reparented = pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)
        if (pod.name === was.name && (pod.purpose ?? null) === (was.purpose ?? null) && !reparented) continue
        ops.push({
            op: 'update_pod', pod: pod.spaceId,
            ...(pod.name !== was.name ? { name: pod.name } : {}),
            ...((pod.purpose ?? null) !== (was.purpose ?? null) ? { purpose: pod.purpose ?? null } : {}),
            ...(reparented ? { parent: pod.parent ?? null } : {}),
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
    for (const id of newLeads) ops.push({ op: 'update_position', position: id, lead: true })

    // --- what is removed: positions whose pod stays, then pods (their positions go with them) ---
    for (const was of chart.positions) if (!positions.has(was.id) && pods.has(was.podId)) ops.push({ op: 'remove_position', position: was.id })
    for (const was of chart.pods) if (!pods.has(was.spaceId)) ops.push({ op: 'remove_pod', pod: was.spaceId })
    return ops
}

// --- gestures ----------------------------------------------------------------------------
//
// Each takes a draft and answers the draft after it, or why it cannot be
// done. A refusal here is one Harbor would give too, said before the batch
// is sent, where the person is still looking at what they dragged.

export type Gesture = { draft: DraftChart; id?: string } | { refused: string }

const NEW_POD_NAME = 'new-pod'
const NEW_POSITION_TITLE = 'New position'

function freshRef(taken: (id: string) => boolean, stem: string): string {
    // Zero-padded, so positions made in a draft sort in the order they were made (`positionsIn` orders by id).
    for (let n = 1; ; n++) {
        const id = `new:${stem}${pad(n, 3)}`
        if (!taken(id)) return id
    }
}

const withPod = (draft: DraftChart, id: string, change: (pod: DraftPod) => DraftPod): DraftChart => ({ ...draft, pods: draft.pods.map((p) => (p.spaceId === id ? change(p) : p)) })
const withPosition = (draft: DraftChart, id: string, change: (position: DraftPosition) => DraftPosition): DraftChart => ({ ...draft, positions: draft.positions.map((p) => (p.id === id ? change(p) : p)) })
const podOf = (draft: DraftChart, id: string): DraftPod | undefined => draft.pods.find((p) => p.spaceId === id)
const positionOf = (draft: DraftChart, id: string): DraftPosition | undefined => draft.positions.find((p) => p.id === id)

function changeable(pod: DraftPod | undefined): string | null {
    if (!pod) return 'That pod is not on the chart any more.'
    if (pod.archived) return `${pod.name} is archived: unarchive its space to change it.`
    return null
}

/** A new pod, under `parent` or at the top, with the open lead position every pod is made with. Its name is ready to be typed over. */
export function addPod(draft: DraftChart, parent?: string): Gesture {
    if (parent !== undefined) {
        const no = changeable(podOf(draft, parent))
        if (no) return { refused: no }
    }
    const id = freshRef((ref) => draft.pods.some((p) => p.spaceId === ref), 'pod')
    const pod: DraftPod = { spaceId: id, name: NEW_POD_NAME, visibility: 'open', archived: false, liveTasks: 0, origin: 'new', ...(parent ? { parent } : {}), createdBy: DRAFTED, createdAt: '' }
    const lead: DraftPosition = { id: madeWithId(id), podId: id, title: 'Lead', lead: true, liveTasks: 0, origin: 'made-with', createdBy: DRAFTED, createdAt: '' }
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
    // A pod's name is its space's: a space on the chart is renamed, one being put on it keeps its name until it is a pod.
    if (pod.origin === 'adopted') return { refused: `${pod.name} is a space already: rename it once it is on the chart.` }
    return { draft: withPod(draft, podId, (p) => ({ ...p, name: next })), id: podId }
}

/** What a pod is for; empty clears it. */
export function setPodPurpose(draft: DraftChart, podId: string, purpose: string): Gesture {
    const no = changeable(podOf(draft, podId))
    if (no) return { refused: no }
    const next = purpose.trim().slice(0, 1000)
    return { draft: withPod(draft, podId, ({ purpose: _purpose, ...rest }) => (next ? { ...rest, purpose: next } : rest)), id: podId }
}

/** Whether a new pod's space is open or private. A space that exists keeps its own. */
export function setPodVisibility(draft: DraftChart, podId: string, visibility: spaces.Pod['visibility']): Gesture {
    const pod = podOf(draft, podId)
    if (!pod || pod.origin !== 'new') return { refused: 'Only a pod this draft makes can be set open or private here: a space that exists is changed in its settings.' }
    return { draft: withPod(draft, podId, (p) => ({ ...p, visibility })), id: podId }
}

/** Move a position to another pod. It leads the pod it was in, not the one it goes to. */
export function movePosition(draft: DraftChart, positionId: string, podId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    if (position.podId === podId) return { draft, id: positionId }
    const no = changeable(podOf(draft, podId)) ?? changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    // The batch has no name for the lead a new pod is made with, so it cannot be sent anywhere.
    if (position.origin === 'made-with') return { refused: 'This is the lead a new pod is made with: make another position its lead to move this one.' }
    return { draft: withPosition(draft, positionId, (p) => ({ ...p, podId, lead: false })), id: positionId }
}

/**
 * Another open position like this one, in the same pod or another. It takes
 * the title, and the manual when the batch can carry it: one the draft
 * writes, or a file that is already in the pod it lands in.
 */
export function duplicatePosition(draft: DraftChart, positionId: string, podId?: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { refused: 'That position is not on the chart any more.' }
    const to = podId ?? position.podId
    const manualSpec = position.manualSpec && 'content' in position.manualSpec ? position.manualSpec
        : to === position.podId && position.origin === 'chart' && position.manual && position.manualSpec === undefined ? { assetId: position.manual.assetId }
        : to === position.podId && position.manualSpec ? position.manualSpec
        : undefined
    return addPosition(draft, to, { title: position.title, ...(manualSpec ? { manualSpec } : {}) })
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
    const noParent = changeable(podOf(draft, parent))
    if (noParent) return { refused: noParent }
    if (wouldLoop(draft, podId, parent)) return { refused: `${pod.name} cannot be under itself.` }
    return { draft: withPod(draft, podId, ({ parentHidden: _hidden, ...rest }) => ({ ...rest, parent })), id: podId }
}

/**
 * Make a position its pod's lead. In a pod the draft makes, a position the
 * draft also made trades places with the lead the pod is made with, since
 * that one cannot be removed in the same batch; the id answered is where
 * the position now is.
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
    return { draft: { ...draft, positions: draft.positions.map((p) => (p.podId !== position.podId ? p : p.id === positionId ? { ...p, lead: true } : p.lead ? { ...p, lead: false } : p)) }, id: positionId }
}

export function removePosition(draft: DraftChart, positionId: string): Gesture {
    const position = positionOf(draft, positionId)
    if (!position) return { draft }
    const no = changeable(podOf(draft, position.podId))
    if (no) return { refused: no }
    if (position.origin === 'made-with') return { refused: 'Every pod is made with its lead position: remove the pod, or change this position instead.' }
    if (position.lead) return { refused: 'A pod keeps one lead: make another position its lead first.' }
    return { draft: { ...draft, positions: draft.positions.filter((p) => p.id !== positionId) } }
}

/**
 * Take a pod off the chart (its space stays), or drop one the draft made.
 * Positions from other pods that the draft had moved into it go back where
 * the chart has them, so removing a pod never deletes a position by accident.
 */
export function removePod(draft: DraftChart, base: Chart, podId: string): Gesture {
    const pod = podOf(draft, podId)
    if (!pod) return { draft }
    if (draft.pods.some((p) => p.parent === podId)) return { refused: `${pod.name} has pods under it: move or remove them first.` }
    const was = new Map(base.positions.map((p) => [p.id, p]))
    const stays = new Set(draft.pods.filter((p) => p.spaceId !== podId).map((p) => p.spaceId))
    const positions = draft.positions.flatMap((p): DraftPosition[] => {
        if (p.podId !== podId) return [p]
        const home = was.get(p.id)
        return home && home.podId !== podId && stays.has(home.podId) ? [{ ...p, podId: home.podId, lead: home.lead }] : []
    })
    return { draft: { pods: draft.pods.filter((p) => p.spaceId !== podId), positions } }
}

// --- what is pending ------------------------------------------------------------------------

/** The pods and positions the draft made or changed, for the canvas to mark. */
export function pendingIn(chart: Chart, draft: DraftChart): { pods: Set<string>; positions: Set<string> } {
    const basePods = new Map(chart.pods.map((p) => [p.spaceId, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Set<string>()
    const positions = new Set<string>()
    for (const pod of draft.pods) {
        const was = basePods.get(pod.spaceId)
        if (!was || pod.origin !== 'chart' || pod.name !== was.name || (pod.purpose ?? null) !== (was.purpose ?? null) || pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)) pods.add(pod.spaceId)
    }
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was || position.origin !== 'chart' || position.title !== was.title || position.holder !== was.holder || position.podId !== was.podId || position.lead !== was.lead || position.manualSpec !== undefined) positions.add(position.id)
    }
    return { pods, positions }
}

// --- problems the app can already see -------------------------------------------------------

export interface DraftProblem {
    text: string
    podId?: string
    positionIds?: string[]
}

/**
 * What is wrong with a draft that the app can see without asking: the same
 * rules Harbor checks last (harbor core/chart.ts, "the chart the batch leaves
 * must still be a chart"). Harbor is still the judge; a draft with none of
 * these can be refused for what only it knows, and its words are then shown.
 */
export function draftProblems(draft: DraftChart, members: ReadonlyMap<string, Pick<Member, 'kind' | 'displayName'>>, skipped: readonly SkippedOp[] = [], opCount = 0): DraftProblem[] {
    const problems: DraftProblem[] = []
    const nameOf = (id: string): string => members.get(id)?.displayName ?? id
    for (const pod of draft.pods) {
        const inPod = draft.positions.filter((p) => p.podId === pod.spaceId)
        const leads = inPod.filter((p) => p.lead)
        if (leads.length === 0) problems.push({ text: `${pod.name} has no lead position: make one of its positions the lead.`, podId: pod.spaceId })
        if (leads.length > 1) problems.push({ text: `${pod.name} has more than one lead position.`, podId: pod.spaceId, positionIds: leads.map((p) => p.id) })
        const top = pod.parent === undefined && !pod.parentHidden
        const lead = leads[0]
        // A holder the roster does not know yet is taken for a person: Harbor knows, and says so if not.
        if (top && lead && (!lead.holder || members.get(lead.holder)?.kind === 'agent')) {
            problems.push({ text: `${pod.name} is a top-level pod, so its lead must be a person${lead.holder ? `: ${nameOf(lead.holder)} is an agent.` : ': it is open.'}`, podId: pod.spaceId, positionIds: [lead.id] })
        }
        const held = new Map<string, string[]>()
        for (const position of inPod) if (position.holder) held.set(position.holder, [...(held.get(position.holder) ?? []), position.id])
        for (const [memberId, ids] of held) {
            if (ids.length > 1) problems.push({ text: `${nameOf(memberId)} holds ${ids.length} positions in ${pod.name}: a member holds one position in a pod.`, podId: pod.spaceId, positionIds: ids })
        }
    }
    for (const skip of skipped) problems.push({ text: `One of these changes cannot be drawn (${skip.why}). Harbor will refuse it as it is.` })
    if (opCount > spaces.CHART_OPS_MAX) problems.push({ text: `This draft is ${opCount} changes, and one batch carries ${spaces.CHART_OPS_MAX}: apply part of it first.` })
    return problems
}

// --- who can apply it -------------------------------------------------------------------------

/**
 * Why this member cannot apply a draft themselves, following Harbor's rules
 * (policy.ts canManagePod, canPlaceAtTop): a pod at the top is an admin's to
 * make or move, and every other change is for an admin or whoever leads the
 * pod or one above it, on the chart as it stood. Empty means they can; with
 * anything in it the draft is proposed instead.
 */
export function applyBlockers(chart: Chart, draft: DraftChart, self: { memberId: string | undefined; admin: boolean }): string[] {
    if (self.admin) return []
    const basePods = new Map(chart.pods.map((p) => [p.spaceId, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const leads = (podId: string): boolean => leadsPodOrAbove(chart, podId, self.memberId)
    const out = new Set<string>()
    const need = (podId: string | undefined): void => {
        if (podId === undefined) return void out.add('Only an admin can make or move a top-level pod.')
        const was = basePods.get(podId)
        // A pod the draft makes is the member's own once whatever it sits under is.
        if (!was) return need(draft.pods.find((p) => p.spaceId === podId)?.parent)
        if (!leads(podId)) out.add(`Only an admin, or the person who leads ${was.name} or a pod above it, can change it.`)
    }
    const draftPods = new Map(draft.pods.map((p) => [p.spaceId, p]))
    for (const pod of draft.pods) {
        const was = basePods.get(pod.spaceId)
        if (!was || pod.origin !== 'chart') { need(pod.parent); continue }
        if (pod.name !== was.name || (pod.purpose ?? null) !== (was.purpose ?? null)) need(pod.spaceId)
        if (pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)) {
            // Moving a pod is an act of whoever manages where it was and where it goes.
            if (was.parentHidden) out.add(`Only someone who manages the pod above ${was.name} can move it.`)
            else need(was.parent)
            need(pod.parent)
        }
    }
    for (const was of chart.pods) if (!draftPods.has(was.spaceId)) need(was.parent)
    const draftPositions = new Map(draft.positions.map((p) => [p.id, p]))
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was) { if (position.origin === 'new') need(position.podId); continue }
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
}

const tasksWords = (n: number): string => `${n} open ${n === 1 ? 'task' : 'tasks'}`

/**
 * What applying a draft will do, in plain words, worked out from the chart
 * and the draft alone: the spaces it creates, who joins which space, the
 * positions that change hands with the open tasks that follow them, the
 * manuals copied or written, and what comes off the chart. It says what
 * Harbor does on apply (harbor core/chart.ts `write`): a holder joins the
 * pod's space, the lead of the pod above joins the pods under it, tasks
 * follow a position to its next holder and stay behind when it moves.
 */
export function reviewDraft(chart: Chart, draft: DraftChart, ctx: ReviewContext): ReviewSection[] {
    const basePods = new Map(chart.pods.map((p) => [p.spaceId, p]))
    const basePositions = new Map(chart.positions.map((p) => [p.id, p]))
    const pods = new Map(draft.pods.map((p) => [p.spaceId, p]))
    const positions = new Map(draft.positions.map((p) => [p.id, p]))
    const podName = (id: string | undefined): string => (id === undefined ? 'the top' : `#${pods.get(id)?.name ?? basePods.get(id)?.name ?? 'a pod'}`)
    const who = (id: string | undefined): string => (id === undefined ? 'no one' : id === ctx.selfId ? 'You' : ctx.members.get(id)?.displayName ?? id)
    const leadHolder = (state: ReadonlyMap<string, { podId: string; lead: boolean; holder?: string }>, podId: string): string | undefined => {
        for (const p of state.values()) if (p.podId === podId && p.lead) return p.holder
        return undefined
    }
    const sections: ReviewSection[] = []
    const section = (title: string, lines: string[]): void => { if (lines.length > 0) sections.push({ title, lines }) }

    // --- spaces ------------------------------------------------------------------------------
    const made = draft.pods.filter((p) => p.origin === 'new')
    section('Spaces that will be created', made.map((p) => `#${p.name}, ${p.visibility === 'private' ? 'private' : 'open to everyone in the team'}${p.parent ? `, under ${podName(p.parent)}` : ', at the top of the chart'}.`))
    section('Spaces put on the chart', draft.pods.filter((p) => p.origin === 'adopted').map((p) => `#${p.name}${p.parent ? `, under ${podName(p.parent)}` : ', at the top of the chart'}. Its messages and files stay as they are.`))

    // --- who joins which space -----------------------------------------------------------------
    const touched = new Set<string>()
    const arrivals: Array<{ podId: string; memberId: string; why: string }> = []
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        const changed = !was || position.title !== was.title || position.holder !== was.holder || position.podId !== was.podId || position.lead !== was.lead || position.manualSpec !== undefined
        if (changed) { touched.add(position.podId); if (was) touched.add(was.podId) }
        if (position.holder && (!was || was.holder !== position.holder || was.podId !== position.podId)) arrivals.push({ podId: position.podId, memberId: position.holder, why: `to hold ${position.title}` })
    }
    for (const was of chart.positions) if (!positions.has(was.id)) touched.add(was.podId)
    for (const pod of draft.pods) {
        const was = basePods.get(pod.spaceId)
        if (!was || pod.origin !== 'chart' || pod.name !== was.name || (pod.purpose ?? null) !== (was.purpose ?? null) || pod.parent !== was.parent || (was.parentHidden === true && pod.parentHidden !== true)) touched.add(pod.spaceId)
    }
    // Membership flows down: the lead of the pod above is in every pod under it. That is news only where
    // the pod is new to the chart, sits under a different pod, or the pod above has a new lead.
    for (const pod of draft.pods) {
        if (pod.parent === undefined) continue
        const above = leadHolder(positions, pod.parent)
        if (above === undefined) continue
        const was = basePods.get(pod.spaceId)
        const placed = !was || pod.origin !== 'chart' || pod.parent !== was.parent
        const newLead = basePods.has(pod.parent) && touched.has(pod.parent) && leadHolder(basePositions, pod.parent) !== above
        if (placed || newLead) arrivals.push({ podId: pod.spaceId, memberId: above, why: `as the lead of ${podName(pod.parent)}, the pod above` })
    }
    const joins: string[] = []
    const joined = new Set<string>()
    if (made.length > 0) joins.push(`You join ${made.length === 1 ? `#${made[0]!.name}` : `each of the ${made.length} new spaces`}: applying a change to a pod is an act in its space.`)
    for (const { podId, memberId, why } of arrivals) {
        const key = `${podId}/${memberId}`
        if (joined.has(key)) continue
        joined.add(key)
        const pod = pods.get(podId)
        if (!pod) continue
        if (pod.origin === 'new' && memberId === ctx.selfId) continue
        // In a space that exists, someone the app knows is already there joins nothing.
        if (pod.origin !== 'new' && ctx.inSpace?.(podId, memberId) === true) continue
        const known = pod.origin === 'new' || ctx.inSpace?.(podId, memberId) === false
        joins.push(`${who(memberId)} ${memberId === ctx.selfId ? 'join' : 'joins'} #${pod.name} ${why}${known ? '' : ', if not in it already'}.`)
    }
    section('Who joins which space', joins)

    // --- positions that change hands -------------------------------------------------------------
    const hands: string[] = []
    const moves: string[] = []
    for (const position of draft.positions) {
        const was = basePositions.get(position.id)
        if (!was) continue
        if (position.podId !== was.podId) {
            const bits = [`${position.title} moves from ${podName(was.podId)} to ${podName(position.podId)}${position.holder ? `, with ${who(position.holder)}` : ''}.`]
            if (was.manual && position.manualSpec === undefined) bits.push(`Its manual ${was.manual.path} is copied to ${podName(position.podId)}.`)
            if (was.liveTasks > 0) bits.push(`Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'stays' : 'stay'} in ${podName(was.podId)}, unassigned, for anyone to take.`)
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
        const words = [...titles].map(([title, at]) => `${title}${at.n > 1 ? ` × ${at.n}` : ''}${at.holders.length > 0 ? ` (${at.holders.join(', ')}${at.holders.length < at.n ? `, ${at.n - at.holders.length} open` : ''})` : at.n === 1 ? ' (open)' : ' (open)'}`)
        makes.push(`${podName(podId)}: ${words.join(', ')}.`)
    }
    section('New positions', makes)

    // --- manuals written -------------------------------------------------------------------------
    const manuals = new Set<string>()
    for (const position of draft.positions) {
        const spec = position.manualSpec
        if (spec && 'content' in spec && pods.has(position.podId)) manuals.add(`${spec.path} in ${podName(position.podId)}`)
    }
    section('Manuals written', manuals.size > 6 ? [`${manuals.size} manuals, one for each job, as files in their pods' spaces. A file already at that path is used as it is.`] : [...manuals].map((m) => `${m}, unless a file is already at that path.`))

    // --- other changes ---------------------------------------------------------------------------
    const other: string[] = []
    for (const pod of draft.pods) {
        const was = basePods.get(pod.spaceId)
        if (!was || pod.origin !== 'chart') continue
        if (pod.name !== was.name) other.push(`#${was.name} is renamed #${pod.name}: the pod's name is its space's.`)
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
        if (pods.has(was.spaceId)) continue
        const gone = chart.positions.filter((p) => p.podId === was.spaceId && !positions.has(p.id)).length
        off.push(`#${was.name} comes off the chart${gone > 0 ? ` with its ${gone} ${gone === 1 ? 'position' : 'positions'}` : ''}. The space, its messages, files and tasks stay.`)
    }
    for (const was of chart.positions) {
        if (positions.has(was.id) || !pods.has(was.podId)) continue
        off.push(`${was.title} in ${podName(was.podId)} is removed.${was.liveTasks > 0 ? ` Its ${tasksWords(was.liveTasks)} ${was.liveTasks === 1 ? 'stays' : 'stay'} with ${was.holder ? who(was.holder) : 'no one'}.` : ''}`)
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
