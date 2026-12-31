import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Users, X } from 'lucide-react'
import { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton, Pressable, RowButton, TextButton } from '@/components/kit/button'
import { Card } from '@/components/kit/card'
import { EmptyState, ErrorState, LoadingState, PageColumn, SectionTitle } from '@/components/kit/page'
import { Segmented } from '@/components/kit/segmented'
import { MemberAvatar } from '@/components/spaces/atoms'
import { CARD_ROW, CardRows, GraphBar } from '@/components/spaces/space-graph-card'
import { useSpaceNav } from '@/components/spaces/space-nav'
import { RUNNING } from '@/hooks/use-message-invocations'
import { useSpaceInvocations } from '@/hooks/use-space-invocations'
import { agentLabel } from '@/lib/agent-kinds'
import { buildTeamMap, tiesOf, TEAM_LINE_MIN, type TeamLink, type TeamMap, type TeamNode } from '@/lib/space-team-model'
import { invokeSpace } from '@/lib/spaces-invoke'
import { cn } from '@/lib/utils'
import { t, useI18n } from '@/i18n'

// The Graph tab's Team view (2026-12-09, Arjun, "agents shortcut" in
// rowboat): who is in this space, and who asks which agent for work. People
// on top, each over the agents they ask most; a line is requests that were
// made, thicker the more there were, with the count on it. It is drawn from
// the invocations Harbor already keeps (getSpaceTeam), so it is in every
// shared space and nothing is sent anywhere to build it. A line is never
// "reports to": that is the org chart's, and being in a space together is
// not a relation at all.

/** How far back the lines go. */
const SPANS = [{ value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '90', label: '90 days' }] as const
type Span = (typeof SPANS)[number]['value']
/** A face is the kit's `xl` avatar, 36px: lines stop short of it, and of the name under it. */
const FACE = 18
const UNDER = 44
/** A burst of messages is one reason to ask again, not one each. */
const SETTLE_MS = 3_000

const first = (name: string): string => name.trim().split(/\s+/)[0] ?? name
const requests = (n: number): string => (n === 1 ? t('team.requestOne', { count: n.toLocaleString() }) : t('team.requests', { count: n.toLocaleString() }))

export function SpaceTeamView({ orgId, space, members, selfId, refreshTick, onOpenThread, switcher }: {
    orgId: string
    space: spaces.Space
    members: readonly spaces.Member[]
    selfId: string
    /** Bumped on any durable event in the space: a reason to ask again. */
    refreshTick: number
    onOpenThread: (rootMessageId: string) => void
    /** The Graph tab's switch between its two maps: it leads this one's bar. */
    switcher: ReactNode
}) {
    const { t: tr } = useI18n()
    const spans = [{ value: '7' as const, label: tr('team.span7d') }, { value: '30' as const, label: tr('team.span30d') }, { value: '90' as const, label: tr('team.span90d') }]
    const [span, setSpan] = useState<Span>('30')
    const [team, setTeam] = useState<spaces.SpaceTeam | null>(null)
    const [error, setError] = useState<string | null>(null)
    const [retry, setRetry] = useState(0)
    const [all, setAll] = useState(false)
    const [picked, setPicked] = useState<string | null>(null)
    const [hover, setHover] = useState<string | null>(null)

    // What was last asked for. A new space or span is asked at once; the same one again, prompted by the space's events, waits for them to settle.
    const asked = useRef('')
    useEffect(() => {
        let current = true
        const what = `${orgId}/${space.id}/${span}`
        const timer = setTimeout(() => {
            asked.current = what
            invokeSpace('spaces:getSpaceTeam', { orgId, spaceId: space.id, days: Number(span) }).then(
                (next) => { if (current) { setTeam(next); setError(null) } },
                (err: unknown) => { if (current) setError(err instanceof Error ? err.message : tr('team.loadFailed')) },
            )
        }, asked.current === what ? SETTLE_MS : 0)
        return () => { current = false; clearTimeout(timer) }
    }, [orgId, space.id, span, refreshTick, retry])

    const map = useMemo(() => (team ? buildTeamMap(team, members, all) : null), [team, members, all])
    const byMessage = useSpaceInvocations(orgId, space.id)
    const running = useMemo(() => [...byMessage.values()].flat().filter((i) => RUNNING.includes(i.state)), [byMessage])
    const names = useMemo(() => new Map(members.map((m) => [m.id, m.displayName])), [members])
    const shown = picked !== null && members.some((m) => m.id === picked) ? picked : null

    // One tree whatever there is to show, so the bar and its switch stay put while the team loads.
    const folded = map ? map.folded.people + map.folded.agents : 0
    return <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
        <GraphBar switcher={switcher}>
            <Segmented label={tr('team.howFarBack')} size="sm" value={span} onChange={setSpan} options={spans} />
            {map && <span className="text-muted-foreground">{tr('team.summaryBar', { requests: requests(map.requests), people: map.people, agents: map.agents })}</span>}
        </GraphBar>
        {!team || !map
            ? error
                ? <PageColumn className="flex flex-1 items-start"><ErrorState title={tr('team.loadFailed')} onRetry={() => setRetry((n) => n + 1)}>{error}</ErrorState></PageColumn>
                : <LoadingState align="center" className="flex-1 justify-center" />
            : map.nodes.length === 0
                ? <PageColumn className="flex flex-1 items-start">
                    <EmptyState icon={<Users />} title={map.requests === 0 ? tr('team.noRequestsTitle') : tr('team.tooFewTitle')}
                        action={map.requests > 0 && <Button variant="outline" onClick={() => setAll(true)}>{tr('threads.showEveryone')}</Button>}>
                        {map.requests === 0 ? tr('team.noRequestsBody', { days: span }) : tr('team.tooFewBody', { requests: requests(map.requests), days: span, min: TEAM_LINE_MIN })}
                    </EmptyState></PageColumn>
                : <div className={cn('flex min-h-0 min-w-0 flex-1 overflow-auto pb-10', shown !== null && 'mr-[19rem]')} onClick={() => setPicked(null)}>
                    <TeamCanvas orgId={orgId} map={map} dri={space.dri} selfId={selfId} names={names} running={running} lit={hover ?? shown} picked={shown} onHover={setHover} onPick={setPicked} />
                </div>}
        {map && (folded > 0 || all) && map.nodes.length > 0 && <p className="space-graph-note absolute bottom-3 left-3 flex items-center gap-2 rounded-md px-2 py-1 text-muted-foreground">
            {all ? tr('team.showingEveryone') : tr('team.foldedNote', { count: folded, min: TEAM_LINE_MIN })}
            <TextButton variant="muted" onClick={() => setAll(!all)}>{all ? tr('team.showFewer') : tr('threads.showEveryone')}</TextButton>
        </p>}
        {team && shown !== null && <div className="pointer-events-none absolute bottom-3 right-3 top-12 flex w-72 flex-col">
            <MemberCard key={shown} orgId={orgId} team={team} members={members} id={shown} selfId={selfId} dri={space.dri} names={names} running={running} onPick={setPicked} onOpenThread={onOpenThread} />
        </div>}
    </div>
}

// --- the map --------------------------------------------------------------------------

/** A line from one face to another: straight, or bowed when the two ask each other, so the pair's lines do not lie on each other. */
function curve(from: TeamNode, to: TeamNode, mutual: boolean): { d: string; head: string; label: { x: number; y: number } } {
    const dx = to.x - from.x, dy = to.y - from.y
    const length = Math.hypot(dx, dy) || 1
    // The control point is off to the left of the direction of travel: A to B and B to A bow apart.
    const bow = mutual ? Math.min(34, length * 0.16) : 0
    const cx = (from.x + to.x) / 2 + (dy / length) * bow, cy = (from.y + to.y) / 2 - (dx / length) * bow
    const toward = (px: number, py: number, qx: number, qy: number, by: number) => { const d = Math.hypot(qx - px, qy - py) || 1; return { x: px + ((qx - px) / d) * by, y: py + ((qy - py) / d) * by } }
    // Leaving downward, a line starts under the name; arriving, it stops at the face.
    const start = toward(from.x, from.y, cx, cy, dy > FACE ? UNDER : FACE + 6)
    const tip = toward(to.x, to.y, cx, cy, dy < -FACE ? UNDER : FACE + 6)
    const back = toward(tip.x, tip.y, cx, cy, 10)
    const nx = -(tip.y - back.y) * 0.5, ny = (tip.x - back.x) * 0.5
    return {
        d: `M${start.x.toFixed(1)} ${start.y.toFixed(1)}Q${cx.toFixed(1)} ${cy.toFixed(1)} ${back.x.toFixed(1)} ${back.y.toFixed(1)}`,
        head: `M${tip.x.toFixed(1)} ${tip.y.toFixed(1)}L${(back.x + nx).toFixed(1)} ${(back.y + ny).toFixed(1)}L${(back.x - nx).toFixed(1)} ${(back.y - ny).toFixed(1)}Z`,
        // Nearer the agent asked, where the lines from one person have fanned apart.
        label: { x: 0.16 * start.x + 0.48 * cx + 0.36 * tip.x, y: 0.16 * start.y + 0.48 * cy + 0.36 * tip.y },
    }
}

function TeamCanvas({ orgId, map, dri, selfId, names, running, lit, picked, onHover, onPick }: {
    orgId: string
    map: TeamMap
    dri: string | undefined
    selfId: string
    names: ReadonlyMap<string, string>
    running: readonly spaces.Invocation[]
    /** The member whose lines stand out: the hovered one, else the picked. */
    lit: string | null
    picked: string | null
    onHover: (id: string | null) => void
    onPick: (id: string | null) => void
}) {
    const { t: tr } = useI18n()
    const at = useMemo(() => new Map(map.nodes.map((n) => [n.id, n])), [map])
    const near = useMemo(() => new Set(lit === null ? [] : [lit, ...map.links.filter((l) => l.from === lit || l.to === lit).flatMap((l) => [l.from, l.to])]), [map, lit])
    const drawn = useMemo(() => map.links.flatMap((l) => { const from = at.get(l.from), to = at.get(l.to); return from && to ? [{ link: l, ...curve(from, to, map.links.some((r) => r.from === l.to && r.to === l.from)) }] : [] }), [map, at])
    const state = (id: string): 'working' | 'waiting' | null => {
        const mine = running.filter((i) => i.agentId === id)
        return mine.some((i) => i.state === 'working') ? 'working' : mine.some((i) => i.state === 'waiting') ? 'waiting' : null
    }
    return <div className="relative m-auto shrink-0" style={{ width: map.width, height: map.height }}>
        <svg aria-hidden="true" width={map.width} height={map.height} className="absolute inset-0">
            {drawn.map(({ link, d, head }) => {
                const on = lit !== null && (link.from === lit || link.to === lit)
                const stroke = lit === null ? 'var(--team-line)' : on ? 'var(--team-line-lit)' : 'var(--team-line-faint)'
                return <g key={`${link.from}>${link.to}`}>
                    <path d={d} fill="none" stroke={stroke} strokeLinecap="round" strokeWidth={1.2 + 6.5 * Math.sqrt(link.count / map.max)} />
                    <path d={head} fill={stroke} />
                </g>
            })}
        </svg>
        {drawn.map(({ link, label }) => {
            const on = lit === null || link.from === lit || link.to === lit
            return <span key={`${link.from}>${link.to}`} title={tr('team.askedTitle', { from: names.get(link.from) ?? tr('team.someone'), to: names.get(link.to) ?? tr('spaceSettings.anAgent'), count: link.count.toLocaleString() })}
                className={cn('space-graph-note absolute -translate-x-1/2 -translate-y-1/2 rounded-sm px-1 text-xs font-medium tabular-nums', !on && 'opacity-20')} style={{ left: label.x, top: label.y }}>{link.count.toLocaleString()}</span>
        })}
        {map.nodes.map((n) => {
            const busy = state(n.id)
            const owner = n.member.ownerId === selfId ? tr('agents.yours') : n.member.ownerId ? tr('team.ownerPossessive', { name: first(names.get(n.member.ownerId) ?? tr('team.someone')) }) : null
            // Exception (kit/button): a face on the map, placed by its coordinates; the avatar and the name are the surface.
            return <Pressable key={n.id} aria-label={n.member.displayName} aria-pressed={picked === n.id}
                onClick={(e) => { e.stopPropagation(); onPick(picked === n.id ? null : n.id) }} onMouseEnter={() => onHover(n.id)} onMouseLeave={() => onHover(null)} onFocus={() => onHover(n.id)} onBlur={() => onHover(null)}
                className={cn('absolute flex w-32 -translate-x-1/2 flex-col items-center rounded-md text-center transition-opacity', (n.idle || (lit !== null && !near.has(n.id))) && 'opacity-30')}
                style={{ left: n.x, top: n.y - FACE }}>
                <span className={cn('relative inline-flex rounded-md', picked === n.id && 'outline-2 outline-offset-2 outline-foreground')}>
                    <MemberAvatar orgId={orgId} id={n.id} name={n.member.displayName} size="xl" agent={n.kind === 'agent'} {...(n.member.agentKind ? { agentKind: n.member.agentKind } : {})} {...(n.member.avatarUrl ? { avatarUrl: n.member.avatarUrl } : {})} />
                    {busy && <span role="img" aria-label={busy === 'working' ? tr('team.workingNow') : tr('team.waitingOnSomeone')} className={cn('absolute -right-1 -top-1 size-2.5 rounded-full ring-2 ring-background', busy === 'working' ? 'bg-success' : 'bg-warning')} />}
                </span>
                <span className="space-graph-note mt-1 max-w-full truncate rounded-sm px-1 font-medium">{n.member.displayName}</span>
                {n.id === dri ? <Badge variant="info" size="sm">{tr('team.runsThisSpace')}</Badge> : n.kind === 'agent' && owner && <span className="space-graph-note max-w-full truncate rounded-sm px-1 text-xs text-muted-foreground">{owner}{n.member.personal ? tr('team.personalSuffix') : ''}</span>}
            </Pressable>
        })}
    </div>
}

// --- the card -------------------------------------------------------------------------

/** What picking a member opens: what they are doing now, who they get work from and who they give it to, each a way on. */
function MemberCard({ orgId, team, members, id, selfId, dri, names, running, onPick, onOpenThread }: {
    orgId: string
    team: spaces.SpaceTeam
    members: readonly spaces.Member[]
    id: string
    selfId: string
    dri: string | undefined
    names: ReadonlyMap<string, string>
    running: readonly spaces.Invocation[]
    onPick: (id: string | null) => void
    onOpenThread: (rootMessageId: string) => void
}) {
    const nav = useSpaceNav()
    const { t: tr } = useI18n()
    const member = members.find((m) => m.id === id)
    const ties = useMemo(() => tiesOf(team, members, id), [team, members, id])
    if (!member) return null
    const agent = member.kind === 'agent'
    // An agent's work is what it was asked; a person's is what they asked that is still going.
    const now = running.filter((i) => (agent ? i.agentId === id : i.trigger.authorId === id))
    const most = Math.max(1, ...ties.from.map((l) => l.count), ...ties.to.map((l) => l.count))
    const tie = (l: TeamLink, other: string) => {
        const them = members.find((m) => m.id === other)
        return <RowButton key={other} onClick={() => onPick(other)} className={cn(CARD_ROW, 'flex items-center gap-2')}>
            <MemberAvatar orgId={orgId} id={other} name={names.get(other) ?? tr('team.someone')} size="sm" agent={them?.kind === 'agent'} {...(them?.agentKind ? { agentKind: them.agentKind } : {})} {...(them?.avatarUrl ? { avatarUrl: them.avatarUrl } : {})} />
            <span className="min-w-0 flex-1 truncate">{names.get(other) ?? tr('team.someone')}</span>
            <span className="shrink-0 tabular-nums text-muted-foreground">{l.count.toLocaleString()}</span>
            <span aria-hidden="true" className="h-1 w-12 shrink-0 overflow-hidden rounded-full bg-muted"><span className="block h-full rounded-full bg-muted-foreground" style={{ width: `${Math.max(4, Math.round(l.count / most * 100))}%` }} /></span>
        </RowButton>
    }
    const owner = member.ownerId === selfId ? 'yours' : member.ownerId ? `${first(names.get(member.ownerId) ?? 'someone')}’s` : null
    return <Card variant="floating" size="md" aria-label={member.displayName} className="pointer-events-auto relative min-h-0 w-full overflow-y-auto">
        <IconButton label={tr('common.close')} size="sm" className="absolute right-2 top-2" onClick={() => onPick(null)}><X className="size-3.5" /></IconButton>
        <div className="flex items-center gap-2.5 pr-6">
            <MemberAvatar orgId={orgId} id={id} name={member.displayName} size="xl" agent={agent} {...(member.agentKind ? { agentKind: member.agentKind } : {})} {...(member.avatarUrl ? { avatarUrl: member.avatarUrl } : {})} />
            <div className="min-w-0">
                <SectionTitle className="truncate">{member.displayName}</SectionTitle>
                <p className="text-sm text-muted-foreground">{agent ? [agentLabel(member.agentKind, member.agentConnection), owner, id === dri ? tr('team.runsThisSpaceLower') : ''].filter(Boolean).join(' · ') : id === selfId ? tr('common.you') : tr('search.person')}</p>
            </div>
        </div>
        <CardRows title={tr('team.rightNow')} items={now} row={(i) => <RowButton key={i.id} onClick={() => onOpenThread(i.conversation.threadRootId)} title={tr('team.openTheThread')} className={cn(CARD_ROW, 'flex items-baseline gap-2')}>
            <span aria-hidden="true" className={cn('size-2 shrink-0 translate-y-px rounded-full', i.state === 'working' ? 'bg-success' : i.state === 'waiting' ? 'bg-warning' : 'bg-muted-foreground')} />
            <span className="min-w-0 flex-1">
                <span className="line-clamp-2 break-words">{spaces.resolveMentions(i.trigger.body, names).replace(/\s+/g, ' ').trim() || tr('team.aRequest')}</span>
                <span className="block truncate text-xs text-muted-foreground">{i.state === 'working' ? i.activity ?? 'Working' : i.state === 'waiting' ? i.activity ?? 'Waiting on someone' : 'Waiting to start'} · {agent ? `asked by ${first(names.get(i.trigger.authorId) ?? 'someone')}` : names.get(i.agentId) ?? 'an agent'}</span>
            </span>
        </RowButton>} />
        <CardRows title={tr('team.getsWorkFrom')} items={ties.from} row={(l) => tie(l, l.from)} />
        <CardRows title={agent ? tr('team.handsWorkTo') : tr('team.asks')} items={ties.to} row={(l) => tie(l, l.to)} />
        {now.length === 0 && ties.from.length === 0 && ties.to.length === 0 && <p className="mt-3 text-muted-foreground">{agent ? tr('team.noAgentActivity') : tr('team.noPersonActivity')}</p>}
        {id !== selfId && nav?.onOpenDirect && <Button variant="outline" size="sm" className="mt-4" onClick={() => nav.onOpenDirect?.(orgId, id)}>{tr('team.messageMember', { name: first(member.displayName) })}</Button>}
    </Card>
}
