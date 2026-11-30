import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { huddleTasksBody } from './huddle-post'
import { huddleTaskStatuses, parseHuddleTasks } from './huddle-tasks'
import { askAgent, huddleQuestionBody } from './huddle-ask'

vi.mock('@/hooks/use-space-chat', () => ({ ingestStreamMessage: vi.fn() }))
vi.mock('@/hooks/use-space-invocations', () => ({ noteInvocations: vi.fn() }))
vi.mock('@/lib/spaces-read-state', () => ({ noteThread: vi.fn() }))
vi.mock('@/lib/spaces-my-threads', () => ({ refreshMyThreads: vi.fn(async () => {}) }))

// Huddles phase 3 (2026-11-24, docs/huddles.md): the task card reads the tasks
// message back and the agent's "Done:" lines; a background question goes to
// the owner's DM, read-only, and its answer is the agent's reply.

const atlas = { id: 'A1', name: 'Atlas' }
const reply = (offset: number, author: string, body: string) => ({ id: `r${offset}`, offset, author: { memberId: author, actingMode: 'direct' }, body }) as spaces.Message

describe('task card', () => {
    const body = huddleTasksBody(atlas, [
        { kind: 'pr', title: 'Stop the thread pane flicker', detail: 'Throttle it.', quote: '', asked: false },
        { kind: 'issue', title: 'Android icons are wrong', detail: '', quote: '', asked: true },
    ])

    it('reads the agent and tasks back from the tasks message, and nothing from any other', () => {
        expect(parseHuddleTasks(body)).toEqual({ agentId: 'A1', tasks: [
            { n: 1, kind: 'pr', title: 'Stop the thread pane flicker' },
            { n: 2, kind: 'issue', title: 'Android icons are wrong' },
        ] })
        expect(parseHuddleTasks('1. **PR:** something')).toBeNull()
    })

    it('marks a task done from the agent’s Done line, by number or title, with its link', () => {
        const { tasks } = parseHuddleTasks(body)!
        const statuses = huddleTaskStatuses(tasks, 'A1', [
            reply(5, 'A1', 'Done: 1. Stop the thread pane flicker https://github.com/o/r/pull/9'),
            reply(6, 'G1', 'Done: 2. Android icons are wrong'),
        ], 4)
        expect(statuses.map((s) => [s.n, s.done, s.link])).toEqual([[1, true, 'https://github.com/o/r/pull/9'], [2, false, undefined]])
        const byTitle = huddleTaskStatuses(tasks, 'A1', [reply(7, 'A1', 'Done: Android icons are wrong — filed https://github.com/o/r/issues/3')], 4)
        expect(byTitle[1]).toMatchObject({ done: true, link: 'https://github.com/o/r/issues/3' })
        // A Done line from before the tasks message counts for nothing.
        expect(huddleTaskStatuses(tasks, 'A1', [reply(3, 'A1', 'Done: 1.')], 4)[0]!.done).toBe(false)
    })
})

describe('askAgent', () => {
    const calls: Array<[string, Record<string, unknown>]> = []
    let polls = 0
    beforeEach(() => {
        calls.length = 0
        polls = 0
        ;(window as unknown as { ipc: unknown }).ipc = {
            invoke: vi.fn(async (channel: string, args: Record<string, unknown>) => {
                calls.push([channel, args])
                if (channel === 'spaces:openDirect') return { space: { id: 'DM1' }, created: false }
                if (channel === 'spaces:postMessage') return { message: { id: 'Q1', offset: 1 }, invocations: [] }
                if (channel === 'spaces:listThread') {
                    polls++
                    return { messages: polls < 2 ? [] : [reply(2, 'A1', ' It updates on every event. ')] }
                }
                throw new Error(`unexpected ${channel}`)
            }),
            on: () => () => {},
        }
    })
    afterEach(() => vi.restoreAllMocks())

    it('asks in the owner’s DM, read-only, and resolves with the agent’s reply', async () => {
        const answer = await askAgent({ orgId: 'org-1', agent: atlas, question: 'Is it throttled?', pollMs: 1 })
        expect(answer).toBe('It updates on every event.')
        expect(calls[0]).toEqual(['spaces:openDirect', { orgId: 'org-1', memberId: 'A1' }])
        expect(calls[1]![1]).toMatchObject({ spaceId: 'DM1', body: huddleQuestionBody(atlas, 'Is it throttled?'), agentOptions: { A1: { huddle: 'question' } } })
        expect(huddleQuestionBody(atlas, 'x')).toMatch(/read-only/)
    })

    it('asks a later question in the huddle’s thread and waits for the reply after it, not the earlier one', async () => {
        ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string, args: Record<string, unknown>) => {
            calls.push([channel, args])
            if (channel === 'spaces:postMessage') return { message: { id: 'Q2', offset: 3 }, invocations: [] }
            if (channel === 'spaces:listThread') {
                polls++
                return { messages: [reply(2, 'A1', 'First answer.'), ...(polls < 2 ? [] : [reply(4, 'A1', 'Second answer.')])] }
            }
            throw new Error(`unexpected ${channel}`)
        })
        const answer = await askAgent({ orgId: 'org-1', agent: atlas, question: 'And the icons?', thread: { spaceId: 'DM1', rootMessageId: 'Q1' }, pollMs: 1 })
        expect(answer).toBe('Second answer.')
        expect(calls.map(([c]) => c)).not.toContain('spaces:openDirect')
        expect(calls[0]![1]).toMatchObject({ spaceId: 'DM1', threadRoot: 'Q1', agentOptions: { A1: { huddle: 'question' } } })
    })

    it('gives up when the agent doesn’t answer in time', async () => {
        polls = -1000
        await expect(askAgent({ orgId: 'org-1', agent: atlas, question: 'q', pollMs: 1, timeoutMs: 20 })).rejects.toThrow(/didn’t answer/)
    })
})
