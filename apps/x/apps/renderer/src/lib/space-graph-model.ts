import { spaces } from '@x/shared'

// The space graph as the view draws it (harbor spec §8 Space graph,
// 2026-11-12). The server sends threads, entities and edges with their
// events; the weight of an edge is computed here, on read, by the protocol's
// weighGraph, so the view never asks the server
// for one. Pure: no canvas, no React, tested on its own.

export type GraphNodeType = 'person' | 'agent' | 'topic' | 'reference' | 'code' | 'thread'

export interface GraphSettings {
    types: ReadonlySet<GraphNodeType>
    kinds: ReadonlySet<spaces.GraphThreadKind>
    halfLifeDays: number
    /** Percent of edges kept, strongest first. */
    keep: number
    importance: boolean
    /** Edges of a notable decision thread are kept whatever their weight. */
    floor: boolean
}

// What the view reads the graph with. These were sliders and checkboxes until
// 2026-12-09 (Arjun, "agents shortcut" in rowboat: "remove unnecessary
// filter, keep it clean"); the values are the ones they started at.
// Standups and greetings are most of a busy space's threads and none of what a
// reader opens the graph for, so they are left out (the 2026-11-12 experiment:
// 421 of 869 threads). Code identifiers are left out for the same reason.
export const GRAPH_SETTINGS: GraphSettings = {
    types: new Set<GraphNodeType>(['person', 'agent', 'topic', 'reference']),
    kinds: new Set<spaces.GraphThreadKind>(['feature', 'bug', 'decision', 'question', 'review', 'ops', 'idea']),
    halfLifeDays: 60,
    keep: 30,
    importance: true,
    floor: true,
}

export interface ModelEdge extends spaces.WeighedEdge {
    /** The thread's node id. */
    threadId: string
    /** Drawn: above the prune line, or held by the decision floor. */
    kept: boolean
}

export interface GraphModel {
    edges: ModelEdge[]
    /** Every edge of a node, thread or entity, pruned or not. */
    byNode: Map<string, ModelEdge[]>
    /** The weight of the weakest edge the prune line keeps. */
    cut: number
    max: number
    entities: Map<string, spaces.GraphEntity>
    threads: Map<string, spaces.GraphThread>
    typeOf: (id: string) => GraphNodeType
    /** False for a member who has left: several read "A former member", so they are drawn only when picked. */
    here: (id: string) => boolean
    /** Every node's edge weights summed, pruned or not: what search and a card's lists order by. */
    weight: Map<string, number>
}

export const threadNodeId = (rootMessageId: string): string => `thread:${rootMessageId}`

/** `roster` is who is in the space now, and which of them are agents: the graph's members carry no kind. */
export function buildGraphModel(graph: spaces.SpaceGraph, settings: GraphSettings, roster: ReadonlyMap<string, 'person' | 'agent'>): GraphModel {
    const entities = new Map(graph.entities.map((e) => [e.id, e]))
    const threads = new Map(graph.threads.map((t) => [threadNodeId(t.rootMessageId), t]))
    const typeOf = (id: string): GraphNodeType => {
        if (id.startsWith('thread:')) return 'thread'
        const entity = entities.get(id)
        if (!entity || entity.kind === 'code') return 'code'
        if (entity.kind === 'member') return entity.memberId !== undefined && roster.get(entity.memberId) === 'agent' ? 'agent' : 'person'
        return entity.kind
    }
    const shownThreads = graph.threads.filter((t) => settings.kinds.has(t.kind))
    const shownRoots = new Set(shownThreads.map((t) => t.rootMessageId))
    const shownEdges = graph.edges.filter((e) => shownRoots.has(e.rootMessageId) && entities.has(e.entityId) && settings.types.has(typeOf(e.entityId)))
    const weighed = spaces.weighGraph({ now: graph.now, threads: shownThreads, edges: shownEdges }, { halfLifeDays: settings.halfLifeDays, importance: settings.importance })
    const sorted = [...weighed].sort((a, b) => b.weight - a.weight)
    const cut = sorted[Math.max(0, Math.ceil(sorted.length * settings.keep / 100) - 1)]?.weight ?? 0
    const edges: ModelEdge[] = weighed.map((w) => ({ ...w, threadId: threadNodeId(w.edge.rootMessageId), kept: w.weight >= cut || (settings.floor && w.floor) }))
    const byNode = new Map<string, ModelEdge[]>()
    for (const edge of edges) for (const id of [edge.threadId, edge.edge.entityId]) {
        const list = byNode.get(id)
        if (list) list.push(edge)
        else byNode.set(id, [edge])
    }
    const weight = new Map([...byNode].map(([id, list]) => [id, list.reduce((sum, e) => sum + e.weight, 0)]))
    return { edges, byNode, cut, max: sorted[0]?.weight ?? 1, entities, threads, typeOf, weight, here: (id) => { const entity = entities.get(id); return entity?.kind !== 'member' || (entity.memberId !== undefined && roster.has(entity.memberId)) } }
}

/** What the map draws: threads are never nodes, they are what a line between two things stands for. */
export type DrawnType = 'topic' | 'person' | 'agent' | 'reference'
export const DRAWN_TYPES: readonly DrawnType[] = ['topic', 'person', 'agent', 'reference']

export interface DrawnNode {
    id: string
    type: DrawnType
    label: string
    /** Sum of the node's kept edge weights: its size, against the heaviest of its type. */
    weight: number
}

export interface DrawnLink {
    source: string
    target: string
    weight: number
    /** The threads the two share. */
    threads: number
}

export interface DrawnGraph {
    nodes: DrawnNode[]
    links: DrawnLink[]
    /** The heaviest node of each type: what sizes scale against, so five people do not shrink every topic to a dot. */
    max: Record<DrawnType, number>
    /** Everything the graph could draw. The map shows the heaviest, and search reaches the rest. */
    total: number
}

export function labelOf(model: GraphModel, id: string): string {
    return id.startsWith('thread:') ? model.threads.get(id)?.title ?? 'A thread' : model.entities.get(id)?.label ?? id
}

const isDrawn = (type: GraphNodeType): type is DrawnType => (DRAWN_TYPES as readonly GraphNodeType[]).includes(type)

// A busy space has hundreds of topics and pull requests (rowboat, 2026-12-09:
// 236 topics, 365 references, 987 threads), and drawn together they are a
// hairball nobody reads. The map draws the heaviest of each type; a picked
// node brings itself and what it is closest to.
const DRAWN_PER_TYPE: Record<DrawnType, number> = { topic: 20, person: 6, agent: 7, reference: 8 }
const PICKED_PARTNERS = 6
/** Strongest links kept per node; a pull request hangs off the one thing it is most about. */
const LINKS_PER_NODE = 2
const LINKS_PER_REFERENCE = 1
// "API", "HTTP" and "PRs" were among rowboat's heaviest topics and say nothing
// about it: a technology or a practice is drawn only when it is picked.
const GENERIC: ReadonlySet<string | undefined> = new Set<NonNullable<spaces.GraphEntity['category']>>(['practice', 'technology'])

export interface Partner {
    id: string
    type: GraphNodeType
    /** What the two share, by the weights of their edges to the threads they are both in. */
    weight: number
    threads: number
}

/**
 * What shares threads with a node, strongest first: two hops, never stored.
 * Pruned edges count here. The prune line keeps the first view readable; a
 * reader who picked one thing is asking for all of it, and the weakest come
 * last.
 */
export function partnersOf(model: GraphModel, id: string): Partner[] {
    const out = new Map<string, Partner>()
    for (const mine of model.byNode.get(id) ?? []) {
        for (const theirs of model.byNode.get(mine.threadId) ?? []) {
            const other = theirs.edge.entityId
            if (other === id) continue
            const partner = out.get(other) ?? { id: other, type: model.typeOf(other), weight: 0, threads: 0 }
            partner.weight += Math.sqrt(mine.weight * theirs.weight)
            partner.threads++
            out.set(other, partner)
        }
    }
    return [...out.values()].sort((a, b) => b.weight - a.weight)
}

/** Everything whose name or other wording holds the query, drawn or not: a name that starts with it first, then the heaviest. */
export function searchGraph(model: GraphModel, query: string, limit = 8): string[] {
    const q = query.trim().toLowerCase()
    if (!q) return []
    const hits: { id: string; starts: boolean; weight: number }[] = []
    for (const [id, entity] of model.entities) {
        if (!model.byNode.has(id)) continue
        const names = [entity.label, ...entity.aliases].map((n) => n.toLowerCase())
        if (!names.some((n) => n.includes(q))) continue
        hits.push({ id, starts: names.some((n) => n.startsWith(q)), weight: model.weight.get(id) ?? 0 })
    }
    return hits.sort((a, b) => Number(b.starts) - Number(a.starts) || b.weight - a.weight).slice(0, limit).map((h) => h.id)
}

export function projectGraph(model: GraphModel, picked: string | null = null): DrawnGraph {
    const kept = model.edges.filter((e) => e.kept)
    const weights = new Map<string, number>()
    for (const e of kept) weights.set(e.edge.entityId, (weights.get(e.edge.entityId) ?? 0) + e.weight)
    const drawable = [...weights.keys()].filter((id) => isDrawn(model.typeOf(id)))

    const chosen = new Set<string>()
    for (const type of DRAWN_TYPES) {
        drawable
            .filter((id) => model.typeOf(id) === type && model.here(id) && !GENERIC.has(model.entities.get(id)?.category))
            .sort((a, b) => (weights.get(b) ?? 0) - (weights.get(a) ?? 0))
            .slice(0, DRAWN_PER_TYPE[type])
            .forEach((id) => chosen.add(id))
    }
    // A pick is drawn whatever it weighs, with what it is closest to: search reaches things the prune line hides.
    const around = picked !== null && model.byNode.has(picked) && isDrawn(model.typeOf(picked)) ? partnersOf(model, picked).filter((p) => isDrawn(p.type)).slice(0, PICKED_PARTNERS) : []
    if (picked !== null && around.length > 0) {
        chosen.add(picked)
        for (const partner of around) chosen.add(partner.id)
    }

    // Two things are linked through the threads they share.
    const byThread = new Map<string, ModelEdge[]>()
    for (const e of kept) {
        if (!chosen.has(e.edge.entityId)) continue
        const list = byThread.get(e.threadId)
        if (list) list.push(e)
        else byThread.set(e.threadId, [e])
    }
    type Pair = DrawnLink & { strength: number }
    const pairs = new Map<string, Pair>()
    for (const list of byThread.values()) {
        for (let i = 0; i < list.length; i++) for (let j = i + 1; j < list.length; j++) {
            const [a, b] = [list[i] as ModelEdge, list[j] as ModelEdge].sort((x, y) => (x.edge.entityId < y.edge.entityId ? -1 : 1)) as [ModelEdge, ModelEdge]
            const key = `${a.edge.entityId}|${b.edge.entityId}`
            const pair = pairs.get(key) ?? { source: a.edge.entityId, target: b.edge.entityId, weight: 0, threads: 0, strength: 0 }
            pair.weight += Math.sqrt(a.weight * b.weight)
            pair.threads++
            pairs.set(key, pair)
        }
    }
    const perNode = new Map<string, Pair[]>()
    for (const pair of pairs.values()) {
        // Against what each end weighs in all, or the busiest people would be everyone's strongest link.
        pair.strength = pair.weight / Math.sqrt((weights.get(pair.source) || 1) * (weights.get(pair.target) || 1))
        for (const id of [pair.source, pair.target]) {
            const list = perNode.get(id)
            if (list) list.push(pair)
            else perNode.set(id, [pair])
        }
    }
    const links = new Set<Pair>()
    for (const [id, list] of perNode) {
        const keep = model.typeOf(id) === 'reference' ? LINKS_PER_REFERENCE : LINKS_PER_NODE
        for (const pair of list.sort((a, b) => b.strength - a.strength).slice(0, keep)) links.add(pair)
    }
    // A picked node has a line to each thing it brought, kept edge or not.
    for (const partner of around) {
        const [source, target] = [picked as string, partner.id].sort() as [string, string]
        links.add(pairs.get(`${source}|${target}`) ?? { source, target, weight: partner.weight, threads: partner.threads, strength: 0 })
    }

    const linked = new Set([...links].flatMap((l) => [l.source, l.target]))
    const nodes = new Map<string, DrawnNode>()
    for (const id of chosen) if (linked.has(id)) nodes.set(id, { id, type: model.typeOf(id) as DrawnType, label: labelOf(model, id), weight: weights.get(id) ?? model.weight.get(id) ?? 0 })

    const max = { topic: 1e-9, person: 1e-9, agent: 1e-9, reference: 1e-9 }
    for (const n of nodes.values()) max[n.type] = Math.max(max[n.type], n.weight)
    return { nodes: [...nodes.values()], links: [...links].map(({ source, target, weight, threads }) => ({ source, target, weight, threads })), max, total: drawable.length }
}
