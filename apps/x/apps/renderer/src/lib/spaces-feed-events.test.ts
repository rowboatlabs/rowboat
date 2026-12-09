import { describe, expect, it } from 'vitest'
import type { spaces } from '@x/shared'
import { applyFeedEvent, type SpaceEvent } from './spaces-feed-events'

// The feed folds replies and topic rows in place and refetches only what it
// cannot patch (2026-12-08). Order must match Harbor's listTopics.

const by = { memberId: 'm1', actingMode: 'direct' } as spaces.Message['author']

function message(id: string, offset: number, postedAt: string, extra: Partial<spaces.Message> = {}): spaces.Message {
    return {
        id, spaceId: 's', offset, postedAt, body: 'x', author: by,
        replyCount: 0, replyAuthors: [], reactions: [], mentions: [], mentionsHere: false, mentionsRowboat: false,
        ...extra,
    } as spaces.Message
}

function listing(id: string, root: spaces.Message, extra: Partial<spaces.TopicListing> = {}): spaces.TopicListing {
    return {
        id, spaceId: 's', rootMessageId: root.id, title: id, createdBy: by, createdAt: root.postedAt, archived: false,
        rootMessage: root, lastActivityAt: root.lastReplyAt ?? root.postedAt, ...extra,
    } as spaces.TopicListing
}

const older = listing('t-old', message('r1', 1, '2026-12-01T00:00:00.000Z'))
const newer = listing('t-new', message('r2', 2, '2026-12-02T00:00:00.000Z', { replyCount: 1, replyAuthors: ['m1'], lastReplyAt: '2026-12-02T00:00:00.000Z', lastReplyOffset: 3 }))
const rail = [newer, older]

const reply = (root: string, offset: number, postedAt: string, author = 'm2') =>
    ({ type: 'message', message: message(`re${offset}`, offset, postedAt, { threadRoot: root, author: { memberId: author, actingMode: 'direct' } }) }) as SpaceEvent

describe('applyFeedEvent', () => {
    it('a reply in a topic bumps its root and moves it to the top, with no fetch', () => {
        const { topics, refetch } = applyFeedEvent(rail, reply('r1', 10, '2026-12-03T00:00:00.000Z'))
        expect(refetch).toEqual([])
        expect(topics!.map((t) => t.id)).toEqual(['t-old', 't-new'])
        expect(topics![0]!.lastActivityAt).toBe('2026-12-03T00:00:00.000Z')
        expect(topics![0]!.rootMessage).toMatchObject({ replyCount: 1, lastReplyOffset: 10, replyAuthors: ['m2'] })
    })

    it('a replayed reply is not counted twice', () => {
        expect(applyFeedEvent(rail, reply('r2', 3, '2026-12-02T00:00:00.000Z'))).toEqual({ topics: null, refetch: [] })
    })

    it('a reply in a plain thread or a new root leaves the rail alone', () => {
        expect(applyFeedEvent(rail, reply('elsewhere', 11, '2026-12-03T00:00:00.000Z'))).toEqual({ topics: null, refetch: [] })
        expect(applyFeedEvent(rail, { type: 'message', message: message('r9', 12, '2026-12-03T00:00:00.000Z') } as SpaceEvent).topics).toBeNull()
    })

    it('a known topic row is replaced whole, keeping its root and activity; a new one is fetched', () => {
        const retitled = { ...older, title: 'renamed', documentAssetId: undefined } as spaces.Topic
        const known = applyFeedEvent(rail, { type: 'topic', topic: retitled, action: 'retitled', by } as SpaceEvent)
        expect(known.refetch).toEqual([])
        expect(known.topics![1]).toMatchObject({ title: 'renamed', rootMessage: older.rootMessage, lastActivityAt: older.lastActivityAt })
        const created = applyFeedEvent(rail, { type: 'topic', topic: { ...retitled, id: 't-3' }, action: 'created', by } as SpaceEvent)
        expect(created).toEqual({ topics: null, refetch: ['topics'] })
    })

    it('topic_removed drops the row', () => {
        const { topics } = applyFeedEvent(rail, { type: 'topic_removed', removal: { spaceId: 's', topicId: 't-new', rootMessageId: 'r2' } } as SpaceEvent)
        expect(topics!.map((t) => t.id)).toEqual(['t-old'])
    })

    it('what lands on a topic root refetches the topics; elsewhere, nothing', () => {
        const react = (messageId: string) => ({ type: 'reaction', action: 'added', reaction: { messageId, emoji: '👍', by } }) as SpaceEvent
        expect(applyFeedEvent(rail, react('r1'))).toEqual({ topics: null, refetch: ['topics'] })
        expect(applyFeedEvent(rail, react('other'))).toEqual({ topics: null, refetch: [] })
        const deleteReply = { type: 'message_deleted', deletion: { spaceId: 's', messageId: 're3', threadRoot: 'r2', by, at: '2026-12-03T00:00:00.000Z' } } as SpaceEvent
        expect(applyFeedEvent(rail, deleteReply).refetch).toEqual(['topics'])
    })

    it('a file change refetches only the history', () => {
        expect(applyFeedEvent(rail, { type: 'change', changeSet: {} } as SpaceEvent)).toEqual({ topics: null, refetch: ['history'] })
    })
})
