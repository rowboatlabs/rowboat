import { useCallback, useEffect, useState } from 'react'
import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { Badge } from '@/components/kit/badge'
import { Button } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { EmptyState, LoadingState } from '@/components/kit/page'
import { loadSlack, useSlack, useSlackOnFocus, useSlackSignIn } from '@/hooks/use-slack'
import { refusalText } from '@/lib/spaces-connections'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { SlackLogo } from './connection-logo'
import { SlackSignInWaiting } from './slack-sign-in'
import { t, useI18n } from '@/i18n'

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
    useI18n()
    const [loadError, setLoadError] = useState<string | null>(null)
    const [checking, setChecking] = useState(false)
    const [removing, setRemoving] = useState<spaces.SlackInstall | null>(null)
    const reload = useCallback(() => loadSlack(org.id).then(
        () => setLoadError(null),
        (err: unknown) => setLoadError(refusalText(err, t('slackApp.loadFailed'))),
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
            <DialogContent size="md" className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
                <DialogHeader>
                    <DialogTitle>Slack</DialogTitle>
                    <DialogDescription>{t('slackApp.desc', { org: org.name })}</DialogDescription>
                </DialogHeader>
                {!status && !loadError && <LoadingState size="sm" />}
                {loadError && <p role="alert" className="text-base text-destructive">{loadError}</p>}
                {status && !status.available && <Card asChild size="sm" className="text-base text-muted-foreground"><p role="status">{t('slackApp.noApp')}</p></Card>}
                {status?.available && (
                    <>
                        {status.installs.length === 0 && <EmptyState title={t('slackApp.empty')} />}
                        {status.installs.length > 0 && (
                            <ul className="divide-y divide-border">
                                {status.installs.map((install) => (
                                    <li key={install.workspace.id} aria-label={install.workspace.name} className="flex flex-wrap items-center gap-3 py-3">
                                        <SlackLogo className="size-8" />
                                        <div className="min-w-0 flex-1 basis-40">
                                            <div className="flex flex-wrap items-center gap-2">
                                                <span className="truncate text-base font-medium">{install.workspace.name}</span>
                                                {install.status === 'broken' && <Badge variant="danger" size="md">{t('slackApp.needsReadd')}</Badge>}
                                            </div>
                                            <p className="truncate text-sm text-muted-foreground">
                                                {t('slackApp.addedBy', { domain: install.workspace.domain, name: names.get(install.installedBy) ?? t('connections.formerMember') })}{' '}
                                                <span title={formatFullTimestamp(install.installedAt)}>{formatFeedTime(install.installedAt)}</span>
                                            </p>
                                        </div>
                                        <div className="flex gap-2">
                                            {install.status === 'broken' && <Button variant="outline" size="sm" disabled={signIn.busy} onClick={() => void signIn.start()}>{t('slackApp.addAgain')}</Button>}
                                            <Button variant="destructive-ghost" size="sm" onClick={() => setRemoving(install)}>{t('common.remove')}</Button>
                                        </div>
                                    </li>
                                ))}
                            </ul>
                        )}
                        {signIn.waiting && <SlackSignInWaiting url={signIn.waiting} checking={checking} onCheck={() => void check()} />}
                        {signIn.error && <p role="alert" className="text-base text-destructive">{signIn.error}</p>}
                        <div className="flex justify-end">
                            <Button disabled={signIn.busy} onClick={() => void signIn.start()}>{t('slackApp.addToSlack')}</Button>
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
    // The kit's ConfirmDialog (2026-12-10). Harbor refuses while a space mirrors one of the workspace's channels,
    // and its words, which say so, are shown on the dialog.
    const remove = async () => {
        try {
            await window.ipc.invoke('spaces:removeSlackInstall', { orgId, workspaceId: install.workspace.id })
        } catch (err) {
            throw new Error(refusalText(err, t('slackApp.removeFailed')))
        }
        toast.success(t('slackApp.removedToast', { workspace: install.workspace.name }))
        onRemoved()
    }
    return (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose() }} onConfirm={remove}
            title={t('slackApp.removeTitle', { workspace: install.workspace.name })}
            description={t('slackApp.removeDesc')}
            confirmLabel={t('common.remove')} destructive />
    )
}
