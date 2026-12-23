import { HUDDLE_ROOM_VOICE_MODEL } from '@x/shared/dist/huddle.js'
import { apiError, isPage, rowboatFetch } from './rowboat-api'

// A huddle's voice in the browser (2026-12-01): core's voice/voice.ts for the
// signed-in person, over the same streaming route.

const VOICE_ID = 's3TPKV1kjDlVtZbl4Ksh'
const CLIPS = 'rowboat-huddle-clips-v1'

const MODEL = 'eleven_flash_v2_5'

/** Models this backend's streaming route doesn't take; the whole clip is made for them instead. */
const streamRefuses = new Set<string>()

async function speak(text: string, stream: boolean, signal?: AbortSignal, voiceId?: string): Promise<Response> {
    const request = (streaming: boolean, voice: string, model: string) => rowboatFetch(`voice/text-to-speech/${voice}${streaming ? '/stream' : ''}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
        ...(signal ? { signal } : {}),
    })
    const ask = async (voice: string, model: string) => {
        const first = await request(stream && !streamRefuses.has(model), voice, model)
        if (!stream || streamRefuses.has(model) || model === MODEL || ![400, 502].includes(first.status)) return first
        const whole = await request(false, voice, model)
        if (first.status === 400 && whole.ok) streamRefuses.add(model)
        return whole
    }
    const refused = (r: Response) => !r.ok && ![401, 402, 403, 429].includes(r.status)
    // As core's voice.ts (2026-12-20): a group's agent in its voice and model, then its voice on the usual
    // model, then the usual voice.
    let response = voiceId ? await ask(voiceId, HUDDLE_ROOM_VOICE_MODEL) : await ask(VOICE_ID, MODEL)
    if (voiceId && refused(response)) response = await ask(voiceId, MODEL)
    if (voiceId && refused(response)) response = await ask(VOICE_ID, MODEL)
    if (!response.ok || isPage(response)) throw await apiError(response, 'Couldn’t speak')
    return response
}

export function toBase64(bytes: Uint8Array): string {
    let out = ''
    // In pieces: a whole clip is too many arguments for one call.
    for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(out)
}

const clip = (bytes: Uint8Array) => ({ audioBase64: toBase64(bytes), mimeType: 'audio/mpeg' })

/** The whole of it at once, for a browser that can't play it as it comes. */
export async function synthesize(text: string, voiceId?: string): Promise<{ audioBase64: string; mimeType: string }> {
    return clip(new Uint8Array(await (await speak(text, false, undefined, voiceId)).arrayBuffer()))
}

/** Speech as it is made. */
export async function synthesizeStream(text: string, onChunk: (base64: string) => void, signal: AbortSignal, voiceId?: string): Promise<void> {
    const response = await speak(text, true, signal, voiceId)
    if (!response.body) throw new Error('The voice sent nothing')
    const reader = response.body.getReader()
    for (;;) {
        const { done, value } = await reader.read()
        if (done) return
        if (value.byteLength > 0) onChunk(toBase64(value))
    }
}

/** A quick line, kept by the browser by voice and words, so each is paid for once. */
export async function cachedClip(text: string): Promise<{ audioBase64: string; mimeType: string }> {
    const key = `/_clip/${VOICE_ID}/${encodeURIComponent(text)}`
    const kept = await openClips()
    const hit = await kept?.match(key).catch(() => undefined)
    if (hit) return clip(new Uint8Array(await hit.arrayBuffer()))
    const bytes = new Uint8Array(await (await speak(text, false)).arrayBuffer())
    await kept?.put(key, new Response(bytes, { headers: { 'Content-Type': 'audio/mpeg' } })).catch(() => {})
    return clip(bytes)
}

// Not there in a private window, or over plain http.
const openClips = async () => (typeof caches === 'undefined' ? null : caches.open(CLIPS).catch(() => null))
