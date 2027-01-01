import { describe, expect, it, vi } from 'vitest'
import { applyTreePlan, FULL_RELOAD_THRESHOLD, inTree, planTreeUpdate, type TreeIO, type TreePlan, type WorkspaceChangeEvent } from './knowledge-tree-updates'
import type { TreeNode } from './use-knowledge-tree'

// The Brain's tree follows the watcher a branch at a time (sprint B2).

const changed = (path: string): WorkspaceChangeEvent => ({ type: 'changed', path })
const created = (path: string): WorkspaceChangeEvent => ({ type: 'created', path })
const deleted = (path: string): WorkspaceChangeEvent => ({ type: 'deleted', path })

describe('which events touch the tree', () => {
  it.each([
    'gmail_sync/18c3f.md', 'calendar_sync/ev1.json', 'bg-tasks/planner/run.md', 'todo.md', 'config/agent-schedule.json',
    'knowledge/.obsidian/workspace.json', 'knowledge/People/.ana.md.tmp', 'bases/nested/x.base', 'bases/notes.txt',
  ])('%s → none', (path) => {
    expect(inTree(path)).toBe(false)
    expect(planTreeUpdate([changed(path), created(path), deleted(path)])).toEqual({ kind: 'none' })
  })

  it('a whole sync burst outside the tree is nothing to do', () => {
    const burst: WorkspaceChangeEvent[] = Array.from({ length: 500 }, (_, i) => created(`gmail_sync/t${i}.md`))
    burst.push({ type: 'bulkChanged', paths: ['calendar_sync/a.json', 'calendar_sync/b.json'] })
    expect(planTreeUpdate(burst)).toEqual({ kind: 'none' })
  })

  it('a note edit refreshes its stat; a new one is read; a removal drops its node', () => {
    expect(planTreeUpdate([changed('knowledge/People/Ana.md')])).toMatchObject({ kind: 'patch', stats: ['knowledge/People/Ana.md'], reads: [], removals: [] })
    expect(planTreeUpdate([created('knowledge/People/Bo.md'), changed('knowledge/People/Bo.md')])).toMatchObject({ reads: ['knowledge/People/Bo.md'], stats: [] })
    expect(planTreeUpdate([deleted('knowledge/Topics')])).toMatchObject({ removals: ['knowledge/Topics'] })
  })

  it('a move out of the tree is a removal; into it, a read', () => {
    expect(planTreeUpdate([{ type: 'moved', from: 'knowledge/a.md', to: 'archive/a.md' }])).toMatchObject({ removals: ['knowledge/a.md'], reads: [] })
    expect(planTreeUpdate([{ type: 'moved', from: 'inbox/a.md', to: 'knowledge/Notes/a.md' }])).toMatchObject({ removals: [], reads: ['knowledge/Notes/a.md'] })
  })

  it('counts a new folder and its descendants as one recursive read', () => {
    const burst = Array.from({ length: FULL_RELOAD_THRESHOLD + 1 }, (_, i) => created(`knowledge/Import/Notes/${i}.md`))
    burst.push(created('knowledge/Import/Notes'), changed('knowledge/Import/a.md'), created('knowledge/Import'))
    burst.push(changed('knowledge/Imported/other.md'))
    expect(planTreeUpdate(burst)).toMatchObject({
      kind: 'patch', reads: ['knowledge/Import'], stats: ['knowledge/Imported/other.md'],
    })
  })

  it('reads Meetings and bases as branches, and the root or a big burst whole', () => {
    expect(planTreeUpdate([created('knowledge/Meetings/granola/2026/12/22/x.md')])).toMatchObject({ meetings: true, reads: [] })
    expect(planTreeUpdate([changed('knowledge/Meetings/rowboat/2026-12-22/m.md')])).toMatchObject({ meetings: false, stats: ['knowledge/Meetings/rowboat/2026-12-22/m.md'] })
    expect(planTreeUpdate([created('bases/Leads.base')])).toMatchObject({ bases: true })
    expect(planTreeUpdate([deleted('knowledge')])).toEqual({ kind: 'full' })
    const many = Array.from({ length: FULL_RELOAD_THRESHOLD + 1 }, (_, i) => created(`knowledge/Notes/n${i}.md`))
    expect(planTreeUpdate(many)).toEqual({ kind: 'full' })
  })
})

// ---- Applying a plan against a small tree and a fake disk.

const file = (path: string, mtimeMs = 1): TreeNode => ({ name: path.split('/').pop()!, path, kind: 'file', stat: { size: 1, mtimeMs } })
const dir = (path: string, children: TreeNode[]): TreeNode => ({ name: path.split('/').pop()!, path, kind: 'dir', children, loaded: false })
const tree = (): TreeNode[] => [
  dir('knowledge/People', [file('knowledge/People/Ana.md'), file('knowledge/People/Cy.md')]),
  dir('knowledge/Topics', [file('knowledge/Topics/pricing.md')]),
  file('knowledge/readme.md'),
  { name: 'Bases', path: 'bases', kind: 'dir', children: [file('bases/Leads.base')] },
]
const io = (disk: Record<string, { kind: 'file' | 'dir'; mtimeMs?: number }>, dirs: Record<string, TreeNode[]> = {}): TreeIO & { calls: string[] } => {
  const calls: string[] = []
  return {
    calls,
    stat: vi.fn(async (path: string) => {
      calls.push(`stat ${path}`)
      const e = disk[path]
      if (!e) throw new Error('ENOENT')
      return { kind: e.kind, size: 2, mtimeMs: e.mtimeMs ?? 2 }
    }),
    readdir: vi.fn(async (path: string, recursive: boolean) => {
      calls.push(`readdir ${path}${recursive ? ' -r' : ''}`)
      return (dirs[path] ?? []).map(({ name, path: p, kind, stat }) => ({ name, path: p, kind, stat }))
    }),
  }
}
const patch = (plan: TreePlan) => plan as Extract<TreePlan, { kind: 'patch' }>
const paths = (nodes: TreeNode[]): string[] => nodes.flatMap((n) => [n.path, ...(n.children ? paths(n.children) : [])])

describe('applying a plan', () => {
  it('a note edit stats that one file and leaves every other branch as it was', async () => {
    const before = tree()
    const disk = io({ 'knowledge/People/Ana.md': { kind: 'file', mtimeMs: 99 } })
    const after = (await applyTreePlan(before, patch(planTreeUpdate([changed('knowledge/People/Ana.md')])), disk))!
    expect(disk.calls).toEqual(['stat knowledge/People/Ana.md'])
    expect(after[0].children![0].stat?.mtimeMs).toBe(99)
    expect(after[0].children![1]).toBe(before[0].children![1])
    expect(after[1]).toBe(before[1])
    expect(after[3]).toBe(before[3])
  })

  it('puts a new note in order within its folder, reading only it', async () => {
    const disk = io({ 'knowledge/People/Bo.md': { kind: 'file' } })
    const after = (await applyTreePlan(tree(), patch(planTreeUpdate([created('knowledge/People/Bo.md')])), disk))!
    expect(disk.calls).toEqual(['stat knowledge/People/Bo.md'])
    expect(after[0].children!.map((n) => n.name)).toEqual(['Ana.md', 'Bo.md', 'Cy.md'])
  })

  it('reads a new folder once even when its child event arrives first', async () => {
    const disk = io(
      { 'knowledge/Projects': { kind: 'dir' }, 'knowledge/Projects/x.md': { kind: 'file' } },
      { 'knowledge/Projects': [file('knowledge/Projects/x.md')] },
    )
    const after = (await applyTreePlan(tree(), patch(planTreeUpdate([created('knowledge/Projects/x.md'), created('knowledge/Projects')])), disk))!
    // Folders in their order: People, Projects, Topics.
    expect(after.map((n) => n.path)).toEqual(['knowledge/People', 'knowledge/Projects', 'knowledge/Topics', 'knowledge/readme.md', 'bases'])
    expect(paths(after)).toContain('knowledge/Projects/x.md')
    expect(disk.calls).toEqual(['stat knowledge/Projects', 'readdir knowledge/Projects -r'])
  })

  it('drops a removed folder with no disk read', async () => {
    const disk = io({})
    const after = (await applyTreePlan(tree(), patch(planTreeUpdate([deleted('knowledge/Topics')])), disk))!
    expect(disk.calls).toEqual([])
    expect(paths(after)).not.toContain('knowledge/Topics/pricing.md')
  })

  it('a file under a folder the tree has not seen needs the whole tree', async () => {
    const disk = io({ 'knowledge/Deep/a/b.md': { kind: 'file' } })
    expect(await applyTreePlan(tree(), patch(planTreeUpdate([created('knowledge/Deep/a/b.md')])), disk)).toBeNull()
  })

  it('re-reads Meetings as a branch and groups it by date', async () => {
    const disk = io({}, {
      'knowledge/Meetings': [
        dir('knowledge/Meetings/rowboat', []),
        dir('knowledge/Meetings/rowboat/2026-12-22', []),
        file('knowledge/Meetings/rowboat/2026-12-22/standup.md'),
      ],
    })
    const after = (await applyTreePlan(tree(), patch(planTreeUpdate([created('knowledge/Meetings/rowboat/2026-12-22/standup.md')])), disk))!
    expect(disk.calls).toEqual(['readdir knowledge/Meetings -r'])
    expect(paths(after)).toContain('knowledge/Meetings/rowboat/2026-12-22/standup.md')
    expect(after.at(-1)!.path).toBe('bases')
  })

  it('re-reads the bases listing and drops the folder when it empties', async () => {
    const disk = io({}, { bases: [] })
    const after = (await applyTreePlan(tree(), patch(planTreeUpdate([deleted('bases/Leads.base')])), disk))!
    expect(disk.calls).toEqual(['readdir bases'])
    expect(after.map((n) => n.path)).not.toContain('bases')
  })
})
