// Which links in a message body get an unfurl card (link-preview-card.tsx
// renders them). Since 2026-12-20 the rule is the protocol's (link-preview.ts
// previewUrls), because Harbor fetches a message's cards when it is posted and
// must ask the same question; this module keeps the composer's half and the
// title cleanup.
export { MAX_UNFURLS, previewUrls } from '@x/shared/dist/spaces.js'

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
