import { useEffect, useState } from 'react'
import type { GraphEdge, GraphNode } from '@/components/graph-view'
import { stripKnowledgePrefix, toKnowledgePath, wikiLabel } from '@/lib/wiki-links'

// The knowledge graph's data (moved out of App.tsx, 2026-12-12, "splitting
// App.tsx" step 1): built from the notes' [[wiki links]] while the Graph view or
// the Brain's graph mode shows, and kept between showings.

const wikiLinkRegex = /\[\[([^[\]]+)\]\]/g
// The Brain graph colours its folders with the theme's chart series (2026-12-07,
// "consistent-ui" in rowboat): categories, kept apart for colour-blind readers.
const GRAPH_SERIES = 6

const clampNumber = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value))

export function useGraphData({ isGraphOpen, isBrainGraphOpen, knowledgeFilePaths, knowledgeFilePathsKey }: {
  /** The Graph view is on screen. Switching between it and the Brain's graph rebuilds. */
  isGraphOpen: boolean
  /** The Brain's graph mode is on screen. */
  isBrainGraphOpen: boolean
  knowledgeFilePaths: string[]
  /** The list of notes as one string: what rebuilds the graph. */
  knowledgeFilePathsKey: string
}) {
  const [graphData, setGraphData] = useState<{ nodes: GraphNode[]; edges: GraphEdge[] }>({
    nodes: [],
    edges: [],
  })
  const [graphStatus, setGraphStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [graphError, setGraphError] = useState<string | null>(null)

  useEffect(() => {
    if (!isGraphOpen && !isBrainGraphOpen) return
    let cancelled = false

    const buildGraph = async () => {
      setGraphStatus('loading')
      setGraphError(null)

      if (knowledgeFilePaths.length === 0) {
        setGraphData({ nodes: [], edges: [] })
        setGraphStatus('ready')
        return
      }

      const graphFilePaths = knowledgeFilePaths.filter((p) => {
        const normalized = stripKnowledgePrefix(p)
        return !normalized.toLowerCase().startsWith('meetings/')
      })

      const nodeSet = new Set(graphFilePaths)
      const edges: GraphEdge[] = []
      const edgeKeys = new Set<string>()

      const contents = await Promise.all(
        graphFilePaths.map(async (path) => {
          try {
            const result = await window.ipc.invoke('workspace:readFile', { path })
            return { path, data: result.data as string }
          } catch (err) {
            console.error('Failed to read file for graph:', path, err)
            return { path, data: '' }
          }
        })
      )

      for (const { path, data } of contents) {
        for (const match of data.matchAll(wikiLinkRegex)) {
          const rawTarget = match[1]?.trim() ?? ''
          const targetPath = toKnowledgePath(rawTarget)
          if (!targetPath || targetPath === path) continue
          if (!nodeSet.has(targetPath)) continue
          const edgeKey = path < targetPath ? `${path}|${targetPath}` : `${targetPath}|${path}`
          if (edgeKeys.has(edgeKey)) continue
          edgeKeys.add(edgeKey)
          edges.push({ source: path, target: targetPath })
        }
      }

      const degreeMap = new Map<string, number>()
      edges.forEach((edge) => {
        degreeMap.set(edge.source, (degreeMap.get(edge.source) ?? 0) + 1)
        degreeMap.set(edge.target, (degreeMap.get(edge.target) ?? 0) + 1)
      })

      const groupIndexMap = new Map<string, number>()
      const getGroupIndex = (group: string) => {
        const existing = groupIndexMap.get(group)
        if (existing !== undefined) return existing
        const nextIndex = groupIndexMap.size
        groupIndexMap.set(group, nextIndex)
        return nextIndex
      }
      const getNodeGroup = (path: string) => {
        const normalized = stripKnowledgePrefix(path)
        const parts = normalized.split('/').filter(Boolean)
        if (parts.length <= 1) {
          return { group: 'root', depth: 0 }
        }
        return {
          group: parts[0],
          depth: Math.max(0, parts.length - 2),
        }
      }
      const getNodeColors = (groupIndex: number, depth: number) => {
        // Deeper folders fade toward the paper; the ring is a step toward the ink.
        const series = `var(--chart-${(groupIndex % GRAPH_SERIES) + 1})`
        const strength = 100 - clampNumber(depth, 0, 4) * 12
        return {
          fill: `color-mix(in oklab, ${series} ${strength}%, var(--background))`,
          stroke: `color-mix(in oklab, ${series} 80%, var(--foreground))`,
        }
      }

      const nodes = graphFilePaths.map((path) => {
        const degree = degreeMap.get(path) ?? 0
        const radius = 6 + Math.min(18, degree * 2)
        const { group, depth } = getNodeGroup(path)
        const groupIndex = getGroupIndex(group)
        const colors = getNodeColors(groupIndex, depth)
        return {
          id: path,
          label: wikiLabel(path) || path,
          degree,
          radius,
          group,
          color: colors.fill,
          stroke: colors.stroke,
        }
      })

      if (!cancelled) {
        setGraphData({ nodes, edges })
        setGraphStatus('ready')
      }
    }

    buildGraph().catch((err) => {
      if (cancelled) return
      console.error('Failed to build graph:', err)
      setGraphStatus('error')
      setGraphError(err instanceof Error ? err.message : 'Failed to build graph')
    })

    return () => {
      cancelled = true
    }
    // Keyed on the list of notes, not the array (2026-10-22): the tree hands
    // back a new array on every file change, and each rebuild re-read all
    // notes and restarted the layout, freezing the Brain graph.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isGraphOpen, isBrainGraphOpen, knowledgeFilePathsKey])

  return { graphData, graphStatus, graphError }
}
