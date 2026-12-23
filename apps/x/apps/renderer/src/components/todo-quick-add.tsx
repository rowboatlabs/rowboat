import { useMemo, useState } from 'react'
import { CalendarDays, Flag } from 'lucide-react'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Input } from '@/components/kit/input'
import { toast } from '@/components/kit/toast'
import { Keys } from '@/components/keys'
import { chord } from '@/lib/shortcuts'
import { whenLabel } from '@/lib/todo-meta'
import { addTodoLine, parseQuickAdd, type QuickAdd } from '@/lib/todo-quick-add'

// Quick add (2026-12-22, sprint T4): the line as it will be saved, shown
// before Enter so a date read from the text is seen, and quoted away if wrong.

/** What a typed line will set: "Due Tomorrow", "!1". Nothing when nothing was read. */
export function QuickAddPreview({ parsed, className = '' }: { parsed: QuickAdd; className?: string }) {
  if (!parsed.due && !parsed.priority) return null
  return (
    <span className={`flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground ${className}`} data-testid="quick-add-preview">
      {parsed.due && (
        <span className="inline-flex items-center gap-1 rounded-xs bg-muted px-1.5 py-0.5" title={`Due ${parsed.due}`}>
          <CalendarDays className="size-3" /> {whenLabel(parsed.due)}
        </span>
      )}
      {parsed.priority && (
        <span className="inline-flex items-center gap-1 rounded-xs bg-muted px-1.5 py-0.5" title={`Priority ${parsed.priority}`}>
          <Flag className="size-3" /> !{parsed.priority}
        </span>
      )}
    </span>
  )
}

// ⌘⇧T from anywhere (the File menu's New To-do… too): one field, Enter adds
// and closes, Esc closes. Shift+Enter adds and keeps it open for the next one.
export function TodoQuickAddDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const [text, setText] = useState('')
  const parsed = useMemo(() => parseQuickAdd(text), [text])

  const close = () => {
    setText('')
    onOpenChange(false)
  }

  const submit = async (keepOpen: boolean) => {
    if (!text.trim()) return
    const input = text
    setText('')
    if (!keepOpen) onOpenChange(false)
    if (await addTodoLine(input)) toast.success('Added to your to-dos', { description: parseQuickAdd(input).text })
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent size="lg" aria-describedby={undefined} showCloseButton={false} className="gap-2 p-3 font-sans">
        <DialogTitle className="sr-only">New to-do</DialogTitle>
        <div className="flex items-center gap-2">
          <Input
            variant="bare"
            autoFocus
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                e.preventDefault()
                void submit(e.shiftKey)
              }
            }}
            placeholder="New to-do… try “call Sam fri 3pm !1”"
            aria-label="New to-do"
            className="min-w-0 flex-1 text-base"
          />
          <QuickAddPreview parsed={parsed} />
        </div>
        <div className="flex items-center gap-3 text-xs text-ink-faint">
          <span><Keys keys={['Enter']} className="mr-1 align-middle" />add</span>
          <span><Keys keys={['Shift', 'Enter']} className="mr-1 align-middle" />add another</span>
          <span><Keys keys={['Esc']} className="mr-1 align-middle" />close</span>
          <span className="ml-auto">Quotes keep a date as text · {chord('T', { shift: true })}</span>
        </div>
      </DialogContent>
    </Dialog>
  )
}
