import { useEffect, useMemo, useRef, useState, type ComponentType, type ReactNode } from 'react'
import { AtSign, ChevronDown, Clock, FileText, Hash, Image, Link as LinkIcon, Lock, MessageSquare, MessagesSquare, Paperclip, PenTool, Search, User } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { useDebounce } from '@/hooks/use-debounce'
import { STREAM_READ_KEY, useSpacesUnreadCounts } from '@/hooks/use-space-chat'
import { useOrgRoster, usePeopleOnline } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { cn } from '@/lib/utils'
import { useI18n, type MessageKey } from '@/i18n'
import { rankItems } from '@/lib/command-palette/rank'
import { parseSearchQuery, searchable } from '@x/shared/dist/spaces-search.js'
import { requestJump } from '@/lib/spaces-jump'
import { FIND_SEARCH_EVENT } from '@/lib/spaces-find'
import { SHORTCUTS, chord, isShortcut } from '@/lib/shortcuts'
import { searchText, threadName as nameOfThread, threadResultKind } from '@/lib/spaces-search-text'
import type { RailSelection } from '@/lib/spaces-selection'
import { spaceVisitedAt } from '@/lib/spaces-visits'
import { hasUnread, useMyThreads } from '@/lib/spaces-my-threads'
import { threadTitleOf } from '@/lib/spaces-conventions'
import { highlight } from './highlight'
import { MemberAvatar } from './atoms'
import { ReplyFaces } from './message-row'
import { SpaceProfilesProvider } from './member-text'
import { SpaceRefsProvider } from './space-nav'
import { UnreadBadge } from './unread-badge'
import { SearchField } from '@/components/kit/search-field'
import { Button } from '@/components/kit/button'
import { List, ListRow, ListRowTarget } from '@/components/kit/list'
import { SectionTitle } from '@/components/kit/page'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { toast } from '@/components/kit/toast'
import { Keys } from '@/components/keys'

// Spaces' one search (2026-12-10, the "search" thread in rowboat): a bar in
// the top strip above the rail and the space, as Slack's is, on the web and
// in the desktop's Spaces. ⌘K or a click opens it; outside Spaces the
// desktop's ⌘K is still its own palette. It searches the org you are looking
// at (harbor GET /v1/search: every space and DM you are in) or, picked in its
// selector or with in:#name, one space. Above the server's hits it offers the
// spaces, DMs and people whose names match, ranked as you type.
//
// The filter grammar (from: / in: / has: / mentions:, `me` for yourself) is
// the org's since 2026-11-06: the raw query goes to the server, which filters
// in the store, so a filter never misses older messages and a filter alone
// ("from:me") is a search. The bar makes the grammar discoverable: the empty
// panel offers the filters, and a half-typed filter offers its values.
//
// Its look (2026-12-10, from Slack's search in the same thread): open, the
// page dims and the panel wraps the field; the scope reads as two rows
// ("Search all of Acme for foo", "Search #design for foo"); people, DMs and
// messages carry avatars and presence, spaces their unread badge; a match has
// the wash the stream gives your mentions; and the empty panel lists your
// recent searches and the spaces you opened last.
//
// The empty panel leads with your threads since 2026-12-19 (Arjun in rowboat,
// "search activity": ⌘K should show recent threads and activity by default).
// Opening ⌘K is mostly getting back to a conversation, and the recent
// searches were mostly half-typed words. The threads are the rail's Threads
// list (harbor myThreads, already loaded), not the Activity query: the panel
// asks the org for nothing new.

interface Props {
    org: OrgWithSpaces
    /** The space on screen, if any: the selector offers it. */
    spaceId?: string
    /** False while Spaces is hidden (the desktop's other sections): ⌘K is then the palette's. */
    active: boolean
    /** Open a space of this org, at a selection inside it. */
    onOpen: (spaceId: string, selection?: RailSelection) => void
    /** 'top': the strip above the view, results as wide as the bar. 'header': a space's header, results opening leftward. */
    placement?: 'top' | 'header'
    className?: string
}

/** One pickable row, whatever its section — the keyboard walks this flat list. */
interface Item {
    key: string
    /** A filter or a filter's value: Tab takes it instead of switching the scope. */
    suggestion?: boolean
    /** `lg` a result, two lines beside a tile or a face; `sm` a place or a suggestion, one line (kit ListRow). */
    size?: 'sm' | 'lg'
    pick: () => void
    row: ReactNode
}

interface Section {
    label: string
    items: Item[]
    /** Shown beside the label. */
    note?: string
}

/** A space or DM of the org, as the bar names it. */
interface Place {
    id: string
    name: string
    direct: boolean
    archived: boolean
    private: boolean
}

const EMPTY: spaces.SearchResults = { messages: [], topics: [], assets: [], threads: [], truncated: { messages: false, topics: false, assets: false, threads: false } }
/** What the panel asks for: conversations (matches grouped by thread, 2026-12-11) and files. */
const KINDS: spaces.SearchKind[] = ['threads', 'assets']
const PAGE = 5
/** A filtered query is about messages alone, so it gets the room of all three sections. */
const FILTERED_PAGE = 20
/** The org's per-category cap — what "Show more" asks for. */
const MORE_PAGE = 50
/** How many spaces, DMs and people a query offers above its hits. */
const PLACES = 4
const FILTER_KEY = /^(from|mentions|in|has):(.*)$/
/** How many recent searches the empty panel lists, per org. */
const RECENT_SEARCHES = 3
/** How many of your threads it leads with, newest activity first. */
const RECENT_THREADS = 6
/** How many recently opened spaces and DMs it lists. */
const RECENT_PLACES = 5
const NO_ONE_HERE: ReadonlySet<string> = new Set()

/** The filters a focused, empty bar lists — picking one types it. */
const FILTER_HINTS: Array<{ token: string; chipKey: MessageKey; labelKey: MessageKey; icon: typeof User }> = [
    { token: 'from:', chipKey: 'search.chipFrom', labelKey: 'search.filterFrom', icon: User },
    { token: 'mentions:', chipKey: 'search.chipMentions', labelKey: 'search.filterMentions', icon: AtSign },
    { token: 'in:#', chipKey: 'search.chipInSpace', labelKey: 'search.filterInSpace', icon: Hash },
    { token: 'in:', chipKey: 'search.chipInThread', labelKey: 'search.filterInThread', icon: MessageSquare },
    { token: 'has:link', chipKey: 'search.chipHasLink', labelKey: 'search.filterHasLink', icon: LinkIcon },
    { token: 'has:image', chipKey: 'search.chipHasImage', labelKey: 'search.filterHasImage', icon: Image },
    { token: 'has:file', chipKey: 'search.chipHasFile', labelKey: 'search.filterHasFile', icon: Paperclip },
]
const HAS_VALUES: Array<{ value: string; labelKey: MessageKey; icon: typeof User }> = [
    { value: 'link', labelKey: 'search.hasLink', icon: LinkIcon },
    { value: 'image', labelKey: 'search.hasImage', icon: Image },
    { value: 'file', labelKey: 'search.hasFile', icon: Paperclip },
]

/**
 * What the org is asked: the query less a half-typed filter at its end, and
 * less `in:#…`, which picks the scope instead of filtering by title.
 */
export function serverQueryOf(raw: string): string {
    const t = /\S+$/.exec(raw)?.[0]?.toLowerCase() ?? ''
    const m = FILTER_KEY.exec(t)
    // An empty filter value has nothing to filter by; a partial has: value
    // is only complete once it names a kind.
    const incomplete = m && (m[2] === '' || (m[1] === 'has' && !HAS_VALUES.some((h) => h.value === m[2])))
    const text = incomplete ? raw.slice(0, raw.length - t.length) : raw
    return text.split(/\s+/).filter((chunk) => !/^in:#/i.test(chunk)).join(' ').trim()
}

/** `#name` for a space, the person's name for a DM. */
function placeLabel(place: Place): string {
    return place.direct ? place.name : `#${place.name}`
}

// Recent searches live in this browser, per org: a convenience, never state
// anyone else reads, so storage that is blocked or cleared just starts empty.
const recentKey = (orgId: string) => `spaces:recentSearches:${orgId}`
function readRecent(orgId: string): string[] {
    try {
        const list: unknown = JSON.parse(localStorage.getItem(recentKey(orgId)) ?? '[]')
        return Array.isArray(list) ? list.filter((q): q is string => typeof q === 'string').slice(0, RECENT_SEARCHES) : []
    } catch {
        return []
    }
}
function rememberSearch(orgId: string, q: string): string[] {
    const list = [q, ...readRecent(orgId).filter((r) => r !== q)].slice(0, RECENT_SEARCHES)
    try {
        localStorage.setItem(recentKey(orgId), JSON.stringify(list))
    } catch {
        // Storage refused: the list lasts this session only.
    }
    return list
}

// The panel's type (2026-12-11, the theme's ink roles, "consistent-ui" in
// rowboat): a result's name in the strongest ink and weight, what was said in
// secondary ink, where and when in tertiary. No faded greys of its own.
const NAME = 'min-w-0 truncate text-base font-semibold text-foreground'
const LINE = 'mt-0.5 block truncate text-sm text-ink-secondary'
const META = 'shrink-0 text-sm text-muted-foreground'
/** A result's counts under its name, as the Activity row's summary line. */
const FACTS = 'mt-0.5 block truncate text-sm text-muted-foreground'
/** A result's words: the Activity row's excerpt, two lines at most. */
const EXCERPT = 'mt-0.5 line-clamp-2 text-sm leading-relaxed text-foreground'
/** A one-line row's label: a place, a person, a recent search. */
const LABEL = 'min-w-0 truncate text-base font-medium text-foreground'

/** A space, a conversation or a file, drawn where a person has their face: the face's size and corner. */
function Tile({ icon: Icon, size = 'lg' }: { icon: ComponentType<{ className?: string }>; size?: 'md' | 'lg' }) {
    return (
        <span className={cn('inline-flex shrink-0 items-center justify-center bg-muted text-ink-secondary', size === 'lg' ? 'size-8 rounded-sm' : 'size-7 rounded-sm')}>
            <Icon className={size === 'lg' ? 'size-4' : 'size-3.5'} />
        </span>
    )
}

export function SpacesSearchBar({ org, spaceId, active, onOpen, placement = 'top', className }: Props) {
    const { t: tr, intlLocale } = useI18n()
    const places = useMemo<Place[]>(() => [
        ...org.spaces.map((s) => ({ id: s.id, name: s.name, direct: false, archived: !!s.archived, private: s.visibility !== 'open' })),
        ...org.directs.map((d) => ({ id: d.id, name: org.directLabels[d.id] ?? d.name, direct: true, archived: !!d.archived, private: true })),
    ], [org])
    const placeOf = useMemo(() => new Map(places.map((p) => [p.id, p])), [places])
    const spaceNames = useMemo(() => new Map(places.map((p) => [p.id, p.name])), [places])
    const spaceIds = useMemo(() => [...org.spaces, ...org.directs].map((s) => s.id), [org])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])
    const memberOf = useMemo(() => new Map(roster.map((m) => [m.id, m])), [roster])
    const peopleOnline = usePeopleOnline(org.id)
    const unread = useSpacesUnreadCounts()
    /** A DM's other participant, for its avatar. */
    const directWith = useMemo(() => {
        const out = new Map<string, string>()
        for (const d of org.directs) {
            const other = (d.participants ?? []).find((p) => p !== org.memberId)
            if (other) out.set(d.id, other)
        }
        return out
    }, [org])
    const refs = useMemo(() => ({ orgId: org.id, orgAddress: org.address, spaceId: spaceId ?? '' }), [org.id, org.address, spaceId])
    const [recent, setRecent] = useState<string[]>(() => readRecent(org.id))
    const { threads: myThreads } = useMyThreads(active ? org.id : null)

    const inputRef = useRef<HTMLInputElement>(null)
    const [query, setQuery] = useState('')
    const [focused, setFocused] = useState(false)
    /** The one space searched, or null for the whole org. */
    const [scope, setScope] = useState<string | null>(null)
    const [results, setResults] = useState<spaces.SearchResults>(EMPTY)
    /** The query (and Show more) the current results answer: anything else is still loading. */
    const [answered, setAnswered] = useState('')
    /** The section "Show more" widened to the org's cap, for this query only. */
    const [more, setMore] = useState<spaces.SearchKind | null>(null)

    // /find's "Search instead" (2026-09-24): the query arrives prefilled,
    // within the space it was finding in.
    useEffect(() => {
        const onFind = (e: Event) => {
            const q = (e as CustomEvent<{ query?: string }>).detail?.query ?? ''
            setQuery(q)
            setScope(spaceId ?? null)
            inputRef.current?.focus()
        }
        window.addEventListener(FIND_SEARCH_EVENT, onFind)
        return () => window.removeEventListener(FIND_SEARCH_EVENT, onFind)
    }, [spaceId])

    // ⌘K opens this bar while Spaces is on screen. Capture on window fires
    // before App.tsx's document listener (the desktop's palette), and
    // stopPropagation keeps the palette closed.
    // Exception (shortcuts): the registry's ⌘K (isShortcut), claimed in the capture phase so it reaches
    // Spaces' search before the app's palette, which binds the same chord with useShortcut.
    useEffect(() => {
        if (!active) return
        const onKey = (e: KeyboardEvent) => {
            if (isShortcut(e, 'search')) {
                e.preventDefault()
                e.stopPropagation()
                if (document.activeElement === inputRef.current) {
                    inputRef.current?.blur()
                    return
                }
                // Opening starts across the org: the selector is one Tab away.
                setScope(null)
                inputRef.current?.focus()
                inputRef.current?.select()
            }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    }, [active])

    // A scope that left the listing (a space left or deleted) falls back to the org.
    const scoped = scope !== null && placeOf.has(scope) ? placeOf.get(scope)! : null

    // The chunk under the caret when the query doesn't end in a space: a
    // half-typed filter there gets suggestions, and stays out of the search
    // until it is complete.
    const tail = /\S+$/.exec(query)?.[0] ?? ''
    const pending = FILTER_KEY.exec(tail.toLowerCase())
    const pendingFilter = pending && (pending[2] === '' || pending[1] !== 'in' || pending[2].startsWith('#')) ? pending : null
    const serverQuery = serverQueryOf(query)
    const parsed = parseSearchQuery(serverQuery)
    const canSearch = searchable(serverQuery)
    const scopeKey = scoped?.id ?? ''

    // Show more belongs to the query and scope it was asked for (adjust during render).
    const [moreFor, setMoreFor] = useState(`${serverQuery}|${scopeKey}`)
    if (moreFor !== `${serverQuery}|${scopeKey}`) {
        setMoreFor(`${serverQuery}|${scopeKey}`)
        if (more !== null) setMore(null)
    }

    const debounced = useDebounce(serverQuery, 250)

    // Fetch on the debounced query; a stale response never overwrites a newer one.
    const seq = useRef(0)
    useEffect(() => {
        // Too short to search: nothing to fetch. The render derives EMPTY for
        // this case below rather than setting state here, and bumping `seq`
        // orphans any fetch still in flight for the longer text before it.
        if (!searchable(debounced)) {
            ++seq.current
            return
        }
        const mine = ++seq.current
        const asked = `${debounced}|${scopeKey}|${more ?? ''}`
        const filtered = parseSearchQuery(debounced).filtered
        const within = scopeKey ? { spaceId: scopeKey } : {}
        const ask = more
            ? window.ipc.invoke('spaces:searchOrg', { orgId: org.id, ...within, q: debounced, kinds: [more], limit: MORE_PAGE })
            : window.ipc.invoke('spaces:searchOrg', { orgId: org.id, ...within, q: debounced, kinds: KINDS, limit: filtered ? FILTERED_PAGE : PAGE })
        void ask
            .then((r) => {
                if (seq.current !== mine) return
                // Show more replaces one section and keeps the others as they were.
                setResults((prev) => (more ? { ...prev, [more]: r[more], truncated: { ...prev.truncated, [more]: r.truncated[more] } } : r))
                setAnswered(asked)
            })
            .catch(() => {
                if (seq.current !== mine) return
                if (!more) setResults(EMPTY)
                setAnswered(asked)
            })
    }, [debounced, more, org.id, scopeKey])

    const words = parsed.terms
    // Every result reads as plain words (2026-12-11): mentions as names, Markdown as its text, cut edges dropped.
    const mark = (text: string) => highlight(searchText(text, names, spaceNames), words, 'wash')

    const close = () => {
        setFocused(false)
        inputRef.current?.blur()
    }
    const go = (id: string, sel?: RailSelection) => {
        onOpen(id, sel)
        close()
    }
    /** Opening a hit keeps the query that found it among the recent searches. */
    const goFromHit = (id: string, sel?: RailSelection) => {
        if (canSearch) setRecent(rememberSearch(org.id, query.trim()))
        go(id, sel)
    }

    /** Replace the chunk under the caret (or append) with `token`, and keep typing. */
    const complete = (token: string, finished: boolean) => {
        const base = tail && FILTER_KEY.test(tail.toLowerCase()) ? query.slice(0, query.length - tail.length) : query
        const sep = base === '' || /\s$/.test(base) ? '' : ' '
        // Rows keep the input's focus (onMouseDown below), so typing goes on.
        setQuery(`${base}${sep}${token}${finished ? ' ' : ''}`)
    }
    /** `in:#name` picked: the scope changes and the token leaves the query. */
    const scopeTo = (id: string) => {
        setScope(id)
        setQuery(tail && /^in:#/i.test(tail) ? query.slice(0, query.length - tail.length) : query)
    }

    /** What from:/mentions: write for a member: the first word of their name, or their id when that word is shared. */
    const tokenFor = (m: spaces.Member) => {
        const first = m.displayName.toLowerCase().split(/\s+/)[0] ?? ''
        const shared = roster.some((o) => o.id !== m.id && o.displayName.toLowerCase().split(/\s+/).some((w) => w.startsWith(first)))
        return first && !shared ? first : m.id
    }

    /** Presence for a person; agents and connections have none here. */
    const onlineOf = (id: string) => (memberOf.get(id)?.kind === 'human' ? peopleOnline.has(id) : undefined)
    const personAvatar = (id: string, name: string, size: 'sm' | 'md' | 'lg' = 'md') =>
        <MemberAvatar id={id} name={name} orgId={org.id} size={size} online={onlineOf(id)} />
    /** A space's tile, or a DM's other person. */
    const placeVisual = (place: Place) => {
        const other = place.direct ? directWith.get(place.id) : undefined
        if (other) return personAvatar(other, place.name)
        return <Tile size="md" icon={place.direct ? User : place.private ? Lock : Hash} />
    }
    const badgeOf = (place: Place) => {
        const badge = unread.get(`${org.id}/${place.id}`)
        return badge ? <UnreadBadge badge={badge} direct={place.direct} className="ml-auto" /> : null
    }
    const placeRow = (place: Place, kind: string | null) => (
        <>
            {placeVisual(place)}
            <span className={LABEL}>{mark(place.name)}</span>
            {kind && <span className={META}>{kind}</span>}
            {place.archived && <Badge>{tr('search.archived')}</Badge>}
            {badgeOf(place)}
        </>
    )

    /** Where a hit lives, across the org: its space, or the DM it is in. */
    const whereLabel = (id: string, author?: string) => {
        if (scoped) return null
        const place = placeOf.get(id)
        if (!place) return null
        // A DM says so, and names the other person unless they wrote it.
        const label = !place.direct ? placeLabel(place)
            : author && author === directWith.get(id) ? tr('direct.fallbackName') : tr('search.directWith', { name: place.name })
        return <span className={cn(META, 'truncate')}>{label}</span>
    }
    const formatHitDay = (iso: string): string => {
        const date = new Date(iso)
        if (Number.isNaN(date.getTime())) return ''
        const now = new Date()
        if (date.toDateString() === now.toDateString()) return tr('search.dayToday')
        const yesterday = new Date(now)
        yesterday.setDate(now.getDate() - 1)
        if (date.toDateString() === yesterday.toDateString()) return tr('search.dayYesterday')
        return date.toLocaleDateString(intlLocale, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
    }
    const when = (iso: string) => (
        <span className={cn(META, 'ml-auto pl-3 tabular-nums')} title={new Date(iso).toLocaleString(intlLocale)}>{formatHitDay(iso)}</span>
    )

    const sections: Section[] = []

    // The empty panel: your threads, the spaces and DMs you opened last, then
    // your recent searches (the filters sit under them as chips). A half-typed
    // filter offers its values.
    if (query.trim() === '') {
        // Your threads first, newest activity first; within a space's scope, that space's.
        const threads = myThreads
            .filter((t) => !scoped || t.spaceId === scoped.id)
            .slice()
            .sort((a, b) => (a.lastActivityAt < b.lastActivityAt ? 1 : a.lastActivityAt > b.lastActivityAt ? -1 : 0))
            .slice(0, RECENT_THREADS)
        if (threads.length > 0) {
            sections.push({
                label: tr('search.recentThreads'),
                items: threads.map((t): Item => {
                    const isUnread = hasUnread(org.id, t)
                    const title = threadTitleOf(t.topic, { ...t.root, body: searchText(t.root.body, names, spaceNames) })
                    return {
                        key: `th:${t.spaceId}/${t.root.id}`,
                        pick: () => go(t.spaceId, { kind: 'thread', rootMessageId: t.root.id }),
                        row: (
                            <>
                                <Tile size="md" icon={MessagesSquare} />
                                <span className={cn(LABEL, isUnread && 'font-semibold')}>{title}</span>
                                {whereLabel(t.spaceId)}
                                {isUnread && <span className="size-1.5 shrink-0 rounded-full bg-destructive" aria-label={tr('search.unread')} />}
                                {when(t.lastActivityAt)}
                            </>
                        ),
                    }
                }),
            })
        }
        const visited = places
            .map((p) => ({ p, at: spaceVisitedAt(org.id, p.id) }))
            .filter((v): v is { p: Place; at: number } => v.at !== null)
            .sort((a, b) => b.at - a.at)
            .slice(0, RECENT_PLACES)
            .map((v) => v.p)
        if (visited.length > 0) {
            sections.push({
                label: tr('search.recentlyOpened'),
                items: visited.map((p) => ({ key: `v:${p.id}`, pick: () => go(p.id), row: placeRow(p, null) })),
            })
        }
        if (recent.length > 0) {
            sections.push({
                label: tr('search.recentSearches'),
                items: recent.map((q) => ({
                    key: `r:${q}`,
                    pick: () => setQuery(q),
                    row: (
                        <>
                            <Tile size="md" icon={Clock} />
                            <span className={LABEL}>{q}</span>
                        </>
                    ),
                })),
            })
        }
    } else if (pendingFilter && (pendingFilter[1] === 'from' || pendingFilter[1] === 'mentions')) {
        const key = pendingFilter[1]
        const typed = pendingFilter[2]!.replace(/^@/, '')
        const people = roster
            .filter((m) => m.id !== org.memberId)
            .filter((m) => typed === '' || m.displayName.toLowerCase().split(/\s+/).some((w) => w.startsWith(typed)))
            .slice(0, 6)
        const items: Item[] = []
        if ('me'.startsWith(typed)) {
            items.push({
                key: 'p:me',
                suggestion: true,
                pick: () => complete(`${key}:me`, true),
                row: (
                    <>
                        {personAvatar(org.memberId, names.get(org.memberId) ?? 'me', 'sm')}
                        <span className={LABEL}>me</span>
                        <span className={META}>{key === 'from' ? tr('search.messagesYouWrote') : tr('search.messagesMentionYou')}</span>
                    </>
                ),
            })
        }
        for (const m of people) {
            items.push({
                key: `p:${m.id}`,
                suggestion: true,
                pick: () => complete(`${key}:${tokenFor(m)}`, true),
                row: (
                    <>
                        {personAvatar(m.id, m.displayName, 'sm')}
                        <span className={LABEL}>{m.displayName}</span>
                    </>
                ),
            })
        }
        if (items.length > 0) sections.push({ label: key === 'from' ? tr('search.from') : tr('search.mentions'), items })
    } else if (pendingFilter && pendingFilter[1] === 'in') {
        const typed = pendingFilter[2]!.replace(/^#/, '')
        const items = rankItems(typed, places, {
            texts: (p) => [p.name],
            recency: (p) => {
                const at = spaceVisitedAt(org.id, p.id)
                return at === null ? undefined : new Date(at).toISOString()
            },
            limit: 6,
        }).map(({ item: p }): Item => ({
            key: `in:${p.id}`,
            suggestion: true,
            pick: () => scopeTo(p.id),
            row: placeRow(p, null),
        }))
        // An empty `in:#` lists every place (rankItems scores nothing for no text).
        const all = typed === '' ? places.slice(0, 6).map((p): Item => ({
            key: `in:${p.id}`, suggestion: true, pick: () => scopeTo(p.id), row: placeRow(p, null),
        })) : items
        if (all.length > 0) sections.push({ label: tr('search.searchIn'), items: all })
    } else if (pendingFilter && pendingFilter[1] === 'has') {
        const typed = pendingFilter[2]!
        const items = HAS_VALUES.filter((h) => h.value.startsWith(typed) && h.value !== typed).map((h): Item => ({
            key: `h:${h.value}`,
            suggestion: true,
            pick: () => complete(`has:${h.value}`, true),
            row: (
                <>
                    <Tile size="md" icon={h.icon} />
                    <span className="w-24 shrink-0 font-mono text-sm text-foreground">has:{h.value}</span>
                    <span className={META}>{tr('search.messagesWith', { item: tr(h.labelKey) })}</span>
                </>
            ),
        }))
        if (items.length > 0) sections.push({ label: tr('search.has'), items })
    }

    // Go to: spaces, DMs and people by name, instant and local. Only for
    // words across the org — a filter or a scope asks about messages.
    if (!pendingFilter && !parsed.filtered && !scoped && serverQuery.length > 0) {
        const withDm = new Map<string, string>()
        for (const d of org.directs) for (const p of d.participants ?? []) if (p !== org.memberId) withDm.set(p, d.id)
        type Target = { kind: 'place'; place: Place } | { kind: 'person'; member: spaces.Member }
        const targets: Target[] = [
            ...places.filter((p) => !p.direct).map((place): Target => ({ kind: 'place', place })),
            ...roster
                .filter((m) => m.id !== org.memberId && !isConnectionMember(m))
                .map((member): Target => (withDm.has(member.id)
                    ? { kind: 'place', place: placeOf.get(withDm.get(member.id)!) ?? { id: withDm.get(member.id)!, name: member.displayName, direct: true, archived: false, private: true } }
                    : { kind: 'person', member })),
        ]
        const ranked = rankItems(serverQuery, targets, {
            texts: (t) => [t.kind === 'place' ? t.place.name : t.member.displayName],
            priority: (t) => (t.kind === 'place' && !t.place.direct ? 0 : 1),
            recency: (t) => {
                if (t.kind !== 'place') return undefined
                const at = spaceVisitedAt(org.id, t.place.id)
                return at === null ? undefined : new Date(at).toISOString()
            },
            limit: PLACES,
        })
        const items = ranked.map(({ item: t }): Item => t.kind === 'place'
            ? {
                key: `go:${t.place.id}`,
                pick: () => go(t.place.id),
                row: placeRow(t.place, t.place.direct ? 'Direct message' : 'Space'),
            }
            : {
                key: `go:person:${t.member.id}`,
                pick: () => {
                    // No DM yet: the org makes it on first use, the listing learns it, then it opens.
                    close()
                    void window.ipc.invoke('spaces:openDirect', { orgId: org.id, memberId: t.member.id })
                        .then(async ({ space }) => {
                            await refreshSpacesOrgs()
                            onOpen(space.id)
                        })
                        .catch((err) => toast.error(err instanceof Error ? err.message : String(err)))
                },
                row: (
                    <>
                        {personAvatar(t.member.id, t.member.displayName)}
                        <span className={LABEL}>{mark(t.member.displayName)}</span>
                        <span className={META}>{tr('search.person')}</span>
                    </>
                ),
            })
        if (items.length > 0) sections.push({ label: tr('search.goTo'), items })
    }

    // Below the search threshold the last fetched page is stale by definition:
    // show nothing (derived, so no state write on the way down).
    const shown = canSearch ? results : EMPTY
    const searching = canSearch && answered !== `${serverQuery}|${scopeKey}|${more ?? ''}`

    /** "Show more" closes a truncated section, until the org's cap. */
    const moreItem = (kind: spaces.SearchKind, noun: string): Item[] => {
        if (!shown.truncated[kind]) return []
        if (more === kind) return []
        return [{
            key: `more:${kind}`,
            pick: () => setMore(kind),
            row: (
                <>
                    <ChevronDown className="size-4 shrink-0 text-ink-secondary" />
                    <span className="text-sm font-medium text-ink-secondary">{tr('search.showMore', { noun })}</span>
                </>
            ),
        }]
    }
    const cappedNote = (kind: spaces.SearchKind) =>
        shown.truncated[kind] && more === kind ? tr('search.cappedNote', { count: MORE_PAGE }) : undefined

    // Conversations (2026-12-11, "search" in rowboat): one result per thread.
    // Drawn as the Activity page draws a conversation since 2026-12-17 (Arjun
    // in rowboat, "search2": "make the search use similar listing as activity"):
    // the face of whoever wrote the match leads, the first line is the
    // conversation's name, where it is and when, a muted line says how much
    // matched and how long the thread is, and the match reads as "Who: words"
    // over up to two lines. Only a name match, with no message to show, keeps
    // the conversation tile.
    const threadName = (t: spaces.ThreadSearchHit) => nameOfThread(t, names, spaceNames)
    const replies = (n: number) => (n === 1 ? tr('search.replyOne', { count: n }) : tr('search.replies', { count: n }))
    // Who else is in the thread (2026-12-17, "search2" in rowboat): the stream's
    // reply faces lead the counts line, as under a thread in the stream, less
    // the face the row already leads with; past three, "+N".
    const facts = (parts: Array<string | false>, people: readonly string[] = []) => {
        const shownParts = parts.filter((p): p is string => !!p)
        if (shownParts.length === 0 && people.length === 0) return null
        const extra = people.length - 3
        return (
            <span className={FACTS}>
                {people.length > 0 && (
                    <span className="mr-2 inline-flex items-center gap-1 align-middle" title={people.map((id) => names.get(id) ?? id).join(', ')}>
                        <ReplyFaces ids={people} nameOf={(id) => names.get(id) ?? id} />
                        {extra > 0 && <span className="text-xs">+{extra}</span>}
                    </span>
                )}
                {shownParts.join(' · ')}
            </span>
        )
    }
    /** A thread's people, less the one its row leads with. Absent from servers before 2026-12-17. */
    const othersIn = (t: spaces.ThreadSearchHit, lead?: string) => (t.participants ?? []).filter((id) => id !== lead)
    const conversations = shown.threads.map((t): Item => {
        const name = threadName(t)
        const nameNode = t.titleMatch ? highlight(name, words, 'wash') : name
        const opensThread: RailSelection = { kind: 'thread', rootMessageId: t.threadRootId }
        if (!t.hit) {
            // Only the name matched: the conversation itself.
            return {
                key: `t:${t.spaceId}/${t.threadRootId}`,
                size: 'lg',
                pick: () => goFromHit(t.spaceId, opensThread),
                row: (
                    <>
                        <Tile icon={MessagesSquare} />
                        <span className="min-w-0 flex-1">
                            <span className="flex items-baseline gap-2">
                                <span className={NAME}>{nameNode}</span>
                                {whereLabel(t.spaceId)}
                                {when(t.at)}
                            </span>
                            {facts([tr('search.nameMatches'), t.replyCount > 0 ? replies(t.replyCount) : tr('search.noRepliesYet')], othersIn(t))}
                        </span>
                    </>
                ),
            }
        }
        const m = t.hit
        const isRoot = m.threadRootId === m.messageId
        const lone = threadResultKind(t) === 'lone'
        const author = names.get(m.author.memberId) ?? m.author.memberId
        const byline = <>{author}{m.author.agentName ? ` · ${m.author.agentName}` : ''}</>
        const open = () => {
            // Land on the row, not just its pane: the destination scrolls to
            // data-mid and flashes once it has the message.
            requestJump({ topicId: isRoot ? STREAM_READ_KEY : m.threadRootId, messageId: m.messageId, offset: m.offset })
            goFromHit(m.spaceId, isRoot ? { kind: 'general' } : opensThread)
        }
        return {
            key: `t:${t.spaceId}/${t.threadRootId}`,
            size: 'lg',
            pick: open,
            row: (
                <>
                    {personAvatar(m.author.memberId, author, 'lg')}
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                            {/* A message on its own has no name but its author's. */}
                            <span className={NAME}>{lone ? byline : nameNode}</span>
                            {whereLabel(m.spaceId, lone ? m.author.memberId : undefined)}
                            {when(m.postedAt)}
                        </span>
                        {!lone && facts([t.matches > 1 && tr('search.matchesCount', { count: t.matches }), t.replyCount > 0 && replies(t.replyCount)], othersIn(t, m.author.memberId))}
                        <span className={EXCERPT}>
                            {!lone && <span className="text-muted-foreground">{byline}: </span>}
                            {mark(m.snippet)}
                        </span>
                    </span>
                </>
            ),
        }
    })
    const assets = shown.assets.map((a): Item => {
        const board = /\.excalidraw$/i.test(a.path)
        const slash = a.path.lastIndexOf('/')
        return {
            key: `a:${a.spaceId}/${a.id}`,
            size: 'lg',
            pick: () => goFromHit(a.spaceId, board ? { kind: 'whiteboard', assetId: a.id } : { kind: 'file', assetId: a.id }),
            row: (
                <>
                    <Tile icon={board ? PenTool : FileText} />
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                            <span className={NAME}>{highlight(a.path.slice(slash + 1), words, 'wash')}</span>
                            {slash > 0 && <span className={cn(META, 'min-w-0 shrink truncate')}>{a.path.slice(0, slash)}</span>}
                            {whereLabel(a.spaceId)}
                            {when(a.updatedAt)}
                        </span>
                        <span className={LINE}>{a.snippet ? mark(a.snippet) : board ? tr('spacesView.whiteboard') : tr('search.file')}</span>
                    </span>
                </>
            ),
        }
    })
    if (conversations.length > 0) sections.push({ label: tr('tabs.messages'), note: cappedNote('threads'), items: [...conversations, ...moreItem('threads', tr('search.moreMessages'))] })
    if (assets.length > 0) sections.push({ label: tr('tabs.files'), note: cappedNote('assets'), items: [...assets, ...moreItem('assets', tr('search.moreFiles'))] })

    const items = sections.flatMap((s) => s.items)
    const hasResults = conversations.length + assets.length > 0

    // Selection resets when the result set changes — adjust during render,
    // not in an effect (the composer's candidate-list idiom).
    const [sel, setSel] = useState(0)
    const itemsKey = items.map((i) => i.key).join('|')
    const [selFor, setSelFor] = useState(itemsKey)
    if (selFor !== itemsKey) {
        setSelFor(itemsKey)
        if (sel !== 0) setSel(0)
    }

    // The scope's choices: the whole org, and the space on screen or the one in:# picked.
    const scopeChoices: Array<{ id: string | null; label: string }> = [{ id: null, label: tr('search.allOfOrg', { org: org.name }) }]
    const offered = scoped ?? (spaceId ? placeOf.get(spaceId) ?? null : null)
    if (offered) scopeChoices.push({ id: offered.id, label: placeLabel(offered) })
    const switchScope = () => {
        if (scopeChoices.length < 2) return
        const i = scopeChoices.findIndex((c) => c.id === (scoped?.id ?? null))
        setScope(scopeChoices[(i + 1) % scopeChoices.length]!.id)
    }

    const open = focused
    const onKeyDown = (e: React.KeyboardEvent) => {
        if (!open) return
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
            e.preventDefault()
            if (items.length > 0) setSel((s) => (s + (e.key === 'ArrowDown' ? 1 : items.length - 1)) % items.length)
        } else if (e.key === 'Tab' && !e.shiftKey) {
            // Tab completes a half-typed filter's value; otherwise it switches the scope.
            e.preventDefault()
            if (pendingFilter && items[sel]?.suggestion) items[sel]?.pick()
            else switchScope()
        } else if (e.key === 'Enter') {
            e.preventDefault()
            items[sel]?.pick()
        } else if (e.key === 'Backspace' && query === '' && scoped) {
            // Slack's chip: backspace on an empty bar widens back to the org.
            e.preventDefault()
            setScope(null)
        } else if (e.key === 'Escape') {
            e.preventDefault()
            if (query !== '') setQuery('')
            else close()
        }
    }

    // What the panel says when it has no results to show.
    const goTo = sections.some((sec) => sec.label === tr('search.goTo'))
    const status = !canSearch
        ? null
        : goTo && !hasResults
          // A place to go answers the query; "no matches" under it would read as wrong.
          ? (searching ? tr('search.searching') : null)
        : searching && !hasResults
          ? tr('search.searching')
          : !hasResults
            ? parsed.filtered
                ? tr('search.noMessagesMatch')
                : scoped
                  ? tr('search.noMatchesInScope', { place: placeLabel(scoped), org: org.name })
                  : tr('search.noMatchesTryFewer')
            : null

    const placeholder = tr('search.placeholder', { target: scoped ? placeLabel(scoped) : org.name })

    // The scope (2026-12-11): one chip in the field, the search it runs; Tab or a click switches.
    const scopeChip = scopeChoices.length > 1 && (
        <Button
            variant="outline"
            size="xs"
            pill
            aria-label={tr('search.scopeSwitchAria', { target: scoped ? placeLabel(scoped) : tr('search.allOfOrg', { org: org.name }) })}
            tooltip={tr('search.tabToSwitch')}
            onMouseDown={(e) => e.preventDefault()}
            onClick={switchScope}
            className="shrink-0"
        >
            {scoped ? (scoped.direct ? <User /> : scoped.private ? <Lock /> : <Hash />) : <Search />}
            <span className="max-w-[12rem] truncate">{scoped ? placeLabel(scoped) : tr('search.allOfOrgTitle', { org: org.name })}</span>
            <Keys keys={['Tab']} />
        </Button>
    )
    const top = placement === 'top'
    let at = 0
    const panel = (
        <Card variant="floating" size="none" className={cn(
            'absolute flex max-h-[min(40rem,80vh)] flex-col overflow-hidden animate-in fade-in-0 slide-in-from-top-1 duration-150',
            // At the top the panel wraps the field: the input sits in its first row.
            top ? '-inset-x-2 -top-2 pt-[46px]' : 'right-0 top-full z-40 mt-1 w-[min(36rem,85vw)]',
        )}>
            <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-2">
                {sections.map((s) => {
                    const from = at
                    at += s.items.length
                    return (
                        <section key={s.label} aria-label={s.label}>
                            <div className="flex items-baseline justify-between gap-2 px-2 pb-1.5 pt-3">
                                <SectionTitle as="h3" size="label">{s.label}</SectionTitle>
                                {s.note && <span className="truncate text-xs text-muted-foreground">{s.note}</span>}
                            </div>
                            {/* The kit's rows (2026-12-11): its hover, its selected wash for the keyboard's row, the whole row a target. */}
                            <List variant="plain">
                                {s.items.map((item, i) => {
                                    const index = from + i
                                    return (
                                        <ListRow key={item.key} size={item.size === 'lg' ? 'md' : 'sm'} selected={index === sel} onMouseMove={() => setSel(index)}>
                                            <ListRowTarget
                                                tabIndex={-1}
                                                onMouseDown={(e) => e.preventDefault()}
                                                onClick={item.pick}
                                                ref={index === sel ? (el: HTMLButtonElement | null) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                                                // A result's face sits at its first line, as on the Activity page.
                                                className={cn('flex min-w-0 flex-1 gap-3', item.size === 'lg' ? 'items-start' : 'items-center')}
                                            >
                                                {item.row}
                                            </ListRowTarget>
                                        </ListRow>
                                    )
                                })}
                            </List>
                        </section>
                    )
                })}
                {status && <div className="px-2 py-6 text-center text-sm text-ink-secondary">{status}</div>}
                {query.trim() === '' && (
                    // The filters, as chips that type themselves: what narrows a search, one click away.
                    <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2 pt-1" onMouseDown={(e) => e.preventDefault()}>
                        <SectionTitle as="h3" size="label">{tr('search.narrowWith')}</SectionTitle>
                        {FILTER_HINTS.map((f) => (
                            <Button key={f.token} variant="outline" size="xs" pill tooltip={`${f.token} — ${tr(f.labelKey)}`} onClick={() => complete(f.token, f.token.startsWith('has:'))}>
                                <f.icon className="size-3" />
                                <span>{tr(f.chipKey)}</span>
                            </Button>
                        ))}
                    </div>
                )}
            </div>
            <div className="flex items-center gap-4 border-t border-border px-4 py-2 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><Keys keys={['↑', '↓']} /> {tr('search.keySelect')}</span>
                <span className="flex items-center gap-1"><Keys keys={['Enter']} /> {tr('common.open')}</span>
                {scopeChoices.length > 1 && <span className="flex items-center gap-1"><Keys keys={['Tab']} /> {tr('search.keyScope')}</span>}
                <span className="flex items-center gap-1"><Keys keys={['Esc']} /> {query ? tr('search.keyClear') : tr('common.close')}</span>
            </div>
        </Card>
    )

    return (
        <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
            <SpaceRefsProvider refs={refs}>
                <div className={cn('relative', open && 'is-open z-50', className)}>
                    {/* Open at the top, the page dims behind the panel; a click there closes it. */}
                    {open && top && <div aria-hidden className="search-backdrop fixed inset-0" onMouseDown={(e) => { e.preventDefault(); close() }} />}
                    {open && top && panel}
                    <SearchField
                        size="sm"
                        ref={inputRef}
                        value={query}
                        onChange={(e) => setQuery(e.target.value)}
                        onClear={() => setQuery('')}
                        onFocus={() => setFocused(true)}
                        onBlur={() => setFocused(false)}
                        onMouseDown={() => { if (!focused) setScope(null) }}
                        onKeyDown={onKeyDown}
                        placeholder={placeholder}
                        aria-label={tr('common.search')}
                        spellCheck={false}
                        title={tr('search.titleWithShortcut', { shortcut: chord('K') })}
                        className="relative"
                        trailing={!focused ? <Keys keys={SHORTCUTS.search} /> : scopeChip}
                    />
                    {open && !top && panel}
                </div>
            </SpaceRefsProvider>
        </SpaceProfilesProvider>
    )
}
