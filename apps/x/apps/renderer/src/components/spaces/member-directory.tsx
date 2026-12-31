import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { Badge } from '@/components/kit/badge'
import { RowButton } from '@/components/kit/button'
import { Bot, Plug, Users } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { MemberAvatar, MemberKindBadge, MemberProfilePopover } from './atoms'
import { useI18n } from '@/i18n'

export function MemberDirectory({ members, here, selfId }: {
    members: readonly spaces.Member[]
    here: ReadonlySet<string>
    selfId: string
}) {
    const { t } = useI18n()
    const roster = [...members].sort((a, b) =>
        Number(here.has(b.id)) - Number(here.has(a.id)) || a.displayName.localeCompare(b.displayName))
    // Account kind, not acting mode, keeps people represented by an agent in
    // the People tab (2026-10-19, people/integrations separation).
    // A space connection's member (harbor spec §8 Space connections, 2026-11-28) is an agent on the wire but nobody
    // asks it anything, so it is not counted among the agents: connections get a tab of their own, shown only in a
    // space that has one.
    const connections = roster.filter((m) => isConnectionMember(m))
    const groups = [
        { id: 'people', label: t('sidebar.people'), icon: Users, members: roster.filter((m) => m.kind !== 'agent'), empty: t('members.noPeople') },
        { id: 'integrations', label: t('sidebar.agents'), icon: Bot, members: roster.filter((m) => m.kind === 'agent' && !isConnectionMember(m)), empty: t('members.noAgents') },
        ...(connections.length > 0 ? [{ id: 'connections', label: t('members.connections'), icon: Plug, members: connections, empty: '' }] : []),
    ]
    return (
        <Tabs defaultValue="people">
            <TabsList size="sm" aria-label={t('members.memberTypeAria')}>
                {groups.map(({ id, label, icon: Icon, members: group }) => (
                    <TabsTrigger key={id} value={id} icon={<Icon aria-hidden="true" />} count={group.length} aria-label={`${label} ${group.length}`}>
                        {label}
                    </TabsTrigger>
                ))}
            </TabsList>
            {groups.map(({ id, members: group, empty }) => (
                <TabsContent key={id} value={id} className="max-h-72 overflow-y-auto py-1">
                    {group.length === 0 && <p className="px-3 py-6 text-center text-sm text-muted-foreground">{empty}</p>}
                    {group.map((m) => {
                        // A connection is never here or away: it posts when its app does.
                        const isHere = here.has(m.id) && !isConnectionMember(m)
                        return (
                            <MemberProfilePopover key={m.id} id={m.id}>
                                <RowButton data-row type="button" className="flex cursor-pointer items-center gap-2 px-2 py-1.5">
                                    <MemberAvatar id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} online={m.kind === 'human' ? isHere : undefined} />
                                    <span className="min-w-0 flex-1 truncate text-base">
                                        {m.displayName}
                                        {m.id === selfId && <span className="text-muted-foreground">{t('common.youSuffix')}</span>}
                                    </span>
                                    <MemberKindBadge member={m} />
                                    {m.role === 'admin' && <Badge>{t('role.admin')}</Badge>}
                                    {m.guest && <Badge>{t('role.guest')}</Badge>}
                                    {isHere && <span className="shrink-0 text-xs text-success">{t('members.here')}</span>}
                                </RowButton>
                            </MemberProfilePopover>
                        )
                    })}
                </TabsContent>
            ))}
        </Tabs>
    )
}
