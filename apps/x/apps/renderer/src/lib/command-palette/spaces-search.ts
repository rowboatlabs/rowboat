import type { spaces } from '@x/shared'

// Cross-space search for the desktop's ⌘K palette (outside Spaces; inside it
// ⌘K is Spaces' own search bar). Each org answers for every space you are in
// there (GET /v1/search, 2026-12-10; it was one request per space, capped at
// 40), so one palette query asks each org once and merges the categorized
// pages here: messages and files by time (chat convention), discussions
// interleaved by rank so no one space monopolises the top.

export interface SpaceRef {
    orgId: string
    orgName: string
    spaceId: string
    /** The space's name, or the other person's name for a DM. */
    name: string
    direct: boolean
}

export interface SpaceHit<H> {
    space: SpaceRef
    hit: H
}

export interface CrossSpaceResults {
    messages: SpaceHit<spaces.MessageSearchHit>[]
    topics: SpaceHit<spaces.TopicSearchHit>[]
    assets: SpaceHit<spaces.AssetSearchHit>[]
    /** More existed than shown in some category: refine the query. */
    truncated: boolean
}

export const EMPTY_CROSS_SPACE: CrossSpaceResults = { messages: [], topics: [], assets: [], truncated: false }

export function mergeSpaceSearch(
    pages: ReadonlyArray<{ space: SpaceRef; results: spaces.SearchResults }>,
    limit: number,
): CrossSpaceResults {
    const messages = pages
        .flatMap((p) => p.results.messages.map((hit) => ({ space: p.space, hit })))
        .sort((a, b) => b.hit.postedAt.localeCompare(a.hit.postedAt))
    const assets = pages
        .flatMap((p) => p.results.assets.map((hit) => ({ space: p.space, hit })))
        .sort((a, b) => b.hit.updatedAt.localeCompare(a.hit.updatedAt))
    // Each space's topic list is relevance-ordered; take every space's first,
    // then every space's second, and so on.
    const topics: SpaceHit<spaces.TopicSearchHit>[] = []
    for (let i = 0; ; i++) {
        let any = false
        for (const p of pages) {
            const hit = p.results.topics[i]
            if (!hit) continue
            topics.push({ space: p.space, hit })
            any = true
        }
        if (!any) break
    }
    const truncated =
        pages.some((p) => p.results.truncated.messages || p.results.truncated.topics || p.results.truncated.assets)
        || messages.length > limit
        || topics.length > limit
        || assets.length > limit
    return {
        messages: messages.slice(0, limit),
        topics: topics.slice(0, limit),
        assets: assets.slice(0, limit),
        truncated,
    }
}

/**
 * One org's answer as per-space pages, for the merge: each hit goes to the
 * space it names, and a hit in a space not in `targets` (one joined since the
 * listing loaded) waits for the listing.
 */
export function pagesOf(
    targets: readonly SpaceRef[],
    results: spaces.SearchResults,
): Array<{ space: SpaceRef; results: spaces.SearchResults }> {
    const bySpace = new Map<string, spaces.SearchResults>()
    const pageFor = (spaceId: string) => {
        let page = bySpace.get(spaceId)
        if (!page) {
            page = { messages: [], topics: [], assets: [], threads: [], truncated: { ...results.truncated } }
            bySpace.set(spaceId, page)
        }
        return page
    }
    for (const m of results.messages) pageFor(m.spaceId).messages.push(m)
    for (const t of results.topics) pageFor(t.topic.spaceId).topics.push(t)
    for (const a of results.assets) pageFor(a.spaceId).assets.push(a)
    return targets.flatMap((space) => {
        const page = bySpace.get(space.spaceId)
        return page ? [{ space, results: page }] : []
    })
}

/** One query across `targets`, one request per org (unreachable orgs simply contribute nothing). */
export async function searchAllSpaces(
    targets: readonly SpaceRef[],
    q: string,
    opts: { limit: number },
): Promise<CrossSpaceResults> {
    const orgIds = [...new Set(targets.map((t) => t.orgId))]
    const settled = await Promise.allSettled(
        orgIds.map(async (orgId) => pagesOf(
            targets.filter((t) => t.orgId === orgId),
            // The palette lists messages, discussions and files; it asks for no threads (2026-12-11).
            await window.ipc.invoke('spaces:searchOrg', { orgId, q, kinds: ['messages', 'topics', 'assets'], limit: opts.limit }),
        )),
    )
    const pages = settled.flatMap((s) => (s.status === 'fulfilled' ? s.value : []))
    return mergeSpaceSearch(pages, opts.limit)
}
