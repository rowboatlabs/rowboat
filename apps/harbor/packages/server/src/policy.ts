import type { ErrorCode, Invocation, InvocationRefusal, InvitePolicy, Member, MemberRole, Membership, Message, MessageSecrets, Space, Task } from '@rowboat/spaces-protocol';
import { BUILT_IN_CONNECTION, isConnectionMember, isSpaceAgent } from '@rowboat/spaces-protocol';
import { HarborError } from './errors.js';

// Who may do what. The service loads the facts (space, membership, message,
// identity) and asks here; nothing in this file reads or writes anything, so
// the rules are testable without a store and readable top to bottom. Every
// rule about an ACTOR or a SPACE KIND lives here. Preconditions on an
// object's own state — a tombstone, a closed poll, a stale base version, an
// occupied path — are the same for every actor and stay with the operation.

/** Why an act is refused, or null: allowed. `enforce` turns a refusal into the thrown HarborError. */
export type Decision = { code: ErrorCode; message: string } | null;

export function enforce(decision: Decision): void {
  if (decision) throw new HarborError(decision.code, decision.message);
}

/**
 * A person's Home (2026-12-25, `Space.home`): the channel of theirs alone that their own agent on the server
 * answers in. Not their notes to self, which is a direct space and which nothing reads.
 */
export const isHomeOf = (space: Space, memberId: string): boolean => space.home !== undefined && space.home === memberId;

/**
 * What keeps a Home its person's (2026-12-26, spec §8 Your Rowboat on the server; Arjun: "Just make it a
 * channel", and from the first, "nothing special about it, except that the space agent then becomes your
 * personal agent. You can't add other people to it"). It is a channel in every other way, so each of a
 * channel's rules that would add a person to it, end it, or give it another agent of its own answers this.
 */
const homeKeeps = (space: Space, what: string): Decision => (space.home !== undefined ? { code: 'invalid_request', message: what } : null);

/** Membership remains the write boundary (spec §5, 2026-09-22). */
export function canAccessSpace(space: Space, membership: Membership | undefined): Decision {
  if (membership) return null;
  return {
    code: 'forbidden',
    message: space.kind === 'shared' && space.visibility === 'open'
      ? 'join this space to post' : 'you are not a member of this space',
  };
}

/**
 * Browsing never grants acting rights, and never opens a DM (spec §5,
 * 2026-09-22). `browses` is "an active org member and not a guest" (spec §4
 * Guests, 2026-12-10): a guest reads the spaces they are in and no others.
 */
export function canReadSpace(space: Space, membership: Membership | undefined, browses: boolean): Decision {
  if (membership || (browses && space.kind === 'shared' && space.visibility === 'open')) return null;
  return { code: 'forbidden', message: 'you are not a member of this space' };
}

export function canJoinSpace(space: Space): Decision {
  if (space.kind === 'shared' && space.visibility === 'open') return null;
  return { code: 'forbidden', message: 'only shared open spaces can be self-joined' };
}

// --- guests (spec §4 Guests, built 2026-12-10) --------------------------------
// A guest is in the spaces they were invited to and nowhere else. Inside a
// space they write as anyone does (the content plane is role-flat); what they
// lose is every way to see or grow the org around it.

/** Whether the actor sees the org beyond their own spaces: open spaces, the whole roster. */
export function browsesOrg(actor: Member | undefined): boolean {
  return !!actor && actor.deactivatedAt === undefined && actor.removedAt === undefined && actor.guest !== true;
}

/** A guest joins a space when someone in it adds them, never on their own. */
export function canSelfJoin(actor: Member): Decision {
  if (!actor.guest) return null;
  return { code: 'forbidden', message: 'a guest joins a space by invitation: ask someone in it to add you' };
}

/** Making a space grows the org, and bills its creator for the space's agent. */
export function canCreateSpace(actor: Member | undefined): Decision {
  if (!actor?.guest) return null;
  return { code: 'forbidden', message: 'a guest can’t create spaces' };
}

/** Who is in a space is its members' to decide, not a guest's: a guest can leave, and add nobody. */
export function canAddMembers(actor: Member | undefined): Decision {
  if (!actor?.guest) return null;
  return { code: 'forbidden', message: 'a guest can’t add people to a space' };
}

/**
 * Putting a guest in a space, Slack's rule (Arjun, 2026-12-18: "just make it
 * match"): any member of a private space may add a guest to it, and only an
 * admin puts one in an open space. An open space is the team's, a private one
 * its members'. Anyone who is not a guest is added as before.
 */
export function canAddToSpace(actor: Member | undefined, space: Space, target: Member): Decision {
  // A Home takes agents, as a channel does, and no second person (2026-12-26).
  if (space.home !== undefined && target.kind === 'human') return { code: 'invalid_request', message: 'a Home is its person’s alone: nobody else can be added' };
  if (!target.guest || space.visibility !== 'open' || actor?.role === 'admin') return null;
  return { code: 'forbidden', message: `${target.displayName} is a guest: only an admin can add a guest to an open space` };
}

/** The chart shows the whole org's people and teams. */
export function canUseChart(actor: Member | undefined): Decision {
  if (!actor?.guest) return null;
  return { code: 'forbidden', message: 'the org chart isn’t open to guests' };
}

/** Inviting a guest is an admin's act (spec §4 Invites, 2026-09-22), and names the spaces: a guest has no others. */
export function canInviteGuest(actor: Member, spaces: number): Decision {
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can invite a guest' };
  if (spaces === 0) return { code: 'invalid_request', message: 'a guest invite lists at least one space: a guest is only in the spaces they are invited to' };
  return null;
}

/**
 * Turning a person into a guest or a full member: an admin act on an active
 * person. An admin is demoted first, deliberately, so the org never has a
 * guest who administers it; an agent is its owner's and never a guest.
 */
export function canSetGuest(actor: Member, target: Member, guest: boolean): Decision {
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can change who is a guest' };
  if (target.removedAt !== undefined || target.deactivatedAt !== undefined) {
    return { code: 'invalid_request', message: `${target.displayName} is no longer in the org` };
  }
  if (!guest) return null;
  if (target.kind === 'agent') return { code: 'invalid_request', message: 'an agent can’t be a guest' };
  if (target.role === 'admin') return { code: 'invalid_request', message: `${target.displayName} is an admin: make them a member first` };
  return null;
}

/**
 * read_only_limit (spec §4: over a limit the org is read-only, never locked
 * out): the org cannot GROW. Content writes and membership growth — invites,
 * joins — refuse; leaving, read marks, follows and push registration pass.
 */
export function canWrite(org: { readOnly: boolean }): Decision {
  if (!org.readOnly) return null;
  return { code: 'read_only_limit', message: 'org is over its plan limit: writes are paused, reads still work' };
}

/** A direct space has a fixed membership: nobody is invited, nobody leaves. */
export function canChangeMembership(space: Space, act: 'invite' | 'add' | 'leave'): Decision {
  if (space.home !== undefined && act !== 'add') return homeKeeps(space, act === 'invite' ? 'a Home is its person’s alone: nobody can be invited' : 'a Home cannot be left');
  if (space.kind !== 'direct') return null;
  return {
    code: 'invalid_request',
    message:
      act === 'invite'
        ? 'a direct message has a fixed membership — nobody can be invited'
        : act === 'add'
          ? 'a direct message has a fixed membership — nobody can be added'
          : 'a direct message has a fixed membership — it cannot be left',
  };
}

/** A direct space is named by its other participant, never by a stored name. */
export function canRenameSpace(space: Space): Decision {
  if (space.isDefault) return { code: 'invalid_request', message: 'general cannot be renamed' };
  if (space.home !== undefined) return homeKeeps(space, 'a Home keeps its name');
  if (space.kind !== 'direct') return null;
  return { code: 'invalid_request', message: 'a direct message cannot be renamed — its name is the other person' };
}

/**
 * Archive and unarchive are admin acts on a shared space (spec §4 Roles and
 * §6, built 2026-10-13). A DM has no admin path into it, so it never archives.
 */
export function canArchiveSpace(actor: Member, space: Space, act: 'archive' | 'unarchive'): Decision {
  if (space.isDefault && act === 'archive') return { code: 'invalid_request', message: 'general cannot be archived' };
  if (space.home !== undefined) return homeKeeps(space, `a Home cannot be ${act}d`);
  if (space.kind === 'direct') return { code: 'invalid_request', message: `a direct message cannot be ${act}d` };
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: `only an admin can ${act} a space` };
}

/**
 * The space graph is an admin's switch on a shared space (spec §8 Space
 * graph, 2026-11-12): turning it on sends every message there to Jev, which
 * is the space's call and not any one member's. A DM has no admin, so it
 * has no graph.
 */
export function canSetSpaceGraph(actor: Member | undefined, space: Space): Decision {
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message has no graph' };
  if (actor?.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an org admin can turn its graph on or off' };
}

/**
 * The space's own agent is an org admin's switch on a shared space (spec §8
 * The space agent, 2026-12-02): the agent belongs to whoever turns it on and
 * its model calls bill to them, while everyone in the space may ask it. An
 * archived space takes no new member, so it is not turned on there; turning
 * it off is always allowed. A DM has no admin and no agent of its own.
 */
/**
 * A new shared space gets its own agent, as its creator (2026-12-02, "agent
 * onboarding" in rowboat, Arjun: "make all spaces default to having the agent
 * turned on"): any person who creates one, admin or not, since they pay for
 * it. Turning it on or off afterwards stays an admin's (canSetSpaceAgent).
 */
export function canGiveNewSpaceAgent(actor: Member | undefined, space: Space): Decision {
  if (space.home !== undefined) return homeKeeps(space, 'a Home’s agent is its person’s own');
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message has no agent of its own' };
  if (actor?.kind !== 'human') return { code: 'forbidden', message: 'only a person’s new space gets its agent' };
  return null;
}

export function canSetSpaceAgent(actor: Member | undefined, space: Space, enabled: boolean): Decision {
  if (space.home !== undefined) return homeKeeps(space, 'a Home’s agent is its person’s own: they turn it on and off in their profile');
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message has no agent of its own' };
  if (actor?.kind !== 'human' || actor.role !== 'admin') return { code: 'forbidden', message: 'only an org admin can turn a space’s agent on or off' };
  if (enabled && space.archived) return { code: 'invalid_request', message: 'this space is archived' };
  return null;
}

/**
 * A space's connections are an org admin's to change (spec §8 Space
 * connections, 2026-11-28): connecting an app shows the whole space what the
 * connecting person's account can see there, and may send its events to Jev,
 * so it is the space's call, as its graph is. A DM has no admin, so it has
 * no connections. A person's Home is a channel of theirs alone (2026-12-25,
 * spec §8 Your Rowboat on the server, Arjun: Home is where a person connects
 * their own tools), so they connect what a channel connects there, admin or
 * not, while their agent is on (`Member.home`): nobody else is in it to be
 * shown anything. Any member of the space reads the list.
 */
export function canManageConnections(actor: Member | undefined, space: Space): Decision {
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message has no connections' };
  if (space.home !== undefined) {
    if (actor?.kind !== 'human' || !isHomeOf(space, actor.id)) return { code: 'forbidden', message: 'only its person changes a Home’s connections' };
    return actor.home ? null : { code: 'invalid_request', message: 'turn on your Rowboat to connect apps in your Home' };
  }
  if (actor?.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an org admin can change a space’s connections' };
}

/**
 * Installing Rowboat's Slack app and listing its channels (spec §8 Slack
 * channels, 2026-12-10): an org admin's act, since the bot reads every channel
 * it is in on the org's behalf.
 */
export function canInstallSlack(actor: Member | undefined): Decision {
  if (actor?.role === 'admin' && actor.kind === 'human') return null;
  return { code: 'forbidden', message: 'only an org admin can add Rowboat to Slack' };
}

/**
 * Mirroring a Slack channel to a space (spec §8 Slack channels, 2026-12-10):
 * an org admin's act, as connecting an app is, since it shows the space what
 * the channel says and sends the space's words outside the org. A DM mirrors
 * nothing.
 */
export function canManageSlackMirror(actor: Member | undefined, space: Space): Decision {
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message mirrors no Slack channel' };
  if (actor?.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an org admin can change the Slack channel a space mirrors' };
}

/**
 * Using a space's connected app (spec §8 Space connections, tools,
 * 2026-12-01): the admin's setting on the connection decides, for every
 * member of the space alike, since the account is the space's. `read` admits
 * read-only actions; anything else is a write, which needs `write`, and then
 * a person's OK on a card (the caller's part of that is in the core).
 */
export function canUseConnectionTool(access: 'off' | 'read' | 'write', tool: { readOnly: boolean } | undefined, connectionName: string): Decision {
  if (access === 'off') return { code: 'forbidden', message: `${connectionName} only posts updates: an admin has not let agents use it` };
  if (tool && !tool.readOnly && access !== 'write') {
    return { code: 'forbidden', message: `${connectionName} lets agents read only: an admin has not let them make changes through it` };
  }
  return null;
}

/**
 * The live view of a space's browser (2026-12-07): any person in the space,
 * never an agent, since whoever holds it drives the logged-in browser with no
 * card. A person's own assistant acting for them counts as an agent here.
 */
export function canOpenConnectionBrowser(member: { kind: string } | undefined, ctx: { agent?: boolean }): Decision {
  if (!member || member.kind !== 'human' || ctx.agent) return { code: 'forbidden', message: 'only a person in the space can open its browser' };
  return null;
}

/**
 * A connection's member leaves its space when the app is disconnected, never
 * by removal: removed, the connection would keep receiving events it could
 * no longer post (spec §8 Space connections, 2026-11-28).
 */
export function canRemoveConnectionMember(target: Member | undefined): Decision {
  if (!isConnectionMember(target)) return null;
  return { code: 'invalid_request', message: `${target!.displayName} is a connection: disconnect it in the space’s settings` };
}

/**
 * A space's own agent leaves its space only through the space's switch (spec
 * §8 The space agent, 2026-12-02): removed or deleted any other way, the
 * space would still name an agent that is gone. In any other space it is a
 * visitor, removed as any member is (2026-12-19).
 */
export function canRemoveSpaceAgent(target: Member | undefined, space: Pick<Space, 'agentId'>): Decision {
  if (!isSpaceAgent(target) || space.agentId !== target!.id) return null;
  return { code: 'invalid_request', message: `${target!.displayName} is this space’s own agent: turn it off in the space’s settings` };
}

/** Deleting a space is an admin act too, on the same terms as archiving it (spec §6, built 2026-10-14). */
export function canDeleteSpace(actor: Member, space: Space): Decision {
  if (space.isDefault) return { code: 'invalid_request', message: 'general cannot be deleted' };
  if (space.home !== undefined) return homeKeeps(space, 'a Home cannot be deleted');
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message cannot be deleted' };
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an admin can delete a space' };
}

/**
 * Removing someone from a shared space is an admin act (spec §4 Roles,
 * built 2026-10-19). A DM's membership is fixed; your own tool is leave.
 */
export function canRemoveFromSpace(actor: Member, space: Space, targetId: string): Decision {
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message has a fixed membership — nobody can be removed' };
  // A Home's person takes out the agents they added, admin or not (2026-12-26): nobody else is there to ask.
  if (isHomeOf(space, actor.id) && targetId !== actor.id) return null;
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can remove someone from a space' };
  if (targetId === actor.id) return { code: 'invalid_request', message: 'to take yourself out of a space, leave it' };
  return null;
}

/** Changing who may find a space is an admin act on a shared space (spec §4 Roles, 2026-10-19); a DM is private forever. */
export function canSetSpaceVisibility(actor: Member, space: Space): Decision {
  if (space.home !== undefined) return homeKeeps(space, 'a Home is always private');
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message is always private' };
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an admin can change who can see a space' };
}

/**
 * Removing a member from the org (spec §4 Roles, 2026-10-19): an admin act,
 * never on yourself (an org removal is not a way to leave, and it keeps the
 * last admin from removing the org's last admin), and never on an agent
 * Harbor itself is, which no person added.
 */
export function canRemoveFromOrg(actor: Member, target: Member): Decision {
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can remove someone from the org' };
  if (target.id === actor.id) return { code: 'invalid_request', message: 'you can’t remove yourself from the org' };
  // Out of the org is out of its own space too, which only the space's switch does.
  if (isSpaceAgent(target)) return canRemoveSpaceAgent(target, { agentId: target.id });
  if (target.agentConnection === BUILT_IN_CONNECTION) return { code: 'invalid_request', message: `${target.displayName} is built into the org and can’t be removed` };
  return canRemoveConnectionMember(target);
}

/**
 * Default spaces are an admin's to set (spec §4 Roles, §5 answer 3; built
 * 2026-10-19), and only a shared open space can be one, so an invite to the
 * org is never a back door into a private space. Taking the flag off needs
 * only the admin bit. The schema holds the same rule (migration 041).
 */
export function canSetDefaultSpace(actor: Member, space: Space, isDefault: boolean): Decision {
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message cannot be a default space' };
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can choose the default spaces' };
  if (space.isDefault !== isDefault) return { code: 'invalid_request', message: 'general is the permanent default' };
  if (isDefault && space.visibility !== 'open') return { code: 'invalid_request', message: 'only an open space can be a default space' };
  return null;
}

/**
 * Promoting and demoting (spec §4 Roles, 2026-10-19): an admin act on an
 * active person. An agent is never an admin (spec §4 Agent members). The
 * at-least-one-admin rule needs the count, so the store decides it.
 */
export function canSetRole(actor: Member, target: Member, role: MemberRole): Decision {
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can change who is an admin' };
  if (target.kind === 'agent' && role === 'admin') return { code: 'invalid_request', message: 'an agent can’t be an admin' };
  // A guest is outside the team (spec §4 Guests, 2026-12-10): made a full member first, deliberately.
  if (target.guest && role === 'admin') return { code: 'invalid_request', message: `${target.displayName} is a guest: make them a full member first` };
  if (target.removedAt !== undefined || target.deactivatedAt !== undefined) {
    return { code: 'invalid_request', message: `${target.displayName} is no longer in the org` };
  }
  return null;
}

/** The org's settings are its admins' to set (spec §4 Roles, 2026-10-19). */
export function canSetOrgSettings(actor: Member): Decision {
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an admin can change the org’s settings' };
}

/** Creating an invite, under the org's policy (spec §4 Invites, built 2026-10-19). */
export function canInvite(actor: Member, policy: InvitePolicy): Decision {
  // Whatever the policy, a guest brings nobody in (spec §4 Guests, 2026-12-10).
  if (actor.guest) return { code: 'forbidden', message: 'a guest can’t invite people to this org' };
  if (policy === 'members' || actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only admins can invite people to this org' };
}

/**
 * Listing a space on an invite requires being a member of it (spec §4
 * Invites, amended 2026-09-22): for a private space that is the whole rule,
 * for an open one it is harmless, and it needs no kind check. A DM is never
 * listed — its membership is fixed.
 */
export function canListOnInvite(space: Space, membership: Membership | undefined): Decision {
  return canChangeMembership(space, 'invite') ?? canAccessSpace(space, membership);
}

// --- spaces that report to spaces (spec §5 Spaces that report to spaces, 2026-12-18) ---

/**
 * Who says which space a space reports to: a person who is an org admin and
 * a member of both (2026-12-18). It puts the reporting space's own agent in
 * the space reported to, to read it, and an admin already decides whether a space has an agent at
 * all (canSetSpaceAgent); being in both, they open nothing they cannot read
 * themselves. Clearing asks for the reporting space alone, since the admin
 * may have left the other. `target` is the space to report to, absent when
 * clearing.
 */
export function canSetReportsTo(
  actor: Member | undefined,
  space: Space,
  target?: { space: Space; membership: Membership | undefined },
): Decision {
  if (space.home !== undefined || target?.space.home !== undefined) return { code: 'invalid_request', message: 'a Home reports to no space, and no space reports to it' };
  if (space.kind === 'direct') return { code: 'invalid_request', message: 'a direct message reports to no space' };
  if (actor?.kind !== 'human' || actor.role !== 'admin') return { code: 'forbidden', message: 'only an org admin can say which space a space reports to' };
  if (!target) return null;
  if (space.archived) return { code: 'invalid_request', message: 'this space is archived' };
  if (target.space.id === space.id) return { code: 'invalid_request', message: 'a space does not report to itself' };
  if (target.space.kind === 'direct') return { code: 'invalid_request', message: 'a space reports to a shared space, not a direct message' };
  if (target.space.archived) return { code: 'invalid_request', message: `${target.space.name} is archived` };
  if (!target.membership) return { code: 'forbidden', message: 'you are not a member of the space to report to: an admin in both spaces sets this' };
  return null;
}

/**
 * The agent a space's reports go to, when one is picked (2026-12-18, Arjun:
 * "optionally an agent within the channel to report to"): a member of the
 * space reported to that anyone there can ask. Not a personal agent, which
 * answers only its owner; not a connection, which takes no requests; not a
 * visitor, which is there to report; and not the reporting space's own agent.
 */
export function canBeReportedTo(agent: Member | undefined, agentId: string, membership: Membership | undefined, reporting: Pick<Space, 'agentId'>): Decision {
  if (!agent || agent.removedAt || agent.deactivatedAt) return { code: 'invalid_request', message: `no member ${agentId} in this org` };
  if (agent.kind !== 'agent') return { code: 'invalid_request', message: `${agent.displayName} is a person: a space reports to an agent` };
  if (agent.personal === true) return { code: 'invalid_request', message: `${agent.displayName} is a personal agent: it answers only its owner` };
  if (isConnectionMember(agent)) return { code: 'invalid_request', message: `${agent.displayName} is a connection: it only posts updates` };
  if (agent.id === reporting.agentId) return { code: 'invalid_request', message: `${agent.displayName} is this space’s own agent: it reports, it is not reported to` };
  if (!membership || membership.visitingFrom !== undefined) return { code: 'invalid_request', message: `${agent.displayName} is not a member of the space to report to` };
  return null;
}

/**
 * An archived space refuses every write that would add to it (spec §6,
 * 2026-10-13). Asked by the space lock for every member's act; leaving and
 * unarchiving opt out, and personal state (read marks, follows) never asks.
 * A deleted agent's DM is read-only too (2026-11-11, spec §8 Managed deletion).
 */
export function canWriteSpace(space: Space, members: readonly Member[] = []): Decision {
  if (space.kind === 'direct' && members.some((m) => m.kind === 'agent' && (m.deactivatedAt || m.removedAt))) {
    return { code: 'forbidden', message: 'this agent was deleted — its conversation is read-only' };
  }
  if (!space.archived) return null;
  return { code: 'forbidden', message: 'this space is archived — an admin can unarchive it' };
}

/**
 * The content plane is role-flat (spec §4): the one act restricted to a
 * single member is an author acting on their own message — edit, delete,
 * end a poll. The check is on the member id, never the acting mode: a
 * member's agent counts as the member (parity, 2026-09-09).
 */
export function isAuthor(
  actor: { memberId: string },
  message: Message,
  act: 'edit a message' | 'delete a message' | 'end a poll',
): Decision {
  if (message.author.memberId === actor.memberId) return null;
  return { code: 'forbidden', message: `only the author can ${act}` };
}

/**
 * The invite-binding ceremony's policy (spec §4, amended 2026-08-19): every
 * bind-time condition is org policy, checked here and nowhere else. v1 is
 * the email-domain rule; empty or absent = no restriction.
 */
export function canBind(identity: { email?: string }, org: { allowedEmailDomains?: string[] }): Decision {
  const domains = org.allowedEmailDomains;
  if (!domains || domains.length === 0) return null;
  const domain = identity.email?.toLowerCase().split('@')[1];
  if (domain && domains.some((d) => d.toLowerCase() === domain)) return null;
  return { code: 'policy_refused', message: `this org admits only ${domains.map((d) => `@${d}`).join(', ')} accounts` };
}

/** The org's logo is its admins' to set (2026-10-02); a member's avatar is always their own. */
/**
 * A deleted account's member (2026-10-13): kept for attribution, refused as
 * a sign-in — through any driver, and through an invite, which would
 * otherwise rebind the same row.
 */
export function canSignIn(member: Member): Decision {
  if (member.deactivatedAt !== undefined) return { code: 'not_a_member', message: 'this account was deleted' };
  // Removed by an admin (2026-10-19): refused as a sign-in; an invite
  // reactivates the row instead (spaces.ts bindInvite), so it never asks.
  if (member.removedAt !== undefined) return { code: 'not_a_member', message: 'you were removed from this org' };
  return null;
}

/**
 * Nobody adds, or opens a DM with, a deactivated or removed member
 * (2026-10-13, 2026-10-19). `how` says which: a space's own agent can be
 * added to another shared space, where it is a visitor (2026-12-19), and
 * still takes no DM.
 */
export function canReachMember(member: Member, how: 'add' | 'direct' = 'direct'): Decision {
  if (member.deactivatedAt !== undefined) return { code: 'invalid_request', message: `${member.displayName} has deleted their account` };
  if (member.removedAt !== undefined) return { code: 'invalid_request', message: `${member.displayName} is no longer in this org` };
  // A space connection's member posts in the one space its app was connected to (spec §8 Space connections, 2026-11-28).
  if (isConnectionMember(member)) return { code: 'invalid_request', message: `${member.displayName} is a connection: it only posts updates in its own space` };
  // A space's own agent works on its space's context, billed for it (spec §8 The space agent, 2026-12-02): no DM. Since 2026-12-19 it may be
  // added to another space (Arjun: "you should be able to do both"), where it is a visitor (spec §5 Spaces that report to spaces).
  if (how === 'direct' && isSpaceAgent(member)) return { code: 'invalid_request', message: `${member.displayName} is a space’s own agent: mention it in a space it is in` };
  return null;
}

export function canSetOrgLogo(actor: Member): Decision {
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an admin can change the org’s logo' };
}

/**
 * Only you edit your profile (spec §4 Member profile, 2026-09-22), and only a
 * person has one to edit: an agent member is named by its owner when it is
 * added (built 2026-10-19), so an agent's own key cannot rename it. A
 * person's own assistant acting for them is the person, and may.
 */
export function canEditProfile(actor: Member): Decision {
  if (actor.kind !== 'agent') return null;
  return { code: 'forbidden', message: 'an agent’s name is set when it is added' };
}

// --- agent members and their keys (spec §4 Agent members, 2026-09-29) --------

/** Any person may add an agent and becomes its owner. An agent may not: one agent minting others escapes every owner. */
export function canAddAgent(actor: Member): Decision {
  // An agent is an org member anyone can reach; a guest adds none (spec §4 Guests, 2026-12-10).
  if (actor.guest) return { code: 'forbidden', message: 'a guest can’t add agents' };
  if (actor.kind === 'human') return null;
  return { code: 'forbidden', message: 'only a person can add an agent' };
}

/**
 * Creating a key is the owner's alone. A key IS the agent's identity: an
 * admin who could mint one could post as the agent, so admins get the off
 * switch (revoke) and never this. An org-owned agent (no owner) takes no keys.
 */
export function canCreateAgentKey(actor: Member, agent: Member): Decision {
  if (agent.deactivatedAt || agent.removedAt) return { code: 'invalid_request', message: 'this agent was deleted' };
  if (agent.kind === 'agent' && agent.ownerId !== undefined && agent.ownerId === actor.id) return null;
  return { code: 'forbidden', message: 'only the agent’s owner can create its keys' };
}

/**
 * Renaming an agent is its owner's (spec §4 Agent members, amended
 * 2026-10-21): the name was theirs to pick when they added it. Admins remove
 * an agent from the org; they don't rename it.
 */
export function canRenameAgent(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && agent.ownerId !== undefined && agent.ownerId === actor.id) return null;
  return { code: 'forbidden', message: 'only the agent’s owner can rename it' };
}

/** An agent's description and instructions (spec §4 Agent members, 2026-10-29): the owner, as with its name. */
export function canSetAgentProfile(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && agent.ownerId !== undefined && agent.ownerId === actor.id) return null;
  return { code: 'forbidden', message: 'only the agent’s owner can change its description and instructions' };
}

/** Switching an agent between channel and personal (spec §4 Agent members, 2026-10-27): the owner, as with its name. */
export function canSetAgentPersonal(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && agent.ownerId !== undefined && (agent.ownerId === actor.id || actor.role === 'admin')) return null;
  return { code: 'forbidden', message: 'only the owner or an org admin can change who can use it' };
}

/** Pointing an agent's alerts at a space (spec §8 Alerts, 2026-10-03): the owner, as with its keys. */
export function canSetAgentHook(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && agent.ownerId !== undefined && agent.ownerId === actor.id) return null;
  return { code: 'forbidden', message: 'only the agent’s owner can set where its alerts go' };
}

/** Turning its alerts off: the owner, or any admin, like revoking a key. */
export function canClearAgentHook(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && (actor.role === 'admin' || (agent.ownerId !== undefined && agent.ownerId === actor.id))) return null;
  return { code: 'forbidden', message: 'only the agent’s owner or an admin can turn its alerts off' };
}

// --- super agents (spec §4 Agent members, 2026-11-02) --------------------------

/**
 * Making an agent a super agent, changing what it may do, or making it
 * ordinary again: an admin, since what it creates runs on Rowboat's trial
 * credit. Only an agent with an owner, who will own what it creates.
 */
export function canSetSuperAgent(actor: Member, agent: Member): Decision {
  if (agent.kind !== 'agent') return { code: 'invalid_request', message: 'only an agent can be a super agent' };
  if (actor.role !== 'admin') return { code: 'forbidden', message: 'only an admin can make an agent a super agent' };
  if (agent.ownerId === undefined) return { code: 'invalid_request', message: 'an agent without an owner can’t be a super agent: what it creates needs a person to own it' };
  return null;
}

/**
 * A super agent creating a managed agent. What it creates is its owner's,
 * never its own, so no agent escapes every owner (canAddAgent).
 */
export function canSuperAgentCreate(agent: Member): Decision {
  if (agent.kind === 'agent' && agent.superAgent && agent.ownerId !== undefined) return null;
  return { code: 'forbidden', message: 'only a super agent can create agents; an admin makes one on the agent’s page' };
}

/**
 * A super agent finishing its own setup card from a key its owner handed it
 * in the thread (2026-12-02): the card is the caller's, and the secret came
 * from the owner, the one whose key it is and who would fill in the card.
 */
export function canCompleteSetupInChat(agent: Member, cardAgentId: string, secretAuthorId: string | undefined): Decision {
  const refused = canSuperAgentCreate(agent);
  if (refused) return refused;
  if (cardAgentId !== agent.id) return { code: 'forbidden', message: 'a super agent completes only the setup cards it raised' };
  if (secretAuthorId !== agent.ownerId) return { code: 'forbidden', message: 'the key must come from your owner, in a message that hands it to you' };
  return null;
}

/** A super agent deleting: only an agent it created. */
export function canSuperAgentDelete(agent: Member, requestedBy: string | undefined): Decision {
  if (!(agent.kind === 'agent' && agent.superAgent && agent.ownerId !== undefined)) {
    return { code: 'forbidden', message: 'only a super agent can delete agents' };
  }
  if (requestedBy !== agent.id) return { code: 'forbidden', message: 'a super agent deletes only the agents it created' };
  return null;
}

/** Deciding a super agent's request: its owner alone, who the agent is created for or taken from. */
export function canDecideSuperAgentRequest(actor: Member, superAgent: Member | undefined): Decision {
  if (superAgent?.ownerId !== undefined && superAgent.ownerId === actor.id) return null;
  return { code: 'forbidden', message: 'only the agent’s owner can decide this' };
}

export function canDeleteAgent(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && (actor.role === 'admin' || agent.ownerId === actor.id)) return null;
  return { code: 'forbidden', message: 'only an admin or the agent’s owner can delete it' };
}

/** Revoking: the owner, or any admin — the off switch for an agent that misbehaves. */
export function canRevokeAgentKey(actor: Member, agent: Member): Decision {
  if (agent.kind === 'agent' && (actor.role === 'admin' || (agent.ownerId !== undefined && agent.ownerId === actor.id))) return null;
  return { code: 'forbidden', message: 'only the agent’s owner or an admin can revoke its keys' };
}

/**
 * A personal agent is its owner's alone (spec §4 Agent members, 2026-10-26):
 * only its owner may open a DM with it. Everyone still sees
 * it on the roster and reads its replies. A channel agent, or any person,
 * passes.
 */
export function canReachPersonalAgent(actorId: string, member: Member): Decision {
  if (member.kind !== 'agent' || member.personal !== true || member.ownerId === actorId) return null;
  return {
    code: 'forbidden',
    message: `${member.displayName} is a personal agent: only its owner can message it`,
  };
}

/**
 * Handing secrets in a message (2026-11-04, "secrets card" in Main): to the
 * members it mentions, its readers, so a message that mentions no one carries
 * none. A personal agent only from its owner, since only its owner can ask it
 * for anything.
 */
export function canHandSecrets(authorId: string, readers: Member[]): Decision {
  if (readers.length === 0) return { code: 'invalid_request', message: 'mention who should read the secret' };
  for (const reader of readers) {
    const refused = canReachPersonalAgent(authorId, reader);
    if (refused) return refused;
  }
  return null;
}

/** Reading a secret is its readers' alone, the author and admins included; anyone else finds nothing (2026-11-04). */
export function canReadSecret(actorId: string, secrets: MessageSecrets | undefined, name: string): Decision {
  if (secrets && secrets.names.includes(name) && secrets.readers.includes(actorId)) return null;
  return { code: 'not_found', message: 'no such secret for you' };
}

/** The agents a member manages, and so sees on the Agents screen: an admin, every one; anyone else, their own. */
export function agentsManagedBy(actor: Member): 'all' | 'owned' {
  return actor.role === 'admin' ? 'all' : 'owned';
}

// --- invoking agent members (spec §8 Invoking agent members, 2026-09-30) -----

/**
 * Marking a task done (2026-12-01, "pods, org charts and tasks" in rowboat).
 * The content plane is role-flat and any member changes any task, with this
 * exception: a task that has a reviewer is finished by that reviewer alone,
 * or the member doing the work could approve it themselves. On the member
 * id, never the acting mode: a member's agent counts as the member.
 */
export function canFinishTask(actor: { memberId: string }, task: Pick<Task, 'reviewer'>): Decision {
  if (task.reviewer === undefined || task.reviewer === actor.memberId) return null;
  return { code: 'forbidden', message: 'this task has a reviewer: only they can mark it done' };
}

/**
 * Changing or removing a task's reviewer, once it has one: the reviewer, the
 * member who opened the task, or an admin. Otherwise `canFinishTask` would
 * fall to anyone who first took the reviewer off. Naming the first reviewer
 * is any member's.
 */
export function canSetTaskReviewer(actor: Member, task: Pick<Task, 'reviewer' | 'createdBy'>): Decision {
  if (task.reviewer === undefined || task.reviewer === actor.id || task.createdBy.memberId === actor.id || actor.role === 'admin') return null;
  return { code: 'forbidden', message: "only a task's reviewer, the member who opened it, or an admin can change its reviewer" };
}

/**
 * Applying a change to the org chart (2026-12-01, "pods, org charts and
 * tasks" in rowboat): a person, acting directly. Filling a position puts a
 * member in a space, and an agent that could do that could put itself, or
 * another agent, anywhere (spec §4 Agent members: never an admin). An agent,
 * and a person's Rowboat assistant, propose instead.
 */
export function canApplyChart(ctx: { agent?: boolean }, actingMode: string): Decision {
  if (ctx.agent || actingMode !== 'direct') return { code: 'forbidden', message: 'only a person, acting directly, can change the org chart: propose the change instead' };
  return null;
}

/**
 * Managing part of the chart (2026-12-02, positions and teams): an admin, or
 * a person who holds a position above it (`above`, worked out by the caller
 * from the chart as it stood before the change), as a manager edits their
 * subtree. Adding under a position is managing that position's place: its
 * holder may, as a manager asks for headcount.
 */
export function canManagePosition(actor: Member, above: boolean, what: string): Decision {
  if (actor.role === 'admin' || above) return null;
  return { code: 'forbidden', message: `only an admin, or a person who holds a position above ${what}, can change it` };
}

/**
 * A change to the chart is an act in the channel of what it changes (spec
 * §5 The org chart and teams), so whoever makes it is a member of that
 * space, an admin included: the same rule as `canAccessSpace`, said for the
 * chart, where "join this space to post" would tell an admin nothing.
 * Putting a team in a space that already exists, to share it, is the same act.
 */
export function canChangeChartIn(space: Space, membership: Membership | undefined): Decision {
  if (membership) return null;
  return { code: 'forbidden', message: `join ${space.name} to change it on the chart: a change to the chart is an act in its channel` };
}

/** A root position has no one above it to answer for it, so making one, or moving a position to or from the top, is an admin's. */
export function canPlaceAtTop(actor: Member): Decision {
  if (actor.role === 'admin') return null;
  return { code: 'forbidden', message: 'only an admin can make or move a position at the top of the chart' };
}

/**
 * Who may hold a position: a person or a team agent of the org. A personal
 * agent answers only its owner (spec §4 Agent members, 2026-10-26), so it
 * could not be given the position's work by anyone else.
 */
export function canHoldPosition(member: Member | undefined, memberId: string): Decision {
  if (!member || member.removedAt || member.deactivatedAt) return { code: 'invalid_request', message: `no member ${memberId} in this org` };
  if (member.kind === 'agent' && member.personal === true) return { code: 'invalid_request', message: `${member.displayName} is a personal agent: it works for its owner and cannot hold a position` };
  // A space connection only posts its app's updates (spec §8 Space connections): no one can give it work.
  if (isConnectionMember(member)) return { code: 'invalid_request', message: `${member.displayName} is a connection: it only posts updates and cannot hold a position` };
  return null;
}

/** Dismissing a chart proposal: a person in its space, acting directly, or whoever proposed it. */
export function canDismissChartProposal(ctx: { memberId: string; agent?: boolean }, actingMode: string, proposal: { by: { memberId: string } }): Decision {
  if (proposal.by.memberId === ctx.memberId) return null;
  if (ctx.agent || actingMode !== 'direct') return { code: 'forbidden', message: 'only a person, acting directly, or its proposer can dismiss a chart proposal' };
  return null;
}

/**
 * Who may be an autonomous space's DRI (2026-12-02, "autonomous channels"):
 * a team agent of the org. The DRI runs the space with no one stepping in, so
 * it is an agent; a personal agent answers only its owner (spec §4 Agent
 * members, 2026-10-26), so nothing in a shared space could reach it; and a
 * space connection only posts its app's updates (spec §8 Space connections).
 */
export function canBeDri(member: Member | undefined, memberId: string, space?: Pick<Space, 'agentId'>): Decision {
  if (!member || member.removedAt || member.deactivatedAt) return { code: 'invalid_request', message: `no member ${memberId} in this org` };
  if (member.kind !== 'agent') return { code: 'invalid_request', message: `${member.displayName} is a person: the DRI of an autonomous space is an agent` };
  if (member.personal === true) return { code: 'invalid_request', message: `${member.displayName} is a personal agent: it works for its owner and cannot run a space` };
  if (isConnectionMember(member)) return { code: 'invalid_request', message: `${member.displayName} is a connection: it only posts updates and cannot run a space` };
  // A space's own agent works only in its space (spec §8 The space agent), so it runs that space and no other.
  if (isSpaceAgent(member) && space?.agentId !== member.id) return { code: 'invalid_request', message: `${member.displayName} is another space’s own agent: it works only in its space` };
  return null;
}

/** Only a shared space can be autonomous: a DM is two members talking, and has no one to run it for. */
export function canBeAutonomous(space: Space): Decision {
  if (space.home !== undefined) return homeKeeps(space, 'a Home cannot be an autonomous space');
  if (space.kind === 'shared') return null;
  return { code: 'invalid_request', message: 'a direct message cannot be an autonomous space' };
}

/**
 * How many agent hand-offs may lead to an invocation. A person's mention is
 * depth 0. Raised from 3 to 20 (2026-11-04, Arjun): agents working together in
 * one thread ran out of hand-offs mid-review. The cap still ends a loop of
 * agents mentioning each other; a guard against ping-pong is not built
 * until loops show up.
 */
export const AGENT_HOP_LIMIT = 20;

/**
 * Whether a mention may invoke an agent, or why not. A personal agent answers
 * its owner only (spec §4 Agent members, 2026-10-26): another person, another
 * agent and Ro are all refused. You must share a shared space with the agent:
 * a DM alone does not count (PR #1130's rule for Replicas, generalized). Past
 * the hop limit an agent's hand-off is refused. A refusal is a recorded
 * outcome shown under the message, not an error.
 */
export function invocationRefusal(
  sharesSharedSpace: boolean,
  depth: number,
  /** `homeOnly`: the name of the agent's own space, when the agent answers only its people outside it and the author is not one (homeOnlyFor). */
  invoked: { agent: Member; authorId: string; homeOnly?: string | undefined },
): InvocationRefusal | null {
  // A space connection's member only posts what its app sends (spec §8 Space connections, 2026-11-28): nothing answers a mention of it.
  if (isConnectionMember(invoked.agent)) {
    return { reason: 'not_permitted', message: `${invoked.agent.displayName} is a connection: it posts updates and takes no requests.` };
  }
  if (invoked.agent.personal === true && invoked.agent.ownerId !== invoked.authorId) {
    return { reason: 'not_permitted', message: `${invoked.agent.displayName} is a personal agent: only its owner can ask it for something.` };
  }
  // A space's own agent that keeps to its people outside its space (2026-12-19, Space.agentHomeOnly): it bills to whoever turned it on.
  if (invoked.homeOnly !== undefined) {
    return { reason: 'not_permitted', message: `${invoked.agent.displayName} is the agent of ${invoked.homeOnly}: here only its owner and the members of ${invoked.homeOnly} can ask it for something.` };
  }
  if (!sharesSharedSpace) {
    return { reason: 'not_permitted', message: 'You need to share a space with this agent to ask it for something.' };
  }
  if (depth > AGENT_HOP_LIMIT) {
    return { reason: 'hop_limit', message: `Too many agent hand-offs: at most ${AGENT_HOP_LIMIT} agents can pass work along in a row.` };
  }
  return null;
}

/** Whether the invocation is the actor's own agent's work (2026-12-24): someone who mentioned them asked, and it is still theirs to end. */
const ownAgentOf = (memberId: string, invocation: Invocation) => invocation.ownAgent === true && invocation.agentId === memberId;

/** Cancelling an invocation still in the queue is its invoker's act, or the person's whose own agent was asked. */
export function canCancelQueuedInvocation(actor: { memberId: string }, invocation: Invocation): Decision {
  if (invocation.trigger.authorId === actor.memberId || ownAgentOf(actor.memberId, invocation)) return null;
  return { code: 'forbidden', message: 'only the person who asked can cancel it' };
}

/**
 * A person's switches for their own agent on the server (2026-12-24, spec §8
 * Your Rowboat on the server): theirs alone, and a person's own decision,
 * since it lets the agent act for them unasked and spend on their account.
 * An agent member has no such agent, and no agent's key may set it.
 */
export function canSetOwnAgent(ctx: { agent?: boolean; ownAgent?: boolean }, actor: Member): Decision {
  if (actor.kind === 'human' && !ctx.agent && !ctx.ownAgent) return null;
  return { code: 'forbidden', message: 'only a person sets this, for themselves' };
}

/**
 * Deciding an approval (spec §8 part 4, 2026-10-01): any person who can see
 * it, for now, but a person acting directly. An agent, or a person's Rowboat
 * assistant acting for them, may not: an approval is a person's OK.
 */
export function canDecideApproval(ctx: { agent?: boolean; ownAgent?: boolean }, actingMode: string): Decision {
  // A person's own agent on the server (2026-12-25) is no person either: it asks its person on a card and never answers one.
  if (ctx.agent || ctx.ownAgent || actingMode !== 'direct') return { code: 'forbidden', message: 'only a person, acting directly, can decide an approval' };
  return null;
}

/** Stopping a running invocation: its invoker or an admin, and only when the agent's connector can stop. */
export function canStopInvocation(actor: Member, invocation: Invocation, stopDeclared: boolean): Decision {
  if (invocation.trigger.authorId !== actor.id && actor.role !== 'admin' && !ownAgentOf(actor.id, invocation)) {
    return { code: 'forbidden', message: 'only the person who asked, or an admin, can stop it' };
  }
  if (!stopDeclared) return { code: 'invalid_request', message: 'this agent can’t be stopped from Spaces; open it in its own app' };
  return null;
}

/** 2026-11-16: an upload and its job belong only to the importing member. */
export function canManageSlackImport(memberId: string, ownerId: string | undefined): Decision {
  return memberId === ownerId ? null : { code: 'not_found', message: 'No such Slack import' };
}

export function canUseSlackImports(actor: Member | undefined): Decision {
  return actor?.kind === 'human' && actor.role === 'admin' && !actor.deactivatedAt && !actor.removedAt
    ? null : { code: 'forbidden', message: 'Only organization admins can manage Slack imports' };
}
