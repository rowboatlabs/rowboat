import { beforeEach, describe, expect, it } from 'vitest'
import { navPosition, pushEntry, replaceEntry } from './nav-history'

describe('web nav history', () => {
    beforeEach(() => {
        sessionStorage.clear()
        window.history.replaceState(null, '', '/')
    })

    it('where the tab arrived, there is nowhere to go', () => {
        expect(navPosition()).toEqual({ canBack: false, canForward: false })
    })

    it('a push can go back; a replace keeps the position', () => {
        pushEntry(null, '/o/s/a')
        expect(navPosition()).toEqual({ canBack: true, canForward: false })
        replaceEntry({ rail: { kind: 'general' } }, '/o/s/b')
        expect(navPosition()).toEqual({ canBack: true, canForward: false })
        expect(window.location.pathname).toBe('/o/s/b')
    })

    it('stepping back can go forward, and a new push drops it', () => {
        pushEntry(null, '/a')
        pushEntry(null, '/b')
        // What popstate leaves: the earlier entry's state.
        window.history.replaceState({ navIndex: 1 }, '', '/a')
        expect(navPosition()).toEqual({ canBack: true, canForward: true })
        pushEntry(null, '/c')
        expect(navPosition()).toEqual({ canBack: true, canForward: false })
    })
})
