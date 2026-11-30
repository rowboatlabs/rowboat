import { useCallback, useEffect, useRef, useState } from 'react'
import { buildDeepgramListenUrl } from '@/lib/deepgram-listen-url'
import { useRowboatAccount } from '@/hooks/useRowboatAccount'
import { fetchRowboatConfig } from '@/hooks/use-rowboat-config'
import { acquireVoice, releaseVoice } from '@/lib/voice-ownership'

// Huddles phase 2 (2026-11-24, docs/huddles.md): the open mic. Today's voice
// mode is push-to-talk, where letting go of the key ends the turn; a huddle
// listens the whole call and a turn ends after about a second of quiet, on
// Deepgram's UtteranceEnd. The mic keeps streaming while the agent speaks so
// the person can cut in; the call view tells echo from the person
// (lib/huddle-voice.ts). The socket and auth are the same as voice mode's
// (useVoiceMode.ts): Rowboat's Deepgram proxy when signed in, else a local key.

const DEEPGRAM_PARAMS = new URLSearchParams({
    model: 'nova-3',
    encoding: 'linear16',
    sample_rate: '16000',
    channels: '1',
    interim_results: 'true',
    smart_format: 'true',
    punctuate: 'true',
    language: 'en',
    endpointing: '300',
    utterance_end_ms: '1000',
    vad_events: 'true',
})

export const HUDDLE_VOICE_HOLDER = '__huddle__'

type Auth = { type: 'rowboat'; url: string; token: string } | { type: 'local'; apiKey: string }

export function useHuddleListener(handlers: {
    /** Words of the turn so far, as they arrive. */
    onInterim: (text: string) => void
    /** A finished turn, after about a second of quiet. */
    onUtterance: (text: string) => void
    /** Something else took the mic (another call or push-to-talk). */
    onStolen: () => void
}) {
    const { refresh: refreshRowboatAccount } = useRowboatAccount()
    const [listening, setListening] = useState(false)
    const handlersRef = useRef(handlers)
    useEffect(() => { handlersRef.current = handlers })
    const activeRef = useRef(false)
    const mutedRef = useRef(false)
    const wsRef = useRef<WebSocket | null>(null)
    const streamRef = useRef<MediaStream | null>(null)
    const ctxRef = useRef<AudioContext | null>(null)
    const processorRef = useRef<ScriptProcessorNode | null>(null)
    const bufferRef = useRef('')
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

    const connectRef = useRef<() => void>(() => {})
    const connect = useCallback(() => {
        const auth = authRef.current
        if (!auth || !activeRef.current) return
        const ws = auth.type === 'rowboat'
            ? new WebSocket(buildDeepgramListenUrl(auth.url, DEEPGRAM_PARAMS), ['bearer', auth.token])
            : new WebSocket(`wss://api.deepgram.com/v1/listen?${DEEPGRAM_PARAMS.toString()}`, ['token', auth.apiKey])
        wsRef.current = ws
        ws.onopen = () => {
            const pending = pendingAudioRef.current
            pendingAudioRef.current = []
            for (const chunk of pending) ws.send(chunk)
        }
        ws.onmessage = (event) => {
            const data = JSON.parse(event.data as string)
            if (data.type === 'UtteranceEnd') {
                const text = bufferRef.current.trim()
                bufferRef.current = ''
                if (text) handlersRef.current.onUtterance(text)
                return
            }
            const transcript: string | undefined = data.channel?.alternatives?.[0]?.transcript
            if (!transcript) return
            if (data.is_final) {
                bufferRef.current = bufferRef.current ? `${bufferRef.current} ${transcript}` : transcript
                handlersRef.current.onInterim(bufferRef.current)
            } else {
                handlersRef.current.onInterim(bufferRef.current ? `${bufferRef.current} ${transcript}` : transcript)
            }
        }
        ws.onclose = () => {
            wsRef.current = null
            // A huddle is long-lived: reconnect rather than go deaf mid-call.
            if (activeRef.current) setTimeout(() => { if (activeRef.current && !wsRef.current) connectRef.current() }, 1000)
        }
    }, [])
    useEffect(() => { connectRef.current = connect }, [connect])

    const stop = useCallback(() => {
        activeRef.current = false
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
        bufferRef.current = ''
        pendingAudioRef.current = []
        releaseVoice(HUDDLE_VOICE_HOLDER)
        setListening(false)
    }, [])

    const start = useCallback(async (): Promise<'ok' | 'mic-denied' | 'unavailable'> => {
        if (activeRef.current) return 'ok'
        const mic = await window.ipc.invoke('voice:ensureMicAccess', null).catch(() => ({ granted: true }))
        if (!mic.granted) return 'mic-denied'
        authRef.current = await resolveAuth().catch(() => null)
        if (!authRef.current) return 'unavailable'
        const stream = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch(() => null)
        if (!stream) return 'mic-denied'

        acquireVoice(HUDDLE_VOICE_HOLDER, () => {
            stop()
            handlersRef.current.onStolen()
        })
        activeRef.current = true
        streamRef.current = stream
        connect()

        const ctx = new AudioContext({ sampleRate: 16000 })
        ctxRef.current = ctx
        const source = ctx.createMediaStreamSource(stream)
        const processor = ctx.createScriptProcessor(1024, 1, 1)
        processorRef.current = processor
        processor.onaudioprocess = (e) => {
            if (mutedRef.current) return
            const float32 = e.inputBuffer.getChannelData(0)
            const int16 = new Int16Array(float32.length)
            for (let i = 0; i < float32.length; i++) {
                const s = Math.max(-1, Math.min(1, float32[i]))
                int16[i] = s < 0 ? s * 0x8000 : s * 0x7fff
            }
            const ws = wsRef.current
            if (ws?.readyState === WebSocket.OPEN) ws.send(int16.buffer)
            else {
                pendingAudioRef.current.push(int16.buffer)
                if (pendingAudioRef.current.length > 500) pendingAudioRef.current.shift()
            }
        }
        source.connect(processor)
        processor.connect(ctx.destination)
        setListening(true)
        return 'ok'
    }, [connect, resolveAuth, stop])

    const setMuted = useCallback((muted: boolean) => {
        mutedRef.current = muted
        // Muting drops what was half-heard, so it never ends up a turn.
        if (muted) bufferRef.current = ''
    }, [])

    useEffect(() => stop, [stop])

    return { start, stop, setMuted, listening }
}
