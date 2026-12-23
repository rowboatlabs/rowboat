import { isConnectionMember, isSpaceAgent, reportsToAgent, type Member, type Space } from '@rowboat/spaces-protocol'

// The agents chart (2026-12-19, Arjun in "channel agents joining other
// channels": "add an org chart to all-agents view which shows a graph of
// agents including their reporting when that exists"). What the Agents
// page's Chart draws, worked out here from what the app already holds: the
// spaces this member is in, each one's roster, and the org's agents.
// Moved here from the renderer on 2026-12-22 (#1779, #1784) so the phone's
// Agents page draws the same chart: the desktop as a tree of boxes, the
// phone as the same boxes stacked and indented.
//
// A box is a space, and its rows are the agents in it. Reporting is set
// between spaces (harbor spec §5 Spaces that report to spaces), and most
// agents report to no one, so a box per agent would be one small tree beside
// a row of boxes joined to nothing. A line is a space that reports to
// another; who hears the reports is named on the box below and marked on its
// row above.
//
// It is this member's view: a space they are not in is not theirs to read,
// so one that reports there says only that it reports to a space they are
// not in.
/** An agent in a space's box. */
export interface PodAgent {
  member: Member
  /** It runs the space: the space's own agent, or the DRI when that is another agent. */
  role?: 'own' | 'dri'
  /** Another space's own agent, added here: the space it is from, or null when this member is not in that space. */
  from?: Space | null
  /** The spaces whose reports this agent hears here, by name. */
  hears: string[]
  /** The other spaces of this member's that the same agent is in, by name: one agent is a row in each of its spaces (2026-12-19). */
  alsoIn: string[]
}

/** A space with agents, or one in a line of reports. */
export interface Pod {
  space: Space
  agents: PodAgent[]
  /** Set when the space reports to another: `to` is the agent its reports go to, and `hidden` that this member is not in the space reported to. */
  reportsTo?: { to?: Member; hidden: boolean }
  /** The spaces that report to this one. */
  children: Pod[]
}

export interface AgentsChart {
  /** Spaces with at least one line of reports, each from the space at its top. */
  trees: Pod[]
  /** Spaces with agents that report to no one and are reported to by no one. */
  alone: Pod[]
  /** Agents in none of this member's spaces. */
  elsewhere: Member[]
}

// Jev is retired (renderer spaces-direct isRetiredAgent); a space connection's member is no agent anyone runs (harbor spec §8).
const listed = (m: Member): boolean => m.kind === 'agent' && !m.removedAt && !m.deactivatedAt && m.agentKind !== 'jev' && !isConnectionMember(m)
const byName = <T extends { displayName: string }>(a: T, b: T) => a.displayName.localeCompare(b.displayName)

export function agentsChart(all: readonly Space[], rosters: ReadonlyMap<string, readonly Member[]>, roster: readonly Member[]): AgentsChart {
  const live = all.filter((s) => s.kind !== 'direct' && !s.archived)
  const byId = new Map(live.map((s) => [s.id, s]))
  const shown = new Set<string>()

  // Where each agent is, so a row can say the same agent is in other boxes too.
  const spacesOf = new Map<string, string[]>()
  for (const space of live) {
    for (const member of (rosters.get(space.id) ?? []).filter(listed)) spacesOf.set(member.id, [...(spacesOf.get(member.id) ?? []), space.name])
  }
  const elsewhereOf = (memberId: string, here: string): string[] => (spacesOf.get(memberId) ?? []).filter((name) => name !== here).sort((a, b) => a.localeCompare(b))

  const pods = new Map<string, Pod>()
  for (const space of live) {
    const members = rosters.get(space.id) ?? []
    const agents: PodAgent[] = []
    // Its own agent is in the space it reports to because it reports there, which the box already says.
    const above = space.reportsTo ? byId.get(space.reportsTo.spaceId) : undefined
    for (const member of members.filter(listed)) {
      const from = visitingFrom(member, space, live)
      // A space's agent that is here because its space reports here is that space's box below this one, not a row in it.
      if (from && from.reportsTo?.spaceId === space.id) continue
      const role = member.id === space.agentId ? 'own' as const : member.id === space.dri ? 'dri' as const : undefined
      agents.push({ member, ...(role ? { role } : {}), ...(from !== undefined ? { from } : {}), hears: [], alsoIn: elsewhereOf(member.id, space.name).filter((name) => !(role === 'own' && name === above?.name)) })
    }
    agents.sort((a, b) => rank(a) - rank(b) || byName(a.member, b.member))
    pods.set(space.id, { space, agents, children: [] })
  }

  for (const pod of pods.values()) {
    const up = pod.space.reportsTo
    if (!up) continue
    const above = byId.get(up.spaceId)
    const parent = above ? pods.get(above.id) : undefined
    if (!above || !parent) {
      pod.reportsTo = { hidden: true }
      continue
    }
    const there = rosters.get(above.id) ?? []
    // The same answer Harbor gives (protocol reportsToAgent): the one picked while it is a member there, else that space's own agent, else its DRI.
    const toId = reportsToAgent(up, above, (id) => there.some((m) => m.id === id && visitingFrom(m, above, live) === undefined))
    const to = toId ? there.find((m) => m.id === toId) ?? roster.find((m) => m.id === toId) : undefined
    pod.reportsTo = { ...(to ? { to } : {}), hidden: false }
    parent.children.push(pod)
    const hearer = to ? parent.agents.find((a) => a.member.id === to.id) : undefined
    if (hearer) hearer.hears.push(pod.space.name)
  }

  const trees: Pod[] = []
  const alone: Pod[] = []
  const placed = new Set<string>()
  const place = (pod: Pod): void => {
    // A loop cannot be set (harbor refuses one); a stale listing that held one would otherwise never end.
    if (placed.has(pod.space.id)) { pod.children = []; return }
    placed.add(pod.space.id)
    for (const a of pod.agents) shown.add(a.member.id)
    if (pod.space.agentId) shown.add(pod.space.agentId)
    pod.children = pod.children.filter((c) => !placed.has(c.space.id)).sort((a, b) => a.space.name.localeCompare(b.space.name))
    pod.children.forEach(place)
    for (const a of pod.agents) a.hears.sort((x, y) => x.localeCompare(y))
  }
  const roots = [...pods.values()].filter((p) => !p.reportsTo || p.reportsTo.hidden).sort((a, b) => a.space.name.localeCompare(b.space.name))
  for (const pod of roots) {
    if (pod.children.length > 0) { place(pod); trees.push(pod) }
    else if (pod.agents.length > 0 || pod.reportsTo) { place(pod); alone.push(pod) }
  }
  // The fullest first, then by name: a box shows a few agents until it is opened (agents-chart.tsx), so none crowds the rest out.
  alone.sort((a, b) => b.agents.length - a.agents.length || a.space.name.localeCompare(b.space.name))
  // Most reports first, so the page opens on the largest line.
  trees.sort((a, b) => size(b) - size(a) || a.space.name.localeCompare(b.space.name))

  const elsewhere = roster.filter((m) => listed(m) && !shown.has(m.id)).sort(byName)
  return { trees, alone, elsewhere }
}

const rank = (a: PodAgent): number => (a.role === 'own' ? 0 : a.role === 'dri' ? 1 : 2)
const size = (pod: Pod): number => 1 + pod.children.reduce((n, c) => n + size(c), 0)

/**
 * The space a member of this one is the own agent of, when it is another
 * space's: there because that space reports to this one, or added by hand
 * (2026-12-19). `null` when it is a visitor
 * from a space this reader is not in, and undefined when it is no visitor.
 */
export function visitingFrom(member: Pick<Member, 'id' | 'kind' | 'agentKind' | 'agentConnection'>, space: Pick<Space, 'agentId'>, all: readonly Space[]): Space | null | undefined {
  if (!isSpaceAgent(member) || member.id === space.agentId) return undefined
  return all.find((s) => s.agentId === member.id) ?? null
}

/** How this member reaches an agent from the Agents page's menu (2026-12-19): a DM, or its own space, or not at all. */
export function agentReach(agent: Pick<Member, 'kind' | 'agentKind' | 'agentConnection' | 'personal' | 'ownerId'>, selfId: string | undefined, home: Space | null | undefined): 'message' | 'space' | 'personal' | 'none' {
  // A space's own agent takes no DM: it is asked in its space. Someone else's personal agent answers only its owner (harbor spec §4).
  if (isSpaceAgent(agent)) return home ? 'space' : 'none'
  if (agent.personal === true && agent.ownerId !== selfId) return 'personal'
  return 'message'
}
