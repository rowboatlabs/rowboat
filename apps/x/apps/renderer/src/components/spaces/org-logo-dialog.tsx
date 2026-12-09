import { useState } from 'react'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { OrgMonogram } from '@/components/spaces/atoms'
import { setOrgLogoUrl, useOrgLogo, useOrgLogoUrl } from '@/hooks/use-org-logo'
import { ImageCropDialog } from './image-crop-dialog'
import { IMAGE_TYPES, type CroppedImage } from '@/lib/image-crop'

// The org's logo, for its admins (2026-12-07, Harbor policy.canSetOrgLogo):
// choose a picture, crop it square, save; or remove it and go back to the
// monogram. Everyone in the org sees it in the switcher, the rail and, on the
// web, the tab's icon.

export function OrgLogoDialog({ org, onClose }: { org: { id: string; name: string; address: string }; onClose: () => void }) {
    const current = useOrgLogo(org.id)
    const hasLogo = Boolean(useOrgLogoUrl(org.id))
    // undefined: unchanged; null: remove; an image: the new logo.
    const [next, setNext] = useState<CroppedImage | null>()
    const [cropping, setCropping] = useState<File>()
    const [saving, setSaving] = useState(false)
    const [error, setError] = useState('')
    const pick = (file?: File) => {
        if (!file) return
        setError('')
        if (!IMAGE_TYPES.includes(file.type)) { setError('Choose a PNG, JPEG, WebP, or GIF image.'); return }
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
            setError(`Could not update the logo. ${err instanceof Error ? err.message : 'Please try again.'}`)
        } finally { setSaving(false) }
    }
    const preview = next === null ? undefined : next?.preview ?? current
    const busy = saving || cropping !== undefined
    return <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
        <DialogContent className="sm:max-w-md">
            <DialogHeader><DialogTitle>Organization logo</DialogTitle><DialogDescription>Everyone in {org.name} sees this.</DialogDescription></DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            <fieldset disabled={busy} className="flex items-center gap-4 disabled:opacity-60">
                {preview ? <img src={preview} alt="Logo preview" className="size-20 shrink-0 rounded-2xl object-cover" /> : <OrgMonogram org={{ name: org.name, address: org.address }} size="xl" className="size-20" />}
                <div className="space-y-2">
                    <label className="block text-base font-medium">Logo<Input aria-label="Logo" type="file" accept={IMAGE_TYPES.join(',')} onChange={(e) => { pick(e.target.files?.[0]); e.target.value = '' }} /></label>
                    <p className="text-sm text-muted-foreground">PNG, JPEG, WebP, or GIF. You can crop it to a square.</p>
                    {(next || (next !== null && hasLogo)) && <Button type="button" variant="ghost" size="sm" onClick={() => setNext(null)}>Remove logo</Button>}
                </div>
            </fieldset>
            <DialogFooter>
                <Button type="button" variant="outline" disabled={busy} onClick={onClose}>Cancel</Button>
                <Button type="button" disabled={busy || next === undefined} onClick={() => void save()}>{saving ? 'Saving…' : 'Save'}</Button>
            </DialogFooter>
        </DialogContent>
        {cropping && <ImageCropDialog file={cropping} title="Crop the logo" onCancel={() => setCropping(undefined)} onCropped={(image) => { setNext(image); setCropping(undefined) }} />}
    </Dialog>
}
