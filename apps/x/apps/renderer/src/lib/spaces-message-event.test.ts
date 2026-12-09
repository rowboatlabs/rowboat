import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import {
    attendeesFromMessage, cutTitle, eventDraftFromCommand, eventDraftFromMessage, isCardMessage, titleFromText, whenFromText,
} from './spaces-message-event'

// Wednesday 9 December 2026, 3 p.m. on the viewer's own clock.
const NOW = new Date(2026, 11, 9, 15, 0)

describe('whenFromText: the time of day', () => {
    it.each([
        ['standup at 4:30?', '16:30'],
        ['run everyday at 10.15 pm', '22:15'],
        ['sync 16:45', '16:45'],
        ['call at 9am', '09:00'],
        ['call at 9 a.m.', '09:00'],
        ['review at 12pm', '12:00'],
        ['lunch at noon', '12:00'],
        ['at 11', '11:00'],
        ['at 3', '15:00'],
        ['tonight at 10', '22:00'],
        ['12am deploy', '00:00'],
    ])('%s → %s', (text, time) => {
        expect(whenFromText(text, NOW).time).toBe(time)
    })

    it.each([
        'ship v2.10 next',
        'costs 4.50',
        'see https://x.test/at/4:30',
        'run `sleep 4:30`',
        'we need 3 people',
        'at 25:00',
    ])('names no time in %s', (text) => {
        expect(whenFromText(text, NOW).time).toBeUndefined()
    })
})

describe('whenFromText: the day', () => {
    it('puts a time still ahead today, and a passed one tomorrow', () => {
        expect(whenFromText('at 4:30', NOW).date).toBe('2026-12-09')
        expect(whenFromText('at 9am', NOW).date).toBe('2026-12-10')
    })

    it.each([
        ['tomorrow 9am', '2026-12-10'],
        ['today', '2026-12-09'],
        ['friday', '2026-12-11'],
        ['on monday at 10', '2026-12-14'],
        ['wednesday', '2026-12-09'],
        ['Dec 12', '2026-12-12'],
        ['12th December', '2026-12-12'],
        ['jan 3rd', '2027-01-03'],
        ['march 1', '2027-03-01'],
    ])('%s → %s', (text, date) => {
        expect(whenFromText(text, NOW).date).toBe(date)
    })

    it('leaves short words that are not days alone', () => {
        expect(whenFromText('we sat down and won some sun', NOW).date).toBeUndefined()
    })

    it('says nothing when the text says nothing', () => {
        expect(whenFromText('the proposal is ready for review', NOW)).toEqual({})
    })
})

describe('whenFromText: the repeat', () => {
    it.each([
        ['run everyday at 10.15 pm', 'daily'],
        ['daily standup', 'daily'],
        ['every day at 9', 'daily'],
        ['every weekday at 10', 'weekdays'],
        ['monday to friday', 'weekdays'],
        ['every monday', 'weekly'],
        ['retro on fridays', 'weekly'],
        ['weekly sync', 'weekly'],
        ['monthly review', 'monthly'],
    ])('%s → %s', (text, repeat) => {
        expect(whenFromText(text, NOW).repeat).toBe(repeat)
    })

    it('starts a weekly repeat on its own weekday', () => {
        expect(whenFromText('every monday at 10', NOW)).toEqual({ time: '10:00', date: '2026-12-14', repeat: 'weekly' })
    })
})

describe('titles', () => {
    it('takes the first line with words, as plain text', () => {
        expect(titleFromText('**Standup** at `4:30`\nsecond line')).toBe('Standup at 4:30')
        expect(titleFromText('```\ncode\n```\n# Design review')).toBe('Design review')
        expect(titleFromText('![shot](app://x)')).toBe('')
    })

    it('cuts a long line on a word boundary', () => {
        const long = 'word '.repeat(40).trim()
        const cut = cutTitle(long)
        expect(cut.length).toBeLessThanOrEqual(120)
        expect(cut.endsWith('word…')).toBe(true)
    })
})

const members = new Map([['arjun', 'Arjun'], ['gagan', 'Gagan'], ['bot', 'spaces-ux agent'], ['gone', 'Gone']])
const canAttend = (id: string) => id !== 'gone'
const msg = (over: Partial<spaces.Message>): spaces.Message => ({
    id: 'M1', spaceId: 'S', body: '', author: { memberId: 'gagan', actingMode: 'direct' }, postedAt: '2026-12-09T09:00:00Z', ...over,
}) as spaces.Message

describe('attendees', () => {
    it('is you, the author and the people mentioned, once each, without those who cannot be told', () => {
        expect(attendeesFromMessage(msg({ mentions: ['bot', 'arjun', 'gone', 'bot'] }), 'arjun', canAttend)).toEqual(['arjun', 'gagan', 'bot'])
    })

    it('is only you on your own message that mentions no one', () => {
        expect(attendeesFromMessage(msg({ author: { memberId: 'arjun', actingMode: 'direct' } }), 'arjun', canAttend)).toEqual(['arjun'])
    })
})

describe('eventDraftFromMessage', () => {
    const opts = { memberNames: members, selfMemberId: 'arjun', canAttend, link: 'https://org.test/s/S/m/M1', now: NOW }

    it('fills the dialog from what the message says', () => {
        const { draft, threadRoot } = eventDraftFromMessage(msg({
            body: '[@spaces-ux agent](#member:bot) can you run everyday at 10.15 pm and make one UX improvement',
            mentions: ['bot'],
        }), opts)
        expect(draft.title).toBe('can you run everyday at 10.15 pm and make one UX improvement')
        expect(draft).toMatchObject({ startDate: '2026-12-09', startTime: '22:15', allDay: false, hasEnd: false, repeat: 'daily' })
        expect(draft.attendees).toEqual(['arjun', 'gagan', 'bot'])
        expect(draft.description).toBe('Gagan: @spaces-ux agent can you run everyday at 10.15 pm and make one UX improvement\n\nFrom this message: https://org.test/s/S/m/M1')
        expect(threadRoot).toBe('M1')
    })

    it('drops @here from the title', () => {
        expect(eventDraftFromMessage(msg({ body: '[@here](#here) standup at 4:30?' }), opts).draft.title).toBe('standup at 4:30?')
    })

    it('puts a reply\'s event in its thread', () => {
        expect(eventDraftFromMessage(msg({ id: 'R1', threadRoot: 'M0', body: 'sync tomorrow' }), opts).threadRoot).toBe('M0')
    })

    it('starts at the next full hour when the message names no time', () => {
        const { draft } = eventDraftFromMessage(msg({ body: 'let us review the plan' }), { ...opts, now: new Date(2026, 11, 9, 15, 20) })
        expect(draft).toMatchObject({ startDate: '2026-12-09', startTime: '16:00', repeat: 'none' })
    })

    it('gives an image-only message no title, and still the way back', () => {
        const { draft } = eventDraftFromMessage(msg({ body: '![shot](app://x)' }), opts)
        expect(draft.title).toBe('')
        expect(draft.description).toBe('From this message: https://org.test/s/S/m/M1')
    })

    it('keeps the description inside the dialog\'s limit', () => {
        const { draft } = eventDraftFromMessage(msg({ body: 'x'.repeat(9000) }), opts)
        expect(draft.description.length).toBeLessThanOrEqual(4000)
    })
})

describe('/event', () => {
    it('takes the words as the title, at the time they name', () => {
        expect(eventDraftFromCommand('  design   review friday at 2pm ', 'arjun', NOW)).toMatchObject({
            title: 'design review friday at 2pm', startDate: '2026-12-11', startTime: '14:00', attendees: ['arjun'],
        })
    })

    it('opens empty with no words', () => {
        expect(eventDraftFromCommand('', 'arjun', NOW)).toMatchObject({ title: '', startDate: '2026-12-09', startTime: '16:00' })
    })
})

describe('isCardMessage', () => {
    it('knows the cards', () => {
        expect(isCardMessage(msg({}))).toBe(false)
        expect(isCardMessage(msg({ calendarEntry: {} as spaces.CalendarEntry }))).toBe(true)
        expect(isCardMessage(msg({ task: {} as spaces.Task }))).toBe(true)
    })
})
