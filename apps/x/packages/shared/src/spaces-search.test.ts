import type { ThreadSearchHit } from '@rowboat/spaces-protocol'
import { describe, expect, it } from 'vitest'
import { dropCutEdges, firstLineName, hitDay, parseSearchQuery, plainMarkdown, searchText, searchable, threadName, threadResultKind } from './spaces-search.js'

// The excerpts below are the ones that made results unreadable (2026-12-11, "search" in rowboat).

const names = new Map([['01M0HWBJQVG69P74DFYMCJWDB7', 'Ramnique Singh']])

describe('dropCutEdges', () => {
    it('drops the tail of a mention token the cut went through', () => {
        expect(dropCutEdges('…:01M0HWBJQVG69P74DFYMCJWDB7) did you make the change')).toBe('…did you make the change')
        expect(dropCutEdges('…nique Singh](#member:01M0HWBJQVG69P74DFYMCJWDB7) did you')).toBe('…did you')
    })
    it('drops a word cut through at either end, and keeps whole ones', () => {
        expect(dropCutEdges('…ull/1496) — Let the space agent wake')).toBe('…— Let the space agent wake')
        expect(dropCutEdges('…TC Oct 28, about 25h ago')).toBe('…Oct 28, about 25h ago')
        expect(dropCutEdges('the calendar day. Please add your upd…')).toBe('the calendar day. Please add your…')
        expect(dropCutEdges('… the calendar')).toBe('…the calendar')
        expect(dropCutEdges('no cuts here')).toBe('no cuts here')
    })
    it('drops the head of a token cut at the end', () => {
        expect(dropCutEdges('ask [@Ramnique Si…')).toBe('ask…')
    })
})

describe('plainMarkdown', () => {
    it('reads marks, code and links as their words', () => {
        expect(plainMarkdown('**Works today** - Once, at a `time`')).toBe('Works today - Once, at a time')
        expect(plainMarkdown('see [#1610](https://github.com/rowboatlabs/rowboat/pull/1610) now')).toBe('see #1610 now')
        expect(plainMarkdown('in **standup 2026-10-29**')).toBe('in standup 2026-10-29')
    })
    it('shortens bare links', () => {
        expect(plainMarkdown('https://github.com/rowboatlabs/rowboat/pull/1610')).toBe('github.com/…/pull/1610')
    })
    it('reads a table as its cells', () => {
        expect(plainMarkdown('| [#1610](https://x.y/1) | Calendar: a calmer month view | `replicas-connector[bot]` | | [#1609](https://x.y/2) | Spaces |'))
            .toBe('#1610 · Calendar: a calmer month view · replicas-connector[bot] · #1609 · Spaces')
        expect(plainMarkdown('| PR | Title |\n|---|---|\n| #1 | Fix |')).toBe('PR · Title · #1 · Fix')
    })
    it('leaves snake_case and lone asterisks alone', () => {
        expect(plainMarkdown('search_space takes 2 * 3 items')).toBe('search_space takes 2 * 3 items')
    })
})

describe('searchText and firstLineName', () => {
    it('cleans a snippet end to end, mentions as names', () => {
        expect(searchText('…:01M0HWBJQVG69P74DFYMCJWDB7) did you make the change to the **calendar view**', names, new Map()))
            .toBe('…did you make the change to the calendar view')
        expect(searchText('[@Ramnique Singh](#member:01M0HWBJQVG69P74DFYMCJWDB7) can you look?', names, new Map())).toBe('@Ramnique Singh can you look?')
    })
    it('names a thread by its first line, as words', () => {
        expect(firstLineName('**standup 2026-10-29**\nrest', names, new Map())).toBe('standup 2026-10-29')
    })
})

describe('the query', () => {
    it('splits words from filters', () => {
        expect(parseSearchQuery('Budget from:me has:link')).toEqual({ terms: ['budget'], filtered: true })
        expect(parseSearchQuery('from:')).toEqual({ terms: ['from:'], filtered: false })
    })
    it('asks the org for two characters, or a filter alone', () => {
        expect(searchable('a')).toBe(false)
        expect(searchable('ab')).toBe(true)
        expect(searchable('  ')).toBe(false)
        expect(searchable('from:me')).toBe(true)
    })
})

describe('conversations', () => {
    const hit = { spaceId: 's1', messageId: 'm2', threadRootId: 'm1', author: { memberId: 'u1' }, snippet: 'x', postedAt: '2026-12-11T10:00:00.000Z', offset: 2 } as unknown as NonNullable<ThreadSearchHit['hit']>
    const thread = (over: Partial<ThreadSearchHit>): ThreadSearchHit =>
        ({ spaceId: 's1', threadRootId: 'm1', titleMatch: false, replyCount: 3, matches: 1, at: '2026-12-11T10:00:00.000Z', ...over })
    it('names a thread by its title, else its first line', () => {
        expect(threadName(thread({ title: '**Search** plan' }), names)).toBe('Search plan')
        expect(threadName(thread({ rootText: '\n[@Ramnique Singh](#member:01M0HWBJQVG69P74DFYMCJWDB7) the plan\nmore' }), names)).toBe('@Ramnique Singh the plan')
        expect(threadName(thread({}), names)).toBe('A deleted message')
    })
    it('says what leads a result', () => {
        expect(threadResultKind(thread({ titleMatch: true, matches: 0 }))).toBe('named')
        expect(threadResultKind(thread({ hit, replyCount: 0 }))).toBe('lone')
        expect(threadResultKind(thread({ hit, replyCount: 0, title: 'Standup' }))).toBe('thread')
        expect(threadResultKind(thread({ hit, replyCount: 4 }))).toBe('thread')
    })
    it('dates a hit as Slack does', () => {
        const now = new Date(2026, 11, 12, 15)
        expect(hitDay(new Date(2026, 11, 12, 9).toISOString(), now)).toBe('Today')
        expect(hitDay(new Date(2026, 11, 11, 23).toISOString(), now)).toBe('Yesterday')
        expect(hitDay(new Date(2025, 11, 3).toISOString(), now)).toMatch(/2025/)
        expect(hitDay('not a date', now)).toBe('')
    })
})
