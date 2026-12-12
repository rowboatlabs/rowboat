import { useMemo, useState } from 'react'
import { Globe, X } from 'lucide-react'
import { useLinkPreview } from '@/hooks/use-link-preview'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { previewUrls } from '@/lib/spaces-unfurl'
import { IconButton, TextButton } from '@/components/kit/button'
import { useLinkGate } from '@/components/spaces/link-gate'
import { Reveal } from '@/components/kit/reveal'
import { cn } from '@/lib/utils'

// Conversation unfurls under a message, laid out as Slack lays them out
// (2026-12-12, "make the previews look better" in rowboat: parity with Slack):
// no card, a rule down the left, the favicon and site name on top, the title as
// a bold link, up to three lines of description, and the page's image as a
// thumbnail on the right. Before that (2026-12-11, "calm session view") it was
// a one-row bordered card that cut the description after the site name. Which
// links qualify is lib/spaces-unfurl.ts; the × hides a card for this install.

// Hidden cards, per install (like the trust list): `${messageId}|${url}`.
const HIDDEN_KEY = 'spaces:hiddenLinkPreviews'
const HIDDEN_MAX = 500

function hiddenList(): string[] {
    try {
        const parsed: unknown = JSON.parse(localStorage.getItem(HIDDEN_KEY) ?? '[]')
        return Array.isArray(parsed) ? parsed.filter((k): k is string => typeof k === 'string') : []
    } catch {
        return []
    }
}

function hideKey(messageId: string, url: string): string {
    return `${messageId}|${url}`
}

function hidePreview(messageId: string, url: string): void {
    try {
        const next = [...hiddenList(), hideKey(messageId, url)].slice(-HIDDEN_MAX)
        localStorage.setItem(HIDDEN_KEY, JSON.stringify(next))
    } catch {
        // Quota/private mode: the card just comes back next session.
    }
}

export function MessageLinkPreview({ body, messageId }: { body: string; messageId?: string }) {
    const { orgs } = useSpacesOrgs()
    const urls = useMemo(() => previewUrls(body, orgs.map((org) => org.address)), [body, orgs])
    // Bumping re-reads the hidden list; the localStorage write is the store.
    const [, setHiddenTick] = useState(0)
    if (urls.length === 0) return null
    const hidden = new Set(hiddenList())
    const visible = messageId ? urls.filter((u) => !hidden.has(hideKey(messageId, u))) : urls
    if (visible.length === 0) return null
    return (
        <>
            {visible.map((url) => (
                <LinkPreviewCard
                    key={url}
                    url={url}
                    onHide={messageId ? () => {
                        hidePreview(messageId, url)
                        setHiddenTick((t) => t + 1)
                    } : undefined}
                />
            ))}
        </>
    )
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

/** Wider than this, the page's image is a banner: it shows under the text, not as a square. */
const WIDE_RATIO = 1.4

function SiteIcon({ favicon }: { favicon?: string }) {
    const [failed, setFailed] = useState(false)
    return favicon && !failed
        ? <img src={favicon} alt="" onError={() => setFailed(true)} className="size-4 shrink-0 rounded-xs" />
        : <Globe className="size-4 shrink-0 text-muted-foreground" />
}

function siteOf(preview: { siteName?: string; url: string }): string {
    return preview.siteName ?? new URL(preview.url).hostname.replace(/^www\./, '')
}

function LinkPreviewCard({ url, onHide }: { url: string; onHide?: () => void }) {
    const preview = useLinkPreview(url)
    // The image's shape decides its place, once it has loaded: a square-ish
    // one sits at the right as Slack's thumbnail, a wide one (GitHub's card,
    // an article's banner) runs under the text instead of being cropped.
    const [image, setImage] = useState<'loading' | 'thumb' | 'wide' | 'failed'>('loading')
    // The same gate as the link in the message (2026-12-10): the card had opened it directly.
    const { open: gated, gate } = useLinkGate(preview?.url ?? url)
    if (!preview) return null
    const open = () => gated?.()
    const site = siteOf(preview)
    const src = image !== 'failed' ? preview.imageUrl : undefined
    const img = (className: string) => src && (
        <img src={src} alt="" onClick={open}
            onLoad={(e) => setImage(e.currentTarget.naturalWidth / Math.max(1, e.currentTarget.naturalHeight) > WIDE_RATIO ? 'wide' : 'thumb')}
            onError={() => setImage('failed')}
            className={cn('cursor-pointer rounded-md border border-border', className)} />
    )
    return (
        <div data-reveal-host="" className="group/unfurl relative mt-2 flex max-w-[560px] gap-3 py-0.5 pl-3 pr-6">
            <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 rounded-full bg-border" />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                    <SiteIcon favicon={preview.favicon} />
                    <span className="truncate text-sm font-semibold leading-5 text-foreground">{site}</span>
                </div>
                <TextButton
                    type="button"
                    variant="link"
                    onClick={open}
                    tooltip={preview.url}
                    className="mt-0.5 line-clamp-2 block max-w-full text-left text-sm font-semibold leading-5"
                >
                    {preview.title ? cleanTitle(preview.title, site) : site}
                </TextButton>
                {preview.description && (
                    <p className="mt-0.5 line-clamp-3 text-sm leading-5 text-ink-secondary">{preview.description}</p>
                )}
                {image === 'wide' && img('mt-2 block max-h-[240px] w-full max-w-[400px] object-cover')}
            </div>
            {image === 'thumb' && img('size-20 shrink-0 object-cover')}
            {/* Measured unseen until it loads; it then takes its place. */}
            {image === 'loading' && img('pointer-events-none absolute size-px opacity-0')}
            {onHide && (
                <Reveal asChild>
                    <IconButton
                        type="button"
                        variant="overlay"
                        size="xs"
                        round
                        onClick={onHide}
                        label="Remove preview"
                        tooltip="Remove preview"
                        className="absolute right-0 top-0 size-4 [&_svg]:size-2.5"
                    >
                        <X />
                    </IconButton>
                </Reveal>
            )}
            {gate}
        </div>
    )
}

/**
 * The previews a draft will send with, under the words in the composer, as
 * Slack shows them while you type (2026-12-12, "make the previews look better"
 * in rowboat): one compact card per link, its × leaves that link without a
 * preview when the message goes (spaces-unfurl.ts writes it as `<url>`).
 */
export function ComposerLinkPreviews({ urls, onRemove }: { urls: readonly string[]; onRemove: (url: string) => void }) {
    if (urls.length === 0) return null
    return (
        <div className="flex flex-wrap gap-2 px-3 pb-1 pt-1">
            {urls.map((url) => <ComposerLinkPreview key={url} url={url} onRemove={() => onRemove(url)} />)}
        </div>
    )
}

function ComposerLinkPreview({ url, onRemove }: { url: string; onRemove: () => void }) {
    const preview = useLinkPreview(url)
    if (!preview) return null
    const site = siteOf(preview)
    return (
        <div data-reveal-host="" className="relative w-[300px] max-w-full rounded-lg border border-border bg-muted/40 px-3 py-2 pr-6">
            <div className="flex items-center gap-1.5">
                <SiteIcon favicon={preview.favicon} />
                <span className="truncate text-sm font-semibold leading-5">{site}</span>
            </div>
            <div className="flex min-w-0 items-baseline gap-1.5 text-sm leading-5">
                <span className="shrink-0 truncate font-semibold text-link" style={{ maxWidth: '100%' }}>{preview.title ? cleanTitle(preview.title, site) : site}</span>
                {preview.description && <span className="min-w-0 truncate border-l border-border pl-1.5 text-muted-foreground">{preview.description}</span>}
            </div>
            <IconButton type="button" variant="overlay" size="xs" round onClick={onRemove}
                label="Remove preview" tooltip="Remove preview" className="absolute right-1 top-1 size-4 [&_svg]:size-2.5">
                <X />
            </IconButton>
        </div>
    )
}
