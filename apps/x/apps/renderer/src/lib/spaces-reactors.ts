// Who reacted, as a reaction chip says it (2026-12-20,
// plans/message-reaction-tooltips.md): the reader first, as "You", then the
// others in the order they reacted; past five names the rest fold into
// "and N others". The phrasing is Activity's ("Arjun, Harsh and 2 others",
// actorLabel) so the two surfaces read the same.

/** Names shown before the rest fold into "and N others". */
export const REACTOR_NAME_CAP = 5

/** The reactor ids with the reader's own moved to the front. */
export function reactorsSelfFirst(ids: readonly string[], selfId?: string): string[] {
    if (!selfId || !ids.includes(selfId)) return [...ids]
    return [selfId, ...ids.filter((id) => id !== selfId)]
}

/** "You", "You and Harsh", "You, Harsh and Gagan", "You, Harsh, Gagan, Arjun, Prakhar and 3 others". */
export function reactorNames(ids: readonly string[], nameOf: (id: string) => string, selfId?: string): string {
    const names = reactorsSelfFirst(ids, selfId).map((id) => (id === selfId ? 'You' : nameOf(id)))
    // One left over reads better as its name than as "and 1 other".
    const shown = names.length > REACTOR_NAME_CAP + 1 ? names.slice(0, REACTOR_NAME_CAP) : names
    const rest = names.length - shown.length
    if (rest > 0) return `${shown.join(', ')} and ${rest} others`
    if (shown.length <= 1) return shown[0] ?? ''
    return `${shown.slice(0, -1).join(', ')} and ${shown[shown.length - 1]}`
}
