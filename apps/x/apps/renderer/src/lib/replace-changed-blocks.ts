import { createDocument, type Editor } from '@tiptap/core'
import { Fragment, type Node as ProseMirrorNode } from '@tiptap/pm/model'
import type { Transaction } from '@tiptap/pm/state'
import { diffArrays } from 'diff'

// Show new markdown in an open editor by replacing only what differs
// (2026-12-27, safe note saves). Text from an agent or a recording can arrive
// while the user types in the note. Replacing the whole document and putting
// the caret back at its old offset would leave them typing somewhere else.

const childrenOf = (node: ProseMirrorNode) => Array.from({ length: node.childCount }, (_, i) => node.child(i))
const sizeOf = (nodes: ProseMirrorNode[]) => nodes.reduce((sum, node) => sum + node.nodeSize, 0)

/** Markdown drops the spaces that end a line, so the one just typed before the next word is not a difference. */
function withoutLineEnds(node: ProseMirrorNode): ProseMirrorNode {
  if (node.isTextblock) {
    const last = node.lastChild
    const spaces = last?.isText ? last.text!.length - last.text!.trimEnd().length : 0
    return spaces ? node.cut(0, node.content.size - spaces) : node
  }
  return node.childCount ? node.copy(Fragment.from(childrenOf(node).map(withoutLineEnds))) : node
}

/** Make `old`, which sits at `pos`, into `next`. */
function replaceNode(tr: Transaction, pos: number, old: ProseMirrorNode, next: ProseMirrorNode) {
  if (old.sameMarkup(next) && old.isTextblock) {
    const start = old.content.findDiffStart(next.content)
    const end = old.content.findDiffEnd(next.content)
    if (start === null || !end) return
    const overlap = Math.max(0, start - Math.min(end.a, end.b))
    tr.replace(pos + 1 + start, pos + 1 + end.a + overlap, next.slice(start, end.b + overlap))
  } else if (old.sameMarkup(next) && old.childCount && next.childCount) {
    replaceChildren(tr, pos + 1, old, next)
  } else {
    tr.replaceWith(pos, pos + old.nodeSize, next)
  }
}

/** Make the children of `old`, the first of which sits at `pos`, into those of `next`. */
function replaceChildren(tr: Transaction, pos: number, old: ProseMirrorNode, next: ProseMirrorNode) {
  const edits: Array<{ at: number; removed: ProseMirrorNode[]; added: ProseMirrorNode[] }> = []
  const before = childrenOf(old)
  let index = 0
  let at = pos
  let open: (typeof edits)[number] | null = null
  const same = (a: ProseMirrorNode, b: ProseMirrorNode) => a.eq(b) || withoutLineEnds(a).eq(withoutLineEnds(b))
  for (const part of diffArrays(before, childrenOf(next), { comparator: same })) {
    if (part.added || part.removed) {
      if (!open) edits.push(open = { at, removed: [], added: [] })
      open[part.removed ? 'removed' : 'added'].push(...part.value)
    } else {
      open = null
    }
    // An unchanged run is reported with the new nodes, which can be shorter by
    // the spaces ignored above, so measure the old ones.
    if (!part.added) {
      at += sizeOf(before.slice(index, index += part.value.length))
    }
  }
  // Bottom up, so the positions above stay true.
  for (const { at, removed, added } of edits.reverse()) {
    // Change blocks in place where they correspond; add or remove the rest.
    let pairs = 0
    if (removed.length === added.length) pairs = removed.length
    else while (pairs < removed.length && pairs < added.length && removed[pairs].sameMarkup(added[pairs])) pairs++
    const rest = at + sizeOf(removed.slice(0, pairs))
    if (removed.length !== added.length) tr.replaceWith(rest, at + sizeOf(removed), added.slice(pairs))
    for (let i = pairs - 1; i >= 0; i--) replaceNode(tr, at + sizeOf(removed.slice(0, i)), removed[i], added[i])
  }
}

export function replaceChangedBlocks(editor: Editor, markdown: string): void {
  const storage = editor.storage as unknown as { markdown: { parser: { parse: (text: string) => string } } }
  let next = createDocument(storage.markdown.parser.parse(markdown), editor.schema)
  const { tr, doc, selection } = editor.state
  // Markdown can't hold the empty line at the end of a note either. If the user
  // has just started one, leave it for them to type in.
  const last = doc.lastChild
  if (doc.childCount > 1 && last?.isTextblock && !last.childCount && selection.from > doc.content.size - last.nodeSize && next.lastChild?.childCount !== 0) {
    next = next.copy(next.content.addToEnd(last))
  }
  replaceChildren(tr, 0, doc, next)
  // Not the user's edit: undo leaves it alone.
  editor.view.dispatch(tr.setMeta('addToHistory', false))
}
