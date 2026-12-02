import { useCallback, useMemo, useRef, useState } from 'react'
import { MoreHorizontal } from 'lucide-react'
import { spaces } from '@x/shared'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import type { ChartDrag, ChartDropTarget, ChartEdit } from '@/components/spaces/chart-canvas'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { canHoldPosition, podsBelow } from '@/lib/spaces-chart'
import {
    addPod, addPosition, duplicatePosition, emptyPosition, fillPosition, makeLead, movePod, movePosition, moveToChannel, ownsChannel, removePod, removePosition,
    renamePod, renamePosition, setPodAutonomous, setPodVisibility, shareChannel,
    type DraftChart, type DraftPod, type DraftPosition, type Gesture, type SpaceFacts,
} from '@/lib/spaces-chart-draft'
import { memberLabel } from '@/lib/spaces-direct'

// What changes the chart by hand (2026-12-01, the draft; 2026-12-02, Arjun:
// "editable in place"): the drags, the ⋯ menus on every box and the names
// typed where they stand, as gestures on a draft of the chart
// (lib/spaces-chart-draft.ts). Two surfaces use them. In Plan changes
// (chart-draft.tsx) a gesture is written into the draft and nothing is sent
// until it is applied; on the chart itself (chart-live.tsx) a gesture is one
// batch, sent at once. What each does with a gesture is the surface's: this
// only turns a drop or a menu item into one.

type Member = spaces.Member

const DRAG_TYPE = 'application/x-rowboat-chart'

/**
 * Where what is being dragged can land. A drop it allows may still be refused
 * in words: a pod under itself. An archived pod takes a pod under it and
 * nothing else, since Harbor changes nothing in an archived pod but lets a
 * pod sit under one.
 */
export function accepts(drag: ChartDrag | null, target: ChartDropTarget, archived: ReadonlySet<string> = new Set()): boolean {
    if (!drag) return false
    switch (target.kind) {
        case 'canvas': return drag.kind === 'new-pod' || drag.kind === 'pod'
        case 'pod':
            if (archived.has(target.id)) return drag.kind === 'new-pod' || (drag.kind === 'pod' && drag.id !== target.id)
            return drag.kind !== 'pod' || drag.id !== target.id
        case 'position':
        case 'run': return drag.kind === 'member'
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
    selected: string | undefined
    setSelected: (id: string | undefined) => void
    /** One gesture, done: answers the id it named, or nothing when it was refused. */
    act: (gesture: (draft: DraftChart) => Gesture) => string | undefined
    /** A gesture that makes a box whose name is then typed: answers its id. `act` when left out. */
    create?: (gesture: (draft: DraftChart) => Gesture) => string | undefined
    /** A name typed where it stands, or abandoned (null). Renames through `act` when left out. */
    finishRename?: (kind: 'pod' | 'position', id: string, value: string | null) => void
    /** The chart is edited in place: a pod's name opens its channel, and a double click renames it. */
    inPlace?: boolean
}

/** The drags, menus and names the canvas is given while it can be changed, and the palette's two ways in. */
export function useChartEditing(o: ChartEditing): { edit: ChartEdit; startDrag: (drag: ChartDrag, event: React.DragEvent) => void; endDrag: () => void; addTopPod: () => void; dropOnCanvas: () => void; accepting: (target: ChartDropTarget) => boolean } {
    const { org, base, draft, roster, members, self, facts, selected, setSelected, act } = o
    const create = o.create ?? act
    const [renaming, setRenaming] = useState<ChartEdit['renaming']>(null)
    const dragging = useRef<ChartDrag | null>(null)
    // A name typed from a menu starts once the menu has closed: a field that takes focus under an open menu loses it to the menu.
    const renameNext = useRef<ChartEdit['renaming']>(null)
    const menuClosed = (event: Event): void => {
        event.preventDefault()
        if (!renameNext.current) return
        setRenaming(renameNext.current)
        renameNext.current = null
    }
    const renameAfterMenu = (kind: 'pod' | 'position', id: string | undefined): void => { if (id) renameNext.current = { kind, id } }
    const archivedPods = useMemo(() => new Set(draft.pods.filter((p) => p.archived).map((p) => p.id)), [draft.pods])

    const startDrag = useCallback((drag: ChartDrag, event: React.DragEvent) => {
        dragging.current = drag
        // Firefox starts no drag without data; the payload itself is read from the ref, since dragover cannot read it.
        event.dataTransfer.setData(DRAG_TYPE, JSON.stringify(drag))
        event.dataTransfer.effectAllowed = 'copyMove'
    }, [])
    const endDrag = useCallback(() => { dragging.current = null }, [])

    // Who starts as the lead of a pod made at the top of the chart: the person drafting, as in New pod's form, since that lead must be a person.
    const selfLead = useMemo(() => {
        const me = self.memberId ? members.get(self.memberId) : undefined
        return me && me.kind !== 'agent' && canHoldPosition(me) ? me.id : undefined
    }, [self.memberId, members])

    const drop = (drag: ChartDrag, target: ChartDropTarget, copy: boolean): void => {
        /** A box the draft just made has its name ready to be typed over. */
        const made = (kind: 'pod' | 'position', id: string | undefined): void => { if (id) setRenaming({ kind, id }) }
        if (target.kind === 'canvas') {
            if (drag.kind === 'new-pod') made('pod', create((d) => addPod(d, undefined, selfLead)))
            else if (drag.kind === 'pod') act((d) => movePod(d, drag.id, undefined))
        } else if (target.kind === 'pod') {
            if (drag.kind === 'new-pod') made('pod', create((d) => addPod(d, target.id)))
            else if (drag.kind === 'new-position') made('position', create((d) => addPosition(d, target.id)))
            else if (drag.kind === 'member') made('position', create((d) => addPosition(d, target.id, { holder: drag.id })))
            else if (drag.kind === 'position') act((d) => (copy ? duplicatePosition(d, base, drag.id, target.id) : movePosition(d, drag.id, target.id)))
            else act((d) => movePod(d, drag.id, target.id))
        } else if (drag.kind === 'member') {
            if (target.kind === 'position') act((d) => fillPosition(d, target.id, drag.id))
            else {
                // A folded row takes a member for its first open position, or grows by one when none is open.
                act((d) => {
                    const open = spaces.positionsIn(d, target.podId).find((p) => !p.lead && p.title === target.title && !p.holder)
                    return open ? fillPosition(d, open.id, drag.id) : addPosition(d, target.podId, { title: target.title, holder: drag.id })
                })
            }
        }
    }

    const holders = useMemo(() => roster.filter(canHoldPosition).sort((a, b) => Number(a.kind === 'agent') - Number(b.kind === 'agent') || a.displayName.localeCompare(b.displayName)), [roster])
    const allPods = useMemo(() => [...draft.pods].sort((a, b) => a.name.localeCompare(b.name)), [draft.pods])
    /** The spaces a pod can be moved to: the ones this member is in, since a pod is put in a channel by its members. */
    const memberSpaces = useMemo(() => org.spaces.filter((s) => !s.archived).sort((a, b) => a.name.localeCompare(b.name)), [org.spaces])
    /** Where a position can go: an archived pod takes none. A pod can go under any pod. */
    const sortedPods = useMemo(() => allPods.filter((p) => !p.archived), [allPods])

    const positionMenu = (position: DraftPosition): React.ReactNode => {
        const madeWith = position.origin === 'made-with'
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`Options for ${position.title}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-44" onCloseAutoFocus={menuClosed}>
                    <DropdownMenuItem onSelect={() => renameAfterMenu('position', position.id)}>Rename</DropdownMenuItem>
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
                    {!position.lead && <DropdownMenuItem onSelect={() => { const id = act((d) => makeLead(d, position.id)); if (id && selected === position.id) setSelected(id) }}>Make lead</DropdownMenuItem>}
                    <DropdownMenuSeparator />
                    {/* The lead a new pod is made with stays with its pod while it leads it; once another position leads, it moves like any other. */}
                    {!(madeWith && position.lead) && (
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move to</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-44 overflow-y-auto">
                                {sortedPods.filter((p) => p.id !== position.podId).map((p) => <DropdownMenuItem key={p.id} onSelect={() => act((d) => movePosition(d, position.id, p.id))}>#{p.name}</DropdownMenuItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                    )}
                    <DropdownMenuItem onSelect={() => act((d) => duplicatePosition(d, base, position.id))}>Duplicate</DropdownMenuItem>
                    <DropdownMenuItem disabled={position.lead} title={position.lead ? 'A pod keeps one lead: make another position its lead first' : undefined}
                        onSelect={() => act((d) => removePosition(d, position.id))}>
                        Remove
                    </DropdownMenuItem>
                </DropdownMenuContent>
            </DropdownMenu>
        )
    }

    const podMenu = (pod: DraftPod): React.ReactNode => {
        const below = new Set(podsBelow(draft.pods, pod.id).map((p) => p.id))
        const top = pod.parent === undefined && !pod.parentHidden
        const own = ownsChannel(pod)
        // Another pod's channel: one it is not in already. A channel is shared with the pod, a new one included.
        const sharers = allPods.filter((p) => p.id !== pod.id && p.spaceId !== pod.spaceId && !p.archived)
        const channels = memberSpaces.filter((s) => s.id !== pod.spaceId)
        return (
            <DropdownMenu>
                <DropdownMenuTrigger asChild>
                    <button type="button" aria-label={`Options for pod ${pod.name}`} className={MENU_BUTTON}><MoreHorizontal className="size-3.5" /></button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="start" className="min-w-48" onCloseAutoFocus={menuClosed}>
                    {!pod.archived && <>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('pod', pod.id)}>Rename</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('position', create((d) => addPosition(d, pod.id)))}>Add a position</DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => renameAfterMenu('pod', create((d) => addPod(d, pod.id)))}>Add a pod under it</DropdownMenuItem>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move under</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-44 overflow-y-auto">
                                <DropdownMenuItem disabled={top} onSelect={() => act((d) => movePod(d, pod.id, undefined))}>No pod: the top of the chart</DropdownMenuItem>
                                {allPods.filter((p) => p.id !== pod.id && !below.has(p.id)).map((p) => (
                                    <DropdownMenuItem key={p.id} disabled={p.id === pod.parent} onSelect={() => act((d) => movePod(d, pod.id, p.id))}>#{p.name}</DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSeparator />
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Share a channel with…</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                                {sharers.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No other pod</DropdownMenuLabel>}
                                {sharers.map((p) => (
                                    <DropdownMenuItem key={p.id} onSelect={() => act((d) => shareChannel(d, pod.id, p.id))}>
                                        <span className="min-w-0 flex-1 truncate">#{p.name}</span>
                                        {p.spaceName !== p.name && <span className="text-xs text-muted-foreground">in #{p.spaceName}</span>}
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>Move to channel…</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 min-w-48 overflow-y-auto">
                                {channels.length === 0 && <DropdownMenuLabel className="font-normal text-muted-foreground">No other space you are in</DropdownMenuLabel>}
                                {channels.map((s) => <DropdownMenuItem key={s.id} onSelect={() => act((d) => moveToChannel(d, pod.id, s.id, facts))}>#{s.name}</DropdownMenuItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        {/* A channel the draft makes is set here; one that exists is changed in its settings. */}
                        {own && (
                            <DropdownMenuItem onSelect={() => act((d) => setPodVisibility(d, pod.id, pod.visibility === 'private' ? 'open' : 'private'))}>
                                {pod.visibility === 'private' ? 'Make its channel open' : 'Make its channel private'}
                            </DropdownMenuItem>
                        )}
                        {own && (
                            <DropdownMenuItem onSelect={() => act((d) => setPodAutonomous(d, pod.id, !pod.autonomous))}>
                                {pod.autonomous ? 'Make its channel regular' : 'Make its channel autonomous'}
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuSeparator />
                    </>}
                    {/* An archived pod is not changed, but a pod can sit under it, and it can be taken off the chart. */}
                    {pod.archived && <DropdownMenuItem onSelect={() => renameAfterMenu('pod', create((d) => addPod(d, pod.id)))}>Add a pod under it</DropdownMenuItem>}
                    <DropdownMenuItem onSelect={() => act((d) => removePod(d, base, pod.id))}>{pod.origin === 'chart' ? 'Take off the chart' : 'Remove'}</DropdownMenuItem>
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
        accepts: (target) => accepts(dragging.current, target, archivedPods),
        onDrop,
        renaming,
        onStartRename: (kind, id) => setRenaming({ kind, id }),
        onRename: (kind, id, value) => {
            setRenaming(null)
            if (o.finishRename) o.finishRename(kind, id, value)
            else if (value !== null) act((d) => (kind === 'pod' ? renamePod(d, id, value) : renamePosition(d, id, value)))
        },
        podMenu: (pod) => podMenu(pod as DraftPod),
        positionMenu: (position) => positionMenu(position as DraftPosition),
        ...(o.inPlace ? { inPlace: true } : {}),
    }
    return {
        edit, startDrag, endDrag,
        addTopPod: () => { const id = create((d) => addPod(d, undefined, selfLead)); if (id) setRenaming({ kind: 'pod', id }) },
        dropOnCanvas: () => onDrop({ kind: 'canvas' }, false),
        accepting: (target) => accepts(dragging.current, target, archivedPods),
    }
}
