import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { isBargeIn, isEcho, sentences, spokenSoFar } from './huddle-voice'
import { buildHuddleBriefing } from './huddle-briefing'

// Huddles phase 2 (2026-11-24): echo, barge-in and the briefing.

describe('huddle voice rules', () => {
    it('takes the agent’s own words coming back for echo, and the person’s for a cut-in', () => {
        const speaking = 'I merged the refresh fix yesterday, is the flicker on web too?'
        expect(isEcho('merged the refresh fix yesterday', speaking)).toBe(true)
        expect(isBargeIn('merged the refresh fix yesterday', speaking)).toBe(false)
        expect(isBargeIn('wait, hold on a second', speaking)).toBe(true)
        expect(isBargeIn('uh', speaking)).toBe(false)
    })

    it('keeps only what was said before a cut, and splits sentences', () => {
        expect(spokenSoFar('one two three four five six', 1000)).toBe('one two…')
        expect(spokenSoFar('short reply', 10_000)).toBe('short reply')
        expect(sentences('Got it. Is that on web too? Okay!')).toEqual(['Got it.', 'Is that on web too?', 'Okay!'])
    })
})

describe('buildHuddleBriefing', () => {
    const msg = (id: string, author: string, body: string, postedAt: string, session?: string) =>
        ({ id, author: { memberId: author, actingMode: 'direct' }, body, postedAt, ...(session ? { session: { title: session } } : {}) }) as spaces.Message

    it('says who the agent is, its last huddle, open sessions and recent messages', () => {
        const briefing = buildHuddleBriefing({
            agent: { id: 'A1', displayName: 'Atlas', instructions: 'You review PRs.' },
            names: new Map([['G1', 'Gagan']]),
            roots: [
                msg('m1', 'A1', 'Opened [#1402](https://x) for [@Gagan](#member:G1)', '2026-11-23T10:00:00Z'),
                msg('m2', 'G1', '**Huddle with Atlas**\n\n**Still broken**\n- flicker', '2026-11-23T11:00:00Z', 'Huddle with Atlas · Nov 23'),
                msg('m3', 'G1', 'fix thread nav', '2026-11-23T12:00:00Z', 'fix thread nav'),
                msg('m4', 'G1', '', '2026-11-23T13:00:00Z'),
            ],
        })
        expect(briefing).toContain('Who you are: Atlas. Your instructions: You review PRs.')
        expect(briefing).toContain('Your last huddle (2026-11-23):\n**Huddle with Atlas**')
        expect(briefing).toContain('Open sessions in this space:\n- fix thread nav')
        expect(briefing).toContain('- 2026-11-23 You: Opened [#1402](https://x) for @Gagan')
        expect(briefing).not.toContain('Someone')
    })
})
