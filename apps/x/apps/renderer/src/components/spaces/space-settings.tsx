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
import { memberLabel } from '@/lib/spaces-direct'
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
import { useI18n } from '@/i18n'

type Tab = 'imports' | 'general' | 'people' | 'agents' | 'connections' | 'slack' | 'actions'
// A change that asks first (the kit's ConfirmDialog, 2026-12-10): its answer is a verb, and what it says when done.
type Confirmation = { title: string; description: string; confirmLabel: string; destructive?: boolean; done: string; run: () => Promise<unknown> }

// 2026-11-12: Use Harbor's existing operations and live roster for space settings.
export function SpaceSettings({ org, space, members, onBack, onShowSidebar }: {
    org: OrgWithSpaces; space: spaces.Space; members: readonly spaces.Member[]; onBack: () => void; onShowSidebar: () => void
}) {
    const { t: tr } = useI18n()
    const [tab, setTab] = useState<Tab>('general')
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
        catch (error) { toast.error(error instanceof Error ? error.message : tr('spaceSettings.saveFailed')) }
        finally { setBusy(false) }
    }
    const tabs: {id: Tab; label: string; count?: number}[] = [{id:'general',label:tr('spaceSettings.tabGeneral')}, {id:'people',label:tr('sidebar.people'),count:people.length}, {id:'agents',label:tr('sidebar.agents'),count:agents.length}, {id:'connections',label:tr('members.connections'),...(connections ? {count:connections.length} : {})}, ...(slackAvailable ? [{id:'slack' as const,label:tr('spaceSettings.tabSlack')}] : []), {id:'imports',label:tr('spaceSettings.tabImports')}, {id:'actions',label:tr('spaceSettings.tabActions')}]
    const roster = (tab === 'agents' ? agents : people).filter(m => m.displayName.toLowerCase().includes(query.trim().toLowerCase())).sort((a,b) => a.displayName.localeCompare(b.displayName))
    // The bar every pane has, at its height (2026-12-10, "pages look the same"; it was
    // 59px beside the 56px space header), with the thread pane's way back: the space's
    // name, then where you are. Under it, the narrow page a form is.
    const bar = <PaneHeader as="header" className="gap-1.5 px-5">
        <IconButton size="lg" label={tr('spaceSettings.toggleSidebar')} onClick={onShowSidebar}><PanelLeft /></IconButton>
        <Button type="button" variant="ghost" size="sm" onClick={onBack} tooltip={tr('spaceSettings.backToSpaceTooltip', { name: space.name })} className="min-w-0 max-w-[12rem] shrink-0">
            {space.visibility === 'open' ? <Hash className="size-3.5 shrink-0" aria-hidden /> : <Lock className="size-3.5 shrink-0" aria-hidden />}
            <span className="truncate">{space.name}</span>
        </Button>
        <ChevronRight className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
        <span className="truncate text-base font-medium">{tr('spaceSettings.settings')}</span>
        {space.archived && <span className="text-sm text-muted-foreground">{tr('activity.tabArchived')}</span>}
    </PaneHeader>
    if (!admin) return <div className="spaces-surface flex min-h-0 flex-1 flex-col">
        {bar}
        <Page title={tr('spaceHeader.spaceSettings')} width="narrow" description={<span role="status">{tr('spaceSettings.onlyAdminsOpen')}</span>}>
            <div><Button variant="outline" onClick={onBack}>{tr('spaceSettings.backToSpace')}</Button></div>
        </Page>
    </div>
    return <div className="spaces-surface flex min-h-0 flex-1 flex-col">
        {bar}
        <Tabs value={tab} onValueChange={(next) => { setTab(next as Tab); setQuery('') }} className="flex min-h-0 flex-1 flex-col">
        <Page title={tr('spaceHeader.spaceSettings')} width="narrow" description={<>{tr('spaceSettings.pageDesc', { name: space.name })}</>}
            toolbar={<>
            <TabsList aria-label={tr('spaceSettings.sectionsAria')}>{tabs.map(t => <TabsTrigger key={t.id} value={t.id} count={t.count}>{t.label}</TabsTrigger>)}</TabsList>
            </>}>
            <TabsContent value="imports"><><SlackSuggestionQueue key={org.id} orgId={org.id} /><SlackImportPreviewPanel orgId={org.id} /></></TabsContent>
            <TabsContent value="general"><div className="space-y-8 py-7"><form onSubmit={e => {e.preventDefault();if(!space.isDefault && name.trim() && writable) void perform(() => window.ipc.invoke('spaces:renameSpace',{orgId:org.id,spaceId:space.id,name:name.trim()}),tr('spaceSettings.spaceRenamed'))}}>
                <SectionTitle>{tr('spaceSettings.spaceDetails')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tr('spaceSettings.spaceDetailsDesc')}</p><label htmlFor="settings-space-name" className="mt-6 mb-2 block text-base">{tr('spaceSettings.spaceName')}</label><Input id="settings-space-name" className="max-w-lg" value={name} onChange={e => setName(e.target.value)} required maxLength={100} disabled={space.isDefault || !writable || busy} /><div className="mt-5 flex gap-2"><Button type="submit" disabled={space.isDefault || !writable || busy || !name.trim() || name.trim() === space.name}>{tr('common.saveChanges')}</Button><Button type="button" variant="outline" disabled={busy || name === space.name} onClick={() => setName(space.name)}>{tr('common.discard')}</Button></div>
            </form>
            <section className="border-t border-border pt-7">
                <SectionTitle>{tr('newSpace.visibility')}</SectionTitle>
                <p className="my-2 text-base text-muted-foreground">{space.isDefault ? tr('spaceSettings.visDefault') : space.visibility === 'open' ? tr('spaceSettings.visOpen') : tr('spaceSettings.visPrivate')}</p>
                {!space.isDefault && <Button variant="outline" disabled={!writable || busy} onClick={() => setEditingVisibility(true)}>{space.visibility === 'open' ? tr('spaceAdmin.makePrivate') : tr('spaceAdmin.makeOpen')}</Button>}
                <SpaceVisibilityDialog orgId={org.id} orgName={org.name} space={space} open={editingVisibility} onOpenChange={setEditingVisibility} />
            </section>
            {/* Spaces that report to spaces (2026-12-18, "channel agents joining other channels"; harbor spec §5): one optional setting, an org admin's. */}
            {space.kind === 'shared' && <section className="border-t border-border pt-7">
                <SectionTitle id="space-reports-to">{tr('spaceSettings.reportsTo')}</SectionTitle>
                <p className="my-2 max-w-xl text-base text-muted-foreground">{space.reportsTo
                    ? <>{tr('spaceSettings.reportsToPrefix')}<span className="font-medium text-foreground">{above ? above.name : tr('spaceSettings.spaceNotIn')}</span>{' '}
                        {space.agentId ? tr('spaceSettings.reportsToVisitorAgent', { agent: names.get(space.agentId) ?? tr('spaceSettings.itsAgent'), target: reportsTo ? (names.get(reportsTo) ?? aboveMembers.find(m => m.id === reportsTo)?.displayName ?? tr('spaceSettings.theAgentThere')) : tr('spaceSettings.noAgentThere') }) : tr('spaceSettings.reportsToNoAgent')}{' '}
                        {tr('spaceSettings.reportsToVisitorTail', { above: above ? above.name : tr('spaceSettings.thatSpace') })}</>
                    : tr('spaceSettings.reportsToEmptyDesc')}</p>
                <div className="flex flex-wrap items-center gap-2">
                    <NativeSelect aria-labelledby="space-reports-to" className="max-w-xs" value={space.reportsTo?.spaceId ?? ''} disabled={!writable || busy}
                        onChange={e => {
                            const id = e.target.value
                            if (id === (space.reportsTo?.spaceId ?? '')) return
                            if (id === '') return setConfirmation({ title: tr('spaceSettings.stopReportingTitle'), description: tr('spaceSettings.stopReportingDesc', { name: space.name }), confirmLabel: tr('spaceSettings.stopReporting'), done: tr('spaceSettings.stopReportingDone', { name: space.name }), run: () => setReportsTo(null) })
                            const to = org.spaces.find(s => s.id === id)
                            setConfirmation({ title: tr('spaceSettings.reportToTitle', { target: to?.name ?? tr('spaceSettings.thisSpace') }), description: tr('spaceSettings.reportToDesc', { name: space.name, target: to?.name ?? tr('spaceSettings.thatSpace') }), confirmLabel: tr('spaceSettings.reportToConfirm'), done: tr('spaceSettings.reportToDone', { name: space.name, target: to?.name ?? tr('spaceSettings.thatSpace') }), run: () => setReportsTo(id) })
                        }}>
                        <option value="">{tr('spaceSettings.noSpaceOption')}</option>
                        {space.reportsTo && !above && <option value={space.reportsTo.spaceId}>{tr('spaceSettings.spaceNotInOption')}</option>}
                        {reportsToChoices(org.spaces, space).map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </NativeSelect>
                    {space.reportsTo && above && <MemberPicker orgId={org.id} members={reportsToAgentChoices(aboveMembers)} value={space.reportsTo.agent && reportsTo === space.reportsTo.agent ? space.reportsTo.agent : undefined} label={tr('spaceSettings.agentToReportTo')}
                        placeholder={above.agentId ? tr('spaceSettings.agentDefaultSuffix', { name: aboveMembers.find(m => m.id === above.agentId)?.displayName ?? tr('spaceSettings.itsAgent') }) : tr('spaceSettings.itsOwnAgentDefault')} clearLabel={tr('spaceSettings.itsOwnAgentDefault')} searchLabel={tr('spaceSettings.searchAgentsIn', { space: above.name })} disabled={!writable || busy}
                        onChange={(id) => { if (id !== space.reportsTo?.agent) void perform(() => setReportsTo(above.id, id), id ? tr('spaceSettings.reportsToPicked') : tr('spaceSettings.reportsToOwnAgent')) }} />}
                </div>
                {below.length > 0 && <p className="mt-4 text-base text-muted-foreground">{tr('spaceSettings.reportingHerePrefix')}<span className="text-foreground">{below.map(s => s.name).join(', ')}</span>. {space.agentId ? tr('spaceSettings.reportingHereAgentNote', { agent: names.get(space.agentId) ?? tr('spaceSettings.thisSpaceAgent') }) : ''}</p>}
            </section>}<section className="border-t border-border pt-7"><SectionTitle>{tr('spaceSettings.spaceLink')}</SectionTitle><p className="mt-1 mb-4 text-base text-muted-foreground">{tr('spaceSettings.spaceLinkDesc')}</p><Button variant="outline" onClick={() => void copySpacesLink(spaces.spaceUrl(org.address,space.id))}>{tr('spaceHeader.copySpaceLink')}</Button></section>
            {/* The space's own agent (2026-12-02, harbor spec §8 The space agent): an org admin's switch; it bills to whoever turns it on, so it says so. */}
            <section className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-7"><div className="max-w-xl"><SectionTitle id="space-agent-setting">{tr('spaceSettings.spaceAgent')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tr('spaceSettings.spaceAgentDesc')}</p>{space.agentId ? <p className="mt-2 text-base">{tr('spaceSettings.spaceAgentOnNote', { name: members.find(m => m.id === space.agentId)?.displayName ?? tr('spaceSettings.theSpaceAgent') })}</p>
                    : <><label htmlFor="space-agent-name" className="mt-4 mb-2 block text-base">{tr('newSpace.nameLabel')}</label><Input id="space-agent-name" className="max-w-sm" value={agentName} onChange={e => setAgentName(e.target.value)} placeholder={defaultSpaceAgentName(space.name)} maxLength={128} disabled={busy || !writable} /><p className="mt-1 text-sm text-muted-foreground">{tr('spaceSettings.spaceAgentNameHint')}</p></>}</div>
                <div className="flex flex-col items-end gap-4"><Switch aria-labelledby="space-agent-setting" checked={space.agentId !== undefined} disabled={busy || (!space.agentId && !writable)} onCheckedChange={(enabled) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled,...(enabled && agentName.trim() ? { name: agentName.trim() } : {})}), enabled ? tr('spaceSettings.spaceAgentTurnedOn') : tr('spaceSettings.spaceAgentTurnedOff'))} /></div>
                {/* Runs the space (Arjun, 2026-12-21: "every channel should have the channel agent on by default, and maybe the switch is more about
                    whether it should be proactive or not"): the switch is the space's autonomy (harbor spec §5) with its own agent as DRI, so the
                    words autonomous and DRI leave the settings. On, Harbor invokes it for what is asked of no one. It was labelled Proactive until
                    2026-12-24, when that name went to the switch below it (Arjun: "next to let the agent run the space, add a toggle called proactive"). */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-runs" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">{tr('spaceSettings.runsTheSpace')}</span>{tr('spaceSettings.runsTheSpaceDesc')}{space.autonomous && space.dri !== space.agentId && <> {space.dri ? tr('spaceSettings.otherAgentHandsOver', { name: names.get(space.dri) ?? tr('spaceSettings.anotherAgent') }) : tr('spaceSettings.prevDriLeft')}</>}</p>
                    <Switch aria-labelledby="space-agent-runs" checked={space.autonomous === true && space.dri === space.agentId} disabled={busy || !writable}
                        onCheckedChange={(on) => void perform(() => setAutonomy(org.id, space.id, on ? space.agentId! : null), on ? tr('spaceSettings.runsOnToast') : tr('spaceSettings.runsOffToast'))} /></div>}
                {/* Proactive (2026-12-24, "Home" in rowboat, Arjun: "add a toggle called proactive, use that to enable the 15 minute thing"; harbor
                    Space.agentProactive, spec §8 The space agent): off by default, an org admin's as the agent's switch is, since each look bills to its owner. */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-proactive" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">{tr('spaceSettings.proactive')}</span>{tr('spaceSettings.proactiveDesc')}</p>
                    <Switch aria-labelledby="space-agent-proactive" checked={space.agentProactive === true} disabled={busy || !writable} onCheckedChange={(proactive) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled:true,proactive}), proactive ? tr('spaceSettings.proactiveOnToast') : tr('spaceSettings.proactiveOffToast'))} /></div>}
                {/* Another agent picks up what is asked of no one, and this space has no agent of its own to hand that to: it can still be stopped. */}
                {!space.agentId && space.autonomous && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p className="max-w-xl text-base text-muted-foreground">{space.dri ? tr('spaceSettings.otherDriPicksUp', { name: names.get(space.dri) ?? tr('spaceSettings.anAgent') }) : tr('spaceSettings.otherDriLeft')}</p>
                    <Button variant="outline" disabled={!writable || busy} onClick={() => void perform(() => setAutonomy(org.id, space.id, null), tr('spaceSettings.stoppedAutoToast'))}>{tr('common.stop')}</Button></div>}
                {/* Who may ask it outside this space (2026-12-19, harbor Space.agentHomeOnly): it bills to whoever turned it on. */}
                {space.agentId && <div className="flex w-full flex-wrap items-center justify-between gap-4"><p id="space-agent-home-only" className="max-w-xl text-base text-muted-foreground"><span className="text-foreground">{tr('spaceSettings.homeOnlyTitle')}</span>{tr('spaceSettings.homeOnlyDesc', { name: space.name })}</p>
                    <Switch aria-labelledby="space-agent-home-only" checked={space.agentHomeOnly === true} disabled={busy || !writable} onCheckedChange={(homeOnly) => void perform(() => window.ipc.invoke('spaces:setSpaceAgent',{orgId:org.id,spaceId:space.id,enabled:true,homeOnly}), homeOnly ? tr('spaceSettings.homeOnlyOnToast') : tr('spaceSettings.homeOnlyOffToast'))} /></div>}</section>
            {/* The space graph (2026-11-12, harbor spec §8 Space graph): the space's call, so an admin's switch, and it says what turning it on sends. */}
            <section className="flex flex-wrap items-center justify-between gap-4 border-t border-border pt-7"><div className="max-w-xl"><SectionTitle id="space-graph-setting">{tr('spaceSettings.knowledgeGraph')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tr('spaceSettings.knowledgeGraphDesc')}</p></div>
                <Switch aria-labelledby="space-graph-setting" checked={space.graph === true} disabled={busy} onCheckedChange={(enabled) => void perform(() => window.ipc.invoke('spaces:setSpaceGraph',{orgId:org.id,spaceId:space.id,enabled}), enabled ? tr('spaceSettings.graphOnToast') : tr('spaceSettings.graphOffToast'))} /></section></div></TabsContent>
            {(['people', 'agents'] as const).map((t) => <TabsContent key={t} value={t}><section className="py-7"><div className="flex flex-wrap items-start justify-between gap-4"><div><SectionTitle>{tab === 'people' ? tr('sidebar.people') : tr('sidebar.agents')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tab === 'people' ? tr('spaceSettings.peopleDesc') : tr('spaceSettings.agentsDesc')}</p></div><div className="flex flex-wrap gap-2">{tab === 'agents' && <Button variant="outline" disabled={!writable} onClick={() => setAgentDialog({ name: 'choose' })}>{tr('spaceSettings.connectAgent')}</Button>}<Button disabled={!writable} onClick={() => setAdding(true)}>{tab === 'people' ? tr('emptySpace.addPeople') : tr('spaceSettings.addAgents')}</Button></div></div>
                <SearchField aria-label={tab === 'people' ? tr('spaceSettings.searchPeople') : tr('spaceSettings.searchAgents')} placeholder={tab === 'people' ? tr('spaceSettings.searchPeople') : tr('spaceSettings.searchAgents')} value={query} onChange={e => setQuery(e.target.value)} onClear={() => setQuery('')} className="mt-6 max-w-sm" /><p className="mt-4 text-sm text-muted-foreground">{tab === 'people' ? tr('spaceSettings.peopleAdminHint') : tr('spaceSettings.agentsManageHint')}</p>
                <div className="mt-3 divide-y divide-border">{roster.map(m => <div key={m.id} className="flex flex-wrap items-center gap-3 py-5"><MemberAvatar id={m.id} name={m.displayName} size="xl" agent={m.kind === 'agent'} agentKind={m.agentKind} avatarUrl={m.avatarUrl} /><div className="min-w-0 flex-1 basis-40"><div className="truncate text-base font-medium">{m.displayName}{m.id === org.memberId && <span className="text-muted-foreground">{tr('common.youSuffix')}</span>}</div><p className="mt-1 text-sm text-muted-foreground">{m.kind === 'agent' ? (visitingFrom(m, space, org.spaces) !== undefined ? (visitingFrom(m, space, org.spaces)?.reportsTo?.spaceId === space.id ? tr('spaceSettings.agentReportsHere', { space: visitingFrom(m, space, org.spaces)?.name ?? tr('spaceSettings.anotherSpace') }) : tr('spaceSettings.agentAddedFrom', { space: visitingFrom(m, space, org.spaces)?.name ?? tr('spaceSettings.anotherSpace') })) : tr('spaceSettings.ownedBy', { name: members.find(p => p.id === m.ownerId)?.displayName ?? tr('spaceSettings.anotherMember') })) : m.role === 'admin' ? tr('role.orgAdmin') : m.guest ? tr('role.guest') : tr('role.member')}</p></div>
                    {m.kind === 'agent' ? <Button variant="outline" size="sm" onClick={() => setAgentDialog({ name: 'agent', agentId: m.id })}>{tr('spaceSettings.agentSettings')}</Button>
                    : <NativeSelect size="sm" aria-label={tr('spaceSettings.roleFor', { name: m.displayName })} value={m.guest ? 'guest' : m.role} disabled={busy || !writable || !admin || (m.role === 'admin' && adminCount === 1)} onChange={e => {
                        // Guest is a third standing in the same list (harbor spec §4 Guests, 2026-12-10). It never
                        // meets admin in one step, so each of those two options is off for the other.
                        const next = e.target.value as 'admin' | 'member' | 'guest'
                        if (next === 'guest' || m.guest) {
                            const guest = next === 'guest'
                            setConfirmation({title: guest ? tr('spaceSettings.makeGuestTitle', { name: m.displayName }) : tr('spaceSettings.makeFullMemberTitle', { name: m.displayName }), description: guest ? tr('spaceSettings.makeGuestDesc') : tr('spaceSettings.makeFullMemberDesc'), confirmLabel: guest ? tr('memberAdmin.makeGuest') : tr('memberAdmin.makeFullMember'), done: guest ? tr('memberAdmin.nowGuest', { name: m.displayName }) : tr('memberAdmin.nowFullMember', { name: m.displayName }), run: () => window.ipc.invoke('spaces:setMemberGuest', {orgId: org.id, memberId: m.id, guest})})
                            return
                        }
                        const role = next
                        setConfirmation({title: role === 'admin' ? tr('spaceSettings.makeAdminTitle', { name: m.displayName }) : tr('spaceSettings.makeMemberTitle', { name: m.displayName }),description: tr('spaceSettings.changeOrgRoleDesc'),confirmLabel: role === 'admin' ? tr('memberAdmin.makeAdmin') : tr('memberAdmin.makeMember'),done: role === 'admin' ? tr('memberAdmin.nowAdmin', { name: m.displayName }) : tr('memberAdmin.nowMember', { name: m.displayName }),run:() => window.ipc.invoke('spaces:setMemberRole',{orgId:org.id,memberId:m.id,role})})}}><option value="member">{tr('role.member')}</option><option value="admin" disabled={m.guest === true}>{tr('role.admin')}</option><option value="guest" disabled={m.role === 'admin'}>{tr('role.guest')}</option></NativeSelect>}
                    {m.kind !== 'agent' && <Button variant="destructive-ghost" size="sm" disabled={busy || !writable || !admin || m.id === org.memberId} onClick={() => setConfirmation({title: tr('memberAdmin.removeFromTargetTitle', { name: m.displayName, target: space.name }),description: tr('spaceSettings.removeMemberDesc'),confirmLabel: tr('common.remove'),destructive:true,done: tr('memberAdmin.removedFromTarget', { name: m.displayName, target: space.name }),run:() => window.ipc.invoke('spaces:removeMember',{orgId:org.id,spaceId:space.id,memberId:m.id})})}>{tr('common.remove')}</Button>}
                </div>)}{roster.length === 0 && <EmptyState title={query ? tr('common.noMatches') : tab === 'people' ? tr('members.noPeople') : tr('members.noAgents')} />}</div>
            </section></TabsContent>)}
            {/* Connections (2026-11-28, harbor spec §8 Space connections): the apps that post into this space. Settings is not offered on a DM, which has none. */}
            <TabsContent value="connections"><SpaceConnectionsPanel key={space.id} org={org} space={space} names={names} writable={writable} /></TabsContent>
            {slackAvailable && <TabsContent value="slack"><SlackChannelPanel key={space.id} org={org} space={space} names={names} writable={writable} /></TabsContent>}
            <TabsContent value="actions"><section className="divide-y divide-border py-3"><div className="flex flex-wrap items-center justify-between gap-4 py-6"><div><SectionTitle>{space.archived ? tr('spaceSettings.restoreThisSpace') : tr('spaceSettings.archiveThisSpace')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{space.archived ? tr('spaceSettings.restoreSpaceDesc') : tr('spaceSettings.archiveSpaceDesc')}</p></div><Button variant="outline" disabled={!admin || busy || space.isDefault} onClick={() => space.archived ? void perform(() => window.ipc.invoke('spaces:unarchiveSpace',{orgId:org.id,spaceId:space.id}),tr('spaceSettings.spaceRestored')) : setArchiveOpen(true)}>{space.archived ? tr('spaceSettings.restoreSpace') : tr('spaceSettings.archiveSpace')}</Button></div><div className="flex flex-wrap items-center justify-between gap-4 py-6"><div><SectionTitle tone="destructive">{tr('spaceSettings.deleteThisSpace')}</SectionTitle><p className="mt-1 text-base text-muted-foreground">{tr('spaceSettings.deleteSpaceDesc')}</p></div><Button variant="destructive" disabled={!admin || busy || space.isDefault} onClick={() => setDeleteOpen(true)}>{tr('spaceAdmin.deleteSpace')}</Button></div>{!admin && <p className="py-4 text-sm text-muted-foreground">{tr('spaceSettings.onlyAdminActions')}</p>}</section></TabsContent>
        </Page>
        </Tabs>
        <AddMembersDialog kind={tab === 'agents' ? 'agents' : 'people'} org={org} space={space} members={members} open={adding} onOpenChange={setAdding} />
        {agentDialog && <AgentsDialog org={org} open start={agentDialog} onOpenChange={open => { if (!open) setAgentDialog(null) }} />}
        {admin && <><ArchiveSpaceDialog orgId={org.id} space={space} open={archiveOpen} onOpenChange={setArchiveOpen} /><DeleteSpaceDialog orgId={org.id} space={space} open={deleteOpen} onOpenChange={setDeleteOpen} /></>}
        <ConfirmDialog open={confirmation !== null} onOpenChange={open => { if (!open) setConfirmation(null) }}
            title={confirmation?.title ?? ''} description={confirmation?.description} confirmLabel={confirmation?.confirmLabel ?? tr('common.confirm')} destructive={confirmation?.destructive ?? false}
            onConfirm={async () => {
                if (!confirmation) return
                await confirmation.run()
                refreshMembers(org.id, space.id, { force: true })
                await refreshSpacesOrgs()
                toast.success(confirmation.done)
            }} />
    </div>
}
