// The org settings page's reading of what an admin types (2026-12-21).

/** "acme.com, Beta.io" → ['acme.com', 'beta.io']; an `@` before a domain is dropped, as people paste it. */
export function parseDomains(text: string): string[] {
    return [...new Set(text.split(/[\s,]+/).map((d) => d.trim().toLowerCase().replace(/^@/, '')).filter(Boolean))]
}
