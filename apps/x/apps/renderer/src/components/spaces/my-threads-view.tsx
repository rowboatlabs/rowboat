import { useEffect, useMemo, useState } from 'react'
import { Archive, CheckCheck, Users } from 'lucide-react'
import { THREAD_KIND_ICON } from '@/lib/spaces-thread-kind'
import type { spaces } from '@x/shared'
import { messageUrl } from '@x/shared/dist/spaces.js'
import type { OrgWithSpaces } from '@/hooks/use-spaces'
import { useSpaceNames } from '@/hooks/use-spaces'
import { useOrgRoster } from '@/hooks/use-space-members'
import { useThreadsPreference } from '@/hooks/use-threads-view-memory'
import { Segmented } from '@/components/kit/segmented'
import { Button, TextButton } from '@/components/kit/button'
import { ParticipantFilter, SpaceFilter, ThreadList, participantsOf, type ThreadItem } from '@/components/spaces/thread-list'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { invokeSpace } from '@/lib/spaces-invoke'
import { isUnreadThread, refreshMyThreads, useMyThreads } from '@/lib/spaces-my-threads'
import { getThreadReadState, useReadStateVersion } from '@/lib/spaces-read-state'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { resolveMentions } from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { isHuddleSession } from '@/lib/huddle-session'
import { EmptyState, LoadingState, Page } from '@/components/kit/page'

/**
 * Your threads across the server (2026-11-05, "coding session: threads" in
 * Main): every thread you started or follow, in every space, newest activity
 * first, each with where it stands for you. The rows, menus and filters are
 * the space's Threads tab's (thread-list.tsx, 2026-11-06), plus a Space
 * filter; the tab is everyone's threads in one space, this page is yours in
 * all of them.
 */
type Kind = 'all' | 'named' | 'sessions' | 'huddles' | 'mine'

const KINDS = [
    { value: 'all', label: 'All' },
    { value: 'named', label: 'Named', icon: THREAD_KIND_ICON.named },
    { value: 'sessions', label: 'Sessions', icon: THREAD_KIND_ICON.session },
    { value: 'huddles', label: 'Huddles', icon: THREAD_KIND_ICON.huddle },
    { value: 'mine', label: 'By me' },
] as const

function matches(thread: spaces.ThreadListing, kind: Kind, selfMemberId: string): boolean {
    if (kind === 'sessions') return !!thread.root.session && !thread.topic
    if (kind === 'huddles') return isHuddleSession(thread.root.session) && !thread.topic
    if (kind === 'named') return !!thread.topic
    if (kind === 'mine') return thread.root.author.memberId === selfMemberId
    return true
}

const list = (raw: string | null) => raw?.split(',').filter(Boolean) ?? []

export function MyThreadsView({ org, active = true, onOpenThread }: {
    org: OrgWithSpaces
    active?: boolean
    onOpenThread: (spaceId: string, rootMessageId: string) => void
}) {
    const [kind, setKind] = useThreadsPreference<Kind>(`spaces:my-threads-kind:${org.id}`, (raw) => raw === 'named' || raw === 'sessions' || raw === 'huddles' || raw === 'mine' ? raw : 'all')
    const [state, setState] = useThreadsPreference(`spaces:my-threads-archive:${org.id}`, (raw) => raw === 'archived' ? 'archived' : 'active')
    const [savedPeople, setSavedPeople] = useThreadsPreference(`spaces:my-threads-participant:${org.id}`, (raw) => raw || null)
    const [savedSpaces, setSavedSpaces] = useThreadsPreference(`spaces:my-threads-space:${org.id}`, (raw) => raw || null)
    // Unread only (2026-12-13, spaces-ux plans/threads-unread-filter.md): kept per org, like the other filters.
    const [unreadOnlyRaw, setUnreadOnlyRaw] = useThreadsPreference(`spaces:my-threads-unread:${org.id}`, (raw) => raw === '1' ? '1' : null)
    const unreadOnly = unreadOnlyRaw === '1'
    // A thread opened from the filtered list stays until you leave the page or
    // turn the filter off: reading it must not pull the row out from under you.
    const [kept, setKept] = useState<ReadonlySet<string>>(() => new Set())
    const setUnreadOnly = (on: boolean) => { setUnreadOnlyRaw(on ? '1' : null); setKept(new Set()) }
    useReadStateVersion()
    const people = useMemo(() => list(savedPeople), [savedPeople])
    const chosenSpaces = useMemo(() => list(savedSpaces), [savedSpaces])
    const archived = state === 'archived'
    const live = useMyThreads(active ? org.id : null)
    const [ended, setEnded] = useState<spaces.ThreadListing[] | null>(null)
    const [pending, setPending] = useState<string | null>(null)
    // The archived list is fetched on open (its count rides the Archived pill) and after a change.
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

    const spaceIds = useMemo(() => org.spaces.map((s) => s.id), [org.spaces])
    const roster = useOrgRoster(org.id, spaceIds)
    const memberNames = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])
    const spaceNames = useSpaceNames(org.id)
    const nameOf = (memberId: string) => memberNames.get(memberId) ?? 'Unknown member'

    const all = archived ? ended ?? [] : live.threads
    const loaded = archived ? ended !== null : live.loaded
    const ofKind = all.filter((t) => matches(t, kind, org.memberId))
    const unread = (t: spaces.ThreadListing) => isUnreadThread(t, (spaceId, root) => getThreadReadState(org.id, spaceId, root))
    const keyOf = (t: spaces.ThreadListing) => `${t.spaceId}/${t.root.id}`
    const filtered = ofKind.filter((t) =>
        (chosenSpaces.length === 0 || chosenSpaces.includes(t.spaceId)) &&
        (people.length === 0 || people.every((id) => participantsOf(t.root).includes(id))))
    // The filter applies to active threads; archived ones are read in their own pill.
    const filtering = unreadOnly && !archived
    const unreadCount = filtered.filter(unread).length
    const rows = filtering ? filtered.filter((t) => unread(t) || kept.has(keyOf(t))) : filtered
    const archivedCount = (ended ?? []).filter((t) => matches(t, kind, org.memberId)).length
    // A DM's listing carries Harbor's placeholder name ("Direct message"), so
    // it is named for the other person, as the sidebar does (2026-11-06,
    // "thread filter" in Main: every DM read "Direct message").
    const whereOf = (t: spaces.ThreadListing) => t.spaceKind === 'direct' ? spaceNames.get(t.spaceId) ?? t.spaceName : t.spaceName
    const spaceLabel = new Map(all.map((t) => [t.spaceId, whereOf(t)]))
    const directIds = new Set(all.filter((t) => t.spaceKind === 'direct').map((t) => t.spaceId))
    const spaceOptions = [...new Set(ofKind.map((t) => t.spaceId))]
    const participantOptions = [...new Set(ofKind.flatMap((t) => participantsOf(t.root)))]

    const items: ThreadItem[] = rows.map((t) => ({
        spaceId: t.spaceId,
        rootMessageId: t.root.id,
        root: t.root,
        ...(t.topic ? { topic: t.topic } : {}),
        title: resolveMentions(threadTitleOf(t.topic, t.root), memberNames, spaceNames),
        activityAt: t.lastActivityAt,
        people: participantsOf(t.root),
        badge: { unread: t.unreadReplies, forYou: t.unreadMentions },
        direct: t.spaceKind === 'direct',
        spaceName: whereOf(t),
        status: t.status,
    }))

    /** One change to a thread, then both lists again. */
    const act = async (item: ThreadItem, run: () => Promise<unknown>, failure: string) => {
        setPending(`${item.spaceId}/${item.rootMessageId}`)
        try {
            await run()
            await Promise.all([refreshMyThreads(org.id), loadArchived()])
        } catch (err) {
            toast.error(err instanceof Error ? err.message : failure)
        } finally {
            setPending(null)
        }
    }
    const manage = (item: ThreadItem, action: spaces.SpacesManageTopicAction) =>
        act(item, () => invokeSpace('spaces:manageTopic', { orgId: org.id, spaceId: item.spaceId, topicId: item.topic!.id, action }), 'Could not update the discussion')

    return (
        <Page label="Your threads" title="Threads" count={rows.length}
            description="Threads you started or follow, in every space. Start a session with /session and a title in any message box."
            toolbar={<>
                <Segmented label="Show threads" value={kind} options={KINDS} onChange={setKind} />
                <Segmented label="Show" value={state} onChange={setState}
                    options={[{ value: 'active', label: 'Active' }, { value: 'archived', label: 'Archived', count: archivedCount }]} />
                <Button type="button" variant="outline" size="sm" pill aria-pressed={unreadOnly} disabled={archived}
                    tooltip={archived ? 'Unread only applies to active threads' : unreadOnly ? 'Show every thread' : 'Show only threads with something new for you'}
                    onClick={() => setUnreadOnly(!unreadOnly)}>
                    Unread only{!archived && unreadCount > 0 ? ` · ${unreadCount}` : ''}
                </Button>
                <ParticipantFilter chosen={people} options={participantOptions} nameOf={nameOf} onChange={(ids) => setSavedPeople(ids.length ? ids.join(',') : null)} />
                <SpaceFilter chosen={chosenSpaces} options={spaceOptions} nameOf={(id) => spaceLabel.get(id) ?? spaceNames.get(id) ?? 'Unknown space'}
                    isDirect={(id) => directIds.has(id)}
                    onChange={(ids) => setSavedSpaces(ids.length ? ids.join(',') : null)} />
            </>}>
            {!loaded && <LoadingState />}
            <ThreadList items={items} nameOf={nameOf} writable pendingKey={pending}
                actions={{
                    onOpen: (item) => {
                        if (filtering) setKept((prev) => new Set(prev).add(`${item.spaceId}/${item.rootMessageId}`))
                        onOpenThread(item.spaceId, item.rootMessageId)
                    },
                    onCopyLink: (item) => void copySpacesLink(messageUrl(org.address, item.spaceId, item.rootMessageId)),
                    onArchive: (item, archive) => item.topic
                        ? void manage(item, { action: archive ? 'archive' : 'unarchive' })
                        : void act(item, () => invokeSpace('spaces:archiveThread', { orgId: org.id, spaceId: item.spaceId, rootMessageId: item.rootMessageId, archived: archive }), 'Could not archive the thread'),
                    onRename: (item, title) => item.topic
                        ? manage(item, { action: 'retitle', title })
                        : act(item, () => invokeSpace('spaces:setSession', { orgId: org.id, spaceId: item.spaceId, rootMessageId: item.rootMessageId, session: { title } }), 'Could not rename the session'),
                    onRemoveTopic: (item) => void manage(item, { action: 'remove' }),
                }} />
            {loaded && rows.length === 0 && (archived
                ? <EmptyState icon={<Archive />} title="Nothing archived">Threads you archive and sessions you end stay readable here. A new reply brings one back.</EmptyState>
                : filtering && filtered.length > 0
                    ? <EmptyState icon={<CheckCheck />} title="All caught up">
                        No threads with anything new for you. <TextButton type="button" variant="link" onClick={() => setUnreadOnly(false)}>Show all threads</TextButton>
                    </EmptyState>
                : people.length || chosenSpaces.length
                    ? <EmptyState icon={<Users />} title="No threads match">
                        Try fewer people or spaces. <TextButton type="button" variant="link" onClick={() => { setSavedPeople(null); setSavedSpaces(null) }}>Show all</TextButton>
                    </EmptyState>
                : kind === 'huddles'
                    ? <EmptyState icon={<THREAD_KIND_ICON.huddle />} title="No huddles">Start one with the headphones button at the top of a space. Its summary and tasks show up here.</EmptyState>
                : kind === 'sessions'
                    ? <EmptyState icon={<THREAD_KIND_ICON.session />} title="No sessions">Type /session and a title in any message box to start one. End it when the work is done.</EmptyState>
                    : kind === 'named'
                        ? <EmptyState icon={<THREAD_KIND_ICON.named />} title="No named threads">Discussions you started or follow show up here.</EmptyState>
                        : kind === 'mine'
                            ? <EmptyState icon={<THREAD_KIND_ICON.thread />} title="No threads started by you">Threads whose first message you posted show up here.</EmptyState>
                            : <EmptyState icon={<THREAD_KIND_ICON.thread />} title="No threads yet">Threads you start or reply to, in any space, show up here.</EmptyState>)}
        </Page>
    )
}
