import type { spaces } from '@x/shared'
import { resolveMentions } from '@/lib/spaces-presentation'
import { draftForRange, localDate, type EventDraft, type RepeatChoice } from '@/lib/spaces-calendar'

// Adding a calendar event from a message (2026-12-09, spaces-ux
// plans/message-to-calendar.md). Meetings and runs are agreed in chat
// ("@here standup at 4:30?", "run everyday at 10.15 pm") and never reach the
// calendar, because the only way in was the Calendar tab: leave the
// conversation, retype the title and the time, and lose the way back. So the
// message fills the event dialog in: its first line is the title, the time,
// day and repeat it names are the event's, the people in it are who it is
// for, and its thread is the event's thread (Harbor resolves a reply to its
// root and posts the card there).

const TITLE_MAX = 120
/** The dialog's description holds 4,000 (calendar-event-dialog.tsx); the quote leaves room for the name and the link. */
const QUOTE_MAX = 3_500
/** Mention tokens (protocol mentions.ts: `[@Name](#member:id)`, `#here`, `#rowboat`) at the very start, with their separators. */
const LEADING_MENTIONS = /^(?:\s*\[@[^\]]*\]\(#(?:member:[^)]*|here|rowboat)\)[\s,:;–—-]*)+/

/** Markdown and embeds out of one line, so a title reads as words. */
function plainLine(line: string): string {
    return line
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')            // images
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')        // links keep their text
        .replace(/<(https?:\/\/[^>]+)>/g, '$1')         // autolinks
        .replace(/`+([^`]*)`+/g, '$1')                  // inline code
        .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')          // bold, strike
        .replace(/(^|\W)[*_](\S(?:.*?\S)?)[*_](?=\W|$)/g, '$1$2') // italics
        .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '') // heading, quote, list
        .replace(/\s+/g, ' ')
        .trim()
}

/** Cut on a word boundary, with an ellipsis, when the line is longer than `max`. */
export function cutTitle(line: string, max = TITLE_MAX): string {
    if (line.length <= max) return line
    const head = line.slice(0, max - 1)
    const space = head.lastIndexOf(' ')
    return `${(space > max / 2 ? head.slice(0, space) : head).replace(/[\s,.;:–—-]+$/, '')}…`
}

/** The title a message suggests: its first line with words in it, as plain text. */
export function titleFromText(text: string): string {
    // Fenced code is never a title: the line before it, or after, is.
    const lines = text.replace(/```[\s\S]*?(```|$)/g, '\n').split('\n')
    for (const line of lines) {
        const plain = plainLine(line)
        if (plain) return cutTitle(plain)
    }
    return ''
}

// --- when ---------------------------------------------------------------------

/** What a message says about when: each part only when it says it. */
export interface SpokenWhen {
    /** 24-hour HH:MM. */
    time?: string
    /** YYYY-MM-DD, the viewer's own calendar date. */
    date?: string
    repeat?: Exclude<RepeatChoice, 'none'>
}

const WEEKDAY_NAMES = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday']
// Whole names only: "sat", "sun" and "wed" are words too.
const WEEKDAY = `(${WEEKDAY_NAMES.join('|')})`
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTH = '(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)'

const pad = (n: number): string => String(n).padStart(2, '0')

function weekdayOf(word: string): number {
    return WEEKDAY_NAMES.indexOf(word.replace(/s$/, ''))
}

/** The next date that falls on `weekday`, today included. */
function nextWeekday(now: Date, weekday: number): Date {
    const at = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    at.setDate(at.getDate() + ((weekday - at.getDay() + 7) % 7))
    return at
}

/**
 * The time of day a text names, as HH:MM. "4:30", "16:30", "10.15 pm",
 * "9am", "at 9", "noon". A dotted time ("2.10") counts only with am/pm or
 * "at" before it, so version numbers and prices stay words. A bare hour from
 * 1 to 7 with no am/pm is the afternoon: "standup at 4:30" is not at dawn,
 * and any bare hour "tonight" is the evening.
 */
function timeOf(text: string): string | undefined {
    // "tonight at 10" is 22:00.
    const evening = /\btonight\b/.test(text)
    if (/\bnoon\b/.test(text)) return '12:00'
    const patterns = [
        // 10.15 pm, 9am, 4:30 p.m.
        /(?<![\w.:])(\d{1,2})(?:[:.](\d{2}))?\s*(a\.?m\.?|p\.?m\.?)(?![a-z])/,
        // 4:30, 16:30
        /(?<![\w.:])(\d{1,2}):(\d{2})(?![\d:])/,
        // at 9, at 10.15
        /\bat\s+(\d{1,2})(?:[.](\d{2}))?(?![\w:.])/,
    ]
    for (const re of patterns) {
        const m = re.exec(text)
        if (!m) continue
        let hour = Number(m[1])
        const minute = m[2] ? Number(m[2]) : 0
        const meridiem = m[3]?.[0]
        if (minute > 59 || hour > 23) continue
        if (meridiem) {
            if (hour < 1 || hour > 12) continue
            if (meridiem === 'p' && hour < 12) hour += 12
            if (meridiem === 'a' && hour === 12) hour = 0
        } else if ((hour >= 1 && hour <= 7) || (evening && hour >= 1 && hour < 12)) {
            hour += 12
        }
        return `${pad(hour)}:${pad(minute)}`
    }
    return undefined
}

/** A date a text names: today, tonight, tomorrow, a weekday, or a month and day. */
function dateOf(text: string, now: Date): Date | undefined {
    if (/\b(today|tonight)\b/.test(text)) return new Date(now.getFullYear(), now.getMonth(), now.getDate())
    if (/\b(tomorrow|tmrw|tmr)\b/.test(text)) return new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    // Dec 12, December 12th, 12 Dec
    const md = new RegExp(`\\b${MONTH}\\.?\\s+(\\d{1,2})(?:st|nd|rd|th)?\\b`).exec(text)
    const dm = md ? null : new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?\\s+(?:of\\s+)?${MONTH}\\b`).exec(text)
    if (md || dm) {
        const month = MONTHS.indexOf((md ? md[1]! : dm![2]!).slice(0, 3))
        const day = Number(md ? md[2] : dm![1])
        if (day >= 1 && day <= 31) {
            const at = new Date(now.getFullYear(), month, day)
            // A date already gone this year is next year's.
            if (at < new Date(now.getFullYear(), now.getMonth(), now.getDate())) at.setFullYear(at.getFullYear() + 1)
            return at
        }
    }
    const wd = new RegExp(`\\b(?:on\\s+|next\\s+|this\\s+)?${WEEKDAY}\\b`).exec(text)
    if (wd) return nextWeekday(now, weekdayOf(wd[1]!))
    return undefined
}

/** A repeat a text names, and the weekday a weekly one falls on. */
function repeatOf(text: string): { repeat: Exclude<RepeatChoice, 'none'>; weekday?: number } | undefined {
    if (/\b(every\s*day|everyday|daily|each\s+day)\b/.test(text)) return { repeat: 'daily' }
    if (/\b(every\s+weekday|weekdays|mon(?:day)?\s*(?:-|–|to|through)\s*fri(?:day)?)\b/.test(text)) return { repeat: 'weekdays' }
    const every = new RegExp(`\\b(?:every|each)\\s+${WEEKDAY}\\b`).exec(text)
    if (every) return { repeat: 'weekly', weekday: weekdayOf(every[1]!) }
    const plural = /\b(sundays|mondays|tuesdays|wednesdays|thursdays|fridays|saturdays)\b/.exec(text)
    if (plural) return { repeat: 'weekly', weekday: weekdayOf(plural[1]!) }
    if (/\b(weekly|every\s+week)\b/.test(text)) return { repeat: 'weekly' }
    if (/\b(monthly|every\s+month)\b/.test(text)) return { repeat: 'monthly' }
    return undefined
}

/** When a text says something happens, as far as it says. */
export function whenFromText(raw: string, now: Date = new Date()): SpokenWhen {
    // Links and code hold numbers that are not times.
    const text = raw
        .toLowerCase()
        .replace(/```[\s\S]*?(```|$)/g, ' ')
        .replace(/`[^`]*`/g, ' ')
        .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
        .replace(/https?:\/\/\S+/g, ' ')
    const time = timeOf(text)
    const repeat = repeatOf(text)
    let date = repeat?.weekday !== undefined ? nextWeekday(now, repeat.weekday) : dateOf(text, now)
    // A time with no day is the next time the clock shows it: today, or tomorrow once it has passed.
    if (!date && time) {
        const [h, m] = time.split(':').map(Number)
        const today = new Date(now.getFullYear(), now.getMonth(), now.getDate(), h, m)
        date = today > now ? today : new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
    }
    return {
        ...(time ? { time } : {}),
        ...(date ? { date: localDate(date) } : {}),
        ...(repeat ? { repeat: repeat.repeat } : {}),
    }
}

/**
 * A new event's draft at what the text says, or at the next full hour (the
 * Calendar tab's own "New event") where it says nothing.
 */
export function draftAtSpokenTime(text: string, self: string | undefined, now: Date = new Date()): EventDraft {
    const when = whenFromText(text, now)
    const fallback = new Date(now)
    fallback.setHours(fallback.getHours() + 1, 0, 0, 0)
    const day = when.date ?? localDate(fallback)
    const time = when.time ?? `${pad(fallback.getHours())}:${pad(fallback.getMinutes())}`
    const start = new Date(`${day}T${time}`)
    const draft = draftForRange(start, null, false, self)
    return when.repeat ? { ...draft, repeat: when.repeat } : draft
}

// --- from a message -----------------------------------------------------------

/** Who can be told of an event: a current member who is not a retired agent or an app connection. */
export type CanAttend = (memberId: string) => boolean

/**
 * Who the event is for: you, whoever wrote the message, and everyone it
 * mentions, as far as they can be told. Saving tags them (Harbor posts the
 * card), and the dialog's footer says so before anyone is told.
 */
export function attendeesFromMessage(message: Pick<spaces.Message, 'author' | 'mentions'>, selfMemberId: string | undefined, canAttend: CanAttend): string[] {
    const out: string[] = []
    for (const id of [selfMemberId, message.author.memberId, ...(message.mentions ?? [])]) {
        if (!id || out.includes(id)) continue
        if (id !== selfMemberId && !canAttend(id)) continue
        out.push(id)
    }
    return out
}

/** The dialog's opening fields for an event made from `message`, and the thread it belongs to. */
export function eventDraftFromMessage(message: Pick<spaces.Message, 'id' | 'body' | 'mentions' | 'threadRoot' | 'author'>, opts: {
    memberNames: ReadonlyMap<string, string>
    spaceNames?: ReadonlyMap<string, string>
    selfMemberId: string | undefined
    canAttend: CanAttend
    /** Where the message lives, for the description's way back. */
    link: string
    now?: Date
}): { draft: EventDraft; threadRoot: string } {
    const text = resolveMentions(message.body, opts.memberNames, opts.spaceNames).trim()
    // "@here standup at 4:30?": leading mentions say who it is for, not what it is.
    const said = resolveMentions(message.body.replace(LEADING_MENTIONS, ''), opts.memberNames, opts.spaceNames).trim()
    // Image embeds are app addresses, meaningless outside the message.
    const prose = text.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim()
    const quoted = prose.length > QUOTE_MAX ? `${prose.slice(0, QUOTE_MAX)}…` : prose
    // Plain text, not Markdown: the event's card and the Calendar tab show the
    // description as written, so a Markdown quote or link would read as symbols.
    const author = opts.memberNames.get(message.author.memberId) ?? message.author.memberId
    const description = [quoted ? `${author}: ${quoted}` : null, `From this message: ${opts.link}`].filter(Boolean).join('\n\n')
    const draft = draftAtSpokenTime(text, opts.selfMemberId, opts.now)
    return {
        draft: {
            ...draft,
            title: titleFromText(said) || titleFromText(text),
            description,
            attendees: attendeesFromMessage(message, opts.selfMemberId, opts.canAttend),
        },
        // A reply's event belongs to its thread; Harbor resolves either to the root.
        threadRoot: message.threadRoot ?? message.id,
    }
}

/** What `/event <title>` opens the dialog with: the words as the title, at the time they name. */
export function eventDraftFromCommand(args: string, selfMemberId: string | undefined, now: Date = new Date()): EventDraft {
    const words = args.trim().replace(/\s+/g, ' ')
    return { ...draftAtSpokenTime(words, selfMemberId, now), title: cutTitle(words, 200) }
}

/** A card (task, event, poll, approval, chart proposal) already is the thing; an event is made from what people said. */
export function isCardMessage(message: Pick<spaces.Message, 'task' | 'calendarEntry' | 'poll' | 'approval' | 'chartProposal'>): boolean {
    return !!(message.task || message.calendarEntry || message.poll || message.approval || message.chartProposal)
}
