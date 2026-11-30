import { describe, expect, it } from 'vitest'
import { shortDoing, taskCount, thingsToDo } from './huddle-words'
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
    it('gives every avatar colour an orb of its own', () => {
        const ids = Array.from({ length: 200 }, (_, i) => `agent-${i}`)
        const byIndex = new Map(ids.map((id) => [avatarIndex(id), agentTint(id)]))
        expect(byIndex.size).toBe(8)
        expect(new Set(byIndex.values()).size).toBe(8)
    })
})
