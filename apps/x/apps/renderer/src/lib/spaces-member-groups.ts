import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'

export type DirectoryTab = 'people' | 'agents' | 'connections'

/**
 * A space's members in the directory's groups (2026-12-22, Harsh, after Slack's
 * channel dialog): People, Agents and Connections. Account kind, not acting
 * mode, keeps people represented by an agent among the people (2026-10-19). A
 * space connection's member (harbor spec §8 Space connections, 2026-11-28) is an
 * agent on the wire but nobody asks it anything, so it has its own group.
 */
export function directoryGroups(members: readonly spaces.Member[], here: ReadonlySet<string>) {
    const roster = [...members].sort((a, b) =>
        Number(here.has(b.id)) - Number(here.has(a.id)) || a.displayName.localeCompare(b.displayName))
    const agents = roster.filter((m) => m.kind === 'agent')
    return {
        people: roster.filter((m) => m.kind !== 'agent'),
        agents: agents.filter((m) => !isConnectionMember(m)),
        connections: agents.filter((m) => isConnectionMember(m)),
    }
}
