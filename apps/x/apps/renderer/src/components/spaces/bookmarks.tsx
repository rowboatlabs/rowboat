import { useEffect, useMemo, useState } from 'react'
import { Bookmark, Pin, X as XIcon } from 'lucide-react'
import type { spaces } from '@x/shared'
import { Button, IconButton } from '@/components/kit/button'
import { List, ListRow, ListRowActions, ListRowTarget } from '@/components/kit/list'
import { MemberAvatar } from '@/components/spaces/atoms'
import { useMemberNames } from '@/components/spaces/member-text'
import { useSpaceNames } from '@/hooks/use-spaces'
import { loadSpaceCorpus, peekSpaceCorpus, pinnedMessages } from '@/lib/spaces-corpus'
import { removeSaved, useSaved } from '@/lib/spaces-saved'
import { formatFeedTime, resolveMentions } from '@/lib/spaces-presentation'
import { Spinner } from '@/components/kit/page'
import { t, useI18n } from '@/i18n'

// The header's bookmark panel: two lists over the same gesture — Pinned
// (shared, the 📌 reaction; everyone sees the same list) and Saved (personal,
// this install only). Both rows click through to the message itself.

/** One notification-sized line: mention tokens as names, markdown scaffolding and image embeds dropped. */
export function messageExcerpt(body: string, memberNames: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>, max = 120): string {
    const flat = resolveMentions(body, memberNames, spaceNames)
        .replace(/```[\s\S]*?(```|$)/g, ' ')
        .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
        .replace(/^[ \t]*>.*$/gm, ' ')
        .replace(/<!--[\s\S]*?-->/g, ' ')
        .replace(/[`*_#]/g, '')
        .replace(/\s+/g, ' ')
        .trim()
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat || t('bookmarks.attachment')
}

function BookmarkRow({ authorId, authorName, postedAt, excerpt, topicLabel, onOpen, onRemove }: {
    authorId: string
    authorName: string
    postedAt: string
    excerpt: string
    topicLabel: string
    onOpen: () => void
    onRemove?: (() => void) | undefined
}) {
    const { t: tr } = useI18n()
    // A kit row (2026-12-10, "pages look the same"): its remove button shows on
    // hover and on focus, where it was hidden from the keyboard.
    return (
        <ListRow size="sm" className="items-start gap-2">
            <ListRowTarget onClick={onOpen} className="flex min-w-0 flex-1 items-start gap-2">
                <MemberAvatar id={authorId} name={authorName} size="sm" className="mt-0.5" />
                <span className="min-w-0 flex-1">
                    <span className="flex items-baseline gap-1.5 text-xs">
                        <span className="font-semibold text-foreground">{authorName}</span>
                        <span className="text-muted-foreground">{formatFeedTime(postedAt)}</span>
                        <span className="min-w-0 truncate text-muted-foreground">· {topicLabel}</span>
                    </span>
                    <span className="block truncate text-sm text-foreground">{excerpt}</span>
                </span>
            </ListRowTarget>
            {onRemove && (
                <ListRowActions reveal>
                    <IconButton label={tr('bookmarks.removeFromSaved')} size="xs" onClick={onRemove}>
                        <XIcon />
                    </IconButton>
                </ListRowActions>
            )}
        </ListRow>
    )
}

/**
 * Pinned and saved messages, as a panel. Spaces redesign (2026-10-21): it
 * lives inside the space's title menu instead of its own header icon, so the
 * header keeps three controls. `onClose` closes whatever holds it.
 */
export function BookmarksPanel({ orgId, spaceId, streamKey, topics, onNavigate, onClose }: {
    orgId: string
    spaceId: string
    /** The read-state key standing for the stream — its messages label as "Messages". */
    streamKey: string
    topics: spaces.Topic[]
    /** Open the message's surface and scroll to it. */
    onNavigate: (rootMessageId: string, messageId: string) => void
    onClose: () => void
}) {
    const { t: tr } = useI18n()
    const memberNames = useMemberNames()
    const spaceNames = useSpaceNames(orgId)
    const [tab, setTab] = useState<'pinned' | 'saved'>('pinned')
    const [corpus, setCorpus] = useState<spaces.Message[] | null>(() => peekSpaceCorpus(orgId, spaceId))
    // The panel mounts each time it opens, so it starts out loading.
    const [loading, setLoading] = useState(true)
    const saved = useSaved(orgId, spaceId)

    // The pinned list needs the corpus (every topic's newest page) — fetch when
    // the panel shows, paint the cached copy meanwhile.
    useEffect(() => {
        let cancelled = false
        void loadSpaceCorpus(orgId, spaceId)
            .then((messages) => {
                if (cancelled) return
                setCorpus(messages)
            })
            .finally(() => {
                if (!cancelled) setLoading(false)
            })
        return () => {
            cancelled = true
        }
    }, [orgId, spaceId])

    const pinned = useMemo(() => pinnedMessages(corpus ?? []), [corpus])
    const topicLabel = (rootMessageId: string): string => {
        if (rootMessageId === streamKey) return tr('tabs.messages')
        const topic = topics.find((t) => t.rootMessageId === rootMessageId)
        return topic ? resolveMentions(topic.title, memberNames, spaceNames) : tr('bookmarks.thread')
    }
    const nameOf = (id: string) => memberNames.get(id) ?? id

    const count = tab === 'pinned' ? pinned.length : saved.length

    return (
        <div>

            <div className="flex items-center gap-1 px-1 pb-1.5 pt-0.5">
                {(['pinned', 'saved'] as const).map((kind) => (
                    <Button
                        key={kind}
                        variant="ghost"
                        size="xs"
                        aria-pressed={tab === kind}
                        onClick={() => setTab(kind)}
                    >
                        {kind === 'pinned' ? <Pin /> : <Bookmark />}
                        {kind === 'pinned' ? tr('bookmarks.pinned') : tr('bookmarks.saved')}
                    </Button>
                ))}
                <span className="flex-1" />
                {loading && tab === 'pinned' ? (
                    <Spinner size="xs" className="text-muted-foreground" />
                ) : (
                    <span className="pr-1 text-xs text-muted-foreground">{count}</span>
                )}
            </div>
            <div className="max-h-80 overflow-y-auto">
                {tab === 'pinned' && pinned.length > 0 && <List variant="plain" aria-label={tr('bookmarks.pinned')}>
                    {pinned.map((m) => (
                        <BookmarkRow
                            key={m.id}
                            authorId={m.author.memberId}
                            authorName={nameOf(m.author.memberId)}
                            postedAt={m.postedAt}
                            excerpt={messageExcerpt(m.body, memberNames, spaceNames)}
                            topicLabel={topicLabel(m.threadRoot ?? streamKey)}
                            onOpen={() => {
                                onClose()
                                onNavigate(m.threadRoot ?? streamKey, m.id)
                            }}
                            onRemove={undefined}
                        />
                    ))}
                </List>}
                {tab === 'pinned' && pinned.length === 0 && !loading && (
                    <div className="px-2 py-4 text-sm text-muted-foreground">
                        {tr('bookmarks.emptyPinned')}
                    </div>
                )}
                {tab === 'saved' && saved.length > 0 && <List variant="plain" aria-label={tr('bookmarks.saved')}>
                    {saved.map((s) => (
                        <BookmarkRow
                            key={s.messageId}
                            authorId={s.authorId}
                            authorName={nameOf(s.authorId)}
                            postedAt={s.postedAt}
                            excerpt={messageExcerpt(s.body, memberNames, spaceNames)}
                            topicLabel={topicLabel(s.threadRootId)}
                            onOpen={() => {
                                onClose()
                                onNavigate(s.threadRootId, s.messageId)
                            }}
                            onRemove={() => removeSaved(orgId, spaceId, s.messageId)}
                        />
                    ))}
                </List>}
                {tab === 'saved' && saved.length === 0 && (
                    <div className="px-2 py-4 text-sm text-muted-foreground">
                        {tr('bookmarks.emptySaved')}
                    </div>
                )}
            </div>
        </div>
    )
}
