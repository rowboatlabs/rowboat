import type { spaces } from '@x/shared'

// What the task tests share (2026-12-01, "pods, org charts and tasks"): a space, its roster and a task to vary.

export const names = new Map([['arjun', 'Arjun'], ['gagan', 'Gagan'], ['bot', 'Release Bot']])
export const members = [...names].map(([id, displayName]) => ({ id, displayName, kind: id === 'bot' ? 'agent' : 'human', role: 'member' }) as spaces.Member)
export const space = { id: 'S1', name: 'launch', kind: 'shared' } as spaces.Space

export const baseTask: spaces.Task = {
    id: '01HZZZZZZZZZZZZZZZZZZZZZZA',
    spaceId: 'S1',
    title: 'Ship the launch',
    status: 'open',
    waitsOn: [],
    outputs: [],
    createdBy: { memberId: 'arjun', actingMode: 'direct' },
    createdAt: '2026-12-01T10:00:00.000Z',
}
export const task = (patch: Partial<spaces.Task> = {}): spaces.Task => ({ ...baseTask, ...patch })
/** A later moment on the same day, for a copy that has changed. */
export const later = (minutes: number): string => new Date(Date.parse('2026-12-01T10:00:00.000Z') + minutes * 60_000).toISOString()
