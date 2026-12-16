import { describe, expect, it } from 'vitest';
import type { Space, UnreadSnapshot } from '@rowboat/spaces-protocol';

import { jumpList } from './jump-list';

const sp = (id: string, kind: 'shared' | 'direct' = 'shared') => ({ id, name: id, kind }) as unknown as Space;
const u = (spaceId: string, unreadRoots: number, unreadMentions = 0) => ({ spaceId, unreadRoots, unreadMentions, threads: [] });
const ids = (list: { space: Space }[]) => list.map((i) => i.space.id);

describe('jumpList', () => {
  it('puts what is for you first, then the most unread, then quiet spaces in order', () => {
    const spaces = [sp('a'), sp('b'), sp('c'), sp('d'), sp('dm', 'direct')];
    const snapshot = { spaces: [u('b', 5), u('c', 1, 1), u('dm', 2)] } as unknown as UnreadSnapshot;
    expect(ids(jumpList(spaces, snapshot))).toEqual(['dm', 'c', 'b', 'a', 'd']);
  });

  it('leaves out quiet DMs', () => {
    expect(ids(jumpList([sp('a'), sp('dm', 'direct')], null))).toEqual(['a']);
  });

  it('stops at the limit', () => {
    expect(jumpList([sp('a'), sp('b'), sp('c')], null, 2)).toHaveLength(2);
  });

  it('is empty before the org is read', () => {
    expect(jumpList(null, null)).toEqual([]);
  });
});
