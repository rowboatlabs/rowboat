import { RowboatApiConfig } from '@x/shared/dist/rowboat-account.js'
import type { ipc } from '@x/shared'
import { getAccessToken, hasSession } from './account'
import { DEV_HARBOR } from './config'
import { extractHuddle, huddleTurn } from './huddle-brain'
import { cachedClip, synthesize, synthesizeStream } from './huddle-voice'
import { huddlePayload, leaveHuddle, openInTab, setHuddleExpanded, setHuddleLayout } from './huddle-window'
import { listOrgs, loadOrgs, orgKey } from './orgs'
import { ROWBOAT_API, isPage } from './rowboat-api'
import { LIVE_MODEL } from '@x/spaces-client/dist/huddle-live.js'
import { DEFAULT_VOICE, gatewayVoices, isBuiltInVoice, startGatewayCall, type GatewayCall } from '@x/spaces-client/dist/huddle-live-gateway.js'
import { routePath } from './routes'

// What the huddle's screens ask of the desktop, answered in the huddle's own
// window (2026-12-01). Only that window serves these: the tab has no voice.

type IPCChannels = ipc.IPCChannels
type Handlers = { [K in keyof IPCChannels]?: (args: IPCChannels[K]['req']) => Promise<IPCChannels[K]['res']> }

/** Dev tokens are the dev Harbor's own; Rowboat's API takes a real sign-in. */
const signedIn = () => hasSession() && !DEV_HARBOR

async function placePath(place: { orgId: string; spaceId: string; rootMessageId?: string }): Promise<string> {
    // Servers that can't be listed leave the front page, which says why.
    const orgs = listOrgs().length > 0 ? listOrgs() : await loadOrgs().catch(() => [])
    const org = orgs.find((o) => o.id === place.orgId)
    if (!org) return '/'
    return routePath(orgKey(org), { spaceId: place.spaceId, ...(place.rootMessageId ? { rail: { kind: 'thread' as const, rootMessageId: place.rootMessageId } } : {}) })
}

async function rowboatConfig() {
    const response = await fetch(`${ROWBOAT_API}/config`, { credentials: 'omit' })
    if (!response.ok || isPage(response)) return null
    return RowboatApiConfig.parse(await response.json())
}

// GPT-Live on the web (2026-12-02): the browser can't hold an OpenAI key, but it can
// have Rowboat's gateway start the call (its /openai/live), as the desktop does when
// signed in. The socket stays open for the call; spaces-client's huddle-live-gateway.ts.
async function liveGateway(): Promise<string | null> {
    if (!signedIn()) return null
    const config = await rowboatConfig().catch(() => null)
    return config?.liveVoice && config.websocketApiUrl ? config.websocketApiUrl : null
}

export function huddleWindowHandlers(emit: (channel: string, payload: unknown) => void): Handlers {
    const turns = new Map<string, AbortController>()
    // GPT-Live calls the gateway runs, to hang up; their sockets also close with the page.
    const liveCalls = new Map<string, GatewayCall>()
    const streams = new Map<string, AbortController>()
    const payload = huddlePayload()
    // Discarding closes the window, as on the desktop; here that goes back to the tab.
    const closeWindow = window.close.bind(window)
    window.close = () => leaveHuddle(async () => {
        const from = await payload
        return from ? placePath(from) : '/'
    }, closeWindow)

    return {
        'huddle:getPayload': async () => ({ payload: await payload }),
        'huddle:setLayout': async (args) => { setHuddleLayout(args.layout); return {} },
        'huddle:setExpanded': async (args) => { setHuddleExpanded(args.expanded); return {} },
        'huddle:openThread': async (args) => {
            if (!(await openInTab(args))) window.open(await placePath(args), '_blank')
            return {}
        },

        'spaces:huddleTurn': async (args) => {
            const { turnId } = args
            if (!turnId) return huddleTurn(args)
            const controller = new AbortController()
            turns.set(turnId, controller)
            try {
                return await huddleTurn(args, {
                    signal: controller.signal,
                    onSentence: (text) => { if (!controller.signal.aborted) emit('huddle:sentence', { turnId, text }) },
                    onEvent: (event) => emit('huddle:tool', { turnId, event }),
                })
            } finally {
                turns.delete(turnId)
            }
        },
        'huddle:cancelTurn': async (args) => { turns.get(args.turnId)?.abort(); return {} },
        // The browser's talker needs nothing made ready ahead (GPT-Live is desktop-only for now).
        'huddle:warm': async () => ({}),
        'huddle:livePrepare': async () => ({}),
        'spaces:extractHuddle': async (args) => extractHuddle(args),

        'huddle:clip': async (args) => cachedClip(args.text),
        'huddle:liveAvailable': async () => ((await liveGateway()) ? { available: true, via: 'rowboat', model: LIVE_MODEL } : { available: false }),
        'huddle:liveVoices': async ({ agents }) => ((await liveGateway()) ? gatewayVoices(agents) : { voices: [], defaults: {} }),
        'huddle:liveSession': async (args) => {
            const websocketApiUrl = await liveGateway()
            if (!websocketApiUrl) throw new Error('Huddles need a Rowboat sign-in.')
            const voice = isBuiltInVoice(args.voice) ? args.voice : DEFAULT_VOICE
            let sessionId = ''
            const call = await startGatewayCall({
                websocketApiUrl,
                token: await getAccessToken(),
                start: { sdp: args.sdp, instructions: args.instructions, voice, ...(args.history && args.history.length > 0 ? { history: args.history } : {}) },
                onEnd: (end) => {
                    if (end.final) liveCalls.delete(sessionId)
                    emit('huddle:liveClosed', { ...end, sessionId })
                },
            })
            sessionId = call.sessionId
            liveCalls.set(sessionId, call)
            return { sessionId, sdp: call.sdp, model: LIVE_MODEL, voice, via: 'rowboat' as const }
        },
        // Whose turn it is in a group (2026-12-24). No Flash-Lite here, unlike the desktop: the gateway has had decisions
        // since before the web had these groups. No answer leaves the floor where it is.
        'huddle:decide': async ({ sessionId, input, questions }) => ({ scores: (await liveCalls.get(sessionId)?.decide?.({ input, questions })) ?? null, via: 'decisions' as const }),
        'huddle:liveEnd': async ({ sessionId }) => {
            liveCalls.get(sessionId)?.close()
            liveCalls.delete(sessionId)
            return {}
        },
        'voice:synthesize': async (args) => synthesize(args.text, args.voiceId),
        'voice:synthesizeStreamStart': async ({ requestId, text, voiceId }) => {
            const controller = new AbortController()
            streams.set(requestId, controller)
            void synthesizeStream(text, (chunkBase64) => emit('voice:tts-chunk', { requestId, chunkBase64, done: false }), controller.signal, voiceId)
                .then(() => emit('voice:tts-chunk', { requestId, done: true }))
                .catch((err: unknown) => {
                    if (!controller.signal.aborted) emit('voice:tts-chunk', { requestId, done: true, error: err instanceof Error ? err.message : String(err) })
                })
                .finally(() => streams.delete(requestId))
            return { ok: true }
        },
        'voice:synthesizeStreamCancel': async ({ requestId }) => { streams.get(requestId)?.abort(); return {} },
        // The browser asks for the microphone itself, when the call takes it.
        'voice:ensureMicAccess': async () => ({ granted: true }),
        'voice:getConfig': async () => ({ deepgram: null, elevenlabs: null }),
        'oauth:getState': async () => ({ config: { rowboat: { connected: signedIn() } } }),
        'account:getRowboat': async () => (signedIn() ? { signedIn: true, accessToken: await getAccessToken() } : { signedIn: false, accessToken: null }),
        'rowboat:getConfig': async () => rowboatConfig(),
    }
}
