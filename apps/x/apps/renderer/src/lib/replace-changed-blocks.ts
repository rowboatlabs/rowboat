import { createDocument, type Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { diffArrays } from 'diff'

// Show new markdown in an open editor by replacing only the blocks that differ
// (2026-12-27, safe note saves). A save can now bring someone else's lines into
// a note while the user types in it. Replacing the whole document and putting
// the caret back at its old offset would leave them typing somewhere else.

const blocksOf = (doc: ProseMirrorNode) => Array.from({ length: doc.childCount }, (_, i) => doc.child(i))

/** Replace [from, to) of the document with blocks, touching as little inside them as possible. */
function replaceBlocks(tr: Transaction, from: number, to: number, blocks: ProseMirrorNode[]) {
  const whole = tr.doc.type.create(null, blocks)
  const old = tr.doc.type.create(null, tr.doc.slice(from, to).content)
  const start = old.content.findDiffStart(whole.content)
  const end = old.content.findDiffEnd(whole.content)
  if (start !== null && end && old.childCount > 0 && blocks.length > 0) {
    const overlap = Math.max(0, start - Math.min(end.a, end.b))
    const step = tr.steps.length
    try {
      tr.replace(from + start, from + end.a + overlap, whole.slice(start, end.b + overlap))
      if (tr.doc.slice(from, from + whole.content.size).content.eq(whole.content)) return
    } catch { /* it did not fit: replace the blocks whole */ }
    if (tr.steps.length > step) {
      // Already applied but wrong: put the blocks themselves right.
      const grown = tr.mapping.slice(step).map(to, 1)
      tr.replaceWith(from, grown, blocks)
      return
    }
  }
  tr.replaceWith(from, to, blocks)
}

export function replaceChangedBlocks(editor: Editor, markdown: string): void {
  const storage = editor.storage as unknown as { markdown: { parser: { parse: (text: string) => string } } }
  const next = createDocument(storage.markdown.parser.parse(markdown), editor.schema)
  const { tr, doc } = editor.state
  const before = blocksOf(doc)
  const after = blocksOf(next)

  const edits: Array<{ from: number; to: number; blocks: ProseMirrorNode[] }> = []
  let at = 0
  let oldIndex = 0
  let newIndex = 0
  let open: (typeof edits)[number] | null = null
  for (const part of diffArrays(before, after, { comparator: (a, b) => a.eq(b) })) {
    const count = part.value.length
    if (!part.added) {
      const size = before.slice(oldIndex, oldIndex + count).reduce((sum, node) => sum + node.nodeSize, 0)
      if (part.removed) {
        if (!open) edits.push(open = { from: at, to: at, blocks: [] })
        open.to = at + size
      } else {
        open = null
        newIndex += count
      }
      at += size
      oldIndex += count
    } else {
      if (!open) edits.push(open = { from: at, to: at, blocks: [] })
      open.blocks.push(...after.slice(newIndex, newIndex + count))
      newIndex += count
    }
  }
  // Bottom up, so the positions above stay true.
  for (const edit of edits.reverse()) replaceBlocks(tr, edit.from, edit.to, edit.blocks)
  // Not the user's edit: undo leaves it alone.
  editor.view.dispatch(tr.setMeta('addToHistory', false))
}
