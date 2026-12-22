import { useCallback, useEffect, useRef, useState } from 'react'
import * as React from 'react'
import type { z } from 'zod'
import type { workspace } from '@x/shared'
import { getViewerType } from '@/lib/file-types'
import { stripKnowledgePrefix, toKnowledgePath } from '@/lib/wiki-links'
import { applyTreePlan, planTreeUpdate, type TreeIO, type WorkspaceChangeEvent } from '@/app/knowledge-tree-updates'

// The Brain's file tree (moved out of App.tsx, 2026-12-12, "splitting App.tsx"
// step 2): the knowledge/ and bases/ listing, which folders are open, the notes
// opened lately (for wiki-link suggestions), and the note lists built from the
// tree. The workspace watcher in useFileEditor reloads it when files change.

export type DirEntry = z.infer<typeof workspace.DirEntry>

export interface TreeNode extends DirEntry {
  children?: TreeNode[]
  loaded?: boolean
}

const getAncestorDirectoryPaths = (path: string): string[] => {
  const parts = path.split('/').filter(Boolean)
  if (parts.length <= 2) return []
  const ancestors: string[] = []
  for (let i = 1; i < parts.length - 1; i++) {
    ancestors.push(parts.slice(0, i + 1).join('/'))
  }
  return ancestors
}

// Sidebar folder ordering — listed folders appear in this order, unlisted ones follow alphabetically
const FOLDER_ORDER = ['People', 'Organizations', 'Projects', 'Topics', 'Meetings', 'Agent Notes', 'Notes']

// Sort nodes (dirs first, ordered folders by FOLDER_ORDER, then alphabetically)
/** The tree's order for siblings (exported for the incremental updates, sprint B2). */
export function compareNodes(a: TreeNode, b: TreeNode): number {
  if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
  const aOrder = FOLDER_ORDER.indexOf(a.name)
  const bOrder = FOLDER_ORDER.indexOf(b.name)
  if (aOrder !== -1 && bOrder !== -1) return aOrder - bOrder
  if (aOrder !== -1) return -1
  if (bOrder !== -1) return 1
  return a.name.localeCompare(b.name)
}

export function sortNodes(nodes: TreeNode[]): TreeNode[] {
  return nodes.sort(compareNodes).map(node => {
    if (node.children) {
      node.children = sortNodes(node.children)
    }
    return node
  })
}

/**
 * Organize Meetings/ source folders into date-grouped subfolders.
 *
 * - rowboat:  rowboat/2026-03-20/meeting-xxx.md  → keeps date folders as-is
 * - granola:  granola/2026/03/18/Title.md         → collapses into "2026-03-18" folders
 * - Files directly under a source folder (no date subfolder) are grouped
 *   by the date prefix in their filename (e.g. meeting-2026-03-17T...).
 */
export function flattenMeetingsTree(nodes: TreeNode[]): TreeNode[] {
  return nodes.flatMap(node => {
    if (node.kind !== 'dir' || node.name !== 'Meetings') return [node]

    const flattenedSourceChildren = (node.children ?? []).flatMap(sourceNode => {
      if (sourceNode.kind !== 'dir') return [sourceNode]

      // Collect all files with their date group label
      const dateGroups = new Map<string, TreeNode[]>()

      function collectFiles(n: TreeNode, dateParts: string[]) {
        for (const child of n.children ?? []) {
          if (child.kind === 'file') {
            const dateStr = dateParts.join('-')
            // If file is at root of source folder, try to extract date from filename
            const groupKey = dateStr || extractDateFromFilename(child.name) || 'other'
            const group = dateGroups.get(groupKey) ?? []
            group.push(child)
            dateGroups.set(groupKey, group)
          } else if (child.kind === 'dir') {
            collectFiles(child, [...dateParts, child.name])
          }
        }
      }
      collectFiles(sourceNode, [])

      // Pass through user-created folders that have no meeting-style date files
      if (dateGroups.size === 0) return [sourceNode]

      // Build date folder nodes, sorted reverse chronologically
      const dateFolderNodes: TreeNode[] = [...dateGroups.entries()]
        .sort(([a], [b]) => b.localeCompare(a))
        .map(([dateKey, files]) => {
          // Sort files within each date group reverse chronologically
          files.sort((a, b) => b.name.localeCompare(a.name))
          return {
            name: dateKey,
            path: `${sourceNode.path}/${dateKey}`,
            kind: 'dir' as const,
            children: files,
            loaded: true,
          }
        })

      return [{ ...sourceNode, children: dateFolderNodes }]
    })

    // Hide Meetings folder entirely if no source folders have files
    if (flattenedSourceChildren.length === 0) return []

    return [{ ...node, children: flattenedSourceChildren }]
  })
}

/** Extract YYYY-MM-DD from filenames like "meeting-2026-03-17T05-01-47.md" */
function extractDateFromFilename(name: string): string | null {
  const match = name.match(/(\d{4}-\d{2}-\d{2})/)
  return match ? match[1] : null
}

// Build tree structure from flat entries
export function buildTree(entries: DirEntry[]): TreeNode[] {
  const treeMap = new Map<string, TreeNode>()
  const roots: TreeNode[] = []

  // Create nodes
  entries.forEach(entry => {
    const node: TreeNode = { ...entry, children: [], loaded: false }
    treeMap.set(entry.path, node)
  })

  // Build hierarchy
  entries.forEach(entry => {
    const node = treeMap.get(entry.path)!
    const parts = entry.path.split('/')
    if (parts.length === 1) {
      roots.push(node)
    } else {
      const parentPath = parts.slice(0, -1).join('/')
      const parent = treeMap.get(parentPath)
      if (parent) {
        if (!parent.children) parent.children = []
        parent.children.push(node)
      } else {
        roots.push(node)
      }
    }
  })

  return sortNodes(roots)
}

export const collectDirPaths = (nodes: TreeNode[]): string[] =>
  nodes.flatMap(n => n.kind === 'dir' ? [n.path, ...(n.children ? collectDirPaths(n.children) : [])] : [])

export const collectFilePaths = (nodes: TreeNode[]): string[] =>
  nodes.flatMap(n => n.kind === 'file' ? [n.path] : (n.children ? collectFilePaths(n.children) : []))

/** How long a burst of watcher events is gathered before the tree updates once. */
export const TREE_EVENT_BATCH_MS = 50

const ipcTreeIO: TreeIO = {
  readdir: (path, recursive) => window.ipc.invoke('workspace:readdir', { path, opts: { recursive, includeHidden: false, includeStats: true } }),
  stat: (path) => window.ipc.invoke('workspace:stat', { path }),
}

export function useKnowledgeTree({ selectedPath }: {
  /** The file on screen: its folders open, and it joins the recent notes. */
  selectedPath: string | null
}) {
  const [tree, setTree] = useState<TreeNode[]>([])
  const [expandedPaths, setExpandedPaths] = useState<Set<string>>(new Set())
  const [recentWikiFiles, setRecentWikiFiles] = useState<string[]>([])

  // Keep active file visible in the Knowledge tree by auto-expanding its ancestor folders.
  useEffect(() => {
    if (!selectedPath) return
    const ancestorDirs = getAncestorDirectoryPaths(selectedPath)
    if (ancestorDirs.length === 0) return

    // The React Compiler lint never reached this in App.tsx (it skips that
    // component); deriving the open folders during render instead would change
    // when they update, so it moved as it was (2026-12-12).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setExpandedPaths((prev) => {
      let changed = false
      const next = new Set(prev)
      for (const dirPath of ancestorDirs) {
        if (!next.has(dirPath)) {
          next.add(dirPath)
          changed = true
        }
      }
      return changed ? next : prev
    })
  }, [selectedPath])

  // Load directory tree (knowledge + bases)
  const loadDirectory = useCallback(async () => {
    try {
      const [knowledgeResult, basesResult] = await Promise.all([
        window.ipc.invoke('workspace:readdir', {
          path: 'knowledge',
          opts: { recursive: true, includeHidden: false, includeStats: true }
        }),
        window.ipc.invoke('workspace:readdir', {
          path: 'bases',
          opts: { recursive: false, includeHidden: false, includeStats: true }
        }).catch(() => [] as DirEntry[]),
      ])
      const knowledgeTree = flattenMeetingsTree(buildTree(knowledgeResult))
      const basesChildren: TreeNode[] = (basesResult as DirEntry[])
        .filter((e) => e.name.endsWith('.base'))
        .map((e) => ({ ...e, kind: 'file' as const }))
      if (basesChildren.length > 0) {
        const basesFolder: TreeNode = {
          name: 'Bases',
          path: 'bases',
          kind: 'dir',
          children: basesChildren,
        }
        return [...knowledgeTree, basesFolder]
      }
      return knowledgeTree
    } catch (err) {
      console.error('Failed to load directory:', err)
      return []
    }
  }, [])

  // Ensure bases/ and knowledge/Notes/ directories exist on startup
  useEffect(() => {
    window.ipc.invoke('workspace:mkdir', { path: 'bases', recursive: true })
      .catch((err: unknown) => console.error('Failed to ensure bases directory:', err))
    window.ipc.invoke('workspace:mkdir', { path: 'knowledge/Notes', recursive: true })
      .catch((err: unknown) => console.error('Failed to ensure Notes directory:', err))
  }, [])

  // Load initial tree
  useEffect(() => {
    loadDirectory().then(setTree)
  }, [loadDirectory])

  // The workspace watcher's events, a branch at a time (2026-12-22, sprint
  // B2, app/knowledge-tree-updates): events outside the tree are dropped at
  // once; the rest are gathered for a beat, so a sync's burst is one update,
  // and applied in order against the latest tree.
  const treeRef = useRef(tree)
  useEffect(() => { treeRef.current = tree }, [tree])
  const pendingEventsRef = useRef<WorkspaceChangeEvent[]>([])
  const flushTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const updateQueueRef = useRef<Promise<void>>(Promise.resolve())
  const applyWorkspaceChange = useCallback((event: WorkspaceChangeEvent) => {
    if (planTreeUpdate([event]).kind === 'none') return
    pendingEventsRef.current.push(event)
    if (flushTimerRef.current) return
    flushTimerRef.current = setTimeout(() => {
      flushTimerRef.current = null
      const events = pendingEventsRef.current
      pendingEventsRef.current = []
      updateQueueRef.current = updateQueueRef.current.then(async () => {
        const plan = planTreeUpdate(events)
        if (plan.kind === 'none') return
        const patched = plan.kind === 'patch'
          ? await applyTreePlan(treeRef.current, plan, ipcTreeIO).catch((err: unknown) => {
            console.error('Incremental tree update failed; reading the whole tree:', err)
            return null
          })
          : null
        const next = patched ?? await loadDirectory()
        // The next batch may run before React renders this one.
        treeRef.current = next
        setTree(next)
      })
    }, TREE_EVENT_BATCH_MS)
  }, [loadDirectory])
  useEffect(() => () => { if (flushTimerRef.current) clearTimeout(flushTimerRef.current) }, [])

  // Track recently opened markdown files for wiki links
  useEffect(() => {
    if (!selectedPath || !selectedPath.endsWith('.md')) return
    const wikiPath = stripKnowledgePrefix(selectedPath)
    // Moved as it was, like the folder expansion above.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setRecentWikiFiles((prev) => {
      const next = [wikiPath, ...prev.filter((path) => path !== wikiPath)]
      return next.slice(0, 50)
    })
  }, [selectedPath])

  // Knowledge quick actions
  const knowledgeFiles = React.useMemo(() => {
    const files = collectFilePaths(tree).filter((path) => path.endsWith('.md'))
    return Array.from(new Set(files.map(stripKnowledgePrefix)))
  }, [tree])
  // Chat @-mention candidates: notes plus spreadsheets (the assistant reads
  // workbooks via its spreadsheet/parse tools). Wiki links and the graph stay
  // markdown-only via knowledgeFiles above.
  const mentionableFiles = React.useMemo(() => {
    const files = collectFilePaths(tree).filter(
      (path) => path.endsWith('.md') || getViewerType(path) === 'spreadsheet',
    )
    return Array.from(new Set(files.map(stripKnowledgePrefix)))
  }, [tree])
  const knowledgeFilePaths = React.useMemo(() => (
    knowledgeFiles.reduce<string[]>((acc, filePath) => {
      const resolved = toKnowledgePath(filePath)
      if (resolved) acc.push(resolved)
      return acc
    }, [])
  ), [knowledgeFiles])
  const knowledgeFilePathsKey = knowledgeFilePaths.join('\n')

  // Compute visible files (files whose parent directories are expanded)
  const visibleKnowledgeFiles = React.useMemo(() => {
    const visible: string[] = []
    const isPathVisible = (path: string) => {
      const parts = path.split('/')
      // Root level files in knowledge are always visible
      if (parts.length <= 2) return true
      // Check if all parent directories are expanded
      for (let i = 1; i < parts.length - 1; i++) {
        const parentPath = parts.slice(0, i + 1).join('/')
        if (!expandedPaths.has(parentPath)) return false
      }
      return true
    }

    for (const file of mentionableFiles) {
      const fullPath = toKnowledgePath(file)
      if (fullPath && isPathVisible(fullPath)) {
        visible.push(file)
      }
    }
    return visible
  }, [mentionableFiles, expandedPaths])

  return {
    tree, setTree, expandedPaths, setExpandedPaths, recentWikiFiles, loadDirectory, applyWorkspaceChange,
    knowledgeFiles, mentionableFiles, knowledgeFilePaths, knowledgeFilePathsKey, visibleKnowledgeFiles,
  }
}
