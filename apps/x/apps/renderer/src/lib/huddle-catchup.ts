// Keeping the captions live (2026-11-30, the user: words took five seconds to
// appear). Deepgram reads a live stream at 1.25x real time at most, so audio
// saved up while a socket connects and sent in one go leaves every later word
// that far behind, for most of a minute. So nothing is saved before the first
// connection, silence is never saved, and when the stream is behind anyway
// (a reconnect, a slow network) its silences are skipped until it isn't.

const FLOOR_RMS = 0.006
// Quiet this long before it counts, so the ends of words are never cut.
const QUIET_MS = 300

/** Tells silence from speech by loudness, against the room's own noise. */
export class SilenceGate {
    private noise = FLOOR_RMS
    private quietMs = 0

    /** True when this chunk is silence, and has been long enough to be sure. */
    push(samples: Float32Array, ms: number): boolean {
        let sum = 0
        for (const s of samples) sum += s * s
        const rms = Math.sqrt(sum / Math.max(1, samples.length))
        // Falls to a quieter room at once, rises to a louder one slowly.
        this.noise = rms < this.noise ? rms : Math.min(0.02, this.noise * 1.005 + 1e-6)
        if (rms < Math.max(FLOOR_RMS, this.noise * 2.5)) this.quietMs += ms
        else this.quietMs = 0
        return this.quietMs >= QUIET_MS
    }
}

const NORMAL_S = 0.6
const FRESH_MS = 2000

/** How far behind the audio the speech-to-text is, and whether to skip silence to catch up. */
export class CatchUp {
    private sent = 0
    private read = 0
    private readAt = -Infinity
    // The usual distance on this connection: the network, and Flux's quarter second.
    private usual = NORMAL_S
    private catching = false

    reset() {
        this.sent = 0
        this.read = 0
        this.readAt = -Infinity
        this.catching = false
    }
    noteSent(seconds: number) { this.sent += seconds }
    /** Seconds of audio the engine says it has read. */
    noteRead(end: number, now: number) {
        this.read = Math.max(this.read, end)
        this.readAt = now
        this.usual = Math.min(this.usual, Math.max(0.2, this.behind()))
    }
    behind(): number { return Math.max(0, this.sent - this.read) }
    /** True to leave this silent chunk out. Only while the engine is answering: its silence says nothing about ours. */
    skip(silent: boolean, now: number): boolean {
        const behind = this.behind()
        if (now - this.readAt > FRESH_MS) this.catching = false
        else if (behind > this.usual + 0.8) this.catching = true
        else if (behind < this.usual + 0.3) this.catching = false
        return this.catching && silent
    }
}
