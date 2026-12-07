import { describe, expect, it } from 'vitest'
import { spaces } from '@x/shared'
import {
    addPosition, applyBlockers, applyChartOps, changeDraft, diffChartOps, draftProblems, emptyHistory, endDraft, fillPosition,
    chartOpsWords, getDraftSession, holderConflicts, newHolderConflict, roleLabel, roleOrdinals, inverseChartOps, isBigChange, needsConfirm, movePosition, moveTeamToChannel, nameTeam, pendingIn, pushHistory, redoHistory, removePosition, renamePosition, renameTeam,
    resetDraftSessions, reviewDraft, setTeamChannel, setTeamPurpose, startDraft, undoHistory, unnameTeam,
    type DraftChart, type Gesture, type SpaceFacts,
} from './spaces-chart-draft'
import { chartOf, memberMap, position, sampleChart } from './spaces-chart-fixtures.test-util'

// The draft of chart changes (2026-12-01; a tree of positions with named
// teams since 2026-12-02): the lens, the pen, the gestures between them,
// what the app can see is wrong, who may apply, what the review says, and
// the batch that undoes one applied in place.

const EMPTY: spaces.Chart = { positions: [], teams: [] }
const members = memberMap()
/** A space Arjun is in that no team is in yet: design, autonomous, run by Scout. */
const facts: SpaceFacts = new Map([['s-design', { name: 'design', visibility: 'open' as const, autonomous: true, dri: 'scout' }]])

function done(gesture: Gesture): DraftChart {
    if ('refused' in gesture) throw new Error(`refused: ${gesture.refused}`)
    return gesture.draft
}
const idOf = (gesture: Gesture): string => ('refused' in gesture ? '' : gesture.id ?? '')
const refusal = (gesture: Gesture): string => ('refused' in gesture ? gesture.refused : '')
const lens = (chart: spaces.Chart, ops: spaces.ChartOp[] = []): DraftChart => applyChartOps(chart, ops, facts).draft
const pen = (draft: DraftChart, chart = sampleChart()): spaces.ChartOp[] => diffChartOps(chart, draft)
const shape = (draft: DraftChart) => ({
    positions: draft.positions.map((p) => [p.id, p.title, p.reportsTo ?? null, p.holder ?? null, p.teamId ?? null, p.spaceId ?? null]).sort(),
    teams: draft.teams.map((t) => [t.id, t.headId, t.name, t.spaceId, t.spaceName, t.visibility, t.autonomous]).sort(),
})
const at = (draft: DraftChart, id: string) => draft.positions.find((p) => p.id === id)
const teamAt = (draft: DraftChart, id: string) => draft.teams.find((t) => t.id === id)

describe('the lens: a chart with changes applied', () => {
    it('reads the startup template onto an empty chart as Harbor applies it', () => {
        const ops = spaces.chartTemplate('startup', 'arjun')
        const { draft, skipped } = applyChartOps(EMPTY, ops)
        expect(skipped).toEqual([])
        expect(draft.teams.map((t) => t.name).sort()).toEqual(['backend-ai', 'frontend', 'marketing', 'product', 'qa', 'sales', 'sdrs'])
        expect(spaces.rootPositions(draft).map((p) => p.title).sort()).toEqual(['Head of Marketing', 'Head of Sales', 'Product Manager'])
        expect(spaces.describeChartOps(ops)).toBe(`${draft.positions.length} positions and 7 teams`)
        // Each position is in the nearest team at or above it, and that team's channel, a new one of its own.
        const engineer = draft.positions.find((p) => p.title === 'Frontend Engineer')!
        expect(teamAt(draft, engineer.teamId!)).toMatchObject({ name: 'frontend', autonomous: true, visibility: 'open' })
        expect(engineer.spaceId).toBe(engineer.teamId)
    })

    it('follows each kind of change, works out teams and channels again, and skips what names something missing', () => {
        const { draft, skipped } = applyChartOps(sampleChart(), [
            { op: 'create_position', ref: 'new:x', title: 'Designer', reportsTo: 'p-fe-lead', holder: 'priya' },
            { op: 'update_position', position: 'p-pa', reportsTo: 'p-sales', title: 'Sales Analyst' },
            { op: 'remove_position', position: 'p-fe-lead' },
            { op: 'name_team', position: 'p-ops', ref: 'new:ops', name: 'ops', autonomous: false, visibility: 'private' },
            { op: 'update_team', team: 'backend', name: 'platform', purpose: 'The API' },
            { op: 'unname_team', team: 'sales' },
            { op: 'create_position', title: 'Ghost', reportsTo: 'nowhere' },
        ], facts)
        expect(skipped.map((s) => s.why)).toEqual(['no box nowhere on your chart'])
        // The analyst moved to sales, whose name came off: it is in the default team now.
        expect(at(draft, 'p-pa')).toMatchObject({ title: 'Sales Analyst', reportsTo: 'p-sales', spaceId: 's-general' })
        expect(at(draft, 'p-pa')?.teamId).toBeUndefined()
        // The Frontend Lead went: its reports report to its manager, and its team was unnamed with it.
        expect(at(draft, 'p-fe-1')).toMatchObject({ reportsTo: 'p-pm', teamId: 'product', spaceId: 's-product' })
        expect(at(draft, 'new:x')).toMatchObject({ reportsTo: 'p-pm', holder: 'priya', teamId: 'product' })
        expect(teamAt(draft, 'frontend')).toBeUndefined()
        expect(teamAt(draft, 'new:ops')).toMatchObject({ spaceId: 'new:ops', spaceName: 'ops', autonomous: false, visibility: 'private' })
        expect(at(draft, 'p-ops')).toMatchObject({ teamId: 'new:ops', spaceId: 'new:ops' })
        // Renamed, backend's channel follows: it is that channel's only team.
        expect(teamAt(draft, 'backend')).toMatchObject({ name: 'platform', spaceName: 'platform', purpose: 'The API' })
    })

    it('reads a channel a team shares: a space, or a team named earlier in the batch, and refuses settings on a shared one', () => {
        const { draft, skipped } = applyChartOps(sampleChart(), [
            { op: 'name_team', position: 'p-ops', ref: 'new:ops', name: 'ops' },
            { op: 'name_team', position: 'p-pa', ref: 'new:data', name: 'data', space: 'new:ops' },
            { op: 'name_team', position: 'p-sdr-1', ref: 'new:sdr', name: 'sdrs', space: 's-design' },
            { op: 'update_team', team: 'backend', space: 's-frontend' },
            { op: 'name_team', position: 'p-sdr-2', name: 'x', space: 's-sales', visibility: 'open' },
        ], facts)
        expect(teamAt(draft, 'new:data')).toMatchObject({ spaceId: 'new:ops', spaceName: 'ops', autonomous: true })
        expect(teamAt(draft, 'new:sdr')).toMatchObject({ spaceId: 's-design', spaceName: 'design', autonomous: true, dri: 'scout' })
        expect(teamAt(draft, 'backend')).toMatchObject({ spaceId: 's-frontend', spaceName: 'frontend', autonomous: true, dri: 'scout' })
        expect(at(draft, 'p-be-lead')?.spaceId).toBe('s-frontend')
        expect(skipped.map((s) => s.why)).toEqual(["x shares a channel, so its visibility and autonomy are that space's"])
    })
})

describe('the pen: the changes that make a draft', () => {
    it('a draft that changes nothing is no changes', () => {
        expect(pen(lens(sampleChart()))).toEqual([])
    })

    it('reads back what it wrote: template, proposal and canvas batches survive the round trip', () => {
        const batches: Array<[spaces.Chart, spaces.ChartOp[]]> = [
            [EMPTY, spaces.chartTemplate('startup', 'arjun')],
            [sampleChart(), [{ op: 'create_position', ref: 'new:qa', title: 'QA Lead', reportsTo: 'p-pm', holder: 'scout' }, { op: 'create_position', title: 'QA Tester', reportsTo: 'new:qa', count: 2 }, { op: 'name_team', position: 'new:qa', ref: 'new:t', name: 'qa' }]],
            [sampleChart(), [{ op: 'update_position', position: 'p-fe-1', reportsTo: 'p-sales' }, { op: 'update_team', team: 'backend', purpose: 'The API', space: 's-sales' }, { op: 'remove_position', position: 'p-sdr-2' }, { op: 'unname_team', team: 'frontend' }]],
        ]
        for (const [chart, ops] of batches) {
            const first = lens(chart, ops)
            const again = diffChartOps(chart, first)
            expect(shape(lens(chart, again))).toEqual(shape(first))
            expect(spaces.summarizeChartOps(again)).toEqual(spaces.summarizeChartOps(ops))
            expect(diffChartOps(chart, lens(chart, again))).toEqual(again)
        }
    })

    it('writes each kind of change: made after its manager, named after the team whose channel it shares, unnamed first, removed last', () => {
        let draft = lens(sampleChart())
        const lead = addPosition(draft, 'p-pm', { title: 'Data Lead' })
        draft = done(lead)
        const analyst = addPosition(draft, idOf(lead), { title: 'Analyst', holder: 'priya' })
        draft = done(analyst)
        const data = nameTeam(draft, idOf(lead), { name: 'data', channel: { kind: 'own', visibility: 'private', autonomous: false } })
        draft = done(data)
        draft = done(nameTeam(draft, 'p-ops', { name: 'ops', channel: { kind: 'team', teamId: idOf(data) } }))
        draft = done(unnameTeam(draft, 'sales'))
        draft = done(renamePosition(draft, 'p-sdr-1', 'AE'))
        draft = done(removePosition(draft, 'p-sdr-3'))
        draft = done(renameTeam(draft, 'backend', 'platform'))
        expect(pen(draft)).toEqual([
            { op: 'unname_team', team: 'sales' },
            { op: 'create_position', ref: 'new:p001', title: 'Data Lead', reportsTo: 'p-pm' },
            { op: 'create_position', ref: 'new:p002', title: 'Analyst', reportsTo: 'new:p001', holder: 'priya' },
            { op: 'name_team', position: 'new:p001', ref: 'new:t001', name: 'data', visibility: 'private', autonomous: false },
            { op: 'name_team', position: 'p-ops', ref: 'new:t002', name: 'ops', space: 'new:t001' },
            { op: 'update_position', position: 'p-sdr-1', title: 'AE' },
            { op: 'update_team', team: 'backend', name: 'platform' },
            { op: 'remove_position', position: 'p-sdr-3' },
        ])
    })

    it('leaves to Harbor the reports a removed position moves up, and writes the ones the draft moved itself', () => {
        const removed = done(removePosition(lens(sampleChart()), 'p-fe-lead'))
        // Its team goes with it, as Harbor does: nothing is written for that either.
        expect(pen(removed)).toEqual([{ op: 'remove_position', position: 'p-fe-lead' }])
        const elsewhere = done(movePosition(removed, 'p-fe-2', 'p-sales'))
        expect(pen(elsewhere)).toEqual([{ op: 'update_position', position: 'p-fe-2', reportsTo: 'p-sales' }, { op: 'remove_position', position: 'p-fe-lead' }])
    })
})

describe('gestures', () => {
    it('adds a report under a position, filled or open, and a root', () => {
        const filled = addPosition(lens(sampleChart()), 'p-sales', { title: 'Closer', holder: 'tushar' })
        expect(pen(done(filled))).toEqual([{ op: 'create_position', ref: idOf(filled), title: 'Closer', reportsTo: 'p-sales', holder: 'tushar' }])
        expect(at(done(filled), idOf(filled))).toMatchObject({ teamId: 'sales', spaceId: 's-sales' })
        const root = addPosition(lens(sampleChart()), undefined, { holder: 'arjun' })
        expect(pen(done(root))).toEqual([{ op: 'create_position', ref: idOf(root), title: 'New role', holder: 'arjun' }])
        expect(at(done(root), idOf(root))?.spaceId).toBe('s-general')
    })

    it('replaces who is in a box, and renames it', () => {
        const draft = lens(sampleChart())
        expect(pen(done(fillPosition(draft, 'p-sdr-2', 'tushar')))).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'tushar' }])
        expect(pen(done(renamePosition(draft, 'p-sdr-1', '  AE  ')))).toEqual([{ op: 'update_position', position: 'p-sdr-1', title: 'AE' }])
    })

    it('moves a position with everything under it, and never under itself', () => {
        const draft = lens(sampleChart())
        const moved = done(movePosition(draft, 'p-fe-lead', 'p-sales'))
        expect(pen(moved)).toEqual([{ op: 'update_position', position: 'p-fe-lead', reportsTo: 'p-sales' }])
        // frontend heads its own team, so it and its engineers keep their channel.
        expect(at(moved, 'p-fe-1')?.spaceId).toBe('s-frontend')
        // The analyst moved under sales is in sales now.
        expect(at(done(movePosition(draft, 'p-pa', 'p-sales')), 'p-pa')?.spaceId).toBe('s-sales')
        expect(pen(done(movePosition(draft, 'p-pa', undefined)))).toEqual([{ op: 'update_position', position: 'p-pa', reportsTo: null }])
        expect(refusal(movePosition(draft, 'p-pm', 'p-fe-1'))).toBe('Product Manager cannot report to itself or to anyone under it.')
        expect(refusal(movePosition(draft, 'p-pm', 'p-pm'))).toBe('Product Manager cannot report to itself or to anyone under it.')
    })

    it('names a team: its own channel by default, a regular one, or a space or another team’s channel it shares', () => {
        const draft = lens(sampleChart())
        const own = nameTeam(draft, 'p-ops', { name: 'ops', purpose: 'Keeping it running', channel: { kind: 'own' } })
        expect(pen(done(own))).toEqual([{ op: 'name_team', position: 'p-ops', ref: idOf(own), name: 'ops', purpose: 'Keeping it running', visibility: 'open' }])
        const regular = nameTeam(draft, 'p-ops', { name: 'ops', channel: { kind: 'own', autonomous: false } })
        expect(pen(done(regular))).toEqual([{ op: 'name_team', position: 'p-ops', ref: idOf(regular), name: 'ops', visibility: 'open', autonomous: false }])
        const space = nameTeam(draft, 'p-ops', { name: 'ops', channel: { kind: 'share', spaceId: 's-design' } }, facts)
        expect(pen(done(space))).toEqual([{ op: 'name_team', position: 'p-ops', ref: idOf(space), name: 'ops', space: 's-design' }])
        const team = nameTeam(draft, 'p-pa', { name: 'data', channel: { kind: 'team', teamId: 'frontend' } })
        expect(pen(done(team))).toEqual([{ op: 'name_team', position: 'p-pa', ref: idOf(team), name: 'data', space: 's-frontend' }])
        expect(refusal(nameTeam(draft, 'p-sales', { name: 'again', channel: { kind: 'own' } }))).toBe('Head of Sales already heads sales.')
        expect(refusal(nameTeam(draft, 'p-ops', { name: 'x', channel: { kind: 'share', spaceId: 's-nowhere' } }, facts))).toBe('That space is not one you are a member of.')
    })

    it('changes a team: renames it, says what it is for, moves its channel, and takes its name off', () => {
        const draft = lens(sampleChart())
        expect(pen(done(setTeamPurpose(draft, 'sales', 'Customers')))).toEqual([{ op: 'update_team', team: 'sales', purpose: 'Customers' }])
        expect(pen(done(moveTeamToChannel(draft, 'sales', { kind: 'share', spaceId: 's-design' }, facts)))).toEqual([{ op: 'update_team', team: 'sales', space: 's-design' }])
        expect(pen(done(moveTeamToChannel(draft, 'sales', { kind: 'team', teamId: 'frontend' })))).toEqual([{ op: 'update_team', team: 'sales', space: 's-frontend' }])
        expect(pen(done(unnameTeam(draft, 'sales')))).toEqual([{ op: 'unname_team', team: 'sales' }])
        // A new team's own channel is set here; one that exists keeps its settings.
        const made = nameTeam(draft, 'p-ops', { name: 'ops', channel: { kind: 'own' } })
        expect(pen(done(setTeamChannel(done(made), idOf(made), { visibility: 'private', autonomous: false })))[0]).toMatchObject({ visibility: 'private', autonomous: false })
        expect(refusal(setTeamChannel(draft, 'sales', { autonomous: true }))).toContain('changed in its settings')
        // A new team whose channel another shares keeps it.
        const shared = done(nameTeam(done(made), 'p-pa', { name: 'data', channel: { kind: 'team', teamId: idOf(made) } }))
        expect(refusal(unnameTeam(shared, idOf(made)))).toBe('Other teams share #ops, the channel this draft makes for ops: move them first.')
    })

    it('refuses a change in an archived channel', () => {
        const chart = { ...sampleChart(), teams: sampleChart().teams.map((t) => (t.id === 'sales' ? { ...t, archived: true } : t)) }
        expect(refusal(fillPosition(lens(chart), 'p-sdr-2', 'tushar'))).toBe('SDR is in #sales, which is archived: unarchive it to change it.')
    })

    it('marks what the draft made or changed', () => {
        const made = addPosition(lens(sampleChart()), 'p-sales')
        const draft = done(renameTeam(done(fillPosition(done(made), 'p-sdr-2', 'tushar')), 'sales', 'revenue'))
        const pending = pendingIn(sampleChart(), draft)
        expect([...pending.positions].sort()).toEqual([idOf(made), 'p-sdr-2'].sort())
        expect([...pending.teams]).toEqual(['sales'])
    })
})

describe('problems the app can see', () => {
    it('a root is held by a person, and no one reports to themselves', () => {
        const root = addPosition(lens(sampleChart()), undefined)
        expect(draftProblems(sampleChart(), done(root), members).map((p) => p.text)).toEqual(['New role is at the top of the chart, so it is held by a person: no one is in it.'])
        expect(draftProblems(sampleChart(), done(fillPosition(done(root), idOf(root), 'scout')), members)[0]?.text).toBe('New role is at the top of the chart, so it is held by a person: Scout is an agent.')
        // Something already odd elsewhere on the chart is not this draft's problem.
        expect(draftProblems(sampleChart(), done(fillPosition(lens(sampleChart()), 'p-sdr-2', 'tushar')), members)).toEqual([])
    })

    it('asks whoever applies it to be in each channel it acts in, the one a position had and the one it gets, and offers to join an open one', () => {
        const moved = done(movePosition(lens(sampleChart()), 'p-pa', 'p-sales'))
        expect(draftProblems(sampleChart(), moved, members, { memberOf: new Set(['s-product']) })).toEqual([
            { text: 'Join #sales first: a change to the chart is an act in its channel.', positionIds: ['p-pa'], join: { spaceId: 's-sales', name: 'sales' } },
        ])
        expect(draftProblems(sampleChart(), moved, members, { memberOf: new Set(['s-product', 's-sales']) })).toEqual([])
        // A member who will propose it is not asked.
        expect(draftProblems(sampleChart(), moved, members)).toEqual([])
    })
})

describe('who can apply a draft', () => {
    const chart = sampleChart()
    const tushar = { memberId: 'tushar', admin: false } // holds the Frontend Lead
    it('an admin applies anything; a person above a position changes it; adding under a position takes holding it; the top is an admin’s', () => {
        expect(applyBlockers(chart, done(fillPosition(lens(chart), 'p-fe-2', 'priya')), { memberId: 'arjun', admin: true })).toEqual([])
        expect(applyBlockers(chart, done(fillPosition(lens(chart), 'p-fe-2', 'priya')), tushar)).toEqual([])
        expect(applyBlockers(chart, done(addPosition(lens(chart), 'p-fe-lead')), tushar)).toEqual([])
        expect(applyBlockers(chart, done(fillPosition(lens(chart), 'p-sdr-2', 'priya')), tushar)).toEqual(['Only an admin, or a person above SDR on the chart, can change it.'])
        // His own position is not his to change or lift out: that is for whoever is above it.
        expect(applyBlockers(chart, done(renamePosition(lens(chart), 'p-fe-lead', 'Web Lead')), tushar)).toEqual(['Only an admin, or a person above Frontend Lead on the chart, can change it.'])
        expect(applyBlockers(chart, done(addPosition(lens(chart), undefined, { holder: 'tushar' })), tushar)).toEqual(['Only an admin can put someone at the top of the chart, or move them from it.'])
        expect(applyBlockers(chart, done(movePosition(lens(chart), 'p-fe-1', 'p-sales')), tushar)).toEqual(['Only an admin, or Head of Sales or a person above them, can put someone under Head of Sales.'])
        // Naming a team is changing its head.
        expect(applyBlockers(chart, done(nameTeam(lens(chart), 'p-fe-1', { name: 'web', channel: { kind: 'own' } })), tushar)).toEqual([])
    })
})

describe('the review', () => {
    const ctx = { members, selfId: 'arjun' }
    const said = (draft: DraftChart, chart = sampleChart(), extra: Partial<Parameters<typeof reviewDraft>[2]> = {}) => Object.fromEntries(reviewDraft(chart, draft, { ...ctx, ...extra }).map((s) => [s.title, s.lines]))

    it('says which channels are made, who runs them, and who joins', () => {
        let draft = done(fillPosition(lens(sampleChart()), 'p-ops', 'priya'))
        const ops = addPosition(draft, 'p-pm', { title: 'Data Lead', holder: 'scout' })
        draft = done(nameTeam(done(ops), idOf(ops), { name: 'data', channel: { kind: 'own' } }))
        const review = said(draft)
        expect(review['Channels that will be created']).toEqual(['#data, open to everyone in the team, for the team data on Data Lead. Autonomous: Scout, who heads it, is its DRI.'])
        // Arjun, applying it, is the first member of a channel it makes, so is not told he joins it as the head of product above.
        expect(review['Who joins which channel']).toEqual(['You join #data as its first member.', 'Scout joins #data to hold Data Lead.'])
        // Proposed, whoever applies it is someone else, and Arjun joins as the head above.
        expect(said(draft, sampleChart(), { applies: false })['Who joins which channel']).toEqual([
            'Whoever applies this joins #data as its first member.',
            'Scout joins #data to hold Data Lead.',
            'You join #data as the head of product, the team above.',
        ])
        expect(review['Teams']).toEqual(['data is named on Data Lead, covering 1 box.'])
    })

    it('says a moved position takes what is under it, leaves its tasks in the channel it leaves, and has its manual copied', () => {
        const review = said(done(movePosition(lens(sampleChart()), 'p-fe-1', 'p-sales')))
        expect(review['Who moves']).toEqual([
            'Frontend Engineer (Scout) now reports to Head of Sales. It moves from #frontend to #sales; its manual manuals/frontend-engineer.md is copied there. Its 2 open tasks stay in #frontend, with whoever has them, and no longer follow the role.',
        ])
        expect(review['Who joins which channel']).toEqual(['Scout joins #sales to hold Frontend Engineer, if not in it already.'])
    })

    it('says a team shares or moves channel, and what an unnamed team and a removed position leave', () => {
        expect(said(done(moveTeamToChannel(lens(sampleChart()), 'sales', { kind: 'team', teamId: 'frontend' })))['Teams']).toEqual([
            'sales moves to #frontend, which it will share with frontend. Its 4 boxes move there: holders join it and manuals are copied; their open tasks stay in #sales, unassigned.',
        ])
        expect(said(done(unnameTeam(lens(sampleChart()), 'sales')))['Taken off the chart']).toEqual(['sales is unnamed: its people join the team above, or the default team. Its channel #sales, with its messages, files and tasks, stays.'])
        expect(said(done(removePosition(lens(sampleChart()), 'p-sdr-1')))['Taken off the chart']).toEqual(['SDR is removed. Its 3 open tasks stay with Priya.'])
        expect(said(done(removePosition(lens(sampleChart()), 'p-fe-lead')))['Taken off the chart']).toEqual([
            'frontend is unnamed: its people join the team above, or the default team. Its channel #frontend, with its messages, files and tasks, stays.',
            'Frontend Lead is removed. Its 2 reports now report to Product Manager. Its 1 open task stays with Tushar.',
        ])
    })

    it('says who a position passes to and who is told, and starts no agent', () => {
        const review = said(done(fillPosition(lens(sampleChart()), 'p-sdr-1', 'scout')))
        expect(review['Who replaces whom']).toEqual(['SDR: Priya → Scout. 3 open tasks follow the role to them.'])
        expect(review['Who is told']).toEqual(['One message in #sales names Scout. It does not start Scout: an agent starts when someone gives it a task or mentions it. Any open tasks Scout already has in #sales follow the role.'])
    })
})

describe('undoing a batch that was applied (2026-12-02, editing in place)', () => {
    /** Apply a gesture as Harbor would, with `ids` for what it made, and answer the batch that undoes it. */
    function undoOf(gesture: (d: DraftChart) => Gesture, ids: { positions?: Record<string, string>; teams?: Record<string, string> } = {}, before = sampleChart()) {
        const draft = done(gesture(lens(before)))
        const ops = diffChartOps(before, draft)
        const rename = (id: string | undefined): string | undefined => (id === undefined ? undefined : ids.positions?.[id] ?? ids.teams?.[id] ?? id)
        const drawn = lens(before, ops)
        const after: spaces.Chart = {
            ...(before.defaultSpace ? { defaultSpace: before.defaultSpace } : {}),
            positions: drawn.positions.map(({ origin: _o, manualSpec: _m, ...p }) => ({ ...p, id: rename(p.id)!, ...(p.reportsTo ? { reportsTo: rename(p.reportsTo) } : {}), ...(p.teamId ? { teamId: rename(p.teamId) } : {}), ...(p.spaceId ? { spaceId: rename(p.spaceId) } : {}) })),
            teams: drawn.teams.map(({ origin: _o, ...t }) => ({ ...t, id: rename(t.id)!, headId: rename(t.headId)!, spaceId: rename(t.spaceId)! })),
        }
        return inverseChartOps({ before, draft, after, created: { positions: ids.positions ?? {}, teams: ids.teams ?? {} } })
    }

    it('puts back a holder, a title, a manager and a team', () => {
        expect(undoOf((d) => fillPosition(d, 'p-sdr-2', 'tushar'))).toEqual([{ op: 'update_position', position: 'p-sdr-2', holder: 'gagan' }])
        expect(undoOf((d) => renamePosition(d, 'p-sdr-1', 'AE'))).toEqual([{ op: 'update_position', position: 'p-sdr-1', title: 'SDR' }])
        expect(undoOf((d) => movePosition(d, 'p-fe-1', 'p-sales'))).toEqual([{ op: 'update_position', position: 'p-fe-1', reportsTo: 'p-fe-lead' }])
        expect(undoOf((d) => renameTeam(d, 'sales', 'revenue'))).toEqual([{ op: 'update_team', team: 'sales', name: 'sales' }])
        expect(undoOf((d) => moveTeamToChannel(d, 'sales', { kind: 'team', teamId: 'frontend' }))).toEqual([{ op: 'update_team', team: 'sales', space: 's-sales' }])
    })

    it('removes what the gesture made, by the id Harbor gave it', () => {
        expect(undoOf((d) => addPosition(d, 'p-sales', { title: 'Closer' }), { positions: { 'new:p001': 'X1' } })).toEqual([{ op: 'remove_position', position: 'X1' }])
        expect(undoOf((d) => nameTeam(d, 'p-ops', { name: 'ops', channel: { kind: 'own' } }), { teams: { 'new:t001': 'T1' } })).toEqual([{ op: 'unname_team', team: 'T1' }])
    })

    it('makes again what the gesture removed, under its manager, its reports back under it, and its team in the space it had', () => {
        expect(undoOf((d) => removePosition(d, 'p-sdr-1'))).toEqual([{ op: 'create_position', ref: 'new:u001', title: 'SDR', reportsTo: 'p-sales', holder: 'priya' }])
        expect(undoOf((d) => removePosition(d, 'p-fe-lead'))).toEqual([
            { op: 'create_position', ref: 'new:u001', title: 'Frontend Lead', reportsTo: 'p-pm', holder: 'tushar' },
            { op: 'name_team', position: 'new:u001', ref: 'new:ut001', name: 'frontend', space: 's-frontend' },
            { op: 'update_position', position: 'p-fe-1', reportsTo: 'new:u001' },
            { op: 'update_position', position: 'p-fe-2', reportsTo: 'new:u001' },
        ])
        expect(undoOf((d) => unnameTeam(d, 'sales'))).toEqual([{ op: 'name_team', position: 'p-sales', ref: 'new:ut001', name: 'sales', space: 's-sales' }])
    })

    it('asks first of a batch that moves people, manuals or tasks between channels, and not of a small one', () => {
        expect(isBigChange([{ op: 'update_position', position: 'p', holder: 'x' }, { op: 'create_position', title: 'T' }, { op: 'update_team', team: 't', name: 'b' }, { op: 'name_team', position: 'p', name: 'n' }])).toBe(false)
        expect(isBigChange([{ op: 'remove_position', position: 'p' }])).toBe(true)
        expect(isBigChange([{ op: 'update_position', position: 'p', reportsTo: null }])).toBe(true)
        expect(isBigChange([{ op: 'update_team', team: 't', space: 's' }])).toBe(true)
        expect(isBigChange([{ op: 'unname_team', team: 't' }])).toBe(true)
    })
})

describe('what asks first, and what a batch is called, on the chart edited in place (2026-12-03)', () => {
    it('a box with no one under it, reconnected within its channel, does not ask; a move across channels, a box with others under it, or a removal does', () => {
        const chart = sampleChart()
        const leaf = done(movePosition(lens(chart), 'p-fe-2', 'p-fe-1'))
        expect(needsConfirm(chart, leaf, pen(leaf))).toBe(false)
        const across = done(movePosition(lens(chart), 'p-pa', 'p-sales'))
        expect(needsConfirm(chart, across, pen(across))).toBe(true)
        const subtree = done(movePosition(lens(chart), 'p-fe-lead', 'p-be-lead'))
        expect(needsConfirm(chart, subtree, pen(subtree))).toBe(true)
        const removed = done(removePosition(lens(chart), 'p-sdr-1'))
        expect(needsConfirm(chart, removed, pen(removed))).toBe(true)
        const small = done(renamePosition(lens(chart), 'p-sdr-1', 'AE'))
        expect(needsConfirm(chart, small, pen(small))).toBe(false)
    })

    it('says what a batch adds up to without the word position', () => {
        expect(chartOpsWords([{ op: 'create_position', title: 'Scout', holder: 'scout', reportsTo: 'p' }])).toBe('1 box added')
        expect(chartOpsWords(spaces.chartTemplate('startup', 'arjun'))).toMatch(/^\d+ boxes added and 7 teams$/)
        expect(chartOpsWords([{ op: 'update_position', position: 'p', holder: 'x' }, { op: 'remove_position', position: 'q' }])).toBe('1 change and 1 removal')
    })
})

describe('one member above and below themselves (2026-12-04, Arjun: Ada in twice)', () => {
    const name = (id: string) => members.get(id)?.displayName ?? id
    const after = (gesture: (d: DraftChart) => Gesture, chart = sampleChart()) => newHolderConflict(lens(chart), done(gesture(lens(chart))), name)

    it('finds a member below a box they hold at any depth, nearest box above first', () => {
        expect(holderConflicts(sampleChart())).toEqual([])
        // Arjun → Tushar → Scout → Arjun again, three down.
        const deep = chartOf([position('a', undefined, { holder: 'arjun' }), position('b', 'a', { holder: 'tushar' }), position('c', 'b', { holder: 'scout' }), position('d', 'c', { holder: 'arjun' })], [])
        expect(holderConflicts(deep)).toEqual([{ memberId: 'arjun', upper: 'a', lower: 'd' }])
    })

    it('names whom they are already above for a box made or moved under, and whom they are below for a box put above', () => {
        // Arjun (the Product Manager) under Tushar, who reports to him: a new box.
        expect(after((d) => addPosition(d, 'p-fe-lead', { holder: 'arjun' }))).toBe('Arjun is already above Tushar.')
        // Deep: under Scout's Frontend Engineer box, two below the Product Manager.
        expect(after((d) => addPosition(d, 'p-fe-1', { holder: 'arjun' }))).toBe('Arjun is already above Scout.')
        // Scout put into the Product Manager's box, above his own box under Tushar.
        expect(after((d) => fillPosition(d, 'p-pm', 'scout'))).toBe('Scout is already below Tushar.')
        // An empty box is named by its role.
        const empty = sampleChart()
        expect(after((d) => addPosition(d, 'p-sdr-3', { holder: 'priya' }), chartOf([...empty.positions, position('x', 'p-sdr-1', { title: 'Closer' })], empty.teams, empty.defaultSpace))).toBeNull()
        expect(after((d) => addPosition(d, 'x', { holder: 'priya' }), chartOf([...empty.positions, position('x', 'p-sdr-1', { title: 'Closer' })], empty.teams, empty.defaultSpace))).toBe('Priya is already above Closer.')
        // Under a box they hold themselves.
        expect(after((d) => addPosition(d, 'p-sales', { holder: 'arjun' }))).toBe('Arjun cannot report to Arjun.')
        // Somewhere else is fine.
        expect(after((d) => addPosition(d, 'p-sales', { holder: 'scout' }))).toBeNull()
    })

    it('catches a subtree moved so that a member’s lower box comes under their other box', () => {
        // Priya leads Ops; her SDR box is under the Head of Sales. Moving the Head of Sales, SDRs and all, under Ops puts Priya below herself.
        expect(after((d) => movePosition(d, 'p-sales', 'p-ops'))).toBe('Priya is already below Arjun.')
        // And the other way: Ops, Priya's top box, under her own SDR box.
        expect(after((d) => movePosition(d, 'p-ops', 'p-sdr-1'))).toBe('Priya cannot report to Priya.')
    })

    it('flags it in a draft as a problem, on the lower box, and not a loop the chart already had', () => {
        const draft = done(movePosition(lens(sampleChart()), 'p-sales', 'p-ops'))
        expect(draftProblems(sampleChart(), draft, members)).toContainEqual({ text: 'Priya is already below Arjun.', positionIds: ['p-sdr-1'] })
        const had = chartOf([position('a', undefined, { holder: 'arjun' }), position('b', 'a', { holder: 'arjun' })], [])
        expect(draftProblems(had, done(renamePosition(lens(had), 'b', 'Other')), members)).toEqual([])
    })

    it('numbers someone’s boxes after their first, nearest the top first, then by id', () => {
        // Scout: the Backend Lead (depth 2) before the Frontend Engineer (depth 3). Arjun: two roots, by id.
        expect([...roleOrdinals(sampleChart())].sort()).toEqual([['p-fe-1', 2], ['p-sales', 2], ['p-sdr-1', 2], ['p-sdr-2', 2]])
        const three = chartOf([position('z', undefined, { holder: 'arjun' }), position('a', 'z', { holder: 'scout' }), position('b', 'z', { holder: 'scout' }), position('c', 'a', { holder: 'scout' })], [])
        expect([...roleOrdinals(three)].sort()).toEqual([['b', 2], ['c', 3]])
        expect([2, 3, 4, 11, 21, 22].map(roleLabel)).toEqual(['2nd role', '3rd role', '4th role', '11th role', '21st role', '22nd role'])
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
