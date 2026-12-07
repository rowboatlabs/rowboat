import { useCallback, useEffect, useRef, useState } from 'react'
import { HUDDLE_VOICE_HOLDER } from '@/hooks/use-huddle-listener'
import { acquireVoice, releaseVoice } from '@/lib/voice-ownership'
import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js'
import { connectLive, liveKey, takePrestarted, type LiveConnection, type LiveServerEvent } from '@/lib/huddle-live-connection'

// A huddle's voice on GPT-Live (2026-12-02, exp/huddles-gpt-live,
// docs/huddles.md): one WebRTC connection to OpenAI, set up as in OpenAI's
// GPT-Live browser quickstart. The mic and the agent's voice are its audio
// tracks; transcripts, handovers and our replies are JSON on its data channel.
// The offer goes to main (huddle:liveSession), which holds the key and starts
// the call; the window never sees the key. GPT-Live does the turn-taking,
// echo and interruptions the classic call does itself.

export type { LiveServerEvent }
/**
 * Where a start has got to, for the words under the orb (2026-12-07, Gagan: "different states … so that
 * the user doesn't feel waiting"). Each changes when that step really finishes, never on a timer.
 * mic: asking for it; calling: the gateway and OpenAI make the call; joining: the audio handshake;
 * starting: connected, waiting for GPT-Live to say the call has started.
 */
export type LiveStep = 'mic' | 'calling' | 'joining' | 'starting'
export type LiveStart = { result: 'ok' } | { result: 'mic-denied' | 'stopped' } | { result: 'failed'; error: string }

// Hanging up waits this long for GPT-Live to confirm the call ended, with its final usage.
const CLOSE_MS = 4_000

const rmsOf = (analyser: AnalyserNode | null, buffer: { current: Float32Array<ArrayBuffer> | null }): number => {
    if (!analyser) return 0
    if (!buffer.current || buffer.current.length !== analyser.fftSize) buffer.current = new Float32Array(analyser.fftSize)
    analyser.getFloatTimeDomainData(buffer.current)
    let sum = 0
    for (const x of buffer.current) sum += x * x
    return Math.sqrt(sum / buffer.current.length)
}

// `voice`: the one picked before the call; every connection of the call asks for it, so it never changes mid-call.
export function useHuddleLive(agent: { id: string; name: string; voice?: string }, handlers: {
    /** Every event GPT-Live sends. */
    onEvent: (event: LiveServerEvent) => void
    /** The call was lost. `retry`: the connection failed, so starting again may work; not when something else took the mic. */
    onLost: (why: string, retry: boolean) => void
    /** Rowboat's gateway is ending this call, or has (2026-12-02): `final` when it is over. */
    onGatewayEnd?: (reason: 'credits' | 'time_limit' | 'restart' | 'connection_lost', final: boolean) => void
}) {
    const handlersRef = useRef(handlers)
    const agentRef = useRef(agent)
    useEffect(() => {
        handlersRef.current = handlers
        agentRef.current = agent
    })
    const runRef = useRef(0)
    const pcRef = useRef<RTCPeerConnection | null>(null)
    const dcRef = useRef<RTCDataChannel | null>(null)
    const micRef = useRef<MediaStream | null>(null)
    const audioRef = useRef<HTMLAudioElement | null>(null)
    const ctxRef = useRef<AudioContext | null>(null)
    const micAnalyserRef = useRef<AnalyserNode | null>(null)
    const voiceAnalyserRef = useRef<AnalyserNode | null>(null)
    const micBufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
    const voiceBufRef = useRef<Float32Array<ArrayBuffer> | null>(null)
    const mutedRef = useRef(false)
    const stoppingRef = useRef(false)
    const startedRef = useRef(false)
    const onClosedRef = useRef<(() => void) | null>(null)
    // When each step of the latest start finished, for one console line once the call is up (2026-12-05).
    const stepsRef = useRef<{ at: number; marks: Array<[string, number]> } | null>(null)
    const [connected, setConnected] = useState(false)
    const [step, setStep] = useState<LiveStep>('mic')
    // This call's id, to tell the gateway's word on it from a dropped call's.
    const sessionIdRef = useRef<string | null>(null)
    useEffect(() => window.ipc.on('huddle:liveClosed', ({ sessionId, reason, final }) => {
        if (sessionId === sessionIdRef.current) handlersRef.current.onGatewayEnd?.(reason, final)
    }), [])

    // Through Rowboat's gateway, a call is hung up by closing its socket: the gateway then ends it at
    // OpenAI and bills it. It holds no connection to the call meanwhile, so a call whose window lets go
    // without saying so would run on at OpenAI (2026-12-02). Every way a call ends comes through here.
    const endAtGateway = useCallback((sessionId: string | null) => {
        if (sessionId) void window.ipc.invoke('huddle:liveEnd', { sessionId }).catch(() => {})
    }, [])

    const cleanup = useCallback(() => {
        endAtGateway(sessionIdRef.current)
        const dc = dcRef.current
        dcRef.current = null
        if (dc) {
            dc.onmessage = null
            dc.onclose = null
            dc.close()
        }
        const pc = pcRef.current
        pcRef.current = null
        if (pc) {
            pc.onconnectionstatechange = null
            pc.ontrack = null
            pc.close()
        }
        micRef.current?.getTracks().forEach((t) => t.stop())
        micRef.current = null
        if (audioRef.current) {
            audioRef.current.pause()
            audioRef.current.srcObject = null
            audioRef.current = null
        }
        void ctxRef.current?.close()
        ctxRef.current = null
        micAnalyserRef.current = null
        voiceAnalyserRef.current = null
        startedRef.current = false
        releaseVoice(HUDDLE_VOICE_HOLDER)
        setConnected(false)
    }, [endAtGateway])

    const lost = useCallback((why: string, retry = true) => {
        if (stoppingRef.current) return
        stoppingRef.current = true
        cleanup()
        handlersRef.current.onLost(why, retry)
    }, [cleanup])

    /** Sends a client event; false when the call isn't up. */
    const send = useCallback((event: { type: string } & Record<string, unknown>): boolean => {
        const dc = dcRef.current
        if (!dc || dc.readyState !== 'open' || !startedRef.current) return false
        dc.send(JSON.stringify(event))
        return true
    }, [])

    // 'stopped': hung up, or started again, while it waited. Every wait is checked,
    // as the classic listener does (React mounts twice in dev).
    // `history`: the conversation so far, for a dropped call started again.
    const start = useCallback(async (instructions: string, history?: LiveHistoryItem[]): Promise<LiveStart> => {
        const run = ++runRef.current
        stoppingRef.current = false
        const steps = { at: performance.now(), marks: [] as Array<[string, number]> }
        stepsRef.current = steps
        setStep('mic')
        const mark = (name: string) => {
            steps.marks.push([name, performance.now()])
            // The offer is the window's last step before the call goes out; the answer, the call's.
            if (run !== runRef.current) return
            if (name === 'mic') setStep('calling')
            else if (name === 'answer') setStep('joining')
        }
        const { voice, ...who } = agentRef.current
        // The call the window made when it opened, if it is this one (2026-12-07); a reconnect makes its own.
        const ahead = history ? null : takePrestarted(liveKey(who.id, voice, instructions))
        // Otherwise the gateway's socket opens now, while the mic and the offer are got ready (PR #1505).
        if (!ahead) void window.ipc.invoke('huddle:livePrepare', null).catch(() => {})
        const letAheadGo = () => { void ahead?.then((c) => c?.close()) }
        const access = await window.ipc.invoke('voice:ensureMicAccess', null).catch(() => ({ granted: true }))
        if (run !== runRef.current || !access.granted) {
            letAheadGo()
            return run !== runRef.current ? { result: 'stopped' } : { result: 'mic-denied' }
        }
        const mic = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch(() => null)
        if (run !== runRef.current || !mic) {
            mic?.getTracks().forEach((t) => t.stop())
            letAheadGo()
            return run !== runRef.current ? { result: 'stopped' } : { result: 'mic-denied' }
        }
        mark('mic')
        acquireVoice(HUDDLE_VOICE_HOLDER, () => lost('something else took the microphone', false))
        micRef.current = mic
        let conn: LiveConnection | null = null
        let ctx: AudioContext | null = null
        // A newer start took over: close what this one made, and only clear what is still its own.
        const abandon = (): LiveStart => {
            conn?.close()
            void ctx?.close()
            mic.getTracks().forEach((t) => t.stop())
            if (conn && pcRef.current === conn.pc) pcRef.current = null
            if (micRef.current === mic) micRef.current = null
            return { result: 'stopped' }
        }

        try {
            ctx = new AudioContext()
            ctxRef.current = ctx
            const micAnalyser = ctx.createAnalyser()
            micAnalyser.fftSize = 1024
            ctx.createMediaStreamSource(mic).connect(micAnalyser)
            micAnalyserRef.current = micAnalyser
            const audio = new Audio()
            audio.autoplay = true
            audioRef.current = audio

            const track = mic.getAudioTracks()[0]
            conn = ahead ? await ahead : null
            if (ahead) mark(conn ? 'made ahead' : 'made ahead, failed')
            if (conn && run === runRef.current) setStep('joining')
            if (conn && track) await conn.sender.replaceTrack(track)
            if (!conn) conn = await connectLive({ instructions, agent: who, ...(voice ? { voice } : {}), ...(history ? { history } : {}), ...(track ? { track } : {}), wanted: () => run === runRef.current, mark })
            if (!conn || run !== runRef.current) return abandon()
            const c = conn
            // Connected: what is left is GPT-Live saying the call has started.
            const joined = () => {
                if (run !== runRef.current || c.pc.connectionState !== 'connected') return
                c.pc.removeEventListener('connectionstatechange', joined)
                setStep('starting')
            }
            c.pc.addEventListener('connectionstatechange', joined)
            joined()
            pcRef.current = c.pc
            dcRef.current = c.dc
            sessionIdRef.current = c.sessionId
            c.listen({
                onTrack: (stream) => {
                    // Chromium only lets a remote stream through Web Audio while an element plays it too.
                    audio.srcObject = stream
                    void audio.play().catch(() => {})
                    if (!ctx || ctx.state === 'closed') return
                    const voiceAnalyser = ctx.createAnalyser()
                    voiceAnalyser.fftSize = 1024
                    ctx.createMediaStreamSource(stream).connect(voiceAnalyser)
                    voiceAnalyserRef.current = voiceAnalyser
                },
                onClose: () => { if (dcRef.current === c.dc) lost(c.pc.connectionState === 'failed' ? 'the voice connection was lost' : 'the call was disconnected') },
                onEvent: (event) => {
                    if (event.type === 'session.started') {
                        startedRef.current = true
                        setConnected(true)
                        const steps = stepsRef.current
                        stepsRef.current = null
                        if (steps) {
                            steps.marks.push(['started', performance.now()])
                            let last = steps.at
                            const parts = steps.marks.map(([name, t]) => { const ms = Math.round(t - last); last = t; return `${name} ${ms}ms` })
                            console.info(`[huddle] connected in ${Math.round(last - steps.at)}ms: ${parts.join(', ')}`)
                        }
                    } else if (event.type === 'session.closed') {
                        onClosedRef.current?.()
                    }
                    handlersRef.current.onEvent(event)
                },
            })
            return { result: 'ok' }
        } catch (err) {
            if (run !== runRef.current) return abandon()
            conn?.close()
            stoppingRef.current = true
            cleanup()
            return { result: 'failed', error: err instanceof Error ? err.message : String(err) }
        }
    }, [cleanup, lost])

    /** Hangs up: asks GPT-Live to end the call and waits a moment for it to confirm, then lets go of everything. */
    const stop = useCallback(async () => {
        runRef.current++
        if (stoppingRef.current) return
        stoppingRef.current = true
        endAtGateway(sessionIdRef.current)
        if (send({ type: 'session.close' })) {
            await new Promise<void>((resolve) => {
                const timer = setTimeout(resolve, CLOSE_MS)
                onClosedRef.current = () => {
                    clearTimeout(timer)
                    resolve()
                }
            })
            onClosedRef.current = null
        }
        cleanup()
    }, [send, cleanup, endAtGateway])

    // Unmounted without hanging up (the window closed): end the call there and then.
    useEffect(() => () => {
        runRef.current++
        if (stoppingRef.current) return
        stoppingRef.current = true
        if (dcRef.current?.readyState === 'open') dcRef.current.send(JSON.stringify({ type: 'session.close' }))
        cleanup()
    }, [cleanup])

    /** Lets go of this call without hanging up the huddle: asks GPT-Live to end it, and closes it here at once. */
    const drop = useCallback(() => {
        runRef.current++
        stoppingRef.current = true
        if (dcRef.current?.readyState === 'open') dcRef.current.send(JSON.stringify({ type: 'session.close' }))
        cleanup()
        sessionIdRef.current = null
    }, [cleanup])

    const setMuted = useCallback((muted: boolean) => {
        mutedRef.current = muted
        // The track carries silence while muted, and GPT-Live is told so it doesn't wait on it.
        micRef.current?.getAudioTracks().forEach((t) => { t.enabled = !muted })
        send({ type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' })
    }, [send])

    /** How loud the mic is now, 0 to 1, as the classic listener measures it; none while muted. */
    const getMicLevel = useCallback(() => (mutedRef.current ? 0 : Math.min(1, rmsOf(micAnalyserRef.current, micBufRef) * 6)), [])
    /** How loud the agent's voice is now, 0 to 1, as the classic voice measures it. */
    const getVoiceLevel = useCallback(() => Math.min(1, rmsOf(voiceAnalyserRef.current, voiceBufRef) * 4), [])

    return { start, stop, drop, send, setMuted, connected, step, getMicLevel, getVoiceLevel }
}
