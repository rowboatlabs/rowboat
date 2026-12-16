import { describe, expect, it } from 'vitest';
import type { UnreadSnapshot } from '@rowboat/spaces-protocol';

import { orgBadge } from './org-badge';

const space = (spaceId: string, unreadRoots: number, unreadMentions: number, replies: [number, number][] = []) => ({
  spaceId,
  unreadRoots,
  unreadMentions,
  threads: replies.map(([unreadReplies, mentions], i) => ({ rootMessageId: `r${i}`, readOffset: 0, lastReplyOffset: 1, unreadReplies, unreadMentions: mentions })),
});

describe('orgBadge', () => {
  it('sums the org: everything unread, and what is for you', () => {
    const snapshot = { spaces: [space('a', 3, 1, [[2, 1]]), space('b', 4, 0)] } as unknown as UnreadSnapshot;
    expect(orgBadge(snapshot, new Set())).toEqual({ unread: 9, forYou: 2 });
  });

  it('counts every message in a DM as for you', () => {
    const snapshot = { spaces: [space('dm', 2, 0, [[1, 0]]), space('b', 4, 0)] } as unknown as UnreadSnapshot;
    expect(orgBadge(snapshot, new Set(['dm']))).toEqual({ unread: 7, forYou: 3 });
  });

  it('is nothing before the org is read', () => {
    expect(orgBadge(null, new Set())).toEqual({ unread: 0, forYou: 0 });
  });
});
