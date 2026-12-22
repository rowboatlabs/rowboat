import { describe, expect, it, vi } from 'vitest';
import type { Member } from '@rowboat/spaces-protocol';

vi.mock('@/lib/spaces/profiles', () => ({
  memberLabel: (m: { displayName: string }) => m.displayName,
  isDeparted: (m: { removedAt?: string }) => !!m.removedAt,
}));

import { MANAGER_ID, huddleSetup } from './setup';

// Who the phone offers to huddle with (2026-12-12): the desktop's picker, from the shared briefing.

const member = (over: Partial<Member> & { id: string; displayName: string }) => ({ kind: 'agent', ...over }) as Member;

describe('huddleSetup', () => {
  const members = [
    member({ id: 'me', displayName: 'Gagan', kind: 'human' }),
    member({ id: 'atlas', displayName: 'Atlas', ownerId: 'me', agentKind: 'claude-code', agentConnection: 'replicas', title: 'Reviews PRs' }),
    member({ id: 'local', displayName: 'Laptop', ownerId: 'me', agentKind: 'codex', agentConnection: 'local' }),
    member({ id: 'chan', displayName: 'Helper', ownerId: 'ana', agentKind: 'hermes', agentConnection: 'maritime' }),
    member({ id: 'ana', displayName: 'Ana', kind: 'human' }),
    member({ id: 'mine-gone', displayName: 'Old', ownerId: 'me', removedAt: '2026-12-01T00:00:00Z' }),
  ];

  it('offers the manager first, then your agents, and others’ channel agents under Shared', () => {
    const setup = huddleSetup({ members, roots: [], spaceApps: [], spaceName: 'general', selfMemberId: 'me' });
    expect(setup.mine.map((a) => a.id)).toEqual([MANAGER_ID, 'atlas', 'local']);
    expect(setup.shared.map((a) => [a.id, a.owner])).toEqual([['chan', 'Ana']]);
    // The manager's team is cloud agents only, yours first.
    expect(setup.mine[0]!.team?.map((m) => m.id)).toEqual(['atlas', 'chan']);
    expect(setup.mine[1]!.briefing).toContain('Who you are: Atlas, Reviews PRs.');
    expect(setup.mine[1]!.briefing).toContain('You are Claude Code.');
    // The voice is told which space the call is in (2026-12-19), so what it starts goes there.
    expect(setup.mine[1]!.briefing).toContain('the Space "general"');
    expect(setup.mine[0]!.briefing).toContain('the Space "general"');
    expect(setup.keyterms).toEqual(expect.arrayContaining(['Atlas', 'Rowboat', 'general', 'Gagan']));
  });

  it('offers no manager when there is no team to manage', () => {
    const setup = huddleSetup({ members: members.filter((m) => m.id !== 'atlas' && m.id !== 'chan'), roots: [], spaceApps: [], spaceName: 'general', selfMemberId: 'me' });
    expect(setup.mine.map((a) => a.id)).toEqual(['local']);
  });
});
