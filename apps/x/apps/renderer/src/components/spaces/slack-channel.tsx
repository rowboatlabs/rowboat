import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { Badge } from '@/components/kit/badge'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { NativeSelect } from '@/components/kit/input'
import { EmptyState, SectionTitle, LoadingState } from '@/components/kit/page'
import { SearchField } from '@/components/kit/search-field'
import { refreshMembers } from '@/hooks/use-space-members'
import { loadSlack, loadSlackMirror, setSlackMirror, useSlack, useSlackMirror, useSlackOnFocus, useSlackSignIn } from '@/hooks/use-slack'
import { refusalText } from '@/lib/spaces-connections'
import { canMirror } from '@/lib/spaces-slack'
import { toast } from '@/components/kit/toast'
import { SlackLogo } from './connection-logo'
import { SlackSignInWaiting } from './slack-sign-in'
import { t, useI18n } from '@/i18n'

// Space settings → Slack channel (harbor spec §8 Slack channels, 2026-12-10,
// "external slack channel" in rowboat): a shared space mirrors one Slack
// channel, both ways, threads matched, so the team works here and the
// customer stays in Slack. Mirroring is an org admin's act, since it sends the
// space's words outside the org. The app must be in the channel's workspace
// (the org's Slack dialog, or "Add to Slack" here) and its bot in the
// channel: Harbor joins a public one, and a private or shared one needs
// "/invite @Rowboat" in Slack first.
//
// Harbor sends no live event for a mirror. The panel reads it, and the org's
// installs, when it opens, after each change, and when the window regains
// focus after adding the app in the browser.

export function SlackChannelPanel({ org, space, names, writable }: {
    org: { id: string; name: string }
    space: spaces.Space
    /** Member id to display name, for who set the mirror up. */
    names: ReadonlyMap<string, string>
    /** False on an archived space, where nothing new is mirrored. */
    writable: boolean
}) {
    const headingId = useId()
    const state = useSlackMirror(org.id, space.id)
    const status = useSlack(org.id)
    useI18n()
    const [loadError, setLoadError] = useState<string | null>(null)
    const [checking, setChecking] = useState(false)
    const [picking, setPicking] = useState(false)
    const [stopping, setStopping] = useState(false)
    const reload = useCallback(() => Promise.all([loadSlackMirror(org.id, space.id), loadSlack(org.id)]).then(
        () => setLoadError(null),
        (err: unknown) => setLoadError(refusalText(err, t('slackChannel.loadFailed'))),
    ), [org.id, space.id])
    useEffect(() => { void reload() }, [reload])
    useSlackOnFocus(reload)
    const signIn = useSlackSignIn(org.id, 'install', status?.installs)
    const check = async () => {
        setChecking(true)
        await reload()
        setChecking(false)
    }

    const mirror = state?.mirror ?? null
    const installs = status?.installs.filter((i) => i.status === 'active') ?? []
    const loaded = state !== undefined && status !== undefined
    const available = state?.available === true && status?.available === true
    const failed = mirror?.status === 'failed'

    return (
        <section className="py-7" aria-labelledby={headingId}>
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-xl">
                    <SectionTitle id={headingId}>{t('slackChannel.title')}</SectionTitle>
                    <p className="mt-1 text-base text-muted-foreground">{t('slackChannel.intro')}</p>
                </div>
                {available && !mirror && installs.length > 0 && <Button disabled={!writable} onClick={() => setPicking(true)}>{t('slackChannel.mirrorBtn')}</Button>}
            </div>

            {!loaded && !loadError && <LoadingState />}
            {loadError && (
                <Card role="alert" size="sm" className="mt-6 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 text-base"><p className="font-medium">{t('slackChannel.loadFailed')}</p><p className="mt-0.5 text-muted-foreground">{loadError}</p></div>
                    <Button variant="outline" size="sm" onClick={() => void reload()}>{t('common.tryAgain')}</Button>
                </Card>
            )}
            {loaded && !available && <Card asChild size="sm" className="mt-6 text-base text-muted-foreground"><p role="status">{t('slackApp.noApp')}</p></Card>}

            {available && mirror && (
                <div role="group" aria-label={`#${mirror.channel.name}`} className="mt-3 py-5">
                    <div className="flex flex-wrap items-start gap-3">
                        <SlackLogo />
                        <div className="min-w-0 flex-1 basis-56">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-base font-medium">#{mirror.channel.name}</span>
                                <Badge variant={failed ? 'danger' : 'neutral'} size="md">{failed ? t('slackChannel.notMirroring') : t('slackChannel.mirroring')}</Badge>
                            </div>
                            <p className="mt-1 text-sm text-muted-foreground">{t('slackChannel.setupBy', { workspace: mirror.workspace.name, name: names.get(mirror.createdBy) ?? t('connections.formerMember') })}</p>
                            {mirror.channel.shared && <p className="mt-1 text-sm text-muted-foreground">{t('slackChannel.sharedNotice', { org: org.name })}</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="outline" size="sm" disabled={!writable || installs.length === 0} onClick={() => setPicking(true)}>{t('slackChannel.changeChannel')}</Button>
                            <Button variant="destructive-ghost" size="sm" onClick={() => setStopping(true)}>{t('slackChannel.stopMirroring')}</Button>
                        </div>
                    </div>
                    {failed && (
                        <Card role="alert" tone="danger" size="sm" className="mt-3 text-base sm:ml-12">
                            {mirror.problem ?? t('slackChannel.stoppedWorking')}
                        </Card>
                    )}
                </div>
            )}

            {available && !mirror && installs.length > 0 && <EmptyState align="center" title={t('slackChannel.emptyTitle')} />}
            {available && !mirror && installs.length === 0 && (
                <Card size="md" className="mt-6 space-y-3">
                    <p className="text-base">{t('slackChannel.addWorkspacePrompt')}</p>
                    {signIn.waiting && <SlackSignInWaiting url={signIn.waiting} checking={checking} onCheck={() => void check()} />}
                    {signIn.error && <p role="alert" className="text-base text-destructive">{signIn.error}</p>}
                    <Button disabled={!writable || signIn.busy} onClick={() => void signIn.start()}>{t('slackApp.addToSlack')}</Button>
                </Card>
            )}

            {picking && (
                <MirrorChannelDialog
                    org={org}
                    space={space}
                    installs={installs}
                    current={mirror}
                    onClose={() => setPicking(false)}
                    onMirrored={() => {
                        setPicking(false)
                        // Its member has joined the space.
                        refreshMembers(org.id, space.id, { force: true })
                    }}
                />
            )}
            {stopping && mirror && (
                <StopMirrorDialog
                    org={org}
                    space={space}
                    mirror={mirror}
                    onClose={() => setStopping(false)}
                    onStopped={() => {
                        setStopping(false)
                        // Its member has left the space.
                        refreshMembers(org.id, space.id, { force: true })
                    }}
                />
            )}
        </section>
    )
}

function MirrorChannelDialog({ org, space, installs, current, onClose, onMirrored }: {
    org: { id: string }
    space: spaces.Space
    /** The org's working installs: a broken one lists nothing. */
    installs: spaces.SlackInstall[]
    current: spaces.SlackMirror | null
    onClose: () => void
    onMirrored: () => void
}) {
    const [workspaceId, setWorkspaceId] = useState(current?.workspace.id ?? installs[0]?.workspace.id ?? '')
    const [query, setQuery] = useState('')
    const [channels, setChannels] = useState<spaces.SlackChannel[] | null>(null)
    const [listError, setListError] = useState<string | null>(null)
    // Asking again after someone invites the app in Slack.
    const [nonce, setNonce] = useState(0)
    const [picked, setPicked] = useState<spaces.SlackChannel | null>(null)
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const search = query.trim()
    const workspace = installs.find((i) => i.workspace.id === workspaceId)?.workspace

    // The server does the searching (a workspace may have thousands of channels); a pause in typing is one request.
    useEffect(() => {
        if (!workspaceId) return
        let gone = false
        const timer = window.setTimeout(() => {
            window.ipc.invoke('spaces:listSlackChannels', { orgId: org.id, workspaceId, ...(search ? { search } : {}) }).then(
                (res) => { if (!gone) { setChannels(res.channels); setListError(null) } },
                (err: unknown) => { if (!gone) setListError(refusalText(err, t('slackChannel.loadListFailed'))) },
            )
        }, search ? 200 : 0)
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [org.id, workspaceId, search, nonce])

    const mirror = async (event: FormEvent) => {
        event.preventDefault()
        if (!picked || busy) return
        setBusy(true)
        setError(null)
        try {
            const { mirror: made } = await window.ipc.invoke('spaces:setSlackMirror', { orgId: org.id, spaceId: space.id, workspaceId, channelId: picked.id })
            setSlackMirror(org.id, space.id, { mirror: made, available: true })
            toast.success(t('slackChannel.mirroringToast', { channel: made.channel.name }))
            onMirrored()
        } catch (err) {
            setError(refusalText(err, t('slackChannel.mirrorFailed', { channel: picked.name })))
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="max-w-md gap-0 p-0">
                <DialogHeader className="px-5 pt-5 pb-3">
                    <DialogTitle>{picked ? t('slackChannel.dialogTitlePicked', { channel: picked.name }) : t('slackChannel.dialogTitle')}</DialogTitle>
                    <DialogDescription>
                        {picked ? t('slackChannel.dialogDescPicked', { space: space.name, channel: picked.name }) : t('slackChannel.dialogDesc', { space: space.name })}
                    </DialogDescription>
                </DialogHeader>
                {!picked ? (
                    <>
                        <div className="space-y-3 px-5 pb-3">
                            {installs.length > 1 && (
                                <label className="block text-base">
                                    {t('slackChannel.workspace')}
                                    <NativeSelect aria-label={t('slackChannel.workspace')} className="mt-1 w-full" value={workspaceId} onChange={(e) => { setWorkspaceId(e.target.value); setChannels(null) }}>
                                        {installs.map((i) => <option key={i.workspace.id} value={i.workspace.id}>{i.workspace.name}</option>)}
                                    </NativeSelect>
                                </label>
                            )}
                            <SearchField aria-label={t('slackChannel.searchAria')} placeholder={workspace ? t('slackChannel.searchInWorkspace', { workspace: workspace.name }) : t('slackChannel.searchPlaceholder')} value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                        </div>
                        <div className="max-h-80 overflow-y-auto border-t border-border p-1.5">
                            {listError && <p role="alert" className="px-3 py-6 text-center text-sm text-destructive">{listError}</p>}
                            {!channels && !listError && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">{t('slackChannel.loadingList')}</p>}
                            {channels && channels.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{search ? t('slackChannel.noMatch') : t('slackChannel.noneAvailable')}</p>}
                            {channels && channels.length > 0 && (
                                <ul aria-label={t('slackChannel.channelsAria')}>
                                    {channels.map((channel) => {
                                        const ready = canMirror(channel)
                                        return (
                                            <li key={channel.id}>
                                                <RowButton type="button" disabled={!ready} className="flex flex-col items-start gap-0.5 px-3 py-2" onClick={() => { setPicked(channel); setError(null) }}>
                                                    <span className="text-base font-medium">#{channel.name}</span>
                                                    <span className="text-sm text-muted-foreground">
                                                        {[channel.private ? t('chart.visPrivateTitle') : t('slackChannel.public'), channel.shared ? t('slackChannel.sharedExternal') : undefined].filter(Boolean).join(' · ')}
                                                        {!ready ? t('slackChannel.inviteFirst') : !channel.member ? t('slackChannel.rowboatJoins') : ''}
                                                    </span>
                                                </RowButton>
                                            </li>
                                        )
                                    })}
                                </ul>
                            )}
                        </div>
                        {channels?.some((c) => !canMirror(c)) && (
                            <p className="flex flex-wrap items-center gap-x-2 border-t border-border px-5 py-3 text-sm text-muted-foreground">
                                {t('slackChannel.invitedPrompt')}
                                <Button variant="ghost" size="xs" onClick={() => setNonce((n) => n + 1)}>{t('localAgent.checkAgain')}</Button>
                            </p>
                        )}
                    </>
                ) : (
                    <form onSubmit={(e) => void mirror(e)} className="space-y-4 border-t border-border px-5 py-4">
                        <div className="flex items-center gap-3">
                            <SlackLogo className="size-8" />
                            <span className="min-w-0"><span className="block truncate text-base font-medium">#{picked.name}</span><span className="block text-sm text-muted-foreground">{workspace?.name}</span></span>
                        </div>
                        {picked.shared && <p className="text-base">{t('slackChannel.pickedSharedWarning', { channel: picked.name, space: space.name })}</p>}
                        {current && current.channel.id !== picked.id && <p className="text-sm text-muted-foreground">{t('slackChannel.replacesChannel', { channel: current.channel.name })}</p>}
                        <p className="text-sm text-muted-foreground">{t('slackChannel.postingNote')}</p>
                        {error && <p role="alert" className="text-base text-destructive">{error}</p>}
                        <div className="flex justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={() => { setPicked(null); setError(null) }}>{t('common.back')}</Button>
                            <Button type="submit" disabled={busy}>{busy ? t('slackChannel.mirroringEllipsis') : t('slackChannel.mirrorAction')}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

function StopMirrorDialog({ org, space, mirror, onClose, onStopped }: {
    org: { id: string }
    space: spaces.Space
    mirror: spaces.SlackMirror
    onClose: () => void
    onStopped: () => void
}) {
    // The kit's ConfirmDialog (2026-12-10): busy while Harbor works, and a refusal is said on it, which stays open.
    const stop = async () => {
        try {
            await window.ipc.invoke('spaces:removeSlackMirror', { orgId: org.id, spaceId: space.id })
        } catch (err) {
            throw new Error(refusalText(err, t('slackChannel.stopFailed')))
        }
        setSlackMirror(org.id, space.id, { mirror: null, available: true })
        toast.success(t('slackChannel.stoppedToast', { channel: mirror.channel.name }))
        onStopped()
    }
    return (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose() }} onConfirm={stop}
            title={t('slackChannel.stopTitle', { channel: mirror.channel.name })}
            description={t('slackChannel.stopDesc', { space: space.name, channel: mirror.channel.name })}
            confirmLabel={t('slackChannel.stopMirroring')} destructive />
    )
}
