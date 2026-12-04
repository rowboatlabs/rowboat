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
    addPosition, duplicatePosition, emptyPosition, fillPosition, movePosition, removePosition, renamePosition,
    type DraftChart, type DraftPosition, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
import { memberLabel } from '@/lib/spaces-direct'
import { toast } from '@/lib/toast'

// What changes the chart by hand (2026-12-01, the draft; 2026-12-02, Arjun:
// the chart editable in place, a tree of positions with named teams): the
// drags, the ⋯ menu on every box and the titles typed where they stand, as
// gestures on a draft of the chart (lib/spaces-chart-draft.ts). Two surfaces
// use them. In Plan changes (chart-draft.tsx) a gesture is written into the
// draft and nothing is sent until it is applied; on the chart itself
// (chart-live.tsx) a gesture is one batch, sent at once. What each does with
// a gesture is the surface's: this only turns a drop, a menu item or the team
// form into one.
//
// A member dropped on a box fills it; on the place under a box, "Add a
// report", it is a new position reporting to that box, held by them. The
// Position block dropped on a box or under it is an open report, and on the
// empty canvas a position at the top. A box dropped on another reports to it,
// with everything under it, and Alt duplicates it instead.

type Member = spaces.Member

const DRAG_TYPE = 'application/x-rowboat-chart'

/**
 * Where what is being dragged can land. A drop it allows may still be refused
 * in words: a position under itself. Nothing lands in an archived channel.
 */
export function accepts(drag: ChartDrag | null, target: ChartDropTarget, archived: ReadonlySet<string> = new Set()): boolean {
    if (!drag) return false
    switch (target.kind) {
        // A member dropped on the canvas is a position at the top that they hold (2026-12-03): the first box on an empty chart needs no Position block.
        case 'canvas': return drag.kind === 'new-position' || drag.kind === 'position' || drag.kind === 'member'
        case 'position':
            if (archived.has(target.id)) return false
            return drag.kind !== 'position' || drag.id !== target.id
        case 'report':
            if (archived.has(target.id)) return false
            return drag.kind === 'member' || drag.kind === 'new-position'
        case 'run': return drag.kind === 'member' && !archived.has(target.reportsTo)
    }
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
    /** A gesture that makes a box whose title is then typed: answers its id. `act` when left out. */
    create?: (gesture: (draft: DraftChart) => Gesture) => string | undefined
    /** A title typed where it stands, or abandoned (null). Renames through `act` when left out. */
    finishRename?: (id: string, value: string | null) => void
    /** The chart is edited in place: a team's name opens its channel. */
    inPlace?: boolean
}

/** The drags, menus and titles the canvas is given while it can be changed, the palette's ways in, and the team form. */
export function useChartEditing(o: ChartEditing): {
    edit: ChartEdit
    startDrag: (drag: ChartDrag, event: React.DragEvent) => void
    endDrag: () => void
    addRoot: () => void
    dropOnCanvas: () => void
    accepting: (target: ChartDropTarget) => boolean
    dialogs: ReactNode
} {
    const { org, draft, roster, members, self, facts, act } = o
    const create = o.create ?? act
    const [renaming, setRenaming] = useState<string | null>(null)
    const [teamFor, setTeamFor] = useState<string | null>(null)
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
    /** Positions in an archived channel: nothing lands on them. */
    const archived = useMemo(() => {
        const teams = new Set(draft.teams.filter((t) => t.archived).map((t) => t.id))
        return new Set(draft.positions.filter((p) => p.teamId && teams.has(p.teamId)).map((p) => p.id))
    }, [draft])

    const startDrag = useCallback((drag: ChartDrag, event: React.DragEvent) => {
        dragging.current = drag
        // Firefox starts no drag without data; the payload itself is read from the ref, since dragover cannot read it.
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag))
        event.dataTransfer.effectAllowed = 'copyMove'
    }, [])
    const endDrag = useCallback(() => { dragging.current = null }, [])

    // Who starts in a position made at the top of the chart: the person making it, since a root is held by a person.
    const selfRoot = useMemo(() => {
        const me = self.memberId ? members.get(self.memberId) : undefined
        return me && me.kind !== 'agent' && canHoldPosition(me) ? me.id : undefined
    }, [self.memberId, members])

    /** A box made: its title is ready to be typed over. */
    const made = (id: string | undefined): void => { if (id) setRenaming(id) }
    const drop = (drag: ChartDrag, target: ChartDropTarget, copy: boolean): void => {
        if (target.kind === 'canvas') {
            if (drag.kind === 'new-position') made(create((d) => addPosition(d, undefined, selfRoot ? { holder: selfRoot } : {})))
            else if (drag.kind === 'position') act((d) => movePosition(d, drag.id, undefined))
            else if (drag.kind === 'member') {
                // The top of the chart is held by a person (a chain of reporting ends at one): an agent goes under a position.
                if (members.get(drag.id)?.kind === 'agent') toast('The top of the chart is a person’s: drop the agent onto a position, or under one.', 'info')
                else made(create((d) => addPosition(d, undefined, { holder: drag.id })))
            }
        } else if (target.kind === 'position') {
            if (drag.kind === 'member') act((d) => fillPosition(d, target.id, drag.id))
            else if (drag.kind === 'new-position') made(create((d) => addPosition(d, target.id)))
            else if (copy) act((d) => {
                const copied = duplicatePosition(d, drag.id)
                return 'refused' in copied || !copied.id ? copied : movePosition(copied.draft, copied.id, target.id)
            })
            else act((d) => movePosition(d, drag.id, target.id))
        } else if (target.kind === 'report') {
            if (drag.kind === 'member') made(create((d) => addPosition(d, target.id, { holder: drag.id })))
            else if (drag.kind === 'new-position') made(create((d) => addPosition(d, target.id)))
        } else if (drag.kind === 'member') {
            // A folded row takes a member for its first open position, or grows by one when none is open.
            act((d) => {
                const open = spaces.directReports(d, target.reportsTo).find((p) => p.title === target.title && !p.holder)
                return open ? fillPosition(d, open.id, drag.id) : addPosition(d, target.reportsTo, { title: target.title, holder: drag.id })
            })
        }
    }

    const holders = useMemo(() => roster.filter(canHoldPosition).sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.displayName.localeCompare(b.displayName)), [roster])
    const sorted = useMemo(() => [...draft.positions].sort((a, b) => a.title.localeCompare(b.title)), [draft.positions])
    const holderName = (p: DraftPosition): string => {
        const m = p.holder ? members.get(p.holder) : undefined
        return p.holder ? (m ? memberLabel(m) : p.holder) : 'open'
    }

    const positionMenu = (position: DraftPosition): ReactNode => {
        const below = new Set(positionsBelow(draft.positions, position.id).map((p) => p.id))
        const team = spaces.teamHeadedBy(draft, position.id)
        const top = position.reportsTo === undefined && !position.reportsToHidden
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`Options for ${position.title}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44" onCloseAutoFocus={menuClosed}>
                    <DropdownMenuItem onSelect={() => renameAfterMenu(position.id)}>Rename</DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>{position.holder ? 'Give to' : 'Fill with'}</DropdownMenuSubTrigger>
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
                    {position.holder && <DropdownMenuItem onSelect={() => act((d) => emptyPosition(d, position.id))}>Empty</DropdownMenuItem>}
                    <DropdownMenuItem onSelect={() => renameAfterMenu(create((d) => addPosition(d, position.id)))}>Add a report</DropdownMenuItem>
                    <DropdownMenuSub>
                        <DropdownMenuSubTrigger>Move under…</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent className="max-h-72 min-w-52 overflow-y-auto">
                            <DropdownMenuItem disabled={top} onSelect={() => act((d) => movePosition(d, position.id, undefined))}>No one: the top of the chart</DropdownMenuItem>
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
                    <DropdownMenuItem onSelect={() => act((d) => duplicatePosition(d, position.id))}>Duplicate</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => act((d) => removePosition(d, position.id))}>Remove</DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    const onDrop = (target: ChartDropTarget, copy: boolean): void => {
        const drag = dragging.current
        dragging.current = null
        if (drag) drop(drag, target, copy)
    }
    const edit: ChartEdit = {
        pending: o.pending,
        problems: o.problems,
        onDragStart: startDrag,
        onDragEnd: endDrag,
        accepts: (target) => accepts(dragging.current, target, archived),
        onDrop,
        renaming,
        onStartRename: (id) => setRenaming(id),
        onRename: (id, value) => {
            setRenaming(null)
            if (o.finishRename) o.finishRename(id, value)
            else if (value !== null) act((d) => renamePosition(d, id, value))
        },
        onAddReport: (id) => made(create((d) => addPosition(d, id))),
        positionMenu: (position) => positionMenu(position as DraftPosition),
        ...(o.inPlace ? { inPlace: true } : {}),
    }
    const head = teamFor ? draft.positions.find((p) => p.id === teamFor) : undefined
    const dialogs = head ? (
        <TeamDialog draft={draft} head={head} team={spaces.teamHeadedBy(draft, head.id)} spaces={org.spaces} facts={facts}
            onClose={() => setTeamFor(null)}
            onSubmit={(gesture) => { setTeamFor(null); act(gesture) }} />
    ) : null
    return {
        edit, startDrag, endDrag, dialogs,
        addRoot: () => made(create((d) => addPosition(d, undefined, selfRoot ? { holder: selfRoot } : {}))),
        dropOnCanvas: () => onDrop({ kind: 'canvas' }, false),
        accepting: (target) => accepts(dragging.current, target, archived),
    }
}
