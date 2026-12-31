import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { refreshSpacesOrgs } from '@/hooks/use-spaces'
import { toast } from '@/components/kit/toast'
import { useI18n } from '@/i18n'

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
    const { t } = useI18n()
    const archive = async () => {
        await window.ipc.invoke('spaces:archiveSpace', { orgId, spaceId: space.id })
        await refreshSpacesOrgs()
        toast.success(t('spaceAdmin.archivedToast', { name: space.name }))
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={archive}
            title={t('spaceAdmin.archiveTitle', { name: space.name })}
            description={t('spaceAdmin.archiveDesc')}
            confirmLabel={t('common.archive')} />
    )
}

export function DeleteSpaceDialog({ orgId, space, open, onOpenChange }: {
    orgId: string
    space: spaces.Space
    open: boolean
    onOpenChange: (open: boolean) => void
}) {
    const { t } = useI18n()
    const remove = async () => {
        await window.ipc.invoke('spaces:deleteSpace', { orgId, spaceId: space.id })
        // The space_removed frame drops it everywhere; the refetch covers a missed frame.
        await refreshSpacesOrgs()
        toast.success(t('spaceAdmin.deletedToast', { name: space.name }))
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
            title={t('spaceAdmin.deleteTitle', { name: space.name })}
            description={t('spaceAdmin.deleteDesc')}
            typeToConfirm={space.name} confirmLabel={t('spaceAdmin.deleteSpace')} destructive />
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
    const { t } = useI18n()
    const next = space.visibility === 'open' ? 'private' : 'open'
    const apply = async () => {
        await window.ipc.invoke('spaces:setSpaceVisibility', { orgId, spaceId: space.id, visibility: next })
        await refreshSpacesOrgs()
        toast.success(next === 'open' ? t('spaceAdmin.nowOpenToast', { name: space.name }) : t('spaceAdmin.nowPrivateToast', { name: space.name }))
    }
    return (
        <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={apply}
            title={next === 'open' ? t('spaceAdmin.makeOpenTitle', { name: space.name }) : t('spaceAdmin.makePrivateTitle', { name: space.name })}
            description={next === 'open'
                ? t('spaceAdmin.makeOpenDesc', { org: orgName })
                : t('spaceAdmin.makePrivateDesc')}
            confirmLabel={next === 'open' ? t('spaceAdmin.makeOpen') : t('spaceAdmin.makePrivate')} />
    )
}
