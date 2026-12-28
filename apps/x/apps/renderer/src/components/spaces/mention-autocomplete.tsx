import { roleMentionStyle } from './role-mention'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { LOCAL_RUNTIME } from '@/lib/feature-flags'
import { createPortal } from 'react-dom'
import type { Editor } from '@tiptap/core'
import { Bot, FileText, Hash, Megaphone } from 'lucide-react'
import type { spaces } from '@x/shared'
import { RowButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { agentLabel } from '@/lib/agent-kinds'
import { RoleIcon } from './role-label'
import { MemberAvatar } from '@/components/spaces/atoms'
import { caretContext, type CaretContext } from '@/components/spaces/composer-editor'
import { LOCAL_AGENT_HANDLE } from '@/components/spaces/composer-mention'
import { useSpaceRefs } from '@/components/spaces/space-markdown'
import { useOrgListings } from '@/hooks/use-space-boards'
import { isAgentOffline, useAgentsOnline, useOrgRoster, useSpaceMembers } from '@/hooks/use-space-members'
import { useSpacesOrgs } from '@/hooks/use-spaces'
import { assetWireUrl } from '@/lib/spaces-presentation'
import { byRank, matchRank } from '@/lib/mention-rank'
import { isDeparted, isOthersPersonalAgent, isRetiredAgent } from '@/lib/spaces-direct'
import { isConnectionMember, MANAGER_HANDLE, queriesManager } from '@x/shared/dist/spaces.js'

// The @ autocomplete behind every mention surface — the composer and the
// inline message editor. The hook owns the popup's whole lifecycle off the
// editor's own events; the host renders <MentionMenu> inside its relative
// box and routes keydowns through onKeyDown ahead of its other bindings.
// What it offers comes from the pane's refs alone (both hosts get the same
// sources): the whole org's people, its shared spaces, and the files of
// every shared space the reader is in — this space's ranking first.

interface RoleGroup {
    key: string
    label: string
    role: spaces.AgentRole
    members: spaces.Member[]
    specialization: boolean
}

export interface MentionCandidate {
    id: string
    label: string
    hint?: string
    choosingRole?: string
    group?: RoleGroup
    isAgent?: boolean
    isBroadcast?: boolean
    /** A space suggestion — picking it inserts a `#Name` reference (a space mention node). */
    space?: { id: string; name: string }
    /** A file suggestion — picking it inserts a markdown link naming the file by id, on its own space. `spaceName` is set when that is not this space. */
    file?: { assetId: string; path: string; spaceId: string; spaceName?: string }
}

// "/" so typing into a folder ("@design/sc…") keeps the file query alive.
export const MENTION_RE = /(^|[\s([{])@([\p{L}\p{N}_./-]*)$/u

/** The menu's row cap — ten fit the scroll box; a narrower query brings the rest up. */
const MAX_ROWS = 10

const NO_SPACE_IDS: readonly string[] = []

export function useMentionAutocomplete(editor: Editor | null) {
    /** Where the caret sits (text-before-caret + doc position) — what the trigger matches against. */
    const [context, setContext] = useState<CaretContext | null>(null)
    const [open, setOpen] = useState(false)
    const [rolePicker, setRolePicker] = useState<{ key: string; recent: string | null } | null>(null)
    const [index, setIndex] = useState(0)

    // The sources. Without refs (a host outside a space pane) every store
    // read is empty and no request is fired.
    const refs = useSpaceRefs()
    const orgId = refs?.orgId ?? ''
    const spaceId = refs?.spaceId ?? ''
    const { orgs } = useSpacesOrgs()
    const org = orgs.find((o) => o.id === orgId)
    const selfMemberId = org?.memberId
    // 2026-12-28, recent role recipients. Store only the last chosen id.
    // The live space roster still determines who can be offered.
    const recentKey = (key: string) => 'spaces:role-recipient:' + JSON.stringify([orgId, selfMemberId, spaceId, key])
    const sharedIds = useMemo(() => org?.spaces.map((s) => s.id) ?? NO_SPACE_IDS, [org])
    // Files: every shared space's, plus this one's when it is a DM (a DM's
    // own files open for its participants; other DMs' files open for nobody).
    const listingOrgs = useMemo(
        () => (orgId ? [{ id: orgId, spaceIds: spaceId && !sharedIds.includes(spaceId) ? [spaceId, ...sharedIds] : sharedIds }] : []),
        [orgId, spaceId, sharedIds],
    )
    const spaceMembers = useSpaceMembers(orgId, spaceId)
    const orgRoster = useOrgRoster(orgId, sharedIds)
    const listings = useOrgListings(listingOrgs).get(orgId)

    // Open on "@" at a word start; stay open while the query grows. A plain
    // caret move only retargets the match — clicking beside an "@word" that
    // is already text must not pop the menu.
    useEffect(() => {
        if (!editor) return
        const onUpdate = ({ editor: ed }: { editor: Editor }) => {
            const ctx = caretContext(ed)
            setRolePicker(null)
            setContext(ctx)
            setOpen(!!ctx && MENTION_RE.test(ctx.text))
        }
        const onSelectionUpdate = ({ editor: ed }: { editor: Editor }) => setContext(caretContext(ed))
        editor.on('update', onUpdate)
        editor.on('selectionUpdate', onSelectionUpdate)
        return () => {
            editor.off('update', onUpdate)
            editor.off('selectionUpdate', onSelectionUpdate)
        }
    }, [editor])

    const match = useMemo(() => {
        if (!open || !context) return null
        const m = MENTION_RE.exec(context.text)
        if (!m) return null
        const query = m[2] ?? ''
        return { query: query.toLowerCase(), from: context.from - query.length - 1, to: context.from }
    }, [context, open])

    // A local agent whose owner's computer isn't running it says so (2026-10-28): the mention waits until it is.
    const online = useAgentsOnline(orgId)
    // Its role leads (2026-12-25, agent roles): what it does tells agents with like names apart.
    const agentHint = (m: spaces.Member) => `${m.agentRole ? `${[m.agentRole.label, ...(m.agentRole.specializations ?? [])].join(' · ')} · ` : ''}${agentLabel(m.agentKind, m.agentConnection)}${m.personal ? ' · personal' : ''}${isAgentOffline(m, online) ? ' · offline' : ''}`
    const candidates = useMemo<MentionCandidate[]>(() => {
        if (!match) return []
        const q = match.query
        const people: MentionCandidate[] = []
        if (LOCAL_RUNTIME && LOCAL_AGENT_HANDLE.startsWith(q)) people.push({ id: 'rowboat', label: LOCAL_AGENT_HANDLE, hint: 'your agent — acts only when asked', isAgent: true })
        if ('here'.startsWith(q)) people.push({ id: 'here', label: 'here', hint: 'notify everyone online', isBroadcast: true })
        // This space's people first, then the rest of the org. Someone not in
        // this space can be named but is not notified (the org drops their
        // stamp) — the hint says so.
        const inSpace = new Set(spaceMembers.map((m) => m.id))
        // A name matches anywhere; an id only as a prefix — a one-letter query
        // is a substring of most ULIDs and would drown the files below.
        // Ranking stays inside each group: this space's people still lead the org's.
        const rank = (m: spaces.Member) => (!q || m.id.toLowerCase().startsWith(q) ? 0 : matchRank(m.displayName, q))
        // Nobody names a deleted account (2026-10-13); a DM keeps one as a member.
        // Someone else's personal agent is left out too (2026-10-26): it answers its owner only.
        // So is Ro while an admin has it off (2026-10-30).
        // And a space connection's member (harbor spec §8 Space connections, 2026-11-28): it posts what its app sends, and nothing answers a mention of it.
        const pickable = (m: spaces.Member) => !isDeparted(m) && !isOthersPersonalAgent(m, selfMemberId) && !isRetiredAgent(m) && !isConnectionMember(m)
        // @manager is this space's own agent (2026-12-24, Arjun): a query
        // heading for it puts that agent first, and its row always says so,
        // so the alias is learnt from the menu. Picking it inserts the agent's
        // own member token (@x/shared MANAGER_HANDLE).
        const managerId = org?.spaces.find((s) => s.id === spaceId)?.agentId
        const manager = managerId ? spaceMembers.find((m) => m.id === managerId && pickable(m)) : undefined
        const memberRow = (m: spaces.Member): MentionCandidate => {
            const hint = m.id === selfMemberId ? 'you' : m.kind === 'agent' ? (m.id === manager?.id ? `@${MANAGER_HANDLE} · ${agentHint(m)}` : agentHint(m)) : undefined
            return { id: m.id, label: m.displayName, ...(hint ? { hint } : {}) }
        }
        const managerFirst = manager !== undefined && queriesManager(q)
        if (managerFirst && manager) people.push(memberRow(manager))
        // 2026-12-28, single-recipient role mentions. Recompute eligibility
        // while the picker is open so a departed agent cannot be selected.
        const groups = new Map<string, RoleGroup>()
        const include = (member: spaces.Member, role: spaces.AgentRole, label: string, specialization = false) => {
            const key = (specialization ? 'specialization:' : '') + label.toLowerCase()
            const group = groups.get(key) ?? { key, label, role, members: [], specialization }
            group.members.push(member)
            groups.set(key, group)
        }
        for (const m of spaceMembers) {
            if (!m.agentRole || m.kind !== 'agent' || !pickable(m)) continue
            const role = m.agentRole
            include(m, role, role.label)
            for (const label of role.specializations ?? []) {
                include(m, role, label, true)
                if (q.includes('/')) include(m, role, `${role.label}/${label}`, true)
            }
        }
        const selected = rolePicker && groups.get(rolePicker.key)
        if (selected) {
            const recent = rolePicker?.recent
            return selected.members.map(m => {
                const row = memberRow(m)
                if (m.id === recent) row.hint = `Recently used · ${row.hint}`
                return { ...row, choosingRole: selected.label }
            }).sort((a, b) => Number(b.id === recent) - Number(a.id === recent))
        }
        const roles = Array.from(groups, ([key, group]) => ({
            rank: matchRank(group.label.replace(/\s+/g, '-'), q),
            row: { id: 'role:' + key, label: group.label, group,
                hint: group.members.length > 1 ? `Choose one of ${group.members.length} agents ›` : `${group.specialization ? 'Specialization' : 'Role'} · ${group.members[0]?.displayName}` },
        }))
        const localRows = spaceMembers
            .filter(m => pickable(m) && !(managerFirst && m.id === manager?.id))
            .map(m => ({ row: memberRow(m), rank: rank(m) }))
        people.push(...byRank<MentionCandidate>([...localRows, ...roles]))
        people.push(...byRank(orgRoster.filter((m) => !inSpace.has(m.id) && pickable(m)).map((m) => {
            const hint = m.kind === 'agent' ? `${agentHint(m)} · not in this space` : 'not in this space'
            return { row: { id: m.id, label: m.displayName, hint }, rank: rank(m) }
        })))
        // Shared spaces, as #Name references (a DM is nobody's to point at).
        const spaceRows = byRank<MentionCandidate>((org?.spaces ?? []).map((s) => ({
            row: { id: `space:${s.id}`, label: s.name, space: { id: s.id, name: s.name } },
            rank: q ? matchRank(s.name, q) : 0,
        })))
        if (!q) return [...people, ...spaceRows].slice(0, MAX_ROWS)
        // Files join once a query exists (a bare "@" is a people gesture);
        // picking one inserts a markdown link, not a mention. Ranked by name;
        // on a tie this space's files come before every shared space's.
        const fileMatches: { row: MentionCandidate; rank: number }[] = []
        const fileRows = (fromSpaceId: string, spaceName?: string) => {
            for (const e of listings?.get(fromSpaceId) ?? []) {
                // The name ranks; the folder still finds it ("@design/sc…"), as a plain contains.
                const name = e.path.split('/').pop() ?? e.path
                const nameRank = matchRank(name, q)
                const rank = nameRank >= 0 ? nameRank : e.path.toLowerCase().includes(q) ? 2 : -1
                if (rank < 0) continue
                const folder = e.path.includes('/')
                const hint = spaceName ? (folder ? `${e.path} · in ${spaceName}` : `in ${spaceName}`) : folder ? e.path : undefined
                fileMatches.push({ rank, row: {
                    id: `file:${fromSpaceId}/${e.id}`,
                    label: name,
                    ...(hint ? { hint } : {}),
                    file: { assetId: e.id, path: e.path, spaceId: fromSpaceId, ...(spaceName ? { spaceName } : {}) },
                } })
            }
        }
        if (spaceId) fileRows(spaceId)
        for (const s of org?.spaces ?? []) if (s.id !== spaceId) fileRows(s.id, s.name)
        const files = byRank(fileMatches)
        // Files keep a few rows of their own: a query heading for a file must
        // not be buried under every person whose name shares its letters.
        const fileQuota = Math.min(files.length, 4)
        return [...[...people, ...spaceRows].slice(0, MAX_ROWS - fileQuota), ...files].slice(0, MAX_ROWS)
    // agentHint reads `online`; it changes with it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [rolePicker, match, spaceMembers, orgRoster, org, listings, spaceId, selfMemberId, online])

    // Reset the highlighted row whenever the query changes (adjust-on-change, not an effect).
    const query = match?.query ?? null
    const [lastQuery, setLastQuery] = useState<string | null>(null)
    if (query !== lastQuery) {
        setRolePicker(null)
        setLastQuery(query)
        setIndex(0)
    }
    const show = open && !!match && candidates.length > 0

    // A person, a space, @rowboat, or @here becomes ONE mention node
    // (composer-editor MentionNode): a pill holding the id, serialized to the
    // wire's token on send. A file becomes a live link — the contract's
    // canonical asset URL naming the file by id on ITS space (stable across
    // renames; the anchor opens another space's file there), labelled with
    // its name; standard markdown on the wire. Inserted as literal nodes,
    // never re-parsed as markdown.
    const pick = (c: MentionCandidate) => {
        if (!match || !editor) return
        const recipientRole = c.group?.key ?? (c.choosingRole && rolePicker?.key)
        if (c.group) {
            if (c.group.members.length > 1) {
                const key = c.group.key
                let recent = null
                try {
                    if (selfMemberId) recent = window.localStorage.getItem(recentKey(key))
                } catch { /* Storage may be disabled. */ }
                setRolePicker({ key, recent })
                setIndex(0)
                return
            }
            const member = c.group.members[0]
            if (!member) return
            c = { id: member.id, label: member.displayName }
        }
        const chain = editor.chain().focus().deleteRange({ from: match.from, to: match.to })
        if (c.file) {
            // Files come from the org listing, so refs are there whenever a file is.
            if (!refs) return
            const href = assetWireUrl({ orgAddress: refs.orgAddress, spaceId: c.file.spaceId }, c.file.assetId)
            chain.insertContent([
                { type: 'text', text: c.file.path.split('/').pop() ?? c.file.path, marks: [{ type: 'link', attrs: { href } }] },
                { type: 'text', text: ' ' },
            ]).run()
        } else if (c.space) {
            chain.insertContent([{ type: 'mention', attrs: { kind: 'space', id: c.space.id, label: c.space.name } }, { type: 'text', text: ' ' }]).run()
        } else if (c.isAgent || c.isBroadcast) {
            chain.insertContent([{ type: 'mention', attrs: { kind: c.id, id: null, label: c.id } }, { type: 'text', text: ' ' }]).run()
        } else {
            const inserted = chain.insertContent([{ type: 'mention', attrs: { kind: 'member', id: c.id, label: c.label } }, { type: 'text', text: ' ' }]).run()
            if (inserted && selfMemberId && recipientRole) {
                try {
                    window.localStorage.setItem(recentKey(recipientRole), c.id)
                } catch { /* A mention works without local history. */ }
            }
        }
        setOpen(false)
    }

    /** Arrow/Enter/Tab/Escape while the menu shows; true = consumed. */
    const onKeyDown = (e: KeyboardEvent): boolean => {
        if (!show) return false
        if (e.key === 'ArrowDown') {
            setIndex((i) => (i + 1) % candidates.length)
            return true
        }
        if (e.key === 'ArrowUp') {
            setIndex((i) => (i - 1 + candidates.length) % candidates.length)
            return true
        }
        if (e.key === 'Enter' || e.key === 'Tab') {
            const c = candidates[index]
            if (c) pick(c)
            return true
        }
        if (e.key === 'Escape') {
            if (rolePicker) {
                setRolePicker(null)
                setIndex(0)
            } else setOpen(false)
            return true
        }
        return false
    }

    return { show, candidates, index, pick, onKeyDown, close: () => setOpen(false) }
}

/**
 * The dropdown. Anchored just above the host's box — but portalled and
 * fixed-positioned, because the inline editor lives inside the stream's
 * scroll container, which would clip an absolutely-positioned menu at its
 * top edge. Flips below the box when there isn't room above.
 */
export function MentionMenu({ anchor, candidates, index, onPick }: {
    /** The host's bordered box — the menu hugs its top-left. */
    anchor: HTMLElement | null
    candidates: readonly MentionCandidate[]
    index: number
    onPick: (c: MentionCandidate) => void
}) {
    const choosingRole = candidates[0]?.choosingRole
    const menuRef = useRef<HTMLDivElement | null>(null)
    // Placement writes straight to the node instead of going through state:
    // a scroll handler that setState'd would re-render the menu on every
    // scroll event AND land a frame late, so the menu would visibly lag the
    // box it is pinned to. Direct writes happen in the same frame as the
    // scroll. Measured, not estimated — the row count drives the height.
    useLayoutEffect(() => {
        const place = () => {
            const el = menuRef.current
            const box = anchor?.getBoundingClientRect()
            if (!el || !box) return
            const gap = 4
            const menu = el.getBoundingClientRect()
            const above = box.top - gap - menu.height
            const left = Math.max(8, Math.min(box.left + 8, window.innerWidth - menu.width - 8))
            const top = above >= 8 ? above : Math.max(8, Math.min(box.bottom + gap, window.innerHeight - menu.height - 8))
            el.style.left = `${left}px`
            el.style.top = `${top}px`
            // Revealed only once placed — the first paint is already correct
            // (a layout effect runs before it), so there is no flash at 0,0.
            el.style.visibility = 'visible'
        }
        place()
        // Capture phase: the stream scrolls, not the window.
        window.addEventListener('scroll', place, true)
        window.addEventListener('resize', place)
        return () => {
            window.removeEventListener('scroll', place, true)
            window.removeEventListener('resize', place)
        }
    }, [anchor, candidates.length])

    // The list scrolls once it is full: the arrowed-to row must stay in view.
    useLayoutEffect(() => {
        menuRef.current?.querySelector<HTMLElement>('[data-active]')?.scrollIntoView?.({ block: 'nearest' })
    }, [index])

    return createPortal(
        <Card
            variant="floating"
            size="none"
            ref={menuRef}
            data-slot="mention-menu"
            // left/top/visibility are owned by place() above. React never
            // rewrites them: this object is value-identical on every render,
            // so the style diff is empty and the imperative values stand.
            style={{ position: 'fixed', visibility: 'hidden' }}
            className="z-50 max-h-80 w-72 overflow-y-auto p-1.5"
        >
            {choosingRole && <div className="px-2 py-1 text-xs font-medium text-muted-foreground">Choose one agent · {choosingRole}</div>}
            {candidates.map((c, i) => (
                <RowButton
                    key={c.id}
                    selected={i === index}
                    data-active={i === index ? '' : undefined}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => onPick(c)}
                    className="flex items-center gap-2 px-2 py-1.5"
                >
                    {c.group ? (
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted"><RoleIcon preset={c.group.role.preset} /></span>
                    ) : c.isAgent ? (
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-foreground text-background"><Bot className="size-3.5" /></span>
                    ) : c.isBroadcast ? (
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Megaphone className="size-3.5" /></span>
                    ) : c.file ? (
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><FileText className="size-3.5" /></span>
                    ) : c.space ? (
                        <span className="inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground"><Hash className="size-3.5" /></span>
                    ) : (
                        <MemberAvatar id={c.id} name={c.label} size="sm" className="size-6 text-2xs" />
                    )}
                    <span className="min-w-0 flex-1">
                        {c.group ? (
                            // 2026-12-28: drawn as the composer's own mention chip (.composer-mention), so the
                            // message colours stay in the message styles (theme.test.ts).
                            <span style={roleMentionStyle(c.group.role)} className="composer-mention inline-block max-w-full truncate px-1 text-sm">
                                @{c.label}
                            </span>
                        ) : <span className="block truncate text-sm font-medium">{c.label}</span>}
                        {c.hint && <span className="block truncate text-xs text-muted-foreground">{c.hint}</span>}
                    </span>
                </RowButton>
            ))}
            <div className="px-2 pb-0.5 pt-1 text-xs text-muted-foreground">↑↓ · ↵ or ⇥ to pick · {choosingRole ? 'esc to go back' : 'esc'}</div>
        </Card>,
        document.body,
    )
}
