import { canActInSpace } from '@/lib/spaces-access'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { spaces } from '@x/shared'
import { toast } from '@/components/kit/toast'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { useSpaceAgentActivity } from '@/lib/spaces-agent-activity'
import { applyReaction, mergeMessages, withArchived, withSession } from '@/lib/spaces-conventions'
import { applyPollVote } from '@/lib/spaces-poll'
import { getStreamView, subscribeStreamView, useStreamView } from '@/lib/spaces-stream-view'
import { feedSyncedRecently, getSpaceFeed, getSpacesOrgs, isReconnect, refreshSpaceFeed, subscribeOrgs, subscribeSpaceFeedStore, useSpaceLive } from '@/hooks/use-spaces'
import { countUnread, noteStreamReadOffset, spaceBadge, subscribeReadState, type SpaceBadge } from '@/lib/spaces-read-state'

export type { SpaceBadge } from '@/lib/spaces-read-state'

// Chat stores for one space under the annotation model (spec §7, 2026-09-01):
//   stream     — the space's ROOT messages (one flat log; replies live behind
//                reply chips), plus the topic annotations for loaded roots
//   presence   — who is here / typing / whose agent is working, from ephemeral frames
// All module-level, keyed by `${orgId}/${spaceId}`, exposed through hooks.

function key(orgId: string, spaceId: string): string {
    return `${orgId}/${spaceId}`
}

/**
 * A space shown inline (2026-10-25) has its own window: roots and every
 * reply, by offset. Keyed apart, so neither view's pages, cache or paging
 * edges leak into the other's.
 */
const inlineView = (orgId: string, spaceId: string): boolean => getStreamView(orgId, spaceId) === 'inline'
function streamKey(orgId: string, spaceId: string): string {
    return inlineView(orgId, spaceId) ? `${key(orgId, spaceId)}#inline` : key(orgId, spaceId)
}

// ---------------------------------------------------------------------------
// The stream
// ---------------------------------------------------------------------------

/**
 * A message as chat surfaces hold it: the wire shape plus optimistic-send
 * state. `pending` renders the instant Enter lands and clears when the org's
 * write confirms; `failed` keeps the row with retry/discard. Client-only —
 * never on the wire.
 */
export type ChatMessage = spaces.Message & { pending?: boolean; failed?: boolean }

let pendingSeq = 0

/** A local echo of a send: a temp id no ULID collides with, sorted after every server offset. */
export function buildPendingMessage(spaceId: string, memberId: string, body: string, threadRoot?: string): ChatMessage {
    pendingSeq += 1
    return {
        id: `pending-${pendingSeq}-${Date.now()}`,
        spaceId,
        ...(threadRoot !== undefined ? { threadRoot } : {}),
        author: { memberId, actingMode: 'direct' },
        body,
        postedAt: new Date().toISOString(),
        offset: Number.MAX_SAFE_INTEGER - 1_000_000 + pendingSeq,
        replyCount: 0,
        replyAuthors: [],
        mentions: [],
        mentionsHere: false,
        mentionsRowboat: false,
        reactions: [],
        pending: true,
    }
}

export interface StreamState {
    /**
     * The loaded window of ROOTS plus optimistic rows. Normally the tail
     * (newest page first; older pages prepend on demand); after a jump to an
     * old row, a window around that row — see hasMoreAfter.
     */
    messages: ChatMessage[]
    /** Topic annotations for loaded roots, by rootMessageId. */
    topicsByRoot: ReadonlyMap<string, spaces.Topic>
    /**
     * The inline view (2026-10-25): roots that replies in the window belong
     * to and the window may not hold, by id — the line naming each reply's thread.
     */
    threadRoots: ReadonlyMap<string, spaces.Message>
    /**
     * Join and leave lines for the loaded window, oldest first (2026-09-29):
     * the log's membership events, drawn between messages by offset. Facts
     * never change once logged, so merging is a union by offset.
     */
    events: spaces.StreamEvent[]
    /** Older roots exist below the loaded window (scroll up to load them). */
    hasMore: boolean
    /** An older page is on its way. */
    loadingOlder: boolean
    /**
     * Newer roots exist above the window — the reader landed on an old row
     * and the window is DETACHED from the tail: scroll down to page forward,
     * or jump to latest. Live roots stay out of the window meanwhile.
     */
    hasMoreAfter: boolean
    /** Roots that arrived live while detached (the pill's count); null = unknown, after a reconnect resync. */
    newerSince: number | null
    /** True once the first page landed (or the cached tail painted). */
    ready: boolean
    /** Set when the load failed (org unreachable, not a member …). */
    error?: string
}

const EMPTY_STREAM: StreamState = {
    messages: [], topicsByRoot: new Map(), threadRoots: new Map(), events: [], hasMore: false, loadingOlder: false, hasMoreAfter: false, newerSince: 0, ready: false,
}

let streamState: ReadonlyMap<string, StreamState> = new Map()
const streamListeners = new Set<() => void>()
const streamLoading = new Set<string>()

function emitStream(): void {
    for (const l of streamListeners) l()
}
function setStream(k: string, patch: Partial<StreamState>): void {
    const next = new Map(streamState)
    next.set(k, { ...(streamState.get(k) ?? EMPTY_STREAM), ...patch })
    streamState = next
    persistStream(k)
    emitStream()
}

/** Union two runs of stream events by offset, oldest first. */
function withEvents(current: readonly spaces.StreamEvent[], incoming: readonly spaces.StreamEvent[] | undefined): spaces.StreamEvent[] {
    if (!incoming || incoming.length === 0) return current as spaces.StreamEvent[]
    const byOffset = new Map(current.map((e) => [e.offset, e]))
    for (const e of incoming) byOffset.set(e.offset, e)
    return [...byOffset.values()].sort((a, b) => a.offset - b.offset)
}

/** Fold a page's topic rows into the per-root map (annotation removed = caller deletes). */
function withThreadRoots(current: ReadonlyMap<string, spaces.Message>, incoming: spaces.Message[] | undefined): ReadonlyMap<string, spaces.Message> {
    if (!incoming || incoming.length === 0) return current
    const next = new Map(current)
    for (const m of incoming) next.set(m.id, m)
    return next
}

function withTopics(current: ReadonlyMap<string, spaces.Topic>, incoming: spaces.Topic[]): ReadonlyMap<string, spaces.Topic> {
    if (incoming.length === 0) return current
    const next = new Map(current)
    for (const t of incoming) next.set(t.rootMessageId, t)
    return next
}

// ---------------------------------------------------------------------------
// Cold-open cache — the tail of the stream, persisted per install
// (localStorage, like the read marks). Opening a space paints the cached tail
// immediately; the network fetch still runs and merges over it, so the paint
// is stale for a round trip at most.
// ---------------------------------------------------------------------------

// v2: the annotation model (v1 cached the container world — ignored, rebuilt).
const CACHE_VERSION = 2
/** Enough settled rows to fill the first screen well past the render cap. */
const CACHE_TAIL = 60

function cacheKey(k: string): string {
    return `spaces:general:${k}`
}

interface StreamCache {
    v: number
    messages: spaces.Message[]
    topics: spaces.Topic[]
    /** The roots the tail's replies belong to (the inline view, 2026-10-25); absent from older caches. */
    threadRoots?: spaces.Message[]
    hasMore: boolean
    /** The tail's join lines (2026-09-29); absent from older caches, read as none. */
    events?: spaces.StreamEvent[]
}

function persistStream(k: string): void {
    const state = streamState.get(k)
    // A detached window is not the tail — the cold-open paint must stay one.
    if (!state?.ready || state.error || state.hasMoreAfter) return
    const settled = state.messages.filter((m) => !m.pending && !m.failed)
    if (settled.length === 0) return
    const tail = settled.slice(-CACHE_TAIL)
    const hasMore = state.hasMore || tail.length < settled.length
    // Lines older than the tail's first message go with the rows cut off,
    // unless the tail is the whole history.
    const floor = hasMore ? tail[0]!.offset : 0
    const payload: StreamCache = {
        v: CACHE_VERSION,
        messages: tail,
        topics: tail.map((m) => state.topicsByRoot.get(m.threadRoot ?? m.id)).filter((t): t is spaces.Topic => !!t),
        threadRoots: [...new Set(tail.flatMap((m) => (m.threadRoot !== undefined ? [m.threadRoot] : [])))]
            .flatMap((id) => (state.threadRoots.has(id) ? [state.threadRoots.get(id)!] : [])),
        hasMore,
        events: state.events.filter((e) => e.offset > floor),
    }
    try {
        window.localStorage.setItem(cacheKey(k), JSON.stringify(payload))
    } catch {
        // Best-effort (quota, private mode) — cold opens just fetch.
    }
}

/** Keys painted from the cache and not yet confirmed by the org. */
const streamCacheOnly = new Set<string>()

// A space's view switch (2026-10-25): the window being switched to missed
// every live event while the other was on, so it reads as unconfirmed and refetches.
subscribeStreamView((orgId, spaceId) => {
    const k = streamKey(orgId, spaceId)
    if (streamState.has(k)) streamCacheOnly.add(k)
    emitStream()
})

/**
 * Seed module state from the persisted cache. Render-safe on purpose: it
 * swaps the snapshot WITHOUT notifying listeners, so useStream can call it
 * during render and the space's very first frame already holds messages —
 * no loading commit at all. Already-mounted subscribers catch up on the next
 * emit (the network fetch right behind it). Idempotent once state exists.
 */
function hydrateStream(k: string): void {
    if (streamState.has(k)) return
    try {
        const raw = window.localStorage.getItem(cacheKey(k))
        if (!raw) return
        const cached = JSON.parse(raw) as StreamCache
        if (cached.v !== CACHE_VERSION || !Array.isArray(cached.messages)) return
        streamCacheOnly.add(k)
        const next = new Map(streamState)
        next.set(k, {
            ...EMPTY_STREAM,
            messages: cached.messages,
            topicsByRoot: new Map((cached.topics ?? []).map((t) => [t.rootMessageId, t])),
            threadRoots: new Map((cached.threadRoots ?? []).map((m) => [m.id, m])),
            events: Array.isArray(cached.events) ? cached.events : [],
            hasMore: cached.hasMore,
            ready: true,
        })
        streamState = next
    } catch {
        // A corrupt entry paints nothing; the fetch rebuilds it.
    }
}

/**
 * Warm a space's chat before it opens (the sidebar calls this on hover):
 * hydrate the cached tail into module state and start the network refresh,
 * so the click that follows finds everything already in.
 */
export function prefetchStream(orgId: string, spaceId: string): void {
    const k = streamKey(orgId, spaceId)
    hydrateStream(k)
    const current = streamState.get(k)
    if (!current?.ready || streamCacheOnly.has(k)) void loadStream(orgId, spaceId)
}

async function loadStream(orgId: string, spaceId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    if (streamLoading.has(k)) return
    streamLoading.add(k)
    try {
        // The latest page (the server windows newest-first). A refetch merges:
        // older pages the reader scrolled to stay put, hasMore keeps describing
        // OUR oldest edge, and optimistic pending/failed rows the response
        // doesn't already contain are carried over.
        const res = await window.ipc.invoke('spaces:listStream', { orgId, spaceId, ...(inlineView(orgId, spaceId) ? { replies: true } : {}) })
        const prev = streamState.get(k)
        streamCacheOnly.delete(k)
        // The page carries our stream mark — the earliest word on it when a
        // space opens before the org's snapshot landed.
        noteStreamReadOffset(orgId, spaceId, res.readOffset)
        if (prev?.hasMoreAfter) {
            // A resync while detached: the head page cannot merge into a
            // window that floats below it (a gap would separate them). The
            // window stays; what arrived meanwhile is unknown until the
            // reader pages forward or jumps.
            setStream(k, { newerSince: null, ready: true, error: undefined })
            return
        }
        const settled = (prev?.messages ?? []).filter((m) => !m.pending && !m.failed)
        const carried = (prev?.messages ?? []).filter(
            (m) => (m.pending || m.failed) && !res.messages.some((r) => r.author.memberId === m.author.memberId && r.body === m.body),
        )
        const reachesDeeper = (settled[0]?.offset ?? Infinity) < (res.messages[0]?.offset ?? Infinity)
        setStream(k, {
            messages: [...mergeMessages(settled, res.messages), ...carried],
            topicsByRoot: withTopics(prev?.topicsByRoot ?? new Map(), res.topics),
            threadRoots: withThreadRoots(prev?.threadRoots ?? new Map(), res.threadRoots),
            events: withEvents(prev?.events ?? [], res.events),
            hasMore: reachesDeeper && prev ? prev.hasMore : res.hasMore,
            ready: true,
            // A fresh page clears an old failure (the merge would keep it).
            error: undefined,
        })
    } catch (err) {
        // The attempt settled either way — a cached paint with an error badge
        // behaves like today's error state; the reconnect resync retries.
        streamCacheOnly.delete(k)
        setStream(k, { ready: true, error: err instanceof Error ? err.message : String(err) })
    } finally {
        streamLoading.delete(k)
    }
}

const olderLoading = new Set<string>()

/** Scroll-up pagination: fetch the page below the loaded window and prepend it. */
export async function loadOlderStreamMessages(orgId: string, spaceId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    const oldest = state?.messages.find((m) => !m.pending && !m.failed)
    if (!oldest || !state?.hasMore || olderLoading.has(k)) return
    olderLoading.add(k)
    setStream(k, { loadingOlder: true })
    try {
        const res = await window.ipc.invoke('spaces:listStream', { orgId, spaceId, beforeOffset: oldest.offset, ...(inlineView(orgId, spaceId) ? { replies: true } : {}) })
        const cur = streamState.get(k)
        // A jump swapped the window meanwhile: this page continues the one that left.
        if (!cur?.messages.some((m) => m.id === oldest.id)) {
            setStream(k, { loadingOlder: false })
            return
        }
        setStream(k, {
            messages: mergeMessages(cur.messages, res.messages),
            topicsByRoot: withTopics(cur.topicsByRoot, res.topics),
            threadRoots: withThreadRoots(cur.threadRoots, res.threadRoots),
            events: withEvents(cur.events, res.events),
            hasMore: res.hasMore,
            loadingOlder: false,
        })
    } catch {
        setStream(k, { loadingOlder: false })
    } finally {
        olderLoading.delete(k)
    }
}

/** The newest settled row of a window (optimistic rows sort past every real offset). */
function newestSettled(messages: readonly ChatMessage[] | undefined): ChatMessage | undefined {
    if (!messages) return undefined
    for (let i = messages.length - 1; i >= 0; i--) {
        const m = messages[i]!
        if (!m.pending && !m.failed) return m
    }
    return undefined
}

/**
 * Land on a row the window does not hold (a link, search, Activity): the
 * window becomes the page around that offset, detached from the tail when
 * newer roots exist above it. Optimistic rows go — they belong to the tail
 * and come back with it. Throws when the org refuses (the caller toasts).
 */
export async function loadStreamAround(orgId: string, spaceId: string, offset: number): Promise<void> {
    const k = streamKey(orgId, spaceId)
    const res = await window.ipc.invoke('spaces:listStream', { orgId, spaceId, aroundOffset: offset, ...(inlineView(orgId, spaceId) ? { replies: true } : {}) })
    const prev = streamState.get(k)
    streamCacheOnly.delete(k)
    noteStreamReadOffset(orgId, spaceId, res.readOffset)
    setStream(k, {
        messages: res.messages,
        topicsByRoot: withTopics(prev?.topicsByRoot ?? new Map(), res.topics),
        threadRoots: withThreadRoots(prev?.threadRoots ?? new Map(), res.threadRoots),
        events: res.events ?? [],
        hasMore: res.hasMore,
        loadingOlder: false,
        hasMoreAfter: res.hasMoreAfter ?? false,
        newerSince: 0,
        ready: true,
        error: undefined,
    })
}

const newerLoading = new Set<string>()

/** Scroll-down pagination while detached: fetch the page above the window and append it; reaching the head re-attaches. */
export async function loadNewerStreamMessages(orgId: string, spaceId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    const newest = newestSettled(state?.messages)
    if (!newest || !state?.hasMoreAfter || newerLoading.has(k)) return
    newerLoading.add(k)
    try {
        const res = await window.ipc.invoke('spaces:listStream', { orgId, spaceId, afterOffset: newest.offset, ...(inlineView(orgId, spaceId) ? { replies: true } : {}) })
        const cur = streamState.get(k)
        // A jump swapped the window meanwhile (to latest, or around another row): this page continues the one that left.
        if (!cur?.hasMoreAfter || !cur.messages.some((m) => m.id === newest.id)) return
        const hasMoreAfter = res.hasMoreAfter ?? false
        setStream(k, {
            messages: mergeMessages(cur.messages, res.messages),
            topicsByRoot: withTopics(cur.topicsByRoot, res.topics),
            threadRoots: withThreadRoots(cur.threadRoots, res.threadRoots),
            events: withEvents(cur.events, res.events),
            hasMoreAfter,
            // The head reached: everything counted while detached is in the window now.
            ...(hasMoreAfter ? {} : { newerSince: 0 }),
        })
    } catch {
        // The next scroll to the edge retries.
    } finally {
        newerLoading.delete(k)
    }
}

/**
 * Back to the tail from a detached window: the corpus is cleared and the
 * head page fetched. Clearing first, not after: a resync landing mid-flight
 * must merge into the head, never into the window being left.
 */
export async function jumpToLatest(orgId: string, spaceId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    if (!streamState.get(k)?.hasMoreAfter) return
    // Not ready until the head page lands: an empty, ready window would paint
    // the space's empty-state copy for a round trip.
    setStream(k, { messages: [], events: [], hasMore: false, loadingOlder: false, hasMoreAfter: false, newerSince: 0, ready: false })
    await loadStream(orgId, spaceId)
}

/** Replace one stream message in place (e.g. the folded result of a reaction toggle). */
export function updateStreamMessage(orgId: string, spaceId: string, message: spaces.Message): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state?.messages.some((m) => m.id === message.id)) return
    setStream(k, { messages: state.messages.map((m) => (m.id === message.id ? message : m)) })
}

/**
 * A ROOT message lands in the store. The live bus and post handlers both come
 * here: a post handler echoes its own HTTP result IMMEDIATELY (the WS event
 * may be seconds away — or the socket half-open after sleep, in which case it
 * never comes) and the dedupe makes whichever copy arrives second a no-op.
 */
export function ingestStreamMessage(orgId: string, spaceId: string, message: spaces.Message): void {
    // Replies stay in their threads, except in a space shown inline (2026-10-25).
    if (message.threadRoot !== undefined && !inlineView(orgId, spaceId)) return
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state) return
    if (state.messages.some((m) => m.id === message.id)) return
    if (state.hasMoreAfter) {
        // The row lands at the tail, above a detached window: count it for
        // the pill and leave the window alone (paging forward fetches it).
        if (state.newerSince !== null && !(message as ChatMessage).pending) setStream(k, { newerSince: state.newerSince + 1 })
        return
    }
    // The live frame can beat our own HTTP response: an arriving copy of an
    // optimistic send replaces its pending row instead of doubling it. (A
    // pending row being ADDED never matches — sending the same text twice is
    // two messages.)
    const echoed =
        message.author.actingMode === 'direct' && !(message as ChatMessage).pending
            ? state.messages.find((m) => m.pending && m.threadRoot === message.threadRoot && m.author.memberId === message.author.memberId && m.body === message.body)
            : undefined
    const rest = echoed ? state.messages.filter((m) => m.id !== echoed.id) : state.messages
    setStream(k, { messages: [...rest, message].sort((a, b) => a.offset - b.offset) })
}

/**
 * A live reply in the inline view names its thread (2026-10-25), and may
 * belong to a root the window does not hold: fetch it once, so the line
 * reads its title or first line instead of a placeholder.
 */
export async function noteThreadRoot(orgId: string, spaceId: string, rootId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state || state.threadRoots.has(rootId) || state.messages.some((m) => m.id === rootId)) return
    try {
        const { message } = await window.ipc.invoke('spaces:getMessage', { orgId, spaceId, messageId: rootId })
        const cur = streamState.get(k)
        if (cur) setStream(k, { threadRoots: withThreadRoots(cur.threadRoots, [message]) })
    } catch {
        // The line keeps its placeholder; the next page load carries the root.
    }
}

/** A reply landed somewhere: bump its root's chip denorm in place (no refetch). */
function noteReplyActivity(orgId: string, spaceId: string, reply: spaces.Message): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    const rootId = reply.threadRoot
    if (!state || !rootId) return
    const root = state.messages.find((m) => m.id === rootId)
    if (!root) return
    setStream(k, {
        messages: state.messages.map((m) =>
            m.id === rootId ? {
                ...m,
                replyCount: (m.replyCount ?? 0) + 1,
                lastReplyAt: reply.postedAt,
                // Only extend a list Harbor keeps: a root with replies and no
                // authors is an older Harbor, which the Threads list reads
                // from the thread instead (lib/spaces-thread-participants).
                replyAuthors: (m.replyCount ?? 0) > 0 && (m.replyAuthors?.length ?? 0) === 0 ? m.replyAuthors
                    : (m.replyAuthors ?? []).includes(reply.author.memberId) ? m.replyAuthors : [...(m.replyAuthors ?? []), reply.author.memberId],
            } : m,
        ),
    })
}

/** The write confirmed: swap the pending row for the org's message (a no-op side if the live frame landed it first). */
export function resolvePendingStreamMessage(orgId: string, spaceId: string, pendingId: string, message: spaces.Message): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state) return
    // A jump landed mid-send: the pending row went with the tail, and the
    // message stays there (its live frame counts it for the pill).
    if (state.hasMoreAfter) return
    const rest = state.messages.filter((m) => m.id !== pendingId)
    setStream(k, {
        messages: rest.some((m) => m.id === message.id) ? rest : [...rest, message].sort((a, b) => a.offset - b.offset),
    })
}

/** The write failed: the row stays, marked, with retry/discard in the stream. */
/**
 * A send that failed: its optimistic row becomes the retry/discard row. When
 * a jump swapped the window while the send was in flight the row is gone,
 * so the sender is told instead of losing the words silently.
 */
export function failPendingStreamMessage(orgId: string, spaceId: string, pendingId: string, body?: string): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state?.messages.some((m) => m.id === pendingId)) {
        if (body !== undefined) toast.error(`Could not send: “${excerptOf(body)}”`)
        return
    }
    setStream(k, { messages: state.messages.map((m) => (m.id === pendingId ? { ...m, pending: false, failed: true } : m)) })
}

function excerptOf(body: string): string {
    const flat = body.replace(/\s+/g, ' ').trim()
    return flat.length > 60 ? `${flat.slice(0, 59)}…` : flat
}

/** Drop a message row outright (discarding a failed send, or re-sending it). */
export function removeStreamMessage(orgId: string, spaceId: string, messageId: string): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state?.messages.some((m) => m.id === messageId)) return
    setStream(k, { messages: state.messages.filter((m) => m.id !== messageId) })
}

/** Fold a topic annotation change in (create/retitle/archive from any surface or the live bus). */
export function ingestTopic(orgId: string, spaceId: string, topic: spaces.Topic): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state) return
    setStream(k, { topicsByRoot: withTopics(state.topicsByRoot, [topic]) })
}

/** The annotation was removed ("convert back to thread") — the root stays, the badge goes. */
export function removeTopicByRoot(orgId: string, spaceId: string, rootMessageId: string): void {
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (!state?.topicsByRoot.has(rootMessageId)) return
    const next = new Map(state.topicsByRoot)
    next.delete(rootMessageId)
    setStream(k, { topicsByRoot: next })
}

async function ensureStream(orgId: string, spaceId: string): Promise<void> {
    const k = streamKey(orgId, spaceId)
    // Paint the cached tail first — a cold open shows messages while the
    // network round-trips.
    hydrateStream(k)
    const current = streamState.get(k)
    // Opening a space lands on the newest messages, always: a window the
    // last visit left detached goes back to the tail.
    if (current?.hasMoreAfter) await jumpToLatest(orgId, spaceId)
    else if (!current?.ready || streamCacheOnly.has(k)) await loadStream(orgId, spaceId)
}

/** The summary an edit leaves (2026-10-25): the frame carries it, and its absence means none. */
function withEditedSummary<M extends spaces.Message>(message: M, summary: string | undefined): M {
    const next = { ...message }
    if (summary) next.summary = summary
    else delete next.summary
    return next
}

/**
 * A message posted in a mirrored space reached Slack (harbor spec §8 Slack
 * channels, 2026-12-10): the `slack_source` frame says where it is there. It
 * is folded into every cached copy (the stream's window, a folded thread
 * root, cached threads) so its Slack mark shows without a reload; every later
 * read of the message carries it anyway. An open thread pane folds its own.
 */
function foldSlackSource(orgId: string, spaceId: string, messageId: string, slackSource: spaces.SlackSource): void {
    const withSource = <M extends spaces.Message>(m: M): M => (m.id === messageId ? { ...m, slackSource } : m)
    const k = streamKey(orgId, spaceId)
    const state = streamState.get(k)
    if (state) {
        const inWindow = state.messages.some((m) => m.id === messageId)
        const folded = state.threadRoots.get(messageId)
        if (inWindow || folded) {
            setStream(k, {
                ...(inWindow ? { messages: state.messages.map(withSource) } : {}),
                ...(folded ? { threadRoots: withThreadRoots(state.threadRoots, [{ ...folded, slackSource }]) } : {}),
            })
        }
    }
    const tk = key(orgId, spaceId)
    const cache = threadSpaceCache(tk)
    let changed = false
    for (const [rootId, entry] of cache) {
        const { snapshot } = entry
        const isRoot = snapshot.root.id === messageId
        const isReply = snapshot.messages.some((m) => m.id === messageId)
        if (!isRoot && !isReply) continue
        cache.set(rootId, {
            ...entry,
            snapshot: { ...snapshot, root: withSource(snapshot.root), messages: isReply ? snapshot.messages.map(withSource) : snapshot.messages },
        })
        changed = true
    }
    if (changed) persistThreads(tk)
}

let busWired = false
function wireBus(): void {
    if (busWired) return
    busWired = true
    subscribeSpacesFeed((event) => {
        if (!('frame' in event)) return
        const frame = event.frame
        if (frame.kind === 'subscribed') {
            // A (re)connected subscription. Whatever was published while the
            // socket was dead may be gone for good — resync the HTTP views so
            // the stream is whole again. The BOOT subscribe is exempt: it
            // lands right behind the store's own first fetch, and resyncing
            // then just doubles every request. A RECONNECT is never exempt
            // (2026-09-11): it tends to land beside other fetches too, and
            // the "fetched moments ago" test used to swallow exactly the
            // resync that mattered.
            const reconnect = isReconnect(event.orgId, frame.spaceId, frame)
            if (!reconnect && feedSyncedRecently(event.orgId, frame.spaceId)) return
            const k = streamKey(event.orgId, frame.spaceId)
            void refreshSpaceFeed(event.orgId, frame.spaceId)
            if (streamState.get(k)?.ready) void loadStream(event.orgId, frame.spaceId)
            return
        }
        if (frame.kind === 'slack_source') {
            foldSlackSource(event.orgId, frame.spaceId, frame.messageId, frame.slackSource)
            return
        }
        if (frame.kind !== 'event') return
        const k = streamKey(event.orgId, frame.spaceId)
        const state = streamState.get(k)
        if (!state) return
        if (frame.event.type === 'message') {
            const message = frame.event.message
            if (message.threadRoot === undefined) {
                ingestStreamMessage(event.orgId, frame.spaceId, message)
            } else {
                // Cache the body first (while the chip denorm still reflects
                // the count BEFORE this reply), then bump the chip.
                ingestThreadReply(event.orgId, frame.spaceId, message)
                noteReplyActivity(event.orgId, frame.spaceId, message)
                if (inlineView(event.orgId, frame.spaceId)) {
                    ingestStreamMessage(event.orgId, frame.spaceId, message)
                    void noteThreadRoot(event.orgId, frame.spaceId, message.threadRoot)
                }
            }
        } else if (frame.event.type === 'membership') {
            // A join or leave line. Detached, it belongs to a page above the
            // window, which paging forward fetches; it is not a root, so the
            // pill does not count it.
            if (state.hasMoreAfter) return
            setStream(k, { events: withEvents(state.events, [{ offset: frame.offset, at: frame.at, event: frame.event }]) })
        } else if (frame.event.type === 'topic') {
            ingestTopic(event.orgId, frame.spaceId, frame.event.topic)
        } else if (frame.event.type === 'topic_removed') {
            removeTopicByRoot(event.orgId, frame.spaceId, frame.event.removal.rootMessageId)
        } else if (frame.event.type === 'thread_archive') {
            const { rootMessageId, action } = frame.event
            const root = state.messages.find((m) => m.id === rootMessageId)
            if (root) updateStreamMessage(event.orgId, frame.spaceId, withArchived(root, action === 'archived'))
        } else if (frame.event.type === 'thread_session') {
            const { rootMessageId, session } = frame.event
            const root = state.messages.find((m) => m.id === rootMessageId)
            if (root) updateStreamMessage(event.orgId, frame.spaceId, withSession(root, session))
            // A root older than the loaded window lives in threadRoots; the rail
            // labels it from there, so a rename must land there too (2026-12-08).
            const folded = state.threadRoots.get(rootMessageId)
            if (folded) setStream(k, { threadRoots: withThreadRoots(streamState.get(k)?.threadRoots ?? state.threadRoots, [withSession(folded, session)]) })
        } else if (frame.event.type === 'reaction') {
            // Fold the toggle into the message in place (thread panes refetch on
            // their own tick; the stream keeps its messages live here). The
            // viewer's own toggles are EXCLUDED: those reconcile through their
            // HTTP response, and this echo can arrive seconds later — folding
            // it would resurrect a reaction the optimistic remove just cleared.
            const { reaction, action } = frame.event
            const selfId = getSpacesOrgs().find((o) => o.id === event.orgId)?.memberId
            if (reaction.by.memberId === selfId) return
            if (state.messages.some((m) => m.id === reaction.messageId)) {
                setStream(k, {
                    messages: state.messages.map((m) =>
                        m.id === reaction.messageId
                            ? { ...m, reactions: applyReaction(m.reactions, { emoji: reaction.emoji, memberId: reaction.by.memberId, action, offset: frame.offset }) }
                            : m,
                    ),
                })
            }
        } else if (frame.event.type === 'poll_vote') {
            // Fold like reactions — and like them, the viewer's own toggles
            // are EXCLUDED (they reconcile through their HTTP response; a
            // late echo would fight the optimistic fold).
            const { vote, action } = frame.event
            const selfId = getSpacesOrgs().find((o) => o.id === event.orgId)?.memberId
            if (vote.by.memberId === selfId) return
            if (state.messages.some((m) => m.id === vote.messageId)) {
                setStream(k, {
                    messages: state.messages.map((m) =>
                        m.id === vote.messageId && m.poll
                            ? { ...m, poll: applyPollVote(m.poll, { answerId: vote.answerId, memberId: vote.by.memberId, action }) }
                            : m,
                    ),
                })
            }
        } else if (frame.event.type === 'poll_ended') {
            // Idempotent stamp — own ends included, like edits.
            const { end } = frame.event
            if (state.messages.some((m) => m.id === end.messageId)) {
                setStream(k, {
                    messages: state.messages.map((m) =>
                        m.id === end.messageId && m.poll ? { ...m, poll: { ...m.poll, endedAt: end.at } } : m,
                    ),
                })
            }
        } else if (frame.event.type === 'message_edited') {
            // Rewrite in place. Own edits are NOT excluded (unlike reactions):
            // the fold is idempotent — re-applying the same body is harmless.
            const { edit } = frame.event
            if (state.messages.some((m) => m.id === edit.messageId)) {
                setStream(k, {
                    messages: state.messages.map((m) =>
                        m.id === edit.messageId
                            ? withEditedSummary({ ...m, body: edit.body, editedAt: edit.at, mentions: edit.mentions, mentionsHere: edit.mentionsHere, mentionsRowboat: edit.mentionsRowboat }, edit.summary)
                            : m,
                    ),
                })
            }
        } else if (frame.event.type === 'message_deleted') {
            // Tombstone in place — the row stays (threads may hang under it),
            // the body is gone. Thread panes pick theirs up on their own tick.
            // The org redacts a poll with the body (and drops its votes) —
            // mirror it, so a refetch never disagrees with the live fold.
            const { deletion } = frame.event
            if (state.messages.some((m) => m.id === deletion.messageId)) {
                setStream(k, {
                    messages: state.messages.map((m) => {
                        if (m.id !== deletion.messageId) return m
                        const tombstone = { ...m, body: '', deletedAt: deletion.at }
                        delete tombstone.poll
                        return tombstone
                    }),
                })
            }
        }
    })
    // Feed store changes (the topics rail list) → fold annotations for loaded roots.
    subscribeSpaceFeedStore(() => {
        for (const k of watched) {
            const [orgId, spaceId] = k.replace(/#inline$/, '').split('/') as [string, string]
            const feed = getSpaceFeed(orgId, spaceId)
            const state = streamState.get(k)
            if (!feed.loaded || !state) continue
            // The rail list is the annotation truth: fold rows in AND drop the
            // ones it no longer has (removed elsewhere while we were away).
            const next = new Map<string, spaces.Topic>()
            for (const t of feed.topics) next.set(t.rootMessageId, t)
            const changed =
                next.size !== state.topicsByRoot.size ||
                [...next.entries()].some(([root, t]) => {
                    const cur = state.topicsByRoot.get(root)
                    return !cur || cur.title !== t.title || cur.archived !== t.archived
                })
            if (changed) setStream(k, { topicsByRoot: next })
        }
    })
}

/** Non-React read of a space's stream, for helpers that run outside the hook. */
export function getStreamState(orgId: string, spaceId: string): StreamState {
    return streamState.get(streamKey(orgId, spaceId)) ?? EMPTY_STREAM
}

const watched = new Set<string>()

/** The stream for one space: roots + annotations, kept live. */
export function useStream(orgId: string, spaceId: string): StreamState {
    // A view switch (2026-10-25) reads the other view's window, so it re-runs the open below.
    const view = useStreamView(orgId, spaceId)
    // Before the snapshot read, not in an effect: a space with a persisted
    // tail must paint messages in its FIRST frame (the Slack feel). The call
    // is idempotent and never emits, so it is safe during render.
    hydrateStream(streamKey(orgId, spaceId))
    const state = useSyncExternalStore(
        (l) => {
            streamListeners.add(l)
            return () => {
                streamListeners.delete(l)
            }
        },
        () => streamState,
    )
    useEffect(() => {
        wireBus()
        const k = streamKey(orgId, spaceId)
        watched.add(k)
        void ensureStream(orgId, spaceId)
        return () => {
            watched.delete(k)
        }
    }, [orgId, spaceId, view])
    return state.get(streamKey(orgId, spaceId)) ?? EMPTY_STREAM
}

// ---------------------------------------------------------------------------
// Thread cache — the replies behind each chip. ThreadPane owns its working
// copy (optimistic sends, edits and votes fold into its local state), so this
// is not a live store: it is what lets a thread PAINT before its fetch lands.
// The pane seeds from here on mount and writes back what it settles; live
// replies land here even while no pane is open (they used to be dropped after
// bumping the chip, and re-fetched on every open); hovering a chip warms it.
// Persisted per space (bounded) like the stream's tail.
// ---------------------------------------------------------------------------

export interface ThreadSnapshot {
    root: spaces.Message
    topic: spaces.Topic | null
    /** Settled replies only — pending/failed rows never cache. */
    messages: spaces.Message[]
    hasMore: boolean
    /** Grafted from live replies without a full fetch — earlier replies may be missing. */
    partial?: boolean
}

const THREAD_CACHE_VERSION = 1
/** Most-recently-touched threads persisted per space. */
const THREAD_CACHE_MAX = 10
/** Newest replies kept per persisted thread. */
const THREAD_CACHE_TAIL = 30
/** Hover fires often — one warm fetch per thread per half-minute is plenty. */
const THREAD_PREFETCH_MIN_MS = 30_000

interface ThreadCacheEntry { snapshot: ThreadSnapshot; touchedAt: number }
interface ThreadsCache { v: number; threads: Record<string, ThreadCacheEntry> }

function threadCacheKey(k: string): string {
    return `spaces:threads:${k}`
}

/** `${orgId}/${spaceId}` → rootMessageId → cached thread. */
const threadCaches = new Map<string, Map<string, ThreadCacheEntry>>()
const threadsHydrated = new Set<string>()
const threadPrefetching = new Set<string>()
const threadFetchedAt = new Map<string, number>()

/** Seed a space's thread cache from the persisted copy. Render-safe: no emits, idempotent. */
function hydrateThreads(k: string): void {
    if (threadsHydrated.has(k)) return
    threadsHydrated.add(k)
    try {
        const raw = window.localStorage.getItem(threadCacheKey(k))
        if (!raw) return
        const cached = JSON.parse(raw) as ThreadsCache
        if (cached.v !== THREAD_CACHE_VERSION || typeof cached.threads !== 'object' || cached.threads === null) return
        threadCaches.set(k, new Map(Object.entries(cached.threads)))
    } catch {
        // A corrupt entry paints nothing; opens just fetch.
    }
}

function threadSpaceCache(k: string): Map<string, ThreadCacheEntry> {
    hydrateThreads(k)
    let cache = threadCaches.get(k)
    if (!cache) {
        cache = new Map()
        threadCaches.set(k, cache)
    }
    return cache
}

function persistThreads(k: string): void {
    const cache = threadCaches.get(k)
    if (!cache) return
    const kept = [...cache.entries()].sort((a, b) => b[1].touchedAt - a[1].touchedAt).slice(0, THREAD_CACHE_MAX)
    const threads: Record<string, ThreadCacheEntry> = {}
    for (const [rootId, entry] of kept) {
        const tail = entry.snapshot.messages.slice(-THREAD_CACHE_TAIL)
        threads[rootId] = {
            touchedAt: entry.touchedAt,
            snapshot: {
                ...entry.snapshot,
                messages: tail,
                // A truncated tail reaches less deep than what was loaded.
                hasMore: entry.snapshot.hasMore || tail.length < entry.snapshot.messages.length,
            },
        }
    }
    try {
        window.localStorage.setItem(threadCacheKey(k), JSON.stringify({ v: THREAD_CACHE_VERSION, threads } satisfies ThreadsCache))
    } catch {
        // Best-effort (quota, private mode) — cold opens just fetch.
    }
}

/** The cached thread behind a chip, if any — ThreadPane seeds from this so opening paints instantly. */
export function getThreadSnapshot(orgId: string, spaceId: string, rootMessageId: string): ThreadSnapshot | undefined {
    return threadSpaceCache(key(orgId, spaceId)).get(rootMessageId)?.snapshot
}

/** ThreadPane writes back what it settled (prefetch writes too); the next open paints from it. */
export function putThreadSnapshot(orgId: string, spaceId: string, rootMessageId: string, snapshot: ThreadSnapshot): void {
    const k = key(orgId, spaceId)
    threadSpaceCache(k).set(rootMessageId, { snapshot, touchedAt: Date.now() })
    // A full snapshot counts as a fetch for the hover-prefetch throttle.
    if (!snapshot.partial) threadFetchedAt.set(`${k}/${rootMessageId}`, Date.now())
    persistThreads(k)
}

/**
 * Warm a thread before it opens (hovering its chip calls this): fetch the
 * newest page into the cache, so the click that follows paints everything.
 * Throttled — hover is a noisy signal.
 */
export function prefetchThread(orgId: string, spaceId: string, rootMessageId: string): void {
    const k = key(orgId, spaceId)
    const tk = `${k}/${rootMessageId}`
    if (threadPrefetching.has(tk)) return
    if (Date.now() - (threadFetchedAt.get(tk) ?? 0) < THREAD_PREFETCH_MIN_MS) return
    threadPrefetching.add(tk)
    void window.ipc
        .invoke('spaces:listThread', { orgId, spaceId, rootMessageId })
        .then((res) => {
            putThreadSnapshot(orgId, spaceId, rootMessageId, {
                root: res.root,
                topic: res.topic ?? null,
                messages: res.messages,
                hasMore: res.hasMore,
            })
        })
        .catch(() => {})
        .finally(() => threadPrefetching.delete(tk))
}

/**
 * A reply streamed in over the live bus: keep the body. Into the cached
 * snapshot when the thread has one; otherwise grafted onto the stream's copy
 * of the root as a PARTIAL snapshot, so even a first open paints this reply
 * while its fetch runs.
 */
function ingestThreadReply(orgId: string, spaceId: string, reply: spaces.Message): void {
    const rootId = reply.threadRoot
    if (!rootId) return
    const k = key(orgId, spaceId)
    const cache = threadSpaceCache(k)
    const entry = cache.get(rootId)
    if (entry) {
        if (entry.snapshot.messages.some((m) => m.id === reply.id)) return
        cache.set(rootId, {
            touchedAt: Date.now(),
            snapshot: { ...entry.snapshot, messages: mergeMessages(entry.snapshot.messages, [reply]) },
        })
    } else {
        const state = streamState.get(k)
        const root = state?.messages.find((m) => m.id === rootId)
        if (!root || root.pending || root.failed) return
        cache.set(rootId, {
            touchedAt: Date.now(),
            snapshot: {
                root,
                topic: state?.topicsByRoot.get(rootId) ?? null,
                messages: [reply],
                // Replies before this one may exist below the graft.
                hasMore: (root.replyCount ?? 0) > 0,
                partial: true,
            },
        })
    }
    persistThreads(k)
}

// ---------------------------------------------------------------------------
// Presence — ephemeral frames folded into "here", "typing", "agent working".
// Leases: senders renew, we prune (humans 45s, agents 30s).
// ---------------------------------------------------------------------------

export interface SpacePresence {
    /** Members with a live viewing/typing lease anywhere in the space. */
    here: string[]
    /** threadRootId ('' = the stream) → members typing there. */
    typing: ReadonlyMap<string, string[]>
    /**
     * threadRootId → members whose agent is working there. Others' agents
     * come from their agent_working leases; YOUR own comes from the local
     * agent-activity feed (instant, and it knows about queued mentions).
     */
    working: ReadonlyMap<string, string[]>
}

const HUMAN_TTL_MS = 45_000
const AGENT_TTL_MS = 30_000

interface Lease { state: 'viewing' | 'typing' | 'agent_working'; threadRootId: string; at: number }

const EMPTY_PRESENCE: SpacePresence = { here: [], typing: new Map(), working: new Map() }

function foldLeases(leases: Map<string, Lease>, selfMemberId: string): SpacePresence {
    const here = new Set<string>()
    const typing = new Map<string, string[]>()
    const working = new Map<string, string[]>()
    for (const [k, lease] of leases) {
        const memberId = k.slice(0, k.indexOf('|'))
        if (lease.state === 'agent_working') {
            // Own-agent leases are the echo of frames this app sent; the local
            // activity feed is the source for those (merged in useSpacePresence).
            if (memberId !== selfMemberId) working.set(lease.threadRootId, [...(working.get(lease.threadRootId) ?? []), memberId])
            continue
        }
        here.add(memberId)
        if (lease.state === 'typing' && memberId !== selfMemberId) typing.set(lease.threadRootId, [...(typing.get(lease.threadRootId) ?? []), memberId])
    }
    return { here: [...here], typing, working }
}

export function useSpacePresence(orgId: string, spaceId: string, selfMemberId: string, active = true): SpacePresence {
    const leasesRef = useRef<Map<string, Lease>>(new Map())
    const [presence, setPresence] = useState<SpacePresence>(EMPTY_PRESENCE)
    const ownActivity = useSpaceAgentActivity(orgId, spaceId)

    useSpaceLive(active ? orgId : null, active ? spaceId : null, (frame) => {
        if (frame.kind !== 'presence') return
        const leases = leasesRef.current
        // Human and agent leases are independent per (member, thread) — the frame's
        // state says which one this is (agent_working/agent_idle vs the rest).
        const agent = frame.state === 'agent_working' || frame.state === 'agent_idle'
        // A file's viewing lease is its own too (2026-12-21): leaving a file must not end the stream's.
        const k = `${frame.memberId}|${frame.threadRootId ?? ''}|${frame.assetId ?? ''}|${agent ? 'agent' : 'human'}`
        if (frame.state === 'idle' || frame.state === 'agent_idle') leases.delete(k)
        else leases.set(k, { state: frame.state, threadRootId: frame.threadRootId ?? '', at: Date.now() })
        setPresence(foldLeases(leases, selfMemberId))
    })

    useEffect(() => {
        const timer = setInterval(() => {
            const now = Date.now()
            let changed = false
            for (const [k, lease] of leasesRef.current) {
                const ttl = lease.state === 'agent_working' ? AGENT_TTL_MS : HUMAN_TTL_MS
                if (now - lease.at > ttl) {
                    leasesRef.current.delete(k)
                    changed = true
                }
            }
            if (changed) setPresence(foldLeases(leasesRef.current, selfMemberId))
        }, 5_000)
        return () => clearInterval(timer)
    }, [selfMemberId])

    // Your own agent: every thread the activity feed lists (queued or running).
    return useMemo(() => {
        if (ownActivity.size === 0) return presence
        const working = new Map(presence.working)
        for (const threadRootId of ownActivity.keys()) {
            working.set(threadRootId, [selfMemberId, ...(working.get(threadRootId) ?? [])])
        }
        return { ...presence, working }
    }, [presence, ownActivity, selfMemberId])
}

/**
 * Human presence sender: `viewing` while mounted AND active (renewed every
 * 20s), `typing` at most every 4s while `onType()` keeps being called, `idle`
 * on unmount, on going inactive (a kept-alive pane hidden off screen), or
 * after 6s without typing (falls back to viewing).
 */
export function usePresenceSender(orgId: string, spaceId: string, threadRootId?: string, active = true): { onType: () => void } {
    const lastTypingRef = useRef(0)
    const idleTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

    const send = useCallback(
        (state: 'viewing' | 'typing' | 'idle') => {
            if (!canActInSpace(orgId, spaceId)) return
            void window.ipc.invoke('spaces:presence', { orgId, spaceId, state, ...(threadRootId ? { threadRootId } : {}) }).catch(() => {})
        },
        [orgId, spaceId, threadRootId],
    )

    useEffect(() => {
        if (!active) return
        send('viewing')
        const timer = setInterval(() => send('viewing'), 20_000)
        return () => {
            clearInterval(timer)
            if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
            send('idle')
        }
    }, [send, active])

    const onType = useCallback(() => {
        if (!active || !canActInSpace(orgId, spaceId)) return
        const now = Date.now()
        if (now - lastTypingRef.current > 4_000) {
            lastTypingRef.current = now
            send('typing')
        }
        if (idleTimerRef.current) clearTimeout(idleTimerRef.current)
        idleTimerRef.current = setTimeout(() => send('viewing'), 6_000)
    }, [send, active, orgId, spaceId])

    return { onType }
}

// ---------------------------------------------------------------------------
// Unread for the sidebar — read marks key on thread roots ('stream' for the
// open stream). New roots count exactly against the loaded window; threads
// count once each when replies moved past their mark. Activity (file changes)
// is not chat and does not count here.
// ---------------------------------------------------------------------------

/** The read-mark key for the space's open stream. */
export const STREAM_READ_KEY = 'stream'

let unreadVersion = 0
const unreadListeners = new Set<() => void>()
function bumpUnread(): void {
    unreadVersion += 1
    for (const l of unreadListeners) l()
}
let unreadWired = false
function wireUnread(): void {
    if (unreadWired) return
    unreadWired = true
    subscribeSpaceFeedStore(bumpUnread)
    subscribeReadState(bumpUnread)
    subscribeOrgs(bumpUnread)
    streamListeners.add(bumpUnread)
}

/**
 * The sidebar number — the org's count (unread roots + followed threads with
 * unread replies), folded live by spaces-read-state. No loaded tail needed.
 */
export function countSpaceUnread(orgId: string, spaceId: string, _selfMemberId: string): number {
    return countUnread(orgId, spaceId)
}

/**
 * When something last happened in a space's chat — the sidebar's DM list
 * sorts by it: the newest loaded root or reply, else the rail's newest topic
 * activity, else null (callers fall back to the space's createdAt).
 */
export function spaceLastActivityAt(orgId: string, spaceId: string): string | null {
    const state = streamState.get(streamKey(orgId, spaceId))
    let latest: string | null = null
    if (state?.ready) {
        for (const m of state.messages) {
            if (m.pending || m.failed) continue
            const at = m.lastReplyAt && m.lastReplyAt > m.postedAt ? m.lastReplyAt : m.postedAt
            if (!latest || at > latest) latest = at
        }
    }
    for (const t of getSpaceFeed(orgId, spaceId).topics) {
        if (!latest || t.lastActivityAt > latest) latest = t.lastActivityAt
    }
    return latest
}

/** `${orgId}/${spaceId}` → the collapsed row's badge: unread messages, and how many are for me (stream plus followed discussions). */
export function useSpacesUnreadCounts(): Map<string, SpaceBadge> {
    const version = useSyncExternalStore(
        (l) => {
            wireUnread()
            unreadListeners.add(l)
            return () => {
                unreadListeners.delete(l)
            }
        },
        () => unreadVersion,
    )
    return useMemo(() => {
        const counts = new Map<string, SpaceBadge>()
        for (const org of getSpacesOrgs()) {
            for (const space of org.spaces) counts.set(key(org.id, space.id), spaceBadge(org.id, space.id, false))
            for (const dm of org.directs) counts.set(key(org.id, dm.id), spaceBadge(org.id, dm.id, true))
        }
        return counts
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [version])
}
