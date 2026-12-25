import type { spaces } from '@x/shared'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { isConnectionMember } from '@x/shared/dist/spaces.js'

// Direct messages are spaces of kind 'direct' (contract 2026-09-07): the same
// container with a fixed two-member roster and a placeholder name. Everything
// that NAMES a DM goes through here — the label is the other person's current
// display name, never anything stored.

/** The sidebar's name for your notes-to-self DM. Elsewhere it is "<your name> (you)". */
export const SELF_DIRECT_LABEL = 'You'

/**
 * Your Home (2026-12-24, harbor spec §8 Your Rowboat on the server): the space your
 * Rowboat answers in without being asked, and reports in. Its own space beside your
 * notes to self since 2026-12-25 (`Space.home`), so notes nothing reads stay possible.
 */
export const HOME_LABEL = 'Home'

/** Whether this member turned their Rowboat on, which is what shows their Home. */
export function hasHome(member: Pick<spaces.Member, 'home'> | undefined): boolean {
    return member?.home === true
}

/** Your Home: the direct space of yours alone that is marked as one. Never your notes to self. */
export function isHomeSpace(space: spaces.Space, selfId: string): boolean {
    return space.kind === 'direct' && space.home === true && (space.participants ?? []).length === 1 && space.participants![0] === selfId
}

// An org whose server predates self-DMs refuses your own id. Remember that
// per org (this session) so the "You" row says so instead of failing again.
const selfUnsupported = new Set<string>()
export function markSelfDirectUnsupported(orgId: string): void {
    selfUnsupported.add(orgId)
}
export function isSelfDirectUnsupported(orgId: string): boolean {
    return selfUnsupported.has(orgId)
}
/**
 * Did the org refuse a self-DM because its server predates them? Errors
 * cross IPC as a bare message (the wire code is lost), so this reads the
 * message an older Harbor sends ("…there is no self-DM") or a missing route.
 */
export function selfDirectRefused(err: unknown): boolean {
    const code = (err as { code?: string } | null)?.code
    if (code === 'invalid_request' || code === 'not_found') return true
    const msg = err instanceof Error ? err.message : String(err ?? '')
    return /self-DM|needs someone else|\b404\b|not found/i.test(msg)
}

/** The user-facing reason a self-DM could not be opened. */
export function selfDirectFailureMessage(orgName: string, err: unknown): string {
    if (selfDirectRefused(err)) return `Notes to self need a newer server — ${orgName} hasn't been updated yet`
    return err instanceof Error ? err.message : 'Could not open your notes'
}

/** Your self-DM: a direct space whose only participant is you (2026-09-08). Not your Home, which has that shape too (2026-12-25). */
export function isSelfDirect(space: spaces.Space, selfId: string): boolean {
    return space.kind === 'direct' && !space.home && (space.participants ?? []).length === 1 && space.participants![0] === selfId
}

/** The member on the other side of a DM; undefined on shared spaces AND on your self-DM. */
export function otherParticipant(space: spaces.Space, selfId: string): string | undefined {
    if (space.kind !== 'direct') return undefined
    return (space.participants ?? []).find((id) => id !== selfId)
}

/** The face a DM row wears: the other person, or you in your self-DM. */
export function directAvatarId(space: spaces.Space, selfId: string): string {
    return otherParticipant(space, selfId) ?? selfId
}

/** A DM's label from a roster: the other person's display name (their id until the roster lands), "<you> (you)", or "Home" for yours. */
export function directLabel(space: spaces.Space, members: readonly spaces.Member[], selfId: string): string {
    if (isHomeSpace(space, selfId)) return HOME_LABEL
    if (isSelfDirect(space, selfId)) {
        const me = members.find((m) => m.id === selfId)
        return me ? `${me.displayName} (you)` : SELF_DIRECT_LABEL
    }
    const other = otherParticipant(space, selfId)
    if (!other) return 'Direct message'
    return members.find((m) => m.id === other)?.displayName ?? other
}

/** What to call a space wherever it is named: its name, or for a DM the other person (from the orgs store). */
export function spaceDisplayName(org: Pick<OrgWithSpaces, 'directLabels'>, space: spaces.Space): string {
    return space.kind === 'direct' ? (org.directLabels[space.id] ?? 'Direct message') : space.name
}

/**
 * A member's name as the stream and sidebar show it: a deleted account keeps
 * its name, marked, so what it wrote still reads as theirs (2026-10-13,
 * Harbor's `Member.deactivatedAt`); so does someone an admin removed from the
 * org (2026-10-19, `Member.removedAt`).
 */
export function memberLabel(member: Pick<spaces.Member, 'displayName' | 'deactivatedAt' | 'removedAt'>): string {
    if (member.deactivatedAt) return `${member.displayName} (deactivated)`
    if (member.removedAt) return `${member.displayName} (removed)`
    return member.displayName
}

/** No longer in the org — a deleted account, or removed by an admin. Pickers leave them out. */
export function isDeparted(member: Pick<spaces.Member, 'deactivatedAt' | 'removedAt'>): boolean {
    return !!member.deactivatedAt || !!member.removedAt
}

// Ro remains identifiable in historical rosters after retirement (2026-11-24).
export function isRetiredAgent(member: Pick<spaces.Member, 'agentKind'>): boolean {
    return member.agentKind === 'jev'
}

/**
 * Someone else's personal agent (Harbor spec §4 Agent members, 2026-10-26):
 * only its owner can mention it, add it or DM it, so everyone else's pickers
 * leave it out. It still shows on rosters and on its replies.
 */
export function isOthersPersonalAgent(member: Pick<spaces.Member, 'personal' | 'ownerId'>, selfMemberId: string | undefined): boolean {
    return member.personal === true && member.ownerId !== selfMemberId
}

// Whether Harbor takes this org member in an add to a space: never a deleted
// account or someone else's personal agent (2026-10-13, 2026-10-26), Ro while
// it is off (2026-10-30), or a space connection's member (harbor spec §8,
// 2026-11-28); a guest only when `guestsOffered` (harbor spec §4 Guests,
// 2026-12-18). Add people and the new-space flow (2026-12-21) offer the same.
export function mayAdd(m: spaces.Member, guestsOffered: boolean): boolean {
    return (guestsOffered || !m.guest) && !isDeparted(m) && !isRetiredAgent(m) && !isConnectionMember(m)
}
