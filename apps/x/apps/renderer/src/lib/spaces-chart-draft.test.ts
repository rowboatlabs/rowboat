import { describe, expect, it } from 'vitest'
import { spaces } from '@x/shared'
import {
    addPod, addPosition, applyBlockers, applyChartOps, diffChartOps, draftProblems, duplicatePosition, emptyHistory, emptyPosition, fillPosition, madeWithId, makeLead,
    touchedPods,
    changeDraft, endDraft, getDraftSession, movePod, movePosition, pendingIn, pushHistory, redoHistory, removePod, removePosition, renamePod, renamePosition,
    resetDraftSessions, reviewDraft, startDraft, undoHistory,
    inverseChartOps, isBigChange, moveToChannel, setPodAutonomous, setPodVisibility, shareChannel,
    type DraftChart, type Gesture, type SpaceFacts,
} from './spaces-chart-draft'
import { memberMap, pod, sampleChart } from './spaces-chart-fixtures.test-util'

// The draft of chart changes (2026-12-01, "pods, org charts and tasks"): the
// lens, the pen, the gestures between them, and what the review says.

const EMPTY: spaces.Chart = { pods: [], positions: [] }
const members = memberMap()

function done(gesture: Gesture): DraftChart {
    if ('refused' in gesture) throw new Error(`refused: ${gesture.refused}`)
    return gesture.draft
}
const idOf = (gesture: Gesture): string => ('refused' in gesture ? '' : gesture.id ?? '')
const refusal = (gesture: Gesture): string => ('refused' in gesture ? gesture.refused : '')
const lens = (chart: spaces.Chart, ops: spaces.ChartOp[] = []): DraftChart => applyChartOps(chart, ops).draft
const shape = (draft: DraftChart) => ({
    pods: draft.pods.map((p) => [p.id, p.spaceId, p.name, p.parent ?? null, p.visibility, p.autonomous]).sort(),
    positions: draft.positions.map((p) => [p.id, p.podId, p.title, p.lead, p.holder ?? null]).sort(),
})

describe('the lens: a chart with changes applied', () => {
    it('reads the startup template onto an empty chart as Harbor applies it', () => {
        const { draft, skipped } = applyChartOps(EMPTY, spaces.chartTemplate('startup', 'arjun'))
        expect(skipped).toEqual([])
        expect(draft.pods.map((p) => p.name).sort()).toEqual(['backend-ai', 'frontend', 'marketing', 'product', 'qa', 'sales', 'sdrs'])
        expect(spaces.rootPods(draft).map((p) => p.name).sort()).toEqual(['marketing', 'product', 'sales'])
        expect(spaces.podsUnder(draft, 'new:product').map((p) => p.name).sort()).toEqual(['backend-ai', 'frontend', 'qa'])
        // The protocol's own questions answer on a draft: the lead first, then the two a `count` made.
        expect(spaces.positionsIn(draft, 'new:sdrs').map((p) => [p.title, p.lead, p.holder])).toEqual([['SDR Lead', true, undefined], ['SDR', false, undefined], ['SDR', false, undefined]])
        expect(spaces.leadOf(draft, 'new:product')).toMatchObject({ id: madeWithId('new:product'), title: 'Product Manager', holder: 'arjun' })
        expect(spaces.describeChartOps(spaces.chartTemplate('startup', 'arjun'))).toBe('7 pods and 15 positions')
        expect(draft.positions).toHaveLength(15)
    })

    it('follows each kind of change, and skips one that names something missing instead of throwing', () => {
        const { draft, skipped } = applyChartOps(sampleChart(), [
            { op: 'update_pod', pod: 'frontend', name: 'web', parent: null },
            { op: 'update_position', position: 'p-fe-1', pod: 'backend', holder: null },
            { op: 'update_position', position: 'p-fe-2', lead: true },
            { op: 'remove_position', position: 'p-sdr-3' },
            { op: 'remove_pod', pod: 'sales' },
            { op: 'create_position', pod: 'nowhere', title: 'Ghost' },
            { op: 'adopt_space', spaceId: 'design' },
        ], new Map([['design', { name: 'design', visibility: 'private' as const }]]))
        expect(draft.pods.find((p) => p.id === 'frontend')).toMatchObject({ name: 'web' })
        expect(draft.pods.find((p) => p.id === 'frontend')?.parent).toBeUndefined()
        expect(draft.positions.find((p) => p.id === 'p-fe-1')).toMatchObject({ podId: 'backend', lead: false })
        expect(draft.positions.find((p) => p.id === 'p-fe-1')?.holder).toBeUndefined()
        // Making one the lead takes it from the other.
        expect(spaces.leadOf(draft, 'frontend')?.id).toBe('p-fe-2')
        expect(draft.positions.find((p) => p.id === 'p-fe-lead')?.lead).toBe(false)
        // A removed pod takes its positions with it.
        expect(draft.positions.some((p) => p.podId === 'sales')).toBe(false)
        expect(draft.pods.find((p) => p.spaceId === 'design')).toMatchObject({ origin: 'adopted', visibility: 'private' })
        expect(skipped.map((s) => s.why)).toEqual(['no pod nowhere on your chart'])
    })
})

describe('what a batch names by its ref (harbor, 2026-12-01)', () => {
    it('reads a new pod’s lead by its ref, a pod by its ref, and what is made and removed as never there', () => {
        // Harbor's own case: a new pod whose lead is a position that already exists.
        const { draft, skipped } = applyChartOps(sampleChart(), [
            { op: 'create_pod', ref: 'new:x', name: 'web', parent: 'frontend', lead: { ref: 'new:l' } },
            { op: 'update_pod', pod: 'new:x', purpose: 'Named by its ref' },
            { op: 'update_position', position: 'p-fe-1', pod: 'new:x', lead: true },
            { op: 'remove_position', position: 'new:l' },
            // A lead named by its ref, filled later in the batch.
            { op: 'create_pod', ref: 'new:y', name: 'mobile', parent: 'frontend', lead: { ref: 'new:m', title: 'Head' } },
            { op: 'update_position', position: 'new:m', holder: 'priya' },
            // Made and removed: never there.
            { op: 'create_pod', ref: 'new:z', name: 'never', parent: 'frontend' },
            { op: 'create_position', ref: 'new:ghost', pod: 'new:z', title: 'Ghost' },
            { op: 'remove_pod', pod: 'new:z' },
        ])
        expect(skipped).toEqual([])
        expect(draft.pods.find((p) => p.id === 'new:x')).toMatchObject({ name: 'web', purpose: 'Named by its ref' })
        expect(spaces.positionsIn(draft, 'new:x').map((p) => [p.id, p.lead, p.holder])).toEqual([['p-fe-1', true, 'scout']])
        expect(spaces.leadOf(draft, 'new:y')).toMatchObject({ id: madeWithId('new:y'), title: 'Head', holder: 'priya' })
        expect(draft.pods.some((p) => p.id === 'new:z')).toBe(false)
        expect(draft.positions.some((p) => p.id === 'new:ghost' || p.podId === 'new:z')).toBe(false)
        // Written back, a lead is named only where a later change points at it; one that is only filled is part of its pod's change.
        expect(diffChartOps(sampleChart(), draft)).toEqual([
            { op: 'create_pod', ref: 'new:x', name: 'web', visibility: 'open', purpose: 'Named by its ref', parent: 'frontend', lead: { ref: 'new:lead-x' } },
            { op: 'create_pod', ref: 'new:y', name: 'mobile', visibility: 'open', parent: 'frontend', lead: { title: 'Head', holder: 'priya' } },
            { op: 'update_position', position: 'p-fe-1', pod: 'new:x', lead: true },
            { op: 'remove_position', position: 'new:lead-x' },
        ])
        // A ref is one name in a batch: a lead's cannot also be a position's.
        expect(applyChartOps(sampleChart(), [{ op: 'create_position', ref: 'new:l', pod: 'sales', title: 'A' }, { op: 'create_pod', ref: 'new:x', name: 'web', lead: { ref: 'new:l' } }]).skipped.map((skip) => skip.why)).toEqual(['new:l is used twice'])
    })
})

describe('the pen: the changes that make a draft', () => {
    it('a draft that changes nothing is no changes', () => {
        expect(diffChartOps(sampleChart(), lens(sampleChart()))).toEqual([])
    })

    it('reads back what it wrote: template, proposal and canvas batches survive the round trip', () => {
        const batches: spaces.ChartOp[][] = [
            spaces.chartTemplate('startup', 'arjun'),
            [{ op: 'create_pod', ref: 'new:qa', name: 'qa', parent: 'product', lead: { title: 'QA Lead', holder: 'scout' } }, { op: 'create_position', pod: 'new:qa', title: 'QA Tester', count: 2 }],
            [{ op: 'update_position', position: 'p-fe-1', pod: 'sales', lead: true }, { op: 'update_pod', pod: 'backend', parent: null, purpose: 'The API' }, { op: 'remove_position', position: 'p-sdr-2' }],
        ]
        for (const [at, ops] of batches.entries()) {
            const chart = at === 0 ? EMPTY : sampleChart()
            const first = lens(chart, ops)
            const again = diffChartOps(chart, first)
            expect(shape(lens(chart, again))).toEqual(shape(first))
            // And the batch counts the same, however it is written.
            expect(spaces.summarizeChartOps(again)).toEqual(spaces.summarizeChartOps(ops))
            // The pen is stable: writing what it reads changes nothing.
            expect(diffChartOps(chart, lens(chart, again))).toEqual(again)
        }
    })

    it('makes a pod before the pod under it, and names every position it makes', () => {
        let draft = lens(sampleChart())
        const child = addPod(draft)
        draft = done(child)
        const parent = addPod(draft)
        draft = done(parent)
        // The first pod made goes under the second.
        draft = done(movePod(draft, idOf(child), idOf(parent)))
        draft = done(addPosition(draft, idOf(child), { title: 'Engineer' }))
        const ops = diffChartOps(sampleChart(), draft)
        expect(ops.map((op) => (op.op === 'create_pod' ? `pod ${op.ref} under ${op.parent ?? 'the top'}` : op.op === 'create_position' ? `position ${op.ref} in ${op.pod}` : op.op))).toEqual([
            `pod ${idOf(parent)} under the top`,
            `pod ${idOf(child)} under ${idOf(parent)}`,
            `position new:p001 in ${idOf(child)}`,
        ])
    })

    it('a pod under one the reader cannot see changes only when it is moved', () => {
        const chart: spaces.Chart = { pods: [{ ...sampleChart().pods[0]!, id: 'eng', spaceId: 's-eng', name: 'eng', spaceName: 'eng', parentHidden: true }], positions: [] }
        expect(diffChartOps(chart, lens(chart))).toEqual([])
        expect(diffChartOps(chart, done(movePod(lens(chart), 'eng', undefined)))).toEqual([{ op: 'update_pod', pod: 'eng', parent: null }])
    })
})

describe('gestures', () => {
    it('a new pod can start with its lead held: a top-level one led by the person drafting has nothing wrong with it', () => {
        const made = addPod(lens(sampleChart()), undefined, 'priya')
        const draft = done(made)
        expect(spaces.leadOf(draft, idOf(made))).toMatchObject({ title: 'Lead', holder: 'priya', origin: 'made-with' })
        expect(draftProblems(sampleChart(), draft, members)).toEqual([])
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'create_pod', ref: idOf(made), name: 'new-pod', visibility: 'open', lead: { title: 'Lead', holder: 'priya' } }])
    })

    it('a new pod has an open lead, and a top-level one is a problem until a person leads it', () => {
        const made = addPod(lens(sampleChart()))
        let draft = done(made)
        const pod = idOf(made)
        expect(spaces.leadOf(draft, pod)).toMatchObject({ title: 'Lead', origin: 'made-with' })
        expect(draftProblems(sampleChart(), draft, members).map((p) => p.text)).toEqual(['new-pod is a top-level pod, so its lead must be a person: it is open.'])
        draft = done(fillPosition(draft, madeWithId(pod), 'scout'))
        expect(draftProblems(sampleChart(), draft, members)[0]?.text).toBe('new-pod is a top-level pod, so its lead must be a person: Scout is an agent.')
        draft = done(fillPosition(draft, madeWithId(pod), 'priya'))
        expect(draftProblems(sampleChart(), draft, members)).toEqual([])
        draft = done(renamePod(draft, pod, '  growth  '))
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'create_pod', ref: pod, name: 'growth', visibility: 'open', lead: { title: 'Lead', holder: 'priya' } }])
        // Under a pod, an agent may lead it.
        expect(draftProblems(sampleChart(), done(fillPosition(done(movePod(draft, pod, 'product')), madeWithId(pod), 'scout')), members)).toEqual([])
    })

    it('a member dropped on a position takes it, and swaps with its holder when both are in the pod', () => {
        const draft = lens(sampleChart())
        // Priya is in sales already: she and Arjun trade places.
        const swapped = done(fillPosition(draft, 'p-sales', 'priya'))
        expect(spaces.positionsIn(swapped, 'sales').slice(0, 2).map((p) => [p.title, p.holder])).toEqual([['Head of Sales', 'priya'], ['SDR', 'arjun']])
        expect(diffChartOps(sampleChart(), swapped)).toEqual([
            { op: 'update_position', position: 'p-sales', holder: 'priya' },
            { op: 'update_position', position: 'p-sdr-1', holder: 'arjun' },
        ])
        // Tushar is not: he takes the open one.
        expect(diffChartOps(sampleChart(), done(fillPosition(draft, 'p-sdr-2', 'tushar')))).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        expect(diffChartOps(sampleChart(), done(emptyPosition(draft, 'p-sdr-1')))).toEqual([{ op: 'update_position', position: 'p-sdr-1', holder: null }])
    })

    it('a member dropped on a pod they are already in is drawn, and marked', () => {
        const draft = done(addPosition(lens(sampleChart()), 'sales', { title: 'Closer', holder: 'priya' }))
        expect(draftProblems(sampleChart(), draft, members).map((p) => p.text)).toEqual(['Priya holds 2 positions in sales: a member holds one position in a pod.'])
    })

    it('a position moves to another pod and leads nothing there; duplicating one makes an open one like it', () => {
        const draft = lens(sampleChart())
        const moved = done(movePosition(draft, 'p-fe-1', 'backend'))
        expect(diffChartOps(sampleChart(), moved)).toEqual([{ op: 'update_position', position: 'p-fe-1', pod: 'backend' }])
        // Moving a lead out leaves its pod with none, which the app can see.
        const headless = done(movePosition(draft, 'p-be-lead', 'frontend'))
        expect(headless.positions.find((p) => p.id === 'p-be-lead')?.lead).toBe(false)
        expect(draftProblems(sampleChart(), headless, members).map((p) => p.text)).toContain('backend has no lead position: make one of its positions the lead.')

        const copy = duplicatePosition(draft, sampleChart(), 'p-fe-1')
        expect(diffChartOps(sampleChart(), done(copy))).toEqual([{ op: 'create_position', ref: idOf(copy), pod: 'frontend', title: 'Frontend Engineer', manual: { assetId: 'a-fe' } }])
        // A manual is a file in one space: a copy made in another pod goes without it, and says so.
        const elsewhere = duplicatePosition(draft, sampleChart(), 'p-fe-1', 'sales')
        expect(diffChartOps(sampleChart(), done(elsewhere))).toEqual([{ op: 'create_position', ref: idOf(elsewhere), pod: 'sales', title: 'Frontend Engineer' }])
        expect(elsewhere).toMatchObject({ note: "The copy of Frontend Engineer has no manual: a manual is a file in one pod's space." })
    })

    it('a pod moves under another or to the top, and never under itself', () => {
        const draft = lens(sampleChart())
        expect(diffChartOps(sampleChart(), done(movePod(draft, 'sales', 'product')))).toEqual([{ op: 'update_pod', pod: 'sales', parent: 'product' }])
        expect(diffChartOps(sampleChart(), done(movePod(draft, 'frontend', undefined)))).toEqual([{ op: 'update_pod', pod: 'frontend', parent: null }])
        expect(refusal(movePod(draft, 'product', 'frontend'))).toBe('product cannot be under itself.')
        expect(refusal(movePod(draft, 'product', 'product'))).toBe('product cannot be under itself.')
    })

    it('making a new position the lead of a new pod trades it with the lead the pod is made with', () => {
        const made = addPod(lens(sampleChart()), 'product')
        const pod = idOf(made)
        let draft = done(fillPosition(done(made), madeWithId(pod), 'tushar'))
        const added = addPosition(draft, pod, { title: 'QA Lead', holder: 'scout' })
        draft = done(added)
        const led = makeLead(draft, idOf(added))
        // The id answered is where the position now is.
        expect(idOf(led)).toBe(madeWithId(pod))
        expect(diffChartOps(sampleChart(), done(led))).toEqual([
            { op: 'create_pod', ref: pod, name: 'new-pod', visibility: 'open', parent: 'product', lead: { title: 'QA Lead', holder: 'scout' } },
            { op: 'create_position', ref: idOf(added), pod, title: 'Lead', holder: 'tushar' },
        ])
        // In a pod on the chart it is one change: Harbor takes the lead from the other.
        expect(diffChartOps(sampleChart(), done(makeLead(lens(sampleChart()), 'p-sdr-1')))).toEqual([{ op: 'update_position', position: 'p-sdr-1', lead: true }])
    })

    it('an existing position made the lead of a new pod takes the place of the open lead the pod was made with, in one batch', () => {
        const made = addPod(lens(sampleChart()), 'product')
        const pod = idOf(made)
        const moved = done(movePosition(done(made), 'p-fe-1', pod))
        const led = makeLead(moved, 'p-fe-1')
        // No empty "Lead" is left behind: the pod has the one position, and it leads.
        expect(idOf(led)).toBe('p-fe-1')
        expect(spaces.positionsIn(done(led), pod).map((p) => [p.id, p.title, p.lead])).toEqual([['p-fe-1', 'Frontend Engineer', true]])
        expect(draftProblems(sampleChart(), done(led), members)).toEqual([])
        const ops = diffChartOps(sampleChart(), done(led))
        expect(ops).toEqual([
            { op: 'create_pod', ref: pod, name: 'new-pod', visibility: 'open', parent: 'product', lead: { ref: 'new:lead-pod001' } },
            { op: 'update_position', position: 'p-fe-1', pod, lead: true },
            { op: 'remove_position', position: 'new:lead-pod001' },
        ])
        // Read back and written again it is the same batch, so the next gesture starts from the same draft.
        expect(shape(lens(sampleChart(), ops))).toEqual(shape(done(led)))
        expect(diffChartOps(sampleChart(), lens(sampleChart(), ops))).toEqual(ops)
    })

    it('a lead the pod was made with that someone holds stays under the new lead, and is then removed or moved like any position', () => {
        const made = addPod(lens(sampleChart()), 'product')
        const pod = idOf(made)
        let draft = done(fillPosition(done(made), madeWithId(pod), 'priya'))
        draft = done(makeLead(done(movePosition(draft, 'p-fe-1', pod)), 'p-fe-1'))
        // Priya was put there: she keeps the position.
        expect(spaces.positionsIn(draft, pod).map((p) => [p.title, p.lead, p.holder])).toEqual([['Frontend Engineer', true, 'scout'], ['Lead', false, 'priya']])
        expect(diffChartOps(sampleChart(), draft)).toEqual([
            { op: 'create_pod', ref: pod, name: 'new-pod', visibility: 'open', parent: 'product', lead: { title: 'Lead', holder: 'priya' } },
            { op: 'update_position', position: 'p-fe-1', pod, lead: true },
        ])
        // Removed: named, and removed by its name.
        expect(diffChartOps(sampleChart(), done(removePosition(draft, madeWithId(pod)))).at(-1)).toEqual({ op: 'remove_position', position: 'new:lead-pod001' })
        // Moved to another pod: named, and sent there with its holder.
        const sent = done(movePosition(draft, madeWithId(pod), 'sales'))
        expect(diffChartOps(sampleChart(), sent)).toEqual([
            { op: 'create_pod', ref: pod, name: 'new-pod', visibility: 'open', parent: 'product', lead: { ref: 'new:lead-pod001', title: 'Lead', holder: 'priya' } },
            { op: 'update_position', position: 'p-fe-1', pod, lead: true },
            { op: 'update_position', position: 'new:lead-pod001', pod: 'sales' },
        ])
        expect(shape(lens(sampleChart(), diffChartOps(sampleChart(), sent)))).toEqual(shape(sent))
        // And when its own pod is then dropped from the draft, it is a position made where it now is.
        expect(diffChartOps(sampleChart(), done(removePod(sent, sampleChart(), pod)))).toEqual([{ op: 'create_position', ref: 'new:lead-pod001', pod: 'sales', title: 'Lead', holder: 'priya' }])
        // While it leads the pod it was made with, it stays with it.
        expect(refusal(movePosition(done(made), madeWithId(pod), 'sales'))).toContain('make another position its lead to move this one')
    })

    it('removing: a lead stays until another leads, a pod with pods under it stays, and a dropped draft pod gives back what was moved into it', () => {
        const draft = lens(sampleChart())
        expect(refusal(removePosition(draft, 'p-sales'))).toBe('A pod keeps one lead: make another position its lead first.')
        expect(diffChartOps(sampleChart(), done(removePosition(draft, 'p-sdr-3')))).toEqual([{ op: 'remove_position', position: 'p-sdr-3' }])
        expect(refusal(removePod(draft, sampleChart(), 'product'))).toBe('product has pods under it: move or remove them first.')
        // Its positions go with it: one change, not one for each.
        expect(diffChartOps(sampleChart(), done(removePod(draft, sampleChart(), 'sales')))).toEqual([{ op: 'remove_pod', pod: 'sales' }])

        const made = addPod(draft)
        const withMoved = done(movePosition(done(made), 'p-sdr-2', idOf(made)))
        // The lead a new pod is made with is a lead like any other: it goes once another position leads.
        expect(refusal(removePosition(withMoved, madeWithId(idOf(made))))).toBe('A pod keeps one lead: make another position its lead first.')
        // Dropping the new pod is not removing the position that was dragged into it.
        expect(diffChartOps(sampleChart(), done(removePod(withMoved, sampleChart(), idOf(made))))).toEqual([])
    })

    it('renames in place, and refuses a change to an archived pod', () => {
        const draft = lens(sampleChart())
        expect(diffChartOps(sampleChart(), done(renamePosition(draft, 'p-sdr-1', 'Account Executive')))).toEqual([{ op: 'update_position', position: 'p-sdr-1', title: 'Account Executive' }])
        expect(diffChartOps(sampleChart(), done(renamePod(draft, 'sales', 'revenue')))).toEqual([{ op: 'update_pod', pod: 'sales', name: 'revenue' }])
        const frozen = lens({ ...sampleChart(), pods: sampleChart().pods.map((p) => (p.id === 'sales' ? { ...p, archived: true } : p)) })
        expect(refusal(addPosition(frozen, 'sales'))).toBe('sales is archived: unarchive its space to change it.')
    })

    it('marks what the draft made or changed', () => {
        const made = addPod(lens(sampleChart()), 'sales')
        const draft = done(fillPosition(done(made), 'p-sdr-2', 'tushar'))
        const pending = pendingIn(sampleChart(), draft)
        expect([...pending.pods]).toEqual([idOf(made)])
        expect([...pending.positions].sort()).toEqual([madeWithId(idOf(made)), 'p-sdr-2'].sort())
    })
})

describe('a manual is a file in one pod’s space', () => {
    it('names a file only for the pod it is in: a position the draft moved is not where its file is', () => {
        // Moved to backend in the draft, the engineer's manual is still a file in frontend.
        const moved = done(movePosition(lens(sampleChart()), 'p-fe-1', 'backend'))
        // A plain move says nothing of the manual: Harbor copies it.
        expect(diffChartOps(sampleChart(), moved)).toEqual([{ op: 'update_position', position: 'p-fe-1', pod: 'backend' }])
        // A copy beside it lands in backend, where that file is not.
        const beside = duplicatePosition(moved, sampleChart(), 'p-fe-1')
        expect(diffChartOps(sampleChart(), done(beside))[0]).toEqual({ op: 'create_position', ref: idOf(beside), pod: 'backend', title: 'Frontend Engineer' })
        expect(beside).toMatchObject({ note: "The copy of Frontend Engineer has no manual: a manual is a file in one pod's space." })
        // A copy left behind in frontend is in the file's own pod.
        const behind = duplicatePosition(moved, sampleChart(), 'p-fe-1', 'frontend')
        expect(diffChartOps(sampleChart(), done(behind))[0]).toEqual({ op: 'create_position', ref: idOf(behind), pod: 'frontend', title: 'Frontend Engineer', manual: { assetId: 'a-fe' } })
        expect('note' in behind && behind.note).toBeFalsy()
    })

    it('does not carry a file to another pod when a copy that names one is moved', () => {
        const copy = duplicatePosition(lens(sampleChart()), sampleChart(), 'p-fe-1')
        const sent = movePosition(done(copy), idOf(copy), 'sales')
        expect(diffChartOps(sampleChart(), done(sent))).toEqual([{ op: 'create_position', ref: idOf(copy), pod: 'sales', title: 'Frontend Engineer' }])
        expect(sent).toMatchObject({ note: "Frontend Engineer moves without its manual: a manual is a file in one pod's space." })
        // A position on the chart that a change gave a file, then moved: the file is not named, and Harbor copies the manual it has.
        const given = lens(sampleChart(), [{ op: 'update_position', position: 'p-fe-2', manual: { assetId: 'a-fe' } }])
        expect(diffChartOps(sampleChart(), done(movePosition(given, 'p-fe-2', 'sales')))).toEqual([{ op: 'update_position', position: 'p-fe-2', pod: 'sales' }])
        // A manual the draft writes is text, and goes wherever the position goes.
        const written = done(addPosition(lens(sampleChart()), 'frontend', { title: 'Writer', manualSpec: { path: 'manuals/writer.md', content: '# Writer' } }))
        const id = written.positions.at(-1)!.id
        expect(diffChartOps(sampleChart(), done(movePosition(written, id, 'sales')))).toEqual([{ op: 'create_position', ref: id, pod: 'sales', title: 'Writer', manual: { path: 'manuals/writer.md', content: '# Writer' } }])
    })
})

describe('problems are the draft’s own (harbor checks the pods a batch changes)', () => {
    /** A chart with something already odd on it: sales, at the top, has no one leading it. */
    const odd = (): spaces.Chart => ({ ...sampleChart(), positions: sampleChart().positions.map((p) => (p.id === 'p-sales' ? { ...p, holder: undefined } : p)) })

    it('counts as changed the pods Harbor does: made, renamed, moved, removed, and where a position is made, changed, removed or moved', () => {
        const chart = sampleChart()
        expect([...touchedPods(chart, lens(chart))]).toEqual([])
        expect([...touchedPods(chart, done(movePosition(lens(chart), 'p-fe-1', 'backend')))].sort()).toEqual(['backend', 'frontend'])
        expect([...touchedPods(chart, done(removePod(lens(chart), chart, 'sales')))]).toEqual(['sales'])
        // A pod under another changes the one that is made or moved, not the one it goes under.
        const made = addPod(lens(chart), 'product')
        expect([...touchedPods(chart, done(made))]).toEqual([idOf(made)])
        expect([...touchedPods(chart, done(movePod(lens(chart), 'sales', 'product')))]).toEqual(['sales'])
    })

    it('says nothing of an oddity elsewhere on the chart, and says it once the draft changes that pod', () => {
        const chart = odd()
        const elsewhere = done(addPosition(lens(chart), 'frontend', { title: 'Designer' }))
        expect(draftProblems(chart, elsewhere, members)).toEqual([])
        const there = done(addPosition(lens(chart), 'sales', { title: 'Closer' }))
        expect(draftProblems(chart, there, members).map((p) => p.text)).toEqual(['sales is a top-level pod, so its lead must be a person: it is open.'])
    })

    it('asks whoever applies the batch to be in the space of every existing pod it changes, and offers to join an open one', () => {
        const chart = sampleChart()
        const inSales = done(addPosition(lens(chart), 'sales', { title: 'Closer' }))
        // It is the pod's channel that is asked: a space's id, never the pod's (2026-12-02).
        expect(draftProblems(chart, inSales, members, { memberOf: new Set(['s-product', 'sales']) })).toEqual([
            { text: 'Join #sales first: changing a pod is an act in its channel.', podId: 'sales', join: { spaceId: 's-sales', name: 'sales' } },
        ])
        expect(draftProblems(chart, inSales, members, { memberOf: new Set(['s-sales']) })).toEqual([])
        // A member who will propose the draft is not asked: whoever applies it is.
        expect(draftProblems(chart, inSales, members)).toEqual([])
        // A pod taken off the chart is changed too, though it is no longer drawn.
        expect(draftProblems(chart, done(removePod(lens(chart), chart, 'sales')), members, { memberOf: new Set() })).toEqual([
            { text: 'Join #sales first: changing a pod is an act in its channel.', join: { spaceId: 's-sales', name: 'sales' } },
        ])
        // A pod the draft makes has no space yet, and the pod it goes under is not changed by it.
        const made = addPod(lens(chart), 'product')
        expect(draftProblems(chart, done(addPosition(done(made), idOf(made), { title: 'Engineer' })), members, { memberOf: new Set() })).toEqual([])
    })

    it('flags a change to an archived pod, and none for taking it off the chart or putting a pod under it', () => {
        const chart: spaces.Chart = { ...sampleChart(), pods: sampleChart().pods.map((p) => (p.id === 'sales' ? { ...p, archived: true } : p)) }
        // A proposal written before the pod was archived still names a change to it.
        const changed = lens(chart, [{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        expect(draftProblems(chart, changed, members)).toEqual([{ text: 'sales is archived: unarchive its space to change it, or take it off the chart.', podId: 'sales' }])
        expect(draftProblems(chart, done(removePod(lens(chart), chart, 'sales')), members)).toEqual([])
        // Harbor lets a pod be made or moved under an archived one: only the pod that is made or moves is changed.
        const under = addPod(lens(chart), 'sales')
        expect(refusal(under)).toBe('')
        expect(diffChartOps(chart, done(under))[0]).toMatchObject({ op: 'create_pod', parent: 'sales' })
        expect(diffChartOps(chart, done(movePod(lens(chart), 'backend', 'sales')))).toEqual([{ op: 'update_pod', pod: 'backend', parent: 'sales' }])
        expect(draftProblems(chart, done(movePod(lens(chart), 'backend', 'sales')), members)).toEqual([])
        // The archived pod itself is not moved, nor given a position.
        expect(refusal(movePod(lens(chart), 'sales', 'product'))).toBe('sales is archived: unarchive its space to change it.')
    })
})

describe('who can apply a draft', () => {
    const chart = sampleChart()
    const tushar = { memberId: 'tushar', admin: false } // leads frontend
    it('an admin applies anything; a lead applies what is in their pod or under it; everyone else proposes', () => {
        const inFrontend = done(addPosition(lens(chart), 'frontend', { title: 'Designer' }))
        expect(applyBlockers(chart, inFrontend, { memberId: 'arjun', admin: true })).toEqual([])
        expect(applyBlockers(chart, inFrontend, tushar)).toEqual([])
        expect(applyBlockers(chart, inFrontend, { memberId: 'priya', admin: false })).toEqual(['Only an admin, or the person who leads frontend or a pod above it, can change it.'])
        // A pod under his own is his to make, with positions in it; one at the top is an admin's.
        const under = addPod(lens(chart), 'frontend')
        expect(applyBlockers(chart, done(addPosition(done(under), idOf(under))), tushar)).toEqual([])
        expect(applyBlockers(chart, done(addPod(lens(chart))), tushar)).toEqual(['Only an admin can make, move or remove a top-level pod.'])
        // His own pod is not his to lift out: that is for whoever manages the pod above.
        expect(applyBlockers(chart, done(movePod(lens(chart), 'frontend', undefined)), tushar)).toEqual(expect.arrayContaining(['Only an admin, or the person who leads product or a pod above it, can change it.']))
        // Arjun leads product, so frontend under it is his too, without being an admin.
        expect(applyBlockers(chart, inFrontend, { memberId: 'arjun', admin: false })).toEqual([])
    })

    it('a pod under one the member cannot see: an admin moves or removes it, and anyone else is told it takes leading what it is under', () => {
        const hidden: spaces.Chart = { pods: [{ ...sampleChart().pods[0]!, id: 'eng', spaceId: 's-eng', name: 'eng', spaceName: 'eng', parentHidden: true }], positions: [{ ...sampleChart().positions[0]!, id: 'e-lead', podId: 'eng', holder: 'tushar' }] }
        const lifted = done(movePod(lens(hidden), 'eng', undefined))
        const gone = done(removePod(lens(hidden), hidden, 'eng'))
        expect(applyBlockers(hidden, lifted, { memberId: 'arjun', admin: true })).toEqual([])
        expect(applyBlockers(hidden, gone, { memberId: 'arjun', admin: true })).toEqual([])
        // Tushar leads eng itself, which is not the pod it is under.
        const above = 'Only an admin, or the person who leads the pod eng is under or a pod above it, can move or remove it.'
        expect(applyBlockers(hidden, gone, tushar)).toEqual([above])
        expect(applyBlockers(hidden, lifted, tushar)).toEqual([above, 'Only an admin can make, move or remove a top-level pod.'])
    })
})

describe('the review', () => {
    const ctx = { members, selfId: 'arjun', inSpace: (spaceId: string, memberId: string) => (spaceId === 's-sales' && memberId === 'priya' ? true : spaceId === 's-backend' ? false : undefined) }
    const said = (draft: DraftChart) => Object.fromEntries(reviewDraft(chartWithWork(), draft, ctx).map((s) => [s.title, s.lines]))
    function chartWithWork(): spaces.Chart {
        const chart = sampleChart()
        return { ...chart, positions: chart.positions.map((p) => (p.id === 'p-sdr-1' ? { ...p, liveTasks: 3 } : p)) }
    }

    it('says which spaces are created and who joins them', () => {
        const made = addPod(lens(chartWithWork()), 'sales')
        const pod = idOf(made)
        let draft = done(renamePod(done(made), pod, 'sdrs'))
        draft = done(fillPosition(draft, madeWithId(pod), 'scout'))
        draft = done(addPosition(draft, pod, { title: 'SDR', holder: 'tushar' }))
        const review = said(draft)
        // Its own channel is autonomous, and an agent leads it, so the agent runs it (2026-12-02).
        expect(review['Spaces that will be created']).toEqual(['#sdrs, open to everyone in the team, under #sales. Autonomous: Scout, who leads it, is its DRI.'])
        expect(review['Who joins which space']).toEqual([
            'You join #sdrs as its first member.',
            'Scout joins #sdrs to hold Lead.',
            'Tushar joins #sdrs to hold SDR.',
        ])
        expect(review['New positions']).toEqual(['#sdrs: Lead (Scout), SDR (Tushar).'])
        // One message in the pod names them both and notifies the person. It starts no turn for the agent. A new space has no tasks to follow anyone.
        expect(review['Who is told']).toEqual(['One message in #sdrs names Scout and Tushar, and notifies Tushar. It does not start Scout: an agent starts when someone gives it a task or mentions it.'])
    })

    it('says who is told and what follows them: one message a pod, which starts no agent, and their own open tasks there', () => {
        // A person given a position in a pod that exists.
        expect(said(done(fillPosition(lens(chartWithWork()), 'p-sdr-1', 'tushar')))['Who is told']).toEqual(['One message in #sales tells Tushar. Any open tasks Tushar already has in #sales follow the position.'])
        // Two in one pod are one message.
        const two = done(fillPosition(done(fillPosition(lens(chartWithWork()), 'p-sdr-2', 'tushar')), 'p-sdr-3', 'scout'))
        expect(said(two)['Who is told']).toEqual(['One message in #sales names Tushar and Scout, and notifies Tushar. It does not start Scout: an agent starts when someone gives it a task or mentions it. Any open tasks they already have in #sales follow the position.'])
        // Whoever applies the batch posts the message: Arjun is not told of a position he gives himself, but his tasks there follow it.
        const mine = done(fillPosition(lens(chartWithWork()), 'p-fe-2', 'arjun'))
        expect(said(mine)['Who is told']).toEqual(['Any open tasks you already have in #frontend follow the position.'])
        // And since he must be in #frontend to change it, the batch does not put him there.
        expect(said(mine)['Who joins which space']).toBeUndefined()
        // Proposed, someone else applies it: he is told like anyone, and may be put in the space.
        const proposed = Object.fromEntries(reviewDraft(chartWithWork(), mine, { ...ctx, applies: false }).map((s) => [s.title, s.lines]))
        expect(proposed['Who is told']).toEqual(['One message in #frontend tells you. Any open tasks you already have in #frontend follow the position.', 'Whoever applies this is not told of a position they take themselves.'])
        expect(proposed['Who joins which space']).toEqual(['You join #frontend to hold Frontend Engineer, if not in it already.'])
        // A position emptied seats no one: no one is told.
        expect(said(done(emptyPosition(lens(chartWithWork()), 'p-sdr-1')))['Who is told']).toBeUndefined()
    })

    it('still says the member applying joins the pods under one they come to lead: those are not pods the batch changes', () => {
        const asTushar = { ...ctx, selfId: 'tushar' }
        const review = Object.fromEntries(reviewDraft(chartWithWork(), done(fillPosition(lens(chartWithWork()), 'p-pm', 'tushar')), asTushar).map((s) => [s.title, s.lines]))
        expect(review['Who joins which space']).toEqual([
            'You join #frontend as the lead of #product, the pod above, if not in it already.',
            'You join #backend as the lead of #product, the pod above.',
        ])
    })

    it('does not say "you" of a draft that is proposed: whoever applies it is someone else', () => {
        const made = addPod(lens(chartWithWork()), 'sales')
        const pod = idOf(made)
        const draft = done(fillPosition(done(renamePod(done(made), pod, 'sdrs')), madeWithId(pod), 'arjun'))
        const proposed = Object.fromEntries(reviewDraft(chartWithWork(), draft, { ...ctx, applies: false }).map((s) => [s.title, s.lines]))
        // Arjun leads sales, so he is named twice over; what is said once is that he joins.
        expect(proposed['Who joins which space']).toEqual(['Whoever applies this joins #sdrs as its first member.', 'You join #sdrs to hold Lead.'])
        // Applying it himself, he is the first member and nothing more needs saying.
        expect(said(draft)['Who joins which space']).toEqual(['You join #sdrs as its first member.'])
    })

    it('says who a position passes to and how many open tasks follow it', () => {
        const review = said(done(fillPosition(lens(chartWithWork()), 'p-sdr-1', 'tushar')))
        expect(review['Positions that change hands']).toEqual(['SDR in #sales: Priya → Tushar. 3 open tasks follow the position to them.'])
        expect(review['Who joins which space']).toEqual(['Tushar joins #sales to hold SDR, if not in it already.'])
        expect(said(done(emptyPosition(lens(chartWithWork()), 'p-sdr-1')))['Positions that change hands']).toEqual(['SDR in #sales: Priya → open. Its 3 open tasks wait, unassigned, for the next holder.'])
    })

    it('says a moved position takes a copy of its manual and leaves its tasks behind', () => {
        const review = said(done(movePosition(lens(chartWithWork()), 'p-fe-1', 'backend')))
        expect(review['Positions that move pods']).toEqual([
            'Frontend Engineer moves from #frontend to #backend, with Scout. Its manual manuals/frontend-engineer.md is copied to #backend; a file already at that path there is used as it is. Its 2 open tasks stay in #frontend, unassigned, for anyone to take.',
        ])
        expect(review['Who joins which space']).toEqual(['Scout joins #backend to hold Frontend Engineer.'])
    })

    it('says a pod\'s new lead joins the pods under it', () => {
        const review = said(done(fillPosition(lens(chartWithWork()), 'p-pm', 'priya')))
        expect(review['Who joins which space']).toEqual([
            'Priya joins #product to hold Product Manager, if not in it already.',
            'Priya joins #frontend as the lead of #product, the pod above, if not in it already.',
            'Priya joins #backend as the lead of #product, the pod above.',
        ])
        // A pod moved under another gains the lead above it.
        // Arjun leads sales and is applying this: to move frontend he is in its space already, so the batch puts him nowhere new.
        expect(said(done(movePod(lens(chartWithWork()), 'frontend', 'sales')))['Who joins which space']).toBeUndefined()
        // Proposed, whoever applies it is someone else, and he may be put there.
        expect(Object.fromEntries(reviewDraft(chartWithWork(), done(movePod(lens(chartWithWork()), 'frontend', 'sales')), { ...ctx, applies: false }).map((s) => [s.title, s.lines]))['Who joins which space'])
            .toEqual(['You join #frontend as the lead of #sales, the pod above, if not in it already.'])
    })

    it('says what comes off the chart, and that the space stays', () => {
        const review = said(done(removePod(lens(chartWithWork()), chartWithWork(), 'sales')))
        expect(review['Taken off the chart']).toEqual(['#sales comes off the chart with its 4 positions. Its channel #sales, with its messages, files and tasks, stays.'])
        expect(said(done(removePosition(lens(chartWithWork()), 'p-sdr-1')))['Taken off the chart']).toEqual(['SDR in #sales is removed. Its 3 open tasks stay with Priya.'])
        // Tasks that were waiting on an open position have no one to stay with.
        const waiting = { ...chartWithWork(), positions: chartWithWork().positions.map((p) => (p.id === 'p-sdr-2' ? { ...p, liveTasks: 1 } : p)) }
        expect(Object.fromEntries(reviewDraft(waiting, done(removePosition(lens(waiting), 'p-sdr-2')), ctx).map((s) => [s.title, s.lines]))['Taken off the chart']).toEqual(['SDR in #sales is removed. Its 1 open task stays in #sales, unassigned.'])
    })

    it('counts a template\'s manuals instead of listing each', () => {
        const review = Object.fromEntries(reviewDraft(EMPTY, lens(EMPTY, spaces.chartTemplate('startup', 'arjun')), ctx).map((s) => [s.title, s.lines]))
        expect(review['Spaces that will be created']).toHaveLength(7)
        expect(review['Manuals written']).toEqual(['13 manuals, one for each job, as files in their pods\' channels. A file already at that path is used as it is.'])
        expect(review['Who joins which space']?.[0]).toBe('You join each of the 7 new spaces as its first member.')
    })
})

describe('a pod’s channel (2026-12-02: "pods share the same channel")', () => {
    const facts: SpaceFacts = new Map([['s-design', { name: 'design', visibility: 'open' as const, autonomous: true, dri: 'scout' }]])
    const ctx = { members, selfId: 'arjun' }
    const said = (chart: spaces.Chart, draft: DraftChart) => Object.fromEntries(reviewDraft(chart, draft, ctx).map((s) => [s.title, s.lines]))
    /** A new pod under product, named, led by Priya. */
    const newPod = (draft: DraftChart, name: string): { draft: DraftChart; id: string } => {
        const made = addPod(draft, 'product', 'priya')
        return { draft: done(renamePod(done(made), idOf(made), name)), id: idOf(made) }
    }

    it('reads the channel a change names: its own, a space, or a pod made earlier in the batch, and skips what Harbor refuses', () => {
        const { draft, skipped } = applyChartOps(sampleChart(), [
            { op: 'create_pod', ref: 'new:a', name: 'web', parent: 'product', autonomous: false, visibility: 'private' },
            { op: 'create_pod', ref: 'new:b', name: 'mobile', parent: 'product', space: 'new:a' },
            { op: 'create_pod', ref: 'new:c', name: 'growth', parent: 'product', space: 's-design' },
            { op: 'update_pod', pod: 'sales', space: 'new:a' },
            // A shared channel's settings are the space's; a space no one here knows is not drawn.
            { op: 'create_pod', ref: 'new:d', name: 'ops', space: 's-sales', visibility: 'open' },
            { op: 'update_pod', pod: 'backend', space: 's-nowhere' },
        ], facts)
        const byId = new Map(draft.pods.map((p) => [p.id, p]))
        expect(byId.get('new:a')).toMatchObject({ spaceId: 'new:a', spaceName: 'web', autonomous: false, visibility: 'private' })
        expect(byId.get('new:b')).toMatchObject({ spaceId: 'new:a', spaceName: 'web', autonomous: false, visibility: 'private' })
        expect(byId.get('new:c')).toMatchObject({ spaceId: 's-design', spaceName: 'design', autonomous: true, dri: 'scout' })
        expect(byId.get('sales')).toMatchObject({ spaceId: 'new:a', spaceName: 'web' })
        expect(skipped.map((skip) => skip.why)).toEqual(['ops shares a channel, so its visibility and autonomy are that space\'s', 'a space you are not a member of'])
    })

    it('a pod dropped from the palette has its own autonomous channel; its channel can be made private or regular', () => {
        const { draft, id } = newPod(lens(sampleChart()), 'web')
        expect(draft.pods.find((p) => p.id === id)).toMatchObject({ spaceId: id, spaceName: 'web', autonomous: true })
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'create_pod', ref: id, name: 'web', visibility: 'open', parent: 'product', lead: { title: 'Lead', holder: 'priya' } }])
        const regular = done(setPodAutonomous(done(setPodVisibility(draft, id, 'private')), id, false))
        expect(diffChartOps(sampleChart(), regular)).toEqual([{ op: 'create_pod', ref: id, name: 'web', visibility: 'private', autonomous: false, parent: 'product', lead: { title: 'Lead', holder: 'priya' } }])
        expect(said(sampleChart(), regular)['Spaces that will be created']).toEqual(['#web, private, under #product. A regular space: agents there work when they are asked.'])
        // With a person leading it, no agent runs it until one is named.
        expect(said(sampleChart(), draft)['Spaces that will be created']).toEqual(['#web, open to everyone in the team, under #product. Autonomous: no agent runs it until one is named its DRI in its settings.'])
        // A space that exists keeps its settings.
        expect(refusal(setPodAutonomous(draft, 'sales', true))).toContain('changed in its settings')
    })

    it('shares another pod’s channel: a space that exists by its id, a new one by its pod’s ref, made after that pod', () => {
        const made = newPod(lens(sampleChart()), 'web')
        const web = made.id
        let draft = made.draft
        draft = done(shareChannel(draft, web, 'frontend'))
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'create_pod', ref: web, name: 'web', space: 's-frontend', parent: 'product', lead: { title: 'Lead', holder: 'priya' } }])
        expect(said(sampleChart(), draft)['Channels']).toEqual(['#web will share #frontend with #frontend.'])
        expect(said(sampleChart(), draft)['Spaces that will be created']).toBeUndefined()
        // Made first, it shares the channel of a pod made after it: the batch makes that pod first.
        const second = newPod(draft, 'qa')
        draft = done(shareChannel(done(shareChannel(second.draft, web, second.id)), 'sales', second.id))
        expect(diffChartOps(sampleChart(), draft)).toEqual([
            { op: 'create_pod', ref: second.id, name: 'qa', visibility: 'open', parent: 'product', lead: { title: 'Lead', holder: 'priya' } },
            { op: 'create_pod', ref: web, name: 'web', space: second.id, parent: 'product', lead: { title: 'Lead', holder: 'priya' } },
            { op: 'update_pod', pod: 'sales', space: second.id },
        ])
        expect(said(sampleChart(), draft)['Channels']).toEqual([
            '#sales moves to #qa, which it will share with #web and #qa. Its holders join it there and its manuals are copied; its tasks stay in #sales.',
            '#web will share #qa with #sales and #qa.',
        ])
        // Read back, it is the same draft.
        expect(shape(lens(sampleChart(), diffChartOps(sampleChart(), draft)))).toEqual(shape(draft))
        // The pod whose new channel others share keeps it: they would be left in a channel nothing makes.
        expect(refusal(shareChannel(draft, second.id, 'frontend'))).toBe('Other pods share #qa, the channel this draft makes for qa: move them first.')
        // Dropped, it hands its channel to a new pod that shares it. One on the chart cannot take it.
        expect(refusal(removePod(draft, sampleChart(), second.id))).toBe('')
        const handed = done(removePod(done(shareChannel(draft, 'sales', 'backend')), sampleChart(), second.id))
        expect(diffChartOps(sampleChart(), handed)[0]).toEqual({ op: 'create_pod', ref: web, name: 'web', visibility: 'open', parent: 'product', lead: { title: 'Lead', holder: 'priya' } })
    })

    it('moves a pod to a space this member is in: its holders join it, its tasks stay, and the member must be in the space', () => {
        const draft = done(moveToChannel(lens(sampleChart()), 'sales', 's-design', facts))
        expect(draft.pods.find((p) => p.id === 'sales')).toMatchObject({ spaceId: 's-design', spaceName: 'design', autonomous: true, dri: 'scout' })
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'update_pod', pod: 'sales', space: 's-design' }])
        const review = said(sampleChart(), draft)
        expect(review['Channels']).toEqual(['#sales moves to #design. Its holders join it there and its manuals are copied; its tasks stay in #sales.'])
        expect(review['Who joins which space']).toEqual(['Priya joins #design to hold SDR, if not in it already.'])
        expect(draftProblems(sampleChart(), draft, members, { memberOf: new Set(['s-sales']) })).toEqual([
            { text: 'Join #design first: a pod is put in a channel by its members.', podId: 'sales', join: { spaceId: 's-design', name: 'design' } },
        ])
        // Moving a pod is managing it: Tushar leads frontend, not sales.
        expect(applyBlockers(sampleChart(), draft, { memberId: 'tushar', admin: false })).toEqual(['Only an admin, or the person who leads sales or a pod above it, can change it.'])
        expect(refusal(moveToChannel(lens(sampleChart()), 'sales', 's-unknown', facts))).toBe('That space is not one you are a member of.')
    })

    it('a manual file travels to a pod in the same channel, and not to one in another', () => {
        const shared: spaces.Chart = { ...sampleChart(), pods: [...sampleChart().pods, pod('web', { parent: 'product', spaceId: 's-frontend', spaceName: 'frontend' })], positions: [...sampleChart().positions, { ...sampleChart().positions[0]!, id: 'p-web', podId: 'web', holder: 'tushar' }] }
        const copy = duplicatePosition(lens(shared), shared, 'p-fe-1', 'web')
        expect(diffChartOps(shared, done(copy))).toEqual([{ op: 'create_position', ref: idOf(copy), pod: 'web', title: 'Frontend Engineer', manual: { assetId: 'a-fe' } }])
        // Moving within one channel leaves the file and the tasks where they are.
        const review = said(shared, done(movePosition(lens(shared), 'p-fe-1', 'web')))
        expect(review['Positions that move pods']).toEqual(['Frontend Engineer moves from #frontend to #web, with Scout.'])
        expect(review['Who joins which space']).toBeUndefined()
        // A pod renamed in a channel it shares leaves the channel's name alone.
        expect(said(shared, done(renamePod(lens(shared), 'web', 'mobile')))['Other changes']).toEqual(['#web is renamed #mobile. Its channel #frontend keeps its name.'])
        expect(said(shared, done(renamePod(lens(shared), 'sales', 'revenue')))['Other changes']).toEqual(['#sales is renamed #revenue, and so is its channel.'])
    })

    it('puts a space on the chart with adopt_space, and makes it by name when a later change names it or it is called something else', () => {
        const put = applyChartOps(sampleChart(), [{ op: 'adopt_space', spaceId: 's-design', parent: 'product' }], facts).draft
        const adopted = put.pods.find((p) => p.origin === 'adopted')!
        expect(adopted).toMatchObject({ name: 'design', spaceId: 's-design' })
        expect(diffChartOps(sampleChart(), put)).toEqual([{ op: 'adopt_space', spaceId: 's-design', parent: 'product', lead: { title: 'Lead' } }])
        const staffed = done(addPosition(put, adopted.id, { title: 'Designer' }))
        expect(diffChartOps(sampleChart(), staffed)).toEqual([
            { op: 'create_pod', ref: adopted.id, name: 'design', space: 's-design', parent: 'product', lead: { title: 'Lead' } },
            { op: 'create_position', ref: 'new:p001', pod: adopted.id, title: 'Designer' },
        ])
        expect(diffChartOps(sampleChart(), done(renamePod(put, adopted.id, 'brand')))[0]).toEqual({ op: 'create_pod', ref: adopted.id, name: 'brand', space: 's-design', parent: 'product', lead: { title: 'Lead' } })
        // A space may already have pods: it is one more.
        expect(applyChartOps(sampleChart(), [{ op: 'adopt_space', spaceId: 's-sales' }]).draft.pods.filter((p) => p.spaceId === 's-sales')).toHaveLength(2)
    })
})

describe('undoing a batch that was applied (2026-12-02, editing in place)', () => {
    /** Apply a gesture as Harbor would, with `ids` for what it made, and answer the batch that undoes it. */
    function undoOf(gesture: (d: DraftChart) => Gesture, ids: { pods?: Record<string, string>; positions?: Record<string, string> } = {}, before = sampleChart()) {
        const draft = done(gesture(lens(before)))
        const ops = diffChartOps(before, draft)
        // Harbor's answer: the drafted chart, with the ids it gave in place of the batch's names.
        const rename = (id: string): string => ids.pods?.[id] ?? ids.positions?.[id] ?? id
        const drawn = lens(before, ops)
        const after: spaces.Chart = {
            pods: drawn.pods.map(({ origin: _o, ...p }) => ({ ...p, id: rename(p.id), spaceId: rename(p.spaceId), ...(p.parent ? { parent: rename(p.parent) } : {}) })),
            positions: drawn.positions.map(({ origin: _o, manualSpec: _m, ...p }) => ({ ...p, id: p.id.startsWith('lead:') ? `L-${rename(p.podId)}` : rename(p.id), podId: rename(p.podId) })),
        }
        return { ops, inverse: inverseChartOps({ before, draft, after, created: { pods: ids.pods ?? {}, positions: ids.positions ?? {} } }) }
    }

    it('puts back a holder, a title, a lead and a pod’s place', () => {
        expect(undoOf((d) => fillPosition(d, 'p-sdr-2', 'tushar')).inverse).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: null }])
        // A swap within a pod is undone as a swap.
        expect(undoOf((d) => fillPosition(d, 'p-sales', 'priya')).inverse).toEqual([
            { op: 'update_position', position: 'p-sales', holder: 'arjun' },
            { op: 'update_position', position: 'p-sdr-1', holder: 'priya' },
        ])
        expect(undoOf((d) => renamePosition(d, 'p-sdr-1', 'AE')).inverse).toEqual([{ op: 'update_position', position: 'p-sdr-1', title: 'SDR' }])
        // The old lead leads again: Harbor takes the lead from the other.
        expect(undoOf((d) => makeLead(d, 'p-sdr-1')).inverse).toEqual([{ op: 'update_position', position: 'p-sales', lead: true }])
        expect(undoOf((d) => movePod(d, 'sales', 'product')).inverse).toEqual([{ op: 'update_pod', pod: 'sales', parent: null }])
        expect(undoOf((d) => movePosition(d, 'p-fe-1', 'backend')).inverse).toEqual([{ op: 'update_position', position: 'p-fe-1', pod: 'frontend' }])
        expect(undoOf((d) => moveToChannel(d, 'sales', 's-frontend', new Map())).inverse).toEqual([{ op: 'update_pod', pod: 'sales', space: 's-sales' }])
    })

    it('removes what the gesture made, by the id Harbor gave it', () => {
        const pod = undoOf((d) => addPod(d, 'product', 'priya'), { pods: { 'new:pod001': 'P9' } })
        expect(pod.inverse).toEqual([{ op: 'remove_pod', pod: 'P9' }])
        const position = undoOf((d) => addPosition(d, 'sales', { title: 'Closer', holder: 'tushar' }), { positions: { 'new:p001': 'X1' } })
        expect(position.inverse).toEqual([{ op: 'remove_position', position: 'X1' }])
    })

    it('makes again what the gesture removed, in the channel it was in', () => {
        expect(undoOf((d) => removePosition(d, 'p-fe-1')).inverse).toEqual([
            { op: 'create_position', ref: 'new:u001', pod: 'frontend', title: 'Frontend Engineer', holder: 'scout', manual: { assetId: 'a-fe' } },
        ])
        expect(undoOf((d) => removePod(d, sampleChart(), 'sales')).inverse).toEqual([
            { op: 'create_pod', ref: 'new:undo001', name: 'sales', space: 's-sales', lead: { title: 'Head of Sales', holder: 'arjun' } },
            { op: 'create_position', ref: 'new:u001', pod: 'new:undo001', title: 'SDR', holder: 'priya' },
            { op: 'create_position', ref: 'new:u002', pod: 'new:undo001', title: 'SDR' },
            { op: 'create_position', ref: 'new:u003', pod: 'new:undo001', title: 'SDR' },
        ])
    })

    it('asks first of a batch that moves people, manuals or tasks, and not of a small one', () => {
        expect(isBigChange([{ op: 'update_position', position: 'p', holder: 'x' }, { op: 'create_position', pod: 'a', title: 'T' }, { op: 'update_pod', pod: 'a', name: 'b' }])).toBe(false)
        expect(isBigChange([{ op: 'remove_pod', pod: 'a' }])).toBe(true)
        expect(isBigChange([{ op: 'update_pod', pod: 'a', parent: null }])).toBe(true)
        expect(isBigChange([{ op: 'update_pod', pod: 'a', space: 's' }])).toBe(true)
        expect(isBigChange([{ op: 'update_position', position: 'p', pod: 'b' }])).toBe(true)
    })

    it('leaves alone what someone else changed meanwhile', () => {
        const before = sampleChart()
        const draft = done(fillPosition(lens(before), 'p-sdr-2', 'tushar'))
        const after = lens(before, [...diffChartOps(before, draft), { op: 'update_position', position: 'p-fe-2', holder: 'priya' }])
        expect(inverseChartOps({ before, draft, after: { pods: after.pods, positions: after.positions }, created: { pods: {}, positions: {} } })).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: null }])
    })
})

describe('undo and redo', () => {
    it('steps back and forward through batches, and a new change drops what was undone', () => {
        const a: spaces.ChartOp[] = [{ op: 'remove_position', position: 'p-sdr-3' }]
        const b: spaces.ChartOp[] = [...a, { op: 'remove_position', position: 'p-sdr-2' }]
        let history = pushHistory(pushHistory(emptyHistory(), a), b)
        // A gesture that changed nothing is not a step.
        expect(pushHistory(history, b)).toBe(history)
        history = undoHistory(history)
        expect(history.ops).toEqual(a)
        history = redoHistory(history)
        expect(history.ops).toEqual(b)
        history = pushHistory(undoHistory(undoHistory(history)), b)
        expect(history).toMatchObject({ ops: b, past: [[]], future: [] })
        expect(undoHistory(emptyHistory())).toEqual(emptyHistory())
    })
})

describe('the draft a member has open', () => {
    it('is one per org for the session: started blank or on changes, changed by gestures, and ended', () => {
        resetDraftSessions()
        expect(getDraftSession('org-a')).toBeNull()
        startDraft('org-a')
        expect(getDraftSession('org-a')).toEqual({ history: emptyHistory() })
        const ops: spaces.ChartOp[] = [{ op: 'remove_position', position: 'p-sdr-3' }]
        changeDraft('org-a', (history) => pushHistory(history, ops))
        expect(getDraftSession('org-a')?.history).toMatchObject({ ops, past: [[]] })
        // Another org's draft is its own, and a change to an org with no draft is nothing.
        changeDraft('org-b', (history) => pushHistory(history, ops))
        expect(getDraftSession('org-b')).toBeNull()
        // A proposal opens as a draft on its changes, with nothing to undo back past.
        const proposal: spaces.ChartProposal = { id: 'P1', spaceId: 'S1', messageId: 'M1', ops, state: 'open', by: { memberId: 'scout', actingMode: 'direct' }, at: '2026-12-01T10:00:00.000Z' }
        startDraft('org-b', proposal.ops, proposal)
        expect(getDraftSession('org-b')).toMatchObject({ history: { ops, past: [] }, proposal: { id: 'P1' } })
        endDraft('org-a')
        expect(getDraftSession('org-a')).toBeNull()
        expect(getDraftSession('org-b')).not.toBeNull()
    })
})
