import { createContext, useContext, useMemo, useState, type ReactNode } from 'react'
import { ShieldCheck, ShieldOff, UserCheck, UserMinus, UserRoundSearch, UserX } from 'lucide-react'
import type { spaces } from '@x/shared'
import { ConfirmDialog } from '@/components/kit/confirm-dialog'
import { Button } from '@/components/kit/button'
import { refreshMembers, refreshOrgRoster } from '@/hooks/use-space-members'
import { isDeparted } from '@/lib/spaces-direct'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { toast } from '@/components/kit/toast'
import { useI18n } from '@/i18n'

// An admin's acts on a person or an agent (Harbor spec §4 Roles, 2026-10-19):
// remove them from this space, remove them from the server, make them an
// admin or a member again. They show in the member's profile popover, which
// closes as an act starts, so the confirmations live with the provider.

interface MemberAdmin {
    orgId: string
    orgName: string
    selfId: string
    /** The viewer is an org admin. */
    isAdmin: boolean
    /** The shared space the viewer is in and may remove people from; absent in a DM, a group chat's one space, or outside a space. */
    space?: spaces.Space
    /** Whether a member is in that space now. */
    inSpace: (memberId: string) => boolean
    removeFromSpace: (member: spaces.Member) => void
    removeFromOrg: (member: spaces.Member) => void
}

const MemberAdminContext = createContext<MemberAdmin | null>(null)

export function MemberAdminProvider({ orgId, orgName, selfId, isAdmin, space, spaceMemberIds, children }: {
    orgId: string
    orgName: string
    selfId: string
    isAdmin: boolean
    space?: spaces.Space
    spaceMemberIds: readonly string[]
    children: ReactNode
}) {
    const [fromSpace, setFromSpace] = useState<spaces.Member | null>(null)
    const [fromOrg, setFromOrg] = useState<spaces.Member | null>(null)
    const value = useMemo<MemberAdmin>(() => {
        const ids = new Set(spaceMemberIds)
        return {
            orgId, orgName, selfId, isAdmin, space,
            inSpace: (id) => ids.has(id),
            removeFromSpace: setFromSpace,
            removeFromOrg: setFromOrg,
        }
    }, [orgId, orgName, selfId, isAdmin, space, spaceMemberIds])
    return (
        <MemberAdminContext.Provider value={value}>
            {children}
            {space && fromSpace && (
                <RemoveFromSpaceDialog orgId={orgId} space={space} member={fromSpace} onClose={() => setFromSpace(null)} />
            )}
            {fromOrg && <RemoveFromOrgDialog orgId={orgId} orgName={orgName} member={fromOrg} onClose={() => setFromOrg(null)} />}
        </MemberAdminContext.Provider>
    )
}

/** The admin rows of a member's profile popover; nothing for a non-admin, yourself where it can't apply, or a departed member. */
export function MemberAdminActions({ member, onAct }: { member: spaces.Member | undefined; onAct: () => void }) {
    const { t } = useI18n()
    const admin = useContext(MemberAdminContext)
    const [busy, setBusy] = useState(false)
    if (!admin?.isAdmin || !member || isDeparted(member)) return null
    // A connection's member leaves when its app is disconnected, in the space's settings (harbor spec §8 Space connections, 2026-11-28): Harbor refuses its removal here.
    if (isConnectionMember(member)) return null
    const self = member.id === admin.selfId
    const canRemoveFromSpace = !!admin.space && !self && admin.inSpace(member.id)
    // An agent is never an admin; Jev is built into the org and can't be removed.
    const canSetRole = member.kind !== 'agent'
    const canRemoveFromOrg = !self && member.agentConnection !== 'builtin'
    if (!canRemoveFromSpace && !canSetRole && !canRemoveFromOrg) return null
    // A guest is never an admin (harbor spec §4 Guests, 2026-12-10): an admin is made a
    // member first, a guest a full member before an admin, so each row offers one step.
    const canMakeGuest = canSetRole && member.role !== 'admin' && !member.guest
    const setGuest = async (guest: boolean) => {
        onAct()
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setMemberGuest', { orgId: admin.orgId, memberId: member.id, guest })
            refreshOrgRoster(admin.orgId)
            toast.success(guest ? t('memberAdmin.nowGuest', { name: member.displayName }) : t('memberAdmin.nowFullMember', { name: member.displayName }))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('memberAdmin.changeFailed'))
        } finally {
            setBusy(false)
        }
    }

    const setRole = async (role: 'admin' | 'member') => {
        onAct()
        setBusy(true)
        try {
            await window.ipc.invoke('spaces:setMemberRole', { orgId: admin.orgId, memberId: member.id, role })
            refreshOrgRoster(admin.orgId)
            toast.success(role === 'admin' ? t('memberAdmin.nowAdmin', { name: member.displayName }) : t('memberAdmin.noLongerAdmin', { name: member.displayName }))
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t('memberAdmin.changeRoleFailed'))
        } finally {
            setBusy(false)
        }
    }
    return (
        <div className="flex flex-col gap-1 border-t border-border p-2 text-sm text-muted-foreground">
            {member.guest && (
                <Button variant="ghost" size="xs" disabled={busy} className="justify-start" onClick={() => void setGuest(false)}>
                    <UserCheck /> {t('memberAdmin.makeFullMember')}
                </Button>
            )}
            {canMakeGuest && (
                <Button variant="ghost" size="xs" disabled={busy} className="justify-start" tooltip={t('memberAdmin.makeGuestTooltip')} onClick={() => void setGuest(true)}>
                    <UserRoundSearch /> {t('memberAdmin.makeGuest')}
                </Button>
            )}
            {canSetRole && !member.guest && (member.role === 'admin' ? (
                <Button variant="ghost" size="xs" disabled={busy} className="justify-start" onClick={() => void setRole('member')}>
                    <ShieldOff /> {self ? t('memberAdmin.stepDownAdmin') : t('memberAdmin.removeAdmin')}
                </Button>
            ) : (
                <Button variant="ghost" size="xs" disabled={busy} className="justify-start" onClick={() => void setRole('admin')}>
                    <ShieldCheck /> {t('memberAdmin.makeAdmin')}
                </Button>
            ))}
            {canRemoveFromSpace && (
                <Button variant="ghost" size="xs" className="justify-start" onClick={() => { onAct(); admin.removeFromSpace(member) }}>
                    <UserMinus /> {t('memberAdmin.removeFromTarget', { target: admin.space!.name })}
                </Button>
            )}
            {canRemoveFromOrg && (
                <Button variant="destructive-ghost" size="xs" className="justify-start" onClick={() => { onAct(); admin.removeFromOrg(member) }}>
                    <UserX /> {t('memberAdmin.removeFromTarget', { target: admin.orgName })}
                </Button>
            )}
        </div>
    )
}

// The kit's ConfirmDialog (2026-12-10): busy while the server works, and a failure is
// said on the dialog, which stays open to try again.
function RemoveFromSpaceDialog({ orgId, space, member, onClose }: {
    orgId: string
    space: spaces.Space
    member: spaces.Member
    onClose: () => void
}) {
    const { t } = useI18n()
    const remove = async () => {
        await window.ipc.invoke('spaces:removeMember', { orgId, spaceId: space.id, memberId: member.id })
        refreshMembers(orgId, space.id, { force: true })
        toast.success(t('memberAdmin.removedFromTarget', { name: member.displayName, target: space.name }))
    }
    return (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose() }} onConfirm={remove}
            title={t('memberAdmin.removeFromTargetTitle', { name: member.displayName, target: space.name })}
            description={space.visibility === 'open' ? t('memberAdmin.removeFromOpenSpaceDesc') : t('memberAdmin.removeFromPrivateSpaceDesc')}
            confirmLabel={t('common.remove')} destructive />
    )
}

export function RemoveFromOrgDialog({ orgId, orgName, member, onClose }: {
    orgId: string
    orgName: string
    member: spaces.Member
    onClose: () => void
}) {
    const { t } = useI18n()
    const remove = async () => {
        await window.ipc.invoke('spaces:removeOrgMember', { orgId, memberId: member.id })
        refreshOrgRoster(orgId)
        toast.success(t('memberAdmin.removedFromTarget', { name: member.displayName, target: orgName }))
    }
    return (
        <ConfirmDialog open onOpenChange={(open) => { if (!open) onClose() }} onConfirm={remove}
            title={t('memberAdmin.removeFromTargetTitle', { name: member.displayName, target: orgName })}
            description={member.kind === 'agent'
                ? t('memberAdmin.removeAgentOrgDesc')
                : t('memberAdmin.removeHumanOrgDesc')}
            confirmLabel={t('memberAdmin.removeFromServer')} destructive />
    )
}
