import { useMemo, useState } from 'react'
import { orgUrl } from '@x/shared/dist/spaces.js'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { Bot, Check, ChevronDown, FileInput, Image as ImageIcon, KeyRound, Link as LinkIcon, LogIn, Plus, Trash2, UserPlus } from 'lucide-react'
import { OrgMonogram } from '@/components/spaces/atoms'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator,
    DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { useOrgRoster } from '@/hooks/use-space-members'
import { setInvitePolicy, useOrgSettings } from '@/hooks/use-org-settings'
import { toast } from '@/components/kit/toast'
import { RowButton } from '@/components/kit/button'
import { useSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { serverLandingSpaceId } from '@/lib/spaces-navigation'
import { openServerDialog } from '@/lib/server-dialog'
import { AgentsDialog } from './agents-dialog'
import { SlackImportDialog } from './slack-import-preview'
import { RemoveServerDialog } from './remove-server-dialog'
import { OrgLogoDialog } from './org-logo-dialog'
import { SlackAppDialog } from './slack-app-dialog'
import { SlackIcon } from '@/components/onboarding/provider-icons'
import { useSlack } from '@/hooks/use-slack'
import { memberLabel } from '@/lib/spaces-direct'
import { OrgModelKeyDialog } from './org-model-key-dialog'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { useI18n } from '@/i18n'

export function ServerSwitcher({ org, onOpenSpace, onOpenAgents, onMenuOpenChange }: {
    org: OrgWithSpaces
    onOpenSpace: (orgId: string, spaceId: string) => void
    /** The Agents page (2026-10-21); without it, Agents opens the dialog. */
    onOpenAgents?: (orgId: string) => void
    onMenuOpenChange?: (open: boolean) => void
}) {
    const { t } = useI18n()
    const { orgs, refresh } = useSpacesOrgs()
    const [menuOpen, setMenuOpen] = useState(false)
    const [confirmRemove, setConfirmRemove] = useState(false)
    const [importOpen, setImportOpen] = useState(false)
    const [agentsOpen, setAgentsOpen] = useState(false)
    const [logoOpen, setLogoOpen] = useState(false)
    const [slackOpen, setSlackOpen] = useState(false)
    const [modelKeyOpen, setModelKeyOpen] = useState(false)
    // Who may create invite links is the org's admins' to set (harbor admin controls, 2026-10-19).
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const isAdmin = roster.find((m) => m.id === org.memberId)?.role === 'admin'
    const { invitePolicy } = useOrgSettings(org.id)
    // Rowboat's Slack app (harbor spec §8 Slack channels, 2026-12-10): its admins add it to the org's Slack workspaces here, where the server has it.
    const slackAvailable = useSlack(org.id, { load: isAdmin })?.available === true
    const names = useMemo(() => new Map(roster.map((m) => [m.id, memberLabel(m)])), [roster])
    const changeInvitePolicy = (next: string) => {
        if (next !== 'members' && next !== 'admins') return
        setInvitePolicy(org.id, next).catch((err: unknown) => {
            toast.error(err instanceof Error ? err.message : t('server.changeInvitePolicyFailed'))
        })
    }
    const openServer = (server: OrgWithSpaces, spaceId?: string) => {
        onOpenSpace(server.id, spaceId ?? serverLandingSpaceId(server))
    }

    return <>
        <DropdownMenu open={menuOpen} onOpenChange={(open) => { setMenuOpen(open); onMenuOpenChange?.(open) }}>
            <DropdownMenuTrigger asChild>
                <RowButton type="button" aria-label={t('server.switchServerAria', { name: org.name })} title={orgs.length > 1 ? t('server.switchServerMore') : t('server.switchServer')}
                    // The rail's heading (2026-12-07, "no distinction" from the rows below in rowboat): a step bigger and heavier than them.
                    className="flex h-10 w-auto min-w-0 max-w-64 shrink items-center gap-2 px-1.5">
                    <span className="relative isolate flex size-7 shrink-0 items-start justify-start">
                        {orgs.length > 1 && <span aria-hidden="true" className="pointer-events-none absolute inset-0">
                            <span className="absolute left-1 top-1 size-6 rounded-md border border-foreground/20 bg-muted" />
                            <span className="absolute left-0.5 top-0.5 size-6 rounded-md border border-foreground/25 bg-muted" />
                        </span>}
                        <OrgMonogram org={org} className="relative size-6 rounded-md text-2xs font-medium" />
                    </span>
                    <span className="min-w-0 flex-1 truncate text-lg font-bold tracking-[-0.01em]">{org.name}</span>
                    {/* A menu opens below: a down caret says so (2026-12-07, "a down caret only" in rowboat). */}
                    <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                </RowButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" sideOffset={4} className="w-64" onCloseAutoFocus={(event) => { if (confirmRemove || agentsOpen || importOpen || logoOpen || modelKeyOpen || slackOpen) event.preventDefault() }}>
                {orgs.map((server) => <DropdownMenuItem key={server.id}
                    onSelect={() => { if (server.id !== org.id) openServer(server) }}>
                    <OrgMonogram org={server} />
                    <span className="min-w-0 flex-1 truncate">{server.name}</span>
                    {server.id === org.id && <Check className="size-4 shrink-0" aria-label={t('server.activeServer')} />}
                </DropdownMenuItem>)}
                <DropdownMenuSeparator />
                <DropdownMenuItem onSelect={() => void copySpacesLink(orgUrl(org.address))}><LinkIcon className="size-4" /> {t('server.copyServerLink')}</DropdownMenuItem>
                <DropdownMenuItem onSelect={(event) => {
                    event.preventDefault()
                    setMenuOpen(false)
                    if (onOpenAgents) return onOpenAgents(org.id)
                    setAgentsOpen(true)
                    onMenuOpenChange?.(true)
                }}><Bot className="size-4" /> {t('server.agentsAndBots')}</DropdownMenuItem>
                {isAdmin && <DropdownMenuItem onSelect={(event) => {
                    event.preventDefault()
                    setMenuOpen(false)
                    setLogoOpen(true)
                    onMenuOpenChange?.(true)
                }}><ImageIcon className="size-4" /> {t('server.orgLogo')}</DropdownMenuItem>}
                {/* The org's own OpenRouter key (2026-12-20): its space agents bill to it instead of Rowboat credits. */}
                {isAdmin && <DropdownMenuItem onSelect={(event) => {
                    event.preventDefault()
                    setMenuOpen(false)
                    setModelKeyOpen(true)
                    onMenuOpenChange?.(true)
                }}><KeyRound className="size-4" /> {t('server.openRouterKey')}</DropdownMenuItem>}
                {isAdmin && <DropdownMenuSub>
                    <DropdownMenuSubTrigger><UserPlus className="size-4" /> {t('server.whoCanInvite')}</DropdownMenuSubTrigger>
                    <DropdownMenuSubContent>
                        <DropdownMenuRadioGroup value={invitePolicy} onValueChange={changeInvitePolicy}>
                            <DropdownMenuRadioItem value="members">{t('server.inviteEveryone')}</DropdownMenuRadioItem>
                            <DropdownMenuRadioItem value="admins">{t('server.inviteAdminsOnly')}</DropdownMenuRadioItem>
                        </DropdownMenuRadioGroup>
                    </DropdownMenuSubContent>
                </DropdownMenuSub>}
                <DropdownMenuSeparator />
                {/* The dialogs are hosted once in App (lib/server-dialog.ts); a finished one lands in the new server itself. */}
                <DropdownMenuItem onSelect={() => openServerDialog({ kind: 'create' })}><Plus className="size-4" /> {t('server.createOrg')}</DropdownMenuItem>
                {isAdmin && <DropdownMenuItem onSelect={(event) => {
                    event.preventDefault()
                    setMenuOpen(false)
                    setImportOpen(true)
                    onMenuOpenChange?.(true)
                }}><FileInput className="size-4" /> {t('server.importFromSlack')}</DropdownMenuItem>}
                {isAdmin && slackAvailable && <DropdownMenuItem onSelect={(event) => {
                    event.preventDefault()
                    setMenuOpen(false)
                    setSlackOpen(true)
                    onMenuOpenChange?.(true)
                }}><SlackIcon className="size-4" /> {t('server.slackWorkspaces')}</DropdownMenuItem>}
                <DropdownMenuItem onSelect={() => openServerDialog({ kind: 'join' })}><LogIn className="size-4" /> {t('server.joinServer')}</DropdownMenuItem>
                {/* Desktop only (2026-12-10): a server is removed from this computer's list, and the
                    web app keeps no such list; spaces:removeOrg isn't served in the browser. */}
                {LOCAL_RUNTIME && <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem className="text-destructive focus:text-destructive" onSelect={(event) => {
                        event.preventDefault()
                        setMenuOpen(false)
                        setConfirmRemove(true)
                        onMenuOpenChange?.(true)
                    }}><Trash2 className="size-4" />{t('server.removeServer')}</DropdownMenuItem>
                </>}
            </DropdownMenuContent>
        </DropdownMenu>
        {slackOpen && <SlackAppDialog org={org} names={names} onClose={() => { setSlackOpen(false); onMenuOpenChange?.(false) }} />}
        {logoOpen && <OrgLogoDialog org={org} onClose={() => { setLogoOpen(false); onMenuOpenChange?.(false) }} />}
        {modelKeyOpen && <OrgModelKeyDialog org={org} onClose={() => { setModelKeyOpen(false); onMenuOpenChange?.(false) }} />}
        <AgentsDialog org={org} open={agentsOpen} onOpenChange={(open) => { setAgentsOpen(open); onMenuOpenChange?.(open) }} />
        {isAdmin && <SlackImportDialog orgId={org.id} selectAll open={importOpen} onOpenChange={(open) => { setImportOpen(open); onMenuOpenChange?.(open) }} onOpenSpace={onOpenSpace} />}
        <RemoveServerDialog org={org} open={confirmRemove} onOpenChange={(open) => { setConfirmRemove(open); onMenuOpenChange?.(open) }} onRemoved={() => void refresh()} />
    </>
}
