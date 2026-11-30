import { useCallback, useEffect, useRef, useState } from 'react'
import { buildDeepgramListenUrl } from '@/lib/deepgram-listen-url'
import { useRowboatAccount } from '@/hooks/useRowboatAccount'
import { fetchRowboatConfig } from '@/hooks/use-rowboat-config'
import { CatchUp, SilenceGate } from '@/lib/huddle-catchup'
import { STT_SAMPLE_RATE, sttParams, sttReader, type SttEngine, type SttReader } from '@/lib/huddle-stt'
import { acquireVoice, releaseVoice } from '@/lib/voice-ownership'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the open mic. Today's voice
// mode is push-to-talk, where letting go of the key ends the turn; a huddle
// listens the whole call and the speech-to-text says when a turn ends. Since
// 2026-11-30 that is Deepgram Flux (lib/huddle-stt.ts), with Nova when the
// server can't take Flux. The mic keeps streaming while the agent speaks so
// the person can cut in; the call view tells echo from the person
// (lib/huddle-voice.ts). The socket and auth are the same as voice mode's
// (useVoiceMode.ts): Rowboat's Deepgram proxy when signed in, else a local key.

// About ten seconds of words said while a lost socket reconnects.
const MAX_PENDING = 160
// After reconnecting, this long without a word ends a turn the last socket was lost in.
const LOST_TURN_MS = 2000

export const HUDDLE_VOICE_HOLDER = '__huddle__'

type Auth = { type: 'rowboat'; url: string; token: string } | { type: 'local'; apiKey: string }

export function useHuddleListener(handlers: {
    /** Words of the turn so far, as they arrive. */
    onInterim: (text: string) => void
    /** A finished turn. */
    onUtterance: (text: string) => void
    /** Something else took the mic (another call or push-to-talk). */
    onStolen: () => void
}, keyterms: readonly string[] = []) {
    const { refresh: refreshRowboatAccount } = useRowboatAccount()
    const [listening, setListening] = useState(false)
    // The socket is up: what is said now is heard.
    const [connected, setConnected] = useState(false)
    const handlersRef = useRef(handlers)
    useEffect(() => { handlersRef.current = handlers })
    const activeRef = useRef(false)
    // Which start this is: stop() ends every one before it, finished or not.
    const runRef = useRef(0)
    const lostTurnRef = useRef<ReturnType<typeof setTimeout> | null>(null)
    const mutedRef = useRef(false)
    const levelRef = useRef(0)
    const wsRef = useRef<WebSocket | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const ctxRef = useRef<AudioContext | null>(null)
    const processorRef = useRef<ScriptProcessorNode | null>(null)
    const engineRef = useRef<SttEngine>('flux')
    const openedRef = useRef(false)
    const readerRef = useRef<SttReader | null>(null)
    // Words of a turn the socket was lost in the middle of.
    const carryRef = useRef('')
    const catchUpRef = useRef(new CatchUp())
    const gateRef = useRef(new SilenceGate())
    const behindLoggedRef = useRef(0)
    const lagsRef = useRef<number[]>([])
    const keytermsRef = useRef(keyterms)
    const pendingAudioRef = useRef<ArrayBuffer[]>([])
    const authRef = useRef<Auth | null>(null)

    const resolveAuth = useCallback(async (): Promise<Auth | null> => {
        const [account, config] = await Promise.all([refreshRowboatAccount(), fetchRowboatConfig()])
        if (account?.signedIn && account.accessToken && config?.websocketApiUrl) {
            return { type: 'rowboat', url: config.websocketApiUrl, token: account.accessToken }
        }
        const voice = await window.ipc.invoke('voice:getConfig', null)
        return voice?.deepgram ? { type: 'local', apiKey: voice.deepgram.apiKey } : null
    }, [refreshRowboatAccount])

    const sendAudio = useCallback((ws: WebSocket, chunk: ArrayBuffer) => {
        ws.send(chunk)
        catchUpRef.current.noteSent(chunk.byteLength / 2 / STT_SAMPLE_RATE)
    }, [])

    const connectRef = useRef<() => void>(() => {})
    const connect = useCallback(() => {
        const auth = authRef.current
        if (!auth || !activeRef.current) return
        const engine = engineRef.current
        const version = engine === 'flux' ? 'v2' : 'v1'
        const params = sttParams(engine, keytermsRef.current)
        const ws = auth.type === 'rowboat'
            ? new WebSocket(buildDeepgramListenUrl(auth.url, params, version), ['bearer', auth.token])
            : new WebSocket(buildDeepgramListenUrl('wss://api.deepgram.com', params, version).replace('/deepgram/', '/'), ['token', auth.apiKey])
        wsRef.current = ws
        const reader = sttReader(engine)
        readerRef.current = reader
        catchUpRef.current.reset()
        const startedAt = Date.now()
        // Only the socket in use is listened to; an older one says nothing and takes nothing down.
        const current = () => wsRef.current === ws
        ws.onopen = () => {
            if (!current()) { ws.close(); return }
            openedRef.current = true
            setConnected(true)
            console.info(`[huddle] speech-to-text: ${engine} connected in ${Date.now() - startedAt}ms, ${pendingAudioRef.current.length} chunks waiting`)
            const pending = pendingAudioRef.current
            pendingAudioRef.current = []
            for (const chunk of pending) sendAudio(ws, chunk)
            // A turn the last socket was lost in: if they were done, nothing more comes to finish it.
            if (lostTurnRef.current) clearTimeout(lostTurnRef.current)
            lostTurnRef.current = setTimeout(() => {
                const lost = carryRef.current
                carryRef.current = ''
                if (lost && activeRef.current) handlersRef.current.onUtterance(lost)
            }, LOST_TURN_MS)
        }
        ws.onmessage = (event) => {
            if (!current()) return
            const message = JSON.parse(event.data as string) as Record<string, unknown>
            // Deepgram's own words for why it is about to hang up; never what was said.
            if (message.type === 'Error') console.warn('[huddle] speech-to-text error:', message.code, message.description)
            const read = reader.read(message)
            if (!read) return
            const withCarry = (text: string) => (carryRef.current ? `${carryRef.current} ${text}` : text)
            if (read.audioEnd !== undefined) {
                const now = Date.now()
                catchUpRef.current.noteRead(read.audioEnd, now)
                const behind = catchUpRef.current.behind()
                if (read.interim) lagsRef.current.push(behind * 1000)
                if (behind > 1.5 && now - behindLoggedRef.current > 5000) {
                    behindLoggedRef.current = now
                    console.info(`[huddle] captions ${behind.toFixed(1)}s behind, catching up`)
                }
            }
            // Still talking: their own turn will end.
            if ((read.interim || read.utterance) && lostTurnRef.current) clearTimeout(lostTurnRef.current)
            if (read.interim) handlersRef.current.onInterim(withCarry(read.interim))
            if (read.utterance) {
                const text = withCarry(read.utterance)
                carryRef.current = ''
                handlersRef.current.onUtterance(text)
            }
        }
        ws.onclose = (event) => {
            if (!current()) return
            wsRef.current = null
            setConnected(false)
            if (activeRef.current) console.warn(`[huddle] speech-to-text: ${engine} closed after ${Math.round((Date.now() - startedAt) / 1000)}s, code ${event?.code ?? '–'} ${event?.reason ?? ''}`)
            const lost = reader.take()
            if (lost) carryRef.current = carryRef.current ? `${carryRef.current} ${lost}` : lost
            if (!activeRef.current) return
            // Never opened in this call: a server without the Flux route (2026-11-30).
            if (!openedRef.current && engine === 'flux') {
                console.info('[huddle] Flux isn’t available; using Nova')
                engineRef.current = 'nova'
                connectRef.current()
                return
            }
            // A huddle is long-lived: reconnect rather than go deaf mid-call.
            // At once after a call that was working; a second apart when it keeps failing.
            const wait = Date.now() - startedAt > 5000 ? 0 : 1000
            setTimeout(() => { if (activeRef.current && !wsRef.current) connectRef.current() }, wait)
        }
    }, [sendAudio])
    useEffect(() => { connectRef.current = connect }, [connect])

    const stop = useCallback(() => {
        runRef.current++
        activeRef.current = false
        if (lostTurnRef.current) clearTimeout(lostTurnRef.current)
        processorRef.current?.disconnect()
        processorRef.current = null
        void ctxRef.current?.close()
        ctxRef.current = null
        streamRef.current?.getTracks().forEach((t) => t.stop())
        streamRef.current = null
        if (wsRef.current) {
            wsRef.current.onclose = null
            wsRef.current.close()
            wsRef.current = null
        }
        carryRef.current = ''
        pendingAudioRef.current = []
        releaseVoice(HUDDLE_VOICE_HOLDER)
        setConnected(false)
        setListening(false)
    }, [])

    // 'stopped': it was stopped, or started again, while it waited. Every wait
    // is checked: React mounts twice in dev, and two starts that both went
    // through fed two mics into one stream, which garbled the words, put the
    // captions seconds behind and left sockets to time out (2026-11-30).
    const start = useCallback(async (): Promise<'ok' | 'mic-denied' | 'unavailable' | 'stopped'> => {
        if (activeRef.current) return 'ok'
        const run = ++runRef.current
        const mic = await window.ipc.invoke('voice:ensureMicAccess', null).catch(() => ({ granted: true }))
        if (run !== runRef.current) return 'stopped'
        if (!mic.granted) return 'mic-denied'
        const auth = await resolveAuth().catch(() => null)
        if (run !== runRef.current) return 'stopped'
        if (!auth) return 'unavailable'
        authRef.current = auth
        const stream = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch(() => null)
        if (run !== runRef.current) {
            stream?.getTracks().forEach((t) => t.stop())
            return 'stopped'
        }
        if (!stream) return 'mic-denied'

        acquireVoice(HUDDLE_VOICE_HOLDER, () => {
            stop()
            handlersRef.current.onStolen()
        })
        activeRef.current = true
        streamRef.current = stream
        connect()

        const ctx = new AudioContext({ sampleRate: STT_SAMPLE_RATE })
        ctxRef.current = ctx
        const source = ctx.createMediaStreamSource(stream)
        const processor = ctx.createScriptProcessor(1024, 1, 1)
        processorRef.current = processor
        processor.onaudioprocess = (e) => {
            const float32 = e.inputBuffer.getChannelData(0)
            // Muted sends silence, not your voice: Deepgram drops a stream with nothing on it.
            const int16 = new Int16Array(float32.length)
            let sum = 0
            for (const x of float32) sum += x * x
            levelRef.current = mutedRef.current ? 0 : Math.min(1, Math.sqrt(sum / float32.length) * 6)
            for (let i = 0; !mutedRef.current && i < float32.length; i++) {
                const s = Math.max(-1, Math.min(1, float32[i]))
                int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
            }
            const silent = gateRef.current.push(float32, (float32.length / STT_SAMPLE_RATE) * 1000)
            const ws = wsRef.current
            if (ws?.readyState === WebSocket.OPEN) {
                if (!catchUpRef.current.skip(silent || mutedRef.current, Date.now())) sendAudio(ws, int16.buffer)
            } else if (openedRef.current && !silent && !mutedRef.current) {
                // Reconnecting: their words are kept, their silences aren't (lib/huddle-catchup.ts).
                pendingAudioRef.current.push(int16.buffer)
                if (pendingAudioRef.current.length > MAX_PENDING) pendingAudioRef.current.shift()
            }
        }
        source.connect(processor)
        processor.connect(ctx.destination)
        setListening(true)
        return 'ok'
    }, [connect, resolveAuth, sendAudio, stop])

    const setMuted = useCallback((muted: boolean) => {
        mutedRef.current = muted
        // Muting drops what was half-heard, so it never ends up a turn.
        if (!muted) return
        carryRef.current = ''
        readerRef.current?.drop()
        const ws = wsRef.current
        // Flux would otherwise wait out the turn it was in the middle of.
        if (engineRef.current === 'flux' && ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ForceEndTurn' }))
    }, [])

    useEffect(() => stop, [stop])

    /** For the call's timing log: which engine, and how far words came behind the audio. */
    const timing = useCallback(() => {
        const lags = [...lagsRef.current].sort((a, b) => a - b)
        return { engine: engineRef.current, wordLagMs: lags.length > 0 ? Math.round(lags[Math.floor(lags.length / 2)]!) : null }
    }, [])

    /** How loud the mic is now, 0 to 1; none while muted. */
    const getLevel = useCallback(() => (activeRef.current ? levelRef.current : 0), [])

    return { start, stop, setMuted, listening, connected, timing, getLevel }
}
