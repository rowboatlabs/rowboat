import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, Bell, CheckCheck, ListFilter, RefreshCw } from 'lucide-react'
import type { spaces } from '@x/shared'
import { messageUrl } from '@x/shared/dist/spaces.js'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Segmented } from '@/components/kit/segmented'
import { useSpaceNames, type OrgWithSpaces } from '@/hooks/use-spaces'
import { dayKey, formatDayLabel } from '@/lib/spaces-conventions'
import { subscribeSpacesFeed } from '@/lib/spaces-feed'
import { useOrgRoster } from '@/hooks/use-space-members'
import { useThreadsPreference } from '@/hooks/use-threads-view-memory'
import { activityFor, affectsActivity, type ActivityTab } from '@/lib/spaces-activity-cache'
import { conversationHeading, conversationPeople, foldConversations, withQuietThreads, type Conversation } from '@/lib/spaces-activity-conversations'
import { hasUnread, refreshMyThreads, useMyThreads } from '@/lib/spaces-my-threads'
import { getSpaceReadState, getThreadFollowState, loadUnread, markStreamRead, markThreadRead, useReadStateVersion } from '@/lib/spaces-read-state'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { invokeSpace } from '@/lib/spaces-invoke'
import { isHuddleSession } from '@/lib/huddle-session'
import { toast } from '@/components/kit/toast'
import { targetOf, type ActivityTarget } from '@/lib/spaces-activity'
import { ActivityConversationRow } from '@/components/spaces/activity-conversation-row'
import { ThreadRowMenu, type ThreadItem } from '@/components/spaces/thread-list'
export type { ActivityTarget } from '@/lib/spaces-activity'
import { cn } from '@/lib/utils'
import { EmptyState, ErrorState, Page, SectionTitle } from '@/components/kit/page'
import { ActivitySkeleton } from '@/components/spaces/spaces-skeleton'
import { List } from '@/components/kit/list'
import { useI18n, type MessageKey } from '@/i18n'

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
// to (lib/spaces-activity-conversations.ts) and names each from the reader's
// thread listing. A kind of event is a line on its row.
//
// One list since 2026-12-18 (Arjun in rowboat: "Activity and threads, just be
// a single section"). The rail had a Threads row and page beside this one,
// listing mostly the same conversations in another row. Now every thread of
// yours that Activity holds nothing on is a row here too (withQuietThreads),
// with the Threads page's menu; "what's new" is the Unread pill, and that
// page's kind, space and people filters are the Filter menu. The pills are
// All, Unread, Needs you, Agent updates and Archived: FYI went (in a list of
// everything it was nearly everything), and "Unread only" was a switch.
//
// The Messages tab since 2026-12-19 (Arjun in rowboat, "common cal and
// tasks"): the page gained a calendar and a task list across every space, as
// tabs (activity-tabs.tsx), and this list is the first. The pills, the Filter
// menu and Mark all read are this tab's alone.

type Tab = ActivityTab
const EMPTY_TAB_KEYS: Record<Exclude<Tab, 'all'>, { title: MessageKey; body: MessageKey }> = {
    unread: { title: 'activity.caughtUpTitle', body: 'activity.caughtUpBody' },
    needs_you: { title: 'activity.needsYouTitle', body: 'activity.needsYouBody' },
    agents: { title: 'activity.agentsTitle', body: 'activity.agentsBody' },
    archived: { title: 'activity.archivedTitle', body: 'activity.archivedBody' },
}
// The org's largest page: a row is a conversation, so a page of events is far fewer rows than it was at 40.
const PAGE = 100
const RELOAD_DEBOUNCE_MS = 1_000

type Page = spaces.SpacesActivityPage

/** The Threads page's kinds (2026-11-05), now a choice in the Filter menu. */
type Kind = 'all' | 'named' | 'sessions' | 'huddles' | 'mine'
const KIND_KEYS: Array<{ value: Kind; labelKey: MessageKey }> = [
    { value: 'all', labelKey: 'activity.kindAll' },
    { value: 'named', labelKey: 'activity.kindDiscussions' },
    { value: 'sessions', labelKey: 'sidebar.sessions' },
    { value: 'huddles', labelKey: 'activity.kindHuddles' },
    { value: 'mine', labelKey: 'activity.kindMine' },
]

/** A kind is a thread's: a DM's stream and a lone message have none. */
function ofKind(c: Conversation, kind: Kind, selfMemberId: string): boolean {
    if (kind === 'all') return true
    const root = c.listing?.root
    if (!root) return false
    if (kind === 'sessions') return !!root.session && !c.listing?.topic
    if (kind === 'huddles') return isHuddleSession(root.session) && !c.listing?.topic
    if (kind === 'named') return !!c.listing?.topic
    return root.author.memberId === selfMemberId
}

const list = (raw: string | null) => raw?.split(',').filter(Boolean) ?? []

/**
 * One of the org's Activity pages, everything or only what is unread, kept
 * across mounts (lib/spaces-activity-cache.ts) and reloaded quietly while it
 * shows and a frame says it changed.
 */
function useActivityPage(orgId: string, key: 'all' | 'unread', wanted: boolean, active: boolean) {
    const [page, setPage] = useState<Page | null>(() => activityFor(orgId).pages.get(key) ?? null)
    const [loading, setLoading] = useState(false)
    const [more, setMore] = useState(false)
    const [error, setError] = useState<string | null>(null)
    const generation = useRef(0)
    const query = useMemo(() => ({ orgId, ...(key === 'unread' ? { unread: true } : {}), limit: PAGE }), [orgId, key])

    const load = useCallback(async () => {
        const gen = ++generation.current
        setLoading(true)
        setError(null)
        try {
            const next = await window.ipc.invoke('spaces:getActivity', query)
            const entry = activityFor(query.orgId)
            entry.pages.set(key, next)
            entry.stale.delete(key)
            if (gen !== generation.current) return
            setPage(next)
        } catch (err) {
            if (gen !== generation.current) return
            setError(err instanceof Error ? err.message : 'Could not load activity')
        } finally {
            if (gen === generation.current) setLoading(false)
        }
    }, [query, key])

    // Fetch only what the cache can't answer: a page never loaded, or one a
    // feed event has made stale since.
    useEffect(() => {
        if (!wanted) return
        const entry = activityFor(orgId)
        if (entry.pages.has(key) && !entry.stale.has(key)) return
        void load()
    }, [orgId, key, wanted, load])

    // Live while showing: the same events, coalesced into one quiet refetch
    // of the first page. The org's query is the truth, not a fold.
    useEffect(() => {
        if (!active || !wanted) return
        let timer: ReturnType<typeof setTimeout> | null = null
        const off = subscribeSpacesFeed((event) => {
            if (event.orgId !== orgId || !('frame' in event) || !affectsActivity(event.frame) || timer) return
            timer = setTimeout(() => {
                timer = null
                void load()
            }, RELOAD_DEBOUNCE_MS)
        })
        return () => {
            off()
            if (timer) clearTimeout(timer)
        }
    }, [active, wanted, orgId, load])

    const loadMore = async () => {
        if (!page?.nextCursor || more) return
        setMore(true)
        try {
            const next = await window.ipc.invoke('spaces:getActivity', { ...query, cursor: page.nextCursor })
            setPage((prev) => {
                const merged = prev ? { ...next, items: [...prev.items, ...next.items], names: { ...prev.names, ...next.names } } : next
                activityFor(orgId).pages.set(key, merged)
                return merged
            })
        } catch (err) {
            setError(err instanceof Error ? err.message : 'Could not load more')
        } finally {
            setMore(false)
        }
    }
    return { page, loading, more, error, load, loadMore }
}

export function ActivityView({ org, active = true, tabs: sectionTabs, onOpenMessage }: {
    org: OrgWithSpaces
    /** False while kept mounted but hidden — no marking seen, no reloads. */
    active?: boolean
    /** The Activity page's tabs (ActivityTabs, 2026-12-19): this list is its Messages tab. */
    tabs?: ReactNode
    onOpenMessage: (target: ActivityTarget) => void
}) {
    const cache = activityFor(org.id)
    const { t: tr } = useI18n()
    const [tab, setTabState] = useState<Tab>(cache.tab)
    const setTab = (next: Tab) => { cache.tab = next; setTabState(next) }
    // The Threads page's filters, under the keys it kept them in, so what you had chosen there still holds.
    const [kind, setKind] = useThreadsPreference<Kind>(`spaces:my-threads-kind:${org.id}`, (raw) => raw === 'named' || raw === 'sessions' || raw === 'huddles' || raw === 'mine' ? raw : 'all')
    const [savedPeople, setSavedPeople] = useThreadsPreference(`spaces:my-threads-participant:${org.id}`, (raw) => raw || null)
    const [savedSpaces, setSavedSpaces] = useThreadsPreference(`spaces:my-threads-space:${org.id}`, (raw) => raw || null)
    const people = useMemo(() => list(savedPeople), [savedPeople])
    const chosenSpaces = useMemo(() => list(savedSpaces), [savedSpaces])
    const filters = (kind === 'all' ? 0 : 1) + (people.length ? 1 : 0) + (chosenSpaces.length ? 1 : 0)
    const clearFilters = () => { setKind('all'); setSavedPeople(null); setSavedSpaces(null) }

    const everything = useActivityPage(org.id, 'all', true, active)
    // What is unread reaches further back than a page of everything does, so its pill asks the org for it.
    const unreadOnly = useActivityPage(org.id, 'unread', tab === 'unread', active)
    const current = tab === 'unread' ? unreadOnly : everything
    const { page } = everything

    // The reader's archived threads: fetched on open (the pill carries their count) and after a change.
    const [ended, setEnded] = useState<spaces.ThreadListing[] | null>(null)
    const loadArchived = async () => {
        try {
            setEnded((await invokeSpace('spaces:myThreads', { orgId: org.id, archived: true })).threads)
        } catch {
            setEnded([])
        }
    }
    useEffect(() => {
        if (active) void loadArchived()
    }, [active, org.id]) // eslint-disable-line react-hooks/exhaustive-deps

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
            await Promise.all([current.load(), refreshMyThreads(org.id)])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : tr('activity.markAllReadFailed'))
        } finally {
            setClearing(false)
        }
    }

    // Names and kinds come from the org's roster, with the page's own names for
    // anyone the roster has not loaded yet.
    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map([...roster.map((m) => [m.id, m.displayName] as const), ...Object.entries(page?.names ?? {}), ...Object.entries(unreadOnly.page?.names ?? {})]), [roster, page?.names, unreadOnly.page?.names])
    const agents = useMemo(() => new Map(roster.filter((m) => m.kind === 'agent').map((m) => [m.id, m])), [roster])
    const spaceNames = useSpaceNames(org.id)
    const { threads } = useMyThreads(active ? org.id : null)
    const readVersion = useReadStateVersion()
    const lists = useMemo(() => {
        const opts = {
            listings: threads,
            isAgent: (memberId: string) => agents.has(memberId),
            isUnfollowed: (spaceId: string, rootMessageId: string) => getThreadFollowState(org.id, spaceId, rootMessageId) === 'unfollowed',
        }
        const unreadOf = (t: spaces.ThreadListing) => hasUnread(org.id, t)
        return {
            all: withQuietThreads(foldConversations(page?.items ?? [], opts), threads, unreadOf),
            // Until the org's unread page arrives, what is unread among everything loaded.
            unread: unreadOnly.page ? withQuietThreads(foldConversations(unreadOnly.page.items, opts), threads.filter(unreadOf), unreadOf) : null,
            archived: withQuietThreads([], ended ?? [], () => false),
        }
        // readVersion: a mark, a follow or an unfollow changes what is unread and what "you replied" can know.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [page?.items, unreadOnly.page, threads, ended, agents, org.id, readVersion])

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

    const narrowed = (conversations: Conversation[]) => conversations.filter((c) =>
        ofKind(c, kind, org.memberId)
        && (chosenSpaces.length === 0 || chosenSpaces.includes(c.spaceId))
        && (people.length === 0 || people.every((id) => conversationPeople(c).includes(id))))
    const all = narrowed(lists.all)
    const byTab: Record<Tab, Conversation[]> = {
        all,
        unread: (lists.unread ? narrowed(lists.unread) : all).filter(isUnread),
        needs_you: all.filter((c) => c.filing === 'needs_you'),
        agents: all.filter((c) => c.filing === 'agents'),
        archived: narrowed(lists.archived),
    }
    const tabs = [
        { value: 'all' as const, label: tr('common.all') },
        { value: 'unread' as const, label: tr('activity.tabUnread'), count: byTab.unread.length },
        { value: 'needs_you' as const, label: tr('activity.tabNeedsYou'), count: byTab.needs_you.length },
        { value: 'agents' as const, label: tr('activity.tabAgents'), count: byTab.agents.length },
        { value: 'archived' as const, label: tr('activity.tabArchived'), count: byTab.archived.length },
    ]
    const shown = byTab[tab]
    const groups = groupByDay(shown)
    const loaded = tab === 'archived' ? ended !== null : !!page
    const error = tab === 'archived' ? null : current.error

    // What the Filter menu offers: the spaces and people of what is listed, before those two filters narrow it.
    const offered = (tab === 'archived' ? lists.archived : lists.all).filter((c) => ofKind(c, kind, org.memberId))
    const whereOf = (c: Conversation) => c.spaceKind === 'direct' ? spaceNames.get(c.spaceId) ?? c.spaceName : `#${c.spaceName}`
    const spaceLabel = new Map(offered.map((c) => [c.spaceId, whereOf(c)]))
    const spaceOptions = [...new Set([...spaceLabel.keys(), ...chosenSpaces])].sort((a, b) => (spaceLabel.get(a) ?? '').localeCompare(spaceLabel.get(b) ?? ''))
    const nameOf = (memberId: string) => names.get(memberId) ?? tr('activity.unknownMember')
    const peopleOptions = [...new Set([...offered.flatMap(conversationPeople), ...people])].filter((id) => id !== org.memberId).sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
    const toggle = (chosen: string[], id: string, save: (raw: string | null) => void) => {
        const next = chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id]
        save(next.length ? next.join(',') : null)
    }

    const [opened, setOpened] = useState<ReadonlySet<string>>(() => new Set())
    const togglePeek = (key: string) => setOpened((prev) => {
        const next = new Set(prev)
        if (!next.delete(key)) next.add(key)
        return next
    })

    // A thread's own menu (thread-list.tsx), as its Threads-page row had: one change, then the lists again.
    const [pending, setPending] = useState<string | null>(null)
    const [renaming, setRenaming] = useState<{ key: string; title: string } | null>(null)
    const act = async (key: string, run: () => Promise<unknown>, failure: string) => {
        setPending(key)
        try {
            await run()
            await Promise.all([refreshMyThreads(org.id), loadArchived()])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : failure)
        } finally {
            setPending(null)
        }
    }
    const menuFor = (c: Conversation, title: string) => {
        const t = c.listing
        if (!t) return {}
        const manage = (action: spaces.SpacesManageTopicAction) =>
            act(c.key, () => invokeSpace('spaces:manageTopic', { orgId: org.id, spaceId: t.spaceId, topicId: t.topic!.id, action }), tr('activity.updateDiscussionFailed'))
        const item: ThreadItem = { spaceId: t.spaceId, rootMessageId: t.root.id, root: t.root, ...(t.topic ? { topic: t.topic } : {}), title, activityAt: t.lastActivityAt, people: [], badge: { unread: 0, forYou: 0 } }
        const rename = async () => {
            const next = renaming?.title.trim()
            if (!next) return
            await (t.topic
                ? manage({ action: 'retitle', title: next })
                : act(c.key, () => invokeSpace('spaces:setSession', { orgId: org.id, spaceId: t.spaceId, rootMessageId: t.root.id, session: { title: next } }), tr('activity.renameSessionFailed')))
            setRenaming(null)
        }
        return {
            menu: <ThreadRowMenu item={item} writable pending={pending === c.key} onRename={() => setRenaming({ key: c.key, title })}
                actions={{
                    onCopyLink: () => void copySpacesLink(messageUrl(org.address, t.spaceId, t.root.id)),
                    onArchive: (_, archive) => t.topic
                        ? void manage({ action: archive ? 'archive' : 'unarchive' })
                        : void act(c.key, () => invokeSpace('spaces:archiveThread', { orgId: org.id, spaceId: t.spaceId, rootMessageId: t.root.id, archived: archive }), tr('activity.archiveThreadFailed')),
                    onRemoveTopic: () => void manage({ action: 'remove' }),
                }} />,
            ...(renaming?.key === c.key ? { rename: {
                title: renaming.title, label: t.topic ? tr('activity.discussionTitle') : tr('activity.sessionTitle'), pending: pending === c.key,
                onChange: (next: string) => setRenaming({ key: c.key, title: next }), onCommit: () => void rename(), onCancel: () => setRenaming(null),
            } } : {}),
        }
    }

    return (
        <Page
            label={tr('tabs.activity')}
            title={tr('tabs.activity')}
            tabs={sectionTabs}
            description={tr('activity.pageDesc')}
            actions={<>
                <IconButton variant="ghost" size="lg" onClick={() => void Promise.all([current.load(), refreshMyThreads(org.id), loadArchived()])} tooltip={tr('activity.refresh')} label={tr('activity.refresh')}>
                    <RefreshCw className={cn('size-4', current.loading && 'animate-spin')} />
                </IconButton>
                <Button variant="outline" size="sm" onClick={() => void markAllRead()} disabled={clearing} tooltip={tr('activity.markAllReadTooltip')}>
                    <CheckCheck className="size-4" /> {tr('activity.markAllRead')}
                </Button>
            </>}
            toolbar={<>
                <Segmented label={tr('activity.show')} value={tab} options={tabs} onChange={setTab} />
                <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                        <Button type="button" size="sm" variant="ghost" aria-pressed={filters > 0} aria-label={filters ? tr('activity.filterCountAria', { count: filters }) : tr('activity.filter')}>
                            <ListFilter className="size-3.5" />{tr('activity.filter')}{filters > 0 && <span className="tabular-nums text-muted-foreground">{filters}</span>}
                        </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="start" className="min-w-48">
                        <DropdownMenuLabel>{tr('activity.kind')}</DropdownMenuLabel>
                        <DropdownMenuRadioGroup value={kind} onValueChange={(next) => setKind(next as Kind)}>
                            {KIND_KEYS.map((k) => <DropdownMenuRadioItem key={k.value} value={k.value}>{tr(k.labelKey)}</DropdownMenuRadioItem>)}
                        </DropdownMenuRadioGroup>
                        <DropdownMenuSeparator />
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>{chosenSpaces.length ? tr('activity.spacesCount', { count: chosenSpaces.length }) : tr('activity.space')}</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
                                {spaceOptions.length === 0 && <DropdownMenuItem disabled>{tr('activity.noSpacesYet')}</DropdownMenuItem>}
                                {/* The menu stays open so several can be picked in one go. */}
                                {spaceOptions.map((id) => <DropdownMenuCheckboxItem key={id} checked={chosenSpaces.includes(id)}
                                    onCheckedChange={() => toggle(chosenSpaces, id, setSavedSpaces)} onSelect={(event) => event.preventDefault()}>
                                    {spaceLabel.get(id) ?? spaceNames.get(id) ?? 'Unknown space'}
                                </DropdownMenuCheckboxItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        <DropdownMenuSub>
                            <DropdownMenuSubTrigger>{people.length ? tr('activity.peopleCount', { count: people.length }) : tr('sidebar.people')}</DropdownMenuSubTrigger>
                            <DropdownMenuSubContent className="max-h-80 overflow-y-auto">
                                {peopleOptions.length === 0 && <DropdownMenuItem disabled>{tr('activity.noOneYet')}</DropdownMenuItem>}
                                {peopleOptions.map((id) => <DropdownMenuCheckboxItem key={id} checked={people.includes(id)}
                                    onCheckedChange={() => toggle(people, id, setSavedPeople)} onSelect={(event) => event.preventDefault()}>
                                    {nameOf(id)}
                                </DropdownMenuCheckboxItem>)}
                            </DropdownMenuSubContent>
                        </DropdownMenuSub>
                        {filters > 0 && <>
                            <DropdownMenuSeparator />
                            <DropdownMenuItem onSelect={clearFilters}>{tr('activity.clearFilters')}</DropdownMenuItem>
                        </>}
                    </DropdownMenuContent>
                </DropdownMenu>
            </>}
        >
            {/* The kit's states (2026-12-10, "pages look the same"): an error says what failed and offers to try again. */}
            {error && <ErrorState title={tr('activity.loadFailed')} onRetry={() => void current.load()}>{error}</ErrorState>}
            {!error && loaded && shown.length === 0 && (filters > 0
                ? <EmptyState icon={<ListFilter />} title={tr('activity.nothingMatches')}>
                    {tr('activity.tryFewerFilters')} <TextButton type="button" variant="link" onClick={clearFilters}>{tr('activity.clearFilters')}</TextButton>
                </EmptyState>
                : tab === 'all'
                    ? <EmptyState icon={<Bell />} title={tr('activity.nothingHereYet')}>{tr('activity.emptyAllBody')}</EmptyState>
                    : <EmptyState icon={tab === 'archived' ? <Archive /> : <Bell />} title={tr(EMPTY_TAB_KEYS[tab].title)}>{tr(EMPTY_TAB_KEYS[tab].body)}</EmptyState>)}
            {/* A list not loaded yet paints its shape, not a spinner (2026-12-11, "skeleton in activity" in rowboat). */}
            {!error && !loaded && <ActivitySkeleton />}
            {loaded && groups.map((group) => (
                <section key={group.day} className="mb-4 pt-2">
                    <SectionTitle size="label" className="mx-3 mb-1.5">{formatDayLabel(group.conversations[0]!.at)}</SectionTitle>
                    <List variant="plain">
                        {group.conversations.map((c) => (
                            <ActivityConversationRow key={c.key} conversation={c} names={names} spaceNames={spaceNames} agents={agents}
                                unread={isUnread(c)} open={opened.has(c.key)} onToggle={() => togglePeek(c.key)}
                                onOpen={(item) => onOpenMessage(item ? targetOf(org.id, item)
                                    : { orgId: org.id, spaceId: c.spaceId, rail: { kind: 'thread', rootMessageId: c.rootMessageId! }, messageId: c.rootMessageId! })}
                                {...(c.kind === 'message' ? {} : { onMarkRead: () => markRead(c) })}
                                {...menuFor(c, conversationHeading(c, names, spaceNames).title)} />
                        ))}
                    </List>
                </section>
            ))}
            {tab !== 'archived' && current.page?.nextCursor && (
                <div className="flex justify-center py-3">
                    <Button variant="outline" size="sm" onClick={() => void current.loadMore()} disabled={current.more}>
                        {current.more ? tr('common.loading') : tr('activity.showOlder')}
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
