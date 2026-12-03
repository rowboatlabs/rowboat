import type { spaces } from '@x/shared'
import { LOCAL_CONNECTION, isBot, kindInfo } from '@/lib/agent-kinds'

// Huddles phase 2 (2026-11-24, docs/huddles.md): what the talker knows when
// the call starts, built once from what this Space already shows — who the
// agent is, the recent conversation here, the open sessions, and the last
// huddle with this agent — so the agent can say what it has been doing
// without looking anything up mid-call.

const RECENT_ROOTS = 40
const EXCERPT_CHARS = 280

const excerpt = (body: string) => {
    const flat = body.replace(/\[@([^\]]+)\]\(#[^)]*\)/g, '@$1').replace(/\s+/g, ' ').trim()
    return flat.length > EXCERPT_CHARS ? `${flat.slice(0, EXCERPT_CHARS)}…` : flat
}

/** An app connected to the Space that its agents may use, as the briefing names it. */
export type HuddleSpaceApp = { name: string; access: 'read' | 'write' }

/** The Space's connected apps its agents may use: active, with agent access on. */
export function huddleSpaceApps(connections: ReadonlyArray<Pick<spaces.SpaceConnection, 'name' | 'status' | 'agentAccess'>> = []): HuddleSpaceApp[] {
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
export function agentReach(agent: Pick<spaces.Member, 'agentKind' | 'agentConnection' | 'agentInstance'>, spaceApps: readonly HuddleSpaceApp[] = []): string {
    const what = kindInfo(agent.agentKind).label
    const hosted = agent.agentConnection === 'maritime' || (agent.agentKind === 'hermes' && agent.agentConnection === 'plugin' && !!agent.agentInstance)
    const lines: string[] = []
    if (isBot(agent.agentKind)) {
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

export function buildHuddleBriefing(input: {
    agent: Pick<spaces.Member, 'id' | 'displayName' | 'title' | 'instructions' | 'agentKind' | 'agentConnection' | 'agentInstance'>
    roots: readonly spaces.Message[]
    names: ReadonlyMap<string, string>
    spaceApps?: readonly HuddleSpaceApp[]
}): string {
    const { agent, names } = input
    const live = input.roots.filter((m) => m.body)
    const recent = live.slice(-RECENT_ROOTS)
    const parts: string[] = []

    const who = [agent.title ? `${agent.displayName}, ${agent.title}.` : `${agent.displayName}.`]
    if (agent.instructions) who.push(`Your instructions: ${agent.instructions.trim()}`)
    parts.push(`Who you are: ${who.join(' ')}`)
    parts.push(`What you can reach: ${agentReach(agent, input.spaceApps)}`)

    const lastHuddle = [...live].reverse().find((m) => m.session?.title.startsWith(`Huddle with ${agent.displayName}`))
    if (lastHuddle) parts.push(`Your last huddle (${lastHuddle.postedAt.slice(0, 10)}):\n${lastHuddle.body.trim()}`)

    const sessions = recent.filter((m) => m.session && m !== lastHuddle).map((m) => `- ${m.session!.title}`)
    if (sessions.length > 0) parts.push(`Open sessions in this space:\n${sessions.join('\n')}`)

    if (recent.length > 0) {
        const lines = recent.map((m) => {
            const author = m.author.memberId === agent.id ? 'You' : (names.get(m.author.memberId) ?? 'Someone')
            return `- ${m.postedAt.slice(0, 10)} ${author}: ${excerpt(m.body)}`
        })
        parts.push(`Recent messages in this space, oldest first ("You" is you):\n${lines.join('\n')}`)
    }
    return parts.join('\n\n')
}

/**
 * The agents the huddle window offers (2026-11-25): your own agents in the
 * space (a DM with an agent is its owner's alone, Harbor spec §4), each with
 * its briefing.
 */
export function huddleWindowAgents(input: {
    members: readonly spaces.Member[]
    selfMemberId: string
    roots: readonly spaces.Message[]
    names: ReadonlyMap<string, string>
    label: (member: spaces.Member) => string
    departed: (member: spaces.Member) => boolean
    spaceApps?: readonly HuddleSpaceApp[]
}): Array<{ id: string; name: string; briefing: string }> {
    return input.members
        .filter((m) => m.kind === 'agent' && m.ownerId !== undefined && m.ownerId === input.selfMemberId && !input.departed(m))
        .map((m) => ({ id: m.id, name: input.label(m), briefing: buildHuddleBriefing({ agent: m, roots: input.roots, names: input.names, ...(input.spaceApps ? { spaceApps: input.spaceApps } : {}) }) }))
}

/**
 * The names speech-to-text should know how to spell (2026-11-30): the agents,
 * the people, the space, and the repos linked in its recent messages.
 */
export function huddleKeyterms(input: {
    agents: ReadonlyArray<{ name: string }>
    members: readonly spaces.Member[]
    roots: readonly spaces.Message[]
    spaceName: string
    departed: (member: spaces.Member) => boolean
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
