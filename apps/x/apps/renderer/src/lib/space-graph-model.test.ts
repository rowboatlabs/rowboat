import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { buildGraphModel, GRAPH_SETTINGS, partnersOf, projectGraph, searchGraph, threadNodeId, type GraphSettings } from './space-graph-model'

const NOW = '2026-11-12T00:00:00.000Z'
const daysAgo = (n: number) => new Date(Date.parse(NOW) - n * 86_400_000).toISOString()
const thread = (id: string, over: Partial<spaces.GraphThread> = {}): spaces.GraphThread => ({
    rootMessageId: id, title: `Thread ${id}`, startedAt: daysAgo(1), lastAt: daysAgo(1), messageCount: 3,
    kind: 'feature', kindProbability: 0.9, resolved: 0.1, decision: 0.1, importance: 2, ...over,
})
const edge = (root: string, entityId: string, days: number, over: Partial<spaces.GraphEdge> = {}): spaces.GraphEdge => ({
    rootMessageId: root, entityId, relation: 'subject', probability: 0.9, strength: 0.9, events: [{ at: daysAgo(days), share: 1 }], ...over,
})
const entity = (id: string, kind: spaces.GraphEntityKind, label: string, memberId?: string): spaces.GraphEntity => ({ id, kind, label, aliases: [], ...(memberId ? { memberId } : {}) })

const graph: spaces.SpaceGraph = {
    status: 'ready', now: NOW, pending: 0,
    threads: [thread('A'), thread('B'), thread('OLD', { decision: 0.9, importance: 3.5 }), thread('STANDUP', { kind: 'routine' })],
    entities: [entity('topic:harbor', 'topic', 'Harbor'), entity('topic:billing', 'topic', 'Billing'), entity('member:sam', 'member', 'Sam', 'sam'), entity('member:bot', 'member', 'Bot', 'bot')],
    edges: [
        edge('A', 'topic:harbor', 1), edge('A', 'member:sam', 1), edge('A', 'member:bot', 1),
        edge('B', 'topic:harbor', 2), edge('B', 'topic:billing', 2), edge('B', 'member:sam', 2),
        edge('OLD', 'topic:billing', 400), edge('STANDUP', 'member:sam', 1),
    ],
}
const settings = (over: Partial<GraphSettings> = {}): GraphSettings => ({ ...GRAPH_SETTINGS, ...over })
const ROSTER = new Map<string, 'person' | 'agent'>([['sam', 'person'], ['bot', 'agent']])

describe('the space graph model', () => {
    it('types members as people or agents from the roster, and leaves out thread kinds and node types that are switched off', () => {
        const model = buildGraphModel(graph, settings({ keep: 100 }), ROSTER)
        expect(model.typeOf('member:sam')).toBe('person')
        expect(model.typeOf('member:bot')).toBe('agent')
        expect(model.typeOf(threadNodeId('A'))).toBe('thread')
        expect(model.byNode.has(threadNodeId('STANDUP'))).toBe(false)
        const noAgents = buildGraphModel(graph, settings({ keep: 100, types: new Set(['person', 'topic']) }), ROSTER)
        expect(noAgents.byNode.has('member:bot')).toBe(false)
    })

    it('prunes the weakest edges, but the decision floor holds a notable decision thread however old', () => {
        const pruned = buildGraphModel(graph, settings({ keep: 30 }), ROSTER)
        const old = pruned.edges.find((e) => e.edge.rootMessageId === 'OLD')!
        expect(old.weight).toBeLessThan(pruned.cut)
        expect(old.kept).toBe(true)
        expect(buildGraphModel(graph, settings({ keep: 30, floor: false }), ROSTER).edges.find((e) => e.edge.rootMessageId === 'OLD')!.kept).toBe(false)
        expect(pruned.edges.filter((e) => e.kept).length).toBeLessThan(pruned.edges.length)
    })

    it('a longer half-life gives old activity its weight back', () => {
        const weightOfOld = (halfLifeDays: number) => buildGraphModel(graph, settings({ halfLifeDays }), ROSTER).edges.find((e) => e.edge.rootMessageId === 'OLD')!.threadSide
        expect(weightOfOld(Infinity)).toBe(1)
        expect(weightOfOld(60)).toBeLessThan(0.02)
    })

    it('draws no threads: two things are linked by the threads they share', () => {
        const drawn = projectGraph(buildGraphModel(graph, settings({ keep: 100 }), ROSTER))
        expect(drawn.nodes.map((n) => n.id).sort()).toEqual(['member:bot', 'member:sam', 'topic:billing', 'topic:harbor'])
        const link = drawn.links.find((l) => l.source === 'member:sam' && l.target === 'topic:harbor')!
        expect(link.threads).toBe(2)
        // Sizes scale within a type, so the one person in every thread does not shrink the topics.
        expect(drawn.max.person).toBe(drawn.nodes.find((n) => n.id === 'member:sam')!.weight)
        expect(drawn.max.topic).toBe(drawn.nodes.find((n) => n.id === 'topic:harbor')!.weight)
    })

    it('draws the heaviest of each type, and a pick brings itself and what it is closest to', () => {
        const topics = Array.from({ length: 30 }, (_unused, i) => `topic:t${String(i).padStart(2, '0')}`)
        const busy: spaces.SpaceGraph = {
            ...graph,
            threads: topics.map((_unused, i) => thread(`T${i}`)),
            entities: [...topics.map((id) => entity(id, 'topic', id.slice(6))), entity('member:sam', 'member', 'Sam', 'sam'), entity('reference:acme/x#7', 'reference', '#7')],
            // Later topics are older, so lighter; the pull request is in the lightest topic's thread only.
            edges: [...topics.flatMap((id, i) => [edge(`T${i}`, id, i * 3), edge(`T${i}`, 'member:sam', i * 3)]), edge('T29', 'reference:acme/x#7', 87)],
        }
        const model = buildGraphModel(busy, settings({ keep: 100 }), ROSTER)
        const drawn = projectGraph(model)
        expect(drawn.nodes.filter((n) => n.type === 'topic')).toHaveLength(20)
        expect(drawn.nodes.some((n) => n.id === 'topic:t29')).toBe(false)
        expect(drawn.total).toBe(32)
        const picked = projectGraph(model, 'topic:t29')
        expect(picked.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['topic:t29', 'reference:acme/x#7', 'member:sam']))
        expect(picked.links.some((l) => [l.source, l.target].sort().join() === 'reference:acme/x#7,topic:t29')).toBe(true)
    })

    it('leaves out of the first view a technology or a practice, and a member who has left; search still finds them', () => {
        const generic: spaces.SpaceGraph = {
            ...graph,
            entities: [...graph.entities, { ...entity('topic:api', 'topic', 'API'), category: 'technology', aliases: ['REST API'] }, entity('member:gone', 'member', 'A former member', 'gone')],
            edges: [...graph.edges, edge('A', 'topic:api', 1), edge('A', 'member:gone', 1)],
        }
        const model = buildGraphModel(generic, settings({ keep: 100 }), ROSTER)
        const ids = projectGraph(model).nodes.map((n) => n.id)
        expect(ids).not.toContain('topic:api')
        expect(ids).not.toContain('member:gone')
        expect(searchGraph(model, 'rest')).toEqual(['topic:api'])
        expect(projectGraph(model, 'topic:api').nodes.map((n) => n.id)).toContain('topic:api')
    })

    it('a pick below the prune line is still drawn, with a line to what shares its threads', () => {
        const model = buildGraphModel(graph, settings({ keep: 30, floor: false }), ROSTER)
        expect(model.byNode.get('topic:billing')!.some((e) => e.kept)).toBe(false)
        expect(projectGraph(model).nodes.map((n) => n.id)).not.toContain('topic:billing')
        const picked = projectGraph(model, 'topic:billing')
        expect(picked.nodes.map((n) => n.id)).toEqual(expect.arrayContaining(['topic:billing', 'topic:harbor', 'member:sam']))
        expect(picked.links.some((l) => [l.source, l.target].sort().join() === 'member:sam,topic:billing')).toBe(true)
        expect(partnersOf(model, 'topic:billing').map((p) => p.id)).toEqual(expect.arrayContaining(['topic:harbor', 'member:sam']))
    })

    it('search: a name that starts with the query comes before one that only holds it, and an empty query finds nothing', () => {
        const model = buildGraphModel(graph, settings({ keep: 100 }), ROSTER)
        expect(searchGraph(model, 'b')).toEqual(['topic:billing', 'member:bot', 'topic:harbor'])
        expect(searchGraph(model, ' ')).toEqual([])
        expect(searchGraph(model, 'nothing')).toEqual([])
    })

    it('partners: what shares a node\'s threads, strongest first', () => {
        const model = buildGraphModel(graph, settings({ keep: 100 }), ROSTER)
        const partners = partnersOf(model, 'member:bot').map((p) => p.id)
        expect(partners).toEqual(expect.arrayContaining(['topic:harbor', 'member:sam']))
        expect(partners).not.toContain('topic:billing')
        expect(partnersOf(model, 'member:sam').find((p) => p.id === 'topic:harbor')).toMatchObject({ type: 'topic', threads: 2 })
        expect(partnersOf(model, 'topic:nothing')).toEqual([])
    })
})
