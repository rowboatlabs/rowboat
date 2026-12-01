import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const account = vi.hoisted(() => ({ getAccessToken: vi.fn(async (opts?: { forceRefresh?: boolean }) => (opts?.forceRefresh ? 'new' : 'old')) }))
vi.mock('./account', () => account)

import { cachedClip, synthesize, synthesizeStream, toBase64 } from './huddle-voice'
import { rowboatFetch } from './rowboat-api'

const fetchMock = vi.fn<typeof fetch>()
const bytes = (n: number) => Uint8Array.from({ length: n }, (_, i) => i % 256)
beforeEach(() => { fetchMock.mockReset(); account.getAccessToken.mockClear(); vi.stubGlobal('fetch', fetchMock) })
afterEach(() => vi.unstubAllGlobals())

describe('a huddle’s voice in the browser', () => {
    it('streams speech as it comes', async () => {
        fetchMock.mockResolvedValue(new Response(new ReadableStream({ start(c) { c.enqueue(bytes(3)); c.enqueue(bytes(2)); c.close() } })))
        const chunks: string[] = []
        await synthesizeStream('Hello.', (c) => chunks.push(c), new AbortController().signal)
        expect(chunks).toEqual([toBase64(bytes(3)), toBase64(bytes(2))])
        expect(fetchMock.mock.calls[0]![0]).toBe('/_rowboat/v1/voice/text-to-speech/s3TPKV1kjDlVtZbl4Ksh/stream')
        expect(JSON.parse(fetchMock.mock.calls[0]![1]!.body as string)).toMatchObject({ text: 'Hello.', model_id: 'eleven_flash_v2_5' })
    })

    it('encodes a clip of any length', () => {
        const big = bytes(200_000)
        expect(Uint8Array.from(atob(toBase64(big)), (c) => c.charCodeAt(0))).toEqual(big)
    })

    it('says why when it can’t, and knows a page from speech', async () => {
        fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ error: { message: 'out of credits' } }), { status: 402 }))
        await expect(synthesize('x')).rejects.toThrow('Couldn’t speak: out of credits')
        fetchMock.mockResolvedValueOnce(new Response('<html>', { headers: { 'content-type': 'text/html' } }))
        await expect(synthesize('x')).rejects.toThrow('Couldn’t speak')
    })

    it('makes a quick line once', async () => {
        const kept = new Map<string, Response>()
        vi.stubGlobal('caches', { open: async () => ({ match: async (k: string) => kept.get(k)?.clone(), put: async (k: string, r: Response) => void kept.set(k, r) }) })
        fetchMock.mockImplementation(async () => new Response(bytes(4)))
        const first = await cachedClip('Okay, let me see.')
        expect(await cachedClip('Okay, let me see.')).toEqual(first)
        expect(fetchMock).toHaveBeenCalledTimes(1)
        await cachedClip('Okay, go on.')
        expect(fetchMock).toHaveBeenCalledTimes(2)
    })

    it('makes it anyway where nothing can be kept', async () => {
        vi.stubGlobal('caches', { open: async () => { throw new Error('private window') } })
        fetchMock.mockImplementation(async () => new Response(bytes(4)))
        expect((await cachedClip('Okay.')).mimeType).toBe('audio/mpeg')
    })
})

describe('a call to Rowboat’s API', () => {
    it('refreshes a refused token once', async () => {
        fetchMock.mockResolvedValueOnce(new Response('', { status: 401 })).mockResolvedValueOnce(new Response('ok'))
        expect(await (await rowboatFetch('llm/models')).text()).toBe('ok')
        expect(fetchMock.mock.calls.map((c) => new Headers(c[1]!.headers).get('authorization'))).toEqual(['Bearer old', 'Bearer new'])
        fetchMock.mockImplementation(async () => new Response('', { status: 401 }))
        expect((await rowboatFetch('llm/models')).status).toBe(401)
        expect(fetchMock).toHaveBeenCalledTimes(4)
    })
})
