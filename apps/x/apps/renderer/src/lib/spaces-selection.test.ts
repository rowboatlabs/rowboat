import { describe, expect, it } from 'vitest'
import { railKey, readRailSelection } from './spaces-selection'

describe('space collection navigation', () => {
    it.each(['files', 'discussions', 'settings', 'graph', 'calendar', 'tasks'] as const)('round-trips the %s destination through history', (kind) => {
        const restored = readRailSelection(JSON.parse(JSON.stringify({ kind })))
        expect(restored).toEqual({ kind })
        expect(railKey(restored)).toBe(kind)
        expect(railKey(restored)).not.toBe(railKey({ kind: 'general' }))
    })
    it('keeps the Files folder in history, one entry per folder (2026-12-17)', () => {
        const inQa = { kind: 'files', folder: 'plans/qa' } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(inQa)))).toEqual(inQa)
        expect(railKey(inQa)).not.toBe(railKey({ kind: 'files', folder: 'plans' }))
        expect(railKey(inQa)).not.toBe(railKey({ kind: 'files' }))
        expect(readRailSelection({ kind: 'files', folder: 7 })).toEqual({ kind: 'files' })
        // A file opened from Files stays in file mode through history and a reload.
        const inFiles = { kind: 'file', assetId: 'a1', inFiles: true } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(inFiles)))).toEqual(inFiles)
        expect(railKey(inFiles)).not.toBe(railKey({ kind: 'file', assetId: 'a1' }))
    })
    it('preserves the list and its selected thread in history', () => {
        const selected = { kind: 'discussions', rootMessageId: 'root-1' } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(selected)))).toEqual(selected)
        expect(railKey(selected)).not.toBe(railKey({ kind: 'discussions' }))
        expect(railKey(selected)).not.toBe(railKey({ kind: 'discussions', rootMessageId: 'root-2' }))
        expect(readRailSelection({ kind: 'discussions', rootMessageId: 42 })).toEqual({ kind: 'discussions' })
    })
    it('keeps a thread opened alone from the rail apart from one beside the stream (2026-12-07)', () => {
        const focused = { kind: 'thread', rootMessageId: 'root-1', focus: true } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(focused)))).toEqual(focused)
        expect(railKey(focused)).not.toBe(railKey({ kind: 'thread', rootMessageId: 'root-1' }))
        expect(readRailSelection({ kind: 'thread', rootMessageId: 'root-1', focus: 'yes' })).toEqual({ kind: 'thread', rootMessageId: 'root-1' })
    })
    it('keeps the event a calendar selection opens on, and drops one that is not an id', () => {
        const onEvent = { kind: 'calendar', entryId: 'entry-1' } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(onEvent)))).toEqual(onEvent)
        expect(railKey(onEvent)).not.toBe(railKey({ kind: 'calendar' }))
        expect(readRailSelection({ kind: 'calendar', entryId: 42 })).toEqual({ kind: 'calendar' })
    })
    it('keeps the task a tasks selection has open, and drops one that is not an id', () => {
        const onTask = { kind: 'tasks', taskId: 'task-1' } as const
        expect(readRailSelection(JSON.parse(JSON.stringify(onTask)))).toEqual(onTask)
        expect(railKey(onTask)).not.toBe(railKey({ kind: 'tasks' }))
        expect(railKey(onTask)).not.toBe(railKey({ kind: 'tasks', taskId: 'task-2' }))
        expect(readRailSelection({ kind: 'tasks', taskId: 42 })).toEqual({ kind: 'tasks' })
    })
    it('continues rejecting malformed asset selections', () => {
        expect(readRailSelection({ kind: 'file', path: 'README.md' })).toEqual({ kind: 'general' })
        expect(readRailSelection({ kind: 'whiteboard', assetId: '' })).toEqual({ kind: 'general' })
    })
})
