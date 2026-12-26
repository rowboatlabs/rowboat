import { describe, expect, it } from 'vitest';
import type { Invocation, Member, Membership, Message, Space } from '@rowboat/spaces-protocol';
import { HarborError } from '../src/errors.js';
import {
  AGENT_HOP_LIMIT,
  canReachMember,
  canSignIn,
  agentsManagedBy,
  canCancelQueuedInvocation,
  canSetOwnAgent,
  canDecideApproval,
  canStopInvocation,
  invocationRefusal,
  canAccessSpace,
  canArchiveSpace,
  canSetSpaceGraph,
  canSetSpaceAgent,
  canRemoveSpaceAgent,
  canSetReportsTo,
  canBeReportedTo,
  canManageConnections,
  canUseConnectionTool,
  canRemoveConnectionMember,
  canDeleteSpace,
  canRemoveFromSpace,
  canRemoveFromOrg,
  canSetRole,
  canSetSpaceVisibility,
  canSetOrgSettings,
  canInvite,
  browsesOrg,
  canSelfJoin,
  canCreateSpace,
  canAddMembers,
  canAddToSpace,
  canUseChart,
  canInviteGuest,
  canSetGuest,
  canAddAgent,
  canReachPersonalAgent,
  canFinishTask,
  canSetTaskReviewer,
  canApplyChart,
  canManagePosition,
  canPlaceAtTop,
  canHoldPosition,
  canDismissChartProposal,
  canChangeChartIn,
  canBeDri,
  canBeAutonomous,
  canHandSecrets,
  canReadSecret,
  canCreateAgentKey,
  canRenameAgent,
  canRevokeAgentKey,
  canDeleteAgent,
  canSetAgentHook,
  canSetAgentPersonal,
  canSetSuperAgent,
  canSuperAgentCreate,
  canSuperAgentDelete,
  canCompleteSetupInChat,
  canDecideSuperAgentRequest,
  canSetAgentProfile,
  canClearAgentHook,
  canReadSpace,
  canJoinSpace,
  canBind,
  canChangeMembership,
  canEditProfile,
  canRenameSpace,
  canWrite,
  canWriteSpace,
  enforce,
  isAuthor,
  canGiveNewSpaceAgent,
  isHomeOf,
} from '../src/policy.js';

// The rules, without a store: policy.ts is pure over loaded facts, so every
// "who may do what" answer is pinned here and the service tests only have to
// prove the service ASKS.

const NOW = '2026-09-21T10:00:00.000Z';
const shared: Space = { id: 'S', name: 'Roadboard', createdAt: NOW, kind: 'shared', visibility: 'private', archived: false, graph: false, isDefault: false };
const direct: Space = { id: 'D', name: 'Direct message', createdAt: NOW, kind: 'direct', visibility: 'private', participants: ['a', 'b'], archived: false, graph: false, isDefault: false };
const membership: Membership = { spaceId: 'S', memberId: 'a', joinedAt: NOW };
const byA = { author: { memberId: 'a', actingMode: 'direct' } } as Message;

describe('policy', () => {
  it('enforce throws the refusal as a HarborError and passes null through', () => {
    expect(() => enforce(null)).not.toThrow();
    expect(() => enforce({ code: 'forbidden', message: 'no' })).toThrow(HarborError);
    try {
      enforce({ code: 'read_only_limit', message: 'paused' });
    } catch (err) {
      expect(err).toMatchObject({ code: 'read_only_limit', status: 403, message: 'paused' });
    }
  });

  it('canAccessSpace: a membership row, nothing else — DMs included', () => {
    expect(canAccessSpace(shared, membership)).toBeNull();
    expect(canAccessSpace(direct, { ...membership, spaceId: 'D' })).toBeNull();
    expect(canAccessSpace(shared, undefined)).toMatchObject({ code: 'forbidden' });
    expect(canAccessSpace(direct, undefined)).toMatchObject({ code: 'forbidden' });
  });

  it('the space graph: an admin of the space turns it on or off; a DM has none (2026-11-12)', () => {
    const adminRow: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    expect(canSetSpaceGraph(adminRow, shared)).toBeNull();
    expect(canSetSpaceGraph(adminRow, { ...shared, archived: true })).toBeNull();
    expect(canSetSpaceGraph({ ...adminRow, role: 'member' }, shared)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceGraph(undefined, shared)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceGraph(adminRow, direct)).toMatchObject({ code: 'invalid_request' });
  });

  it('the space agent: a person who is an org admin turns it on or off; a DM has none; it leaves only by the switch (2026-12-02)', () => {
    const adminRow: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    expect(canSetSpaceAgent(adminRow, shared, true)).toBeNull();
    expect(canSetSpaceAgent(adminRow, { ...shared, archived: true }, false)).toBeNull();
    expect(canSetSpaceAgent(adminRow, { ...shared, archived: true }, true)).toMatchObject({ code: 'invalid_request' });
    expect(canSetSpaceAgent({ ...adminRow, role: 'member' }, shared, true)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceAgent({ ...adminRow, kind: 'agent' }, shared, true)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceAgent(undefined, shared, true)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceAgent(adminRow, direct, true)).toMatchObject({ code: 'invalid_request' });
    const spaceAgent: Member = { id: 's', displayName: 'Eng agent', role: 'member', kind: 'agent', ownerId: 'a', agentKind: 'rowboat', agentConnection: 'builtin' };
    expect(canRemoveSpaceAgent(spaceAgent, { agentId: 's' })).toMatchObject({ code: 'invalid_request' });
    // In a space that is not its own it is removed as any member is (2026-12-19).
    expect(canRemoveSpaceAgent(spaceAgent, { agentId: 'other' })).toBeNull();
    expect(canRemoveSpaceAgent(spaceAgent, {})).toBeNull();
    expect(canRemoveSpaceAgent({ ...spaceAgent, agentKind: 'hermes', agentConnection: 'plugin' }, { agentId: 's' })).toBeNull();
    // It takes no DM, and since 2026-12-19 can be added to another space.
    expect(canReachMember(spaceAgent)).toMatchObject({ code: 'invalid_request' });
    expect(canReachMember(spaceAgent, 'add')).toBeNull();
  });

  it('spaces that report to spaces: an admin in both sets it, and reports go to a team agent there (2026-12-18)', () => {
    const adminRow: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    const other = { ...shared, id: 'other', name: 'Engineering' };
    const here = { spaceId: 'other', memberId: 'a', joinedAt: '2026-12-18T00:00:00.000Z' };
    expect(canSetReportsTo(adminRow, shared, { space: other, membership: here })).toBeNull();
    // Clearing asks nothing of the other space, and is allowed on an archived one.
    expect(canSetReportsTo(adminRow, { ...shared, archived: true })).toBeNull();
    expect(canSetReportsTo({ ...adminRow, role: 'member' }, shared, { space: other, membership: here })).toMatchObject({ code: 'forbidden' });
    expect(canSetReportsTo({ ...adminRow, kind: 'agent' }, shared, { space: other, membership: here })).toMatchObject({ code: 'forbidden' });
    expect(canSetReportsTo(adminRow, shared, { space: other, membership: undefined })).toMatchObject({ code: 'forbidden' });
    expect(canSetReportsTo(adminRow, direct, { space: other, membership: here })).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(adminRow, shared, { space: { ...direct, id: 'dm' }, membership: here })).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(adminRow, shared, { space: shared, membership: here })).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(adminRow, { ...shared, archived: true }, { space: other, membership: here })).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(adminRow, shared, { space: { ...other, archived: true }, membership: here })).toMatchObject({ code: 'invalid_request' });

    const spaceAgent: Member = { id: 's', displayName: 'Socials agent', role: 'member', kind: 'agent', ownerId: 'a', agentKind: 'rowboat', agentConnection: 'builtin' };

    const ada: Member = { id: 'ada', displayName: 'Ada', role: 'member', kind: 'agent', ownerId: 'a' };
    const adaThere = { ...here, memberId: 'ada' };
    expect(canBeReportedTo(ada, 'ada', adaThere, { agentId: 's' })).toBeNull();
    expect(canBeReportedTo(undefined, 'ada', adaThere, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo(adminRow, 'a', here, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo({ ...ada, personal: true }, 'ada', adaThere, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo({ ...ada, deactivatedAt: '2026-12-18' }, 'ada', adaThere, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo(ada, 'ada', undefined, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo(ada, 'ada', { ...adaThere, visitingFrom: 'x' }, {})).toMatchObject({ code: 'invalid_request' });
    expect(canBeReportedTo(spaceAgent, 's', { ...here, memberId: 's' }, { agentId: 's' })).toMatchObject({ code: 'invalid_request' });
  });

  it('space connections: an org admin changes them, a DM has none, and a connection\'s member is nobody\'s to move or ask (2026-11-28)', () => {
    const adminRow: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    expect(canManageConnections(adminRow, shared)).toBeNull();
    expect(canManageConnections({ ...adminRow, role: 'member' }, shared)).toMatchObject({ code: 'forbidden' });
    expect(canManageConnections(undefined, shared)).toMatchObject({ code: 'forbidden' });
    expect(canManageConnections(adminRow, direct)).toMatchObject({ code: 'invalid_request' });
    // A person's Home (2026-12-25; a channel since 2026-12-26) takes what a channel connects once their agent is on, admin or not, and from nobody else. Their notes to self, a DM, take none.
    const home: Space = { ...shared, id: 'H', name: 'Home', home: 'p' };
    const person: Member = { id: 'p', displayName: 'P', role: 'member', kind: 'human', home: true };
    expect(canManageConnections(person, home)).toBeNull();
    expect(canManageConnections({ ...person, home: false }, home)).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('turn on your Rowboat') });
    expect(canManageConnections(adminRow, home)).toMatchObject({ code: 'forbidden' });
    expect(canManageConnections(person, { ...direct, participants: ['p'] })).toMatchObject({ code: 'invalid_request', message: 'a direct message has no connections' });
    expect(canManageConnections(person, { ...direct, participants: ['p', 'q'] })).toMatchObject({ code: 'invalid_request' });
    expect(canManageConnections({ ...person, kind: 'agent' }, home)).toMatchObject({ code: 'forbidden' });

    const connection: Member = { id: 'c', displayName: 'Linear – Eng', role: 'member', kind: 'agent', ownerId: 'a', agentKind: 'connection', agentConnection: 'composio' };
    const hermes: Member = { id: 'h', displayName: 'Hermes', role: 'member', kind: 'agent', ownerId: 'a', agentKind: 'hermes', agentConnection: 'plugin' };
    // Added to no other space and messaged by no one; an ordinary agent is.
    expect(canReachMember(connection)).toMatchObject({ code: 'invalid_request' });
    expect(canReachMember(hermes)).toBeNull();
    // It leaves by disconnecting, never by removal from its space or the org.
    expect(canRemoveConnectionMember(connection)).toMatchObject({ code: 'invalid_request' });
    expect(canRemoveConnectionMember(hermes)).toBeNull();
    expect(canRemoveConnectionMember(undefined)).toBeNull();
    expect(canRemoveFromOrg(adminRow, connection)).toMatchObject({ code: 'invalid_request' });
    // Its tools: the admin's setting decides for every member alike; a tool not marked read-only is a write (2026-12-01).
    const reads = { readOnly: true };
    const writes = { readOnly: false };
    expect(canUseConnectionTool('off', undefined, 'Linear – Eng')).toMatchObject({ code: 'forbidden' });
    expect(canUseConnectionTool('off', reads, 'Linear – Eng')).toMatchObject({ code: 'forbidden' });
    expect(canUseConnectionTool('read', undefined, 'Linear – Eng')).toBeNull();
    expect(canUseConnectionTool('read', reads, 'Linear – Eng')).toBeNull();
    expect(canUseConnectionTool('read', writes, 'Linear – Eng')).toMatchObject({ code: 'forbidden', message: expect.stringMatching(/read only/) });
    expect(canUseConnectionTool('write', writes, 'Linear – Eng')).toBeNull();
    // A mention of it is refused whoever asks, its owner included.
    expect(invocationRefusal(true, 0, { agent: connection, authorId: 'a' })).toEqual({ reason: 'not_permitted', message: 'Linear – Eng is a connection: it posts updates and takes no requests.' });
    expect(invocationRefusal(true, 0, { agent: hermes, authorId: 'a' })).toBeNull();
  });

  it('open-space reads require org membership; acting still requires space membership', () => {
    const open: Space = { ...shared, visibility: 'open' };
    expect(canReadSpace(open, undefined, true)).toBeNull();
    expect(canReadSpace(open, undefined, false)).toMatchObject({ code: 'forbidden' });
    expect(canReadSpace(shared, undefined, true)).toMatchObject({ code: 'forbidden' });
    expect(canReadSpace({ ...direct, visibility: 'open' }, undefined, true)).toMatchObject({ code: 'forbidden' });
    expect(canReadSpace(shared, membership, true)).toBeNull();
    expect(canAccessSpace(open, undefined)).toEqual({ code: 'forbidden', message: 'join this space to post' });
    expect(canAccessSpace(open, membership)).toBeNull();
    expect(canJoinSpace(open)).toBeNull();
    expect(canJoinSpace(shared)).toMatchObject({ code: 'forbidden' });
    expect(canJoinSpace({ ...direct, visibility: 'open' })).toMatchObject({ code: 'forbidden' });
  });

  it('archive, unarchive and delete: an admin on a shared space; a DM never (2026-10-13/14)', () => {
    const admin = { role: 'admin' } as Member;
    const member = { role: 'member' } as Member;
    expect(canArchiveSpace(admin, shared, 'archive')).toBeNull();
    expect(canArchiveSpace(admin, shared, 'unarchive')).toBeNull();
    expect(canArchiveSpace(member, shared, 'archive')).toMatchObject({ code: 'forbidden' });
    expect(canArchiveSpace(member, shared, 'unarchive')).toMatchObject({ code: 'forbidden' });
    expect(canArchiveSpace(admin, direct, 'archive')).toMatchObject({ code: 'invalid_request' });
    expect(canDeleteSpace(admin, shared)).toBeNull();
    expect(canDeleteSpace(admin, { ...shared, archived: true })).toBeNull();
    expect(canDeleteSpace(member, shared)).toMatchObject({ code: 'forbidden' });
    expect(canDeleteSpace(admin, direct)).toMatchObject({ code: 'invalid_request' });
    expect(canWriteSpace(shared)).toBeNull();
    expect(canWriteSpace({ ...shared, archived: true })).toMatchObject({ code: 'forbidden' });
    const deleted: Member = { role: 'member', id: 'agent', displayName: 'Deleted', kind: 'agent', ownerId: 'a', deactivatedAt: NOW };
    expect(canWriteSpace(direct, [admin, deleted])).toMatchObject({ code: 'forbidden' });
    expect(canWriteSpace(shared, [deleted])).toBeNull();
    expect(canWriteSpace(direct, [{ ...deleted, deactivatedAt: undefined }])).toBeNull();
    expect(canCreateAgentKey(admin, deleted)).toMatchObject({ code: 'invalid_request' });
  });

  it('admin controls: membership and policy acts are an admin’s, never on a DM (2026-10-19)', () => {
    const admin = { id: 'a', role: 'admin', kind: 'human', displayName: 'A' } as Member;
    const member = { id: 'm', role: 'member', kind: 'human', displayName: 'M' } as Member;
    const agent = { id: 'g', role: 'member', kind: 'agent', displayName: 'G' } as Member;
    const jev = { ...agent, agentConnection: 'builtin' } as Member;

    expect(canRemoveFromSpace(admin, shared, 'm')).toBeNull();
    expect(canRemoveFromSpace(member, shared, 'a')).toMatchObject({ code: 'forbidden' });
    expect(canRemoveFromSpace(admin, shared, 'a')).toMatchObject({ code: 'invalid_request' });
    expect(canRemoveFromSpace(admin, direct, 'm')).toMatchObject({ code: 'invalid_request' });

    expect(canSetSpaceVisibility(admin, shared)).toBeNull();
    expect(canSetSpaceVisibility(member, shared)).toMatchObject({ code: 'forbidden' });
    expect(canSetSpaceVisibility(admin, direct)).toMatchObject({ code: 'invalid_request' });

    expect(canRemoveFromOrg(admin, member)).toBeNull();
    expect(canRemoveFromOrg(admin, agent)).toBeNull();
    expect(canRemoveFromOrg(member, agent)).toMatchObject({ code: 'forbidden' });
    expect(canRemoveFromOrg(admin, admin)).toMatchObject({ code: 'invalid_request' });
    expect(canRemoveFromOrg(admin, jev)).toMatchObject({ code: 'invalid_request' });

    expect(canSetRole(admin, member, 'admin')).toBeNull();
    expect(canSetRole(admin, admin, 'member')).toBeNull(); // the last-admin count is the store's
    expect(canSetRole(member, member, 'admin')).toMatchObject({ code: 'forbidden' });
    expect(canSetRole(admin, agent, 'admin')).toMatchObject({ code: 'invalid_request' });
    expect(canSetRole(admin, { ...member, removedAt: 'x' }, 'admin')).toMatchObject({ code: 'invalid_request' });

    expect(canSetOrgSettings(admin)).toBeNull();
    expect(canSetOrgSettings(member)).toMatchObject({ code: 'forbidden' });
    expect(canInvite(member, 'members')).toBeNull();
    expect(canInvite(member, 'admins')).toMatchObject({ code: 'forbidden' });
    expect(canInvite(admin, 'admins')).toBeNull();

    expect(canSignIn({ ...member, removedAt: 'x' })).toMatchObject({ code: 'not_a_member' });
    expect(canReachMember({ ...member, removedAt: 'x' })).toMatchObject({ code: 'invalid_request' });
  });

  it('guests (spec §4 Guests, 2026-12-10): in their spaces and nowhere else', () => {
    const admin: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    const member: Member = { id: 'm', displayName: 'M', role: 'member', kind: 'human' };
    const guest: Member = { ...member, id: 'g', guest: true };
    const agent: Member = { id: 'bot', displayName: 'Bot', role: 'member', kind: 'agent' };
    const open: Space = { id: 's', name: 'S', createdAt: 'x', kind: 'shared', visibility: 'open', archived: false, graph: false, isDefault: false, autonomous: false };

    expect(browsesOrg(member)).toBe(true);
    expect(browsesOrg(guest)).toBe(false);
    expect(browsesOrg({ ...member, removedAt: 'x' })).toBe(false);
    expect(browsesOrg(undefined)).toBe(false);
    // A guest reads an open space only as a member of it.
    expect(canReadSpace(open, undefined, browsesOrg(guest))).toMatchObject({ code: 'forbidden' });
    expect(canReadSpace(open, { spaceId: 's', memberId: 'g', joinedAt: 'x' }, browsesOrg(guest))).toBeNull();

    for (const rule of [canSelfJoin, canCreateSpace, canAddMembers, canUseChart, canAddAgent]) {
      expect(rule(member)).toBeNull();
      expect(rule(guest)).toMatchObject({ code: 'forbidden' });
    }
    expect(canInvite(guest, 'members')).toMatchObject({ code: 'forbidden' });

    // Slack's rule (2026-12-18): a member adds a guest to a private space, only an admin to an open one.
    const closed: Space = { ...open, visibility: 'private' };
    expect(canAddToSpace(member, closed, guest)).toBeNull();
    expect(canAddToSpace(member, open, guest)).toMatchObject({ code: 'forbidden' });
    expect(canAddToSpace(admin, open, guest)).toBeNull();
    expect(canAddToSpace(member, open, member)).toBeNull();

    expect(canInviteGuest(admin, 1)).toBeNull();
    expect(canInviteGuest(member, 1)).toMatchObject({ code: 'forbidden' });
    expect(canInviteGuest(admin, 0)).toMatchObject({ code: 'invalid_request' });

    expect(canSetGuest(admin, member, true)).toBeNull();
    expect(canSetGuest(admin, guest, false)).toBeNull();
    expect(canSetGuest(member, guest, false)).toMatchObject({ code: 'forbidden' });
    expect(canSetGuest(admin, admin, true)).toMatchObject({ code: 'invalid_request' });
    expect(canSetGuest(admin, agent, true)).toMatchObject({ code: 'invalid_request' });
    expect(canSetGuest(admin, { ...member, removedAt: 'x' }, true)).toMatchObject({ code: 'invalid_request' });
    expect(canSetRole(admin, guest, 'admin')).toMatchObject({ code: 'invalid_request' });
  });

  it('canWrite: read-only orgs refuse writes with read_only_limit', () => {
    expect(canWrite({ readOnly: false })).toBeNull();
    expect(canWrite({ readOnly: true })).toMatchObject({ code: 'read_only_limit' });
  });

  it('canChangeMembership / canRenameSpace: shared spaces allow, direct spaces refuse with a reason', () => {
    expect(canChangeMembership(shared, 'invite')).toBeNull();
    expect(canChangeMembership(shared, 'add')).toBeNull();
    expect(canChangeMembership(shared, 'leave')).toBeNull();
    expect(canRenameSpace(shared)).toBeNull();
    expect(canChangeMembership(direct, 'invite')).toMatchObject({ code: 'invalid_request', message: /nobody can be invited/ });
    expect(canChangeMembership(direct, 'add')).toMatchObject({ code: 'invalid_request', message: /nobody can be added/ });
    expect(canChangeMembership(direct, 'leave')).toMatchObject({ code: 'invalid_request', message: /cannot be left/ });
    expect(canRenameSpace(direct)).toMatchObject({ code: 'invalid_request', message: /cannot be renamed/ });
  });

  it('a Home is a channel, kept its person’s: no second person, no end, no other agent of its own (2026-12-26)', () => {
    const home: Space = { ...shared, id: 'H', name: 'Home', home: 'p' };
    const person: Member = { id: 'p', displayName: 'P', role: 'member', kind: 'human', home: true };
    const admin: Member = { id: 'a', displayName: 'A', role: 'admin', kind: 'human' };
    const hermes: Member = { id: 'h', displayName: 'Hermes', role: 'member', kind: 'agent', ownerId: 'p', agentKind: 'hermes', agentConnection: 'plugin' };
    expect(isHomeOf(home, 'p')).toBe(true);
    expect(isHomeOf(home, 'a')).toBe(false);
    expect(isHomeOf(shared, 'p')).toBe(false);
    // It takes agents, as a channel does, and its person takes them out again, admin or not.
    expect(canChangeMembership(home, 'add')).toBeNull();
    expect(canAddToSpace(person, home, hermes)).toBeNull();
    expect(canAddToSpace(person, home, admin)).toMatchObject({ code: 'invalid_request', message: /nobody else can be added/ });
    expect(canAddToSpace(admin, home, admin)).toMatchObject({ code: 'invalid_request' });
    expect(canRemoveFromSpace(person, home, 'h')).toBeNull();
    expect(canRemoveFromSpace(person, home, 'p')).toMatchObject({ code: 'forbidden' });
    expect(canRemoveFromSpace(person, shared, 'h')).toMatchObject({ code: 'forbidden' });
    expect(canChangeMembership(home, 'invite')).toMatchObject({ code: 'invalid_request', message: /nobody can be invited/ });
    expect(canChangeMembership(home, 'leave')).toMatchObject({ code: 'invalid_request', message: /cannot be left/ });
    // What would end it or open it, an admin's on a channel, is nobody's here.
    expect(canRenameSpace(home)).toMatchObject({ code: 'invalid_request', message: /keeps its name/ });
    expect(canArchiveSpace(admin, home, 'archive')).toMatchObject({ code: 'invalid_request' });
    expect(canDeleteSpace(admin, home)).toMatchObject({ code: 'invalid_request' });
    expect(canSetSpaceVisibility(admin, home)).toMatchObject({ code: 'invalid_request', message: /always private/ });
    // Its agent is its person's own: it gets no space agent, runs as no autonomous space, and is in no reporting line.
    expect(canGiveNewSpaceAgent(person, home)).toMatchObject({ code: 'invalid_request' });
    expect(canSetSpaceAgent(admin, home, true)).toMatchObject({ code: 'invalid_request', message: /person’s own/ });
    expect(canBeAutonomous(home)).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(admin, home)).toMatchObject({ code: 'invalid_request' });
    expect(canSetReportsTo(admin, shared, { space: home, membership: { spaceId: 'H', memberId: 'a', joinedAt: NOW } })).toMatchObject({ code: 'invalid_request' });
  });

  it('isAuthor: the member id decides, never the acting mode', () => {
    expect(isAuthor({ memberId: 'a' }, byA, 'edit a message')).toBeNull();
    expect(isAuthor({ memberId: 'a' }, { author: { memberId: 'a', actingMode: 'agent', agentName: 'Claude' } } as Message, 'end a poll')).toBeNull();
    expect(isAuthor({ memberId: 'b' }, byA, 'delete a message')).toEqual({
      code: 'forbidden',
      message: 'only the author can delete a message',
    });
  });

  it('canBind: no domain rule admits anyone; a rule matches the email domain case-insensitively', () => {
    expect(canBind({ email: 'x@else.com' }, {})).toBeNull();
    expect(canBind({}, { allowedEmailDomains: [] })).toBeNull();
    expect(canBind({ email: 'Harsh@Rowboatlabs.com' }, { allowedEmailDomains: ['rowboatlabs.com'] })).toBeNull();
    expect(canBind({ email: 'x@else.com' }, { allowedEmailDomains: ['rowboatlabs.com', 'acme.io'] })).toEqual({
      code: 'policy_refused',
      message: 'this org admits only @rowboatlabs.com, @acme.io accounts',
    });
    expect(canBind({}, { allowedEmailDomains: ['rowboatlabs.com'] })).toMatchObject({ code: 'policy_refused' });
  });

  it('agents: any person adds one; the owner alone creates keys; the owner or an admin revokes', () => {
    const person = (id: string, role: Member['role'] = 'member'): Member => ({ id, displayName: id, role, kind: 'human' });
    const owner = person('harsh');
    const admin = person('ramnique', 'admin');
    const other = person('gagan');
    const hermes: Member = { id: 'hermes', displayName: 'Hermes', role: 'member', kind: 'agent', ownerId: 'harsh' };
    const replicas: Member = { id: 'replicas', displayName: 'Replicas', role: 'member', kind: 'agent' };
    expect(canAddAgent(other)).toBeNull();
    expect(canAddAgent(hermes)).toMatchObject({ code: 'forbidden' });
    expect(canCreateAgentKey(owner, hermes)).toBeNull();
    expect(canCreateAgentKey(admin, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canCreateAgentKey(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canCreateAgentKey(admin, replicas)).toMatchObject({ code: 'forbidden' });
    expect(canRenameAgent(owner, hermes)).toBeNull();
    expect(canRenameAgent(admin, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canRenameAgent(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canRenameAgent(owner, owner)).toMatchObject({ code: 'forbidden' });
    expect(canSetAgentPersonal(owner, hermes)).toBeNull();
    expect(canSetAgentPersonal(admin, hermes)).toBeNull();
    expect(canSetAgentPersonal(other, hermes)).toMatchObject({ code: 'forbidden' });
    // Its description and personality (2026-10-29): the owner's, as its name is.
    expect(canSetAgentProfile(owner, hermes)).toBeNull();
    expect(canSetAgentProfile(admin, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canSetAgentProfile(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canRevokeAgentKey(owner, hermes)).toBeNull();
    expect(canRevokeAgentKey(admin, hermes)).toBeNull();
    expect(canRevokeAgentKey(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canDeleteAgent(owner, hermes)).toBeNull();
    expect(canDeleteAgent(admin, hermes)).toBeNull();
    expect(canDeleteAgent(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canSetAgentHook(owner, hermes)).toBeNull();
    expect(canSetAgentHook(admin, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canClearAgentHook(admin, hermes)).toBeNull();
    expect(canClearAgentHook(other, hermes)).toMatchObject({ code: 'forbidden' });
    expect(agentsManagedBy(admin)).toBe('all');
    expect(agentsManagedBy(owner)).toBe('owned');
  });

  it('super agents (2026-11-02): an admin grants it to an owned agent; it creates for its owner, deletes only its own, and its owner decides', () => {
    const person = (id: string, role: Member['role'] = 'member'): Member => ({ id, displayName: id, role, kind: 'human' });
    const owner = person('harsh');
    const admin = person('ramnique', 'admin');
    const hermes: Member = { id: 'hermes', displayName: 'Hermes', role: 'member', kind: 'agent', ownerId: 'harsh' };
    const ro: Member = { id: 'ro', displayName: 'Ro', role: 'member', kind: 'agent' };
    const boss: Member = { ...hermes, superAgent: { askBeforeCreate: true, askBeforeDelete: true } };
    const deleter: Member = { ...hermes, superAgent: { askBeforeCreate: false, askBeforeDelete: false } };
    expect(canSetSuperAgent(admin, hermes)).toBeNull();
    expect(canSetSuperAgent(owner, hermes)).toMatchObject({ code: 'forbidden' });
    expect(canSetSuperAgent(admin, ro)).toMatchObject({ code: 'invalid_request' });
    expect(canSetSuperAgent(admin, owner)).toMatchObject({ code: 'invalid_request' });
    expect(canSuperAgentCreate(hermes)).toMatchObject({ code: 'forbidden' });
    expect(canSuperAgentCreate(boss)).toBeNull();
    expect(canSuperAgentCreate({ ...ro, superAgent: { askBeforeCreate: false, askBeforeDelete: false } })).toMatchObject({ code: 'forbidden' });
    expect(canSuperAgentDelete(hermes, 'hermes')).toMatchObject({ code: 'forbidden' });
    expect(canSuperAgentDelete(deleter, 'hermes')).toBeNull();
    expect(canSuperAgentDelete(deleter, 'someone-else')).toMatchObject({ code: 'forbidden' });
    expect(canSuperAgentDelete(deleter, undefined)).toMatchObject({ code: 'forbidden' });
    // Finishing a setup card from a key in the chat (2026-12-02): its own card, the owner's secret.
    expect(canCompleteSetupInChat(boss, 'hermes', 'harsh')).toBeNull();
    expect(canCompleteSetupInChat(boss, 'other-agent', 'harsh')).toMatchObject({ code: 'forbidden' });
    expect(canCompleteSetupInChat(boss, 'hermes', 'ramnique')).toMatchObject({ code: 'forbidden' });
    expect(canCompleteSetupInChat(hermes, 'hermes', 'harsh')).toMatchObject({ code: 'forbidden' });
    expect(canDecideSuperAgentRequest(owner, boss)).toBeNull();
    expect(canDecideSuperAgentRequest(admin, boss)).toMatchObject({ code: 'forbidden' });
  });

  it('invocations: a shared space to invoke, the hop limit, the invoker cancels, invoker or admin stops when the connector can', () => {
    const helper: Member = { id: 'helper', displayName: 'Helper', role: 'member', kind: 'agent', ownerId: 'harsh' };
    const byHarsh = { agent: helper, authorId: 'harsh' };
    expect(invocationRefusal(true, 0, byHarsh)).toBeNull();
    expect(invocationRefusal(true, AGENT_HOP_LIMIT, byHarsh)).toBeNull();
    expect(invocationRefusal(true, AGENT_HOP_LIMIT + 1, byHarsh)).toMatchObject({ reason: 'hop_limit' });
    expect(invocationRefusal(false, 0, byHarsh)).toMatchObject({ reason: 'not_permitted' });
    // A channel agent answers anyone; a personal one its owner only (2026-10-26).
    expect(invocationRefusal(true, 0, { agent: helper, authorId: 'gagan' })).toBeNull();
    const mine: Member = { ...helper, personal: true };
    expect(invocationRefusal(true, 0, { agent: mine, authorId: 'harsh' })).toBeNull();
    expect(invocationRefusal(true, 0, { agent: mine, authorId: 'gagan' })).toMatchObject({ reason: 'not_permitted', message: expect.stringContaining('personal agent') });
    expect(invocationRefusal(true, 1, { agent: mine, authorId: 'other-agent' })).toMatchObject({ reason: 'not_permitted' });
    const inv = { trigger: { authorId: 'harsh' } } as Invocation;
    const person = (id: string, role: Member['role'] = 'member'): Member => ({ id, displayName: id, role, kind: 'human' });
    expect(canCancelQueuedInvocation({ memberId: 'harsh' }, inv)).toBeNull();
    expect(canCancelQueuedInvocation({ memberId: 'gagan' }, inv)).toMatchObject({ code: 'forbidden' });
    expect(canStopInvocation(person('harsh'), inv, true)).toBeNull();
    expect(canStopInvocation(person('ramnique', 'admin'), inv, true)).toBeNull();
    expect(canStopInvocation(person('gagan'), inv, true)).toMatchObject({ code: 'forbidden' });
    expect(canStopInvocation(person('harsh'), inv, false)).toMatchObject({ code: 'invalid_request' });
  });

  it('a person ends their own agent’s work, whoever asked it; and sets its switch themselves (2026-12-24)', () => {
    // Harsh mentioned Gagan, whose own agent on the server answers mentions.
    const inv = { agentId: 'gagan', ownAgent: true, trigger: { authorId: 'harsh' } } as Invocation;
    const person = (id: string): Member => ({ id, displayName: id, role: 'member', kind: 'human' });
    expect(canCancelQueuedInvocation({ memberId: 'gagan' }, inv)).toBeNull();
    expect(canCancelQueuedInvocation({ memberId: 'harsh' }, inv)).toBeNull();
    expect(canCancelQueuedInvocation({ memberId: 'arjun' }, inv)).toMatchObject({ code: 'forbidden' });
    expect(canStopInvocation(person('gagan'), inv, true)).toBeNull();
    expect(canStopInvocation(person('arjun'), inv, true)).toMatchObject({ code: 'forbidden' });
    // An agent member that happens to share the id of nothing: an ordinary invocation's agent is no person.
    expect(canStopInvocation(person('echo'), { agentId: 'echo', trigger: { authorId: 'harsh' } } as Invocation, true)).toMatchObject({ code: 'forbidden' });

    expect(canSetOwnAgent({}, person('gagan'))).toBeNull();
    expect(canSetOwnAgent({ agent: true }, { ...person('echo'), kind: 'agent' })).toMatchObject({ code: 'forbidden' });
    expect(canSetOwnAgent({ ownAgent: true }, person('gagan'))).toMatchObject({ code: 'forbidden' });
    // A card is a person's to answer (2026-12-25): never an agent's, and never a person's own agent's, which raises them.
    expect(canDecideApproval({}, 'direct')).toBeNull();
    expect(canDecideApproval({}, 'agent')).toMatchObject({ code: 'forbidden' });
    expect(canDecideApproval({ agent: true }, 'direct')).toMatchObject({ code: 'forbidden' });
    expect(canDecideApproval({ ownAgent: true }, 'direct')).toMatchObject({ code: 'forbidden' });
  });
});

describe('deleted accounts (2026-10-13)', () => {
  const active: Member = { id: 'm1', displayName: 'Ada', role: 'member', kind: 'human' };
  const deleted: Member = { ...active, deactivatedAt: '2026-10-13T00:00:00.000Z' };

  it('refuses a deactivated member as a sign-in', () => {
    expect(canSignIn(active)).toBeNull();
    expect(canSignIn(deleted)?.code).toBe('not_a_member');
  });

  it('refuses adding, or opening a DM with, a deactivated member', () => {
    expect(canReachMember(active)).toBeNull();
    expect(canReachMember(deleted)).toEqual({ code: 'invalid_request', message: 'Ada has deleted their account' });
  });
});

describe('profiles (2026-10-19)', () => {
  it('a person edits their own profile; an agent member may not rename itself', () => {
    expect(canEditProfile({ id: 'm1', displayName: 'Ada', role: 'member', kind: 'human' })).toBeNull();
    expect(canEditProfile({ id: 'm1', displayName: 'Ada', role: 'admin', kind: 'human' })).toBeNull();
    expect(canEditProfile({ id: 'a1', displayName: 'Bot', role: 'member', kind: 'agent', ownerId: 'm1' })).toMatchObject({ code: 'forbidden' });
  });
});

describe('personal agents (2026-10-26)', () => {
  const person: Member = { id: 'gagan', displayName: 'Gagan', role: 'member', kind: 'human' };
  const channel: Member = { id: 'scout', displayName: 'Scout', role: 'member', kind: 'agent', ownerId: 'harsh' };
  const personal: Member = { ...channel, id: 'mine', displayName: "Harsh's Claude Code", personal: true };
  it('only the owner adds or messages a personal agent; channel agents and people are anyone’s', () => {
    expect(canReachPersonalAgent('harsh', personal)).toBeNull();
    expect(canReachPersonalAgent('gagan', personal)).toMatchObject({ code: 'forbidden', message: expect.stringContaining('message it') });
    expect(canReachPersonalAgent('harsh', person)).toBeNull();
    expect(canReachPersonalAgent('gagan', channel)).toBeNull();
  });
});

describe('secrets in a message (2026-11-04)', () => {
  const harsh: Member = { id: 'harsh', displayName: 'Harsh', role: 'member', kind: 'human' };
  const scout: Member = { id: 'scout', displayName: 'Scout', role: 'member', kind: 'agent', ownerId: 'harsh' };
  const personal: Member = { ...scout, id: 'mine', personal: true };
  it('goes to the members the message mentions, people and agents, a personal agent only from its owner', () => {
    expect(canHandSecrets('gagan', [harsh, scout])).toBeNull();
    expect(canHandSecrets('gagan', [])).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('mention who should read') });
    expect(canHandSecrets('gagan', [scout, personal])).toMatchObject({ code: 'forbidden' });
    expect(canHandSecrets('harsh', [personal])).toBeNull();
  });
  it('is read by its readers alone, an admin and its author included', () => {
    const secrets = { names: ['KEY'], readers: ['scout', 'harsh'] };
    expect(canReadSecret('scout', secrets, 'KEY')).toBeNull();
    expect(canReadSecret('harsh', secrets, 'KEY')).toBeNull();
    expect(canReadSecret('gagan', secrets, 'KEY')).toMatchObject({ code: 'not_found' });
    expect(canReadSecret('scout', secrets, 'OTHER')).toMatchObject({ code: 'not_found' });
    expect(canReadSecret('scout', undefined, 'KEY')).toMatchObject({ code: 'not_found' });
  });
});

describe('tasks (2026-12-01)', () => {
  const admin: Member = { id: 'arjun', displayName: 'Arjun', role: 'admin', kind: 'human' };
  const reviewer: Member = { id: 'priya', displayName: 'Priya', role: 'member', kind: 'human' };
  const creator: Member = { id: 'dan', displayName: 'Dan', role: 'member', kind: 'human' };
  const doer: Member = { id: 'ada', displayName: 'Ada', role: 'member', kind: 'agent', ownerId: 'arjun' };
  const createdBy = { memberId: 'dan', actingMode: 'direct' as const };

  it('a task with a reviewer is marked done by the reviewer alone; one without, by anyone', () => {
    expect(canFinishTask({ memberId: 'ada' }, {})).toBeNull();
    expect(canFinishTask({ memberId: 'priya' }, { reviewer: 'priya' })).toBeNull();
    for (const other of [doer, creator, admin]) {
      expect(canFinishTask({ memberId: other.id }, { reviewer: 'priya' })).toMatchObject({ code: 'forbidden', message: expect.stringContaining('only they can mark it done') });
    }
  });

  it('the first reviewer is anyone’s to name; after that, the reviewer, the creator or an admin', () => {
    expect(canSetTaskReviewer(doer, { createdBy })).toBeNull();
    for (const allowed of [reviewer, creator, admin]) expect(canSetTaskReviewer(allowed, { reviewer: 'priya', createdBy })).toBeNull();
    expect(canSetTaskReviewer(doer, { reviewer: 'priya', createdBy })).toMatchObject({ code: 'forbidden' });
  });
});

describe('the org chart (2026-12-01)', () => {
  const admin: Member = { id: 'arjun', displayName: 'Arjun', role: 'admin', kind: 'human' };
  const person: Member = { id: 'priya', displayName: 'Priya', role: 'member', kind: 'human' };
  const agent: Member = { id: 'ada', displayName: 'Ada', role: 'member', kind: 'agent', ownerId: 'arjun' };

  it('applying a change is a person’s act, made directly', () => {
    expect(canApplyChart({}, 'direct')).toBeNull();
    expect(canApplyChart({ agent: true }, 'direct')).toMatchObject({ code: 'forbidden', message: expect.stringContaining('propose the change instead') });
    expect(canApplyChart({}, 'agent')).toMatchObject({ code: 'forbidden' });
    expect(canApplyChart({}, 'scheduled')).toMatchObject({ code: 'forbidden' });
  });

  it('a position is managed by an admin, or a person above it; the top is an admin’s', () => {
    expect(canManagePosition(admin, false, 'SDR')).toBeNull();
    expect(canManagePosition(person, true, 'SDR')).toBeNull();
    expect(canManagePosition(person, false, 'SDR')).toMatchObject({ code: 'forbidden', message: expect.stringContaining('a position above SDR') });
    expect(canPlaceAtTop(admin)).toBeNull();
    expect(canPlaceAtTop(person)).toMatchObject({ code: 'forbidden' });
  });

  it('the chart is changed by a member of the channel, an admin included', () => {
    const space = { id: 'S1', name: 'sales', createdAt: '2026-12-01T00:00:00.000Z', kind: 'shared', visibility: 'open', archived: false, graph: false, isDefault: false } as Space;
    expect(canChangeChartIn(space, { spaceId: 'S1', memberId: 'arjun', joinedAt: '2026-12-01T00:00:00.000Z' })).toBeNull();
    expect(canChangeChartIn(space, undefined)).toMatchObject({ code: 'forbidden', message: expect.stringContaining('join sales to change it') });
  });

  it('a person or a team agent holds a position; a personal agent, or no one of this org, does not', () => {
    expect(canHoldPosition(person, 'priya')).toBeNull();
    expect(canHoldPosition(agent, 'ada')).toBeNull();
    expect(canHoldPosition({ ...agent, personal: true }, 'ada')).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('personal agent') });
    expect(canHoldPosition(undefined, 'ghost')).toMatchObject({ code: 'invalid_request' });
    expect(canHoldPosition({ ...agent, agentKind: 'connection' }, 'ada')).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('is a connection') });
    expect(canHoldPosition({ ...person, removedAt: '2026-12-01T00:00:00.000Z' }, 'priya')).toMatchObject({ code: 'invalid_request' });
  });

  it('a proposal is dismissed by a person acting directly, or by whoever proposed it', () => {
    const proposal = { by: { memberId: 'ada' } };
    expect(canDismissChartProposal({ memberId: 'priya' }, 'direct', proposal)).toBeNull();
    expect(canDismissChartProposal({ memberId: 'ada', agent: true }, 'direct', proposal)).toBeNull();
    expect(canDismissChartProposal({ memberId: 'bot', agent: true }, 'direct', proposal)).toMatchObject({ code: 'forbidden' });
    expect(canDismissChartProposal({ memberId: 'priya' }, 'agent', proposal)).toMatchObject({ code: 'forbidden' });
  });
});

describe('autonomous spaces (2026-12-02)', () => {
  const person: Member = { id: 'priya', displayName: 'Priya', role: 'member', kind: 'human' };
  const agent: Member = { id: 'ada', displayName: 'Ada', role: 'member', kind: 'agent', ownerId: 'arjun' };

  it('a team agent runs one; a person, a personal agent, a connection, or no one of this org does not', () => {
    expect(canBeDri(agent, 'ada')).toBeNull();
    expect(canBeDri(person, 'priya')).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('is a person') });
    expect(canBeDri({ ...agent, personal: true }, 'ada')).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('personal agent') });
    expect(canBeDri({ ...agent, agentKind: 'connection' }, 'ada')).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('is a connection') });
    expect(canBeDri(undefined, 'ghost')).toMatchObject({ code: 'invalid_request' });
    expect(canBeDri({ ...agent, deactivatedAt: NOW }, 'ada')).toMatchObject({ code: 'invalid_request' });
  });

  it('only a shared space can be one', () => {
    expect(canBeAutonomous(shared)).toBeNull();
    expect(canBeAutonomous(direct)).toMatchObject({ code: 'invalid_request' });
  });
});

import { canUseSlackImports } from '../src/policy.js';
it('requires an active human organization admin to manage Slack imports', () => {
  const admin = { id: 'a', displayName: 'Admin', kind: 'human', role: 'admin' } as const;
  expect(canUseSlackImports(admin)).toBeNull();
  for (const actor of [undefined, { ...admin, role: 'member' as const }, { ...admin, kind: 'agent' as const },
    { ...admin, deactivatedAt: '2026-12-04' }, { ...admin, removedAt: '2026-12-04' }]) {
    expect(canUseSlackImports(actor)?.code).toBe('forbidden');
  }
});
