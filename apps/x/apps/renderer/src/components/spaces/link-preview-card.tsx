import { useMemo, useState } from 'react'
import { Globe, X } from 'lucide-react'
import { useLinkPreview } from '@/hooks/use-link-preview'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { previewUrls } from '@/lib/spaces-unfurl'
import { cn } from '@/lib/utils'
import { IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { useLinkGate } from '@/components/spaces/link-gate'
import { Reveal } from '@/components/kit/reveal'

// Conversation unfurls under a message: a compact horizontal card — favicon +
// site name, the title as a link, a two-line description, and the og:image as
// a small square thumbnail on the right (spaces redesign, 2026-10-21: the
// full-width image dwarfed the messages around it). Which links qualify is
// lib/spaces-unfurl.ts; the × hides a card for this install.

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
    const [imageFailed, setImageFailed] = useState(false)
    const [faviconFailed, setFaviconFailed] = useState(false)
    // The same gate as the link in the message (2026-12-10): the card had opened it directly.
    const { open: gated, gate } = useLinkGate(preview?.url ?? url)
    if (!preview) return null
    const open = () => gated?.()
    const showImage = !!preview.imageUrl && !imageFailed
    return (
        <Card data-reveal-host="" variant="soft" size="sm" interactive className="relative mt-2 flex max-w-[440px] items-center gap-3.5">
            <div className={cn('min-w-0 flex-1', onHide && !showImage && 'pr-5')}>
                <div className="flex items-center gap-1.5">
                    {preview.favicon && !faviconFailed ? (
                        <img src={preview.favicon} alt="" onError={() => setFaviconFailed(true)} className="size-3.5 shrink-0 rounded-xs" />
                    ) : (
                        <Globe className="size-3.5 shrink-0 text-muted-foreground" />
                    )}
                    <span className="truncate text-sm text-muted-foreground">
                        {preview.siteName ?? new URL(preview.url).hostname.replace(/^www\./, '')}
                    </span>
                </div>
                {preview.title && (
                    <div className="mt-1 line-clamp-2 text-sm font-semibold leading-snug">
                        <TextButton
                            type="button"
                            variant="stream"
                            onClick={open}
                            tooltip={preview.url}
                            className="max-w-full"
                        >
                            {preview.title}
                        </TextButton>
                    </div>
                )}
                {preview.description && (
                    <div className="mt-0.5 line-clamp-2 text-sm leading-snug text-muted-foreground">{preview.description}</div>
                )}
            </div>
            {showImage && (
                <img
                    src={preview.imageUrl}
                    alt=""
                    loading="lazy"
                    onError={() => setImageFailed(true)}
                    onClick={open}
                    className="size-16 shrink-0 cursor-pointer rounded-lg border border-border object-cover"
                />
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
                        className="absolute right-1.5 top-1.5"
                    >
                        <X />
                    </IconButton>
                </Reveal>
            )}
            {gate}
        </Card>
    )
}
