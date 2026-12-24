import { act, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { noteDraftWritten, spacesWithDrafts, useSpacesWithDrafts } from './spaces-rail-drafts'

afterEach(() => window.localStorage.clear())

// 2026-12-24, plans/spaces-rail-draft-indicator.md.
describe('spacesWithDrafts', () => {
    it('finds stream and thread drafts per space, in this org only', () => {
        localStorage.setItem('spaces:draft:org1/spA', 'half a message')
        localStorage.setItem('spaces:draft:org1/spB/root1', 'a reply')
        localStorage.setItem('spaces:draft:org2/spC', 'other org')
        localStorage.setItem('spaces:picks:org1/spD', '{}')
        expect([...spacesWithDrafts('org1')].sort()).toEqual(['spA', 'spB'])
    })

    it('ignores blank drafts', () => {
        localStorage.setItem('spaces:draft:org1/spA', '  \n')
        expect(spacesWithDrafts('org1').size).toBe(0)
    })
})

describe('useSpacesWithDrafts', () => {
    it('follows writes announced by the composer, and keeps the same set while nothing changes', () => {
        const { result } = renderHook(() => useSpacesWithDrafts('org1'))
        const empty = result.current
        expect(empty.size).toBe(0)
        act(() => { localStorage.setItem('spaces:draft:org1/spA', 'hi'); noteDraftWritten() })
        expect([...result.current]).toEqual(['spA'])
        const withA = result.current
        act(() => { localStorage.setItem('spaces:draft:org1/spA', 'hi there'); noteDraftWritten() })
        expect(result.current).toBe(withA)
        act(() => { localStorage.removeItem('spaces:draft:org1/spA'); noteDraftWritten() })
        expect(result.current.size).toBe(0)
    })
})
