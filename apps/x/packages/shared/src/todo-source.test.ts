import { describe, expect, it } from 'vitest'
import { splitTodoSource, todoSource, todoSourceKind, todoSourceThreadId, todoSourceToken } from './todo.js'

describe('to-do source links (sprint T6)', () => {
  it('round-trips a source through its token', () => {
    const source = todoSource('Re: Q3 pricing', 'gmail_sync/18c3f.md')!
    const line = `send Maya the deck${todoSourceToken(source)}`
    expect(line).toBe('send Maya the deck from:[Re: Q3 pricing](gmail_sync/18c3f.md)')
    expect(splitTodoSource(line)).toEqual({ text: 'send Maya the deck', source: { label: 'Re: Q3 pricing', path: 'gmail_sync/18c3f.md' } })
  })

  it('keeps a label to one bracket-free line and turns away unusable targets', () => {
    expect(todoSource('  [Weekly]\n sync ', 'calendar_sync/ev1.json')).toEqual({ label: 'Weekly sync', path: 'calendar_sync/ev1.json' })
    expect(todoSource('Notes', 'knowledge/My Notes.md')).toBeNull()
    expect(todoSource('Notes', 'a(b).md')).toBeNull()
    expect(todoSource('   ', 'gmail_sync/x.md')).toBeNull()
    expect(todoSource('Doc', 'https://example.com/doc')).toEqual({ label: 'Doc', url: 'https://example.com/doc' })
  })

  it('leaves text alone without a trailing token, or when the token is all there is', () => {
    expect(splitTodoSource('read from:[x](y.md) carefully')).toEqual({ text: 'read from:[x](y.md) carefully' })
    expect(splitTodoSource('from:[x](y.md)')).toEqual({ text: 'from:[x](y.md)' })
  })

  it('says what a source is by its folder', () => {
    expect(todoSourceKind({ label: 'a', path: 'gmail_sync/t1.md' })).toBe('email')
    expect(todoSourceKind({ label: 'a', path: 'calendar_sync/e1.json' })).toBe('meeting')
    expect(todoSourceKind({ label: 'a', path: 'granola_sync/n.md' })).toBe('meeting')
    expect(todoSourceKind({ label: 'a', path: 'knowledge/Topics/x.md' })).toBe('note')
    expect(todoSourceKind({ label: 'a', url: 'https://x.y' })).toBe('web')
    expect(todoSourceThreadId({ label: 'a', path: 'gmail_sync/18c3f.md' })).toBe('18c3f')
    expect(todoSourceThreadId({ label: 'a', path: 'calendar_sync/e1.json' })).toBeNull()
  })
})
