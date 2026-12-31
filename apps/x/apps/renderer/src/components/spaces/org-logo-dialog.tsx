import { useRef, useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { OrgMonogram } from '@/components/spaces/atoms'
import { setOrgLogoUrl, useOrgLogo, useOrgLogoUrl } from '@/hooks/use-org-logo'
import { ImageCropDialog } from './image-crop-dialog'
import { IMAGE_TYPES, type CroppedImage } from '@/lib/image-crop'
import { useI18n } from '@/i18n'

// The org's logo, for its admins (2026-12-07, Harbor policy.canSetOrgLogo):
// choose a picture, crop it square, save; or remove it and go back to the
// monogram. Everyone in the org sees it in the switcher, the rail and, on the
// web, the tab's icon.

export function OrgLogoDialog({ org, onClose }: { org: { id: string; name: string; address: string }; onClose: () => void }) {
    const current = useOrgLogo(org.id)
    const hasLogo = Boolean(useOrgLogoUrl(org.id))
    // undefined: unchanged; null: remove; an image: the new logo.
    const { t } = useI18n()
    const [next, setNext] = useState<CroppedImage | null>()
    const [cropping, setCropping] = useState<File>()
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const [pickedName, setPickedName] = useState<string | null>(null)
    const fileInputRef = useRef<HTMLInputElement>(null)
    const pick = (file?: File) => {
        if (!file) return
        setError('')
        if (!IMAGE_TYPES.includes(file.type)) { setError(t('orgLogo.invalidType')); return }
        setPickedName(file.name)
        setCropping(file)
    }
    const save = async () => {
        if (next === undefined) return onClose()
        setSaving(true)
        setError('')
        try {
            if (next === null) {
                await window.ipc.invoke('spaces:clearOrgLogo', { orgId: org.id })
                setOrgLogoUrl(org.id, null)
            } else {
                const { logoUrl } = await window.ipc.invoke('spaces:setOrgLogo', { orgId: org.id, bytes: next.bytes, mime: next.mime })
                setOrgLogoUrl(org.id, logoUrl)
            }
            onClose()
        } catch (err) {
            setError(t('orgLogo.updateFailed', { msg: err instanceof Error ? err.message : t('orgLogo.tryAgainPeriod') }))
        } finally { setSaving(false) }
    }
    const preview = next === null ? undefined : next?.preview ?? current
    const busy = saving || cropping !== undefined
    return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
        <DialogContent>
            <DialogHeader><DialogTitle>{t('orgLogo.title')}</DialogTitle><DialogDescription>{t('orgLogo.desc', { org: org.name })}</DialogDescription></DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            <fieldset disabled={busy} className="flex items-center gap-4 disabled:opacity-60">
                {preview ? <img src={preview} alt={t('orgLogo.previewAlt')} className="size-20 shrink-0 rounded-2xl object-cover" /> : <OrgMonogram org={{ name: org.name, address: org.address }} size="xl" className="size-20" />}
                <div className="space-y-2">
                    <div className="space-y-1.5">
                        <span className="block text-base font-medium">{t('orgLogo.label')}</span>
                        <input ref={fileInputRef} aria-label={t('orgLogo.label')} type="file" accept={IMAGE_TYPES.join(',')} className="sr-only" onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} />
                        <div className="flex items-center gap-3">
                            <Button type="button" variant="outline" size="sm" onClick={() => fileInputRef.current?.click()}>{t('orgLogo.chooseFile')}</Button>
                            <span className="truncate text-sm text-muted-foreground">{pickedName ?? t('orgLogo.noFileChosen')}</span>
                        </div>
                    </div>
                    <p className="text-sm text-muted-foreground">{t('orgLogo.hint')}</p>
                    {(next || (next !== null && hasLogo)) && <Button type="button" variant="ghost" size="sm" onClick={() => setNext(null)}>{t('orgLogo.remove')}</Button>}
                </div>
            </fieldset>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>{t('common.cancel')}</Button>
                <Button type="button" disabled={busy || next === undefined} onClick={() => void save()}>{saving ? t('common.saving') : t('common.save')}</Button>
            </DialogFooter>
        </DialogContent>
        {cropping && <ImageCropDialog file={cropping} title={t('orgLogo.cropTitle')} onCancel={() => setCropping(undefined)} onCropped={(image) => { setNext(image); setCropping(undefined) }} />}
    </Dialog>
}
