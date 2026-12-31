import { useEffect, useRef, useState, type ReactNode } from 'react'
import { KlipyClient, KLIPY_SEARCH_PLACEHOLDER, type KlipyGif } from '@x/spaces-client'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/kit/popover'
import { SearchField } from '@/components/kit/search-field'
import { Pressable } from '@/components/kit/button'
import { useI18n } from '@/i18n'

// The GIF picker (2026-12-15, Spaces thread "support posting gifs"): trending
// GIFs, or KLIPY's search, in a popover; a pick is posted at once by the
// caller. The renderer calls KLIPY itself, desktop and web alike, as KLIPY's
// standard terms require (see @x/spaces-client klipy.ts); results show in
// the order KLIPY gave them, and the field says "Search KLIPY" (their
// attribution rule). Off unless the build has VITE_KLIPY_API_KEY.

const APP_KEY: string = import.meta.env.VITE_KLIPY_API_KEY ?? ''
const CUSTOMER_KEY = 'spaces.klipyCustomerId'
const SEARCH_DEBOUNCE_MS = 300

/** Whether this build can show the picker. */
export const gifsEnabled = APP_KEY.length > 0

/**
 * KLIPY's `customer_id`: a random id kept per install, so KLIPY can tell one
 * person's searches apart without learning who they are.
 */
function customerId(): string {
    try {
        const saved = window.localStorage.getItem(CUSTOMER_KEY)
        if (saved) return saved
        const fresh = crypto.randomUUID()
        window.localStorage.setItem(CUSTOMER_KEY, fresh)
        return fresh
    } catch {
        return crypto.randomUUID()
    }
}

let client: KlipyClient | null = null
function klipy(): KlipyClient {
    client ??= new KlipyClient({ appKey: APP_KEY, customerId: customerId(), locale: navigator.language?.split('-')[1]?.toLowerCase() })
    return client
}

/** What KLIPY answered for one query; the grid shows it only while that query is still the one typed. */
type Results = { query: string; gifs: KlipyGif[]; page: number; hasNext: boolean; error: boolean }

function GifGrid({ query, onPick }: { query: string; onPick: (gif: KlipyGif) => void }) {
    const { t } = useI18n()
    const [results, setResults] = useState<Results | null>(null)
    const loadingMore = useRef(false)

    useEffect(() => {
        const abort = new AbortController()
        const timer = window.setTimeout(() => {
            klipy().gifs(query, 1, abort.signal).then(
                (page) => setResults({ query, gifs: page.gifs, page: page.page, hasNext: page.hasNext, error: false }),
                () => { if (!abort.signal.aborted) setResults({ query, gifs: [], page: 0, hasNext: false, error: true }) },
            )
        }, query.trim() ? SEARCH_DEBOUNCE_MS : 0)
        return () => { window.clearTimeout(timer); abort.abort() }
    }, [query])

    const current = results?.query === query ? results : null
    const more = () => {
        if (loadingMore.current || !current?.hasNext) return
        loadingMore.current = true
        klipy().gifs(query, current.page + 1).then(
            (page) => setResults((r) => (r?.query === query ? { ...r, gifs: [...r.gifs, ...page.gifs], page: page.page, hasNext: page.hasNext } : r)),
            () => setResults((r) => (r?.query === query ? { ...r, hasNext: false } : r)),
        ).finally(() => { loadingMore.current = false })
    }

    if (current?.error) return <div className="px-1 py-6 text-center text-sm text-muted-foreground">{t('gif.unreachable')}</div>
    if (current && current.gifs.length === 0) return <div className="px-1 py-6 text-center text-sm text-muted-foreground">{t('gif.noMatches')}</div>
    return (
        <div
            className="h-80 overflow-y-auto"
            onScroll={(e) => {
                const el = e.currentTarget
                if (el.scrollHeight - el.scrollTop - el.clientHeight < 200) more()
            }}
        >
            <div className="grid grid-cols-2 gap-1">
                {current?.gifs.map((gif) => (
                    // Exception (kit/button): a GIF cell in a grid, the image is the content.
                    <Pressable
                        key={gif.slug}
                        type="button"
                        aria-label={t('gif.sendAria', { title: gif.title })}
                        onClick={() => onPick(gif)}
                        className="overflow-hidden rounded-md bg-muted outline-none focus-visible:ring-2 focus-visible:ring-ring"
                        style={{ aspectRatio: `${gif.preview.width} / ${gif.preview.height}` }}
                    >
                        <img src={gif.preview.url} alt={gif.title} loading="lazy" className="size-full object-cover" />
                    </Pressable>
                ))}
                {!current && Array.from({ length: 6 }, (_, i) => <div key={i} className="aspect-square animate-pulse rounded-md bg-muted" />)}
            </div>
        </div>
    )
}

/**
 * The picker, opened by its owner (the composer's + menu, 2026-12-15) and
 * placed against `children`. By the time `onPick` runs, KLIPY has been told
 * of the share.
 */
export function GifPickerPopover({ open, onOpenChange, onPick, children }: {
    open: boolean
    onOpenChange: (open: boolean) => void
    onPick: (gif: KlipyGif) => void
    children: ReactNode
}) {
    const [query, setQuery] = useState('')
    const { t } = useI18n()
    const pick = (gif: KlipyGif) => {
        onOpenChange(false)
        void klipy().shared(gif.slug, query)
        onPick(gif)
    }
    return (
        <Popover open={open} onOpenChange={(next) => { onOpenChange(next); if (!next) setQuery('') }}>
            <PopoverAnchor asChild>{children}</PopoverAnchor>
            <PopoverContent side="top" align="start" className="w-80 p-2">
                <SearchField
                    size="sm"
                    className="mb-1.5"
                    autoFocus
                    value={query}
                    onChange={(e) => setQuery(e.target.value)}
                    onClear={() => setQuery('')}
                    placeholder={t('gif.searchPlaceholder')}
                />
                {open && <GifGrid query={query} onPick={pick} />}
            </PopoverContent>
        </Popover>
    )
}
