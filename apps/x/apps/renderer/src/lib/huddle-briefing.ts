import type { spaces } from '@x/shared'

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

export function buildHuddleBriefing(input: {
    agent: Pick<spaces.Member, 'id' | 'displayName' | 'title' | 'instructions'>
    roots: readonly spaces.Message[]
    names: ReadonlyMap<string, string>
}): string {
    const { agent, names } = input
    const live = input.roots.filter((m) => m.body)
    const recent = live.slice(-RECENT_ROOTS)
    const parts: string[] = []

    const who = [agent.title ? `${agent.displayName}, ${agent.title}.` : `${agent.displayName}.`]
    if (agent.instructions) who.push(`Your instructions: ${agent.instructions.trim()}`)
    parts.push(`Who you are: ${who.join(' ')}`)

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
}): Array<{ id: string; name: string; briefing: string }> {
    return input.members
        .filter((m) => m.kind === 'agent' && m.ownerId !== undefined && m.ownerId === input.selfMemberId && !input.departed(m))
        .map((m) => ({ id: m.id, name: input.label(m), briefing: buildHuddleBriefing({ agent: m, roots: input.roots, names: input.names }) }))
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
