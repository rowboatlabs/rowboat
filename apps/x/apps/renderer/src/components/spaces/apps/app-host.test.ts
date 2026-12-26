import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_MAX_PENDING, serveAppFrame, toolError, toolResult, type AppInvoke } from './app-host'

// The page's side of a server app's frame (harbor spec §8 Server apps,
// 2026-12-26): what the frame is handed, and what each thing it asks for
// becomes. The frame is a stand-in window that records what it is sent.

const context = { app: { id: 'app1', name: 'Board', version: 2 }, me: { id: 'ram', displayName: 'Ram', role: 'member' }, theme: 'light' as const }

function setup(invoke: AppInvoke) {
    const sent: Array<Record<string, unknown>> = []
    const frame = { postMessage: (message: Record<string, unknown>) => { sent.push(message) } } as unknown as Window
    const session = serveAppFrame({ frame: () => frame, orgId: 'org1', appId: 'app1', version: 2, html: '<p>hi</p>', context, invoke })
    const from = (source: unknown, data: unknown) => window.dispatchEvent(new MessageEvent('message', { data, source: source as MessageEventSource }))
    const ask = (id: number, method: string, params: unknown) => from(frame, { rowboatApp: 1, type: 'request', id, method, params })
    const answered = (id: number) => vi.waitFor(() => {
        const found = sent.find((m) => m.type === 'response' && m.id === id)
        if (!found) throw new Error(`no answer to ${id} yet`)
        return found
    })
    return { sent, frame, session, from, ask, answered }
}

let session: { dispose(): void } | undefined
afterEach(() => { session?.dispose(); session = undefined })

describe('serveAppFrame', () => {
    it('hands the frame its document when it says it is ready, and to no other window', () => {
        const t = setup(vi.fn() as unknown as AppInvoke); session = t.session
        t.from({}, { rowboatApp: 1, type: 'ready' })
        expect(t.sent).toEqual([])
        t.from(t.frame, { type: 'ready' })
        expect(t.sent).toEqual([])
        t.from(t.frame, { rowboatApp: 1, type: 'ready' })
        expect(t.sent).toEqual([{ rowboatApp: 1, type: 'init', html: '<p>hi</p>', context }])
    })

    it('makes a call Harbor\'s to decide, for this app and this version', async () => {
        const invoke = vi.fn(async () => ({ text: '{"spaces":[{"id":"s1"}]}', isError: false }))
        const t = setup(invoke as unknown as AppInvoke); session = t.session
        t.ask(1, 'call', { tool: 'list_spaces', args: { includeDirect: true } })
        expect(await t.answered(1)).toMatchObject({ ok: true, result: { spaces: [{ id: 's1' }] } })
        expect(invoke).toHaveBeenCalledWith('spaces:callApp', { orgId: 'org1', appId: 'app1', version: 2, tool: 'list_spaces', arguments: { includeDirect: true } })
    })

    it('answers a refused or failed call with why', async () => {
        const invoke = vi.fn()
            .mockResolvedValueOnce({ text: '{"code":"forbidden","message":"you are not in this space","retryable":false}', isError: true })
            .mockRejectedValueOnce(new Error('this app is not allowed to use delete_message'))
        const t = setup(invoke as unknown as AppInvoke); session = t.session
        t.ask(1, 'call', { tool: 'read_stream', args: {} })
        expect(await t.answered(1)).toMatchObject({ ok: false, error: 'you are not in this space' })
        t.ask(2, 'call', { tool: 'delete_message', args: {} })
        expect(await t.answered(2)).toMatchObject({ ok: false, error: 'this app is not allowed to use delete_message' })
        t.ask(3, 'call', {})
        expect(await t.answered(3)).toMatchObject({ ok: false })
        t.ask(4, 'eval', {})
        expect(await t.answered(4)).toMatchObject({ ok: false, error: 'rowboat has no eval' })
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('keeps the app\'s storage to this app, shared or the person\'s own', async () => {
        const invoke = vi.fn(async (channel: string) => channel === 'spaces:listAppData'
            ? { entries: [{ key: 'k', value: { n: 1 }, updatedBy: 'ram', updatedAt: 'now' }] }
            : channel === 'spaces:setAppData' ? { entry: { key: 'k', value: 2, updatedBy: 'ram', updatedAt: 'now' } } : {})
        const t = setup(invoke as unknown as AppInvoke); session = t.session
        t.ask(1, 'data.get', { key: 'k' })
        expect(await t.answered(1)).toMatchObject({ ok: true, result: { n: 1 } })
        expect(invoke).toHaveBeenLastCalledWith('spaces:listAppData', { orgId: 'org1', appId: 'app1', scope: 'shared', key: 'k' })
        t.ask(2, 'data.set', { key: 'k', value: 2, mine: true })
        expect(await t.answered(2)).toMatchObject({ ok: true })
        expect(invoke).toHaveBeenLastCalledWith('spaces:setAppData', { orgId: 'org1', appId: 'app1', key: 'k', value: 2, scope: 'mine' })
        t.ask(3, 'data.set', { key: 'k' })
        expect(await t.answered(3)).toMatchObject({ ok: false })
        t.ask(4, 'data.delete', { key: 'k', appId: 'another-app' })
        expect(await t.answered(4)).toMatchObject({ ok: true, result: null })
        expect(invoke).toHaveBeenLastCalledWith('spaces:deleteAppData', { orgId: 'org1', appId: 'app1', key: 'k', scope: 'shared' })
        t.ask(5, 'data.list', { mine: 'yes' })
        expect(await t.answered(5)).toMatchObject({ ok: true })
        expect(invoke).toHaveBeenLastCalledWith('spaces:listAppData', { orgId: 'org1', appId: 'app1', scope: 'shared' })
    })

    it('refuses more calls than a page could mean', async () => {
        const invoke = vi.fn(() => new Promise(() => {}))
        const t = setup(invoke as unknown as AppInvoke); session = t.session
        for (let id = 1; id <= APP_MAX_PENDING + 1; id++) t.ask(id, 'call', { tool: 'list_spaces' })
        expect(await t.answered(APP_MAX_PENDING + 1)).toMatchObject({ ok: false, error: expect.stringContaining('Too many') })
        expect(invoke).toHaveBeenCalledTimes(APP_MAX_PENDING)
    })

    it('tells the app a new theme once, and nothing after it is disposed', () => {
        const t = setup(vi.fn() as unknown as AppInvoke)
        t.session.setTheme('light')
        expect(t.sent).toEqual([])
        t.session.setTheme('dark')
        expect(t.sent).toEqual([{ rowboatApp: 1, type: 'theme', theme: 'dark' }])
        // A frame that reloads is started in the theme as it is now.
        t.from(t.frame, { rowboatApp: 1, type: 'ready' })
        expect(t.sent.at(-1)).toMatchObject({ type: 'init', context: { theme: 'dark' } })
        t.session.dispose()
        t.from(t.frame, { rowboatApp: 1, type: 'ready' })
        expect(t.sent).toHaveLength(2)
    })
})

describe('a tool\'s answer', () => {
    it('is its JSON, or its text when it is a text read', () => {
        expect(toolResult('{"a":1}')).toEqual({ a: 1 })
        expect(toolResult('[12:00] Ram: hello')).toBe('[12:00] Ram: hello')
    })
    it('fails with the refusal\'s message', () => {
        expect(toolError('{"code":"forbidden","message":"no"}')).toBe('no')
        expect(toolError('unknown tool: x')).toBe('unknown tool: x')
    })
})
