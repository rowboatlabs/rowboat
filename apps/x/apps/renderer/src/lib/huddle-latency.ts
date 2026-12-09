// How long the person waits for the agent (2026-12-02, exp/huddles-gpt-live):
// from the moment they go quiet to the agent's first sound, measured off the
// two sound levels, so the classic voice and GPT-Live are measured the same
// way. The classic call's own timings start when speech-to-text says the turn
// ended, which is after this; GPT-Live has no such moment at all.

// Levels are 0 to 1, as the call's orb reads them: the mic at RMS×6, a voice at RMS×4.
const MIC_LOUD = 0.12
const VOICE_LOUD = 0.06
// A voice quiet this long has stopped; shorter is a gap between words.
const VOICE_GAP_MS = 500
// Longer than this is not waiting for a reply: they had stopped talking to it.
const MAX_WAIT_MS = 15_000

export type LatencyReport = { replies: number; medianMs: number | null; p90Ms: number | null }

/** Fed both levels every few dozen milliseconds; reports how long each reply took to start. */
export class LatencyMeter {
    private micLoudAt = 0
    private voiceOn = false
    private voiceLoudAt = 0
    private voiceOffAt = 0
    private readonly waits: number[] = []

    tick(now: number, mic: number, voice: number): void {
        if (mic >= MIC_LOUD) this.micLoudAt = now
        if (voice >= VOICE_LOUD) {
            if (!this.voiceOn) this.started(now)
            this.voiceOn = true
            this.voiceLoudAt = now
        } else if (this.voiceOn && now - this.voiceLoudAt >= VOICE_GAP_MS) {
            this.voiceOn = false
            this.voiceOffAt = this.voiceLoudAt
        }
    }

    private started(now: number): void {
        // Only a reply: they spoke since it last did, and have stopped (not a "mm-hm" over them).
        if (this.micLoudAt <= this.voiceOffAt || now - this.micLoudAt < 50) return
        const wait = now - this.micLoudAt
        if (wait <= MAX_WAIT_MS) this.waits.push(wait)
    }

    report(): LatencyReport {
        const xs = [...this.waits].sort((a, b) => a - b)
        const at = (q: number) => (xs.length > 0 ? xs[Math.min(xs.length - 1, Math.floor(xs.length * q))]! : null)
        return { replies: xs.length, medianMs: at(0.5), p90Ms: at(0.9) }
    }
}

/** The report in one line, for the console: numbers only, never what was said. */
export const latencyText = (r: LatencyReport) =>
    `silence → first sound: median ${r.medianMs ?? '–'}ms, p90 ${r.p90Ms ?? '–'}ms over ${r.replies} replies`
