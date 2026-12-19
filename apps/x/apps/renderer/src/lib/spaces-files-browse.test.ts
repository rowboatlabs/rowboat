import { act, renderHook } from '@testing-library/react'
import { beforeEach, describe, expect, it } from 'vitest'
import { resetFilesSidebar, useFilesSidebarCollapsed } from './spaces-files-browse'

// File mode's tree folds away, and stays folded across reloads (2026-12-17, plans/files-view-two-modes.md).
beforeEach(() => { window.localStorage.clear(); resetFilesSidebar() })

describe('the File mode sidebar', () => {
    it('starts open, and remembers being folded', () => {
        const { result } = renderHook(() => useFilesSidebarCollapsed())
        expect(result.current[0]).toBe(false)
        act(() => result.current[1](true))
        expect(result.current[0]).toBe(true)
        expect(window.localStorage.getItem('spaces:filesSidebarCollapsed')).toBe('1')
        // A reload: nothing in memory, the choice read back from storage.
        resetFilesSidebar()
        expect(renderHook(() => useFilesSidebarCollapsed()).result.current[0]).toBe(true)
    })
})
