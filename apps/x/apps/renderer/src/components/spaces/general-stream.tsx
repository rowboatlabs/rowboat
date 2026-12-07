import { StreamSkeleton } from '@/components/spaces/spaces-skeleton'
import { EmptySpaceStart } from '@/components/spaces/empty-space-start'
import { invokeSpace } from '@/lib/spaces-invoke'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { useSpaceAccess, JoinSpacePrompt, canActInSpace } from '@/lib/spaces-access'
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ArrowDown, ArrowUp, CornerDownRight, MessageSquare, X } from 'lucide-react'
import type { autoRoute, spaces } from '@x/shared'
import { isConnectionMember, mentionToken, mentionsAnyone, messageUrl } from '@x/shared/dist/spaces.js'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { Composer, type AgentOptions } from '@/components/spaces/composer'
import { ForwardDialog } from '@/components/spaces/forward-dialog'
import { AgentActivity } from '@/components/spaces/invocation-lines'
import { CardDayLine, DayDivider, InlineCardHeader, MessageRow, NewDivider, TypingIndicator, type ThreadRowData } from '@/components/spaces/message-row'
import { MembershipLine } from '@/components/spaces/membership-line'
import type { ChatMessage, SpacePresence, StreamState } from '@/hooks/use-space-chat'
import {
    STREAM_READ_KEY, ingestStreamMessage, jumpToLatest, loadNewerStreamMessages,
    loadOlderStreamMessages, loadStreamAround, prefetchThread, removeStreamMessage, updateStreamMessage,
    usePresenceSender,
} from '@/hooks/use-space-chat'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { subscribeComposeInsert } from '@/lib/spaces-compose'
import { applyReaction, dayKey, formatDayLabel, isContinuation, threadLabelOf } from '@/lib/spaces-conventions'
import { requestJump } from '@/lib/spaces-jump'
import { cn } from '@/lib/utils'
import { useStreamView } from '@/lib/spaces-stream-view'
import { consumeJump, jumpFailureMessage, resolveJumpOffset, scrollToMessage, subscribeJump, type JumpAnchor } from '@/lib/spaces-jump'
import { PollDialogHost } from '@/components/spaces/poll-dialog'
import { applyPollVote, myPollVotes, postPoll } from '@/lib/spaces-poll'
import { resolveMentions } from '@/lib/spaces-presentation'
import { formatScheduleTime, parseRemindArgs } from '@/lib/spaces-schedule'
import { getSpaceReadState, getStreamReadOffset, getThreadReadState, isThreadUnread, markStreamRead, markThreadRead, noteThread, useUnfollowedThreads } from '@/lib/spaces-read-state'
import { toggleSaved, useSaved } from '@/lib/spaces-saved'
import { maybeInvokeRowboat } from '@/lib/spaces-rowboat'
import { openResponseChat } from '@/lib/spaces-response-chat'
import {
    AUTO_TOAST, collectRouteCandidates, refreshTypeSafeConfigured, routeDraft, routeThreadLabel, setAutoRouteMode, stripMentionTokens, useAutoRouteMode,
    useTagSuggestionsEnabled, useTypeSafeConfigured,
    type AutoRouteOutcome,
} from '@/lib/spaces-auto-route'
import type { BannerChip } from '@/components/spaces/auto-banner'
import { readThreadDraft, stageThreadDraft } from '@/lib/spaces-thread-draft'
import { agentOptionsPayload, postInlineReply, postStreamMessage } from '@/lib/spaces-post'
import { noteInvocations } from '@/hooks/use-space-invocations'
import { useFollowUpAgent } from '@/hooks/use-follow-up-agent'
import { FollowUpLine } from '@/components/spaces/follow-up-line'
import { AutoBanner } from '@/components/spaces/auto-banner'
import { ThreadPickerDialog } from '@/components/spaces/thread-picker-dialog'
import { FindBanner } from '@/components/spaces/find-banner'
import { sessionCommand } from '@/components/spaces/session-command'
import { refreshMyThreads, sessionsOf, useMyThreads } from '@/lib/spaces-my-threads'
import { runFind, searchInstead } from '@/lib/spaces-find'
import { toast } from '@/lib/toast'
// The Spaces toast queue has no renderer; sonner is what the person sees.
import { toast as notify } from 'sonner'
import * as analytics from '@/lib/analytics'
import { containsRowboatAddress } from '@/lib/spaces-mentions'
import { directAvatarId, isOthersPersonalAgent, isSelfDirect } from '@/lib/spaces-direct'
import { useSpaceMembers } from '@/hooks/use-space-members'

// The space's one stream: ROOT messages in order; each message's flat thread
// lives behind its reply chip (annotation model — replying creates nothing,
// a Discussion is a deliberate annotation on a thread).

/** More new rows than this in one update is a catch-up (reconnect, resync), not live arrival. */
const LIVE_ARRIVAL_MAX = 3

/**
 * Spaces redesign (2026-10-21): which rows arrived LIVE at the tail, so only
 * those play the rise-in. Everything present when the stream first paints is
 * the baseline; after that a new id counts when it lands past the newest
 * offset seen (an older page prepends below it, so it never counts), the
 * window is attached to the tail, and few enough rows came at once. The
 * viewer's own confirmed send is skipped: its pending echo already rose in,
 * and the confirm only swaps the id. Kept as state adjusted during render
 * (React's "derive from props" pattern), keyed by the ids on screen.
 */
type Arrivals = { key: string; ids: string; seen: ReadonlySet<string>; live: ReadonlySet<string>; maxOffset: number }
const settledMax = (ms: ChatMessage[]) => ms.reduce((max, m) => (!m.pending && !m.failed && m.offset > max ? m.offset : max), 0)
function nextArrivals(cur: Arrivals | null, messages: ChatMessage[], key: string, ids: string, detached: boolean, selfMemberId: string): Arrivals {
    if (!cur || cur.key !== key) return { key, ids, seen: new Set(messages.map((m) => m.id)), live: new Set(), maxOffset: settledMax(messages) }
    const fresh = messages.filter((m) => !cur.seen.has(m.id))
    if (fresh.length === 0) return { ...cur, ids }
    const seen = new Set(cur.seen)
    for (const m of fresh) seen.add(m.id)
    const live = new Set(cur.live)
    if (!detached && fresh.length <= LIVE_ARRIVAL_MAX) {
        for (const m of fresh) {
            const ownConfirm = !m.pending && m.author.memberId === selfMemberId && m.author.actingMode === 'direct'
            if (!ownConfirm && (m.pending || m.offset > cur.maxOffset)) live.add(m.id)
        }
    }
    return { key, ids, seen, live, maxOffset: Math.max(cur.maxOffset, settledMax(fresh)) }
}
function useLiveArrivals(messages: ChatMessage[], key: string, ready: boolean, detached: boolean, selfMemberId: string): ReadonlySet<string> {
    const [arrivals, setArrivals] = useState<Arrivals | null>(null)
    if (!ready) return arrivals?.key === key ? arrivals.live : EMPTY_IDS
    const ids = messages.map((m) => m.id).join('\n')
    if (arrivals && arrivals.key === key && arrivals.ids === ids) return arrivals.live
    const next = nextArrivals(arrivals, messages, key, ids, detached, selfMemberId)
    setArrivals(next)
    return next.live
}
const EMPTY_IDS: ReadonlySet<string> = new Set()
const NO_THREAD: ReadonlyArray<Pick<spaces.Message, 'id' | 'author'>> = []

/** The first frame renders a short tail — markdown is the paint cost; the full window follows right after. */
const FIRST_PAINT_CAP = 16

/** The steady-state window; the data is local, so expanding is instant. */
const RENDER_CAP = 100

/** How long the New line lingers once the reader has caught up with it. */
const NEW_LINGER_MS = 5_000
/** Clear delay after the fade starts — must outlast the divider's duration-700. */
const NEW_FADE_MS = 800
/** Auto in Post mode holds a routed reply this long, with Undo, before it goes out. */
const AUTO_POST_HOLD_MS = 5_000
/** The inline view's card for plain messages outside any thread (2026-12-05). */
const STREAM_CARD = 'stream'

/** A thread label fit for a button: labels run to 80 chars, a button should not. */
const shortLabel = (label: string, max = 40): string => (label.length > max ? `${label.slice(0, max - 1)}…` : label)

export function GeneralStream({
    org, space, stream, presence, memberNames, onOpenThread, onOpenThreadIn, openThreadId, onOpenSession, onClose, visible = true, composeActive = true, showHeader = true, onAddPeople, onOpenFiles
}: {
    org: OrgWithSpaces
    space: spaces.Space
    stream: StreamState
    presence: SpacePresence
    memberNames: Map<string, string>
    /** Open a thread pane on this root (replying to a fresh message included — no draft state exists). */
    onOpenThread: (rootMessageId: string) => void
    /** Open a thread in any space of this org: /session jumps to sessions elsewhere (2026-11-05). */
    onOpenThreadIn?: (spaceId: string, rootMessageId: string) => void
    /** The root of the thread open beside the stream — its reply line stays tinted (spaces redesign, 2026-10-21). */
    openThreadId?: string | null
    /** Navigate to a chat session — the working strip's "Open chat" affordance. */
    onOpenSession?: (sessionId: string) => void
    /** Set while a doc column sits beside the chat: closes THIS column, the doc takes the width. */
    onClose?: () => void
    /**
     * The keep-alive flag: the stream stays MOUNTED while a thread, a file, or
     * another app section covers it, and this goes false. Hidden means no
     * presence lease, no read marks — the reader isn't actually looking.
     */
    visible?: boolean
    /** Only the active conversation receives global profile-mention inserts. */
    composeActive?: boolean
    /** The content strip already labels a lone stream; split panes retain their headings. */
    showHeader?: boolean
    /** A space with no messages yet shows its first-run page (EmptySpaceStart, 2026-11-09): these are its actions. */
    onAddPeople?: () => void
    onOpenFiles?: () => void
}) {
    const { member, writable } = useSpaceAccess()
    const [seed, setSeed] = useState<{ text: string; nonce: number; append?: boolean } | null>(null)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    const bottomRef = useRef<HTMLDivElement | null>(null)
    const { onType } = usePresenceSender(org.id, space.id, undefined, visible && member)
    // The plain-text faces (quotes, titles, copies) name a space token by its current name.
    const spaceNames = useSpaceNames(org.id)

    // Replies inline (2026-10-25, this space's setting): there are no threads
    // here. Every reply shows in the stream under a line quoting what it
    // answers, Reply writes here, and no chip or pane exists.
    const inline = useStreamView(org.id, space.id) === 'inline'
    const [replyingTo, setReplyingTo] = useState<{ rootMessageId: string; label: string } | null>(null)
    const [focusNonce, setFocusNonce] = useState(0)
    useEffect(() => {
        if (!inline) setReplyingTo(null)
    }, [inline, org.id, space.id])
    // An implicit reply (2026-10-29, "inline thread ui" in Main): inline the
    // stream reads as one chat, so when its newest message belongs to a thread
    // where the person invoked an agent, the box starts out replying there.
    // The target locks at the first keystroke (a message landing mid-sentence
    // must not move the reply) and frees when the box empties. "New message
    // instead" (or Esc) dismisses it until a newer message lands at the bottom.
    // Threads I unfollowed are out of my world (2026-12-07, "follow and
    // notify" in rowboat): neither view draws them, root or replies.
    const unfollowed = useUnfollowedThreads(org.id, space.id)
    const bottom = stream.messages.findLast((m) => !unfollowed.has(m.threadRoot ?? m.id))
    const bottomRoot = inline && !stream.hasMoreAfter && bottom && !bottom.failed ? (bottom.threadRoot ?? bottom.id) : undefined
    const [dismissedFor, setDismissedFor] = useState<string | null>(null)
    const [locked, setLocked] = useState<{ rootMessageId: string | null } | null>(null)
    const candidateRoot = locked ? locked.rootMessageId ?? undefined : bottom && dismissedFor === bottom.id ? undefined : bottomRoot
    // Who the reply goes to (Harbor spec §8, 2026-10-29): the agent the person
    // last invoked in that thread, named on the Replying-to bar like the
    // thread pane's follow-up line. Its × holds for one reply, and another
    // target resets it.
    const targetRoot = replyingTo?.rootMessageId ?? candidateRoot
    // Only a conversation that is the thread's latest (2026-11-05): the inline
    // stream holds every reply by offset, unless a jump detached it.
    const followUpThread = useMemo(() => {
        if (targetRoot === undefined || stream.hasMoreAfter) return []
        const replies = stream.messages.filter((m) => !m.pending && !m.failed && (m.id === targetRoot || m.threadRoot === targetRoot))
        const root = stream.threadRoots.get(targetRoot)
        return root && replies[0]?.id !== targetRoot ? [root, ...replies] : replies
    }, [targetRoot, stream.hasMoreAfter, stream.messages, stream.threadRoots])
    const followUp = useFollowUpAgent(org.id, space.id, targetRoot, org.memberId, followUpThread)
    // The thread open in the pane is replied to there, never implicitly here.
    const implicitTo = !replyingTo && candidateRoot !== undefined && candidateRoot !== openThreadId && followUp !== undefined ? candidateRoot : undefined
    const replyRoot = replyingTo?.rootMessageId ?? implicitTo
    // The box and its thread, linked (2026-12-07, "how do we show what it is
    // linking to?" in rowboat): the thread's runs in the stream wear the box's
    // blue band (spaces.css). When its latest run is off screen, the box's band
    // also says what was said last there, with a jump back to it.
    const [targetOffscreen, setTargetOffscreen] = useState(false)
    useEffect(() => {
        const root = scrollRef.current
        if (!inline || replyRoot === undefined || !root || typeof IntersectionObserver === 'undefined') { setTargetOffscreen(false); return }
        const card = root.querySelector('.spaces-inline-card[data-replying][data-latest]')
        if (!card) { setTargetOffscreen(true); return }
        const io = new IntersectionObserver(([entry]) => setTargetOffscreen(!entry!.isIntersecting), { root, threshold: 0.01 })
        io.observe(card)
        return () => io.disconnect()
    }, [inline, replyRoot, stream.messages])
    const targetLast = useMemo(() => {
        if (replyRoot === undefined) return undefined
        for (let i = stream.messages.length - 1; i >= 0; i--) {
            const m = stream.messages[i]!
            if (!m.pending && !m.failed && !m.deletedAt && (m.id === replyRoot || m.threadRoot === replyRoot)) return m
        }
        return stream.threadRoots.get(replyRoot)
    }, [replyRoot, stream.messages, stream.threadRoots])
    // Alone with the space's agent (2026-12-02, "agent onboarding" in
    // rowboat): a new message in the stream goes to it, as in a DM, so a new
    // org's founder talks to it before learning mentions. Harbor decides the
    // same (Invocations.followedUp); the line above the box names it, and its
    // × sends the next one to people only.
    const streamAgent = useFollowUpAgent(org.id, space.id, undefined, org.memberId, NO_THREAD, space)
    const toStreamAgent = replyRoot === undefined ? streamAgent : undefined
    const [peopleOnly, setPeopleOnly] = useState(false)
    const [draftMentions, setDraftMentions] = useState(false)
    useEffect(() => {
        setPeopleOnly(false)
    }, [replyRoot])
    const dismissImplicit = () => {
        if (bottom) setDismissedFor(bottom.id)
        if (locked) setLocked({ rootMessageId: null })
    }
    // Cancelling a picked reply means a new message: no implicit one steps in.
    const cancelReply = () => {
        setReplyingTo(null)
        dismissImplicit()
    }
    /** What a reply quotes: the discussion's title, else the root's first line, with its author when known. */
    const quoteFor = (rootMessageId: string): { author?: string; label: string } => {
        const topic = stream.topicsByRoot.get(rootMessageId)
        const root = stream.messages.find((m) => m.id === rootMessageId) ?? stream.threadRoots.get(rootMessageId)
        const label = topic ? topic.title : root ? (root.deletedAt ? 'a deleted message' : threadLabelOf(root.body)) : 'an earlier message'
        const author = root ? memberNames.get(root.author.memberId) : undefined
        return { ...(author ? { author } : {}), label: resolveMentions(label, memberNames, spaceNames) }
    }
    // A card's header opens its thread beside the stream, in the threaded
    // view's own pane (2026-12-05, "click on a thread title… open the thread
    // on the side" in rowboat): the whole conversation in one place. The
    // pane is then where you reply, so the box here leaves the thread.
    const openConversation = (rootMessageId: string) => {
        setReplyingTo(null)
        if (bottom) setDismissedFor(bottom.id)
        onOpenThread(rootMessageId)
    }

    // "New" divider: snapshot the read mark when the stream opens; mark read
    // from then on — but only while actually on screen. A kept-alive hidden
    // stream must not mark messages read as they arrive; the flip back to
    // visible re-runs this and marks the catch-up read.
    // Marks are offsets now (org-owned); 0 = never marked = no line.
    const markOrNull = (offset: number): number | null => (offset > 0 ? offset : null)
    const newestSettledOffset = (): number =>
        stream.messages.reduce((max, m) => (!m.pending && !m.failed && m.offset > max ? m.offset : max), 0)
    const [newSince, setNewSince] = useState<number | null>(() => markOrNull(getStreamReadOffset(org.id, space.id)))
    const [newFading, setNewFading] = useState(false)
    // Each return to the stream re-arms the line at the catch-up point: the
    // read mark as it stood while hidden. Declared BEFORE the mark-read
    // effect below — same flip, and the snapshot must win the race.
    const newArmedVisibleRef = useRef(visible)
    useEffect(() => {
        const was = newArmedVisibleRef.current
        newArmedVisibleRef.current = visible
        if (!visible || was) return
        setNewFading(false)
        setNewSince(markOrNull(getStreamReadOffset(org.id, space.id)))
    }, [visible, org.id, space.id])
    useEffect(() => {
        if (!member || !visible || !stream.ready) return
        // The newest root on screen, never head (Slack's rule).
        const newest = newestSettledOffset()
        // Inline (2026-10-25), replies are read where they show: each thread
        // with a reply past the stream mark reads up to its newest one here.
        if (inline && newest > 0) {
            const since = getStreamReadOffset(org.id, space.id)
            const reached = new Map<string, number>()
            for (const m of stream.messages) {
                if (m.threadRoot === undefined || m.pending || m.failed || m.offset <= since) continue
                reached.set(m.threadRoot, Math.max(reached.get(m.threadRoot) ?? 0, m.offset))
            }
            for (const [root, offset] of reached) markThreadRead(org.id, space.id, root, offset)
        }
        if (newest > 0) markStreamRead(org.id, space.id, newest)
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [org.id, space.id, stream.ready, stream.messages.length, visible, member, inline])

    // First paint: start at the bottom — the newest messages, always. After
    // that: keep the tail in view when new messages land, unless the reader
    // scrolled up. A DETACHED window (a jump landed on an old row; newer
    // roots exist above it) has no tail to keep: every pin below is off
    // until the reader pages forward to the head or jumps back to it.
    const memoryKey = `${org.id}/${space.id}`
    const detached = stream.hasMoreAfter
    // For the observers created once (the ResizeObserver, the scroll handler's closures).
    const detachedRef = useRef(detached)
    detachedRef.current = detached
    const restoredRef = useRef(false)
    const lastScrollTopRef = useRef<number | null>(null)
    // Only a scroll the READER made may turn follow-mode off. The browser
    // fires scroll events of its own: scroll anchoring compensates when a
    // lazy image finishes and its tile row wraps taller, and that event lands
    // mid-stream — indistinguishable from a reader scroll by position alone.
    // So track intent: wheel/touch stamps a time, a pointer held down (the
    // scrollbar, a text-selection drag) counts for as long as it's down.
    const userScrollAtRef = useRef(0)
    const pointerDownRef = useRef(false)
    useEffect(() => {
        const up = () => {
            pointerDownRef.current = false
        }
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', up)
        return () => {
            window.removeEventListener('pointerup', up)
            window.removeEventListener('pointercancel', up)
        }
    }, [])
    // Layout effect: the anchor lands before paint — no flash of the top.
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (!el || !stream.ready) return
        if (!restoredRef.current) {
            restoredRef.current = true
            el.scrollTop = el.scrollHeight
            return
        }
        // Forward pages append below a detached window; the landing row is the position.
        if (detached) return
        const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160
        if (nearBottom) bottomRef.current?.scrollIntoView({ block: 'end' })
    }, [stream.ready, stream.messages.length, presence.typing, detached])
    // The "latest" pill: shown once the reader is meaningfully away from the
    // tail, with a count of messages that arrived below since they left it.
    // lastSeen tracks the newest offset that was ever on screen at the
    // bottom (updated by the scroll events the pins fire).
    const [awayFromBottom, setAwayFromBottom] = useState(false)
    const lastSeenOffsetRef = useRef(-1)
    const scrollToBottom = () => {
        const el = scrollRef.current
        if (el) el.scrollTop = el.scrollHeight
    }
    // The detached pill's action: back to the tail (the store swaps the
    // window for the head page), pinned to the bottom again. Sends go
    // through here first — an optimistic row belongs at the tail the reader
    // would otherwise not see.
    const [snapping, setSnapping] = useState(false)
    const snapToLatest = async () => {
        if (!detachedRef.current) return
        setSnapping(true)
        // Following again: the pins put the head page's bottom in view as it lands.
        lastScrollTopRef.current = null
        try {
            await jumpToLatest(org.id, space.id)
        } finally {
            setSnapping(false)
        }
        scrollToBottom()
    }
    // Once the reader is with the new messages (on screen, at the tail) the
    // line has done its job: linger a beat, fade, drop. Keep-alive means no
    // remount ever resets it — without this it would sit in history forever.
    const hasNewLine = !!newSince && stream.messages.some((m) => m.offset > newSince && m.author.memberId !== org.memberId)
    useEffect(() => {
        if (!visible || !stream.ready || awayFromBottom || !hasNewLine || newFading) return
        const t = window.setTimeout(() => setNewFading(true), NEW_LINGER_MS)
        return () => window.clearTimeout(t)
    }, [visible, stream.ready, awayFromBottom, hasNewLine, newFading])
    useEffect(() => {
        if (!newFading) return
        const t = window.setTimeout(() => {
            setNewSince(null)
            setNewFading(false)
        }, NEW_FADE_MS)
        return () => window.clearTimeout(t)
    }, [newFading])
    // Coming back from hidden (keep-alive): display:none dropped the scroll
    // geometry, so put it back before paint — the remembered spot if the
    // reader had scrolled up, else the bottom (following).
    const wasVisibleRef = useRef(visible)
    useLayoutEffect(() => {
        const was = wasVisibleRef.current
        wasVisibleRef.current = visible
        const el = scrollRef.current
        if (!el || !visible || was || !restoredRef.current) return
        el.scrollTop = lastScrollTopRef.current ?? el.scrollHeight
    }, [visible])

    const threadRowFor = (message: spaces.Message): ThreadRowData | null => {
        const topic = stream.topicsByRoot.get(message.id) ?? null
        const replyCount = message.replyCount ?? 0
        const workingAgents = presence.working.get(message.id) ?? []
        if (replyCount === 0 && !topic && workingAgents.length === 0) return null
        const lastActivityAt = message.lastReplyAt ?? message.postedAt
        // Followed threads only (org-owned read state); archived topics never read as unread.
        const hasNew = !topic?.archived && isThreadUnread(org.id, space.id, message.id)
        return {
            rootMessageId: message.id,
            archived: topic?.archived ?? false,
            replyCount,
            lastActivityAt,
            // The org's count when it told us one; else 1 reads as "has new" on the row.
            unreadCount: hasNew && replyCount > 0 ? (getThreadReadState(org.id, space.id, message.id)?.unreadReplies || 1) : 0,
            workingAgents,
            title: topic ? resolveMentions(topic.title, memberNames, spaceNames) : null,
        }
    }

    // Optimistic send (standard team-chat pattern): the message renders the moment
    // Enter lands, dimmed as pending; the org's write confirms — or fails,
    // leaving a retry/discard row — in the background. The composer never
    // waits on the round trip.
    const postToStream = async (body: string, agent?: AgentOptions, toPeople?: boolean) => {
        if (detachedRef.current) await snapToLatest()
        postStreamMessage(org, space, body, agent, toPeople)
    }

    // Auto (Jev, 2026-09-22): before any echo, ask where the draft belongs.
    // A thread answer goes to that thread: in Preview (the default) the
    // thread opens with the reply staged in its composer for a look before
    // sending; in Post it posts there, the thread pane's own path minus the
    // local echo (the live frame paints the reply and bumps the root's
    // count). Everything else is the stream, with a word on why when Auto
    // could not decide. The send button spins while Jev is asked, and the
    // draft stays in the box until the destination is known.
    // No TypeSafe key, no Auto (2026-09-24): the pill and /find exist only
    // once a key is set, the way the Terminal pill exists only with code
    // mode. The stored mode is kept, so a key that goes away and comes back
    // finds Auto as it was; meanwhile every send is a plain stream post.
    const jev = useTypeSafeConfigured()
    const storedMode = useAutoRouteMode()
    const autoRouteMode = jev ? storedMode : 'off'
    const [routing, setRouting] = useState(false)
    // Turning on always lands in Preview: the safe default, every time.
    const toggleAutoRoute = () => setAutoRouteMode(autoRouteMode === 'off' ? 'preview' : 'off')

    const threadLabelFor = (rootMessageId: string): string => routeThreadLabel(org.id, space.id, rootMessageId, memberNames, spaceNames)

    const postInThread = async (rootMessageId: string, body: string, agent?: AgentOptions) => {
        const label = threadLabelFor(rootMessageId)
        let posted: spaces.Message
        try {
            const result = await invokeSpace('spaces:postMessage', { orgId: org.id, spaceId: space.id, threadRoot: rootMessageId, body, ...agentOptionsPayload(agent) })
            posted = result.message
            noteInvocations(org.id, space.id, result.invocations)
        } catch (err) {
            notify.error(`Could not reply in “${label}”`, { ...AUTO_TOAST, description: err instanceof Error ? err.message : 'The send failed' })
            // Rethrown so the composer keeps the draft for another try.
            throw err
        }
        // Replying follows the thread and reads it up to our reply (the org's rule); mirror it.
        noteThread(org.id, space.id, rootMessageId, { following: true, readOffset: posted.offset, lastReplyOffset: posted.offset })
        analytics.spacesMessagePosted({ kind: 'topic', mentionsRowboat: containsRowboatAddress(body) })
        maybeInvokeRowboat(org, space, { rootMessageId, label }, posted.id, body, agent)
        notify.success(`Auto replied in “${label}”`, { ...AUTO_TOAST, action: { label: 'Open thread', onClick: () => onOpenThread(rootMessageId) } })
    }

    // Preview: the reply goes INTO the thread's composer and the thread opens,
    // for a look before sending; the pane's banner holds the corrections.
    // Agent options do not travel; the thread composer sets its own when the
    // person sends from there.
    const stageInThread = (rootMessageId: string, body: string) => {
        stageThreadDraft(org.id, space.id, rootMessageId, body)
        // No toast: the thread opening and the banner above its composer say
        // it all, and a toast here landed on the very text it described.
        onOpenThread(rootMessageId)
    }

    // Post: a five-second hold before the reply goes out, with Undo (undo-send
    // in mail). Undo lands the reply in the thread composer with the banner,
    // exactly the Preview flow, so the corrections are one click away. A hold
    // still pending when this pane unmounts posts at once: the send was asked
    // for. A post that fails after the hold puts the words back in this box.
    const holdsRef = useRef(new Map<number, { timer: number; fire: () => void }>())
    const holdSeqRef = useRef(0)
    useEffect(() => {
        if (writable) return
        for (const hold of holdsRef.current.values()) window.clearTimeout(hold.timer)
        holdsRef.current.clear()
    }, [writable])
    const holdThenPostInThread = (rootMessageId: string, body: string, agent?: AgentOptions) => {
        const label = threadLabelFor(rootMessageId)
        const id = ++holdSeqRef.current
        const fire = () => {
            holdsRef.current.delete(id)
            postInThread(rootMessageId, body, agent).catch(() => {
                setSeed({ text: body, nonce: Date.now(), append: true })
            })
        }
        const timer = window.setTimeout(fire, AUTO_POST_HOLD_MS)
        holdsRef.current.set(id, { timer, fire })
        notify(`Replying in “${label}”`, {
            ...AUTO_TOAST,
            description: `Sending in ${AUTO_POST_HOLD_MS / 1000} seconds`,
            duration: AUTO_POST_HOLD_MS,
            action: {
                label: 'Undo',
                onClick: () => {
                    if (!holdsRef.current.delete(id)) return
                    window.clearTimeout(timer)
                    stageInThread(rootMessageId, body)
                },
            },
        })
    }
    useEffect(() => {
        const holds = holdsRef.current
        return () => {
            for (const hold of holds.values()) {
                window.clearTimeout(hold.timer)
                if (canActInSpace(org.id, space.id)) hold.fire()
            }
            holds.clear()
        }
    }, [])

    // Preview holds EVERY verdict (2026-09-23): a thread pick is staged in
    // its thread, and a stream verdict stays in this box under a notice.
    // Send again on the same text, or the notice's button, posts it without
    // asking Jev again; edited text is a new question. "Pick a thread" moves
    // the text to a thread of the person's choosing. Nothing leaves the
    // composer on a first send while Preview is on.
    type StreamVerdict = {
        body: string
        reason: 'new-message' | 'uncertain' | 'no-candidates'
        tags: autoRoute.TagSuggestion[]
        here: number | null
        /** The closest thread, by name, when Jev gave one real probability (2026-09-24): one click to reply there instead. */
        runnerUp: { threadRootId: string; label: string } | null
    }
    const [verdict, setVerdict] = useState<StreamVerdict | null>(null)
    const confirmedRef = useRef(false)
    const [submit, setSubmit] = useState<{ nonce: number } | null>(null)
    const [picking, setPicking] = useState(false)
    const confirmStreamPost = () => {
        confirmedRef.current = true
        setSubmit({ nonce: Date.now() })
    }

    // Tag chips (2026-09-24) on a held stream verdict: offers, never actions.
    // A chip's state follows the box (the composer reports every change), so
    // a click adds the mention, a second click takes it back, and the ×
    // declines it for this draft, which the declined set remembers across an
    // edit-and-resend. A verdict is matched to its text with mentions
    // stripped, so tagging never re-asks Jev. Every gesture is logged: Jev
    // learns nothing from them, but the threshold can.
    const tagSuggestions = useTagSuggestionsEnabled()
    // A tag is a mention, so Auto never offers someone else's personal agent (2026-10-30), as Jev doesn't.
    const roster = useSpaceMembers(org.id, space.id)
    // Nor a space connection's member (harbor spec §8 Space connections, 2026-11-28): nothing answers a mention of it.
    const untaggable = useMemo(() => new Set(roster.filter((m) => isOthersPersonalAgent(m, org.memberId) || isConnectionMember(m)).map((m) => m.id)), [roster, org.memberId])
    const [currentDraft, setCurrentDraft] = useState('')
    const [declined, setDeclined] = useState<ReadonlySet<string>>(() => new Set())
    const HERE_TOKEN = mentionToken({ kind: 'here' })
    const toggleTag = (token: string, kind: 'member' | 'here') => {
        if (currentDraft.includes(token)) {
            const next = currentDraft.replace(`${token} `, '').replace(token, '').trim()
            setSeed({ text: next, nonce: Date.now() })
            analytics.spacesAutoTagChip({ action: 'remove', kind })
        } else {
            setSeed({ text: `${token} `, nonce: Date.now(), append: true })
            analytics.spacesAutoTagChip({ action: 'accept', kind })
        }
    }
    const declineTag = (key: string, kind: 'member' | 'here') => {
        setDeclined((prev) => new Set(prev).add(key))
        analytics.spacesAutoTagChip({ action: 'decline', kind })
    }
    const tagChips: BannerChip[] = verdict
        ? [
              ...verdict.tags
                  .filter((t) => !declined.has(t.memberId))
                  .map((t) => {
                      const token = mentionToken({ kind: 'member', id: t.memberId, label: t.name })
                      return {
                          key: t.memberId,
                          label: `@${t.name}`,
                          added: currentDraft.includes(token),
                          onToggle: () => toggleTag(token, 'member'),
                          onDecline: () => declineTag(t.memberId, 'member'),
                      }
                  }),
              ...(verdict.here !== null && !declined.has('here')
                  ? [{ key: 'here', label: '@here', added: currentDraft.includes(HERE_TOKEN), onToggle: () => toggleTag(HERE_TOKEN, 'here'), onDecline: () => declineTag('here', 'here') }]
                  : []),
          ]
        : []
    const noteTagOutcome = (held: StreamVerdict, body: string) => {
        const offers = [...held.tags.map((t) => ({ key: t.memberId, token: mentionToken({ kind: 'member', id: t.memberId, label: t.name }) })), ...(held.here !== null ? [{ key: 'here', token: HERE_TOKEN }] : [])]
        if (offers.length === 0) return
        const accepted = offers.filter((o) => body.includes(o.token)).length
        const declinedCount = offers.filter((o) => !body.includes(o.token) && declined.has(o.key)).length
        analytics.spacesAutoTagsSent({ shown: offers.length, accepted, declined: declinedCount, ignored: offers.length - accepted - declinedCount })
    }
    // The text as it stands now comes off the composer's stored draft (kept
    // current on every keystroke). Attachments do not travel: staging is text.
    const moveDraftToThread = (rootMessageId: string) => {
        const text = readThreadDraft(memoryKey).trim() || verdict?.body || ''
        setVerdict(null)
        if (!text) return
        setSeed({ text: '', nonce: Date.now() })
        stageInThread(rootMessageId, text)
    }

    const post = async (body: string, agent?: AgentOptions): Promise<void | 'keep'> => {
        // A reply picked, or shown implicitly, in the inline view goes to its thread; Auto has nothing to decide.
        if (replyRoot !== undefined) {
            if (detachedRef.current) await snapToLatest()
            const thread = replyingTo ?? { rootMessageId: replyRoot, label: quoteFor(replyRoot).label }
            postInlineReply(org, space, thread, body, agent, peopleOnly && followUp !== undefined && !mentionsAnyone(body))
            // Sticky (2026-12-05, "zulip-style inline view" in rowboat): the
            // box stays in the conversation after a send, as Zulip's stays in
            // its topic, until × or Esc. The people-only × still holds for one.
            setPeopleOnly(false)
            return
        }
        // To the space's agent: it is the conversation, so Auto has no thread to pick.
        if (toStreamAgent) {
            const toPeople = peopleOnly && !mentionsAnyone(body)
            setPeopleOnly(false)
            return postToStream(body, agent, toPeople)
        }
        if (autoRouteMode === 'off') return postToStream(body, agent)
        const confirmed =
            confirmedRef.current || (autoRouteMode === 'preview' && !!verdict && stripMentionTokens(verdict.body) === stripMentionTokens(body))
        confirmedRef.current = false
        if (confirmed) {
            if (verdict) noteTagOutcome(verdict, body)
            setVerdict(null)
            setDeclined(new Set())
            return postToStream(body, agent)
        }
        setVerdict(null)
        setRouting(true)
        let outcome: AutoRouteOutcome
        try {
            const authorName = memberNames.get(org.memberId)
            outcome = await routeDraft({
                spaceName: space.name,
                draft: body,
                ...(authorName ? { authorName } : {}),
                candidates: collectRouteCandidates(org.id, space.id, stream, memberNames, spaceNames),
                members: [...memberNames].filter(([id]) => !untaggable.has(id)).map(([id, name]) => ({ id, name })),
                senderId: org.memberId,
                // A direct space has nobody to tag.
                suggestTags: tagSuggestions && space.kind !== 'direct',
            })
        } finally {
            setRouting(false)
        }
        if (outcome.destination === 'thread' && outcome.threadRootId) {
            if (autoRouteMode === 'preview') stageInThread(outcome.threadRootId, body)
            else holdThenPostInThread(outcome.threadRootId, body, agent)
            return
        }
        if (outcome.reason === 'no-key') {
            // The key went away since the pill last looked: the stream,
            // quietly, and the pill follows once core answers.
            refreshTypeSafeConfigured()
        } else if (outcome.reason === 'error') {
            notify.warning('Posted to the stream: Auto could not decide', { ...AUTO_TOAST, description: outcome.error })
        } else if (autoRouteMode === 'preview' && outcome.reason !== 'thread') {
            // Held: the notice above the box says what Auto saw; send again posts.
            const runnerUp = outcome.runnerUp ? { threadRootId: outcome.runnerUp.threadRootId, label: threadLabelFor(outcome.runnerUp.threadRootId) } : null
            setVerdict({ body, reason: outcome.reason, tags: outcome.tags ?? [], here: outcome.here ?? null, runnerUp })
            return 'keep'
        }
        await postToStream(body, agent)
    }

    const retryFailed = (message: spaces.Message) => {
        removeStreamMessage(org.id, space.id, message.id)
        if (message.threadRoot !== undefined) postInlineReply(org, space, { rootMessageId: message.threadRoot, label: quoteFor(message.threadRoot).label }, message.body)
        else void postToStream(message.body)
    }
    const discardFailed = (message: spaces.Message) => removeStreamMessage(org.id, space.id, message.id)

    // Reply creates NOTHING: the thread pane opens on the message itself —
    // a thread with zero replies is just a thread (annotation model). In the
    // inline view (2026-10-25) the reply is written here instead, under a
    // "Replying to" line, and lands in the stream with the rest.
    const replyInThread = (parent: spaces.Message) => {
        const rootMessageId = parent.threadRoot ?? parent.id
        if (inline) replyInConversation(rootMessageId)
        else onOpenThread(rootMessageId)
    }
    const replyInConversation = (rootMessageId: string) => {
        setReplyingTo({ rootMessageId, label: quoteFor(rootMessageId).label })
        setFocusNonce((n) => n + 1)
    }

    // The working strip's "Open chat": the thread's agent session, one click.
    const openAgentChat = async (rootMessageId: string) => {
        try {
            const { sessionId } = await invokeSpace('spaces:topicSession', { orgId: org.id, spaceId: space.id, threadRootId: rootMessageId })
            if (sessionId && onOpenSession) onOpenSession(sessionId)
            else if (!sessionId) toast('No agent chat for this thread yet', 'info')
        } catch {
            toast('Could not open the agent chat', 'error')
        }
    }

    // "Open agent chat" on one of your Rowboat's posts: the run that wrote it.
    const openResponse = (message: spaces.Message) => {
        if (onOpenSession) void openResponseChat({ orgId: org.id, spaceId: space.id, message, onOpenSession })
    }

    // The working strip's stop square: cancel your Rowboat's run right here.
    // The chip clears when the cancelled turn releases its presence lease.
    const stopAgent = async (rootMessageId: string) => {
        try {
            const { stopped } = await invokeSpace('spaces:stopRowboat', { orgId: org.id, spaceId: space.id, threadRootId: rootMessageId })
            if (!stopped) toast('Nothing to stop — the run already finished', 'info')
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not stop the run', 'error')
        }
    }

    const askRowboat = (message: spaces.Message) => {
        const name = memberNames.get(message.author.memberId) ?? message.author.memberId
        // The quote is a cite, so it carries names, never tokens; the ask is a
        // token, which the composer's seed path parses into a pill.
        const quote = resolveMentions(message.body, memberNames, spaceNames).split('\n').map((l) => `> ${l}`).join('\n')
        setSeed({ text: `[@rowboat](#rowboat) \n\n${quote}\n— ${name}`, nonce: Date.now() })
    }

    // Quote-reply (the Discord gesture): the quoted copy seeds the composer,
    // the reply lands in the stream beside it — plain markdown on the wire.
    // Image embeds drop (a quote is text); names, not wire ids, like askRowboat.
    const quoteReply = (message: spaces.Message) => {
        const name = memberNames.get(message.author.memberId) ?? message.author.memberId
        const text = resolveMentions(message.body, memberNames, spaceNames).replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim()
        if (!text) return
        const quote = text.split('\n').map((l) => `> ${l}`).join('\n')
        setSeed({ text: `${quote}\n> — ${name}\n\n`, nonce: Date.now() })
    }

    // Profile mentions target the active conversation when a thread is beside us.
    useEffect(() => {
        if (!visible || !composeActive) return
        return subscribeComposeInsert((insert) => setSeed({ text: insert.text, nonce: Date.now(), append: true }))
    }, [visible, composeActive])

    // Saved-for-later is personal and local; the row's menu label needs to
    // know which messages are in it.
    const savedList = useSaved(org.id, space.id)
    const savedIds = useMemo(() => new Set(savedList.map((s) => s.messageId)), [savedList])
    const toggleSave = (message: spaces.Message) => {
        const nowSaved = toggleSaved(org.id, space.id, message)
        toast(nowSaved ? 'Saved for later' : 'Removed from saved', 'success')
    }

    /** The message being forwarded — non-null renders the destination dialog. */
    const [forwarding, setForwarding] = useState<spaces.Message | null>(null)

    /** Opens the poll dialog (state lives in PollDialogHost — see its doc). */
    const openPollRef = useRef<(() => void) | null>(null)
    // /session (2026-11-05): a new session is a root with its title, marked
    // in the same post, opened at once so the request goes in its thread.
    const mySessions = sessionsOf(useMyThreads(org.id).threads)
    const startSession = async (title: string) => {
        if (!title) return
        try {
            const res = await invokeSpace('spaces:postMessage', { orgId: org.id, spaceId: space.id, body: title, session: { title } })
            onOpenThread(res.message.id)
            void refreshMyThreads(org.id)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not start the session', 'error')
        }
    }
    const createPoll = async (input: spaces.SpacesNewPollInput) => {
        try {
            if (detachedRef.current) await snapToLatest()
            const { message: posted } = await postPoll({ orgId: org.id, spaceId: space.id, input })
            ingestStreamMessage(org.id, space.id, posted)
            markStreamRead(org.id, space.id, posted.offset, { sync: false })
            analytics.spacesMessagePosted({ kind: 'general', mentionsRowboat: false })
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not post the poll', 'error')
            throw err
        }
    }

    // Poll votes, the reactions pattern: fold optimistically, confirm with the
    // org's folded answer, put the old state back on failure. Multiselect
    // submits one toggle per picked answer; the last response wins the fold.
    const votePoll = async (message: spaces.Message, answerIds: number[]) => {
        if (!message.poll || answerIds.length === 0) return
        let optimistic = message.poll
        for (const answerId of answerIds) {
            optimistic = applyPollVote(optimistic, { answerId, memberId: org.memberId, action: 'added' })
        }
        updateStreamMessage(org.id, space.id, { ...message, poll: optimistic })
        try {
            let updated: spaces.Message | undefined
            for (const answerId of answerIds) {
                const res = await invokeSpace('spaces:votePoll', {
                    orgId: org.id, spaceId: space.id, messageId: message.id, answerId, action: 'add',
                })
                updated = res.message
            }
            if (updated) updateStreamMessage(org.id, space.id, updated)
        } catch (err) {
            updateStreamMessage(org.id, space.id, message)
            toast(err instanceof Error ? err.message : 'Could not vote', 'error')
        }
    }

    const removePollVote = async (message: spaces.Message) => {
        if (!message.poll) return
        const mine = myPollVotes(message.poll, org.memberId)
        if (mine.length === 0) return
        let optimistic = message.poll
        for (const answerId of mine) {
            optimistic = applyPollVote(optimistic, { answerId, memberId: org.memberId, action: 'removed' })
        }
        updateStreamMessage(org.id, space.id, { ...message, poll: optimistic })
        try {
            let updated: spaces.Message | undefined
            for (const answerId of mine) {
                const res = await invokeSpace('spaces:votePoll', {
                    orgId: org.id, spaceId: space.id, messageId: message.id, answerId, action: 'remove',
                })
                updated = res.message
            }
            if (updated) updateStreamMessage(org.id, space.id, updated)
        } catch (err) {
            updateStreamMessage(org.id, space.id, message)
            toast(err instanceof Error ? err.message : 'Could not remove the vote', 'error')
        }
    }

    const endPoll = async (message: spaces.Message) => {
        if (!window.confirm('End this poll now? Voting stops immediately.')) return
        try {
            const { message: updated } = await invokeSpace('spaces:endPoll', {
                orgId: org.id, spaceId: space.id, messageId: message.id,
            })
            updateStreamMessage(org.id, space.id, updated)
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not end the poll', 'error')
        }
    }

    // Toggle: add when the viewer isn't in the group yet, remove when they are.
    // Optimistic — the chip moves the instant it's clicked; the org's answer
    // replaces it right behind, and a failure puts the old state back.
    const toggleReaction = async (message: spaces.Message, emoji: string) => {
        const mine = (message.reactions ?? []).find((g) => g.emoji === emoji)?.memberIds.includes(org.memberId)
        const action = mine ? 'remove' : 'add'
        updateStreamMessage(org.id, space.id, {
            ...message,
            reactions: applyReaction(message.reactions, { emoji, memberId: org.memberId, action: action === 'add' ? 'added' : 'removed' }),
        })
        try {
            const { message: updated } = await invokeSpace('spaces:reactToMessage', {
                orgId: org.id, spaceId: space.id, messageId: message.id, emoji, action,
            })
            updateStreamMessage(org.id, space.id, updated)
            analytics.spacesReactionToggled({ action })
        } catch (err) {
            updateStreamMessage(org.id, space.id, message)
            toast(err instanceof Error ? err.message : 'Could not react', 'error')
        }
    }

    // Optimistic rewrite, same shape as reactions: the new body renders on
    // save; the org's answer (or a failure revert) reconciles right behind.
    const editMessage = async (message: spaces.Message, body: string) => {
        updateStreamMessage(org.id, space.id, { ...message, body, editedAt: new Date().toISOString() })
        try {
            const { message: updated } = await invokeSpace('spaces:editMessage', {
                orgId: org.id, spaceId: space.id, messageId: message.id, body,
            })
            updateStreamMessage(org.id, space.id, updated)
        } catch (err) {
            updateStreamMessage(org.id, space.id, message)
            toast(err instanceof Error ? err.message : 'Could not edit', 'error')
        }
    }

    const deleteMessage = async (message: spaces.Message) => {
        if (!window.confirm('Delete this message? This cannot be undone.')) return
        try {
            const { message: deleted } = await invokeSpace('spaces:deleteMessage', {
                orgId: org.id, spaceId: space.id, messageId: message.id,
            })
            updateStreamMessage(org.id, space.id, deleted)
            analytics.spacesMessageDeleted()
        } catch (err) {
            toast(err instanceof Error ? err.message : 'Could not delete', 'error')
        }
    }

    // Long histories: render only the tail — every message is markdown through
    // Streamdown, so an uncapped list makes the first paint crawl. "Show
    // earlier" just lifts the cap; the messages are already in memory.
    const streamMessages = stream.messages
    const [renderCap, setRenderCap] = useState(FIRST_PAINT_CAP)
    useEffect(() => setRenderCap(FIRST_PAINT_CAP), [memoryKey])
    // The short tail is on screen — widen to the full window right after, as
    // a TRANSITION: React time-slices the ~70 extra markdown rows instead of
    // blocking input for one long commit. The rows prepend above the
    // viewport; the tail pin below keeps the bottom in view, so the reader
    // never sees the reflow.
    useEffect(() => {
        if (!stream.ready) return
        const raf = requestAnimationFrame(() => {
            startTransition(() => setRenderCap((c) => Math.max(c, RENDER_CAP)))
        })
        return () => cancelAnimationFrame(raf)
    }, [stream.ready, memoryKey])
    // A detached window renders whole: forward pages append at the NEWER
    // end, and the cap trims the OLDEST rows — the ones above the viewport,
    // which would take the viewport with them. Re-attaching keeps that
    // (adjust-on-change): the cap catches up to the corpus in the same
    // render, so no row vanishes the moment the head lands.
    const [wasDetached, setWasDetached] = useState(detached)
    if (detached !== wasDetached) {
        setWasDetached(detached)
        if (!detached) setRenderCap((c) => Math.max(c, streamMessages.length + 10))
    }
    const hiddenCount = detached ? 0 : Math.max(0, streamMessages.length - renderCap)
    const arrivingIds = useLiveArrivals(streamMessages, memoryKey, stream.ready, detached, org.memberId)
    const visibleMessages = hiddenCount > 0 ? streamMessages.slice(hiddenCount) : streamMessages

    // "Earlier" is one gesture with two gears: locally-hidden rows reveal
    // instantly (the render cap), and once local rows run out the page below
    // the loaded window is fetched (the server sends only the newest page).
    // Either way the pre-action scroll geometry is restored — no jump.
    const pendingRestoreRef = useRef<{ height: number; top: number; oldest?: number } | null>(null)
    const loadEarlier = () => {
        const el = scrollRef.current
        if (!el || pendingRestoreRef.current) return
        if (hiddenCount > 0) {
            pendingRestoreRef.current = { height: el.scrollHeight, top: el.scrollTop }
            setRenderCap((c) => c + 200)
        } else if (stream.hasMore && !stream.loadingOlder) {
            const oldest = stream.messages.find((m) => !m.pending && !m.failed)?.offset
            if (oldest === undefined) return
            pendingRestoreRef.current = { height: el.scrollHeight, top: el.scrollTop, oldest }
            // The fetched page must also render: lift the cap along with it.
            setRenderCap((c) => c + 200)
            void loadOlderStreamMessages(org.id, space.id)
        }
    }
    // A reveal restores immediately — the rows are local.
    useLayoutEffect(() => {
        const el = scrollRef.current
        const pending = pendingRestoreRef.current
        if (!el || !pending || pending.oldest !== undefined) return
        el.scrollTop = el.scrollHeight - pending.height + pending.top
        lastScrollTopRef.current = el.scrollTop
        pendingRestoreRef.current = null
    }, [renderCap])
    // A fetch restores once the older page actually prepended.
    useLayoutEffect(() => {
        const el = scrollRef.current
        const pending = pendingRestoreRef.current
        if (!el || !pending || pending.oldest === undefined) return
        const oldestNow = stream.messages.find((m) => !m.pending && !m.failed)?.offset
        if (oldestNow !== undefined && oldestNow < pending.oldest) {
            el.scrollTop = el.scrollHeight - pending.height + pending.top
            lastScrollTopRef.current = el.scrollTop
            pendingRestoreRef.current = null
        } else if (!stream.loadingOlder) {
            // Settled without a prepend (failed, or raced empty).
            pendingRestoreRef.current = null
        }
    }, [stream.messages, stream.loadingOlder])

    // Jump-to-message (search, pinned, saved, Activity, a link): consume the
    // pending jump once visible, render the WHOLE loaded window, then scroll
    // + flash. The landing position counts as a reader scroll (tail pin lets
    // go). The full window first, even when the row is already in the short
    // first-paint tail: the deferred lift above would otherwise prepend the
    // rest a frame after the landing, and with the tail pin released nothing
    // compensates — the viewport is left near the top of the window.
    // A row the loaded window lacks is fetched ONCE, around its offset (the
    // store swaps the window; this effect lands on it when it re-runs); a
    // window that still lacks it after that is a real miss — give up.
    const [jump, setJump] = useState<{ anchor: JumpAnchor; sought: boolean; settled: boolean } | null>(null)
    useEffect(() => {
        if (!visible) return
        const attempt = () => {
            const anchor = consumeJump(STREAM_READ_KEY)
            if (anchor) setJump({ anchor, sought: false, settled: false })
        }
        attempt()
        return subscribeJump(attempt)
    }, [visible])
    useLayoutEffect(() => {
        if (!jump) return
        const el = scrollRef.current
        if (!el) return
        // Rows still hidden by the cap: lift it and retry on the next commit.
        if (hiddenCount > 0) {
            setRenderCap(streamMessages.length + 10)
            return
        }
        if (scrollToMessage(el, jump.anchor.messageId)) {
            lastScrollTopRef.current = el.scrollTop
            setJump(null)
            return
        }
        if (!stream.ready) return
        if (jump.settled) {
            // The org sent the window around it and the row still isn't
            // rendered: deleted (no tombstone without a thread), or not a root.
            if (streamMessages.some((m) => m.id === jump.anchor.messageId)) toast('That message is no longer here', 'info')
            setJump(null)
            return
        }
        if (jump.sought) return
        setJump({ ...jump, sought: true })
        const { messageId } = jump.anchor
        void (async () => {
            try {
                await loadStreamAround(org.id, space.id, await resolveJumpOffset(org.id, space.id, jump.anchor))
            } catch (err) {
                toast(jumpFailureMessage(err), 'info')
                setJump((j) => (j?.anchor.messageId === messageId ? null : j))
                return
            }
            setJump((j) => (j?.anchor.messageId === messageId ? { ...j, settled: true } : j))
        })()
    }, [jump, hiddenCount, stream.ready, streamMessages, org.id, space.id])

    // Jump-to-unread: the stream always opens at the bottom, so when the New
    // line sits above the fold a pill at the top scrolls to it. Dismissed by
    // use; re-arms whenever the divider re-arms (adjust-on-change).
    const [newJumpNonce, setNewJumpNonce] = useState(0)
    const [newJumped, setNewJumped] = useState(false)
    const [lastNewSince, setLastNewSince] = useState(newSince)
    if (newSince !== lastNewSince) {
        setLastNewSince(newSince)
        setNewJumped(false)
    }
    const newCount = newSince
        ? stream.messages.filter((m) => !m.deletedAt && !m.pending && !m.failed && m.offset > newSince && m.author.memberId !== org.memberId).length
        : 0
    const jumpToNew = () => {
        setRenderCap((c) => Math.max(c, stream.messages.length + 10))
        setNewJumped(true)
        setNewJumpNonce((n) => n + 1)
    }
    useLayoutEffect(() => {
        if (newJumpNonce === 0) return
        const el = scrollRef.current
        if (!el) return
        const divider = el.querySelector<HTMLElement>('[data-new-divider]')
        if (divider) {
            divider.scrollIntoView({ block: 'center' })
            lastScrollTopRef.current = el.scrollTop
        }
    }, [newJumpNonce])

    // The bottom anchor is not one-shot: message bodies keep growing after
    // first layout (lazy images have no reserved height, code highlighting and
    // mermaid render async), and every late growth ABOVE the viewport shoves a
    // one-time anchor to a random middle point. While the reader is following
    // the tail (hasn't scrolled up), any content-size change re-pins the
    // bottom; the moment they scroll away, the pin lets go.
    const contentRef = useRef<HTMLDivElement | null>(null)
    useEffect(() => {
        const el = scrollRef.current
        const content = contentRef.current
        if (!el || !content) return
        const ro = new ResizeObserver(() => {
            if (lastScrollTopRef.current === null && !pendingRestoreRef.current && !detachedRef.current) {
                el.scrollTop = el.scrollHeight
            }
        })
        ro.observe(content)
        return () => ro.disconnect()
    }, [])

    // Render: day dividers, compaction, the New line, thread rows.
    const rows: ReactNode[] = []
    let prev: spaces.Message | undefined
    let prevDay = ''
    let newShown = false
    let messageRows = 0
    // Join and leave lines (2026-09-29): each drawn before the first message
    // after it, the newest after the last. Lines under rows the render cap
    // hides stay hidden with them. A DM's membership is fixed, so it has none.
    const lineFloor = hiddenCount > 0 ? streamMessages[hiddenCount - 1]!.offset : 0
    const lines = space.kind === 'direct' ? [] : stream.events.filter((e) => e.offset > lineFloor)
    let lineAt = 0
    // Inline cards (2026-12-05, "zulip-style inline view" in rowboat): a run
    // of messages in one conversation sits in one card under a header naming
    // it (the topic, else the root's first line) and its day, the way Zulip
    // draws a topic's messages. Plain messages outside any thread share a
    // card headed with the space's name in italics — Zulip's "general chat".
    // The header replaces the per-reply quote line and the day dividers;
    // a day turning inside a card draws a hairline there instead.
    let card: { conversation: string; key: string; header: ReactNode; rows: ReactNode[]; latest: boolean } | null = null
    const closeCard = () => {
        if (!card) return
        const conversation = card.conversation
        rows.push(
            <div key={`card:${card.key}`} className="spaces-inline-card"
                data-replying={writable && conversation === replyRoot ? '' : undefined} data-latest={card.latest ? '' : undefined}>
                {card.header}
                {card.rows}
                {/* Always there (2026-12-05, "reply link subtle and always
                    visible" in rowboat): the thread's Reply at the foot of its
                    latest card on screen, one per conversation as Zulip has one
                    reply target. The space's card has no one thread. */}
                {/* Not for the thread the box is already in (2026-12-07): its blue band says so. */}
                {writable && card.latest && card.conversation !== STREAM_CARD && conversation !== replyRoot && (
                    <div className="spaces-inline-card-foot">
                        <button type="button" onClick={() => replyInConversation(conversation)}
                            className="spaces-soft-pill inline-flex items-center gap-1.5 rounded-full px-3 py-1 text-xs font-medium text-foreground/80 hover:text-[var(--stream-link)]">
                            <MessageSquare className="size-3.5" aria-hidden />
                            Reply
                        </button>
                    </div>
                )}
            </div>,
        )
        card = null
    }
    const cardKeyOf = (m: spaces.Message): string =>
        m.threadRoot ?? ((m.replyCount ?? 0) > 0 || stream.topicsByRoot.has(m.id) ? m.id : STREAM_CARD)
    const openCard = (m: spaces.Message, conversation: string) => {
        const label = conversation === STREAM_CARD ? null : quoteFor(conversation).label
        card = {
            conversation,
            key: `${conversation}/${m.id}`,
            rows: [],
            latest: false,
            header: (
                <InlineCardHeader
                    label={label ?? (space.kind === 'direct' ? 'chat' : space.name)}
                    general={label === null}
                    day={formatDayLabel(m.postedAt)}
                    {...(label !== null ? { onClick: () => openConversation(conversation) } : {})}
                />
            ),
        }
    }
    const drawLinesBefore = (offset: number) => {
        while (lineAt < lines.length && lines[lineAt]!.offset < offset) {
            const line = lines[lineAt++]!
            closeCard()
            const day = dayKey(line.at)
            if (day !== prevDay) {
                rows.push(<DayDivider key={`day:${day}`} label={formatDayLabel(line.at)} />)
                prevDay = day
            }
            rows.push(<MembershipLine key={`line:${line.offset}`} event={line.event} at={line.at} names={memberNames} />)
            prev = undefined
        }
    }
    if (hiddenCount > 0 || stream.hasMore) {
        rows.push(
            <div key="earlier" className="flex justify-center py-2">
                <button
                    type="button"
                    onClick={loadEarlier}
                    disabled={stream.loadingOlder}
                    className="rounded-md border border-border bg-background px-2.5 py-1 text-xs text-muted-foreground hover:border-foreground/30 hover:text-foreground disabled:opacity-60"
                >
                    {stream.loadingOlder
                        ? 'Loading earlier messages…'
                        : hiddenCount > 0
                          ? `Show earlier messages (${hiddenCount} more)`
                          : 'Load earlier messages'}
                </button>
            </div>,
        )
    }
    // Each conversation's last message on screen: its card carries the Reply.
    const lastOfConversation = new Map<string, string>()
    if (inline) for (const m of visibleMessages) {
        if (m.deletedAt && !((m.replyCount ?? 0) > 0)) continue
        lastOfConversation.set(cardKeyOf(m), m.id)
    }
    // Each thread's last message on screen: the agents at work in it show under it (2026-12-07).
    const lastOfThread = new Map<string, string>()
    for (const m of visibleMessages) {
        if (m.deletedAt && !((m.replyCount ?? 0) > 0)) continue
        lastOfThread.set(m.threadRoot ?? m.id, m.id)
    }
    visibleMessages.forEach((message) => {
        drawLinesBefore(message.offset)
        // Deleted messages disappear — unless a thread grew from one, which
        // keeps a tombstone row so the thread stays reachable (inline: so the
        // replies quoting it have somewhere to land).
        const thread = inline ? null : threadRowFor(message)
        if (message.deletedAt && !thread && !(inline && (message.replyCount ?? 0) > 0)) return
        if (unfollowed.has(message.threadRoot ?? message.id)) return
        const day = dayKey(message.postedAt)
        if (!newShown && newSince && message.offset > newSince && message.author.memberId !== org.memberId) {
            closeCard()
            rows.push(<NewDivider key="new" fading={newFading} />)
            newShown = true
            prev = undefined
        }
        if (inline) {
            const conversation = cardKeyOf(message)
            if (card && card.conversation !== conversation) closeCard()
            if (!card) {
                openCard(message, conversation)
                prev = undefined
            } else if (day !== prevDay) {
                card.rows.push(<CardDayLine key={`day:${day}`} label={formatDayLabel(message.postedAt)} />)
                prev = undefined
            }
            prevDay = day
        } else if (day !== prevDay) {
            rows.push(<DayDivider key={`day:${day}`} label={formatDayLabel(message.postedAt)} />)
            prevDay = day
            prev = undefined
        }
        // Inline (2026-10-25): a run continues only within one thread (or the
        // stream); the card (2026-12-05) already breaks on a switch of thread.
        const continuation = prev?.threadRoot === message.threadRoot && isContinuation(prev, message)
        ;(card ? card.rows : rows).push(
            <MessageRow
                orgId={org.id}
                visible={visible}
                key={message.id}
                message={message}
                memberNames={memberNames}
                spaceNames={spaceNames}
                continuation={continuation}
                thread={thread}
                inline={inline}
                timeAside={inline}
                threadOpen={!!thread && thread.rootMessageId === openThreadId}
                arriving={arrivingIds.has(message.id)}
                selfMemberId={org.memberId}
                onOpenThread={onOpenThread}
                onPrefetchThread={(id) => prefetchThread(org.id, space.id, id)}
                onOpenAgentChat={onOpenSession ? (id) => void openAgentChat(id) : undefined}
                onOpenResponseChat={onOpenSession ? openResponse : undefined}
                onStopAgent={(id) => void stopAgent(id)}
                onReplyInThread={replyInThread}
                onAskRowboat={askRowboat}
                onCopyLink={(m) => void copySpacesLink(messageUrl(org.address, space.id, m.id))}
                onReact={(m, emoji) => void toggleReaction(m, emoji)}
                onDelete={(m) => void deleteMessage(m)}
                onEdit={(m, body) => void editMessage(m, body)}
                onQuoteReply={quoteReply}
                onForward={setForwarding}
                onToggleSave={toggleSave}
                saved={savedIds.has(message.id)}
                onRetryFailed={retryFailed}
                onDiscardFailed={discardFailed}
                onVotePoll={(m, answerIds) => void votePoll(m, answerIds)}
                onRemovePollVote={(m) => void removePollVote(m)}
                onEndPoll={(m) => void endPoll(m)}
            />,
        )
        const threadRootId = message.threadRoot ?? message.id
        if (lastOfThread.get(threadRootId) === message.id) {
            ;(card ? card.rows : rows).push(<AgentActivity key={`at-work:${threadRootId}`} threadRootId={threadRootId} />)
        }
        if (card && lastOfConversation.get(card.conversation) === message.id) card.latest = true
        messageRows++
        prev = message
    })
    drawLinesBefore(Infinity)
    closeCard()

    const typingNames = (presence.typing.get('') ?? []).map((id) => memberNames.get(id) ?? id)

    return (
        <section className="flex-1 min-w-0 min-h-0 flex flex-col">
            {showHeader && <div className="spaces-pane-header flex items-center gap-2.5 shrink-0 border-b border-border">
                <span className="text-[15px] font-semibold">Messages</span>
                <span className="flex-1" />
                {stream.error && <span className="text-xs text-destructive truncate" title={stream.error}>messages unavailable</span>}
                {onClose && (
                    <button
                        type="button"
                        title="Close the chat — the file takes the width"
                        aria-label="Close chat"
                        onClick={onClose}
                        className="inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-accent hover:text-foreground"
                    >
                        <X className="size-3.5" />
                    </button>
                )}
            </div>}
            <div className="relative flex-1 min-h-0 flex flex-col">
            <div
                ref={scrollRef}
                className="flex-1 min-h-0 spaces-message-list overflow-y-auto pb-1"
                onWheel={() => {
                    userScrollAtRef.current = performance.now()
                }}
                onTouchMove={() => {
                    userScrollAtRef.current = performance.now()
                }}
                onPointerDown={() => {
                    pointerDownRef.current = true
                }}
                onScroll={(e) => {
                    const el = e.currentTarget
                    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
                    const userScroll = pointerDownRef.current || performance.now() - userScrollAtRef.current < 250
                    setAwayFromBottom(fromBottom > 200)
                    if (detached) {
                        // The window's bottom is not the tail: every position
                        // is the reader's own, and the bottom edge pages forward.
                        lastScrollTopRef.current = el.scrollTop
                        if (fromBottom < 80) void loadNewerStreamMessages(org.id, space.id)
                    } else if (fromBottom < 8) {
                        // At the bottom = "follow the tail" — and everything
                        // settled so far counts as seen.
                        for (let i = stream.messages.length - 1; i >= 0; i--) {
                            const m = stream.messages[i]!
                            if (m.pending || m.failed) continue
                            lastSeenOffsetRef.current = Math.max(lastSeenOffsetRef.current, m.offset)
                            break
                        }
                        lastScrollTopRef.current = null
                    } else if (userScroll || lastScrollTopRef.current !== null) {
                        lastScrollTopRef.current = el.scrollTop
                    } else if (!pendingRestoreRef.current) {
                        // A scroll the reader didn't make, while following the
                        // tail — anchoring's compensation for a late layout.
                        // Re-pin the bottom; never let it unfollow.
                        el.scrollTop = el.scrollHeight
                    }
                    // No auto-backfill off the first short-tail frame: on a tall
                    // viewport its initial bottom pin can land under the 80px
                    // line and this would fire before the cap lifts to the full
                    // window — wait for that lift instead.
                    if (el.scrollTop < 80 && renderCap >= RENDER_CAP) loadEarlier()
                }}
            >
                {/* One measurable child — the tail pin observes its size. */}
                <div ref={contentRef}>
                {(!stream.ready || snapping) && <StreamSkeleton />}
                {stream.ready && !snapping && messageRows === 0 && space.kind === 'shared' && !space.archived && (
                    <EmptySpaceStart orgId={org.id} space={space} onAddPeople={onAddPeople} onOpenFiles={onOpenFiles} />
                )}
                {stream.ready && !snapping && messageRows === 0 && !(space.kind === 'shared' && !space.archived) && (
                    <div className="px-2 py-6 text-sm text-muted-foreground">
                        {space.kind === 'direct' && (space.participants ?? []).length === 1
                            ? `Your notes to self — drafts, links, files for later. Only you can see this${LOCAL_RUNTIME ? ', and @rowboat works here too' : ''}.`
                            : space.kind === 'direct'
                                ? `Private to the two of you — say hello${LOCAL_RUNTIME ? ', or @rowboat to ask your agent' : ''}.`
                                : `Nothing here yet — say hello${LOCAL_RUNTIME ? ', or @rowboat to ask your agent' : ''}.`}
                    </div>
                )}
                {rows}
                <TypingIndicator names={typingNames} />
                <div ref={bottomRef} />
                </div>
            </div>
            {hasNewLine && newCount > 0 && !newJumped && (
                <button
                    type="button"
                    onClick={jumpToNew}
                    className="absolute top-2 left-1/2 z-20 inline-flex -translate-x-1/2 animate-in fade-in slide-in-from-top-2 items-center gap-1.5 rounded-full border border-warning/40 bg-background/95 px-3 py-1 text-xs font-medium text-warning shadow-md hover:bg-accent"
                >
                    <ArrowUp className="size-3" />
                    {newCount} new — jump to unread
                </button>
            )}
            {detached ? (
                // Detached: the tail is not in the window at all — the pill
                // fetches it, with what arrived since the landing when known.
                <button
                    type="button"
                    onClick={() => void snapToLatest()}
                    disabled={snapping}
                    className="absolute bottom-3 left-1/2 z-20 inline-flex -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2 items-center gap-1.5 rounded-full border-none bg-raised px-3 py-1 text-xs font-medium shadow-[var(--rowboat-shadow-soft)] hover:bg-accent disabled:opacity-60"
                >
                    {stream.newerSince ? `Jump to latest · ${stream.newerSince} new` : 'Jump to latest'}
                    <ArrowDown className="size-3" />
                </button>
            ) : awayFromBottom && (() => {
                const unseen = streamMessages.filter(
                    (m) => m.offset > lastSeenOffsetRef.current && !m.pending && !m.failed && m.author.memberId !== org.memberId,
                ).length
                return (
                    <button
                        type="button"
                        onClick={scrollToBottom}
                        className="absolute bottom-3 left-1/2 z-20 inline-flex -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2 items-center gap-1.5 rounded-full border-none bg-raised px-3 py-1 text-xs font-medium shadow-[var(--rowboat-shadow-soft)] hover:bg-accent"
                    >
                        {unseen > 0 ? `${unseen} new ${unseen === 1 ? 'message' : 'messages'}` : 'Latest'}
                        <ArrowDown className="size-3" />
                    </button>
                )
            })()}
            </div>
            {writable && forwarding && (
                <ForwardDialog org={org} space={space} message={forwarding} memberNames={memberNames} onClose={() => setForwarding(null)} />
            )}
            {writable && <PollDialogHost openRef={openPollRef} onSubmit={createPoll} />}
            {picking && (
                <ThreadPickerDialog
                    candidates={collectRouteCandidates(org.id, space.id, stream, memberNames, spaceNames)}
                    onPick={(rootMessageId) => {
                        setPicking(false)
                        moveDraftToThread(rootMessageId)
                    }}
                    onClose={() => setPicking(false)}
                />
            )}
            <FindBanner orgId={org.id} spaceId={space.id} pane={{ pane: 'stream' }} nav={{ openThread: onOpenThread, openStream: () => {} }} />
            {verdict && (
                <AutoBanner
                    // Verdict first, then one confirm, then the one alternative
                    // that matters: the closest thread by name when Jev gave it
                    // real probability, a picker only when it gave none.
                    message={verdict.reason === 'new-message'
                        ? 'Auto: new message.'
                        : verdict.reason === 'no-candidates'
                          ? 'Auto: nothing here to reply to yet.'
                          : 'Auto: probably a new message.'}
                    hint="Send again to post it."
                    actions={[
                        { label: 'Post to the stream', onClick: confirmStreamPost },
                        ...(verdict.runnerUp
                            ? [{ label: `Reply in "${shortLabel(verdict.runnerUp.label)}" instead`, onClick: () => moveDraftToThread(verdict.runnerUp!.threadRootId) }]
                            : verdict.reason !== 'no-candidates'
                              ? [{ label: 'Pick a thread', onClick: () => setPicking(true) }]
                              : []),
                    ]}
                    onDismiss={() => setVerdict(null)}
                    dismissTitle="Hide this; the next send asks Auto again"
                    chips={tagChips}
                />
            )}
            {writable && replyRoot !== undefined && (
                // The box takes on the conversation's card (2026-12-05): the
                // header the card wears in the stream sits on the box, which
                // joins it below (spaces.css), so you type at the card's foot.
                <div className="spaces-reply-header flex items-center gap-2 text-xs text-muted-foreground">
                    <CornerDownRight className="size-3.5 shrink-0" aria-hidden />
                    <span className={cn('min-w-0 truncate text-[14px] font-semibold text-foreground', !(targetOffscreen && targetLast) && 'flex-1')}><span className="sr-only">Replying to </span>{replyingTo ? replyingTo.label : quoteFor(replyRoot).label}</span>
                    {targetOffscreen && targetLast && (
                        <button type="button" title="Go to the thread's latest message"
                            onClick={() => requestJump({ topicId: STREAM_READ_KEY, messageId: targetLast.id, offset: targetLast.offset })}
                            className="spaces-reply-jump flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-0.5 text-left hover:bg-background/70">
                            <span className="min-w-0 truncate">
                                <span className="font-medium text-foreground/80">{memberNames.get(targetLast.author.memberId) ?? targetLast.author.memberId}:</span>{' '}
                                {resolveMentions(threadLabelOf(targetLast.body), memberNames, spaceNames)}
                            </span>
                            <ArrowUp className="size-3.5 shrink-0" aria-hidden />
                        </button>
                    )}
                    {followUp && !draftMentions && (
                        <span role="status" className="flex shrink-0 items-center gap-1">
                            <span aria-hidden className="text-muted-foreground/60">·</span>
                            {peopleOnly ? (
                                <>
                                    <span>To people only</span>
                                    <button type="button" className="text-foreground hover:underline" onClick={() => setPeopleOnly(false)}>
                                        Include {followUp.displayName}
                                    </button>
                                </>
                            ) : (
                                <>
                                    <span>to <span className="font-medium text-foreground">{followUp.displayName}</span></span>
                                    <button
                                        type="button"
                                        aria-label={`Send to people only, not ${followUp.displayName}`}
                                        title="Send to people only"
                                        className="rounded p-0.5 hover:bg-background hover:text-foreground"
                                        onClick={() => setPeopleOnly(true)}
                                    >
                                        <X className="size-3" />
                                    </button>
                                </>
                            )}
                            <span aria-hidden className="ml-1 h-3 w-px bg-border" />
                        </span>
                    )}
                    {replyingTo ? (
                        <button type="button" aria-label="Cancel reply" className="shrink-0 rounded p-0.5 hover:bg-background hover:text-foreground" onClick={cancelReply}>
                            <X className="size-3.5" />
                        </button>
                    ) : (
                        <button type="button" className="shrink-0 text-foreground hover:underline" onClick={dismissImplicit}>
                            New message instead
                        </button>
                    )}
                </div>
            )}
            {writable ? <Composer
                {...(toStreamAgent && !peopleOnly ? { followUpAgentId: toStreamAgent.id } : {})}
                above={toStreamAgent && !draftMentions
                    ? <FollowUpLine verb="To" agentId={toStreamAgent.id} agentName={toStreamAgent.displayName} peopleOnly={peopleOnly} onPeopleOnly={setPeopleOnly} />
                    : undefined}
                // An inline reply goes into its thread, whose agents' last settings their carets show.
                {...(replyRoot !== undefined ? { threadRootId: replyRoot } : {})}
                // Spaces redesign (2026-10-21): the @rowboat hint moved to the composer's
                // Ask Rowboat chip, so the placeholder just names where you're writing.
                placeholder={replyRoot !== undefined
                    ? `Message ${shortLabel(replyingTo ? replyingTo.label : quoteFor(replyRoot).label)}`
                    : space.kind === 'direct'
                      ? (isSelfDirect(space, org.memberId) ? 'Note to self' : `Message ${memberNames.get(directAvatarId(space, org.memberId)) ?? 'them'}`)
                      : `Message #${space.name}`}
                busy={routing}
                focusNonce={focusNonce}
                draftKey={memoryKey}
                onSend={post}
                submit={submit}
                onDraftChange={(draft) => {
                    setCurrentDraft(draft)
                    setDraftMentions(mentionsAnyone(draft))
                    if (!draft) setLocked(null)
                    else setLocked((prev) => prev ?? { rootMessageId: implicitTo ?? null })
                    // An emptied box starts over: nothing declined any more.
                    if (!draft && declined.size > 0) setDeclined(new Set())
                }}
                onEscape={() => {
                    if (replyRoot !== undefined) {
                        cancelReply()
                        return true
                    }
                    if (!verdict) return false
                    setVerdict(null)
                    return true
                }}
                autoRoute={jev ? { mode: autoRouteMode, onToggle: toggleAutoRoute, onModeChange: setAutoRouteMode } : undefined}
                onSchedule={!LOCAL_RUNTIME ? undefined : async (body, at) => {
                    setVerdict(null)
                    await invokeSpace('spaces:schedule', {
                        orgId: org.id, spaceId: space.id, body, at: at.toISOString(), kind: 'message',
                    })
                    toast(`Scheduled — sends ${formatScheduleTime(at)}`, 'success')
                }}
                onCreatePoll={() => openPollRef.current?.()}
                onType={onType}
                seed={seed}
                commands={[
                    sessionCommand({
                        spaceId: space.id,
                        sessions: mySessions,
                        newLabel: (title) => `New session: ${title}`,
                        onNew: startSession,
                        onOpen: (session) => session.spaceId === space.id
                            ? onOpenThread(session.root.id)
                            : onOpenThreadIn?.(session.spaceId, session.root.id),
                    }),
                    {
                        name: 'invite',
                        hint: 'Copy an invite link to this space',
                        run: async () => {
                            try {
                                const result = await invokeSpace('spaces:createInvite', { orgId: org.id, spaceIds: [space.id] })
                                await navigator.clipboard.writeText(result.link)
                                analytics.spacesInviteLinkCopied()
                                toast('Invite link copied to clipboard', 'success')
                            } catch (err) {
                                toast(err instanceof Error ? err.message : 'Could not create an invite', 'error')
                            }
                        },
                    },
                    {
                        name: 'poll',
                        hint: 'Create a poll — pick answers, votes tally live',
                        run: () => openPollRef.current?.(),
                    },
                    ...(jev ? [{
                        // /find (2026-09-24): Jev picks the message or thread the
                        // words describe and the app lands there; the banner walks
                        // the rest. Anything short of a real match hands the query
                        // to the search bar rather than landing somewhere plausible.
                        // Listed only with a key, like the Auto pill.
                        name: 'find',
                        args: '<what you remember>',
                        hint: 'Jump to the message or thread you describe',
                        run: async (args: string) => {
                            const query = args.trim()
                            const finding = notify.loading(`Finding "${query}"`, AUTO_TOAST)
                            const res = await runFind({
                                orgId: org.id, spaceId: space.id, spaceName: space.name, query, memberNames, spaceNames,
                                nav: { openThread: onOpenThread, openStream: () => {} },
                            })
                            notify.dismiss(finding)
                            analytics.spacesFind({ outcome: res.outcome })
                            if (res.outcome === 'not-found') {
                                notify.info(`No match for "${query}"`, { ...AUTO_TOAST, action: { label: 'Open search', onClick: () => searchInstead(query) } })
                            } else if (res.outcome === 'no-key') {
                                // The key went away since the menu was built: a plain search, and the entry follows.
                                searchInstead(query)
                                refreshTypeSafeConfigured()
                            } else if (res.outcome === 'error') {
                                searchInstead(query)
                                notify.warning('Find could not decide, so this is a plain search', { ...AUTO_TOAST, description: res.error })
                            }
                        },
                    }] : []),
                    // Scheduled sends live on the desktop (core's scheduler), so the browser has no /remind.
                    ...(LOCAL_RUNTIME ? [{
                        name: 'remind',
                        args: '<when> <text>',
                        hint: 'Set a reminder — 20m, 2h, 9:30, tomorrow',
                        run: async (args: string) => {
                            const parsed = parseRemindArgs(args)
                            if (typeof parsed === 'string') {
                                toast(parsed, 'info')
                                return
                            }
                            try {
                                await invokeSpace('spaces:schedule', {
                                    orgId: org.id, spaceId: space.id, body: parsed.text, at: parsed.at.toISOString(), kind: 'reminder',
                                })
                                toast(`Reminder set for ${formatScheduleTime(parsed.at)}`, 'success')
                            } catch (err) {
                                toast(err instanceof Error ? err.message : 'Could not set the reminder', 'error')
                            }
                        },
                    }] : []),
                    {
                        name: 'read',
                        hint: 'Mark everything in this space read',
                        run: () => {
                            const state = getSpaceReadState(org.id, space.id)
                            markStreamRead(org.id, space.id, Math.max(state?.head ?? 0, newestSettledOffset()))
                            for (const [root, t] of state?.threads ?? []) if (t.following) markThreadRead(org.id, space.id, root, t.lastReplyOffset)
                            toast('Marked read', 'success')
                        },
                    },
                ]}
            /> : <JoinSpacePrompt />}
        </section>
    )
}
