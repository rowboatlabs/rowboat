import { useSyncExternalStore } from 'react'
import type { autoRoute } from '@x/shared'
import { getStreamState, getThreadSnapshot, type StreamState } from '@/hooks/use-space-chat'
import { getSpaceFeed } from '@/hooks/use-spaces'
import { threadLabelOf, threadTitleOf } from '@/lib/spaces-conventions'
import { resolveMentions } from '@/lib/spaces-presentation'

// The stream composer's Auto toggle (2026-09-22): with it on, Jev (TypeSafe's
// System One model) decides at send time whether the draft is a new stream
// message or a reply to one of the space's open threads. This module owns the
// toggle's per-install state, the candidate set the renderer already holds,
// and the IPC call; the questions, thresholds and key live in core.

/**
 * Off, or on in one of two modes (2026-09-23). Preview, the default whenever
 * Auto is turned on, opens the thread Jev picked with the reply staged in its
 * composer for a look before sending; Post sends it there straight away.
 * Persisted per install as the mode itself; absent = off.
 */
export type AutoRouteMode = 'off' | 'preview' | 'post'

/**
 * Where Auto's notices go (2026-09-23): the app's toaster stacks bottom-right,
 * which is straight over the thread composer Auto just opened. Top-center
 * keeps them off every composer without moving any other toast in the app.
 */
export const AUTO_TOAST = { position: 'top-center' } as const

// Tag suggestions (2026-09-24): on by default; off skips the questions (and
// their tokens). Per install, like the mode.
const TAGS_KEY = 'spaces:auto-tags'
const tagListeners = new Set<() => void>()

function readTagsStored(): boolean {
    try {
        return window.localStorage.getItem(TAGS_KEY) !== 'off'
    } catch {
        return true
    }
}

let tagsEnabled = readTagsStored()

export function getTagSuggestionsEnabled(): boolean {
    return tagsEnabled
}

export function setTagSuggestionsEnabled(next: boolean): void {
    tagsEnabled = next
    try {
        if (next) window.localStorage.removeItem(TAGS_KEY)
        else window.localStorage.setItem(TAGS_KEY, 'off')
    } catch {
        // Quota/private mode: the choice just does not persist.
    }
    for (const listener of tagListeners) listener()
}

export function useTagSuggestionsEnabled(): boolean {
    return useSyncExternalStore(
        (listener) => {
            tagListeners.add(listener)
            return () => {
                tagListeners.delete(listener)
            }
        },
        getTagSuggestionsEnabled,
    )
}

// Whether a TypeSafe key is set (2026-09-24): the Auto pill, the /find
// command and the tag switch exist only when one is, the way the Terminal
// pill exists only with code mode enabled. Asked of core once, re-asked when
// the settings card says the key changed and whenever the window regains
// focus (a key file edited by hand). Never at module load: panes subscribe.
export const TYPESAFE_CONFIG_EVENT = 'typesafe-config-changed'
let configured: boolean | null = null
const configuredListeners = new Set<() => void>()
let configuredWired = false

function setConfigured(next: boolean): void {
    if (next === configured) return
    configured = next
    for (const listener of configuredListeners) listener()
}

export function refreshTypeSafeConfigured(): void {
    try {
        void window.ipc
            .invoke('typesafe:isConfigured', null)
            .then((r) => setConfigured(!!r?.configured))
            .catch(() => setConfigured(false))
    } catch {
        setConfigured(false)
    }
}

function wireConfigured(): void {
    if (configuredWired) return
    configuredWired = true
    window.addEventListener(TYPESAFE_CONFIG_EVENT, refreshTypeSafeConfigured)
    window.addEventListener('focus', refreshTypeSafeConfigured)
    refreshTypeSafeConfigured()
}

/** True once core has said a key is set; false until it answers, and while there is none. */
export function useTypeSafeConfigured(): boolean {
    return useSyncExternalStore(
        (listener) => {
            wireConfigured()
            configuredListeners.add(listener)
            return () => {
                configuredListeners.delete(listener)
            }
        },
        () => configured === true,
    )
}

/** A mention token as the composer writes it, so a chip can tell whether its tag is already in the draft. */
export function stripMentionTokens(text: string): string {
    return text.replace(/\[[@#][^\]]*\]\(#[^)]*\)/g, '').replace(/\s+/g, ' ').trim()
}

const STORAGE_KEY = 'spaces:auto-route'
const listeners = new Set<() => void>()

function readStored(): AutoRouteMode {
    try {
        const raw = window.localStorage.getItem(STORAGE_KEY)
        if (raw === 'preview' || raw === 'post') return raw
        // '1' was the on/off flag before modes existed (2026-09-22). It posted
        // directly, but Preview is the default the person asked for, and Post
        // is the mode to opt into, never to inherit.
        if (raw === '1') return 'preview'
    } catch {
        // Unreadable storage reads as off.
    }
    return 'off'
}

let mode = readStored()

export function getAutoRouteMode(): AutoRouteMode {
    return mode
}

export function setAutoRouteMode(next: AutoRouteMode): void {
    mode = next
    try {
        if (next === 'off') window.localStorage.removeItem(STORAGE_KEY)
        else window.localStorage.setItem(STORAGE_KEY, next)
    } catch {
        // Quota/private mode: the choice just does not persist.
    }
    for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
    listeners.add(listener)
    return () => {
        listeners.delete(listener)
    }
}

export function useAutoRouteMode(): AutoRouteMode {
    return useSyncExternalStore(subscribe, getAutoRouteMode)
}

/** A root for the model: names for mention tokens, embeds dropped (images and blob cards are bytes, not words). */
function gist(body: string, memberNames: ReadonlyMap<string, string>, spaceNames: ReadonlyMap<string, string>): string {
    return resolveMentions(body, memberNames, spaceNames)
        .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
        .replace(/\s+/g, ' ')
        .trim()
}

/**
 * The threads a draft could land in: every open topic of the space (the feed
 * store keeps them all loaded) plus every loaded stream root without a topic
 * row. Under the annotation model a root with no replies yet IS a thread
 * (replying creates nothing), and it is the one people most often answer,
 * so a reply count is no filter (2026-09-23; the first cut required replies,
 * which left a fresh space with nothing to route into). One entry per root,
 * newest activity first; tombstoned roots and unconfirmed rows are not
 * destinations. Core keeps the newest 40.
 */
export function collectRouteCandidates(
    orgId: string,
    spaceId: string,
    stream: Pick<StreamState, 'messages' | 'topicsByRoot'>,
    memberNames: ReadonlyMap<string, string>,
    spaceNames: ReadonlyMap<string, string>,
): autoRoute.RouteCandidate[] {
    const out = new Map<string, autoRoute.RouteCandidate>()
    for (const topic of getSpaceFeed(orgId, spaceId).topics) {
        if (topic.archived) continue
        const root = topic.rootMessage
        const author = root ? memberNames.get(root.author.memberId) : undefined
        out.set(topic.rootMessageId, {
            rootMessageId: topic.rootMessageId,
            title: resolveMentions(topic.title, memberNames, spaceNames),
            rootText: root && !root.deletedAt ? gist(root.body, memberNames, spaceNames) : '',
            ...(author ? { rootAuthor: author } : {}),
            // The id travels only for a human post: a person is tagged for what they wrote themselves.
            ...(root?.author.actingMode === 'direct' ? { rootAuthorId: root.author.memberId } : {}),
            replyCount: root?.replyCount ?? 0,
            lastActivityAt: topic.lastActivityAt,
        })
    }
    for (const message of stream.messages) {
        // A reply in the inline view's window (2026-10-25) is not a thread of its own.
        if (message.pending || message.failed || out.has(message.id) || message.threadRoot !== undefined) continue
        if (message.deletedAt || !message.body) continue
        const topic = stream.topicsByRoot.get(message.id)
        if (topic?.archived) continue
        const author = memberNames.get(message.author.memberId)
        out.set(message.id, {
            rootMessageId: message.id,
            // A session is named too (2026-12-08): the picker shows its title, not its first line.
            title: topic || message.session ? resolveMentions(threadTitleOf(topic, message), memberNames, spaceNames) : null,
            rootText: gist(message.body, memberNames, spaceNames),
            ...(author ? { rootAuthor: author } : {}),
            ...(message.author.actingMode === 'direct' ? { rootAuthorId: message.author.memberId } : {}),
            replyCount: message.replyCount,
            lastActivityAt: message.lastReplyAt ?? message.postedAt,
        })
    }
    return [...out.values()].sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0))
}

/** What to call a thread in a toast or banner: its topic title, else its root's first line. */
export function routeThreadLabel(
    orgId: string,
    spaceId: string,
    rootMessageId: string,
    memberNames: ReadonlyMap<string, string>,
    spaceNames: ReadonlyMap<string, string>,
): string {
    const stream = getStreamState(orgId, spaceId)
    const topic = stream.topicsByRoot.get(rootMessageId) ?? getSpaceFeed(orgId, spaceId).topics.find((t) => t.rootMessageId === rootMessageId)
    if (topic) return resolveMentions(topic.title, memberNames, spaceNames)
    const root = stream.messages.find((m) => m.id === rootMessageId) ?? getThreadSnapshot(orgId, spaceId, rootMessageId)?.root
    if (root?.session) return resolveMentions(root.session.title, memberNames, spaceNames)
    return root?.body ? threadLabelOf(resolveMentions(root.body, memberNames, spaceNames)) : 'the thread'
}

export type AutoRouteOutcome = autoRoute.AutoRouteDecision | { destination: 'stream'; reason: 'error'; error: string }

// Past this the person is staring at a spinner; the stream is the answer.
const ROUTE_TIMEOUT_MS = 12_000

/** Ask Jev where the draft belongs. Never throws: any failure is the stream, with the error for the caller to mention. */
export async function routeDraft(request: autoRoute.AutoRouteRequest): Promise<AutoRouteOutcome> {
    try {
        const decision = await Promise.race([
            window.ipc.invoke('spaces:autoRoute', request),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), ROUTE_TIMEOUT_MS)),
        ])
        if (!decision) return { destination: 'stream', reason: 'error', error: 'TypeSafe took too long' }
        return decision
    } catch (err) {
        return { destination: 'stream', reason: 'error', error: err instanceof Error ? err.message : 'TypeSafe request failed' }
    }
}
