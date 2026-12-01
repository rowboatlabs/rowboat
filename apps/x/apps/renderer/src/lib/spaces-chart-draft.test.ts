import { describe, expect, it } from 'vitest'
import { spaces } from '@x/shared'
import {
    addPod, addPosition, applyBlockers, applyChartOps, diffChartOps, draftProblems, duplicatePosition, emptyHistory, emptyPosition, fillPosition, madeWithId, makeLead,
    changeDraft, endDraft, getDraftSession, movePod, movePosition, pendingIn, pushHistory, redoHistory, removePod, removePosition, renamePod, renamePosition,
    resetDraftSessions, reviewDraft, startDraft, undoHistory,
    type DraftChart, type Gesture,
} from './spaces-chart-draft'
import { memberMap, sampleChart } from './spaces-chart-fixtures.test-util'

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
    pods: draft.pods.map((p) => [p.spaceId, p.name, p.parent ?? null, p.visibility]).sort(),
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
        expect(draft.pods.find((p) => p.spaceId === 'frontend')).toMatchObject({ name: 'web' })
        expect(draft.pods.find((p) => p.spaceId === 'frontend')?.parent).toBeUndefined()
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
        expect(draft.pods.find((p) => p.spaceId === 'new:x')).toMatchObject({ name: 'web', purpose: 'Named by its ref' })
        expect(spaces.positionsIn(draft, 'new:x').map((p) => [p.id, p.lead, p.holder])).toEqual([['p-fe-1', true, 'scout']])
        expect(spaces.leadOf(draft, 'new:y')).toMatchObject({ id: madeWithId('new:y'), title: 'Head', holder: 'priya' })
        expect(draft.pods.some((p) => p.spaceId === 'new:z')).toBe(false)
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
        const chart: spaces.Chart = { pods: [{ ...sampleChart().pods[0]!, spaceId: 'eng', name: 'eng', parentHidden: true }], positions: [] }
        expect(diffChartOps(chart, lens(chart))).toEqual([])
        expect(diffChartOps(chart, done(movePod(lens(chart), 'eng', undefined)))).toEqual([{ op: 'update_pod', pod: 'eng', parent: null }])
    })
})

describe('gestures', () => {
    it('a new pod has an open lead, and a top-level one is a problem until a person leads it', () => {
        const made = addPod(lens(sampleChart()))
        let draft = done(made)
        const pod = idOf(made)
        expect(spaces.leadOf(draft, pod)).toMatchObject({ title: 'Lead', origin: 'made-with' })
        expect(draftProblems(draft, members).map((p) => p.text)).toEqual(['new-pod is a top-level pod, so its lead must be a person: it is open.'])
        draft = done(fillPosition(draft, madeWithId(pod), 'scout'))
        expect(draftProblems(draft, members)[0]?.text).toBe('new-pod is a top-level pod, so its lead must be a person: Scout is an agent.')
        draft = done(fillPosition(draft, madeWithId(pod), 'priya'))
        expect(draftProblems(draft, members)).toEqual([])
        draft = done(renamePod(draft, pod, '  growth  '))
        expect(diffChartOps(sampleChart(), draft)).toEqual([{ op: 'create_pod', ref: pod, name: 'growth', visibility: 'open', lead: { title: 'Lead', holder: 'priya' } }])
        // Under a pod, an agent may lead it.
        expect(draftProblems(done(fillPosition(done(movePod(draft, pod, 'product')), madeWithId(pod), 'scout')), members)).toEqual([])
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
        expect(draftProblems(draft, members).map((p) => p.text)).toEqual(['Priya holds 2 positions in sales: a member holds one position in a pod.'])
    })

    it('a position moves to another pod and leads nothing there; duplicating one makes an open one like it', () => {
        const draft = lens(sampleChart())
        const moved = done(movePosition(draft, 'p-fe-1', 'backend'))
        expect(diffChartOps(sampleChart(), moved)).toEqual([{ op: 'update_position', position: 'p-fe-1', pod: 'backend' }])
        // Moving a lead out leaves its pod with none, which the app can see.
        const headless = done(movePosition(draft, 'p-be-lead', 'frontend'))
        expect(headless.positions.find((p) => p.id === 'p-be-lead')?.lead).toBe(false)
        expect(draftProblems(headless, members).map((p) => p.text)).toContain('backend has no lead position: make one of its positions the lead.')

        const copy = duplicatePosition(draft, 'p-fe-1')
        expect(diffChartOps(sampleChart(), done(copy))).toEqual([{ op: 'create_position', ref: idOf(copy), pod: 'frontend', title: 'Frontend Engineer', manual: { assetId: 'a-fe' } }])
        // A manual is a file in one space: a copy made in another pod goes without it.
        const elsewhere = duplicatePosition(draft, 'p-fe-1', 'sales')
        expect(diffChartOps(sampleChart(), done(elsewhere))).toEqual([{ op: 'create_position', ref: idOf(elsewhere), pod: 'sales', title: 'Frontend Engineer' }])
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
        expect(draftProblems(done(led), members)).toEqual([])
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
        const frozen = lens({ ...sampleChart(), pods: sampleChart().pods.map((p) => (p.spaceId === 'sales' ? { ...p, archived: true } : p)) })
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
        expect(applyBlockers(chart, done(addPod(lens(chart))), tushar)).toEqual(['Only an admin can make or move a top-level pod.'])
        // His own pod is not his to lift out: that is for whoever manages the pod above.
        expect(applyBlockers(chart, done(movePod(lens(chart), 'frontend', undefined)), tushar)).toEqual(expect.arrayContaining(['Only an admin, or the person who leads product or a pod above it, can change it.']))
        // Arjun leads product, so frontend under it is his too, without being an admin.
        expect(applyBlockers(chart, inFrontend, { memberId: 'arjun', admin: false })).toEqual([])
    })
})

describe('the review', () => {
    const ctx = { members, selfId: 'arjun', inSpace: (spaceId: string, memberId: string) => (spaceId === 'sales' && memberId === 'priya' ? true : spaceId === 'backend' ? false : undefined) }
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
        expect(review['Spaces that will be created']).toEqual(['#sdrs, open to everyone in the team, under #sales.'])
        expect(review['Who joins which space']).toEqual([
            'You join #sdrs as its first member.',
            'Scout joins #sdrs to hold Lead.',
            'Tushar joins #sdrs to hold SDR.',
        ])
        expect(review['New positions']).toEqual(['#sdrs: Lead (Scout), SDR (Tushar).'])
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
            'Frontend Engineer moves from #frontend to #backend, with Scout. Its manual manuals/frontend-engineer.md is copied to #backend, unless a file is already at that path there. Its 2 open tasks stay in #frontend, unassigned, for anyone to take.',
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
        expect(said(done(movePod(lens(chartWithWork()), 'frontend', 'sales')))['Who joins which space']).toEqual(['You join #frontend as the lead of #sales, the pod above, if not in it already.'])
    })

    it('says what comes off the chart, and that the space stays', () => {
        const review = said(done(removePod(lens(chartWithWork()), chartWithWork(), 'sales')))
        expect(review['Taken off the chart']).toEqual(['#sales comes off the chart with its 4 positions. The space, its messages, files and tasks stay.'])
        expect(said(done(removePosition(lens(chartWithWork()), 'p-sdr-1')))['Taken off the chart']).toEqual(['SDR in #sales is removed. Its 3 open tasks stay with Priya.'])
        // Tasks that were waiting on an open position have no one to stay with.
        const waiting = { ...chartWithWork(), positions: chartWithWork().positions.map((p) => (p.id === 'p-sdr-2' ? { ...p, liveTasks: 1 } : p)) }
        expect(Object.fromEntries(reviewDraft(waiting, done(removePosition(lens(waiting), 'p-sdr-2')), ctx).map((s) => [s.title, s.lines]))['Taken off the chart']).toEqual(['SDR in #sales is removed. Its 1 open task stays in #sales, unassigned.'])
    })

    it('counts a template\'s manuals instead of listing each', () => {
        const review = Object.fromEntries(reviewDraft(EMPTY, lens(EMPTY, spaces.chartTemplate('startup', 'arjun')), ctx).map((s) => [s.title, s.lines]))
        expect(review['Spaces that will be created']).toHaveLength(7)
        expect(review['Manuals written']).toEqual(['13 manuals, one for each job, as files in their pods\' spaces. A file already at that path is used as it is.'])
        expect(review['Who joins which space']?.[0]).toBe('You join each of the 7 new spaces as its first member.')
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
