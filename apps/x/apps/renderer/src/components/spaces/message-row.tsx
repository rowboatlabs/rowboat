import { SlackReactions } from './slack-reactions'
import { SlackMessageBody } from './slack-message-body'
import { useSlackSender } from '@/hooks/use-slack-sender'
import { SlackProfile } from './slack-profile'
import { SlackSourceMark } from './slack-source-mark'
import { SlackIcon } from '@/components/onboarding/provider-icons'
import { openSlackPage, slackMessageLink } from '@/lib/spaces-slack'
import { useSpaceAccess } from '@/lib/spaces-access'
import { SessionPill } from '@/components/spaces/session-status'
import { useReactionReadMark } from '@/hooks/use-reaction-read-mark'
import { MESSAGE_PROSE } from '@/components/spaces/message-prose'
import { HuddleMessageCard } from '@/components/spaces/huddle-message'
import { isHuddleQuiet } from '@/lib/huddle-message'
import { useHuddleCard } from '@/hooks/use-huddle-card'
import { memo, useEffect, useState, type ReactNode, type RefObject } from 'react'
import { Bot, MessageSquareText, Square, X } from 'lucide-react'
import { ArrowBendUpRight, BookmarkSimple, BookmarkSimpleFill, CaretRight, ChatCircleText, Copy, DotsThreeVertical, LinkSimple, PencilSimple, PushPin, PushPinSlash, Quotes, Robot, Smiley, Trash } from '@/lib/phosphor'
import type { spaces } from '@x/shared'
import { cn } from '@/lib/utils'
import { Card } from '@/components/kit/card'
import { Button, IconButton, Pressable, RowButton, TextButton } from '@/components/kit/button'
import {
    ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuSeparator, ContextMenuSub,
    ContextMenuSubContent, ContextMenuSubTrigger, ContextMenuTrigger,
} from '@/components/kit/context-menu'
import {
    DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger,
} from '@/components/kit/dropdown-menu'
import { HoverCard, HoverCardContent, HoverCardTrigger } from '@/components/kit/hover-card'
import { AgentMark, MemberAvatar, MemberProfilePopover } from '@/components/spaces/atoms'
import { OrbFace } from '@/components/spaces/huddle-orb'
import { useSpaceProfiles } from '@/components/spaces/member-text'
import { AgentStatus, CancelRequestItems, InvocationLines } from '@/components/spaces/invocation-lines'
import { useThreadAtWork } from '@/hooks/use-message-invocations'
import { MessageEditBox } from '@/components/spaces/edit-box'
import { EmojiPickerPopover } from '@/components/spaces/emoji-picker'
import { MessageLinkPreview } from '@/components/spaces/link-preview-card'
import { MessageLinkCards } from '@/components/spaces/message-link'
import { ApprovalCard } from '@/components/spaces/approval-card'
import { CalendarCard } from '@/components/spaces/calendar-card'
import { TaskCard } from '@/components/spaces/task-card'
import { ChartProposalCard } from '@/components/spaces/chart-proposal-card'
import { BrowserLoginCard } from '@/components/spaces/browser-login-card'
import { PollCard } from '@/components/spaces/poll-card'
import { MessageSecretsCard } from '@/components/spaces/message-secrets'
import { SpaceMarkdown, useSpaceRefs } from '@/components/spaces/space-markdown'
import { isLongBody } from '@/lib/spaces-conventions'
import { frequentEmoji, noteEmojiUsed } from '@/lib/emoji-data'
import { PIN_EMOJI } from '@/lib/spaces-corpus'
import {
    blobAppUrl, formatClock, formatFeedTime, formatFullTimestamp, joinImageEmbeds,
    parseBlobAppUrl, resolveMentions, rewriteBlobLinks, splitImageEmbeds, type ImageEmbed,
} from '@/lib/spaces-presentation'
import { toast } from '@/components/kit/toast'
import { Spinner } from '@/components/kit/page'
import { Reveal } from '@/components/kit/reveal'
import { getIntlLocale, useI18n } from '@/i18n'

// One message in a stream (general or a thread). Consecutive messages by the
// same author compact to a time gutter; hover reveals the action bar.

/** The full searchable picker; kept under the old name for the two call sites here. */
const ReactionPicker = EmojiPickerPopover

// Main's --accent is a 5–6% wash — as a menu highlight it barely reads on the
// new dark ground. Spaces menus use the stronger wash and tint the label +
// glyph, so the pointer's target is never in doubt.
const MENU_HIGHLIGHT =
    '[&_[role^=menuitem]:focus]:bg-muted [&_[role^=menuitem]:focus]:text-[var(--stream-link)] [&_[role^=menuitem]:focus_svg]:text-[var(--stream-link)]!'

function joinNames(names: string[]): string {
    if (names.length <= 1) return names[0] ?? ''
    return new Intl.ListFormat(getIntlLocale(), { type: 'conjunction' }).format(names)
}

/** How many reactor avatars the hover card shows before collapsing to +N. */
const REACTOR_AVATAR_CAP = 8

function ReactionChips({ message, memberNames, selfMemberId, onReact, onPickerOpenChange, orgId, visible }: {
    message: spaces.Message
    memberNames: Map<string, string>
    selfMemberId?: string
    onReact?: (message: spaces.Message, emoji: string) => void
    onPickerOpenChange: (open: boolean) => void
    orgId?: string
    visible?: boolean
}) {
    // The 📌 group is the pin's storage, not a reaction to show: the Bookmarks
    // panel's Pinned section is its only surface.
    const { t } = useI18n()
    const groups = (message.reactions ?? []).filter((g) => g.emoji !== PIN_EMOJI)
    const readRef = useReactionReadMark({ orgId, spaceId: message.spaceId, threadRootId: message.threadRoot,
        offset: Math.max(0, ...groups.map((g) => g.lastOffset ?? 0)),
        active: visible !== false && message.author.memberId === selfMemberId })
    if (groups.length === 0) return null
    return (
        <div ref={readRef} className="mt-1 flex flex-wrap items-center gap-1">
            {groups.map((group) => {
                const mine = !!selfMemberId && group.memberIds.includes(selfMemberId)
                const nameOf = (id: string) => (id === selfMemberId ? t('common.you') : memberNames.get(id) ?? id)
                return (
                    <HoverCard key={group.emoji} openDelay={250} closeDelay={100}>
                        <HoverCardTrigger asChild>
                            {/* Keep the toggle state available to assistive technology. */}
                            {/* Exception (kit/button): a reaction, its emoji and count the content; disabled, it still opens who reacted on hover. */}
                            <Pressable
                                disabled={!onReact} onClick={() => onReact?.(message, group.emoji)}
                                aria-pressed={mine}
                                aria-label={mine ? t('message.reactionAriaMine', { emoji: group.emoji, count: group.memberIds.length, names: joinNames(group.memberIds.map(nameOf)) }) : t('message.reactionAria', { emoji: group.emoji, count: group.memberIds.length, names: joinNames(group.memberIds.map(nameOf)) })}
                                className={cn(
                                    'spaces-reaction inline-flex items-center gap-1 rounded-full border',
                                    mine ? 'border-[var(--stream-link)] bg-[var(--stream-mention-wash)]' : 'border-border bg-background hover:border-foreground/30 hover:bg-accent',
                                )}
                            >
                                <span key={group.memberIds.length} className="text-lg leading-none">{group.emoji}</span>
                                <span className={cn('text-sm font-medium leading-none tabular-nums', mine ? 'text-[var(--stream-link)]' : 'text-muted-foreground')}>{group.memberIds.length}</span>
                            </Pressable>
                        </HoverCardTrigger>
                        <HoverCardContent side="top" className="w-auto max-w-60 p-3">
                            <div className="flex flex-col items-center gap-1.5 text-center">
                                <span className="text-3xl leading-none">{group.emoji}</span>
                                <div className="flex flex-wrap items-center justify-center -space-x-1">
                                    {group.memberIds.slice(0, REACTOR_AVATAR_CAP).map((id) => (
                                        <MemberAvatar key={id} id={id} name={nameOf(id)} size="sm" className="ring-2 ring-popover" />
                                    ))}
                                    {group.memberIds.length > REACTOR_AVATAR_CAP && (
                                        /* Exception (kit/badge): a face pile's overflow, drawn as one of its avatars. */
                                        <span className="inline-flex size-5 items-center justify-center rounded-full bg-muted text-2xs font-semibold text-muted-foreground ring-2 ring-popover">
                                            +{group.memberIds.length - REACTOR_AVATAR_CAP}
                                        </span>
                                    )}
                                </div>
                                <p className="text-sm leading-snug text-muted-foreground">
                                    <span className="font-medium text-foreground">{joinNames(group.memberIds.map(nameOf))}</span>{t('message.reactedWith', { emoji: group.emoji })}
                                </p>
                            </div>
                        </HoverCardContent>
                    </HoverCard>
                )
            })}
            {onReact && <ReactionPicker onPick={(emoji) => onReact?.(message, emoji)} onOpenChange={onPickerOpenChange}>
                <IconButton
                    label={t('message.addReaction')}
                    tooltip={t('message.addReaction')}
                    variant="outline"
                    round
                    className="spaces-reaction spaces-reaction-add"
                >
                    <Smiley className="size-4" />
                </IconButton>
            </ReactionPicker>}
        </div>
    )
}



export interface ThreadRowData {
    /** The thread's identity: its root message id (the row's own message). */
    rootMessageId: string
    /** The topic annotation's archived flag (false when the thread is plain). */
    archived: boolean
    replyCount: number
    lastActivityAt: string
    unreadCount: number
    workingAgents: string[]
    /** The topic annotation's stated goal, mentions already resolved; null = a plain thread. */
    title?: string | null
}

function MessageRowImpl({
    message, memberNames, spaceNames, continuation: groupedWithPrevious, thread, inline, threadOpen, arriving, onOpenThread, onPrefetchThread, onOpenAgentChat, onOpenResponseChat, onStopAgent, onReplyInThread, onAskRowboat, onCopyLink, onReact, onDelete, onEdit, onQuoteReply, onForward, onToggleSave, saved, onRetryFailed, onDiscardFailed, onVotePoll, onRemovePollVote, onEndPoll, dense, card, timeAside, selfMemberId, orgId, visible, expandLong,
}: {
    message: spaces.Message & { pending?: boolean; failed?: boolean }
    orgId?: string
    visible?: boolean
    memberNames: Map<string, string>
    /** Space id → current name (useSpaceNames) — the `#Name` face of a space token in copied text. */
    spaceNames?: ReadonlyMap<string, string>
    /** Names the viewer's own agent "Your Rowboat" on thread rows. */
    selfMemberId?: string
    continuation: boolean
    /** Present when a thread hangs under this message (stream only). */
    thread?: ThreadRowData | null
    /**
     * The space shows replies inline (2026-10-25): there are no threads here,
     * so Reply is plain Reply and nothing opens a pane.
     */
    inline?: boolean
    // Spaces redesign (2026-10-21): the reply line stays tinted while its
    // thread is the one open beside the stream, so the reader sees which
    // root the pane belongs to.
    /** This row's thread is the one open in the thread pane. */
    threadOpen?: boolean
    // Spaces redesign (2026-10-21): rows that land live at the tail rise in;
    // the stream decides which (never the first paint or an older page).
    /** The row arrived live — play the entrance once. */
    arriving?: boolean
    onOpenThread?: (rootMessageId: string) => void
    /** Hover = intent: warm the thread's replies so the click paints instantly. */
    onPrefetchThread?: (rootMessageId: string) => void
    /** Opens the thread's agent session in the chat view (working strip's "Open chat"). */
    onOpenAgentChat?: (rootMessageId: string) => void
    /**
     * Opens the run that posted THIS message (the viewer's own Rowboat's
     * reply), landing on its turn — the "via Rowboat" label and the menu's
     * "Open agent chat". Offered only on the viewer's own agent posts: the
     * session lives on this machine, nobody else's.
     */
    onOpenResponseChat?: (message: spaces.Message) => void
    /** Stops the viewer's own Rowboat working this thread (working strip's stop square). */
    onStopAgent?: (rootMessageId: string) => void
    onReplyInThread?: (message: spaces.Message) => void
    onAskRowboat?: (message: spaces.Message) => void
    onCopyLink?: (message: spaces.Message) => void
    /** Toggles the caller's reaction (add when absent, remove when present). */
    onReact?: (message: spaces.Message, emoji: string) => void
    /** Deletes the message — only offered on the viewer's own (the org enforces it too). */
    onDelete?: (message: spaces.Message) => void
    /** Rewrites the body — only offered on the viewer's own text messages. */
    onEdit?: (message: spaces.Message, body: string) => void
    /** Seeds the composer with a quoted copy of this message. */
    onQuoteReply?: (message: spaces.Message) => void
    /** Opens the forward-to-destination dialog. */
    onForward?: (message: spaces.Message) => void
    /** Toggles the personal saved-for-later bookmark. */
    onToggleSave?: (message: spaces.Message) => void
    /** Whether this message sits in the viewer's saved list. */
    saved?: boolean
    /** A failed optimistic send: try it again / drop the row. */
    onRetryFailed?: (message: spaces.Message) => void
    onDiscardFailed?: (message: spaces.Message) => void
    /** Submits the poll selection (one answer, or several on multiselect). */
    onVotePoll?: (message: spaces.Message, answerIds: number[]) => void
    /** Withdraws all of the viewer's poll votes. */
    onRemovePollVote?: (message: spaces.Message) => void
    /** Ends the poll early — only offered on the author's own, open polls. */
    onEndPoll?: (message: spaces.Message) => void
    /** Marks thread rows; message geometry stays consistent across both panes. */
    dense?: boolean
    /**
     * Inline cards (2026-12-05, Zulip-style): every row's time sits at its
     * right edge, always shown, instead of beside the name or on hover.
     */
    timeAside?: boolean
    /**
     * The thread's "Expand all" (2026-12-14, Arjun in rowboat): long bodies open
     * fully instead of behind "Show more". Each row still toggles on its own;
     * flipping this resets every row to it.
     */
    expandLong?: boolean
    /** Shown instead of the body and the agent's line under it (a huddle's tasks, 2026-12-01); the body is what agents and other clients read. */
    card?: ReactNode
}) {
    const { writable } = useSpaceAccess()
    if (!writable) {
        onAskRowboat = undefined
        onStopAgent = undefined
        onReplyInThread = undefined
        onReact = undefined
        onDelete = undefined
        onEdit = undefined
        onQuoteReply = undefined
        onForward = undefined
        onToggleSave = undefined
        onRetryFailed = undefined
        onDiscardFailed = undefined
        onVotePoll = undefined
        onRemovePollVote = undefined
        onEndPoll = undefined
    }
    const mappedSender = useSlackSender(orgId, message)
    const displayMemberId = mappedSender ?? message.author.memberId
    const name = message.author.slack
        ? (mappedSender ? memberNames.get(mappedSender) ?? 'Rowboat member' : message.author.slack.name)
        : memberNames.get(displayMemberId) ?? displayMemberId
    const viaAgent = message.author.actingMode !== 'direct'
    const avatarSize = 'xl'
    const gutter = 'w-9'
    // A tombstone renders only its note (and any thread row under it) — no
    // reactions, no hover actions; the deed is done.
    const deleted = !!message.deletedAt
    // A session's first message always shows its name line, where its pill sits (2026-11-06).
    const startsSession = !!message.session && message.threadRoot === undefined && !deleted
    const continuation = groupedWithPrevious && !startsSession && !message.author.slack
    // Unconfirmed sends (pending or failed) have no server id yet — nothing
    // can act on them either.
    const unconfirmed = !!message.pending || !!message.failed
    const canDelete = !!onDelete && !deleted && !unconfirmed && selfMemberId === message.author.memberId
    // Poll messages are immutable once posted (the org refuses too).
    const atWork = useThreadAtWork(thread?.rootMessageId ?? message.id)
    const canEdit = !message.author.slack && !!onEdit && !deleted && !unconfirmed && !message.poll && selfMemberId === message.author.memberId
    // The inline editor: null = not editing. Images live beside the text, not
    // in it — the box edits prose while the embeds show as removable
    // thumbnails (the Slack model); split/joinImageEmbeds carry the round trip.
    // `initial` seeds the editor once; `text` is its live markdown; `baseline`
    // is what an untouched draft serializes to (see MessageEditBox.onChange).
    const [edit, setEdit] = useState<{ initial: string; text: string; images: ImageEmbed[]; baseline: string | null } | null>(null)
    // A long body shows collapsed until the reader asks (2026-10-25): its
    // summary when the author wrote one, else its first lines.
    const [expanded, setExpanded] = useState(!!expandLong)
    useEffect(() => { setExpanded(!!expandLong) }, [expandLong])
    const long = isLongBody(message.body)
    const huddleCard = useHuddleCard(message)
    const collapsed = long && !expanded
    const refs = useSpaceRefs()
    // A thumbnail address for an extracted embed: the org's blob links render
    // through the app:// cache (their https wire form doesn't), anything
    // external is its own src.
    const editThumbSrc = (url: string): string => {
        if (!refs) return url
        const parsed = parseBlobAppUrl(rewriteBlobLinks(url, refs))
        return parsed ? blobAppUrl(parsed, parsed.hash, { thumb: 128 }) : url
    }
    // The edit box parses the stored markdown itself: mention tokens become
    // pills and serialize back to tokens, so nothing is rewritten on the way
    // in or out.
    const beginEdit = () => {
        const { text, images } = splitImageEmbeds(message.body)
        setEdit({ initial: text, text, images, baseline: null })
    }
    const commitEdit = () => {
        if (!edit) return
        const body = joinImageEmbeds(edit.text, edit.images)
        setEdit(null)
        if (!body || body === message.body) return
        // A no-change save must never rewrite the message, and the assembled
        // body alone can't tell: the editor normalizes markdown, legacy inline
        // images move to the tile row, mentions re-encode. Compare the parts
        // instead — text against the editor's own baseline, images by url.
        const orig = splitImageEmbeds(message.body)
        const untouched = edit.baseline !== null
            && edit.text === edit.baseline
            && edit.images.length === orig.images.length
            && edit.images.every((img, i) => img.url === orig.images[i]?.url)
        if (!untouched) onEdit!(message, body)
    }
    const showActions = !deleted && !unconfirmed && !!(onReplyInThread || onAskRowboat || onCopyLink || onReact || canDelete)
    // While the emoji picker or the ⋯ menu is open the hover-revealed chrome
    // must stay put — unmounting it collapses the popper anchor and the menu
    // would jump to the viewport edge.
    const { t } = useI18n()
    const [pickerOpen, setPickerOpen] = useState(false)
    const [menuOpen, setMenuOpen] = useState(false)
    // The entrance class comes off once it has played: a row hidden and shown
    // again (the kept-alive stream) must not rise a second time.
    const [entered, setEntered] = useState(false)

    // What "Copy message" copies: mentions resolved to names, image embeds
    // dropped — their app:// addresses mean nothing outside the app. Empty
    // (image-only message, tombstone) hides the item.
    const messageText = deleted || unconfirmed ? '' : resolveMentions(message.body, memberNames, spaceNames).replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim()
    // The selection as it stood when the context menu opened (opening keeps it).
    const [selectionText, setSelectionText] = useState('')
    const copyToClipboard = (text: string) => {
        void navigator.clipboard.writeText(text).then(
            () => toast.success(t('common.copied')),
            () => toast.error(t('message.couldNotCopy')),
        )
    }

    // Pin state rides the reactions (the 📌 group): pinned = anyone's 📌,
    // "Unpin" removes the viewer's own. Shared with zero wire change.
    const pinnedByMe = !!selfMemberId && !!(message.reactions ?? []).find((g) => g.emoji === PIN_EMOJI)?.memberIds.includes(selfMemberId)
    const canPin = !!onReact && !deleted && !unconfirmed
    const canSave = !!onToggleSave && !deleted && !unconfirmed
    const canQuote = !!onQuoteReply && !deleted && !unconfirmed && !!messageText
    const canForward = !!onForward && !deleted && !unconfirmed
    // Its counterpart in a mirrored Slack channel (harbor spec §8 Slack channels, 2026-12-10): where "Open in Slack" goes.
    const slackLink = deleted || unconfirmed ? undefined : slackMessageLink(message.slackSource)
    // A Slack author's name already carries Slack's mark, so the time does not repeat it.
    const slackMark = message.slackSource && !deleted && !message.author.slack ? <SlackSourceMark source={message.slackSource} link={slackLink} /> : null
    const canOpenResponseChat = !!onOpenResponseChat && viaAgent && !deleted && !unconfirmed && selfMemberId === message.author.memberId

    const row = (
        <div
            data-mid={message.id}
            tabIndex={showActions ? 0 : undefined}
            data-continuation={continuation || undefined}
            data-dense={dense || undefined}
            className={cn(
                'spaces-message group/msg relative flex items-start',
                continuation ? 'spaces-message--continuation' : 'spaces-message--start',
                arriving && !entered && 'spaces-message--arriving',
            )}
            onAnimationEnd={arriving && !entered ? (e) => { if (e.target === e.currentTarget) setEntered(true) } : undefined}
        >
            {continuation ? (
                <span title={formatFullTimestamp(message.postedAt)} className={cn('shrink-0 pt-1 text-right text-xs leading-[22px] tabular-nums text-transparent group-hover/msg:text-muted-foreground', gutter)}>
                    {!timeAside && formatFeedTime(message.postedAt).replace(/^Yesterday /, '')}
                </span>
            ) : message.author.slack && !mappedSender ? <span className="mt-0.5 flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm" title={message.slackSource ? t('message.slackProfile') : t('message.importedSlackProfile')}>{name.slice(0, 1)}</span> : (
                <MemberProfilePopover id={displayMemberId}>
                    {/* Exception (kit/button): the author's avatar, the picture is the button. */}
                    <Pressable aria-label={t('message.memberProfileAria', { name })} className="mt-0.5 shrink-0 cursor-pointer rounded-full">
                        <MemberAvatar id={displayMemberId} name={name} size={avatarSize} orgId={orgId} />
                    </Pressable>
                </MemberProfilePopover>
            )}
            <div className="min-w-0 flex-1">
                {!continuation && (
                    <div className="flex flex-wrap items-baseline gap-x-2 text-sm">
                        {message.author.slack ? <SlackProfile message={message} orgId={orgId} selfMemberId={selfMemberId} mappedMemberId={mappedSender} mappedName={name} /> : <MemberProfilePopover id={message.author.memberId}>
                            <TextButton variant="inherit" className="cursor-pointer text-base font-bold leading-[22px]">{name}</TextButton>
                        </MemberProfilePopover>}
                        {!message.author.slack && <AgentMark id={message.author.memberId} />}
                        {viaAgent && (
                            canOpenResponseChat ? (
                                // Your own Rowboat's post: the label is the subtle way in
                                // to the run that wrote it (the ⋯ menu has it too).
                                <TextButton
                                    variant="muted"
                                    onClick={() => onOpenResponseChat!(message)}
                                    tooltip={t('message.openAgentChatWrote')}
                                    className="cursor-pointer"
                                >
                                    via {message.author.agentName ?? 'agent'}{message.author.actingMode === 'scheduled' ? ', scheduled' : ''}
                                </TextButton>
                            ) : (
                                <span className="text-muted-foreground">
                                    via {message.author.agentName ?? 'agent'}{message.author.actingMode === 'scheduled' ? ', scheduled' : ''}
                                </span>
                            )
                        )}
                        {!timeAside && <span title={formatFullTimestamp(message.postedAt)} className="text-muted-foreground">{formatFeedTime(message.postedAt)}</span>}
                        {!timeAside && slackMark}
                        {startsSession && <SessionPill orgId={orgId} message={message} />}
                    </div>
                )}
                {writable && edit !== null ? (
                    <div className="mt-1">
                        <MessageEditBox
                            initial={edit.initial}
                            onChange={(text) => setEdit((e) => (e ? { ...e, text, baseline: e.baseline ?? text } : e))}
                            onSave={commitEdit}
                            onCancel={() => setEdit(null)}
                        >
                            {edit.images.length > 0 && (
                                <div className="flex flex-wrap items-center gap-1.5 px-2.5 pb-1 pt-1">
                                    {edit.images.map((img, i) => (
                                        <span data-reveal-host="" key={`${img.url}-${i}`} className="relative">
                                            <img src={editThumbSrc(img.url)} alt={img.alt} title={img.alt} className="size-16 rounded-lg border border-border object-cover" />
                                            <Reveal asChild>
                                                <IconButton
                                                    label={t('picker.removeItem', { title: img.alt || t('message.imageFallback') })}
                                                    variant="overlay"
                                                    size="xs"
                                                    round
                                                    onClick={() => setEdit({ ...edit, images: edit.images.filter((_, j) => j !== i) })}
                                                    className="absolute -right-1.5 -top-1.5"
                                                >
                                                    <X />
                                                </IconButton>
                                            </Reveal>
                                        </span>
                                    ))}
                                </div>
                            )}
                            <div className="flex items-center gap-2 px-2 pb-2 pt-1 text-sm">
                                <span className="text-muted-foreground">{t('message.editShortcutHint')}</span>
                                <Button variant="outline" size="sm" className="ml-auto" onClick={() => setEdit(null)}>{t('common.cancel')}</Button>
                                <Button size="sm" disabled={!edit.text.trim() && edit.images.length === 0} onClick={commitEdit}>{t('common.save')}</Button>
                            </div>
                        </MessageEditBox>
                    </div>
                ) : deleted ? (
                    <div className="text-base italic leading-relaxed text-muted-foreground">{t('message.deleted')}</div>
                ) : message.approval ? (
                    // An agent's approval card (spec §8 part 4) replaces the body,
                    // which is its text rendering for card-blind clients.
                    <ApprovalCard approval={message.approval} orgId={orgId} selfMemberId={selfMemberId} memberNames={memberNames} />
                ) : message.calendarEntry ? (
                    // A calendar event's card (2026-11-28) replaces the body, which is
                    // Harbor's text for it, read by agents and older clients.
                    <CalendarCard entry={message.calendarEntry} />
                ) : message.task ? (
                    // A task's card (2026-12-01, "pods, org charts and tasks") replaces the
                    // body, which is Harbor's text for it, read by agents and older clients.
                    <TaskCard task={message.task} />
                ) : message.chartProposal ? (
                    // A chart proposal's card (2026-12-01, "pods, org charts and tasks") replaces the
                    // body, which is Harbor's text for it, read by agents and older clients.
                    <ChartProposalCard proposal={message.chartProposal} />
                ) : message.browserLogin ? (
                    // The space's browser asking someone to sign in (2026-12-07); the body is its text for older clients.
                    <BrowserLoginCard card={message.browserLogin} message={message} orgId={orgId} memberNames={memberNames} />
                ) : message.poll ? (
                    // The card replaces the body — the body is the poll's
                    // markdown fallback for poll-blind clients, not content.
                    <PollCard
                        message={message}
                        poll={message.poll}
                        selfMemberId={selfMemberId}
                        memberNames={memberNames}
                        onVote={onVotePoll}
                        onRemoveVote={onRemovePollVote}
                        onEndPoll={onEndPoll}
                    />
                ) : card ? (
                    card
                ) : huddleCard ? (
                    <HuddleMessageCard card={huddleCard} memberNames={memberNames} className={cn(message.pending && 'opacity-60')} />
                ) : (
                    <div className={cn(MESSAGE_PROSE, message.pending && 'opacity-60')}>
                        {long && message.summary ? (
                            // The author's summary first; expanded, it stays on top as the TL;DR.
                            <div data-summary className={cn(!collapsed && 'mb-2 border-l-2 border-border pl-3 text-muted-foreground')}>
                                <SpaceMarkdown body={message.summary} />
                            </div>
                        ) : null}
                        {collapsed && !message.summary ? (
                            <div data-clamped className="relative max-h-[13.5rem] overflow-hidden">
                                {message.author.slack ? <SlackMessageBody body={message.body} /> : <SpaceMarkdown body={message.body} />}
                                <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-10 bg-gradient-to-t from-background to-transparent" />
                            </div>
                        ) : !collapsed ? (
                            message.author.slack ? <SlackMessageBody body={message.body} /> : <SpaceMarkdown body={message.body} />
                        ) : null}
                        {long && (
                            <TextButton variant="link" aria-expanded={expanded} onClick={() => setExpanded((v) => !v)}
                                className="mt-0.5 text-sm font-medium">
                                {expanded ? t('message.showLess') : t('message.showMore')}
                            </TextButton>
                        )}
                        {message.editedAt && (
                            <span title={formatFullTimestamp(message.editedAt)} className="ml-1 text-xs text-muted-foreground">{t('message.edited')}</span>
                        )}
                        {!collapsed && !message.author.slack && <MessageLinkCards body={message.body} messageId={message.id} />}
                        {!collapsed && !message.author.slack && <MessageLinkPreview body={message.body} messageId={message.id} previews={message.linkPreviews} />}
                    </div>
                )}
                {!deleted && <MessageSecretsCard orgId={orgId} message={message} memberNames={memberNames} selfMemberId={selfMemberId} />}
                {message.failed && (
                    <div className="mt-0.5 flex items-center gap-2 text-sm text-destructive">
                        <span>{t('message.failedToSend')}</span>
                        {onRetryFailed && (
                            <TextButton variant="inherit" onClick={() => onRetryFailed(message)} className="font-medium">
                                {t('common.retry')}
                            </TextButton>
                        )}
                        {onDiscardFailed && (
                            <TextButton variant="inherit" onClick={() => onDiscardFailed(message)}>
                                {t('common.discard')}
                            </TextButton>
                        )}
                    </div>
                )}
                {!deleted && message.author.slack?.reactions?.length ? <SlackReactions message={message} onReact={onReact} /> : null}
                {!deleted && !unconfirmed && !card && <InvocationLines messageId={message.id} />}
                {!deleted && !unconfirmed && (
                    <ReactionChips
                        message={message}
                        memberNames={memberNames}
                        selfMemberId={selfMemberId}
                        onReact={onReact}
                        onPickerOpenChange={setPickerOpen}
                        orgId={orgId}
                        visible={visible}
                    />
                )}
                {thread && thread.replyCount > 0 && onOpenThread && !isHuddleQuiet(message) && (
                    // An explicit reply summary preserves the message as a reading surface.
                    <RowButton
                        selected={threadOpen}
                        onClick={() => onOpenThread(thread.rootMessageId)}
                        onMouseEnter={() => onPrefetchThread?.(thread.rootMessageId)}
                        data-open={threadOpen || undefined}
                        className={cn(
                            'spaces-reply-link mt-1 flex w-fit max-w-full flex-wrap items-center gap-x-2 gap-y-1 text-sm',
                            thread.archived && 'opacity-60',
                        )}
                    >
                        {/* Who replied, as Slack shows it, in place of a speech-bubble icon (2026-12-12, Gagan in rowboat). */}
                        <ReplyFaces ids={message.replyAuthors ?? []} nameOf={(id) => memberNames.get(id) ?? id} />
                        {thread.title && <span className="max-w-48 truncate font-semibold">{thread.title}</span>}
                        {/* New replies are a red dot before the count, as iMessage, Linear and Discord mark unread (2026-12-12, Gagan in
                            rowboat); a count pill and, before it, a red "New replies" read loud. The words stay for a screen reader. */}
                        <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--stream-link)]">
                            {thread.unreadCount > 0 && <span className="spaces-reply-new" role="img" aria-label={t('message.newCountAria', { count: thread.unreadCount })} />}
                            {thread.replyCount === 1 ? t('message.replyOne', { count: thread.replyCount }) : t('message.repliesCount', { count: thread.replyCount })}
                        </span>
                        {/* While an agent works in the thread, its status takes Last reply's place (2026-12-12, C2a in rowboat): one line, the message keeps its height. */}
                        {atWork.length > 0
                            ? <><span aria-hidden="true" className="-mx-0.5 text-ink-faint">·</span><AgentStatus invocation={atWork[0]!} name={memberNames.get(atWork[0]!.agentId) ?? t('message.theAgent')} more={atWork.length - 1} /></>
                            // Last reply only under the pointer, as Slack shows it (2026-12-12).
                            : <span title={formatFullTimestamp(thread.lastActivityAt)} className="spaces-reply-last text-muted-foreground">{t('message.lastReplyAt', { time: formatFeedTime(thread.lastActivityAt) })}</span>}
                        {thread.archived && <span className="text-muted-foreground">{t('message.archivedLower')}</span>}
                        {thread.workingAgents.length > 0 && (
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                                <Bot className="size-3" />
                                {thread.workingAgents.length === 1
                                    ? thread.workingAgents[0] === selfMemberId
                                        ? t('message.yourRowboatWorking')
                                        : t('message.memberRowboatWorking', { name: memberNames.get(thread.workingAgents[0]!) ?? thread.workingAgents[0] })
                                    : t('message.agentsWorkingCount', { count: thread.workingAgents.length })}
                            </span>
                        )}
                        <span className="flex-1" />
                        <CaretRight className="spaces-reply-link-go size-3.5 text-muted-foreground" />
                    </RowButton>
                )}
                {thread && thread.replyCount === 0 && thread.workingAgents.length > 0 && onOpenThread && (
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5">
                        <Button
                            variant="outline"
                            size="sm"
                            onClick={() => onOpenThread(thread.rootMessageId)}
                            tooltip={t('team.openTheThread')}
                        >
                            <Spinner size="xs" /> {t('message.rowboatWorkingReply')}
                        </Button>
                        {onOpenAgentChat && (
                            <Button
                                variant="outline"
                                size="sm"
                                onClick={() => onOpenAgentChat(thread.rootMessageId)}
                                tooltip={t('message.openAgentChatRun')}
                            >
                                <MessageSquareText className="size-3" /> {t('message.openChat')}
                            </Button>
                        )}
                        {onStopAgent && !!selfMemberId && thread.workingAgents.includes(selfMemberId) && (
                            <Button
                                variant="destructive-ghost"
                                size="sm"
                                onClick={() => onStopAgent(thread.rootMessageId)}
                                tooltip={t('message.stopYourRowboat')}
                            >
                                <Square className="size-2.5 fill-current" /> {t('common.stop')}
                            </Button>
                        )}
                    </div>
                )}
            </div>
            {timeAside && (
                <span title={formatFullTimestamp(message.postedAt)} className="spaces-message-time shrink-0 text-sm leading-[22px] tabular-nums text-muted-foreground">
                    {formatClock(message.postedAt)}
                </span>
            )}
            {timeAside && slackMark && <span className="flex shrink-0 self-start pl-1 pt-1">{slackMark}</span>}
            {showActions && (
                <Card variant="toolbar" size="none" className={cn('spaces-message-actions absolute right-4 flex items-center gap-0.5 p-[3px]', (pickerOpen || menuOpen) && 'spaces-message-actions--open')}>
                    {onReact && (
                        <ReactionPicker onPick={(emoji) => onReact?.(message, emoji)} onOpenChange={setPickerOpen}>
                            <IconButton label={t('message.addReaction')} tooltip={t('message.addReaction')} size="md">
                                <Smiley />
                            </IconButton>
                        </ReactionPicker>
                    )}
                    {/* Slack's bar, in Phosphor's icons (2026-12-12, Gagan in rowboat): react, reply in thread,
                        forward, save, more, each a glyph with its tooltip. Until then Reply carried its label. */}
                    {onReplyInThread && (
                        <IconButton
                            label={inline ? t('message.reply') : thread && thread.replyCount > 0 ? t('calendar.openThread') : t('message.replyInThread')}
                            tooltip={inline ? t('message.reply') : thread && thread.replyCount > 0 ? t('calendar.openThread') : t('message.replyInThread')}
                            size="md"
                            onClick={() => (thread && thread.replyCount > 0 && onOpenThread ? onOpenThread(thread.rootMessageId) : onReplyInThread(message))}
                        >
                            <ChatCircleText />
                        </IconButton>
                    )}
                    {canForward && (
                        <IconButton label={t('message.forwardMessage')} tooltip={t('message.forwardMessage')} size="md" onClick={() => onForward!(message)}>
                            <ArrowBendUpRight />
                        </IconButton>
                    )}
                    {canSave && (
                        <IconButton label={saved ? t('message.removeFromSaved') : t('message.saveForLater')} tooltip={saved ? t('message.removeFromSaved') : t('message.saveForLater')} size="md" onClick={() => onToggleSave!(message)}>
                            {saved ? <BookmarkSimpleFill className="text-[var(--stream-link)]" /> : <BookmarkSimple />}
                        </IconButton>
                    )}
                    {(onCopyLink || canDelete || canEdit || canQuote || canPin || canOpenResponseChat || !!messageText || slackLink) && (
                        <DropdownMenu onOpenChange={setMenuOpen}>
                            <DropdownMenuTrigger asChild>
                                <IconButton label={t('common.more')} tooltip={t('common.more')} size="md">
                                    <DotsThreeVertical />
                                </IconButton>
                            </DropdownMenuTrigger>
                            <DropdownMenuContent align="end" className={MENU_HIGHLIGHT}>
                                {canOpenResponseChat && (
                                    <DropdownMenuItem onClick={() => onOpenResponseChat!(message)}>
                                        <Robot className="size-4 mr-2" /> {t('message.openAgentChat')}
                                    </DropdownMenuItem>
                                )}
                                {canQuote && (
                                    <DropdownMenuItem onClick={() => onQuoteReply!(message)}>
                                        <Quotes className="size-4 mr-2" /> {t('message.quoteReply')}
                                    </DropdownMenuItem>
                                )}
                                {canPin && (
                                    <DropdownMenuItem onClick={() => onReact!(message, PIN_EMOJI)}>
                                        {pinnedByMe ? <PushPinSlash className="size-4 mr-2" /> : <PushPin className="size-4 mr-2" />}
                                        {pinnedByMe ? t('message.unpinMessage') : t('message.pinMessage')}
                                    </DropdownMenuItem>
                                )}
                                {canEdit && (
                                    <DropdownMenuItem onClick={beginEdit}>
                                        <PencilSimple className="size-4 mr-2" /> {t('message.editMessage')}
                                    </DropdownMenuItem>
                                )}
                                {messageText && (
                                    <DropdownMenuItem onClick={() => copyToClipboard(messageText)}>
                                        <Copy className="size-4 mr-2" /> {t('message.copyMessage')}
                                    </DropdownMenuItem>
                                )}
                                {onCopyLink && (
                                    <DropdownMenuItem onClick={() => onCopyLink(message)}>
                                        <LinkSimple className="size-4 mr-2" /> {t('common.copyLink')}
                                    </DropdownMenuItem>
                                )}
                                {slackLink && (
                                    <DropdownMenuItem onClick={() => openSlackPage(slackLink)}>
                                        <SlackIcon className="size-3.5 mr-2" /> {t('message.openInSlack')}
                                    </DropdownMenuItem>
                                )}
                                {!deleted && !unconfirmed && <CancelRequestItems messageId={message.id} />}
                                {canDelete && (
                                    <DropdownMenuItem variant="destructive" onClick={() => onDelete!(message)}>
                                        <Trash className="size-4 mr-2" /> {t('message.deleteMessage')}
                                    </DropdownMenuItem>
                                )}
                            </DropdownMenuContent>
                        </DropdownMenu>
                    )}
                </Card>
            )}
        </div>
    )

    // Right-click mirrors the hover bar. Reactions live behind a submenu on
    // purpose — the menu opens at the cursor, and an inline emoji row right
    // under it kept catching accidental clicks. Tombstones and action-less
    // rows get the plain row.
    if (!showActions) return row
    const hasTopItems = !!(onReact || onReplyInThread || onAskRowboat || onCopyLink || messageText)
    return (
        <ContextMenu onOpenChange={(open) => { if (open) setSelectionText(window.getSelection()?.toString().trim() ?? '') }}>
            <ContextMenuTrigger asChild>{row}</ContextMenuTrigger>
            <ContextMenuContent className={cn('w-56', MENU_HIGHLIGHT)}>
                {selectionText && (
                    <ContextMenuItem onSelect={() => copyToClipboard(selectionText)}>
                        <Copy className="size-4 mr-2" /> {t('common.copy')}
                    </ContextMenuItem>
                )}
                {onReact && (
                    <ContextMenuSub>
                        <ContextMenuSubTrigger>
                            <Smiley className="size-4 mr-2" /> {t('message.addReaction')}
                        </ContextMenuSubTrigger>
                        <ContextMenuSubContent className={cn('w-auto p-1.5', MENU_HIGHLIGHT)}>
                            <div className="grid grid-cols-6 gap-0.5">
                                {frequentEmoji(12).map((emoji) => (
                                    <ContextMenuItem
                                        key={emoji}
                                        onSelect={() => {
                                            noteEmojiUsed(emoji)
                                            onReact(message, emoji)
                                        }}
                                        className="size-7 justify-center p-0 text-lg"
                                    >
                                        {emoji}
                                    </ContextMenuItem>
                                ))}
                            </div>
                        </ContextMenuSubContent>
                    </ContextMenuSub>
                )}
                {onReplyInThread && (
                    <ContextMenuItem
                        onSelect={() => (thread && thread.replyCount > 0 && onOpenThread ? onOpenThread(thread.rootMessageId) : onReplyInThread(message))}
                    >
                        <ChatCircleText className="size-4 mr-2" /> {inline ? t('message.reply') : thread && thread.replyCount > 0 ? t('calendar.openThread') : t('message.replyInThread')}
                    </ContextMenuItem>
                )}
                {canQuote && (
                    <ContextMenuItem onSelect={() => onQuoteReply!(message)}>
                        <Quotes className="size-4 mr-2" /> {t('message.quoteReply')}
                    </ContextMenuItem>
                )}
                {canForward && (
                    <ContextMenuItem onSelect={() => onForward!(message)}>
                        <ArrowBendUpRight className="size-4 mr-2" /> {t('message.forwardMessage')}
                    </ContextMenuItem>
                )}
                {onAskRowboat && (
                    <ContextMenuItem onSelect={() => onAskRowboat(message)}>
                        <Robot className="size-4 mr-2" /> {t('message.askRowboatLocal')}
                    </ContextMenuItem>
                )}
                {canEdit && (
                    <ContextMenuItem onSelect={beginEdit}>
                        <PencilSimple className="size-4 mr-2" /> {t('message.editMessage')}
                    </ContextMenuItem>
                )}
                {messageText && (
                    <ContextMenuItem onSelect={() => copyToClipboard(messageText)}>
                        <Copy className="size-4 mr-2" /> {t('message.copyMessage')}
                    </ContextMenuItem>
                )}
                {onCopyLink && (
                    <ContextMenuItem onSelect={() => onCopyLink(message)}>
                        <LinkSimple className="size-4 mr-2" /> {t('common.copyLink')}
                    </ContextMenuItem>
                )}
                {slackLink && (
                    <ContextMenuItem onSelect={() => openSlackPage(slackLink)}>
                        <SlackIcon className="size-3.5 mr-2" /> {t('message.openInSlack')}
                    </ContextMenuItem>
                )}
                {canPin && (
                    <ContextMenuItem onSelect={() => onReact!(message, PIN_EMOJI)}>
                        {pinnedByMe ? <PushPinSlash className="size-4 mr-2" /> : <PushPin className="size-4 mr-2" />}
                        {pinnedByMe ? t('message.unpinMessage') : t('message.pinMessage')}
                    </ContextMenuItem>
                )}
                {canSave && (
                    <ContextMenuItem onSelect={() => onToggleSave!(message)}>
                        {saved ? <BookmarkSimpleFill className="size-4 mr-2" /> : <BookmarkSimple className="size-4 mr-2" />}
                        {saved ? t('message.removeFromSaved') : t('message.saveForLater')}
                    </ContextMenuItem>
                )}
                {canDelete && (
                    <>
                        {hasTopItems && <ContextMenuSeparator />}
                        <ContextMenuItem variant="destructive" onSelect={() => onDelete!(message)}>
                            <Trash className="size-4 mr-2" /> {t('message.deleteMessage')}
                        </ContextMenuItem>
                    </>
                )}
            </ContextMenuContent>
        </ContextMenu>
    )
}

type MessageRowProps = Parameters<typeof MessageRowImpl>[0]

function threadRowEqual(a: ThreadRowData | null | undefined, b: ThreadRowData | null | undefined): boolean {
    if (!a || !b) return !a === !b
    return (
        a.rootMessageId === b.rootMessageId &&
        a.archived === b.archived &&
        a.replyCount === b.replyCount &&
        a.lastActivityAt === b.lastActivityAt &&
        a.unreadCount === b.unreadCount &&
        a.title === b.title &&
        a.workingAgents.length === b.workingAgents.length &&
        a.workingAgents.every((id, i) => id === b.workingAgents[i])
    )
}

/**
 * Memoized by DATA, deliberately ignoring the handler props: the stream
 * recreates its closures every render (presence frames, visibility flips),
 * and comparing them would make the memo worthless. Safe because everything
 * a handler reads is either per-pane-stable (org, space) or flows through a
 * compared prop — a thread index change reaches the row as a new `thread`
 * object, which re-renders it with fresh closures.
 */
/**
 * Up to three faces of the people and agents who replied, side by side as Slack has them; an agent is its orb.
 * Search draws a thread's people with it too (2026-12-17, "search2" in rowboat).
 */
export function ReplyFaces({ ids, nameOf }: { ids: readonly string[]; nameOf: (id: string) => string }) {
    const { byId } = useSpaceProfiles()
    if (ids.length === 0) return <ChatCircleText className="size-4 text-muted-foreground" />
    return (
        <span aria-hidden="true" className="flex shrink-0 items-center gap-0.5">
            {ids.slice(0, 3).map((id) => byId.get(id)?.kind === 'agent'
                ? <OrbFace key={id} id={id} name={nameOf(id)} className="size-5" />
                : <MemberAvatar key={id} id={id} name={nameOf(id)} size="sm" agent={false} />)}
        </span>
    )
}

export const MessageRow = memo(MessageRowImpl, (prev: MessageRowProps, next: MessageRowProps) =>
    prev.message === next.message &&
    prev.continuation === next.continuation &&
    prev.selfMemberId === next.selfMemberId &&
    prev.orgId === next.orgId &&
    prev.visible === next.visible &&
    prev.dense === next.dense &&
    prev.card === next.card &&
    prev.saved === next.saved &&
    prev.threadOpen === next.threadOpen &&
    prev.inline === next.inline &&
    prev.timeAside === next.timeAside &&
    prev.expandLong === next.expandLong &&
    prev.arriving === next.arriving &&
    prev.memberNames === next.memberNames &&
    prev.spaceNames === next.spaceNames &&
    threadRowEqual(prev.thread, next.thread),
)

/**
 * An inline card's header (2026-12-05, "zulip-style inline view" in rowboat):
 * what the conversation is and the day its run starts. A thread's header
 * opens the thread beside the stream; the space's general card has no thread.
 */
export function InlineCardHeader({ label, general, day, onClick }: { label: string; general: boolean; day: string; onClick?: () => void }) {
    const { t } = useI18n()
    const name = <span className={cn('truncate text-base font-semibold text-foreground', general && 'font-medium italic')}>{label}</span>
    return (
        <div className="spaces-inline-card-header flex items-center gap-3">
            {onClick ? (
                <TextButton variant="inherit" tooltip={t('message.openThisThread')} onClick={onClick} className="min-w-0 truncate">
                    {name}
                </TextButton>
            ) : (
                <span className="min-w-0 truncate">{name}</span>
            )}
            <span className="ml-auto shrink-0 text-sm font-semibold uppercase tracking-wide text-muted-foreground">{day}</span>
        </div>
    )
}

/** A day turning inside an inline card: a hairline with the day at its right, as Zulip draws it. */
export function CardDayLine({ label }: { label: string }) {
    return (
        <div className="spaces-inline-card-day flex items-center gap-2">
            <span className="h-px flex-1 bg-border" />
            <span className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{label}</span>
        </div>
    )
}

// The day as a small bordered chip between two faint rules that fade toward
// the edges (2026-12-11, "calm session view" in rowboat): the full-strength
// rules stacked with the header's border into three lines in 60px. Scrolled
// past, the same chip floats over the stream without its rules (FloatingDay).
export function DayDivider({ label }: { label: string }) {
    return (
        <div className="spaces-day-divider" data-day-divider={label}>
            <span className="spaces-day-chip">{label}</span>
        </div>
    )
}

/**
 * The day of the topmost row on screen, floating at the top of the stream once
 * that day's divider has scrolled away (2026-12-11), as iMessage and Slack do.
 * Reads the dividers' positions on scroll; hidden while another pill holds the
 * top (the jump to unread).
 */
export function FloatingDay({ scrollRef, hidden = false }: { scrollRef: RefObject<HTMLElement | null>; hidden?: boolean }) {
    const [label, setLabel] = useState<string | null>(null)
    useEffect(() => {
        const el = scrollRef.current
        if (!el) return
        let frame = 0
        const measure = () => {
            frame = 0
            const top = el.getBoundingClientRect().top
            let current: string | null = null
            for (const divider of el.querySelectorAll<HTMLElement>('[data-day-divider]')) {
                // Above the fold once its chip has gone under the floating one.
                if (divider.getBoundingClientRect().bottom > top + 8) break
                current = divider.dataset.dayDivider ?? null
            }
            setLabel(current)
        }
        const onScroll = () => { if (!frame) frame = requestAnimationFrame(measure) }
        measure()
        el.addEventListener('scroll', onScroll, { passive: true })
        return () => {
            el.removeEventListener('scroll', onScroll)
            if (frame) cancelAnimationFrame(frame)
        }
    }, [scrollRef])
    if (!label || hidden) return null
    return (
        <div className="spaces-floating-day" aria-hidden="true">
            <span className="spaces-day-chip">{label}</span>
        </div>
    )
}

/** The line has been seen: fade over 700ms; the pane drops it after. */
export function NewDivider({ fading = false }: { fading?: boolean }) {
    const { t } = useI18n()
    return (
        // data-new-divider: the jump-to-unread pill scrolls to this element.
        <div data-new-divider className={cn('flex items-center gap-2.5 px-2 py-1 transition-opacity duration-700', fading && 'opacity-0')}>
            <span className="h-px flex-1 bg-destructive" />
            <span className="text-xs font-medium text-destructive">{t('message.newDivider')}</span>
        </div>
    )
}

export function TypingIndicator({ names }: { names: string[] }) {
    const { t } = useI18n()
    if (names.length === 0) return null
    const label = names.length === 1 ? t('message.typingOne', { name: names[0]! }) : names.length === 2 ? t('message.typingTwo', { a: names[0]!, b: names[1]! }) : t('message.typingMany', { count: names.length })
    return (
        <div className="flex items-center gap-1.5 px-2 pl-12 text-sm text-muted-foreground">
            <span className="inline-flex gap-0.5">
                <span className="size-1 rounded-full bg-muted-foreground/70 animate-pulse" />
                <span className="size-1 rounded-full bg-muted-foreground/70 animate-pulse [animation-delay:150ms]" />
                <span className="size-1 rounded-full bg-muted-foreground/70 animate-pulse [animation-delay:300ms]" />
            </span>
            {label}
        </div>
    )
}
