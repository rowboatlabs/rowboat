import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isHuddleWarm } from '@x/spaces-client/dist/huddle-ask.js'
import { WAITING_FOR_OK, postHuddleQuestion, huddleQuestionBody, huddleWarmBody, spokenDoing, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent } from './huddle-ask'

// Questions with the last of the talk, what the agent is doing meanwhile, and stopping one (2026-11-30).

const agent = { id: 'A1', name: 'Atlas' }
const thread = { spaceId: 'DM1', rootMessageId: 'Q1' }
let runs: Array<Record<string, unknown>> = []
let replies: unknown[] = []
let threadFails = false
const cancelled: string[] = []

beforeEach(() => {
    runs = []
    replies = []
    threadFails = false
    cancelled.length = 0
    ;(window as unknown as { ipc: unknown }).ipc = {
        invoke: vi.fn(async (channel: string, args: { invocationId: string }) => {
            if (channel === 'spaces:listInvocations') return { invocations: runs }
            if (channel === 'spaces:listThread') { if (threadFails) throw new Error('offline'); return { messages: replies } }
            if (channel === 'spaces:cancelInvocation') { cancelled.push(args.invocationId); return {} }
            throw new Error(channel)
        }),
    }
})

const run = (state: string, extra: object = {}) => ({ id: 'I1', agentId: 'A1', state, trigger: { messageId: 'M1' }, createdAt: '2026-12-10T10:00:01Z', updatedAt: '2026-12-10T10:00:06Z', ...extra })
const wait = (extra: object = {}) => waitForHuddleAnswer({ orgId: 'O', agent, thread, after: 1, messageId: 'M1', pollMs: 1, timeoutMs: 500, ...extra })

describe('huddleQuestionBody', () => {
    it('carries the last of what was said, and stays read-only', () => {
        const lines = Array.from({ length: 12 }, (_, i) => ({ who: i % 2 ? 'agent' as const : 'you' as const, text: `line ${i}` }))
        const body = huddleQuestionBody(agent, 'Is it throttled?', [...lines, { who: 'answer', text: 'an old answer' }])
        expect(body).toContain('read-only')
        expect(body).toContain('> Me: line 10\n> Atlas: line 11')
        expect(body).not.toContain('line 3\n')
        expect(body).not.toContain('an old answer')
    })
    it('carries nothing when nothing was said', () => {
        expect(huddleQuestionBody(agent, 'Is it throttled?')).not.toContain('context')
    })
})

describe('waitForHuddleAnswer', () => {
    it('tells what the agent is doing, once each, until it answers', async () => {
        runs = [run('working', { activity: 'Read pane.tsx' })]
        const doing: string[] = []
        const answer = wait({ onDoing: (a: string) => doing.push(a) })
        await vi.waitFor(() => expect(doing).toEqual(['Read pane.tsx']))
        runs = [run('done')]
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:05Z', offset: 2, body: ' No. ' }]
        expect(await answer).toBe('No.')
        expect(doing).toEqual(['Read pane.tsx'])
    })

    it('stops waiting when the run ends without an answer, and says why', async () => {
        runs = [run('failed', { error: 'out of disk' })]
        await expect(wait()).rejects.toThrow('out of disk')
        runs = [run('cancelled')]
        await expect(wait()).rejects.toThrow('Atlas stopped without answering')
    })

    it('stops waiting when the run finishes with nothing posted (2026-12-10)', async () => {
        runs = [run('done')]
        const started = Date.now()
        await expect(wait({ timeoutMs: 10_000 })).rejects.toThrow(/finished without posting an answer/)
        expect(Date.now() - started).toBeLessThan(5_000)
    })

    it('takes a reply posted just after the run finished', async () => {
        runs = [run('done')]
        const answer = wait({ timeoutMs: 10_000, pollMs: 20 })
        await new Promise((r) => setTimeout(r, 100))
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:05Z', offset: 2, body: 'Yes.' }]
        expect(await answer).toBe('Yes.')
    })

    it('never takes the warm-up’s "Ready." for an answer', async () => {
        runs = [run('working')]
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:05Z', offset: 2, body: 'Ready.' }]
        const answer = wait()
        await new Promise((r) => setTimeout(r, 20))
        replies = [...replies, { author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:05Z', offset: 3, body: 'It is in pane.tsx.' }]
        expect(await answer).toBe('It is in pane.tsx.')
    })

    it('takes a reply as the answer only once the turns before it in the thread are over (2026-12-10)', async () => {
        const warm = { id: 'I0', agentId: 'A1', state: 'working', trigger: { messageId: 'W1' }, createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z' }
        runs = [warm, run('queued')]
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:03Z', offset: 2, body: 'Ready! Ask me anything.' }]
        const answer = wait()
        await new Promise((r) => setTimeout(r, 20))
        runs = [{ ...warm, state: 'done', updatedAt: '2026-12-10T10:00:04Z' }, run('working')]
        await new Promise((r) => setTimeout(r, 20))
        replies = [...replies, { author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:09Z', offset: 3, body: 'In pane.tsx.' }]
        expect(await answer).toBe('In pane.tsx.')
    })

    it('takes the reply of the turn a question was folded into', async () => {
        const warm = { id: 'I0', agentId: 'A1', state: 'working', trigger: { messageId: 'W1' }, createdAt: '2026-12-10T10:00:00Z', updatedAt: '2026-12-10T10:00:00Z' }
        runs = [warm, run('working', { steers: 'I0' })]
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:03Z', offset: 2, body: 'Ready. It is in pane.tsx.' }]
        expect(await wait()).toBe('Ready. It is in pane.tsx.')
    })

    it('says when the run waits for the person’s OK, once', async () => {
        runs = [run('waiting', { activity: 'Bash' })]
        const doing: string[] = []
        const answer = wait({ onDoing: (a: string) => doing.push(a) })
        await vi.waitFor(() => expect(doing).toEqual([WAITING_FOR_OK]))
        replies = [{ author: { memberId: 'A1' }, postedAt: '2026-12-10T10:00:05Z', offset: 2, body: 'Done.' }]
        await answer
        expect(doing).toEqual([WAITING_FOR_OK])
        expect(spokenDoing(WAITING_FOR_OK)).toMatch(/your OK in the huddle’s thread/)
    })

    it('ignores another question’s run, and a thread it couldn’t read', async () => {
        runs = [run('failed', { trigger: { messageId: 'other' }, error: 'not this one' })]
        await expect(wait({ timeoutMs: 30 })).rejects.toThrow(/didn’t answer in time/)
        runs = [run('failed', { error: 'x' })]
        threadFails = true
        await expect(wait({ timeoutMs: 30 })).rejects.toThrow(/didn’t answer in time/)
    })

    it('ends when it is stopped', async () => {
        const stop = new AbortController()
        const answer = wait({ signal: stop.signal, pollMs: 50 })
        stop.abort()
        await expect(answer).rejects.toThrow()
    })
})

describe('stopHuddleQuestion', () => {
    it('cancels the run on that question while it is going', async () => {
        runs = [run('working')]
        await stopHuddleQuestion({ orgId: 'O', agent, thread, messageId: 'M1' })
        expect(cancelled).toEqual(['I1'])
        runs = [run('done')]
        await stopHuddleQuestion({ orgId: 'O', agent, thread, messageId: 'M1' })
        expect(cancelled).toEqual(['I1'])
    })
})

describe('spokenDoing', () => {
    it.each([
        ['Read packages/core/src/spaces/huddle.ts', 'Still on it, I’m reading huddle.ts now.'],
        ['Reading the thread', 'Still on it, I’m reading the code now.'],
        ['grep -rn "observer" apps/x', 'Still on it, I’m searching the code now.'],
        ['`git log --oneline`', 'Still on it, I’m running a check now.'],
        ['Thinking', ''],
    ])('%s', (activity, line) => expect(spokenDoing(activity)).toBe(line))
})

describe('warmHuddleAgent', () => {
    it('starts the huddle’s thread in the DM, read-only, and waits for nothing (2026-12-10)', async () => {
        const posted: unknown[] = []
        ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string, args: unknown) => {
            if (channel === 'spaces:openDirect') return { space: { id: 'DM1' } }
            if (channel === 'spaces:postMessage') { posted.push(args); return { message: { id: 'M1', offset: 1 } } }
            throw new Error(channel)
        })
        expect(await warmHuddleAgent({ orgId: 'O', agent })).toEqual({ thread: { spaceId: 'DM1', rootMessageId: 'M1' } })
        expect(posted).toEqual([{ orgId: 'O', spaceId: 'DM1', body: huddleWarmBody(agent), agentOptions: { A1: { huddle: 'question' } } }])
        expect(huddleWarmBody(agent)).toMatch(/read-only/)
    })

    // 2026-12-20: a call started from a Space wakes its agents in one thread there; a space's own agent takes no DM.
    it('starts the huddle’s one thread in the call’s Space, waking every agent in one message', async () => {
        const posted: Array<Record<string, unknown>> = []
        ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string, args: Record<string, unknown>) => {
            if (channel === 'spaces:postMessage') { posted.push(args); return { message: { id: 'R1', offset: 4 } } }
            throw new Error(channel)
        })
        const both = [agent, { id: 'B2', name: 'Bolt' }]
        expect(await warmHuddleAgent({ orgId: 'O', agents: both, spaceId: 'S1' })).toEqual({ thread: { spaceId: 'S1', rootMessageId: 'R1' } })
        expect(posted).toEqual([{ orgId: 'O', spaceId: 'S1', body: huddleWarmBody(both), agentOptions: { A1: { huddle: 'question' }, B2: { huddle: 'question' } } }])
        expect(isHuddleWarm(huddleWarmBody(both))).toBe(true)
        expect(isHuddleWarm(huddleWarmBody(agent))).toBe(true)
        // A question to another agent replies in the same thread; without one it starts it in the Space.
        await postHuddleQuestion({ orgId: 'O', agent: { id: 'CC', name: 'Claude Code' }, question: 'Why?', thread: { spaceId: 'S1', rootMessageId: 'R1' } })
        await postHuddleQuestion({ orgId: 'O', agent, question: 'How?', spaceId: 'S1' })
        expect(posted.slice(1).map((p) => [p.spaceId, p.threadRoot])).toEqual([['S1', 'R1'], ['S1', undefined]])
    })
})
