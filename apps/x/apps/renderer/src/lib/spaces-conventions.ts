import type { spaces } from '@x/shared'
import { isHuddleWarm } from '@x/spaces-client/dist/huddle-ask.js'
import { getIntlLocale, t } from '@/i18n'

// Chat conventions under the annotation model (spec §7, 2026-09-01): one
// stream of root messages per space, flat threads behind reply chips
// (Message.threadRoot), topics as archivable annotation rows on threads.
// Nothing here invents structure — these are display folds and the
// provenance-suffix grammar shared with the agent prompt.

/** The thread a message lives in: its root's id — its own when it IS a root. */
export function threadRootOf(message: spaces.Message): string {
    return message.threadRoot ?? message.id
}

/** What to call a thread when no topic annotates it: the root's first line, trimmed. */
export function threadLabelOf(rootBody: string, max = 80): string {
    if (isHuddleWarm(rootBody)) return 'Huddle started'
    const firstLine = rootBody
        .split('\n')
        .map((l) => l.trim())
        .find((l) => l.length > 0)
    if (!firstLine) return 'Thread'
    // Plain text (2026-12-07, "thread titles … show raw text" in rowboat): a
    // label drops the Markdown it was written in: emphasis, code ticks, a
    // link's address. Mention and space tokens stay for resolveMentions.
    const stripped = firstLine
        .replace(/^#{1,6}\s+/, '').replace(/^(?:[-*+]|\d+[.)]|>)\s+/, '')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\[([^\]]+)\]\((?!#(?:member|space):|#here\)|#rowboat\))[^)]*\)/g, '$1')
        .replace(/<(https?:\/\/[^>\s]+)>/g, '$1')
        .replace(/(\*\*|__|~~)(?=\S)(.+?)(?<=\S)\1/g, '$2')
        .replace(/(^|[\s(])([*_])(?=\S)(.+?)(?<=\S)\2(?=[\s).,!?:;]|$)/g, '$1$3')
        .replace(/`([^`]+)`/g, '$1')
        .replace(/\*\*|~~/g, '')
        .trim()
    const label = stripped.length > 0 ? stripped : 'Thread'
    return label.length > max ? `${label.slice(0, max - 1)}…` : label
}

/**
 * A thread's name everywhere it is shown: its topic's title, else its
 * session's title, else its root's first line (2026-12-08, "topic names in
 * sidebar" in rowboat: surfaces that skipped the session title showed a
 * renamed session by its first line).
 */
export function threadTitleOf(topic: { title: string } | null | undefined, root: Pick<spaces.Message, 'body' | 'session'> | null | undefined): string {
    return topic?.title ?? root?.session?.title ?? threadLabelOf(root?.body ?? '')
}

/** A root with its plain-thread archive flag set or cleared (harbor archiveThread, 2026-11-03). */
export function withArchived(root: spaces.Message, archived: boolean): spaces.Message {
    const { archived: _was, ...rest } = root
    return archived ? { ...rest, archived: true } : rest
}

/** A plain thread's archive action: a session ends and reopens (2026-11-05); any other thread archives. */
export function sessionArchiveLabel(root: spaces.Message): string {
    if (root.session) return root.archived ? t('conventions.reopenSession') : t('conventions.endSession')
    return root.archived ? t('common.unarchive') : t('common.archive')
}

/** A root with its session mark set, retitled or cleared (harbor setSession, 2026-11-05). */
export function withSession(root: spaces.Message, session: { title: string } | null): spaces.Message {
    const next = { ...root }
    delete next.session
    return session ? { ...next, session } : next
}

// ---------------------------------------------------------------------------
// Artifacts — change-sets made from a thread carry its root id at the end of
// the reason ("· thread:<id>"; the legacy spelling "topic:<id>" still parses).
// Two producers only: the Fold gesture and the thread agent's prompt.
// ---------------------------------------------------------------------------

const THREAD_REF_RE = /\s*·\s*(?:topic|thread):([0-9A-Za-z_-]+)\s*$/

export function withThreadRef(reason: string, threadRootId: string): string {
    const base = stripThreadRef(reason).trim()
    return base ? `${base} · thread:${threadRootId}` : `thread:${threadRootId}`
}

export function threadRefOf(reason: string | undefined): string | null {
    if (!reason) return null
    const m = THREAD_REF_RE.exec(reason)
    if (m) return m[1]!
    const bare = /^(?:topic|thread):([0-9A-Za-z_-]+)$/.exec(reason.trim())
    return bare ? bare[1]! : null
}

/** The reason as people should read it — without the provenance suffix. */
export function stripThreadRef(reason: string): string {
    return reason.replace(THREAD_REF_RE, '').replace(/^(?:topic|thread):[0-9A-Za-z_-]+$/, '').trim()
}

export interface ArtifactGroup {
    /** The file's identity — what opening it and diffing it take. */
    assetId: string
    /** The file's path as of the newest change in the group (display only). */
    assetPath: string
    /** 0 when the thread created the file. */
    fromVersion: number
    toVersion: number
    /** Newest change in the group. */
    latest: spaces.ChangeSet
    changeSets: spaces.ChangeSet[]
}

/** Change-sets made from this thread, grouped by file (by asset id — a rename keeps the group), newest group first. */
export function artifactsForThread(changeSets: spaces.ChangeSet[], threadRootId: string): ArtifactGroup[] {
    const mine = changeSets.filter((c) => (c.threadRootId ?? threadRefOf(c.reason)) === threadRootId)
    const byId = new Map<string, spaces.ChangeSet[]>()
    for (const cs of mine) {
        const list = byId.get(cs.assetId) ?? []
        list.push(cs)
        byId.set(cs.assetId, list)
    }
    const groups: ArtifactGroup[] = []
    for (const [assetId, list] of byId) {
        list.sort((a, b) => a.committedAt.localeCompare(b.committedAt))
        const first = list[0]!
        const latest = list[list.length - 1]!
        groups.push({
            assetId,
            assetPath: latest.assetPath,
            fromVersion: first.baseVersion,
            toVersion: latest.resultVersion,
            latest,
            changeSets: [...list].reverse(),
        })
    }
    return groups.sort((a, b) => b.latest.committedAt.localeCompare(a.latest.committedAt))
}

// ---------------------------------------------------------------------------
// Reactions — fold a live reaction event into a message's display groups.
// Mirrors the org's fold exactly (first-reacted order, per-member dedupe), so
// applying the delta and refetching land on the same pixels.
// ---------------------------------------------------------------------------

export function applyReaction(
    groups: spaces.ReactionGroup[] | undefined,
    event: { emoji: string; memberId: string; action: 'added' | 'removed'; offset?: number },
): spaces.ReactionGroup[] {
    const current = groups ?? []
    const existing = current.find((g) => g.emoji === event.emoji)
    const position = event.offset === undefined ? {} : { lastOffset: Math.max(existing?.lastOffset ?? 0, event.offset) }
    if (event.action === 'added') {
        if (existing?.memberIds.includes(event.memberId)) return current.map((g) => g.emoji === event.emoji ? { ...g, ...position } : g)
        if (!existing) return [...current, { emoji: event.emoji, memberIds: [event.memberId], ...position }]
        return current.map((g) => (g.emoji === event.emoji ? { ...g, ...position, memberIds: [...g.memberIds, event.memberId] } : g))
    }
    if (!existing?.memberIds.includes(event.memberId)) return current
    return current
        .map((g) => (g.emoji === event.emoji ? { ...g, ...position, memberIds: g.memberIds.filter((id) => id !== event.memberId) } : g))
        .filter((g) => g.memberIds.length > 0)
}

// ---------------------------------------------------------------------------
// Stream compaction — consecutive messages by the same author within a short
// window render without repeating the avatar/name.
// ---------------------------------------------------------------------------

const CONTINUATION_WINDOW_MS = 5 * 60 * 1000

export function isContinuation(prev: spaces.Message | undefined, next: spaces.Message, windowMs = CONTINUATION_WINDOW_MS): boolean {
    if (!prev) return false
    const a = prev.author
    const b = next.author
    // 2026-11-16: the importing actor is not the historical Slack author.
    if (a.slack || b.slack) return false
    // 2026-12-21 (Slack's behaviour): a message with a thread under it, or a
    // session's root, ends the run — its reply bar or status line sits between
    // it and the next message, which then needs its own name line.
    if ((prev.replyCount ?? 0) > 0 || (prev.session && prev.threadRoot === undefined)) return false
    if (a.memberId !== b.memberId || a.actingMode !== b.actingMode || (a.agentName ?? '') !== (b.agentName ?? '')) return false
    return new Date(next.postedAt).getTime() - new Date(prev.postedAt).getTime() <= windowMs
}

/** Calendar-day key for day dividers (local time). */
export function dayKey(iso: string): string {
    const d = new Date(iso)
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

export function formatDayLabel(iso: string, now: Date = new Date()): string {
    const d = new Date(iso)
    if (d.toDateString() === now.toDateString()) return t('time.today')
    const y = new Date(now)
    y.setDate(now.getDate() - 1)
    if (d.toDateString() === y.toDateString()) return t('time.yesterday')
    const sameYear = d.getFullYear() === now.getFullYear()
    return d.toLocaleDateString(getIntlLocale(), sameYear ? { weekday: 'short', month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' })
}

// ---------------------------------------------------------------------------
// Windowed messages (listMessages returns the newest page; older pages load
// on demand). One merge everywhere: union by id, offset order — so a resync
// never throws away older loaded pages, and echoes dedupe against the frame
// that eventually arrives. The incoming copy wins (fresh reads carry folded
// reactions).
// ---------------------------------------------------------------------------

export function mergeMessages<M extends spaces.Message>(existing: readonly M[], incoming: readonly M[]): M[] {
    const byId = new Map(existing.map((m) => [m.id, m]))
    for (const m of incoming) byId.set(m.id, m)
    return [...byId.values()].sort((a, b) => a.offset - b.offset)
}

// ---------------------------------------------------------------------------
// Long messages (2026-10-25, the threads discussion in Main): a body past
// these shows collapsed — its summary when the author wrote one, else its
// first lines — with "Show more". Counted on the source, so the call is the
// same in every pane and needs no layout.
// ---------------------------------------------------------------------------

export const LONG_MESSAGE_LINES = 8
export const LONG_MESSAGE_CHARS = 700

export function isLongBody(body: string): boolean {
    const text = body.replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim()
    return text.length > LONG_MESSAGE_CHARS || text.split('\n').filter((line) => line.trim().length > 0).length > LONG_MESSAGE_LINES
}

