import { useState, type ReactNode } from 'react'
import { ArrowUpRight, ChevronDown, ChevronRight } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Badge } from '@/components/kit/badge'
import { Button, IconButton, TextButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { MemberAvatar } from '@/components/spaces/atoms'
import { ThreadStatusDot } from '@/components/spaces/session-status'
import { actorLabel, excerptOf } from '@/lib/spaces-activity'
import { conversationActors, conversationExcerpt, conversationHeading, conversationSummary, landingItem, peekLines, type Conversation } from '@/lib/spaces-activity-conversations'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

type Item = spaces.SpacesActivityItem
type Names = ReadonlyMap<string, string>

// One conversation on the Activity page (2026-12-17, Ramnique in rowboat,
// "activity view improvements"): what it is called and where, what it asks of
// you, how much is new and from whom, and the newest message. The row opens
// the conversation at the first thing you haven't read; the chevron opens the
// new messages in place, for reading without leaving the page.
//
// There is no reply box in the opened row. An agent in a space hears only a
// message that mentions it, and a plain text field cannot write a mention, so
// a quick "yes, merge it" typed here would reach no one. Replying is one
// click away in the thread, with the real composer.
export function ActivityConversationRow({ conversation: c, names, spaceNames, agents, unread, open, onToggle, onOpen, onMarkRead, menu, rename }: {
    conversation: Conversation
    names: Names
    spaceNames: Names
    /** The org's agents by member id: an agent is drawn round, with its kind in the corner. */
    agents: ReadonlyMap<string, spaces.Member>
    /** The page's answer, which may be ahead of the org's after "Mark read". */
    unread: boolean
    open: boolean
    onToggle: () => void
    /** With no item, a thread Activity holds nothing of: it opens at its root. */
    onOpen: (item?: Item) => void
    /** A thread's "…" menu (thread-list.tsx), on a thread of yours (2026-12-18: the Threads page's rows are these rows now). */
    menu?: ReactNode
    /** Set while the thread is being renamed from that menu: the title is a field. */
    rename?: { title: string; label: string; pending: boolean; onChange: (title: string) => void; onCommit: () => void; onCancel: () => void }
    /** Absent where one mark cannot say "this conversation": a lone message in a space's stream. */
    onMarkRead?: () => void
}) {
    const { t } = useI18n()
    const isAgent = (memberId: string) => agents.has(memberId)
    const heading = conversationHeading(c, names, spaceNames)
    const summary = conversationSummary(c, names)
    const excerpt = conversationExcerpt(c, names, spaceNames)
    const faces = conversationActors(c).slice(0, 2)
    const lines = open ? peekLines(c, isAgent) : []
    const target = landingItem(c)
    const peekable = c.messages.length > 1
    const openLabel = c.kind === 'thread' ? t('calendar.openThread') : c.kind === 'direct' ? t('threads.openConversation') : t('activity.openMessage')
    return (
        <ListRow size="lg" className="flex-wrap items-start gap-y-0" data-unread={unread || undefined} data-filing={c.filing}
            title={`${heading.title}\n${formatFullTimestamp(c.at)}`}>
            <span className="flex h-8 w-1.5 shrink-0 items-center justify-center">
                {unread && <span className="size-1.5 rounded-full bg-destructive" aria-label={t('search.unread')} />}
            </span>
            <span className="flex shrink-0 -space-x-1.5">
                {faces.map((actor) => {
                    const agent = agents.get(actor.memberId)
                    return <MemberAvatar key={actor.memberId} id={actor.memberId} name={names.get(actor.memberId) ?? actor.memberId} size="md"
                        agent={!!agent} agentKind={agent?.agentKind} className="size-8 shrink-0 text-xs" />
                })}
            </span>
            <div className="min-w-0 flex-1">
                {rename ? <form className="relative z-10 flex items-center gap-2" onSubmit={(event) => { event.preventDefault(); rename.onCommit() }}>
                    <Input autoFocus aria-label={rename.label} className="min-w-0 flex-1" value={rename.title}
                        onChange={(event) => rename.onChange(event.target.value)} onKeyDown={(event) => { if (event.key === 'Escape') rename.onCancel() }} />
                    <Button type="submit" size="sm" disabled={rename.pending || !rename.title.trim()}>{t('common.save')}</Button>
                    <Button type="button" size="sm" variant="outline" onClick={rename.onCancel}>{t('common.cancel')}</Button>
                </form> : <div className="flex items-baseline gap-2.5">
                    {/* The title is the row's button; its target covers the whole row, so a click anywhere opens it. */}
                    <ListRowTarget onClick={() => onOpen(target)} className={cn('truncate text-base text-foreground', unread ? 'font-semibold' : 'font-medium')}>{heading.title}</ListRowTarget>
                    {heading.kind && <Badge variant="outline" size="md" pill className="self-center">{heading.kind === 'Discussion' ? t('activityConv.kindDiscussion') : heading.kind === 'Session' ? t('activityConv.kindSession') : t('activityConv.kindHuddle')}</Badge>}
                    {heading.where && <span className="shrink-0 text-sm text-muted-foreground">{heading.where}</span>}
                    <span className="ml-auto shrink-0 text-sm tabular-nums text-muted-foreground">{formatFeedTime(c.at)}</span>
                </div>}
                <div className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
                    {c.filing === 'needs_you' && <Badge variant="warning" size="md" pill>{t('activity.tabNeedsYou')}</Badge>}
                    {c.working && <Badge variant="outline" size="md" pill><ThreadStatusDot status="working" className="size-1.5" />{t('activity.working')}</Badge>}
                    {c.replied && <Badge variant="outline" size="md" pill>{t('activity.youReplied')}</Badge>}
                    {c.pullRequest && (
                        <a href={c.pullRequest.url} target="_blank" rel="noreferrer" aria-label={t('activity.openPr', { number: c.pullRequest.number })}>
                            <Badge variant="info" size="md" pill>PR #{c.pullRequest.number}<ArrowUpRight aria-hidden /></Badge>
                        </a>
                    )}
                    {summary.map((part, i) => (
                        <span key={i} className="flex items-center gap-2">
                            {i > 0 && <span aria-hidden>·</span>}
                            <span>{part.strong && <span className="font-medium text-ink-secondary">{part.strong}</span>}{part.strong && part.text ? ' ' : ''}{part.text}</span>
                        </span>
                    ))}
                </div>
                {!open && excerpt && (
                    <p className={cn('mt-1 line-clamp-2 text-base leading-relaxed', unread ? 'text-foreground' : 'text-muted-foreground')}>
                        {excerpt.who && <span className="text-muted-foreground">{excerpt.who}: </span>}
                        {excerpt.text || <span className="italic text-muted-foreground">{t('activity.noText')}</span>}
                    </p>
                )}
            </div>
            <ListRowActions className="self-start">
                {menu}
                {peekable
                    ? <IconButton variant="ghost" size="sm" aria-expanded={open} onClick={onToggle}
                        label={open ? t('activity.hideMessages') : t('activity.showMessagesHere')} tooltip={open ? t('activity.hide') : t('activity.readHere')}>
                        <ChevronDown className={cn('transition-transform', open && 'rotate-180')} />
                    </IconButton>
                    // The same width with nothing to open, so every row's time lines up.
                    : <span aria-hidden className="size-6" />}
            </ListRowActions>
            {open && (
                <div data-slot="activity-peek" className="relative z-10 mb-1 ml-[3.75rem] mt-2 flex basis-full flex-col gap-2.5 border-l-2 border-border pl-3.5">
                    {lines.map((line) => line.kind === 'fold'
                        ? <FoldedUpdates key={line.key} items={line.items} names={names} spaceNames={spaceNames} agents={agents} />
                        : <PeekMessage key={line.item.id} item={line.item} names={names} spaceNames={spaceNames} agents={agents} />)}
                    <div className="flex items-center gap-2 pt-0.5">
                        <Button variant="outline" size="sm" onClick={() => onOpen(target)}>{openLabel}</Button>
                        {onMarkRead && unread && <Button variant="ghost" size="sm" onClick={onMarkRead}>{t('activity.markRead')}</Button>}
                    </div>
                </div>
            )}
        </ListRow>
    )
}

function PeekMessage({ item, names, spaceNames, agents }: { item: Item; names: Names; spaceNames: Names; agents: ReadonlyMap<string, spaces.Member> }) {
    const { t } = useI18n()
    const author = item.message.author.memberId
    const agent = agents.get(author)
    const text = excerptOf(item.message.summary ?? item.message.body, names, spaceNames, 600)
    return (
        <div className="flex items-start gap-2.5">
            <MemberAvatar id={author} name={names.get(author) ?? author} size="sm" agent={!!agent} agentKind={agent?.agentKind} className="mt-0.5 shrink-0" />
            <div className="min-w-0 flex-1">
                <div className="flex items-baseline gap-2">
                    <span className="text-sm font-semibold text-foreground">{actorLabel(item.actors, names)}</span>
                    <span className="text-xs tabular-nums text-muted-foreground" title={formatFullTimestamp(item.at)}>{formatFeedTime(item.at)}</span>
                </div>
                <p className="line-clamp-4 text-base leading-relaxed text-foreground">{text || <span className="italic text-muted-foreground">{t('activity.noText')}</span>}</p>
            </div>
        </div>
    )
}

/** An agent's earlier messages in a run, behind its last: "2 earlier updates from Claude Code". */
function FoldedUpdates({ items, names, spaceNames, agents }: { items: Item[]; names: Names; spaceNames: Names; agents: ReadonlyMap<string, spaces.Member> }) {
    const { t } = useI18n()
    const [shown, setShown] = useState(false)
    if (shown) return <>{items.map((item) => <PeekMessage key={item.id} item={item} names={names} spaceNames={spaceNames} agents={agents} />)}</>
    return (
        <TextButton variant="muted" onClick={() => setShown(true)} className="flex items-center gap-1.5 ml-[1.875rem] self-start text-sm">
            <ChevronRight aria-hidden className="size-3.5" />
            {items.length === 1 ? t('activity.earlierUpdateOne', { count: items.length, actor: actorLabel(items[0]!.actors, names) }) : t('activity.earlierUpdates', { count: items.length, actor: actorLabel(items[0]!.actors, names) })}
        </TextButton>
    )
}
