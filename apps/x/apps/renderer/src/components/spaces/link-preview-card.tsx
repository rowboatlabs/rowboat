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

// Conversation unfurls under a message: one compact row — the favicon in a
// tile, the title on one line in the text's ink, the site and description on
// one muted line (2026-12-11, "calm session view" in rowboat: the two-line
// blue title, two-line description and 64px og:image made each unfurl taller
// than the message it came with, and the image, often a page screenshot, was
// unreadable at that size; before that, 2026-10-21, it ran full width). Which links qualify is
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
    const [faviconFailed, setFaviconFailed] = useState(false)
    // The same gate as the link in the message (2026-12-10): the card had opened it directly.
    const { open: gated, gate } = useLinkGate(preview?.url ?? url)
    if (!preview) return null
    const open = () => gated?.()
    const site = preview.siteName ?? new URL(preview.url).hostname.replace(/^www\./, '')
    return (
        <Card data-reveal-host="" variant="outline" size="none" interactive className="relative mt-2 max-w-[520px]">
            <div className={cn('flex items-center gap-3 px-3 py-2.5', onHide && 'pr-8')}>
                <span className="grid size-8 shrink-0 place-items-center rounded-md bg-muted">
                    {preview.favicon && !faviconFailed ? (
                        <img src={preview.favicon} alt="" onError={() => setFaviconFailed(true)} className="size-4 rounded-xs" />
                    ) : (
                        <Globe className="size-4 text-muted-foreground" />
                    )}
                </span>
                <div className="min-w-0 flex-1">
                    <TextButton
                        type="button"
                        variant="inherit"
                        onClick={open}
                        tooltip={preview.url}
                        className="block max-w-full truncate text-sm font-medium leading-5"
                    >
                        {preview.title ?? site}
                    </TextButton>
                    <div className="truncate text-xs leading-4 text-muted-foreground">
                        {site}{preview.description && <> · {preview.description}</>}
                    </div>
                </div>
            </div>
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
