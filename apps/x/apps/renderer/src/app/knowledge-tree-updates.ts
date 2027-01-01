import type { z } from 'zod'
import type { workspace } from '@x/shared'
import { buildTree, compareNodes, flattenMeetingsTree, type DirEntry, type TreeNode } from '@/app/use-knowledge-tree'

// The Brain's tree follows the workspace watcher a branch at a time
// (2026-12-22, Brain & Todo sprint B2). It used to re-read all of knowledge/
// over IPC on every workspace event, a mail or calendar sync write included,
// and rebuild the tree, which re-rendered the sidebar and Bases each time.
// Now only events under knowledge/ and bases/*.base count. A content change
// patches its file's stat, a removal drops its node, and a new file or folder
// reads just that file or folder. Meetings is re-read as one branch, since
// its date folders are regrouped (flattenMeetingsTree). A big burst, or a
// change the tree can't place, falls back to the full read it always did.

export type WorkspaceChangeEvent = z.infer<typeof workspace.WorkspaceChangeEvent>

/** More operations than this in one burst: read the whole tree once instead. */
export const FULL_RELOAD_THRESHOLD = 50

const MEETINGS = 'knowledge/Meetings'

/** A path the tree shows: under knowledge/ (no hidden part), or a top-level `bases/*.base`. */
export function inTree(path: string): boolean {
  if (path.split('/').some((part) => part.startsWith('.'))) return false
  if (path === 'knowledge' || path.startsWith('knowledge/')) return true
  return /^bases\/[^/]+\.base$/.test(path) || path === 'bases'
}

export type TreePlan =
  | { kind: 'none' }
  | { kind: 'full' }
  | {
    kind: 'patch'
    /** Nodes to drop (a file or a whole folder). */
    removals: string[]
    /** Paths to read and put in place: a file, or a folder with everything under it. */
    reads: string[]
    /** Files whose content changed: their stat (mtime, size) is refreshed. */
    stats: string[]
    /** Re-read the Meetings branch. */
    meetings: boolean
    /** Re-read the bases/ listing. */
    bases: boolean
  }

function parentOf(path: string): string {
  return path.slice(0, path.lastIndexOf('/'))
}

/** What a burst of watcher events does to the tree. Pure, so it can be tested. */
export function planTreeUpdate(events: readonly WorkspaceChangeEvent[]): TreePlan {
  const removals = new Set<string>()
  const reads = new Set<string>()
  const stats = new Set<string>()
  let meetings = false
  let bases = false
  let full = false

  const touch = (path: string, op: 'remove' | 'read' | 'stat') => {
    if (!inTree(path)) return
    if (path === 'knowledge') { full = true; return }
    if (path === 'bases' || path.startsWith('bases/')) { bases = true; return }
    if (path === MEETINGS || path.startsWith(`${MEETINGS}/`)) {
      // A content edit keeps its node (files keep their real paths there);
      // anything else changes the date groups.
      if (op === 'stat') stats.add(path)
      else meetings = true
      return
    }
    if (op === 'remove') { removals.add(path); reads.delete(path); stats.delete(path) }
    else if (op === 'read') { reads.add(path); removals.delete(path) }
    else if (!reads.has(path)) stats.add(path)
  }

  for (const event of events) {
    switch (event.type) {
      case 'created': touch(event.path, 'read'); break
      case 'deleted': touch(event.path, 'remove'); break
      case 'changed': if (event.kind !== 'dir') touch(event.path, 'stat'); break
      case 'moved': touch(event.from, 'remove'); touch(event.to, 'read'); break
      case 'bulkChanged': for (const path of event.paths ?? []) touch(path, 'stat'); break
    }
  }

  if (full) return { kind: 'full' }
  // 2027-01-01: a recursive import already includes each child's stat. Count it once before deciding to reload the workspace.
  if (reads.size > 0) {
    for (const paths of [reads, stats, removals]) {
      for (const path of paths) {
        let parent = parentOf(path)
        while (parent !== 'knowledge' && !reads.has(parent)) parent = parentOf(parent)
        if (reads.has(parent)) paths.delete(path)
      }
    }
  }
  const ops = removals.size + reads.size + stats.size + (meetings ? 1 : 0) + (bases ? 1 : 0)
  if (ops === 0) return { kind: 'none' }
  if (ops > FULL_RELOAD_THRESHOLD) return { kind: 'full' }
  return { kind: 'patch', removals: [...removals], reads: [...reads], stats: [...stats], meetings, bases }
}

/** What applying a plan needs from the workspace (window.ipc, or a test's fake). */
export interface TreeIO {
  readdir: (path: string, recursive: boolean) => Promise<DirEntry[]>
  stat: (path: string) => Promise<{ kind: 'file' | 'dir'; size: number; mtimeMs: number }>
}

/** Signals that the tree could not place a change: read it whole. */
class NeedsFullReload extends Error {}

// ---- Immutable edits: each copies only the nodes on the way to the change,
// so every untouched branch keeps its identity and React skips it.

function removeAt(nodes: TreeNode[], path: string): TreeNode[] {
  let changed = false
  const out: TreeNode[] = []
  for (const node of nodes) {
    if (node.path === path) { changed = true; continue }
    if (node.children && path.startsWith(`${node.path}/`)) {
      const children = removeAt(node.children, path)
      if (children !== node.children) { changed = true; out.push({ ...node, children }); continue }
    }
    out.push(node)
  }
  return changed ? out : nodes
}

/** Put `node` in place under its parent (replacing one at its path), keeping the order. */
function putAt(nodes: TreeNode[], node: TreeNode, parentPath: string, level: string): TreeNode[] {
  if (parentPath === level) {
    // Siblings only: sortNodes would walk (and rewrite) every branch below.
    return [...nodes.filter((n) => n.path !== node.path), node].sort(compareNodes)
  }
  const at = nodes.findIndex((n) => n.kind === 'dir' && parentPath.startsWith(n.path) && (parentPath === n.path || parentPath.startsWith(`${n.path}/`)))
  if (at < 0) throw new NeedsFullReload()
  const parent = nodes[at]
  const next = [...nodes]
  next[at] = { ...parent, children: putAt(parent.children ?? [], node, parentPath, parent.path) }
  return next
}

function findAt(nodes: TreeNode[], path: string): TreeNode | null {
  for (const node of nodes) {
    if (node.path === path) return node
    if (node.children && path.startsWith(`${node.path}/`)) return findAt(node.children, path)
  }
  return null
}

function withStat(nodes: TreeNode[], path: string, stat: { size: number; mtimeMs: number }): TreeNode[] {
  return nodes.map((node) => {
    if (node.path === path) return { ...node, stat: { size: stat.size, mtimeMs: stat.mtimeMs } }
    if (node.children && path.startsWith(`${node.path}/`)) {
      const children = withStat(node.children, path, stat)
      return children === node.children ? node : { ...node, children }
    }
    return node
  })
}

const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1)

/** A file's node, or a folder's with everything under it, read from disk; null when it is gone. */
async function readNode(path: string, io: TreeIO): Promise<TreeNode | null> {
  let stat: Awaited<ReturnType<TreeIO['stat']>>
  try { stat = await io.stat(path) } catch { return null }
  const base: TreeNode = { name: nameOf(path), path, kind: stat.kind, stat: { size: stat.size, mtimeMs: stat.mtimeMs } }
  if (stat.kind === 'file') return base
  const entries = await io.readdir(path, true)
  return { ...base, children: buildTree(entries), loaded: false }
}

/** The tree after a plan, or null when only a full read will do. */
export async function applyTreePlan(tree: TreeNode[], plan: Extract<TreePlan, { kind: 'patch' }>, io: TreeIO): Promise<TreeNode[] | null> {
  try {
    // The bases folder sits after knowledge, outside its order.
    let basesFolder = tree.find((n) => n.path === 'bases') ?? null
    let next = tree.filter((n) => n.path !== 'bases')

    for (const path of plan.removals) next = removeAt(next, path)

    for (const path of plan.reads) {
      const node = await readNode(path, io)
      next = node ? putAt(next, node, parentOf(path), 'knowledge') : removeAt(next, path)
    }

    for (const path of plan.stats) {
      if (!findAt(next, path)) {
        // A change to a file the tree has not seen (an atomic write's rename): place it.
        if (!path.startsWith(`${MEETINGS}/`)) {
          const node = await readNode(path, io)
          if (node) next = putAt(next, node, parentOf(path), 'knowledge')
        }
        continue
      }
      try { next = withStat(next, path, await io.stat(path)) } catch { next = removeAt(next, path) }
    }

    if (plan.meetings) {
      const entries = await io.readdir(MEETINGS, true).catch(() => null)
      const raw: TreeNode | null = entries ? { name: 'Meetings', path: MEETINGS, kind: 'dir', children: buildTree(entries) } : null
      const flat = raw ? flattenMeetingsTree([raw]) : []
      next = removeAt(next, MEETINGS)
      if (flat[0]) next = [...next, flat[0]].sort(compareNodes)
    }

    if (plan.bases) {
      const entries = await io.readdir('bases', false).catch(() => [] as DirEntry[])
      const children: TreeNode[] = entries.filter((e) => e.name.endsWith('.base')).map((e) => ({ ...e, kind: 'file' as const }))
      basesFolder = children.length > 0 ? { name: 'Bases', path: 'bases', kind: 'dir', children } : null
    }

    return basesFolder ? [...next, basesFolder] : next
  } catch (err) {
    if (err instanceof NeedsFullReload) return null
    throw err
  }
}
