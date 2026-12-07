import { spaces } from '@x/shared'

// Charts for the tests (2026-12-01, "pods, org charts and tasks"; a tree of
// positions with named teams since 2026-12-02). Ids are short and readable,
// not ULIDs: nothing here crosses the wire.
//
// A team is its own record that points at its channel: `team('x', head)` has
// the id `x` and lives in the space `s-x`, named `x`, so a test that mixes
// up a team's id and its space's fails.

const by = { memberId: 'arjun', actingMode: 'direct' as const }

export function team(id: string, headId: string, fields: Partial<spaces.Team> = {}): spaces.Team {
    return { id, headId, name: id, spaceId: `s-${id}`, spaceName: id, visibility: 'open', archived: false, autonomous: false, liveTasks: 0, createdBy: by, createdAt: '2026-12-01T09:00:00.000Z', ...fields }
}

export function position(id: string, reportsTo: string | undefined, fields: Partial<spaces.Position> = {}): spaces.Position {
    return { id, title: id, ...(reportsTo ? { reportsTo } : {}), liveTasks: 0, createdBy: by, createdAt: '2026-12-01T09:00:00.000Z', ...fields }
}

/** A chart with each position's team and channel worked out, as Harbor answers it. */
export function chartOf(positions: spaces.Position[], teams: spaces.Team[], defaultSpace?: spaces.Chart['defaultSpace']): spaces.Chart {
    const bare: spaces.Chart = { positions, teams, ...(defaultSpace ? { defaultSpace } : {}) }
    return {
        ...bare,
        positions: positions.map((p) => {
            const t = spaces.teamOf(bare, p.id)
            const spaceId = t?.spaceId ?? defaultSpace?.spaceId
            return { ...p, ...(t ? { teamId: t.id } : {}), ...(spaceId ? { spaceId } : {}) }
        }),
    }
}

export function member(id: string, fields: Partial<spaces.Member> = {}): spaces.Member {
    return { id, displayName: id[0]!.toUpperCase() + id.slice(1), role: 'member', kind: 'human', ...fields } as spaces.Member
}

/** Arjun (an admin), Tushar, Priya and Gagan; Scout and Quill, team agents; and Helper, Arjun's personal agent. */
export const MEMBERS: spaces.Member[] = [
    member('arjun', { role: 'admin' }),
    member('tushar'),
    member('priya'),
    member('gagan'),
    member('scout', { kind: 'agent', agentKind: 'claude-code' }),
    member('quill', { kind: 'agent', agentKind: 'codex' }),
    member('helper', { kind: 'agent', personal: true, ownerId: 'arjun' }),
]

export const memberMap = (members: readonly spaces.Member[] = MEMBERS): Map<string, spaces.Member> => new Map(members.map((m) => [m.id, m]))

/**
 * The Product Manager (Arjun) heads the team product; under him the
 * Frontend Lead (Tushar) heads frontend, with two engineers (Scout and
 * Quill, agents reporting to a person), the Backend Lead (Scout) heads
 * backend, and an Analyst (Gagan) is in product itself. Beside it the Head
 * of Sales (Arjun) heads sales, with two SDRs (Priya and Gagan) and one box
 * Harbor still holds with no one in it, from before there were no seats
 * (2026-12-03). Then the Ops Lead (Priya), a root in no team, in the default
 * space, general. frontend's channel is autonomous and Scout is its DRI;
 * backend's is private.
 */
export function sampleChart(): spaces.Chart {
    return chartOf(
        [
            position('p-pm', undefined, { title: 'Product Manager', holder: 'arjun' }),
            position('p-fe-lead', 'p-pm', { title: 'Frontend Lead', holder: 'tushar', liveTasks: 1, current: { taskId: 't1', title: 'Review the login screen', status: 'in_review' } }),
            position('p-fe-1', 'p-fe-lead', { title: 'Frontend Engineer', holder: 'scout', liveTasks: 2, current: { taskId: 't2', title: 'Build the login screen', status: 'in_progress' }, manual: { assetId: 'a-fe', path: 'manuals/frontend-engineer.md' } }),
            position('p-fe-2', 'p-fe-lead', { title: 'Frontend Engineer', holder: 'quill' }),
            position('p-be-lead', 'p-pm', { title: 'Backend Lead', holder: 'scout' }),
            position('p-pa', 'p-pm', { title: 'Analyst', holder: 'gagan' }),
            position('p-sales', undefined, { title: 'Head of Sales', holder: 'arjun' }),
            position('p-sdr-1', 'p-sales', { title: 'SDR', holder: 'priya', liveTasks: 3 }),
            position('p-sdr-2', 'p-sales', { title: 'SDR', holder: 'gagan' }),
            position('p-sdr-3', 'p-sales', { title: 'SDR' }),
            position('p-ops', undefined, { title: 'Ops Lead', holder: 'priya' }),
        ],
        [
            team('product', 'p-pm', { purpose: 'What we build', liveTasks: 4 }),
            team('frontend', 'p-fe-lead', { liveTasks: 3, autonomous: true, dri: 'scout' }),
            team('backend', 'p-be-lead', { visibility: 'private' }),
            team('sales', 'p-sales'),
        ],
        { spaceId: 's-general', name: 'general' },
    )
}
