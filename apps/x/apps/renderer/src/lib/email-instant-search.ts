// Instant search over the threads already loaded in the email view
// (2026-12-18, Superhuman-style `/`): results show on the first keystroke,
// ranked here, while the full-mailbox search catches up behind them.

export interface SearchableThread {
  threadId: string
  subject?: string
  from?: string
  to?: string
  preview?: string
  date?: string
  messages: Array<{ from?: string; to?: string; date?: string; body?: string }>
}

// Where a word matched, by weight: who and what outrank the body.
const WEIGHTS = { subject: 4, people: 4, preview: 2, body: 1 } as const
// A field that starts a word with the query word beats one that only contains it.
const WORD_START_BONUS = 1

function fieldsOf(t: SearchableThread): Record<keyof typeof WEIGHTS, string> {
  const people = [t.from, t.to, ...t.messages.flatMap((m) => [m.from, m.to])].filter(Boolean).join(' ')
  return {
    subject: (t.subject ?? '').toLowerCase(),
    people: people.toLowerCase(),
    preview: (t.preview ?? '').toLowerCase(),
    body: t.messages.map((m) => m.body ?? '').join(' ').toLowerCase(),
  }
}

function startsAWord(text: string, word: string): boolean {
  let from = 0
  for (;;) {
    const at = text.indexOf(word, from)
    if (at < 0) return false
    if (at === 0 || !/[\p{L}\p{N}]/u.test(text[at - 1])) return true
    from = at + 1
  }
}

function dateMs(t: SearchableThread): number {
  const raw = t.messages[t.messages.length - 1]?.date || t.date
  const ms = raw ? Date.parse(raw) : NaN
  return Number.isFinite(ms) ? ms : 0
}

/**
 * Score one thread: every query word must appear somewhere, or it scores 0.
 * Each word adds its best field's weight, plus a bonus at a word start.
 */
export function scoreThread(thread: SearchableThread, query: string): number {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (words.length === 0) return 0
  const fields = fieldsOf(thread)
  let total = 0
  for (const word of words) {
    let best = 0
    for (const key of Object.keys(WEIGHTS) as Array<keyof typeof WEIGHTS>) {
      const text = fields[key]
      if (!text.includes(word)) continue
      best = Math.max(best, WEIGHTS[key] + (startsAWord(text, word) ? WORD_START_BONUS : 0))
    }
    if (best === 0) return 0
    total += best
  }
  return total
}

/** Loaded threads matching `query`, best first, newest first among equals; each thread once. */
export function instantSearch<T extends SearchableThread>(threads: readonly T[], query: string): T[] {
  const seen = new Set<string>()
  const scored: Array<{ thread: T; score: number; date: number }> = []
  for (const thread of threads) {
    if (seen.has(thread.threadId)) continue
    seen.add(thread.threadId)
    const score = scoreThread(thread, query)
    if (score > 0) scored.push({ thread, score, date: dateMs(thread) })
  }
  scored.sort((a, b) => b.score - a.score || b.date - a.date)
  return scored.map((s) => s.thread)
}

/** Instant hits first, then the mailbox search's other results in its own order. */
export function mergeSearchResults<T extends { threadId: string }>(instant: readonly T[], server: readonly T[]): T[] {
  const ids = new Set(instant.map((t) => t.threadId))
  return [...instant, ...server.filter((t) => !ids.has(t.threadId))]
}
