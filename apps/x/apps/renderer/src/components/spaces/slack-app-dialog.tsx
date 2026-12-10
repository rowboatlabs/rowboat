import { useCallback, useEffect, useState } from 'react'
import type { spaces } from '@x/shared'
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
    AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/kit/alert-dialog'
import { Badge } from '@/components/kit/badge'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { EmptyState } from '@/components/kit/page'
import { loadSlack, useSlack, useSlackOnFocus, useSlackSignIn } from '@/hooks/use-slack'
import { refusalText } from '@/lib/spaces-connections'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { toast } from '@/lib/toast'
import { SlackLogo } from './connection-logo'
import { SlackSignInWaiting } from './slack-sign-in'

// The org's Slack workspaces (harbor spec §8 Slack channels, 2026-12-10), for
// its admins, from the server menu beside the org's other settings: add
// Rowboat's Slack app to a workspace once, so a space can mirror one of its
// channels, and remove it again. Adding signs in with Slack in the browser;
// Harbor refuses a removal while a space still mirrors one of its channels,
// and the dialog shows that refusal as Harbor words it.

export function SlackAppDialog({ org, names, onClose }: {
    org: { id: string; name: string }
    /** Member id to display name, for who added each one. */
    names: ReadonlyMap<string, string>
    onClose: () => void
}) {
    const status = useSlack(org.id)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [checking, setChecking] = useState(false)
    const [removing, setRemoving] = useState<spaces.SlackInstall | null>(null)
    const reload = useCallback(() => loadSlack(org.id).then(
        () => setLoadError(null),
        (err: unknown) => setLoadError(refusalText(err, 'Could not load Slack')),
    ), [org.id])
    useEffect(() => { void reload() }, [reload])
    useSlackOnFocus(reload)
    const signIn = useSlackSignIn(org.id, 'install', status?.installs)
    const check = async () => {
        setChecking(true)
        await reload()
        setChecking(false)
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            <DialogContent className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Slack</DialogTitle>
                    <DialogDescription>Add Rowboat to {org.name}’s Slack workspaces, so spaces can mirror their channels.</DialogDescription>
                </DialogHeader>
                {!status && !loadError && <p role="status" className="text-base text-muted-foreground">Loading…</p>}
                {loadError && <p role="alert" className="text-base text-destructive">{loadError}</p>}
                {status && !status.available && <Card asChild size="sm" className="text-base text-muted-foreground"><p role="status">This server has no Slack app.</p></Card>}
                {status?.available && (
                    <>
                        {status.installs.length === 0 && <EmptyState title="Rowboat isn’t in any Slack workspace yet." />}
                        {status.installs.length > 0 && (
                            <ul className="divide-y divide-border">
                                {status.installs.map((install) => (
                                    <li key={install.workspace.id} aria-label={install.workspace.name} className="flex flex-wrap items-center gap-3 py-3">
                                        <SlackLogo className="size-8" />
                                        <div className="min-w-0 flex-1 basis-40">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="truncate text-base font-medium">{install.workspace.name}</span>
                                                {install.status === 'broken' && <Badge variant="danger" size="md">Needs adding again</Badge>}
                                            </div>
                                            <p className="truncate text-sm text-muted-foreground">
                                                {install.workspace.domain} · Added by {names.get(install.installedBy) ?? 'a former member'}{' '}
                                                <span title={formatFullTimestamp(install.installedAt)}>{formatFeedTime(install.installedAt)}</span>
                                            </p>
                                        </div>
                                        <div className="flex gap-2">
                                            {install.status === 'broken' && <Button variant="outline" size="sm" disabled={signIn.busy} onClick={() => void signIn.start()}>Add again</Button>}
                                            <Button variant="destructive-ghost" size="sm" onClick={() => setRemoving(install)}>Remove</Button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {signIn.waiting && <SlackSignInWaiting url={signIn.waiting} checking={checking} onCheck={() => void check()} />}
                        {signIn.error && <p role="alert" className="text-base text-destructive">{signIn.error}</p>}
                        <div className="flex justify-end">
                            <Button disabled={signIn.busy} onClick={() => void signIn.start()}>Add to Slack</Button>
                        </div>
                    </>
                )}
            </DialogContent>
            {removing && <RemoveInstallDialog orgId={org.id} install={removing} onClose={() => setRemoving(null)} onRemoved={() => { setRemoving(null); void reload() }} />}
        </Dialog>
    )
}

function RemoveInstallDialog({ orgId, install, onClose, onRemoved }: {
    orgId: string
    install: spaces.SlackInstall
    onClose: () => void
    onRemoved: () => void
}) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const remove = async () => {
        setBusy(true)
        setError(null)
        try {
            await window.ipc.invoke('spaces:removeSlackInstall', { orgId, workspaceId: install.workspace.id })
            toast(`Removed Rowboat from ${install.workspace.name}`, 'success')
            onRemoved()
        } catch (err) {
            // Refused while a space mirrors one of its channels: Harbor's words say which.
            setError(refusalText(err, 'Could not remove it'))
            setBusy(false)
        }
    }
    return (
        <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Remove Rowboat from {install.workspace.name}?</AlertDialogTitle>
                    <AlertDialogDescription>
                        Spaces can no longer mirror its channels. A space that mirrors one has to stop first.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                {error && <p role="alert" className="text-base text-destructive">{error}</p>}
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void remove() }}>
                        {busy ? 'Removing…' : 'Remove'}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
