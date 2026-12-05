import { useCallback, useEffect, useRef, useState } from 'react'
import { HUDDLE_VOICE_HOLDER } from '@/hooks/use-huddle-listener'
import { acquireVoice, releaseVoice } from '@/lib/voice-ownership'
import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js'

// A huddle's voice on GPT-Live (2026-12-02, exp/huddles-gpt-live,
// docs/huddles.md): one WebRTC connection to OpenAI, set up as in OpenAI's
// GPT-Live browser quickstart. The mic and the agent's voice are its audio
// tracks; transcripts, handovers and our replies are JSON on its data channel.
// The offer goes to main (huddle:liveSession), which holds the key and starts
// the call; the window never sees the key. GPT-Live does the turn-taking,
// echo and interruptions the classic call does itself.

/** A GPT-Live server event, as the data channel delivers it. */
export type LiveServerEvent = { type: string } & Record<string, unknown>
export type LiveStart = { result: 'ok' } | { result: 'mic-denied' | 'stopped' } | { result: 'failed'; error: string }

// How long the offer waits for its network candidates before it goes with those it has (2026-12-05,
// fix/huddle-connect-latency). Gathering takes ~120 ms on a Mac with 20 interfaces; one adapter that
// never finishes (a VPN's) used to hold "Connecting…" for 10 s and then fail the call. OpenAI's side
// has public candidates, so the call connects without all of ours.
const ICE_MS = 1_000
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
        const mark = (name: string) => steps.marks.push([name, performance.now()])
        const access = await window.ipc.invoke('voice:ensureMicAccess', null).catch(() => ({ granted: true }))
        if (run !== runRef.current) return { result: 'stopped' }
        if (!access.granted) return { result: 'mic-denied' }
        const mic = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch(() => null)
        if (run !== runRef.current) {
            mic?.getTracks().forEach((t) => t.stop())
            return { result: 'stopped' }
        }
        if (!mic) return { result: 'mic-denied' }
        mark('mic')
        acquireVoice(HUDDLE_VOICE_HOLDER, () => lost('something else took the microphone', false))
        micRef.current = mic
        let pc: RTCPeerConnection | null = null
        let ctx: AudioContext | null = null
        // A newer start took over: close what this one made, and only clear what is still its own.
        const abandon = (): LiveStart => {
            pc?.close()
            void ctx?.close()
            mic.getTracks().forEach((t) => t.stop())
            if (pcRef.current === pc) pcRef.current = null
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

            pc = new RTCPeerConnection()
            pcRef.current = pc
            const audio = new Audio()
            audio.autoplay = true
            audioRef.current = audio
            pc.ontrack = (e) => {
                const stream = e.streams[0] ?? new MediaStream([e.track])
                // Chromium only lets a remote stream through Web Audio while an element plays it too.
                audio.srcObject = stream
                void audio.play().catch(() => {})
                if (!ctx || ctx.state === 'closed') return
                const voiceAnalyser = ctx.createAnalyser()
                voiceAnalyser.fftSize = 1024
                ctx.createMediaStreamSource(stream).connect(voiceAnalyser)
                voiceAnalyserRef.current = voiceAnalyser
            }
            const peer = pc
            peer.onconnectionstatechange = () => {
                if (peer.connectionState === 'failed' && pcRef.current === peer) lost('the voice connection was lost')
            }
            for (const track of mic.getAudioTracks()) pc.addTrack(track, mic)

            // The event channel is made before the offer, as GPT-Live expects.
            const dc = pc.createDataChannel('oai-events')
            dcRef.current = dc
            dc.onmessage = ({ data }) => {
                let event: LiveServerEvent
                try {
                    event = JSON.parse(String(data)) as LiveServerEvent
                } catch {
                    return
                }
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
            }
            dc.onclose = () => { if (dcRef.current === dc) lost('the call was disconnected') }

            const offer = await pc.createOffer()
            await pc.setLocalDescription(offer)
            await iceGathered(pc)
            if (run !== runRef.current) return abandon()
            const sdp = pc.localDescription?.sdp
            if (!sdp) throw new Error('No connection offer was made')
            mark('offer')
            const { voice, ...who } = agentRef.current
            const answer = await window.ipc.invoke('huddle:liveSession', { sdp, instructions, agent: who, ...(voice ? { voice } : {}), ...(history && history.length > 0 ? { history } : {}) })
            // Started on OpenAI's side but no longer wanted: it is hung up there too.
            if (run !== runRef.current) {
                endAtGateway(answer.sessionId)
                return abandon()
            }
            sessionIdRef.current = answer.sessionId
            mark('answer')
            console.info(`[huddle] GPT-Live call ${answer.sessionId} on ${answer.model}, voice ${answer.voice}, via ${answer.via ?? 'local'}`)
            await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
            return { result: 'ok' }
        } catch (err) {
            if (run !== runRef.current) return abandon()
            stoppingRef.current = true
            cleanup()
            return { result: 'failed', error: err instanceof Error ? err.message : String(err) }
        }
    }, [cleanup, lost, endAtGateway])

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

    return { start, stop, drop, send, setMuted, connected, getMicLevel, getVoiceLevel }
}

/** Waits for the offer's network candidates, up to ICE_MS; the offer then carries those found so far. */
function iceGathered(pc: RTCPeerConnection): Promise<void> {
    if (pc.iceGatheringState === 'complete') return Promise.resolve()
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            pc.removeEventListener('icegatheringstatechange', onState)
            resolve()
        }, ICE_MS)
        function onState() {
            if (pc.iceGatheringState !== 'complete') return
            clearTimeout(timer)
            pc.removeEventListener('icegatheringstatechange', onState)
            resolve()
        }
        pc.addEventListener('icegatheringstatechange', onState)
    })
}
