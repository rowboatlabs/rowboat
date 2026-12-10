import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { AtSign, ChevronDown, FileText, Hash, Image, Link as LinkIcon, Lock, MessageSquare, Paperclip, PenTool, User } from 'lucide-react'
import type { spaces } from '@x/shared'
import { isConnectionMember } from '@x/shared/dist/spaces.js'
import { useDebounce } from '@/hooks/use-debounce'
import { STREAM_READ_KEY } from '@/hooks/use-space-chat'
import { useOrgRoster } from '@/hooks/use-space-members'
import { refreshSpacesOrgs, type OrgWithSpaces } from '@/hooks/use-spaces'
import { cn } from '@/lib/utils'
import { rankItems } from '@/lib/command-palette/rank'
import { parseSearchQuery } from '@/lib/spaces-corpus'
import { requestJump } from '@/lib/spaces-jump'
import { FIND_SEARCH_EVENT } from '@/lib/spaces-find'
import { chord } from '@/lib/shortcut'
import { formatFeedTime, resolveMentions } from '@/lib/spaces-presentation'
import type { RailSelection } from '@/lib/spaces-selection'
import { spaceVisitedAt } from '@/lib/spaces-visits'
import { highlight } from './highlight'
import { SearchField } from '@/components/kit/search-field'
import { RowButton } from '@/components/kit/button'
import { Badge } from '@/components/kit/badge'
import { Card } from '@/components/kit/card'
import { Segmented } from '@/components/kit/segmented'
import { toast } from '@/components/kit/toast'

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
// ("from:me") is a search. The bar makes the grammar discoverable: focusing
// it lists the filters, and a half-typed filter offers its values.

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

const EMPTY: spaces.SearchResults = { messages: [], topics: [], assets: [], truncated: { messages: false, topics: false, assets: false } }
const PAGE = 5
/** A filtered query is about messages alone, so it gets the room of all three sections. */
const FILTERED_PAGE = 20
/** The org's per-category cap — what "Show more" asks for. */
const MORE_PAGE = 50
/** How many spaces, DMs and people a query offers above its hits. */
const PLACES = 4
const FILTER_KEY = /^(from|mentions|in|has):(.*)$/
/** The selector's value for the whole org (space ids are ULIDs, so never this). */
const ORG_SCOPE = 'org'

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

export function SpacesSearchBar({ org, spaceId, active, onOpen, placement = 'top', className }: Props) {
    const places = useMemo<Place[]>(() => [
        ...org.spaces.map((s) => ({ id: s.id, name: s.name, direct: false, archived: !!s.archived, private: s.visibility !== 'open' })),
        ...org.directs.map((d) => ({ id: d.id, name: org.directLabels[d.id] ?? d.name, direct: true, archived: !!d.archived, private: true })),
    ], [org])
    const placeOf = useMemo(() => new Map(places.map((p) => [p.id, p])), [places])
    const spaceNames = useMemo(() => new Map(places.map((p) => [p.id, p.name])), [places])
    const spaceIds = useMemo(() => [...org.spaces, ...org.directs].map((s) => s.id), [org])
    const roster = useOrgRoster(org.id, spaceIds)
    const names = useMemo(() => new Map(roster.map((m) => [m.id, m.displayName])), [roster])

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
            : window.ipc.invoke('spaces:searchOrg', { orgId: org.id, ...within, q: debounced, limit: filtered ? FILTERED_PAGE : PAGE })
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
    const mark = (text: string) => highlight(resolveMentions(text, names, spaceNames), words)

    const close = () => {
        setFocused(false)
        inputRef.current?.blur()
    }
    const go = (id: string, sel?: RailSelection) => {
        onOpen(id, sel)
        close()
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

    const placeIcon = (place: Place) =>
        place.direct ? <User className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
            : place.private ? <Lock className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                : <Hash className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />

    const sections: Section[] = []

    // Suggestions: the filters themselves on an empty bar, a filter's values
    // while one is half-typed.
    if (query.trim() === '') {
        sections.push({
            label: 'Filters',
            note: 'combine with words',
            items: FILTER_HINTS.map((f) => ({
                key: `f:${f.token}`,
                suggestion: true,
                pick: () => complete(f.token, f.token.startsWith('has:')),
                row: (
                    <>
                        <f.icon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        <span className="w-20 shrink-0 font-mono text-xs">{f.token}</span>
                        <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">{f.label}</span>
                    </>
                ),
            })),
        })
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
                        <User className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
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
                        <User className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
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
            row: (
                <>
                    {placeIcon(p)}
                    <span className="truncate text-sm font-medium">{placeLabel(p)}</span>
                    {p.archived && <Badge>archived</Badge>}
                </>
            ),
        }))
        // An empty `in:#` lists every place (rankItems scores nothing for no text).
        const all = typed === '' ? places.slice(0, 6).map((p): Item => ({
            key: `in:${p.id}`, suggestion: true, pick: () => scopeTo(p.id),
            row: <>{placeIcon(p)}<span className="truncate text-sm font-medium">{placeLabel(p)}</span></>,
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
                row: (
                    <>
                        {placeIcon(t.place)}
                        <span className="truncate text-sm font-medium">{mark(t.place.name)}</span>
                        <span className="text-xs text-muted-foreground">{t.place.direct ? 'Direct message' : 'Space'}</span>
                        {t.place.archived && <Badge>archived</Badge>}
                    </>
                ),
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
                        <User className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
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
                    <ChevronDown className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span className="text-sm text-muted-foreground">Show more {noun}</span>
                </>
            ),
        }]
    }
    const cappedNote = (kind: spaces.SearchKind) =>
        shown.truncated[kind] && more === kind ? `newest ${MORE_PAGE} — add a word or filter to narrow` : undefined

    /** Where a hit lives, across the org: its space or DM. */
    const whereLabel = (id: string) => {
        if (scoped) return null
        const place = placeOf.get(id)
        // A DM reads as one, so its name beside an author's isn't taken for a second person.
        return place ? <span className="shrink-0 text-xs text-muted-foreground">{place.direct ? `DM · ${place.name}` : placeLabel(place)}</span> : null
    }

    const messages = shown.messages.map((m): Item => {
        const isRoot = m.threadRootId === m.messageId
        return {
            key: `m:${m.spaceId}/${m.messageId}`,
            pick: () => {
                // Land on the row, not just its pane: the destination scrolls to
                // data-mid and flashes once it has the message.
                requestJump({ topicId: isRoot ? STREAM_READ_KEY : m.threadRootId, messageId: m.messageId, offset: m.offset })
                go(m.spaceId, isRoot ? { kind: 'general' } : { kind: 'thread', rootMessageId: m.threadRootId })
            },
            row: (
                <>
                    <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                            <span className="truncate text-sm font-medium">
                                {names.get(m.author.memberId) ?? m.author.memberId}
                                {m.author.agentName ? <span className="font-normal text-muted-foreground"> · {m.author.agentName}</span> : null}
                            </span>
                            {whereLabel(m.spaceId)}
                            {m.topicTitle
                                ? <span className="truncate text-xs text-muted-foreground">in {mark(m.topicTitle)}</span>
                                : !isRoot && <span className="shrink-0 text-xs text-muted-foreground">in a thread</span>}
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatFeedTime(m.postedAt)}</span>
                        </span>
                        <span className="line-clamp-2 text-sm text-muted-foreground">{mark(m.snippet)}</span>
                    </span>
                </>
            ),
        }
    })
    const topics = shown.topics.map((t): Item => ({
        key: `t:${t.topic.id}`,
        pick: () => go(t.topic.spaceId, { kind: 'thread', rootMessageId: t.topic.rootMessageId }),
        row: (
            <>
                <MessageSquare className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-2">
                        <span className="truncate text-sm font-medium">{mark(t.topic.title)}</span>
                        {whereLabel(t.topic.spaceId)}
                        {t.topic.archived && <Badge>archived</Badge>}
                        <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatFeedTime(t.topic.createdAt)}</span>
                    </span>
                </span>
            </>
        ),
    }))
    const assets = shown.assets.map((a): Item => {
        const board = /\.excalidraw$/i.test(a.path)
        return {
            key: `a:${a.spaceId}/${a.id}`,
            pick: () => go(a.spaceId, board ? { kind: 'whiteboard', assetId: a.id } : { kind: 'file', assetId: a.id }),
            row: (
                <>
                    {board
                        ? <PenTool className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                        : <FileText className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />}
                    <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-2">
                            <span className="truncate font-mono text-xs">{mark(a.path)}</span>
                            {whereLabel(a.spaceId)}
                            <span className="ml-auto shrink-0 text-xs text-muted-foreground">{formatFeedTime(a.updatedAt)}</span>
                        </span>
                        {a.snippet && <span className="line-clamp-1 text-sm text-muted-foreground">{mark(a.snippet)}</span>}
                    </span>
                </>
            ),
        }
    })
    if (messages.length > 0) sections.push({ label: 'Messages', note: cappedNote('messages'), items: [...messages, ...moreItem('messages', 'messages')] })
    if (topics.length > 0) sections.push({ label: 'Discussions', note: cappedNote('topics'), items: [...topics, ...moreItem('topics', 'discussions')] })
    if (assets.length > 0) sections.push({ label: 'Files', note: cappedNote('assets'), items: [...assets, ...moreItem('assets', 'files')] })

    const items = sections.flatMap((s) => s.items)
    const hasResults = messages.length + topics.length + assets.length > 0

    // Selection resets when the result set changes — adjust during render,
    // not in an effect (the composer's candidate-list idiom).
    const [sel, setSel] = useState(0)
    const itemsKey = items.map((i) => i.key).join('|')
    const [selFor, setSelFor] = useState(itemsKey)
    if (selFor !== itemsKey) {
        setSelFor(itemsKey)
        if (sel !== 0) setSel(0)
    }

    // The selector's choices: the whole org, and the space on screen or the one in:# picked.
    const scopeChoices: Array<{ id: string | null; label: string }> = [{ id: null, label: `All of ${org.name}` }]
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

    let at = 0
    return (
        <div className={cn('relative', className)}>
            <SearchField
                size="sm"
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onFocus={() => setFocused(true)}
                onBlur={() => setFocused(false)}
                onMouseDown={() => { if (!focused) setScope(null) }}
                onKeyDown={onKeyDown}
                placeholder={placeholder}
                aria-label="Search"
                spellCheck={false}
                title={`Search (${chord('K')})`}
                trailing={
                    // Exception (kit/badge): a keycap for the search shortcut.
                    !focused && <kbd className="rounded-xs border border-border bg-background px-1 text-2xs">{chord('K')}</kbd>
                }
            />
            {open && (
                <Card variant="floating" size="none" className={cn(
                    'absolute top-full z-40 mt-1 flex max-h-[min(36rem,75vh)] flex-col overflow-hidden animate-in fade-in-0 slide-in-from-top-1 duration-150',
                    placement === 'top' ? 'inset-x-0' : 'right-0 w-[min(34rem,85vw)]',
                )}>
                    {/* Choosing keeps the input's focus, so the panel stays open. */}
                    <div className="flex items-center gap-2 border-b border-border px-2 py-1.5" onMouseDown={(e) => e.preventDefault()}>
                        <span className="text-xs text-muted-foreground">Search in</span>
                        <Segmented
                            label="Search in"
                            size="sm"
                            value={scoped?.id ?? ORG_SCOPE}
                            options={scopeChoices.map((c) => ({ value: c.id ?? ORG_SCOPE, label: c.label }))}
                            onChange={(v) => setScope(v === ORG_SCOPE ? null : v)}
                            className="min-w-0"
                        />
                        {scopeChoices.length > 1 && <span className="ml-auto shrink-0 text-xs text-muted-foreground/80">tab to switch</span>}
                    </div>
                    <div className="min-h-0 flex-1 overflow-y-auto p-1">
                        {sections.map((s) => {
                            const from = at
                            at += s.items.length
                            return (
                                <div key={s.label}>
                                    <div className="flex items-baseline justify-between gap-2 px-2 pb-0.5 pt-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground/80">
                                        {s.label}
                                        {s.note && <span className="truncate normal-case tracking-normal">{s.note}</span>}
                                    </div>
                                    {s.items.map((item, i) => {
                                        const index = from + i
                                        return (
                                            <RowButton
                                                key={item.key}
                                                type="button"
                                                selected={index === sel}
                                                onMouseDown={(e) => e.preventDefault()}
                                                onClick={item.pick}
                                                onMouseMove={() => setSel(index)}
                                                ref={index === sel ? (el) => el?.scrollIntoView({ block: 'nearest' }) : undefined}
                                                className="flex items-start gap-2 px-2 py-1.5"
                                            >
                                                {item.row}
                                            </RowButton>
                                        )
                                    })}
                                </div>
                            )
                        })}
                        {status && <div className="px-2 py-3 text-center text-sm text-muted-foreground">{status}</div>}
                    </div>
                    <div className="border-t border-border px-3 py-1 text-xs text-muted-foreground/80">
                        {hasResults ? '↑↓ to move · ↵ to open · esc to clear' : '↑↓ to move · ↵ to pick · from: in: has: mentions: narrow a search'}
                    </div>
                </Card>
            )}
        </div>
    )
}
