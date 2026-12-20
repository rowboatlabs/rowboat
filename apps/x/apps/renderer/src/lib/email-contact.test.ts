import { describe, expect, it } from 'vitest'
import { cleanDisplayName, contactFiles, contactHistory, contactInitials, displayNameOf, extractName, historyDate, nameFromAddress, splitAddressList, threadContacts, threadInvolves } from './email-contact'

type T = Parameters<typeof threadContacts>[0]

const att = (name: string) => ({ filename: name, savedPath: `/att/${name}`, sizeBytes: 1024 })

const thread = (over: Partial<T> & { threadId: string }): T => ({ messages: [], ...over })

const intro = thread({
  threadId: 't1',
  subject: 'Intro',
  date: '2026-12-18T10:00:00Z',
  messages: [
    { from: '"Ada Lovelace" <ada@acme.io>', to: 'Me <me@x.com>, "Babbage, Charles" <charles@acme.io>', date: '2026-12-18T09:00:00Z', attachments: [att('deck.pdf')] },
    { from: 'me@x.com', to: 'ada@acme.io', cc: 'grace@navy.mil', date: '2026-12-18T10:00:00Z', attachments: [att('notes.txt')] },
  ],
})

describe('splitAddressList', () => {
  it('splits on commas outside quotes and angle brackets', () => {
    expect(splitAddressList('"Babbage, Charles" <c@a.io>, d@b.io; <e@f.io>')).toEqual(['"Babbage, Charles" <c@a.io>', 'd@b.io', '<e@f.io>'])
    expect(splitAddressList(undefined)).toEqual([])
  })
})

describe('names', () => {
  it('reads the display name, or makes one from the address', () => {
    expect(displayNameOf('"Ada Lovelace" <ada@acme.io>')).toBe('Ada Lovelace')
    expect(displayNameOf('ada@acme.io')).toBe('')
    expect(displayNameOf('"ada@acme.io" <ada@acme.io>')).toBe('')
    expect(nameFromAddress('ada.lovelace@acme.io')).toBe('Ada Lovelace')
    expect(contactInitials({ name: 'Ada King Lovelace', email: 'ada@acme.io' })).toBe('AL')
    expect(contactInitials({ name: 'Ada', email: 'ada@acme.io' })).toBe('A')
    expect(contactInitials({ name: '', email: 'ada@acme.io' })).toBe('A')
  })
})

describe('threadContacts', () => {
  it('lists everyone but the user, the one v acts on first, with their best name', () => {
    const people = threadContacts(intro, 'me@x.com')
    expect(people.map((p) => p.email)).toEqual(['ada@acme.io', 'charles@acme.io', 'grace@navy.mil'])
    expect(people[0]).toEqual({ email: 'ada@acme.io', name: 'Ada Lovelace', domain: 'acme.io', sharedDomain: false })
    expect(people[1].name).toBe('Babbage, Charles')
    expect(people[2].name).toBe('Grace')
  })

  it('marks a domain millions share as personal', () => {
    const t = thread({ threadId: 't', messages: [{ from: 'Bo <bo@gmail.com>', to: 'me@x.com' }] })
    expect(threadContacts(t, 'me@x.com')[0].sharedDomain).toBe(true)
  })
})

describe('contactHistory', () => {
  const older = thread({ threadId: 't0', subject: 'Old', date: '2025-03-01T00:00:00Z', messages: [{ from: 'me@x.com', to: 'ADA@acme.io' }] })
  const other = thread({ threadId: 't2', subject: 'Unrelated', date: '2026-12-19T00:00:00Z', messages: [{ from: 'z@z.io', to: 'me@x.com' }] })

  it('keeps conversations with the contact, newest first, each once with the later copy', () => {
    const fresher = { ...intro, unread: true }
    const list = contactHistory([older, intro, other, fresher], 'ada@acme.io')
    expect(list.map((t) => t.threadId)).toEqual(['t1', 't0'])
    expect(list[0].unread).toBe(true)
    expect(threadInvolves(other, 'ada@acme.io')).toBe(false)
    expect(threadInvolves(intro, 'grace@navy.mil')).toBe(true)
  })
})

describe('contactFiles', () => {
  it('lists files on messages with the contact, newest first, saying who sent them', () => {
    const files = contactFiles([intro], 'ada@acme.io')
    expect(files.map((f) => [f.attachment.filename, f.fromContact])).toEqual([['notes.txt', false], ['deck.pdf', true]])
    // Grace was only on the second message.
    expect(contactFiles([intro], 'grace@navy.mil').map((f) => f.attachment.filename)).toEqual(['notes.txt'])
  })

  it('lists a re-attached file once and stops at the limit', () => {
    const t = thread({ threadId: 'r', messages: [
      { from: 'ada@acme.io', date: '2026-01-01', attachments: [att('a'), att('b')] },
      { from: 'ada@acme.io', date: '2026-01-02', attachments: [att('a')] },
    ] })
    expect(contactFiles([t], 'ada@acme.io').map((f) => f.attachment.filename)).toEqual(['a', 'b'])
    expect(contactFiles([t], 'ada@acme.io', 1)).toHaveLength(1)
  })
})

describe('historyDate', () => {
  const now = new Date('2026-12-20T15:00:00')
  it('says the time today, the day this year, and adds the year before', () => {
    expect(historyDate('2026-12-20T09:05:00', now)).toMatch(/9:05/)
    expect(historyDate('2026-03-04T09:05:00', now)).toMatch(/Mar/)
    expect(historyDate('2026-03-04T09:05:00', now)).not.toMatch(/2026/)
    expect(historyDate('2024-03-04T09:05:00', now)).toMatch(/2024/)
    expect(historyDate(undefined, now)).toBe('')
  })
})

describe('cleanDisplayName', () => {
  it('drops stray and mismatched quotes at either end', () => {
    expect(cleanDisplayName('Ada Lovelace"')).toBe('Ada Lovelace')
    expect(cleanDisplayName('"Ada Lovelace')).toBe('Ada Lovelace')
    expect(cleanDisplayName('"Ada Lovelace"')).toBe('Ada Lovelace')
    expect(cleanDisplayName('""Ada Lovelace""')).toBe('Ada Lovelace')
    expect(cleanDisplayName('“Ada Lovelace”')).toBe('Ada Lovelace')
    expect(cleanDisplayName("'Ada Lovelace'")).toBe('Ada Lovelace')
    expect(cleanDisplayName('"\'Ada\'"')).toBe('Ada')
    expect(cleanDisplayName('Linus "Torvalds')).toBe('Linus Torvalds')
    expect(cleanDisplayName('Ada "The Countess" Lovelace')).toBe('Ada "The Countess" Lovelace')
  })

  it('keeps apostrophes that belong to the name', () => {
    expect(cleanDisplayName("Conan O'Brien")).toBe("Conan O'Brien")
    expect(cleanDisplayName("'Brien")).toBe("'Brien")
    expect(cleanDisplayName("Chris'")).toBe("Chris'")
  })

  it('undoes escapes and collapses whitespace', () => {
    expect(cleanDisplayName('"Ada \\"The Countess\\" Lovelace"')).toBe('Ada "The Countess" Lovelace')
    expect(cleanDisplayName('  Ada \t  Lovelace  ')).toBe('Ada Lovelace')
  })

  it('leaves nothing for a name that was only quotes', () => {
    expect(cleanDisplayName('""')).toBe('')
    expect(cleanDisplayName('"')).toBe('')
  })
})

describe('extractName', () => {
  it('reads the display name, without stray quotes', () => {
    expect(extractName('"Ada Lovelace" <ada@acme.io>')).toBe('Ada Lovelace')
    expect(extractName('Ada Lovelace" <ada@acme.io>')).toBe('Ada Lovelace')
    expect(extractName('"Ada Lovelace <ada@acme.io>')).toBe('Ada Lovelace')
    expect(extractName('Ada Lovelace <ada@acme.io>')).toBe('Ada Lovelace')
    expect(extractName('"Babbage, Charles" <charles@acme.io>')).toBe('Babbage, Charles')
    expect(extractName('Linus "Torvalds <linus@kernel.org>')).toBe('Linus Torvalds')
  })

  it('makes a name from the address when the header has none', () => {
    expect(extractName('ada.lovelace@acme.io')).toBe('Ada Lovelace')
    expect(extractName('<ada_lovelace@acme.io>')).toBe('Ada Lovelace')
    expect(extractName('"ada@acme.io" <ada@acme.io>')).toBe('Ada')
    expect(extractName('"" <ada@acme.io>')).toBe('Ada')
  })

  it('reads a bare quoted name with no address', () => {
    expect(extractName('"Ada Lovelace"')).toBe('Ada Lovelace')
  })

  it('says Unknown when there is nothing to read', () => {
    expect(extractName(undefined)).toBe('Unknown')
    expect(extractName('')).toBe('Unknown')
    expect(extractName('  ')).toBe('Unknown')
    expect(extractName('""')).toBe('Unknown')
  })
})
