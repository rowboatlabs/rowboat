import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react'
import { FileText, Pencil, Plus } from 'lucide-react'
import type { blocks } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { Command, CommandEmpty, CommandGroup, CommandInput, CommandItem, CommandList } from '@/components/kit/command'
import { Input } from '@/components/kit/input'
import { Textarea } from '@/components/kit/textarea'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Keys } from '@/components/keys'
import { toast } from '@/components/kit/toast'
import { isMac } from '@/lib/shortcuts'

type Snippet = blocks.EmailSnippet

// The composer's snippet palette (2026-12-18, Superhuman-style quick
// templates): fuzzy search over names and bodies (the kit's Command), Enter
// inserts. Snippets are made, edited and deleted in the same dialog, so the
// whole flow stays on the keyboard: Mod+E edits the highlighted one.
export function SnippetPalette({ open, onOpenChange, onInsert }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onInsert: (snippet: Snippet) => void
}) {
  // Escape in the snippet form goes back to the list rather than closing.
  const backRef = useRef<(() => void) | null>(null)
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        size="md"
        aria-describedby={undefined}
        className="font-sans"
        // Keys stay in here: the composer around this dialog sends on Mod+Enter.
        onKeyDown={(event) => event.stopPropagation()}
        onEscapeKeyDown={(event) => {
          if (!backRef.current) return
          event.preventDefault()
          backRef.current()
        }}
      >
        {/* Dialog content unmounts on close, so each open starts fresh. */}
        <PaletteBody onInsert={onInsert} backRef={backRef} />
      </DialogContent>
    </Dialog>
  )
}

type Editing = { id?: string; name: string; body: string }

function PaletteBody({ onInsert, backRef }: { onInsert: (snippet: Snippet) => void; backRef: RefObject<(() => void) | null> }) {
  const [snippets, setSnippets] = useState<Snippet[] | null>(null)
  const [editing, setEditing] = useState<Editing | null>(null)
  useLayoutEffect(() => {
    backRef.current = editing ? () => setEditing(null) : null
    return () => { backRef.current = null }
  }, [editing, backRef])
  const [selected, setSelected] = useState('')

  // Bumped after a save or delete to read the list again.
  const [version, setVersion] = useState(0)
  useEffect(() => {
    let live = true
    window.ipc.invoke('gmail:getSnippets', {})
      .then((res) => { if (live) setSnippets(res.snippets) })
      .catch((err: unknown) => {
        if (!live) return
        setSnippets([])
        toast.error(`Could not load snippets: ${err instanceof Error ? err.message : String(err)}`)
      })
    return () => { live = false }
  }, [version])

  if (editing) {
    return (
      <SnippetForm
        initial={editing}
        onDone={(saved) => {
          setEditing(null)
          if (saved) setSelected(saved.name)
          setVersion((v) => v + 1)
        }}
      />
    )
  }

  const mod = isMac ? '⌘' : 'Ctrl'
  const byName = (name: string) => snippets?.find((s) => s.name === name)

  return (
    <div className="flex flex-col gap-2">
      <DialogTitle className="text-lg font-semibold">Snippets</DialogTitle>
      <Command
        value={selected}
        onValueChange={setSelected}
        className="h-auto bg-transparent"
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'e') {
            const snippet = byName(selected)
            if (!snippet) return
            event.preventDefault()
            setEditing(snippet)
          }
        }}
      >
        {/* No autoFocus: the dialog focuses it first and so gives focus back on close. */}
        <CommandInput placeholder="Search snippets…" />
        <CommandList className="max-h-80">
          {snippets !== null && snippets.length > 0 && <CommandEmpty>No snippet matches.</CommandEmpty>}
          {snippets !== null && snippets.length === 0 && (
            <div className="px-2 py-4 text-center text-sm text-muted-foreground">
              No snippets yet. Save replies you send often, then type ; in any message to insert one.
            </div>
          )}
          {snippets && snippets.length > 0 && (
            <CommandGroup>
              {snippets.map((snippet) => (
                <CommandItem
                  key={snippet.id}
                  value={snippet.name}
                  keywords={[snippet.body]}
                  onSelect={() => onInsert(snippet)}
                  className="group items-start gap-2.5 py-2 text-sm"
                >
                  <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
                  <span className="flex min-w-0 flex-1 flex-col">
                    <span className="truncate font-medium">{snippet.name}</span>
                    <span className="truncate text-xs text-muted-foreground">{snippet.body.replace(/\s+/g, ' ')}</span>
                  </span>
                  <IconButton
                    size="sm"
                    label={`Edit ${snippet.name}`}
                    className="opacity-0 group-data-[selected=true]:opacity-100"
                    onClick={(event) => { event.stopPropagation(); setEditing(snippet) }}
                  ><Pencil /></IconButton>
                </CommandItem>
              ))}
            </CommandGroup>
          )}
          <CommandGroup forceMount>
            <CommandItem forceMount value="__new" onSelect={() => setEditing({ name: '', body: '' })} className="gap-2.5 text-sm">
              <Plus className="size-4 shrink-0 text-muted-foreground" />
              New snippet
            </CommandItem>
          </CommandGroup>
        </CommandList>
      </Command>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
        <span className="flex items-center gap-1"><Keys keys={['Enter']} /> insert</span>
        <span className="flex items-center gap-1"><Keys keys={[mod, 'E']} /> edit</span>
        <span>Use {'{first_name}'} for the first recipient's first name.</span>
      </div>
    </div>
  )
}

function SnippetForm({ initial, onDone }: { initial: Editing; onDone: (saved: Snippet | null) => void }) {
  const [name, setName] = useState(initial.name)
  const [body, setBody] = useState(initial.body)
  const [busy, setBusy] = useState(false)

  const save = async () => {
    setBusy(true)
    try {
      const res = await window.ipc.invoke('gmail:saveSnippet', { id: initial.id, name, body })
      if (!res.ok || !res.snippet) {
        toast.error(res.error ?? 'Could not save the snippet.')
        return
      }
      onDone(res.snippet)
    } catch (err) {
      toast.error(`Could not save the snippet: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    if (!initial.id) return
    setBusy(true)
    try {
      const res = await window.ipc.invoke('gmail:deleteSnippet', { id: initial.id })
      if (!res.ok) {
        toast.error(res.error ?? 'Could not delete the snippet.')
        return
      }
      onDone(null)
    } catch (err) {
      toast.error(`Could not delete the snippet: ${err instanceof Error ? err.message : String(err)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => { event.preventDefault(); void save() }}
      onKeyDown={(event) => {
        // Mod+Enter saves from the body too.
        if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
          event.preventDefault()
          void save()
        }
      }}
    >
      <DialogTitle className="text-lg font-semibold">{initial.id ? 'Edit snippet' : 'New snippet'}</DialogTitle>
      <Input autoFocus aria-label="Snippet name" placeholder="Name, e.g. Thanks" value={name} onChange={(event) => setName(event.target.value)} />
      <Textarea
        aria-label="Snippet text"
        placeholder={'Hi {first_name},\n\nThanks for reaching out…'}
        rows={8}
        value={body}
        onChange={(event) => setBody(event.target.value)}
      />
      <div className="flex items-center gap-2">
        {initial.id && (
          <Button type="button" variant="ghost" size="sm" onClick={() => { void remove() }} disabled={busy}>Delete</Button>
        )}
        <Button type="button" variant="outline" size="sm" className="ml-auto" onClick={() => onDone(null)}>Cancel</Button>
        <Button type="submit" size="sm" disabled={busy || !name.trim() || !body.trim()}>Save</Button>
      </div>
    </form>
  )
}
