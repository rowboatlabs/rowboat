import { Extension, Mark, Node } from '@tiptap/core'

// Markdown the note editor has no block for, kept as it was written
// (2026-12-28, notes keep what is in them). A save rewrites the whole file from
// the document, so anything the parser drops (a comment, an HTML tag, a link
// definition) used to be gone from the note at the first keystroke. Here it
// becomes a small piece of source in the document, which the save writes back.
// Only the Brain editor uses this: Spaces has editors of its own.

// The parts of markdown-it used here. tiptap-markdown brings the library, and
// it is not a dependency of the renderer's own.
type Token = {
  type: string
  content: string
  markup: string
  info: string
  map: [number, number] | null
  children: Token[] | null
  attrSet: (name: string, value: string) => void
}
type BlockState = {
  src: string
  line: number
  blkIndent: number
  bMarks: number[]
  tShift: number[]
  push: (type: string, tag: string, nesting: number) => Token
  getLines: (begin: number, end: number, indent: number, keepLastLF: boolean) => string
}
type BlockRule = (state: BlockState, startLine: number, endLine: number, silent: boolean) => boolean
type MarkdownIt = {
  block: { ruler: { __rules__: Array<{ name: string; fn: BlockRule; alt: string[] }>; at: (name: string, rule: BlockRule, options: { alt: string[] }) => void } }
  core: { ruler: { before: (name: string, own: string, rule: (state: { src: string; tokens: Token[] }) => void) => void } }
}

const escapeHtml = (text: string) => text.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
const inlineSource = (source: string) => `<span data-inline-source="${escapeHtml(source)}"></span>`

/** Tags the editor has a mark or a node for, when they carry nothing else. */
const EDITABLE_TAGS = new Set(['b', 'strong', 'i', 'em', 's', 'del', 'strike', 'u', 'code'])
const TAG = /^<(\/?)([a-z][a-z0-9-]*)\s*\/?>$/i
const IMAGE = /^<img\s(?:[^>"']|"[^"]*"|'[^']*')*>$/i

const image = (tag: string) => tag.replace(/^<img/i, `<img data-html="${escapeHtml(tag)}"`)

function keepInlineSource(children: Token[]) {
  const open: Array<{ name: string; token: Token }> = []
  for (const token of children) {
    if (token.type === 'text_special') {
      // "\*" or "&lt;": the character, with how it was written.
      if (token.markup !== token.content) {
        const text = escapeHtml(token.content)
        token.type = 'html_inline'
        token.content = `<span data-source-text="${escapeHtml(token.markup)}" data-char="${text}">${text}</span>`
      }
      continue
    }
    if (token.type !== 'html_inline') continue
    const tag = token.content
    // The box of a "- [ ]", which the task list's plugin has already made.
    if (tag.startsWith('<input class="task-list-item-checkbox"')) continue
    const [, closing, rawName] = TAG.exec(tag) ?? []
    const name = rawName?.toLowerCase()
    if (name === 'br') continue
    if (IMAGE.test(tag)) {
      token.content = image(tag)
      continue
    }
    token.content = inlineSource(tag)
    if (!name || !EDITABLE_TAGS.has(name)) continue
    // Only as a pair: half of one would be dropped.
    if (!closing) open.push({ name, token })
    else if (open.at(-1)?.name === name) {
      open.pop()!.token.content = `<${name}>`
      token.content = `</${name}>`
    }
  }
}

const configured = new WeakSet<MarkdownIt>()

function setup(md: MarkdownIt) {
  // Called before every parse.
  if (configured.has(md)) return
  configured.add(md)

  // A link definition leaves nothing in the document, so its links are written
  // inline and unused ones, such as "[//]: # (a comment)", would be lost. And
  // "[^1]: word" is a footnote, not a definition.
  const reference = md.block.ruler.__rules__.find((rule) => rule.name === 'reference')!
  const define = reference.fn
  md.block.ruler.at('reference', (state, startLine, endLine, silent) => {
    const from = state.bMarks[startLine] + state.tShift[startLine]
    if (state.src.startsWith('[^', from)) return false
    if (!define(state, startLine, endLine, silent)) return false
    if (!silent) {
      const token = state.push('html_block', '', 0)
      token.map = [startLine, state.line]
      token.content = state.getLines(startLine, state.line, state.blkIndent, true)
    }
    return true
  }, { alt: reference.alt })

  md.core.ruler.before('text_join', 'note_source', (state) => {
    const lines = state.src.split('\n')
    const hasText = (line: number) => Boolean(lines[line]?.replace(/^[\s>]+/, ''))
    for (const token of state.tokens) {
      if (token.type === 'inline') keepInlineSource(token.children ?? [])
      else if (token.type === 'fence' && /\s/.test(token.info.trim())) token.attrSet('data-info', token.info.trim())
      else if (token.type === 'html_block') {
        const source = token.content.trimEnd()
        if (IMAGE.test(source)) {
          token.content = image(source)
          continue
        }
        const [start, end] = token.map ?? [0, 0]
        const flags = [
          // Agents find their place by comments on the line above or below.
          source.startsWith('<!--') && start > 0 && hasText(start - 1) ? ' data-tight-before="true"' : '',
          hasText(end) ? ' data-tight-after="true"' : '',
        ].join('')
        token.content = `<div data-block-source="${escapeHtml(source)}"${flags}></div>`
      }
    }
  })
}

/**
 * Lists as the editor can hold them. It has bullets or checkboxes, not both in
 * one list, and no numbered checkboxes: read as they come, a mixed list gained
 * an empty checkbox for each plain item.
 */
function normalizeLists(root: HTMLElement) {
  for (const list of root.querySelectorAll('ol.contains-task-list')) {
    list.classList.remove('contains-task-list')
    for (const item of list.querySelectorAll(':scope > .task-list-item')) {
      item.classList.remove('task-list-item')
      const box = item.querySelector('input')
      box?.replaceWith(box.checked ? '[x]' : '[ ]')
    }
  }
  for (const list of root.querySelectorAll('ul')) {
    const items = [...list.children]
    for (const item of items) {
      // A checkbox with no text yet, which the parser takes for text.
      const line = item.firstElementChild?.matches('p') ? item.firstElementChild : item
      const first = line.firstChild
      const box = first?.nodeType === 3 ? /^\[([ xX])\]\s*$/.exec(first.nodeValue ?? '') : null
      const next = first?.nextSibling
      if (!box || (next && !(next as Element).matches?.('ul, ol, blockquote, pre'))) continue
      const input = document.createElement('input')
      input.type = 'checkbox'
      input.toggleAttribute('checked', box[1] !== ' ')
      line.replaceChild(input, first!)
      item.classList.add('task-list-item')
    }
    const isTask = (item: Element) => item.classList.contains('task-list-item')
    if (!items.some(isTask)) continue
    let run = list
    items.forEach((item, i) => {
      if (i > 0 && isTask(item) !== isTask(items[i - 1])) {
        const next = document.createElement('ul')
        run.after(next)
        run = next
      }
      if (run !== list) run.append(item)
      run.classList.toggle('contains-task-list', isTask(item))
    })
  }
}

const sourceAttribute = (name: string) => ({
  source: {
    default: '',
    parseHTML: (element: HTMLElement) => element.getAttribute(name) ?? '',
    renderHTML: (attrs: Record<string, unknown>) => ({ [name]: attrs.source }),
  },
})

const flagAttribute = (attr: string, name: string) => ({
  [attr]: {
    default: false,
    parseHTML: (element: HTMLElement) => element.hasAttribute(name),
    renderHTML: (attrs: Record<string, unknown>) => (attrs[attr] ? { [name]: 'true' } : {}),
  },
})

type SerializerState = { write: (text: string) => void; closeBlock: (node: unknown) => void }
type SourceNode = { attrs: { source: string } }

const InlineSource = Node.create({
  name: 'inlineSource',
  group: 'inline',
  inline: true,
  atom: true,
  addAttributes: () => sourceAttribute('data-inline-source'),
  parseHTML: () => [{ tag: 'span[data-inline-source]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['span', { ...HTMLAttributes, class: 'note-source' }, node.attrs.source as string],
  renderText: ({ node }) => node.attrs.source as string,
  addStorage: () => ({
    markdown: { serialize: (state: SerializerState, node: SourceNode) => state.write(node.attrs.source), parse: {} },
  }),
})

const BlockSource = Node.create({
  name: 'blockSource',
  group: 'block',
  atom: true,
  addAttributes: () => ({
    ...sourceAttribute('data-block-source'),
    ...flagAttribute('tightBefore', 'data-tight-before'),
    ...flagAttribute('tightAfter', 'data-tight-after'),
  }),
  parseHTML: () => [{ tag: 'div[data-block-source]' }],
  renderHTML: ({ node, HTMLAttributes }) => ['div', { ...HTMLAttributes, class: 'note-source' }, node.attrs.source as string],
  renderText: ({ node }) => node.attrs.source as string,
  addStorage: () => ({
    markdown: {
      serialize: (state: SerializerState, node: SourceNode) => { state.write(node.attrs.source); state.closeBlock(node) },
      parse: {},
    },
  }),
})

/** Text written as an escape or an entity: "\*", "&lt;". */
const SourceText = Mark.create({
  name: 'sourceText',
  inclusive: false,
  addAttributes: () => ({
    source: {
      default: '',
      parseHTML: (element: HTMLElement) => element.getAttribute('data-source-text') ?? '',
      renderHTML: (attrs) => ({ 'data-source-text': attrs.source }),
    },
    char: {
      default: '',
      parseHTML: (element: HTMLElement) => element.getAttribute('data-char') ?? '',
      renderHTML: (attrs) => ({ 'data-char': attrs.char }),
    },
  }),
  parseHTML: () => [{ tag: 'span[data-source-text]' }],
  renderHTML: ({ HTMLAttributes }) => ['span', HTMLAttributes, 0],
  addStorage: () => ({
    markdown: { serialize: { open: '', close: '' }, parse: {} },
  }),
})

export const NoteSource = Extension.create({
  name: 'noteSource',
  // Before the task list's own pass over the parsed lists.
  priority: 1000,
  addExtensions: () => [InlineSource, BlockSource, SourceText],
  addGlobalAttributes: () => [
    {
      types: ['codeBlock'],
      attributes: {
        // The rest of the line after the language: ```js title="a.js"
        info: { default: null, rendered: false, parseHTML: (element) => element.querySelector('code')?.getAttribute('data-info') ?? null },
      },
    },
    {
      types: ['image'],
      attributes: {
        /** The <img> tag it was written as. */
        html: { default: null, rendered: false, parseHTML: (element) => element.getAttribute('data-html') },
        /** Where a linked image leads: a link is a mark, which a block can't have. */
        link: { default: null, rendered: false, parseHTML: (element) => element.getAttribute('data-link') },
      },
    },
  ],
  addStorage: () => ({
    markdown: {
      parse: {
        setup,
        updateDOM(element: HTMLElement) {
          normalizeLists(element)
          for (const link of element.querySelectorAll('a[href]')) {
            const images = link.querySelectorAll('img')
            for (const img of images) img.setAttribute('data-link', link.getAttribute('href')!)
            if (images.length && !link.textContent?.trim()) link.replaceWith(...images)
          }
        },
      },
    },
  }),
})
