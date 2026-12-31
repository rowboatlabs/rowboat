import { useThreadsPreference, useThreadsScroll } from '@/hooks/use-threads-view-memory'
import { Page, EmptyState } from '@/components/kit/page'
import { useSpaceAccess } from '@/lib/spaces-access'
import { invokeSpace } from '@/lib/spaces-invoke'
import { useEffect, useMemo, useState } from 'react'
import { Archive, CheckCheck, EyeOff, Users } from 'lucide-react'
import { THREAD_KIND_ICON } from '@/lib/spaces-thread-kind'
import type { spaces } from '@x/shared'
import { messageUrl } from '@x/shared/dist/spaces.js'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { refreshSpaceFeed } from '@/hooks/use-spaces'
import { prefetchThread, updateStreamMessage, type ChatMessage, type SpacePresence } from '@/hooks/use-space-chat'
import { getThreadReadState, threadBadge, useReadStateVersion, useUnfollowedThreads } from '@/lib/spaces-read-state'
import { useFallbackReplyAuthors } from '@/lib/spaces-thread-participants'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { resolveMentions } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { Button, TextButton } from '@/components/kit/button'
import { Segmented } from '@/components/kit/segmented'
import { ParticipantFilter, ThreadList, participantsOf, type ThreadItem } from '@/components/spaces/thread-list'
import { isHuddleSession } from '@/lib/huddle-session'
import { hasUnread, useMyThreads } from '@/lib/spaces-my-threads'

/**
 * The Threads view (2026-10-15, "threads" discussion in Main): every thread
 * in the space, not only the named ones, so a person can find their earlier
 * coding sessions. All = loaded stream roots that have replies plus every
 * discussion; Unread = All with an unread badge (2026-12-21, Arjun in
 * rowboat: "remove the named section and add unread instead"; a titled thread
 * still shows its title in All); Sessions = roots marked as sessions
 * (2026-11-05), replies or not; Huddles = the sessions a huddle started
 * (2026-11-25, lib/huddle-session.ts); By me = All whose root the reader posted. Unnamed threads come from the stream's loaded window,
 * so "Load older" pages the stream itself rather than a new route.
 */
type ThreadsFilter = 'all' | 'unread' | 'sessions' | 'huddles' | 'mine'

const NO_LISTINGS: spaces.ThreadListing[] = []

export interface ThreadRow {
    rootMessageId: string
    topic?: spaces.TopicListing
    root?: spaces.Message
    activityAt: string
}

/**
 * The archived unnamed threads (2026-11-03, "archive threads" in Main): the
 * Archived list's fetch, overridden by the stream's copies of the same roots,
 * which live events keep current, plus any root the stream saw archived since.
 */
function archivedPlainRoots(fetched: readonly spaces.Message[], roots: readonly ChatMessage[]): spaces.Message[] {
    const byId = new Map(fetched.map((root) => [root.id, root]))
    for (const root of roots) if (root.archived || byId.has(root.id)) byId.set(root.id, root)
    return [...byId.values()].filter((root) => root.archived)
}

export function threadRows(topics: readonly spaces.TopicListing[], roots: readonly ChatMessage[], archivedPlain: readonly spaces.Message[], filter: ThreadsFilter, archived: boolean, selfMemberId: string): ThreadRow[] {
    const rows = new Map<string, ThreadRow>()
    for (const topic of topics) {
        if (!!topic.archived !== archived) continue
        rows.set(topic.rootMessageId, { rootMessageId: topic.rootMessageId, topic, root: topic.rootMessage ?? undefined, activityAt: topic.lastActivityAt })
    }
    // A discussion archives on its topic row, an unnamed thread on its root;
    // either way it leaves All for the Archived list.
    const archivedRoots = new Set(topics.filter((topic) => topic.archived).map((topic) => topic.rootMessageId))
    // Naming a thread unarchives its root on the server; a stale copy here must not outlive that.
    const namedRoots = new Set(topics.map((topic) => topic.rootMessageId))
    const sessionsOnly = filter === 'sessions' || filter === 'huddles'
    const fits = (root: spaces.Message) => filter === 'huddles' ? isHuddleSession(root.session) : !sessionsOnly || !!root.session
    if (sessionsOnly) rows.clear() // discussions are never sessions
    if (archived) {
        for (const root of archivedPlain) {
            if (!namedRoots.has(root.id) && fits(root)) rows.set(root.id, { rootMessageId: root.id, root, activityAt: root.lastReplyAt ?? root.postedAt })
        }
    }
    if (!archived) {
        for (const root of roots) {
            // A session is a thread from its first message, replies or not (2026-11-05).
            if (root.pending || root.failed || root.threadRoot !== undefined || (root.replyCount === 0 && !root.session) || archivedRoots.has(root.id) || root.archived) continue
            if (!fits(root)) continue
            const row = rows.get(root.id)
            if (row) row.root = root
            else rows.set(root.id, { rootMessageId: root.id, root, activityAt: root.lastReplyAt ?? root.postedAt })
        }
    }
    return [...rows.values()]
        .filter((row) => filter !== 'mine' || row.root?.author.memberId === selfMemberId)
        .sort((a, b) => b.activityAt.localeCompare(a.activityAt) || a.rootMessageId.localeCompare(b.rootMessageId))
}

export function SpaceThreadsView({ orgId, orgAddress, spaceId, direct, selfMemberId, topics, roots, hasMore, loadingOlder, onLoadOlder, loaded, memberNames, spaceNames, presence, inline = false, selectedRootMessageId, onOpen }: {
    orgId: string
    orgAddress: string
    spaceId: string
    direct: boolean
    selfMemberId: string
    topics: spaces.TopicListing[]
    /** The stream's loaded roots: unnamed threads are the ones with replies. */
    roots: ChatMessage[]
    hasMore: boolean
    loadingOlder: boolean
    onLoadOlder: () => void
    loaded: boolean
    memberNames: ReadonlyMap<string, string>
    spaceNames: ReadonlyMap<string, string>
    presence: SpacePresence
    /** Inline spaces call the side pane a conversation. */
    inline?: boolean
    selectedRootMessageId?: string | null
    onOpen: (rootMessageId: string) => void
}) {
    const { writable } = useSpaceAccess()
    useReadStateVersion()
    const myThreads = useMyThreads(orgId).threads ?? NO_LISTINGS
    const myListings = useMemo(() => new Map(myThreads.filter((t) => t.spaceId === spaceId).map((t) => [t.root.id, t])), [myThreads, spaceId])
    const memoryKey = `${orgId}:${spaceId}`
    const [filter, setFilter] = useThreadsPreference<ThreadsFilter>(`spaces:threads-filter:${memoryKey}`, (raw) => raw === 'unread' || raw === 'sessions' || raw === 'huddles' || raw === 'mine' ? raw : 'all')
    // Several participants at once (2026-11-03, "threads ui" in Main). A thread
    // shows when every chosen person is in it (2026-12-08, Arjun in rowboat:
    // adding a person narrows the list, it no longer widens it). Stored
    // comma-joined under the old key, so a single saved choice still reads back.
    const [savedParticipants, setSavedParticipants] = useThreadsPreference(`spaces:threads-participant:${memoryKey}`, (raw) => raw || null)
    const participants = useMemo(() => savedParticipants?.split(',') ?? [], [savedParticipants])
    const setParticipants = (ids: string[]) => setSavedParticipants(ids.length ? ids.join(',') : null)
    // Active, Unfollowed (2026-12-07: the threads I took out of my world, and the way back) or Archived.
    // Archive is everyone's and unfollow is mine; a thread that is both shows under Archived.
    const [archiveFilter, setArchiveFilter] = useThreadsPreference(`spaces:threads-archive:${memoryKey}`, (raw) => raw === 'archived' || raw === 'unfollowed' ? raw : 'active')
    const archived = archiveFilter === 'archived'
    const unfollowed = useUnfollowedThreads(orgId, spaceId)
    const [pending, setPending] = useState<string | null>(null)
    const [fetchedArchived, setFetchedArchived] = useState<spaces.Message[]>([])
    useEffect(() => {
        let live = true
        invokeSpace('spaces:listArchivedThreads', { orgId, spaceId })
            .then(({ threads }) => { if (live) setFetchedArchived(threads) })
            .catch(() => { /* an older Harbor has no such route: nothing archived to show */ })
        return () => { live = false }
    }, [orgId, spaceId])
    const archivedPlain = useMemo(() => archivedPlainRoots(fetchedArchived, roots), [fetchedArchived, roots])
    const allRows = useMemo(() => {
        const rows = threadRows(topics, roots, archivedPlain, filter, archived, selfMemberId)
        if (archived) return rows
        if (archiveFilter === 'unfollowed') return rows.filter((row) => unfollowed.has(row.rootMessageId))
        // Unread lists every thread the tab's badge counts (2026-12-23, Arjun in
        // rowboat: the badge said 2 and Unread said caught up until "Load older"
        // was clicked a few times). The badge reads your threads from Harbor,
        // which are not limited to the stream's loaded window, so their unread
        // ones join the list here (the unread filter below drops the read ones).
        if (filter === 'unread') {
            const listed = new Set(rows.map((row) => row.rootMessageId))
            const archivedTopics = new Set(topics.filter((topic) => topic.archived).map((topic) => topic.rootMessageId))
            for (const listing of myThreads) {
                const id = listing.root.id
                if (listing.spaceId !== spaceId || listed.has(id) || archivedTopics.has(id) || listing.root.archived) continue
                rows.push({ rootMessageId: id, topic: topics.find((topic) => topic.rootMessageId === id), root: listing.root, activityAt: listing.lastActivityAt })
            }
            rows.sort((a, b) => b.activityAt.localeCompare(a.activityAt) || a.rootMessageId.localeCompare(b.rootMessageId))
        }
        return rows.filter((row) => !unfollowed.has(row.rootMessageId))
    }, [topics, roots, archivedPlain, filter, archived, archiveFilter, unfollowed, selfMemberId, myThreads, spaceId])
    const unfollowedCount = useMemo(
        () => threadRows(topics, roots, [], filter, false, selfMemberId).filter((row) => unfollowed.has(row.rootMessageId)).length,
        [topics, roots, filter, unfollowed, selfMemberId],
    )
    const shownRoots = useMemo(() => allRows.flatMap((row) => row.root ? [row.root] : []), [allRows])
    const replyAuthors = useFallbackReplyAuthors(orgId, spaceId, shownRoots)
    const withPeople = participants.length ? allRows.filter((row) => participants.every((id) => participantsOf(row.root, replyAuthors).includes(id))) : allRows
    // Unread reads the same badge the row shows, so a thread leaves the list as it is read (useReadStateVersion above re-renders).
    // A thread from your list counts as unread exactly as the badge counts it.
    const isUnread = (rootMessageId: string) => {
        const listing = myListings.get(rootMessageId)
        return listing ? hasUnread(orgId, listing) : threadBadge(orgId, spaceId, rootMessageId, direct).unread > 0
    }
    // Before this device has read state for a thread, its listing's counts stand in, as they do for the badge.
    const rowBadge = (rootMessageId: string) => {
        const badge = threadBadge(orgId, spaceId, rootMessageId, direct)
        const listing = myListings.get(rootMessageId)
        if (badge.unread > 0 || !listing || getThreadReadState(orgId, spaceId, rootMessageId) || listing.unreadReplies === 0) return badge
        return { unread: listing.unreadReplies, forYou: direct ? listing.unreadReplies : Math.min(listing.unreadReplies, listing.unreadMentions) }
    }
    const rows = filter === 'unread' ? withPeople.filter((row) => isUnread(row.rootMessageId)) : withPeople
    // The Archived list loads whole: no stream paging there.
    const pagesStream = !archived
    const scroll = useThreadsScroll(`spaces:threads-scroll:${memoryKey}:${filter}:${archived}:${savedParticipants ?? ''}`, {
        loaded, hasMore: pagesStream && hasMore, loadingOlder, onLoadOlder, rowCount: rows.length,
    })
    const nameOf = (memberId: string) => memberNames.get(memberId) ?? 'Unknown member'
    const chosenNames = new Intl.ListFormat('en', { type: 'conjunction' }).format(participants.map(nameOf))
    const participantOptions = [...new Set(allRows.flatMap((row) => participantsOf(row.root, replyAuthors)))]
    const archivedCount = useMemo(() => threadRows(topics, [], archivedPlain, filter, true, selfMemberId).length, [topics, archivedPlain, filter, selfMemberId])
    const manage = async (id: string, action: spaces.SpacesManageTopicAction) => {
        setPending(`${spaceId}/${topics.find((t) => t.id === id)?.rootMessageId ?? id}`)
        try {
            await invokeSpace('spaces:manageTopic', { orgId, spaceId, topicId: id, action })
            await refreshSpaceFeed(orgId, spaceId)
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not update the discussion')
        } finally { setPending(null) }
    }
    const archivePlain = async (root: spaces.Message, archive: boolean) => {
        setPending(`${spaceId}/${root.id}`)
        try {
            const res = await invokeSpace('spaces:archiveThread', { orgId, spaceId, rootMessageId: root.id, archived: archive })
            updateStreamMessage(orgId, spaceId, res.root)
            setFetchedArchived((prev) => [...prev.filter((m) => m.id !== res.root.id), res.root])
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not archive the thread')
        } finally { setPending(null) }
    }
    // A session's title (harbor setSession, 2026-11-06), from the same Rename as a discussion's.
    const renameSession = async (rootMessageId: string, title: string) => {
        setPending(`${spaceId}/${rootMessageId}`)
        try {
            const res = await invokeSpace('spaces:setSession', { orgId, spaceId, rootMessageId, session: { title } })
            updateStreamMessage(orgId, spaceId, res.root)
        } catch (error) {
            toast.error(error instanceof Error ? error.message : 'Could not rename the session')
        } finally { setPending(null) }
    }
    const items: ThreadItem[] = rows.map(({ rootMessageId, topic, root, activityAt }) => ({
        spaceId, rootMessageId, root, topic, activityAt,
        title: resolveMentions(threadTitleOf(topic, root), memberNames, spaceNames),
        people: participantsOf(root, replyAuthors),
        badge: rowBadge(rootMessageId),
        direct,
        working: (presence.working.get(rootMessageId)?.length ?? 0) > 0,
    }))
    return <Page scrollRef={scroll.ref} onScroll={scroll.onScroll} label="Threads" title="Threads" count={rows.length}
        description="Every conversation in this space. Unread shows the ones with replies you haven’t read."
        toolbar={<>
            <Segmented label="Show threads" value={filter} onChange={setFilter}
                options={[{ value: 'all', label: 'All' }, { value: 'unread', label: 'Unread' }, { value: 'sessions', label: 'Sessions', icon: THREAD_KIND_ICON.session }, { value: 'huddles', label: 'Huddles', icon: THREAD_KIND_ICON.huddle }, { value: 'mine', label: 'By me' }]} />
            <Segmented label="Show" value={archiveFilter} onChange={setArchiveFilter}
                options={[{ value: 'active', label: 'Active' }, { value: 'unfollowed', label: 'Unfollowed', count: unfollowedCount }, { value: 'archived', label: 'Archived', count: archivedCount }]} />
            <ParticipantFilter chosen={participants} options={participantOptions} nameOf={nameOf} onChange={setParticipants} />
        </>}>
        <ThreadList items={items} nameOf={nameOf} writable={writable} pendingKey={pending} selectedRootMessageId={selectedRootMessageId} inline={inline}
            actions={{
                onOpen: (item) => onOpen(item.rootMessageId),
                onPrefetch: (item) => prefetchThread(orgId, spaceId, item.rootMessageId),
                onCopyLink: (item) => void copySpacesLink(messageUrl(orgAddress, spaceId, item.rootMessageId)),
                onArchive: (item, archive) => item.topic
                    ? void manage(item.topic.id, { action: archive ? 'archive' : 'unarchive' })
                    : item.root && void archivePlain(item.root, archive),
                onRename: (item, title) => item.topic ? manage(item.topic.id, { action: 'retitle', title }) : renameSession(item.rootMessageId, title),
                onRemoveTopic: (item) => item.topic && void manage(item.topic.id, { action: 'remove' }),
            }} />
        {rows.length === 0 && (!loaded
            ? <p className="px-3 py-12 text-base text-muted-foreground">Loading threads…</p>
            : archived
                ? <EmptyState icon={<Archive />} title="No archived threads">Archived threads stay readable here. A new reply brings one back.</EmptyState>
                : archiveFilter === 'unfollowed'
                    ? <EmptyState icon={<EyeOff />} title="No unfollowed threads">Unfollow a thread from its header to take it out of your messages and sidebar. It waits here, and Follow brings it back.</EmptyState>
                : filter === 'huddles'
                    ? <EmptyState icon={<THREAD_KIND_ICON.huddle />} title="No huddles">Start one with the headphones button at the top of the space. Its summary and tasks show up here.</EmptyState>
                : filter === 'sessions'
                    ? <EmptyState icon={<THREAD_KIND_ICON.session />} title="No sessions">Type /session and a title in the message box to start one. End it from its ⋯ menu when the work is done.</EmptyState>
                : filter === 'unread'
                    ? <EmptyState icon={<CheckCheck />} title="You’re all caught up">Threads with replies you haven’t read show up here.</EmptyState>
                    : participants.length
                        ? <EmptyState icon={<Users />} title={`No threads with ${chosenNames}`}>
                            Threads with {chosenNames} in them show up here. <TextButton type="button" variant="link" onClick={() => setParticipants([])}>Show everyone</TextButton>
                        </EmptyState>
                    : filter === 'mine'
                        ? <EmptyState icon={<THREAD_KIND_ICON.thread />} title="No threads started by you">Threads whose first message you posted show up here.</EmptyState>
                        : <EmptyState icon={<THREAD_KIND_ICON.thread />} title="No threads yet">Reply to a message to start a thread.</EmptyState>)}
        {pagesStream && hasMore && <Button type="button" size="sm" variant="ghost" className="mt-3" disabled={loadingOlder} onClick={onLoadOlder}>
            {loadingOlder ? 'Loading…' : 'Load older threads'}
        </Button>}
    </Page>
}
