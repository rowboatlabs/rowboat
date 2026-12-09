import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'

// A space's team as the Graph tab draws it (2026-12-09, Arjun, "agents
// shortcut" in rowboat: "users should be immediately able to understand what
// agents are there … also which other agents are they connected to"). Harbor
// sends who asked which agent how often (getSpaceTeam); this lays that out:
// the people who ask on top, each over the agents they ask most, and a line
// for every pair. Nothing here is an org chart: a line is requests that were
// made, never who reports to whom. Pure: no canvas, no React, tested on its
// own.

/**
 * A line with fewer requests than this is in a card, not on the map, and a
 * member with no line left is folded away. rowboat on 2026-12-09 had 30
 * agents in one space and 13 that anyone had asked five times in a month;
 * drawn whole it was a wall of faces.
 */
export const TEAM_LINE_MIN = 5

export interface TeamNode {
    id: string
    member: spaces.Member
    kind: 'person' | 'agent'
    /** Requests it made of agents, and requests made of it, on the lines the map has. */
    asked: number
    got: number
    /** No line: drawn only when everyone is, and faded then. */
    idle: boolean
    x: number
    y: number
}

export interface TeamLink {
    from: string
    to: string
    count: number
    lastAt: string
}

export interface TeamMap {
    nodes: TeamNode[]
    links: TeamLink[]
    /** The busiest line: what widths scale against. */
    max: number
    width: number
    height: number
    /** Every request between members still here, drawn or not. */
    requests: number
    people: number
    agents: number
    /** Members the map left out: those with no line of TEAM_LINE_MIN or more. */
    folded: { people: number; agents: number }
}

/** Every link of one member, both ways, busiest first: what its card lists. Members who have left are not in it. */
export interface TeamTies { from: TeamLink[]; to: TeamLink[] }

const SLOT = 136
const MARGIN = 84
const ROWS = [64, 250, 396] as const

function roster(members: readonly spaces.Member[]): Map<string, spaces.Member> {
    return new Map(members.filter((m) => !isConnectionMember(m) && !m.removedAt && !m.deactivatedAt).map((m) => [m.id, m]))
}

/** The links between members who are still in the space. One who has left is dropped: an id is all that is left of them. */
function present(team: spaces.SpaceTeam, here: ReadonlyMap<string, spaces.Member>): TeamLink[] {
    return team.links.filter((l) => here.has(l.fromId) && here.has(l.agentId)).map((l) => ({ from: l.fromId, to: l.agentId, count: l.count, lastAt: l.lastAt }))
}

export function tiesOf(team: spaces.SpaceTeam, members: readonly spaces.Member[], id: string): TeamTies {
    const links = present(team, roster(members)).sort((a, b) => b.count - a.count)
    return { from: links.filter((l) => l.to === id), to: links.filter((l) => l.from === id) }
}

/** `all` draws every member and every line, however few the requests. */
export function buildTeamMap(team: spaces.SpaceTeam, members: readonly spaces.Member[], all = false): TeamMap {
    const here = roster(members)
    const every = present(team, here)
    const links = every.filter((l) => all || l.count >= TEAM_LINE_MIN).sort((a, b) => b.count - a.count)
    const asked = new Map<string, number>()
    const got = new Map<string, number>()
    for (const l of links) {
        asked.set(l.from, (asked.get(l.from) ?? 0) + l.count)
        got.set(l.to, (got.get(l.to) ?? 0) + l.count)
    }
    const linked = (id: string) => asked.has(id) || got.has(id)
    const isAgent = (id: string) => here.get(id)?.kind === 'agent'
    const byName = (a: string, b: string) => (here.get(a)?.displayName ?? '').localeCompare(here.get(b)?.displayName ?? '')
    const people = [...here.keys()].filter((id) => !isAgent(id))
    const agents = [...here.keys()].filter(isAgent)

    // An agent sits under whoever asks it most. When that is another agent, it sits with that agent, under the same person.
    const top = new Map<string, string>()
    for (const l of links) if (!top.has(l.to)) top.set(l.to, l.from)
    const home = (agent: string): string | null => {
        let at: string | undefined = agent
        for (let hops = 0; at !== undefined && hops < 20; hops++) {
            const from = top.get(at)
            if (from === undefined) return null
            if (!isAgent(from)) return from
            at = from === agent ? undefined : from
        }
        return null
    }
    const askers = people.filter(linked).sort((a, b) => (asked.get(b) ?? 0) - (asked.get(a) ?? 0) || byName(a, b))
    const under = new Map<string | null, string[]>()
    for (const id of agents.filter(linked).sort((a, b) => (got.get(b) ?? 0) + (asked.get(b) ?? 0) - (got.get(a) ?? 0) - (asked.get(a) ?? 0) || byName(a, b))) {
        const owner = home(id)
        under.set(owner, [...(under.get(owner) ?? []), id])
    }

    const nodes: TeamNode[] = []
    const place = (id: string, x: number, row: 0 | 1 | 2, idle = false) => {
        const member = here.get(id) as spaces.Member
        nodes.push({ id, member, kind: member.kind === 'agent' ? 'agent' : 'person', asked: asked.get(id) ?? 0, got: got.get(id) ?? 0, idle, x: MARGIN + x * SLOT, y: ROWS[row] })
    }
    // A block per asker: the person over their agents. Up to two agents are one row. More take two, and the
    // second row's are set where a straight line from the person passes between two faces of the first, so
    // no line runs through a face. An agent other people ask too is in the first row, on the side they are on.
    const order = new Map(askers.map((id, i) => [id, i]))
    const drop = (ROWS[1] - ROWS[0]) / (ROWS[2] - ROWS[0])
    let at = 0
    let deep = false
    const block = (owner: string | null) => {
        const mine = under.get(owner) ?? []
        const index = owner === null ? askers.length : order.get(owner) ?? 0
        const pull = (id: string) => links.reduce((sum, l) => (l.to === id && l.from !== owner && order.has(l.from) ? sum + l.count * Math.sign((order.get(l.from) as number) - index) : sum), 0)
        const wide = mine.length <= 2 ? mine.length : Math.ceil((mine.length + 1) / 2)
        const ranked = [...mine].sort((a, b) => Number(pull(b) !== 0) - Number(pull(a) !== 0))
        const top = ranked.slice(0, wide)
        // Among those nobody else pulls, one that works with a pulled agent goes to its side, so the two are neighbours.
        const drawn = (id: string) => links.reduce((sum, l) => { const other = l.from === id ? l.to : l.to === id ? l.from : null; return other !== null && top.includes(other) ? sum + l.count * Math.sign(pull(other)) : sum }, 0)
        const first = top.sort((a, b) => pull(a) - pull(b) || drawn(a) - drawn(b))
        const second = ranked.slice(wide)
        const centre = (Math.max(1, wide) - 1) / 2
        // The gaps between the first row's faces, spread evenly over as many as the second row needs.
        const gaps = second.map((_unused, i) => (second.length === 1 ? Math.floor((wide - 2) / 2) : Math.round(i * (wide - 2) / (second.length - 1))) + 0.5)
        const below = gaps.map((gap) => centre + (gap - centre) / drop)
        const left = Math.min(0, ...below)
        const span = Math.max(Math.max(1, wide) - 1, ...below) - left + 1
        first.forEach((id, i) => place(id, at - left + i, 1))
        second.forEach((id, i) => place(id, at - left + (below[i] as number), 2))
        if (owner !== null) place(owner, at - left + centre, 0)
        if (second.length) deep = true
        at += span
    }
    for (const owner of askers) block(owner)
    if (under.has(null)) block(null)
    if (all) {
        const idlePeople = people.filter((id) => !linked(id)).sort(byName)
        const idleAgents = agents.filter((id) => !linked(id)).sort(byName)
        idlePeople.forEach((id, i) => place(id, at + i, 0, true))
        idleAgents.forEach((id, i) => place(id, at + i, 1, true))
        at += Math.max(idlePeople.length, idleAgents.length)
    }
    const shown = new Set(nodes.map((n) => n.id))
    return {
        nodes,
        links,
        max: links[0]?.count ?? 1,
        width: MARGIN * 2 + Math.max(0, at - 1) * SLOT,
        height: ROWS[deep ? 2 : 1] + 96,
        requests: every.reduce((sum, l) => sum + l.count, 0),
        people: people.length,
        agents: agents.length,
        folded: { people: people.filter((id) => !shown.has(id)).length, agents: agents.filter((id) => !shown.has(id)).length },
    }
}
