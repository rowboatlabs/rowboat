import { spaces } from '@x/shared'

// Spaces that report to spaces (harbor spec §5, 2026-12-18, "channel agents
// joining other channels" in rowboat): what a space's settings show and
// offer. A space names one other it reports to; while it does, its own agent
// is in that space as a visitor, there to report and to answer, and works at
// home. The visit goes up only: nothing joins the reporting space. Harbor decides every one of these (policy.ts
// canSetReportsTo, canBeReportedTo); these only keep the settings from
// offering what it would refuse.

type Space = spaces.Space
type Member = spaces.Member

/** The spaces this one can be told to report to, of the ones the member is in: shared, live, and not one that already reports to it. */
export function reportsToChoices(all: readonly Space[], space: Pick<Space, 'id'>): Space[] {
    const byId = new Map(all.map((s) => [s.id, s]))
    const reportsHere = (from: Space): boolean => {
        // Up the chain from the candidate: reaching this space would make a loop. Bounded, in case a stale list has one.
        let up: Space | undefined = from
        for (let depth = 0; up && depth < spaces.REPORTS_TO_DEPTH_MAX; depth++) {
            if (up.reportsTo?.spaceId === space.id) return true
            up = up.reportsTo ? byId.get(up.reportsTo.spaceId) : undefined
        }
        return false
    }
    return all.filter((s) => s.id !== space.id && s.kind === 'shared' && !s.archived && !reportsHere(s))
        .sort((a, b) => a.name.localeCompare(b.name))
}

/** The agents in the space reported to that reports can go to: team agents there, not its own (the default), a visitor or this space's. */
export function reportsToAgentChoices<M extends Pick<Member, 'id' | 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind' | 'agentConnection'>>(members: readonly M[]): M[] {
    return members.filter((m) => m.kind === 'agent' && m.personal !== true && !m.deactivatedAt && !m.removedAt
        && m.agentKind !== 'jev' && !spaces.isConnectionMember(m) && !spaces.isSpaceAgent(m))
}

/**
 * The space a member of this one is the own agent of, when it is another
 * space's: there because that space reports to this one, or added by hand
 * (2026-12-19). `null` when it is a visitor
 * from a space this reader is not in, and undefined when it is no visitor.
 */
export function visitingFrom(member: Pick<Member, 'id' | 'kind' | 'agentKind' | 'agentConnection'>, space: Pick<Space, 'agentId'>, all: readonly Space[]): Space | null | undefined {
    if (!spaces.isSpaceAgent(member) || member.id === space.agentId) return undefined
    return all.find((s) => s.agentId === member.id) ?? null
}

/** The spaces that report to this one, of the ones the member is in. */
export function reportingHere(all: readonly Space[], space: Pick<Space, 'id'>): Space[] {
    return all.filter((s) => s.reportsTo?.spaceId === space.id).sort((a, b) => a.name.localeCompare(b.name))
}
