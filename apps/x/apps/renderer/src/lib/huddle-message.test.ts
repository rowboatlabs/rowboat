import { describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

import { huddleQuestionBody, huddleWarmBody } from './huddle-ask'
import { threadLabelOf } from './spaces-conventions'
import { huddleRecapAgents, isHuddleQuiet, isHuddleReady, parseHuddleQuestion, parseHuddleRecap } from './huddle-message'
import { huddleRootBody, huddleSessionTitle } from './huddle-post'

const session = { title: huddleSessionTitle('sparta-ios') } as spaces.Message['session']
const recap = (body: string) => parseHuddleRecap({ body, session })

describe('a huddle’s messages, read back', () => {
    it('reads the summary it posted', () => {
        expect(recap(huddleRootBody('sparta-ios', { done: ['The audit was completed.'], broken: [], asked: ['The findings.', 'The items.'] }))).toEqual({
            agentName: 'sparta-ios',
            sections: [{ label: 'Done', lines: ['The audit was completed.'] }, { label: 'Asked for', lines: ['The findings.', 'The items.'] }],
        })
        expect(recap(huddleRootBody('Atlas', { done: [], broken: [], asked: [] }))).toEqual({ agentName: 'Atlas', sections: [] })
    })

    it('leaves an edited summary, and any other message, as text', () => {
        const body = huddleRootBody('Atlas', { done: ['One.'], broken: [], asked: [] })
        expect(recap(`${body}\n\nAlso, nice work.`)).toBeNull()
        expect(recap(`${body}\nand more`)).toBeNull()
        expect(recap('Hello')).toBeNull()
        expect(parseHuddleRecap({ body })).toBeNull()
    })

    it('reads a question with what was said before it', () => {
        const body = huddleQuestionBody({ id: 'A1', name: 'Atlas' }, 'Is it throttled?', [{ who: 'you', text: 'It flickers.' }, { who: 'agent', text: 'Always?' }, { who: 'you', text: 'Yes: every scroll.' }])
        expect(parseHuddleQuestion(body)).toEqual({ agentId: 'A1', question: 'Is it throttled?', said: [{ who: 'me', text: 'It flickers.' }, { who: 'agent', text: 'Always?' }, { who: 'me', text: 'Yes: every scroll.' }] })
    })

    it('reads one from before questions carried any talk, and one cut at the front', () => {
        expect(parseHuddleQuestion(huddleQuestionBody({ id: 'A1', name: 'Atlas' }, 'Is it?'))).toEqual({ agentId: 'A1', question: 'Is it?', said: [] })
        const long = huddleQuestionBody({ id: 'A1', name: 'Atlas' }, 'Is it?', [{ who: 'you', text: 'word '.repeat(400).trim() }])
        expect(parseHuddleQuestion(long)!.said[0]!.text.startsWith('…')).toBe(true)
    })

    it('leaves an edited question as text', () => {
        const body = huddleQuestionBody({ id: 'A1', name: 'Atlas' }, 'Is it?', [{ who: 'you', text: 'Hm.' }])
        expect(parseHuddleQuestion(`${body}\nPS: thanks`)).toBeNull()
        expect(parseHuddleQuestion('a question from our huddle')).toBeNull()
    })
})

describe('who a huddle’s summary names', () => {
    const names = new Map([['A1', 'Atlas'], ['A2', 'Nova'], ['A3', 'Research and Docs'], ['A4', 'Sparta']])
    const ids = (text: string) => huddleRecapAgents(text, names).map((a) => a.id)

    it('finds one agent, or each of a group, even with an "and" in a name', () => {
        expect(ids('Research and Docs')).toEqual(['A3'])
        expect(ids('Atlas and Nova')).toEqual(['A1', 'A2'])
        expect(ids('Nova, Research and Docs and Atlas')).toEqual(['A2', 'A3', 'A1'])
    })

    it('keeps the place of one renamed since, and leaves a name it doesn’t know whole', () => {
        expect(ids('Atlas, Old name and Sparta')).toEqual(['A1', 'Old name', 'A4'])
        expect(ids('Manager')).toEqual(['Manager'])
        expect(ids('Salt and Pepper')).toEqual(['Salt and Pepper'])
    })
})

// The message that wakes the agent is for the agent (2026-12-20).
describe('a huddle’s wake-up', () => {
    const by = (memberId: string, body: string, more: object = {}) => ({ body, author: { memberId, actingMode: 'direct' }, ...more }) as unknown as spaces.Message
    const root = by('ME', huddleWarmBody({ id: 'A1', name: 'Atlas' }))

    it('is named for what it is, and stays text once edited', () => {
        expect(threadLabelOf(root.body)).toBe('Huddle started')
        expect(threadLabelOf(`${root.body} Also, hi.`)).not.toBe('Huddle started')
    })

    it('leaves out the agent’s "Ready." and nothing else', () => {
        expect(isHuddleReady(root, by('A1', 'Ready.'))).toBe(true)
        expect(isHuddleReady(root, by('A1', 'Ready. It is in pane.tsx.'))).toBe(false)
        expect(isHuddleReady(root, by('ME', 'Ready.'))).toBe(false)
        expect(isHuddleReady(root, by('A1', 'Ready.', { reactions: [{ emoji: '👍', memberIds: ['ME'] }] }))).toBe(false)
        expect(isHuddleReady(by('ME', 'Are you set?'), by('A1', 'Ready.'))).toBe(false)
    })

    it('has nothing to open until something is asked', () => {
        expect(isHuddleQuiet({ ...root, replyCount: 1, replyAuthors: ['A1'] })).toBe(true)
        expect(isHuddleQuiet({ ...root, replyCount: 1, replyAuthors: ['ME'] })).toBe(false)
        expect(isHuddleQuiet({ ...root, replyCount: 2, replyAuthors: ['A1'] })).toBe(false)
    })
})
