import { useCallback, useEffect, useId, useState } from 'react'
import type { spaces } from '@x/shared'
import { Button } from '@/components/kit/button'
import { SectionTitle } from '@/components/kit/page'
import { loadSlack, useSlack, useSlackOnFocus, useSlackSignIn } from '@/hooks/use-slack'
import { refusalText } from '@/lib/spaces-connections'
import { slackImage } from '@/lib/spaces-slack'
import { SlackLogo } from './connection-logo'
import { SlackSignInWaiting } from './slack-sign-in'
import { useI18n } from '@/i18n'

// Your own Slack identities, in your profile (harbor spec §8 Slack channels,
// 2026-12-10): "a first-class part of a member's profile". Connecting one
// lets what you post in a mirrored space reach Slack as you, not as
// "Name (via Rowboat)". Only you connect yourself, and a broken one is told
// to you here, not to the space. Hidden where the server has no Slack app.

export function SlackIdentities({ orgId }: { orgId: string }) {
    const { t } = useI18n()
    const id = useId()
    const status = useSlack(orgId)
    const [checking, setChecking] = useState(false)
    const [removing, setRemoving] = useState<string | null>(null)
    const [error, setError] = useState<string | null>(null)
    // A failed read leaves the section hidden: a server from before the app answers no differently.
    const reload = useCallback(() => loadSlack(orgId).then(() => undefined, () => undefined), [orgId])
    useEffect(() => { void reload() }, [reload])
    useSlackOnFocus(reload)
    const signIn = useSlackSignIn(orgId, 'connect', status?.identities)

    const check = async () => {
        setChecking(true)
        await reload()
        setChecking(false)
    }
    const disconnect = async (identity: spaces.SlackIdentity) => {
        setRemoving(identity.workspace.id)
        setError(null)
        try {
            await window.ipc.invoke('spaces:disconnectSlack', { orgId, workspaceId: identity.workspace.id })
        } catch (err) {
            setError(refusalText(err, t('slackId.disconnectFailed', { name: identity.workspace.name })))
        } finally {
            await reload()
            setRemoving(null)
        }
    }

    if (!status?.available) return null
    return (
        <section aria-labelledby={id} className="space-y-3 border-t border-border pt-5">
            <div>
                <SectionTitle id={id} size="sm">Slack</SectionTitle>
                <p className="mt-1 text-sm text-muted-foreground">{t('slackId.intro')}</p>
            </div>
            {status.identities.length > 0 && (
                <ul className="divide-y divide-border">
                    {status.identities.map((identity) => (
                        <li key={identity.workspace.id} aria-label={identity.workspace.name} className="flex flex-wrap items-center gap-3 py-2">
                            <SlackFace identity={identity} />
                            <div className="min-w-0 flex-1 basis-40">
                                <p className="truncate text-base font-medium">{identity.name}</p>
                                <p className="truncate text-sm text-muted-foreground">{identity.workspace.name}</p>
                                {identity.status === 'broken' && <p className="text-sm text-destructive">{t('slackId.broken')}</p>}
                            </div>
                            <div className="flex gap-2">
                                {identity.status === 'broken' && <Button variant="outline" size="sm" disabled={signIn.busy} onClick={() => void signIn.start()}>{t('connections.reconnect')}</Button>}
                                <Button variant="destructive-ghost" size="sm" disabled={removing !== null} onClick={() => void disconnect(identity)}>
                                    {removing === identity.workspace.id ? t('slackId.disconnecting') : t('connections.disconnect')}
                                </Button>
                            </div>
                        </li>
                    ))}
                </ul>
            )}
            {signIn.waiting && <SlackSignInWaiting url={signIn.waiting} checking={checking} onCheck={() => void check()} />}
            {(signIn.error ?? error) && <p role="alert" className="text-sm text-destructive">{signIn.error ?? error}</p>}
            <Button variant="outline" size="sm" disabled={signIn.busy} onClick={() => void signIn.start()}>{t('slackId.connectSlack')}</Button>
        </section>
    )
}

/** The picture Slack reports for the account, or Slack's mark where there is none or it does not load. */
function SlackFace({ identity }: { identity: spaces.SlackIdentity }) {
    const src = slackImage(identity.image)
    const [failed, setFailed] = useState<string>()
    if (!src || failed === src) return <SlackLogo className="size-8" />
    return <img src={src} alt="" className="size-8 shrink-0 rounded-md object-cover" onError={() => setFailed(src)} />
}
