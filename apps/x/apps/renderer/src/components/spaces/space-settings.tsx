import { SlackSuggestionQueue } from './slack-suggestion-queue'
import { SlackImportPreviewPanel } from './slack-import-preview'
import { useMemo, useState } from 'react'
import { ChevronRight, Hash, Lock, PanelLeft } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { Input, NativeSelect } from '@/components/kit/input'
import { EmptyState, Page, PaneHeader, SectionTitle } from '@/components/kit/page'
import { Switch } from '@/components/kit/switch'
import { type OrgWithSpaces, refreshSpacesOrgs } from '@/hooks/use-spaces'
import { defaultSpaceAgentName, isConnectionMember } from '@x/shared/dist/spaces.js'
import { refreshMembers, useOrgRoster, useSpaceMembers } from '@/hooks/use-space-members'
import { reportingHere, reportsToAgentChoices, reportsToChoices, visitingFrom } from '@/lib/spaces-reporting'
import { useSpaceConnections } from '@/hooks/use-space-connections'
import { isHomeSpace, memberLabel } from '@/lib/spaces-direct'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { toast } from '@/components/kit/toast'
import { AgentsDialog, type AgentsDialogStart } from './agents-dialog'
import { AddMembersDialog } from './add-members-dialog'
import { SpaceConnectionsPanel } from './space-connections'
import { SlackChannelPanel } from './slack-channel'
import { useSlackMirror } from '@/hooks/use-slack'
import { ArchiveSpaceDialog, DeleteSpaceDialog, SpaceVisibilityDialog } from './space-admin-dialogs'
import { MemberPicker } from './task-pickers'
import { MemberAvatar } from './atoms'
import { setAutonomy } from '@/lib/spaces-chart'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { SearchField } from '@/components/kit/search-field'

type Tab = 'imports' | 'general' | 'people' | 'agents' | 'connections' | 'slack' | 'actions'
// A change that asks first (the kit's ConfirmDialog, 2026-12-10): its answer is a verb, and what it says when done.
type Confirmation = { title: string; description: string; confirmLabel: string; destructive?: boolean; done: string; run: () => Promise<unknown> }

// 2026-11-12: Use Harbor's existing operations and live roster for space settings.
export function SpaceSettings({ org, space, members, onBack, onShowSidebar }: {
    org: OrgWithSpaces; space: spaces.Space; members: readonly spaces.Member[]; onBack: () => void; onShowSidebar: () => void
}) {
    // Your Home (2026-12-26, harbor spec §8 Your Rowboat on the server; Arjun: "Just make it a channel") has a
    // channel's settings, yours to open, admin or not. What it shows is what applies: its agents and its
    // connections. Its name, who is in it and whether it exists are fixed, and its agent's switches are in your profile.
    const home = isHomeSpace(space, org.memberId)
    const [tab, setTab] = useState<Tab>(home ? 'connections' : 'general')
    const [name, setName] = useState(space.name)
    // The space agent's name before it is turned on; empty = the default the server gives it (2026-12-02).
    const [agentName, setAgentName] = useState('')
    const [query, setQuery] = useState('')
    const [busy, setBusy] = useState(false)
    const [adding, setAdding] = useState(false)
    const [agentDialog, setAgentDialog] = useState<AgentsDialogStart | null>(null)
    const [archiveOpen, setArchiveOpen] = useState(false)
    const [deleteOpen, setDeleteOpen] = useState(false)
    const [confirmation, setConfirmation] = useState<Confirmation | null>(null)
    const self = members.find(m => m.id === org.memberId)
    const admin = self?.role === 'admin'
    const people = members.filter(m => m.kind !== 'agent')
    // A space connection's member is not an agent to manage (harbor spec §8 Space connections, 2026-11-28): it is listed, and changed, under Connections.
    const agents = members.filter(m => m.kind === 'agent' && !isConnectionMember(m))
    const connections = useSpaceConnections(org.id, space.id)?.connections
    // Slack channel (harbor spec §8 Slack channels, 2026-12-10): a shared space's tab, where the server has the Slack app. Read when the space opened (spaces-view).
    const slackMirror = useSlackMirror(org.id, space.id)
    const slackAvailable = space.kind === 'shared' && slackMirror?.available === true
    const [editingVisibility, setEditingVisibility] = useState(false)
    const orgRoster = useOrgRoster(org.id, [space.id])
    // Who connected each app: whoever it was may have left the space since, so the org's roster stands behind this space's.
    const names = useMemo(() => new Map([...orgRoster, ...members].map(m => [m.id, memberLabel(m)])), [orgRoster, members])
    const adminCount = orgRoster.filter(m => m.role === 'admin' && !m.removedAt && !m.deactivatedAt).length
    const writable = !!self && !space.archived
    // Who it reports to (2026-12-18, harbor spec §5 Spaces that report to spaces). The spaces listed are the ones this admin is in, which is whom Harbor lets set it.
    const above = space.reportsTo ? org.spaces.find(s => s.id === space.reportsTo?.spaceId) : undefined
    const aboveMembers = useSpaceMembers(org.id, space.reportsTo?.spaceId ?? space.id)
    const reportsTo = space.reportsTo ? spaces.reportsToAgent(space.reportsTo, above ?? {}, id => aboveMembers.some(m => m.id === id && visitingFrom(m, above ?? {}, org.spaces) === undefined)) : undefined
    const below = reportingHere(org.spaces, space)
    const setReportsTo = (reportsToId: string | null, agent?: string) => window.ipc.invoke('spaces:setReportsTo', { orgId: org.id, spaceId: space.id, reportsTo: reportsToId, ...(agent ? { agent } : {}) })
    const perform = async (run: () => Promise<unknown>, message: string) => {
        if (busy) return
        setBusy(true)
        try { await run(); refreshMembers(org.id, space.id, { force: true }); await refreshSpacesOrgs(); toast.success(message); setConfirmation(null) }
        catch (error) { toast.error(error instanceof Error ? error.message : 'Could not save changes') }
        finally { setBusy(false) }
    }
    const allTabs: {id: Tab; label: string; count?: number}[] = [{id:'general',label:'General'}, {id:'people',label:'People',count:people.length}, {id:'agents',label:'Agents',count:agents.length}, {id:'connections',label:'Connections',...(connections ? {count:connections.length} : {})}, ...(slackAvailable ? [{id:'slack' as const,label:'Slack channel'}] : []), {id:'imports',label:'Imports'}, {id:'actions',label:'Space actions'}]
    const tabs = home ? allTabs.filter(t => t.id === 'agents' || t.id === 'connections') : allTabs
    const roster = (tab === 'agents' ? agents : people).filter(m => m.displayName.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b) => a.displayName.localeCompare(b.displayName))
    // The bar every pane has, at its height (2026-12-10, "pages look the same"; it was
    // 59px beside the 56px space header), with the thread pane's way back: the space's
    // name, then where you are. Under it, the narrow page a form is.
    const bar = <PaneHeader as="header" className="gap-1.5 px-5">
        <IconButton size="lg" label="Toggle sidebar" onClick={onShowSidebar}><PanelLeft /></IconButton>
        <Button type="button" variant="ghost" size="sm" onClick={onBack} tooltip={`Back to #${space.name}`} className="min-w-0 max-w-[12rem] shrink-0">
            {space.visibility === 'open' ? <Hash className="size-3.5 shrink-0" aria-hidden /> : <Lock className="size-3.5 shrink-0" aria-hidden />}
            <span className="truncate">{space.name}</span>
        </Button>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate text-base font-medium">Settings</span>
        {space.archived && <span className="text-sm text-muted-foreground">Archived</span>}
    </PaneHeader>
    if (!admin && !home) return <div className="spaces-surface flex min-h-0 flex-1 flex-col">
        {bar}
        <Page title="Space settings" width="narrow" description={<span role="status">Only organization admins can open settings.</span>}>
            <div><Button variant="outline" onClick={onBack}>Back to space</Button></div>
        </Page>
    </div>
    return <div className="spaces-surface flex min-h-0 flex-1 flex-col">
        {bar}
        <Tabs value={tab} onValueChange={(next) => { setTab(next as Tab); setQuery('') }} className="flex min-h-0 flex-1 flex-col">
        <Page title="Space settings" width="narrow" description={home ? <>Manage your Home: the agents you work with here, and the apps your Rowboat can use. Your Rowboat’s own switches are in your profile.</> : <>Manage {space.name}, the people and agents who work here, and the apps that post here.</>}
            toolbar={<>
            <TabsList aria-label="Space settings sections">{tabs.map(t => <TabsTrigger key={t.id} value={t.id} count={t.count}>{t.label}</TabsTrigger>)}</TabsList>
            </>}>
            <TabsContent value="imports"><><SlackSuggestionQueue key={org.id} orgId={org.id} /><SlackImportPreviewPanel orgId={org.id} /></></TabsContent>
            <TabsContent value="general"><div className="space-y-8 py-7"><form onSubmit={e => {e.preventDefault();if(!space.isDefault && name.trim() && writable) void perform(() => window.ipc.invoke('spaces:renameSpace',{orgId:org.id,spaceId:space.id,name:name.trim()}),'Space renamed')}}>
                <SectionTitle>Space details</SectionTitle><p className="mt-1 text-base text-muted-foreground">Give this space a name people recognize.</p><label htmlFor="settings-space-name" className="mt-6 mb-2 block text-base">Space name</label><Input id="settings-space-name" className="max-w-lg" value={name} onChange={e => setName(e.target.value)} required maxLength={100} disabled={space.isDefault || !writable || busy} /><div className="mt-5 flex gap-2"><Button type="submit" disabled={space.isDefault || !writable || busy || !name.trim() || name.trim() === space.name}>Save changes</Button><Button type="button" variant="outline" disabled={busy || name === space.name} onClick={() => setName(space.name)}>Discard</Button></div>
            </form>
            <section className="border-t border-border pt-7">
                <SectionTitle>Visibility</SectionTitle>
                <p className="my-2 text-base text-muted-foreground">{space.isDefault ? 'Everyone joins general when they join the organization.' : space.visibility === 'open' ? 'Anyone in the organization can browse and join.' : 'Only space members can read this space.'}</p>
                {!space.isDefault && <Button variant="outline" disabled={!writable || busy} onClick={() => setEditingVisibility(true)}>Make {space.visibility === 'open' ? 'private' : 'open'}</Button>}
                <SpaceVisibilityDialog orgId={org.id} orgName={org.name} space={space} open={editingVisibility} onOpenChange={setEditingVisibility} />
            </section>
            {/* Spaces that report to spaces (2026-12-18, "channel agents joining other channels"; harbor spec §5): one optional setting, an org admin's. */}
            {space.kind === 'shared' && <section className="border-t border-border pt-7">
                <SectionTitle id="space-reports-to">Reports to</SectionTitle>
                <p className="my-2 max-w-xl text-base text-muted-foreground">{space.reportsTo
                    ? <>This space reports to <span className="font-medium text-foreground">{above ? above.name : 'a space you are not in'}</span>.{' '}
                        {space.agentId ? `${names.get(space.agentId) ?? 'Its agent'} is a visitor there: it posts what this space finished, and mentions ${reportsTo ? (names.get(reportsTo) ?? aboveMembers.find(m => m.id === reportsTo)?.displayName ?? 'the agent there') : 'no agent, since none hears reports there'} when it needs something.` : 'This space has no agent of its own, so nothing is reported from it.'}{' '}
                        As a visitor it is there to report and to answer, and does its own work in this space. No agent from {above ? above.name : 'that space'} joins this one.</>
                    : 'Optional. Pick a space, and this space’s agent joins it as a visitor: it posts its updates there and asks that space’s agent for what it needs. As a visitor it is there to report and to answer, and does its own work here. No agent from that space joins this one.'}</p>
                <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect aria-labelledby="space-reports-to" className="max-w-xs" value={space.reportsTo?.spaceId ?? ''} disabled={!writable || busy}
                        onChange={e => {
                            const id = e.target.value
                            if (id === (space.reportsTo?.spaceId ?? '')) return
                            if (id === '') return setConfirmation({ title: 'Stop reporting?', description: `${space.name} will report to no space. Its agent leaves the space it reported to; the messages it posted there stay.`, confirmLabel: 'Stop reporting', done: `${space.name} reports to no space`, run: () => setReportsTo(null) })
                            const to = org.spaces.find(s => s.id === id)
                            setConfirmation({ title: `Report to ${to?.name ?? 'this space'}?`, description: `The agent of ${space.name} joins ${to?.name ?? 'that space'} as a visitor, and will be able to read everything there. No agent from ${to?.name ?? 'that space'} joins ${space.name}.`, confirmLabel: 'Report to it', done: `${space.name} now reports to ${to?.name ?? 'it'}`, run: () => setReportsTo(id) })
                        }}>
                        <option value="">No space</option>
                        {space.reportsTo && !above && <option value={space.reportsTo.spaceId}>A space you are not in</option>}
                        {reportsToChoices(org.spaces, space).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </NativeSelect>
                    {space.reportsTo && above && <MemberPicker orgId={org.id} members={reportsToAgentChoices(aboveMembers)} value={space.reportsTo.agent && reportsTo === space.reportsTo.agent ? space.reportsTo.agent : undefined} label="Agent to report to"
                        placeholder={above.agentId ? `${aboveMembers.find(m => m.id === above.agentId)?.displayName ?? 'Its own agent'} (default)` : 'Its own agent (default)'} clearLabel="Its own agent (default)" searchLabel={`Search agents in ${above.name}`} disabled={!writable || busy}
                        onChange={(id) => { if (id !== space.reportsTo?.agent) void perform(() => setReportsTo(above.id, id), id ? 'Reports go to the agent you picked' : 'Reports go to that space’s own agent') }} />}
                </div>
                {below.length > 0 && <p className="mt-4 text-base text-muted-foreground">Reporting to this space: <span className="text-foreground">{below.map(s => s.name).join(', ')}</span>. {space.agentId ? `${below.length === 1 ? 'Its agent posts its' : 'Their agents post their'} updates here, so ask ${names.get(space.agentId) ?? 'this space’s agent'} how the work stands.` : ''}</p>}
            </section>}<section className="border-t border-border pt-7"><SectionTitle>Space link</SectionTitle><p className="mt-1 mb-4 text-base text-muted-foreground">A direct link for people who already have access.</p><Button variant="outline" onClick={() => void copySpacesLink(spaces.spaceUrl(org.address,space.id))}>Copy space link</Button></section>
            {/* The space's own agent (2026-12-02, harbor spec §8 The space agent): an org admin's switch; it bills to whoever turns it on, so it says so. */}
            <section className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-7"><div className="max-w-xl"><SectionTitle id="space-agent-setting">Space agent</SectionTitle><p className="mt-1 text-base text-muted-foreground">An agent for this space that anyone here can mention. It reads the space’s threads, files and connected apps, keeps notes and task lists in its files, works with the other agents here and can set up new ones. Rowboat runs it, on your account: you own it and its use bills to you. Turning it off deletes it.</p>{space.agentId ? <p className="mt-2 text-base">{members.find(m => m.id === space.agentId)?.displayName ?? 'The space agent'} is on. Rename it from Agent settings.</p>
                    : <><label htmlFor="space-agent-name" className="mt-4 mb-2 block text-base">Name</label><Input id="space-agent-name" className="max-w-sm" value={agentName} onChange={e => setAgentName(e.target.value)} placeholder={defaultSpaceAgentName(space.name)} maxLength={128} disabled={busy || !writable} /><p className="mt-1 text-sm text-muted-foreground">Left blank, it is named after the space and follows its renames.</p></>}</div>
                <div className="flex flex-col items-end gap-4"><Switch aria-labelledby="space-agent-setting" checked={space.agentId !== undefined} disabled={busy || (!space.agentId && !writable)} onCheckedChange={(enabled) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled,...(enabled && agentName.trim() ? { name: agentName.trim() } : {})}), enabled ? 'Space agent turned on' : 'Space agent turned off')} /></div>
                {/* Runs the space (Arjun, 2026-12-21: "every channel should have the channel agent on by default, and maybe the switch is more about
                    whether it should be proactive or not"): the switch is the space's autonomy (harbor spec §5) with its own agent as DRI, so the
                    words autonomous and DRI leave the settings. On, Harbor invokes it for what is asked of no one. It was labelled Proactive until
                    2026-12-24, when that name went to the switch below it (Arjun: "next to let the agent run the space, add a toggle called proactive"). */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-runs" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">Runs the space.</span> It picks up messages and tasks that aren’t addressed to anyone, and follows tasks through as they finish or get stuck. Off, it replies only when mentioned.{space.autonomous && space.dri !== space.agentId && <> {space.dri ? `${names.get(space.dri) ?? 'Another agent'} picks them up now; turning this on hands that to this space’s agent.` : 'The agent that picked them up left this space.'}</>}</p>
                    <Switch aria-labelledby="space-agent-runs" checked={space.autonomous === true && space.dri === space.agentId} disabled={busy || !writable}
                        onCheckedChange={(on) => void perform(() => setAutonomy(org.id, space.id, on ? space.agentId! : null), on ? 'The space agent runs the space' : 'The space agent replies only when mentioned')} /></div>}
                {/* Proactive (2026-12-24, "Home" in rowboat, Arjun: "add a toggle called proactive, use that to enable the 15 minute thing"; harbor
                    Space.agentProactive, spec §8 The space agent): off by default, an org admin's as the agent's switch is, since each look bills to its owner. */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-proactive" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">Proactive.</span> Fifteen minutes after something new is said here, it reads what changed and steps in where something needs it: a question nobody picked up, a task that is stuck. Quiet when nothing does. Each look uses the agent, so it bills like any reply. Off, it never looks in on its own.</p>
                    <Switch aria-labelledby="space-agent-proactive" checked={space.agentProactive === true} disabled={busy || !writable} onCheckedChange={(proactive) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled:true,proactive}), proactive ? 'The space agent is proactive' : 'The space agent no longer looks in on its own')} /></div>}
                {/* Another agent picks up what is asked of no one, and this space has no agent of its own to hand that to: it can still be stopped. */}
                {!space.agentId && space.autonomous && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p className="max-w-xl text-base text-muted-foreground">{space.dri ? `${names.get(space.dri) ?? 'An agent'} picks up messages and tasks that aren’t addressed to anyone here.` : 'The agent that picked up messages and tasks addressed to no one left this space.'}</p>
                    <Button variant="outline" disabled={!writable || busy} onClick={() => void perform(() => setAutonomy(org.id, space.id, null), 'Nothing here picks up unaddressed messages now')}>Stop</Button></div>}
                {/* Who may ask it outside this space (2026-12-19, harbor Space.agentHomeOnly): it bills to whoever turned it on. */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-home-only" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">Only this space’s people can ask it elsewhere.</span> When it is added to another space, or reports to one, only its owner, the members of {space.name} and the agent it reports to can ask it for something there. Off, anyone in a space it is in can.</p>
                    <Switch aria-labelledby="space-agent-home-only" checked={space.agentHomeOnly === true} disabled={busy || !writable} onCheckedChange={(homeOnly) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled:true,homeOnly}), homeOnly ? 'Only this space’s people can ask it elsewhere' : 'Anyone in a space it is in can ask it')} /></div>}</section>
            {/* The space graph (2026-11-12, harbor spec §8 Space graph): the space's call, so an admin's switch, and it says what turning it on sends. */}
            <section className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-7"><div className="max-w-xl"><SectionTitle id="space-graph-setting">Knowledge graph</SectionTitle><p className="mt-1 text-base text-muted-foreground">A map of what this space’s threads are about, for people to look through and for agents to ask. While it is on, this space’s messages are sent to Jev, a decision model from TypeSafe, to be classified. Turning it off deletes the map.</p></div>
                <Switch aria-labelledby="space-graph-setting" checked={space.graph === true} disabled={busy} onCheckedChange={(enabled) => void perform(() => window.ipc.invoke('spaces:setSpaceGraph',{orgId:org.id,spaceId:space.id,enabled}), enabled ? 'Knowledge graph turned on' : 'Knowledge graph turned off')} /></section></div></TabsContent>
            {(['people', 'agents'] as const).map((t) => <TabsContent key={t} value={t}><section className="py-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><SectionTitle>{tab === 'people' ? 'People' : 'Agents'}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tab === 'people' ? 'Manage membership and who can administer this space.' : 'Manage the agents here and who can ask them to work.'}</p></div><div className="flex flex-wrap gap-2">{tab === 'agents' && <Button variant="outline" disabled={!writable} onClick={() => setAgentDialog({ name: 'choose' })}>Connect an agent</Button>}<Button disabled={!writable} onClick={() => setAdding(true)}>{tab === 'people' ? 'Add people' : 'Add agents'}</Button></div></div>
                <SearchField aria-label={`Search ${tab}`} placeholder={`Search ${tab}…`} value={query} onChange={e => setQuery(e.target.value)} onClear={() => setQuery('')} className="mt-6 max-w-sm" /><p className="mt-4 text-sm text-muted-foreground">{tab === 'people' ? 'Only admins can change roles or remove members. The organization must keep at least one admin.' : 'Open Agent settings to manage an agent using its existing controls.'}</p>
                <div className="mt-3 divide-y divide-border">{roster.map(m => <div key={m.id} className="flex flex-wrap items-center gap-3 py-5"><MemberAvatar id={m.id} name={m.displayName} size="xl" agent={m.kind === 'agent'} agentKind={m.agentKind} avatarUrl={m.avatarUrl} /><div className="min-w-0 flex-1 basis-40"><div className="truncate text-base font-medium">{m.displayName}{m.id === org.memberId && <span className="text-muted-foreground"> (you)</span>}</div><p className="mt-1 text-sm text-muted-foreground">{m.kind === 'agent' ? (visitingFrom(m, space, org.spaces) !== undefined ? (visitingFrom(m, space, org.spaces)?.reportsTo?.spaceId === space.id ? `The agent of ${visitingFrom(m, space, org.spaces)?.name}, which reports to this space` : `The agent of ${visitingFrom(m, space, org.spaces)?.name ?? 'another space'}, added here as a member`) : `Owned by ${members.find(p => p.id === m.ownerId)?.displayName ?? 'another member'}`) : m.role === 'admin' ? 'Organization admin' : m.guest ? 'Guest' : 'Member'}</p></div>
                    {m.kind === 'agent' ? <Button variant="outline" size="sm" onClick={() => setAgentDialog({ name: 'agent', agentId: m.id })}>Agent settings</Button>
                    : <NativeSelect size="sm" aria-label={`Role for ${m.displayName}`} value={m.guest ? 'guest' : m.role} disabled={busy || !writable || !admin || (m.role === 'admin' && adminCount === 1)} onChange={e => {
                        // Guest is a third standing in the same list (harbor spec §4 Guests, 2026-12-10). It never
                        // meets admin in one step, so each of those two options is off for the other.
                        const next = e.target.value as 'admin' | 'member' | 'guest'
                        if (next === 'guest' || m.guest) {
                            const guest = next === 'guest'
                            setConfirmation({title: guest ? `Make ${m.displayName} a guest?` : `Make ${m.displayName} a full member?`, description: guest ? 'They keep the spaces they are in, and stop seeing the rest of the organization: its other spaces and people.' : 'They can browse open spaces and see everyone in the organization.', confirmLabel: guest ? 'Make guest' : 'Make full member', done: `${m.displayName} is now ${guest ? 'a guest' : 'a full member'}`, run: () => window.ipc.invoke('spaces:setMemberGuest', {orgId: org.id, memberId: m.id, guest})})
                            return
                        }
                        const role = next
                        setConfirmation({title:`Make ${m.displayName} ${role === 'admin' ? 'an admin' : 'a member'}?`,description:'This changes their role across the organization.',confirmLabel: role === 'admin' ? 'Make admin' : 'Make member',done:`${m.displayName} is now ${role === 'admin' ? 'an admin' : 'a member'}`,run:() => window.ipc.invoke('spaces:setMemberRole',{orgId:org.id,memberId:m.id,role})})}}><option value="member">Member</option><option value="admin" disabled={m.guest === true}>Admin</option><option value="guest" disabled={m.role === 'admin'}>Guest</option></NativeSelect>}
                    {m.kind !== 'agent' && <Button variant="destructive-ghost" size="sm" disabled={busy || !writable || !admin || m.id === org.memberId} onClick={() => setConfirmation({title:`Remove ${m.displayName} from ${space.name}?`,description:'They leave this space. Their existing messages stay.',confirmLabel:'Remove',destructive:true,done:`Removed ${m.displayName} from ${space.name}`,run:() => window.ipc.invoke('spaces:removeMember',{orgId:org.id,spaceId:space.id,memberId:m.id})})}>Remove</Button>}
                </div>)}{roster.length === 0 && <EmptyState title={query ? 'No matches' : `No ${tab} in this space`} />}</div>
            </section></TabsContent>)}
            {/* Connections (2026-11-28, harbor spec §8 Space connections): the apps that post into this space. Settings is not offered on a DM, which has none. */}
            <TabsContent value="connections"><SpaceConnectionsPanel key={space.id} org={org} space={space} names={names} writable={writable} home={home} /></TabsContent>
            {slackAvailable && <TabsContent value="slack"><SlackChannelPanel key={space.id} org={org} space={space} names={names} writable={writable} /></TabsContent>}
            <TabsContent value="actions"><section className="divide-y divide-border py-3"><div className="flex flex-wrap items-center justify-between gap-4 py-6"><div><SectionTitle>{space.archived ? 'Restore this space' : 'Archive this space'}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{space.archived ? 'Allow members to work here again.' : 'Keep the history and close the space to new work.'}</p></div><Button variant="outline" disabled={!admin || busy || space.isDefault} onClick={() => space.archived ? void perform(() => window.ipc.invoke('spaces:unarchiveSpace',{orgId:org.id,spaceId:space.id}),'Space restored') : setArchiveOpen(true)}>{space.archived ? 'Restore space' : 'Archive space'}</Button></div><div className="flex flex-wrap items-center justify-between gap-4 py-6"><div><SectionTitle tone="destructive">Delete this space</SectionTitle><p className="mt-1 text-base text-muted-foreground">Permanently delete the space and its contents.</p></div><Button variant="destructive" disabled={!admin || busy || space.isDefault} onClick={() => setDeleteOpen(true)}>Delete space</Button></div>{!admin && <p className="py-4 text-sm text-muted-foreground">Only an org admin can manage these actions.</p>}</section></TabsContent>
        </Page>
        </Tabs>
        <AddMembersDialog kind={tab === 'agents' ? 'agents' : 'people'} org={org} space={space} members={members} open={adding} onOpenChange={setAdding} />
        {agentDialog && <AgentsDialog org={org} open start={agentDialog} onOpenChange={open => { if (!open) setAgentDialog(null) }} />}
        {admin && <><ArchiveSpaceDialog orgId={org.id} space={space} open={archiveOpen} onOpenChange={setArchiveOpen} /><DeleteSpaceDialog orgId={org.id} space={space} open={deleteOpen} onOpenChange={setDeleteOpen} /></>}
        <ConfirmDialog open={confirmation !== null} onOpenChange={open => { if (!open) setConfirmation(null) }}
            title={confirmation?.title ?? ''} description={confirmation?.description} confirmLabel={confirmation?.confirmLabel ?? 'Confirm'} destructive={confirmation?.destructive ?? false}
            onConfirm={async () => {
                if (!confirmation) return
                await confirmation.run()
                refreshMembers(org.id, space.id, { force: true })
                await refreshSpacesOrgs()
                toast.success(confirmation.done)
            }} />
    </div>
}
