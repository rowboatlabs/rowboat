import { useMemo, useState } from 'react'
import { Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { MemberAvatar } from '@/components/spaces/atoms'
import type { ChartDrag } from '@/components/spaces/chart-canvas'
import { canHoldPosition } from '@/lib/spaces-chart'
import { memberLabel } from '@/lib/spaces-direct'

// Who the chart is built from (2026-12-01; 2026-12-03, Arjun: "the position
// is confusing. You should just have 'Add agent' to add a new agent or drag
// an agent or user in", and "there are no seats etc."): Add agent, which
// opens the Agents page, then the people and team agents there are, each
// dragged onto the canvas or onto whom they report to. There is no block
// for an empty box, and no template, which is a set of empty boxes.
//
// Someone's personal agent works for its owner alone, so it is not listed
// (harbor policy.ts canHoldPosition), nor is a connection, nor a space's own
// agent, which works only in its space (harbor spec §8 The space agent).

type Member = spaces.Member

function MemberTile({ orgId, member, onDragStart, onDragEnd }: { orgId: string; member: Member; onDragStart: (drag: ChartDrag, event: React.DragEvent) => void; onDragEnd: () => void }) {
    const name = memberLabel(member)
    return (
        <li draggable data-palette-member={member.id} title={`Drag ${name} onto whom they report to, or onto the canvas`}
            onDragStart={(event) => onDragStart({ kind: 'member', id: member.id }, event)} onDragEnd={onDragEnd}
            className="space-chart-tile flex min-h-8 items-center gap-2 px-2 py-1 text-[13px]">
            <MemberAvatar orgId={orgId} avatarUrl={member.avatarUrl} id={member.id} name={name} size="sm" agent={member.kind === 'agent'} agentKind={member.agentKind} />
            <span className="min-w-0 truncate">{name}</span>
        </li>
    )
}

export function ChartPalette({ orgId, members, onDragStart, onDragEnd, onOpenAgents }: {
    orgId: string
    members: readonly Member[]
    onDragStart: (drag: ChartDrag, event: React.DragEvent) => void
    onDragEnd: () => void
    /** The Agents page, where an agent is made; absent = no Add agent. */
    onOpenAgents?: () => void
}) {
    const [query, setQuery] = useState('')
    const holders = useMemo(() => {
        const q = query.trim().toLowerCase()
        return members.filter((m) => canHoldPosition(m) && !spaces.isSpaceAgent(m) && (!q || m.displayName.toLowerCase().includes(q))).sort((a, b) => a.displayName.localeCompare(b.displayName))
    }, [members, query])
    const people = holders.filter((m) => m.kind !== 'agent')
    const agents = holders.filter((m) => m.kind === 'agent')
    const heading = 'mb-1.5 flex items-baseline justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground'

    return (
        <aside aria-label="Chart palette" data-no-pan className="flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-[var(--rowboat-panel-soft)] p-3">
            {onOpenAgents && <Button type="button" variant="outline" size="sm" className="w-full justify-start gap-2 text-[13px]" onClick={onOpenAgents}><Plus className="size-3.5" />Add agent</Button>}
            <p className="-mt-2 text-xs leading-snug text-muted-foreground">Drag a person or an agent onto the canvas, or onto whom they report to. Drag a box, or the handle under it, onto another to connect them.</p>

            <Input value={query} placeholder="Search people and agents" aria-label="Search people and agents" className="h-8 shrink-0 text-[13px]" onChange={(event) => setQuery(event.target.value)} />

            <section aria-label="People">
                <h2 className={heading}>People<span className="font-normal tabular-nums">{people.length}</span></h2>
                {people.length === 0
                    ? <p className="text-xs text-muted-foreground">No one matches.</p>
                    : <ul className="flex flex-col gap-1">{people.map((m) => <MemberTile key={m.id} orgId={orgId} member={m} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}</ul>}
            </section>

            <section aria-label="Agents">
                <h2 className={heading}>Agents<span className="font-normal tabular-nums">{agents.length}</span></h2>
                {agents.length === 0
                    ? <p className="text-xs text-muted-foreground">{query.trim() ? 'No agent matches.' : 'No team agents yet. A personal agent works for its owner and is not on the chart.'}</p>
                    : <ul className="flex flex-col gap-1">{agents.map((m) => <MemberTile key={m.id} orgId={orgId} member={m} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}</ul>}
            </section>
        </aside>
    )
}
