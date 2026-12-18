// Snippet expansion for the email composer (2026-12-18, Superhuman-style
// quick templates). Pure, so the composer and its tests agree.

const FIRST_NAME = /\{first_name\}/gi

/** A recipient's first name: "Priya Shah <priya@acme.com>" or "priya.shah@acme.com" → "Priya". */
export function firstNameOf(recipient: string | undefined): string | null {
  if (!recipient) return null
  const trimmed = recipient.trim()
  const named = trimmed.match(/^"?([^"<]*?)"?\s*<[^>]+>$/)
  const display = named?.[1]?.trim()
  if (display && !display.includes('@')) {
    // "Shah, Priya" is last-name-first.
    const word = display.includes(',') ? display.split(',')[1]?.trim().split(/\s+/)[0] : display.split(/\s+/)[0]
    return word || null
  }
  const email = (trimmed.match(/<([^>]+)>/)?.[1] ?? trimmed).split('@')[0]
  const word = email?.split(/[._+-]/)[0]
  if (!word || /\d/.test(word)) return null
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase()
}

/**
 * Fill a snippet's variables. A variable with no value is left as written, so
 * the sender sees it and fills it in rather than sending "Hi ,".
 */
export function expandSnippet(body: string, vars: { firstName?: string | null }): string {
  return vars.firstName ? body.replace(FIRST_NAME, vars.firstName) : body
}

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/**
 * The editor HTML for a snippet: one line or a single block stays inline (it
 * joins the sentence at the cursor); blank lines make paragraphs.
 */
export function snippetHtml(text: string): string {
  const paragraphs = text.split(/\n{2,}/).map((p) => escapeHtml(p).replace(/\n/g, '<br>'))
  return paragraphs.length === 1 ? paragraphs[0] : paragraphs.map((p) => `<p>${p}</p>`).join('')
}

/** `;` opens the snippet picker only at the start of a word, so "a;b" types as usual. */
export function semicolonOpensSnippets(textBeforeCursor: string): boolean {
  return textBeforeCursor === '' || /\s$/.test(textBeforeCursor)
}
