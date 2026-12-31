import type { spaces } from '@x/shared'
import { actorLabel, excerptOf } from '@/lib/spaces-activity'
import { isHuddleSession } from '@/lib/huddle-session'
import { threadLabelOf } from '@/lib/spaces-conventions'
import { resolveMentions } from '@/lib/spaces-presentation'
import { t } from '@/i18n'

// Activity by conversation (2026-12-17, Ramnique in rowboat, "activity view
// improvements": the page listed one row per event, so twenty-three rows were
// eight conversations and "what did I miss" took reading every line). The
// org's Activity query still answers in events; this folds a page of them
// into the conversations they belong to and files each by what it asks of
// the reader. It is a display fold over two things the app already holds,
// the Activity page and the Threads page's listing (harbor myThreads), so it
// needs nothing new from the org.

type Item = spaces.SpacesActivityItem
type Listing = spaces.ThreadListing

/** A thread, a DM's own stream, or one message in a space's stream that nobody has replied to. */
export type ConversationKind = 'thread' | 'direct' | 'message'

/**
 * The tab a conversation is filed under. `needs_you`: someone addressed the
 * reader and has no answer yet. `agents`: an agent is at work in it, or said
 * the last word. `fyi`: everything else, including what the reader has
 * already answered.
 */
export type ConversationFiling = 'needs_you' | 'agents' | 'fyi'

export interface Conversation {
    /** Stable across pages: the space, and the thread root or the lone message. */
    key: string
    kind: ConversationKind
    spaceId: string
    spaceKind: Item['spaceKind']
    spaceName: string
    /** The thread's root, or the lone message. Absent for a DM's stream. */
    rootMessageId?: string
    /** The Threads page's row for this thread, when it is one of the reader's. */
    listing?: Listing
    /** What others wrote, newest first. Empty, with no reactions either, for a thread with nothing in Activity (withQuietThreads). */
    messages: Item[]
    /** Reactions on the reader's own messages here, newest first. */
    reactions: Item[]
    /** The newest thing of either sort: the row's time, and its place in the list. */
    at: string
    unread: boolean
    /** Messages the reader has not read. */
    unreadMessages: number
    filing: ConversationFiling
    /** An agent's turn is queued or running in it. */
    working: boolean
    /** The reader wrote the newest reply. Known only for a thread they follow. */
    replied: boolean
    /** The pull request the newest message links to, if it links to one. */
    pullRequest?: { number: number; url: string }
}

export interface FoldOptions {
    /** The reader's threads (harbor myThreads): titles, reply counts, where each stands. */
    listings?: readonly Listing[]
    /** Whether a member is an agent. A person's agent acting for them counts without it. */
    isAgent?: (memberId: string) => boolean
    /** Threads the reader unfollowed: their replies are not in Activity, so "who spoke last" is unknown there. */
    isUnfollowed?: (spaceId: string, rootMessageId: string) => boolean
}

const PULL_REQUEST = /https?:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/(\d+)/

const threadKey = (spaceId: string, rootMessageId: string): string => `${spaceId}/${rootMessageId}`

/**
 * Which conversation an item belongs to. A reply belongs to its thread. A
 * stream message in a shared space is its own, under the key its thread takes
 * once someone replies. A DM's stream is one conversation, except a message
 * there that roots a thread, which belongs with that thread: a reaction to
 * your question sits on the row that holds its answers.
 */
function keyOf(item: Item, threads: ReadonlySet<string>): string {
    if (item.threadRootId) return threadKey(item.spaceId, item.threadRootId)
    const own = threadKey(item.spaceId, item.message.id)
    if (item.spaceKind !== 'direct') return own
    return item.message.replyCount > 0 || threads.has(own) ? own : item.spaceId
}

const byAgent = (item: Item, isAgent: FoldOptions['isAgent']): boolean =>
    item.message.author.actingMode !== 'direct' || (isAgent?.(item.message.author.memberId) ?? false)

/** A message that asks something of the reader: it names them, or a person wrote it to them directly. */
const addressed = (item: Item, isAgent: FoldOptions['isAgent']): boolean =>
    item.kind === 'mention' || (item.kind === 'dm' && !byAgent(item, isAgent))

/**
 * Fold Activity items (newest first, as the org returns them) into
 * conversations, newest first. Pages append, so a conversation that spans
 * two pages becomes one row once the second arrives.
 */
export function foldConversations(items: readonly Item[], opts: FoldOptions = {}): Conversation[] {
    const listings = new Map((opts.listings ?? []).map((t) => [threadKey(t.spaceId, t.root.id), t]))
    const threads = new Set(listings.keys())
    for (const item of items) if (item.threadRootId) threads.add(threadKey(item.spaceId, item.threadRootId))
    const groups = new Map<string, Item[]>()
    for (const item of items) {
        const key = keyOf(item, threads)
        const group = groups.get(key)
        if (group) group.push(item)
        else groups.set(key, [item])
    }
    const out: Conversation[] = []
    for (const [key, group] of groups) {
        const first = group[0]!
        const messages = group.filter((i) => i.kind !== 'reaction')
        const reactions = group.filter((i) => i.kind === 'reaction')
        const listing = listings.get(key)
        const kind: ConversationKind = key === first.spaceId ? 'direct' : threads.has(key) || first.message.replyCount > 0 ? 'thread' : 'message'
        const rootMessageId = kind === 'direct' ? undefined : first.threadRootId ?? first.message.id
        const newest = messages[0]
        const working = listing?.status === 'working'

        // "Did I answer?" has an answer only where every reply by someone else
        // is in Activity: a thread the reader follows. There, a newest reply
        // that is not among the items is the reader's own.
        const followed = !!listing && !!rootMessageId && !(opts.isUnfollowed?.(first.spaceId, rootMessageId) ?? false)
        const lastReplyAt = listing?.root.lastReplyAt
        const replied = followed && !!newest && !!lastReplyAt && Date.parse(lastReplyAt) > Date.parse(newest.at)

        // Unread and addressed to the reader always needs them. Once read, it
        // still does where we know they have not answered; elsewhere (a DM's
        // stream, a thread they don't follow) reading is the best we can tell,
        // and a label that reading or replying could never clear is worse than
        // one that clears early.
        const needsYou = messages.some((i) => i.unread && addressed(i, opts.isAgent))
            || (!!newest && addressed(newest, opts.isAgent) && followed && !replied)
        const filing: ConversationFiling = needsYou ? 'needs_you'
            : working || (!!newest && byAgent(newest, opts.isAgent)) ? 'agents'
                : 'fyi'

        const link = newest ? PULL_REQUEST.exec(newest.message.body) : null
        out.push({
            key,
            kind,
            spaceId: first.spaceId,
            spaceKind: first.spaceKind,
            spaceName: first.spaceName,
            ...(rootMessageId ? { rootMessageId } : {}),
            ...(listing ? { listing } : {}),
            messages,
            reactions,
            at: group.reduce((latest, i) => (i.at > latest ? i.at : latest), first.at),
            unread: group.some((i) => i.unread),
            unreadMessages: messages.filter((i) => i.unread).length,
            filing,
            working,
            replied,
            ...(link ? { pullRequest: { number: Number(link[1]), url: link[0] } } : {}),
        })
    }
    return out.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** The item a conversation's row opens on: the first message the reader hasn't read, else the newest. None for a quiet thread, which opens at its root. */
export function landingItem(c: Conversation): Item | undefined {
    const unread = c.messages.filter((i) => i.unread)
    return unread[unread.length - 1] ?? c.messages[0] ?? c.reactions[0]
}

/**
 * The page is one list (2026-12-18, Arjun in rowboat: "Activity and threads,
 * just be a single section"): the conversations Activity holds, then every
 * thread of the reader's that Activity has nothing on, each as a conversation
 * with no messages. The Threads page listed those threads on their own, so
 * the two pages showed mostly the same conversations in two row styles.
 * `unreadOf` is the reader's own marks, which run ahead of the listing.
 */
export function withQuietThreads(conversations: readonly Conversation[], listings: readonly Listing[], unreadOf: (t: Listing) => boolean = (t) => t.unreadReplies > 0): Conversation[] {
    const held = new Set(conversations.map((c) => c.key))
    const quiet: Conversation[] = []
    for (const t of listings) {
        const key = threadKey(t.spaceId, t.root.id)
        if (held.has(key)) continue
        const unread = unreadOf(t)
        quiet.push({
            key,
            kind: 'thread',
            spaceId: t.spaceId,
            spaceKind: t.spaceKind,
            spaceName: t.spaceName,
            rootMessageId: t.root.id,
            listing: t,
            messages: [],
            reactions: [],
            at: t.lastActivityAt,
            unread,
            unreadMessages: unread ? t.unreadReplies : 0,
            // Harbor's `needs_you` also covers plain unread replies, which is the Unread pill's
            // job: here it is a mention you haven't read, or an agent waiting with nothing unread.
            filing: t.unreadMentions > 0 || (t.status === 'needs_you' && t.unreadReplies === 0) ? 'needs_you' : t.status === 'working' ? 'agents' : 'fyi',
            working: t.status === 'working',
            replied: false,
        })
    }
    return [...conversations, ...quiet].sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0))
}

/** Everyone in a conversation: a thread's starter and repliers, else whoever wrote or reacted in what Activity holds. */
export function conversationPeople(c: Conversation): string[] {
    const root = c.listing?.root
    return [...new Set([...(root ? [root.author.memberId, ...root.replyAuthors] : []), ...[...c.messages, ...c.reactions].flatMap((i) => i.actors.map((a) => a.memberId))])]
}

/** One line of a conversation opened in place: a message, or an agent's earlier updates folded behind its last. */
export type PeekLine =
    | { kind: 'message'; item: Item }
    | { kind: 'fold'; key: string; items: Item[] }

/**
 * The messages a row shows when opened in place, oldest first: what the
 * reader hasn't read, else the newest few. An agent that posted several in a
 * row was reporting as it worked ("On it", "Found it", then the result), so
 * its run folds to the last one with the rest one click away.
 */
export function peekLines(c: Conversation, isAgent?: (memberId: string) => boolean, max = 8): PeekLine[] {
    const unread = c.messages.filter((i) => i.unread)
    const shown = (unread.length > 0 ? unread : c.messages).slice(0, max).reverse()
    const out: PeekLine[] = []
    let run: Item[] = []
    const flush = () => {
        if (run.length === 0) return
        const last = run[run.length - 1]!
        if (run.length > 1) out.push({ kind: 'fold', key: `fold:${last.id}`, items: run.slice(0, -1) })
        out.push({ kind: 'message', item: last })
        run = []
    }
    for (const item of shown) {
        const agent = byAgent(item, isAgent)
        const sameRun = agent && run.length > 0 && run[0]!.message.author.memberId === item.message.author.memberId
        if (!sameRun) flush()
        if (agent) run.push(item)
        else out.push({ kind: 'message', item })
    }
    flush()
    return out
}

/** How many of the conversations are filed under each tab. */
export function filingCounts(conversations: readonly Conversation[]): Record<ConversationFiling, number> {
    const counts: Record<ConversationFiling, number> = { needs_you: 0, agents: 0, fyi: 0 }
    for (const c of conversations) counts[c.filing] += 1
    return counts
}

type Names = ReadonlyMap<string, string>

/** What a conversation's row is headed with: its name, where it is, and a thread's kind when it has one. */
export function conversationHeading(c: Conversation, names: Names, spaceNames: Names): { title: string; where: string; kind?: 'Discussion' | 'Session' | 'Huddle' } {
    const dm = spaceNames.get(c.spaceId)
    if (c.kind === 'direct') return { title: dm ?? t('direct.fallbackName'), where: dm ? t('direct.fallbackName') : '' }
    if (c.kind === 'message') return { title: `#${c.spaceName}`, where: '' }
    const where = c.spaceKind === 'direct' ? (dm ? t('activityConv.dmWith', { name: dm }) : t('direct.fallbackName')) : `#${c.spaceName}`
    const root = c.listing?.root ?? [...c.messages, ...c.reactions].find((i) => i.message.id === c.rootMessageId)?.message
    // A thread the reader holds nothing of (not theirs on the Threads page, its
    // root not on this page) has no name to show: say what it is, never guess.
    // Mentions are named before the first line is cut to length: a token is far
    // longer than the name it shows, and cut first it took most of the title.
    const title = c.listing?.topic?.title ?? root?.session?.title
        ?? (root ? threadLabelOf(resolveMentions(root.body, names, spaceNames), 120) : t('activityConv.threadFallback'))
    const kind = c.listing?.topic ? 'Discussion' as const
        : root?.session ? (isHuddleSession(root.session) ? 'Huddle' as const : 'Session' as const)
            : undefined
    return { title, where, ...(kind ? { kind } : {}) }
}

const distinctActors = (items: readonly Item[]): Item['actors'] => {
    const seen = new Set<string>()
    const out: Item['actors'] = []
    for (const item of items) for (const actor of item.actors) {
        const id = `${actor.memberId}/${actor.actingMode}`
        if (!seen.has(id)) { seen.add(id); out.push(actor) }
    }
    return out
}

/** Whose faces a row shows: who wrote what the reader hasn't read, else who wrote at all, else who reacted. */
export function conversationActors(c: Conversation): Item['actors'] {
    const unread = c.messages.filter((i) => i.unread)
    if (c.messages.length === 0 && c.reactions.length === 0) return conversationPeople(c).map((memberId) => ({ memberId, actingMode: 'direct' as const }))
    return distinctActors(unread.length > 0 ? unread : c.messages.length > 0 ? c.messages : c.reactions)
}

/**
 * The line under a row's title, as phrases: how much is new and from whom
 * (`strong` is the count), who named the reader, who reacted, and how long
 * the thread is.
 */
export function conversationSummary(c: Conversation, names: Names): Array<{ strong?: string; text: string }> {
    const out: Array<{ strong?: string; text: string }> = []
    if (c.messages.length === 0 && c.reactions.length === 0) {
        // A quiet thread: how long it is, and how much of it the reader hasn't read.
        const total = c.listing?.root.replyCount ?? 0
        if (c.unreadMessages > 0) out.push({ strong: c.unreadMessages === 1 ? t('activityConv.newReplyOne') : t('activityConv.newRepliesMany', { count: c.unreadMessages }), text: '' })
        if (total > c.unreadMessages || out.length === 0) out.push({ text: c.unreadMessages > 0 ? t('activityConv.totalInAll', { count: total }) : total === 1 ? t('activityConv.replyOne') : t('activityConv.repliesMany', { count: total }) })
        return out
    }
    const unread = c.messages.filter((i) => i.unread)
    const counted = unread.length > 0 ? unread : c.messages
    const replies = counted.filter((i) => i.message.id !== c.rootMessageId)
    const mention = counted.find((i) => i.kind === 'mention')
    const here = counted.find((i) => i.kind === 'here')
    if (c.kind === 'direct') {
        // A DM's row is headed with who wrote, so the count stands alone.
        if (unread.length > 0) out.push({ strong: unread.length === 1 ? t('activityConv.newMessageOne') : t('activityConv.newMessagesMany', { count: unread.length }), text: '' })
    } else if (replies.length > 0) {
        const who = actorLabel(distinctActors(replies), names)
        if (unread.length > 0) out.push({ strong: replies.length === 1 ? t('activityConv.newReplyOne') : t('activityConv.newRepliesMany', { count: replies.length }), text: t('activityConv.fromWho', { who }) })
        // Read, and a mention among them: "mentioned you" below says who and why.
        else if (!mention) out.push({ text: t('activityConv.whoReplied', { who }) })
    }
    if (mention) out.push({ text: t('activityConv.whoMentionedYou', { who: actorLabel(mention.actors, names) }) })
    else if (here && replies.length === 0) out.push({ text: t('activityConv.whoNotifiedEveryone', { who: actorLabel(here.actors, names) }) })
    for (const r of c.reactions.slice(0, 2)) out.push({ text: t('activityConv.reactedOnYourMessage', { emoji: r.emoji ?? '', who: actorLabel(r.actors, names) }).trim() })
    const total = c.listing?.root.replyCount ?? 0
    if (c.kind === 'thread' && total > replies.length) out.push({ text: t('activityConv.totalInAll', { count: total }) })
    return out
}

/**
 * The row's excerpt: the newest message and who wrote it, or the reader's own
 * message when all that happened is a reaction. A quiet thread shows how it
 * began when it is named for something else (a topic, a session), and nothing
 * when its title is already its first line.
 */
export function conversationExcerpt(c: Conversation, names: Names, spaceNames: Names): { who: string; text: string } | null {
    const newest = c.messages[0]
    const item = newest ?? c.reactions[0]
    if (!item) {
        const root = c.listing?.root
        if (!root || !(c.listing?.topic || root.session)) return null
        return { who: names.get(root.author.memberId) ?? '', text: excerptOf(root.summary ?? root.body, names, spaceNames, 240) }
    }
    const text = excerptOf(item.message.summary ?? item.message.body, names, spaceNames, 240)
    if (!newest) return { who: t('common.you'), text }
    // A DM's row is already headed with the person's name.
    return { who: c.kind === 'direct' ? '' : actorLabel(newest.actors, names), text }
}
