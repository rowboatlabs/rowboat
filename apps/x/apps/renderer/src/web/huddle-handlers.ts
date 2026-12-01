import { RowboatApiConfig } from '@x/shared/dist/rowboat-account.js'
import type { ipc } from '@x/shared'
import { getAccessToken, hasSession } from './account'
import { DEV_HARBOR } from './config'
import { extractHuddle, huddleTurn } from './huddle-brain'
import { cachedClip, synthesize, synthesizeStream } from './huddle-voice'
import { huddlePayload, openInTab, setHuddleExpanded, setHuddleLayout } from './huddle-window'
import { listOrgs, loadOrgs, orgKey } from './orgs'
import { ROWBOAT_API, isPage } from './rowboat-api'
import { routePath } from './routes'

// What the huddle's screens ask of the desktop, answered in the huddle's own
// window (2026-12-01). Only that window serves these: the tab has no voice.

type IPCChannels = ipc.IPCChannels
type Handlers = { [K in keyof IPCChannels]?: (args: IPCChannels[K]['req']) => Promise<IPCChannels[K]['res']> }

/** Dev tokens are the dev Harbor's own; Rowboat's API takes a real sign-in. */
const signedIn = () => hasSession() && !DEV_HARBOR

async function threadPath(place: { orgId: string; spaceId: string; rootMessageId: string }): Promise<string> {
    const org = (listOrgs().length > 0 ? listOrgs() : await loadOrgs()).find((o) => o.id === place.orgId)
    return org ? routePath(orgKey(org), { spaceId: place.spaceId, rail: { kind: 'thread', rootMessageId: place.rootMessageId } }) : '/'
}

export function huddleWindowHandlers(emit: (channel: string, payload: unknown) => void): Handlers {
    const turns = new Map<string, AbortController>()
    const streams = new Map<string, AbortController>()
    const payload = huddlePayload()

    return {
        'huddle:getPayload': async () => ({ payload: await payload }),
        'huddle:setLayout': async (args) => { setHuddleLayout(args.layout); return {} },
        'huddle:setExpanded': async (args) => { setHuddleExpanded(args.expanded); return {} },
        'huddle:openThread': async (args) => {
            if (!(await openInTab(args))) window.open(await threadPath(args), '_blank')
            return {}
        },
        'huddle:posted': async (args) => {
            if (await openInTab(args)) window.close()
            // The tab is gone: this window becomes it.
            else window.location.assign(await threadPath(args))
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
        'spaces:extractHuddle': async (args) => extractHuddle(args),

        'huddle:clip': async (args) => cachedClip(args.text),
        'voice:synthesize': async (args) => synthesize(args.text),
        'voice:synthesizeStreamStart': async ({ requestId, text }) => {
            const controller = new AbortController()
            streams.set(requestId, controller)
            void synthesizeStream(text, (chunkBase64) => emit('voice:tts-chunk', { requestId, chunkBase64, done: false }), controller.signal)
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
        'rowboat:getConfig': async () => {
            const response = await fetch(`${ROWBOAT_API}/config`, { credentials: 'omit' })
            if (!response.ok || isPage(response)) return null
            return RowboatApiConfig.parse(await response.json())
        },
    }
}
