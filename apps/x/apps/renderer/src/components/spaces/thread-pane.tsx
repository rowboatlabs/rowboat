import { invokeSpace } from '@/lib/spaces-invoke'
import { HuddleDoneLine, HuddleMoreLine, HuddleTaskCard } from '@/components/spaces/huddle-task-card'
import { isHuddleReady } from '@/lib/huddle-message'
import { huddleDoneIn, parseHuddleMore, parseHuddleTasks, withHuddleMore, type HuddleTaskItem } from '@/lib/huddle-tasks'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { useSpaceAccess, JoinSpacePrompt } from '@/lib/spaces-access'
import { startTransition, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Anchor, Archive, ArchiveRestore, ArrowLeft, CircleCheck, ArrowDown, ArrowUp, BellOff, ChevronsDownUp, ChevronsUpDown, BellRing, Check, Bot, FileText, Link as LinkIcon, LocateFixed, MessageSquareOff, MoreHorizontal, Maximize2, Minimize2, Paperclip, Pencil, Plus, ShieldAlert, Square, Tag, Unlink, X } from 'lucide-react'
import { THREAD_KIND_ICON } from '@/lib/spaces-thread-kind'
import type { spaces } from '@x/shared'
import { mentionsAnyone, messageUrl, THREAD_PAGE_WEB, threadLanding } from '@x/shared/dist/spaces.js'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { focusStreamAfterThread, replyBoxEscape } from '@/lib/spaces-thread-escape'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton, RowButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { ArtifactsSummary } from '@/components/spaces/artifacts'
import { AttachDocumentDialog } from '@/components/spaces/attach-document-dialog'
import { Composer, type AgentOptions } from '@/components/spaces/composer'
import { ForwardDialog } from '@/components/spaces/forward-dialog'
import { MemberName, MemberText } from '@/components/spaces/member-text'
import { MessageRow, NewDivider, TypingIndicator } from '@/components/spaces/message-row'
import { AgentActivity } from '@/components/spaces/invocation-lines'
import { useAgentsAtWork } from '@/hooks/use-message-invocations'
import type { ChatMessage, SpacePresence } from '@/hooks/use-space-chat'
import { buildPendingMessage, getThreadSnapshot, ingestTopic, putThreadSnapshot, removeTopicByRoot, updateStreamMessage, usePresenceSender } from '@/hooks/use-space-chat'
import { useTopicAgentPermissionWait } from '@/hooks/use-topic-agent-permission'
import { useSpaceAgentActivity } from '@/lib/spaces-agent-activity'
import { useSpaceLive, useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { threadEventAction } from '@/lib/spaces-thread-events'
import { subscribeComposeInsert } from '@/lib/spaces-compose'
import {
    clearStagedThreadDraft, peekStagedReply, releaseStagedThreadDraft, stageThreadDraft, subscribeStagedThreadDraft, threadDraftKey, useStagedThreadDraft,
} from '@/lib/spaces-thread-draft'
import { AUTO_TOAST, collectRouteCandidates, routeDraft, routeThreadLabel } from '@/lib/spaces-auto-route'
import { agentOptionsPayload, postStreamMessage } from '@/lib/spaces-post'
import { noteInvocations } from '@/hooks/use-space-invocations'
import { useFollowUpAgent } from '@/hooks/use-follow-up-agent'
import { FollowUpLine } from '@/components/spaces/follow-up-line'
import { getStreamState, jumpToLatest } from '@/hooks/use-space-chat'
import { AutoBanner } from '@/components/spaces/auto-banner'
import { FindBanner } from '@/components/spaces/find-banner'
// The Spaces toast queue has no renderer; sonner is what the person sees.
import { toast as notify } from '@/components/kit/toast'
import { artifactsForThread, isContinuation, isLongBody, mergeMessages, sessionArchiveLabel, threadLabelOf, threadTitleOf, withArchived } from '@/lib/spaces-conventions'
import { sessionCommand } from '@/components/spaces/session-command'
import { refreshMyThreads, sessionsOf, useMyThreads } from '@/lib/spaces-my-threads'
import { consumeJump, jumpFailureMessage, resolveJumpOffset, scrollToMessage, subscribeJump, type JumpAnchor } from '@/lib/spaces-jump'
import { PollDialogHost } from '@/components/spaces/poll-dialog'
import { postPoll } from '@/lib/spaces-poll'
import { attributionLabel, formatFeedTime, resolveMentions, shortId } from '@/lib/spaces-presentation'
import { formatScheduleTime, parseRemindArgs } from '@/lib/spaces-schedule'
import { getThreadFollowState, getThreadReadState, markThreadRead, noteThread, noteThreadFollowState, useReadStateVersion, type ThreadFollowState } from '@/lib/spaces-read-state'
import { maybeInvokeRowboat } from '@/lib/spaces-rowboat'
import { openResponseChat } from '@/lib/spaces-response-chat'
import { toast } from '@/components/kit/toast'
import * as analytics from '@/lib/analytics'
import { containsRowboatAddress } from '@/lib/spaces-mentions'
import { LoadingState, PaneHeader, Spinner } from '@/components/kit/page'
import { useConfirm } from '@/components/kit/use-confirm'
import { useMessageActions } from './use-message-actions'

// One flat thread (annotation model): the root on top, the artifacts it
// produced, the replies, a reply composer. A Discussion is the same pane with
// a topic annotation on it — a stated goal in the header and lifecycle
// actions in the menu. Replying never creates anything; giving the thread a
// goal is the one deliberate ceremony.

/** How long the New line lingers once the reader has caught up with it. */
const NEW_LINGER_MS = 5_000
/** Clear delay after the fade starts — must outlast the divider's duration-700. */
const NEW_FADE_MS = 800
// How far from an end before its jump arrow shows: past a small nudge, not a whole screen (2026-12-12).
const EDGE_JUMP_PX = 300
/**
 * The first frame mounts only the newest replies, as the stream does with its
 * first-paint cap: every body is markdown, and 60 long replies took ~0.75s to
 * open (2026-12-14, the follow-up in #1692). The rest mount right after.
 */
const FIRST_PAINT_REPLIES = 16

const EXPAND_LONG_KEY = 'spaces.thread.expandLong'

export function ThreadPane({
    org, space, rootMessageId, rootFromStream, topicFromStream, changeSets, entries, presence, memberNames,
    showBack, onBack, expanded = false, onToggleExpanded, onShowInChannel, onCloseColumn, onOpenFile, onOpenSession, onOpenThread, onOpenThreadIn, onOpenFiles, onFolding, visible = true, taskId,
}: {
    org: OrgWithSpaces
    space: spaces.Space
    /** The thread's identity — permanent, whether or not a topic annotates it. */
    rootMessageId: string
    /** The root as the stream already holds it — paints the parent card before the fetch lands. */
    rootFromStream: spaces.Message | undefined
    topicFromStream: spaces.Topic | undefined
    changeSets: spaces.ChangeSet[]
    entries: spaces.SpacesAssetEntry[]
    presence: SpacePresence
    memberNames: Map<string, string>
    showBack: boolean
    onBack: () => void
    expanded?: boolean
    onToggleExpanded?: () => void
    /**
     * Set when the channel is not beside the thread (the Threads list, a thread
     * opened on its own): shows the channel at the thread's root, the thread
     * staying open beside it (2026-12-17, "opening thread" in rowboat).
     */
    onShowInChannel?: () => void
    /** Set while a doc column sits beside the chat: closes the chat column, the doc takes the width. */
    onCloseColumn?: () => void
    /** Opens a file of this space by asset id (beside the thread, with a crumb back). */
    onOpenFile: (assetId: string) => void
    onOpenSession?: (sessionId: string) => void
    /** Opens another thread of this space (Auto's "try another thread" re-stages the reply there). */
    onOpenThread?: (rootMessageId: string) => void
    /** Opens a thread in any space of this org: /session jumps to sessions elsewhere (2026-11-05). */
    onOpenThreadIn?: (spaceId: string, rootMessageId: string) => void
    /** Whether the artifacts rail is showing; the summary line under the opener toggles it. */
    /** Opens the pane listing the files this thread changed, in place of the thread. */
    onOpenFiles: () => void
    /** Lets a parent (the rail) share the fold-busy state. */
    onFolding?: (busy: boolean) => void
    /** False while kept mounted but off screen (read mode, hidden Spaces view) — no presence, no read marks. */
    visible?: boolean
    /**
     * The task whose thread this is, when it is drawn under the task
     * (2026-12-01, "pods, org charts and tasks"): a reply is addressed to the
     * task and Harbor finds its thread, and the task's own card is left out,
     * since the task is what is above it.
     */
    taskId?: string
}) {
    const { confirm, dialog: confirmDialog } = useConfirm()
    const { member, writable } = useSpaceAccess()
    // The cached copy from the last open — plus any replies that streamed in
    // live while the pane was closed. Seeding paints the whole thread in the
    // first frame; the fetch below reconciles right behind it. A PARTIAL
    // snapshot (live replies grafted without a full fetch) paints too, but
    // doesn't count as loaded — earlier replies may still be missing.
    const [seeded] = useState(() => getThreadSnapshot(org.id, space.id, rootMessageId))
    // Standing alone, the header has no rule until the replies scroll under it (2026-12-11).
    const [scrolled, setScrolled] = useState(false)
    const [root, setRoot] = useState<spaces.Message | null>(rootFromStream ?? seeded?.root ?? null)
    const [topic, setTopic] = useState<spaces.Topic | null>(topicFromStream ?? seeded?.topic ?? null)
    const [messages, setMessages] = useState<ChatMessage[]>(seeded?.messages ?? [])
    const [loaded, setLoaded] = useState(!!seeded && !seeded.partial)
    const [hasMore, setHasMore] = useState(seeded?.hasMore ?? false)
    const [loadingOlder, setLoadingOlder] = useState(false)
    // DETACHED: a jump landed on a reply the newest page did not hold, and
    // the window is the page around it — newer replies exist above it. The
    // bottom pin is off, the bottom edge pages forward, live replies are
    // counted for the pill instead of merged, and a send snaps back first.
    // The ref is for the async continuations (refetches, pages in flight).
    const [hasMoreAfter, setHasMoreAfterState] = useState(false)
    const hasMoreAfterRef = useRef(false)
    const setDetached = (next: boolean) => {
        hasMoreAfterRef.current = next
        setHasMoreAfterState(next)
    }
    /** Replies above a detached window (the pill's count); null = more than a page — unknown. */
    const [newerCount, setNewerCount] = useState<number | null>(0)
    const loadingNewerRef = useRef(false)
    /** Bumped whenever a page REPLACES the window: a page fetched for the window that left must not merge into the new one. */
    const windowGenRef = useRef(0)
    // The deepest (oldest) offset any fetch has reached — a refetch of the
    // newest page must not reset hasMore after the reader paged further back.
    // Starts at the cache's depth: hasMore above describes exactly that.
    const oldestLoadedRef = useRef<number | null>(seeded?.messages[0]?.offset ?? null)
    const [folding, setFolding] = useState(false)
    const scrollRef = useRef<HTMLDivElement | null>(null)
    /** The list's one measurable child — the tail pin observes its size. */
    const contentRef = useRef<HTMLDivElement | null>(null)
    /** null = following the tail; a number = where the reader parked (kept across hide/show). */
    const parkedTopRef = useRef<number | null>(null)
    // False for the first frame that has replies: only the newest
    // FIRST_PAINT_REPLIES rows mount. Then the rest mount as a TRANSITION, so
    // React time-slices them instead of blocking input. They prepend above the
    // viewport and the tail pin keeps the bottom in view. The pane is keyed by
    // its thread, so a new thread starts capped again.
    const [allReplies, setAllReplies] = useState(false)
    const hasReplies = messages.length > 0
    useEffect(() => {
        if (allReplies || !hasReplies) return
        const raf = requestAnimationFrame(() => startTransition(() => setAllReplies(true)))
        return () => cancelAnimationFrame(raf)
    }, [allReplies, hasReplies])
    /** Composer prefill (quote-reply, mention-from-profile); a new nonce re-applies it. */
    const [seed, setSeed] = useState<{ text: string; nonce: number; append?: boolean } | null>(null)
    const { onType } = usePresenceSender(org.id, space.id, rootMessageId, visible && member)
    // The plain-text faces (quotes, titles, copies) name a space token by its current name.
    const spaceNames = useSpaceNames(org.id)

    // The profile popover's "Mention" lands in whichever composer is visible.
    useEffect(() => {
        if (!visible) return
        return subscribeComposeInsert((insert) => setSeed({ text: insert.text, nonce: Date.now(), append: true }))
    }, [visible])
    // Auto (Preview) staged a reply for THIS thread while the pane was already
    // up: seed it in. A pane mounting fresh reads it off the stored draft.
    const draftKey = threadDraftKey(org.id, space.id, rootMessageId)
    useEffect(() => {
        return subscribeStagedThreadDraft((staged) => {
            if (staged.draftKey === draftKey) setSeed({ text: staged.text, nonce: Date.now(), append: true })
        })
    }, [draftKey])

    // The banner above the composer while a routed reply is staged here: the
    // corrections. Each reads the reply as it stands now (edits included) off
    // the composer's stored draft, and taking it back seeds the editor with
    // whatever was drafted here before.
    const staged = useStagedThreadDraft(draftKey)
    const [correcting, setCorrecting] = useState(false)
    const takeBack = () => {
        const released = releaseStagedThreadDraft(draftKey)
        setSeed({ text: released?.before ?? '', nonce: Date.now() })
        return released
    }
    const postToStreamInstead = async () => {
        if (correcting) return
        const text = peekStagedReply(draftKey)
        if (!text) {
            clearStagedThreadDraft(draftKey)
            return
        }
        setCorrecting(true)
        try {
            // A detached stream window has no tail for the row to land on.
            if (getStreamState(org.id, space.id).hasMoreAfter) await jumpToLatest(org.id, space.id)
        } catch (err) {
            notify.error('Could not reach the stream', { ...AUTO_TOAST, description: err instanceof Error ? err.message : 'Try again' })
            setCorrecting(false)
            return
        }
        takeBack()
        postStreamMessage(org, space, text)
        setCorrecting(false)
        notify.success('Posted to the stream', AUTO_TOAST)
        onBack()
    }
    const tryAnotherThread = async () => {
        if (!staged || correcting) return
        const text = peekStagedReply(draftKey)
        if (!text) {
            clearStagedThreadDraft(draftKey)
            return
        }
        const rejected = [...staged.rejected, rootMessageId]
        const candidates = collectRouteCandidates(org.id, space.id, getStreamState(org.id, space.id), memberNames, spaceNames)
            .filter((c) => !rejected.includes(c.rootMessageId))
        if (candidates.length === 0) {
            notify.info('No other thread to try', { ...AUTO_TOAST, description: 'Send it here, or post it to the stream instead.' })
            return
        }
        setCorrecting(true)
        try {
            const authorName = memberNames.get(org.memberId)
            const outcome = await routeDraft({ spaceName: space.name, draft: text, ...(authorName ? { authorName } : {}), candidates })
            if (outcome.destination === 'thread' && outcome.threadRootId) {
                const next = outcome.threadRootId
                takeBack()
                stageThreadDraft(org.id, space.id, next, text, { rejected })
                notify.info(`Auto picked “${routeThreadLabel(org.id, space.id, next, memberNames, spaceNames)}” instead`, AUTO_TOAST)
                onOpenThread?.(next)
                return
            }
            // Nothing else fits: no surprise post. The banner stays for the
            // person to send here or post to the stream.
            notify.info(outcome.reason === 'error' ? `Auto could not decide: ${outcome.error}` : 'No other thread fits', {
                ...AUTO_TOAST,
                description: 'Send it here, or post it to the stream instead.',
            })
        } finally {
            setCorrecting(false)
        }
    }
    const keepAsDraft = () => clearStagedThreadDraft(draftKey)
    // A ref, not an effect dep: visibility flips must not refetch the thread.
    const visibleRef = useRef(visible)
    visibleRef.current = visible

    // Esc goes back to Messages, and the focus with it (2026-12-22,
    // plans/thread-escape-close.md). Not from a field (typing must keep its Esc
    // semantics — the Reply box has its own, below), and not when an overlay
    // already claimed the key (Radix prevents default on those).
    const closeByEscape = () => {
        onBack()
        focusStreamAfterThread(rootMessageId)
    }
    const closeByEscapeRef = useRef(closeByEscape)
    useEffect(() => { closeByEscapeRef.current = closeByEscape })
    useEffect(() => {
        if (!visible) return
        const onKey = (e: KeyboardEvent) => {
            if (e.key !== 'Escape' || e.defaultPrevented) return
            const t = e.target as HTMLElement | null
            if (t?.closest('input, textarea, [contenteditable="true"], [role="dialog"], [role="menu"]')) return
            // An open edit in this thread is never thrown away by closing it:
            // focus left on its row after Edit from a menu (#1773) sent this
            // Escape to the pane, which closed and lost the edit (QA).
            if (scrollRef.current?.querySelector('.space-composer-edit')) return
            closeByEscapeRef.current()
        }
        window.addEventListener('keydown', onKey)
        return () => window.removeEventListener('keydown', onKey)
    }, [visible])
    // The Reply box's draft, for its Escape: empty closes the pane, a draft
    // only lets go of the focus so it can't vanish by a stray key.
    const replyDraftRef = useRef('')

    // Marks are offsets now (org-owned); only a followed thread has one, and 0 = no line.
    const armedMark = (): number | null => {
        const t = getThreadReadState(org.id, space.id, rootMessageId)
        return t?.following && t.readOffset > 0 ? t.readOffset : null
    }
    const newestOffset = (list: ChatMessage[], fallback: number): number =>
        list.reduce((max, m) => (!m.pending && !m.failed && m.offset > max ? m.offset : max), fallback)
    const [newSince, setNewSince] = useState<number | null>(armedMark)
    const [newFading, setNewFading] = useState(false)
    // Each return to the thread re-arms the line at the catch-up point: the
    // read mark as it stood while hidden. Declared BEFORE the visible
    // mark-read effect below — same flip, and the snapshot must win the race.
    const newArmedVisibleRef = useRef(visible)
    useEffect(() => {
        const was = newArmedVisibleRef.current
        newArmedVisibleRef.current = visible
        if (!visible || was) return
        setNewFading(false)
        setNewSince(armedMark())
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, org.id, space.id, rootMessageId])

    // The messages as the refetch below sees them: a detached window's newest row is where its count starts.
    const messagesRef = useRef(messages)
    messagesRef.current = messages
    /** A newest page landed (the refetch, the snap back to latest): everything on it but the replies. */
    const noteNewestPage = (res: spaces.SpacesThreadPage) => {
        setRoot(res.root)
        setTopic(res.topic)
        // Keep the stream's copy of the chip data current too.
        updateStreamMessage(org.id, space.id, res.root)
        if (res.topic) ingestTopic(org.id, space.id, res.topic)
        // The org's word on this thread for us: following + mark. It
        // arms the New line when nothing did yet, then reading starts.
        setNewSince((current) => current ?? (res.following && res.readOffset ? res.readOffset : null))
        noteThread(org.id, space.id, rootMessageId, {
            following: res.following,
            readOffset: res.readOffset,
            ...(res.root.lastReplyOffset !== undefined ? { lastReplyOffset: res.root.lastReplyOffset } : {}),
        })
        // Follow and the bell (2026-12-07); an older org sends no state, and its `following` is the bell.
        if (res.state) noteThreadFollowState(org.id, space.id, rootMessageId, res.state, res.readOffset)
    }
    // Live (2026-12-08): only what touches this thread reaches the pane, where
    // every durable event in the space used to refetch it. A reply is merged
    // from the event (an agent streaming replies refetches nothing); anything
    // else on the root or a loaded reply refetches; a resubscribe refetches,
    // since frames published while the socket was dead may never arrive.
    // Detached, a reply refetches too: it counts for the pill, not the window.
    const [liveTick, setLiveTick] = useState(0)
    useSpaceLive(org.id, space.id, (frame) => {
        if (frame.kind === 'subscribed') { setLiveTick((t) => t + 1); return }
        // A message here reached Slack (harbor spec §8 Slack channels, 2026-12-10): fold where it is there, no refetch.
        if (frame.kind === 'slack_source') {
            const { messageId, slackSource } = frame
            setMessages((prev) => prev.some((m) => m.id === messageId) ? prev.map((m) => (m.id === messageId ? { ...m, slackSource } : m)) : prev)
            setRoot((current) => (current?.id === messageId ? { ...current, slackSource } : current))
            return
        }
        if (frame.kind !== 'event') return
        const action = threadEventAction(frame.event, rootMessageId, root ? [root, ...messages] : messages)
        if (action === 'reply' && frame.event.type === 'message' && !hasMoreAfterRef.current) {
            const reply = frame.event.message
            // The same merge as a refetch: our own pending row gives way to its echo.
            setMessages((prev) => [
                ...mergeMessages(prev.filter((m) => !m.pending && !m.failed), [reply]),
                ...prev.filter((m) => (m.pending || m.failed) && !(m.author.memberId === reply.author.memberId && m.body === reply.body)),
            ])
            setRoot((current) => current && (current.lastReplyOffset ?? 0) < reply.offset ? {
                ...current,
                replyCount: (current.replyCount ?? 0) + 1,
                lastReplyAt: reply.postedAt,
                lastReplyOffset: reply.offset,
                replyAuthors: (current.replyAuthors ?? []).includes(reply.author.memberId) ? current.replyAuthors : [...(current.replyAuthors ?? []), reply.author.memberId],
            } : current)
            return
        }
        if (action) setLiveTick((t) => t + 1)
    })
    useEffect(() => {
        let cancelled = false
        // Detached: the newest page cannot merge into a window that floats
        // below it, so the refetch asks for what lies ABOVE the window
        // instead — the pill's count (exact within a page), with the root
        // and topic refreshed off the same response. Live replies reach the
        // pane this way (every event ticks); they stay out of the window.
        const detachedAt = hasMoreAfterRef.current ? newestOffset(messagesRef.current, 0) : null
        const gen = windowGenRef.current
        void invokeSpace('spaces:listThread', {
                orgId: org.id, spaceId: space.id, rootMessageId, limit: THREAD_PAGE_WEB, ...(detachedAt !== null ? { afterOffset: detachedAt } : {}),
            })
            .then((res) => {
                if (cancelled) return
                // A jump landed while this page was in flight: not this window's —
                // neither its rows nor its count.
                if (gen !== windowGenRef.current) return
                noteNewestPage(res)
                if (detachedAt !== null) {
                    setNewerCount(res.hasMoreAfter ? null : res.messages.length)
                    return
                }
                // A refetch merges (older loaded pages stay put) and must not
                // eat optimistic sends: pending/failed rows the response
                // doesn't already contain are carried over.
                setMessages((prev) => [
                    ...mergeMessages(prev.filter((m) => !m.pending && !m.failed && m.threadRoot === res.root.id), res.messages),
                    ...prev.filter(
                        (m) => (m.pending || m.failed) && !res.messages.some((r) => r.author.memberId === m.author.memberId && r.body === m.body),
                    ),
                ])
                const windowOldest = res.messages[0]?.offset ?? null
                if (oldestLoadedRef.current === null || windowOldest === null || windowOldest <= oldestLoadedRef.current) {
                    oldestLoadedRef.current = windowOldest ?? oldestLoadedRef.current
                    setHasMore(res.hasMore)
                }
                setLoaded(true)
                if (!landedRef.current) {
                    landedRef.current = true
                    landOnFirstUnread(res)
                }
                if (member && visibleRef.current) markThreadRead(org.id, space.id, rootMessageId, newestOffset(res.messages, res.root.offset))
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [org.id, space.id, rootMessageId, liveTick])
    // Write the settled thread back to the cache: the next open (and live
    // replies arriving while it is closed) paints from it, no round trip.
    // Never a detached window — the cache is the tail.
    useEffect(() => {
        if (!loaded || !root || hasMoreAfter) return
        putThreadSnapshot(org.id, space.id, rootMessageId, {
            root,
            topic,
            messages: messages.filter((m) => !m.pending && !m.failed),
            hasMore,
        })
    }, [org.id, space.id, rootMessageId, loaded, root, topic, messages, hasMore, hasMoreAfter])
    // Refetches that landed while hidden left the thread unread on purpose —
    // becoming visible again is the moment the reader actually sees them.
    // Marks only advance, so a detached window never regresses one, and
    // paging forward (or snapping back) moves it on.
    useEffect(() => {
        if (member && visible && loaded && root) markThreadRead(org.id, space.id, rootMessageId, newestOffset(messages, root.offset))
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [visible, loaded, org.id, space.id, rootMessageId, messages.length, hasMoreAfter])

    const loadOlderReplies = async () => {
        const oldest = messages.find((m) => !m.pending && !m.failed)
        if (!oldest || loadingOlder) return
        setAllReplies(true)
        setLoadingOlder(true)
        const gen = windowGenRef.current
        try {
            const res = await invokeSpace('spaces:listThread', {
                orgId: org.id, spaceId: space.id, rootMessageId, beforeOffset: oldest.offset, limit: THREAD_PAGE_WEB,
            })
            if (gen !== windowGenRef.current) return
            setMessages((prev) => mergeMessages(prev, res.messages))
            oldestLoadedRef.current = res.messages[0]?.offset ?? oldestLoadedRef.current
            setHasMore(res.hasMore)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not load earlier replies')
        } finally {
            setLoadingOlder(false)
        }
    }
    /** Scroll-down pagination while detached: the page above the window, appended; reaching the head re-attaches. */
    const loadNewerReplies = async () => {
        const newest = newestOffset(messages, 0)
        if (!hasMoreAfter || loadingNewerRef.current || newest === 0) return
        loadingNewerRef.current = true
        const gen = windowGenRef.current
        try {
            const res = await invokeSpace('spaces:listThread', {
                orgId: org.id, spaceId: space.id, rootMessageId, afterOffset: newest, limit: THREAD_PAGE_WEB,
            })
            if (gen !== windowGenRef.current) return
            setMessages((prev) => mergeMessages(prev, res.messages))
            const more = res.hasMoreAfter ?? false
            setDetached(more)
            if (!more) setNewerCount(0)
        } catch {
            // The next scroll to the edge retries.
        } finally {
            loadingNewerRef.current = false
        }
    }
    // The detached pill's action: the newest page replaces the window and
    // the bottom pin takes over again. Sends go through here first — an
    // optimistic reply belongs at the tail the reader would otherwise not see.
    const [snapping, setSnapping] = useState(false)
    const snapToLatest = async (opts?: { glide?: boolean }) => {
        if (!hasMoreAfterRef.current) return
        setSnapping(true)
        try {
            const res = await invokeSpace('spaces:listThread', { orgId: org.id, spaceId: space.id, rootMessageId, limit: THREAD_PAGE_WEB })
            windowGenRef.current += 1
            noteNewestPage(res)
            setMessages(res.messages)
            oldestLoadedRef.current = res.messages[0]?.offset ?? null
            setHasMore(res.hasMore)
            setDetached(false)
            setNewerCount(0)
            if (opts?.glide) {
                // Held off the tail until the glide lands (see glideOnLandRef).
                parkedTopRef.current = 0
                glideOnLandRef.current = true
            } else {
                parkedTopRef.current = null
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not load the latest replies')
        } finally {
            setSnapping(false)
        }
    }

    const workingAgents = presence.working.get(rootMessageId) ?? []
    const ownActivity = useSpaceAgentActivity(org.id, space.id)
    // Your own agent, blocked mid-turn on a tool permission: surface it here
    // instead of letting it idle behind a "working…" spinner (or silence).
    const permissionWait = useTopicAgentPermissionWait(org.id, space.id, rootMessageId, visible && member)
    // While blocked, the amber pill replaces the own-agent spinner.
    const spinningAgents = permissionWait.length > 0 ? workingAgents.filter((id) => id !== org.memberId) : workingAgents

    // Jump-to-message (search, pinned, saved, a link): a pending jump wins
    // over the bottom pin for the commit it lands in — the pin effect checks
    // the ref, which clears a tick later (after that commit's effects ran).
    // A reply the loaded window lacks is fetched ONCE, around its offset (the
    // page replaces the window, detached when newer replies exist above it);
    // a window that still lacks it after that is a real miss — give up.
    const pendingJumpRef = useRef<{ anchor: JumpAnchor; sought: boolean; settled: boolean } | null>(null)
    const [jumpNonce, setJumpNonce] = useState(0)
    // Opening lands on your first unread reply, the same rule as the phone
    // (2026-12-15, threadLanding): a jump to it, once the newest page has
    // answered. Further back than that page, its page is read around your mark
    // and replaces the window, detached like any jump. Nothing moves once you
    // have scrolled, or when a jump already claimed the landing.
    const landedRef = useRef(false)
    const landOnFirstUnread = (res: spaces.SpacesThreadPage) => {
        const where = threadLanding(res, org.memberId)
        if (where.kind === 'latest' || pendingJumpRef.current || parkedTopRef.current !== null) return
        const jumpTo = (message: spaces.Message | undefined) => {
            if (!message || pendingJumpRef.current || parkedTopRef.current !== null) return
            pendingJumpRef.current = { anchor: { messageId: message.id, offset: message.offset }, sought: false, settled: false }
            setJumpNonce((n) => n + 1)
        }
        if (where.kind === 'reply') {
            jumpTo(res.messages.find((m) => m.offset === where.offset))
            return
        }
        const gen = windowGenRef.current
        void invokeSpace('spaces:listThread', {
            orgId: org.id, spaceId: space.id, rootMessageId, aroundOffset: where.offset, limit: THREAD_PAGE_WEB,
        }).then((around) => {
            if (gen !== windowGenRef.current || pendingJumpRef.current || parkedTopRef.current !== null) return
            const first = around.messages.find((m) => m.offset >= where.offset && !m.deletedAt && m.author.memberId !== org.memberId)
            if (!first) return
            windowGenRef.current += 1
            setMessages(around.messages)
            oldestLoadedRef.current = around.messages[0]?.offset ?? null
            setHasMore(around.hasMore)
            setDetached(around.hasMoreAfter ?? false)
            setNewerCount(0)
            jumpTo(first)
        }).catch(() => {})
    }
    useEffect(() => {
        if (!visible) return
        const attempt = () => {
            const anchor = consumeJump(rootMessageId)
            if (!anchor) return
            pendingJumpRef.current = { anchor, sought: false, settled: false }
            setJumpNonce((n) => n + 1)
        }
        attempt()
        return subscribeJump(attempt)
    }, [visible, rootMessageId])
    useLayoutEffect(() => {
        const jump = pendingJumpRef.current
        if (!jump) return
        const el = scrollRef.current
        if (!el) return
        // Every reply first, even when the target is in the newest rows: the
        // rest would prepend a frame after the landing, with the tail pin let
        // go, and push the target out of view. This effect runs again once
        // they have mounted.
        if (!allReplies) {
            setAllReplies(true)
            return
        }
        const done = () => {
            setTimeout(() => {
                if (pendingJumpRef.current === jump) pendingJumpRef.current = null
            }, 0)
        }
        if (scrollToMessage(el, jump.anchor.messageId)) {
            // The landing spot is the reader's own now — the tail pin lets go.
            parkedTopRef.current = el.scrollTop
            done()
            return
        }
        if (!loaded) return
        if (jump.settled) {
            // The org sent the window around it and the row still isn't rendered: deleted, or not a reply here.
            if (messages.some((m) => m.id === jump.anchor.messageId)) toast('That message is no longer here')
            done()
            return
        }
        if (jump.sought) return
        jump.sought = true
        void (async () => {
            try {
                const offset = await resolveJumpOffset(org.id, space.id, jump.anchor)
                const res = await invokeSpace('spaces:listThread', {
                    orgId: org.id, spaceId: space.id, rootMessageId, aroundOffset: offset, limit: THREAD_PAGE_WEB,
                })
                if (pendingJumpRef.current !== jump) return
                windowGenRef.current += 1
                noteNewestPage(res)
                // The page REPLACES the window; optimistic rows belong to the tail and come back with it.
                setMessages(res.messages)
                oldestLoadedRef.current = res.messages[0]?.offset ?? null
                setHasMore(res.hasMore)
                setDetached(res.hasMoreAfter ?? false)
                setNewerCount(0)
                jump.settled = true
                setJumpNonce((n) => n + 1)
            } catch (err) {
                if (pendingJumpRef.current !== jump) return
                toast(jumpFailureMessage(err))
                pendingJumpRef.current = null
            }
        })()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [jumpNonce, loaded, messages.length, allReplies])

    // Opening lands on the newest replies: the bottom, pinned before paint (a
    // layout effect — no flash of the top). The pin is not one-shot: bodies
    // keep growing after first layout (lazy images, code highlighting, the
    // code-block chunk), and each late growth above the viewport would
    // strand a one-time scroll mid-thread. While the reader is following
    // the tail, any content-size change re-pins it; the moment they scroll
    // away the pin lets go and their spot is kept — across a hide/show too
    // (display:none drops the scroll geometry; the flip back restores it).
    // Only a scroll the READER made may unpin: the browser fires scroll
    // events of its own (anchoring compensates for a late layout above the
    // viewport), indistinguishable by position alone — so track intent: a
    // wheel/touch stamps a time, a pointer held down (the scrollbar, a
    // selection drag) counts for as long as it's down.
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
    const pinBottom = () => {
        const el = scrollRef.current
        if (el && parkedTopRef.current === null && !pendingJumpRef.current && !hasMoreAfterRef.current) el.scrollTop = el.scrollHeight
        updateEdges()
    }
    // Jump arrows (2026-12-12): a long thread is a long scroll to either end —
    // a quiet up/down pair in the corner, each shown only while its end is out
    // of reach. Down while detached is the "Jump to latest" pill's job.
    const [edges, setEdges] = useState({ farFromTop: false, farFromBottom: false })
    const updateEdges = () => {
        const el = scrollRef.current
        if (!el) return
        const farFromTop = el.scrollTop > EDGE_JUMP_PX
        const farFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight > EDGE_JUMP_PX
        setEdges((prev) => (prev.farFromTop === farFromTop && prev.farFromBottom === farFromBottom ? prev : { farFromTop, farFromBottom }))
    }
    // The arrows glide rather than teleport (2026-12-13). Native smooth
    // scroll lost to onScroll: its first frame still read as "at the bottom",
    // re-pinned the tail and snapped back — so while the glide runs, onScroll
    // and pinBottom stand aside, and any wheel/touch/pointer cancels it.
    const glideRef = useRef<number | null>(null)
    const cancelGlide = () => {
        if (glideRef.current !== null) cancelAnimationFrame(glideRef.current)
        glideRef.current = null
    }
    useEffect(() => cancelGlide, [])
    // dest: 'bottom' re-joins the tail on landing; a number (or one
    // re-read per frame) is the reader's own spot.
    const glideTo = (dest: 'top' | 'bottom' | (() => number)) => {
        const el = scrollRef.current
        if (!el) return
        cancelGlide()
        const max = () => el.scrollHeight - el.clientHeight
        const target = () =>
            dest === 'top' ? 0 : dest === 'bottom' ? max() : Math.max(0, Math.min(max(), dest()))
        const from = el.scrollTop
        const done = () => {
            glideRef.current = null
            el.scrollTop = dest === 'bottom' ? el.scrollHeight : target()
            parkedTopRef.current = dest === 'bottom' ? null : el.scrollTop
            updateEdges()
        }
        const distance = Math.abs(target() - from)
        if (distance < 1 || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return done()
        const duration = Math.min(700, Math.max(250, distance / 4))
        const start = performance.now()
        parkedTopRef.current = from
        const step = (now: number) => {
            const t = Math.min(1, (now - start) / duration)
            const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2
            // Re-read the target each frame: the bottom moves as replies land.
            el.scrollTop = from + (target() - from) * eased
            parkedTopRef.current = el.scrollTop
            if (t < 1) glideRef.current = requestAnimationFrame(step)
            else done()
        }
        glideRef.current = requestAnimationFrame(step)
    }
    // The "Jump to latest" pill swaps the window for the head page, so there
    // is nothing between here and there to scroll through: it lands a
    // viewport above the bottom and glides the rest, set by snapToLatest
    // and claimed once the new page has committed.
    const glideOnLandRef = useRef(false)
    useLayoutEffect(() => {
        const el = scrollRef.current
        if (!glideOnLandRef.current || !el || hasMoreAfter) return
        glideOnLandRef.current = false
        el.scrollTop = Math.max(0, el.scrollHeight - 2 * el.clientHeight)
        glideTo('bottom')
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [messages, hasMoreAfter])
    const scrollToOldest = () => {
        setAllReplies(true)
        glideTo('top')
    }
    const scrollToNewest = () => glideTo('bottom')
    // An agent at work has its row at the end of the thread; its own typing would say it twice (2026-12-07).
    const agentsAtWork = useAgentsAtWork(rootMessageId)
    const typingIds = (presence.typing.get(rootMessageId) ?? []).filter((id) => !agentsAtWork.includes(id))
    const typingCount = typingIds.length
    // hasMoreAfter: re-attaching (the snap back to latest) pins the head page's bottom.
    useLayoutEffect(pinBottom, [loaded, root?.id, messages.length, spinningAgents.length, permissionWait.length, typingCount, agentsAtWork.length, hasMoreAfter, allReplies])
    useEffect(() => {
        const el = scrollRef.current
        const content = contentRef.current
        if (!el || !content) return
        const ro = new ResizeObserver(pinBottom)
        // The content's growth, and the viewport's own (the column resized,
        // the composer growing under it).
        ro.observe(content)
        ro.observe(el)
        return () => ro.disconnect()
    }, [])
    const wasVisibleRef = useRef(visible)
    useLayoutEffect(() => {
        const was = wasVisibleRef.current
        wasVisibleRef.current = visible
        const el = scrollRef.current
        if (!el || !visible || was) return
        el.scrollTop = parkedTopRef.current ?? el.scrollHeight
    }, [visible])

    const groups = useMemo(() => artifactsForThread(changeSets, rootMessageId), [changeSets, rootMessageId])

    const replies = messages

    // Once the reader has caught up (this pane pins to the bottom, so visible
    // = with the new messages) the line lingers a beat, fades, drops.
    const hasNewLine = !!newSince && replies.some((m) => !m.deletedAt && m.offset > newSince && m.author.memberId !== org.memberId)
    // Jump-to-unread: the pane opens at the bottom; when the New line sits
    // above the fold a pill scrolls to it. Dismissed by use; re-arms with the
    // divider (adjust-on-change).
    const newCount = newSince
        ? replies.filter((m) => !m.deletedAt && m.offset > newSince && m.author.memberId !== org.memberId).length
        : 0
    const [newJumped, setNewJumped] = useState(false)
    const [lastNewSince, setLastNewSince] = useState(newSince)
    if (newSince !== lastNewSince) {
        setLastNewSince(newSince)
        setNewJumped(false)
    }
    const jumpToNew = () => {
        setNewJumped(true)
        // The divider may sit in the rows not yet mounted.
        if (!allReplies) flushSync(() => setAllReplies(true))
        const el = scrollRef.current
        const divider = el?.querySelector<HTMLElement>('[data-new-divider]')
        if (!el || !divider) return
        // Glides to the divider, centered (the reader's own spot: the tail pin lets go).
        glideTo(() => {
            const box = el.getBoundingClientRect()
            const row = divider.getBoundingClientRect()
            return el.scrollTop + row.top - box.top - (el.clientHeight - row.height) / 2
        })
    }
    useEffect(() => {
        if (!visible || !loaded || !hasNewLine || newFading) return
        const t = window.setTimeout(() => setNewFading(true), NEW_LINGER_MS)
        return () => window.clearTimeout(t)
    }, [visible, loaded, hasNewLine, newFading])
    useEffect(() => {
        if (!newFading) return
        const t = window.setTimeout(() => {
            setNewSince(null)
            setNewFading(false)
        }, NEW_FADE_MS)
        return () => window.clearTimeout(t)
    }, [newFading])

    // Echo a just-posted reply into the pane — the live event that would
    // otherwise render it may be seconds away, or never come at all when the
    // socket went half-open (sleep). Dedupe keeps the eventual frame a no-op.
    const echo = (message: spaces.Message) => {
        setMessages((prev) => (prev.some((m) => m.id === message.id) ? prev : [...prev, message]))
    }

    /** What @rowboat and sessions call this conversation. */
    const threadLabel = threadTitleOf(topic, root)

    // Follow and notify (2026-12-07, "follow and notify" in rowboat; YouTube's
    // subscribe and bell): Follow is whether the thread is in your world at
    // all (the stream, the rail), the bell whether every reply pings and
    // badges you. One state, one write; unfollowing takes the bell with it,
    // and the bell follows. The org puts the bell on when you reply, when
    // someone replies to your root, or when you are mentioned.
    useReadStateVersion()
    const followState = getThreadFollowState(org.id, space.id, rootMessageId)
    const following = followState === 'notify'
    const setFollowState = async (next: ThreadFollowState) => {
        const previous = followState
        const current = getThreadReadState(org.id, space.id, rootMessageId)
        noteThreadFollowState(org.id, space.id, rootMessageId, next, current?.readOffset ?? null)
        try {
            const res = await invokeSpace('spaces:followThread', { orgId: org.id, spaceId: space.id, rootMessageId, state: next })
            noteThreadFollowState(org.id, space.id, rootMessageId, res.state ?? (res.following ? 'notify' : 'followed'), res.readOffset)
        } catch (err) {
            noteThreadFollowState(org.id, space.id, rootMessageId, previous, current?.readOffset ?? null)
            toast.error(err instanceof Error ? err.message : 'Could not update following')
        }
    }

    // Thread follow-ups (Harbor spec §8, 2026-10-27): a reply that mentions
    // nobody goes to the agent you last invoked here. The line above the
    // composer names it; its × sends the next reply to people only.
    // Only a conversation that is the thread's latest (2026-11-05): a detached
    // window does not hold the latest, so it names no one.
    const followUpThread = useMemo(
        () => (hasMoreAfter || !root ? [] : [root, ...messages.filter((m) => !m.pending && !m.failed)]),
        [hasMoreAfter, root, messages],
    )
    const followUp = useFollowUpAgent(org.id, space.id, rootMessageId, org.memberId, followUpThread, space)
    const [peopleOnly, setPeopleOnly] = useState(false)
    const [draftMentions, setDraftMentions] = useState(false)

    // Optimistic send, same shape as the stream's: render now (dimmed as
    // pending), confirm — or fail into a retry/discard row — in the
    // background. The composer never waits on the round trip.
    const post = async (body: string, agent?: AgentOptions) => {
        // Sending settles a routed reply: whatever leaves this box is the person's own.
        clearStagedThreadDraft(draftKey)
        // The × holds for one reply.
        const toPeople = peopleOnly && followUp !== undefined && !mentionsAnyone(body)
        setPeopleOnly(false)
        if (hasMoreAfterRef.current) {
            await snapToLatest()
            // The snap toasts its own failure; a reply must not land in an old window.
            if (hasMoreAfterRef.current) return
        }
        const pending = buildPendingMessage(space.id, org.memberId, body, rootMessageId)
        setMessages((prev) => [...prev, pending])
        // Harbor takes one address: the task, or the thread's root.
        void invokeSpace('spaces:postMessage', { orgId: org.id, spaceId: space.id, ...(taskId ? { taskId } : { threadRoot: rootMessageId }), body, ...agentOptionsPayload(agent), ...(toPeople ? { peopleOnly: true } : {}) })
            .then((result) => {
                noteInvocations(org.id, space.id, result.invocations)
                setMessages((prev) => {
                    const rest = prev.filter((m) => m.id !== pending.id)
                    // A jump landed while the send was in flight: the reply lives
                    // above the detached window, where the pill's count finds it.
                    if (hasMoreAfterRef.current) return rest
                    return rest.some((m) => m.id === result.message.id) ? rest : [...rest, result.message].sort((a, b) => a.offset - b.offset)
                })
                // Replying follows the thread and reads it up to our reply (the org's rule); mirror it.
                noteThread(org.id, space.id, rootMessageId, { following: true, readOffset: result.message.offset, lastReplyOffset: result.message.offset })
                analytics.spacesMessagePosted({ kind: 'topic', mentionsRowboat: containsRowboatAddress(body) })
                maybeInvokeRowboat(org, space, { rootMessageId, label: threadLabel }, result.message.id, body, agent)
            })
            .catch(() => {
                setMessages((prev) => {
                    // A jump swept the row away meanwhile: say so rather than lose the words.
                    if (!prev.some((m) => m.id === pending.id)) {
                        const flat = body.replace(/\s+/g, ' ').trim()
                        toast.error(`Could not send: “${flat.length > 60 ? `${flat.slice(0, 59)}…` : flat}”`)
                        return prev
                    }
                    return prev.map((m) => (m.id === pending.id ? { ...m, pending: false, failed: true } : m))
                })
            })
    }

    const retryFailed = (message: spaces.Message) => {
        setMessages((prev) => prev.filter((m) => m.id !== message.id))
        void post(message.body)
    }
    const discardFailed = (message: spaces.Message) => setMessages((prev) => prev.filter((m) => m.id !== message.id))

    // Fold = a visible ask to your own agent, posted in the thread, then invoked.
    const fold = async (file: { assetId: string; path: string }) => {
        setFolding(true)
        onFolding?.(true)
        try {
            const body = `[@rowboat](#rowboat) fold this thread’s decision into \`${file.path}\` (assetId ${file.assetId}) — keep the file’s structure and put it under the right section. End your change reason with “· thread:${rootMessageId}”.`
            const result = await invokeSpace('spaces:postMessage', { orgId: org.id, spaceId: space.id, threadRoot: rootMessageId, body })
            echo(result.message)
            noteThread(org.id, space.id, rootMessageId, { following: true, readOffset: result.message.offset, lastReplyOffset: result.message.offset })
            analytics.spacesFoldRequested()
            maybeInvokeRowboat(org, space, { rootMessageId, label: threadLabel }, result.message.id, body)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not ask Rowboat')
        } finally {
            setFolding(false)
            onFolding?.(false)
        }
    }





    // The conversation's actions, shared with the stream (use-message-actions.ts, 2026-12-12). This pane
    // keeps its replies in `messages` and its opening message in `root`, which takes them too.
    const actions = useMessageActions({
        org, spaceId: space.id, memberNames, spaceNames, confirm,
        apply: (message) => {
            if (message.id === root?.id) setRoot(message)
            else setMessages((prev) => prev.map((m) => (m.id === message.id ? message : m)))
        },
        seed: (text) => setSeed({ text, nonce: Date.now() }),
    })

    /** Opens the poll dialog (state lives in PollDialogHost — see its doc). */
    const openPollRef = useRef<(() => void) | null>(null)
    const createPoll = async (input: spaces.SpacesNewPollInput) => {
        try {
            if (hasMoreAfterRef.current) await snapToLatest()
            const { message: posted } = await postPoll({ orgId: org.id, spaceId: space.id, rootMessageId, input })
            echo(posted)
            noteThread(org.id, space.id, rootMessageId, { following: true, readOffset: posted.offset, lastReplyOffset: posted.offset })
            analytics.spacesMessagePosted({ kind: 'topic', mentionsRowboat: false })
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not post the poll')
            throw err
        }
    }







    // Topic lifecycle — every action is a one-row op on the annotation; the
    // messages are untouchable by construction.
    const manage = async (action: spaces.SpacesManageTopicAction) => {
        if (!topic) return
        try {
            const res = await invokeSpace('spaces:manageTopic', { orgId: org.id, spaceId: space.id, topicId: topic.id, action })
            if (action.action === 'remove') {
                setTopic(null)
                removeTopicByRoot(org.id, space.id, rootMessageId)
            } else {
                setTopic(res.topic)
                ingestTopic(org.id, space.id, res.topic)
            }
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not update the discussion')
        }
    }

    /** The deliberate ceremony: a stated goal annotates this thread. */
    const createTopic = async (title: string) => {
        const trimmed = title.trim()
        if (!trimmed) return
        try {
            const res = await invokeSpace('spaces:createTopic', { orgId: org.id, spaceId: space.id, rootMessageId, title: trimmed })
            setTopic(res.topic)
            // Naming unarchives an archived root on the server (2026-11-03).
            setRoot((prev) => (prev?.archived ? withArchived(prev, false) : prev))
            ingestTopic(org.id, space.id, res.topic)
            analytics.spacesTopicStarted()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not create the discussion')
        }
    }

    // An unnamed thread archives on its root (harbor archiveThread, 2026-11-03),
    // so archiving never names it.
    const archiveThread = async (archived: boolean) => {
        try {
            const res = await invokeSpace('spaces:archiveThread', { orgId: org.id, spaceId: space.id, rootMessageId, archived })
            setRoot(res.root)
            updateStreamMessage(org.id, space.id, res.root)
            if (res.root.session) void refreshMyThreads(org.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not archive the thread')
        }
    }

    // A thread marked as a session, retitled or unmarked (harbor setSession,
    // 2026-11-05). Ending one is archiving it, above.
    const setSession = async (session: { title: string } | null) => {
        try {
            const res = await invokeSpace('spaces:setSession', { orgId: org.id, spaceId: space.id, rootMessageId, session })
            setRoot(res.root)
            updateStreamMessage(org.id, space.id, res.root)
            void refreshMyThreads(org.id)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not update the session')
        }
    }
    const mySessions = sessionsOf(useMyThreads(org.id).threads)
    const session = topic ? undefined : root?.session

    // The one file this discussion is about: picked from the space's live
    // files; the org keeps the link by asset id, so it survives renames.
    const [attaching, setAttaching] = useState(false)

    // Inline title editing (window.prompt is a no-op in Electron). null = not
    // editing; the same field serves rename AND first-time goal setting.
    const [editingTitle, setEditingTitle] = useState<string | null>(null)
    // The same field names a discussion or a session (2026-11-05).
    const [titleFor, setTitleFor] = useState<'discussion' | 'session'>('discussion')
    const editTitle = (kind: 'discussion' | 'session', value: string) => {
        setTitleFor(kind)
        setEditingTitle(value)
    }
    const commitTitle = async () => {
        const title = editingTitle?.trim()
        setEditingTitle(null)
        if (titleFor === 'session') {
            if (title && title !== root?.session?.title) await setSession({ title })
            return
        }
        if (!title || title === topic?.title) return
        if (topic) await manage({ action: 'retitle', title })
        else await createTopic(title)
    }

    const openTopicSession = async () => {
        // A live record names the session outright; the registry lookup
        // covers a thread whose agent is idle.
        const live = ownActivity.get(rootMessageId)
        if (live && onOpenSession) {
            onOpenSession(live.sessionId)
            return
        }
        try {
            const { sessionId } = await invokeSpace('spaces:topicSession', { orgId: org.id, spaceId: space.id, threadRootId: rootMessageId })
            if (sessionId && onOpenSession) onOpenSession(sessionId)
            else if (!sessionId) toast('No agent session for this thread yet')
        } catch {
            toast.error('Could not open the agent session')
        }
    }

    // "Open agent chat" on one of your Rowboat's replies: the run that wrote
    // it, not merely the thread's session (see lib/spaces-response-chat.ts).
    const openResponse = (message: spaces.Message) => {
        if (onOpenSession) void openResponseChat({ orgId: org.id, spaceId: space.id, message, onOpenSession })
    }

    // "Expand all" (2026-12-14, Arjun in rowboat): long messages open in full
    // instead of behind "Show more". The reader's choice, remembered across threads.
    const [expandLong, setExpandLong] = useState(() => {
        try { return localStorage.getItem(EXPAND_LONG_KEY) === '1' } catch { return false }
    })
    const toggleExpandLong = () => {
        const next = !expandLong
        setExpandLong(next)
        try { localStorage.setItem(EXPAND_LONG_KEY, next ? '1' : '0') } catch { /* storage is off: the choice lasts the session */ }
    }

    // Whether an agent session exists for this thread — powers the header's
    // persistent "Chat" link (the working chip only exists while a turn runs).
    const [hasSession, setHasSession] = useState(false)
    useEffect(() => {
        let cancelled = false
        void invokeSpace('spaces:topicSession', { orgId: org.id, spaceId: space.id, threadRootId: rootMessageId })
            .then((res) => {
                if (!cancelled) setHasSession(!!res.sessionId)
            })
            .catch(() => {})
        return () => {
            cancelled = true
        }
        // workingAgents.length: the session is born on first invoke — the
        // moment a chip appears is the moment the link becomes real.
    }, [org.id, space.id, rootMessageId, liveTick, workingAgents.length])

    // The stop square beside your working chip: cancel the run from here.
    // The chip clears when the cancelled turn releases its presence lease.
    // "Done" lines opened back into the replies they stand for.
    const [openDone, setOpenDone] = useState<ReadonlySet<string>>(new Set())
    const [stopping, setStopping] = useState(false)
    const stopRowboat = async () => {
        setStopping(true)
        try {
            const { stopped } = await invokeSpace('spaces:stopRowboat', { orgId: org.id, spaceId: space.id, threadRootId: rootMessageId })
            if (!stopped) toast('Nothing to stop — the run already finished')
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not stop the run')
        } finally {
            setStopping(false)
        }
    }

    // Replies with compaction and the New line. Deleted replies disappear
    // (nothing anchors to a reply, so no tombstone row is needed here).
    const standing = replies.filter((m) => !m.deletedAt)
    const visibleReplies = standing.filter((m) => !isHuddleReady(root, m))
    const readyCount = standing.length - visibleReplies.length
    // A huddle's tasks are their card, and the agent's replies that only say one is done are a line (2026-12-01).
    const huddleTasks = visibleReplies.reduce<{ message: spaces.Message; agentId: string; tasks: HuddleTaskItem[] } | null>((found, message) => {
        const parsed = found ? null : parseHuddleTasks(message.body)
        return parsed ? { message, agentId: parsed.agentId, tasks: withHuddleMore(parsed, visibleReplies, message.offset) } : found
    }, null)
    const rows: ReactNode[] = []
    let prev: spaces.Message | undefined
    let newShown = false
    for (const message of visibleReplies) {
        if (!newShown && newSince && message.offset > newSince && message.author.memberId !== org.memberId) {
            rows.push(<NewDivider key="new" fading={newFading} />)
            newShown = true
            prev = undefined
        }
        const isTasks = message.id === huddleTasks?.message.id
        const more = huddleTasks && !isTasks && message.offset > huddleTasks.message.offset && message.author.memberId !== huddleTasks.agentId && !openDone.has(message.id) && !message.pending && !message.failed && !message.reactions?.length ? parseHuddleMore(message.body) : null
        if (more && more.agentId === huddleTasks?.agentId) {
            rows.push(<HuddleMoreLine key={message.id} message={message} title={more.task.title} name={message.author.memberId === org.memberId ? 'You' : memberNames.get(message.author.memberId) ?? 'Someone'} onOpen={() => setOpenDone(new Set([...openDone, message.id]))} />)
            prev = undefined
            continue
        }
        if (huddleTasks && !isTasks && message.author.memberId === huddleTasks.agentId && message.offset > huddleTasks.message.offset && !openDone.has(message.id) && !message.reactions?.length) {
            const { done, only } = huddleDoneIn(message.body, huddleTasks.tasks)
            if (only) {
                rows.push(<HuddleDoneLine key={message.id} message={message} titles={done.map((d) => d.task.title)} name={memberNames.get(huddleTasks.agentId) ?? 'The agent'} onOpen={() => setOpenDone(new Set([...openDone, message.id]))} />)
                prev = undefined
                continue
            }
        }
        rows.push(
            <MessageRow
                orgId={org.id}
                visible={visible}
                key={message.id}
                card={isTasks ? <HuddleTaskCard orgId={org.id} message={message} replies={visibleReplies} memberNames={memberNames} /> : undefined}
                message={message}
                memberNames={memberNames}
                spaceNames={spaceNames}
                continuation={isContinuation(prev, message)}
                selfMemberId={org.memberId}
                {...actions.rowProps(message)}
                onOpenResponseChat={onOpenSession ? openResponse : undefined}
                onRetryFailed={retryFailed}
                onDiscardFailed={discardFailed}
                expandLong={expandLong}
                dense
            />,
        )
        prev = isTasks ? undefined : message
    }

    const hasLong = (!!root && isLongBody(root.body)) || visibleReplies.some((m) => isLongBody(m.body))

    const typingNames = typingIds.map((id) => memberNames.get(id) ?? id)
    // Reply-to-activity-row provenance: the change-set this root answers.
    const anchorChange = root?.anchorChangeSetId ? changeSets.find((c) => c.id === root.anchorChangeSetId) ?? null : null
    const replyCountLabel = Math.max(visibleReplies.length, (root?.replyCount ?? 0) - readyCount)
    const earlierReplies = Math.max(replyCountLabel - visibleReplies.length, 0)
    // The header's title and its kind (2026-12-07): a plain thread is named by its first line.
    // A plain thread is "Thread" (2026-12-11, "calm session view" in rowboat): its
    // first line as the title (2026-12-07) repeated the message right below it.
    // Under a task the root is hidden, so there its first line still names it.
    const plainThread = !topic && !session && !taskId
    const paneTitle = topic ? topic.title : session ? session.title : root && taskId ? resolveMentions(threadLabelOf(root.body), memberNames, spaceNames) : 'Thread'
    const kindLabel = topic ? 'Discussion' : session ? 'Session' : taskId ? 'Task' : null

    return (
        // Spaces redesign (2026-10-21): spaces-thread-pane slides the pane in from the right on mount.
        <div className="spaces-thread-pane flex h-full min-h-0 flex-col bg-background">
            {confirmDialog}
            {/* Standing alone (2026-12-11, "calm session view" in rowboat): no rule under
                the header until the replies scroll beneath it, and a title a step larger.
                Beside Messages the rule stays, level with that pane's. */}
            <PaneHeader size="split" className={cn('gap-1.5', (showBack || expanded) && !scrolled && 'border-transparent')}>
                {/* The header names the thread (2026-12-07, "thread name should be the main
                    title" in rowboat), then what kind of thread it is as a pill. On its
                    own the pane leads with a back arrow (2026-12-11, "calm session view"
                    in rowboat): the space's name already heads the window, and repeating
                    it as a breadcrumb squeezed the title out of a narrow pane. */}
                {showBack && (
                    <IconButton size="sm" className="shrink-0" onClick={onBack}
                        label={`Back to ${space.kind === 'direct' ? 'the conversation' : `#${space.name}`}`}
                        tooltip={`Back to ${space.kind === 'direct' ? 'the conversation' : `#${space.name}`} (Esc)`}>
                        <ArrowLeft />
                    </IconButton>
                )}
                <span className="flex min-w-0 shrink items-center gap-2 pl-1">
                    {editingTitle !== null ? (
                        <Input
                            variant="inline"
                            size="sm"
                            autoFocus
                            value={editingTitle}
                            onChange={(e) => setEditingTitle(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === 'Enter') void commitTitle()
                                if (e.key === 'Escape') setEditingTitle(null)
                            }}
                            onBlur={() => setEditingTitle(null)}
                            placeholder={titleFor === 'session' ? 'Session title' : topic ? 'Discussion goal' : 'What needs to get resolved?'}
                            className={cn('w-72 min-w-0', showBack || expanded ? 'text-lg' : 'text-base')}
                        />
                    ) : (
                        <>
                        {/* Standing alone the pane fills the window where the channel
                            was, so the title says it is a thread (2026-12-17, Arjun in
                            rowboat). An untitled thread's title already is "Thread". */}
                        {(showBack || expanded) && paneTitle !== 'Thread' && (
                            <span className="shrink-0 text-lg text-muted-foreground">Thread</span>
                        )}
                        <span className={cn('min-w-0 truncate font-semibold text-foreground', showBack || expanded ? 'text-lg' : 'text-base')} title={paneTitle}>
                            {topic ? <MemberText text={topic.title} /> : session ? <MemberText text={session.title} /> : paneTitle}
                        </span>
                        </>
                    )}
                    {plainThread && space.kind !== 'direct' && <span className="min-w-0 truncate text-sm text-muted-foreground">#{space.name}</span>}
                    {kindLabel && <Badge size="md" pill className="shrink-0">{kindLabel}</Badge>}
                    {groups.length > 0 && <span className="shrink-0 text-sm text-muted-foreground">{groups.length} {groups.length === 1 ? 'file' : 'files'} changed</span>}
                </span>
                {topic?.documentAssetId && (() => {
                    // The org projects the link as an id even while the file is
                    // in Trash; the live listing says whether it can open.
                    const linked = entries.find((e) => e.id === topic.documentAssetId && e.state !== 'deleted')
                    return (
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={!linked}
                            onClick={() => onOpenFile(topic.documentAssetId!)}
                            tooltip={linked ? `Open ${linked.path} beside this discussion` : 'The linked file is in Trash'}
                            className="max-w-[12rem] shrink-0"
                        >
                            <FileText className="size-3 shrink-0" />
                            <span className="truncate font-mono">{linked ? linked.path.split('/').pop() : 'linked file'}</span>
                        </Button>
                    )
                })()}
                <span className="flex-1" />
                {hasSession && onOpenSession && (
                    // Persistent, unlike the working chip: the conversation the
                    // agent had about this thread stays one click away after
                    // the run ends.
                    <Button variant="ghost" size="xs" onClick={() => void openTopicSession()} tooltip="Open the agent chat for this thread">
                        <Bot className="size-3.5" /> Chat
                    </Button>
                )}
                {root && (
                    <>
                        <Button
                            variant="ghost"
                            size="xs"
                            disabled={!member} onClick={() => void setFollowState(followState === 'unfollowed' ? 'followed' : 'unfollowed')}
                            aria-pressed={followState !== 'unfollowed'}
                            tooltip={followState === 'unfollowed'
                                ? 'Follow: show this thread in your messages and sidebar again'
                                : 'Following: this thread shows in your messages and sidebar. Unfollow to hide it, and its notifications, from you'}
                        >
                            {/* The button's gap spaces icon and word; no text space beside it (2026-12-07, "alignments are off" in rowboat). */}
                            {followState === 'unfollowed' ? <Plus className="size-3.5" /> : <Check className="size-3.5" />}
                            <span>{followState === 'unfollowed' ? 'Follow' : 'Following'}</span>
                        </Button>
                        {/* The bell lives in the menu (2026-12-11, "calm session view" in rowboat):
                            Following, the bell and End session sat side by side, and in a split
                            pane they left the title three letters. */}
                    </>
                )}
                {(topic ? topic.archived : root?.archived) && <Badge size="md">{session ? 'ended' : 'archived'}</Badge>}
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <IconButton size="lg" label="Thread options" className="shrink-0"><MoreHorizontal /></IconButton>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                        {/* In the menu, not the header (2026-12-17, "opening thread" in rowboat): the header stays calm. */}
                        {onShowInChannel && (
                            <DropdownMenuItem onSelect={onShowInChannel}>
                                <LocateFixed className="size-3.5 mr-2" /> Show in channel
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuItem onSelect={() => void copySpacesLink(messageUrl(org.address, space.id, rootMessageId))}>
                            <LinkIcon className="size-3.5 mr-2" /> Copy link
                        </DropdownMenuItem>
                        {/* In the menu, not the header (2026-12-14, Arjun in rowboat): a header icon left a split pane's title three letters. */}
                        {hasLong && (
                            <DropdownMenuItem onSelect={toggleExpandLong}>
                                {expandLong ? <ChevronsDownUp className="size-3.5 mr-2" /> : <ChevronsUpDown className="size-3.5 mr-2" />}
                                {expandLong ? 'Collapse long messages' : 'Expand long messages'}
                            </DropdownMenuItem>
                        )}
                        {root && (
                            <DropdownMenuItem disabled={!member} onSelect={() => void setFollowState(following ? 'followed' : 'notify')}>
                                {following ? <><BellOff className="size-3.5 mr-2" /> Turn off notifications</> : <><BellRing className="size-3.5 mr-2" /> Notify me of every reply</>}
                            </DropdownMenuItem>
                        )}
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger disabled={!writable || folding}>
                                <Bot className="size-3.5 mr-2" /> Fold into a file
                            </DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-72 overflow-y-auto">
                                {entries.length === 0 && <DropdownMenuItem disabled>No files in this space yet</DropdownMenuItem>}
                                {entries.map((e) => (
                                    <DropdownMenuItem key={e.id} onSelect={() => void fold({ assetId: e.id, path: e.path })}>
                                        <FileText className="size-3.5 mr-2 text-muted-foreground" /> <code className="text-sm">{e.path}</code>
                                    </DropdownMenuItem>
                                ))}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSeparator />
                        {topic ? (
                            <>
                                <DropdownMenuItem disabled={!writable} onClick={() => editTitle('discussion', topic.title)}>
                                    <Pencil className="size-3.5 mr-2" /> Rename
                                </DropdownMenuItem>
                                <DropdownMenuItem disabled={!writable} onClick={() => setAttaching(true)}>
                                    <Paperclip className="size-3.5 mr-2" /> {topic.documentAssetId ? 'Change linked file…' : 'Link a file…'}
                                </DropdownMenuItem>
                                {topic.documentAssetId && (
                                    <DropdownMenuItem disabled={!writable} onClick={() => void manage({ action: 'detach_document' })}>
                                        <Unlink className="size-3.5 mr-2" /> Unlink file
                                    </DropdownMenuItem>
                                )}
                                {topic.archived ? (
                                    <DropdownMenuItem disabled={!writable} onClick={() => void manage({ action: 'unarchive' })}><ArchiveRestore className="size-3.5 mr-2" /> Unarchive</DropdownMenuItem>
                                ) : (
                                    <DropdownMenuItem disabled={!writable} onClick={() => void manage({ action: 'archive' })}><Archive className="size-3.5 mr-2" /> Archive</DropdownMenuItem>
                                )}
                                <DropdownMenuItem disabled={!writable} onClick={() => void manage({ action: 'remove' })}>
                                    <MessageSquareOff className="size-3.5 mr-2" /> Convert back to thread
                                </DropdownMenuItem>
                            </>
                        ) : (
                            <>
                                {session ? <>
                                    <DropdownMenuItem disabled={!writable} onClick={() => editTitle('session', session.title)}>
                                        <Pencil className="size-3.5 mr-2" /> Rename session
                                    </DropdownMenuItem>
                                    <DropdownMenuItem disabled={!writable} onClick={() => void setSession(null)}>
                                        <MessageSquareOff className="size-3.5 mr-2" /> Make it a plain thread
                                    </DropdownMenuItem>
                                </> : <>
                                    <DropdownMenuItem disabled={!writable} onClick={() => editTitle('session', root ? threadLabelOf(root.body) : '')}>
                                        <THREAD_KIND_ICON.session className="size-3.5 mr-2" /> Make this a session…
                                    </DropdownMenuItem>
                                    <DropdownMenuItem disabled={!writable} onClick={() => editTitle('discussion', '')}>
                                        <Tag className="size-3.5 mr-2" /> Make this a discussion…
                                    </DropdownMenuItem>
                                </>}
                                {root?.archived ? (
                                    <DropdownMenuItem disabled={!writable} onClick={() => void archiveThread(false)}><ArchiveRestore className="size-3.5 mr-2" /> {root && sessionArchiveLabel(root)}</DropdownMenuItem>
                                ) : (
                                    <DropdownMenuItem disabled={!writable} onClick={() => void archiveThread(true)}>{session ? <CircleCheck className="size-3.5 mr-2" /> : <Archive className="size-3.5 mr-2" />} {root ? sessionArchiveLabel(root) : 'Archive'}</DropdownMenuItem>
                                )}
                            </>
                        )}
                        {/* Under a task there is nothing to close: the thread is part of the task's view (2026-12-01). */}
                        {!showBack && !taskId && (
                            <>
                                <DropdownMenuSeparator />
                                <DropdownMenuItem onClick={onBack}><X className="size-3.5 mr-2" /> Close</DropdownMenuItem>
                            </>
                        )}
                    </DropdownMenuContent>
                </DropdownMenu>
                {onToggleExpanded && (
                    <IconButton
                        size="lg"
                        className="shrink-0"
                        onClick={onToggleExpanded}
                        label={expanded ? 'Show alongside Messages' : 'Expand thread'}
                        tooltip={expanded ? 'Show alongside Messages' : 'Expand thread'}
                    >
                        {expanded ? <Minimize2 /> : <Maximize2 />}
                    </IconButton>
                )}
                {!showBack && !taskId && (
                    <IconButton onClick={onBack} label="Close thread">
                        <X />
                    </IconButton>
                )}
                {onCloseColumn && (
                    <IconButton onClick={onCloseColumn} tooltip="Close the chat — the file takes the width" label="Close chat">
                        <X />
                    </IconButton>
                )}
            </PaneHeader>

            <div className="relative flex-1 min-h-0 flex flex-col">
            <div
                ref={scrollRef}
                className={cn('flex-1 min-h-0 spaces-message-list overflow-y-auto', showBack || expanded ? 'pt-3 pb-2' : 'py-2')}
                onWheel={() => {
                    cancelGlide()
                    userScrollAtRef.current = performance.now()
                }}
                onTouchMove={() => {
                    cancelGlide()
                    userScrollAtRef.current = performance.now()
                }}
                onPointerDown={() => {
                    cancelGlide()
                    pointerDownRef.current = true
                }}
                onScroll={(e) => {
                    const el = e.currentTarget
                    setScrolled(el.scrollTop > 0)
                    updateEdges()
                    // An arrow's glide owns the position until it lands.
                    if (glideRef.current !== null) return
                    const fromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
                    const userScroll = pointerDownRef.current || performance.now() - userScrollAtRef.current < 250
                    if (hasMoreAfter) {
                        // The window's bottom is not the tail: every position
                        // is the reader's own, and the bottom edge pages forward.
                        parkedTopRef.current = el.scrollTop
                        if (fromBottom < 80) void loadNewerReplies()
                    } else if (fromBottom < 8) {
                        // At the bottom = following the tail.
                        parkedTopRef.current = null
                    } else if (userScroll || parkedTopRef.current !== null) {
                        parkedTopRef.current = el.scrollTop
                    } else if (!pendingJumpRef.current) {
                        // A scroll the reader didn't make, while following —
                        // anchoring's compensation for a late layout. Re-pin.
                        el.scrollTop = el.scrollHeight
                    }
                }}
            >
                <div ref={contentRef}>
                {!loaded && !root && <LoadingState size="sm" />}

                {/* Reply-to-activity-row provenance: the change this root answers. */}
                {anchorChange && (
                    <RowButton
                        type="button"
                        onClick={() => onOpenFile(anchorChange.assetId)}
                        className="mb-2 flex items-start gap-2.5 px-3 py-2"
                    >
                        <Anchor className="mt-1 size-3.5 shrink-0 text-muted-foreground" />
                        <div className="min-w-0 flex-1 text-sm">
                            <div className="text-sm">
                                <span className="font-semibold">{attributionLabel(anchorChange.attribution, memberNames)}</span>
                                <span className="text-muted-foreground"> · 1 change · </span><code className="text-sm">{anchorChange.assetPath}</code>
                                <span className="text-muted-foreground"> · {formatFeedTime(anchorChange.committedAt)} · v{anchorChange.resultVersion}</span>
                            </div>
                            {anchorChange.reason && <div className="mt-0.5 text-muted-foreground">“{anchorChange.reason}”</div>}
                            <div className="mt-1 text-xs text-muted-foreground">anchored to {shortId(anchorChange.id)} · open file</div>
                        </div>
                    </RowButton>
                )}
                {/* The thread's opening message is a MessageRow (2026-12-12, "structure" in rowboat): it was drawn
                    by hand here, so it had no hover bar and could not be reacted to, edited or deleted in its thread. */}
                {root && !(taskId && root.task?.id === taskId) && (
                    <MessageRow orgId={org.id} visible={visible} message={root} memberNames={memberNames} spaceNames={spaceNames}
                        continuation={false} selfMemberId={org.memberId} onOpenResponseChat={onOpenSession ? openResponse : undefined}
                        expandLong={expandLong} {...actions.rowProps(root)} />
                )}

                {/* Only once there is something to show (2026-12-11, "calm session view" in
                    rowboat): "No files changed here yet" and a Fold button opened every
                    thread; Fold into a file lives in the ⋯ menu. */}
                {(groups.length > 0 || workingAgents.length > 0) && <ArtifactsSummary
                    groups={groups}
                    working={workingAgents.length > 0}
                    onOpenFiles={onOpenFiles}
                    entries={entries}
                    onFold={(file) => void fold(file)}
                    folding={folding}
                />}

                {/* Between the opener and its replies, a quiet count (2026-12-11, "calm session
                    view" in rowboat): small, aligned with the text, its hairline fading out like
                    the day divider's. Without it the opener read as just another message. */}
                {(replyCountLabel > 0 || hasMore) && (
                    <div className="spaces-thread-count">
                        <span className="text-xs font-semibold text-ink-secondary">
                            {replyCountLabel} {replyCountLabel === 1 ? 'reply' : 'replies'}
                        </span>
                        {hasMore && (
                            <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={loadingOlder}
                                onClick={() => void loadOlderReplies()}
                                className="order-last"
                            >
                                {loadingOlder ? <Spinner size="xs" /> : null} {earlierReplies > 0 ? `Show ${earlierReplies} earlier ${earlierReplies === 1 ? 'reply' : 'replies'}` : 'Show earlier replies'}
                            </Button>
                        )}
                    </div>
                )}
                {allReplies || rows.length <= FIRST_PAINT_REPLIES ? rows : rows.slice(rows.length - FIRST_PAINT_REPLIES)}

                {/* Your agent is stopped, not working — it wants an answer. */}
                {permissionWait.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pl-10 pt-1">
                        <Button
                            type="button"
                            variant="outline"
                            size="xs"
                            pill
                            onClick={() => void openTopicSession()}
                            tooltip="Open the agent session to review the request"
                        >
                            <ShieldAlert className="text-warning" />
                            Your Rowboat needs permission — {permissionWait[0]}
                            {permissionWait.length > 1 ? ` +${permissionWait.length - 1} more` : ''} · Review
                        </Button>
                    </div>
                )}
                {/* Typing-indicator position: below the last message, where eyes rest. */}
                <AgentActivity threadRootId={rootMessageId} />
                {spinningAgents.length > 0 && (
                    <div className="flex flex-wrap items-center gap-2 pl-10 pt-1">
                        {spinningAgents.map((memberId) => {
                            const own = memberId === org.memberId
                            const label = own ? 'Your Rowboat is working…' : <><MemberName id={memberId} />’s Rowboat is working…</>
                            return own ? (
                                <span key={memberId} className="flex items-center gap-1">
                                    <Button variant="outline" size="xs" pill tooltip="Open the agent chat for this thread" onClick={() => void openTopicSession()}>
                                        <Spinner size="xs" />{label}
                                        <span className="font-medium text-link">Open chat</span>
                                    </Button>
                                    <Button
                                        variant="destructive-ghost"
                                        size="xs"
                                        pill
                                        tooltip="Stop your Rowboat"
                                        disabled={!writable || stopping}
                                        onClick={() => void stopRowboat()}
                                    >
                                        {stopping ? <Spinner size="xs" /> : <Square className="size-2.5 fill-current" />} Stop
                                    </Button>
                                </span>
                            ) : (
                                <span key={memberId} className="flex items-center gap-1.5 rounded-full border border-border/60 px-2 py-0.5 text-sm text-muted-foreground"><Bot className="size-3" />{label}</span>
                            )
                        })}
                    </div>
                )}
                <TypingIndicator names={typingNames} />
                </div>
            </div>
            {hasNewLine && newCount > 0 && !newJumped && (
                <Button
                    type="button"
                    variant="overlay"
                    size="sm"
                    pill
                    onClick={jumpToNew}
                    className="absolute top-2 left-1/2 z-20 -translate-x-1/2 animate-in fade-in slide-in-from-top-2"
                >
                    <ArrowUp className="size-3 text-warning" />
                    {newCount} new — jump to unread
                </Button>
            )}
            {(edges.farFromTop || (edges.farFromBottom && !hasMoreAfter)) && (
                <div className="absolute right-3 bottom-3 z-20 flex flex-col gap-1 animate-in fade-in">
                    {edges.farFromTop && (
                        <IconButton variant="overlay" size="sm" round label="Jump to oldest" tooltip="Jump to oldest" onClick={scrollToOldest}>
                            <ArrowUp />
                        </IconButton>
                    )}
                    {edges.farFromBottom && !hasMoreAfter && (
                        <IconButton variant="overlay" size="sm" round label="Jump to latest" tooltip="Jump to latest" onClick={scrollToNewest}>
                            <ArrowDown />
                        </IconButton>
                    )}
                </div>
            )}
            {hasMoreAfter && (
                // Detached: the newest replies are not in the window at all —
                // the pill fetches them, with what arrived since when known.
                <Button
                    type="button"
                    variant="overlay"
                    size="sm"
                    pill
                    onClick={() => void snapToLatest({ glide: true })}
                    disabled={snapping}
                    className="absolute bottom-3 left-1/2 z-20 -translate-x-1/2 animate-in fade-in slide-in-from-bottom-2"
                >
                    {newerCount ? `Jump to latest · ${newerCount} new` : 'Jump to latest'}
                    <ArrowDown className="size-3" />
                </Button>
            )}
            </div>

            {writable && attaching && topic && (
                <AttachDocumentDialog
                    entries={entries}
                    current={topic.documentAssetId}
                    onClose={() => setAttaching(false)}
                    onPick={(assetId) => {
                        setAttaching(false)
                        if (assetId !== topic.documentAssetId) void manage({ action: 'attach_document', assetId })
                    }}
                />
            )}
            {writable && actions.forwarding && (
                <ForwardDialog org={org} space={space} message={actions.forwarding} memberNames={memberNames} onClose={() => actions.setForwarding(null)} />
            )}
            {writable && <PollDialogHost openRef={openPollRef} onSubmit={createPoll} />}
            <FindBanner
                orgId={org.id}
                spaceId={space.id}
                pane={{ pane: 'thread', rootMessageId }}
                nav={{ openThread: (id) => onOpenThread?.(id), openStream: onBack }}
            />
            {staged && (
                <AutoBanner
                    message="Auto put this reply here."
                    busy={correcting}
                    actions={[
                        { label: 'Post to the stream instead', onClick: () => void postToStreamInstead() },
                        { label: 'Try another thread', onClick: () => void tryAnotherThread() },
                    ]}
                    onDismiss={keepAsDraft}
                    dismissTitle="Looks right: keep it here as a draft"
                />
            )}
            {writable ? <Composer
                above={followUp && !draftMentions
                    ? <FollowUpLine agentId={followUp.id} agentName={followUp.displayName} peopleOnly={peopleOnly} onPeopleOnly={setPeopleOnly} />
                    : undefined}
                threadRootId={rootMessageId}
                placeholder="Reply…"
                busy={false}
                onSend={post}
                onDraftChange={(draft) => {
                    replyDraftRef.current = draft
                    setDraftMentions(mentionsAnyone(draft))
                }}
                onEscape={() => {
                    if (replyBoxEscape(replyDraftRef.current) === 'close') closeByEscape()
                    else (document.activeElement as HTMLElement | null)?.blur()
                    return true
                }}
                {...(followUp && !peopleOnly ? { followUpAgentId: followUp.id } : {})}
                onSchedule={!LOCAL_RUNTIME ? undefined : async (body, at) => {
                    clearStagedThreadDraft(draftKey)
                    await invokeSpace('spaces:schedule', {
                        orgId: org.id, spaceId: space.id, threadRootId: rootMessageId, body, at: at.toISOString(), kind: 'message',
                    })
                    toast.success(`Scheduled — sends ${formatScheduleTime(at)}`)
                }}
                onCreatePoll={() => openPollRef.current?.()}
                onType={onType}
                seed={seed}
                autoFocus
                draftKey={draftKey}
                commands={[
                    {
                        name: 'fold',
                        args: '<file>',
                        hint: 'Ask your Rowboat to fold this thread into a file',
                        run: (args) => {
                            const name = args.trim()
                            const file = entries.find((e) => e.state !== 'deleted' && (e.path === name || e.path.endsWith(`/${name}`)))
                            if (!file) {
                                toast.error(`No file named ${name} in this space`)
                                return
                            }
                            void fold({ assetId: file.id, path: file.path })
                        },
                    },
                    ...(topic ? [] : [sessionCommand({
                        spaceId: space.id,
                        sessions: mySessions.filter((s) => s.root.id !== rootMessageId),
                        newLabel: (title) => session ? `Rename this session: ${title}` : `Make this thread a session: ${title}`,
                        ...(session || !root ? {} : { fallbackTitle: threadLabelOf(root.body) }),
                        onNew: (title) => setSession({ title }),
                        onOpen: (s) => s.spaceId === space.id ? onOpenThread?.(s.root.id) : onOpenThreadIn?.(s.spaceId, s.root.id),
                    })]),
                    ...(session ? [] : [topic
                        ? {
                              name: 'rename',
                              args: '<goal>',
                              hint: 'Rename this discussion',
                              run: (args: string) => void manage({ action: 'retitle', title: args }),
                          }
                        : {
                              name: 'discussion',
                              args: '<goal>',
                              hint: 'Make this thread a discussion with a stated goal',
                              run: (args: string) => void createTopic(args),
                          }]),
                    {
                        name: 'poll',
                        hint: 'Create a poll — pick answers, votes tally live',
                        run: () => openPollRef.current?.(),
                    },
                    ...(topic
                        ? [
                              topic.archived
                                  ? { name: 'unarchive', hint: 'Unarchive this discussion', run: () => void manage({ action: 'unarchive' }) }
                                  : { name: 'archive', hint: 'Archive this discussion — it leaves the rail until a new reply revives it', run: () => void manage({ action: 'archive' }) },
                          ]
                        : session
                          ? [root?.archived
                                ? { name: 'reopen', hint: 'Reopen this session', run: () => void archiveThread(false) }
                                : { name: 'end', hint: 'End this session — it leaves your Sessions until a new reply reopens it', run: () => void archiveThread(true) }]
                          : [root?.archived
                                ? { name: 'unarchive', hint: 'Unarchive this thread', run: () => void archiveThread(false) }
                                : { name: 'archive', hint: 'Archive this thread — it leaves the thread lists until a new reply revives it', run: () => void archiveThread(true) }]),
                    // Scheduled sends live on the desktop (core's scheduler), so the browser has no /remind.
                    ...(LOCAL_RUNTIME ? [{
                        name: 'remind',
                        args: '<when> <text>',
                        hint: 'Set a reminder — 20m, 2h, 9:30, tomorrow',
                        run: async (args: string) => {
                            const parsed = parseRemindArgs(args)
                            if (typeof parsed === 'string') {
                                toast(parsed)
                                return
                            }
                            try {
                                await invokeSpace('spaces:schedule', {
                                    orgId: org.id, spaceId: space.id, threadRootId: rootMessageId, body: parsed.text, at: parsed.at.toISOString(), kind: 'reminder',
                                })
                                toast.success(`Reminder set for ${formatScheduleTime(parsed.at)}`)
                            } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Could not set the reminder')
                            }
                        },
                    }] : []),
                    {
                        name: 'invite',
                        hint: 'Copy an invite link to this space',
                        run: async () => {
                            try {
                                const result = await invokeSpace('spaces:createInvite', { orgId: org.id, spaceIds: [space.id] })
                                await navigator.clipboard.writeText(result.link)
                                analytics.spacesInviteLinkCopied()
                                toast.success('Invite link copied to clipboard')
                            } catch (err) {
                                toast.error(err instanceof Error ? err.message : 'Could not create an invite')
                            }
                        },
                    },
                ]}
            /> : <JoinSpacePrompt />}

        </div>
    )
}
