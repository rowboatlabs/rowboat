import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { buildTeamMap, tiesOf, TEAM_LINE_MIN } from './space-team-model'

const member = (id: string, kind: 'human' | 'agent', over: Partial<spaces.Member> = {}): spaces.Member => ({ id, displayName: id, kind, role: 'member', ...over })
const link = (fromId: string, agentId: string, count: number): spaces.SpaceTeam['links'][number] => ({ fromId, agentId, count, lastAt: '2026-12-09T00:00:00.000Z' })
const members = [
    member('arjun', 'human'), member('ram', 'human'), member('prakhar', 'human'),
    member('claude', 'agent'), member('oss-pm', 'agent'), member('codex', 'agent'), member('quiet', 'agent'), member('idle', 'agent'),
    member('discord', 'agent', { agentKind: 'connection' }),
]
const team: spaces.SpaceTeam = {
    since: '2026-11-09T00:00:00.000Z',
    links: [link('arjun', 'claude', 392), link('ram', 'claude', 221), link('oss-pm', 'claude', 53), link('claude', 'oss-pm', 38), link('arjun', 'oss-pm', 13), link('ram', 'codex', 8), link('arjun', 'quiet', 2), link('gone', 'claude', 57)],
}
const at = (map: ReturnType<typeof buildTeamMap>, id: string) => map.nodes.find((n) => n.id === id)!

describe('the space team map', () => {
    it('draws the lines with enough requests and the members on them, and folds the rest away', () => {
        const map = buildTeamMap(team, members)
        expect(map.links.map((l) => `${l.from}>${l.to}:${l.count}`)).toEqual(['arjun>claude:392', 'ram>claude:221', 'oss-pm>claude:53', 'claude>oss-pm:38', 'arjun>oss-pm:13', 'ram>codex:8'])
        expect(map.links.every((l) => l.count >= TEAM_LINE_MIN)).toBe(true)
        expect(map.nodes.map((n) => n.id).sort()).toEqual(['arjun', 'claude', 'codex', 'oss-pm', 'ram'])
        expect(map.max).toBe(392)
        // The two requests of `quiet` are counted, though no line is drawn for them; the member who left is not.
        expect(map.requests).toBe(727)
        // A space connection's member is not an agent anyone asks.
        expect(map).toMatchObject({ people: 3, agents: 5, folded: { people: 1, agents: 2 } })
        expect(at(map, 'claude')).toMatchObject({ kind: 'agent', got: 666, asked: 38, idle: false })
        expect(at(map, 'arjun')).toMatchObject({ kind: 'person', asked: 405, got: 0 })
    })

    it('puts people on top, busiest first, each over the agents they ask most', () => {
        const map = buildTeamMap(team, members)
        expect(at(map, 'arjun').y).toBe(at(map, 'ram').y)
        expect(at(map, 'arjun').x).toBeLessThan(at(map, 'ram').x)
        for (const agent of ['claude', 'oss-pm', 'codex']) expect(at(map, agent).y).toBeGreaterThan(at(map, 'arjun').y)
        // Claude Code and oss-pm are asked most by Arjun; Codex only by Ramnique.
        expect(at(map, 'claude').x).toBeLessThan(at(map, 'codex').x)
        expect(at(map, 'oss-pm').x).toBeLessThan(at(map, 'codex').x)
        expect(at(map, 'codex').x).toBe(at(map, 'ram').x)
        // Ramnique asks Claude Code too, so of Arjun's two it is the one on Ramnique's side.
        expect(at(map, 'oss-pm').x).toBeLessThan(at(map, 'claude').x)
        expect(map.width).toBeGreaterThan(at(map, 'codex').x)
    })

    it('an agent asked mostly by another agent sits with it, under the same person', () => {
        const chained = buildTeamMap({ since: team.since, links: [link('arjun', 'oss-pm', 20), link('oss-pm', 'claude', 50), link('ram', 'codex', 9)] }, members)
        expect(at(chained, 'claude').x).toBeLessThan(at(chained, 'ram').x)
        expect(at(chained, 'codex').x).toBe(at(chained, 'ram').x)
        // Two agents that only ask each other have no person over them, and are still drawn.
        const loop = buildTeamMap({ since: team.since, links: [link('oss-pm', 'claude', 9), link('claude', 'oss-pm', 8)] }, members)
        expect(loop.nodes.map((n) => n.id).sort()).toEqual(['claude', 'oss-pm'])
    })

    it('a third agent under one person starts a second row, where the line to it passes between the first row\'s faces', () => {
        const map = buildTeamMap({ since: team.since, links: [link('arjun', 'claude', 30), link('arjun', 'oss-pm', 20), link('arjun', 'codex', 10)] }, members)
        expect(at(map, 'claude').y).toBe(at(map, 'oss-pm').y)
        expect(at(map, 'codex').y).toBeGreaterThan(at(map, 'claude').y)
        // Straight down from Arjun, who is centred over the two above.
        expect(at(map, 'codex').x).toBe(at(map, 'arjun').x)
        expect(at(map, 'codex').x).toBe((at(map, 'claude').x + at(map, 'oss-pm').x) / 2)
        expect(map.height).toBeGreaterThan(buildTeamMap(team, members).height)

        // Ramnique pulls Claude Code to his side, and oss-pm, which works with it, goes next to it.
        const pair = buildTeamMap({ since: team.since, links: [link('arjun', 'oss-pm', 13), link('arjun', 'quiet', 12), link('arjun', 'claude', 393), link('arjun', 'idle', 11), link('ram', 'claude', 269), link('oss-pm', 'claude', 53), link('claude', 'oss-pm', 38)] }, members)
        expect(pair.nodes.filter((n) => n.y === at(pair, 'claude').y).sort((a, b) => a.x - b.x).map((n) => n.id)).toEqual(['quiet', 'oss-pm', 'claude'])

        // Five: three above, two below, each of the two on a line from the person through a gap above.
        const five = buildTeamMap({ since: team.since, links: ['claude', 'oss-pm', 'codex', 'quiet', 'idle'].map((id, i) => link('arjun', id, 50 - i * 5)) }, members)
        const [top, low] = [five.nodes.filter((n) => n.y === at(five, 'claude').y), five.nodes.filter((n) => n.y > at(five, 'claude').y)]
        expect([top.length, low.length]).toEqual([3, 2])
        const arjun = at(five, 'arjun')
        const xs = top.map((n) => n.x).sort((a, b) => a - b)
        for (const n of low) {
            const crossing = arjun.x + (n.x - arjun.x) * (top[0]!.y - arjun.y) / (n.y - arjun.y)
            expect(xs.some((x, i) => i > 0 && Math.abs(crossing - (x + xs[i - 1]!) / 2) < 0.01)).toBe(true)
        }
    })

    it('everyone: every line and every member, the ones nobody asked faded', () => {
        const map = buildTeamMap(team, members, true)
        expect(map.links).toHaveLength(7)
        expect(map.nodes).toHaveLength(8)
        expect(map.folded).toEqual({ people: 0, agents: 0 })
        expect(at(map, 'quiet').idle).toBe(false)
        expect(at(map, 'idle').idle).toBe(true)
        expect(at(map, 'prakhar').idle).toBe(true)
    })

    it('ties: what a card lists, both ways, busiest first, whatever the map draws', () => {
        expect(tiesOf(team, members, 'claude')).toEqual({
            from: [expect.objectContaining({ from: 'arjun', count: 392 }), expect.objectContaining({ from: 'ram', count: 221 }), expect.objectContaining({ from: 'oss-pm', count: 53 })],
            to: [expect.objectContaining({ to: 'oss-pm', count: 38 })],
        })
        expect(tiesOf(team, members, 'arjun').to.map((l) => l.to)).toEqual(['claude', 'oss-pm', 'quiet'])
        expect(tiesOf(team, members, 'prakhar')).toEqual({ from: [], to: [] })
    })

    it('nothing asked: nothing drawn', () => {
        const map = buildTeamMap({ since: team.since, links: [] }, members)
        expect(map).toMatchObject({ nodes: [], links: [], requests: 0, folded: { people: 3, agents: 5 } })
    })
})
