import { useEffect, useMemo, useRef, useState, type ComponentType, type MutableRefObject, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { AtSign, Check, ChevronDown, Clock, FileText, Hash, Image, Link as LinkIcon, Lock, MessageSquare, Paperclip, PenTool, Search, User } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { useDebounce } from '@/hooks/use-debounce'
import { STREAM_READ_KEY, useSpacesUnreadCounts } from '@/hooks/use-space-chat'
import { useOrgRoster, usePeopleOnline } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { cn } from '@/lib/utils'
import { rankItems } from '@/lib/command-palette/rank'
import { parseSearchQuery } from '@/lib/spaces-corpus'
import { requestJump } from '@/lib/spaces-jump'
import { FIND_SEARCH_EVENT } from '@/lib/spaces-find'
import { chord } from '@/lib/shortcut'
import { resolveMentions } from '@/lib/spaces-presentation'
import type { RailSelection } from '@/lib/spaces-selection'
import { spaceVisitedAt } from '@/lib/spaces-visits'
import { highlight } from './highlight'
import { MemberAvatar } from './atoms'
import { SpaceProfilesProvider } from './member-text'
import { SpaceRefsProvider } from './space-nav'
import { UnreadBadge } from './unread-badge'
import { SearchField } from '@/components/kit/search-field'
import { Button, Pressable, RowButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { toast } from '@/components/kit/toast'

// Spaces' one search (2026-12-10, the "search" thread in rowboat): on the web
// a dialog centred over the page, opened from the sidebar's search row
// (2026-12-11), and in the desktop's Spaces a bar in a space's header. ⌘K or
// a click opens it; outside Spaces the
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

interface Props {
    org: OrgWithSpaces
    /** The space on screen, if any: the selector offers it. */
    spaceId?: string
    /** False while Spaces is hidden (the desktop's other sections): ⌘K is then the palette's. */
    active: boolean
    /** Open a space of this org, at a selection inside it. */
    onOpen: (spaceId: string, selection?: RailSelection) => void
    /**
     * 'dialog': nothing on screen until opened, then the field and its results
     * centred over the page (the web, 2026-12-11; SearchRow in the sidebar and
     * the header's Search button open it). 'header': a field in a space's
     * header, results opening leftward (the desktop).
     */
    placement?: 'dialog' | 'header'
    /** Set to a function that opens the search, for the buttons that open the dialog. */
    openRef?: MutableRefObject<(() => void) | null>
    className?: string
}

/** One pickable row, whatever its section — the keyboard walks this flat list. */
interface Item {
    key: string
    /** A filter or a filter's value: Tab takes it instead of switching the scope. */
    suggestion?: boolean
    /** Drawn as a framed card (a message hit), not a plain row. */
    card?: boolean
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
const RECENT_SEARCHES = 5
/** How many recently opened spaces and DMs it lists. */
const RECENT_PLACES = 5
const NO_ONE_HERE: ReadonlySet<string> = new Set()

/** The filters a focused, empty bar lists — picking one types it. */
const FILTER_HINTS: Array<{ token: string; label: string; icon: typeof User }> = [
    { token: 'from:', label: 'Messages from a person', icon: User },
    { token: 'mentions:', label: 'Messages that mention a person', icon: AtSign },
    { token: 'in:#', label: 'Search one space', icon: Hash },
    { token: 'in:', label: 'Messages in a discussion or session, by title', icon: MessageSquare },
    { token: 'has:link', label: 'Messages with a link', icon: LinkIcon },
    { token: 'has:image', label: 'Messages with an image', icon: Image },
    { token: 'has:file', label: 'Messages with a file', icon: Paperclip },
]
const HAS_VALUES: Array<{ value: string; label: string; icon: typeof User }> = [
    { value: 'link', label: 'a link', icon: LinkIcon },
    { value: 'image', label: 'an image', icon: Image },
    { value: 'file', label: 'a file', icon: Paperclip },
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

/** A filter alone is a search; words need two characters between them. */
function searchable(q: string): boolean {
    const p = parseSearchQuery(q)
    return p.filtered || p.terms.join(' ').length >= 2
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

/** A hit's day, as Slack labels one: Today, Yesterday, Dec 3, or Dec 3, 2025. */
export function hitDay(iso: string, now: Date = new Date()): string {
    const date = new Date(iso)
    if (Number.isNaN(date.getTime())) return ''
    if (date.toDateString() === now.toDateString()) return 'Today'
    const yesterday = new Date(now)
    yesterday.setDate(now.getDate() - 1)
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday'
    return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(date.getFullYear() === now.getFullYear() ? {} : { year: 'numeric' }) })
}

/** The key a hint names. */
function Keycap({ children }: { children: ReactNode }) {
    // Exception (kit/badge): a keycap is the key a hint names, not a label or a count.
    return <kbd className="inline-flex min-w-5 items-center justify-center rounded-xs border border-border bg-background px-1 font-sans text-2xs leading-4 text-muted-foreground">{children}</kbd>
}

/** A space, a discussion or a file, drawn where a person has their avatar. */
function Tile({ icon: Icon }: { icon: ComponentType<{ className?: string }> }) {
    return (
        <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-sm bg-muted text-muted-foreground">
            <Icon className="size-3.5" />
        </span>
    )
}

export function SpacesSearchBar({ org, spaceId, active, onOpen, placement = 'dialog', openRef, className }: Props) {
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

    const inputRef = useRef<HTMLInputElement>(null)
    const [query, setQuery] = useState('')
    const [focused, setFocused] = useState(false)
    // As a dialog the field exists only while the search is open: a button
    // summons it to the middle of the page (2026-12-11, "search" in rowboat).
    // The field mounts focused, and closing unmounts it.
    const dialog = placement === 'dialog'
    const [summoned, setSummoned] = useState(false)
    const summon = () => {
        if (dialog) setSummoned(true)
        inputRef.current?.focus()
        inputRef.current?.select()
    }
    useEffect(() => {
        if (!openRef) return
        openRef.current = () => { setScope(null); summon() }
        return () => { openRef.current = null }
    })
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
            summon()
        }
        window.addEventListener(FIND_SEARCH_EVENT, onFind)
        return () => window.removeEventListener(FIND_SEARCH_EVENT, onFind)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- summon reads only refs and setters
    }, [spaceId])

    // ⌘K opens this bar while Spaces is on screen. Capture on window fires
    // before App.tsx's document listener (the desktop's palette), and
    // stopPropagation keeps the palette closed.
    useEffect(() => {
        if (!active) return
        const onKey = (e: KeyboardEvent) => {
            if ((e.metaKey || e.ctrlKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'k') {
                e.preventDefault()
                e.stopPropagation()
                if (document.activeElement === inputRef.current) {
                    inputRef.current?.blur()
                    return
                }
                // Opening starts across the org: the selector is one Tab away.
                setScope(null)
                summon()
            }
        }
        window.addEventListener('keydown', onKey, true)
        return () => window.removeEventListener('keydown', onKey, true)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- summon reads only refs and setters
    }, [active, dialog])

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
    const mark = (text: string) => highlight(resolveMentions(text, names, spaceNames), words, 'wash')

    const close = () => {
        setFocused(false)
        setSummoned(false)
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
        return <Tile icon={place.direct ? User : place.private ? Lock : Hash} />
    }
    const badgeOf = (place: Place) => {
        const badge = unread.get(`${org.id}/${place.id}`)
        return badge ? <UnreadBadge badge={badge} direct={place.direct} className="ml-auto" /> : null
    }
    const placeRow = (place: Place, kind: string | null) => (
        <>
            {placeVisual(place)}
            <span className="min-w-0 truncate text-sm font-medium">{mark(place.name)}</span>
            {kind && <span className="shrink-0 text-xs text-muted-foreground">{kind}</span>}
            {place.archived && <Badge>archived</Badge>}
            {badgeOf(place)}
        </>
    )

    const sections: Section[] = []

    // The empty panel: your recent searches, then the spaces and DMs you
    // opened last (the filters sit under them as chips). A half-typed filter
    // offers its values.
    if (query.trim() === '') {
        if (recent.length > 0) {
            sections.push({
                label: 'Recent searches',
                items: recent.map((q) => ({
                    key: `r:${q}`,
                    pick: () => setQuery(q),
                    row: (
                        <>
                            <Clock className="size-3.5 shrink-0 text-muted-foreground" />
                            <span className="min-w-0 truncate text-sm">{q}</span>
                        </>
                    ),
                })),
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
                label: 'Recently opened',
                items: visited.map((p) => ({ key: `v:${p.id}`, pick: () => go(p.id), row: placeRow(p, null) })),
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
                        <span className="text-sm font-medium">me</span>
                        <span className="text-sm text-muted-foreground">{key === 'from' ? 'messages you wrote' : 'messages that mention you'}</span>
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
                        <span className="truncate text-sm font-medium">{m.displayName}</span>
                    </>
                ),
            })
        }
        if (items.length > 0) sections.push({ label: key === 'from' ? 'From' : 'Mentions', items })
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
        if (all.length > 0) sections.push({ label: 'Search in', items: all })
    } else if (pendingFilter && pendingFilter[1] === 'has') {
        const typed = pendingFilter[2]!
        const items = HAS_VALUES.filter((h) => h.value.startsWith(typed) && h.value !== typed).map((h): Item => ({
            key: `h:${h.value}`,
            suggestion: true,
            pick: () => complete(`has:${h.value}`, true),
            row: (
                <>
                    <h.icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span className="w-20 shrink-0 font-mono text-xs">has:{h.value}</span>
                    <span className="text-sm text-muted-foreground">Messages with {h.label}</span>
                </>
            ),
        }))
        if (items.length > 0) sections.push({ label: 'Has', items })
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
                        <span className="truncate text-sm font-medium">{mark(t.member.displayName)}</span>
                        <span className="text-xs text-muted-foreground">Person</span>
                    </>
                ),
            })
        if (items.length > 0) sections.push({ label: 'Go to', items })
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
                    <ChevronDown className="size-3.5 shrink-0 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">Show more {noun}</span>
                </>
            ),
        }]
    }
    const cappedNote = (kind: spaces.SearchKind) =>
        shown.truncated[kind] && more === kind ? `newest ${MORE_PAGE} — add a word or filter to narrow` : undefined

    /** Where a hit lives, across the org: its space, or the DM it is in. */
    const whereLabel = (id: string, author?: string) => {
        if (scoped) return null
        const place = placeOf.get(id)
        if (!place) return null
        // A DM says so, and names the other person unless they wrote it.
        const label = !place.direct ? placeLabel(place)
            : author && author === directWith.get(id) ? 'Direct message' : `Direct message with ${place.name}`
        return <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
    }
    const when = (iso: string) => (
        <span className="ml-auto shrink-0 pl-2 text-xs text-muted-foreground" title={new Date(iso).toLocaleString()}>{hitDay(iso)}</span>
    )

    // Conversations (2026-12-11, "search" in rowboat): one result per thread.
    // A thread is named by its discussion's or session's title, else its first
    // line; a lone message with no replies and no title is just itself.
    const threadName = (t: spaces.ThreadSearchHit) =>
        t.title ?? (t.rootText ? resolveMentions(t.rootText, names, spaceNames).split('\n')[0]!.trim() : 'a deleted message')
    const conversations = shown.threads.map((t): Item => {
        const name = threadName(t)
        const opensThread: RailSelection = { kind: 'thread', rootMessageId: t.threadRootId }
        if (!t.hit) {
            // Only the name matched: the thread itself.
            return {
                key: `t:${t.spaceId}/${t.threadRootId}`,
                pick: () => goFromHit(t.spaceId, opensThread),
                row: (
                    <>
                        <Tile icon={MessageSquare} />
                        <span className="min-w-0 truncate text-sm font-medium">{t.titleMatch ? mark(name) : name}</span>
                        {whereLabel(t.spaceId)}
                        {t.replyCount > 0 && <span className="shrink-0 text-xs text-muted-foreground">· {t.replyCount} {t.replyCount === 1 ? 'reply' : 'replies'}</span>}
                        {when(t.at)}
                    </>
                ),
            }
        }
        const m = t.hit
        const isRoot = m.threadRootId === m.messageId
        const lone = t.replyCount === 0 && t.title === undefined
        const author = names.get(m.author.memberId) ?? m.author.memberId
        const more = t.matches - 1
        return {
            key: `t:${t.spaceId}/${t.threadRootId}`,
            card: true,
            pick: () => {
                // Land on the row, not just its pane: the destination scrolls to
                // data-mid and flashes once it has the message.
                requestJump({ topicId: isRoot ? STREAM_READ_KEY : m.threadRootId, messageId: m.messageId, offset: m.offset })
                goFromHit(m.spaceId, isRoot ? { kind: 'general' } : opensThread)
            },
            row: (
                <>
                    {personAvatar(m.author.memberId, author, 'lg')}
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-1.5">
                            <span className="shrink-0 truncate text-sm font-semibold">
                                {author}
                                {m.author.agentName ? <span className="font-normal text-muted-foreground"> · {m.author.agentName}</span> : null}
                            </span>
                            {whereLabel(m.spaceId, m.author.memberId)}
                            {/* The thread it is in, unless it is a message on its own (or the thread's own first message, untitled). */}
                            {!lone && (t.title !== undefined || !isRoot) && (
                                <span className="min-w-0 truncate text-xs text-muted-foreground">· in {t.titleMatch ? mark(name) : name}</span>
                            )}
                            {when(m.postedAt)}
                        </span>
                        <span className="mt-0.5 line-clamp-2 text-sm">{mark(m.snippet)}</span>
                        {more > 0
                            ? <span className="mt-1 block text-xs font-medium text-muted-foreground">+{more} more in this thread</span>
                            : isRoot && t.replyCount > 0 && <span className="mt-1 block text-xs text-muted-foreground">{t.replyCount} {t.replyCount === 1 ? 'reply' : 'replies'}</span>}
                    </span>
                </>
            ),
        }
    })
    const assets = shown.assets.map((a): Item => {
        const board = /\.excalidraw$/i.test(a.path)
        return {
            key: `a:${a.spaceId}/${a.id}`,
            pick: () => goFromHit(a.spaceId, board ? { kind: 'whiteboard', assetId: a.id } : { kind: 'file', assetId: a.id }),
            row: (
                <>
                    <Tile icon={board ? PenTool : FileText} />
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-1.5">
                            <span className="truncate font-mono text-xs">{mark(a.path)}</span>
                            {whereLabel(a.spaceId)}
                            {when(a.updatedAt)}
                        </span>
                        {a.snippet && <span className="line-clamp-1 text-sm text-muted-foreground">{mark(a.snippet)}</span>}
                    </span>
                </>
            ),
        }
    })
    if (conversations.length > 0) sections.push({ label: 'Messages', note: cappedNote('threads'), items: [...conversations, ...moreItem('threads', 'messages')] })
    if (assets.length > 0) sections.push({ label: 'Files', note: cappedNote('assets'), items: [...assets, ...moreItem('assets', 'files')] })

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
    const scopeChoices: Array<{ id: string | null; label: string }> = [{ id: null, label: `all of ${org.name}` }]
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
    const goTo = sections.some((sec) => sec.label === 'Go to')
    const status = !canSearch
        ? null
        : goTo && !hasResults
          // A place to go answers the query; "no matches" under it would read as wrong.
          ? (searching ? 'Searching…' : null)
        : searching && !hasResults
          ? 'Searching…'
          : !hasResults
            ? parsed.filtered
                ? 'No messages match — try fewer words or filters'
                : scoped
                  ? `No matches in ${placeLabel(scoped)} — try fewer words, or search all of ${org.name}`
                  : 'No matches — try fewer or shorter words'
            : null

    const placeholder = scoped ? `Search ${placeLabel(scoped)}` : `Search ${org.name}`

    const typed = serverQuery
    // In the dialog the panel wraps the field: the input sits in its first row.
    const top = dialog
    let at = 0
    const panel = (
        <Card variant="floating" size="none" className={cn(
            'absolute flex max-h-[min(40rem,80vh)] flex-col overflow-hidden animate-in fade-in-0 slide-in-from-top-1 duration-150',
            // At the top the panel wraps the field: the input sits in its first row.
            top ? '-inset-x-2 -top-2 pt-[46px]' : 'right-0 top-full z-40 mt-1 w-[min(36rem,85vw)]',
        )}>
            {scopeChoices.length > 1 && (
                // The scope as Slack words it: the search this panel runs, and the other one a Tab away.
                // Choosing keeps the input's focus, so the panel stays open.
                <div className="border-b border-border p-1" onMouseDown={(e) => e.preventDefault()}>
                    {scopeChoices.map((c) => {
                        const on = (scoped?.id ?? null) === c.id
                        return (
                            <RowButton key={c.id ?? 'org'} aria-pressed={on} onClick={() => setScope(c.id)} className="flex items-center gap-2.5 px-2 py-1.5">
                                <Search className="size-4 shrink-0 text-muted-foreground" />
                                <span className="min-w-0 flex-1 truncate text-sm">
                                    Search {c.label}{typed ? <> for <span className="font-semibold">{typed}</span></> : null}
                                </span>
                                {on ? <Check className="size-3.5 shrink-0 text-muted-foreground" /> : <Keycap>Tab</Keycap>}
                            </RowButton>
                        )
                    })}
                </div>
            )}
            <div className="min-h-0 flex-1 overflow-y-auto p-1">
                {sections.map((s) => {
                    const from = at
                    at += s.items.length
                    return (
                        <div key={s.label} className="pb-1">
                            <div className="flex items-baseline justify-between gap-2 px-2 pb-1 pt-2 text-xs font-medium text-muted-foreground">
                                {s.label}
                                {s.note && <span className="truncate font-normal">{s.note}</span>}
                            </div>
                            {s.items.map((item, i) => {
                                const index = from + i
                                const button = (
                                    <RowButton
                                        key={item.key}
                                        type="button"
                                        selected={index === sel}
                                        onMouseDown={(e) => e.preventDefault()}
                                        onClick={item.pick}
                                        onMouseMove={() => setSel(index)}
                                        ref={index === sel ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                                        className={item.card ? 'flex items-start gap-3 px-3 py-2.5' : 'flex items-center gap-2.5 px-2 py-1.5'}
                                    >
                                        {item.row}
                                    </RowButton>
                                )
                                // A message hit is a framed card, as in Slack's results.
                                return item.card
                                    ? <div key={item.key} className="search-hit-card mx-1 my-1.5 overflow-hidden rounded-lg border border-border">{button}</div>
                                    : button
                            })}
                        </div>
                    )
                })}
                {status && <div className="px-2 py-4 text-center text-sm text-muted-foreground">{status}</div>}
                {query.trim() === '' && (
                    // The filters, as chips that type themselves: what narrows a search, one click away.
                    <div className="flex flex-wrap items-center gap-1.5 px-2 pb-2 pt-1" onMouseDown={(e) => e.preventDefault()}>
                        <span className="pr-1 text-xs font-medium text-muted-foreground">Narrow with</span>
                        {FILTER_HINTS.map((f) => (
                            <Button key={f.token} variant="outline" size="xs" pill tooltip={f.label} onClick={() => complete(f.token, f.token.startsWith('has:'))}>
                                <f.icon className="size-3" />
                                <span className="font-mono">{f.token}</span>
                            </Button>
                        ))}
                    </div>
                )}
            </div>
            <div className="flex items-center gap-3 border-t border-border px-3 py-1.5 text-xs text-muted-foreground">
                <span className="flex items-center gap-1"><Keycap>↑</Keycap><Keycap>↓</Keycap> Select</span>
                <span className="flex items-center gap-1"><Keycap>↵</Keycap> Open</span>
                {scopeChoices.length > 1 && <span className="flex items-center gap-1"><Keycap>Tab</Keycap> Scope</span>}
                <span className="flex items-center gap-1"><Keycap>Esc</Keycap> {query ? 'Clear' : 'Close'}</span>
            </div>
        </Card>
    )

    const field = (
        <SearchField
            size="sm"
            ref={inputRef}
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onClear={() => setQuery('')}
            onFocus={() => setFocused(true)}
            onBlur={() => { setFocused(false); setSummoned(false) }}
            onMouseDown={() => { if (!focused) setScope(null) }}
            onKeyDown={onKeyDown}
            placeholder={placeholder}
            aria-label="Search"
            spellCheck={false}
            title={`Search (${chord('K')})`}
            className="relative"
            autoFocus={dialog}
            trailing={!focused && <Keycap>{chord('K')}</Keycap>}
        />
    )

    return (
        <SpaceProfilesProvider members={roster} here={NO_ONE_HERE} selfId={org.memberId}>
            <SpaceRefsProvider refs={refs}>
                {dialog ? (
                    <>
                        {summoned && createPortal(
                            // Over the page, centred near the top; the page dims behind it and a click there closes it.
                            <div className="spaces-search-dialog fixed inset-0 z-50">
                                <div aria-hidden className="search-backdrop fixed inset-0" onMouseDown={(e) => { e.preventDefault(); close() }} />
                                <div role="dialog" aria-label="Search" className="spaces-search-dialog-box is-open relative mx-auto">
                                    {open && panel}
                                    {field}
                                </div>
                            </div>,
                            document.body,
                        )}
                    </>
                ) : (
                    <div className={cn('relative', open && 'is-open z-50', className)}>
                        {field}
                        {open && panel}
                    </div>
                )}
            </SpaceRefsProvider>
        </SpaceProfilesProvider>
    )
}

/** The sidebar's search row (the web, 2026-12-11): it looks like a field and opens the search dialog. */
export function SearchRow({ onOpen }: { onOpen: () => void }) {
    return (
        // Exception: a button drawn as the search field it opens (spaces-header.css
        // .spaces-rail-search), a look no Button variant has.
        <Pressable
            aria-label="Search"
            onClick={onOpen}
            className="spaces-rail-search flex w-full items-center gap-2 rounded-md px-2 text-sm text-muted-foreground"
        >
            <Search className="size-3.5 shrink-0" />
            <span className="min-w-0 flex-1 truncate text-left">Search</span>
            <Keycap>{chord('K')}</Keycap>
        </Pressable>
    )
}
