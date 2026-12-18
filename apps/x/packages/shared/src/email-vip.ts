// VIP senders for the local email client (2026-12-18, 18:00 IST email cycle,
// Split Inbox / VIP triage). One rule, used by core to put a VIP's thread in
// Important whatever the classifier said, and by the renderer for the VIP
// chip, the VIP view and the `v` toggle, so the two cannot disagree.
//
// An entry is a lowercased address ("ana@acme.com") or a domain ("@acme.com").
// A domain also covers its subdomains ("@acme.com" matches "x@mail.acme.com").

const ADDRESS = /^[^\s@<>]+@([a-z0-9-]+\.)+[a-z]{2,}$/
const DOMAIN = /^@([a-z0-9-]+\.)+[a-z]{2,}$/

// Domains shared by millions of people: making one VIP would make most mail
// VIP, so the whole-domain action refuses them.
const SHARED_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com',
  'gmx.com', 'yandex.com', 'zoho.com', 'fastmail.com', 'hey.com',
])

/** The bare lowercased address in a From header ("Ana <ana@x.com>" → "ana@x.com"). */
export function senderAddress(from: string | undefined | null): string {
  if (!from) return ''
  const raw = from.match(/<([^>]+)>/)?.[1] ?? from
  return raw.trim().toLowerCase()
}

/** "ana@acme.com" → "acme.com". */
export function domainOf(address: string): string {
  const at = address.lastIndexOf('@')
  return at < 0 ? '' : address.slice(at + 1).toLowerCase()
}

export function isSharedDomain(domain: string): boolean {
  return SHARED_DOMAINS.has(domain.replace(/^@/, '').toLowerCase())
}

/** A typed or picked entry in canonical form, or null when it is neither an address nor a domain. */
export function normalizeVipEntry(input: string): string | null {
  const value = input.trim().toLowerCase()
  if (!value) return null
  if (value.startsWith('@')) return DOMAIN.test(value) ? value : null
  const address = senderAddress(value)
  return ADDRESS.test(address) ? address : null
}

/** The entry that makes this address a VIP: its own, else its domain's. */
export function vipEntryFor(address: string, entries: readonly string[]): string | null {
  const addr = senderAddress(address)
  if (!addr) return null
  if (entries.includes(addr)) return addr
  const domain = domainOf(addr)
  if (!domain) return null
  return entries.find((e) => e.startsWith('@') && (domain === e.slice(1) || domain.endsWith(`.${e.slice(1)}`))) ?? null
}

/** The entry that makes a thread VIP: any of its senders matches. */
export function threadVipEntry(senders: ReadonlyArray<string | undefined>, entries: readonly string[]): string | null {
  if (entries.length === 0) return null
  for (const from of senders) {
    const entry = from ? vipEntryFor(from, entries) : null
    if (entry) return entry
  }
  return null
}
