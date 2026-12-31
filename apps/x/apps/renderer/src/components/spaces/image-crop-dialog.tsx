import { useEffect, useState } from 'react'
import Cropper, { type Area } from 'react-easy-crop'
import { cropToSquare, type CroppedImage } from '@/lib/image-crop'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Slider } from '@/components/kit/input'
import { useI18n } from '@/i18n'

// A square crop before a profile photo or org logo uploads (2026-12-07): people
// pick any aspect ratio, and every place that draws these is a square. The
// phone's picker crops square already (mobile lib/spaces/profile-image.ts).

export function ImageCropDialog({ file, title, round, onCancel, onCropped }: {
    file: File
    title: string
    /** A round guide for photos; logos are rounded squares. */
    round?: boolean
    onCancel: () => void
    onCropped: (image: CroppedImage) => void
}) {
    const { t } = useI18n()
    const [src, setSrc] = useState<string>()
    const [crop, setCrop] = useState({ x: 0, y: 0 })
    const [zoom, setZoom] = useState(1)
    const [area, setArea] = useState<Area>()
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    useEffect(() => {
        const url = URL.createObjectURL(file)
        setSrc(url)
        return () => URL.revokeObjectURL(url)
    }, [file])
    const apply = async () => {
        if (!src || !area) return
        setBusy(true)
        setError('')
        try { onCropped(await cropToSquare(src, area)) }
        catch (err) { setError(err instanceof Error ? err.message : 'Could not crop this image.') }
        finally { setBusy(false) }
    }
    return <Dialog open onOpenChange={(open) => { if (!open && !busy) onCancel() }}>
        <DialogContent>
            <DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{t('imageCrop.desc')}</DialogDescription></DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            <div className="relative h-72 w-full overflow-hidden rounded-lg bg-muted">
                {src && <Cropper image={src} crop={crop} zoom={zoom} aspect={1} cropShape={round ? 'round' : 'rect'} showGrid={false}
                    onCropChange={setCrop} onZoomChange={setZoom} onCropComplete={(_, pixels) => setArea(pixels)} />}
            </div>
            <label className="flex items-center gap-3 text-base text-muted-foreground">
                {t('imageCrop.zoom')}
                <Slider aria-label={t('imageCrop.zoom')} min={1} max={3} step={0.01} value={zoom} onChange={(e) => setZoom(Number(e.target.value))} className="flex-1" />
            </label>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={onCancel}>{t('common.cancel')}</Button>
                <Button type="button" disabled={busy || !area} onClick={() => void apply()}>{busy ? t('imageCrop.cropping') : t('imageCrop.useImage')}</Button>
            </DialogFooter>
        </DialogContent>
    </Dialog>
}
