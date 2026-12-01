import { describe, expect, it } from 'vitest'
import { allDone, doingLine, linkLabel, madeOf, shortDoing, taskCount, thingsToDo } from './huddle-words'
import { agentTint } from './huddle-orb'
import { avatarIndex } from './spaces-presentation'

describe('the huddle window’s words', () => {
    it('leaves the folders out of an activity', () => {
        expect(shortDoing('Read apps/x/src/thread-pane.tsx')).toBe('Read thread-pane.tsx')
        expect(shortDoing('Read /Users/me/a b/pane.tsx')).not.toContain('/Users')
        expect(shortDoing('grep "throttle" in src/lib/a.ts and src/b.ts')).toBe('grep "throttle" in a.ts and b.ts')
        expect(shortDoing('Thinking')).toBe('Thinking')
    })
    it('counts', () => {
        expect([0, 1, 2].map(taskCount)).toEqual(['No tasks yet', '1 task', '2 tasks'])
        expect([0, 1, 3, 12].map(thingsToDo)).toEqual(['Nothing to do.', 'One thing to do.', 'Three things to do.', '12 things to do.'])
    })
    it('says what an agent is doing, and what a link is', () => {
        expect(doingLine('is running `npm test`')).toBe('Running npm test')
        expect(doingLine('is editing apps/x/pane.tsx')).toBe('Editing pane.tsx')
        expect(doingLine('Starting a workspace')).toBe('Starting a workspace')
        expect(linkLabel('https://github.com/o/r/pull/9')).toBe('PR #9')
        expect(linkLabel('https://github.com/o/r/issues/12#x')).toBe('Issue #12')
        expect(linkLabel('https://www.linear.app/x')).toBe('linear.app')
    })
    it('says what was made', () => {
        expect([1, 2, 3].map(allDone)).toEqual(['Done', 'Both done', 'All three done'])
        expect(madeOf([{ kind: 'pr' }, { kind: 'pr' }, { kind: 'issue' }])).toBe('2 pull requests, 1 issue')
        expect(madeOf([{ kind: 'issue' }])).toBe('1 issue')
    })
    it('gives every avatar colour an orb of its own', () => {
        const ids = Array.from({ length: 200 }, (_, i) => `agent-${i}`)
        const byIndex = new Map(ids.map((id) => [avatarIndex(id), agentTint(id)]))
        expect(byIndex.size).toBe(8)
        expect(new Set(byIndex.values()).size).toBe(8)
    })
})
