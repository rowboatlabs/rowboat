import { useEffect, useRef, useState } from 'react'
import type { spaces } from '@x/shared'
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { applyProfileUpdate } from '@/hooks/use-space-members'
import { useProfileImage } from '@/hooks/use-profile-image'
import { initials } from '@/lib/spaces-presentation'
import { ImageCropDialog } from './image-crop-dialog'
import { IMAGE_TYPES, type CroppedImage } from '@/lib/image-crop'
import { SlackIdentities } from './slack-identities'
import { useI18n } from '@/i18n'

type Photo = CroppedImage

export function EditProfile({ orgId, orgName, onClose }: { orgId: string; orgName?: string; onClose: () => void }) {
    const { t } = useI18n()
    const [member, setMember] = useState<spaces.Member>()
    const [name, setName] = useState('')
    const [title, setTitle] = useState('')
    const [photo, setPhoto] = useState<Photo | null | undefined>()
    const [saving, setSaving] = useState(false)
    const [cropping, setCropping] = useState<File>()
    const reading = cropping !== undefined
    const [error, setError] = useState('')
    const [pickedName, setPickedName] = useState<string | null>(null)
    const photoInputRef = useRef<HTMLInputElement>(null)
    const [loadAttempt, setLoadAttempt] = useState(0)
    const avatar = useProfileImage(orgId, member?.avatarUrl)
    useEffect(() => {
        let cancelled = false
        void window.ipc.invoke('spaces:getProfile', { orgId }).then(({ member }) => {
            if (cancelled) return
            setMember(member)
            setName(member.displayName)
            setTitle(member.title ?? '')
        }, () => { if (!cancelled) setError(t('profile.loadFailed')) })
        return () => { cancelled = true }
    }, [orgId, loadAttempt])
    // A chosen file opens the square crop first (2026-12-07); the crop is what uploads.
    const pick = (file?: File) => {
        if (!file) return
        setError('')
        if (!IMAGE_TYPES.includes(file.type)) { setError(t('profile.invalidImageType')); return }
        if (!file.size) { setError(t('profile.unreadableImage')); return }
        setCropping(file)
    }
    const save = async () => {
        setSaving(true)
        setError('')
        let savedFields = false
        try {
            const { member: updated } = await window.ipc.invoke('spaces:updateProfile', { orgId, displayName: name.replace(/\s+/g, ' ').trim(), title: title.replace(/\s+/g, ' ').trim() })
            applyProfileUpdate(orgId, updated)
            setMember(updated)
            savedFields = true
            if (photo !== undefined) {
                const result = photo === null
                    ? await window.ipc.invoke('spaces:clearAvatar', { orgId })
                    : await window.ipc.invoke('spaces:setAvatar', { orgId, bytes: photo.bytes, mime: photo.mime })
                applyProfileUpdate(orgId, result.member)
            }
            onClose()
        } catch (err) {
            const message = err instanceof Error ? err.message : t('common.pleaseTryAgain')
            setError(savedFields ? t('profile.photoUpdateFailed', { message }) : t('profile.saveFailed', { message }))
        }
        finally { setSaving(false) }
    }
    const src = photo === null ? undefined : photo?.preview ?? avatar
    return <Dialog open onOpenChange={open => { if (!open && !saving && !reading) onClose() }}>
        <DialogContent size="md" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader><DialogTitle>{t('account.editProfile')}</DialogTitle><DialogDescription>{t('profile.yourProfileIn', { org: orgName ?? t('profile.thisOrg') })}</DialogDescription></DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            {!member ? <div>{error ? <Button onClick={() => { setError(''); setLoadAttempt(n => n + 1) }}>{t('common.tryAgain')}</Button> : <p role="status">{t('profile.loading')}</p>}</div> :
                <form className="space-y-5" onSubmit={e => { e.preventDefault(); if (name.trim() && !saving && !reading) void save() }}>
                    <fieldset disabled={saving || reading} className="space-y-5 disabled:opacity-60">
                        <div className="flex items-center gap-4">
                            <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-3xl font-semibold">{src ? <img src={src} alt={t('profile.photoPreview')} className="size-full object-cover" /> : initials(name)}</div>
                            <div className="space-y-2">
                                <div className="space-y-1.5">
                                    <span className="block text-base font-medium">{t('profile.photo')}</span>
                                    <input ref={photoInputRef} aria-label={t('profile.photo')} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="sr-only" onChange={e => { const f = e.target.files?.[0]; if (f) setPickedName(f.name); pick(f); e.target.value = '' }} />
                                    <div className="flex items-center gap-3">
                                        <Button type="button" variant="outline" size="sm" onClick={() => photoInputRef.current?.click()}>{t('orgLogo.chooseFile')}</Button>
                                        <span className="truncate text-sm text-muted-foreground">{pickedName ?? t('orgLogo.noFileChosen')}</span>
                                    </div>
                                </div>
                                <p className="text-sm text-muted-foreground">{t('profile.photoHint')}</p>
                                {(photo || (photo !== null && member.avatarUrl)) && <Button type="button" variant="ghost" size="sm" onClick={() => setPhoto(null)}>{t('profile.removePhoto')}</Button>}
                            </div>
                        </div>
                        <label className="block space-y-2 text-base font-medium"><span>{t('profile.displayName')}</span><Input value={name} required maxLength={128} onChange={e => setName(e.target.value)} /></label>
                        <label className="block space-y-2 text-base font-medium"><span>{t('profile.jobTitle')}</span><Input value={title} maxLength={128} placeholder={t('profile.jobTitlePlaceholder')} onChange={e => setTitle(e.target.value)} /></label>
                    </fieldset>
                    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving || reading} onClick={onClose}>{t('common.cancel')}</Button><Button type="submit" disabled={saving || reading || !name.trim()}>{saving ? t('common.saving') : t('common.saveChanges')}</Button></div>
                </form>}
            {/* Your Slack identities (harbor spec §8 Slack channels, 2026-12-10): they act at once, so they sit below the form's Save. Read after the profile. */}
            {member && <SlackIdentities orgId={orgId} />}
        </DialogContent>
        {cropping && <ImageCropDialog file={cropping} title={t('profile.cropPhoto')} round onCancel={() => setCropping(undefined)} onCropped={(image) => { setPhoto(image); setCropping(undefined) }} />}
    </Dialog>
}
