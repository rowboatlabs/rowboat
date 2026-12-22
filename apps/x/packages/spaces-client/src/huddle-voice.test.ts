import { describe, expect, it } from 'vitest'
import type { Member, Message } from '@rowboat/spaces-protocol'
import { hearsEcho, isBackchannel, isBargeIn, isEcho, sentences, spokenSoFar, spokenUpTo } from './huddle-voice.js'
import { buildHuddleBriefing, huddleKeyterms, type AgentKinds } from './huddle-briefing.js'

const kinds: AgentKinds = { label: () => 'Agent', isBot: () => false }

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
    const msg = (id: string, offset: number, body: string, postedAt: string, session?: string) =>
        ({ id, offset, author: { memberId: 'G1', actingMode: 'direct' }, body, postedAt, ...(session ? { session: { title: session } } : {}) }) as Message
    const now = new Date('2026-12-05T09:00:00Z')

    // Start afresh, fetch what it needs (2026-12-05, Gagan): nothing that goes stale.
    it('says who the agent is, the date, and points at the last huddle without its content or any messages', () => {
        const briefing = buildHuddleBriefing({
            kinds,
            agent: { id: 'A1', displayName: 'Atlas', instructions: 'You review PRs.' },
            spaceName: 'engineering',
            now,
            roots: [
                msg('m1', 1, 'Opened [#1402](https://x)', '2026-11-23T10:00:00Z'),
                msg('m2', 2, '**Huddle with Atlas**\n\n**Still broken**\n- flicker', '2026-11-23T11:00:00Z', 'Huddle with Atlas · Nov 23'),
                msg('m3', 3, 'fix thread nav', '2026-11-23T12:00:00Z', 'fix thread nav'),
                msg('m4', 4, '', '2026-11-23T13:00:00Z'),
                msg('m5', 5, 'ship it', '2026-12-01T12:00:00Z'),
            ],
        })
        expect(briefing).toContain('Who you are: Atlas. Your instructions: You review PRs.')
        // Where the call is, and how a thread is handed to this agent (2026-12-19).
        expect(briefing).toContain('Where you are: the Space "engineering". The call was started from it')
        expect(briefing).toContain('goes there unless they name another place')
        expect(briefing).toContain('[@Atlas](#member:A1)')
        expect(briefing).toContain('Today: Saturday, December 5, 2026.')
        expect(briefing).toContain('Last huddle: 12 days ago (2026-11-23), with 2 new messages here since. Look it up when you need it.')
        expect(briefing).toContain('you look up when the talk needs them')
        for (const stale of ['flicker', 'fix thread nav', '#1402', 'ship it']) expect(briefing).not.toContain(stale)
    })

    it('says when there is no huddle to point at', () => {
        expect(buildHuddleBriefing({ kinds, agent: { id: 'A1', displayName: 'Atlas' }, spaceName: 'general', now, roots: [msg('m1', 1, 'hi', '2026-12-01T10:00:00Z')] }))
            .toContain('Last huddle: none in the recent messages here.')
    })
})

describe('huddleKeyterms (2026-11-30)', () => {
    it('names the agents, the repos linked here, the space and the people', () => {
        const member = (displayName: string, removed = false) => ({ displayName, removed }) as unknown as Member
        expect(huddleKeyterms({
            agents: [{ name: 'Atlas' }],
            members: [member('Gagan'), member('Old', true)],
            roots: [{ body: 'see https://github.com/rowboatlabs/rowboat/pull/1 and https://github.com/rowboatlabs/rowboat/pull/2' } as Message],
            spaceName: 'general',
            departed: (m) => (m as unknown as { removed: boolean }).removed,
        })).toEqual(['Atlas', 'rowboat', 'general', 'Gagan'])
    })
})
