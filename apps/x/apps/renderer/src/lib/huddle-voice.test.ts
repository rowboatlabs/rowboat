import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { hearsEcho, isBackchannel, isBargeIn, isEcho, sentences, spokenSoFar, spokenUpTo } from './huddle-voice'
import { buildHuddleBriefing, huddleKeyterms } from './huddle-briefing'

// Huddles phase 2 (2026-11-24): echo, barge-in and the briefing.

describe('huddle voice rules', () => {
    it('takes the agent’s own words coming back for echo, and the person’s for a cut-in', () => {
        const speaking = 'I merged the refresh fix yesterday, is the flicker on web too?'
        expect(isEcho('merged the refresh fix yesterday', speaking)).toBe(true)
        expect(isBargeIn('merged the refresh fix yesterday', speaking)).toBe(false)
        expect(isBargeIn('wait, hold on a second', speaking)).toBe(true)
        expect(isBargeIn('uh', speaking)).toBe(false)
    })

    it('lets "wait" cut in alone and "yeah, okay" pass (2026-11-30)', () => {
        const speaking = 'I merged the refresh fix yesterday.'
        expect(isBargeIn('wait', speaking)).toBe(true)
        expect(isBargeIn('yeah okay got it', speaking)).toBe(false)
        expect(isBackchannel('Mm, right.')).toBe(true)
        expect(isBackchannel('right, and the icons')).toBe(false)
        expect(isBackchannel('')).toBe(false)
    })

    it('hears the person when a turn that began as echo becomes theirs (2026-11-30)', () => {
        const speaking = 'I merged the refresh fix yesterday and I am looking at the flicker next'
        expect(hearsEcho('merged the refresh fix yesterday and I am', speaking)).toBe(true)
        expect(hearsEcho('merged the refresh fix yesterday and I am no hold on please', speaking)).toBe(false)
    })

    it('keeps the sentences finished before a cut, and part of the one it was in (2026-11-30)', () => {
        expect(spokenUpTo([], 0, 1000)).toBe('')
        expect(spokenUpTo(['One two.', 'three four five six'], 0, 1000)).toBe('One two. three four…')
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

describe('huddleKeyterms (2026-11-30)', () => {
    it('names the agents, the repos linked here, the space and the people', () => {
        const member = (displayName: string, removed = false) => ({ displayName, removed }) as unknown as spaces.Member
        expect(huddleKeyterms({
            agents: [{ name: 'Atlas' }],
            members: [member('Gagan'), member('Old', true)],
            roots: [{ body: 'see https://github.com/rowboatlabs/rowboat/pull/1 and https://github.com/rowboatlabs/rowboat/pull/2' } as spaces.Message],
            spaceName: 'general',
            departed: (m) => (m as unknown as { removed: boolean }).removed,
        })).toEqual(['Atlas', 'rowboat', 'general', 'Gagan'])
    })
})
