import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Maximize2, Minus, Network, Plus, X } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { SearchField } from '@/components/kit/search-field'
import { Segmented } from '@/components/kit/segmented'
import { CARD_ROW, CardRows, GraphBar } from '@/components/spaces/space-graph-card'
import { SpaceTeamView } from '@/components/spaces/space-team-view'
import { invokeSpace } from '@/lib/spaces-invoke'
import {
    buildGraphModel, DRAWN_TYPES, GRAPH_SETTINGS, labelOf, partnersOf, projectGraph, searchGraph,
    type DrawnGraph, type DrawnLink, type DrawnNode, type DrawnType, type GraphModel, type GraphNodeType, type Partner,
} from '@/lib/space-graph-model'
import { cn } from '@/lib/utils'
import { EmptyState, Page, PageColumn, SectionTitle, Spinner } from '@/components/kit/page'

// The space graph (2026-11-12, harbor spec §8 Space graph): what a space's
// threads are about, as a map to look through. The server sends facts; the
// weights are computed here (lib/space-graph-model.ts).
//
// One canvas, after the desktop's Brain (2026-12-09, Arjun, "agents shortcut"
// in rowboat: "remove unnecessary filter, keep it clean, take inspiration
// from the brain"). The options column, its sliders and the details column
// that was always open went. What is left: the map, a legend that is also the
// one filter, a search field, and a card for whatever is picked. Threads are
// not nodes any more: a line between two things is the threads they share,
// and a card lists them. Why an edge weighs what it does is no longer shown;
// it was for tuning the graph, not for reading it.

const TYPE_LABEL: Record<DrawnType, string> = { topic: 'Topics', person: 'People', agent: 'Agents', reference: 'PRs and issues' }
const TYPE_ONE: Record<GraphNodeType, string> = { person: 'Person', agent: 'Agent', topic: 'Topic', reference: 'PR or issue', code: 'Code identifier', thread: 'Thread' }
const CATEGORY: Record<string, string> = { external_product: 'outside product', own_component: 'own component', feature: 'feature', practice: 'team practice', technology: 'technology' }
/** While threads wait to be judged the view asks again, so a new graph fills in as it is built. */
const POLL_MS = 5_000
/** A node's radius: a floor for its type, and what the heaviest of its type adds. */
const RADIUS: Record<DrawnType, readonly [number, number]> = { topic: [6, 10], person: [6, 6], agent: [6, 6], reference: [4, 3] }
/** What the legend, a search or a pick leaves in the background. */
const FADED = 0.16
/** How far a pick zooms in: a topic and two neighbours would otherwise fill the canvas. */
const PICK_ZOOM = 1.8

interface SimNode extends DrawnNode { x?: number; y?: number; fx?: number; fy?: number }
interface SimLink extends Omit<DrawnLink, 'source' | 'target'> { source: string | SimNode; target: string | SimNode }
/** The slice of force-graph this view uses; the library's own types are for its chaining builder. */
interface ForceGraphApi {
    graphData(): { nodes: SimNode[]; links: SimLink[] }
    graphData(data: { nodes: SimNode[]; links: SimLink[] }): ForceGraphApi
    width(px: number): ForceGraphApi
    height(px: number): ForceGraphApi
    zoom(): number
    zoom(k: number, ms?: number): ForceGraphApi
    zoomToFit(ms?: number, padding?: number, filter?: (node: SimNode) => boolean): ForceGraphApi
    centerAt(x: number, y: number, ms?: number): ForceGraphApi
    _destructor(): void
}
const endId = (end: string | SimNode): string => (typeof end === 'string' ? end : end.id)
const dateOf = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' })
const count = (n: number, one: string): string => `${n} ${n === 1 ? one : `${one}s`}`

function Dot({ type }: { type: GraphNodeType }) {
    return <span aria-hidden="true" className="space-graph-dot" style={{ background: `var(--graph-${type})` }} />
}

type Mode = 'team' | 'topics'
const MODES: readonly { value: Mode; label: string }[] = [{ value: 'team', label: 'Team' }, { value: 'topics', label: 'Topics' }]

/**
 * The Graph tab: two maps of one space (2026-12-09). Team is who asks which
 * agent for work (space-team-view.tsx), in every shared space, and it opens
 * first. Topics is the knowledge graph, which a space's admin turns on.
 */
export function SpaceGraphView({ orgId, space, members, selfId, admin, refreshTick, onOpenThread, onOpenSettings }: {
    orgId: string
    space: spaces.Space
    members: readonly spaces.Member[]
    selfId: string
    admin: boolean
    /** Bumped on any durable event in the space: a reason to ask again. */
    refreshTick: number
    onOpenThread: (rootMessageId: string) => void
    onOpenSettings: () => void
}) {
    const [mode, setMode] = useState<Mode>('team')
    const switcher = <Segmented label="Graph of" size="sm" value={mode} onChange={setMode} options={MODES} />
    // A tab of the space, so the page every tab is (2026-12-10, "pages look the
    // same"): the title in the column, the graph edge to edge under it.
    return <Page title="Graph" className="space-graph text-sm" body="bleed"
        description="Who asks whom for what here, and what the conversations are about.">
        {mode === 'team'
            ? <SpaceTeamView orgId={orgId} space={space} members={members} selfId={selfId} refreshTick={refreshTick} onOpenThread={onOpenThread} switcher={switcher} />
            : <TopicsView orgId={orgId} space={space} members={members} admin={admin} refreshTick={refreshTick} onOpenThread={onOpenThread} onOpenSettings={onOpenSettings} switcher={switcher} />}
    </Page>
}

function TopicsView({ orgId, space, members, admin, refreshTick, onOpenThread, onOpenSettings, switcher }: {
    orgId: string
    space: spaces.Space
    members: readonly spaces.Member[]
    admin: boolean
    refreshTick: number
    onOpenThread: (rootMessageId: string) => void
    onOpenSettings: () => void
    switcher: ReactNode
}) {
    const [graph, setGraph] = useState<spaces.SpaceGraph | null>(null)
    const [error, setError] = useState<string | null>(null)

    const [reload, setReload] = useState(0)
    useEffect(() => {
        let current = true
        invokeSpace('spaces:getSpaceGraph', { orgId, spaceId: space.id }).then(
            (next) => { if (current) { setGraph(next); setError(null) } },
            (err: unknown) => { if (current) setError(err instanceof Error ? err.message : 'Could not load the graph') },
        )
        return () => { current = false }
    }, [orgId, space.id, space.graph, refreshTick, reload])
    const waiting = graph !== null && (graph.status === 'building' || (graph.status === 'ready' && graph.pending > 0))
    useEffect(() => {
        if (!waiting) return
        const timer = setInterval(() => setReload((n) => n + 1), POLL_MS)
        return () => clearInterval(timer)
    }, [waiting])

    const roster = useMemo(() => new Map(members.map((m) => [m.id, m.kind === 'agent' ? 'agent' as const : 'person' as const])), [members])
    const model = useMemo(() => (graph && graph.status === 'ready' ? buildGraphModel(graph, GRAPH_SETTINGS, roster) : null), [graph, roster])

    if (error && !graph) return <><GraphBar switcher={switcher} /><PageColumn className="flex flex-1 items-start"><EmptyState icon={<Network />} title="Could not load the graph">{error}</EmptyState></PageColumn></>
    if (!graph) return <><GraphBar switcher={switcher} /><div className="flex flex-1 items-center justify-center"><Spinner size="md" className="text-muted-foreground" /></div></>
    if (graph.status === 'unavailable') return <><GraphBar switcher={switcher} /><PageColumn className="flex flex-1 items-start"><EmptyState icon={<Network />} title="The graph is not available on this server">It needs Jev, the model that judges what each thread is about, and this server has no key for it.</EmptyState></PageColumn></>
    if (graph.status === 'off') return <><GraphBar switcher={switcher} /><PageColumn className="flex flex-1 items-start">
        <div><EmptyState icon={<Network />} title="The graph is off for this space">{admin ? 'Turning it on sends this space’s messages to Jev, a decision model, to work out what each thread is about.' : 'An admin of this space can turn it on in Space settings.'}</EmptyState>
            {admin && <Button variant="outline" className="ml-3" onClick={onOpenSettings}>Open Space settings</Button>}</div>
    </PageColumn></>
    if (graph.status === 'building' || !model) return <><GraphBar switcher={switcher} /><PageColumn className="flex flex-1 items-start"><EmptyState icon={<Spinner />} title="Building the graph">{graph.pending > 0 ? `${graph.pending} threads to read. Recent ones come first, and a thread is read once it has been quiet for ten minutes.` : 'Reading this space’s threads.'}</EmptyState></PageColumn></>

    return <GraphMap model={model} pending={graph.pending} onOpenThread={onOpenThread} switcher={switcher} />
}

// --- the map --------------------------------------------------------------------------

/** What the canvas lights when nothing is hovered or picked: a legend row's type, or what a search found. */
interface Lit { only: DrawnType | null; found: ReadonlySet<string> | null }

function GraphMap({ model, pending, onOpenThread, switcher }: { model: GraphModel; pending: number; onOpenThread: (rootMessageId: string) => void; switcher: ReactNode }) {
    const [picked, setPicked] = useState<string | null>(null)
    const [only, setOnly] = useState<DrawnType | null>(null)
    const [query, setQuery] = useState('')
    /** The search result the arrow keys are on. */
    const [active, setActive] = useState(0)
    const [tip, setTip] = useState<{ x: number; y: number; body: ReactNode } | null>(null)
    // A pick the graph no longer holds (its threads aged out, the space changed) is no pick.
    const shown = picked !== null && model.byNode.has(picked) ? picked : null
    const drawn = useMemo(() => projectGraph(model, shown), [model, shown])
    const results = useMemo(() => searchGraph(model, query), [model, query])
    const lit = useMemo<Lit>(() => ({ only, found: query.trim() ? new Set(results) : null }), [only, query, results])
    const pick = useCallback((id: string | null) => { setTip(null); setPicked(id) }, [])
    const search = (next: string) => { setQuery(next); setActive(0) }
    const choose = (id: string) => { pick(id); search('') }
    const types = DRAWN_TYPES.filter((type) => drawn.nodes.some((n) => n.type === type))

    if (drawn.nodes.length === 0) return <><GraphBar switcher={switcher} /><PageColumn className="flex flex-1 items-start"><EmptyState icon={<Network />} title="Nothing to draw yet">{pending > 0 ? `${count(pending, 'thread')} still to read.` : 'The graph fills in as threads here name topics, people and pull requests.'}</EmptyState></PageColumn></>

    return <>
        <GraphBar switcher={switcher}>
            <span className="text-muted-foreground">{[drawn.nodes.length < drawn.total ? `The ${drawn.nodes.length} strongest of ${drawn.total}. Search finds the rest.` : '', pending > 0 ? `${count(pending, 'thread')} still to read.` : ''].filter(Boolean).join(' ')}</span>
        </GraphBar>
        <div className="relative flex min-h-0 flex-1">
        {/* The canvas ends where an open card begins, so what a pick lights is framed beside the card, not under it. */}
        <div className={cn('flex min-h-0 min-w-0 flex-1', shown !== null && 'mr-[19rem]')}>
            <GraphCanvas drawn={drawn} model={model} picked={shown} lit={lit} onPick={pick} tip={tip} setTip={setTip} />
        </div>
        <div className="pointer-events-none absolute bottom-3 right-3 top-3 flex w-72 flex-col items-end gap-2">
            <Card variant="floating" size="sm" aria-label="Show only" className="pointer-events-auto w-44">
                <div className="mb-1 text-sm text-muted-foreground">Show only</div>
                {types.map((type) => <RowButton key={type} aria-pressed={only === type} selected={only === type} onClick={() => setOnly(only === type ? null : type)} className="flex items-center gap-2 px-1.5 py-1">
                    <Dot type={type} /><span className="truncate">{TYPE_LABEL[type]}</span><X className={cn('ml-auto size-3 text-muted-foreground', only !== type && 'invisible')} />
                </RowButton>)}
            </Card>
            {shown !== null && <NodeCard key={shown} model={model} id={shown} onPick={pick} onOpenThread={onOpenThread} />}
        </div>
        <div className="absolute bottom-3 left-1/2 w-72 max-w-[calc(100%-120px)] -translate-x-1/2">
            {/* Exception (kit/command): a combobox over the search field; the field keeps focus and drives it with the arrow keys. */}
            {query.trim() !== '' && <Card variant="floating" size="none" id="space-graph-results" role="listbox" aria-label="Search results" className="mb-1 p-1">
                {results.length === 0
                    ? <p className="px-2 py-1 text-muted-foreground">Nothing in the graph by that name.</p>
                    : results.map((id, i) => <RowButton key={id} id={`space-graph-result-${i}`} role="option" aria-selected={i === active} selected={i === active} tabIndex={-1} onMouseEnter={() => setActive(i)} onClick={() => choose(id)} className="flex items-center gap-2 px-2 py-1">
                        <Dot type={model.typeOf(id)} /><span className="min-w-0 flex-1 truncate">{labelOf(model, id)}</span><span className="shrink-0 text-muted-foreground">{TYPE_ONE[model.typeOf(id)]}</span>
                    </RowButton>)}
            </Card>}
            <SearchField value={query} onChange={(e) => search(e.target.value)} onClear={() => search('')} placeholder="Search the graph…" className="bg-raised shadow-md"
                role="combobox" aria-expanded={query.trim() !== ''} aria-controls="space-graph-results" aria-activedescendant={results.length > 0 && query.trim() !== '' ? `space-graph-result-${active}` : undefined}
                onKeyDown={(e) => {
                    if (results.length === 0) return
                    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); setActive((i) => (i + (e.key === 'ArrowDown' ? 1 : -1) + results.length) % results.length) }
                    else if (e.key === 'Enter') { e.preventDefault(); choose(results[Math.min(active, results.length - 1)] as string) }
                }} />
        </div>
        </div>
    </>
}

// --- the canvas ---------------------------------------------------------------------

function GraphCanvas({ drawn, model, picked, lit, onPick, tip, setTip }: {
    drawn: DrawnGraph
    model: GraphModel
    picked: string | null
    lit: Lit
    onPick: (id: string | null) => void
    tip: { x: number; y: number; body: ReactNode } | null
    setTip: (tip: { x: number; y: number; body: ReactNode } | null) => void
}) {
    const stage = useRef<HTMLDivElement>(null)
    const mount = useRef<HTMLDivElement>(null)
    const api = useRef<ForceGraphApi | null>(null)
    // What the canvas callbacks read. They are installed once; these change every render.
    const live = useRef({ drawn, model, picked, lit, hover: null as string | null, near: new Set<string>(), focusId: null as string | null, pointer: { x: 0, y: 0 }, colors: new Map<string, string>(), dark: false, onPick, setTip })
    live.current.drawn = drawn
    live.current.model = model
    live.current.picked = picked
    live.current.lit = lit
    live.current.onPick = onPick
    live.current.setTip = setTip

    // A hovered or picked node lights itself and what it is linked to; a search lights what it found and their links.
    const relight = useCallback(() => {
        const state = live.current
        const graph = api.current?.graphData()
        const present = new Set(graph?.nodes.map((n) => n.id))
        state.focusId = state.hover ?? (state.picked !== null && present.has(state.picked) ? state.picked : null)
        state.near = new Set()
        if (!graph) return
        const from = state.focusId ? new Set([state.focusId]) : state.lit.found
        if (!from) return
        for (const l of graph.links) { const a = endId(l.source), b = endId(l.target); if (from.has(a)) state.near.add(b); if (from.has(b)) state.near.add(a) }
        if (state.focusId) state.near.add(state.focusId)
    }, [])

    // Nothing picked: the whole map. A pick: it and what it is linked to, no closer than PICK_ZOOM.
    const frame = useCallback((ms = 600) => {
        const fg = api.current, state = live.current, box = stage.current
        if (!fg || !box) return
        const around = state.picked === null ? [] : fg.graphData().nodes.filter((n) => state.near.has(n.id) && n.x !== undefined && n.y !== undefined)
        if (around.length === 0) { fg.zoomToFit(ms, 60); return }
        const xs = around.map((n) => n.x ?? 0), ys = around.map((n) => n.y ?? 0)
        const [left, right, top, bottom] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)]
        fg.centerAt((left + right) / 2, (top + bottom) / 2, ms)
        fg.zoom(Math.min(PICK_ZOOM, (box.clientWidth - 200) / Math.max(1, right - left), (box.clientHeight - 200) / Math.max(1, bottom - top)), ms)
    }, [])

    useEffect(() => {
        const element = mount.current
        const container = stage.current
        if (!element || !container) return
        let disposed = false
        let observer: ResizeObserver | undefined
        const color = (name: string): string => {
            const state = live.current
            const dark = document.documentElement.classList.contains('dark')
            if (dark !== state.dark) { state.dark = dark; state.colors.clear() }
            let value = state.colors.get(name)
            if (value === undefined) state.colors.set(name, (value = getComputedStyle(container).getPropertyValue(name).trim()))
            return value
        }
        const radius = (n: SimNode): number => { const [floor, span] = RADIUS[n.type]; return floor + Math.sqrt(n.weight / live.current.drawn.max[n.type]) * span }
        const alpha = (n: SimNode): number => {
            const s = live.current
            if (s.focusId) return s.near.has(n.id) ? 1 : FADED
            if (s.lit.found) return s.lit.found.has(n.id) ? 1 : s.near.has(n.id) ? 0.55 : FADED
            return s.lit.only && n.type !== s.lit.only ? FADED : 1
        }
        const labels = (ctx: CanvasRenderingContext2D, scale: number): void => {
            const state = live.current
            const nodes = [...(api.current?.graphData().nodes ?? [])].filter((n) => n.x !== undefined && n.y !== undefined)
            // The lit ones claim their place first, then the heaviest.
            nodes.sort((a, b) => Number(b.id === state.focusId) - Number(a.id === state.focusId) || alpha(b) - alpha(a) || b.weight / state.drawn.max[b.type] - a.weight / state.drawn.max[a.type])
            const placed: { x: number; y: number; w: number; h: number }[] = []
            for (const n of nodes) {
                const strong = n.type === 'topic' || n.id === state.focusId
                const size = (n.id === state.focusId ? 13 : 12) / scale
                ctx.font = `${strong ? '600 ' : ''}${size}px ui-sans-serif, system-ui, sans-serif`
                const text = n.label.length > 32 ? `${n.label.slice(0, 31)}…` : n.label
                const w = ctx.measureText(text).width + 8 / scale, h = size + 5 / scale
                const x = (n.x ?? 0) - w / 2, gap = radius(n) + 3 / scale
                // Under its node, or over it when a heavier label has that place. One with neither is skipped: fewer labels, all readable.
                const y = [(n.y ?? 0) + gap, (n.y ?? 0) - gap - h].find((at) => !placed.some((p) => x < p.x + p.w && x + w > p.x && at < p.y + p.h && at + h > p.y))
                if (y === undefined) continue
                placed.push({ x, y, w, h })
                ctx.globalAlpha = Math.max(alpha(n), 0.35)
                ctx.fillStyle = color('--graph-halo')
                ctx.beginPath(); ctx.roundRect(x, y, w, h, 3 / scale); ctx.fill()
                ctx.fillStyle = color('--foreground')
                ctx.textAlign = 'center'; ctx.textBaseline = 'middle'
                ctx.fillText(text, n.x ?? 0, y + h / 2)
            }
            ctx.globalAlpha = 1
        }
        const nodeTip = (n: SimNode): ReactNode => <><div className="font-medium">{n.label}</div>
            <div className="text-sm text-muted-foreground">{TYPE_ONE[n.type]} · {count((live.current.model.byNode.get(n.id) ?? []).length, 'thread')}</div></>
        const linkTip = (l: SimLink): ReactNode => <><div className="font-medium">{labelOf(live.current.model, endId(l.source))} and {labelOf(live.current.model, endId(l.target))}</div>
            <div className="text-sm text-muted-foreground">Share {count(l.threads, 'thread')}</div></>
        void import('force-graph').then(({ default: ForceGraph }) => {
            if (disposed) return
            // eslint-disable-next-line @typescript-eslint/no-explicit-any -- force-graph's builder types do not survive a custom node shape; the calls below are its documented API
            const fg: any = new (ForceGraph as any)(element)
            const maxLink = () => Math.max(1e-9, ...live.current.drawn.links.map((l) => l.weight))
            fg.backgroundColor('transparent').nodeId('id').nodeLabel(() => '').nodeVal((n: SimNode) => radius(n) ** 2 / 4)
                .linkCurvature(0.18)
                .linkColor((l: SimLink) => {
                    const s = live.current, a = endId(l.source), b = endId(l.target)
                    if (s.focusId) return a === s.focusId || b === s.focusId ? color(`--graph-${s.drawn.nodes.find((n) => n.id === s.focusId)?.type ?? 'topic'}`) : color('--graph-edge-faint')
                    if (s.lit.found) return s.lit.found.has(a) || s.lit.found.has(b) ? color('--graph-edge') : color('--graph-edge-faint')
                    if (s.lit.only) { const type = (id: string) => s.drawn.nodes.find((n) => n.id === id)?.type; return type(a) === s.lit.only && type(b) === s.lit.only ? color('--graph-edge') : color('--graph-edge-faint') }
                    return color('--graph-edge')
                })
                .linkWidth((l: SimLink) => { const s = live.current, on = s.focusId !== null && (endId(l.source) === s.focusId || endId(l.target) === s.focusId); return on ? 2 : 0.8 + Math.sqrt(l.weight / maxLink()) * 1.8 })
                .nodeCanvasObject((n: SimNode, ctx: CanvasRenderingContext2D, scale: number) => {
                    const s = live.current, r = radius(n), x = n.x ?? 0, y = n.y ?? 0
                    ctx.globalAlpha = alpha(n)
                    if (n.id === s.picked) { ctx.fillStyle = color(`--graph-${n.type}`); ctx.globalAlpha = 0.2; ctx.beginPath(); ctx.arc(x, y, r + 7 / scale, 0, 2 * Math.PI); ctx.fill(); ctx.globalAlpha = 1 }
                    ctx.fillStyle = color(`--graph-${n.type}`)
                    ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill()
                    ctx.lineWidth = (n.id === s.hover ? 2.5 : 1.5) / scale
                    ctx.strokeStyle = color(n.id === s.hover ? '--foreground' : '--background')
                    ctx.stroke()
                    ctx.globalAlpha = 1
                })
                .nodePointerAreaPaint((n: SimNode, paint: string, ctx: CanvasRenderingContext2D) => { ctx.fillStyle = paint; ctx.beginPath(); ctx.arc(n.x ?? 0, n.y ?? 0, radius(n) + 3, 0, 2 * Math.PI); ctx.fill() })
                .onRenderFramePost(labels)
                .onNodeHover((n: SimNode | null) => { const s = live.current; s.hover = n?.id ?? null; element.style.cursor = n ? 'pointer' : ''; relight(); s.setTip(n ? { ...s.pointer, body: nodeTip(n) } : null) })
                .onLinkHover((l: SimLink | null) => { const s = live.current; if (!s.hover) s.setTip(l ? { ...s.pointer, body: linkTip(l) } : null) })
                .onNodeClick((n: SimNode) => live.current.onPick(n.id))
                .onNodeDragEnd((n: SimNode) => { n.fx = n.x; n.fy = n.y })
                .onBackgroundClick(() => live.current.onPick(null))
                .cooldownTime(7000).d3VelocityDecay(0.35)
            // Few nodes, every one labelled: they are pushed well apart, and a link pulls weakly so a person in most threads does not gather the map onto themselves.
            fg.d3Force('charge').strength(-420).distanceMax(320)
            fg.d3Force('link').distance(70).strength(0.25)
            // Framed when it first settles, and again whenever a pick has brought nodes in.
            fg.onEngineStop(() => frame())
            setTimeout(() => frame(), 3000)
            const fit = () => fg.width(container.clientWidth).height(container.clientHeight)
            observer = new ResizeObserver(fit)
            observer.observe(container)
            fit()
            api.current = fg as ForceGraphApi
            fg.graphData({ nodes: live.current.drawn.nodes.map((n) => ({ ...n })), links: live.current.drawn.links.map((l) => ({ ...l })) })
            relight()
        })
        return () => { disposed = true; observer?.disconnect(); api.current?._destructor(); api.current = null }
    }, [relight, frame])

    // New data keeps each node where it was; what a pick brings in starts beside the pick, not at the origin.
    // A pick that brings nothing leaves the simulation alone, so the map does not stir under the reader.
    const held = useRef('')
    useEffect(() => {
        const fg = api.current
        const signature = [...drawn.nodes.map((n) => n.id), ...drawn.links.map((l) => `${l.source}|${l.target}`)].sort().join('\n')
        if (fg && signature !== held.current) {
            const old = new Map(fg.graphData().nodes.map((n) => [n.id, n]))
            const beside = picked !== null ? old.get(picked) : undefined
            fg.graphData({
                nodes: drawn.nodes.map((n, i) => Object.assign(old.get(n.id) ?? (beside?.x !== undefined && beside.y !== undefined ? { x: beside.x + 30 * Math.cos(i), y: beside.y + 30 * Math.sin(i) } : {}), n) as SimNode),
                links: drawn.links.map((l) => ({ ...l })),
            })
        }
        held.current = signature
        relight()
    }, [drawn, picked, relight])

    // After the card has opened or closed and the canvas has its new width (the ResizeObserver above).
    useEffect(() => {
        live.current.hover = null
        relight()
        const timer = setTimeout(() => frame(), 60)
        return () => clearTimeout(timer)
    }, [picked, relight, frame])
    useEffect(() => { relight() }, [lit, relight])

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && live.current.picked !== null && !(e.target instanceof HTMLInputElement)) live.current.onPick(null) }
        document.addEventListener('keydown', onKey)
        return () => document.removeEventListener('keydown', onKey)
    }, [])

    const zoomBy = (factor: number) => { const fg = api.current; if (fg) fg.zoom(fg.zoom() * factor, 300) }
    return <div ref={stage} className="relative min-h-0 min-w-0 flex-1 overflow-hidden"
        onMouseMove={(e) => { const box = e.currentTarget.getBoundingClientRect(); live.current.pointer = { x: Math.min(e.clientX - box.left + 14, box.width - 300), y: Math.min(e.clientY - box.top + 14, box.height - 80) } }}
        onMouseLeave={() => setTip(null)}>
        <div ref={mount} className="absolute inset-0" />
        {tip && <Card variant="floating" size="none" role="tooltip" className="pointer-events-none absolute z-10 max-w-72 px-3 py-2" style={{ left: tip.x, top: tip.y }}>{tip.body}</Card>}
        <div className="absolute bottom-3 left-3 flex flex-col gap-1">
            <IconButton variant="outline" size="lg" label="Zoom in" onClick={() => zoomBy(1.5)}><Plus className="size-3.5" /></IconButton>
            <IconButton variant="outline" size="lg" label="Zoom out" onClick={() => zoomBy(1 / 1.5)}><Minus className="size-3.5" /></IconButton>
            <IconButton variant="outline" size="lg" label="Fit the graph" onClick={() => frame(500)}><Maximize2 className="size-3.5" /></IconButton>
        </div>
    </div>
}

// --- the card -------------------------------------------------------------------------

/** What picking a node opens: what it is, the things it shares threads with, and those threads, each one a click from the thread itself. */
function NodeCard({ model, id, onPick, onOpenThread }: { model: GraphModel; id: string; onPick: (id: string | null) => void; onOpenThread: (rootMessageId: string) => void }) {
    const entity = model.entities.get(id)
    const type = model.typeOf(id)
    const member = type === 'person' || type === 'agent'
    const partners = useMemo(() => partnersOf(model, id), [model, id])
    // A topic's threads by what they weigh; a person's by when, since "what are they on now" is the question.
    const threads = useMemo(() => [...(model.byNode.get(id) ?? [])].sort((a, b) => (member ? Date.parse(b.thread.lastAt) - Date.parse(a.thread.lastAt) : b.weight - a.weight)), [model, id, member])
    const latest = threads.reduce((at, e) => Math.max(at, Date.parse(e.thread.lastAt)), 0)
    const of = (...types: GraphNodeType[]): Partner[] => partners.filter((p) => types.includes(p.type) && model.here(p.id))
    const partnerRow = (p: Partner) => <RowButton key={p.id} onClick={() => onPick(p.id)} className={cn(CARD_ROW, 'flex items-center gap-2')}>
        <Dot type={p.type} /><span className="min-w-0 flex-1 truncate" title={labelOf(model, p.id)}>{labelOf(model, p.id)}</span>
    </RowButton>
    const people = <CardRows title={type === 'topic' ? 'Who works on it' : member ? 'Works with' : 'Who worked on it'} items={of('person', 'agent')} row={partnerRow} />
    const topics = <CardRows title={member ? 'Works on' : type === 'topic' ? 'Comes up with' : 'About'} items={of('topic')} row={partnerRow} />
    const references = <CardRows title="PRs and issues" items={of('reference')} row={partnerRow} />
    const threadRows = <CardRows title={member ? 'Recent threads' : 'Threads'} items={threads} row={(e) => <RowButton key={e.threadId} onClick={() => onOpenThread(e.thread.rootMessageId)} title="Open the thread" className={cn(CARD_ROW, 'flex items-baseline gap-2')}>
        <span className="line-clamp-2 min-w-0 flex-1 break-words">{e.thread.title}</span><Badge variant="outline" size="md" pill>{e.thread.kind}</Badge>
    </RowButton>} />
    return <Card variant="floating" size="md" aria-label={entity?.label ?? id} className="pointer-events-auto relative min-h-0 w-full overflow-y-auto">
        <IconButton label="Close" size="sm" className="absolute right-2 top-2" onClick={() => onPick(null)}><X className="size-3.5" /></IconButton>
        <div className="flex items-center gap-2 pr-6"><Dot type={type} /><SectionTitle className="min-w-0 break-words">{entity?.label ?? id}</SectionTitle></div>
        <p className="mt-0.5 text-sm text-muted-foreground">{TYPE_ONE[type]}{entity?.category ? ` · ${CATEGORY[entity.category] ?? entity.category}` : ''} · {count(threads.length, 'thread')}{latest > 0 ? ` · latest ${dateOf(new Date(latest).toISOString())}` : ''}</p>
        {entity && entity.aliases.length > 0 && <p className="text-sm text-muted-foreground">Also “{entity.aliases.join('”, “')}”</p>}
        {entity?.url && <a href={entity.url} target="_blank" rel="noreferrer" className="mt-1 inline-block text-base text-link hover:underline">Open on GitHub</a>}
        {member ? <>{topics}{threadRows}{references}{people}</> : type === 'topic' ? <>{people}{threadRows}{references}{topics}</> : <>{threadRows}{topics}{people}</>}
    </Card>
}
