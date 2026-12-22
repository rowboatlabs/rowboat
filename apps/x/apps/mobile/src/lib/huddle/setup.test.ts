import { describe, expect, it, vi } from 'vitest';
import type { Member } from '@rowboat/spaces-protocol';

vi.mock('@/lib/spaces/profiles', () => ({
  memberLabel: (m: { displayName: string }) => m.displayName,
  isDeparted: (m: { removedAt?: string }) => !!m.removedAt,
}));

import { MAX_ROOM } from '@x/spaces-client/dist/huddle-room.js';

import { GROUP_ID, MANAGER_ID, groupCall, groupChoices, huddleSetup, toggleGroupMember } from './setup';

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

// A group huddle (2026-12-22, #1798; the desktop's since #1724): two to five agents, yours and channel
// agents, not the manager, as one call with everyone's briefing.
describe('a group', () => {
  const members = [
    member({ id: 'me', displayName: 'Gagan', kind: 'human', avatarUrl: 'https://x/me.png' }),
    member({ id: 'atlas', displayName: 'Atlas', ownerId: 'me', agentKind: 'claude-code', agentConnection: 'replicas', title: 'Reviews PRs' }),
    member({ id: 'nova', displayName: 'Nova', ownerId: 'me', agentKind: 'codex', agentConnection: 'replicas' }),
    member({ id: 'chan', displayName: 'Helper', ownerId: 'ana', agentKind: 'hermes', agentConnection: 'maritime' }),
    member({ id: 'ana', displayName: 'Ana', kind: 'human' }),
  ];
  const setup = huddleSetup({ members, roots: [], spaceApps: [], spaceName: 'general', selfMemberId: 'me' });

  it('knows the person, for their tile', () => {
    expect(setup.self).toEqual({ id: 'me', name: 'Gagan', avatarUrl: 'https://x/me.png' });
  });

  it('is made of your agents and channel agents, never the manager', () => {
    expect(setup.mine[0]!.id).toBe(MANAGER_ID);
    expect(groupChoices(setup).map((a) => a.id)).toEqual(['atlas', 'nova', 'chan']);
  });

  it('picks in order, takes one back out, and holds no more than a room', () => {
    let picked: string[] = [];
    for (const id of ['nova', 'atlas', 'chan']) picked = toggleGroupMember(picked, id, MAX_ROOM);
    expect(picked).toEqual(['nova', 'atlas', 'chan']);
    expect(toggleGroupMember(picked, 'atlas', MAX_ROOM)).toEqual(['nova', 'chan']);
    expect(toggleGroupMember(['a', 'b', 'c', 'd', 'e'], 'f', MAX_ROOM)).toEqual(['a', 'b', 'c', 'd', 'e']);
  });

  it('needs two to make a call, and makes one call named for them all', () => {
    const choices = groupChoices(setup);
    expect(groupCall(choices.slice(0, 1), 'general')).toBeNull();
    // The manager can't slip in as one of two.
    expect(groupCall([setup.mine[0]!, choices[0]!], 'general')).toBeNull();
    const call = groupCall(choices, 'general')!;
    expect(call.agent.id).toBe(GROUP_ID);
    expect(call.agent.name).toBe('Atlas, Nova and Helper');
    expect(call.agent.briefing).toContain('On this call: Atlas, Nova and Helper');
    expect(call.agent.briefing).toContain('## Helper (Ana\'s)');
    expect(call.team.map((m) => [m.id, m.mine ?? false])).toEqual([['atlas', true], ['nova', true], ['chan', false]]);
  });
});
