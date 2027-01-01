import { describe, expect, it, vi } from 'vitest'
import { act, renderHook, waitFor } from '@testing-library/react'
import { parseNote, type NoteIndexCursor, type NoteIndexDelta } from '@x/shared/dist/note-index.js'
import { createNoteIndexStore, type NoteIndexIpc } from './note-index-store'
import { useGraphData } from '@/app/use-graph-data'

/** A fake main: answers knowledge:noteIndex from a script of deltas and lets the test push changes. */
function fakeMain() {
    let push: ((c: NoteIndexCursor) => void) | null = null
    const asked: (NoteIndexCursor | null | undefined)[] = []
    const replies: NoteIndexDelta[] = []
    const ipc: NoteIndexIpc = {
        invoke: vi.fn(async (_channel, args) => {
            asked.push(args.since)
            const next = replies.shift()
            if (!next) throw new Error('no reply scripted')
            return next
        }),
        on: (_channel, handler) => {
            push = handler
            return () => {}
        },
    }
    return { ipc, asked, replies, push: (c: NoteIndexCursor) => push?.(c) }
}

const n = (path: string, content = '') => parseNote(path, content, 1)
const delta = (version: number, over: Partial<NoteIndexDelta> = {}): NoteIndexDelta =>
    ({ epoch: 'e1', version, full: false, notes: [], removed: [], ...over })

describe('note index store', () => {
    it('pulls the whole index once, then only deltas since its cursor', async () => {
        const main = fakeMain()
        main.replies.push(delta(2, { full: true, notes: [n('knowledge/A.md'), n('knowledge/B.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        const seen = vi.fn()
        store.subscribe(seen)
        await waitFor(() => expect(store.getSnapshot().ready).toBe(true))
        expect([...store.getSnapshot().notes.keys()]).toEqual(['knowledge/A.md', 'knowledge/B.md'])
        expect(main.asked).toEqual([null])

        const before = store.getSnapshot()
        main.replies.push(delta(4, { notes: [n('knowledge/C.md', '# Sea')], removed: ['knowledge/A.md'] }))
        main.push({ epoch: 'e1', version: 4 })
        await waitFor(() => expect(store.getSnapshot().version).toBe(4))
        expect(main.asked[1]).toEqual({ epoch: 'e1', version: 2 })
        expect([...store.getSnapshot().notes.keys()]).toEqual(['knowledge/B.md', 'knowledge/C.md'])
        expect(store.getSnapshot().notes.get('knowledge/C.md')?.title).toBe('Sea')
        expect(store.getSnapshot()).not.toBe(before)
        expect(before.notes.has('knowledge/A.md')).toBe(true)
    })

    it('ignores a push for the version it already holds, and keeps its snapshot for an empty delta', async () => {
        const main = fakeMain()
        main.replies.push(delta(1, { full: true, notes: [n('knowledge/A.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        store.subscribe(() => {})
        await waitFor(() => expect(store.getSnapshot().ready).toBe(true))
        main.push({ epoch: 'e1', version: 1 })
        expect(main.ipc.invoke).toHaveBeenCalledTimes(1)
        const held = store.getSnapshot()
        main.replies.push(delta(1))
        await store.pull()
        expect(store.getSnapshot()).toBe(held)
    })

    it('coalesces pushes that land while a read is in flight into one more read', async () => {
        const main = fakeMain()
        main.replies.push(delta(1, { full: true }), delta(3, { notes: [n('knowledge/Z.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        store.subscribe(() => {})
        main.push({ epoch: 'e1', version: 2 })
        main.push({ epoch: 'e1', version: 3 })
        await waitFor(() => expect(store.getSnapshot().version).toBe(3))
        expect(main.ipc.invoke).toHaveBeenCalledTimes(2)
    })

    it('honours a queued change even when the in-flight read fails', async () => {
        const main = fakeMain()
        vi.mocked(main.ipc.invoke).mockRejectedValueOnce(new Error('read failed'))
        main.replies.push(delta(3, { full: true, notes: [n('knowledge/New.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        try {
            store.subscribe(() => {})
            main.push({ epoch: 'e1', version: 2 })
            main.push({ epoch: 'e1', version: 3 })
            await waitFor(() => expect(store.getSnapshot().version).toBe(3))
            expect(main.ipc.invoke).toHaveBeenCalledTimes(2)
            expect(main.asked).toEqual([null])
        } finally {
            log.mockRestore()
        }
    })

    it('replaces everything on a full answer (main restarted)', async () => {
        const main = fakeMain()
        main.replies.push(delta(5, { full: true, notes: [n('knowledge/Old.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        store.subscribe(() => {})
        await waitFor(() => expect(store.getSnapshot().ready).toBe(true))
        main.replies.push({ epoch: 'e2', version: 1, full: true, notes: [n('knowledge/New.md')], removed: [] })
        main.push({ epoch: 'e2', version: 1 })
        await waitFor(() => expect([...store.getSnapshot().notes.keys()]).toEqual(['knowledge/New.md']))
    })

    it('does nothing without an ipc (web build, tests)', () => {
        const store = createNoteIndexStore(() => undefined)
        store.subscribe(() => {})
        expect(store.getSnapshot().ready).toBe(false)
    })
})

describe('useGraphData', () => {
    it('builds from the index without reading files, and keeps the same graph for a save that changes no link', async () => {
        const main = fakeMain()
        const paths = ['knowledge/A.md', 'knowledge/B.md']
        main.replies.push(delta(1, { full: true, notes: [n('knowledge/A.md', '[[B]]'), n('knowledge/B.md')] }))
        const store = createNoteIndexStore(() => main.ipc)
        const { result } = renderHook(() => useGraphData({
            isGraphOpen: true, isBrainGraphOpen: false, knowledgeFilePaths: paths, knowledgeFilePathsKey: paths.join('\n'), store,
        }))
        await waitFor(() => expect(result.current.graphStatus).toBe('ready'))
        expect(result.current.graphData.edges).toEqual([{ source: 'knowledge/A.md', target: 'knowledge/B.md' }])
        const first = result.current.graphData

        main.replies.push(delta(2, { notes: [n('knowledge/B.md', 'just prose')] }))
        await act(async () => { await store.pull() })
        expect(store.getSnapshot().version).toBe(2)
        expect(result.current.graphData).toBe(first)

        main.replies.push(delta(3, { notes: [n('knowledge/B.md', '# Beta')] }))
        await act(async () => { await store.pull() })
        expect(result.current.graphData).not.toBe(first)
        expect(result.current.graphData.nodes[1]?.label).toBe('Beta')
        expect(main.ipc.invoke).toHaveBeenCalledTimes(3)
    })

    it('stays idle while neither graph shows', () => {
        const store = createNoteIndexStore(() => undefined)
        const { result } = renderHook(() => useGraphData({
            isGraphOpen: false, isBrainGraphOpen: false, knowledgeFilePaths: [], knowledgeFilePathsKey: '', store,
        }))
        expect(result.current.graphStatus).toBe('idle')
    })
})
