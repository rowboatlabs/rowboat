import { useMemo, useState } from 'react'
import { Briefcase, LayoutTemplate, Plus } from 'lucide-react'
import { spaces } from '@x/shared'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { MemberAvatar } from '@/components/spaces/atoms'
import type { ChartDrag } from '@/components/spaces/chart-canvas'
import { canHoldPosition } from '@/lib/spaces-chart'
import { memberLabel } from '@/lib/spaces-direct'

// What the chart is built from (2026-12-01, "pods, org charts and tasks"; on
// the chart itself as well as in a draft since 2026-12-02): the Position
// block, and the members there are to fill positions with. The Pod block
// went with pods (2026-12-02): a team is a name put on a position, from its
// menu. Everything here is picked up and dropped on the canvas; each also has
// a way that needs no drag (a box's menu, and a click on the Position block
// for a position at the top).
//
// Members are the people and team agents of the org. Someone's personal
// agent works for its owner alone and holds no position, so it is not listed
// (harbor policy.ts canHoldPosition), nor is a connection. A space's own
// agent works only in its space (harbor spec §8 The space agent, 2026-12-02),
// so it is not offered for every position; its position is filled from a box's
// menu. Agents are not made here: New agent opens the Agents page.

type Member = spaces.Member

function MemberTile({ orgId, member, onDragStart, onDragEnd }: { orgId: string; member: Member; onDragStart: (drag: ChartDrag, event: React.DragEvent) => void; onDragEnd: () => void }) {
    const name = memberLabel(member)
    return (
        <li draggable data-palette-member={member.id} title={`Drag ${name} onto a position to fill it, or under one for a new report`}
            onDragStart={(event) => onDragStart({ kind: 'member', id: member.id }, event)} onDragEnd={onDragEnd}
            className="space-chart-tile flex min-h-8 items-center gap-2 px-2 py-1 text-[13px]">
            <MemberAvatar orgId={orgId} avatarUrl={member.avatarUrl} id={member.id} name={name} size="sm" agent={member.kind === 'agent'} agentKind={member.agentKind} />
            <span className="min-w-0 truncate">{name}</span>
        </li>
    )
}

export function ChartPalette({ orgId, members, onDragStart, onDragEnd, onAddRoot, onTemplate, onOpenAgents }: {
    orgId: string
    members: readonly Member[]
    onDragStart: (drag: ChartDrag, event: React.DragEvent) => void
    onDragEnd: () => void
    /** A click on the Position block: a position at the top of the chart, with no drag. */
    onAddRoot: () => void
    /** Opens a template as a draft, read before anything is made (on the chart itself as well as in a draft since 2026-12-03). */
    onTemplate?: (id: spaces.ChartTemplateId) => void
    /** The Agents page, where an agent is made; absent = no link. */
    onOpenAgents?: () => void
}) {
    const [query, setQuery] = useState('')
    const [templatesOpen, setTemplatesOpen] = useState(false)
    const holders = useMemo(() => {
        const q = query.trim().toLowerCase()
        return members.filter((m) => canHoldPosition(m) && !spaces.isSpaceAgent(m) && (!q || m.displayName.toLowerCase().includes(q))).sort((a, b) => a.displayName.localeCompare(b.displayName))
    }, [members, query])
    const people = holders.filter((m) => m.kind !== 'agent')
    const agents = holders.filter((m) => m.kind === 'agent')
    const heading = 'mb-1.5 flex items-baseline justify-between text-xs font-semibold uppercase tracking-wide text-muted-foreground'

    return (
        <aside aria-label="Chart palette" data-no-pan className="flex w-60 shrink-0 flex-col gap-4 overflow-y-auto border-r border-border bg-[var(--rowboat-panel-soft)] p-3">
            <section aria-label="Blocks">
                <h2 className={heading}>Blocks</h2>
                <button type="button" draggable data-palette-block="position" title="Drag onto a position, or under one, for a new report; onto the canvas for one at the top. Click for one at the top."
                    onDragStart={(event) => onDragStart({ kind: 'new-position' }, event)} onDragEnd={onDragEnd} onClick={onAddRoot}
                    className="space-chart-tile flex w-full items-center justify-center gap-1.5 px-2 py-2.5 text-[13px] font-medium">
                    <Briefcase aria-hidden="true" className="size-4 text-muted-foreground" />Position
                </button>
                <p className="mt-2 text-xs leading-snug text-muted-foreground">Drag a person or an agent onto a position to fill it, or under one for a new report. Drag a position onto another to move it there. Name a team from a position’s menu.</p>
                {onTemplate && <Popover open={templatesOpen} onOpenChange={setTemplatesOpen}>
                    <PopoverTrigger asChild>
                        <Button type="button" variant="outline" size="sm" className="mt-2 w-full justify-start gap-2 text-[13px] font-normal"><LayoutTemplate className="size-3.5" />Start from a template</Button>
                    </PopoverTrigger>
                    <PopoverContent align="start" className="w-72 rounded-xl p-1.5">
                        {spaces.CHART_TEMPLATES.map((template) => (
                            <button key={template.id} type="button" onClick={() => { setTemplatesOpen(false); onTemplate(template.id) }}
                                className="flex w-full flex-col gap-0.5 rounded-md px-2.5 py-2 text-left hover:bg-accent/60">
                                <span className="text-sm font-medium">{template.name}</span>
                                <span className="text-xs leading-snug text-muted-foreground">{template.description}</span>
                            </button>
                        ))}
                    </PopoverContent>
                </Popover>}
            </section>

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
                    ? <p className="text-xs text-muted-foreground">{query.trim() ? 'No agent matches.' : 'No team agents yet. A personal agent works for its owner and holds no position.'}</p>
                    : <ul className="flex flex-col gap-1">{agents.map((m) => <MemberTile key={m.id} orgId={orgId} member={m} onDragStart={onDragStart} onDragEnd={onDragEnd} />)}</ul>}
                {onOpenAgents && (
                    <button type="button" onClick={onOpenAgents} className="mt-2 inline-flex min-h-7 items-center gap-1.5 text-xs font-medium text-[var(--stream-link)] hover:underline">
                        <Plus aria-hidden="true" className="size-3.5" />New agent
                    </button>
                )}
            </section>
        </aside>
    )
}
