import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { spaces } from '@x/shared'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ChartDrag, ChartDropTarget, ChartEdit } from '@/components/spaces/chart-canvas'
import { TeamDialog } from '@/components/spaces/chart-team-dialog'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { canHoldPosition, positionsBelow } from '@/lib/spaces-chart'
import {
    addPosition, fillPosition, movePosition, newHolderConflict, removePosition, renamePosition,
    type DraftChart, type DraftPosition, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
export { isLoose } from '@/components/spaces/chart-canvas'
import { isLoose } from '@/components/spaces/chart-canvas'
import { memberLabel } from '@/lib/spaces-direct'
import { toast } from '@/lib/toast'

// What changes the chart by hand (2026-12-01, the draft; 2026-12-02, Arjun:
// the chart editable in place; 2026-12-03, Arjun: "the position is
// confusing. You should just have 'Add agent' to add a new agent or drag an
// agent or user in. The connection should all be done in the canvas instead
// of add a report button etc. make it drag and drop and connection
// throughout"): the drags, the connections drawn on the canvas, and the ⋯
// menu on every box, as gestures on a draft of the chart
// (lib/spaces-chart-draft.ts). Two surfaces use them. In Plan changes
// (chart-draft.tsx) a gesture is written into the draft and nothing is sent
// until it is applied; on the chart itself (chart-live.tsx) a gesture is one
// batch, sent at once.
//
// There are no seats (Arjun, 2026-12-03: "there are no seats etc."): nothing
// here makes a box without someone in it, or empties one. A person or an
// agent dropped on a box is always a new report under it; held Alt, or
// "Replace with…" in the menu, puts them in that box instead of whoever is
// there. A box Harbor still holds empty from before (an old template, the demo
// seed) is drawn quietly and offers only "Remove from chart". A person dropped on the empty canvas is a box at the top. An
// agent dropped there is a loose box: drawn, kept in the page and never sent,
// since Harbor holds the top of the chart for a person, until it is connected
// (dragged, or its handle dragged, onto whom it reports to). A box or its
// handle dropped on another box reports to it, with everything under it; on
// the canvas it goes to the top, which an agent's box cannot. A new box is
// titled after whoever holds it, and renamed from its menu.

type Member = spaces.Member

const DRAG_TYPE = 'application/x-rowboat-chart'

/**
 * Where what is being dragged can land. A drop it allows may still be refused
 * in words: a box under itself, an agent at the top. Nothing lands in an
 * archived channel, nor on a loose box, which reports to no one yet.
 */
export function accepts(drag: ChartDrag | null, target: ChartDropTarget, archived: ReadonlySet<string> = new Set()): boolean {
    if (!drag) return false
    switch (target.kind) {
        case 'canvas': return true
        case 'position':
            if (archived.has(target.id) || isLoose(target.id)) return false
            return drag.kind !== 'position' || drag.id !== target.id
    }
}

/** A box dropped nowhere yet: an agent on the canvas, in the page until it is connected (2026-12-03). */
export interface LooseBox {
    id: string
    holder: string
}

const MENU_BUTTON = 'flex size-5 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--stream-link)] data-[state=open]:bg-accent'

export interface ChartEditing {
    org: OrgWithSpaces
    /** The chart as Harbor has it, which the draft is the chart plus changes to. */
    base: spaces.Chart
    draft: DraftChart
    roster: readonly Member[]
    members: ReadonlyMap<string, Member>
    self: { memberId: string | undefined; admin: boolean }
    facts: SpaceFacts
    pending: ChartEdit['pending']
    problems: ChartEdit['problems']
    /** One gesture, done: answers the id it named, or nothing when it was refused. */
    act: (gesture: (draft: DraftChart) => Gesture) => string | undefined
    /** The chart is edited in place: a team's name opens its channel. */
    inPlace?: boolean
}

/** The title a box starts with: whoever holds it (2026-12-03: no title prompt; Harbor needs one, and it is renamed from the menu). */
function titleFor(members: ReadonlyMap<string, Member>, memberId: string): string {
    const m = members.get(memberId)
    return (m ? memberLabel(m) : memberId).slice(0, 120)
}

/** The drags, connections, menus and names the canvas is given while it can be changed, the palette's ways in, and the team form. */
export function useChartEditing(o: ChartEditing): {
    edit: ChartEdit
    /** The draft with the loose boxes drawn in it, for the canvas. */
    shown: DraftChart
    startDrag: (drag: ChartDrag, event: React.DragEvent) => void
    endDrag: () => void
    dropOnCanvas: () => void
    accepting: (target: ChartDropTarget) => boolean
    dialogs: ReactNode
} {
    const { org, draft, roster, members, facts } = o
    /**
     * Every gesture, refused before it is sent when it would put someone below
     * a box they already hold, at any depth (2026-12-04, Arjun: Ada dragged in
     * twice, Scout's manager and Scout's report). Harbor refuses it too.
     */
    const act = (gesture: (d: DraftChart) => Gesture): string | undefined => o.act((d) => {
        const result = gesture(d)
        if ('refused' in result) return result
        const loop = newHolderConflict(d, result.draft, (id) => titleFor(members, id))
        return loop ? { refused: loop } : result
    })
    const [renaming, setRenaming] = useState<string | null>(null)
    const [teamFor, setTeamFor] = useState<string | null>(null)
    const [loose, setLoose] = useState<LooseBox[]>([])
    const nextLoose = useRef(0)
    const dragging = useRef<ChartDrag | null>(null)
    // A title typed from a menu starts once the menu has closed: a field that takes focus under an open menu loses it to the menu.
    const renameNext = useRef<string | null>(null)
    const menuClosed = (event: Event): void => {
        event.preventDefault()
        if (!renameNext.current) return
        setRenaming(renameNext.current)
        renameNext.current = null
    }
    const renameAfterMenu = (id: string | undefined): void => { if (id) renameNext.current = id }
    /** Boxes in an archived channel: nothing lands on them. */
    const archived = useMemo(() => {
        const teams = new Set(draft.teams.filter((t) => t.archived).map((t) => t.id))
        return new Set(draft.positions.filter((p) => p.teamId && teams.has(p.teamId)).map((p) => p.id))
    }, [draft])
    const shown = useMemo<DraftChart>(() => (loose.length === 0 ? draft : {
        ...draft,
        positions: [...draft.positions, ...loose.map((l): DraftPosition => ({ id: l.id, title: titleFor(members, l.holder), holder: l.holder, liveTasks: 0, origin: 'new', createdBy: { memberId: 'draft', actingMode: 'direct' }, createdAt: '' }))],
    }), [draft, loose, members])

    const startDrag = useCallback((drag: ChartDrag, event: React.DragEvent) => {
        dragging.current = drag
        // Firefox starts no drag without data; the payload itself is read from the ref, since dragover cannot read it.
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag))
        event.dataTransfer.effectAllowed = 'copyMove'
    }, [])
    const endDrag = useCallback(() => { dragging.current = null }, [])

    const isPerson = (memberId: string | undefined): boolean => memberId !== undefined && members.get(memberId)?.kind !== 'agent'
    /** A box to the top of the chart: a person's only, since a chain of reporting ends at one (harbor `plan`). */
    const toTop = (id: string): void => {
        const box = draft.positions.find((p) => p.id === id)
        if (!box) return
        if (!isPerson(box.holder)) {
            toast(box.holder ? 'An agent reports to someone: drag it onto whom it reports to.' : 'The top of the chart is held by a person.', 'info')
            return
        }
        act((d) => movePosition(d, id, undefined))
    }
    /** A loose box connected: made, reporting to `to`, and no longer loose once the gesture is taken. */
    const connectLoose = (id: string, to: string): void => {
        const box = loose.find((l) => l.id === id)
        if (!box) return
        const made = act((d) => addPosition(d, to, { holder: box.holder, title: titleFor(members, box.holder) }))
        if (made !== undefined) setLoose((list) => list.filter((l) => l.id !== id))
    }

    const drop = (drag: ChartDrag, target: ChartDropTarget, copy: boolean): void => {
        if (target.kind === 'canvas') {
            if (drag.kind === 'position') {
                // A loose box dropped on the canvas stays loose: there is nowhere else for it.
                if (!isLoose(drag.id)) toTop(drag.id)
            } else if (isPerson(drag.id)) act((d) => addPosition(d, undefined, { holder: drag.id, title: titleFor(members, drag.id) }))
            else {
                // Harbor refuses an agent at the top: it waits in the page, marked, until it is connected.
                const id = `loose:${++nextLoose.current}`
                setLoose((list) => [...list, { id, holder: drag.id }])
            }
        } else if (target.kind === 'position') {
            const box = draft.positions.find((p) => p.id === target.id)
            if (drag.kind === 'member') {
                // Onto a box is always "reports to this box"; with Alt, they replace whoever is in it. An empty box from before takes no one.
                if (copy && box?.holder) act((d) => fillPosition(d, target.id, drag.id))
                else act((d) => addPosition(d, target.id, { holder: drag.id, title: titleFor(members, drag.id) }))
            } else if (isLoose(drag.id)) connectLoose(drag.id, target.id)
            else act((d) => movePosition(d, drag.id, target.id))
        }
    }

    const holders = useMemo(() => roster.filter(canHoldPosition).sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.displayName.localeCompare(b.displayName)), [roster])
    const sorted = useMemo(() => [...draft.positions].sort((a, b) => a.title.localeCompare(b.title)), [draft.positions])
    const holderName = (p: DraftPosition): string => {
        const m = p.holder ? members.get(p.holder) : undefined
        return p.holder ? (m ? memberLabel(m) : p.holder) : ''
    }

    const boxMenu = (position: DraftPosition): ReactNode => {
        const trigger = (
            <DropdownMenuTrigger asChild>
                <button type="button" aria-label={`Options for ${position.title}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
            </DropdownMenuTrigger>
        )
        // A loose box is in the page only: it is connected by dragging, or dismissed. An empty box from before is only taken off.
        if (isLoose(position.id) || !position.holder) return (
            <DropdownMenu>
                {trigger}
                <DropdownMenuContent align="start" className="min-w-44">
                    <DropdownMenuItem onSelect={() => (isLoose(position.id) ? setLoose((list) => list.filter((l) => l.id !== position.id)) : act((d) => removePosition(d, position.id)))}>Remove from chart</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
        const below = new Set(positionsBelow(draft.positions, position.id).map((p) => p.id))
        const team = spaces.teamHeadedBy(draft, position.id)
        const top = position.reportsTo === undefined && !position.reportsToHidden
        return (
            <DropdownMenu>
                {trigger}
                <DropdownMenuContent align="start" className="min-w-44" onCloseAutoFocus={menuClosed}>
                    <DropdownMenuItem onSelect={() => renameAfterMenu(position.id)}>Rename role</DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>Replace with…</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                            {holders.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No one to pick</DropdownMenuLabel>}
                            {holders.map((m) => (
                                <DropdownMenuItem key={m.id} disabled={m.id === position.holder} onSelect={() => act((d) => fillPosition(d, position.id, m.id))}>
                                    <span className="min-w-0 flex-1 truncate">{memberLabel(m)}</span>
                                    {m.kind === 'agent' && <span className="text-xs text-muted-foreground">Agent</span>}
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>Reports to…</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 min-w-52 overflow-y-auto">
                            <DropdownMenuItem disabled={top || !isPerson(position.holder)} onSelect={() => toTop(position.id)}>No one: the top of the chart</DropdownMenuItem>
                            {sorted.filter((p) => p.id !== position.id && !below.has(p.id)).map((p) => (
                                <DropdownMenuItem key={p.id} disabled={p.id === position.reportsTo} onSelect={() => act((d) => movePosition(d, position.id, p.id))}>
                                    <span className="min-w-0 flex-1 truncate">{p.title}</span>
                                    <span className="text-xs text-muted-foreground">{holderName(p)}</span>
                                </DropdownMenuItem>
                            ))}
                        </DropdownMenuSubContent>
                    </DropdownMenuSub>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => setTeamFor(position.id)}>{team ? 'Team settings…' : 'Name a team…'}</DropdownMenuItem>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onSelect={() => act((d) => removePosition(d, position.id))}>Remove from chart</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    const onDrop = (target: ChartDropTarget, copy: boolean): void => {
        const drag = dragging.current
        dragging.current = null
        if (drag) drop(drag, target, copy)
    }
    const looseIds = useMemo(() => new Set(loose.map((l) => l.id)), [loose])
    const edit: ChartEdit = {
        pending: o.pending,
        problems: o.problems,
        loose: looseIds,
        onDragStart: startDrag,
        onDragEnd: endDrag,
        accepts: (target) => accepts(dragging.current, target, archived),
        onDrop,
        renaming,
        onStartRename: (id) => { if (!isLoose(id)) setRenaming(id) },
        onRename: (id, value) => {
            setRenaming(null)
            if (value !== null) act((d) => renamePosition(d, id, value))
        },
        onDisconnect: (id) => toTop(id),
        positionMenu: (position) => boxMenu(position as DraftPosition),
        ...(o.inPlace ? { inPlace: true } : {}),
    }
    const head = teamFor ? draft.positions.find((p) => p.id === teamFor) : undefined
    const dialogs = head ? (
        <TeamDialog draft={draft} head={head} team={spaces.teamHeadedBy(draft, head.id)} spaces={org.spaces} facts={facts}
            onClose={() => setTeamFor(null)}
            onSubmit={(gesture) => { setTeamFor(null); act(gesture) }} />
    ) : null
    return {
        edit, shown, startDrag, endDrag, dialogs,
        dropOnCanvas: () => onDrop({ kind: 'canvas' }, false),
        accepting: (target) => accepts(dragging.current, target, archived),
    }
}
