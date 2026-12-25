import { useMemo, useState } from 'react'
import type { spaces } from '@x/shared'
import { messageUrl } from '@x/shared/dist/spaces.js'
import { invokeSpace } from '@/lib/spaces-invoke'
import { copySpacesLink } from '@/lib/spaces-copy-link'
import { applyReaction } from '@/lib/spaces-conventions'
import { applyPollVote, myPollVotes } from '@/lib/spaces-poll'
import { resolveMentions } from '@/lib/spaces-presentation'
import { quoteMarkdown } from '@/lib/spaces-quote-selection'
import { toggleSaved, useSaved } from '@/lib/spaces-saved'
import type { ConfirmOptions } from '@/components/kit/confirm-dialog'
import { toast } from '@/components/kit/toast'
import * as analytics from '@/lib/analytics'

// One conversation's message actions (2026-12-12, "structure" in rowboat): the
// stream (general-stream.tsx) and a thread (thread-pane.tsx) each defined
// react, edit, delete, quote-reply, save, forward and the poll's vote, unvote
// and end, and the copies drifted: a thread's root could not be reacted to,
// edited or deleted. Both panes take them from here.
//
// Every change is optimistic: the message's new state shows at once (`apply`),
// the org's answer replaces it right behind, and a failure puts the old state
// back. `apply` is the pane's own: the stream's store, or a thread's list and
// its root.

export function useMessageActions({ org, spaceId, memberNames, spaceNames, apply, confirm, seed }: {
    org: { id: string; memberId: string; address: string }
    spaceId: string
    memberNames: ReadonlyMap<string, string>
    spaceNames: ReadonlyMap<string, string>
    /** Put a message's new state where this pane keeps it. */
    apply: (message: spaces.Message) => void
    /** The pane's confirm (kit/use-confirm), for delete and end-poll. */
    confirm: (options: ConfirmOptions) => Promise<boolean>
    /** Seed the pane's composer: quote-reply. `block` adds it after a draft in progress, as its own paragraphs (2026-12-25). */
    seed: (text: string, block?: boolean) => void
}) {
    const toggleReaction = async (message: spaces.Message, emoji: string) => {
        const mine = (message.reactions ?? []).find((g) => g.emoji === emoji)?.memberIds.includes(org.memberId)
        const action = mine ? 'remove' : 'add'
        apply({ ...message, reactions: applyReaction(message.reactions, { emoji, memberId: org.memberId, action: action === 'add' ? 'added' : 'removed' }) })
        try {
            const { message: updated } = await invokeSpace('spaces:reactToMessage', { orgId: org.id, spaceId, messageId: message.id, emoji, action })
            apply(updated)
            analytics.spacesReactionToggled({ action })
        } catch (err) {
            apply(message)
            toast.error(err instanceof Error ? err.message : 'Could not react')
        }
    }

    const editMessage = async (message: spaces.Message, body: string) => {
        apply({ ...message, body, editedAt: new Date().toISOString() })
        try {
            const { message: updated } = await invokeSpace('spaces:editMessage', { orgId: org.id, spaceId, messageId: message.id, body })
            apply(updated)
        } catch (err) {
            apply(message)
            toast.error(err instanceof Error ? err.message : 'Could not edit')
        }
    }

    const deleteMessage = async (message: spaces.Message) => {
        if (!(await confirm({ title: 'Delete this message?', description: 'It is removed for everyone, and it cannot be brought back.', confirmLabel: 'Delete', destructive: true }))) return
        try {
            const { message: deleted } = await invokeSpace('spaces:deleteMessage', { orgId: org.id, spaceId, messageId: message.id })
            apply(deleted)
            analytics.spacesMessageDeleted()
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not delete')
        }
    }

    // Poll votes: multiselect submits one toggle per picked answer; the last response wins the fold.
    const vote = async (message: spaces.Message, answerIds: number[], action: 'add' | 'remove') => {
        if (!message.poll || answerIds.length === 0) return
        let optimistic = message.poll
        for (const answerId of answerIds) optimistic = applyPollVote(optimistic, { answerId, memberId: org.memberId, action: action === 'add' ? 'added' : 'removed' })
        apply({ ...message, poll: optimistic })
        try {
            let updated: spaces.Message | undefined
            for (const answerId of answerIds) {
                updated = (await invokeSpace('spaces:votePoll', { orgId: org.id, spaceId, messageId: message.id, answerId, action })).message
            }
            if (updated) apply(updated)
        } catch (err) {
            apply(message)
            toast.error(err instanceof Error ? err.message : action === 'add' ? 'Could not vote' : 'Could not remove the vote')
        }
    }
    const votePoll = (message: spaces.Message, answerIds: number[]) => vote(message, answerIds, 'add')
    const removePollVote = (message: spaces.Message) => vote(message, message.poll ? myPollVotes(message.poll, org.memberId) : [], 'remove')

    const endPoll = async (message: spaces.Message) => {
        if (!(await confirm({ title: 'End this poll?', description: 'Voting stops now, and the results are final.', confirmLabel: 'End poll' }))) return
        try {
            apply((await invokeSpace('spaces:endPoll', { orgId: org.id, spaceId, messageId: message.id })).message)
        } catch (err) {
            toast.error(err instanceof Error ? err.message : 'Could not end the poll')
        }
    }

    // Quote-reply (the Discord gesture): the quoted copy seeds the composer, plain
    // markdown on the wire. Image embeds drop (a quote is text); names, not wire ids.
    // `snippet`: the text selected inside the message (2026-12-25); empty quotes it whole.
    const quoteReply = (message: spaces.Message, snippet?: string) => {
        const name = message.author.slack?.name ?? memberNames.get(message.author.memberId) ?? message.author.memberId
        const text = snippet?.trim() || resolveMentions(message.body, memberNames, spaceNames).replace(/!\[[^\]]*\]\([^)]*\)/g, '').trim()
        if (!text) return
        seed(quoteMarkdown(text, name), true)
    }

    // Saved-for-later is personal and local; the row's menu label needs to know which messages are in it.
    const savedList = useSaved(org.id, spaceId)
    const savedIds = useMemo(() => new Set(savedList.map((s) => s.messageId)), [savedList])
    const toggleSave = (message: spaces.Message) => {
        const nowSaved = toggleSaved(org.id, spaceId, message)
        toast.success(nowSaved ? 'Saved for later' : 'Removed from saved')
    }

    /** The message being forwarded: non-null renders the destination dialog. */
    const [forwarding, setForwarding] = useState<spaces.Message | null>(null)

    /** The MessageRow handlers every pane gives a message. */
    const rowProps = (message: spaces.Message) => ({
        onCopyLink: (m: spaces.Message) => void copySpacesLink(messageUrl(org.address, spaceId, m.id)),
        onReact: (m: spaces.Message, emoji: string) => void toggleReaction(m, emoji),
        onDelete: (m: spaces.Message) => void deleteMessage(m),
        onEdit: (m: spaces.Message, body: string) => void editMessage(m, body),
        onQuoteReply: quoteReply,
        onForward: setForwarding,
        onToggleSave: toggleSave,
        saved: savedIds.has(message.id),
        onVotePoll: (m: spaces.Message, answerIds: number[]) => void votePoll(m, answerIds),
        onRemovePollVote: (m: spaces.Message) => void removePollVote(m),
        onEndPoll: (m: spaces.Message) => void endPoll(m),
    })

    return { toggleReaction, editMessage, deleteMessage, votePoll, removePollVote, endPoll, quoteReply, toggleSave, forwarding, setForwarding, rowProps }
}
