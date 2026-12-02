import type { spaces } from '@x/shared'

// Charts for the tests (2026-12-01, "pods, org charts and tasks"). Ids are
// short and readable, not ULIDs: nothing here crosses the wire.
//
// A pod is its own record that points at its channel (2026-12-02): `pod('x')`
// has the id `x` and lives in the space `s-x`, named `x`, so a test that
// mixes up a pod's id and its space's fails.

const by = { memberId: 'arjun', actingMode: 'direct' as const }

export function pod(id: string, fields: Partial<spaces.Pod> = {}): spaces.Pod {
    return { id, name: id, spaceId: `s-${id}`, spaceName: id, visibility: 'open', archived: false, autonomous: false, liveTasks: 0, createdBy: by, createdAt: '2026-12-01T09:00:00.000Z', ...fields }
}

export function position(id: string, podId: string, fields: Partial<spaces.Position> = {}): spaces.Position {
    return { id, podId, title: id, lead: false, liveTasks: 0, createdBy: by, createdAt: '2026-12-01T09:00:00.000Z', ...fields }
}

export function member(id: string, fields: Partial<spaces.Member> = {}): spaces.Member {
    return { id, displayName: id[0]!.toUpperCase() + id.slice(1), role: 'member', kind: 'human', ...fields } as spaces.Member
}

/** Arjun (an admin), Tushar and Priya; Scout, a team agent; and Helper, Arjun's personal agent. */
export const MEMBERS: spaces.Member[] = [
    member('arjun', { role: 'admin' }),
    member('tushar'),
    member('priya'),
    member('scout', { kind: 'agent', agentKind: 'claude-code' }),
    member('helper', { kind: 'agent', personal: true, ownerId: 'arjun' }),
]

export const memberMap = (members: readonly spaces.Member[] = MEMBERS): Map<string, spaces.Member> => new Map(members.map((m) => [m.id, m]))

/**
 * product (Arjun leads) with frontend (Tushar leads, two engineers: Scout and
 * an open one) and backend (Scout leads) under it, and sales beside it
 * (Arjun leads, three SDRs: Priya and two open). frontend's channel is
 * autonomous and Scout is its DRI; the others are regular.
 */
export function sampleChart(): spaces.Chart {
    return {
        pods: [
            pod('product', { purpose: 'What we build', liveTasks: 4 }),
            pod('frontend', { parent: 'product', liveTasks: 3, autonomous: true, dri: 'scout' }),
            pod('backend', { parent: 'product', visibility: 'private' }),
            pod('sales'),
        ],
        positions: [
            position('p-pm', 'product', { title: 'Product Manager', lead: true, holder: 'arjun' }),
            position('p-fe-lead', 'frontend', { title: 'Frontend Lead', lead: true, holder: 'tushar', liveTasks: 1, current: { taskId: 't1', title: 'Review the login screen', status: 'in_review' } }),
            position('p-fe-1', 'frontend', { title: 'Frontend Engineer', holder: 'scout', liveTasks: 2, current: { taskId: 't2', title: 'Build the login screen', status: 'in_progress' }, manual: { assetId: 'a-fe', path: 'manuals/frontend-engineer.md' } }),
            position('p-fe-2', 'frontend', { title: 'Frontend Engineer' }),
            position('p-be-lead', 'backend', { title: 'Backend Lead', lead: true, holder: 'scout' }),
            position('p-sales', 'sales', { title: 'Head of Sales', lead: true, holder: 'arjun' }),
            position('p-sdr-1', 'sales', { title: 'SDR', holder: 'priya' }),
            position('p-sdr-2', 'sales', { title: 'SDR' }),
            position('p-sdr-3', 'sales', { title: 'SDR' }),
        ],
    }
}
