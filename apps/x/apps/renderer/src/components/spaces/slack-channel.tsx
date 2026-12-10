import { useCallback, useEffect, useId, useState, type FormEvent } from 'react'
import type { spaces } from '@x/shared'
import {
    AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
    AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/kit/alert-dialog'
import { Badge } from '@/components/kit/badge'
import { Button, RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { NativeSelect } from '@/components/kit/input'
import { EmptyState, SectionTitle } from '@/components/kit/page'
import { SearchField } from '@/components/kit/search-field'
import { refreshMembers } from '@/hooks/use-space-members'
import { loadSlack, loadSlackMirror, setSlackMirror, useSlack, useSlackMirror, useSlackOnFocus, useSlackSignIn } from '@/hooks/use-slack'
import { refusalText } from '@/lib/spaces-connections'
import { canMirror } from '@/lib/spaces-slack'
import { toast } from '@/lib/toast'
import { SlackLogo } from './connection-logo'
import { SlackSignInWaiting } from './slack-sign-in'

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
    const [loadError, setLoadError] = useState<string | null>(null)
    const [checking, setChecking] = useState(false)
    const [picking, setPicking] = useState(false)
    const [stopping, setStopping] = useState(false)
    const reload = useCallback(() => Promise.all([loadSlackMirror(org.id, space.id), loadSlack(org.id)]).then(
        () => setLoadError(null),
        (err: unknown) => setLoadError(refusalText(err, 'Could not load the Slack channel')),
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
                    <SectionTitle id={headingId}>Slack channel</SectionTitle>
                    <p className="mt-1 text-base text-muted-foreground">Mirror a Slack channel here. What is said in either place shows up in the other, threads included.</p>
                </div>
                {available && !mirror && installs.length > 0 && <Button disabled={!writable} onClick={() => setPicking(true)}>Mirror a channel</Button>}
            </div>

            {!loaded && !loadError && <p role="status" className="py-10 text-center text-base text-muted-foreground">Loading…</p>}
            {loadError && (
                <Card role="alert" size="sm" className="mt-6 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 text-base"><p className="font-medium">Could not load the Slack channel</p><p className="mt-0.5 text-muted-foreground">{loadError}</p></div>
                    <Button variant="outline" size="sm" onClick={() => void reload()}>Try again</Button>
                </Card>
            )}
            {loaded && !available && <Card asChild size="sm" className="mt-6 text-base text-muted-foreground"><p role="status">This server has no Slack app.</p></Card>}

            {available && mirror && (
                <div role="group" aria-label={`#${mirror.channel.name}`} className="mt-3 py-5">
                    <div className="flex flex-wrap items-start gap-3">
                        <SlackLogo />
                        <div className="min-w-0 flex-1 basis-56">
                            <div className="flex flex-wrap items-center gap-2">
                                <span className="truncate text-base font-medium">#{mirror.channel.name}</span>
                                <Badge variant={failed ? 'danger' : 'neutral'} size="md">{failed ? 'Not mirroring' : 'Mirroring'}</Badge>
                            </div>
                            <p className="mt-1 text-sm text-muted-foreground">{mirror.workspace.name} · Set up by {names.get(mirror.createdBy) ?? 'a former member'}</p>
                            {mirror.channel.shared && <p className="mt-1 text-sm text-muted-foreground">Shared with another company: people outside {org.name} read what is posted here.</p>}
                        </div>
                        <div className="flex flex-wrap gap-2">
                            <Button variant="outline" size="sm" disabled={!writable || installs.length === 0} onClick={() => setPicking(true)}>Change channel</Button>
                            <Button variant="destructive-ghost" size="sm" onClick={() => setStopping(true)}>Stop mirroring</Button>
                        </div>
                    </div>
                    {failed && (
                        <Card role="alert" tone="danger" size="sm" className="mt-3 text-base sm:ml-12">
                            {mirror.problem ?? 'The mirror stopped working.'}
                        </Card>
                    )}
                </div>
            )}

            {available && !mirror && installs.length > 0 && <EmptyState align="center" title="This space doesn’t mirror a Slack channel." />}
            {available && !mirror && installs.length === 0 && (
                <Card size="md" className="mt-6 space-y-3">
                    <p className="text-base">Add Rowboat to your Slack workspace to mirror one of its channels.</p>
                    {signIn.waiting && <SlackSignInWaiting url={signIn.waiting} checking={checking} onCheck={() => void check()} />}
                    {signIn.error && <p role="alert" className="text-base text-destructive">{signIn.error}</p>}
                    <Button disabled={!writable || signIn.busy} onClick={() => void signIn.start()}>Add to Slack</Button>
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
                (err: unknown) => { if (!gone) setListError(refusalText(err, 'Could not load channels')) },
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
            toast(`Mirroring #${made.channel.name}`, 'success')
            onMirrored()
        } catch (err) {
            setError(refusalText(err, `Could not mirror #${picked.name}`))
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="max-w-md gap-0 p-0">
                <DialogHeader className="px-5 pt-5 pb-3">
                    <DialogTitle>{picked ? `Mirror #${picked.name}` : 'Mirror a Slack channel'}</DialogTitle>
                    <DialogDescription>
                        {picked ? `Everything posted in ${space.name} goes to #${picked.name}, and what is said there shows up here.` : `Choose the channel ${space.name} mirrors.`}
                    </DialogDescription>
                </DialogHeader>
                {!picked ? (
                    <>
                        <div className="space-y-3 px-5 pb-3">
                            {installs.length > 1 && (
                                <label className="block text-base">
                                    Workspace
                                    <NativeSelect aria-label="Workspace" className="mt-1 w-full" value={workspaceId} onChange={(e) => { setWorkspaceId(e.target.value); setChannels(null) }}>
                                        {installs.map((i) => <option key={i.workspace.id} value={i.workspace.id}>{i.workspace.name}</option>)}
                                    </NativeSelect>
                                </label>
                            )}
                            <SearchField aria-label="Search channels" placeholder={workspace ? `Search ${workspace.name} channels…` : 'Search channels…'} value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                        </div>
                        <div className="max-h-80 overflow-y-auto border-t border-border p-1.5">
                            {listError && <p role="alert" className="px-3 py-6 text-center text-sm text-destructive">{listError}</p>}
                            {!channels && !listError && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">Loading channels…</p>}
                            {channels && channels.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{search ? 'No channels match.' : 'No channels to mirror.'}</p>}
                            {channels && channels.length > 0 && (
                                <ul aria-label="Channels">
                                    {channels.map((channel) => {
                                        const ready = canMirror(channel)
                                        return (
                                            <li key={channel.id}>
                                                <RowButton type="button" disabled={!ready} className="flex flex-col items-start gap-0.5 px-3 py-2" onClick={() => { setPicked(channel); setError(null) }}>
                                                    <span className="text-base font-medium">#{channel.name}</span>
                                                    <span className="text-sm text-muted-foreground">
                                                        {[channel.private ? 'Private' : 'Public', channel.shared ? 'Shared with another company' : undefined].filter(Boolean).join(' · ')}
                                                        {!ready ? ' · Type /invite @Rowboat in the channel first' : !channel.member ? ' · Rowboat joins it' : ''}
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
                                Invited Rowboat to a channel?
                                <Button variant="ghost" size="xs" onClick={() => setNonce((n) => n + 1)}>Check again</Button>
                            </p>
                        )}
                    </>
                ) : (
                    <form onSubmit={(e) => void mirror(e)} className="space-y-4 border-t border-border px-5 py-4">
                        <div className="flex items-center gap-3">
                            <SlackLogo className="size-8" />
                            <span className="min-w-0"><span className="block truncate text-base font-medium">#{picked.name}</span><span className="block text-sm text-muted-foreground">{workspace?.name}</span></span>
                        </div>
                        {picked.shared && <p className="text-base">#{picked.name} is shared with another company. They will see what is posted in {space.name}.</p>}
                        {current && current.channel.id !== picked.id && <p className="text-sm text-muted-foreground">This replaces #{current.channel.name}.</p>}
                        <p className="text-sm text-muted-foreground">People who connected Slack post there as themselves; everyone else, and agents, post through Rowboat.</p>
                        {error && <p role="alert" className="text-base text-destructive">{error}</p>}
                        <div className="flex justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={() => { setPicked(null); setError(null) }}>Back</Button>
                            <Button type="submit" disabled={busy}>{busy ? 'Mirroring…' : 'Mirror'}</Button>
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
    const [busy, setBusy] = useState(false)
    const stop = async () => {
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:removeSlackMirror', { orgId: org.id, spaceId: space.id })
            setSlackMirror(org.id, space.id, { mirror: null, available: true })
            toast(`Stopped mirroring #${mirror.channel.name}`, 'success')
            onStopped()
        } catch (err) {
            toast(refusalText(err, 'Could not stop mirroring'), 'error')
            setBusy(false)
        }
    }
    return (
        <AlertDialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <AlertDialogContent>
                <AlertDialogHeader>
                    <AlertDialogTitle>Stop mirroring #{mirror.channel.name}?</AlertDialogTitle>
                    <AlertDialogDescription>
                        Messages stop going between {space.name} and #{mirror.channel.name}. What was already posted stays on both sides.
                    </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                    <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
                    <AlertDialogAction variant="destructive" disabled={busy} onClick={(event) => { event.preventDefault(); void stop() }}>
                        {busy ? 'Stopping…' : 'Stop mirroring'}
                    </AlertDialogAction>
                </AlertDialogFooter>
            </AlertDialogContent>
        </AlertDialog>
    )
}
