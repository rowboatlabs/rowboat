import type { spaces } from '@x/shared'

// A Muse's connection (2026-12-17, Harshvardhan's plan): Muse can't be called,
// so it checks its agent's signal and signs in with its key. Its page answers
// two questions from what Harbor records, shared by the page and its tests.

/** The connection whose agents check a signal (Harbor's WATCH_CONNECTION). */
export const WATCH_CONNECTION = 'watch'

/** Muse checks every ten seconds; two minutes without a check means it stopped. */
export const STOPPED_AFTER_MS = 2 * 60 * 1000

export type SignalStatus = {
    /** Muse signs in with its key: when it last did. */
    talks: { ok: boolean; line: string }
    /** Rowboat's note reaches Muse: it answered a test, and checks in. */
    reaches: { ok: boolean; line: string }
    /** Said where it can't be missed: Muse has stopped checking, or never started. */
    warning?: string
}

export function ago(iso: string, now: number): string {
    const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000))
    if (s < 60) return 'just now'
    const m = Math.round(s / 60)
    if (m < 60) return `${m} min ago`
    const h = Math.round(m / 60)
    if (h < 48) return `${h} h ago`
    return `${Math.round(h / 24)} days ago`
}

export function signalStatus(signal: spaces.AgentSignal | undefined, lastSignedIn: string | undefined, now: number): SignalStatus {
    // Signed in with OAuth or with its key (2026-12-20): whichever was used last.
    const lastUsed = [lastSignedIn, signal?.oauth?.lastUsedAt].filter((t): t is string => Boolean(t)).sort().at(-1)
    const how = signal?.oauth ? 'signed in' : 'with its key'
    const talks = lastUsed
        ? { ok: true, line: `Muse can talk to Rowboat (${how}) · last connected ${ago(lastUsed, now)}` }
        : signal?.oauth
          ? { ok: false, line: `Muse signed in ${ago(signal.oauth.linkedAt, now)} and hasn’t connected yet` }
          : { ok: false, line: 'Muse hasn’t signed in to Rowboat yet' }
    const checked = signal?.polledAt ? ` · last checked in ${ago(signal.polledAt, now)}` : ''
    const answered = signal?.testedAt && signal.testAnsweredAt && signal.testAnsweredAt >= signal.testedAt
    const reaches = answered
        ? { ok: true, line: `Rowboat can reach Muse · answered a test ${ago(signal.testAnsweredAt!, now)}${checked}` }
        : signal?.testedAt
          ? { ok: false, line: `Waiting for Muse to answer the test${checked}` }
          : { ok: false, line: `Not tested yet${checked}` }
    const stopped = !signal?.polledAt
        ? 'Muse hasn’t checked for work yet. Send it the setup message, then press Test.'
        : now - Date.parse(signal.polledAt) > STOPPED_AFTER_MS
          ? `Muse stopped checking for work ${ago(signal.polledAt, now)}. Mentions fail after 15 minutes until it checks again: ask Muse to resume its Rowboat check.`
          : undefined
    return { talks, reaches, ...(stopped ? { warning: stopped } : {}) }
}
