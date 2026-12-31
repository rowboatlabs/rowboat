import { useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, Bot, ChevronDown, CircleCheck, Hash, Link as LinkIcon, MessageSquare, MessageSquareOff, MoreHorizontal, Pencil, Users } from 'lucide-react'
import type { spaces } from '@x/shared'
import { ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger } from '@/components/kit/context-menu'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/kit/dropdown-menu'
import { Button, IconButton } from '@/components/kit/button'
import { Input } from '@/components/kit/input'
import { List, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { MemberAvatar } from '@/components/spaces/atoms'
import { ThreadStatusDot } from '@/components/spaces/session-status'
import { isHuddleSession } from '@/lib/huddle-session'
import { THREAD_KIND_ICON } from '@/lib/spaces-thread-kind'
import { UnreadBadge } from '@/components/spaces/unread-badge'
import { sessionArchiveLabel } from '@/lib/spaces-conventions'
import { threadStatusLabel } from '@/lib/spaces-my-threads'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import type { SpaceBadge } from '@/lib/spaces-read-state'
import { cn } from '@/lib/utils'
import { useI18n } from '@/i18n'

// The thread list a space's Threads tab draws; the rail's page drew it too until its threads became Activity's rows (2026-12-18). (2026-11-06, "coding session:
// threads" in Main): a space's tab (everyone's threads there) and the rail's
// page (yours in every space) differ only in which threads they are given, so
// rows, menus and filters are one component and cannot drift apart.

/** One row: a thread, named, a session, or plain. */
export interface ThreadItem {
    spaceId: string
    rootMessageId: string
    root?: spaces.Message
    topic?: Pick<spaces.Topic, 'id' | 'title' | 'archived'>
    /** Mentions already resolved. */
    title: string
    activityAt: string
    /** The starter first, then repliers in first-reply order. */
    people: string[]
    badge: SpaceBadge
    direct?: boolean
    /** The space's name, on lists that span spaces. */
    spaceName?: string
    /** Where it stands for you (harbor myThreads), when known. */
    status?: spaces.ThreadStatus
    /** An agent is working in it right now (live presence), when no status is known. */
    working?: boolean
}

export interface ThreadActions {
    onOpen: (item: ThreadItem) => void
    onPrefetch?: (item: ThreadItem) => void
    onCopyLink: (item: ThreadItem) => void
    /** Archive or end (true), unarchive or reopen (false): on the topic for a discussion, else on the root. */
    onArchive: (item: ThreadItem, archive: boolean) => void
    /** A discussion's or a session's new title. */
    onRename: (item: ThreadItem, title: string) => Promise<void> | void
    /** "Convert back to thread": the topic goes, the conversation stays. */
    onRemoveTopic: (item: ThreadItem) => void
}

const keyOf = (item: ThreadItem) => `${item.spaceId}/${item.rootMessageId}`

export function ThreadList({ items, nameOf, actions, writable, pendingKey, selectedRootMessageId, inline = false }: {
    items: ThreadItem[]
    nameOf: (memberId: string) => string
    actions: ThreadActions
    writable: boolean
    /** A row whose action is in flight: its menu is disabled. */
    pendingKey?: string | null
    selectedRootMessageId?: string | null
    /** Inline spaces call the side pane a conversation. */
    inline?: boolean
}) {
    const { t } = useI18n()
    const [renaming, setRenaming] = useState<{ key: string; title: string } | null>(null)
    // The kit's plain list (2026-12-10, "pages look the same"): one hover and the
    // selected look, where the row drew its own wash under the button's.
    return <List variant="plain">
        {items.map((item) => {
            const { root, topic, title } = item
            const key = keyOf(item)
            const session = !topic && root?.session
            const archived = topic ? topic.archived : !!root?.archived
            const author = root ? nameOf(root.author.memberId) : null
            const replies = root?.replyCount ?? 0
            const Icon = THREAD_KIND_ICON[topic ? 'named' : session ? (isHuddleSession(session) ? 'huddle' : 'session') : 'thread']
            const selected = selectedRootMessageId === item.rootMessageId
            const editing = renaming?.key === key
            const commit = async () => {
                const next = renaming?.title.trim()
                if (!next) return
                await actions.onRename(item, next)
                setRenaming(null)
            }
            return <ContextMenu key={key}>
                <ContextMenuTrigger asChild>
                    <ListRow size="lg" selected={selected} className={cn(editing && 'py-2.5')}>
                        {editing ? <form className="flex min-w-0 flex-1 items-center gap-2" onSubmit={(event) => {
                            event.preventDefault()
                            void commit()
                        }}>
                            <Input size="lg" autoFocus aria-label={session ? t('activity.sessionTitle') : t('activity.discussionTitle')} className="min-w-0 flex-1"
                                value={renaming.title} onChange={(event) => setRenaming({ key, title: event.target.value })}
                                onKeyDown={(event) => { if (event.key === 'Escape') setRenaming(null) }} />
                            <Button type="submit" size="sm" disabled={pendingKey === key || !renaming.title.trim()}>{t('common.save')}</Button>
                            <Button type="button" size="sm" variant="outline" onClick={() => setRenaming(null)}>{t('common.cancel')}</Button>
                        </form> : <ListRowTarget className="flex min-w-0 flex-1 items-center gap-3"
                            aria-current={selected ? 'true' : undefined}
                            onMouseEnter={() => actions.onPrefetch?.(item)} onClick={() => actions.onOpen(item)}>
                            {/* Bare glyph, no tile (2026-12-10, Gagan in rowboat: the tile was noise), at the
                                design language's row icon (18px, ink-secondary); the slot keeps titles aligned. */}
                            <span className="flex size-9 shrink-0 items-center justify-center text-ink-secondary">
                                <Icon className="size-4.5" />
                            </span>
                            <span className="min-w-0 flex-1">
                                <span className={cn('block truncate text-base', item.badge.unread > 0 ? 'font-semibold text-foreground' : 'font-medium')}>{title}</span>{' '}
                                <span className="mt-0.5 flex items-center gap-1.5 text-sm text-muted-foreground">
                                    <span className="truncate">{item.spaceName ? `${item.spaceName} · ` : ''}{author ? `${author} · ` : ''}{replies === 1 ? t('search.replyOne', { count: replies }) : t('search.replies', { count: replies })}</span>
                                    {/* The space keeps the accessible name readable now that the time no longer sits between. */}
                                    {' '}{item.status && item.status !== 'idle' && !archived
                                        ? <span className="inline-flex shrink-0 items-center gap-1">· <ThreadStatusDot status={item.status} /> {threadStatusLabel(item.status)}</span>
                                        : item.working && <span className="inline-flex shrink-0 items-center gap-1 text-progress"><Bot className="size-3.5" aria-hidden /> {t('threads.rowboatWorking')}</span>}
                                </span>
                            </span>
                            {item.people.length > 0 && <ParticipantStack ids={item.people} nameOf={nameOf} />}
                            {/* The time on the right edge, as an inbox has it (2026-12-10): the column scans. */}
                            {' '}<time dateTime={item.activityAt} title={formatFullTimestamp(item.activityAt)} className="w-28 shrink-0 whitespace-nowrap text-right text-sm tabular-nums text-muted-foreground">{formatFeedTime(item.activityAt)}</time>
                            <UnreadBadge badge={item.badge} direct={item.direct} />
                        </ListRowTarget>}
                        {!editing && <ListRowActions reveal><ThreadRowMenu item={item} actions={actions} writable={writable} pending={pendingKey === key} onRename={() => setRenaming({ key, title })} /></ListRowActions>}
                    </ListRow>
                </ContextMenuTrigger>
                <ContextMenuContent>
                    <ContextMenuItem onSelect={() => actions.onOpen(item)}><Icon className="mr-2 size-3.5" />{inline ? t('threads.openConversation') : t('calendar.openThread')}</ContextMenuItem>
                    <ContextMenuItem onSelect={() => actions.onCopyLink(item)}><LinkIcon className="mr-2 size-3.5" />{t('common.copyLink')}</ContextMenuItem>
                </ContextMenuContent>
            </ContextMenu>
        })}
    </List>
}

/** A thread row's "…" menu: copy its link, rename, archive or end, convert back. The Activity page's rows carry it too (2026-12-18). */
export function ThreadRowMenu({ item, actions, writable, pending = false, onRename }: {
    item: ThreadItem
    actions: Pick<ThreadActions, 'onCopyLink' | 'onArchive' | 'onRemoveTopic'>
    writable: boolean
    pending?: boolean
    /** Start renaming: the row shows the field. */
    onRename: () => void
}) {
    const { t } = useI18n()
    const { root, topic, title } = item
    const session = !topic && root?.session
    const archived = topic ? topic.archived : !!root?.archived
    return <DropdownMenu>
        <DropdownMenuTrigger asChild><IconButton type="button" label={t('threads.optionsFor', { title })} size="lg" disabled={pending}><MoreHorizontal /></IconButton></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
            <DropdownMenuItem onSelect={() => actions.onCopyLink(item)}><LinkIcon className="mr-2 size-3.5" />{t('common.copyLink')}</DropdownMenuItem>
            {!topic && root && <>
                <DropdownMenuSeparator />
                {session && <DropdownMenuItem disabled={!writable} onSelect={onRename}><Pencil className="mr-2 size-3.5" />{t('common.rename')}</DropdownMenuItem>}
                <DropdownMenuItem disabled={!writable} onSelect={() => actions.onArchive(item, !archived)}>
                    {archived ? <ArchiveRestore className="mr-2 size-3.5" /> : session ? <CircleCheck className="mr-2 size-3.5" /> : <Archive className="mr-2 size-3.5" />}{sessionArchiveLabel(root)}
                </DropdownMenuItem>
            </>}
            {topic && <>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!writable} onSelect={onRename}><Pencil className="mr-2 size-3.5" />{t('common.rename')}</DropdownMenuItem>
                <DropdownMenuItem disabled={!writable} onSelect={() => actions.onArchive(item, !topic.archived)}>
                    {topic.archived ? <ArchiveRestore className="mr-2 size-3.5" /> : <Archive className="mr-2 size-3.5" />}{topic.archived ? t('spacesView.unarchive') : t('common.archive')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem disabled={!writable} onSelect={() => actions.onRemoveTopic(item)}><MessageSquareOff className="mr-2 size-3.5" />{t('threads.convertBackToThread')}</DropdownMenuItem>
            </>}
        </DropdownMenuContent>
    </DropdownMenu>
}

/**
 * A thread's participants as overlapping circles (2026-10-25, "managing
 * sessions" in Main: asked for circular, so people are round here too, unlike
 * the stream's square tiles). Names ride the title; the row's label stays the title.
 */
export function ParticipantStack({ ids, nameOf, max = 4 }: { ids: string[]; nameOf: (memberId: string) => string; max?: number }) {
    const shown = ids.slice(0, max)
    return <span aria-hidden title={ids.map(nameOf).join(', ')} className="flex shrink-0 items-center -space-x-1.5">
        {shown.map((id) => <MemberAvatar key={id} id={id} name={nameOf(id)} size="md" className="rounded-full ring-2 ring-background" />)}
        {/* Exception (kit/badge): a face pile's overflow, drawn as one of its avatars. */}
        {ids.length > max && <span className="inline-flex size-7 items-center justify-center rounded-full bg-muted text-2xs font-medium text-muted-foreground ring-2 ring-background">
            +{ids.length - max}
        </span>}
    </span>
}

/**
 * Narrow to threads any of the chosen people are in (2026-11-03: several can
 * be picked, and the menu stays open while picking).
 */
export function ParticipantFilter({ chosen, options, nameOf, onChange }: {
    chosen: string[]
    options: string[]
    nameOf: (memberId: string) => string
    onChange: (ids: string[]) => void
}) {
    const { t, intlLocale } = useI18n()
    const names = new Intl.ListFormat(intlLocale, { type: 'conjunction' }).format(chosen.map(nameOf))
    return <PickFilter chosen={chosen} options={options} onChange={onChange}
        label={chosen.length ? t('threads.participantsLabel', { names }) : t('threads.filterByParticipant')}
        summary={chosen.length === 0 ? t('server.inviteEveryone') : chosen.length === 1 ? nameOf(chosen[0]!) : t('activity.peopleCount', { count: chosen.length })}
        everyone={t('server.inviteEveryone')} everyoneIcon={<Users className="size-3.5" />}
        face={(id) => <MemberAvatar id={id} name={nameOf(id)} size="sm" className="rounded-full" />}
        chosenFaces={<span className="flex items-center -space-x-1">{chosen.slice(0, 3).map((id) => <MemberAvatar key={id} id={id} name={nameOf(id)} size="sm" className="rounded-full ring-2 ring-background" />)}</span>}
        nameOf={nameOf} />
}

/** Narrow to threads in any of the chosen spaces: the cross-space page's extra filter. */
export function SpaceFilter({ chosen, options, nameOf, isDirect = () => false, onChange }: {
    chosen: string[]
    options: string[]
    nameOf: (spaceId: string) => string
    /** A DM is offered as its person, so it wears the DM icon rather than a #. */
    isDirect?: (spaceId: string) => boolean
    onChange: (ids: string[]) => void
}) {
    const { t, intlLocale } = useI18n()
    const names = new Intl.ListFormat(intlLocale, { type: 'disjunction' }).format(chosen.map(nameOf))
    return <PickFilter chosen={chosen} options={options} onChange={onChange}
        label={chosen.length ? t('threads.spacesLabel', { names }) : t('threads.filterBySpace')}
        summary={chosen.length === 0 ? t('threads.allSpaces') : chosen.length === 1 ? nameOf(chosen[0]!) : t('activity.spacesCount', { count: chosen.length })}
        everyone={t('threads.allSpaces')} everyoneIcon={<Hash className="size-3.5" />}
        face={(id) => isDirect(id) ? <MessageSquare className="size-3.5 text-muted-foreground" /> : <Hash className="size-3.5 text-muted-foreground" />}
        chosenFaces={<Hash className="size-3.5" />}
        nameOf={nameOf} />
}

function PickFilter({ chosen, options, onChange, label, summary, everyone, everyoneIcon, face, chosenFaces, nameOf }: {
    chosen: string[]
    options: string[]
    onChange: (ids: string[]) => void
    label: string
    summary: string
    everyone: string
    everyoneIcon: ReactNode
    face: (id: string) => ReactNode
    chosenFaces: ReactNode
    nameOf: (id: string) => string
}) {
    // The menu offers what is on screen, plus a sticky choice the list no longer reaches, so it can be cleared.
    const all = [...new Set([...options, ...chosen])].sort((a, b) => nameOf(a).localeCompare(nameOf(b)))
    const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((c) => c !== id) : [...chosen, id])
    return <DropdownMenu>
        <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="ghost" aria-label={label}
                aria-pressed={chosen.length > 0}>
                {chosen.length ? chosenFaces : everyoneIcon}
                {summary}
                <ChevronDown className="size-3.5 opacity-60" />
            </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start" className="max-h-80 overflow-y-auto">
            <DropdownMenuCheckboxItem checked={chosen.length === 0} onCheckedChange={() => onChange([])}>
                {everyoneIcon}{everyone}
            </DropdownMenuCheckboxItem>
            {all.length > 0 && <DropdownMenuSeparator />}
            {/* The menu stays open so several can be picked in one go. */}
            {all.map((id) => <DropdownMenuCheckboxItem key={id} checked={chosen.includes(id)}
                onCheckedChange={() => toggle(id)} onSelect={(event) => event.preventDefault()}>
                {face(id)}{nameOf(id)}
            </DropdownMenuCheckboxItem>)}
        </DropdownMenuContent>
    </DropdownMenu>
}

/** A thread's participants: the root's author, then everyone who replied, in first-reply order. */
export function participantsOf(root: spaces.Message | undefined, replyAuthors: (root: spaces.Message) => readonly string[] = (r) => r.replyAuthors): string[] {
    if (!root) return []
    return [...new Set([root.author.memberId, ...replyAuthors(root)])]
}
