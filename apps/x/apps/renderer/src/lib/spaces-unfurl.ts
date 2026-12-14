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
 * hand-off page would only ever unfurl as "Open in Rowboat"), and links whose
 * preview the author removed in the composer, written `[url](<url>)`
 * (2026-12-14: the 12-12 marker was a bare `<url>`, but that is how the
 * composer writes every pasted link, so pasted links lost their cards. An
 * angle-bracketed destination is plain CommonMark that no editor writes.)
 */
export function previewUrls(body: string, orgAddresses: readonly string[] = []): string[] {
    const stripped = body
        .replace(/```[\s\S]*?```/g, ' ')
        .replace(/`[^`\n]*`/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    const removed = new Set([...stripped.matchAll(/\]\(<(https:\/\/[^\s<>]+)>\)/g)].map((m) => m[1]!))
    const found: string[] = []
    for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
        const url = m[0]!.replace(/[.,;:!?]+$/, '')
        if (removed.has(url)) continue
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

/** The body with each of `urls` written `[url](<url>)`, so it sends with no preview. */
export function withoutPreviews(body: string, urls: readonly string[]): string {
    let out = body
    for (const url of urls) {
        const esc = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        const marked = `[${url}](<${url}>)`
        out = out
            .replace(new RegExp(`\\[${esc}\\]\\(${esc}\\)|<${esc}>`, 'g'), () => marked)
            .replace(new RegExp(`(^|[^<(\\[\\w/])${esc}(?![\\w/>\\]])`, 'g'), (_, lead: string) => lead + marked)
    }
    return out
}

/**
 * The title as Slack would show it (2026-12-12): a page's own title often ends
 * with the site's name, which the line above already says. GitHub's PR and
 * issue titles become "#N Title"; X's "Name (@handle) on X" loses "on X".
 */
export function cleanTitle(title: string, site: string): string {
    const gh = /^(.*?) by \S+ · (?:Pull Request|Issue|Discussion) #(\d+) · \S+$/.exec(title)
    if (gh) return `#${gh[2]} ${gh[1]}`
    let out = title.replace(/ on (?:X|Twitter)$/, '')
    for (const sep of [' · ', ' | ', ' - ', ' — ', ' – ']) {
        const at = out.lastIndexOf(sep)
        if (at > 0 && out.slice(at + sep.length).trim().toLowerCase() === site.trim().toLowerCase()) out = out.slice(0, at)
    }
    return out.trim() || title
}
