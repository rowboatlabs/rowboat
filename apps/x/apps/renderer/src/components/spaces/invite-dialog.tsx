import { useMemo, useState } from 'react'
import { Hash, Lock } from 'lucide-react'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Button } from '@/components/kit/button'
import { Checkbox } from '@/components/kit/input'
import { InviteLinkPanel } from '@/components/spaces/invite-link'
import { listNames } from '@/lib/spaces-invites'
import { useSpaceDirectory } from '@/hooks/use-space-directory'
import type { OrgWithSpaces } from '@/hooks/use-spaces'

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
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Invite people to {org.name}</DialogTitle>
                    <DialogDescription>
                        {guest
                            ? 'A guest joins only the spaces you pick. They can’t browse other spaces, and see only the people in theirs.'
                            : <>{defaults.size > 0
                            ? `Everyone you invite joins ${listNames([...defaults.values()].map((name) => `#${name}`))}.`
                            : 'Everyone you invite joins the server and can browse its open spaces.'}
                        {listable.length > 0 && ' Add spaces to bring them straight there.'}</>}
                    </DialogDescription>
                </DialogHeader>
                {selfIsAdmin && (
                    <label className="flex cursor-pointer items-center gap-2 px-2 text-base">
                        <Checkbox checked={guest} onChange={() => { setMinted(null); setChosen([]); setGuest((prev) => !prev) }} />
                        <span>Invite as a guest</span>
                        <span className="text-sm text-muted-foreground">for someone outside the team</span>
                    </label>
                )}
                {listable.length > 0 && (
                    <fieldset className="flex max-h-60 flex-col gap-0.5 overflow-auto">
                        <legend className="sr-only">Spaces to add</legend>
                        {listable.map((space) => (
                            <label key={space.id} className="flex cursor-pointer items-center gap-2 rounded-md px-2 py-1.5 text-base hover:bg-accent">
                                <Checkbox checked={chosen.includes(space.id)} onChange={() => toggle(space.id)} />
                                {space.visibility === 'open'
                                    ? <Hash className="size-3.5 shrink-0 text-muted-foreground" />
                                    : <Lock aria-label="Private space" className="size-3.5 shrink-0 text-muted-foreground" />}
                                <span className="min-w-0 flex-1 truncate">{space.name}</span>
                            </label>
                        ))}
                    </fieldset>
                )}
                {minted === null ? (
                    <div className="flex justify-end">
                        <Button disabled={guest && chosen.length === 0} tooltip={guest && chosen.length === 0 ? 'Pick at least one space for the guest' : undefined} onClick={() => setMinted(Date.now())}>Create invite link</Button>
                    </div>
                ) : (
                    <InviteLinkPanel key={minted} orgId={org.id} spaceIds={chosen} guest={guest} />
                )}
            </DialogContent>
        </Dialog>
    )
}
