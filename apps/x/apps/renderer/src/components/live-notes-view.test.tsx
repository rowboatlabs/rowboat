import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { LiveNotesView } from './live-notes-view'

// Live notes on the kit's list (2026-12-10, "pages look the same"): the
// table opened a note from its name alone; a row opens it from its button
// now, and its switch stays a switch.
const notes = [
    { path: 'knowledge/Projects/Theme rollout.md', createdAt: '2026-11-30T09:00:00Z', lastRunAt: null, isActive: true, objective: 'Keep the rollout status current.' },
    { path: 'knowledge/Companies/Acme.md', createdAt: '2026-12-04T09:00:00Z', lastRunAt: null, isActive: false, objective: 'Track Acme news.' },
]
const invoke = vi.fn(async (channel: string, args?: unknown) => {
    if (channel === 'live-note:listNotes') return { notes }
    if (channel === 'live-note:setActive') return { success: true, live: { ...(args as object), objective: '' } }
    return {}
})
beforeEach(() => {
    invoke.mockClear()
    vi.stubGlobal('ipc', { invoke, on: () => () => {}, send: () => {} })
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('the Live notes list', () => {
    it('opens a note from its row, and toggles one without opening it', async () => {
        const onOpenNote = vi.fn()
        render(<LiveNotesView onOpenNote={onOpenNote} onAddNewLiveNote={() => {}} />)
        const list = await screen.findByRole('list', { name: 'Live notes' })
        expect(within(list).getAllByRole('listitem')).toHaveLength(2)

        fireEvent.click(within(list).getByRole('button', { name: 'Theme rollout' }))
        expect(onOpenNote).toHaveBeenCalledWith('knowledge/Projects/Theme rollout.md')

        fireEvent.click(within(list).getByRole('switch', { name: 'Live: Acme' }))
        await waitFor(() => expect(invoke).toHaveBeenCalledWith('live-note:setActive', { filePath: 'Companies/Acme.md', active: true }))
        expect(onOpenNote).toHaveBeenCalledTimes(1)
    })
})
