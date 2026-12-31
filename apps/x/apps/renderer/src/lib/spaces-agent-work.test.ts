import { describe, expect, it } from 'vitest'
import { task } from '@/components/spaces/task-fixtures.test-util'
import { agentWork } from './spaces-agent-work'

// An agent's work, worked out from a space's tasks (2026-12-30).

const now = new Date(2026, 11, 30, 12)
const ids = (tasks: Array<{ id: string }>) => tasks.map((t) => t.id)

describe('agentWork', () => {
    it('puts blocked first, then overdue, then the nearest due date, and undated last', () => {
        const { assigned } = agentWork([
            task({ id: 'undated', assignee: 'bot' }),
            task({ id: 'later', assignee: 'bot', due: '2027-01-09' }),
            task({ id: 'soon', assignee: 'bot', due: '2026-12-30' }),
            task({ id: 'late', assignee: 'bot', due: '2026-12-29' }),
            task({ id: 'blocked', assignee: 'bot', status: 'blocked', blocked: 'Need a sample' }),
        ], 'bot', now)
        expect(ids(assigned)).toEqual(['blocked', 'late', 'soon', 'later', 'undated'])
    })

    it('lists a review only while it waits, and never another member’s work', () => {
        const work = agentWork([
            task({ id: 'waiting', assignee: 'gagan', reviewer: 'bot', status: 'in_review' }),
            task({ id: 'not-yet', assignee: 'gagan', reviewer: 'bot', status: 'in_progress' }),
            task({ id: 'other', assignee: 'gagan' }),
        ], 'bot', now)
        expect(ids(work.reviews)).toEqual(['waiting'])
        expect(work.assigned).toEqual([])
    })

    it('keeps a week of finished work, newest first, by when it finished and not when it was last edited', () => {
        const at = (day: number) => new Date(2026, 11, day, 9).toISOString()
        const { finished, assigned } = agentWork([
            task({ id: 'older', assignee: 'bot', status: 'done', result: 'ok', finishedAt: at(26) }),
            task({ id: 'newest', assignee: 'bot', status: 'cancelled', finishedAt: at(29) }),
            task({ id: 'edited', assignee: 'bot', status: 'done', result: 'ok', finishedAt: at(10), updatedAt: at(30) }),
        ], 'bot', now)
        expect(ids(finished)).toEqual(['newest', 'older'])
        expect(assigned).toEqual([])
    })
})
