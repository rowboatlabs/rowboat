import type { ReactNode } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/kit/tabs'
import { Badge } from '@/components/kit/badge'
import { RowButton } from '@/components/kit/button'
import { Bot, Plug, Users } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { directoryGroups, type DirectoryTab } from '@/lib/spaces-member-groups'
import { cn } from '@/lib/utils'
import { MemberAvatar, MemberKindBadge, MemberProfilePopover } from './atoms'

export function MemberDirectory({ members, here, selfId, tab, onTabChange, query = '', search, actions, listClassName, size = 'sm' }: {
    /** md in the members dialog; sm in a popover. */
    size?: 'sm' | 'md'
    members: readonly spaces.Member[]
    here: ReadonlySet<string>
    selfId: string
    /** The open tab, when the caller chooses it (the header's two buttons each open their own). */
    tab?: DirectoryTab
    onTabChange?: (tab: DirectoryTab) => void
    /** Narrows both tabs by name; the counts stay the whole space's. */
    query?: string
    /** Between the tabs and the list: the search field, told which tab it searches. */
    search?: (tab: DirectoryTab) => ReactNode
    /** Rows above a tab's list: adding and inviting. */
    actions?: (tab: DirectoryTab) => ReactNode
    listClassName?: string
}) {
    const all = directoryGroups(members, here)
    const q = query.trim().toLowerCase()
    const match = (m: spaces.Member) => !q || m.displayName.toLowerCase().includes(q)
    // Connections get a tab only in a space that has some, as before.
    const groups = [
        { id: 'people' as const, label: 'Members', icon: Users, all: all.people, empty: 'No people in this space.' },
        { id: 'agents' as const, label: 'Agents', icon: Bot, all: all.agents, empty: 'No agents in this space.' },
        ...(all.connections.length > 0 ? [{ id: 'connections' as const, label: 'Connections', icon: Plug, all: all.connections, empty: '' }] : []),
    ]
    return (
        <Tabs {...(tab ? { value: tab, onValueChange: (v: string) => onTabChange?.(v as DirectoryTab) } : { defaultValue: 'people' })}>
            <TabsList size={size} aria-label="Member type" className={size === 'md' ? 'gap-5 px-5' : undefined}>
                {groups.map(({ id, label, icon: Icon, all: group }) => (
                    <TabsTrigger key={id} value={id} icon={<Icon aria-hidden="true" />} count={group.length} aria-label={`${label} ${group.length}`}>
                        {label}
                    </TabsTrigger>
                ))}
            </TabsList>
            {search?.(tab ?? 'people')}
            {groups.map(({ id, all: group, empty }) => {
                const shown = group.filter(match)
                return (
                    <TabsContent key={id} value={id} className={cn('max-h-72 overflow-y-auto py-1', listClassName)}>
                        {actions?.(id)}
                        {shown.length === 0 && (
                            <p className="px-3 py-6 text-center text-sm text-muted-foreground">
                                {q && group.length > 0 ? `No one matches “${query.trim()}”.` : empty}
                            </p>
                        )}
                        {shown.map((m) => {
                            // A connection is never here or away: it posts when its app does.
                            const isHere = here.has(m.id) && !isConnectionMember(m)
                            return (
                                <MemberProfilePopover key={m.id} id={m.id}>
                                    <RowButton data-row type="button" className={cn('flex cursor-pointer items-center gap-2 px-2 py-1.5', size === 'md' && 'gap-3 py-2')}>
                                        <MemberAvatar id={m.id} name={m.displayName} size="md" agent={m.kind === 'agent'} agentKind={m.agentKind} online={m.kind === 'human' ? isHere : undefined} />
                                        <span className="min-w-0 flex-1 truncate text-base">
                                            {m.displayName}
                                            {m.id === selfId && <span className="text-muted-foreground"> (you)</span>}
                                        </span>
                                        <MemberKindBadge member={m} />
                                        {m.role === 'admin' && <Badge>admin</Badge>}
                                        {m.guest && <Badge>guest</Badge>}
                                        {isHere && <span className="shrink-0 text-xs text-success">here</span>}
                                    </RowButton>
                                </MemberProfilePopover>
                            )
                        })}
                    </TabsContent>
                )
            })}
        </Tabs>
    )
}
