import type { NoteEntry } from '@x/shared/dist/note-index.js'
import type { GraphEdge, GraphNode } from '@/components/graph-view'
import { stripKnowledgePrefix, wikiLabel } from '@/lib/wiki-links'

// The knowledge graph, built from the note index's links (B3, 2026-12-22).
// It used to read every note over IPC each time the graph opened or the list
// of notes changed; the index already holds each note's links, so building
// it is a pass over memory. `signature` names the graph's shape (nodes, edges,
// labels), so the hook keeps the old object, and the layout keeps running,
// when a save changes no link.

// The Brain graph colours its folders with the theme's chart series (2026-12-07,
// "consistent-ui" in rowboat): categories, kept apart for colour-blind readers.
const GRAPH_SERIES = 6

const clampNumber = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

export interface NoteGraph {
    nodes: GraphNode[]
    edges: GraphEdge[]
    signature: string
}

export function buildNoteGraph(paths: readonly string[], notes: ReadonlyMap<string, NoteEntry>): NoteGraph {
    const graphPaths = paths.filter((p) => !stripKnowledgePrefix(p).toLowerCase().startsWith('meetings/'))
    const nodeSet = new Set(graphPaths)
    const edges: GraphEdge[] = []
    const edgeKeys = new Set<string>()

    for (const path of graphPaths) {
        for (const target of notes.get(path)?.links ?? []) {
            if (target === path || !nodeSet.has(target)) continue
            const edgeKey = path < target ? `${path}|${target}` : `${target}|${path}`
            if (edgeKeys.has(edgeKey)) continue
            edgeKeys.add(edgeKey)
            edges.push({ source: path, target })
        }
    }

    const degreeMap = new Map<string, number>()
    for (const edge of edges) {
        degreeMap.set(edge.source, (degreeMap.get(edge.source) ?? 0) + 1)
        degreeMap.set(edge.target, (degreeMap.get(edge.target) ?? 0) + 1)
    }

    const groupIndexMap = new Map<string, number>()
    const getGroupIndex = (group: string) => {
        const existing = groupIndexMap.get(group)
        if (existing !== undefined) return existing
        const nextIndex = groupIndexMap.size
        groupIndexMap.set(group, nextIndex)
        return nextIndex
    }

    const nodes = graphPaths.map((path): GraphNode => {
        const degree = degreeMap.get(path) ?? 0
        const parts = stripKnowledgePrefix(path).split('/').filter(Boolean)
        const group = parts.length <= 1 ? 'root' : parts[0]!
        const depth = parts.length <= 1 ? 0 : Math.max(0, parts.length - 2)
        // Deeper folders fade toward the paper; the ring is a step toward the ink.
        const series = `var(--chart-${(getGroupIndex(group) % GRAPH_SERIES) + 1})`
        const strength = 100 - clampNumber(depth, 0, 4) * 12
        return {
            id: path,
            label: notes.get(path)?.title || wikiLabel(path) || path,
            degree,
            radius: 6 + Math.min(18, degree * 2),
            group,
            color: `color-mix(in oklab, ${series} ${strength}%, var(--background))`,
            stroke: `color-mix(in oklab, ${series} 80%, var(--foreground))`,
        }
    })

    const signature = `${nodes.map((n) => `${n.id}\u0001${n.label}`).join('\u0002')}\u0003${[...edgeKeys].join('\u0002')}`
    return { nodes, edges, signature }
}
