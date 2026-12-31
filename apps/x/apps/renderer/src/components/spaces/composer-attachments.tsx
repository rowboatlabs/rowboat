import { useState } from 'react'
import { Eye, FileText, X as XIcon } from 'lucide-react'
import { cn } from '@/lib/utils'
import { IconButton, Pressable, TextButton } from '@/components/kit/button'
import { Reveal } from '@/components/kit/reveal'
import { Card } from '@/components/kit/card'
import { Spinner } from '@/components/kit/page'
import { ImageLightbox, ImageOverlayButton } from '@/components/kit/image-lightbox'
import { blobAppUrl, formatBytes, isImageMime } from '@/lib/spaces-presentation'
import { useI18n } from '@/i18n'

/** One file in the composer, from the moment it is attached until the message is sent. */
export interface ComposerAttachment {
    id: number
    name: string
    mime: string
    size: number
    status: 'uploading' | 'done' | 'error'
    hash?: string
    /** Pixel dimensions from the org's upload sniff (images) — ride the wire link as ?w=&h=. */
    width?: number
    height?: number
    error?: string
    /** An object URL of the local file (images only), so the tile shows the picture before the upload ends. */
    previewUrl?: string
}

/** What a tile or the viewer shows: the local file while there is one, else the uploaded blob. */
function imageSrc(a: ComposerAttachment, refs: { orgId: string; spaceId: string } | null, thumb?: number): string | undefined {
    if (a.previewUrl) return a.previewUrl
    if (refs && a.hash) return blobAppUrl(refs, a.hash, thumb ? { thumb } : undefined)
    return undefined
}

// Images attached to a draft are tiles you can open, and files stay chips
// (2026-12-11, requested in the rowboat space, "image upload improvement"):
// the 20px thumbnail in a chip was too small to tell which screenshot was
// which, and nothing opened it. The viewer is the one images in messages
// open in, with the draft's images as its gallery.
export function ComposerAttachments({ attachments, refs, onRemove, children }: {
    attachments: ComposerAttachment[]
    refs: { orgId: string; spaceId: string } | null
    onRemove: (id: number) => void
    /** Chips that sit before the attachments (a draft's secrets). */
    children?: React.ReactNode
}) {
    const { t } = useI18n()
    const images = attachments.filter((a) => a.status !== 'error' && isImageMime(a.mime) && imageSrc(a, refs))
    const [openId, setOpenId] = useState<number | null>(null)
    const index = images.findIndex((a) => a.id === openId)
    const selected = index >= 0 ? images[index] : undefined
    const go = (to: number) => setOpenId(images[to]?.id ?? null)

    return (
        <div className="flex flex-wrap items-end gap-2 px-2.5 pt-2">
            {children}
            {attachments.map((a) => images.includes(a) ? (
                <ImageTile key={a.id} attachment={a} src={imageSrc(a, refs, 256)!} onOpen={() => setOpenId(a.id)} onRemove={() => onRemove(a.id)} />
            ) : (
                <FileChip key={a.id} attachment={a} onRemove={() => onRemove(a.id)} />
            ))}
            <ImageLightbox
                open={Boolean(selected)}
                onOpenChange={(open) => { if (!open) setOpenId(null) }}
                src={selected ? imageSrc(selected, refs)! : ''}
                name={selected?.name ?? t('attachments.image')}
                actions={selected && (
                    <TextButton
                        type="button"
                        variant="inherit"
                        onClick={() => {
                            // Stay in the viewer on the next image, if there is one.
                            const next = images[index + 1] ?? images[index - 1]
                            onRemove(selected.id)
                            setOpenId(next?.id ?? null)
                        }}
                    >
                        {t('attachments.removeFromMessage')}
                    </TextButton>
                )}
                navigation={images.length > 1 && selected ? {
                    index,
                    count: images.length,
                    onPrevious: () => go(Math.max(0, index - 1)),
                    onNext: () => go(Math.min(images.length - 1, index + 1)),
                } : undefined}
            />
        </div>
    )
}

function ImageTile({ attachment: a, src, onOpen, onRemove }: {
    attachment: ComposerAttachment
    src: string
    onOpen: () => void
    onRemove: () => void
}) {
    const { t } = useI18n()
    const uploading = a.status === 'uploading'
    return (
        <div data-reveal-host className="relative size-28 shrink-0 overflow-hidden rounded-lg border border-border bg-muted">
            {/* Exception: the whole picture is the target that opens it, so the
                tile is a bare press area rather than a kit button's shape. */}
            <Pressable
                onClick={onOpen}
                aria-label={t('attachments.previewFile', { name: a.name })}
                title={`${a.name} · ${formatBytes(a.size)}`}
                className="absolute inset-0 cursor-zoom-in"
            >
                <img src={src} alt="" draggable={false} className={cn('size-full object-cover transition-opacity', uploading && 'opacity-50')} />
                {/* Always dark: these sit on the picture, not on the app (as ImageOverlayButton). */}
                <span className="dark pointer-events-none absolute inset-x-0 bottom-0 truncate bg-gradient-to-t from-scrim-strong to-transparent px-1.5 pb-1 pt-4 text-left text-2xs text-foreground">
                    {a.name}
                </span>
                {uploading ? (
                    <span className="dark pointer-events-none absolute inset-0 grid place-items-center">
                        {/* Exception: a label on a photo takes the scrim, not a Badge's app colours. */}
                        <span className="flex items-center gap-1.5 rounded-md bg-scrim px-2 py-0.5 text-2xs text-foreground">
                            <Spinner size="xs" />
                            {t('attachments.uploading')}
                        </span>
                    </span>
                ) : (
                    <Reveal className="dark pointer-events-none absolute inset-0 grid place-items-center bg-scrim/40">
                        {/* Exception: a label on a photo takes the scrim, not a Badge's app colours. */}
                        <span className="flex items-center gap-1 rounded-md bg-scrim px-2 py-0.5 text-2xs text-foreground">
                            <Eye className="size-3" />
                            {t('attachments.preview')}
                        </span>
                    </Reveal>
                )}
            </Pressable>
            <Reveal className="absolute right-1 top-1">
                <ImageOverlayButton label={t('attachments.removeFile', { name: a.name })} onClick={onRemove}>
                    <XIcon className="size-3.5" />
                </ImageOverlayButton>
            </Reveal>
        </div>
    )
}

function FileChip({ attachment: a, onRemove }: { attachment: ComposerAttachment; onRemove: () => void }) {
    const { t } = useI18n()
    return (
        <Card
            asChild
            size="none"
            tone={a.status === 'error' ? 'danger' : 'none'}
            className={cn(
                'inline-flex max-w-56 items-center gap-1.5 px-2 py-1 text-sm',
                a.status === 'error' ? 'text-destructive' : 'text-foreground',
            )}
        >
            <span title={a.status === 'error' ? a.error : `${a.name} · ${formatBytes(a.size)}`}>
                {a.status === 'uploading' ? (
                    <Spinner size="xs" className="shrink-0 text-muted-foreground" />
                ) : (
                    <FileText className="size-3 shrink-0 text-muted-foreground" />
                )}
                <span className="truncate">{a.name}</span>
                <span className="shrink-0 text-2xs text-muted-foreground">{a.status === 'uploading' ? t('attachments.uploadingLower') : a.status === 'error' ? t('attachments.failed') : formatBytes(a.size)}</span>
                <IconButton size="xs" onClick={onRemove} label={t('attachments.removeFile', { name: a.name })}>
                    <XIcon />
                </IconButton>
            </span>
        </Card>
    )
}
