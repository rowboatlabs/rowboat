import { beforeEach, describe, expect, it, vi } from 'vitest'
import { huddleQuestionBody, huddleWarmBody, spokenDoing, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent } from './huddle-ask'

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

const run = (state: string, extra: object = {}) => ({ id: 'I1', agentId: 'A1', state, trigger: { messageId: 'M1' }, ...extra })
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
        replies = [{ author: { memberId: 'A1' }, offset: 2, body: ' No. ' }]
        expect(await answer).toBe('No.')
        expect(doing).toEqual(['Read pane.tsx'])
    })

    it('stops waiting when the run ends without an answer, and says why', async () => {
        runs = [run('failed', { error: 'out of disk' })]
        await expect(wait()).rejects.toThrow('out of disk')
        runs = [run('cancelled')]
        await expect(wait()).rejects.toThrow('Atlas stopped without answering')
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
    it('starts the huddle’s thread in the DM, read-only, and is ready once the agent replies (2026-12-07)', async () => {
        const posted: unknown[] = []
        const base = (window as unknown as { ipc: { invoke: (c: string, a: unknown) => Promise<unknown> } }).ipc.invoke
        ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string, args: unknown) => {
            if (channel === 'spaces:openDirect') return { space: { id: 'DM1' } }
            if (channel === 'spaces:postMessage') { posted.push(args); return { message: { id: 'M1', offset: 1 } } }
            return base(channel, args)
        })
        const { thread, ready } = await warmHuddleAgent({ orgId: 'O', agent, pollMs: 1, timeoutMs: 500 })
        expect(thread).toEqual({ spaceId: 'DM1', rootMessageId: 'M1' })
        expect(posted).toEqual([{ orgId: 'O', spaceId: 'DM1', body: huddleWarmBody(agent), agentOptions: { A1: { huddle: 'question' } } }])
        expect(huddleWarmBody(agent)).toMatch(/read-only/)
        let done = false
        void ready.then(() => { done = true })
        await new Promise((r) => setTimeout(r, 10))
        expect(done).toBe(false)
        replies = [{ author: { memberId: 'A1' }, offset: 2, body: 'Ready.' }]
        await ready
    })
    it('is ready even when the agent never answers, so questions still go out', async () => {
        ;(window as unknown as { ipc: { invoke: unknown } }).ipc.invoke = vi.fn(async (channel: string) => {
            if (channel === 'spaces:openDirect') return { space: { id: 'DM1' } }
            if (channel === 'spaces:postMessage') return { message: { id: 'M1', offset: 1 } }
            if (channel === 'spaces:listInvocations') return { invocations: [run('failed', { error: 'offline' })] }
            return { messages: [] }
        })
        const { ready } = await warmHuddleAgent({ orgId: 'O', agent, pollMs: 1, timeoutMs: 500 })
        await expect(ready).resolves.toBeUndefined()
    })
})
