import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { captureToDailyNote, openDailyNote } from './daily-note'

// Today's note from the renderer (2026-12-23, sprint B5).
const invoke = vi.fn<(channel: string, args?: unknown) => Promise<unknown>>(async (channel) => ({ path: `knowledge/Notes/Daily/2026-12-23.md`, created: channel === 'knowledge:dailyNote' }))
beforeEach(() => {
    invoke.mockClear()
    vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => vi.unstubAllGlobals())

// 23:30 local: the user's day, whatever UTC says.
const late = new Date(2026, 11, 23, 23, 30)
const TODAY = 'knowledge/Notes/Daily/2026-12-23.md'

describe('openDailyNote', () => {
    it('asks main for the local day’s note and gives its path', async () => {
        expect(await openDailyNote(late)).toBe(TODAY)
        expect(invoke).toHaveBeenCalledWith('knowledge:dailyNote', { date: '2026-12-23' })
    })

    it('gives null when main fails', async () => {
        invoke.mockRejectedValueOnce(new Error('disk full'))
        expect(await openDailyNote(late)).toBeNull()
    })
})

describe('captureToDailyNote', () => {
    it('has main append when today’s note is not the one open', async () => {
        const apply = vi.fn()
        expect(await captureToDailyNote('call Sam', { path: 'knowledge/Other.md', content: 'x', apply }, late)).toBe(true)
        expect(invoke).toHaveBeenCalledWith('knowledge:captureDaily', { date: '2026-12-23', text: 'call Sam', time: '23:30' })
        expect(apply).not.toHaveBeenCalled()
        await captureToDailyNote('again', null, late)
        expect(invoke).toHaveBeenCalledTimes(2)
    })

    it('goes into the editor, unsaved typing and all, when today’s note is open', async () => {
        const apply = vi.fn()
        const content = '# Wednesday, December 23, 2026\n\nhalf a thought, not saved yet'
        expect(await captureToDailyNote('call Sam', { path: TODAY, content, apply }, late)).toBe(true)
        expect(apply).toHaveBeenCalledWith(`${content}\n\n- 23:30 call Sam\n`)
        expect(invoke).not.toHaveBeenCalled()
    })

    it('adds nothing for blank text, and says when main fails', async () => {
        expect(await captureToDailyNote('  \n', null, late)).toBe(false)
        expect(invoke).not.toHaveBeenCalled()
        invoke.mockRejectedValueOnce(new Error('disk full'))
        expect(await captureToDailyNote('x', null, late)).toBe(false)
    })
})
