import { describe, expect, it } from 'vitest'
import { expandSnippet, firstNameOf, semicolonOpensSnippets, snippetHtml } from './email-snippets'

describe('firstNameOf', () => {
  it('reads display names', () => {
    expect(firstNameOf('Priya Shah <priya@acme.com>')).toBe('Priya')
    expect(firstNameOf('"Shah, Priya" <priya@acme.com>')).toBe('Priya')
  })
  it('falls back to the address', () => {
    expect(firstNameOf('priya.shah@acme.com')).toBe('Priya')
    expect(firstNameOf('<MARCUS@northwind.io>')).toBe('Marcus')
  })
  it('gives up on nothing usable', () => {
    expect(firstNameOf(undefined)).toBeNull()
    expect(firstNameOf('')).toBeNull()
    expect(firstNameOf('team42@acme.com')).toBeNull()
  })
})

describe('expandSnippet', () => {
  it('fills {first_name}', () => {
    expect(expandSnippet('Hi {first_name}, thanks {FIRST_NAME}!', { firstName: 'Priya' })).toBe('Hi Priya, thanks Priya!')
  })
  it('leaves it visible when unknown', () => {
    expect(expandSnippet('Hi {first_name},', { firstName: null })).toBe('Hi {first_name},')
  })
})

describe('snippetHtml', () => {
  it('keeps one block inline, with line breaks', () => {
    expect(snippetHtml('Thanks <b>!</b>\nBest')).toBe('Thanks &lt;b&gt;!&lt;/b&gt;<br>Best')
  })
  it('makes paragraphs from blank lines', () => {
    expect(snippetHtml('Hi,\n\nSee you.')).toBe('<p>Hi,</p><p>See you.</p>')
  })
})

describe('semicolonOpensSnippets', () => {
  it('opens at the start of a word only', () => {
    expect(semicolonOpensSnippets('')).toBe(true)
    expect(semicolonOpensSnippets('Thanks ')).toBe(true)
    expect(semicolonOpensSnippets('Thanks')).toBe(false)
  })
})
