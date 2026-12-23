import { todoTokenSuffix, type TodoPriority } from '@x/shared/dist/todo.js'
import { localDay } from '@/lib/todo-meta'
import { sayFailed } from '@/lib/say-failed'

// Natural-language quick-add (2026-12-22, sprint T4): "call Sam fri 3pm !1"
// becomes "call Sam 3pm due:2026-12-25 !1". The phrases turn into the T1
// tokens core already reads from the end of a line, so core is unchanged and
// the file stays plain markdown. Text in quotes is never read ("read
// "Monday Begins on Saturday""). A time right after the day joins the due
// (2026-12-22, sprint T5, when due: took a time): "fri 3pm" is
// due:2026-12-25T15:00; a time on its own stays text.
//
// Two rules keep ordinary words from turning into dates: the short weekday
// names that are also words (mon, wed, sat, sun) only count after on / by /
// due / next / this, or at the end of the line; and with several dates the
// last one wins, the rest stay text. The add-row shows what was read before
// Enter, so a wrong read is seen and can be quoted.

export interface QuickAdd {
  /** The line as it will be saved: the text, then the tokens. */
  line: string
  /** The text without the phrases that were read. */
  text: string
  due?: string
  priority?: TodoPriority
  /** The phrases that were read, as typed, for the preview. */
  read: string[]
}

const WEEKDAYS: [RegExp, number][] = [
  [/^sun(day)?$/, 0], [/^mon(day)?$/, 1], [/^tue(s|sday)?$/, 2], [/^wed(nesday)?$/, 3],
  [/^thu(r|rs|rsday)?$/, 4], [/^fri(day)?$/, 5], [/^sat(urday)?$/, 6],
]
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const NUMBER_WORDS: Record<string, number> = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 }

const DAY_NAME = 'sun(?:day)?|mon(?:day)?|tue(?:s|sday)?|wed(?:nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?'
const MONTH_NAME = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t|tember)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?'
const LEAD = '(?:(?:on|by|due|for)\\s+)?'
// A time after a date ("fri 3pm") is left in the text, but lets a short day name count as at the end.
const TIME = '(?:(?:at\\s+)?\\d{1,2}(?::\\d{2})?\\s?(?:am|pm)|(?:at\\s+)?\\d{1,2}:\\d{2})'
const END = `(?=\\s*(?:${TIME})?\\s*(?:!\\d)?\\s*$)`
const B = '(?<![\\w:-])'
const A = '(?![\\w\'’-])'

/** The phrases, each with how it turns into a day. `m` is the match. */
const PHRASES: { re: RegExp; day: (m: RegExpExecArray, today: Date) => Date | null }[] = [
  { re: new RegExp(`${B}${LEAD}(?:the\\s+)?day\\s+after\\s+tomorrow${A}`, 'gi'), day: (_m, t) => addDays(t, 2) },
  { re: new RegExp(`${B}${LEAD}(?:today|tonight|tdy)${A}`, 'gi'), day: (_m, t) => t },
  { re: new RegExp(`${B}${LEAD}(?:tomorrow|tmrw|tmr)${A}`, 'gi'), day: (_m, t) => addDays(t, 1) },
  {
    re: new RegExp(`${B}in\\s+(\\d{1,3}|a|an|one|two|three|four|five|six|seven|eight|nine|ten)\\s+(days?|weeks?|months?)${A}`, 'gi'),
    day: (m, t) => {
      const n = NUMBER_WORDS[m[1].toLowerCase()] ?? Number(m[1])
      const unit = m[2].toLowerCase()
      return unit.startsWith('day') ? addDays(t, n) : unit.startsWith('week') ? addDays(t, 7 * n) : addMonths(t, n)
    },
  },
  { re: new RegExp(`${B}${LEAD}next\\s+week${A}`, 'gi'), day: (_m, t) => addDays(t, ((8 - t.getDay()) % 7) || 7) },
  { re: new RegExp(`${B}${LEAD}next\\s+month${A}`, 'gi'), day: (_m, t) => new Date(t.getFullYear(), t.getMonth() + 1, 1) },
  { re: new RegExp(`${B}${LEAD}(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?week|${B}eow${A}`, 'gi'), day: (_m, t) => onOrAfter(t, 5) },
  { re: new RegExp(`${B}${LEAD}(?:the\\s+)?end\\s+of\\s+(?:the\\s+)?month|${B}eom${A}`, 'gi'), day: (_m, t) => new Date(t.getFullYear(), t.getMonth() + 1, 0) },
  { re: new RegExp(`${B}${LEAD}(?:this\\s+)?weekend${A}`, 'gi'), day: (_m, t) => onOrAfter(t, 6) },
  { re: new RegExp(`${B}${LEAD}next\\s+weekend${A}`, 'gi'), day: (_m, t) => addDays(onOrAfter(t, 6), 7) },
  // "next fri" is the first Friday after today, never today.
  { re: new RegExp(`${B}${LEAD}next\\s+(${DAY_NAME})${A}`, 'gi'), day: (m, t) => after(t, weekday(m[1])) },
  // "fri", "this fri", "on fri": the next Friday, today on a Friday.
  { re: new RegExp(`${B}(?:on|by|due|this)\\s+(${DAY_NAME})${A}`, 'gi'), day: (m, t) => onOrAfter(t, weekday(m[1])) },
  { re: new RegExp(`${B}(monday|tuesday|wednesday|thursday|friday|saturday|sunday|tues|thurs?|fri|tue)${A}`, 'gi'), day: (m, t) => onOrAfter(t, weekday(m[1])) },
  { re: new RegExp(`${B}(${DAY_NAME})${A}${END}`, 'gi'), day: (m, t) => onOrAfter(t, weekday(m[1])) },
  // "dec 25", "december 25th", "25 dec", "dec 25 2027": this year, or next once it has passed.
  {
    re: new RegExp(`${B}${LEAD}(${MONTH_NAME})\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?(?:,?\\s+(\\d{4}))?${A}`, 'gi'),
    day: (m, t) => monthDay(t, m[1], Number(m[2]), m[3] ? Number(m[3]) : undefined),
  },
  {
    re: new RegExp(`${B}${LEAD}(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?(${MONTH_NAME})\\.?(?:,?\\s+(\\d{4}))?${A}`, 'gi'),
    day: (m, t) => monthDay(t, m[2], Number(m[1]), m[3] ? Number(m[3]) : undefined),
  },
  // An ISO day typed bare (not a due:/snooze: token, which core reads itself).
  {
    re: new RegExp(`${B}${LEAD}(\\d{4})-(\\d{2})-(\\d{2})${A}`, 'gi'),
    day: (m) => valid(Number(m[1]), Number(m[2]) - 1, Number(m[3])),
  },
]

const PRIORITY_RE = /(?<![\w!])!([123])(?![\w!])/g
const EXPLICIT_DUE_RE = /(?:^|\s)due:\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?(?=\s|$)/i
// A time straight after the day: "3pm", "at 3:30 pm", "15:00". A bare "at 9" is not one.
const TIME_AFTER_RE = /^\s+(?:at\s+)?(?:(\d{1,2})(?::(\d{2}))?\s?(am|pm)|(\d{1,2}):(\d{2}))(?![\w:])/i

/** The time at the start of `rest`, as HH:mm, and how long it is; null when there is none or it is impossible. */
function timeAfter(rest: string): { time: string; length: number } | null {
  const m = TIME_AFTER_RE.exec(rest)
  if (!m) return null
  let h: number
  let min: number
  if (m[3]) {
    h = Number(m[1])
    min = m[2] ? Number(m[2]) : 0
    if (h < 1 || h > 12) return null
    h = (h % 12) + (m[3].toLowerCase() === 'pm' ? 12 : 0)
  } else {
    h = Number(m[4])
    min = Number(m[5])
    if (h > 23) return null
  }
  if (min > 59) return null
  return { time: `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`, length: m[0].length }
}

function addDays(d: Date, n: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + n)
}
function addMonths(d: Date, n: number): Date {
  // The 31st plus a month is the last day of a shorter month, not the 3rd after it.
  const last = new Date(d.getFullYear(), d.getMonth() + n + 1, 0).getDate()
  return new Date(d.getFullYear(), d.getMonth() + n, Math.min(d.getDate(), last))
}
function weekday(name: string): number {
  const lower = name.toLowerCase()
  return WEEKDAYS.find(([re]) => re.test(lower))![1]
}
function onOrAfter(d: Date, day: number): Date {
  return addDays(d, (day - d.getDay() + 7) % 7)
}
function after(d: Date, day: number): Date {
  return addDays(d, ((day - d.getDay() + 7) % 7) || 7)
}
function valid(y: number, m: number, d: number): Date | null {
  const date = new Date(y, m, d)
  return date.getFullYear() === y && date.getMonth() === m && date.getDate() === d ? date : null
}
function monthDay(today: Date, month: string, day: number, year?: number): Date | null {
  const m = MONTHS.indexOf(month.slice(0, 3).toLowerCase())
  if (year !== undefined) return valid(year, m, day)
  const thisYear = valid(today.getFullYear(), m, day)
  if (thisYear && thisYear >= today) return thisYear
  return valid(today.getFullYear() + 1, m, day)
}

/** The input with quoted spans blanked out, the same length, so matches never land in them. */
function maskQuotes(input: string): string {
  return input.replace(/"[^"]*"|“[^”]*”/g, (q) => ' '.repeat(q.length))
}

/** Read a typed line. `now` is for tests; the day is local, as the tokens are. */
export function parseQuickAdd(input: string, now: Date = new Date()): QuickAdd {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate())
  const masked = maskQuotes(input)
  const cut: [number, number][] = []
  const read: string[] = []
  let due: string | undefined
  let priority: TodoPriority | undefined

  // A typed due: token is the user's own word; leave the dates in the text alone.
  if (!EXPLICIT_DUE_RE.test(masked)) {
    let best: { start: number; end: number; day: Date } | null = null
    for (const phrase of PHRASES) {
      phrase.re.lastIndex = 0
      for (let m = phrase.re.exec(masked); m; m = phrase.re.exec(masked)) {
        const day = phrase.day(m, today)
        if (!day) continue
        const start = m.index
        const end = m.index + m[0].length
        // The last date wins (the one ending last), and of two ending together
        // the longer: "the day after tomorrow" over "tomorrow", "on tue" over "tue".
        if (!best || end > best.end || (end === best.end && start < best.start)) best = { start, end, day }
      }
    }
    if (best) {
      const time = timeAfter(masked.slice(best.end))
      const end = best.end + (time?.length ?? 0)
      cut.push([best.start, end])
      read.push(input.slice(best.start, end).trim())
      due = localDay(best.day) + (time ? `T${time.time}` : '')
    }
  }

  PRIORITY_RE.lastIndex = 0
  for (let m = PRIORITY_RE.exec(masked); m; m = PRIORITY_RE.exec(masked)) {
    if (cut.some(([s, e]) => m!.index < e && m!.index + m![0].length > s)) continue
    cut.push([m.index, m.index + m[0].length])
    // The last one typed wins; every one leaves the text.
    priority = Number(m[1]) as TodoPriority
  }
  if (priority) read.push(`!${priority}`)

  let text = input
  for (const [s, e] of [...cut].sort((a, b) => b[0] - a[0])) text = text.slice(0, s) + ' ' + text.slice(e)
  text = text.replace(/\s+/g, ' ').replace(/\s+([,.;:])/g, '$1').replace(/([,;])[,;]+/g, '$1').replace(/[\s,;:-]+$/, '').trim()

  // A line that is only a date ("tomorrow") is a to-do called that.
  if (!text) return { line: input.trim(), text: input.trim(), read: [] }
  return { line: text + todoTokenSuffix({ due, priority }), text, due, priority, read }
}

/** A window event the to-do list listens for: core does not echo its own writes, so the list is told. */
export const TODO_ADDED_EVENT = 'rowboat:todo-added'

const ROWBOAT_MENTION_RE = /(^|\s)@rowboat\b/i

/** Add one to-do from a typed line, as Home's add-row does. */
export async function addTodoLine(input: string): Promise<boolean> {
  const { line } = parseQuickAdd(input)
  try {
    await window.ipc.invoke('todo:addItem', { text: line, run: ROWBOAT_MENTION_RE.test(line) })
  } catch (err) {
    sayFailed('Could not add the to-do', err)
    return false
  }
  window.dispatchEvent(new Event(TODO_ADDED_EVENT))
  return true
}
