import { useCallback, useEffect, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Folder } from 'lucide-react'
import { cn } from '@/lib/utils'
import { toast } from '@/components/kit/toast'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/kit/context-menu'
import { RowButton } from '@/components/kit/button'

interface TreeEntry {
  name: string
  kind: 'file' | 'dir'
}

// Lazy file tree over codeSession:readdir — one directory level per request,
// so big folders (node_modules) cost nothing until expanded.
export function CodeFileTree({
  sessionId,
  selectedPath,
  onSelectFile,
}: {
  sessionId: string
  selectedPath: string | null
  onSelectFile: (relPath: string) => void
}) {
  const [childrenByDir, setChildrenByDir] = useState<Record<string, TreeEntry[]>>({})
  const [expanded, setExpanded] = useState<Set<string>>(new Set())
  const [error, setError] = useState<string | null>(null)
  const sessionRef = useRef(sessionId)
  sessionRef.current = sessionId

  const loadDir = useCallback(async (relPath: string) => {
    try {
      const res = await window.ipc.invoke('codeSession:readdir', { sessionId, relPath })
      if (sessionRef.current !== sessionId) return
      setChildrenByDir((prev) => ({ ...prev, [relPath]: res.entries }))
      setError(null)
    } catch (err) {
      if (sessionRef.current !== sessionId) return
      setError(err instanceof Error ? err.message : 'Failed to read directory')
    }
  }, [sessionId])

  useEffect(() => {
    setChildrenByDir({})
    setExpanded(new Set())
    setError(null)
    void loadDir('.')
  }, [loadDir])

  const toggleDir = (relPath: string) => {
    if (!expanded.has(relPath) && !childrenByDir[relPath]) void loadDir(relPath)
    setExpanded((prev) => {
      const next = new Set(prev)
      if (next.has(relPath)) {
        next.delete(relPath)
      } else {
        next.add(relPath)
      }
      return next
    })
  }

  const renderDir = (relPath: string, depth: number) => {
    const entries = childrenByDir[relPath]
    if (!entries) {
      // Exception (kit/page): a row of the tree, indented like the files it stands in for.
      return <div className="px-2 py-1 text-sm text-muted-foreground" style={{ paddingLeft: depth * 12 + 8 }}>Loading…</div>
    }
    return entries.map((entry) => {
      const childPath = relPath === '.' ? entry.name : `${relPath}/${entry.name}`
      if (entry.kind === 'dir') {
        const isOpen = expanded.has(childPath)
        return (
          <div key={childPath}>
            <ContextMenu>
              <ContextMenuTrigger asChild>
                <RowButton
                  type="button"
                  onClick={() => toggleDir(childPath)}
                  className="flex items-center gap-1.5 px-2 py-1 text-sm"
                  style={{ paddingLeft: depth * 12 + 8 }}
                >
                  {isOpen ? <ChevronDown className="size-3 shrink-0" /> : <ChevronRight className="size-3 shrink-0" />}
                  <Folder className="size-3.5 shrink-0 text-muted-foreground" />
                  <span className="truncate">{entry.name}</span>
                </RowButton>
              </ContextMenuTrigger>
              <ContextMenuContent>
                <ContextMenuItem onSelect={() => toggleDir(childPath)}>{isOpen ? 'Collapse folder' : 'Expand folder'}</ContextMenuItem>
                <ContextMenuItem onSelect={() => { void loadDir(childPath) }}>Refresh folder</ContextMenuItem>
                <ContextMenuItem onSelect={() => { void copyPath(childPath) }}>Copy relative path</ContextMenuItem>
              </ContextMenuContent>
            </ContextMenu>
            {isOpen && renderDir(childPath, depth + 1)}
          </div>
        )
      }
      return (
        <ContextMenu key={childPath}>
          <ContextMenuTrigger asChild>
            <RowButton
              type="button"
              onClick={() => onSelectFile(childPath)}
              selected={selectedPath === childPath}
              className={cn(
                'flex items-center gap-1.5 px-2 py-1 text-sm',
                selectedPath === childPath && 'font-medium',
              )}
              style={{ paddingLeft: depth * 12 + 22 }}
            >
              <FileText className="size-3.5 shrink-0 text-muted-foreground" />
              <span className="truncate">{entry.name}</span>
            </RowButton>
          </ContextMenuTrigger>
          <ContextMenuContent>
            <ContextMenuItem onSelect={() => onSelectFile(childPath)}>Open file</ContextMenuItem>
            <ContextMenuItem onSelect={() => { void copyPath(childPath) }}>Copy relative path</ContextMenuItem>
          </ContextMenuContent>
        </ContextMenu>
      )
    })
  }

  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <div className="min-h-full overflow-auto py-1">
          {error ? <div className="p-3 text-sm text-destructive">{error}</div> : renderDir('.', 0)}
        </div>
      </ContextMenuTrigger>
      <ContextMenuContent>
        <ContextMenuItem onSelect={() => { void loadDir('.') }}>Refresh files</ContextMenuItem>
      </ContextMenuContent>
    </ContextMenu>
  )
}

async function copyPath(path: string) {
  try {
    await navigator.clipboard.writeText(path)
    toast.success('Path copied')
  } catch {
    toast.error('Could not copy path')
  }
}
