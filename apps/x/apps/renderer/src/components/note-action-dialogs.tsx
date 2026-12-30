import { useMemo, useState } from 'react'
import { Folder } from 'lucide-react'
import { Button } from '@/components/kit/button'
import { Command, CommandEmpty, CommandInput, CommandItem, CommandList } from '@/components/kit/command'
import { Dialog, DialogContent, DialogFooter, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { folderLabel, folderOf, moveTargets, noteName, renameProblem } from '@/lib/note-actions'

// The open note's Move and Rename (2026-12-23, sprint B6). `m` and ⌘K open
// them; App does the rename, which rewrites links to the note elsewhere.

/** Pick a folder for the note: type to filter, ↑↓ and Enter, Esc to leave it where it is. */
export function MoveNoteDialog({ path, folders, onMove, onOpenChange }: {
  /** The note to move; null when closed. */
  path: string | null
  /** Every folder under knowledge/, in tree order. */
  folders: readonly string[]
  onMove: (path: string, folder: string) => void
  onOpenChange: (open: boolean) => void
}) {
  const targets = useMemo(() => (path ? moveTargets(folders, path) : []), [folders, path])

  return (
    <Dialog open={!!path} onOpenChange={onOpenChange}>
      <DialogContent size="sm" aria-describedby={undefined} showCloseButton={false} className="gap-0 overflow-hidden p-0 font-sans">
        <DialogTitle className="px-3 pt-3 pb-1 text-sm font-medium">
          Move “{path ? noteName(path) : ''}” to…
        </DialogTitle>
        <p className="px-3 pb-2 text-xs text-muted-foreground">
          Now in {path ? folderLabel(folderOf(path)) : ''}. Links to it are updated.
        </p>
        <Command key={path ?? ''} loop className="rounded-none">
          <CommandInput autoFocus placeholder="Find a folder…" aria-label="Find a folder" />
          {/* Capped to the window, as the dialog is, so a long tree scrolls here (600px at 150% zoom). */}
          <CommandList className="max-h-[min(300px,calc(100dvh-12rem))]">
            <CommandEmpty>No folder by that name.</CommandEmpty>
            {targets.map((folder) => (
              <CommandItem key={folder} value={folderLabel(folder)} onSelect={() => path && onMove(path, folder)}>
                <Folder className="size-4 text-muted-foreground" />
                <span className="truncate">{folderLabel(folder)}</span>
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </DialogContent>
    </Dialog>
  )
}

/** A new name for the note, its folder kept. */
export function RenameNoteDialog({ path, onRename, onOpenChange }: {
  path: string | null
  onRename: (path: string, name: string) => Promise<boolean>
  onOpenChange: (open: boolean) => void
}) {
  return (
    <Dialog open={!!path} onOpenChange={onOpenChange}>
      <DialogContent size="sm" aria-describedby={undefined} className="font-sans">
        <DialogTitle className="text-base font-semibold">Rename note</DialogTitle>
        {/* Keyed by the note, so each opening starts from its own name. */}
        {path ? <RenameForm key={path} path={path} onRename={onRename} onOpenChange={onOpenChange} /> : null}
      </DialogContent>
    </Dialog>
  )
}

function RenameForm({ path, onRename, onOpenChange }: {
  path: string
  onRename: (path: string, name: string) => Promise<boolean>
  onOpenChange: (open: boolean) => void
}) {
  const [name, setName] = useState(() => noteName(path))
  const [busy, setBusy] = useState(false)
  const problem = renameProblem(name)
  const unchanged = name.trim() === noteName(path)

  const submit = async () => {
    if (unchanged) return onOpenChange(false)
    if (problem || busy) return
    setBusy(true)
    const ok = await onRename(path, name.trim())
    setBusy(false)
    if (ok) onOpenChange(false)
  }

  return (
    <>
      <Input
        autoFocus
        onFocus={(e) => e.currentTarget.select()}
        value={name}
        onChange={(e) => setName(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
            e.preventDefault()
            void submit()
          }
        }}
        aria-label="Note name"
        aria-invalid={!!problem}
      />
      <p className="min-h-4 text-xs text-muted-foreground" role="status">
        {problem && name ? problem : 'Links to this note are updated.'}
      </p>
      <DialogFooter>
        <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
        <Button onClick={() => void submit()} disabled={!!problem || busy}>Rename</Button>
      </DialogFooter>
    </>
  )
}
