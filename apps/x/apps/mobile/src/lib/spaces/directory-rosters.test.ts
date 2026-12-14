import { describe, expect, it } from 'vitest';
import type { Member } from '@rowboat/spaces-protocol';

import { directRoster, dmTalkKeys } from './directory-rosters';

const member = (id: string, over: Partial<Member> = {}) => ({ id, displayName: id, role: 'member', kind: 'human', ...over }) as Member;
const ann = member('ann');
const bo = member('bo', { deactivatedAt: '2026-11-01T00:00:00.000Z' });
const byId = new Map([ann, bo].map((m) => [m.id, m]));

describe('directRoster', () => {
  it('names a DM’s members, and your own notes’ one', () => {
    expect(directRoster({ kind: 'direct', participants: ['ann', 'bo'] }, byId)).toEqual([ann, bo]);
    expect(directRoster({ kind: 'direct', participants: ['ann'] }, byId)).toEqual([ann]);
  });

  it('leaves to the server a shared space, and a DM with someone the roster lacks', () => {
    expect(directRoster({ kind: 'shared' }, byId)).toBeNull();
    expect(directRoster({ kind: 'direct', participants: ['ann', 'cy'] }, byId)).toBeNull();
    expect(directRoster({ kind: 'direct', participants: ['ann', 'bo'] }, new Map())).toBeNull();
  });
});

describe('dmTalkKeys', () => {
  it('asks only about two-person DMs with a deleted account', () => {
    const spaces = [
      { id: 'general', kind: 'shared' as const },
      { id: 'me', kind: 'direct' as const, participants: ['ann'] },
      { id: 'dm', kind: 'direct' as const, participants: ['ann', 'bo'] },
    ];
    const rosters = new Map([['general', [ann, bo]], ['me', [ann]], ['dm', [ann, bo]]]);
    expect(dmTalkKeys(spaces, rosters)).toEqual([{ key: 'dm:2026-11-01T00:00:00.000Z', spaceId: 'dm', memberId: 'bo' }]);
  });
});
