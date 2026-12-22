import { useEffect, useState } from 'react'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'

export interface LinkPreviewData {
    url: string
    title?: string
    description?: string
    imageUrl?: string
    siteName?: string
    favicon?: string
    /** The image's size, both or neither (2026-12-20, harbor LinkPreview): its place is known before it loads. */
    imageWidth?: number
    imageHeight?: number
}

// Session-lived cache: one fetch per URL no matter how many rows show it
// (the stream re-renders constantly; the IPC + page fetch must not).
const cache = new Map<string, Promise<LinkPreviewData | null>>()
// What is already known, read during render so a row mounts with its card.
const known = new Map<string, LinkPreviewData | null>()
const listeners = new Map<string, Set<() => void>>()

function fetchPreview(url: string): Promise<LinkPreviewData | null> {
    let hit = cache.get(url)
    if (!hit) {
        hit = window.ipc
            .invoke('spaces:linkPreview', { url })
            .then((res) => res.preview)
            .catch(() => null)
            .then((preview) => {
                // A card Harbor sent while this fetch ran wins over it.
                if (!known.get(url)) known.set(url, preview)
                return known.get(url) ?? null
            })
        cache.set(url, hit)
    }
    return hit
}

/**
 * Cards Harbor already has (2026-12-20): a message read with `linkPreviews`,
 * or a `link_previews` frame once they landed after the post. Every row
 * showing the link takes the card at once, without a fetch.
 */
export function primeLinkPreviews(previews: readonly LinkPreviewData[]): void {
    for (const preview of previews) {
        known.set(preview.url, preview)
        cache.set(preview.url, Promise.resolve(preview))
        for (const fn of listeners.get(preview.url) ?? []) fn()
    }
}

let wired = false
function wire(): void {
    if (wired) return
    wired = true
    subscribeSpacesFeed((event) => {
        if ('frame' in event && event.frame.kind === 'link_previews') primeLinkPreviews(event.frame.previews)
    })
}

/** OpenGraph card data for a URL — null while loading or when there is none. */
export function useLinkPreview(url: string | null): LinkPreviewData | null {
    return useLinkPreviewState(url) ?? null
}

/** As useLinkPreview, but undefined while the fetch is in flight (the composer shows a placeholder then). */
export function useLinkPreviewState(url: string | null): LinkPreviewData | null | undefined {
    // The url rides along with its result; a mismatch (url changed, fetch
    // still in flight) reads as "no preview yet" without an in-effect reset.
    const [state, setState] = useState<{ url: string; preview: LinkPreviewData | null } | null>(null)
    useEffect(() => {
        if (!url) return
        wire()
        let cancelled = false
        const onPrimed = () => {
            if (!cancelled) setState({ url, preview: known.get(url) ?? null })
        }
        const set = listeners.get(url) ?? new Set()
        set.add(onPrimed)
        listeners.set(url, set)
        if (!known.has(url)) {
            void fetchPreview(url).then((preview) => {
                if (!cancelled) setState({ url, preview })
            })
        }
        return () => {
            cancelled = true
            set.delete(onPrimed)
        }
    }, [url])
    if (!url) return null
    if (state?.url === url) return state.preview
    return known.has(url) ? known.get(url) : undefined
}
