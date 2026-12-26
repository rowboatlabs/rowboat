import { useEffect, useState } from 'react'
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
import { OwnAgentSettings } from './own-agent-settings'

type Photo = CroppedImage

export function EditProfile({ orgId, orgName, onClose }: { orgId: string; orgName?: string; onClose: () => void }) {
    const [member, setMember] = useState<spaces.Member>()
    // Whether this org runs your own agent on its server (2026-12-24): its switch shows only then.
    const [serverRowboat, setServerRowboat] = useState(false)
    const [name, setName] = useState('')
    const [title, setTitle] = useState('')
    const [photo, setPhoto] = useState<Photo | null | undefined>()
    const [saving, setSaving] = useState(false)
    const [cropping, setCropping] = useState<File>()
    const reading = cropping !== undefined
    const [error, setError] = useState('')
    const [loadAttempt, setLoadAttempt] = useState(0)
    const avatar = useProfileImage(orgId, member?.avatarUrl)
    useEffect(() => {
        let cancelled = false
        void window.ipc.invoke('spaces:getProfile', { orgId }).then(({ member, serverRowboat }) => {
            if (cancelled) return
            setMember(member)
            setServerRowboat(serverRowboat === true)
            setName(member.displayName)
            setTitle(member.title ?? '')
        }, () => { if (!cancelled) setError('Could not load your profile. Please try again.') })
        return () => { cancelled = true }
    }, [orgId, loadAttempt])
    // A chosen file opens the square crop first (2026-12-07); the crop is what uploads.
    const pick = (file?: File) => {
        if (!file) return
        setError('')
        if (!IMAGE_TYPES.includes(file.type)) { setError('Choose a PNG, JPEG, WebP, or GIF image.'); return }
        if (!file.size) { setError('Could not read this image. Please try another file.'); return }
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
            const message = err instanceof Error ? err.message : 'Please try again.'
            setError(savedFields ? `Your name and title were saved, but the photo could not be updated. ${message}` : `Could not save your profile. ${message}`)
        }
        finally { setSaving(false) }
    }
    const src = photo === null ? undefined : photo?.preview ?? avatar
    return <Dialog open onOpenChange={open => { if (!open && !saving && !reading) onClose() }}>
        <DialogContent size="md" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
            <DialogHeader><DialogTitle>Edit profile</DialogTitle><DialogDescription>Your profile in {orgName ?? 'this organization'}.</DialogDescription></DialogHeader>
            {error && <p role="alert" className="text-base text-destructive">{error}</p>}
            {!member ? <div>{error ? <Button onClick={() => { setError(''); setLoadAttempt(n => n + 1) }}>Try again</Button> : <p role="status">Loading profile…</p>}</div> :
                <form className="space-y-5" onSubmit={e => { e.preventDefault(); if (name.trim() && !saving && !reading) void save() }}>
                    <fieldset disabled={saving || reading} className="space-y-5 disabled:opacity-60">
                        <div className="flex items-center gap-4">
                            <div className="flex size-20 shrink-0 items-center justify-center overflow-hidden rounded-xl bg-muted text-3xl font-semibold">{src ? <img src={src} alt="Profile preview" className="size-full object-cover" /> : initials(name)}</div>
                            <div className="space-y-2">
                                <label className="block text-base font-medium">Profile photo<Input aria-label="Profile photo" type="file" accept="image/png,image/jpeg,image/webp,image/gif" onChange={e => { pick(e.target.files?.[0]); e.target.value = '' }} /></label>
                                <p className="text-sm text-muted-foreground">PNG, JPEG, WebP, or GIF. You can crop it to a square.</p>
                                {(photo || (photo !== null && member.avatarUrl)) && <Button type="button" variant="ghost" size="sm" onClick={() => setPhoto(null)}>Remove photo</Button>}
                            </div>
                        </div>
                        <label className="block space-y-2 text-base font-medium"><span>Display name</span><Input value={name} required maxLength={128} onChange={e => setName(e.target.value)} /></label>
                        <label className="block space-y-2 text-base font-medium"><span>Job title</span><Input value={title} maxLength={128} placeholder="What do you do?" onChange={e => setTitle(e.target.value)} /></label>
                    </fieldset>
                    <div className="flex justify-end gap-2"><Button type="button" variant="outline" disabled={saving || reading} onClick={onClose}>Cancel</Button><Button type="submit" disabled={saving || reading || !name.trim()}>{saving ? 'Saving…' : 'Save changes'}</Button></div>
                </form>}
            {/* Your Slack identities (harbor spec §8 Slack channels, 2026-12-10): they act at once, so they sit below the form's Save. Read after the profile. */}
            {/* Your own agent on the server (harbor spec §8 Your Rowboat on the server, 2026-12-24): its switches act at once too. */}
            {member && serverRowboat && <OwnAgentSettings orgId={orgId} member={member} onChange={setMember} />}
            {member && <SlackIdentities orgId={orgId} />}
        </DialogContent>
        {cropping && <ImageCropDialog file={cropping} title="Crop your photo" round onCancel={() => setCropping(undefined)} onCropped={(image) => { setPhoto(image); setCropping(undefined) }} />}
    </Dialog>
}
