import { beforeEach, describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { muteSession, splitMuted } from './spaces-session-mute'

const listing = (id: string, unreadMentions = 0) => ({ spaceId: 'S', root: { id }, unreadMentions }) as unknown as spaces.ThreadListing

describe('session mutes', () => {
    beforeEach(() => window.localStorage.clear())

    it('a muted session leaves the list', () => {
        muteSession('o1', listing('a'))
        const { shown, muted } = splitMuted('o1', [listing('a'), listing('b')], { 'S/a': 0 })
        expect(shown.map((t) => t.root.id)).toEqual(['b'])
        expect(muted.map((t) => t.root.id)).toEqual(['a'])
    })
    it('a new mention brings it back', () => {
        const { shown, muted } = splitMuted('o2', [listing('a', 1)], { 'S/a': 0 })
        expect(shown.map((t) => t.root.id)).toEqual(['a'])
        expect(muted).toEqual([])
    })
    it('mentions already there when muted do not', () => {
        const { shown } = splitMuted('o3', [listing('a', 2)], { 'S/a': 2 })
        expect(shown).toEqual([])
    })
})
