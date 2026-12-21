import { useMemo, useState } from 'react'
import type { spaces } from '@x/shared'
import { Page } from '@/components/kit/page'
import { SettingsRow, SettingsSection } from '@/components/kit/settings'
import { Segmented } from '@/components/kit/segmented'
import { Switch } from '@/components/kit/switch'
import { Button } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { toast } from '@/components/kit/toast'
import { useOrgRoster } from '@/hooks/use-space-members'
import { updateOrgSettings, useOrgSettings } from '@/hooks/use-org-settings'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { parseDomains } from '@/lib/spaces-org-settings'
import { OrgLogoDialog } from './org-logo-dialog'
import { OrgModelKeyDialog } from './org-model-key-dialog'

// The org's settings on one page (2026-12-21, Arjun in rowboat: "can you
// create a setting page for the org with all this"): every org-wide choice an
// admin makes. Before this, who could invite, the logo and the OpenRouter key
// were three items in the server menu, and the rest were not choices at all
// (harbor OrgSettings). Any member may open it and read it; only an admin's
// controls are live, since Harbor refuses anyone else.

const WHO: ReadonlyArray<{ value: spaces.OrgSettings['invitePolicy']; label: string }> = [
    { value: 'members', label: 'Everyone' },
    { value: 'admins', label: 'Admins only' },
]

export function OrgSettingsView({ org }: { org: OrgWithSpaces }) {
    const settings = useOrgSettings(org.id)
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const isAdmin = roster.find((m) => m.id === org.memberId)?.role === 'admin'
    const [busy, setBusy] = useState(false)
    const [domains, setDomains] = useState<string>()
    const [logoOpen, setLogoOpen] = useState(false)
    const [modelKeyOpen, setModelKeyOpen] = useState(false)
    const [agentBusy, setAgentBusy] = useState<string>()

    const change = (patch: spaces.UpdateOrgSettings, done?: string) => {
        setBusy(true)
        updateOrgSettings(org.id, patch)
            .then(() => { if (done) toast.success(done) })
            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not change the setting'))
            .finally(() => setBusy(false))
    }
    const domainText = domains ?? settings.allowedEmailDomains.join(', ')
    const domainsChanged = domains !== undefined && parseDomains(domains).join(',') !== settings.allowedEmailDomains.join(',')
    const saveDomains = () => {
        setBusy(true)
        updateOrgSettings(org.id, { allowedEmailDomains: parseDomains(domainText) })
            .then(() => { setDomains(undefined); toast.success('Email domains saved') })
            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not save the domains'))
            .finally(() => setBusy(false))
    }
    const setSpaceAgent = (space: spaces.Space, enabled: boolean) => {
        setAgentBusy(space.id)
        window.ipc.invoke('spaces:setSpaceAgent', { orgId: org.id, spaceId: space.id, enabled })
            .then(() => refreshSpacesOrgs())
            .catch((err: unknown) => toast.error(err instanceof Error ? err.message : 'Could not change the space’s agent'))
            .finally(() => setAgentBusy(undefined))
    }
    const off = !isAdmin || busy
    const who = (label: string, value: spaces.OrgSettings['invitePolicy'], key: 'invitePolicy' | 'spaceCreation' | 'agentCreation') => (
        isAdmin
            ? <Segmented label={label} size="sm" value={value} options={WHO} onChange={(next) => { if (!busy && next !== value) change({ [key]: next }) }} />
            : <span className="text-sm text-muted-foreground">{WHO.find((w) => w.value === value)?.label}</span>
    )
    const shared = org.spaces.filter((s) => !s.archived)

    return <Page label="Organization settings" title="Settings" width="narrow"
        description={isAdmin ? `Choices that hold across ${org.name}.` : `How ${org.name} is set up. Only an admin can change these.`}>
        <div className="flex flex-col gap-8">
            <SettingsSection title="Organization">
                <SettingsRow label="Logo" description="Shown beside the organization’s name."
                    control={isAdmin && <Button variant="outline" size="sm" onClick={() => setLogoOpen(true)}>Change</Button>} />
            </SettingsSection>

            <SettingsSection title="Who can join" description="How people come into the organization.">
                <SettingsRow label="Who can invite" description="Who may create invite links." control={who('Who can invite', settings.invitePolicy, 'invitePolicy')} />
                <SettingsRow label="Allowed email domains"
                    description={settings.allowedEmailDomains.length
                        ? 'An invite admits only people who sign in with one of these.'
                        : 'Anyone with an invite can join. Add domains to admit only those email addresses.'}>
                    <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (domainsChanged) saveDomains() }}>
                        <Input aria-label="Allowed email domains" placeholder="acme.com, acme.io" value={domainText} disabled={off}
                            onChange={(e) => setDomains(e.target.value)} className="flex-1" />
                        {isAdmin && <Button type="submit" variant="outline" size="sm" disabled={busy || !domainsChanged}>Save</Button>}
                    </form>
                </SettingsRow>
                <SettingsRow label="Guests" description="Admins may invite guests, who see only the spaces they are invited to. Turning this off leaves existing guests as they are."
                    control={<Switch aria-label="Allow guests" checked={settings.guestsAllowed} disabled={off}
                        onCheckedChange={(guestsAllowed) => change({ guestsAllowed })} />} />
            </SettingsSection>

            <SettingsSection title="Who can create" description="Guests never can.">
                <SettingsRow label="Spaces" description="Who may create a space." control={who('Who can create spaces', settings.spaceCreation, 'spaceCreation')} />
                <SettingsRow label="Agents" description="Who may add an agent to the organization." control={who('Who can add agents', settings.agentCreation, 'agentCreation')} />
            </SettingsSection>

            <SettingsSection title="Space agents" description="Each space can have its own agent, billed to whoever turns it on.">
                <SettingsRow label="New spaces start with their agent" description="Off, a new space starts without one; it can be turned on in the space’s settings."
                    control={<Switch aria-label="New spaces start with their agent" checked={settings.newSpaceAgent} disabled={off}
                        onCheckedChange={(newSpaceAgent) => change({ newSpaceAgent })} />} />
                <SettingsRow label="OpenRouter key" description="Space agents run on your own OpenRouter account instead of Rowboat credits."
                    control={isAdmin && <Button variant="outline" size="sm" onClick={() => setModelKeyOpen(true)}>Manage</Button>} />
                {shared.length > 0 && <SettingsRow label="Spaces" description="Which spaces have their agent now.">
                    <ul className="flex flex-col divide-y divide-border">
                        {shared.map((space) => <li key={space.id} className="flex items-center justify-between gap-4 py-2">
                            <span className="min-w-0 truncate text-base">{space.name}</span>
                            <Switch aria-label={`${space.name}’s agent`} checked={space.agentId !== undefined}
                                disabled={!isAdmin || agentBusy !== undefined} onCheckedChange={(enabled) => setSpaceAgent(space, enabled)} />
                        </li>)}
                    </ul>
                </SettingsRow>}
            </SettingsSection>
        </div>
        {logoOpen && <OrgLogoDialog org={org} onClose={() => setLogoOpen(false)} />}
        {modelKeyOpen && <OrgModelKeyDialog org={org} onClose={() => setModelKeyOpen(false)} />}
    </Page>
}
