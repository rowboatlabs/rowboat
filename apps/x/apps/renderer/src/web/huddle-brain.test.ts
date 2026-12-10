import { MockLanguageModelV4, simulateReadableStream } from 'ai/test'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// The browser's talker and extractor on the real AI SDK with a scripted model
// (2026-12-01): the same conversations core's huddle-sdk.test.ts holds the
// desktop's to.

vi.mock('./account', () => ({ getAccessToken: vi.fn(async () => 'tok') }))
vi.mock('./orgs', () => ({ getClient: () => { throw new Error('none') } }))

import { extractHuddle, huddleTurn, models } from './huddle-brain'

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
const text = (id: string, ...pieces: string[]) => [{ type: 'text-start', id }, ...pieces.map((delta) => ({ type: 'text-delta', id, delta })), { type: 'text-end', id }]
const call = (toolName: string, input: object) => ({ type: 'tool-call', toolCallId: `c-${toolName}`, toolName, input: JSON.stringify(input) })
const finish = (unified: string) => ({ type: 'finish', finishReason: { unified, raw: unified }, usage })
const real = models.get
const steps = (...all: object[][]) => {
    let n = 0
    const prompts: unknown[] = []
    models.get = async () => new MockLanguageModelV4({
        doStream: async (options: { prompt: unknown }) => {
            prompts.push(options.prompt)
            return { stream: simulateReadableStream({ chunks: [{ type: 'stream-start', warnings: [] }, ...(all[n++] ?? [finish('stop')])] as never[] }) }
        },
    } as never) as never
    return prompts
}
const lines = [{ who: 'you' as const, text: 'Make the settings page scroll, and why does the pane flicker?' }]
afterEach(() => { models.get = real })

describe('the talker in the browser', () => {
    it('speaks, uses tools, and answers in one turn', async () => {
        const prompts = steps(
            [...text('1', 'Sure, let me', ' look'), call('add_task', { kind: 'pr', title: 'Scroll the settings page', quote: 'make the settings page scroll' }), finish('tool-calls')],
            [call('ask_agent', { question: 'Why does the pane flicker?' }), finish('tool-calls')],
            [...text('2', 'Added. ', 'Checking the flicker now.'), finish('stop')],
        )
        const order: string[] = []
        const out = await huddleTurn({ agentName: 'Atlas', briefing: '', lines, turnId: 'T' }, { onSentence: (s) => order.push(s), onEvent: (e) => order.push(e.type) })
        expect(order).toEqual(['Sure, let me look', 'task_added', 'asked', 'Added.', 'Checking the flicker now.'])
        expect(out.events?.map((e) => e.id)).toEqual(['T:0', 'T:1'])
        expect(JSON.stringify(prompts[1])).toContain('Added as t1')
    })

    it('stops after six steps, stays quiet on SILENT, and says nothing to nothing', async () => {
        const again = [call('remove_task', { id: 't1' }), finish('tool-calls')]
        const prompts = steps(again, again, again, again, again, again, again)
        await huddleTurn({ agentName: 'Atlas', briefing: '', lines })
        expect(prompts).toHaveLength(6)
        steps([...text('1', 'SIL', 'ENT'), finish('stop')])
        expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines })).toEqual({ reply: '' })
        expect(await huddleTurn({ agentName: 'Atlas', briefing: '', lines: [] })).toEqual({ reply: '' })
    })

    it('reports a failed call, and does nothing more once stopped', async () => {
        steps([{ type: 'error', error: new Error('out of credits') }])
        await expect(huddleTurn({ agentName: 'Atlas', briefing: '', lines })).rejects.toThrow('out of credits')
        const stop = new AbortController()
        stop.abort()
        steps([...text('1', 'Hello there. '), finish('stop')])
        const said: string[] = []
        await huddleTurn({ agentName: 'Atlas', briefing: '', lines }, { signal: stop.signal, onSentence: (s) => said.push(s) }).catch(() => {})
        expect(said).toEqual([])
    })
})

describe('the extractor in the browser', () => {
    const answers = (...all: string[]) => {
        let n = 0
        models.get = async () => new MockLanguageModelV4({
            doGenerate: async () => ({ content: [{ type: 'text', text: all[n++]! }], finishReason: { unified: 'stop', raw: 'stop' }, usage, warnings: [] }),
        } as never) as never
        return () => n
    }
    const good = JSON.stringify({ summary: { done: [], broken: [], asked: [] }, tasks: [{ kind: 'pr', title: 'Scroll', detail: '', quote: 'make it scroll', asked: true }, { kind: 'pr', title: 'Old one', detail: '', quote: 'people are missing in DMs', asked: false }] })
    const transcript = 'Atlas: Last time people are missing in DMs.\nYou: That is fixed. Please make it scroll.'

    it('keeps only what the person said', async () => {
        answers(good)
        expect((await extractHuddle({ agentName: 'Atlas', transcript })).tasks.map((t) => t.title)).toEqual(['Scroll'])
    })
    it('asks once more when it wasn’t JSON, and not a third time', async () => {
        const asked = answers('Here you go!', good)
        expect((await extractHuddle({ agentName: 'Atlas', transcript })).tasks).toHaveLength(1)
        expect(asked()).toBe(2)
        answers('no', 'still no', good)
        await expect(extractHuddle({ agentName: 'Atlas', transcript })).rejects.toThrow()
        await expect(extractHuddle({ agentName: 'Atlas', transcript: ' ' })).rejects.toThrow('nothing to read')
    })
})

describe('reaching the gateway', () => {
    const fetchMock = vi.fn<typeof fetch>()
    beforeEach(() => { fetchMock.mockReset(); vi.stubGlobal('fetch', fetchMock) })
    afterEach(() => vi.unstubAllGlobals())

    it('asks its own domain for the models and the reply, as the signed-in person', async () => {
        const sse = ['Hi', ' there.'].map((content) => `data: ${JSON.stringify({ id: '1', model: 'm', choices: [{ index: 0, delta: { role: 'assistant', content } }] })}\n\n`).join('') + 'data: [DONE]\n\n'
        fetchMock.mockImplementation(async (url) => (String(url).endsWith('/models')
            ? new Response(JSON.stringify({ data: [{ id: 'google/gemini-3.8-flash' }] }), { headers: { 'content-type': 'application/json' } })
            : new Response(sse, { headers: { 'content-type': 'text/event-stream' } })))
        expect((await huddleTurn({ agentName: 'Atlas', briefing: '', lines })).reply).toBe('Hi there.')
        const [models, chat] = fetchMock.mock.calls
        expect(models![0]).toBe('/_rowboat/v1/llm/models')
        expect(chat![0]).toBe('/_rowboat/v1/llm/chat/completions')
        const headers = new Headers(chat![1]!.headers)
        expect(headers.get('authorization')).toBe('Bearer tok')
        expect(headers.get('x-rowboat-sub-use-case')).toBe('huddle_talker')
        expect(headers.get('user-agent')).toBeNull()
        const sent = JSON.parse(chat![1]!.body as string)
        expect(sent.model).toBe('google/gemini-3.8-flash')
        expect(sent.reasoning).toEqual({ effort: 'low' })
        expect(chat![1]!.credentials).toBe('omit')
    })
})
