import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { Input } from '@/components/ui/input'
import { MemberAvatar } from '@/components/spaces/atoms'
import { memberLabel } from '@/lib/spaces-direct'

// Who can be put on the chart (2026-12-02, "autonomous channels"): the
// people and team agents of the org, each picked up and dropped on the
// chart. An agent dropped on the empty canvas makes a new autonomous space
// with it as DRI; anyone dropped on a space joins it; an agent dropped on a
// DRI's box runs that space instead. Someone's personal agent works for its
// owner alone and is not listed. Agents are not made here: New agent opens
// the Agents page.

type Member = spaces.Member

/** Who the palette lists: anyone who can be added to a space. Ro (retired 2026-11-24) and personal agents cannot. */
export function listable(member: Member): boolean {
    if (member.deactivatedAt || member.removedAt || member.agentKind === 'jev') return false
    if (spaces.isConnectionMember(member)) return false
    // A space's own agent works only in its space (harbor spec §8 The space agent, 2026-12-02): nothing to drop it on.
    if (spaces.isSpaceAgent(member)) return false
    return !(member.kind === 'agent' && member.personal === true)
}

function MemberTile({ orgId, member, onDragStart, onDragEnd }: { orgId: string; member: Member; onDragStart: (memberId: string, event: React.DragEvent) => void; onDragEnd: () => void }) {
    const name = memberLabel(member)
    const agent = member.kind === 'agent'
    return (
        <li draggable data-palette-member={member.id} title={agent ? `Drag ${name} onto a space to add it, onto a DRI to have it run that space, or onto the canvas for a new autonomous space` : `Drag ${name} onto a space to add them`}
            onDragStart={(event) => onDragStart(member.id, event)} onDragEnd={onDragEnd}
            className="space-chart-tile flex min-h-8 items-center gap-2 px-2 py-1 text-[13px]">
            <MemberAvatar orgId={orgId} avatarUrl={member.avatarUrl} id={member.id} name={name} size="sm" agent={agent} agentKind={member.agentKind} />
            <span className="min-w-0 truncate">{name}</span>
        </li>
    )
}

export function ChartPalette({ orgId, members, onDragStart, onDragEnd, onOpenAgents }: {
    orgId: string
    members: readonly Member[]
    onDragStart: (memberId: string, event: React.DragEvent) => void
    onDragEnd: () => void
    /** The Agents page, where an agent is made; absent = no link. */
    onOpenAgents?: () => void
}) {
    const [query, setQuery] = useState('')
    const shown = useMemo(() => {
        const q = query.trim().toLowerCase()
        return members.filter((m) => listable(m) && (!q || m.displayName.toLowerCase().includes(q))).sort((a, b) => a.displayName.localeCompare(b.displayName))
    }, [members, query])
    const people = shown.filter((m) => m.kind !== 'agent')
    const agents = shown.filter((m) => m.kind === 'agent')
    const heading = 'mb-1.5 flex items-baseline justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground'

    return (
        <aside aria-label="People and agents" data-no-pan className="flex w-56 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-[var(--rowboat-panel-soft)] p-3">
            <p className="text-xs leading-snug text-muted-foreground">Drag an agent onto the canvas for a new autonomous space it runs. Drag anyone onto a space to add them.</p>
            <Input value={query} placeholder="Search people and agents" aria-label="Search people and agents" className="h-8 shrink-0 text-[13px]" onChange={(event) => setQuery(event.target.value)} />
            <section aria-label="Agents">
                <h2 className={heading}>Agents<span className="font-normal tabular-nums">{agents.length}</span></h2>
                {agents.length === 0
                    ? <p className="text-xs text-muted-foreground">{query.trim() ? 'No agent matches.' : 'No team agents yet. A personal agent works for its owner and runs no space.'}</p>
                    : <ul className="flex flex-col gap-1">{agents.map((m) => <MemberTile key={m.id} orgId={orgId} member={m} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}</ul>}
                {onOpenAgents && (
                    <button type="button" onClick={onOpenAgents} className="mt-2 inline-flex min-h-7 items-center gap-1.5 text-xs font-medium text-[var(--stream-link)] hover:underline">
                        <Plus aria-hidden="true" className="size-3.5" />New agent
                    </button>
                )}
            </section>
            <section aria-label="People">
                <h2 className={heading}>People<span className="font-normal tabular-nums">{people.length}</span></h2>
                {people.length === 0
                    ? <p className="text-xs text-muted-foreground">No one matches.</p>
                    : <ul className="flex flex-col gap-1">{people.map((m) => <MemberTile key={m.id} orgId={orgId} member={m} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}</ul>}
            </section>
        </aside>
    )
}
