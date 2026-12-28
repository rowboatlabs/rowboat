import { act, cleanup, render } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Some modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => [], on: () => () => {}, send: () => {} } })
// It imports .css from node_modules, which vitest leaves to Node.
vi.mock('react-tweet', () => ({ Tweet: () => null }))
vi.mock('@/contexts/theme-context', () => ({ useTheme: () => ({ resolvedTheme: 'light' }) }))

import { MarkdownEditor } from './markdown-editor'
import { MARK_TYPES } from '@/lib/note-markdown'

// A save writes the whole note from the editor's document (2026-12-28, notes
// keep what is in them), so typing one character used to delete whatever the
// editor couldn't write back, anywhere in the note.

afterEach(() => { cleanup() })

function open(content: string) {
  const onChange = vi.fn()
  const view = render(<MarkdownEditor content={content} onChange={onChange} />)
  const editor = (view.container.querySelector('.ProseMirror') as unknown as { editor: Editor }).editor
  return { editor, view, saved: () => onChange.mock.lastCall?.[0] as string }
}

/** Open a note with `body` in it, type one character above it, and return `body` as saved. */
function save(body: string): string {
  const { editor, view, saved } = open(`Top\n\n${body}\n\nEnd`)
  act(() => { editor.view.dispatch(editor.state.tr.insertText('!', 4)) })
  const text = saved()
  view.unmount()
  expect(text.startsWith('Top!\n\n')).toBe(true)
  expect(text.trimEnd().endsWith('\n\nEnd')).toBe(true)
  return text.trimEnd().slice('Top!\n\n'.length, -'\n\nEnd'.length)
}

const UNCHANGED: Record<string, string> = {
  'a bullet list in a quote': '> Before you go:\n>\n> - one\n> - two',
  'a numbered list in a quote': '> 1. one\n> 2. two',
  'a checklist in a quote': '> - [ ] one\n> - [x] two',
  'a list in a callout': '> [!NOTE]\n> Before you go:\n>\n> - one\n>   - nested\n> - two',
  'a callout with paragraphs': '> [!WARNING]\n> one\n>\n> two',
  'a quote in a quote': '> a\n>\n> > b\n> >\n> > > c',
  'a quote in a list': '- a\n\n  > q\n  >\n  > - deep\n- b',
  'code in a quote': '> x\n>\n> ```js\n> let a\n>\n> let b\n> ```',
  'code in a list': '- run\n\n  ```sh\n  ls\n\n\n  pwd\n  ```\n- next',
  'a heading, a divider and a table in a quote': '> ## Title\n>\n> ---\n>\n> | a   | b   |\n> | --- | --- |\n> | 1   | 2   |',
  'an image in a list': '- shot\n\n  ![a](b.png)',
  'paragraphs in a list item': '- a\n\n  more\n- b',
  'text after a nested list': '- a\n  - b\n\n  more',
  'bullets under a number': '1. a\n   - b\n   - c\n2. d',
  'bullets under a two-digit number': '9. a\n10. b\n    - c',
  'a list that starts at 3': '3. three\n4. four',
  'bullets and checkboxes in one list': '- plain\n- [ ] task\n- [x] done\n- plain again',
  'numbered checkboxes': '1. [ ] one\n2. [x] two',
  'an empty checkbox': '- [ ] one\n- [ ]\n- [x] two',

  'strikethrough': 'a ~~old~~ new',
  'strikethrough in a checkbox, a heading and a table': '- [x] ~~done~~\n\n## ~~Old~~ new\n\n| ~~a~~ | b   |\n| ----- | --- |\n| 1     | 2   |',
  'underline': 'a <u>line</u> b',
  'marks that overlap': '**bold *both*** and *it **both***',
  'a mark across a link': '**see [the doc](https://a.b/c) now**',
  'a bold wiki link': '**[[People/Ada.md]]**',
  'linked code': '[`npm i`](https://a.b/c)',
  'bold code': '**`x`**',
  'code with a backtick': '``a`b`` and `` `c` ``',
  'a link with a lone parenthesis': '[a](<file).md>)',

  'a comment on its own': '<!-- keep\n\n\nme -->',
  'a comment in a line': 'a <!-- keep --> b',
  'a comment in a checkbox': '- [ ] call Sam <!-- id:t8k2m4q9z -->',
  'a comment in a quote and in a list': '> a <!-- q -->\n\n- b <!-- l -->',
  'an agent region': '<!--task-target:ab12-->\nThe *result*.\n\n- one\n<!--/task-target:ab12-->',
  'HTML the editor cannot draw': 'H<sub>2</sub>O and <span style="color: red">red</span>',
  'a details block': '<details>\n<summary>More</summary>\n\n- hidden\n\n</details>',
  'an HTML block': '<div align="center">\n  <b>Hi</b>\n</div>',
  'half a tag': 'a <b> b </i> c',
  'a type in angle brackets': 'a List<string> b',
  'an image tag with a size': '<img src="a.png" width="300">',

  'escapes and entities': 'a \\*b\\* 2 \\* 3 \\[ \\] &lt;b&gt; &amp;amp; &copy;',
  'headings below the third level': '#### four\n\n##### five\n\n###### six',
  'code holding a fence': '````md\n```js\n1\n```\n````',
  'a code block with more than a language': '```js title="a.js"\n1\n```',
  'blank lines in code': '```\na\n\n\n\nb\n```\n\n\nafter',
  'a list of emails': '```emails\n{"title":"Today","emails":[]}\n```',
  'a footnote': 'x[^1]\n\n[^1]: note\n[^long]: a longer note',
  'a hidden comment written as a link': '[//]: # (keep)',
  'an image with a title': '![a](b.png "Title")',
  'a linked image': '[![a](b.png)](https://a.b/c)',
  'a table with pipes, breaks and alignment': '| a      | b    |\n| :------ | ----: |\n| x \\| y | 1<br>2 |',
  'blank lines between blocks': 'a\n\n\n\nb\n\n\n- c',
}

/** Written another way, but nothing lost. */
const REWRITTEN: Record<string, [string, string]> = {
  'a quote without blank lines': ['> a\n> - b', '> a\n>\n> - b'],
  'other bullets and loose lists': ['* a\n\n* b', '- a\n- b'],
  'a reference link, with its definition': ['[a][r]\n\n[r]: https://a.b/c', '[a](https://a.b/c)\n\n[r]: https://a.b/c'],
  'a link with a space in it': ['[a](<my file.md>)', '[a](my%20file.md)'],
  'bold with a space inside a tag': ['a <b>b </b>c', 'a **b** c'],
}

describe('typing elsewhere in a note keeps', () => {
  // A table's columns are padded to fit; that is not what is tested here.
  const squeeze = (text: string) => text.replace(/^([> ]*\|.*)$/gm, (row) => row.replace(/ +/g, ' ').replace(/-{3,}/g, '---')).replace(/ +$/gm, '')

  it.each(Object.entries(UNCHANGED))('%s', (_name, body) => {
    const first = save(body)
    expect(squeeze(first)).toBe(squeeze(body))
    expect(save(first)).toBe(first)
  })

  it.each(Object.entries(REWRITTEN))('%s', (_name, [body, expected]) => {
    const first = save(body)
    expect(first).toBe(expected)
    expect(save(first)).toBe(first)
  })
})

describe('the note editor', () => {
  it('can write every block and mark in its schema', () => {
    const { editor } = open('x')
    const { nodes, marks } = editor.schema
    expect(Object.keys(marks).sort()).toEqual([...MARK_TYPES].sort())
    // Shown while a picture uploads; it has nothing to write yet.
    const silent = ['doc', 'text', 'imageUploadPlaceholder']
    // Written by the block they are part of.
    const parts = ['listItem', 'taskItem', 'tableRow', 'tableCell', 'tableHeader']
    for (const type of Object.values(nodes)) {
      if ([...silent, ...parts].includes(type.name)) continue
      if (type.name === 'table') continue // It would have no cells, so nothing to write; tables are tested above.
      const attrs = { source: 'SOURCE', path: 'A.md', src: 'a.png', data: '{"a":1}' }
      const node = type.isInline ? nodes.paragraph.create(null, [editor.schema.text('a'), type.create(attrs), editor.schema.text('b')]) : type.createAndFill(attrs)!
      act(() => { editor.commands.setContent({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] }) })
      const { saved, editor: fresh, view } = open('x')
      act(() => { fresh.view.dispatch(fresh.state.tr.insert(fresh.state.doc.content.size, fresh.schema.nodeFromJSON(node.toJSON()))) })
      const text = saved().replace(/^x/, '').trimEnd()
      if (type.name !== 'paragraph') expect(text, type.name).toMatch(/\S/)
      if (type.isInline) expect(text, type.name).not.toBe('ab')
      view.unmount()
    }
  })

  it('writes an escape as plain text once it is edited', () => {
    const { editor, saved } = open('a \\* b')
    act(() => { editor.view.dispatch(editor.state.tr.insertText('+', 3, 4)) })
    expect(saved().trimEnd()).toBe('a + b')
  })

  it('shows a comment as written, where it can be deleted', () => {
    const { editor, view, saved } = open('a <!-- x --> b')
    expect(view.container.querySelector('.note-source')?.textContent).toBe('<!-- x -->')
    act(() => { editor.view.dispatch(editor.state.tr.delete(3, 4)) })
    expect(saved().trimEnd()).toBe('a  b')
  })
})
