// The contact drawer (2026-12-20, 14:00 IST email cycle, Superhuman-style
// Shift+I): who is on the open thread, the conversations you have had with
// one of them, and the files that went between you. Pure, so the drawer and
// its tests share one reading of the headers.

import type { blocks } from '@x/shared'
import { domainOf, isSharedDomain, senderAddress } from '@x/shared/src/email-vip.js'
import { vipCandidate } from '@/lib/email-views'
import type { EmailAttachment } from '@/lib/email-attachments'

type Thread = Pick<blocks.GmailThread, 'threadId' | 'subject' | 'date' | 'unread' | 'from' | 'messages'>

export interface EmailContact {
  /** Lowercased bare address. */
  email: string
  /** The display name the headers give, else one made from the address. */
  name: string
  domain: string
  /** gmail.com and the like: a domain millions share, so not a company. */
  sharedDomain: boolean
}

/** Address tokens in a To / Cc header, split on commas outside quotes and angle brackets. */
export function splitAddressList(raw?: string): string[] {
  if (!raw) return []
  const out: string[] = []
  let current = ''
  let quoted = false
  let angle = false
  for (const ch of raw) {
    if (ch === '"') quoted = !quoted
    else if (ch === '<') angle = true
    else if (ch === '>') angle = false
    if ((ch === ',' || ch === ';') && !quoted && !angle) {
      if (current.trim()) out.push(current.trim())
      current = ''
    } else {
      current += ch
    }
  }
  if (current.trim()) out.push(current.trim())
  return out
}

/**
 * A display name as people should read it (2026-12-20, extractName quote
 * polish): no stray or mismatched quotes at the ends (`Ada Lovelace"`,
 * `""Ada""`, curly quotes), RFC 5322 escapes undone (`\"`), whitespace
 * collapsed, an unpaired quote inside dropped. Single quotes go only as a
 * pair, so O'Brien and Chris' keep theirs.
 */
export function cleanDisplayName(raw: string): string {
  let name = raw.replace(/\\(.)/g, '$1').replace(/\s+/g, ' ')
  name = name.replace(/^[\s"“”„`]+|[\s"“”„`]+$/g, '')
  while (/^['‘’].*['‘’]$/.test(name) && name.length > 1) name = name.slice(1, -1).trim()
  // An odd one left inside (`Linus "Torvalds`) closes nothing: drop them all.
  if ((name.match(/"/g)?.length ?? 0) % 2 === 1) name = name.replace(/"/g, '').replace(/\s+/g, ' ').trim()
  return name
}

/** "Ada Lovelace" from `"Ada Lovelace" <ada@x.io>`, '' when the token is a bare address. */
export function displayNameOf(token: string): string {
  const named = token.match(/^\s*([^<]+?)\s*<[^>]+>\s*$/)
  const name = cleanDisplayName(named?.[1] ?? '')
  return name.includes('@') ? '' : name
}

/**
 * Who a From header names, for rows and avatars: its display name, else a
 * name made from the address, else 'Unknown'. A bare quoted name with no
 * address (`"Ada Lovelace"`) reads as the name.
 */
export function extractName(from?: string): string {
  if (!from?.trim()) return 'Unknown'
  const named = displayNameOf(from)
  if (named) return named
  const address = from.match(/<([^<>\s]+@[^<>\s]+)>/)?.[1] ?? from.match(/([^<>\s"']+@[^<>\s"']+)/)?.[1]
  if (address) return address.replace(/@.*/, '').replace(/[._+]/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase())
  return cleanDisplayName(from.replace(/<[^>]*>/g, '')) || 'Unknown'
}

/** A name made from the address when the headers carry none: ada.lovelace@ → Ada Lovelace. */
export function nameFromAddress(email: string): string {
  const local = email.split('@')[0] ?? email
  return local.replace(/[._+-]+/g, ' ').trim().replace(/\b\w/g, (c) => c.toUpperCase()) || email
}

function contactFor(email: string, name: string): EmailContact {
  const domain = domainOf(email)
  return { email, name: name || nameFromAddress(email), domain, sharedDomain: isSharedDomain(domain) }
}

function messageAddresses(message: { from?: string; to?: string; cc?: string }): Array<{ email: string; name: string }> {
  const tokens = [...(message.from ? [message.from] : []), ...splitAddressList(message.to), ...splitAddressList(message.cc)]
  return tokens
    .map((token) => ({ email: senderAddress(token), name: displayNameOf(token) }))
    .filter((a) => a.email.includes('@'))
}

/**
 * Everyone on the thread but the user, deduped by address. The person `v`
 * and `m` act on (lib/email-views vipCandidate) comes first, so the drawer
 * opens on them; the rest follow in the order they appear.
 */
export function threadContacts(thread: Thread, selfEmail: string | null | undefined): EmailContact[] {
  const self = (selfEmail || '').trim().toLowerCase()
  const names = new Map<string, string>()
  const order: string[] = []
  for (const message of thread.messages) {
    for (const { email, name } of messageAddresses(message)) {
      if (email === self) continue
      if (!names.has(email)) order.push(email)
      if (name && !names.get(email)) names.set(email, name)
      else if (!names.has(email)) names.set(email, '')
    }
  }
  const primary = vipCandidate(thread, selfEmail)
  const sorted = primary && order.includes(primary) ? [primary, ...order.filter((e) => e !== primary)] : order
  return sorted.map((email) => contactFor(email, names.get(email) ?? ''))
}

/** The contact is on any message of the thread, as sender or recipient. */
export function threadInvolves(thread: Thread, email: string): boolean {
  const target = email.toLowerCase()
  return thread.messages.some((m) => messageAddresses(m).some((a) => a.email === target))
    || senderAddress(thread.from) === target
}

function dateMs(value?: string): number {
  const ms = value ? Date.parse(value) : NaN
  return Number.isFinite(ms) ? ms : 0
}

/**
 * The conversations with the contact among `threads` (the loaded inbox and
 * the full-mailbox search for their address, in any order and with repeats),
 * newest first. A later copy of a thread wins, as it is the fresher one.
 */
export function contactHistory<T extends Thread>(threads: readonly T[], email: string): T[] {
  const byId = new Map<string, T>()
  for (const t of threads) if (threadInvolves(t, email)) byId.set(t.threadId, t)
  return [...byId.values()].sort((a, b) => dateMs(b.date) - dateMs(a.date))
}

export interface ContactFile {
  attachment: EmailAttachment
  threadId: string
  date?: string
  /** The contact sent it (rather than receiving it on a message with them). */
  fromContact: boolean
}

/**
 * Files on the messages the contact sent or received, newest first, each once
 * (a forward that re-attaches a file lands on the same saved path).
 */
export function contactFiles(history: readonly Thread[], email: string, limit = 6): ContactFile[] {
  const target = email.toLowerCase()
  const out: ContactFile[] = []
  const seen = new Set<string>()
  const messages = history.flatMap((t) => t.messages.map((m) => ({ m, threadId: t.threadId })))
    .sort((a, b) => dateMs(b.m.date) - dateMs(a.m.date))
  for (const { m, threadId } of messages) {
    if (!m.attachments?.length) continue
    if (!messageAddresses(m).some((a) => a.email === target)) continue
    const fromContact = senderAddress(m.from) === target
    for (const attachment of m.attachments) {
      if (seen.has(attachment.savedPath)) continue
      seen.add(attachment.savedPath)
      out.push({ attachment, threadId, date: m.date, fromContact })
      if (out.length >= limit) return out
    }
  }
  return out
}

/** A history row's date: the time today, the day this year, the day and year before. */
export function historyDate(value: string | undefined, now: Date = new Date()): string {
  const ms = dateMs(value)
  if (!ms) return ''
  const d = new Date(ms)
  if (d.toDateString() === now.toDateString()) return d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  if (d.getFullYear() === now.getFullYear()) return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })
}

/** Initials for the avatar: first and last word of the name, else the address's first letter. */
export function contactInitials(contact: Pick<EmailContact, 'name' | 'email'>): string {
  const words = contact.name.split(/\s+/).filter((w) => /\p{L}/u.test(w))
  if (words.length >= 2) return (words[0][0] + words[words.length - 1][0]).toUpperCase()
  if (words.length === 1) return words[0][0].toUpperCase()
  return (contact.email[0] ?? '?').toUpperCase()
}
