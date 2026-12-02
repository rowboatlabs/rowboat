import type { spaces } from '@x/shared'

// Charts for the tests (2026-12-02, autonomous spaces). Ids are short and
// readable, not ULIDs: nothing here crosses the wire.

export function member(id: string, fields: Partial<spaces.Member> = {}): spaces.Member {
    return { id, displayName: id[0]!.toUpperCase() + id.slice(1), role: 'member', kind: 'human', ...fields } as spaces.Member
}

/** Arjun (an admin), Tushar and Priya; Scout and Ada, team agents; and Helper, Arjun's personal agent. */
export const MEMBERS: spaces.Member[] = [
    member('arjun', { role: 'admin' }),
    member('tushar'),
    member('priya'),
    member('scout', { kind: 'agent', agentKind: 'claude-code' }),
    member('ada', { kind: 'agent', agentKind: 'hermes' }),
    member('helper', { kind: 'agent', personal: true, ownerId: 'arjun' }),
]

export const memberMap = (members: readonly spaces.Member[] = MEMBERS): Map<string, spaces.Member> => new Map(members.map((m) => [m.id, m]))

export function chartSpace(spaceId: string, fields: Partial<spaces.ChartSpace> = {}): spaces.ChartSpace {
    return { spaceId, name: spaceId, visibility: 'open', archived: false, members: [], charter: false, liveTasks: 0, ...fields }
}

/**
 * frontend, run by Scout, with Tushar and Ada in it (Ada building the login
 * screen); and sales, private, whose DRI left, with Priya in it.
 */
export function sampleChart(): spaces.Chart {
    return {
        spaces: [
            chartSpace('frontend', {
                charter: true, liveTasks: 3,
                dri: { memberId: 'scout', liveTasks: 1, current: { taskId: 't1', title: 'Plan the sprint', status: 'in_progress' } },
                members: [{ memberId: 'tushar', liveTasks: 0 }, { memberId: 'ada', liveTasks: 2, current: { taskId: 't2', title: 'Build the login screen', status: 'in_review' } }],
            }),
            chartSpace('sales', { visibility: 'private', members: [{ memberId: 'priya', liveTasks: 0 }] }),
        ],
    }
}
