import { renderTableToMarkdown } from '@tiptap/extension-table'
import type { JSONContent, MarkdownRendererHelpers } from '@tiptap/react'

// The note editor's document as markdown (2026-12-28, notes keep what is in
// them). Every save rewrites the whole file from the document, so whatever this
// can't write is deleted from the note. Blocks nest here as they do in the
// editor: a list in a quote is written by the same code as a list on its own.
// What the editor has no block for is held as source: see extensions/note-source.ts.

// Zero-width space used as invisible marker for blank lines
export const BLANK_LINE_MARKER = '\u200B'

export type JsonNode = {
  type?: string
  content?: JsonNode[]
  text?: string
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>
  attrs?: Record<string, unknown>
}

const str = (value: unknown) => (typeof value === 'string' ? value : '')

/**
 * Pre-process markdown to preserve blank lines before parsing: each one past
 * the first between two blocks becomes a paragraph holding the marker.
 * Not in a code fence or a comment, where blank lines are content, nor before
 * an indented line, where the marker would end the list the line belongs to.
 */
export function preprocessMarkdown(markdown: string): string {
  const verbatim = verbatimSpans(markdown)
  return markdown.replace(/\n{3,}(?![ \t\n])/g, (run, at: number) => (
    verbatim.some(([start, end]) => at >= start && at < end) ? run : '\n\n' + (BLANK_LINE_MARKER + '\n\n').repeat(run.length - 2)
  ))
}

/** Where the code fences and multi-line comments are, up to the newline that ends them. */
function verbatimSpans(markdown: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  let open: { start: number; end: RegExp } | null = null
  let at = 0
  for (const line of markdown.split('\n')) {
    if (open) {
      if (open.end.test(line)) {
        spans.push([open.start, at + line.length])
        open = null
      }
    } else {
      const fence = /^[ \t>]*(?:(?:[-*+]|\d+[.)])[ \t]+)*(`{3,}(?=[^`]*$)|~{3,})/.exec(line)?.[1]
      if (fence) open = { start: at, end: new RegExp(`^[ \\t>]*${fence[0]}{${fence.length},}[ \\t]*$`) }
      else if (/^[ \t>]*<!--/.test(line) && !line.includes('-->')) open = { start: at, end: /-->/ }
    }
    at += line.length + 1
  }
  if (open) spans.push([open.start, markdown.length])
  return spans
}

// Post-process to clean up any zero-width spaces in the output
export function postprocessMarkdown(markdown: string): string {
  return markdown.replaceAll(BLANK_LINE_MARKER, '')
}

/** A run of backticks longer than any in `text`, and at least `min`. */
function backticks(text: string, min: number): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length))
  return '`'.repeat(longest >= min ? longest + 1 : min)
}

function codeSpan(text: string): string {
  const ticks = backticks(text, 1)
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : ''
  return ticks + pad + text + pad + ticks
}

/** A link's target, in the form that allows spaces and lone parentheses when it has any. */
function target(href: string, title?: unknown): string {
  const plain = !/[\s<>]/.test(href) && !/[()]/.test(href.replace(/\([^()]*\)/g, ''))
  return (plain ? href : `<${href}>`) + (title ? ` "${str(title).replaceAll('"', '\\"')}"` : '')
}

function imageToMarkdown({ attrs = {} }: JsonNode): string {
  // Written as an <img> with a size or a style: that tag, as it was.
  const image = str(attrs.html) || `![${str(attrs.alt)}](${target(str(attrs.src), attrs.title)})`
  return attrs.link ? `[${image}](${target(str(attrs.link))})` : image
}

type Mark = { type: string; attrs?: Record<string, unknown> }
type Piece = { text: string; marks: Mark[] }

const WRAPPERS: Record<string, (mark: Mark) => [string, string]> = {
  bold: () => ['**', '**'],
  italic: () => ['*', '*'],
  strike: () => ['~~', '~~'],
  underline: () => ['<u>', '</u>'],
  link: (mark) => ['[', `](${target(str(mark.attrs?.href), mark.attrs?.title)})`],
}
/** The marks written here. `code` and `sourceText` are part of a piece's text. */
export const MARK_TYPES = [...Object.keys(WRAPPERS), 'code', 'sourceText']

const sameMark = (a: Mark, b: Mark) => a.type === b.type && a.attrs?.href === b.attrs?.href

function toPiece(child: JsonNode): Piece {
  const all = (child.marks ?? []) as Mark[]
  // A link with no target has nothing to write.
  const marks = all.filter((mark) => mark.type in WRAPPERS && (mark.type !== 'link' || mark.attrs?.href))
  switch (child.type) {
    case 'text': {
      const text = child.text ?? ''
      if (all.some((mark) => mark.type === 'code')) return { text: codeSpan(text), marks }
      const source = all.find((mark) => mark.type === 'sourceText')?.attrs
      const char = str(source?.char)
      // Edited since it was read: just the text.
      if (!char || text.split(char).join('') !== '') return { text, marks }
      return { text: str(source?.source).repeat(text.length / char.length), marks }
    }
    case 'wikiLink': {
      const path = str(child.attrs?.path)
      const label = str(child.attrs?.label)
      return { text: path ? `[[${path}${label ? `|${label}` : ''}]]` : '', marks }
    }
    case 'inlineSource':
      return { text: str(child.attrs?.source), marks }
    case 'hardBreak':
      return { text: '\n', marks }
    default:
      return { text: inlineToMarkdown(child), marks }
  }
}

// Convert a node's inline content (text + marks + wikiLinks + hardBreaks) to markdown text
function inlineToMarkdown(node: JsonNode): string {
  const pieces = (node.content ?? []).map(toPiece).filter((piece) => piece.text)
  let out = ''
  const open: Mark[] = []
  const close = (keep: number) => {
    if (open.length === keep) return
    // "**bold **" is not bold: spaces go outside.
    const end = out.trimEnd()
    const space = out.slice(end.length)
    out = end
    while (open.length > keep) {
      const mark = open.pop()!
      out += WRAPPERS[mark.type](mark)[1]
    }
    out += space
  }
  /** How many pieces from `index` on have `mark`: the longest-lasting goes outermost. */
  const lasts = (mark: Mark, index: number) => {
    let end = index
    while (pieces[end]?.marks.some((other) => sameMark(other, mark))) end++
    return end
  }
  pieces.forEach(({ text, marks }, index) => {
    const blank = !text.trim()
    let keep = 0
    while (keep < open.length && marks.some((mark) => sameMark(mark, open[keep]))) keep++
    close(keep)
    if (blank) {
      out += text
      return
    }
    const added = marks.filter((mark) => !open.some((other) => sameMark(mark, other)))
    if (added.length) {
      const start = text.trimStart()
      out += text.slice(0, text.length - start.length)
      text = start
      const order = added.map((mark) => ({ mark, end: lasts(mark, index) })).sort((a, b) => b.end - a.end)
      for (const { mark } of order) {
        out += WRAPPERS[mark.type](mark)[0]
        open.push(mark)
      }
    }
    out += text
  })
  close(0)
  return out
}

const LISTS = new Set(['bulletList', 'orderedList', 'taskList'])
const isList = (node: JsonNode) => LISTS.has(node.type ?? '')

/** `text` with `first` before its first line and `rest` before the others. */
function prefixLines(text: string, first: string, rest: string): string {
  return text.split('\n').map((line, i) => {
    const prefix = i === 0 ? first : rest
    return line ? prefix + line : i === 0 ? first : prefix.trimEnd()
  }).join('\n')
}

function listToMarkdown(list: JsonNode): string {
  const start = typeof list.attrs?.start === 'number' ? list.attrs.start : 1
  return (list.content ?? []).map((item, index) => {
    const marker = list.type === 'orderedList' ? `${start + index}. ` : '- '
    const box = list.type === 'taskList' ? `[${item.attrs?.checked ? 'x' : ' '}] ` : ''
    const [first = { type: 'paragraph' }, ...rest] = item.content ?? []
    let text = box + blockToMarkdown(first)
    let previous = first
    for (const block of rest) {
      const next = blockToMarkdown(block)
      if (!next) continue // Markdown has no empty paragraph inside a list.
      // An item can't start with a blank line, and a list under its text needs none.
      const tight = !text || (isList(block) && (previous.type === 'paragraph' || isList(previous)) && !(block.type === 'orderedList' && (block.attrs?.start ?? 1) !== 1))
      text += (tight ? '\n' : separator(previous, block)) + next
      previous = block
    }
    // What is in an item lines up with the item's text.
    return prefixLines(text, marker, ' '.repeat(marker.length))
  }).join('\n')
}

/** "[!NOTE]" and the like, which makes a quote a callout when the text follows on the next line. */
const CALLOUT_LABEL = /^\[![A-Za-z]+\][+-]?$/

function quoteToMarkdown(quote: JsonNode): string {
  const blocks = (quote.content ?? [])
    .map((node) => ({ node, text: blockToMarkdown(node) }))
    .filter(({ text }, i) => i === 0 || text)
  const text = blocks.map(({ node, text }, i) => {
    if (i === 0) return text
    const callout = i === 1 && node.type === 'paragraph' && CALLOUT_LABEL.test(blocks[0].text)
    return (callout ? '\n' : separator(blocks[i - 1].node, node)) + text
  }).join('')
  return prefixLines(text, '> ', '> ')
}

/** Between two blocks: a blank line, unless the note had none or it would come back as more than one. */
function separator(previous: JsonNode, next: JsonNode): string {
  // One list in the note, shown as two because a checkbox can't sit among plain bullets.
  if ((previous.type === 'taskList' && next.type === 'bulletList') || (previous.type === 'bulletList' && next.type === 'taskList')) return '\n'
  if (previous.attrs?.tightAfter || next.attrs?.tightBefore) return '\n'
  return '\n\n'
}

function cellBlockToMarkdown(node: JsonNode): string {
  if (node.type === 'paragraph') return inlineToMarkdown(node)
  if (node.type === 'codeBlock') return codeSpan((node.content ?? []).map((child) => child.text ?? '').join(''))
  if (node.type === 'image') return imageToMarkdown(node)
  return blockToMarkdown(node)
}

// Adapter for tiptap's first-party renderTableToMarkdown. Only renderChildren is
// actually invoked — the other helpers are stubs to satisfy the type.
const tableRenderHelpers: MarkdownRendererHelpers = {
  // A cell is one line, and a bare "|" would end it.
  renderChildren: (nodes) => (Array.isArray(nodes) ? nodes : [nodes])
    .map((node) => cellBlockToMarkdown(node as JsonNode).replaceAll('|', '\\|').replaceAll('\n', '<br>'))
    .join('<br>'),
  wrapInBlock: (prefix, content) => prefix + content,
  indent: (content) => content,
}

const DATA_BLOCKS: Record<string, { fence: string; empty: string }> = {
  taskBlock: { fence: 'task', empty: '{}' },
  promptBlock: { fence: 'prompt', empty: '' },
  imageBlock: { fence: 'image', empty: '{}' },
  embedBlock: { fence: 'embed', empty: '{}' },
  iframeBlock: { fence: 'iframe', empty: '{}' },
  chartBlock: { fence: 'chart', empty: '{}' },
  tableBlock: { fence: 'table', empty: '{}' },
  calendarBlock: { fence: 'calendar', empty: '{}' },
  emailBlock: { fence: 'email', empty: '{}' },
  emailsBlock: { fence: 'emails', empty: '{}' },
  transcriptBlock: { fence: 'transcript', empty: '{}' },
  mermaidBlock: { fence: 'mermaid', empty: '' },
}

// Serialize a single block to its markdown string. Empty paragraphs (or blank-marker
// paragraphs) return '' to signal "blank line slot" for the join logic in serializeBlocksToMarkdown.
function blockToMarkdown(node: JsonNode): string {
  const data = DATA_BLOCKS[node.type ?? '']
  if (data) return '```' + data.fence + '\n' + (str(node.attrs?.data) || data.empty) + '\n```'
  switch (node.type) {
    case 'paragraph': {
      const text = inlineToMarkdown(node)
      return text.trim() === BLANK_LINE_MARKER ? '' : text
    }
    case 'heading':
      return '#'.repeat((node.attrs?.level as number) || 1) + ' ' + inlineToMarkdown(node)
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return listToMarkdown(node)
    case 'blockquote':
      return quoteToMarkdown(node)
    case 'table':
      return renderTableToMarkdown(node as JSONContent, tableRenderHelpers, { cellLineSeparator: '<br>' }).trim()
    case 'codeBlock': {
      const text = (node.content ?? []).map((child) => child.text ?? '').join('')
      const language = str(node.attrs?.language)
      const info = str(node.attrs?.info)
      const fence = backticks(text, 3)
      return fence + (info.split(/\s/)[0] === language ? info : language) + '\n' + text + '\n' + fence
    }
    case 'horizontalRule':
      return '---'
    case 'image':
      return imageToMarkdown(node)
    case 'blockSource':
      return str(node.attrs?.source)
    // On its way to being an image.
    case 'imageUploadPlaceholder':
      return ''
    default:
      // No block should get here (a test holds the editor's schema to that),
      // but if one does, its text is worth more than its shape.
      return node.content?.some((child) => child.type === 'text') ? inlineToMarkdown(node) : serializeBlocksToMarkdown(node.content ?? [])
  }
}

// Pure helper: serialize a slice of top-level block nodes to markdown.
// Custom join: content blocks get \n\n before them, empty blocks add \n each.
// 1 empty paragraph = 3 newlines on disk (1 blank line).
export function serializeBlocksToMarkdown(blocks: JsonNode[]): string {
  return blocks.map((node, i) => {
    const text = blockToMarkdown(node)
    if (i === 0) return text
    if (!text) return '\n'
    return separator(blocks[i - 1], node) + text
  }).join('')
}

const lineCount = (text: string) => text.split('\n').length

/** The line of a list's or quote's markdown, from 0, that its child at `index` starts on. */
export function childLine(container: JsonNode, index: number): number {
  const children = container.content ?? []
  const through = (from: number) => lineCount(blockToMarkdown({ ...container, content: children.slice(from, index + 1) }))
  return through(0) - through(index)
}
