// Follow-up reminders (2026-12-19, 14:00 IST email cycle, Superhuman's
// "Remind me if no reply"): the picks the composer and Mod+Shift+R offer.
// Core keeps the reminders (knowledge/email/reminders.ts); these are pure
// functions of "now" in local time, so the picker and its tests agree.

import { formatSnoozeTime, type SnoozeOption } from './email-snooze'

export type ReminderTrigger = 'no_reply' | 'always'

/** The composer's default when the toggle is on without a pick. */
export const DEFAULT_REMINDER_DAYS = 2

/**
 * `days` from now at the same time of day, on the next quarter hour, so
 * "in 2 days" on a Monday at 4:07 PM is Wednesday at 4:15 PM.
 */
export function remindIn(now: Date, days: number): Date {
  const d = new Date(now)
  d.setDate(d.getDate() + days)
  const quarter = 15 * 60 * 1000
  return new Date(Math.ceil(d.getTime() / quarter) * quarter)
}

/** The quick picks: in 2 days (the default), in 3 days, in a week. */
export function reminderOptions(now: Date): SnoozeOption[] {
  return [
    { id: 'in-2-days', label: 'In 2 days', until: remindIn(now, 2) },
    { id: 'in-3-days', label: 'In 3 days', until: remindIn(now, 3) },
    { id: 'in-1-week', label: 'In 1 week', until: remindIn(now, 7) },
  ]
}

/** The composer's button: "Remind me", "Remind in 2 days", or the set time. */
export function reminderChipLabel(choice: ReminderChoice | null, now: Date): string {
  if (!choice) return 'Remind me'
  if ('days' in choice) return choice.days === 7 ? 'Remind in 1 week' : `Remind in ${choice.days} days`
  return `Remind ${formatSnoozeTime(choice.at, now)}`
}

/**
 * What the composer holds until it sends: a number of days (counted from
 * the send, which may be scheduled), or a fixed time.
 */
export type ReminderChoice = { days: number } | { at: Date }

/** The reminder time for a message that goes at `sentAt`. */
export function reminderTime(choice: ReminderChoice, sentAt: Date): Date {
  return 'days' in choice ? remindIn(sentAt, choice.days) : choice.at
}

/**
 * A pick from the picker as a composer choice: a quick pick stays relative,
 * so it counts from the send. The picker's "now" was when it opened, so a
 * pick within a quarter hour of a quick pick's time is that pick.
 */
export function choiceFromPick(picked: Date, now: Date): ReminderChoice {
  const quarter = 15 * 60 * 1000
  for (const days of [2, 3, 7]) {
    if (Math.abs(remindIn(now, days).getTime() - picked.getTime()) < quarter) return { days }
  }
  return { at: picked }
}
