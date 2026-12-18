import { describe, expect, it } from 'vitest'
import { isSharedDomain, normalizeVipEntry, senderAddress, threadVipEntry, vipEntryFor } from './email-vip.js'

describe('email VIP matching', () => {
  it('normalizes addresses, headers and domains, and rejects the rest', () => {
    expect(normalizeVipEntry(' Ana <Ana@Acme.com> ')).toBe('ana@acme.com')
    expect(normalizeVipEntry('@Acme.co.uk')).toBe('@acme.co.uk')
    expect(normalizeVipEntry('acme')).toBeNull()
    expect(normalizeVipEntry('@acme')).toBeNull()
    expect(normalizeVipEntry('')).toBeNull()
  })

  it('reads the address out of a From header', () => {
    expect(senderAddress('"Ana B" <ana@x.com>')).toBe('ana@x.com')
    expect(senderAddress('ANA@X.COM')).toBe('ana@x.com')
  })

  it('prefers the address entry, then the domain, including subdomains', () => {
    const entries = ['@acme.com', 'ana@acme.com']
    expect(vipEntryFor('Ana <ana@acme.com>', entries)).toBe('ana@acme.com')
    expect(vipEntryFor('bo@acme.com', entries)).toBe('@acme.com')
    expect(vipEntryFor('bo@mail.acme.com', entries)).toBe('@acme.com')
    expect(vipEntryFor('bo@notacme.com', entries)).toBeNull()
  })

  it('makes a thread VIP when any sender is', () => {
    expect(threadVipEntry(['me@self.com', 'Ana <ana@acme.com>'], ['ana@acme.com'])).toBe('ana@acme.com')
    expect(threadVipEntry(['me@self.com', undefined], ['ana@acme.com'])).toBeNull()
    expect(threadVipEntry(['ana@acme.com'], [])).toBeNull()
  })

  it('knows the shared mail domains', () => {
    expect(isSharedDomain('@gmail.com')).toBe(true)
    expect(isSharedDomain('acme.com')).toBe(false)
  })
})
