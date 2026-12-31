/**
 * Compact relative-time formatter — "just now", "5 m", "3 h", "2 d", "4 w",
 * "5 m" (months). Used by the chat sidebar's run list and the live-note pill.
 *
 * Returns an empty string for invalid timestamps so callers can fall back to
 * a default label.
 */
import { t } from '@/i18n'

export function formatRelativeTime(ts: string): string {
  const date = new Date(ts)
  if (Number.isNaN(date.getTime())) return ""
  const now = Date.now()
  const diffMs = Math.max(0, now - date.getTime())
  const diffMinutes = Math.floor(diffMs / (1000 * 60))
  const diffHours = Math.floor(diffMinutes / 60)
  const diffDays = Math.floor(diffHours / 24)
  const diffWeeks = Math.floor(diffDays / 7)
  const diffMonths = Math.floor(diffDays / 30)

  if (diffMinutes < 1) return t('time.justNow')
  if (diffMinutes < 60) return t('time.minutesShort', { n: diffMinutes })
  if (diffHours < 24) return t('time.hoursShort', { n: diffHours })
  if (diffDays < 7) return t('time.daysShort', { n: diffDays })
  if (diffWeeks < 4) return t('time.weeksShort', { n: diffWeeks })
  return t('time.monthsShort', { n: Math.max(1, diffMonths) })
}

/** When an agent last ran, for Background tasks and Live notes: "Never" until it has (2026-12-10: each page had its own copy). */
export function formatLastRanLabel(iso: string | null | undefined): string {
  if (!iso) return t('time.never')
  return formatRelativeTime(iso) || t('time.never')
}
