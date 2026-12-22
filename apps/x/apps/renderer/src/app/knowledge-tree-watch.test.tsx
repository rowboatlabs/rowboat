import { act, cleanup, render, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Some modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => [], on: () => () => {}, send: () => {} } })

import { TREE_EVENT_BATCH_MS, useKnowledgeTree, type TreeNode } from './use-knowledge-tree'
import { BasesView } from '@/components/bases-view'
import { DEFAULT_BASE_CONFIG } from '@/components/bases-view'

// The watcher and the Brain (2026-12-22, sprint B2): a sync burst outside the
// tree costs no IPC at all; a note's edit costs one stat, not a re-read of
// knowledge/; Bases re-reads only the note that changed.

const entries = [
  { name: 'People', path: 'knowledge/People', kind: 'dir', stat: { size: 0, mtimeMs: 1 } },
  { name: 'Ana.md', path: 'knowledge/People/Ana.md', kind: 'file', stat: { size: 1, mtimeMs: 1 } },
  { name: 'Bo.md', path: 'knowledge/People/Bo.md', kind: 'file', stat: { size: 1, mtimeMs: 1 } },
]
const invoke = vi.fn(async (channel: string, args: { path: string }): Promise<unknown> => {
  if (channel === 'workspace:readdir') return args.path === 'knowledge' ? entries : []
  if (channel === 'workspace:stat') return { kind: 'file', size: 2, mtimeMs: 50 }
  if (channel === 'workspace:readFile') return { data: `---\ntype: person\n---\n# ${args.path}` }
  return null
})
beforeEach(() => {
  invoke.mockClear()
  ;(globalThis as { ipc?: unknown }).ipc = { invoke, on: () => () => {}, send: () => {} }
})
afterEach(() => { cleanup() })

const calls = (channel: string) => invoke.mock.calls.filter(([c]) => c === channel).map(([, a]) => a.path)
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, TREE_EVENT_BATCH_MS * 3)) })

describe('the Brain tree under the watcher', () => {
  it('a mail and calendar sync burst makes no IPC call and keeps the tree as it was', async () => {
    const { result } = renderHook(() => useKnowledgeTree({ selectedPath: null }))
    await waitFor(() => expect(result.current.tree).toHaveLength(1))
    const before = result.current.tree
    invoke.mockClear()
    act(() => {
      for (let i = 0; i < 200; i++) result.current.applyWorkspaceChange({ type: 'created', path: `gmail_sync/t${i}.md` })
      result.current.applyWorkspaceChange({ type: 'bulkChanged', paths: ['calendar_sync/a.json', 'bg-tasks/x/run.md'] })
    })
    await settle()
    expect(invoke).not.toHaveBeenCalled()
    expect(result.current.tree).toBe(before)
  })

  it('a note edit stats that note once and never re-reads knowledge/', async () => {
    const { result } = renderHook(() => useKnowledgeTree({ selectedPath: null }))
    await waitFor(() => expect(result.current.tree).toHaveLength(1))
    const bo = result.current.tree[0].children![1]
    invoke.mockClear()
    act(() => {
      // An editor's save often fires twice; one batch, one stat.
      result.current.applyWorkspaceChange({ type: 'changed', path: 'knowledge/People/Ana.md' })
      result.current.applyWorkspaceChange({ type: 'changed', path: 'knowledge/People/Ana.md' })
    })
    await settle()
    expect(calls('workspace:stat')).toEqual(['knowledge/People/Ana.md'])
    expect(calls('workspace:readdir')).toEqual([])
    expect(result.current.tree[0].children![0].stat?.mtimeMs).toBe(50)
    expect(result.current.tree[0].children![1]).toBe(bo)
  })
})

describe('Bases under the watcher', () => {
  const tree = (anaMtime: number): TreeNode[] => [{
    name: 'People', path: 'knowledge/People', kind: 'dir', children: [
      { name: 'Ana.md', path: 'knowledge/People/Ana.md', kind: 'file', stat: { size: 1, mtimeMs: anaMtime } },
      { name: 'Bo.md', path: 'knowledge/People/Bo.md', kind: 'file', stat: { size: 1, mtimeMs: 1 } },
    ],
  }]
  const view = (t: TreeNode[]) => <BasesView tree={t} onSelectNote={() => {}} config={DEFAULT_BASE_CONFIG} onConfigChange={() => {}} isDefaultBase />

  it('reads every note once, then only the one whose mtime moved', async () => {
    const { rerender } = render(view(tree(1)))
    await waitFor(() => expect(calls('workspace:readFile').sort()).toEqual(['knowledge/People/Ana.md', 'knowledge/People/Bo.md']))
    invoke.mockClear()
    rerender(view(tree(1)))
    await settle()
    expect(calls('workspace:readFile')).toEqual([])
    rerender(view(tree(2)))
    await waitFor(() => expect(calls('workspace:readFile')).toEqual(['knowledge/People/Ana.md']))
  })
})
