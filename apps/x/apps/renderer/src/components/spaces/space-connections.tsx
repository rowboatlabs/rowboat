import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import type { spaces } from '@x/shared'
import { CONNECTION_NAME_MAX, CONNECTION_TRIGGERS_MAX, MAIL_DOMAINS_MAX, MailDomain } from '@x/shared/dist/spaces.js'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { Badge } from '@/components/kit/badge'
import { Button, RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/kit/dialog'
import { Checkbox, Input, NativeSelect, Radio } from '@/components/kit/input'
import { Switch } from '@/components/kit/switch'
import { refreshMembers } from '@/hooks/use-space-members'
import { loadSpaceConnections, useSpaceConnections } from '@/hooks/use-space-connections'
import {
    AGENT_ACCESS_OPTIONS, agentAccessConsequence, agentAccessLabel, agentAccessSummary, appOffers, callState, isBrowserConnection,
    configFields, configFromValues, configProblems, connectionStatusLabel, initialValues, refusalText,
    type CallState, type ConfigField, type ConfigValues,
} from '@/lib/spaces-connections'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { ConnectionLogo } from './connection-logo'
import { SearchField } from '@/components/kit/search-field'
import { EmptyState, LoadingState, SectionTitle, Spinner } from '@/components/kit/page'

// Space settings → Connections (spec §8 Space connections, 2026-11-28, "channel
// has direct connections" in the rowboat space): an org admin connects an app
// to this space, authorises it in the browser, chooses which of its events are
// posted here, and reviews what the filter skipped.
//
// Harbor sends no live event for a connection. The panel reads the list when
// it opens and after each change it makes, and every two seconds only while a
// connection waits on a person: that read is what moves `pending` to `active`.
//
// Tools (spec §8 Space connections, tools, 2026-12-01): the admin also says
// whether agents in the space may use the app through the connection, and
// reviews how they did. An app that sends no events is connected for that
// alone, and then nothing here speaks of posts.

const POLL_MS = 2_000

type Org = { id: string }

/**
 * What one app can post, as its catalogue lists it. A connection does not say
 * whether its app sends events at all, so the panel asks once per app: an
 * empty list is an app connected only for agents to use.
 */
interface AppEvents {
    types?: spaces.ConnectionTriggerType[]
    error?: string
}

/**
 * Hand the person to the app's authorisation page: the system browser on the
 * desktop (main routes window.open there), a new tab on the web.
 */
function openAuthorisation(url: string): void {
    // Mail has nothing to authorise: its "page" is a mailto: of the space's address (2026-12-10), shown on its row instead of opening a mail app.
    if (!/^https?:/i.test(url)) return
    window.open(url, '_blank', 'noopener,noreferrer')
}

export function SpaceConnectionsPanel({ org, space, names, writable }: {
    org: Org
    space: spaces.Space
    /** Member id to display name, for who connected each one. */
    names: ReadonlyMap<string, string>
    /** False on an archived space, where nothing new is connected. */
    writable: boolean
}) {
    const listed = useSpaceConnections(org.id, space.id)
    const [loadError, setLoadError] = useState<string | null>(null)
    const [connecting, setConnecting] = useState(false)
    const [editing, setEditing] = useState<string | null>(null)
    // The authorisation address each connection was last given here, kept so the
    // row can offer it as a plain link: a browser may block a page opened after a
    // request (Safari does), and a link the person clicks is never blocked.
    const [links, setLinks] = useState<Readonly<Record<string, string>>>({})
    const [disconnecting, setDisconnecting] = useState<spaces.SpaceConnection | null>(null)
    // The connection made in this visit: once its app is authorised its editor opens, since choosing what it posts is the next step.
    const made = useRef<string | null>(null)

    const reload = useCallback(async () => {
        try {
            const next = await loadSpaceConnections(org.id, space.id)
            setLoadError(null)
            const fresh = next.connections.find((c) => c.id === made.current)
            if (fresh && fresh.status !== 'pending') {
                made.current = null
                if (fresh.status === 'active' && fresh.triggers.length === 0) setEditing(fresh.id)
            }
        } catch (err) {
            setLoadError(refusalText(err, 'Could not load connections'))
        }
    }, [org.id, space.id])

    useEffect(() => { void reload() }, [reload])

    const waiting = listed?.connections.some((c) => c.status === 'pending') ?? false
    useEffect(() => {
        if (!waiting) return
        let gone = false
        let timer = window.setTimeout(function tick() {
            void reload().then(() => { if (!gone) timer = window.setTimeout(tick, POLL_MS) })
        }, POLL_MS)
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [waiting, reload])

    const authorise = (connectionId: string, url: string) => {
        setLinks((prev) => ({ ...prev, [connectionId]: url }))
        openAuthorisation(url)
    }

    // Each connected app's kinds of event, asked for once per app while the panel is open: the rows and the editor read the same answer.
    const [events, setEvents] = useState<Readonly<Record<string, AppEvents>>>({})
    const asked = useRef(new Set<string>())
    const appSlugs = [...new Set(listed?.connections.map((c) => c.app.slug) ?? [])].sort().join('|')
    useEffect(() => {
        for (const app of appSlugs.split('|').filter(Boolean)) {
            if (asked.current.has(app)) continue
            asked.current.add(app)
            window.ipc.invoke('spaces:listConnectionTriggers', { orgId: org.id, app }).then(
                ({ triggers }) => setEvents((prev) => ({ ...prev, [app]: { types: triggers } })),
                (err: unknown) => setEvents((prev) => ({ ...prev, [app]: { error: refusalText(err, 'Could not load what it can post') } })),
            )
        }
    }, [org.id, appSlugs])

    return (
        <section className="py-7" aria-labelledby="space-connections-heading">
            <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="max-w-xl">
                    <SectionTitle id="space-connections-heading">Connections</SectionTitle>
                    <p className="mt-1 text-base text-muted-foreground">Connect an app, and what happens in it is posted here by the connection itself. Agents in this space can use it too, if you allow that.</p>
                </div>
                {listed?.available && <Button disabled={!writable} onClick={() => setConnecting(true)}>Connect an app</Button>}
            </div>

            {!listed && !loadError && <p role="status" className="py-10 text-center text-base text-muted-foreground">Loading connections…</p>}
            {loadError && (
                <Card role="alert" size="sm" className="mt-6 flex flex-wrap items-center justify-between gap-3">
                    <div className="min-w-0 text-base"><p className="font-medium">Could not load connections</p><p className="mt-0.5 text-muted-foreground">{loadError}</p></div>
                    <Button variant="outline" size="sm" onClick={() => void reload()}>Try again</Button>
                </Card>
            )}
            {listed && !listed.available && <Card asChild size="sm" className="mt-6 text-base text-muted-foreground"><p role="status">This server connects no apps to spaces.</p></Card>}
            {listed?.available && listed.connections.length === 0 && <EmptyState title="No apps are connected to this space" />}

            {listed && listed.connections.length > 0 && (
                <ul className="mt-3 divide-y divide-border">
                    {listed.connections.map((connection) => (
                        <ConnectionRow
                            key={connection.id}
                            org={org}
                            space={space}
                            connection={connection}
                            creator={names.get(connection.createdBy)}
                            names={names}
                            events={events[connection.app.slug]}
                            filterAvailable={listed.filterAvailable}
                            editing={editing === connection.id}
                            link={links[connection.id]}
                            onEdit={(open) => setEditing(open ? connection.id : null)}
                            onAuthorise={(url) => authorise(connection.id, url)}
                            onChanged={reload}
                            onDisconnect={() => setDisconnecting(connection)}
                        />
                    ))}
                </ul>
            )}

            {connecting && (
                <ConnectAppDialog
                    org={org}
                    space={space}
                    onClose={() => setConnecting(false)}
                    onConnected={(connection, url) => {
                        setConnecting(false)
                        made.current = connection.id
                        authorise(connection.id, url)
                        // Its member has joined the space.
                        refreshMembers(org.id, space.id, { force: true })
                        void reload()
                    }}
                />
            )}
            {disconnecting && (
                <DisconnectDialog
                    org={org}
                    space={space}
                    connection={disconnecting}
                    onClose={() => setDisconnecting(null)}
                    onDisconnected={() => {
                        setDisconnecting(null)
                        // Its member has left the space.
                        refreshMembers(org.id, space.id, { force: true })
                        void reload()
                    }}
                />
            )}
        </section>
    )
}

function ConnectionRow({ org, space, connection, creator, names, events, filterAvailable, editing, link, onEdit, onAuthorise, onChanged, onDisconnect }: {
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    creator: string | undefined
    names: ReadonlyMap<string, string>
    /** What the connection's app can post; undefined until the catalogue answers. */
    events: AppEvents | undefined
    filterAvailable: boolean
    editing: boolean
    link: string | undefined
    onEdit: (open: boolean) => void
    onAuthorise: (url: string) => void
    onChanged: () => Promise<void>
    onDisconnect: () => void
}) {
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const app = connection.app.name
    const act = async (run: () => Promise<unknown>, fallback: string) => {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
            await run()
        } catch (err) {
            setError(refusalText(err, fallback))
        } finally {
            await onChanged()
            setBusy(false)
        }
    }
    const setPaused = (paused: boolean) => act(
        () => window.ipc.invoke('spaces:updateSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id, paused }),
        paused ? 'Could not pause the connection' : 'Could not resume the connection',
    )
    // A new address each time: the first one lapses, and an expired authorisation needs a new one anyway.
    const authorise = () => act(async () => {
        const { authorizeUrl } = await window.ipc.invoke('spaces:authorizeSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id })
        onAuthorise(authorizeUrl)
    }, `Could not open ${app}’s authorisation page`)

    // The browser's live view (2026-12-07): asked for, not authorised again, so the connection stays active while someone signs in.
    const openBrowser = () => act(async () => {
        const { url } = await window.ipc.invoke('spaces:openConnectionBrowser', { orgId: org.id, spaceId: space.id, connectionId: connection.id })
        openAuthorisation(url)
    }, 'Could not open the browser')

    const posts = [...new Set(connection.triggers.map((t) => t.name))]
    // An app that sends no events is connected for agents to use (tools, 2026-12-01): its row says nothing of posts, counts or pausing.
    const eventless = connection.triggers.length === 0 && events?.types?.length === 0
    // Until the catalogue answers, a connection with nothing chosen is not yet known to be one that could post.
    const postsLine = posts.length > 0 ? `Posts: ${posts.join(', ')}` : eventless || !events ? undefined : 'Posts nothing yet'
    const does = [postsLine, agentAccessSummary(connection.agentAccess, connection.askBeforeChanges) ?? (eventless ? 'Agents can’t use it yet' : undefined)].filter(Boolean).join(' · ')
    const id = useId()
    const [skippedOpen, setSkippedOpen] = useState(false)
    const [activityOpen, setActivityOpen] = useState(false)
    return (
        <li className="py-5" aria-label={connection.name}>
            <div className="flex flex-wrap items-start gap-3">
                <ConnectionLogo app={connection.app} />
                <div className="min-w-0 flex-1 basis-56">
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="truncate text-base font-medium">{connection.name}</span>
                        <Badge variant={connection.status === 'failed' ? 'danger' : 'neutral'} size="md">{connectionStatusLabel(connection)}</Badge>
                    </div>
                    <p className="mt-1 text-sm text-muted-foreground">{app} · Connected by {creator ?? 'a former member'}</p>
                    {/* The space's email address (2026-12-10): what people send to, so it is shown whole and selectable. */}
                    {connection.address && <p className="mt-1 text-sm">Address: <span className="select-all font-mono">{connection.address}</span></p>}
                    {does && <p className="mt-1 text-sm text-muted-foreground">{does}</p>}
                    {!eventless && (
                        <p className="mt-1 text-sm text-muted-foreground">
                            {connection.posted} posted, {connection.skipped} skipped this week
                            {' · '}
                            {connection.lastEventAt
                                ? <span title={formatFullTimestamp(connection.lastEventAt)}>Last event {formatFeedTime(connection.lastEventAt)}</span>
                                : 'No events yet'}
                        </p>
                    )}
                </div>
                <div className="flex flex-wrap gap-2">
                    {/* Pausing drops events that arrive: nothing to pause on an app that sends none. */}
                    {connection.status === 'active' && (!eventless || connection.paused) && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => void setPaused(!connection.paused)}>{connection.paused ? 'Resume' : 'Pause'}</Button>
                    )}
                    {/* The browser's sign-in is a live browser on its profile: opened again to log in to more sites, earlier logins kept (2026-12-07). */}
                    {connection.status === 'active' && isBrowserConnection(connection) && (
                        <Button variant="outline" size="sm" disabled={busy} onClick={() => void openBrowser()}>Open browser to log in</Button>
                    )}
                    <Button variant="outline" size="sm" aria-expanded={editing} onClick={() => onEdit(!editing)}>Edit</Button>
                    <Button variant="destructive-ghost" size="sm" disabled={busy} onClick={onDisconnect}>Disconnect</Button>
                </div>
            </div>

            {connection.status === 'pending' && (
                <div role="status" className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2 rounded-lg bg-muted/60 px-3 py-2 text-base">
                    <Spinner size="sm" className="text-muted-foreground" />
                    <span>Waiting for you to authorise {app}…</span>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void authorise()}>Open the authorisation page again</Button>
                    {link && <a href={link} target="_blank" rel="noreferrer" className="text-sm text-link hover:underline">The page did not open? Use this link.</a>}
                </div>
            )}
            {connection.status === 'failed' && (
                <Card role="alert" tone="danger" size="sm" className="mt-3 flex flex-wrap items-center justify-between gap-3 text-base">
                    <span className="min-w-0">{connection.problem ?? `${app} needs to be authorised again.`}</span>
                    <Button variant="outline" size="sm" disabled={busy} onClick={() => void authorise()}>Reconnect</Button>
                </Card>
            )}
            {/* The step after authorising: what it posts, or for an app that sends no events, what agents may do with it. */}
            {connection.status === 'active' && connection.triggers.length === 0 && !editing && events?.types && (!eventless || connection.agentAccess === 'off') && (
                <p className="mt-3 text-base text-muted-foreground sm:ml-12">
                    {app} is authorised. <TextButton type="button" variant="link" onClick={() => onEdit(true)}>{eventless ? 'Choose what agents can do with it' : 'Choose what it posts'}</TextButton>
                </p>
            )}
            {error && <p role="alert" className="mt-3 text-base text-destructive">{error}</p>}

            {editing && (
                <ConnectionEditor
                    org={org}
                    space={space}
                    connection={connection}
                    creator={creator}
                    events={events}
                    filterAvailable={filterAvailable}
                    onChanged={onChanged}
                    onClose={() => onEdit(false)}
                />
            )}
            {/* What an admin reviews, side by side and indented to the row's text column: what the filter kept out, and how agents used the app. */}
            <div className="mt-3 flex flex-wrap gap-x-5 gap-y-1 sm:ml-12">
                {!eventless && <DisclosureButton open={skippedOpen} controls={`${id}-skipped`} onToggle={() => setSkippedOpen((v) => !v)}>Skipped events</DisclosureButton>}
                <DisclosureButton open={activityOpen} controls={`${id}-activity`} onToggle={() => setActivityOpen((v) => !v)}>Agent activity</DisclosureButton>
            </div>
            {skippedOpen && !eventless && <SkippedEvents id={`${id}-skipped`} org={org} space={space} connection={connection} showScore={filterAvailable} />}
            {activityOpen && <AgentActivity id={`${id}-activity`} org={org} space={space} connection={connection} names={names} />}
        </li>
    )
}

/** One trigger the editor holds: a kind of event with the settings typed for it. `saved` is the config it already has on the connection. */
interface Draft {
    id: number
    slug: string
    saved?: Record<string, unknown>
    values: ConfigValues
}

function ConnectionEditor({ org, space, connection, creator, events, filterAvailable, onChanged, onClose }: {
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    /** Who connected it, and so who its use bills to. */
    creator: string | undefined
    events: AppEvents | undefined
    filterAvailable: boolean
    onChanged: () => Promise<void>
    onClose: () => void
}) {
    const id = useId()
    const app = connection.app.name
    const active = connection.status === 'active'
    const [name, setName] = useState(connection.name)
    const [drafts, setDrafts] = useState<Draft[]>([])
    const [attempted, setAttempted] = useState(false)
    const [saving, setSaving] = useState(false)
    const [filtering, setFiltering] = useState(false)
    const [error, setError] = useState<string | null>(null)

    // The app's kinds of event come from the panel, which asks once per app. The editor takes the list as it first
    // arrives, with the connection's own triggers as they stood when it opened: a later reload must not undo what is being typed.
    const [savedTriggers] = useState(connection.triggers)
    const [types, setTypes] = useState<spaces.ConnectionTriggerType[] | null>(null)
    if (!types && events?.types) {
        const fields = new Map(events.types.map((t) => [t.slug, configFields(t.config)]))
        setTypes(events.types)
        setDrafts(savedTriggers.filter((t) => fields.has(t.slug)).map((t, index) => ({
            id: index, slug: t.slug, saved: t.config, values: initialValues(fields.get(t.slug)!, t.config),
        })))
    }
    const typesError = types ? undefined : events?.error
    const fieldsOf = useMemo(() => new Map((types ?? []).map((t) => [t.slug, configFields(t.config)])), [types])
    // An app that sends no events (tools, 2026-12-01): nothing to choose or filter, it is here for agents to use.
    const eventless = types?.length === 0 && savedTriggers.length === 0

    // A trigger the app no longer offers cannot be sent back (Harbor checks each against the app's list), so saving drops it, and the editor says so.
    const withdrawn = types ? savedTriggers.filter((t) => !fieldsOf.has(t.slug)) : []
    const toggle = (type: spaces.ConnectionTriggerType, on: boolean) => setDrafts((prev) => on
        ? [...prev, { id: Math.max(-1, ...prev.map((d) => d.id)) + 1, slug: type.slug, values: initialValues(fieldsOf.get(type.slug) ?? []) }]
        : prev.filter((d) => d.slug !== type.slug))
    const setValue = (draftId: number, key: string, value: string | boolean) =>
        setDrafts((prev) => prev.map((d) => (d.id === draftId ? { ...d, values: { ...d.values, [key]: value } } : d)))
    const problemsOf = (draft: Draft) => configProblems(fieldsOf.get(draft.slug) ?? [], draft.values)
    const tooMany = drafts.length > CONNECTION_TRIGGERS_MAX

    const save = async (event: FormEvent) => {
        event.preventDefault()
        setAttempted(true)
        setError(null)
        const trimmed = name.trim()
        if (!trimmed || tooMany || drafts.some((d) => Object.keys(problemsOf(d)).length > 0)) return
        setSaving(true)
        try {
            await window.ipc.invoke('spaces:updateSpaceConnection', {
                orgId: org.id,
                spaceId: space.id,
                connectionId: connection.id,
                ...(trimmed !== connection.name ? { name: trimmed } : {}),
                // The whole set, as Harbor takes it: what is left out stops being listened for.
                // Only once the app is authorised (Harbor refuses triggers before), and never for an app that has none.
                ...(active && types && !eventless ? { triggers: drafts.map((d) => ({ slug: d.slug, config: configFromValues(fieldsOf.get(d.slug) ?? [], d.values, d.saved) })) } : {}),
            })
            await onChanged()
            toast.success(`Saved ${trimmed}`)
            onClose()
        } catch (err) {
            // As Harbor worded it ("Issue created needs team_id"). A name sent with refused triggers was still saved, so the row is read again.
            setError(refusalText(err, 'Could not save the connection'))
            await onChanged()
        } finally {
            setSaving(false)
        }
    }

    // The switch acts at once, as the space's other switches do; it is not part of Save.
    const setFilter = async (filter: boolean) => {
        setFiltering(true)
        setError(null)
        try {
            await window.ipc.invoke('spaces:updateSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id, filter })
        } catch (err) {
            setError(refusalText(err, 'Could not change the filter'))
        } finally {
            await onChanged()
            setFiltering(false)
        }
    }

    // What agents may do (tools, 2026-12-01) acts at once, as the filter does: it changes who can see the account's data, not a draft.
    const [accessing, setAccessing] = useState<spaces.ConnectionAgentAccess | null>(null)
    const [accessError, setAccessError] = useState<string | null>(null)
    const setAccess = async (agentAccess: spaces.ConnectionAgentAccess) => {
        if (accessing || agentAccess === connection.agentAccess) return
        setAccessing(agentAccess)
        setAccessError(null)
        try {
            await window.ipc.invoke('spaces:updateSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id, agentAccess })
        } catch (err) {
            setAccessError(refusalText(err, 'Could not change what agents can do'))
        } finally {
            await onChanged()
            setAccessing(null)
        }
    }
    const access = accessing ?? connection.agentAccess
    // Whether changes wait on a card (2026-12-07): only meaningful once agents may change the app.
    const [asking, setAsking] = useState(false)
    const setAsk = async (askBeforeChanges: boolean) => {
        if (asking || askBeforeChanges === connection.askBeforeChanges) return
        setAsking(true)
        setAccessError(null)
        try {
            await window.ipc.invoke('spaces:updateSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id, askBeforeChanges })
        } catch (err) {
            setAccessError(refusalText(err, 'Could not change whether agents ask first'))
        } finally {
            await onChanged()
            setAsking(false)
        }
    }

    return (
        <Card asChild>
            <form noValidate onSubmit={(e) => void save(e)} aria-label={`Edit ${connection.name}`} className="mt-4 space-y-5">
                <div>
                    <label htmlFor={`${id}-name`} className="mb-2 block text-base">Name</label>
                    <Input id={`${id}-name`} className="max-w-sm" value={name} maxLength={CONNECTION_NAME_MAX} disabled={saving} onChange={(e) => setName(e.target.value)} />
                    <p className="mt-1 text-sm text-muted-foreground">{eventless ? 'What this space calls it.' : 'What this space calls it. Its posts carry this name.'}</p>
                    {attempted && !name.trim() && <p role="alert" className="mt-1 text-sm text-destructive">A connection needs a name</p>}
                </div>

                {filterAvailable && !eventless && (
                    <div className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-5">
                        <div className="max-w-xl">
                            <SectionTitle as="h3" size="sm" id={`${id}-filter`}>Only post what matters to this space</SectionTitle>
                            <p className="mt-1 text-sm text-muted-foreground">While this is on, each event from {app} is sent to Jev, a decision model from TypeSafe, which decides whether it is worth a post here. The events it skips are listed under Skipped events below.</p>
                        </div>
                        <Switch aria-labelledby={`${id}-filter`} checked={connection.filter} disabled={filtering} onCheckedChange={(on) => void setFilter(on)} />
                    </div>
                )}

                {connection.app.slug === 'rowboat_mail' && (
                    <MailSettings org={org} space={space} connection={connection} onChanged={onChanged} />
                )}

                <div className="border-t border-border pt-5">
                    <SectionTitle as="h3" size="sm" id={`${id}-agents`}>Agents in this space</SectionTitle>
                    <p id={`${id}-agents-about`} className="mt-1 max-w-xl text-sm text-muted-foreground">
                        Whether agents here may use {app} through this connection. Each use is billed to {creator ? `${creator}, who connected it` : 'whoever connected it'}.
                    </p>
                    <div role="radiogroup" aria-labelledby={`${id}-agents`} aria-describedby={`${id}-agents-about`} className="mt-3 space-y-3">
                        {AGENT_ACCESS_OPTIONS.map((option) => {
                            const optionId = `${id}-agents-${option}`
                            return (
                                <div key={option} className="flex items-start gap-2">
                                    {/* Harbor refuses turning it on before the app is authorised; turning it off is always allowed. */}
                                    <Radio id={optionId} name={`${id}-agents`} className="mt-0.5" checked={access === option}
                                        disabled={accessing !== null || (!active && option !== 'off')} aria-describedby={`${optionId}-about`} onChange={() => void setAccess(option)} />
                                    <div className="min-w-0 max-w-xl">
                                        <label htmlFor={optionId} className="text-base font-medium">{agentAccessLabel(option)}</label>
                                        <p id={`${optionId}-about`} className="text-sm text-muted-foreground">{agentAccessConsequence(option, app, !eventless)}</p>
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                    {access === 'write' && (
                        <div className="mt-4 flex flex-wrap items-center justify-between gap-4 sm:ml-6">
                            <div className="max-w-xl">
                                <SectionTitle as="h4" size="sm" id={`${id}-ask`}>Ask before each change</SectionTitle>
                                <p className="mt-1 text-sm text-muted-foreground">
                                    {connection.askBeforeChanges
                                        ? 'Each change waits on a card until someone here allows it.'
                                        : `Agents change ${app} as soon as they decide to, as this connection’s account. Anyone who can ask an agent here can have it make changes.`}
                                </p>
                            </div>
                            <Switch aria-labelledby={`${id}-ask`} checked={connection.askBeforeChanges} disabled={asking || accessing !== null} onCheckedChange={(on) => void setAsk(on)} />
                        </div>
                    )}
                    {!active && <p className="mt-3 text-sm text-muted-foreground">Authorise {app} first, then choose what agents can do with it.</p>}
                    {accessError && <p role="alert" className="mt-3 text-sm text-destructive">{accessError}</p>}
                </div>

                {eventless ? (
                    <p className="border-t border-border pt-5 text-sm text-muted-foreground">This app sends no events; it is connected for agents to use.</p>
                ) : (
                <div className="border-t border-border pt-5">
                    <SectionTitle as="h3" size="sm">What it posts</SectionTitle>
                    {!active && <p className="mt-1 text-sm text-muted-foreground">Authorise {app} first, then choose what it posts.</p>}
                    {active && !types && !typesError && <p role="status" className="mt-2 text-sm text-muted-foreground">Loading what {app} can post…</p>}
                    {active && typesError && <p role="alert" className="mt-2 text-sm text-destructive">{typesError}</p>}
                    {active && types && types.length === 0 && <p className="mt-2 text-sm text-muted-foreground">{app} has no events a space can receive.</p>}
                    {active && types && types.length > 0 && (
                        <ul className="mt-3 space-y-4">
                            {types.map((type) => {
                                const mine = drafts.filter((d) => d.slug === type.slug)
                                const checkId = `${id}-${type.slug}`
                                return (
                                    <li key={type.slug}>
                                        <div className="flex items-start gap-2">
                                            <Checkbox id={checkId} className="mt-0.5" checked={mine.length > 0} disabled={saving}
                                                aria-describedby={type.description ? `${checkId}-about` : undefined} onChange={(e) => toggle(type, e.target.checked)} />
                                            <div className="min-w-0">
                                                <label htmlFor={checkId} className="text-base font-medium">{type.name}</label>
                                                {type.description && <p id={`${checkId}-about`} className="text-sm text-muted-foreground">{type.description}</p>}
                                                {/* A polled event is not pushed by the app, so it arrives late (connection.ts `delivery`). */}
                                                {type.delivery === 'poll' && <p className="text-sm text-muted-foreground">{app} is checked for these on a timer, so they arrive with a delay.</p>}
                                            </div>
                                        </div>
                                        {/* The same event for two teams is two triggers (Harbor tells them apart by config), so one made elsewhere shows as a second form here. */}
                                        {mine.map((draft) => (
                                            <ConfigForm
                                                key={draft.id}
                                                id={`${checkId}-${draft.id}`}
                                                legend={`${type.name} settings`}
                                                fields={fieldsOf.get(type.slug) ?? []}
                                                values={draft.values}
                                                problems={attempted ? problemsOf(draft) : {}}
                                                disabled={saving}
                                                onChange={(key, value) => setValue(draft.id, key, value)}
                                            />
                                        ))}
                                    </li>
                                )
                            })}
                        </ul>
                    )}
                    {withdrawn.length > 0 && (
                        <p className="mt-3 text-sm text-muted-foreground">{app} no longer offers {withdrawn.map((t) => t.name).join(', ')}. Saving removes {withdrawn.length === 1 ? 'it' : 'them'}.</p>
                    )}
                    {tooMany && <p role="alert" className="mt-3 text-sm text-destructive">A connection listens for at most {CONNECTION_TRIGGERS_MAX} kinds of event.</p>}
                </div>
                )}

                {error && <p role="alert" className="text-base text-destructive">{error}</p>}
                <div className="flex gap-2">
                    <Button type="submit" disabled={saving || (active && !types && !typesError)}>{saving ? 'Saving…' : 'Save'}</Button>
                    <Button type="button" variant="outline" disabled={saving} onClick={onClose}>Cancel</Button>
                </div>
            </form>
        </Card>
    )
}

/** The settings one trigger needs, drawn from its JSON Schema (lib/spaces-connections.ts). Nothing when it needs none. */
function ConfigForm({ id, legend, fields, values, problems, disabled, onChange }: {
    id: string
    legend: string
    fields: readonly ConfigField[]
    values: ConfigValues
    problems: Readonly<Record<string, string>>
    disabled: boolean
    onChange: (key: string, value: string | boolean) => void
}) {
    if (fields.length === 0) return null
    return (
        <fieldset className="mt-3 ml-6 grid gap-x-4 gap-y-3 sm:grid-cols-2">
            <legend className="sr-only">{legend}</legend>
            {fields.map((field) => {
                const inputId = `${id}-${field.key}`
                const problem = problems[field.key]
                const value = values[field.key]
                const described = [field.description ? `${inputId}-about` : '', problem ? `${inputId}-problem` : ''].filter(Boolean).join(' ') || undefined
                const text = typeof value === 'string' ? value : ''
                return (
                    <div key={field.key} className="min-w-0">
                        {field.kind === 'boolean' ? (
                            <label htmlFor={inputId} className="flex items-center gap-2 text-sm font-medium">
                                <Checkbox id={inputId} checked={value === true} disabled={disabled} aria-describedby={described} onChange={(e) => onChange(field.key, e.target.checked)} />
                                {field.label}
                            </label>
                        ) : (
                            <>
                                {/* "required" is the input's own state for a screen reader; the words are for the eye. */}
                                <label htmlFor={inputId} className="mb-1 block text-sm font-medium">{field.label}{field.required && <span aria-hidden className="font-normal text-muted-foreground"> · required</span>}</label>
                                {field.kind === 'enum' ? (
                                    <NativeSelect id={inputId} value={text} disabled={disabled} aria-required={field.required || undefined} aria-invalid={problem ? true : undefined} aria-describedby={described}
                                        size="md" className="w-full" onChange={(e) => onChange(field.key, e.target.value)}>
                                        <option value="">{field.required ? 'Choose…' : 'Not set'}</option>
                                        {(field.options ?? []).map((option, index) => <option key={index} value={String(index)}>{typeof option === 'string' ? option : JSON.stringify(option)}</option>)}
                                    </NativeSelect>
                                ) : (
                                    // A number is typed as text and checked here: a number input would hide what was typed wrong, and with it the reason Save is blocked.
                                    <Input id={inputId} value={text} inputMode={field.kind === 'number' ? 'decimal' : undefined} disabled={disabled} aria-required={field.required || undefined}
                                        aria-invalid={problem ? true : undefined} aria-describedby={described} onChange={(e) => onChange(field.key, e.target.value)} />
                                )}
                            </>
                        )}
                        {field.description && <p id={`${inputId}-about`} className="mt-1 text-sm text-muted-foreground">{field.description}</p>}
                        {problem && <p id={`${inputId}-problem`} role="alert" className="mt-1 text-sm text-destructive">{problem}</p>}
                    </div>
                )
            })}
        </fieldset>
    )
}

/** The toggle of a row's disclosure: its list is read when it opens. */
function DisclosureButton({ open, controls, onToggle, children }: { open: boolean; controls: string; onToggle: () => void; children: string }) {
    return (
        <Button type="button" variant="ghost" size="sm" aria-expanded={open} aria-controls={controls} onClick={onToggle}>
            {open ? <ChevronDown aria-hidden /> : <ChevronRight aria-hidden />}
            {children}
        </Button>
    )
}

/** What the filter kept out of the space, for an admin to check it is not skipping what matters. Read when opened. */
function SkippedEvents({ id, org, space, connection, showScore }: {
    id: string
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    /** False on a server without Jev: nothing was scored. */
    showScore: boolean
}) {
    const [events, setEvents] = useState<spaces.ConnectionEvent[] | null>(null)
    const [error, setError] = useState<string | null>(null)
    // Asked again when the week's count moves while it is open: the panel's own reload is the only signal there is.
    useEffect(() => {
        let gone = false
        window.ipc.invoke('spaces:listConnectionEvents', { orgId: org.id, spaceId: space.id, connectionId: connection.id, outcome: 'skipped' }).then(
            (res) => { if (!gone) { setEvents(res.events); setError(null) } },
            (err: unknown) => { if (!gone) setError(refusalText(err, 'Could not load skipped events')) },
        )
        return () => { gone = true }
    }, [org.id, space.id, connection.id, connection.skipped])
    const triggerNames = new Map(connection.triggers.map((t) => [t.slug, t.name]))
    return (
        <div id={id} className="mt-2 sm:ml-16">
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {!events && !error && <LoadingState size="sm" />}
            {events && events.length === 0 && <p className="text-sm text-muted-foreground">Nothing was skipped.</p>}
            {events && events.length > 0 && (
                <ul aria-label="Skipped events" className="divide-y divide-border">
                    {events.map((event) => {
                        const trigger = triggerNames.get(event.trigger) ?? event.trigger
                        // The address is whatever the app sent: only a web address becomes a link.
                        const href = event.url && /^https?:\/\//i.test(event.url) ? event.url : undefined
                        return (
                            <li key={event.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                                <span className="min-w-0 flex-1 basis-48 truncate text-base">{event.title ?? trigger}</span>
                                {event.title && <span className="text-muted-foreground">{trigger}</span>}
                                <span className="text-muted-foreground" title={formatFullTimestamp(event.receivedAt)}>{formatFeedTime(event.receivedAt)}</span>
                                {showScore && event.score !== undefined && (
                                    <span className="tabular-nums text-muted-foreground" title="Jev’s estimate that this was worth a post">{Math.round(event.score * 100)}% likely to matter</span>
                                )}
                                {href && <a href={href} target="_blank" rel="noreferrer" className="text-link hover:underline">Open in {connection.app.name}</a>}
                            </li>
                        )
                    })}
                </ul>
            )}
        </div>
    )
}

const CALL_STATE: Record<CallState, string> = { done: 'Done', failed: 'Failed', waiting: 'Waiting for approval', denied: 'Denied' }

/**
 * How agents used the app through this connection (spec §8 Space connections,
 * tools, 2026-12-01), for an admin to see who looked at or changed what: the
 * action, who called it, whose request it was, who allowed it, and what came
 * of it. Harbor keeps no arguments or results here. Read when opened.
 */
/** Where a Mail connection starts, as Harbor sets it: for one that predates the setting (2026-12-21). */
const DEFAULT_MAIL: spaces.MailPolicy = { from: { domains: ['rowboatmail.com'] }, toAgent: false }

/**
 * A Mail connection's senders and hand-off (2026-12-21, Arjun: "only emails
 * from those domains should be allowed", "or the user can choose allow any
 * domains"). Each choice acts at once, like the agents' access: it changes who
 * can reach the space, not a draft. The domain list saves on its own button.
 */
function MailSettings({ org, space, connection, onChanged }: {
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    onChanged: () => Promise<void>
}) {
    const id = useId()
    const policy = connection.mailPolicy ?? DEFAULT_MAIL
    const savedDomains = policy.from === 'any' ? [] : policy.from.domains
    const [text, setText] = useState(savedDomains.join(', '))
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const send = async (next: spaces.MailPolicy, fallback: string) => {
        if (busy) return
        setBusy(true)
        setError(null)
        try {
            await window.ipc.invoke('spaces:updateSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id, mailPolicy: next })
        } catch (err) {
            setError(refusalText(err, fallback))
        } finally {
            await onChanged()
            setBusy(false)
        }
    }
    const parsed = text.split(/[\s,]+/).map((d) => d.replace(/^@/, '')).filter(Boolean)
    const bad = parsed.filter((d) => !MailDomain.safeParse(d).success)
    const domains = [...new Set(parsed.map((d) => d.toLowerCase()))]
    const listProblem = bad.length > 0 ? `Not a domain: ${bad.join(', ')}` : domains.length === 0 ? 'Add at least one domain, or let anyone email it' : domains.length > MAIL_DOMAINS_MAX ? `At most ${MAIL_DOMAINS_MAX} domains` : null
    const anyone = policy.from === 'any'
    const listChanged = domains.join(',') !== savedDomains.join(',')
    return (
        <div className="border-t border-border pt-5">
            <SectionTitle as="h3" size="sm" id={`${id}-from`}>Who can email this space</SectionTitle>
            <p className="mt-1 max-w-xl text-sm text-muted-foreground">Email from anyone else is not posted; it is kept under Skipped events below.</p>
            <div role="radiogroup" aria-labelledby={`${id}-from`} className="mt-3 space-y-3">
                <div className="flex items-start gap-2">
                    <Radio id={`${id}-domains`} name={`${id}-from`} className="mt-0.5" checked={!anyone} disabled={busy || (anyone && !!listProblem)}
                        onChange={() => void send({ ...policy, from: { domains } }, 'Could not change who can email this space')} />
                    <div className="min-w-0 flex-1 max-w-xl">
                        <label htmlFor={`${id}-domains`} className="text-base font-medium">Only these domains</label>
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                            <Input aria-label="Allowed domains" className="max-w-sm" value={text} disabled={busy} placeholder="acme.com, client.com" onChange={(e) => setText(e.target.value)} />
                            {!anyone && listChanged && (
                                <Button type="button" variant="outline" size="sm" disabled={busy || !!listProblem}
                                    onClick={() => void send({ ...policy, from: { domains } }, 'Could not save the domains')}>Save domains</Button>
                            )}
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">Separate them with commas. A sender at a subdomain counts.</p>
                        {listProblem && text.trim() !== '' && <p role="alert" className="mt-1 text-sm text-destructive">{listProblem}</p>}
                    </div>
                </div>
                <div className="flex items-start gap-2">
                    <Radio id={`${id}-anyone`} name={`${id}-from`} className="mt-0.5" checked={anyone} disabled={busy}
                        onChange={() => void send({ ...policy, from: 'any' }, 'Could not change who can email this space')} />
                    <div className="min-w-0 max-w-xl">
                        <label htmlFor={`${id}-anyone`} className="text-base font-medium">Anyone</label>
                        <p className="text-sm text-muted-foreground">Anyone who has the address can write here, and agents read what they write.</p>
                    </div>
                </div>
            </div>
            <div className="mt-5 flex flex-wrap items-center justify-between gap-4">
                <div className="max-w-xl">
                    <SectionTitle as="h4" size="sm" id={`${id}-agent`}>Hand each email to this space’s agent</SectionTitle>
                    <p className="mt-1 text-sm text-muted-foreground">
                        {policy.toAgent
                            ? 'Each email that is let in starts a turn for this space’s agent in the email’s thread, where it can answer.'
                            : 'Email is posted here, and an agent answers when someone asks it to.'}
                    </p>
                </div>
                <Switch aria-labelledby={`${id}-agent`} checked={policy.toAgent} disabled={busy}
                    onCheckedChange={(on) => void send({ ...policy, toAgent: on }, 'Could not change whether email goes to the agent')} />
            </div>
            {error && <p role="alert" className="mt-3 text-sm text-destructive">{error}</p>}
        </div>
    )
}

function AgentActivity({ id, org, space, connection, names }: {
    id: string
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    names: ReadonlyMap<string, string>
}) {
    const [calls, setCalls] = useState<spaces.ConnectionCall[] | null>(null)
    const [error, setError] = useState<string | null>(null)
    useEffect(() => {
        let gone = false
        window.ipc.invoke('spaces:listConnectionCalls', { orgId: org.id, spaceId: space.id, connectionId: connection.id }).then(
            (res) => { if (!gone) { setCalls(res.calls); setError(null) } },
            (err: unknown) => { if (!gone) setError(refusalText(err, 'Could not load agent activity')) },
        )
        return () => { gone = true }
    }, [org.id, space.id, connection.id])
    const name = (memberId: string) => names.get(memberId) ?? 'a former member'
    return (
        <div id={id} className="mt-2 sm:ml-16">
            {error && <p role="alert" className="text-sm text-destructive">{error}</p>}
            {!calls && !error && <LoadingState size="sm" />}
            {calls && calls.length === 0 && <p className="text-sm text-muted-foreground">No agent has used {connection.app.name} through this connection.</p>}
            {calls && calls.length > 0 && (
                <ul aria-label="Agent activity" className="divide-y divide-border">
                    {calls.map((call) => {
                        const state = callState(call)
                        return (
                            <li key={call.id} className="flex flex-wrap items-baseline gap-x-3 gap-y-0.5 py-2 text-sm">
                                <span className="min-w-0 flex-1 basis-48 truncate text-base">{call.toolName ?? call.tool}</span>
                                <span className="text-muted-foreground">{call.readOnly ? 'Read' : 'Change'}</span>
                                <span className="text-muted-foreground">
                                    {name(call.calledBy)}
                                    {call.askedBy && `, asked by ${name(call.askedBy)}`}
                                    {call.decidedBy && `, ${state === 'denied' ? 'denied' : 'allowed'} by ${name(call.decidedBy)}`}
                                </span>
                                <span className={state === 'failed' || state === 'denied' ? 'text-destructive' : 'text-muted-foreground'}>{CALL_STATE[state]}</span>
                                <span className="text-muted-foreground" title={formatFullTimestamp(call.at)}>{formatFeedTime(call.at)}</span>
                            </li>
                        )
                    })}
                </ul>
            )}
        </div>
    )
}

function ConnectAppDialog({ org, space, onClose, onConnected }: {
    org: Org
    space: spaces.Space
    onClose: () => void
    onConnected: (connection: spaces.SpaceConnection, authorizeUrl: string) => void
}) {
    const id = useId()
    const [query, setQuery] = useState('')
    const [apps, setApps] = useState<spaces.ConnectionApp[] | null>(null)
    const [available, setAvailable] = useState(true)
    // More apps matched than Harbor sent (tools, 2026-12-01: the catalogue is every app with actions, far more than fit a list).
    const [truncated, setTruncated] = useState(false)
    const [picked, setPicked] = useState<spaces.ConnectionApp | null>(null)
    const [name, setName] = useState('')
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const search = query.trim()

    // The server does the searching (its catalogue may be every app there is); a pause in typing is one request.
    useEffect(() => {
        let gone = false
        const timer = window.setTimeout(() => {
            window.ipc.invoke('spaces:listConnectionApps', { orgId: org.id, ...(search ? { search } : {}) }).then(
                (res) => { if (!gone) { setApps(res.apps); setAvailable(res.available); setTruncated(res.truncated === true); setError(null) } },
                (err: unknown) => { if (!gone) setError(refusalText(err, 'Could not load apps')) },
            )
        }, search ? 200 : 0)
        return () => {
            gone = true
            window.clearTimeout(timer)
        }
    }, [org.id, search])

    const pick = (app: spaces.ConnectionApp) => {
        setPicked(app)
        setName(app.name)
        setError(null)
    }
    const connect = async (event: FormEvent) => {
        event.preventDefault()
        if (!picked || busy) return
        setBusy(true)
        setError(null)
        try {
            const trimmed = name.trim()
            const { connection, authorizeUrl } = await window.ipc.invoke('spaces:createSpaceConnection', {
                orgId: org.id, spaceId: space.id, app: picked.slug, ...(trimmed ? { name: trimmed } : {}),
            })
            onConnected(connection, authorizeUrl)
        } catch (err) {
            setError(refusalText(err, `Could not connect ${picked.name}`))
            setBusy(false)
        }
    }

    return (
        <Dialog open onOpenChange={(open) => { if (!open && !busy) onClose() }}>
            <DialogContent className="gap-0 p-0">
                <DialogHeader className="px-5 pt-5 pb-3">
                    <DialogTitle>{picked ? `Connect ${picked.name}` : 'Connect an app'}</DialogTitle>
                    <DialogDescription>
                        {!picked ? `Choose an app to connect to ${space.name}.`
                            : picked.triggersCount === 0 ? `It sends no events: it is connected for agents in ${space.name} to use.`
                            : `Its updates are posted in ${space.name}.`}
                    </DialogDescription>
                </DialogHeader>
                {!picked ? (
                    <>
                        <div className="px-5 pb-3">
                            <SearchField aria-label="Search apps" placeholder="Search apps…" value={query} onChange={(e) => setQuery(e.target.value)} onClear={() => setQuery('')} />
                        </div>
                        <div className="max-h-80 overflow-y-auto border-t border-border p-1.5">
                            {error && <p role="alert" className="px-3 py-6 text-center text-sm text-destructive">{error}</p>}
                            {!apps && !error && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">Loading apps…</p>}
                            {apps && !available && <p role="status" className="px-3 py-6 text-center text-sm text-muted-foreground">This server connects no apps to spaces.</p>}
                            {apps && available && apps.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{search ? 'No apps match.' : 'No apps can be connected yet.'}</p>}
                            {apps?.map((app) => (
                                <RowButton key={app.slug} type="button" className="flex items-center gap-3 px-3 py-2" onClick={() => pick(app)}>
                                    <ConnectionLogo app={app} className="size-8" />
                                    <span className="min-w-0 flex-1">
                                        <span className="block truncate text-base font-medium">{app.name}</span>
                                        <span className="block truncate text-sm text-muted-foreground">{appOffers(app)}{app.description ? ` · ${app.description}` : ''}</span>
                                    </span>
                                </RowButton>
                            ))}
                            {apps && truncated && <p className="px-3 py-2 text-center text-sm text-muted-foreground">Showing the first {apps.length}. Search to narrow it down.</p>}
                        </div>
                    </>
                ) : (
                    <form onSubmit={(e) => void connect(e)} className="space-y-4 border-t border-border px-5 py-4">
                        <div className="flex items-center gap-3">
                            <ConnectionLogo app={picked} className="size-8" />
                            <span className="min-w-0"><span className="block truncate text-base font-medium">{picked.name}</span><span className="block text-sm text-muted-foreground">{appOffers(picked)}</span></span>
                        </div>
                        <div>
                            <label htmlFor={`${id}-name`} className="mb-2 block text-base">Name</label>
                            <Input id={`${id}-name`} value={name} maxLength={CONNECTION_NAME_MAX} placeholder={picked.name} disabled={busy} onChange={(e) => setName(e.target.value)} />
                            <p className="mt-1 text-sm text-muted-foreground">What this space calls it, for example “{picked.name} – Eng”.{picked.triggersCount > 0 && ' Its posts carry this name.'}</p>
                        </div>
                        <p className="text-sm text-muted-foreground">Next, you authorise {picked.name} in your browser. What the connection uses is billed to your Rowboat account.</p>
                        {error && <p role="alert" className="text-base text-destructive">{error}</p>}
                        <div className="flex justify-end gap-2">
                            <Button type="button" variant="outline" disabled={busy} onClick={() => { setPicked(null); setError(null) }}>Back</Button>
                            <Button type="submit" disabled={busy}>{busy ? 'Connecting…' : 'Connect'}</Button>
                        </div>
                    </form>
                )}
            </DialogContent>
        </Dialog>
    )
}

function DisconnectDialog({ org, space, connection, onClose, onDisconnected }: {
    org: Org
    space: spaces.Space
    connection: spaces.SpaceConnection
    onClose: () => void
    onDisconnected: () => void
}) {
    // The kit's ConfirmDialog (2026-12-10): busy while the server works, and a refusal
    // is said on the dialog, which stays open to try again.
    const disconnect = async () => {
        try {
            await window.ipc.invoke('spaces:deleteSpaceConnection', { orgId: org.id, spaceId: space.id, connectionId: connection.id })
        } catch (err) {
            throw new Error(refusalText(err, 'Could not disconnect it'))
        }
        toast.success(`Disconnected ${connection.name}`)
        onDisconnected()
    }
    return (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose() }} onConfirm={disconnect}
            title={`Disconnect ${connection.name}?`}
            description={`${connection.app.name} stops posting in ${space.name}, agents here can no longer use it, and its authorisation is removed. What it already posted stays.`}
            confirmLabel="Disconnect" destructive />
    )
}
