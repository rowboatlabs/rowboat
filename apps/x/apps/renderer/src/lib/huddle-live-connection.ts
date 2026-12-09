import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js'

// One GPT-Live call's connection (2026-12-07, fix/huddle-connect-latency): the WebRTC peer, its event
// channel, and the call started through main (huddle:liveSession), apart from the hook that runs a
// call, so a call can be made before anyone is in it. The huddle window starts one when it opens
// (prestartLive below), without the mic, and the call takes it on Start: connecting took ~3.5 s of
// sequential round trips (measured 2026-12-05, PR #1505), and none of it can overlap the click.

/** A GPT-Live server event, as the data channel delivers it. */
export type LiveServerEvent = { type: string } & Record<string, unknown>

// How long the offer waits for its network candidates before it goes with those it has (2026-12-05,
// fix/huddle-connect-latency). Gathering takes ~120 ms on a Mac with 20 interfaces; one adapter that
// never finishes (a VPN's) used to hold "Connecting…" for 10 s and then fail the call. OpenAI's side
// has public candidates, so the call connects without all of ours.
const ICE_MS = 1_000

export type LiveConnection = {
    pc: RTCPeerConnection
    dc: RTCDataChannel
    sessionId: string
    /** Where the mic goes: a call made ahead has none until it is taken. */
    sender: RTCRtpSender
    /** The connection broke, or its channel closed, before anyone listened. */
    readonly dead: boolean
    /**
     * Hands the call over: events from now on, after those that came while nobody listened, and the
     * agent's audio. A call made ahead was muted at GPT-Live; it is unmuted first, before anything
     * replayed can make it speak.
     */
    listen: (handlers: { onEvent: (event: LiveServerEvent) => void; onClose: () => void; onTrack: (stream: MediaStream) => void }) => void
    /** Hangs up: asks GPT-Live to end it, ends it at the gateway, and closes the peer. */
    close: () => void
}

export type ConnectInput = {
    instructions: string
    agent: { id: string; name: string }
    voice?: string
    history?: LiveHistoryItem[]
    /** The mic; absent, the call is made without it and muted at GPT-Live until it is taken. */
    track?: MediaStreamTrack
    /** False once nobody wants this call any more: it is then hung up, and null comes back. */
    wanted: () => boolean
    /** Called as each step finishes, for the connect log. */
    mark?: (step: string) => void
}

/** Starts a GPT-Live call: offer, call started through main, answer set. Null when it stopped being wanted. */
export async function connectLive(input: ConnectInput): Promise<LiveConnection | null> {
    const pc = new RTCPeerConnection()
    let sessionId = ''
    let closed = false
    const close = () => {
        if (closed) return
        closed = true
        if (dc.readyState === 'open') {
            try { dc.send(JSON.stringify({ type: 'session.close' })) } catch { /* closing anyway */ }
        }
        dc.onmessage = null
        dc.onclose = null
        dc.close()
        pc.ontrack = null
        pc.onconnectionstatechange = null
        pc.close()
        // Through Rowboat's gateway a call is hung up by closing its socket (2026-12-02).
        if (sessionId) void window.ipc.invoke('huddle:liveEnd', { sessionId }).catch(() => {})
    }
    const ahead = !input.track
    // The mic's sender, made with the call so a mic added later needs no new offer (replaceTrack).
    const transceiver = pc.addTransceiver(input.track ?? 'audio', { direction: 'sendrecv' })
    // The event channel is made before the offer, as GPT-Live expects.
    const dc = pc.createDataChannel('oai-events')

    let handlers: Parameters<LiveConnection['listen']>[0] | null = null
    const waiting: LiveServerEvent[] = []
    let remote: MediaStream | null = null
    let dead = false
    let mutedAhead = false
    pc.ontrack = (e) => {
        remote = e.streams[0] ?? new MediaStream([e.track])
        handlers?.onTrack(remote)
    }
    pc.onconnectionstatechange = () => {
        if (pc.connectionState !== 'failed') return
        dead = true
        if (handlers) handlers.onClose()
        else if (ahead) close()
    }
    dc.onmessage = ({ data }) => {
        let event: LiveServerEvent
        try {
            event = JSON.parse(String(data)) as LiveServerEvent
        } catch {
            return
        }
        if (handlers) return handlers.onEvent(event)
        // GPT-Live ended a call made ahead before anyone took it (it expires a call with no mic after
        // ~30 s, sparta's real calls, 2026-12-07): hang up at the gateway now, or it bills by its own
        // clock, at the active rate, until the window lets go.
        if (event.type === 'session.closed' && ahead) {
            dead = true
            return close()
        }
        // Made ahead and up with nobody on it: GPT-Live bills a muted call at its standby rate.
        if (event.type === 'session.started' && ahead) {
            dc.send(JSON.stringify({ type: 'session.input_audio.mute' }))
            mutedAhead = true
        }
        waiting.push(event)
    }
    dc.onclose = () => {
        dead = true
        if (handlers) handlers.onClose()
        else if (ahead) close()
    }

    try {
        const offer = await pc.createOffer()
        await pc.setLocalDescription(offer)
        await iceGathered(pc)
        if (!input.wanted()) {
            close()
            return null
        }
        const sdp = pc.localDescription?.sdp
        if (!sdp) throw new Error('No connection offer was made')
        input.mark?.('offer')
        const answer = await window.ipc.invoke('huddle:liveSession', {
            sdp, instructions: input.instructions, agent: input.agent,
            ...(input.voice ? { voice: input.voice } : {}),
            ...(input.history && input.history.length > 0 ? { history: input.history } : {}),
        })
        sessionId = answer.sessionId
        // Started on OpenAI's side but no longer wanted: it is hung up there too.
        if (!input.wanted()) {
            close()
            return null
        }
        input.mark?.('answer')
        console.info(`[huddle] GPT-Live call ${answer.sessionId} on ${answer.model}, voice ${answer.voice}, via ${answer.via ?? 'local'}${ahead ? ', made ahead' : ''}`)
        await pc.setRemoteDescription({ type: 'answer', sdp: answer.sdp })
    } catch (err) {
        close()
        throw err
    }

    return {
        pc,
        dc,
        sessionId,
        sender: transceiver.sender,
        get dead() { return dead || closed },
        listen: (next) => {
            handlers = next
            if (mutedAhead && dc.readyState === 'open') dc.send(JSON.stringify({ type: 'session.input_audio.unmute' }))
            if (remote) next.onTrack(remote)
            for (const event of waiting.splice(0)) next.onEvent(event)
            if (dead) next.onClose()
        },
        close,
    }
}

// A call made when the huddle window opens, for Start to take (2026-12-07, Gagan: "makes sense, yeah
// build"). It has no mic until it is taken, so nothing is heard and the mic light stays off, and it is
// muted at GPT-Live (standby, $0.02/min). GPT-Live expires a call with no mic after ~30 s (sparta's real
// calls, 2026-12-07), so one not taken within PRESTART_MS is hung up before that, and one GPT-Live ends
// first is hung up at the gateway at once (connectLive). A window left open costs OpenAI's 15 s minimum
// plus a few seconds: about 1–2¢. Start after that connects the usual way.
export const PRESTART_MS = 25_000

/** Which call a start would ask for: one made ahead for anything else is not it. */
export const liveKey = (agentId: string, voice: string | undefined, instructions: string) => JSON.stringify([agentId, voice ?? '', instructions])

type Slot = { key: string; call: Promise<LiveConnection | null>; drop: () => void }
let slot: Slot | null = null

/** Makes the call ahead, unless one for the same key is already made or on its way; any other is hung up. */
export function prestartLive(key: string, input: Omit<ConnectInput, 'track' | 'wanted' | 'mark'>): void {
    if (slot?.key === key) return
    dropPrestarted()
    let wanted = true
    let made: LiveConnection | null = null
    // Opens the gateway's socket while the offer is made (PR #1505); a no-op on the web.
    void window.ipc.invoke('huddle:livePrepare', null).catch(() => {})
    const call = connectLive({ ...input, wanted: () => wanted })
        .then((c) => {
            // Dropped after its last check of `wanted`: hung up now.
            if (!wanted) {
                c?.close()
                return null
            }
            return (made = c)
        })
        .catch((err: unknown) => {
            console.info(`[huddle] the call made ahead failed: ${err instanceof Error ? err.message : String(err)}`)
            return null
        })
    const timer = setTimeout(() => { if (slot === entry) dropPrestarted() }, PRESTART_MS)
    const entry: Slot = {
        key,
        call,
        drop: () => {
            clearTimeout(timer)
            wanted = false
            made?.close()
        },
    }
    slot = entry
}

/**
 * The call made ahead for this key, taken: it is the caller's from now on. Null when there is none,
 * it was for something else, or it broke; then a call is made the usual way.
 */
export function takePrestarted(key: string): Promise<LiveConnection | null> | null {
    if (!slot) return null
    if (slot.key !== key) {
        dropPrestarted()
        return null
    }
    const taken = slot
    slot = null
    return taken.call.then((c) => {
        if (c?.dead) {
            c.close()
            return null
        }
        return c
    })
}

/** Hangs up the call made ahead, if there is one. */
export function dropPrestarted(): void {
    const s = slot
    slot = null
    s?.drop()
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
