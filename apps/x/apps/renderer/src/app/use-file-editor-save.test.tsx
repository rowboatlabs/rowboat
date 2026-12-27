import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { useRef, useState } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => [], on: () => () => {}, send: () => {} } })
vi.mock('@/lib/analytics', () => ({ noteEdited: vi.fn() }))
// It imports .css from node_modules, which vitest leaves to Node.
vi.mock('react-tweet', () => ({ Tweet: () => null }))

import { MarkdownEditor } from '@/components/markdown-editor'
import { useFileEditor } from './use-file-editor'

// Saving a note never loses what someone else wrote to it (2026-12-27, safe
// note saves). The disk below keeps the etag promise core's writeFile makes.

const NOTE = 'knowledge/Lease.md'
const OTHER = 'knowledge/Other.md'

let disk: Map<string, { data: string; rev: number }>
let rev = 0
let listeners: Array<(event: unknown) => unknown>
/** Runs once, just before the next write reaches the disk. */
let beforeWrite: (() => unknown) | null

const put = (path: string, data: string) => { disk.set(path, { data, rev: ++rev }) }
const text = (path = NOTE) => disk.get(path)?.data
const etag = (path: string) => `${disk.get(path)!.data.length}:${disk.get(path)!.rev}`

const invoke = vi.fn(async (channel: string, args: { path: string; data: string; from: string; to: string; opts?: { expectedEtag?: string } }): Promise<unknown> => {
  if (channel === 'workspace:readFile') {
    if (!disk.has(args.path)) throw new Error('ENOENT: no such file or directory')
    return { data: text(args.path), etag: etag(args.path) }
  }
  if (channel === 'workspace:exists') return { exists: disk.has(args.path) }
  if (channel === 'workspace:rename') {
    disk.set(args.to, disk.get(args.from)!)
    disk.delete(args.from)
    return { ok: true }
  }
  if (channel === 'workspace:writeFile') {
    const hook = beforeWrite
    beforeWrite = null
    await hook?.()
    const expected = args.opts?.expectedEtag
    if (expected && !disk.has(args.path)) throw new Error('File no longer exists (ETag mismatch)')
    if (expected && etag(args.path) !== expected) throw new Error('File was modified (ETag mismatch)')
    put(args.path, args.data)
    return { path: args.path, etag: etag(args.path) }
  }
  return null
})

/** Someone else writes the note, and the watcher says so. */
const outsideWrite = (path: string, data: string) => act(async () => {
  put(path, data)
  for (const listener of listeners) await listener({ type: 'changed', path })
})
const pause = (ms: number) => act(async () => { await new Promise((r) => setTimeout(r, ms)) })
const AUTOSAVE = 900

beforeEach(() => {
  disk = new Map()
  listeners = []
  beforeWrite = null
  invoke.mockClear()
  ;(globalThis as { ipc?: unknown }).ipc = {
    invoke,
    on: (_: string, listener: (event: unknown) => unknown) => { listeners.push(listener); return () => { listeners = listeners.filter((l) => l !== listener) } },
    send: () => {},
  }
})
afterEach(() => { cleanup() })

const noop = () => {}
const load = async () => {}
const confirm = async () => true

function useOpenFile(path: string) {
  const [selectedPath, setSelectedPath] = useState<string | null>(path)
  const selectedPathRef = useRef<string | null>(selectedPath)
  const historyRef = useRef({ back: [], forward: [] })
  const editor = useFileEditor({
    selectedPath, selectedPathRef, setSelectedPath, setPage: noop, setOpenFilePaths: noop, setHistory: noop, historyRef,
    confirm, applyWorkspaceChange: noop, loadBackgroundTasks: load, loadBgTaskSummaries: load,
  })
  return { ...editor, selectedPath, setSelectedPath }
}

async function open(path = NOTE) {
  const view = renderHook(() => useOpenFile(path))
  await waitFor(() => expect(view.result.current.editorPathRef.current).toBe(path))
  const type = (body: string, at = path) => act(() => { view.result.current.handleEditorChange(at, body) })
  return { ...view, type }
}

describe('a note changed on disk while it has unsaved edits', () => {
  it('autosave keeps the other writer\'s lines and the user\'s', async () => {
    put(NOTE, '# Lease\n\nCall Sam.\n\nNotes.')
    const { type, result } = await open()
    type('# Lease\n\nCall Sam today.\n\nNotes.')
    await outsideWrite(NOTE, '# Lease\n\nCall Sam.\n\nNotes.\n\nFrom the agent.')
    await pause(AUTOSAVE)
    expect(text()).toBe('# Lease\n\nCall Sam today.\n\nNotes.\n\nFrom the agent.')
    expect(result.current.editorContent).toBe(text())
  })

  it('saving on a tab switch keeps both too', async () => {
    put(NOTE, '# Lease\n\nCall Sam.\n\nNotes.')
    const { type, result } = await open()
    type('# Lease\n\nCall Sam today.\n\nNotes.')
    await outsideWrite(NOTE, '# Lease\n\nCall Sam.\n\nNotes.\n\nFrom the agent.')
    await act(() => result.current.saveTabMarkdown([NOTE]))
    expect(text()).toBe('# Lease\n\nCall Sam today.\n\nNotes.\n\nFrom the agent.')
  })

  it('keeps the user\'s version of a line both changed', async () => {
    put(NOTE, 'one\n\ntwo\n\nthree')
    const { type } = await open()
    type('one\n\ntwo, by me\n\nthree')
    await outsideWrite(NOTE, 'one\n\ntwo, by the agent\n\nthree, by the agent')
    await pause(AUTOSAVE)
    expect(text()).toBe('one\n\ntwo, by me\n\nthree, by the agent')
  })

  it('keeps what is typed while the merging save runs', async () => {
    put(NOTE, 'one\n\ntwo')
    const { type, result } = await open()
    type('one!\n\ntwo')
    // The file changes, and the user types on, as the save reaches the disk.
    beforeWrite = () => { put(NOTE, 'one\n\ntwo\n\nagent'); type('one!!\n\ntwo') }
    await pause(AUTOSAVE)
    expect(result.current.editorContent).toBe('one!!\n\ntwo\n\nagent')
    await pause(AUTOSAVE)
    expect(text()).toBe('one!!\n\ntwo\n\nagent')
  })

  it('two saves at once do not merge with each other', async () => {
    put(NOTE, 'one')
    const { type, result } = await open()
    type('one\n\ndraft')
    let first!: Promise<void>
    act(() => { first = result.current.saveTabMarkdown([NOTE]) })
    // Deleted again before the first save lands: it must stay deleted.
    type('one, changed')
    await act(async () => { await Promise.all([first, result.current.saveTabMarkdown([NOTE])]) })
    expect(text()).toBe('one, changed')
  })

  it('a property edit keeps the other writer\'s lines, and theirs the property', async () => {
    put(NOTE, '---\ntype: person\nlive_note: true\n---\nbody')
    const { result } = await open()
    put(NOTE, '---\ntype: person\nlive_note: false\n---\nbody\n\nagent') // The watcher has not said so yet.
    await act(() => result.current.saveFrontmatter(NOTE, '---\ntype: company\nlive_note: true\n---'))
    expect(text()).toBe('---\ntype: company\nlive_note: false\n---\nbody\n\nagent')
    expect(result.current.editorContent).toBe('body\n\nagent')
    expect(result.current.frontmatterByPathRef.current.get(NOTE)).toBe('---\ntype: company\nlive_note: false\n---')
  })

  it('an untitled note renamed by its save still merges', async () => {
    put('knowledge/untitled.md', '# \n\nbody')
    const { type, result } = await open('knowledge/untitled.md')
    type('# Plan\n\nbody')
    result.current.untitledRenameReadyPathsRef.current.add('knowledge/untitled.md')
    beforeWrite = () => { put('knowledge/Plan.md', '# \n\nbody\n\nagent') }
    await pause(AUTOSAVE)
    expect([...disk.keys()]).toEqual(['knowledge/Plan.md'])
    expect(text('knowledge/Plan.md')).toBe('# Plan\n\nbody\n\nagent')
    expect(result.current.selectedPath).toBe('knowledge/Plan.md')
    expect(result.current.editorContent).toBe('# Plan\n\nbody\n\nagent')
  })
})

describe('a note nobody else touched', () => {
  it('saves once per pause, each save guarded by the one before', async () => {
    put(NOTE, 'one')
    const { type } = await open()
    for (const body of ['one two', 'one two three']) {
      type(body)
      await pause(AUTOSAVE)
      expect(text()).toBe(body)
    }
    const writes = invoke.mock.calls.filter(([channel]) => channel === 'workspace:writeFile')
    expect(writes).toHaveLength(2)
    expect(writes.every(([, args]) => args.opts?.expectedEtag)).toBe(true)
    expect(invoke.mock.calls.filter(([channel]) => channel === 'workspace:readFile')).toHaveLength(1)
  })

  it('comes back with its unsaved text if its file was deleted', async () => {
    put(NOTE, 'one')
    const { type } = await open()
    type('one two')
    disk.delete(NOTE)
    await pause(AUTOSAVE)
    expect(text()).toBe('one two')
  })

  it('stays deleted when the user deleted it from the Brain', async () => {
    put(NOTE, 'one')
    put(OTHER, 'other')
    const { type, result } = await open()
    type('one two')
    disk.delete(NOTE)
    act(() => { result.current.dropEditorState(NOTE); result.current.setSelectedPath(OTHER) })
    await pause(AUTOSAVE)
    expect(disk.has(NOTE)).toBe(false)
    expect(text(OTHER)).toBe('other')
  })
})

describe('the note on screen', () => {
  function OpenNote() {
    const file = useOpenFile(NOTE)
    return <MarkdownEditor content={file.editorContentByPath[NOTE] ?? ''} onChange={(markdown) => file.handleEditorChange(NOTE, markdown)} />
  }

  it('shows the merged lines, and typing goes on where it was', async () => {
    put(NOTE, '# Lease\n\nCall Sam\n\nEnd\n')
    const { container } = render(<OpenNote />)
    await waitFor(() => expect(container.textContent).toContain('Call Sam'))
    const { editor } = container.querySelector('.ProseMirror') as unknown as { editor: Editor }
    const type = (added: string) => act(() => { editor.view.dispatch(editor.state.tr.insertText(added)) })
    act(() => {
      editor.state.doc.descendants((node, pos) => { if (node.text === 'Call Sam') editor.commands.setTextSelection(pos + node.nodeSize) })
    })
    type(' to')
    await outsideWrite(NOTE, '# Lease\n\nAgent, above\n\nCall Sam\n\nEnd\n\nAgent, below\n')
    await pause(AUTOSAVE)
    expect(container.textContent).toContain('Agent, above')
    type('day')
    await pause(AUTOSAVE)
    expect(text()).toBe('# Lease\n\nAgent, above\n\nCall Sam today\n\nEnd\n\nAgent, below')
  })
})
