import { z } from 'zod'
import { normalizeVipEntry, threadVipEntry, vipEntryFor } from './email-vip.js'

// Custom split inboxes for the local email client (2026-12-19, 18:00 IST email
// cycle, Custom Split Inboxes & Multi-Tab Triage; builds on #1758's VIP split).
// A split is a saved filter that becomes a tab after VIP. One rule, used by
// core for each split's unread count and its "Archive all", and by the
// renderer for the tab's rows, so the two cannot disagree.
//
// Precedence: a VIP's thread belongs to VIP; otherwise to the first enabled
// split, in order, that matches. So no thread counts in two tabs. Splits are
// views: they never take a thread out of Important or Everything else.

// The app's chart tokens (renderer styles/theme.css), so each reads in light and dark.
export const SPLIT_COLORS = ['muted', 'chart-1', 'chart-2', 'chart-3', 'chart-4', 'chart-6'] as const
export type SplitColor = typeof SPLIT_COLORS[number]

export const MAX_SPLITS = 12
const MAX_TERMS = 200

export const EmailSplitFilterSchema = z.object({
  /** Addresses ("ana@acme.com") or domains ("@acme.com"), as for VIPs. */
  senders: z.array(z.string()).default([]),
  /** Words or phrases matched, case-insensitively, in the subject, preview or sender. */
  keywords: z.array(z.string()).default([]),
  /** Classifier categories ("newsletter", "receipt", …). */
  categories: z.array(z.string()).default([]),
})
export type EmailSplitFilter = z.infer<typeof EmailSplitFilterSchema>

export const EmailSplitSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(40),
  filter: EmailSplitFilterSchema,
  color: z.enum(SPLIT_COLORS).default('muted'),
  order: z.number().int().default(0),
  enabled: z.boolean().default(true),
})
export type EmailSplit = z.infer<typeof EmailSplitSchema>

/** What a thread is matched on. Fits both core's snapshot and the renderer's GmailThread. */
export interface SplitThread {
  from?: string
  subject?: string
  preview?: string
  category?: string
  messages: Array<{ from?: string; subject?: string }>
}

/** A split's filter in canonical form: valid, lowercased, deduplicated terms. */
export function normalizeSplitFilter(filter: Partial<EmailSplitFilter>): EmailSplitFilter {
  const uniq = (values: Array<string | null>) => [...new Set(values.filter((v): v is string => Boolean(v)))].slice(0, MAX_TERMS)
  return {
    senders: uniq((filter.senders ?? []).map((s) => normalizeVipEntry(s))),
    keywords: uniq((filter.keywords ?? []).map((k) => k.trim().toLowerCase().replace(/\s+/g, ' ') || null)),
    categories: uniq((filter.categories ?? []).map((c) => c.trim().toLowerCase() || null)),
  }
}

export function isEmptyFilter(filter: EmailSplitFilter): boolean {
  return filter.senders.length === 0 && filter.keywords.length === 0 && filter.categories.length === 0
}

/** A thread matches when any of its criteria does: any sender, any keyword or any category. */
export function threadMatchesSplit(thread: SplitThread, filter: EmailSplitFilter): boolean {
  if (filter.categories.length && filter.categories.includes((thread.category ?? 'unclassified').toLowerCase())) return true
  if (filter.senders.length) {
    for (const from of [thread.from, ...thread.messages.map((m) => m.from)]) {
      if (from && vipEntryFor(from, filter.senders)) return true
    }
  }
  if (filter.keywords.length) {
    const text = [thread.subject, thread.preview, thread.from, thread.messages[0]?.subject].filter(Boolean).join('\n').toLowerCase()
    if (filter.keywords.some((k) => text.includes(k))) return true
  }
  return false
}

/** Enabled splits, in tab order (order, then name). */
export function activeSplits(splits: readonly EmailSplit[]): EmailSplit[] {
  return splits.filter((s) => s.enabled).sort((a, b) => a.order - b.order || a.name.localeCompare(b.name))
}

/**
 * The split a thread lists in, or null. VIP comes first, so a VIP's thread is
 * in no custom split; then the first enabled split, in order, that matches.
 */
export function threadSplitId(thread: SplitThread, splits: readonly EmailSplit[], vips: readonly string[]): string | null {
  if (threadVipEntry([thread.from, ...thread.messages.map((m) => m.from)], vips)) return null
  for (const split of activeSplits(splits)) {
    if (threadMatchesSplit(thread, split.filter)) return split.id
  }
  return null
}

/** A split name from a domain: "@acme.com" → "acme.com". */
export function splitNameFor(entry: string): string {
  return entry.replace(/^@/, '').slice(0, 40)
}

/**
 * The splits after moving a sender (an address or @domain entry) into one:
 * the entry joins that split's senders and leaves every other split's, so the
 * move is the only thing that decides where the sender's mail goes, unless an
 * earlier split also matches it by keyword or category (shadowedBy says which).
 */
export function moveSenderToSplit(splits: readonly EmailSplit[], entry: string, splitId: string): {
  splits: EmailSplit[]
  shadowedBy: EmailSplit | null
} {
  const next = splits.map((s) => {
    const senders = s.filter.senders.filter((e) => e !== entry)
    return { ...s, filter: { ...s.filter, senders: s.id === splitId ? [...senders, entry] : senders } }
  })
  // An address entry as a thread from it, to see which split now claims it.
  const probe: SplitThread = { from: entry.startsWith('@') ? `x${entry}` : entry, messages: [] }
  const claimed = activeSplits(next).find((s) => threadMatchesSplit(probe, s.filter))
  return { splits: next, shadowedBy: claimed && claimed.id !== splitId ? claimed : null }
}
