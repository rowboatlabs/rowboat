import { Skeleton } from '@/components/kit/skeleton'
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Input } from '@/components/kit/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { refreshSpacesAccountState, refreshSpacesOrgs, useSpacesAccountState } from '@/hooks/use-spaces'
import { consumeServerDialog, subscribeServerDialog, type ServerDialogRequest } from '@/lib/server-dialog'
import { toast } from '@/components/kit/toast'
import * as analytics from '@/lib/analytics'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { useI18n } from '@/i18n'
import { listNames } from '@/lib/spaces-invites'
import { Spinner } from '@/components/kit/page'

// The server dialogs, one host for the whole app (lib/server-dialog.ts is
// how anything opens one). Two intents, two dialogs: CREATE a server, or
// JOIN one you were invited to — each focused on its own single act, each
// carrying a small link to the other in its footer. Two rarer ways in — a
// server by address, a dev server — are their own small screens reached
// from Join's ··· menu, with a way back.
//
// Sign-in (one session, two uses) is folded into the intent rather than a
// door of its own: Create needs a Rowboat session first, so without one it
// offers the sign-in in place of the form; Join needs none up front — the
// join itself signs the person in, and the dialog just says so.

/** What a finished dialog hands back: the org, and the space to land in when one is known. */
export type ServerDialogDone = (orgId: string, spaceId?: string) => void

export function ServerDialogs({ onDone }: { onDone: ServerDialogDone }) {
    const [request, setRequest] = useState<ServerDialogRequest | null>(null)
    // A remount per request: each dialog's fields start clean, and a second
    // invite link replaces the first rather than sharing its state.
    const [seq, setSeq] = useState(0)

    useEffect(() => {
        const take = () => {
            const next = consumeServerDialog()
            if (next) {
                setRequest(next)
                setSeq((n) => n + 1)
            }
        }
        take()
        return subscribeServerDialog(take)
    }, [])

    if (!request) return null
    const close = () => setRequest(null)
    const done: ServerDialogDone = (orgId, spaceId) => {
        close()
        void refreshSpacesOrgs().then(() => onDone(orgId, spaceId))
    }
    const swap = (next: ServerDialogRequest) => {
        setRequest(next)
        setSeq((n) => n + 1)
    }
    const key = `${request.kind}-${seq}`
    switch (request.kind) {
        case 'create':
            return <CreateServerDialog key={key} onClose={close} onDone={done} onJoinInstead={() => swap({ kind: 'join' })} />
        case 'join':
            return (
                <JoinServerDialog
                    key={key}
                    inviteUrl={request.inviteUrl}
                    autoJoin={request.autoJoin === true}
                    onClose={close}
                    onDone={done}
                    onCreateInstead={() => swap({ kind: 'create' })}
                    onByAddress={() => swap({ kind: 'address' })}
                    onDev={() => swap({ kind: 'dev' })}
                />
            )
        case 'address':
            return <AddressServerDialog key={key} onClose={close} onDone={done} onBack={() => swap({ kind: 'join' })} />
        case 'dev':
            return <DevServerDialog key={key} onClose={close} onDone={done} onBack={() => swap({ kind: 'join' })} />
    }
}

// ---------------------------------------------------------------------------
// The shell every server dialog shares: title, optional one-line description,
// body, and a footer whose left side is the quiet cross-link and whose right
// side holds Cancel plus the one primary action.
// ---------------------------------------------------------------------------

function Shell({ title, description, children, footerLeft, footerRight, onClose }: {
    title: string
    description?: string
    children: ReactNode
    footerLeft?: ReactNode
    footerRight: ReactNode
    onClose: () => void
}) {
    return (
        <Dialog open onOpenChange={(open) => { if (!open) onClose() }}>
            {/* Without a description, clear the aria link so Radix doesn't point at an element that isn't there. */}
            <DialogContent {...(description ? {} : { 'aria-describedby': undefined })}>
                <DialogHeader>
                    <DialogTitle>{title}</DialogTitle>
                    {description && <DialogDescription>{description}</DialogDescription>}
                </DialogHeader>
                <div className="space-y-3">{children}</div>
                <div className="flex items-center justify-between gap-3 pt-1">
                    <div className="flex min-w-0 items-center gap-2 text-sm text-muted-foreground">{footerLeft}</div>
                    <div className="flex shrink-0 gap-2">{footerRight}</div>
                </div>
            </DialogContent>
        </Dialog>
    )
}

function FooterLink({ onClick, children }: { onClick: () => void; children: ReactNode }) {
    return (
        <TextButton variant="muted" onClick={onClick} className="truncate text-sm">
            {children}
        </TextButton>
    )
}

// The desktop signs in through the system browser and waits for it; the web
// app (no core beside the page, so LOCAL_RUNTIME is off) signs in by leaving
// the page, and comes back to it.
function BrowserWait() {
    const { t } = useI18n()
    return (
        <div className="flex items-center gap-1.5 text-sm text-muted-foreground">
            <Spinner size="xs" /> {LOCAL_RUNTIME ? t('serverDialog.waitingBrowserSignIn') : t('serverDialog.takingToSignIn')}
        </div>
    )
}

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

function CreateServerDialog({ onClose, onDone, onJoinInstead }: {
    onClose: () => void
    onDone: ServerDialogDone
    onJoinInstead: () => void
}) {
    const account = useSpacesAccountState()
    const [name, setName] = useState('')
    // The apex (/v1/config via core) gates Create. null = no spaces fleet for
    // this environment; undefined = loading.
    const { t } = useI18n()
    const [apexDomain, setApexDomain] = useState<string | null | undefined>(undefined)
    const [busy, setBusy] = useState<'create' | 'signin' | null>(null)

    useEffect(() => {
        void window.ipc.invoke('spaces:apexInfo', null)
            .then(({ apexDomain: domain }) => setApexDomain(domain))
            .catch(() => setApexDomain(null))
    }, [])

    const signIn = async () => {
        setBusy('signin')
        try {
            const { orgs } = await window.ipc.invoke('spaces:signInRowboat', null)
            refreshSpacesAccountState()
            if (orgs.length > 0) {
                // Signing in surfaced the servers they already belong to — that
                // is the outcome; creating another can wait.
                toast.success(orgs.length === 1 ? t('serverDialog.signedInServerOne', { count: orgs.length }) : t('serverDialog.signedInServers', { count: orgs.length }))
                onDone(orgs[0].id)
            } else {
                toast.success(t('serverDialog.signedInRowboat'))
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('web.signInFailed'))
        } finally {
            setBusy(null)
        }
    }

    const create = async () => {
        if (!name.trim() || !apexDomain) return
        setBusy('create')
        try {
            const { org } = await window.ipc.invoke('spaces:createOrg', { name: name.trim() })
            analytics.spacesServerCreated()
            toast.success(t('serverDialog.createdOrgAdmin', { name: org.name }))
            onDone(org.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('serverDialog.createServerFailed'))
        } finally {
            setBusy(null)
        }
    }

    const needsSignIn = account !== null && !account.hasSession
    return (
        <Shell
            title={t('server.createOrg')}
            description={t('serverDialog.createOrgDesc')}
            onClose={onClose}
            footerLeft={<FooterLink onClick={onJoinInstead}>{t('serverDialog.haveInviteJoin')}</FooterLink>}
            footerRight={
                <>
                    <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
                    {needsSignIn ? (
                        <Button onClick={() => void signIn()} disabled={busy !== null}>
                            {busy === 'signin' && <Spinner size="sm" className="mr-1" />} {t('serverDialog.signInWithRowboat')}
                        </Button>
                    ) : (
                        <Button onClick={() => void create()} disabled={busy !== null || !name.trim() || !apexDomain}>
                            {busy === 'create' && <Spinner size="sm" className="mr-1" />} {t('common.create')}
                        </Button>
                    )}
                </>
            }
        >
            {needsSignIn ? (
                <p className="text-base text-muted-foreground">
                    {t('serverDialog.signInFirstHint')}
                </p>
            ) : (
                <div>
                    <label htmlFor="server-name" className="text-sm font-medium text-muted-foreground">{t('serverDialog.orgName')}</label>
                    <Input
                        id="server-name"
                        autoFocus
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t('serverDialog.orgNamePlaceholder')}
                        onKeyDown={(e) => e.key === 'Enter' && void create()}
                    />
                    {apexDomain === null && (
                        <p className="mt-1.5 text-sm text-muted-foreground">{t('serverDialog.spacesUnavailableEnv')}</p>
                    )}
                </div>
            )}
            {busy === 'signin' && <BrowserWait />}
        </Shell>
    )
}

// ---------------------------------------------------------------------------
// Join
// ---------------------------------------------------------------------------

/** An invite is to the org (2026-10-19): the org, and every space accepting joins. */
interface InvitePreview { org: string; spaces: string[]; invitedBy?: string; guest?: boolean }

function JoinServerDialog({ inviteUrl: initialUrl, autoJoin = false, onClose, onDone, onCreateInstead, onByAddress, onDev }: {
    inviteUrl?: string
    autoJoin?: boolean
    onClose: () => void
    onDone: ServerDialogDone
    onCreateInstead: () => void
    onByAddress: () => void
    onDev: () => void
}) {
    const account = useSpacesAccountState()
    const [url, setUrl] = useState(initialUrl ?? '')
    // Arrived with a link: the card is the whole dialog; the field stays out
    // of the way until they ask for it.
    const [editing, setEditing] = useState(!initialUrl)
    const { t } = useI18n()
    const [preview, setPreview] = useState<InvitePreview | null>(null)
    const [resolving, setResolving] = useState(false)
    const [busy, setBusy] = useState(false)

    /** True when the invite is live and its card is showing. */
    const resolve = async (next: string): Promise<boolean> => {
        setUrl(next)
        setPreview(null)
        if (!/\/join\//.test(next)) return false
        setResolving(true)
        try {
            const { resolved } = await window.ipc.invoke('spaces:resolveInviteLink', { url: next.trim() })
            if (resolved.state === 'ok') {
                setPreview({ org: resolved.org.name, spaces: (resolved.spaces ?? []).map((s) => s.name), ...(resolved.invitedBy ? { invitedBy: resolved.invitedBy } : {}), ...(resolved.guest ? { guest: true } : {}) })
                return true
            }
            toast.error(t('serverDialog.inviteState', { state: resolved.state }))
            setEditing(true)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('serverDialog.resolveInviteFailed'))
            setEditing(true)
        } finally {
            setResolving(false)
        }
        return false
    }

    // Runs once for the link the dialog opened on; typing goes through resolve
    // directly. With autoJoin, Join was clicked before a sign-in, so the card
    // goes straight on to joining, once.
    const autoJoined = useRef(false)
    useEffect(() => {
        if (!initialUrl) return
        void resolve(initialUrl).then((live) => {
            if (!live || !autoJoin || autoJoined.current) return
            autoJoined.current = true
            void join(initialUrl)
        })
    }, [initialUrl])

    const join = async (target = url) => {
        if (!target.trim()) return
        setBusy(true)
        try {
            const { org, space } = await window.ipc.invoke('spaces:joinInvite', { url: target.trim() })
            analytics.spacesSpaceJoined('invite_link')
            toast.success(space ? t('serverDialog.joinedSpaceOnOrg', { space: space.name, org: org.name }) : t('serverDialog.joinedOrg', { org: org.name }))
            onDone(org.id, space?.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('serverDialog.couldNotJoin'))
        } finally {
            setBusy(false)
        }
    }

    const signedOut = account !== null && !account.hasSession
    return (
        <Shell
            title={initialUrl || preview ? t('serverDialog.youreInvited') : t('server.joinServer')}
            onClose={onClose}
            footerLeft={
                <>
                    {/* The rarer doors reach servers the web app can't (another host, a dev Harbor), so the browser offers neither. */}
                    {LOCAL_RUNTIME && (
                        <DropdownMenu>
                            <DropdownMenuTrigger asChild>
                                <IconButton size="sm" label={t('serverDialog.moreWaysToJoin')}>
                                    <MoreHorizontal />
                                </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="start">
                                <DropdownMenuItem onClick={onByAddress}>{t('serverDialog.addByAddress')}</DropdownMenuItem>
                                <DropdownMenuItem onClick={onDev}>{t('serverDialog.addDevServer')}</DropdownMenuItem>
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                    <FooterLink onClick={onCreateInstead}>{t('serverDialog.newHereCreate')}</FooterLink>
                </>
            }
            footerRight={
                <>
                    <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
                    <Button onClick={() => void join()} disabled={busy || resolving || !url.trim()}>
                        {busy && <Spinner size="sm" className="mr-1" />}
                        {preview ? t('serverDialog.joinOrg', { org: preview.org }) : t('serverDialog.join')}
                    </Button>
                </>
            }
        >
            {editing ? (
                <div>
                    <label htmlFor="invite-link" className="text-sm font-medium text-muted-foreground">{t('serverDialog.inviteLink')}</label>
                    <Input
                        id="invite-link"
                        autoFocus
                        value={url}
                        onChange={(e) => void resolve(e.target.value)}
                        placeholder={t('serverDialog.inviteLinkPlaceholder')}
                        onKeyDown={(e) => e.key === 'Enter' && void join()}
                    />
                    <p className="mt-1 text-sm text-muted-foreground">{t('serverDialog.pasteLinkHint')}</p>
                </div>
            ) : null}
            {/* The card (2026-11-09, the web app's look): the space or the person as the headline, who sent it beneath. */}
            {preview ? (
                <Card size="sm" className="text-base">
                    <div>
                        {t('serverDialog.invitedToOrgPrefix')}<span className="font-medium">{preview.org}</span>
                    </div>
                    {preview.spaces.length > 0 && (
                        <div className="text-sm text-muted-foreground">{preview.guest ? t('serverDialog.willJoinSpacesGuest', { spaces: listNames(preview.spaces) }) : t('serverDialog.willJoinSpaces', { spaces: listNames(preview.spaces) })}</div>
                    )}
                    {preview.invitedBy && <div className="text-sm text-muted-foreground">{t('serverDialog.invitedBy', { name: preview.invitedBy })}</div>}
                </Card>
            ) : resolving ? (
                <Card variant="soft" className="flex items-center gap-3.5" aria-busy="true" aria-label={t('serverDialog.checkingInvite')}>
                    <Skeleton className="size-11 shrink-0 rounded-lg" />
                    <div className="flex min-w-0 flex-1 flex-col gap-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-56" /></div>
                </Card>
            ) : null}
            {!editing && (
                <FooterLink onClick={() => setEditing(true)}>{t('serverDialog.useDifferentLink')}</FooterLink>
            )}
            {signedOut && url.trim() && (
                <p className="text-sm text-muted-foreground">
                    {LOCAL_RUNTIME ? t('serverDialog.joiningSignsInBrowser') : t('serverDialog.joiningSignsInFirst')}
                </p>
            )}
            {busy && signedOut && <BrowserWait />}
        </Shell>
    )
}

// ---------------------------------------------------------------------------
// The rarer doors, reached from Join's ··· menu
// ---------------------------------------------------------------------------

function AddressServerDialog({ onClose, onDone, onBack }: { onClose: () => void; onDone: ServerDialogDone; onBack: () => void }) {
    const { t } = useI18n()
    const [address, setAddress] = useState('')
    const [busy, setBusy] = useState(false)
    const add = async () => {
        if (!address.trim()) return
        setBusy(true)
        try {
            const { org } = await window.ipc.invoke('spaces:addOrgByAddress', { address: address.trim() })
            analytics.spacesSpaceJoined('server_address')
            toast.success(t('serverDialog.signedIntoOrg', { name: org.name }))
            onDone(org.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('serverDialog.addServerFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Shell
            title={t('serverDialog.addByAddress')}
            description="A self-hosted server, or one you’re already a member of."
            onClose={onClose}
            footerLeft={<FooterLink onClick={onBack}>{t('common.back')}</FooterLink>}
            footerRight={
                <>
                    <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
                    <Button onClick={() => void add()} disabled={busy || !address.trim()}>
                        {busy && <Spinner size="sm" className="mr-1" />} {t('common.add')}
                    </Button>
                </>
            }
        >
            <div>
                <label htmlFor="server-address" className="text-sm font-medium text-muted-foreground">{t('serverDialog.serverAddress')}</label>
                <Input
                    id="server-address"
                    autoFocus
                    value={address}
                    onChange={(e) => setAddress(e.target.value)}
                    placeholder={t('serverDialog.serverAddressPlaceholder')}
                    onKeyDown={(e) => e.key === 'Enter' && void add()}
                />
                <p className="mt-1 text-sm text-muted-foreground">{t('serverDialog.serverAddressHint')}</p>
            </div>
            {busy && <BrowserWait />}
        </Shell>
    )
}

function DevServerDialog({ onClose, onDone, onBack }: { onClose: () => void; onDone: ServerDialogDone; onBack: () => void }) {
    const { t } = useI18n()
    const [baseUrl, setBaseUrl] = useState('http://localhost:4272')
    const [memberId, setMemberId] = useState('')
    const [busy, setBusy] = useState(false)
    const add = async () => {
        if (!baseUrl.trim() || !memberId.trim()) return
        setBusy(true)
        try {
            const { org } = await window.ipc.invoke('spaces:addOrg', { baseUrl: baseUrl.trim(), memberId: memberId.trim() })
            analytics.spacesSpaceJoined('dev_server')
            toast.success(t('serverDialog.signedIntoAs', { org: org.name, member: org.memberId }))
            onDone(org.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('serverDialog.reachServerFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <Shell
            title={t('serverDialog.addDevServer')}
            description="Dev sign-in against a stub Harbor (run pnpm dev in apps/harbor/packages/server)."
            onClose={onClose}
            footerLeft={<FooterLink onClick={onBack}>{t('common.back')}</FooterLink>}
            footerRight={
                <>
                    <Button variant="outline" onClick={onClose}>{t('common.cancel')}</Button>
                    <Button onClick={() => void add()} disabled={busy || !baseUrl.trim() || !memberId.trim()}>
                        {busy && <Spinner size="sm" className="mr-1" />} {t('serverDialog.signIn')}
                    </Button>
                </>
            }
        >
            <div>
                <label htmlFor="dev-server-url" className="text-sm font-medium text-muted-foreground">{t('serverDialog.serverUrl')}</label>
                <Input id="dev-server-url" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="http://localhost:4272" />
            </div>
            <div>
                <label htmlFor="dev-member-id" className="text-sm font-medium text-muted-foreground">{t('serverDialog.memberId')}</label>
                <Input
                    id="dev-member-id"
                    value={memberId}
                    onChange={(e) => setMemberId(e.target.value)}
                    placeholder={t('serverDialog.memberIdPlaceholder')}
                    onKeyDown={(e) => e.key === 'Enter' && void add()}
                />
            </div>
        </Shell>
    )
}
