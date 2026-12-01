import { describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'

vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

import { huddleQuestionBody } from './huddle-ask'
import { parseHuddleQuestion, parseHuddleRecap } from './huddle-message'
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
