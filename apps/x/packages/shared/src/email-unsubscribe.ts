// One-click unsubscribe (2026-12-20, Day 3 10:00 IST email cycle, Shift+U):
// how a mailing list says to leave it. RFC 2369 puts the ways in a
// List-Unsubscribe header as bracketed URIs, `<mailto:…>, <https://…>`, and
// RFC 8058 marks an https one as safe to POST without a page
// (`List-Unsubscribe-Post: List-Unsubscribe=One-Click`). Shared so the
// renderer offers the button only where core can act on it.

export interface UnsubscribeMailto {
  to: string
  subject?: string
  body?: string
}

export interface UnsubscribeTarget {
  /** An https (or http) URL from the header, if any. */
  url?: string
  /** RFC 8058: the URL takes a background POST, no page to visit. */
  oneClick: boolean
  mailto?: UnsubscribeMailto
}

export type UnsubscribeMethod = 'one-click' | 'mailto' | 'browser'

function parseMailto(uri: string): UnsubscribeMailto | null {
  const rest = uri.slice('mailto:'.length)
  const q = rest.indexOf('?')
  let to: string
  try {
    to = decodeURIComponent(q < 0 ? rest : rest.slice(0, q)).trim()
  } catch {
    return null
  }
  const params = new URLSearchParams(q < 0 ? '' : rest.slice(q + 1))
  // RFC 6068 allows the address in a `to` field as well as before the `?`.
  if (!to) to = params.get('to')?.trim() ?? ''
  // One plain address only: this goes straight into a To header.
  if (!/^[^\s@,;<>"]+@[^\s@,;<>"]+\.[^\s@,;<>"]+$/.test(to)) return null
  const subject = params.get('subject')?.trim() || undefined
  const body = params.get('body')?.trim() || undefined
  return { to, subject, body }
}

/**
 * The ways out a List-Unsubscribe header offers, or null when it offers none
 * we can use. The first mailto and the first http(s) URL win, as in every
 * client; other schemes are ignored.
 */
export function parseListUnsubscribe(header: string | undefined, postHeader?: string): UnsubscribeTarget | null {
  if (!header) return null
  // Bracketed per RFC 2369; some senders drop the brackets, so fall back to
  // splitting on commas.
  const bracketed = [...header.matchAll(/<([^>]*)>/g)].map((m) => m[1]!.trim())
  const uris = bracketed.length ? bracketed : header.split(',').map((s) => s.trim())
  let url: string | undefined
  let mailto: UnsubscribeMailto | undefined
  for (const raw of uris) {
    const uri = raw.replace(/\s+/g, '')
    if (!uri) continue
    const lower = uri.toLowerCase()
    if (!mailto && lower.startsWith('mailto:')) {
      mailto = parseMailto(uri) ?? undefined
    } else if (!url && (lower.startsWith('https://') || lower.startsWith('http://'))) {
      try {
        url = new URL(uri).toString()
      } catch {
        // Not a URL after all.
      }
    }
  }
  if (!url && !mailto) return null
  // RFC 8058 one-click requires https.
  const oneClick = !!url && url.startsWith('https://') && /list-unsubscribe\s*=\s*one-click/i.test(postHeader ?? '')
  return { url, oneClick, mailto }
}

/** Which way Shift+U takes: a silent POST, then a sent email, then the page. */
export function unsubscribeMethod(target: UnsubscribeTarget): UnsubscribeMethod {
  if (target.oneClick) return 'one-click'
  if (target.mailto) return 'mailto'
  return 'browser'
}

/** The latest message that carries a usable header, newest first. */
export function threadUnsubscribeTarget(
  messages: Array<{ listUnsubscribe?: string; listUnsubscribePost?: string; isDraft?: boolean }> | undefined,
): UnsubscribeTarget | null {
  if (!messages) return null
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!
    if (m.isDraft) continue
    const target = parseListUnsubscribe(m.listUnsubscribe, m.listUnsubscribePost)
    if (target) return target
  }
  return null
}
