import { snoozeOptions, type SnoozeOption } from './email-snooze'

// Quick picks for schedule send (2026-12-18): the snooze picks without the
// weekend, which is not when mail gets read, named for sending.
const LABELS: Partial<Record<SnoozeOption['id'], string>> = {
  'tomorrow': 'Tomorrow morning',
  'next-week': 'Monday morning',
}

export function scheduleOptions(now: Date): SnoozeOption[] {
  return snoozeOptions(now)
    .filter((o) => o.id !== 'weekend')
    .map((o) => ({ ...o, label: LABELS[o.id] ?? o.label }))
}
