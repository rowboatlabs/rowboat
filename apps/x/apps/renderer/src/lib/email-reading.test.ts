import { describe, expect, it } from 'vitest'
import { initialExpanded, quoteTarget, readingActionFor, stepMessage } from './email-reading'

describe('readingActionFor', () => {
  it('maps n / p to stepping through messages', () => {
    expect(readingActionFor({ key: 'n' }, true, false)).toEqual({ kind: 'step', delta: 1 })
    expect(readingActionFor({ key: 'p' }, true, false)).toEqual({ kind: 'step', delta: -1 })
  })

  it('leaves o / Enter to the list until a message has the cursor', () => {
    expect(readingActionFor({ key: 'o' }, true, false)).toBeNull()
    expect(readingActionFor({ key: 'Enter' }, true, false)).toBeNull()
    expect(readingActionFor({ key: 'o' }, true, true)).toEqual({ kind: 'toggle-focused' })
    expect(readingActionFor({ key: 'Enter' }, true, true)).toEqual({ kind: 'toggle-focused' })
    expect(readingActionFor({ key: 'Enter', shiftKey: true }, true, true)).toBeNull()
  })

  it('maps ; and : to expand all and collapse all', () => {
    expect(readingActionFor({ key: ';' }, true, false)).toEqual({ kind: 'expand-all' })
    expect(readingActionFor({ key: ':', shiftKey: true }, true, false)).toEqual({ kind: 'collapse-all' })
  })

  it('takes Mod+\' for quoted text on each platform', () => {
    expect(readingActionFor({ key: "'", metaKey: true }, true, false)).toEqual({ kind: 'toggle-quotes' })
    expect(readingActionFor({ key: "'", ctrlKey: true }, false, false)).toEqual({ kind: 'toggle-quotes' })
    expect(readingActionFor({ key: "'", ctrlKey: true }, true, false)).toBeNull()
    expect(readingActionFor({ key: "'" }, true, false)).toBeNull()
  })

  it('ignores modified letters and Alt', () => {
    expect(readingActionFor({ key: 'n', metaKey: true }, true, false)).toBeNull()
    expect(readingActionFor({ key: 'n', altKey: true }, true, false)).toBeNull()
    expect(readingActionFor({ key: 'N', shiftKey: true }, true, false)).toBeNull()
  })
})

describe('initialExpanded', () => {
  it('opens the latest message and every unread one', () => {
    expect([...initialExpanded([{}, { unread: true }, {}, {}])].sort()).toEqual([1, 3])
  })

  it('opens only the latest when everything is read', () => {
    expect([...initialExpanded([{}, {}, {}])]).toEqual([2])
  })

  it('is empty for an empty thread', () => {
    expect(initialExpanded([]).size).toBe(0)
  })
})

describe('stepMessage', () => {
  it('starts from the latest message', () => {
    expect(stepMessage(null, -1, 4)).toBe(2)
    expect(stepMessage(null, 1, 4)).toBe(3)
  })

  it('clamps at both ends', () => {
    expect(stepMessage(0, -1, 4)).toBe(0)
    expect(stepMessage(3, 1, 4)).toBe(3)
    expect(stepMessage(1, 1, 4)).toBe(2)
  })

  it('has nowhere to go in an empty thread', () => {
    expect(stepMessage(null, 1, 0)).toBeNull()
  })
})

describe('quoteTarget', () => {
  it('is the focused message, else the latest', () => {
    expect(quoteTarget(1, 3)).toBe(1)
    expect(quoteTarget(null, 3)).toBe(2)
    expect(quoteTarget(null, 0)).toBeNull()
  })
})
