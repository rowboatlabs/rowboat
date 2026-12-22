import type { Member, Message, SpaceConnection } from '@rowboat/spaces-protocol'
import type { HuddleTeamMember } from '@x/shared/dist/huddle.js'
import { isSpaceAgent, mentionToken } from '@x/shared/dist/spaces.js'

// Huddles phase 2 (2026-11-24, docs/huddles.md): what the talker knows when
// the call starts. Since 2026-12-05 only what can't go stale: who the agent
// is, what it can reach, today's date, and a pointer to the last huddle. No
// messages, sessions or summaries (Gagan: a call weeks after the last one
// shouldn't start on old context); the talker's tools fetch those when the
// talk needs them (huddle-tools.ts). Moved here from the renderer on
// 2026-12-12 so the phone briefs the voice exactly as the desktop does; each
// app names its agent kinds (AgentKinds), since the names live with its logos.

/** What each app knows of agent kinds: the name people see, and whether it is a bot. */
export type AgentKinds = { label: (kind: string | undefined) => string; isBot: (kind: string | undefined) => boolean }

/** The connection of an agent the owner's desktop app runs. */
const LOCAL_CONNECTION = 'local'

/** An app connected to the Space that its agents may use, as the briefing names it. */
export type HuddleSpaceApp = { name: string; access: 'read' | 'write' }

/** The Space's connected apps its agents may use: active, with agent access on. */
export function huddleSpaceApps(connections: ReadonlyArray<Pick<SpaceConnection, 'name' | 'status' | 'agentAccess'>> = []): HuddleSpaceApp[] {
    return connections
        .filter((c) => c.status === 'active' && (c.agentAccess === 'read' || c.agentAccess === 'write'))
        .map((c) => ({ name: c.name, access: c.agentAccess as 'read' | 'write' }))
}

/**
 * What the agent can reach, so the voice sends "check my Gmail" to the agent
 * instead of refusing it, and says plainly when the agent has no such app
 * (2026-12-03, the user: "it should know what the selected agent is capable
 * of"). No record says which apps an agent connected: only the agent can list
 * its own accounts, at turn time. So this says what kind of agent it is,
 * whether it can have apps connected at all (Rowboat-hosted agents get them;
 * local and outside agents don't), and the Space's apps it may use.
 */
export function agentReach(kinds: AgentKinds, agent: Pick<Member, 'agentKind' | 'agentConnection' | 'agentInstance'>, spaceApps: readonly HuddleSpaceApp[] = []): string {
    const what = kinds.label(agent.agentKind)
    const hosted = agent.agentConnection === 'maritime' || (agent.agentKind === 'hermes' && agent.agentConnection === 'plugin' && !!agent.agentInstance)
    const lines: string[] = []
    if (isSpaceAgent({ kind: 'agent', ...agent })) {
        // 2026-12-22, Arjun: the socials agent, in a huddle in another Space, searched that Space and said it had
        // done nothing all week; asked, the agent itself listed the week's work. It may be a visitor where the call is.
        lines.push("You are a Space's own agent. Your work, files and routines are in your own Space, which may not be the one this call is in, so a lookup here can miss them. For any question to you about your work or what you know (what you did, posted, drafted or are doing), ask the full agent (ask_agent) straight away, before agent_status, recent_messages, search_space or any other lookup, and say you're checking. Never say you have nothing, or did nothing, because a lookup here found nothing.")
    } else if (kinds.isBot(agent.agentKind)) {
        lines.push(`You are the ${what} bot: you answer from ${what} itself, and have no other apps.`)
    } else if (hosted) {
        lines.push(`You are ${what}, hosted by Rowboat. Besides your own tools, you can use the apps your owner connected to you in Rowboat: Gmail, Google Calendar, Slack and the like, whichever they connected. Only the full agent can see which are connected, so for anything in one of those apps, ask the full agent; if it isn't connected, it will say so.`)
    } else if (agent.agentConnection === LOCAL_CONNECTION) {
        lines.push(`You are ${what}, running on your owner's computer: you work on code and repos there. You have no apps like Gmail, Calendar or Slack connected through Rowboat, so if they ask for one, say plainly it isn't connected to you; don't ask the full agent.`)
    } else {
        lines.push(`You are ${what}. You have no apps connected through Rowboat; what else you can reach depends on where you run, so for anything beyond the code, ask the full agent and it will say if it can't.`)
    }
    if (spaceApps.length > 0) {
        lines.push(`Apps connected to this Space that you may also use: ${spaceApps.map((a) => `${a.name} (${a.access === 'write' ? 'read and change' : 'read'})`).join(', ')}. Ask the full agent for anything in them.`)
    }
    return lines.join(' ')
}

/**
 * Where the call is (2026-12-19, Arjun: "when I start the huddle, I'm starting it
 * from a channel ... if I ask it to create a thread, it should probably create a
 * thread in that channel unless I ask it otherwise"). The voice was never told
 * the Space's name, nor that what it does belongs there.
 */
const whereLine = (spaceName: string) =>
    `Where you are: the Space "${spaceName.trim() || 'this Space'}". The call was started from it, so "here", "the channel" and "this space" mean it, and what you post, start or make goes there unless they name another place.`

export function buildHuddleBriefing(input: {
    kinds: AgentKinds
    agent: Pick<Member, 'id' | 'displayName' | 'title' | 'instructions' | 'agentKind' | 'agentConnection' | 'agentInstance'>
    spaceName: string
    roots: readonly Message[]
    spaceApps?: readonly HuddleSpaceApp[]
    now?: Date
}): string {
    const { agent } = input
    const now = input.now ?? new Date()
    const parts: string[] = []

    const who = [agent.title ? `${agent.displayName}, ${agent.title}.` : `${agent.displayName}.`]
    if (agent.instructions) who.push(`Your instructions: ${agent.instructions.trim()}`)
    parts.push(`Who you are: ${who.join(' ')}`)
    parts.push(whereLine(input.spaceName))
    // A thread is handed to an agent by mentioning it: this is the call's own agent's token.
    parts.push(`Your mention token, to start a message with when a thread or a piece of work is for you: ${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })}`)
    parts.push(`What you can reach: ${agentReach(input.kinds, agent, input.spaceApps)}`)
    parts.push(`Today: ${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`)

    // A pointer, not content: it says there is something worth looking up.
    const live = input.roots.filter((m) => m.body)
    const last = [...live].reverse().find((m) => m.session?.title.startsWith(`Huddle with ${agent.displayName}`))
    if (last) {
        const days = Math.max(0, Math.round((now.getTime() - Date.parse(last.postedAt)) / 86_400_000))
        const since = live.filter((m) => m.offset > last.offset).length
        parts.push(`Last huddle: ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`} (${last.postedAt.slice(0, 10)}), with ${since === 0 ? 'no new messages' : since === 1 ? '1 new message' : `${since} new messages`} here since. Look it up when you need it.`)
    } else {
        parts.push('Last huddle: none in the recent messages here.')
    }
    parts.push("Nothing else is loaded: what was said here, past huddles, the Space's tasks, calendar and files, and who is here, you look up when the talk needs them.")
    return parts.join('\n\n')
}

/**
 * The agents the huddle window offers (2026-11-25), each with its briefing:
 * your own agents in the space, then the channel agents someone else owns
 * (exp/huddle-manager, 2026-12-10, Gagan: "I'm not able to see the channel
 * agents"). Anyone who shares a space with a channel agent may invoke it and
 * DM it; only a personal agent is its owner's alone (Harbor spec §4). Shared
 * ones are cloud agents only: someone else's local agent answers only while
 * its owner's computer runs.
 */
export function huddleWindowAgents(input: {
    kinds: AgentKinds
    members: readonly Member[]
    selfMemberId: string
    roots: readonly Message[]
    spaceName: string
    label: (member: Member) => string
    departed: (member: Member) => boolean
    spaceApps?: readonly HuddleSpaceApp[]
}): Array<{ id: string; name: string; briefing: string; owner?: string }> {
    const briefed = (m: Member) => buildHuddleBriefing({ kinds: input.kinds, agent: m, roots: input.roots, spaceName: input.spaceName, ...(input.spaceApps ? { spaceApps: input.spaceApps } : {}) })
    // A connected app (the space's browser, Linear, …) is an agent member owned by whoever connected it,
    // but nothing to talk to: it is left out of yours as well as the shared ones (2026-12-21, Arjun: the
    // browser showed up as an agent to huddle with).
    const live = input.members.filter((m) => m.kind === 'agent' && !input.departed(m) && m.agentKind !== 'connection')
    const mine = live.filter((m) => m.ownerId !== undefined && m.ownerId === input.selfMemberId)
    const shared = live.filter((m) => m.ownerId !== input.selfMemberId && !m.personal
        && m.agentConnection !== LOCAL_CONNECTION && m.agentConnection !== 'builtin')
    const ownerOf = (m: Member) => input.members.find((p) => p.id === m.ownerId)?.displayName ?? 'someone else'
    return [
        ...mine.map((m) => ({ id: m.id, name: input.label(m), briefing: briefed(m) })),
        ...shared.map((m) => ({ id: m.id, name: input.label(m), briefing: briefed(m), owner: ownerOf(m) })),
    ]
}

/**
 * The names speech-to-text should know how to spell (2026-11-30): the agents,
 * the people, the space, and the repos linked in its recent messages.
 */
export function huddleKeyterms(input: {
    agents: ReadonlyArray<{ name: string }>
    members: readonly Member[]
    roots: readonly Message[]
    spaceName: string
    departed: (member: Member) => boolean
}): string[] {
    const repos = new Set<string>()
    for (const m of input.roots.slice(-200)) {
        for (const hit of m.body.matchAll(/github\.com\/[\w.-]+\/([\w.-]+)/g)) repos.add(hit[1]!.replace(/\.git$/, ''))
    }
    return [
        ...input.agents.map((a) => a.name),
        ...[...repos].slice(0, 10),
        input.spaceName,
        ...input.members.filter((m) => !input.departed(m)).map((m) => m.displayName),
    ]
}

// The manager (exp/huddle-manager, 2026-12-10, Gagan: "the manager can invoke any agents and ask the
// respective agents ... it has to have descriptions about the agents and make sure that the manager
// calls only the cloud agents and not the local ones"). Its team is every cloud agent in the space the
// person may invoke: their own, and channel agents; someone else's personal agent answers only its
// owner (Harbor spec §4). Not local agents, not connections, and not the space's built-in agent,
// whose tools the call has already.
export const MANAGER_NAME = 'Rowboat'
const MAX_TEAM = 20

/** What an agent is for, in a line: its description (the profile's title), else its instructions, else its kind. */
function aboutAgent(kinds: AgentKinds, m: Pick<Member, 'title' | 'instructions' | 'agentKind' | 'agentConnection'>): string {
    const kind = kinds.label(m.agentKind)
    const where = m.agentConnection && m.agentConnection !== 'plugin' ? ` on ${m.agentConnection[0]!.toUpperCase()}${m.agentConnection.slice(1)}` : ''
    const said = m.title?.trim() || m.instructions?.trim().split(/(?<=[.!?])\s|\n/)[0]?.slice(0, 200)
    return said ? `${said} (${kind}${where})` : `${kind}${where}, no description`
}

export function huddleTeam(input: {
    kinds: AgentKinds
    members: readonly Member[]
    selfMemberId: string
    label: (member: Member) => string
    departed: (member: Member) => boolean
}): HuddleTeamMember[] {
    const team = input.members
        .filter((m) => m.kind === 'agent' && !input.departed(m))
        .filter((m) => m.agentConnection !== LOCAL_CONNECTION && m.agentConnection !== 'builtin' && m.agentKind !== 'connection')
        .filter((m) => !(m.personal && m.ownerId !== input.selfMemberId))
        .map((m) => ({ id: m.id, name: input.label(m), about: aboutAgent(input.kinds, m), ...(m.ownerId === input.selfMemberId ? { mine: true } : {}) }))
    // Your own first: they are the ones you most likely mean.
    return [...team.filter((m) => m.mine), ...team.filter((m) => !m.mine)].slice(0, MAX_TEAM)
}

export function buildManagerBriefing(input: {
    team: readonly HuddleTeamMember[]
    roots: readonly Message[]
    spaceName: string
    spaceApps?: readonly HuddleSpaceApp[]
    now?: Date
}): string {
    const now = input.now ?? new Date()
    const parts: string[] = []
    parts.push(`Who you are: ${MANAGER_NAME}, the manager of this person's agents in this Space.`)
    parts.push(whereLine(input.spaceName))
    parts.push(`Your team (ask and hand work only to these, by name; a thread or a piece of work is handed to one by starting the message with its mention token):\n${input.team.map((m) => `- ${m.name}${m.mine ? ' (theirs)' : ''}: ${m.about}. Mention token: ${mentionToken({ kind: 'member', id: m.id, label: m.name })}`).join('\n')}`)
    if (input.spaceApps && input.spaceApps.length > 0) {
        parts.push(`Apps connected to this Space: ${input.spaceApps.map((a) => `${a.name} (${a.access === 'write' ? 'read and change' : 'read'})`).join(', ')}.`)
    }
    parts.push(`Today: ${now.toLocaleDateString('en-US', { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' })}.`)
    const live = input.roots.filter((m) => m.body)
    const last = [...live].reverse().find((m) => m.session?.title.startsWith(`Huddle with ${MANAGER_NAME}`))
    if (last) {
        const days = Math.max(0, Math.round((now.getTime() - Date.parse(last.postedAt)) / 86_400_000))
        parts.push(`Last huddle: ${days === 0 ? 'today' : days === 1 ? 'yesterday' : `${days} days ago`} (${last.postedAt.slice(0, 10)}). Look it up when you need it.`)
    } else {
        parts.push('Last huddle: none in the recent messages here.')
    }
    parts.push("Nothing else is loaded: what was said here, past huddles, the Space's tasks, calendar and files, and who is here, you look up when the talk needs them.")
    return parts.join('\n\n')
}

const MAX_KEYTERMS = 50
const MAX_KEYTERM_CHARS = 60

/** What Flux and the server's route accept: short, distinct, at most fifty. */
export function cleanKeyterms(terms: readonly string[]): string[] {
    const seen = new Set<string>()
    const out: string[] = []
    for (const raw of terms) {
        const term = raw.replace(/[^\p{L}\p{N}\s.'&/_-]/gu, ' ').replace(/\s+/g, ' ').trim()
        const key = term.toLowerCase()
        if (term.length < 2 || term.length > MAX_KEYTERM_CHARS || seen.has(key)) continue
        seen.add(key)
        out.push(term)
        if (out.length === MAX_KEYTERMS) break
    }
    return out
}

// A group huddle (2026-12-17, Arjun: "huddle with multiple agents at once, in a single huddle"): the
// agents the person picked, each with its own briefing, on one call where each has its own voice
// (huddle-room.ts). No manager: the team is just them.
const MAX_GROUP_BRIEFING_CHARS = 36_000

/** The call's name for a group: "Atlas and Nova", "Atlas, Nova and Sparta". */
export function huddleGroupName(agents: ReadonlyArray<{ name: string }>): string {
    const names = agents.map((a) => a.name)
    return names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`
}

/** The picked agents as a team, with what each is for from its briefing's first line. */
export function huddleGroupTeam(agents: ReadonlyArray<{ id: string; name: string; briefing: string; owner?: string }>): HuddleTeamMember[] {
    return agents.map((a) => {
        const who = /^Who you are: (.+)$/m.exec(a.briefing)?.[1]?.trim()
        return { id: a.id, name: a.name, about: (who ?? 'one of their agents').slice(0, 200), ...(a.owner ? {} : { mine: true }) }
    })
}

/**
 * One briefing for the whole group: each agent's own, said about it rather than to it, cut to share the room.
 * Where the call is and each one's mention token come first, once, so a long set of instructions can't cut them off.
 */
export function buildGroupBriefing(spaceName: string, agents: ReadonlyArray<{ id: string; name: string; briefing: string; owner?: string }>): string {
    const each = Math.floor(MAX_GROUP_BRIEFING_CHARS / Math.max(1, agents.length))
    const about = (briefing: string) => briefing.trim()
        .replace(/^(?:Where you are|Your mention token).*\n*/gm, '')
        .replace(/^Who you are:/m, 'Who it is:')
        .replace(/^What you can reach:/m, 'What it can reach:')
        .replace(/\bYour instructions:/, 'Its instructions:')
        .slice(0, each)
    const head = `On this call: ${huddleGroupName(agents)}, the person's agents, together. Each one's own briefing follows; each knows its own, and what is said on the call.`
    const tokens = `A thread or a piece of work is handed to one of them by starting the message with its mention token:\n${agents.map((a) => `- ${a.name}: ${mentionToken({ kind: 'member', id: a.id, label: a.name })}`).join('\n')}`
    return [head, whereLine(spaceName), tokens, ...agents.map((a) => `## ${a.name}${a.owner ? ` (${a.owner}'s)` : ''}\n${about(a.briefing)}`)].join('\n\n')
}
