import type { LiveHistoryItem } from '@x/spaces-client/dist/huddle-live.js'
import { connectLive, type LiveConnection, type LiveServerEvent } from '@/lib/huddle-live-connection'
import { HUDDLE_VOICE_HOLDER } from '@/hooks/use-huddle-listener'
import { acquireVoice, releaseVoice } from '@/lib/voice-ownership'

// The calls of a group huddle on GPT-Live (2026-12-23, feat/group-huddles-gpt-live): one per agent, all
// up at once, sharing the one microphone. Only the one with the floor hears it and is heard. Muting a
// call only stops it hearing: it can go on talking, so its sound is shut off here too, and what comes
// from a call without the floor is played to nobody. Who has the floor is spaces-client's RoomFloor;
// this moves the microphone and the speakers.

export type RoomMember = { id: string; name: string; voice: string; instructions: string }
export type RoomStart = { result: 'ok' | 'mic-denied' | 'stopped' } | { result: 'failed'; error: string }
type ClientEvent = { type: string } & Record<string, unknown>

// A call hung up a moment ago (the start screen's, or a dropped one) still counts at the gateway until
// it is billed, up to 10 s, and a person has only so many: a refused start is tried again for about that long.
const TRIES = 4
const RETRY_MS = 2_500
// Given the floor, an agent is let through once what it was still saying without it has died down.
const HUSH_MS = 150
const HUSH_MAX_MS = 1_200
// While it is being decided whose turn it is, the one with the floor may have begun to answer: kept
// unheard this long at most, since what it says meanwhile is lost, not delayed.
export const HOLD_MAX_MS = 400
export const ROOM_LOUD = 0.06

type RoomHandlers = {
    event: (id: string, event: LiveServerEvent) => void
    /** One agent's call dropped; the others go on. */
    down: (id: string, why: string) => void
    /** Something else took the microphone. */
    stolen: () => void
    /** Rowboat's gateway is ending one of the calls, or has. */
    gatewayEnd: (id: string, reason: 'credits' | 'time_limit' | 'restart' | 'connection_lost', final: boolean) => void
}

type Seat = {
    member: RoomMember
    conn: LiveConnection | null
    track: MediaStreamTrack | null
    audio: HTMLAudioElement
    analyser: AnalyserNode | null
    up: boolean
    /** When it was given the floor, until it is let through. */
    hushSince: number | null
    loudAt: number
}

export class LiveRoom {
    private readonly seats = new Map<string, Seat>()
    private mic: MediaStream | null = null
    private ctx: AudioContext | null = null
    private micAnalyser: AnalyserNode | null = null
    private readonly buffer = new Float32Array(1024)
    private closed = false
    private muted = false
    private hold: { voiceAt: number | null } | null = null
    private offEnd: (() => void) | null = null

    private readonly members: readonly RoomMember[]
    private floor: string
    private readonly on: RoomHandlers

    constructor(members: readonly RoomMember[], floor: string, on: RoomHandlers) {
        this.members = members
        this.floor = floor
        this.on = on
    }

    async start(): Promise<RoomStart> {
        const access = await window.ipc.invoke('voice:ensureMicAccess', null).catch(() => ({ granted: true }))
        if (this.closed) return { result: 'stopped' }
        if (!access.granted) return { result: 'mic-denied' }
        const mic = await navigator.mediaDevices
            .getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
            .catch(() => null)
        if (this.closed) {
            mic?.getTracks().forEach((t) => t.stop())
            return { result: 'stopped' }
        }
        if (!mic) return { result: 'mic-denied' }
        this.mic = mic
        acquireVoice(HUDDLE_VOICE_HOLDER, () => { if (!this.closed) this.on.stolen() })
        this.ctx = new AudioContext()
        this.micAnalyser = this.ctx.createAnalyser()
        this.micAnalyser.fftSize = 1024
        this.ctx.createMediaStreamSource(mic).connect(this.micAnalyser)
        this.offEnd = window.ipc.on('huddle:liveClosed', ({ sessionId, reason, final }) => {
            for (const [id, seat] of this.seats) if (seat.conn?.sessionId === sessionId) this.on.gatewayEnd(id, reason, final)
        })
        for (const member of this.members) {
            const audio = new Audio()
            audio.autoplay = true
            audio.muted = member.id !== this.floor
            this.seats.set(member.id, { member, conn: null, track: null, audio, analyser: null, up: false, hushSince: null, loudAt: 0 })
        }
        const results = await Promise.all(this.members.map((m) => this.connect(m.id).then(() => null, (err: unknown) => (err instanceof Error ? err.message : String(err)))))
        if (this.closed) return { result: 'stopped' }
        const error = results.find((r) => r !== null)
        if (error === undefined || error === null) return { result: 'ok' }
        this.close()
        return { result: 'failed', error }
    }

    /** Starts one agent's call; again, with the conversation so far, once it dropped. */
    async connect(id: string, history?: LiveHistoryItem[]): Promise<void> {
        const seat = this.seats.get(id)
        const mic = this.mic?.getAudioTracks()[0]
        if (!seat || !mic) return
        for (let attempt = 1; !this.closed; attempt++) {
            // A microphone track of its own, silent without the floor: a call with no track at all is
            // expired by GPT-Live after ~30 s (2026-12-07).
            const track = mic.clone()
            track.enabled = this.hears(id)
            try {
                const { voice, instructions, name } = seat.member
                const conn = await connectLive({ instructions, agent: { id, name }, voice, track, ...(history ? { history } : {}), wanted: () => !this.closed })
                if (!conn || this.closed) {
                    conn?.close()
                    track.stop()
                    return
                }
                seat.track = track
                seat.conn = conn
                // The floor may have moved while it connected.
                track.enabled = this.hears(id)
                conn.listen({
                    onTrack: (stream) => this.play(seat, stream),
                    onClose: () => this.dropped(seat, conn, 'the voice connection was lost'),
                    onEvent: (event) => {
                        if (event.type === 'session.started') {
                            seat.up = true
                            if (!this.hears(id)) this.send(id, { type: 'session.input_audio.mute' })
                        }
                        this.on.event(id, event)
                    },
                })
                return
            } catch (err) {
                track.stop()
                if (this.closed) return
                if (attempt >= TRIES) throw err
                console.info(`[huddle] ${seat.member.name}'s call didn't start (try ${attempt}): ${err instanceof Error ? err.message : String(err)}`)
                await new Promise((resolve) => setTimeout(resolve, RETRY_MS))
            }
        }
    }

    /** Sends one agent's call a client event; false when it isn't up. */
    send(id: string, event: ClientEvent): boolean {
        const seat = this.seats.get(id)
        if (!seat?.up || seat.conn?.dc.readyState !== 'open') return false
        seat.conn.dc.send(JSON.stringify(event))
        return true
    }

    isUp(id: string): boolean {
        return this.seats.get(id)?.up === true
    }

    /** Moves the microphone and the speakers to one agent. The one before is cut off there and then. */
    setFloor(id: string, now: number): void {
        if (id === this.floor) return
        this.floor = id
        this.hold = null
        for (const [other, seat] of this.seats) {
            if (seat.track) seat.track.enabled = this.hears(other)
            this.send(other, { type: this.hears(other) ? 'session.input_audio.unmute' : 'session.input_audio.mute' })
            if (other !== id) {
                seat.audio.muted = true
                seat.hushSince = null
            } else seat.hushSince = now
        }
    }

    /** Keeps the one with the floor unheard, until let go or for HOLD_MAX_MS of its voice. */
    setHold(on: boolean): void {
        if (on === (this.hold !== null)) return
        this.hold = on ? { voiceAt: null } : null
        this.openUp()
    }

    get held(): boolean {
        return this.hold !== null
    }

    /** The gateway's name for an agent's call. */
    sessionId(id: string): string | null {
        return this.seats.get(id)?.conn?.sessionId ?? null
    }

    private openUp(): void {
        const seat = this.seats.get(this.floor)
        if (seat) seat.audio.muted = this.hold !== null || seat.hushSince !== null
    }

    setMuted(muted: boolean): void {
        this.muted = muted
        const seat = this.seats.get(this.floor)
        if (seat?.track) seat.track.enabled = !muted
        this.send(this.floor, { type: muted ? 'session.input_audio.mute' : 'session.input_audio.unmute' })
    }

    /**
     * Called often. How loud the one with the floor is, once let through, and who is talking without it.
     */
    tick(now: number): { level: number; unheard: string[] } {
        const unheard: string[] = []
        let level = 0
        for (const [id, seat] of this.seats) {
            const own = Math.min(1, this.rms(seat.analyser) * 4)
            const loud = own >= ROOM_LOUD
            if (loud) seat.loudAt = now
            if (id === this.floor && seat.hushSince !== null && (now - seat.loudAt >= HUSH_MS || now - seat.hushSince >= HUSH_MAX_MS)) {
                seat.hushSince = null
                this.openUp()
            }
            if (id === this.floor && this.hold && loud) {
                this.hold.voiceAt ??= now
                if (now - this.hold.voiceAt >= HOLD_MAX_MS) this.setHold(false)
            }
            if (id === this.floor) {
                if (seat.hushSince === null && !this.hold) level = own
            } else if (loud) unheard.push(id)
        }
        return { level, unheard }
    }

    getVoiceLevel(): number {
        return Math.min(1, this.rms(this.seats.get(this.floor)?.analyser ?? null) * 4)
    }

    getMicLevel(): number {
        return this.muted ? 0 : Math.min(1, this.rms(this.micAnalyser) * 6)
    }

    /** Lets one agent's call go, to be started again. */
    drop(id: string): void {
        const seat = this.seats.get(id)
        if (!seat) return
        seat.up = false
        seat.conn?.close()
        seat.conn = null
        seat.track?.stop()
        seat.track = null
        seat.analyser = null
        seat.audio.srcObject = null
    }

    /** Hangs up every call. */
    close(): void {
        if (this.closed) return
        this.closed = true
        this.offEnd?.()
        for (const [id, seat] of this.seats) {
            seat.audio.pause()
            this.drop(id)
        }
        this.mic?.getTracks().forEach((t) => t.stop())
        void this.ctx?.close()
        if (this.mic) releaseVoice(HUDDLE_VOICE_HOLDER)
    }

    private hears(id: string): boolean {
        return id === this.floor && !this.muted
    }

    private dropped(seat: Seat, conn: LiveConnection, why: string): void {
        // A call let go of, or already started again, is not news.
        if (this.closed || seat.conn !== conn) return
        this.drop(seat.member.id)
        this.on.down(seat.member.id, why)
    }

    private play(seat: Seat, stream: MediaStream): void {
        // Chromium only lets a remote stream through Web Audio while an element plays it too, muted or not.
        seat.audio.srcObject = stream
        void seat.audio.play().catch(() => {})
        if (!this.ctx || this.ctx.state === 'closed') return
        seat.analyser = this.ctx.createAnalyser()
        seat.analyser.fftSize = 1024
        this.ctx.createMediaStreamSource(stream).connect(seat.analyser)
    }

    private rms(analyser: AnalyserNode | null): number {
        if (!analyser) return 0
        analyser.getFloatTimeDomainData(this.buffer)
        let sum = 0
        for (const x of this.buffer) sum += x * x
        return Math.sqrt(sum / this.buffer.length)
    }
}
