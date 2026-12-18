import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react'
import { Bell, CheckCheck, RefreshCw } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { Switch } from '@/components/kit/switch'
import { Segmented } from '@/components/kit/segmented'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { dayKey, formatDayLabel } from '@/lib/spaces-conventions'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { useOrgRoster } from '@/hooks/use-space-members'
import { activityFor, affectsActivity, type ActivityTab } from '@/lib/spaces-activity-cache'
import { filingCounts, foldConversations, type Conversation } from '@/lib/spaces-activity-conversations'
import { useMyThreads } from '@/lib/spaces-my-threads'
import { getSpaceReadState, getThreadFollowState, loadUnread, markStreamRead, markThreadRead, useReadStateVersion } from '@/lib/spaces-read-state'
import { toast } from '@/components/kit/toast'
import { targetOf, type ActivityTarget } from '@/lib/spaces-activity'
import { ACTIVITY_DESCRIPTION } from '@/components/spaces/activity-tabs'
import { ActivityConversationRow } from '@/components/spaces/activity-conversation-row'
export type { ActivityTarget } from '@/lib/spaces-activity'
import { cn } from '@/lib/utils'
import { EmptyState, ErrorState, Page, SectionTitle } from '@/components/kit/page'
import { ActivitySkeleton } from '@/components/spaces/spaces-skeleton'
import { List } from '@/components/kit/list'

// Activity (layer 3, 2026-09-10): everything that involves you in this org,
// newest first — the org's query (spaces:getActivity), not a client-side
// fold. Slack's Activity tab, cut to what the org can decide today: mentions,
// @here, DMs, replies in threads you follow, reactions on your messages.
// Unread is the read marks' answer (reading in place clears it); reactions
// clear with their conversation’s read mark.
//
// One row per conversation since 2026-12-17 (Ramnique in rowboat, "activity
// view improvements": "not effective at communicating what i've missed. Its
// hard to relate to actual conversations"). The query is still the org's and
// still in events; the page folds them into the threads and DMs they belong
// to (lib/spaces-activity-conversations.ts) and names each from the Threads
// page's listing. The tabs were the kinds of event (Mentions, DMs, Replies,
// Reactions) and are now what a conversation asks of you: a kind is a line
// on its row. One page serves every tab, so a tab change asks the org nothing.

type Tab = ActivityTab
const TAB_LABELS: Array<{ value: Tab; label: string }> = [
    { value: 'all', label: 'All' },
    { value: 'needs_you', label: 'Needs you' },
    { value: 'agents', label: 'Agent updates' },
    { value: 'fyi', label: 'FYI' },
]
const EMPTY_TAB: Record<Exclude<Tab, 'all'>, { title: string; body: string }> = {
    needs_you: { title: 'Nothing needs you', body: 'No one who mentioned or messaged you here is waiting on an answer.' },
    agents: { title: 'No agent updates', body: 'Nothing here is from an agent, and none is at work in these conversations.' },
    fyi: { title: 'Nothing else', body: 'Everything here needs you or is an agent’s update.' },
}
// The org's largest page: a row is a conversation now, so a page of events is far fewer rows than it was at 40.
const PAGE = 100
const RELOAD_DEBOUNCE_MS = 1_000

type Page = spaces.SpacesActivityPage

export function ActivityView({ org, active = true, onOpenMessage, tabs: halves }: {
    org: OrgWithSpaces
    /** The page's What's new / All threads tabs (activity-tabs.tsx, 2026-12-18). */
    tabs?: ReactNode
    /** False while kept mounted but hidden — no marking seen, no reloads. */
    active?: boolean
    onOpenMessage: (target: ActivityTarget) => void
}) {
    const cache = activityFor(org.id)
    const [tab, setTabState] = useState<Tab>(cache.tab)
    const [unreadOnly, setUnreadOnlyState] = useState(cache.unreadOnly)
    const setTab = (next: Tab) => { cache.tab = next; setTabState(next) }
    const setUnreadOnly = (next: boolean) => { cache.unreadOnly = next; setUnreadOnlyState(next) }
    const cacheKey = unreadOnly ? 'unread' : 'all'
    const [page, setPage] = useState<Page | null>(() => cache.pages.get(cacheKey) ?? null)
    const [shownKey, setShownKey] = useState(cacheKey)
    // A filter change paints that filter's cached page at once (or nothing,
    // never the previous filter's rows) while it loads.
    if (shownKey !== cacheKey) {
        setShownKey(cacheKey)
        setPage(cache.pages.get(cacheKey) ?? null)
    }
    const [loading, setLoading] = useState(false)
    const [more, setMore] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const generation = useRef(0)
    const unreadId = useId()

    const query = useMemo(
        () => ({ orgId: org.id, ...(unreadOnly ? { unread: true } : {}), limit: PAGE }),
        [org.id, unreadOnly],
    )

    const load = useCallback(async () => {
        const gen = ++generation.current
        setLoading(true)
        setError(null)
        try {
            const next = await window.ipc.invoke('spaces:getActivity', query)
            const entry = activityFor(query.orgId)
            entry.pages.set(cacheKey, next)
            entry.stale.delete(cacheKey)
            if (gen !== generation.current) return
            setPage(next)
        } catch (err) {
            if (gen !== generation.current) return
            setError(err instanceof Error ? err.message : 'Could not load activity')
        } finally {
            if (gen === generation.current) setLoading(false)
        }
    }, [query, cacheKey])

    // Fetch only what the cache can't answer: a filter never loaded, or one a
    // feed event has made stale since.
    useEffect(() => {
        const entry = activityFor(org.id)
        if (entry.pages.has(cacheKey) && !entry.stale.has(cacheKey)) return
        void load()
    }, [org.id, cacheKey, load])

    // Live while showing: the same events, coalesced into one quiet refetch
    // of the first page. The org's query is the truth, not a fold.
    useEffect(() => {
        if (!active) return
        let timer: ReturnType<typeof setTimeout> | null = null
        const schedule = () => {
            if (timer) return
            timer = setTimeout(() => {
                timer = null
                void load()
            }, RELOAD_DEBOUNCE_MS)
        }
        const off = subscribeSpacesFeed((event) => {
            if (event.orgId !== org.id || !('frame' in event)) return
            if (affectsActivity(event.frame)) schedule()
        })
        return () => {
            off()
            if (timer) clearTimeout(timer)
        }
    }, [active, org.id, load])

    // "Mark all read" (2026-09-11): the org moves every mark at once — streams
    // to head, involved threads to their newest reply, reactions seen — then
    // the snapshot refetch clears the rail and this list reloads. Other
    // devices hear the read_mark echoes.
    const [clearing, setClearing] = useState(false)
    const markAllRead = async () => {
        if (clearing) return
        setClearing(true)
        try {
            await window.ipc.invoke('spaces:readAll', { orgId: org.id })
            await loadUnread(org.id, org.memberId)
            await load()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not mark everything read')
        } finally {
            setClearing(false)
        }
    }

    const loadMore = async () => {
        if (!page?.nextCursor || more) return
        setMore(true)
        try {
            const next = await window.ipc.invoke('spaces:getActivity', { ...query, cursor: page.nextCursor })
            setPage((prev) => {
                const merged = prev ? { ...next, items: [...prev.items, ...next.items], names: { ...prev.names, ...next.names } } : next
                activityFor(org.id).pages.set(cacheKey, merged)
                return merged
            })
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not load more')
        } finally {
            setMore(false)
        }
    }

    // Names and kinds come from the org's roster, with the page's own names for
    // anyone the roster has not loaded yet.
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map([...roster.map((m) => [m.id, m.displayName] as const), ...Object.entries(page?.names ?? {})]), [roster, page?.names])
    const agents = useMemo(() => new Map(roster.filter((m) => m.kind === 'agent').map((m) => [m.id, m])), [roster])
    const spaceNames = useSpaceNames(org.id)
    const { threads } = useMyThreads(active ? org.id : null)
    const readVersion = useReadStateVersion()
    const conversations = useMemo(
        () => foldConversations(page?.items ?? [], {
            listings: threads,
            isAgent: (memberId) => agents.has(memberId),
            isUnfollowed: (spaceId, rootMessageId) => getThreadFollowState(org.id, spaceId, rootMessageId) === 'unfollowed',
        }),
        // readVersion: a follow or an unfollow changes what "you replied" can know.
        // eslint-disable-next-line react-hooks/exhaustive-deps
        [page?.items, threads, agents, org.id, readVersion],
    )
    const counts = useMemo(() => filingCounts(conversations), [conversations])
    const tabs = useMemo(() => TAB_LABELS.map((t) => ({ ...t, count: t.value === 'all' ? conversations.length : counts[t.value] })), [conversations.length, counts])
    const shown = tab === 'all' ? conversations : conversations.filter((c) => c.filing === tab)
    const groups = groupByDay(shown)

    const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
    const toggle = (key: string) => setOpened((prev) => {
        const next = new Set(prev)
        if (!next.delete(key)) next.add(key)
        return next
    })
    // "Mark read" on a row moves that conversation's mark, as reading it would,
    // and the row reads as read at once: the org's page catches up on its next
    // load. Kept by what was newest then, so a later message shows unread again.
    const [marked, setMarked] = useState<ReadonlyMap<string, string>>(() => new Map())
    const isUnread = (c: Conversation) => c.unread && !((marked.get(c.key) ?? '') >= c.at)
    const markRead = (c: Conversation) => {
        // Through the space's head, so a reaction (which has an offset of its own, past its message's) reads too.
        const offset = Math.max(getSpaceReadState(org.id, c.spaceId)?.head ?? 0, ...c.messages.map((i) => i.message.offset), ...c.reactions.map((i) => i.message.offset))
        if (c.kind === 'thread' && c.rootMessageId) markThreadRead(org.id, c.spaceId, c.rootMessageId, offset)
        else if (c.kind === 'direct') markStreamRead(org.id, c.spaceId, offset)
        setMarked((prev) => new Map(prev).set(c.key, c.at))
    }

    return (
        <Page
            label="Activity"
            title="Activity"
            description={halves ? ACTIVITY_DESCRIPTION : 'Conversations with something new for you, newest first.'}
            actions={<>
                <IconButton variant="ghost" size="lg" onClick={() => void load()} tooltip="Refresh" label="Refresh">
                    <RefreshCw className={cn('size-4', loading && 'animate-spin')} />
                </IconButton>
                <Button variant="outline" size="sm" onClick={() => void markAllRead()} disabled={clearing} tooltip="Mark everything read — every space, thread and reaction">
                    <CheckCheck className="size-4" /> Mark all read
                </Button>
            </>}
            toolbar={<>
                {halves}
                <Segmented label="Show" value={tab} options={tabs} onChange={setTab} />
                <label htmlFor={unreadId} className="ml-auto flex cursor-pointer select-none items-center gap-2 text-sm text-muted-foreground">
                    Unread only
                    <Switch id={unreadId} checked={unreadOnly} onCheckedChange={setUnreadOnly} className="h-5 w-8 [&_[data-slot=switch-thumb]]:size-4" />
                </label>
            </>}
        >
            {/* The kit's states (2026-12-10, "pages look the same"): an error says what failed and offers to try again. */}
            {error && <ErrorState title="Could not load activity" onRetry={() => void load()}>{error}</ErrorState>}
            {!error && page && page.items.length === 0 && !loading && (
                <EmptyState icon={<Bell />} title={unreadOnly ? 'You’re all caught up' : 'Nothing here yet'}>
                    {unreadOnly ? 'Nothing unread for you.' : 'Mentions, DMs, replies in threads you follow and reactions on your messages land here.'}
                </EmptyState>
            )}
            {/* A tab with nothing in it, on a page that has rows: say which. */}
            {!error && page && page.items.length > 0 && shown.length === 0 && tab !== 'all' && (
                <EmptyState icon={<Bell />} title={EMPTY_TAB[tab].title}>{EMPTY_TAB[tab].body}</EmptyState>
            )}
            {/* A filter not loaded yet paints the list's shape, not a spinner (2026-12-11, "skeleton in activity" in rowboat). */}
            {!error && !page && <ActivitySkeleton />}
            {groups.map((group) => (
                <section key={group.day} className="mb-4 pt-2">
                    <SectionTitle size="label" className="mx-3 mb-1.5">{formatDayLabel(group.conversations[0]!.at)}</SectionTitle>
                    <List variant="plain">
                        {group.conversations.map((c) => (
                            <ActivityConversationRow key={c.key} conversation={c} names={names} spaceNames={spaceNames} agents={agents}
                                unread={isUnread(c)} open={opened.has(c.key)} onToggle={() => toggle(c.key)}
                                onOpen={(item) => onOpenMessage(targetOf(org.id, item))}
                                {...(c.kind === 'message' ? {} : { onMarkRead: () => markRead(c) })} />
                        ))}
                    </List>
                </section>
            ))}
            {page?.nextCursor && (
                <div className="flex justify-center py-3">
                    <Button variant="outline" size="sm" onClick={() => void loadMore()} disabled={more}>
                        {more ? 'Loading…' : 'Show older'}
                    </Button>
                </div>
            )}
        </Page>
    )
}

/** Conversations under the day their newest message or reaction fell on. */
function groupByDay(conversations: Conversation[]): Array<{ day: string; conversations: Conversation[] }> {
    const out: Array<{ day: string; conversations: Conversation[] }> = []
    for (const c of conversations) {
        const day = dayKey(c.at)
        const last = out[out.length - 1]
        if (last && last.day === day) last.conversations.push(c)
        else out.push({ day, conversations: [c] })
    }
    return out
}
