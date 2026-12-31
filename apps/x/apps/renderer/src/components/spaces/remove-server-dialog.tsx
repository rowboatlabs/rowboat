import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { useI18n } from '@/i18n'

// The kit's ConfirmDialog (2026-12-10): busy while the server goes, and a failure
// is said on the dialog, which stays open to try again.
export function RemoveServerDialog({ org, open, onOpenChange, onRemoved }: {
    org: { id: string; name: string }
    open: boolean
    onOpenChange: (open: boolean) => void
    onRemoved: () => void
}) {
    const { t } = useI18n()
    const remove = async () => {
        await window.ipc.invoke('spaces:removeOrg', { orgId: org.id })
        onRemoved()
    }
    return <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
        title={t('removeServer.title', { name: org.name })}
        description={t('removeServer.desc')}
        confirmLabel={t('common.remove')} destructive />
}
