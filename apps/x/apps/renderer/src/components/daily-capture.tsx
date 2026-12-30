import { useState } from 'react'
import { TextButton } from '@/components/kit/button'
import { Dialog, DialogContent, DialogTitle } from '@/components/kit/dialog'
import { Textarea } from '@/components/kit/textarea'
import { toast } from '@/components/kit/toast'
import { Keys } from '@/components/keys'
import { SHORTCUTS } from '@/lib/shortcuts'

// ⌘⇧D from anywhere (and File > Capture to Today's Note…, 2026-12-23, sprint
// B5): a thought or a pasted clip goes to the bottom of today's note without
// leaving the view, as ⌘⇧T's box does for a to-do. A clip is often several
// lines, so the field is a textarea: Enter adds, Shift+Enter is a new line.
export function DailyCaptureDialog({ open, onOpenChange, onCapture, onOpenNote }: {
  open: boolean
  onOpenChange: (open: boolean) => void
  /** Adds the text to today's note; whether it was added. */
  onCapture: (text: string) => Promise<boolean>
  /** Opens today's note (the box closes). */
  onOpenNote: () => void
}) {
  const [text, setText] = useState('')

  const close = () => {
    setText('')
    onOpenChange(false)
  }

  const submit = async () => {
    if (!text.trim()) return
    const input = text
    setText('')
    onOpenChange(false)
    if (await onCapture(input)) {
      toast.success('Added to today’s note', { action: { label: 'Open', onClick: onOpenNote } })
    } else {
      // Nothing was lost: what was typed comes back if the box is opened again.
      setText(input)
    }
  }

  return (
    <Dialog open={open} onOpenChange={(next) => (next ? onOpenChange(true) : close())}>
      <DialogContent size="lg" aria-describedby={undefined} showCloseButton={false} className="gap-2 p-3 font-sans">
        <DialogTitle className="sr-only">Capture to today’s note</DialogTitle>
        <Textarea
          variant="bare"
          autoFocus
          rows={2}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault()
              void submit()
            }
          }}
          placeholder="A thought, a link, a pasted clip… it goes to today’s note"
          aria-label="Capture to today’s note"
          // Grows with a pasted clip, then scrolls inside the box: a short window keeps it on screen.
          className="field-sizing-content max-h-[min(16rem,45vh)] min-h-12 w-full resize-none overflow-y-auto text-base"
        />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-ink-faint">
          <span><Keys keys={['Enter']} className="mr-1 align-middle" />add</span>
          <span><Keys keys={['Shift', 'Enter']} className="mr-1 align-middle" />new line</span>
          <span><Keys keys={['Esc']} className="mr-1 align-middle" />close</span>
          <TextButton
            variant="muted"
            className="ml-auto inline-flex items-center gap-1 text-xs"
            onClick={() => {
              close()
              onOpenNote()
            }}
          >
            Open today’s note <Keys keys={SHORTCUTS.openDailyNote} className="align-middle" />
          </TextButton>
        </div>
      </DialogContent>
    </Dialog>
  )
}
