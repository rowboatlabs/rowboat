import { AvailabilityMenu } from '@/components/spaces/availability-menu'
import { currentStatus } from '@x/shared/dist/spaces.js'
import { MoreHorizontal } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import { useAvailabilityClock } from '@/hooks/use-availability-clock'
import type { spaces } from '@x/shared'
import { ProfileSettings } from '@/components/spaces/profile-settings'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/kit/popover'
import { useOrgRosters, usePeopleOnline } from '@/hooks/use-space-members'
import { useProfileImage } from '@/hooks/use-profile-image'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { Pressable, RowButton } from '@/components/kit/button'
import { avatarColorClass, initials } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// Your Spaces account, at the foot of the Spaces rail: who you are, your
// role on each server, and your profile. The web app's rail had it first
// (2026-10-13); the desktop's Spaces mode shares it (2026-11-09). Each host
// adds its own rows below, the things only it can do.

/** Your member record on each server: name and role are per server (spec §4). */
function useMyMembers(): Map<string, spaces.Member> {
    const { orgs } = useSpacesOrgs()
    const rosters = useOrgRosters(orgs.map(org => ({ id: org.id, spaceIds: org.spaces.map(s => s.id) })))
    const members = new Map<string, spaces.Member>()
    for (const org of orgs) {
        const member = rosters.get(org.id)?.find(m => m.id === org.memberId)
        if (member) members.set(org.id, member)
    }
    return members
}

/** A person's tile: the stream's near-square, initials on the member's color. */
function Face({ id, name, large, orgId, avatarUrl }: { id: string; name: string; large?: boolean; orgId?: string; avatarUrl?: string }) {
    const src = useProfileImage(orgId, avatarUrl)
    const [failed, setFailed] = useState<string>()
    return (
        <span aria-hidden className={cn('inline-flex shrink-0 items-center justify-center rounded-md font-semibold leading-none select-none', large ? 'size-9 text-sm' : 'size-8 text-sm', avatarColorClass(id))}>
            {src && failed !== src ? <img src={src} alt="" className="size-full rounded-md object-cover" onError={() => setFailed(src)} /> : initials(name)}
        </span>
    )
}

export function SpacesAccountMenu({ email, children, variant = 'face' }: { email: string | null; children?: ReactNode; variant?: 'face' | 'row' }) {
    const { t } = useI18n()
    const { orgs } = useSpacesOrgs()
    const [editing, setEditing] = useState(false)
    const members = useMyMembers()
    const me = orgs.map((org) => members.get(org.id)).find((member) => member !== undefined)
    const profileOrg = orgs.find(org => members.get(org.id) === me)
    const name = me?.displayName ?? email?.split('@')[0] ?? t('common.you')
    const faceId = me?.id ?? email ?? 'you'
    const now = useAvailabilityClock()
    const status = currentStatus(me?.availability, now)
    const online = usePeopleOnline(profileOrg?.id ?? '').has(me?.id ?? '')
    const presence = online ? t('status.online') : t('status.away')
    return (
        <>
            <Popover>
                <PopoverTrigger asChild>
                    {variant === 'row' ? (
                        <RowButton type="button" aria-label={t('account.yourAccount')} title={name}
                            className="flex h-11 items-center gap-2.5 px-2">
                            <Face id={faceId} name={name} orgId={profileOrg?.id} avatarUrl={me?.avatarUrl} />
                            <span className="flex min-w-0 flex-1 flex-col leading-tight">
                                <span className="truncate text-sm font-semibold">{name}</span>
                                <span className="truncate text-xs text-muted-foreground">{status ? `${status.emoji || '💬'} ${status.text}` : t('account.setStatusSuffix', { presence })}</span>
                            </span>
                            <MoreHorizontal className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
                        </RowButton>
                    ) : (
                        // Exception (kit/button): your avatar tile, the face is the content.
                        <Pressable type="button" aria-label={t('account.yourAccount')} title={name} className="rounded-md">
                            <Face id={faceId} name={name} orgId={profileOrg?.id} avatarUrl={me?.avatarUrl} />
                        </Pressable>
                    )}
                </PopoverTrigger>
                <PopoverContent side={variant === 'row' ? 'top' : 'right'} align={variant === 'row' ? 'start' : 'end'} sideOffset={10} className="max-h-[var(--radix-popover-content-available-height)] w-72 overflow-y-auto p-0">
                    <div className="flex items-center gap-3 p-3">
                        <Face id={faceId} name={name} orgId={profileOrg?.id} avatarUrl={me?.avatarUrl} large />
                        <div className="min-w-0">
                            <div className="truncate text-base font-semibold">{name}</div>
                            {email && <div className="truncate text-sm text-muted-foreground">{email}</div>}
                        </div>
                    </div>
                    <AvailabilityMenu />
                    {orgs.length > 0 && (
                        <div className="border-t border-border px-3 py-2">
                            <div className="pb-1 text-xs font-medium uppercase tracking-wide text-muted-foreground">{t('account.servers')}</div>
                            {orgs.map((org) => {
                                const role = members.get(org.id)?.guest ? 'guest' : members.get(org.id)?.role
                                return (
                                    <div key={org.id} className="flex items-center justify-between gap-2 py-1 text-base">
                                        <span className="truncate">{org.name}</span>
                                        {role && <span className="shrink-0 text-sm text-muted-foreground">{role === 'admin' ? t('role.admin') : role === 'guest' ? t('role.guest') : t('role.member')}</span>}
                                    </div>
                                )
                            })}
                        </div>
                    )}
                    <div className="border-t border-border p-1">
                        <RowButton type="button" className="flex items-center gap-2 px-2 py-1.5 text-base" onClick={() => setEditing(true)}>{t('account.editSpacesProfile')}</RowButton>
                        {children}
                    </div>
                </PopoverContent>
            </Popover>
            {editing && <ProfileSettings onClose={() => setEditing(false)} />}
        </>
    )
}
