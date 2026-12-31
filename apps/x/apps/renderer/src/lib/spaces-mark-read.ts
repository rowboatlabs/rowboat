import { getSpaceReadState, markStreamRead, markThreadRead } from '@/lib/spaces-read-state'

// Mark a whole space read, from anywhere (2026-12-27, plans/mark-space-as-read.md):
// the space's title menu had "Mark all as read", but only for the open space
// and with no word back; the rail and a key (Shift+Esc) now do the same for
// any space or DM. The stream moves to its head (or the newest message the
// caller has loaded, when further) and every followed thread to its newest
// reply — what reading all of it would do.

/** Whether the space has anything unread: the stream past its mark, or a followed thread past its own. */
export function spaceHasUnread(orgId: string, spaceId: string): boolean {
    const s = getSpaceReadState(orgId, spaceId)
    if (!s) return false
    if (s.unreadRoots > 0 || s.readOffset < s.head) return true
    for (const t of s.threads.values()) if (t.following && t.readOffset < t.lastReplyOffset) return true
    return false
}

/** Marks everything in the space read; false when it already was (nothing moved). */
export function markSpaceRead(orgId: string, spaceId: string, newestLoaded = 0): boolean {
    const s = getSpaceReadState(orgId, spaceId)
    const had = spaceHasUnread(orgId, spaceId) || newestLoaded > (s?.readOffset ?? 0)
    if (!had) return false
    markStreamRead(orgId, spaceId, Math.max(s?.head ?? 0, newestLoaded))
    for (const [root, t] of s?.threads ?? []) if (t.following && t.readOffset < t.lastReplyOffset) markThreadRead(orgId, spaceId, root, t.lastReplyOffset)
    return true
}

/** Shift+Esc, as Slack's: not while a dialog or menu has the key. */
export function isMarkReadKey(e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'defaultPrevented' | 'target'>): boolean {
    if (e.key !== 'Escape' || !e.shiftKey || e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented) return false
    const t = e.target as Element | null
    return !t?.closest?.('[role="dialog"], [role="menu"], [role="listbox"]')
}
