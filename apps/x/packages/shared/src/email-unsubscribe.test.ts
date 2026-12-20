import { describe, expect, it } from 'vitest'
import { parseListUnsubscribe, threadUnsubscribeTarget, unsubscribeMethod } from './email-unsubscribe.js'

describe('List-Unsubscribe parsing', () => {
  it('reads both a mailto and an https URL, and RFC 8058 one-click', () => {
    const t = parseListUnsubscribe(
      '<mailto:leave@list.acme.com?subject=unsubscribe>, <https://acme.com/u?id=1>',
      'List-Unsubscribe=One-Click',
    )
    expect(t).toEqual({
      url: 'https://acme.com/u?id=1',
      oneClick: true,
      mailto: { to: 'leave@list.acme.com', subject: 'unsubscribe', body: undefined },
    })
    expect(unsubscribeMethod(t!)).toBe('one-click')
  })

  it('falls back to mailto without the Post header, then to the page', () => {
    const both = parseListUnsubscribe('<https://acme.com/u>, <mailto:u@acme.com>')!
    expect(both.oneClick).toBe(false)
    expect(unsubscribeMethod(both)).toBe('mailto')
    const urlOnly = parseListUnsubscribe('<https://acme.com/u>', 'List-Unsubscribe=One-Click')!
    expect(unsubscribeMethod(urlOnly)).toBe('one-click')
    expect(unsubscribeMethod(parseListUnsubscribe('<http://acme.com/u>', 'List-Unsubscribe=One-Click')!)).toBe('browser')
  })

  it('accepts unbracketed lists and folded whitespace', () => {
    expect(parseListUnsubscribe('mailto:u@acme.com, https://acme.com/u')?.url).toBe('https://acme.com/u')
    expect(parseListUnsubscribe('<https://acme.com/\r\n u>')?.url).toBe('https://acme.com/u')
  })

  it('ignores what it cannot act on', () => {
    expect(parseListUnsubscribe(undefined)).toBeNull()
    expect(parseListUnsubscribe('<javascript:alert(1)>')).toBeNull()
    expect(parseListUnsubscribe('<mailto:not-an-address>')).toBeNull()
    expect(parseListUnsubscribe('<mailto:a@b.com,c@d.com>')).toBeNull()
  })

  it('takes the newest sent message that has a header', () => {
    expect(threadUnsubscribeTarget([
      { listUnsubscribe: '<mailto:old@acme.com>' },
      { listUnsubscribe: '<mailto:new@acme.com>' },
      { listUnsubscribe: '<mailto:draft@acme.com>', isDraft: true },
      {},
    ])?.mailto?.to).toBe('new@acme.com')
    expect(threadUnsubscribeTarget([{}])).toBeNull()
  })
})
