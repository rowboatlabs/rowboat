import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { spaces } from '@x/shared'
import { huddleCarryOnBody, huddleMoreBody } from './huddle-post'
import { oldHuddleTasksBody as huddleTasksBody } from './huddle-old-tasks.fixture'
import { HUDDLE_CARRY_ON, huddleDoneIn, huddleTaskStatuses, parseHuddleMore, parseHuddleTasks, withHuddleMore } from './huddle-tasks'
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
        { kind: 'pr', title: 'Stop the thread pane flicker', detail: 'Throttle it.', quote: 'it flickers', asked: false },
        { kind: 'issue', title: 'Android icons are wrong', detail: '', quote: '', asked: true },
    ])

    it('reads the agent and tasks back from the tasks message, and nothing from any other', () => {
        expect(parseHuddleTasks(body)).toEqual({ agentId: 'A1', tasks: [
            { n: 1, kind: 'pr', title: 'Stop the thread pane flicker', detail: 'Throttle it.', quote: 'it flickers' },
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
        // The link on a line of its own, as the agent is asked for it (2026-12-01).
        const below = huddleTaskStatuses(tasks, 'A1', [reply(8, 'A1', 'Done: 1. Stop the thread pane flicker\nhttps://github.com/o/r/pull/9\n\nDone: 2. Android icons are wrong\n\n[the issue](https://github.com/o/r/issues/3)')], 4)
        expect(below.map((s) => s.link)).toEqual(['https://github.com/o/r/pull/9', 'https://github.com/o/r/issues/3'])
        // A Done line from before the tasks message counts for nothing.
        expect(huddleTaskStatuses(tasks, 'A1', [reply(3, 'A1', 'Done: 1.')], 4)[0]!.done).toBe(false)
    })
})

describe('a reply that only says a task is done (2026-12-01)', () => {
    const tasks = [{ n: 1, kind: 'pr' as const, title: 'Stop the flicker' }, { n: 2, kind: 'issue' as const, title: 'Android icons' }]
    const only = (body: string) => huddleDoneIn(body, tasks).only
    it('is one with the line and its link', () => {
        expect(only('Done: 1. Stop the flicker')).toBe(true)
        expect(only('Done: 1. **Stop the flicker** https://github.com/o/r/pull/9')).toBe(true)
        expect(only('Done: 1. Stop the flicker\nhttps://github.com/o/r/pull/9\n\nDone: 2. Android icons\nhttps://github.com/o/r/issues/3')).toBe(true)
    })
    it('is not one that says more', () => {
        expect(only('Done: 1. Stop the flicker, but the tests are flaky')).toBe(false)
        expect(only('Done: 1. Stop the flicker\nhttps://github.com/o/r/pull/9\nIt needed a new hook.')).toBe(false)
        expect(only('There was a PR already.\nDone: 1. Stop the flicker')).toBe(false)
        expect(only('Done: 7. Something else')).toBe(false)
        expect(only('Nearly done')).toBe(false)
    })
    it('carries on with what is left, in a message that is not a task list', () => {
        const body = huddleCarryOnBody(atlas, [{ n: 2, title: 'Android icons' }])
        expect(body).toContain(HUDDLE_CARRY_ON)
        expect(body).toContain('2. Android icons')
        expect(parseHuddleTasks(body)).toBeNull()
    })
})

describe('tasks added in the thread (2026-12-01)', () => {
    const parsed = { agentId: 'A1', tasks: [{ n: 1, kind: 'pr' as const, title: 'Stop the flicker' }] }
    const more = (n: number, title: string) => huddleMoreBody(atlas, { n, kind: 'issue', title })
    it('reads one back, and is not a task list itself', () => {
        expect(parseHuddleMore(more(2, 'Android\nicons'))).toEqual({ agentId: 'A1', task: { n: 2, kind: 'issue', title: 'Android icons' } })
        expect(parseHuddleTasks(more(2, 'x'))).toBeNull()
        expect(parseHuddleMore('2. **PR:** x')).toBeNull()
    })
    it('joins the list in order, from people only, after the list, with a number of its own', () => {
        const list = withHuddleMore(parsed, [
            reply(9, 'G2', more(2, 'Second')), reply(8, 'G1', more(2, 'First')), reply(10, 'A1', more(3, 'The agent’s own')), reply(2, 'G1', more(2, 'Before')),
            reply(11, 'G1', huddleMoreBody({ id: 'A2', name: 'Scout' }, { n: 4, kind: 'pr', title: 'For another agent' })),
        ], 4)
        expect(list.map((t) => [t.n, t.title])).toEqual([[1, 'Stop the flicker'], [2, 'First'], [3, 'Second']])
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
