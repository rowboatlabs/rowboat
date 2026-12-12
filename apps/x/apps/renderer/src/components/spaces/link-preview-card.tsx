import { useMemo, useState } from 'react'
import { Globe, X } from 'lucide-react'
import { useLinkPreview } from '@/hooks/use-link-preview'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { previewUrls } from '@/lib/spaces-unfurl'
import { IconButton, TextButton } from '@/components/kit/button'
import { useLinkGate } from '@/components/spaces/link-gate'
import { Reveal } from '@/components/kit/reveal'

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

function LinkPreviewCard({ url, onHide }: { url: string; onHide?: () => void }) {
    const preview = useLinkPreview(url)
    const [faviconFailed, setFaviconFailed] = useState(false)
    const [imageFailed, setImageFailed] = useState(false)
    // The same gate as the link in the message (2026-12-10): the card had opened it directly.
    const { open: gated, gate } = useLinkGate(preview?.url ?? url)
    if (!preview) return null
    const open = () => gated?.()
    const site = preview.siteName ?? new URL(preview.url).hostname.replace(/^www\./, '')
    return (
        <div data-reveal-host="" className="group/unfurl relative mt-2 flex max-w-[560px] gap-3 py-0.5 pl-3 pr-8">
            <span aria-hidden="true" className="absolute inset-y-0 left-0 w-1 rounded-full bg-border" />
            <div className="min-w-0 flex-1">
                <div className="flex items-center gap-1.5">
                    {preview.favicon && !faviconFailed ? (
                        <img src={preview.favicon} alt="" onError={() => setFaviconFailed(true)} className="size-4 shrink-0 rounded-xs" />
                    ) : (
                        <Globe className="size-4 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate text-sm font-semibold leading-5 text-foreground">{site}</span>
                </div>
                <TextButton
                    type="button"
                    variant="link"
                    onClick={open}
                    tooltip={preview.url}
                    className="mt-0.5 line-clamp-2 block max-w-full text-left text-sm font-semibold leading-5"
                >
                    {preview.title ?? site}
                </TextButton>
                {preview.description && (
                    <p className="mt-0.5 line-clamp-3 text-sm leading-5 text-foreground/80">{preview.description}</p>
                )}
            </div>
            {preview.imageUrl && !imageFailed && (
                <img src={preview.imageUrl} alt="" onClick={open} onError={() => setImageFailed(true)}
                    className="size-20 shrink-0 cursor-pointer rounded-md border border-border object-cover" />
            )}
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
                        className="absolute right-0 top-0"
                    >
                        <X />
                    </IconButton>
                </Reveal>
            )}
            {gate}
        </div>
    )
}
