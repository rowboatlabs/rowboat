import { useMemo, useState } from 'react'
import type { GraphEdge, GraphNode } from '@/components/graph-view'
import { buildNoteGraph, type NoteGraph } from '@/lib/note-graph'
import { useNoteIndex, type NoteIndexStore } from '@/lib/note-index-store'

// The knowledge graph's data (moved out of App.tsx, 2026-12-12, "splitting
// App.tsx" step 1). Built from the note index's links while the Graph view or
// the Brain's graph mode shows, and kept between showings (B3, 2026-12-22: it
// used to read every note over IPC on each build).

const EMPTY: { nodes: GraphNode[]; edges: GraphEdge[] } = { nodes: [], edges: [] }

export function useGraphData({ isGraphOpen, isBrainGraphOpen, knowledgeFilePaths, knowledgeFilePathsKey, store }: {
  /** The Graph view is on screen. */
  isGraphOpen: boolean
  /** The Brain's graph mode is on screen. */
  isBrainGraphOpen: boolean
  knowledgeFilePaths: string[]
  /** The list of notes as one string, so a new array with the same notes builds nothing. */
  knowledgeFilePathsKey: string
  /** For tests; the window's index otherwise. */
  store?: NoteIndexStore
}) {
  const index = useNoteIndex(store)
  const open = isGraphOpen || isBrainGraphOpen
  const built = useMemo(
    () => (open && index.ready ? buildNoteGraph(knowledgeFilePaths, index.notes) : null),
    // Keyed on the list of notes, not the array (2026-10-22): the tree hands
    // back a new array on every file change.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [open, index, knowledgeFilePathsKey],
  )
  // A save that changes no link, title or note rebuilds to the same
  // signature; keeping the old object keeps the layout running instead of
  // restarting it (the Brain graph froze on each rebuild, 2026-10-22).
  const [kept, setKept] = useState<NoteGraph | null>(null)
  if (built && built.signature !== kept?.signature) setKept(built)

  const graphData = kept ?? EMPTY
  const graphStatus = statusOf(Boolean(kept) || (open && index.ready), open)
  const graphError: string | null = null
  return { graphData, graphStatus, graphError }
}

// 'error' stays in the type: the pages still show one, and nothing here can fail now that no file is read.
function statusOf(ready: boolean, open: boolean): 'idle' | 'loading' | 'ready' | 'error' {
  return ready ? 'ready' : open ? 'loading' : 'idle'
}
