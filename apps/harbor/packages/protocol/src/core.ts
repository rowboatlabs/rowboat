import { Availability } from './availability.js';
import { z } from 'zod';
import { Approval, type ApprovalAction } from './approval.js';
import { BrowserLoginCard } from './connection.js';
import { SlackSource } from './slack.js';
import { LinkPreview } from './link-preview.js';
import { AssetId, AssetPath, ChangeSetId, MemberId, MessageId, SpaceId, StreamOffset, TopicId, Ulid } from './ids.js';

// Core objects shared by both faces. Every act in a space belongs to a member
// (spec §2, principle 4); attribution carries the acting mode. An agent that
// acts as itself is a member of kind 'agent' (2026-09-29), never a label on
// someone else's attribution.

export const ActingMode = z.enum(['direct', 'agent', 'scheduled']);
export type ActingMode = z.infer<typeof ActingMode>;

export const Attribution = z.object({
  memberId: MemberId,
  actingMode: ActingMode,
  /** Display-only agent label, e.g. "Rowboat", "Claude Code". Never an identity. */
  agentName: z.string().max(64).optional(),
  // 2026-11-16: memberId accounts for the import; Slack provenance is not a Rowboat identity.
  slack: z.object({ workspace: z.string(), channelId: z.string(), userId: z.string(), name: z.string(), timestamp: z.string(), reactions: z.array(z.object({ name: z.string(), count: z.number().int().nonnegative(), users: z.array(z.object({ id: z.string(), name: z.string() })) })).optional() }).optional(),
});
export type Attribution = z.infer<typeof Attribution>;

/**
 * The org-level admin bit (spec §4, amended 2026-08-19): admin powers are
 * membership and policy, never content — the content plane is role-flat.
 */
export const MemberRole = z.enum(['admin', 'member']);
export type MemberRole = z.infer<typeof MemberRole>;

/**
 * What a member IS (spec §4 Agent members, 2026-09-29): a person, or an agent
 * that is a member in its own right and acts as itself. Fixed at creation.
 * Distinct from `actingMode: 'agent'`, which is a person's own agent acting
 * as that person.
 */
export const MemberKind = z.enum(['human', 'agent']);
export type MemberKind = z.infer<typeof MemberKind>;

/** How long an agent's instructions may be (2026-10-29): room for a page of guidance, not a manual. */
export const AGENT_INSTRUCTIONS_MAX = 4000;

/**
 * How a super agent asks (spec §4 Agent members, 2026-11-02, the two switches
 * renamed the same day): `askBeforeCreate` puts each agent Rowboat runs on its
 * trial credit on a card for the owner to allow; `askBeforeDelete` does the
 * same for deleting one it created. Both on by default; off, Harbor acts at
 * once. An agent that needs its owner's details always waits for them.
 */
export const SuperAgent = z.object({
  askBeforeCreate: z.boolean().default(true),
  askBeforeDelete: z.boolean().default(true),
});
export type SuperAgent = z.infer<typeof SuperAgent>;

export const Member = z.object({
  availability: Availability.optional(),
  id: MemberId,
  /** Display-only, org-scoped, not unique. Attribution keys on `id`, never on names. */
  displayName: z.string().min(1).max(128),
  /** What they do, as the roster shows it (spec §4 Member profile; built 2026-10-19). Absent = none. */
  title: z.string().min(1).max(128).optional(),
  avatarUrl: z.string().url().optional(),
  role: MemberRole.default('member'),
  /** Absent from servers before 2026-09-29, whose members are all people. */
  kind: MemberKind.default('human'),
  /**
   * An agent's owner (spec §4 Agent members, 2026-09-29): the person who
   * added it and alone holds its keys. Absent for people.
   */
  ownerId: MemberId.optional(),
  /**
   * What an agent is underneath, and the path Harbor takes to reach it (spec
   * §4 Agent members, amended 2026-09-30). Set for every agent, absent for
   * people, fixed at creation. Open strings on the wire: a kind this client
   * doesn't know is drawn as a generic agent. AGENT_PAIRS is what Harbor accepts.
   */
  agentKind: z.string().min(1).max(32).optional(),
  agentConnection: z.string().min(1).max(32).optional(),
  /**
   * The platform instance the agent is, for a connection in
   * INSTANCE_CONNECTIONS (2026-10-05): Agent37's instance id. Not a secret.
   * Fixed at creation like the kind and connection: another instance is
   * another agent. Managed Hermes plugin members also carry their Maritime VM id (2026-11-27).
   */
  agentInstance: z.string().min(1).max(128).optional(),
  /**
   * A personal agent (spec §4 Agent members, 2026-10-26): only its owner may
   * invoke it, add it to a space or DM it; everyone still sees it and its
   * replies. Absent = a channel agent, which anyone sharing a space with it
   * may invoke. Fixed at creation; independent of the kind and connection.
   */
  personal: z.boolean().optional(),
  /**
   * A super agent (spec §4 Agent members, 2026-11-02): an agent an admin let
   * create agents, and delete the managed ones it created.
   * Absent = an ordinary agent, which creates none. Set only by an admin.
   */
  superAgent: SuperAgent.optional(),
  /**
   * A guest (spec §4 Guests, built 2026-12-10): a person from outside the
   * team, in the spaces they were invited to and nowhere else. A guest can't
   * browse or self-join spaces, sees only the people they share a space with,
   * and can't invite, create spaces or add agents. A flag and not a third
   * role: clients before this parse `role` strictly, and draw a guest as a
   * member. Absent = a full member. Never set on an agent or an admin.
   */
  guest: z.boolean().optional(),
  /**
   * The person's own agent on the server answers a message that mentions
   * them (2026-12-24, spec §8 Your Rowboat on the server): their own switch,
   * off unless they turn it on, read by every org member like the rest of
   * the profile. Absent = off. Never set on an agent. Since 2026-12-25 it is
   * on only while `home` is.
   */
  answersMentions: z.boolean().optional(),
  /**
   * The person turned their own agent on the server on (2026-12-24, spec §8
   * Your Rowboat on the server; the one switch for all of it since
   * 2026-12-25): they have a Home (`Space.home`), a channel of their own
   * beside their notes to self, where the agent hears everything they type
   * and where they connect their own apps for it, and `@rowboat` asks it in
   * any space they are in. Their own switch, off unless they turn it on.
   * Absent = off. Never set on an agent.
   */
  home: z.boolean().optional(),
  /**
   * The person's own agent looks without being asked (2026-12-25; part of
   * `home` on 2026-12-24): a quarter of an hour after something is said in
   * one of their spaces it reads what is new and tells them in their Home
   * what waits on them. Their own switch, on only while `home` is, off
   * unless they turn it on. Absent = off. Never set on an agent.
   */
  proactive: z.boolean().optional(),
  /**
   * An agent's instructions from its owner (2026-10-29, agent personalities):
   * how it should behave, in its owner's words, which its connector gives the
   * agent with every invocation (Invocation.instructions). Optional, set only
   * by the owner, read by every org member like the rest of the profile.
   * Absent for people and for agents without any.
   */
  instructions: z.string().min(1).max(AGENT_INSTRUCTIONS_MAX).optional(),
  /**
   * When the person deleted their account (2026-10-08, App Store 5.1.1(v)).
   * The member stays, name and all, so their messages keep their author;
   * clients mark them deactivated and leave them out of pickers. Harbor
   * refuses them as a sign-in, a DM, or an addition. Absent = active.
   */
  deactivatedAt: z.string().optional(),
  /**
   * When an admin removed the member from the org (spec §4 Roles, built
   * 2026-10-19): the member's state is `removed`. Like a deactivated
   * account, the row stays so their messages keep their author, and clients
   * mark them and leave them out of pickers. Unlike it, an invite accepted
   * by the same identity reactivates the row and clears this. Absent = active.
   */
  removedAt: z.string().optional(),
});
export type Member = z.infer<typeof Member>;

/** Managed creation alone assigns an instance to a plugin member (2026-11-27). */
export function isManagedHermesPlugin(member: Member | undefined): member is Member & { agentInstance: string } {
  return member?.agentKind === 'hermes' && member.agentConnection === 'plugin' && !!member.agentInstance;
}

/**
 * Who may create invites (spec §4 Invites and Roles, built 2026-10-19): any
 * member, Slack's default, or admins only. An admin sets it.
 */
export const InvitePolicy = z.enum(['members', 'admins']);
export type InvitePolicy = z.infer<typeof InvitePolicy>;

/** The org's settings any member may read and an admin sets (2026-10-19). */
export const OrgSettings = z.object({
  invitePolicy: InvitePolicy.default('members'),
  /**
   * Whether Ro, the built-in Jev agent, is on (spec §8 Jev, 2026-10-30): off,
   * it tags no one and clients leave it out of their agent lists and pickers.
   * It keeps its spaces, so on again it carries on there. Off until an admin
   * turns it on (2026-11-03, Arjun's call).
   */
});
export type OrgSettings = z.infer<typeof OrgSettings>;

/**
 * The org's own model key (spec §8 The space agent, 2026-12-20, Arjun: "each
 * org can set its own OpenRouter key"): while one is set, the space agents'
 * model calls go to OpenRouter on it, on `model`, and not to Rowboat's
 * gateway. The key itself is never on the wire again: `keyHint` is its last
 * four characters.
 */
export const OrgModelKey = z.object({
  provider: z.literal('openrouter'),
  keyHint: z.string(),
  model: z.string(),
  setBy: MemberId,
  setAt: z.string(),
});
export type OrgModelKey = z.infer<typeof OrgModelKey>;

/** A model the org's key reaches that can call tools, as OpenRouter names it. */
export const OrgModel = z.object({ id: z.string(), name: z.string() });
export type OrgModel = z.infer<typeof OrgModel>;

/**
 * Edit your own profile (spec §4 Member profile; built 2026-10-19): a field
 * left out is left alone. Both are trimmed; a name must keep a character, and
 * an empty title clears it. The avatar has its own byte route.
 */
/**
 * An agent's profile, set by its owner (2026-10-29): its description (the
 * profile's title, shown wherever it is listed) and its instructions. A field
 * left out is left alone; an empty one clears it.
 */
export const UpdateAgentProfile = z.object({
  title: z.string().max(128).optional(),
  instructions: z.string().max(AGENT_INSTRUCTIONS_MAX).optional(),
});
export type UpdateAgentProfile = z.infer<typeof UpdateAgentProfile>;

export const UpdateProfile = z.object({
  availability: Availability.optional(),
  displayName: z.string().max(128).optional(),
  title: z.string().max(128).optional(),
});
export type UpdateProfile = z.infer<typeof UpdateProfile>;

/**
 * The (kind, connection) pairs Harbor accepts when an agent is added (spec §4
 * Agent members, 2026-09-30). What Harbor does for an agent is looked up from
 * its pair, never stored: a pair whose connection is in HARBOR_RUN_CONNECTIONS
 * gets a connector Harbor runs; any other waits for whoever holds the agent's
 * key. A new pair is a line here, never a migration.
 */
export const REPLICAS_CODING_AGENTS = ['claude-code', 'codex', 'cursor', 'opencode', 'pi', 'muse-code'] as const;
/** Conductor runs Claude Code first; Codex and Cursor once their transcripts are read (2026-10-06). */
export const CONDUCTOR_CODING_AGENTS = ['claude-code'] as const;
/** The general agents Agent37 hosts that Harbor drives through its API (2026-10-01): coding harnesses wait. */
export const AGENT37_AGENTS = ['hermes', 'openclaw'] as const;
/** The runtimes Maritime hosts that Harbor drives through its exec API (2026-10-26): each turn is the runtime's own CLI, run in the agent's VM. */
export const MARITIME_AGENTS = ['hermes', 'claude-code', 'codex'] as const;
/**
 * The agents Rowboat runs on its trial credit (spec §8 Maritime, 2026-10-27):
 * what a super agent's request needs nothing more for, so Harbor creates it
 * alone (2026-11-02). Every other agent needs its owner's details.
 */
export const TRIAL_KINDS = ['hermes', 'codex'] as const;
/**
 * The coding agents the desktop app runs on its owner's own computer
 * (2026-10-28, local agents): the app holds the agent's key and drives the
 * owner's own Claude Code or Codex, signed in as them. Harbor runs nothing.
 */
export const LOCAL_CODING_AGENTS = ['claude-code', 'codex'] as const;
export const LOCAL_CONNECTION = 'local';
/**
 * Grok Bot as an agent (2026-12-09, Arjun): xAI runs it, so Harbor can only
 * wake it. A Grok Bot routine with a webhook trigger gives its owner a URL and
 * a key; Harbor POSTs there when the agent is asked for something, and the run
 * reads its work and answers through the agent's own MCP address
 * (`/mcp/a/<key>`), which Grok Bot's connector settings take as a URL.
 */
export const WEBHOOK_CONNECTION = 'webhook';
export const WEBHOOK_AGENTS = ['grok'] as const;
/**
 * Connections whose platform credential its owner can only make after the
 * agent exists (2026-12-09): the routine needs the agent's MCP address before
 * it can be made, and only then has the URL Harbor wakes it on. Added without
 * one; the connector waits until it is set.
 */
export const CREDENTIAL_LATER_CONNECTIONS: readonly string[] = [WEBHOOK_CONNECTION];
/**
 * Muse as an agent (2026-12-17, Harshvardhan's plan in rowboat "muse agents").
 * Meta runs Muse and nothing outside can call it, and Muse keeps a key only in
 * its connector's secure field, never in a URL. So Harbor leaves a note at a
 * public address of the agent's own (its signal: only whether work waits, and
 * since when) and Muse checks it every few seconds; when it changes, Muse
 * signs in to `/mcp` with the agent's key and reads the work. Harbor never
 * calls it, and fails work no check picks up.
 */
export const WATCH_CONNECTION = 'watch';
export const WATCH_AGENTS = ['muse'] as const;
/** Connections that take no platform credential, ever (2026-12-17): Harbor runs their connector but calls no one. */
export const NO_CREDENTIAL_CONNECTIONS: readonly string[] = [WATCH_CONNECTION];
/**
 * What an agent's owner sees of its signal (2026-12-17, Muse): the address
 * to give the agent, when the agent last checked it, and the last test:
 * when it was sent and when the agent answered it by reading its work.
 */
export const AgentSignal = z.object({
  url: z.string().url(),
  polledAt: z.iso.datetime().optional(),
  testedAt: z.iso.datetime().optional(),
  testAnsweredAt: z.iso.datetime().optional(),
});
export type AgentSignal = z.infer<typeof AgentSignal>;
/**
 * What the signal's public address says (2026-12-17; its shape since Roma's,
 * roma.app/agents/muse.md): what happened after the caller's cursor, and the
 * cursor to send next. An event is an opaque id, a type and a time, never
 * what, where or whose: `work` is an invocation waiting for the agent, `ping`
 * a test from its owner. Nothing new: no events and the same cursor.
 */
export const SignalEvent = z.object({ id: z.string(), type: z.enum(['work', 'ping']), at: z.iso.datetime() });
export type SignalEvent = z.infer<typeof SignalEvent>;
export const SignalNote = z.object({ events: z.array(SignalEvent), cursor: z.string() });
export type SignalNote = z.infer<typeof SignalNote>;
export const AGENT_PAIRS: ReadonlyArray<{ kind: string; connection: string }> = [
  { kind: 'custom', connection: 'contract' },
  { kind: 'hermes', connection: 'plugin' },
  ...REPLICAS_CODING_AGENTS.map((kind) => ({ kind, connection: 'replicas' })),
  ...AGENT37_AGENTS.map((kind) => ({ kind, connection: 'agent37' })),
  ...CONDUCTOR_CODING_AGENTS.map((kind) => ({ kind, connection: 'conductor' })),
  ...MARITIME_AGENTS.map((kind) => ({ kind, connection: 'maritime' })),
  ...LOCAL_CODING_AGENTS.map((kind) => ({ kind, connection: LOCAL_CONNECTION })),
  // Integrations (2026-10-03): the service's own API, called on a command, its kind and connection one name.
  { kind: 'posthog', connection: 'posthog' },
  { kind: 'cal', connection: 'cal' },
  { kind: 'attio', connection: 'attio' },
  // Grok Bot (2026-12-09): woken, never run, by Harbor.
  ...WEBHOOK_AGENTS.map((kind) => ({ kind, connection: WEBHOOK_CONNECTION })),
  // Muse (2026-12-17): checks its signal; Harbor never calls it.
  ...WATCH_AGENTS.map((kind) => ({ kind, connection: WATCH_CONNECTION })),
];
/** Connections whose connector Harbor runs, calling the platform with a credential it holds (spec §8 Connectors). */
export const HARBOR_RUN_CONNECTIONS: readonly string[] = ['replicas', 'agent37', 'conductor', 'maritime', 'posthog', 'cal', 'attio', WEBHOOK_CONNECTION, WATCH_CONNECTION];
/**
 * Connections whose agent is one instance on the platform (2026-10-05): the
 * agent is added with it, and Harbor checks the instance runs the agent's kind.
 * An Agent37 instance keeps its own memory and files, so it is the agent. A
 * Maritime agent is a VM with a persistent volume (2026-10-26): the same.
 */
export const INSTANCE_CONNECTIONS: readonly string[] = ['agent37', 'maritime'];
/**
 * Connections whose agents are always personal (2026-10-28): a local agent
 * runs commands on its owner's computer, so only its owner may invoke it.
 * Added personal whatever the request says, and never switched to channel.
 */
export const PERSONAL_ONLY_CONNECTIONS: readonly string[] = [LOCAL_CONNECTION];
/**
 * An agent Harbor itself is (2026-10-07, Jev): built into the org, on the
 * deployment's own key, so no person adds it, owns it or holds a key for it.
 * Never in AGENT_PAIRS: people add it to spaces like any agent, but never
 * create one. Jev is TypeSafe's decision model; it reads every message in
 * its spaces and tags whoever a message needs (spec §8 Jev).
 */
export const BUILT_IN_CONNECTION = 'builtin';
export const JEV_KIND = 'jev';

/**
 * A space's own agent (spec §8 The space agent, 2026-12-02): the agent an
 * admin turns on for one space, which Harbor runs itself on the agent loop
 * the desktop app runs (@rowboat/agent-runtime). Its kind on the built-in
 * connection. Never in AGENT_PAIRS: no person adds one from the Agents page;
 * it comes and goes with its space's switch (api.ts setSpaceAgent), and the
 * admin who turned it on owns it like any agent they added.
 */
export const SPACE_AGENT_KIND = 'rowboat';
/**
 * A space agent's name when no one gives it one (2026-12-02): the space's,
 * so a mention reads as asking the space. Kept in step with the space's name
 * until its owner names it otherwise (Spaces.renameSpace).
 */
export function defaultSpaceAgentName(spaceName: string): string {
  return `${spaceName} agent`.slice(0, 128);
}
/** Whether a member is a space's own agent. */
export function isSpaceAgent(member: { kind?: string; agentKind?: string | undefined; agentConnection?: string | undefined } | undefined): boolean {
  return member?.kind === 'agent' && member.agentKind === SPACE_AGENT_KIND && member.agentConnection === BUILT_IN_CONNECTION;
}

/**
 * A space connection's member (spec §8 Space connections, 2026-11-28): the
 * author of the updates a connected app posts in one space. Made by Harbor
 * when an admin connects the app and gone with the connection, so never in
 * AGENT_PAIRS: no person adds one, holds a key for it, or asks it anything.
 * Clients draw it with its app's logo and leave it out of pickers.
 */
export const CONNECTION_KIND = 'connection';
export const COMPOSIO_CONNECTION = 'composio';
/** Whether a member is a space connection's. */
export function isConnectionMember(member: { kind?: string; agentKind?: string | undefined } | undefined): boolean {
  return member?.kind === 'agent' && member.agentKind === CONNECTION_KIND;
}

/** Integrations that answer only commands (2026-10-03): a reply in words would get "I don't know". */
export const COMMAND_CONNECTIONS: readonly string[] = ['posthog', 'cal', 'attio'];

/**
 * Whether a person's message that mentions nobody may reach this agent
 * (spec §8, amended 2026-12-02, "agent onboarding" in rowboat): a reply in a
 * thread the agent started, and in a space where its own agent is the only
 * one listening, every message. Not Ro, which tags and never converses; not
 * a connection's member, which no one asks anything; not a command bot; not
 * someone else's personal agent, which would only refuse. Harbor and the
 * composers decide with this one rule.
 */
export function takesUnaddressed(
  member: { kind?: string; agentKind?: string | undefined; agentConnection?: string | undefined; personal?: boolean | undefined; ownerId?: string | undefined } | undefined,
  authorId: string,
): boolean {
  if (member?.kind !== 'agent') return false;
  if (member.agentKind === JEV_KIND || member.agentKind === CONNECTION_KIND) return false;
  if (member.agentConnection && COMMAND_CONNECTIONS.includes(member.agentConnection)) return false;
  return !(member.personal && member.ownerId !== authorId);
}

/**
 * Whether a shared space is one person and its own agent (2026-12-02): the
 * first space a new org's founder lands in. There every message the person
 * sends reaches the agent, as in a DM, so a new user talks to it before
 * learning mentions. Other agents don't count; a second person ends it.
 */
export function aloneWithSpaceAgent(
  space: { kind?: string; agentId?: string | undefined },
  members: ReadonlyArray<{ id: string; kind?: string; deactivatedAt?: string | undefined; removedAt?: string | undefined }>,
  authorId: string,
): boolean {
  if (space.kind !== 'shared' || !space.agentId) return false;
  const people = members.filter((m) => m.kind === 'human' && !m.deactivatedAt && !m.removedAt);
  return people.length === 1 && people[0]!.id === authorId;
}

/**
 * What a super agent may ask for (spec §4 Agent members, 2026-11-02): an
 * agent Rowboat runs (no connection, one of MARITIME_AGENTS), or any pair in
 * AGENT_PAIRS but a local one, which is personal and so can't be handed work.
 */
export function superAgentMayCreate(kind: string, connection?: string): boolean {
  if (connection === undefined) return (MARITIME_AGENTS as readonly string[]).includes(kind);
  return connection !== LOCAL_CONNECTION && isAgentPair(kind, connection);
}

/**
 * A super agent's create its owner sets up (2026-11-02): every agent but one
 * Rowboat runs on its trial credit needs the owner's details (a platform key,
 * an instance, an Anthropic key, or setting it up where it runs). Its card is
 * a setup card: the owner completes it by adding or creating the agent with
 * the approval's id as `request`, or denies it; allowing it alone does nothing.
 */
export function ownerSetsUp(action: ApprovalAction): boolean {
  return action.kind === 'create_agent' && (action.connection !== undefined || !(TRIAL_KINDS as readonly string[]).includes(action.agentKind));
}

/**
 * A setup card its owner can finish in the chat (2026-12-02): one that needs
 * only a key, which they hand the super agent as a message secret, rather
 * than setting the agent up where it runs (plugin, contract).
 */
export function setupTakesKeyInChat(action: ApprovalAction): boolean {
  return ownerSetsUp(action) && action.kind === 'create_agent' && (action.connection === undefined || (HARBOR_RUN_CONNECTIONS.includes(action.connection) && !CREDENTIAL_LATER_CONNECTIONS.includes(action.connection) && !NO_CREDENTIAL_CONNECTIONS.includes(action.connection)));
}

export function isAgentPair(kind: string, connection: string): boolean {
  return AGENT_PAIRS.some((pair) => pair.kind === kind && pair.connection === connection);
}

/**
 * A credential an agent member presents as itself (spec §4, 2026-09-29): a
 * bearer secret the org stores only as a hash. The secret is shown once, at
 * creation (AgentKeySecret); every other read is this metadata.
 */
export const AgentKey = z.object({
  id: z.string().min(1).max(64),
  agentId: MemberId,
  createdBy: MemberId,
  createdAt: z.iso.datetime(),
  lastUsedAt: z.iso.datetime().optional(),
  revokedAt: z.iso.datetime().optional(),
});
export type AgentKey = z.infer<typeof AgentKey>;

/** A key at the one moment its secret exists outside the agent: the response that created it. */
export const AgentKeySecret = AgentKey.extend({ secret: z.string().startsWith('rbk_') });
export type AgentKeySecret = z.infer<typeof AgentKeySecret>;

/**
 * The platform credential Harbor holds for an agent it reaches through that
 * platform (spec §8 Connectors, 2026-09-30), as its owner sees it: only its
 * last characters. The secret is sealed and never read back. `rejectedAt` is
 * set when the platform refused it, and cleared when it is replaced.
 */
export const AgentCredential = z.object({
  hint: z.string().max(16),
  setBy: MemberId,
  setAt: z.iso.datetime(),
  rejectedAt: z.iso.datetime().optional(),
  rejectedReason: z.string().max(280).optional(),
});
export type AgentCredential = z.infer<typeof AgentCredential>;

/**
 * Where a platform agent's alerts land (spec §8 Alerts, 2026-10-03): the
 * service posts to a secret address, and the agent posts what it says into
 * this space. The address is shown once, when it is set; the org keeps its hash.
 */
export const AgentHook = z.object({
  spaceId: SpaceId,
  setBy: MemberId,
  setAt: z.iso.datetime(),
});
export type AgentHook = z.infer<typeof AgentHook>;

/**
 * A managed agent's hosting (spec §8 Maritime, 2026-10-26): Rowboat's own
 * account on the platform runs it, created from the app rather than connected
 * to. `creating` until the platform has it, `deploying` while it boots,
 * `checking` while Harbor proves it answers a command, then `ready`; `failed`
 * says why; `deleting` until the platform confirms, then `deleted`.
 */
export const HostingStatus = z.enum(['creating', 'deploying', 'checking', 'ready', 'failed', 'deleting', 'deleted']);
export type HostingStatus = z.infer<typeof HostingStatus>;
/**
 * Who pays for a managed agent's model calls (spec §8 Maritime, 2026-10-27):
 * Rowboat's trial credit on the platform, there to try the agent, or the
 * owner's own provider key, where every agent is meant to end up. The trial
 * is one-shot: it closes when its cap is reached, when it expires, or the
 * moment a key is added, and never reopens. `credits` (2026-11-04, billing
 * for managed agents): on a deployment that bills, Hermes calls the model
 * through Rowboat's LLM gateway on its owner's Rowboat credits, as the
 * desktop app does; there is no trial there.
 */
export const HostingFunding = z.enum(['trial', 'own', 'credits']);
export type HostingFunding = z.infer<typeof HostingFunding>;
/** Where an agent's model access is from: a provider its owner holds a key for, or `chatgpt`, the ChatGPT plan its owner signed Codex in to from the Terminal (2026-10-30; no key, so `keyHint` is empty). */
export const LlmProvider = z.enum(['openai', 'anthropic', 'openrouter', 'chatgpt']);
export type LlmProvider = z.infer<typeof LlmProvider>;
/** The providers each managed kind runs on with its owner's key; the first is the one offered first. */
export const LLM_PROVIDERS: Readonly<Record<string, readonly LlmProvider[]>> = { hermes: ['openai', 'anthropic', 'openrouter'], codex: ['openai'], 'claude-code': ['anthropic'] };
export const HostingTrial = z.object({
  /** When the trial ends by time, whatever is left of its credit. */
  endsAt: z.iso.datetime(),
  closedAt: z.iso.datetime().optional(),
  closedReason: z.enum(['exhausted', 'expired', 'own_key', 'sign_in']).optional(),
});
export type HostingTrial = z.infer<typeof HostingTrial>;
export const HostingLlm = z.object({
  provider: LlmProvider,
  /** The key's last characters: enough to recognise it, never to use it; empty for a sign-in. */
  keyHint: z.string().max(16),
  /** The runtime's default model from then on, when the owner named one. */
  model: z.string().max(128).optional(),
  setBy: MemberId,
  setAt: z.iso.datetime(),
});
export type HostingLlm = z.infer<typeof HostingLlm>;
/** What the platform says the agent has drawn on Rowboat's credit this period. */
export const HostingSpend = z.object({
  spentCents: z.number(),
  limitCents: z.number().optional(),
  limitReached: z.boolean(),
  periodEnd: z.string().max(64).optional(),
});
export type HostingSpend = z.infer<typeof HostingSpend>;

/**
 * What a billed agent has cost this calendar month (UTC), as the platform
 * counts it (2026-11-04): the machine, and any model calls the platform
 * itself served. Model calls through Rowboat's gateway are on the owner's
 * Rowboat usage instead.
 */
export const HostingUsage = z.object({
  periodStart: z.iso.datetime(),
  machineCents: z.number(),
  llmCents: z.number(),
});
export type HostingUsage = z.infer<typeof HostingUsage>;

export const AgentHosting = z.object({
  provider: z.literal('maritime'),
  status: HostingStatus,
  /** The platform's own id for the agent, once it exists there. */
  externalId: z.string().max(128).optional(),
  error: z.string().max(1000).optional(),
  funding: HostingFunding,
  /** The trial, for an agent that started on one: when it ends, and once closed, why. */
  trial: HostingTrial.optional(),
  /** The owner's key, once the agent runs on one. */
  llm: HostingLlm.optional(),
  /**
   * The agent bills to its owner's Rowboat plan (2026-11-04): its machine at
   * the platform's own cost, and on `credits` its model calls too. Absent on a
   * deployment that does not bill.
   */
  billed: z.literal(true).optional(),
  createdBy: MemberId,
  /** The super agent that asked for it (2026-11-02), when one did; `createdBy` is then that agent's owner. */
  requestedBy: MemberId.optional(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AgentHosting = z.infer<typeof AgentHosting>;

/**
 * Managing a managed agent's VM (spec §8 Maritime, the management area,
 * 2026-10-27): what the platform says about the machine, its environment
 * variables, a command run on it, its logs, files, skills and triggers. The
 * owner or an admin, render face only, through Harbor with the deployment's
 * own platform key. Shapes are Harbor's, not the platform's, kept small.
 */
/**
 * A managed agent's machine size (2026-11-04, "billing" in Main): what it has,
 * what the platform lets it have, and what each memory size is estimated to
 * cost. Every number is the platform's own, read live: the range from its
 * account limits, the estimate from its published rate. The estimate is only
 * that; a billed agent pays the platform's exact cost for what it ran.
 * `resizable` is false, with `reason`, when the owner may not change it (a
 * plan without bigger machines, a deployment that does not bill).
 */
export const HostingSize = z.object({
  memMb: z.number().int().optional(),
  diskGb: z.number().optional(),
  vcpus: z.number().optional(),
  memOptions: z.array(z.object({ memMb: z.number().int(), centsPerMonth: z.number().optional() })).max(64),
  maxDiskGb: z.number().optional(),
  resizable: z.boolean(),
  reason: z.string().max(300).optional(),
  upgradeUrl: z.url().optional(),
});
export type HostingSize = z.infer<typeof HostingSize>;

export const HostingMachine = z.object({
  /** The platform's word: `sleeping`, `active`, `deploying`, `error`, `stopped`, … */
  status: z.string().max(32),
  /** The platform's billing tier, when it says one. */
  tier: z.string().max(32).optional(),
});
export type HostingMachine = z.infer<typeof HostingMachine>;

export const HostingEnvVar = z.object({
  key: z.string().min(1).max(256),
  /** Absent for a secret: the platform keeps it, nobody reads it back. */
  value: z.string().max(4096).optional(),
  secret: z.boolean(),
  /** The platform's note on the variable, when it has one. */
  warning: z.string().max(500).optional(),
});
export type HostingEnvVar = z.infer<typeof HostingEnvVar>;

export const HostingPowerAction = z.enum(['restart', 'sleep', 'wake', 'reload']);
export type HostingPowerAction = z.infer<typeof HostingPowerAction>;

/** One command run on the VM: submitted at once, then read until it ends. */
export const HostingExecution = z.object({
  id: z.string().max(128),
  /** `running`, `completed`, `cancelled`, `failed`. */
  status: z.string().max(32),
  exitCode: z.number().int().nullable().optional(),
  stdout: z.string().optional(),
  stderr: z.string().optional(),
});
export type HostingExecution = z.infer<typeof HostingExecution>;

/** A console into the VM (2026-10-30): the platform's terminal socket and a token that opens it for a few minutes, as root. */
export const HostingConsole = z.object({
  /** The WebSocket to open (`wss://…/api/agents/{id}/terminal`); the token goes on it as `?token=`. */
  url: z.string().max(1024),
  token: z.string().max(4096),
  expiresAt: z.string(),
});
export type HostingConsole = z.infer<typeof HostingConsole>;

/**
 * A device sign-in started on the VM (2026-12-05): Harbor runs the runtime's own device login there
 * (`codex login --device-auth`) and hands back the page to open and the one-time code to enter, so the owner
 * signs in from the agent's page without a terminal. The login waits on the VM until `expiresAt`.
 */
export const HostingDeviceSignIn = z.object({
  url: z.string().max(1024),
  code: z.string().max(64),
  expiresAt: z.string(),
});
export type HostingDeviceSignIn = z.infer<typeof HostingDeviceSignIn>;

export const HostingLogLine = z.object({
  id: z.string().max(128),
  level: z.string().max(32),
  message: z.string(),
  timestamp: z.string().max(64),
  source: z.string().max(64),
});
export type HostingLogLine = z.infer<typeof HostingLogLine>;

export const HostingFileEntry = z.object({
  name: z.string().max(512),
  path: z.string().max(2048),
  kind: z.enum(['file', 'dir', 'other']),
  size: z.number().int().nonnegative().optional(),
  modifiedAt: z.string().max(64).optional(),
});
export type HostingFileEntry = z.infer<typeof HostingFileEntry>;

/** A skill on the VM, or one the platform's catalog offers (`installed` false). */
export const HostingSkill = z.object({
  name: z.string().max(256),
  description: z.string().max(2000).optional(),
  version: z.string().max(64).optional(),
  installed: z.boolean(),
});
export type HostingSkill = z.infer<typeof HostingSkill>;

/** A trigger the platform fires on the agent: a schedule (cron) with the prompt it sends. */
export const HostingTrigger = z.object({
  id: z.string().max(128),
  type: z.string().max(32),
  enabled: z.boolean(),
  /** The platform's config for the trigger, passed through: `schedule`, `prompt`, … */
  config: z.record(z.string(), z.unknown()),
});
export type HostingTrigger = z.infer<typeof HostingTrigger>;

/** An agent with its keys, as the Agents screen lists them, its platform credential and alert hook when Harbor runs its connector, and its hosting when Rowboat runs it. */
/**
 * One instance a platform key reaches, for the Add flow (2026-11-02, setup
 * through Harbor so it works on the web): an Agent37 instance or a Maritime
 * agent. `kind` is the Rowboat kind it runs, absent when it runs none Rowboat
 * drives or its record does not say; `template` says what it runs then.
 */
export const PlatformInstance = z.object({
  id: z.string().min(1).max(128),
  name: z.string().max(256).nullable(),
  status: z.string().max(64),
  template: z.string().max(128),
  kind: z.string().max(32).optional(),
});
export type PlatformInstance = z.infer<typeof PlatformInstance>;

/** What a super agent's create or delete did: done now, or waiting on its owner's card. */
export const SuperAgentResult = z.object({
  /**
   * `needs_instance` (complete_agent_setup, 2026-12-02): the key reaches
   * the platform, but the agent is one of its instances and none was named;
   * `instances` lists the ones the key reaches.
   */
  status: z.enum(['done', 'pending', 'needs_instance']),
  /** The agent created or deleted, when done. */
  agent: Member.optional(),
  hosting: AgentHosting.optional(),
  /** The card its owner decides on, when pending. */
  approval: Approval.optional(),
  /** What the owner's key reaches, when `needs_instance`; `canCreate` when Rowboat can make a new one there. */
  instances: z.array(PlatformInstance).optional(),
  canCreate: z.boolean().optional(),
  /**
   * The message in which Harbor handed the new agent's Rowboat key to its
   * owner as a secret (2026-12-02), when the agent's platform needs the key
   * placed there by hand for the Spaces tools (Replicas, Agent37).
   */
  keyMessageId: MessageId.optional(),
});

export type SuperAgentResult = z.infer<typeof SuperAgentResult>;

export const AgentListing = z.object({ agent: Member, keys: z.array(AgentKey), credential: AgentCredential.optional(), hook: AgentHook.optional(), hosting: AgentHosting.optional() });
export type AgentListing = z.infer<typeof AgentListing>;

/**
 * What a space IS at the org level (direct messages, 2026-09-07). `shared` =
 * the ordinary space: invites, leave, files, feed. `direct` = a DM: the SAME
 * container on the same substrate (stream, threads, files, offsets, agent
 * sessions all unchanged), with a FIXED membership — exactly `participants`,
 * no invites, no leave — and private forever: any later access path that
 * opens spaces to non-members (browse, self-join) MUST require `shared`.
 * Defaulted so payloads from pre-DM servers still parse as shared spaces.
 */
export const SpaceKind = z.enum(['shared', 'direct']);
export type SpaceKind = z.infer<typeof SpaceKind>;

export const SpaceVisibility = z.enum(['private', 'open']);
export type SpaceVisibility = z.infer<typeof SpaceVisibility>;

export const Space = z.object({
  id: SpaceId,
  /**
   * Display name of a shared space. A direct space carries a constant
   * placeholder — nothing is stored to go stale; clients label a DM by its
   * other participant's CURRENT display name (listMembers on the space).
   */
  name: z.string().min(1).max(128),
  createdAt: z.iso.datetime(),
  kind: SpaceKind.default('shared'),
  /** Old payloads and existing spaces stay private (spec §5, 2026-09-22). */
  visibility: SpaceVisibility.default('private'),
  /**
   * Direct spaces only: the fixed member set, sorted — the DM's identity.
   * Absent on shared spaces. ONE element = the member's self-DM (notes to
   * self, 2026-09-08): the same private space, reachable from every device
   * and by the member's own agent.
   */
  participants: z.array(MemberId).min(1).optional(),
  /**
   * Whose Home this is (2026-12-25, spec §8 Your Rowboat on the server): the
   * member id of the one person in it. A channel since 2026-12-26 (Arjun:
   * "Just make it a channel"): a private shared space like any other, with
   * a channel's settings, connections and agents, made when they first turn
   * their own agent on (`Member.home`) and kept after. What marks it: nobody
   * else is ever added, and its agent is that person's own, which hears
   * everything they type there. Absent on every other space, their notes to
   * self included. Listed to its person only, and only while their agent is
   * on; a client that does not know the mark shows a private channel named
   * Home.
   */
  home: MemberId.optional(),
  /**
   * Archived (spec §6, built 2026-10-13): refuses writes, stays readable.
   * Listings still carry it — the client files it under Archived. Old
   * payloads and every existing space are live. A DM is never archived.
   */
  archived: z.boolean().default(false),
  /**
   * The space graph is on (spec §8 Space graph, 2026-11-12): an admin's
   * switch, off until set, never on for a DM. While on, Harbor sends the
   * space's messages to Jev to be judged. Old payloads read as off.
   */
  graph: z.boolean().default(false),
  /**
   * A default space (spec §5 answer 3, built 2026-10-19): everyone who
   * accepts an invite to the org joins it. Only a shared open space can be
   * one, and only an admin sets it. Old payloads and every existing space
   * are not defaults.
   */
  isDefault: z.boolean().default(false),
  /**
   * An autonomous space (2026-12-02, Arjun: "autonomous channels"): one its
   * DRI, an agent, runs without anyone having to step in. People may still
   * post and change tasks; nothing waits on them. What it is for is its
   * charter, the file CHARTER.md in the space. Absent or false: a regular
   * space, as every space before it is. Optional, not defaulted, so the
   * many places that write a space whole need not name it.
   */
  autonomous: z.boolean().optional(),
  /**
   * The agent that runs an autonomous space, a member of it (spec §5
   * Autonomous spaces). It hears what no one else is asked: a person's
   * message that mentions no one, a task opened for no one, and every task
   * that is finished, blocked or ready for review. Absent on a regular
   * space, and on an autonomous one whose DRI has left, until a member names
   * another.
   */
  dri: MemberId.optional(),
  /**
   * The space's own agent (spec §8 The space agent, 2026-12-02): the member
   * Harbor runs for this space while an admin has it turned on. Absent = the
   * space has none, as every space before it and every DM.
   */
  agentId: MemberId.optional(),
  /**
   * Who may ask the space's own agent for something in a space that is not
   * its own (2026-12-19, Arjun: "only the owner or members of the home
   * channel can invoke it if that flag is set"). True: its owner, the
   * members of this space, and the agent it reports to; anyone else's
   * mention of it there is refused. Absent or false: anyone in a space it is
   * in, as any agent. It bills to whoever turned it on, so this keeps its
   * use to the people it was turned on for. An org admin sets it, with the
   * agent's switch.
   */
  agentHomeOnly: z.boolean().optional(),
  /**
   * Whether the space's own agent looks in on the space after something is
   * said there (2026-12-24, "Home" in rowboat, Arjun: "add a toggle called
   * proactive, use that to enable the 15 minute thing"; spec §8 The space
   * agent). True: a quarter of an hour after the first new message it reads
   * what is new and does what it finds needs doing. Absent or false: it
   * works only when asked. An org admin sets it, with the agent's switch,
   * since each look is a model call that bills to whoever turned the agent
   * on.
   */
  agentProactive: z.boolean().optional(),
  /**
   * The space this one reports to (2026-12-18, "channel agents joining other
   * channels" in rowboat; reporting.ts): a shared space an admin names, and
   * optionally the agent in it this space's agent reports to. While it is
   * set, this space's own agent is in that space as a visitor
   * (Membership.visitingFrom); nothing joins this one. Absent: the space reports to none, as every
   * space before it. A reader who is not in that space is told its id alone.
   */
  reportsTo: z.object({ spaceId: SpaceId, agent: MemberId.optional() }).optional(),
});
export type Space = z.infer<typeof Space>;

export const Membership = z.object({
  spaceId: SpaceId,
  memberId: MemberId,
  joinedAt: z.iso.datetime(),
  /**
   * Set on the membership a space's own agent has in any space but its own
   * (2026-12-18, reporting.ts): the space it is the agent of. It is there
   * because its space reports to this one, or because a member added it
   * (2026-12-19), and in both it may do what any member may. Absent on every
   * other membership.
   */
  visitingFrom: SpaceId.optional(),
});
export type Membership = z.infer<typeof Membership>;

/**
 * The deliberate conversation object (spec §7, annotation model 2026-09-01):
 * one row POINTING AT a thread's root message, carrying the stated goal
 * (title) and the archived flag. It contains no messages — deleting it
 * ("convert back to thread") loses nothing, archiving it hides nothing.
 * At most one topic per root; durable identity (agent sessions, presence,
 * unread) keys on the root message, never on this row. "Topic" is the wire
 * and storage name on purpose — the UI label ("Discussions" today) may drift
 * without a contract round. A plain reply chain with no row is a "thread".
 */
export const Topic = z.object({
  id: TopicId,
  spaceId: SpaceId,
  /** The thread this annotates: a stream root message (never a reply). */
  rootMessageId: MessageId,
  /** The stated goal, required at creation — the one deliberate ceremony. */
  title: z.string().min(1).max(256),
  createdBy: Attribution,
  createdAt: z.iso.datetime(),
  /** Off the rail. Nothing else anywhere changes; a new reply revives (un-archives). */
  archived: z.boolean(),
  /**
   * The one file this discussion is about (2026-09-11): a space asset the
   * UI opens beside the thread, by id — a rename never touches the link, and
   * a trashed file is simply an id the live listing does not know until it
   * is restored. Set via createTopic.documentAssetId or manageTopic
   * attach_document/detach_document.
   */
  documentAssetId: AssetId.optional(),
});
export type Topic = z.infer<typeof Topic>;

/** The payload of `topic_removed`: the row is gone, the thread is untouched. */
export const TopicRemoval = z.object({
  spaceId: SpaceId,
  topicId: TopicId,
  rootMessageId: MessageId,
  by: Attribution,
  at: z.iso.datetime(),
});
export type TopicRemoval = z.infer<typeof TopicRemoval>;

/** The emoji itself ("👍", ZWJ sequences included), rendered verbatim — never a :name:. */
export const ReactionEmoji = z
  .string()
  .min(1)
  .max(32)
  .refine((e) => !/\s/.test(e), 'an emoji has no whitespace');
export type ReactionEmoji = z.infer<typeof ReactionEmoji>;

/**
 * One member's reaction to one message — a per-(member, emoji) toggle, Slack
 * semantics. Attribution follows the contract's one rule (principle 4): the
 * act belongs to a member, `by.actingMode` says how it happened. `threadRoot`
 * mirrors the message's (absent = a stream root) so live clients route the
 * event without a lookup.
 */
export const Reaction = z.object({
  spaceId: SpaceId,
  messageId: MessageId,
  threadRoot: MessageId.optional(),
  emoji: ReactionEmoji,
  by: Attribution,
  at: z.iso.datetime(),
});
export type Reaction = z.infer<typeof Reaction>;

/** Display aggregate: who reacted with one emoji, in first-reacted order. */
export const ReactionGroup = z.object({
  emoji: ReactionEmoji,
  memberIds: z.array(MemberId).min(1),
  /** Latest reaction event represented by this group; absent on older servers. */
  lastOffset: StreamOffset.optional(),
});
export type ReactionGroup = z.infer<typeof ReactionGroup>;

/**
 * One poll answer, immutable once posted. `id` is server-assigned (1..n in
 * creation order) — votes and events key on it, never on array position.
 */
export const PollAnswer = z.object({
  id: z.number().int().min(1),
  text: z.string().min(1).max(55),
  emoji: ReactionEmoji.optional(),
});
export type PollAnswer = z.infer<typeof PollAnswer>;

/** Display aggregate: who voted for one answer. Votes are visible by design (the Discord posture). */
export const PollVoteGroup = z.object({
  answerId: z.number().int().min(1),
  memberIds: z.array(MemberId).min(1),
});
export type PollVoteGroup = z.infer<typeof PollVoteGroup>;

/**
 * A poll riding on a message (the Discord model: a field, not a message
 * kind). The definition — question, answers, expiry, multiselect — is
 * immutable once posted; only `endedAt` (early close) and the folded `votes`
 * move. A poll is closed when `endedAt` is set OR `expiresAt` has passed —
 * expiry is lazy, no server job fires; clients and the vote route both
 * compute it from data already on the wire. Like `reactions`, `votes` is
 * folded live state on reads; the copy inside a stored `message` event is
 * the at-post snapshot (empty).
 */
export const Poll = z.object({
  question: z.string().min(1).max(300),
  answers: z.array(PollAnswer).min(2).max(10),
  allowMultiselect: z.boolean().default(false),
  expiresAt: z.iso.datetime(),
  /** Set when the author ended the poll early; natural expiry never sets it. */
  endedAt: z.iso.datetime().optional(),
  votes: z.array(PollVoteGroup).default([]),
});
export type Poll = z.infer<typeof Poll>;

/**
 * One member's vote toggle on one poll answer — the payload of `poll_vote`.
 * Per-(member, answer), reaction semantics; on single-select polls the org
 * moves a vote by emitting a `removed` then an `added` under one lock.
 */
export const PollVote = z.object({
  spaceId: SpaceId,
  threadRoot: MessageId.optional(),
  messageId: MessageId,
  answerId: z.number().int().min(1),
  by: Attribution,
  at: z.iso.datetime(),
});
export type PollVote = z.infer<typeof PollVote>;

/** The author closing their poll early — the payload of `poll_ended`. */
export const PollEnd = z.object({
  spaceId: SpaceId,
  threadRoot: MessageId.optional(),
  messageId: MessageId,
  by: Attribution,
  at: z.iso.datetime(),
});
export type PollEnd = z.infer<typeof PollEnd>;

/** An IANA time zone name the runtime knows ("America/Los_Angeles", "UTC"). */
export const TimeZone = z.string().min(1).max(100).refine((value) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}, 'expected an IANA time zone');
export type TimeZone = z.infer<typeof TimeZone>;

export const CalendarEntryId = Ulid;
export type CalendarEntryId = z.infer<typeof CalendarEntryId>;

/**
 * How a calendar entry repeats (2026-11-28, "channel calendar" in rowboat):
 * daily, weekly or monthly, the whole series edited as one. Occurrences are
 * computed, never stored (calendar.ts `expandOccurrences`), in the entry's
 * time zone, so 9:00 stays 9:00 across a daylight-saving change. A monthly
 * entry repeats on its start's day of the month and skips months without it.
 */
export const CalendarRecurrence = z.object({
  freq: z.enum(['daily', 'weekly', 'monthly']),
  /** Every `interval` days, weeks or months. */
  interval: z.number().int().min(1).max(99).default(1),
  /** Weekly only: the days it falls on, 0 = Sunday to 6 = Saturday. Absent = the start's weekday. */
  weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).optional(),
  /** The last date, in the entry's time zone, an occurrence may start on. Absent = it never ends. */
  until: z.iso.date().optional(),
});
export type CalendarRecurrence = z.infer<typeof CalendarRecurrence>;

/**
 * One entry on a space's calendar (2026-11-28, "channel calendar" in
 * rowboat): what a member plans to do and when, written by people and agents
 * alike. It is a record: Harbor runs nothing and reminds no one when it
 * starts, except an entry that `wakesSpaceAgent` (below). `Entry` on the
 * wire, "event" in the UI, since an event here is a fact on the log.
 *
 * A timed entry's `start` and `end` are UTC instants; an all-day entry's are
 * dates, `end` being its last day. A timed entry may have no `end`
 * (2026-11-30, "channel calendar" in rowboat): most of what agents put here
 * is work that starts at a time, not a meeting with a length, and a made-up
 * end would be a claim nobody made. It then says only when it starts; an
 * all-day entry always has its last day. `threadRoot` is the one thread about it:
 * the card Harbor posts when the entry tags someone else, the thread it was
 * asked for in, or the card posted with the first update. A deleted entry
 * keeps its row so its card can say so.
 */
export const CalendarEntry = z.object({
  id: CalendarEntryId,
  spaceId: SpaceId,
  title: z.string().min(1).max(200),
  /** Markdown. */
  description: z.string().min(1).max(4_000).optional(),
  allDay: z.boolean(),
  start: z.string(),
  end: z.string().optional(),
  /** The zone the times were meant in: recurrence expands in it, and Harbor's text names times in it. */
  timeZone: TimeZone,
  recurrence: CalendarRecurrence.optional(),
  /** The members it tags, each a member of the space when tagged. */
  attendees: z.array(MemberId).max(50).default([]),
  threadRoot: MessageId.optional(),
  /**
   * A wake-up for the space's own agent (2026-12-05, "space agent schedule"
   * in rowboat, Arjun: "I should be able to ask the space agent to wake up
   * everyday"): each time the entry starts, Harbor starts a turn of that
   * agent with the title and description as what to do, and posts nothing
   * itself. Only ever `true`, on a timed entry in a space that has an agent.
   */
  wakesSpaceAgent: z.literal(true).optional(),
  createdBy: Attribution,
  createdAt: z.iso.datetime(),
  updatedBy: Attribution.optional(),
  updatedAt: z.iso.datetime().optional(),
  deletedAt: z.iso.datetime().optional(),
});
export type CalendarEntry = z.infer<typeof CalendarEntry>;

export const TaskId = Ulid;
export type TaskId = z.infer<typeof TaskId>;

/**
 * Where a task stands (2026-12-01, "pods, org charts and tasks" in rowboat).
 * `blocked` is a member saying it cannot move without someone, with a reason;
 * a task that waits on another task is not blocked, it waits (task.ts
 * `taskWaitsOn`). `done` and `cancelled` are the two ends; either reopens.
 */
export const TaskStatus = z.enum(['open', 'in_progress', 'blocked', 'in_review', 'done', 'cancelled']);
export type TaskStatus = z.infer<typeof TaskStatus>;

/** Another task, in this space or another: the task a task is part of, or one it waits on. */
export const TaskRef = z.object({ spaceId: SpaceId, taskId: TaskId });
export type TaskRef = z.infer<typeof TaskRef>;

/** Something a task produced, as a link: a pull request, a file in a space, a page. */
export const TaskOutput = z.object({
  title: z.string().trim().min(1).max(200),
  url: z.string().max(2_000).regex(/^https?:\/\//, 'expected an http(s) link'),
});
export type TaskOutput = z.infer<typeof TaskOutput>;

/**
 * One task in a space (2026-12-01, "pods, org charts and tasks" in rowboat):
 * a piece of work a member asked for, who has it, and where it stands,
 * written by people and agents alike. It is a record, like a calendar entry:
 * Harbor runs nothing when a task is assigned beyond telling the assignee in
 * the space, which notifies a person and invokes an agent as any mention does.
 *
 * Its requester is `createdBy`. `assignee` is the one member who has it;
 * without one it is open for any member to take. `reviewer`, when set, is the
 * only member who marks it done (policy.ts `canFinishTask`). `parent` and
 * `waitsOn` may name tasks in other spaces; what a reader sees of those is
 * decided per reader on read (api.ts `TaskRefInfo`), never stored here.
 * `threadRoot` is the one thread about it: the card Harbor posts when it is
 * given to someone else, the thread it was asked for in, or the card posted
 * with the first message about it. `result` says what came of it and is
 * required to be done; `blocked` says why, while it is blocked.
 */
export const Task = z.object({
  id: TaskId,
  spaceId: SpaceId,
  title: z.string().min(1).max(200),
  /** Markdown. */
  description: z.string().min(1).max(10_000).optional(),
  status: TaskStatus,
  assignee: MemberId.optional(),
  reviewer: MemberId.optional(),
  parent: TaskRef.optional(),
  waitsOn: z.array(TaskRef).max(20).default([]),
  /** The date it is wanted by (YYYY-MM-DD). A record: nothing happens when it passes. */
  due: z.iso.date().optional(),
  outputs: z.array(TaskOutput).max(20).default([]),
  /** Markdown: what came of it. */
  result: z.string().min(1).max(4_000).optional(),
  /** Why it cannot move, while its status is `blocked`. */
  blocked: z.string().min(1).max(1_000).optional(),
  /**
   * The position its assignee held in this space when they got it (pods,
   * 2026-12-01). A task follows it: when the position's holder changes, the
   * task goes to the new holder, and one a holder leaves behind waits,
   * unassigned, for the next. Harbor sets it; a member never does.
   */
  position: Ulid.optional(),
  threadRoot: MessageId.optional(),
  createdBy: Attribution,
  createdAt: z.iso.datetime(),
  updatedBy: Attribution.optional(),
  updatedAt: z.iso.datetime().optional(),
  /**
   * When it was marked done or cancelled, and by whom; absent while it is
   * live. Kept apart from `updatedAt` so a finished task that is edited
   * afterwards stays where it was in a log of what got done (2026-12-01).
   */
  finishedAt: z.iso.datetime().optional(),
  finishedBy: Attribution.optional(),
});
export type Task = z.infer<typeof Task>;

export const PositionId = Ulid;
export type PositionId = z.infer<typeof PositionId>;

/** A named team's own id (2026-12-02). */
export const TeamId = Ulid;
export type TeamId = z.infer<typeof TeamId>;

/**
 * A position on the org chart (2026-12-01, "pods, org charts and tasks" in
 * rowboat; one tree since 2026-12-02, Arjun: "a team is a named collection
 * of positions … not every position is part of a named team"): a job, kept
 * apart from whoever does it. It has a title, at most one holder, a person or
 * a team agent, a manual, a file in its channel that says what the job owns
 * and how to do it, and the position it reports to, which is stored. People
 * and agents report alike, an agent to an agent too. A position that reports
 * to no one is a root, and is held by a person.
 *
 * Its channel (`spaceId`) is worked out, never stored: the space of the
 * nearest named team at or above it (`teamId`), else the org's default
 * space; absent when the org has none. `liveTasks` and `current` are worked
 * out when the chart is read: the live tasks in its channel that follow it,
 * and the one being worked on.
 *
 * A reader is told of a position when they can read its channel (one with
 * no channel, everyone). `reportsTo` is present when they can see that
 * position too; when they cannot, `reportsToHidden` says only that there is
 * one.
 */
export const Position = z.object({
  id: PositionId,
  title: z.string().min(1).max(120),
  holder: MemberId.optional(),
  manual: z.object({ assetId: AssetId, path: z.string() }).optional(),
  reportsTo: PositionId.optional(),
  reportsToHidden: z.boolean().optional(),
  /** The nearest named team at or above it, absent in the default team. */
  teamId: TeamId.optional(),
  /** Its channel, absent when it is in the default team and the org has no default space. */
  spaceId: SpaceId.optional(),
  liveTasks: z.number().int().nonnegative().default(0),
  current: z.object({ taskId: TaskId, title: z.string(), status: TaskStatus }).optional(),
  createdBy: Attribution,
  createdAt: z.iso.datetime(),
  updatedBy: Attribution.optional(),
  updatedAt: z.iso.datetime().optional(),
});
export type Position = z.infer<typeof Position>;

/**
 * A named team (2026-12-02, Arjun: "a named team is a convenience, when a
 * few positions are governed by a manager … a named team could default to a
 * separate channel"): a name on a manager's position, its head, covering it
 * and every position under it down to the next named team. Teams nest by
 * definition. A team has a channel, a space (`spaceId`) whose name,
 * visibility, archive state, autonomy and DRI are read with it; by default
 * one of its own, open and autonomous, and several teams may share one.
 * Positions under no named team are the org's default team, whose channel
 * is the default space (Chart.defaultSpace).
 */
export const Team = z.object({
  id: TeamId,
  headId: PositionId,
  name: z.string().min(1).max(128),
  purpose: z.string().min(1).max(1_000).optional(),
  spaceId: SpaceId,
  spaceName: z.string(),
  visibility: SpaceVisibility,
  archived: z.boolean(),
  autonomous: z.boolean().default(false),
  dri: MemberId.optional(),
  /** The live tasks in its channel. */
  liveTasks: z.number().int().nonnegative().default(0),
  createdBy: Attribution,
  createdAt: z.iso.datetime(),
  updatedBy: Attribution.optional(),
  updatedAt: z.iso.datetime().optional(),
});
export type Team = z.infer<typeof Team>;

/** The org chart as one reader may see it: the positions and named teams whose channels they can read, and the default team's channel. */
export const Chart = z.object({
  positions: z.array(Position),
  teams: z.array(Team),
  defaultSpace: z.object({ spaceId: SpaceId, name: z.string() }).optional(),
});
export type Chart = z.infer<typeof Chart>;

/**
 * A name for a position or a team that one batch of chart changes creates,
 * so later changes in the batch can point at it before it has an id. One
 * namespace for both.
 */
export const ChartRef = z.string().regex(/^new:[A-Za-z0-9_-]{1,40}$/, 'expected new:<name>');
export type ChartRef = z.infer<typeof ChartRef>;

/** A position's manual: a file already in its channel, or one to write there (a file already at that path is used as it is). */
export const ManualSpec = z.union([
  z.object({ assetId: AssetId }),
  z.object({ path: AssetPath, content: z.string().max(20_000) }),
]);
export type ManualSpec = z.infer<typeof ManualSpec>;

const PositionRef = z.union([PositionId, ChartRef]);
const TeamRef = z.union([TeamId, ChartRef]);
/** A team's channel: an existing space, or the channel of a team named earlier in the batch, by its ref. */
const ChannelRef = z.union([SpaceId, ChartRef]);
const positionTitle = z.string().trim().min(1).max(120);
const teamName = z.string().trim().min(1).max(128);
const teamPurpose = z.string().trim().min(1).max(1_000);

/**
 * One change to the org chart (2026-12-01; positions and teams since
 * 2026-12-02). Changes are applied as a batch, in order, all or none
 * (api.ts applyChart): a canvas gesture, a draft, an agent's proposal and a
 * template are all a list of these.
 *
 * - `create_position` adds `count` positions with one title, reporting to
 *   `reportsTo` (none: a root); only one with no `count` may have a holder
 *   or a `ref`.
 * - `update_position` renames it, fills it (`holder`), empties it (`holder:
 *   null`), sets its manual, or moves it under another (`reportsTo`; null
 *   makes it a root), with everything under it.
 * - `remove_position` deletes it; its direct reports then report to its
 *   manager (a root's become roots), and a team it heads is unnamed.
 * - `name_team` names a team on a position. Its channel is, without
 *   `space`, a new space named after it, open (or `visibility`) and
 *   autonomous, whose DRI is the head's holder when that is an agent that
 *   may be one (`autonomous: false` makes it regular); with `space`, an
 *   existing space the caller is a member of, or the channel of a team
 *   named earlier in the batch, by its ref.
 * - `update_team` renames it (and its channel, when it is that channel's
 *   only team and not the default space), says what it is for, or moves it
 *   to another channel (`space`).
 * - `unname_team` takes the name off: its positions fall to the next team
 *   up. The space stays.
 */
export const ChartOp = z.discriminatedUnion('op', [
  z.object({ op: z.literal('create_position'), ref: ChartRef.optional(), title: positionTitle, reportsTo: PositionRef.optional(), holder: MemberId.optional(), manual: ManualSpec.optional(), count: z.number().int().min(1).max(50).optional() }),
  z.object({ op: z.literal('update_position'), position: PositionRef, title: positionTitle.optional(), holder: MemberId.nullable().optional(), manual: ManualSpec.nullable().optional(), reportsTo: PositionRef.nullable().optional() }),
  z.object({ op: z.literal('remove_position'), position: PositionRef }),
  z.object({ op: z.literal('name_team'), position: PositionRef, ref: ChartRef.optional(), name: teamName, purpose: teamPurpose.optional(), space: ChannelRef.optional(), visibility: SpaceVisibility.optional(), autonomous: z.literal(false).optional() }),
  z.object({ op: z.literal('update_team'), team: TeamRef, name: teamName.optional(), purpose: teamPurpose.nullable().optional(), space: ChannelRef.optional() }),
  z.object({ op: z.literal('unname_team'), team: TeamRef }),
]);
export type ChartOp = z.infer<typeof ChartOp>;

/** The most changes one batch carries. */
export const CHART_OPS_MAX = 200;

/**
 * Chart changes a member proposed for a person to apply (2026-12-01): how an
 * agent changes the chart, since applying is a person's act. It rides on its
 * card, a message in the space it was proposed in, as an approval rides on
 * its own. `applied` and `dismissed` are its two ends.
 */
export const ChartProposal = z.object({
  id: Ulid,
  spaceId: SpaceId,
  messageId: MessageId,
  ops: z.array(ChartOp).min(1).max(CHART_OPS_MAX),
  /** The proposer's words for it. */
  note: z.string().min(1).max(2_000).optional(),
  state: z.enum(['open', 'applied', 'dismissed']),
  by: Attribution,
  at: z.iso.datetime(),
  decidedBy: Attribution.optional(),
  decidedAt: z.iso.datetime().optional(),
});
export type ChartProposal = z.infer<typeof ChartProposal>;

/**
 * The author tombstoning their own message — the one act the content plane
 * restricts to a single member (deleter == author always; admin powers are
 * membership/policy, never content — spec §4). Like Reaction, `threadRoot`
 * mirrors the message's, for event routing.
 */
export const MessageDeletion = z.object({
  spaceId: SpaceId,
  messageId: MessageId,
  threadRoot: MessageId.optional(),
  by: Attribution,
  at: z.iso.datetime(),
});
export type MessageDeletion = z.infer<typeof MessageDeletion>;

/** An author's in-place rewrite of a message body — the payload of `message_edited`. */
export const MessageEdit = z.object({
  spaceId: SpaceId,
  messageId: MessageId,
  threadRoot: MessageId.optional(),
  body: z.string().min(1).max(65_536),
  /** The message's summary after the edit (2026-10-25); absent = it has none. */
  summary: z.string().min(1).max(1_000).optional(),
  by: Attribution,
  at: z.iso.datetime(),
  /** The re-stamped addresses (mentions.ts) — folding clients update them with the body. */
  mentions: z.array(MemberId).default([]),
  mentionsHere: z.boolean().default(false),
  mentionsRowboat: z.boolean().default(false),
});
export type MessageEdit = z.infer<typeof MessageEdit>;

/**
 * The secrets a message hands to the members it mentions (2026-11-04,
 * "secrets card" in Main): an API key a person shares in a thread without the
 * rest of the space seeing it. The message carries the names and its readers,
 * which every member sees as the card; the values are sealed apart from the
 * log. The readers are the people and agents the message mentioned when it was
 * posted (a DM's other members, mention or not), fixed then, so an edit adds
 * no one; @here is not a reader. Each reads a value over REST
 * (`readMessageSecret`), never through a tool (spec §4: a secret returned to
 * a tool lands in a transcript).
 */
export const SecretName = z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,63}$/, 'a secret name is letters, digits and underscores, like an environment variable');
export const MessageSecrets = z.object({ names: z.array(SecretName).min(1), readers: z.array(MemberId).min(1) });
export type MessageSecrets = z.infer<typeof MessageSecrets>;

/**
 * What a session is, beyond plain work (2026-12-24, "my sessions" in rowboat): a huddle's thread is a
 * session of kind `huddle`. Until then the app read a huddle from its title ("Huddle with …"); migration
 * 095 marks those. Absent = a plain session.
 */
export const SessionKind = z.enum(['huddle']);
export type SessionKind = z.infer<typeof SessionKind>;

/** A session's mark on its root (Message.session, 2026-11-05): the title it was started with, and its kind (2026-12-24). */
export const SessionMark = z.object({ title: z.string().trim().min(1).max(200), kind: SessionKind.optional() });
export type SessionMark = z.infer<typeof SessionMark>;

export const Message = z.object({
  id: MessageId,
  spaceId: SpaceId,
  /**
   * The write-once reply pointer (annotation model): absent = a root message
   * in the space's one stream; present = a reply in the flat thread under
   * that root. Always a ROOT's id — never a reply's (the org normalizes), so
   * threads are flat by shape, not convention. Set at post time, immutable.
   */
  threadRoot: MessageId.optional(),
  author: Attribution,
  /**
   * Markdown. The link grammar (ids.ts) is valid inside message bodies.
   * Empty exactly when the message is deleted (post routes keep min 1 on
   * their request shapes) — a tombstone keeps its id and offset but carries
   * no content, anywhere, ever again.
   */
  body: z.string().max(65_536),
  postedAt: z.iso.datetime(),
  offset: StreamOffset,
  /**
   * Reply denorm on ROOT messages: live (non-tombstoned) replies in this
   * message's thread, so every listing can render the reply chip without a
   * reverse lookup. Maintained by the org; 0 on replies and on stored
   * message events (reads carry the current truth, like reactions).
   */
  replyCount: z.number().int().nonnegative().default(0),
  /** When the newest reply landed (roots with replies only) — chip recency + rail sorting. */
  lastReplyAt: z.iso.datetime().optional(),
  /**
   * Offset of the newest LIVE reply (roots with replies only; tombstoned
   * replies excluded, unlike lastReplyAt). Read marks compare against it: a
   * followed thread is unread when this exceeds the member's mark.
   */
  lastReplyOffset: StreamOffset.optional(),
  /**
   * Who has replied (2026-10-25, "managing sessions" in Main): the distinct
   * authors of LIVE replies, in first-reply order, so the Threads view can
   * show a thread's participants and filter by one without loading replies.
   * Maintained by the same denorm refresh as replyCount; [] on replies.
   */
  replyAuthors: z.array(MemberId).default([]),
  /**
   * The author's short version of a long message (2026-10-25, the threads
   * discussion in Main): clients show it first with "Show more" for the full
   * body. Markdown; the body's mention stamps cover it. Redacted with the body.
   */
  summary: z.string().min(1).max(1_000).optional(),
  /** Provenance when this root was posted in reply to an activity row (a change-set). */
  anchorChangeSetId: ChangeSetId.optional(),
  /** Set when the author deleted the message (deleter == author, so no separate attribution). */
  deletedAt: z.iso.datetime().optional(),
  /** Set when the author last edited the body (editor == author, like deletion). */
  editedAt: z.iso.datetime().optional(),
  /**
   * Folded reactions, groups in first-reacted order. The default keeps pre-
   * reaction payloads (older servers, stored message events) parseable; reads
   * fold live state in, so the field is current wherever messages are listed.
   */
  reactions: z.array(ReactionGroup).default([]),
  /**
   * Present on poll messages. `body` still carries a plain-markdown fallback
   * rendering of the poll (clients that predate the field show something
   * sensible; body semantics — min 1, tombstone = empty — stay untouched);
   * poll-aware clients render the card instead of the body. Deletion redacts
   * the poll along with the body.
   */
  poll: Poll.optional(),
  /**
   * Present on an agent's approval card (spec §8 part 4, 2026-10-01), folded
   * to its current state wherever messages are read; `approval` space events
   * carry each change. `body` keeps a text rendering for clients that cannot
   * show the card.
   */
  approval: Approval.optional(),
  /**
   * Present on a calendar entry's card (2026-11-28, "channel calendar" in
   * rowboat), folded to the entry as it stands wherever messages are read;
   * `calendar_entry` space events carry each change. `body` keeps the text
   * Harbor wrote when it posted the card, for agents and for clients that
   * cannot show it. Deletion redacts it with the body.
   */
  calendarEntry: CalendarEntry.optional(),
  /**
   * Present on a task's card (2026-12-01, "pods, org charts and tasks" in
   * rowboat), folded to the task as it stands wherever messages are read;
   * `task` space events carry each change. `body` keeps the text Harbor wrote
   * when it posted the card. Deletion redacts it with the body.
   */
  task: Task.optional(),
  /**
   * Present on a chart proposal's card (2026-12-01), folded to the proposal
   * as it stands wherever messages are read; `chart_proposal` space events
   * carry each change. `body` keeps the text Harbor wrote when it posted the
   * card. Deletion redacts it with the body.
   */
  chartProposal: ChartProposal.optional(),
  /**
   * Present on the space's browser asking someone to sign in (2026-12-07):
   * clients that know it draw Open browser and I've signed in; `body` says
   * the same in words for the rest. Written once; deletion redacts it.
   */
  browserLogin: BrowserLoginCard.optional(),
  /** The secrets this message hands over: names and who may read them, never values (2026-11-04). Written once; deletion removes them. */
  secrets: MessageSecrets.optional(),
  /** A message its author sent to people only (NewMessage.peopleOnly, 2026-10-27; roots too since 2026-12-02). Written once. */
  peopleOnly: z.literal(true).optional(),
  /** Its Slack counterpart in a mirrored space (spec §8 Slack channels, 2026-12-10), folded in on every read: one from Slack has it from the start, one sent there once Slack took it. */
  slackSource: SlackSource.optional(),
  /**
   * A root whose thread is archived (archiveThread, 2026-11-03, "archive
   * threads" in Main): a plain thread leaves the active lists without being
   * named. A discussion's archive stays on its Topic, so a root with a topic
   * never carries this. A reply revives it, as it revives a topic.
   */
  archived: z.literal(true).optional(),
  /**
   * A root its thread's people marked as a session (2026-11-05, "coding
   * session: threads" in Main): short-lived work, usually with an agent,
   * that someone ends when it is done. Ending one is archiving the thread.
   * A person sets it; nothing infers it. A discussion is never a session.
   */
  session: SessionMark.optional(),
  /**
   * Who this message addresses — STAMPED by the org at post and edit from the
   * body's mention tokens (mentions.ts), never from names, and only ids that
   * are members of the space. Unread counts, Activity, and push read these;
   * nothing anywhere re-parses text. Defaults keep pre-stamp payloads parsing.
   */
  mentions: z.array(MemberId).default([]),
  mentionsHere: z.boolean().default(false),
  mentionsRowboat: z.boolean().default(false),
  /**
   * The cards for the body's links that Harbor has fetched (2026-12-20), in
   * the body's order (link-preview.ts previewUrls): folded in by every page
   * read and a message by id, never stored on the message or in the log.
   * Harbor fetches them once the post commits and says so with a
   * `link_previews` frame; a link with no card here is the client's to fetch.
   */
  linkPreviews: z.array(LinkPreview).optional(),
});
export type Message = z.infer<typeof Message>;
