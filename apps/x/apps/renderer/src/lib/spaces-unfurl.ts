import { parseOrgUrl } from '@x/shared/dist/spaces.js'
import { isDirectImageUrl } from '@/components/spaces/space-markdown'

// Which links in a message body get an unfurl card (link-preview-card.tsx
// renders them). Every https link qualifies by default — the fetch runs
// host-side with a cache and size cap; the click-through trust gate in
// space-markdown is a separate concern and untouched by this.

export const MAX_UNFURLS = 3

/**
 * The message's links worth a card, in order: skips code (fences and inline),
 * image embeds, direct image links (those already render as images), and org
 * links (a space, file, message, or person renders as a chip — and the org's
 * hand-off page would only ever unfurl as "Open in Rowboat"), and links in
 * angle brackets, `<https://…>`: the author removed that preview in the
 * composer (2026-12-12, "make the previews look better" in rowboat). The
 * brackets are plain CommonMark, so every client still renders the link.
 */
export function previewUrls(body: string, orgAddresses: readonly string[] = []): string[] {
    const stripped = body
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]*`/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    const found: string[] = []
    for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
        const url = m[0]!.replace(/[.,;:!?]+$/, '')
        if (stripped[m.index! - 1] === '<') continue
        if (isDirectImageUrl(url)) continue
        const link = parseOrgUrl(url)
        // Every HTTPS homepage matches the org-root grammar. Only a known
        // org address identifies its hand-off page; other homepages unfurl.
        if (link && (link.kind !== 'org' || orgAddresses.includes(link.orgAddress))) continue
        if (!found.includes(url)) found.push(url)
        if (found.length >= MAX_UNFURLS) break
    }
    return found
}

/** The body with each of `urls` written `<url>`, so it sends with no preview. */
export function withoutPreviews(body: string, urls: readonly string[]): string {
    let out = body
    for (const url of urls) {
        const esc = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        out = out
            .replace(new RegExp(`\\[${esc}\\]\\(${esc}\\)`, 'g'), `<${url}>`)
            .replace(new RegExp(`(^|[^<(\\[\\w/])${esc}(?![\\w/>])`, 'g'), `$1<${url}>`)
    }
    return out
}
