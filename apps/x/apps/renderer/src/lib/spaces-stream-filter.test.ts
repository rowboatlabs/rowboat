import { describe, expect, it } from 'vitest'
import { filterStream } from './spaces-stream-filter'

const msg = (id: string, author: string, extra: { session?: { title: string }; threadRoot?: string } = {}) =>
    ({ id, author: { memberId: author, actingMode: 'direct' as const }, ...extra })

describe('filterStream', () => {
    const plain = msg('a', 'me')
    const mineStarted = msg('b', 'me', { session: { title: 'Mine' } })
    const theirs = msg('c', 'them', { session: { title: 'Theirs' } })
    const followed = msg('d', 'them', { session: { title: 'Followed' } })
    const reply = msg('e', 'them', { threadRoot: 'b' })
    const all = [plain, mineStarted, theirs, followed, reply]
    const byId = new Map(all.map((m) => [m.id, m]))
    const opts = { selfMemberId: 'me', myThreadIds: new Set(['d']), rootOf: (id: string) => byId.get(id) }

    it('Everything keeps every message', () => {
        expect(filterStream(all, 'all', opts)).toEqual(all)
    })
    it('All sessions keeps session roots and their replies', () => {
        expect(filterStream(all, 'sessions', opts).map((m) => m.id)).toEqual(['b', 'c', 'd', 'e'])
    })
    it('My sessions keeps the ones you started or are in', () => {
        expect(filterStream(all, 'mine', opts).map((m) => m.id)).toEqual(['b', 'd', 'e'])
    })
})
