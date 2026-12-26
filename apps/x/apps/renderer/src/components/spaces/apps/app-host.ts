import type { ipc, spaces } from '@x/shared'

export { APP_FRAME_CSP, APP_FRAME_SANDBOX, APP_FRAME_URL } from './app-frame-policy'

// The page's side of a server app's frame (harbor spec §8 Server apps,
// 2026-12-26). app-frame.html runs the app with no origin and no network; all
// it can do is post a request here. This answers each one by asking Harbor as
// the person looking at the app, through the same channels the rest of Spaces
// uses, on the web and on the desktop alike.
//
// Nothing is decided here. Whether a tool is one this version of the app may
// call is Harbor's answer (`spaces:callApp`), and so is what the person may
// do with it, so an app that posts a request it was never given gets Harbor's
// refusal, not a check in this file that a later change could loosen.

/** The channels a frame's requests become: the whole of what an app can cause. */
type AppChannel = 'spaces:callApp' | 'spaces:listAppData' | 'spaces:setAppData' | 'spaces:deleteAppData'
export type AppInvoke = <K extends AppChannel>(channel: K, args: ipc.IPCChannels[K]['req']) => Promise<ipc.IPCChannels[K]['res']>

export type AppTheme = 'light' | 'dark'

/** What an app is told of where it runs: `rowboat.context` in its page. */
export interface AppContext {
    app: { id: string; name: string; version: number }
    me: { id: string; displayName: string; role: string }
    theme: AppTheme
}

/** How many of an app's requests may be waiting at once: more is a page in a loop. */
export const APP_MAX_PENDING = 32

interface AppRequest { id: number; method: string; params: Record<string, unknown> }

function readRequest(data: unknown): AppRequest | null {
    if (!data || typeof data !== 'object') return null
    const { rowboatApp, type, id, method, params } = data as Record<string, unknown>
    if (rowboatApp !== 1 || type !== 'request' || typeof id !== 'number' || typeof method !== 'string') return null
    return { id, method, params: params && typeof params === 'object' ? params as Record<string, unknown> : {} }
}

/** A tool's answer as its page reads it: the structured result where it is JSON, the text of a text read as it is. */
export function toolResult(text: string): unknown {
    try { return JSON.parse(text) } catch { return text }
}

/** Why a tool failed, as a line: the agent face writes a refusal as `{ code, message }`. */
export function toolError(text: string): string {
    try {
        const parsed = JSON.parse(text) as { message?: unknown }
        if (typeof parsed.message === 'string') return parsed.message
    } catch { /* not JSON: the text is the reason */ }
    return text
}

export interface AppFrameSession {
    /** Tell the app the theme changed. */
    setTheme(theme: AppTheme): void
    dispose(): void
}

/**
 * Serve one app's frame: hand it its document once it says it is ready, then
 * answer what it asks for until disposed. `frame` is read on each message, so
 * a frame that reloads is served again.
 */
export function serveAppFrame(opts: {
    frame: () => Window | null | undefined
    orgId: string
    appId: string
    version: number
    html: string
    context: AppContext
    invoke: AppInvoke
}): AppFrameSession {
    const { orgId, appId, version, invoke } = opts
    let theme = opts.context.theme
    let waiting = 0
    let disposed = false

    const post = (message: Record<string, unknown>): void => {
        // The frame has no origin to address ('null' cannot be named), so this is '*'. What is sent is the app's own document
        // and answers to its own requests; the frame cannot go anywhere else to receive them (frame-src on the web, the
        // navigation guard in the desktop's main.ts).
        opts.frame()?.postMessage({ rowboatApp: 1, ...message }, '*')
    }

    const scope = (params: Record<string, unknown>): spaces.AppDataScope => (params.mine === true ? 'mine' : 'shared')

    async function answer(request: AppRequest): Promise<unknown> {
        const { params } = request
        const key = typeof params.key === 'string' ? params.key : ''
        switch (request.method) {
            case 'call': {
                if (typeof params.tool !== 'string') throw new Error('rowboat.call needs a tool name')
                const args = params.args && typeof params.args === 'object' && !Array.isArray(params.args) ? params.args as Record<string, unknown> : {}
                const result = await invoke('spaces:callApp', { orgId, appId, version, tool: params.tool, arguments: args })
                if (result.isError) throw new Error(toolError(result.text))
                return toolResult(result.text)
            }
            case 'data.get': {
                const { entries } = await invoke('spaces:listAppData', { orgId, appId, scope: scope(params), key })
                return entries[0]?.value ?? null
            }
            case 'data.list':
                return (await invoke('spaces:listAppData', { orgId, appId, scope: scope(params) })).entries
            case 'data.set':
                if (params.value === undefined) throw new Error('rowboat.data.set needs a value: use delete to remove a key')
                return (await invoke('spaces:setAppData', { orgId, appId, key, value: params.value, scope: scope(params) })).entry
            case 'data.delete':
                await invoke('spaces:deleteAppData', { orgId, appId, key, scope: scope(params) })
                return null
            default:
                throw new Error(`rowboat has no ${request.method}`)
        }
    }

    const onMessage = (event: MessageEvent): void => {
        const frame = opts.frame()
        if (disposed || !frame || event.source !== frame) return
        const data = event.data as { rowboatApp?: unknown; type?: unknown } | null
        if (!data || data.rowboatApp !== 1) return
        if (data.type === 'ready') {
            post({ type: 'init', html: opts.html, context: { ...opts.context, theme } })
            return
        }
        const request = readRequest(data)
        if (!request) return
        if (waiting >= APP_MAX_PENDING) {
            post({ type: 'response', id: request.id, ok: false, error: 'Too many calls at once: wait for some to finish' })
            return
        }
        waiting += 1
        answer(request)
            .then((result) => { if (!disposed) post({ type: 'response', id: request.id, ok: true, result }) })
            .catch((err: unknown) => { if (!disposed) post({ type: 'response', id: request.id, ok: false, error: err instanceof Error ? err.message : String(err) }) })
            .finally(() => { waiting -= 1 })
    }

    window.addEventListener('message', onMessage)
    return {
        setTheme(next) {
            if (next === theme) return
            theme = next
            post({ type: 'theme', theme })
        },
        dispose() {
            disposed = true
            window.removeEventListener('message', onMessage)
        },
    }
}
