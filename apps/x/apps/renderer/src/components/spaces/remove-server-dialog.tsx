import { ConfirmDialog } from '@/components/kit/confirm-dialog'

// The kit's ConfirmDialog (2026-12-10): busy while the server goes, and a failure
// is said on the dialog, which stays open to try again.
export function RemoveServerDialog({ org, open, onOpenChange, onRemoved }: {
    org: { id: string; name: string }
    open: boolean
    onOpenChange: (open: boolean) => void
    onRemoved: () => void
}) {
    const remove = async () => {
        await window.ipc.invoke('spaces:removeOrg', { orgId: org.id })
        onRemoved()
    }
    return <ConfirmDialog open={open} onOpenChange={onOpenChange} onConfirm={remove}
        title={`Remove ${org.name}?`}
        description="This removes the server from this device. You can rejoin with an invite link."
        confirmLabel="Remove" destructive />
}
