import { describe, expect, it } from 'vitest';
import type { Member, Space, UnreadSnapshot } from '@rowboat/spaces-protocol';

import { sidebarAgents } from './sidebar-agents';

const ME = 'me';
const agent = (id: string, extra: Partial<Member> = {}) => ({ id, displayName: id, kind: 'agent', ...extra }) as unknown as Member;
const dm = (id: string, other: string) => ({ id, name: id, kind: 'direct', participants: [ME, other] }) as unknown as Space;
const names = (list: { member: Member }[]) => list.map((a) => a.member.id);

describe('sidebarAgents', () => {
  it('ranks unread, then DMs you have, then by name', () => {
    const rosters = new Map([['s1', [agent('zed'), agent('amy'), agent('bob'), agent('cal')]]]);
    const spaces = [dm('d-bob', 'bob'), dm('d-zed', 'zed')];
    const snapshot = { spaces: [{ spaceId: 'd-zed', unreadRoots: 2, unreadMentions: 0, threads: [] }] } as unknown as UnreadSnapshot;
    const out = sidebarAgents(rosters, spaces, snapshot, ME);
    expect(names(out)).toEqual(['zed', 'bob', 'amy', 'cal']);
    expect(out[0]).toMatchObject({ unread: 2, dm: { id: 'd-zed' } });
  });

  it('leaves out people, others’ personal agents and departed agents; keeps your own', () => {
    const rosters = new Map([
      ['s1', [agent('mine', { personal: true, ownerId: ME }), agent('theirs', { personal: true, ownerId: 'x' }), agent('gone', { deactivatedAt: '2026-01-01T00:00:00Z' })]],
      ['s2', [{ id: 'p', displayName: 'p', kind: 'human' } as unknown as Member]],
    ]);
    expect(names(sidebarAgents(rosters, [], null, ME))).toEqual(['mine']);
  });

  it('shows a few, each once', () => {
    const list = Array.from({ length: 8 }, (_, i) => agent(`a${i}`));
    const rosters = new Map([['s1', list], ['s2', list]]);
    expect(sidebarAgents(rosters, [], null, ME, 5)).toHaveLength(5);
  });
});
