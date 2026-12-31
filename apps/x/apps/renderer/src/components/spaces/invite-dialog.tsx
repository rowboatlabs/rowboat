import { useMemo, useState } from 'react'
import { Hash, Lock } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Checkbox } from '@/components/kit/input'
import { InviteLinkPanel } from '@/components/spaces/invite-link'
import { listNames } from '@/lib/spaces-invites'
import { useSpaceDirectory } from '@/hooks/use-space-directory'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useI18n } from '@/i18n'

/**
 * Invite people to the org (harbor, 2026-10-19): an invite is to the org,
 * and may list spaces the inviter is in. Everyone it admits also joins the
 * org's default spaces, so those are named up front and not offered as a
 * choice. The link is minted on Create, never on every tick of a box: a new
 * choice puts the button back.
 */
export function InviteDialog({ org, open, onOpenChange, selfIsAdmin = false }: {
    org: OrgWithSpaces
    /** Only an admin invites a guest (harbor spec §4 Guests, 2026-12-10), so only an admin is offered it. */
    selfIsAdmin?: boolean
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const directory = useSpaceDirectory(org.id, open)
    // Defaults the inviter is not in still count: the directory lists every open space.
    const { t } = useI18n()
    const defaults = useMemo(() => {
        const byId = new Map<string, string>()
        for (const space of org.spaces) if (space.isDefault && !space.archived) byId.set(space.id, space.name)
        for (const { space } of directory.entries) if (space.isDefault && !space.archived) byId.set(space.id, space.name)
        return byId
    }, [org.spaces, directory.entries])
    const [guest, setGuest] = useState(false)
    // A guest joins no default space, so for a guest the defaults are a choice like any other.
    const listable = org.spaces.filter((space) => space.kind !== 'direct' && !space.archived && (guest || !defaults.has(space.id)))
    const [chosen, setChosen] = useState<string[]>([])
    const [minted, setMinted] = useState<number | null>(null)

    const toggle = (spaceId: string) => {
        setMinted(null)
        setChosen((prev) => prev.includes(spaceId) ? prev.filter((id) => id !== spaceId) : [...prev, spaceId])
    }
    const close = (next: boolean) => {
        onOpenChange(next)
        if (!next) {
            setChosen([])
            setMinted(null)
            setGuest(false)
        }
    }

    return (
        <Dialog open={open} onOpenChange={close}>
            <DialogContent>
                <DialogHeader>
                    <DialogTitle>{t('sidebar.invitePeopleTo', { org: org.name })}</DialogTitle>
                    <DialogDescription>
                        {guest
                            ? t('invite.guestDesc')
                            : <>{defaults.size > 0
                            ? t('invite.defaultsJoin', { spaces: listNames([...defaults.values()].map((name) => `#${name}`)) })
                            : t('invite.openJoin')}
                        {listable.length > 0 && t('invite.addSpacesSuffix')}</>}
                    </DialogDescription>
                </DialogHeader>
                {selfIsAdmin && (
                    <label className="flex cursor-pointer items-center gap-2 px-2 text-base">
                        <Checkbox checked={guest} onChange={() => { setMinted(null); setChosen([]); setGuest((prev) => !prev) }} />
                        <span>{t('invite.asGuest')}</span>
                        <span className="text-sm text-muted-foreground">{t('invite.guestHint')}</span>
                    </label>
                )}
                {listable.length > 0 && (
                    <fieldset className="flex max-h-60 flex-col gap-0.5 overflow-auto">
                        <legend className="sr-only">{t('invite.spacesToAdd')}</legend>
                        {listable.map((space) => (
                            <label key={space.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-base hover:bg-accent">
                                <Checkbox checked={chosen.includes(space.id)} onChange={() => toggle(space.id)} />
                                {space.visibility === 'open'
                                    ? <Hash className="size-3.5 shrink-0 text-muted-foreground" />
                                    : <Lock aria-label={t('spaceHeader.privateSpace')} className="size-3.5 shrink-0 text-muted-foreground" />}
                                <span className="min-w-0 flex-1 truncate">{space.name}</span>
                            </label>
                        ))}
                    </fieldset>
                )}
                {minted === null ? (
                    <div className="flex justify-end">
                        <Button disabled={guest && chosen.length === 0} tooltip={guest && chosen.length === 0 ? t('invite.pickSpaceForGuest') : undefined} onClick={() => setMinted(Date.now())}>{t('invite.createLink')}</Button>
                    </div>
                ) : (
                    <InviteLinkPanel key={minted} orgId={org.id} spaceIds={chosen} guest={guest} />
                )}
            </DialogContent>
        </Dialog>
    )
}
