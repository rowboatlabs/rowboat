import { beforeEach, describe, expect, it } from 'vitest';

import { byFollow, followStateOf, noteFollowState, noteUnfollowedSnapshot, resetFollowStore } from './follow';

describe('follow state', () => {
  beforeEach(() => resetFollowStore());

  it('reads an older org’s bell as notify or followed', () => {
    expect(followStateOf({ following: true })).toBe('notify');
    expect(followStateOf({ following: false })).toBe('followed');
    expect(followStateOf({ following: false, state: 'unfollowed' })).toBe('unfollowed');
  });

  it('splits Active and Unfollowed by the set', () => {
    const rows = [{ rootMessageId: 'a' }, { rootMessageId: 'b' }];
    const set = new Set(['b']);
    expect(byFollow(rows, set, false).map((r) => r.rootMessageId)).toEqual(['a']);
    expect(byFollow(rows, set, true).map((r) => r.rootMessageId)).toEqual(['b']);
  });

  it('accepts the snapshot and this phone’s changes without error', () => {
    noteUnfollowedSnapshot('org', { spaces: [{ spaceId: 'S', unfollowed: ['r1'] } as never] });
    noteFollowState('org', 'S', 'r1', 'notify');
    noteFollowState('org', 'S', 'r2', 'unfollowed');
  });
});
