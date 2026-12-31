import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { MessageSquare } from 'lucide-react'
import type { spaces } from '@x/shared'
import { messageLinkExcerpt, messageLinkLabel, messageLinkPlace, messageLinks, onServer } from '@x/shared/dist/spaces.js'
import { Pressable } from '@/components/kit/button'
import { MemberAvatar } from '@/components/spaces/atoms'
import { useMemberNames } from '@/components/spaces/member-text'
import { SpaceNavContext, SpaceRefsContext } from '@/components/spaces/space-nav'
import { findSpace, useSpacesOrgs } from '@/hooks/use-spaces'
import { formatFeedTime, formatFullTimestamp } from '@/lib/spaces-presentation'
import { cn } from '@/lib/utils'
import { t } from '@/i18n'

// Message links read the way Slack reads them (2026-12-11, Ramnique in
// rowboat: a pasted link showed only "message"): the link is a chip saying
// whose message it is and where ("Arjun in #general"), and a quote card of the
// message sits under the post. The message loads with the reader's own access
// (spaces:getMessage), so a reader who can't open it sees the plain chip and
// no card. Which links get a card, and the words, are @x/shared's, so the
// phone says the same.

type Loaded = { message: spaces.Message | null }

// Session-lived, as link previews are: one load per message however many rows show it.
const cache = new Map<string, Promise<Loaded>>()

function loadMessage(orgId: string, spaceId: string, messageId: string): Promise<Loaded> {
    const key = `${orgId}|${spaceId}|${messageId}`
    let hit = cache.get(key)
    if (!hit) {
        hit = window.ipc
            .invoke('spaces:getMessage', { orgId, spaceId, messageId })
            .then((res) => ({ message: res.message }))
            .catch(() => ({ message: null }))
        cache.set(key, hit)
    }
    return hit
}

/** The linked message, once loaded; null while loading, when it can't be read, or when it was deleted. */
function useLinkedMessage(orgId: string | null, spaceId: string, messageId: string): spaces.Message | null {
    const key = orgId ? `${orgId}|${spaceId}|${messageId}` : null
    const [state, setState] = useState<{ key: string; message: spaces.Message | null } | null>(null)
    useEffect(() => {
        if (!orgId || !key) return
        let cancelled = false
        void loadMessage(orgId, spaceId, messageId).then(({ message }) => {
            if (!cancelled) setState({ key, message })
        })
        return () => {
            cancelled = true
        }
    }, [orgId, spaceId, messageId, key])
    const message = key && state?.key === key ? state.message : null
    // A tombstone has no words to quote.
    return message && message.body ? message : null
}

/** The org the reader opens a linked message on: this pane's, or one they are in — null when it is not theirs to open. */
function useLinkOrg(orgAddress: string, spaceId: string): string | null {
    const refs = useContext(SpaceRefsContext)
    const nav = useContext(SpaceNavContext)
    return refs && onServer(orgAddress, refs.orgAddress) && spaceId === refs.spaceId ? refs.orgId : (nav?.resolveSpace?.(orgAddress, spaceId) ?? null)
}

/** Who wrote a linked message and where it lives, in words. */
function useMessageFacts(orgId: string | null, message: spaces.Message | null): { author: string; place: string | null } | null {
    const names = useMemberNames()
    const { orgs } = useSpacesOrgs()
    if (!message || !orgId) return null
    const author = message.author.slack?.name ?? names.get(message.author.memberId) ?? message.author.agentName ?? 'Someone'
    const org = orgs.find((o) => o.id === orgId)
    const space = org ? findSpace(org, message.spaceId) : undefined
    const direct = !!space && org?.directLabels[space.id] !== undefined
    return { author, place: messageLinkPlace(space ? { name: space.name, direct } : null) }
}

const CHIP = 'inline-flex max-w-full items-baseline gap-1 align-baseline'

/** The link in the text: "Arjun in #general" on the mention wash; an explicit [label](link) keeps its label. */
export function MessageLinkChip({ orgAddress, spaceId, messageId, children, label }: { orgAddress: string; spaceId: string; messageId: string; children?: ReactNode; label: string | null }) {
    const nav = useContext(SpaceNavContext)
    const orgId = useLinkOrg(orgAddress, spaceId)
    const message = useLinkedMessage(orgId, spaceId, messageId)
    const facts = useMessageFacts(orgId, message)
    const own = label && !/^https:\/\//.test(label) ? label : null
    const text = own ?? (facts ? messageLinkLabel(facts.author, facts.place) : 'message')
    if (!orgId || !nav?.onOpenMessage) {
        return (
            <span title={t('messageLink.unavailable')} className={cn(CHIP, 'text-muted-foreground underline decoration-dotted underline-offset-2')}>
                <MessageSquare className="size-3 shrink-0 self-center" />
                <span className="truncate">{own ?? children ?? 'message'}</span>
            </span>
        )
    }
    return (
        // Exception (kit/button): a message link, drawn as the mention chip it sits among (Slack's look).
        <Pressable
            type="button"
            onClick={() => nav.onOpenMessage?.(orgId, spaceId, messageId)}
            title={t('messageLink.goTo')}
            className={cn(CHIP, 'cursor-pointer rounded-xs bg-[var(--stream-mention-wash)] px-[3px] py-px font-medium text-[var(--stream-link)] hover:brightness-95 dark:hover:brightness-110')}
        >
            <MessageSquare className="size-3 shrink-0 self-center" />
            <span className="truncate">{text}</span>
        </Pressable>
    )
}

/** The quote cards under a message, one per linked message the reader can open (at most three). */
export function MessageLinkCards({ body, messageId }: { body: string; messageId?: string }) {
    const links = useMemo(() => messageLinks(body).filter((l) => l.messageId !== messageId), [body, messageId])
    if (links.length === 0) return null
    return (
        <>
            {links.map((l) => <MessageLinkCard key={l.url} orgAddress={l.orgAddress} spaceId={l.spaceId} messageId={l.messageId} />)}
        </>
    )
}

function MessageLinkCard({ orgAddress, spaceId, messageId }: { orgAddress: string; spaceId: string; messageId: string }) {
    const nav = useContext(SpaceNavContext)
    const names = useMemberNames()
    const orgId = useLinkOrg(orgAddress, spaceId)
    const message = useLinkedMessage(orgId, spaceId, messageId)
    const facts = useMessageFacts(orgId, message)
    if (!orgId || !message || !facts) return null
    const excerpt = messageLinkExcerpt(message.body, names)
    const open = nav?.onOpenMessage ? () => nav.onOpenMessage?.(orgId, spaceId, messageId) : undefined
    const body = (
        <>
            <span className="flex items-center gap-2.5">
                <MemberAvatar id={message.author.memberId} name={facts.author} size="md" orgId={orgId} />
                <span className="flex min-w-0 flex-col text-left">
                    <span className="flex items-baseline gap-2">
                        <span className="truncate text-base font-semibold text-foreground">{facts.author}</span>
                        <span title={formatFullTimestamp(message.postedAt)} className="shrink-0 text-xs text-muted-foreground">{formatFeedTime(message.postedAt)}</span>
                    </span>
                    {facts.place && <span className="truncate text-sm text-muted-foreground">Posted in {facts.place}</span>}
                </span>
            </span>
            {excerpt && <span className="mt-2 line-clamp-4 whitespace-pre-line text-left text-base text-foreground">{excerpt}</span>}
        </>
    )
    const frame = 'mt-2 flex w-full max-w-[560px] flex-col rounded-xl border border-border bg-background px-3.5 py-3 no-underline'
    return open ? (
        // Exception (kit/button): a quoted message, the whole card opens it, as Slack's does.
        <Pressable type="button" onClick={open} title={t('messageLink.goTo')} data-message-link-card className={cn(frame, 'cursor-pointer transition-colors hover:bg-accent/40')}>{body}</Pressable>
    ) : (
        <div data-message-link-card className={frame}>{body}</div>
    )
}
