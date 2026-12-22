import { SecondaryRailToggle } from '@/components/secondary-rail-toggle'
import { AlarmClock, BellOff, BellRing, Crown, Inbox, Mail, PenLine, Send, Sparkles, Star, Tag } from 'lucide-react'
import type { InboxFilter } from '@/lib/email-views'
import { cn } from '@/lib/utils'
import { RowButton } from '@/components/kit/button'
import { SecondaryRail, type SecondaryRailContext } from '@/components/secondary-rail'
import { labelNameFor, orderedCategoryIds, type EmailLabelInfo } from '@/lib/email-labels'
import { PaneHeader } from '@/components/kit/page'

// The email section's rail: quick subsetting of the inbox, on the same
// SecondaryRail shell as the Spaces rail (docked + drag-resize, collapsed
// sliver, hover peek drawer). Fixed views on top (All mail / VIP / Important /
// Reply ready / Everything else / Drafts), then one row per category with
// mail in it; a category click narrows Everything else the same way the
// pills do (the two stay in sync — both read the same filter state).

export type EmailRailSelection =
    | { kind: 'all' }
    | { kind: 'vip' }
    | { kind: 'important' }
    | { kind: 'reply-ready' }
    | { kind: 'other'; category?: string | null }
    | { kind: 'snoozed' }
    | { kind: 'reminders' }
    | { kind: 'outbox' }
    | { kind: 'muted' }
    | { kind: 'drafts' }
    | { kind: 'split'; id: string }

export function EmailRail({
    view, inboxFilter, otherCategory, categoryCounts, labels, draftCount, replyReadyCount, vipUnreadCount = 0, snoozedCount = 0, reminderCount = 0, outboxCount = 0, mutedCount = 0, open, onTogglePin, onSelect,
}: {
    view: 'inbox' | 'drafts'
    inboxFilter: InboxFilter
    otherCategory: string | null
    /** Whole-'other'-section counts from the last backend response (pre-filter). */
    categoryCounts: Record<string, number>
    labels: EmailLabelInfo[]
    /** Drafts are fetched lazily — 0 until the Drafts view first loads. */
    draftCount: number
    /** Threads with a classifier-drafted reply, across the loaded sections. */
    replyReadyCount: number
    /** Unread threads from VIP senders (core email/vip.ts). */
    vipUnreadCount?: number
    /** Threads snoozed right now. */
    snoozedCount?: number
    /** Follow-up reminders still waiting (core email/reminders.ts). */
    reminderCount?: number
    /** Messages queued to send (core email/outbox.ts). The row shows only while there are some, or the view is open. */
    outboxCount?: number
    /** Muted threads (core email/mute.ts, 2026-12-20): the Muted view, `g m`. */
    mutedCount?: number
    open: boolean
    onTogglePin: () => void
    onSelect: (selection: EmailRailSelection) => void
}) {
    const categories = orderedCategoryIds(labels, categoryCounts)
    const otherTotal = Object.values(categoryCounts).reduce((sum, n) => sum + n, 0)
    const inInbox = view === 'inbox'

    const viewRow = (
        active: boolean,
        icon: React.ReactNode,
        label: string,
        count: number | null,
        select: () => void,
    ) => (
        <RowButton
            selected={active}
            onClick={select}
            className={cn('flex h-8 items-center gap-2 px-2 text-sm text-foreground', active && 'font-medium')}
        >
            {icon}
            <span className="flex-1 truncate">{label}</span>
            {count !== null && count > 0 && (
                <span className="text-xs tabular-nums text-muted-foreground">{count}</span>
            )}
        </RowButton>
    )

    const renderBody = ({ togglePin }: SecondaryRailContext) => (
        <div className="flex h-full min-h-0 flex-col">
            <PaneHeader className="gap-2 pl-3 pr-1.5">
                <span className="min-w-0 flex-1 truncate text-sm text-muted-foreground">Mail</span>
                <SecondaryRailToggle open={open} onToggle={togglePin} />
            </PaneHeader>

            <div className="flex min-h-0 flex-1 flex-col">
                <div className="flex flex-col gap-0.5 px-2 pt-2">
                    {viewRow(
                        inInbox && inboxFilter === 'all',
                        <Mail className="size-3.5 shrink-0 text-muted-foreground" />,
                        'All mail', null,
                        () => onSelect({ kind: 'all' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'vip',
                        <Crown className="size-3.5 shrink-0 text-muted-foreground" />,
                        'VIP', vipUnreadCount,
                        () => onSelect({ kind: 'vip' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'important',
                        <Star className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Important', null,
                        () => onSelect({ kind: 'important' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'reply-ready',
                        <Sparkles className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Reply ready', replyReadyCount,
                        () => onSelect({ kind: 'reply-ready' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'other' && !otherCategory,
                        <Inbox className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Everything else', otherTotal,
                        () => onSelect({ kind: 'other' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'snoozed',
                        <AlarmClock className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Snoozed', snoozedCount,
                        () => onSelect({ kind: 'snoozed' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'reminders',
                        <BellRing className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Reminders', reminderCount,
                        () => onSelect({ kind: 'reminders' }),
                    )}
                    {(outboxCount > 0 || (inInbox && inboxFilter === 'outbox')) && viewRow(
                        inInbox && inboxFilter === 'outbox',
                        <Send className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Outbox', outboxCount,
                        () => onSelect({ kind: 'outbox' }),
                    )}
                    {viewRow(
                        inInbox && inboxFilter === 'muted',
                        <BellOff className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Muted', mutedCount,
                        () => onSelect({ kind: 'muted' }),
                    )}
                    {viewRow(
                        view === 'drafts',
                        <PenLine className="size-3.5 shrink-0 text-muted-foreground" />,
                        'Drafts', draftCount,
                        () => onSelect({ kind: 'drafts' }),
                    )}
                </div>

                {categories.length > 0 && (
                    <>
                        <div className="mt-3 flex items-center gap-2 px-3 pr-2">
                            <span className="text-sm text-muted-foreground">Categories</span>
                            <span className="text-xs text-muted-foreground">{categories.length}</span>
                        </div>
                        <div className="mt-1 flex-1 min-h-0 overflow-y-auto px-2 pb-2">
                            <div className="flex flex-col gap-0.5">
                                {categories.map((cat) => {
                                    const active = inInbox && otherCategory === cat
                                    return (
                                        <RowButton
                                            key={cat}
                                            selected={active}
                                            // Clicking the active category clears it back to all of Everything else.
                                            onClick={() => onSelect({ kind: 'other', category: active ? null : cat })}
                                            className={cn('flex h-7 items-center gap-2 px-2 text-sm text-foreground', active && 'font-medium')}
                                        >
                                            <Tag className="size-3.5 shrink-0 text-muted-foreground" />
                                            <span className="flex-1 truncate">{labelNameFor(labels, cat)}</span>
                                            <span className="text-xs tabular-nums text-muted-foreground">{categoryCounts[cat]}</span>
                                        </RowButton>
                                    )
                                })}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </div>
    )

    return (
        <SecondaryRail open={open} onTogglePin={onTogglePin} widthStorageKey="email:railWidth">
            {renderBody}
        </SecondaryRail>
    )
}
