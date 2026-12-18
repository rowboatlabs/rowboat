import { beforeEach, describe, expect, it } from 'vitest'
import { notePlaceVisit, railOfPlace, recentPlaces, resetRecentPlacesForTest } from './spaces-recents'

describe('recent places', () => {
    beforeEach(() => {
        window.localStorage.clear()
        resetRecentPlacesForTest()
    })

    it('lists places newest first, one row per place', () => {
        notePlaceVisit('o', 'general', { kind: 'general' }, 1)
        notePlaceVisit('o', 'general', { kind: 'thread', rootMessageId: 'm1' }, 2)
        notePlaceVisit('o', 'design', { kind: 'file', assetId: 'a1' }, 3)
        notePlaceVisit('o', 'general', { kind: 'files' }, 4)
        expect(recentPlaces('o').map((p) => [p.kind, p.spaceId, p.at])).toEqual([
            ['space', 'general', 4],
            ['file', 'design', 3],
            ['thread', 'general', 2],
        ])
    })

    it('a thread opened beside its list or alone is the same thread', () => {
        notePlaceVisit('o', 's', { kind: 'thread', rootMessageId: 'm1', focus: true }, 1)
        notePlaceVisit('o', 's', { kind: 'discussions', rootMessageId: 'm1' }, 2)
        expect(recentPlaces('o')).toHaveLength(1)
        expect(railOfPlace(recentPlaces('o')[0]!)).toEqual({ kind: 'thread', rootMessageId: 'm1' })
    })

    it('keeps each org apart and outlives a relaunch', () => {
        notePlaceVisit('o', 's', { kind: 'whiteboard', assetId: 'b' }, 1)
        notePlaceVisit('p', 's', { kind: 'general' }, 2)
        resetRecentPlacesForTest()
        expect(recentPlaces('o').map((p) => railOfPlace(p))).toEqual([{ kind: 'whiteboard', assetId: 'b' }])
        expect(recentPlaces('p')).toHaveLength(1)
    })

    it('caps an org at thirty without touching another', () => {
        notePlaceVisit('p', 's', { kind: 'general' }, 0)
        for (let i = 1; i <= 40; i++) notePlaceVisit('o', `s${i}`, { kind: 'general' }, i)
        expect(recentPlaces('o')).toHaveLength(30)
        expect(recentPlaces('o')[0]!.spaceId).toBe('s40')
        expect(recentPlaces('p')).toHaveLength(1)
    })
})
