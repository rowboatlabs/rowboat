import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { refreshSpacesOrgs } from '@/hooks/use-spaces'
import { toast } from '@/components/kit/toast'

// An admin archives or deletes a shared space (harbor #1186 and #1189,
// 2026-10-14). Archive is reversible and asks once; delete is not, so it
// asks for the space's name — the server does not confirm on its own.
// The kit's ConfirmDialog (2026-12-10): busy while the server works, and a
// failure is said on the dialog, which stays open to try again.

export function ArchiveSpaceDialog({ orgId, space, open, onOpenChange }: {
    orgId: string
    space: spaces.Space
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const archive = async () => {
        await window.ipc.invoke('spaces:archiveSpace', { orgId, spaceId: space.id })
        await refreshSpacesOrgs()
        toast.success(`Archived ${space.name}`)
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={archive}
            title={`Archive ${space.name}?`}
            description="Members can still read it, but nobody can post, upload or change anything until an admin unarchives it."
            confirmLabel="Archive" />
    )
}

export function DeleteSpaceDialog({ orgId, space, open, onOpenChange }: {
    orgId: string
    space: spaces.Space
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const remove = async () => {
        await window.ipc.invoke('spaces:deleteSpace', { orgId, spaceId: space.id })
        // The space_removed frame drops it everywhere; the refetch covers a missed frame.
        await refreshSpacesOrgs()
        toast.success(`Deleted ${space.name}`)
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
            title={`Delete ${space.name}?`}
            description="Every message, file and membership in this space is deleted for everyone. This cannot be undone. Type the space name to confirm."
            typeToConfirm={space.name} confirmLabel="Delete space" destructive />
    )
}

/**
 * Open or close a shared space (harbor admin controls, 2026-10-19). Going
 * private cuts off everyone who isn't a member, readers included, so it
 * says so; going open lets anyone in the server find and join it.
 */
export function SpaceVisibilityDialog({ orgId, orgName, space, open, onOpenChange }: {
    orgId: string
    orgName: string
    space: spaces.Space
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const next = space.visibility === 'open' ? 'private' : 'open'
    const apply = async () => {
        await window.ipc.invoke('spaces:setSpaceVisibility', { orgId, spaceId: space.id, visibility: next })
        await refreshSpacesOrgs()
        toast.success(next === 'open' ? `${space.name} is now open` : `${space.name} is now private`)
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={apply}
            title={next === 'open' ? `Make ${space.name} open?` : `Make ${space.name} private?`}
            description={next === 'open'
                ? `Anyone in ${orgName} can find it, read it and join it.`
                : 'Only its members can see it. Anyone reading it without joining loses access.'}
            confirmLabel={next === 'open' ? 'Make open' : 'Make private'} />
    )
}
