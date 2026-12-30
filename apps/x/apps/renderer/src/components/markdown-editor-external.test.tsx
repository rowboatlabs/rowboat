import { act, cleanup, render } from '@testing-library/react'
import type { Editor } from '@tiptap/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

// Some modules listen on ipc as they load.
vi.hoisted(() => { (globalThis as { ipc?: unknown }).ipc = { invoke: async () => [], on: () => () => {}, send: () => {} } })
// It imports .css from node_modules, which vitest leaves to Node.
vi.mock('react-tweet', () => ({ Tweet: () => null }))

import { MarkdownEditor } from './markdown-editor'

// New text from disk goes into an open note around the caret (2026-12-27, safe
// note saves): a save can now merge an agent's lines in while the user types.

afterEach(() => { cleanup() })

function mount(content: string) {
  const onChange = vi.fn()
  const history: { current: { undo: () => boolean } | null } = { current: null }
  const ui = (text: string) => (
    <MarkdownEditor content={text} onChange={onChange} onHistoryHandlersChange={(h) => { history.current = h }} />
  )
  const view = render(ui(content))
  const editor = (view.container.querySelector('.ProseMirror') as unknown as { editor: Editor }).editor
  const caretAfter = (text: string) => act(() => {
    let at = -1
    editor.state.doc.descendants((node, pos) => { if (node.isText && node.text!.includes(text)) at = pos + node.text!.indexOf(text) + text.length })
    editor.commands.setTextSelection(at)
  })
  const type = (text: string) => act(() => { editor.view.dispatch(editor.state.tr.insertText(text)) })
  const enter = () => act(() => { editor.commands.splitBlock() })
  return { onChange, history, caretAfter, type, enter, saved: () => onChange.mock.lastCall?.[0] as string, show: (text: string) => { view.rerender(ui(text)) } }
}

describe('text arriving from disk in an open note', () => {
  it('leaves the caret where the user is typing, with blocks added above and below', () => {
    const note = mount('# Lease\n\nCall Sam\n\nEnd')
    note.caretAfter('Call Sam')
    note.type(' to')
    note.show('# Lease\n\nAgent, above\n\nCall Sam to\n\nEnd\n\nAgent, below')
    note.type('day')
    expect(note.saved()).toBe('# Lease\n\nAgent, above\n\nCall Sam today\n\nEnd\n\nAgent, below')
  })

  it('does so inside one list', () => {
    const note = mount('- [ ] one\n- [ ] two')
    note.caretAfter('two')
    note.type('!')
    note.show('- [ ] zero\n- [ ] one\n- [ ] two!')
    note.type('!')
    expect(note.saved().trimEnd()).toBe('- [ ] zero\n- [ ] one\n- [ ] two!!')
  })

  it('keeps the space just typed, and the caret after it, when the next block changes', () => {
    const block = (said: string) => '```transcript\n' + JSON.stringify({ transcript: said }) + '\n```'
    const note = mount(`# Call\n\nAsk\n\n${block('one')}`)
    note.caretAfter('Ask')
    note.type(' about ')
    note.show(`# Call\n\nAsk about \n\n${block('one two')}`)
    note.type('parking')
    expect(note.saved().trimEnd()).toBe(`# Call\n\nAsk about parking\n\n${block('one two')}`)
  })

  it('does so in a list item, with an item added above', () => {
    const note = mount('- one\n- two')
    note.caretAfter('two')
    note.type(' and ')
    note.show('- zero\n- one\n- two and ')
    note.type('three')
    expect(note.saved().trimEnd()).toBe('- zero\n- one\n- two and three')
  })

  it('keeps the empty line the user has just started at the end', () => {
    const note = mount('one\n\ntwo')
    note.caretAfter('two')
    note.enter()
    note.show('zero\n\none\n\ntwo')
    note.type('three')
    expect(note.saved()).toBe('zero\n\none\n\ntwo\n\nthree')
  })

  it('is not reported as an edit, and undo takes back only the user\'s', () => {
    const note = mount('one\n\ntwo')
    note.caretAfter('two')
    note.type('!')
    note.onChange.mockClear()
    note.show('zero\n\none\n\ntwo!')
    expect(note.onChange).not.toHaveBeenCalled()
    act(() => { note.history.current!.undo() })
    expect(note.saved()).toBe('zero\n\none\n\ntwo')
  })

  it.each([
    ['# A\n\ntext', '- a\n- b'],
    ['- a\n  - b\n- c', '- a\n- c\n  - d'],
    ['one\n\ntwo\n\nthree', 'three'],
    ['> quote\n\ntext', 'text\n\n> quote more\n\n## Head'],
    ['a a a', 'a a a a'],
    ['one', 'one\n\n\n\ntwo'],
    ['one **two** three', 'one two *three* four'],
    ['- a\n  - b\n  - c\n- d', '- a\n  - b!\n- d\n- e'],
    ['- [ ] a\n- [ ] b', '- [x] a\n- [ ] b!'],
    ['# A\n\n- a\n\ntext', '## A\n\n1. a\n\ntext!'],
    ['| a | b |\n| --- | --- |\n| 1 | 2 |', '| a | b |\n| --- | --- |\n| 1 | 2 |\n| 3 | 4 |'],
  ])('shows exactly the new text: %j to %j', (from, to) => {
    const note = mount(from)
    note.show(to)
    note.caretAfter('')
    note.type('~')
    const fresh = mount(to)
    fresh.caretAfter('')
    fresh.type('~')
    expect(note.saved()).toBe(fresh.saved())
  })
})
