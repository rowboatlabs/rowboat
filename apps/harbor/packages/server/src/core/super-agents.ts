import { INSTANCE_CONNECTIONS, agentRolePreset, presetRole, setupTakesKeyInChat, mentionsAsText, mentionToken, ownerSetsUp, SKILL_URL, superAgentMayCreate, type AgentRoleId, type Approval, type ApprovalAction, type ApprovalRequest, type Member, type SuperAgentResult } from '@rowboat/spaces-protocol';
import { HarborError } from '../errors.js';
import { canCompleteSetupInChat, canSuperAgentCreate, canSuperAgentDelete, enforce } from '../policy.js';
import type { Agents } from './agents.js';
import { approvalCardBody } from './approval-card.js';
import type { Feed } from './feed.js';
import type { Hosting } from './hosting.js';
import type { Invocations } from './invocations.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Spaces } from './spaces.js';

// Super agents (spec §4 Agent members, 2026-11-02): an agent an admin lets
// create agents to hand work to, any the Agents page offers but a local one,
// and delete the managed ones it created when allowed. What it creates is its
// owner's, so no agent escapes every owner. A request is a card in the thread
// the agent is working in, raised by Harbor on the agent's turn but holding
// none, for its owner alone:
// - an agent Rowboat runs on its trial credit needs nothing more, so its card
//   is an approval (Allow once, Deny) that Harbor applies, recording the
//   outcome; without approval Harbor acts at once;
// - every other needs the owner's details (a key, an instance, setting it up
//   where it runs), so its card is a setup card: the owner completes it by
//   adding the agent in the app with the card as `request`, or denies it.

const KIND_LABELS: Record<string, string> = {
  hermes: 'Hermes', codex: 'Codex', 'claude-code': 'Claude Code', openclaw: 'OpenClaw', custom: 'custom agent',
  cursor: 'Cursor', opencode: 'OpenCode', pi: 'Pi', 'muse-code': 'Muse Code', posthog: 'PostHog bot', cal: 'Cal.com bot', attio: 'Attio bot',
  muse: 'Muse',
};
const CONNECTION_LABELS: Record<string, string> = {
  plugin: 'its Hermes plugin', contract: 'the agent contract', replicas: 'Replicas', agent37: 'Agent37', conductor: 'Conductor', maritime: 'Maritime',
  posthog: 'PostHog', cal: 'Cal.com', attio: 'Attio', watch: 'its own checks',
};
const kindLabel = (kind: string) => KIND_LABELS[kind] ?? kind;

/**
 * Platforms whose agent gets the Spaces tools only with a step its owner takes
 * there by hand (2026-12-02): Replicas's environment and Agent37's instance.
 * Rowboat-run and Maritime agents are configured on every turn, Conductor
 * workspaces get the key as variables, and a bot needs none. Since 2026-12-10
 * the Replicas step needs no key: its environment's MCP server uses workspace
 * identity (connectors/replicas/identity.ts).
 */
const KEY_BY_HAND: readonly string[] = ['replicas', 'agent37'];

export interface CompleteSetupInput {
  spaceId: string;
  threadRootId: string;
  approvalId: string;
  secret: { messageId: string; name: string };
  instance?: string;
  newInstance?: { monthlyBudgetUsd: number };
}

/** What the owner gives on a setup card, in a few words. */
function setupNeeds(kind: string, connection: string | undefined): string {
  if (connection === undefined) return 'adds an Anthropic API key';
  // A Muse (2026-12-17) is set up in Muse with its key, like a custom agent.
  if (connection === 'plugin' || connection === 'contract' || connection === 'watch') return 'connects it where it runs, with the key the card shows them once';
  if (connection === 'agent37') return 'adds an Agent37 key and picks or creates its instance';
  if (connection === 'maritime') return 'adds a Maritime key and picks the agent';
  return `adds a ${CONNECTION_LABELS[connection] ?? connection} key`;
}

export class SuperAgents {
  constructor(
    private readonly k: Kernel,
    private readonly hosting: Hosting,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
    private readonly invocations: Invocations,
    private readonly agents: Agents,
  ) {}

  async create(ctx: ActorCtx, input: { spaceId: string; threadRootId: string; displayName: string; kind: string; connection?: string; role?: AgentRoleId; reason: string }): Promise<SuperAgentResult> {
    const superAgent = await this.caller(ctx);
    enforce(canSuperAgentCreate(superAgent));
    if (!superAgentMayCreate(input.kind, input.connection)) {
      throw new HarborError('invalid_request', `a super agent can’t create ${input.kind}${input.connection ? ` on ${input.connection}` : ''}: see create_agent for what it can`);
    }
    const space = await this.k.requireMember(ctx, input.spaceId);
    // The new agent joins this space so the super agent can hand it work: a DM takes no third member.
    if (space.kind !== 'shared') throw new HarborError('invalid_request', 'a new agent joins a shared space; ask in one');
    const displayName = input.displayName.trim();
    const action: ApprovalAction = { kind: 'create_agent', displayName, agentKind: input.kind, ...(input.connection ? { connection: input.connection } : {}), ...(input.role ? { role: input.role } : {}) };
    const setup = ownerSetsUp(action);
    if (!setup && superAgent.superAgent?.askBeforeCreate === false) return { status: 'done', ...(await this.createNow(superAgent, input.spaceId, action)) };
    const owner = await this.k.store.getMember(superAgent.ownerId!);
    const ownerName = owner?.displayName ?? 'its owner';
    const what = input.connection ? `${kindLabel(input.kind)} on ${CONNECTION_LABELS[input.connection] ?? input.connection}` : kindLabel(input.kind);
    const request: ApprovalRequest = setup
      ? {
          requestKey: `super-agent:${this.k.ulid()}`,
          title: `Set up ${displayName}, a ${what}`,
          detail: `${displayName} will belong to ${ownerName} and join ${space.name} once ${ownerName} ${setupNeeds(input.kind, input.connection)} on this card.`,
          reason: input.reason,
          choices: ['deny'],
        }
      : {
          requestKey: `super-agent:${this.k.ulid()}`,
          title: `Create a ${what} agent named ${displayName}`,
          detail: `${displayName} (${what}) will belong to ${ownerName}, join ${space.name}, and start on Rowboat’s trial credit.`,
          reason: input.reason,
          choices: ['allow_once', 'deny'],
        };
    return { status: 'pending', approval: await this.ask(ctx, superAgent, owner, input, request, action) };
  }

  /**
   * The owner adding an agent with a setup card as `request` (2026-11-02),
   * checked before anything is created: the card is open, theirs to complete,
   * and asks for an agent reached the way this one is (`connection`, or
   * undefined for one Rowboat runs). The name and kind are theirs to change.
   */
  async assertSetup(ctx: ActorCtx, requestId: string, connection: string | undefined): Promise<Approval> {
    const found = await this.k.store.getApproval(requestId);
    if (!found?.action || found.action.kind !== 'create_agent' || !ownerSetsUp(found.action)) throw new HarborError('not_found', 'no such setup request');
    const superAgent = await this.k.store.getMember(found.agentId);
    if (superAgent?.ownerId !== ctx.memberId) throw new HarborError('forbidden', 'only the agent’s owner can set this up');
    if (found.state !== 'open') throw new HarborError('invalid_request', `this request is already ${found.state}`);
    if (found.action.connection !== connection) throw new HarborError('invalid_request', 'this request is for an agent reached another way');
    return found;
  }

  /** The agent is added: the card records it, and the agent joins the card's space for the super agent to hand it work. */
  async completeSetup(ctx: ActorCtx, request: Approval, agent: Member): Promise<Approval> {
    const done = await this.invocations.fulfilRequest(request.id, ctx.memberId, { agentId: agent.id });
    if (request.action?.kind === 'create_agent') await this.giveRole(agent, request.action.role);
    await this.join(request.agentId, request.conversation.spaceId, agent.id);
    return done;
  }

  /**
   * The setup card finished in the chat (2026-12-02): the owner replies in
   * the thread with the key as a message secret that mentions the super
   * agent, and the super agent names that secret here. The key still never
   * passes through a tool: Harbor reads it as the super agent (one of its
   * readers) and does what the owner's form does, as the owner, whose key it
   * is and who handed it over. A platform agent that is one instance answers
   * `needs_instance` until one is named. Where the platform needs the new
   * agent's Rowboat key placed by hand, Harbor hands it to the owner as a
   * secret in the thread, so the super agent can walk them through it
   * without seeing it.
   */
  async completeFromChat(ctx: ActorCtx, input: CompleteSetupInput): Promise<SuperAgentResult> {
    const superAgent = await this.caller(ctx);
    await this.k.requireMember(ctx, input.spaceId);
    const request = await this.k.store.getApproval(input.approvalId);
    if (!request?.action || request.action.kind !== 'create_agent' || !ownerSetsUp(request.action) || request.conversation.spaceId !== input.spaceId) {
      throw new HarborError('not_found', 'no such setup card in this space');
    }
    const secretMessage = await this.k.store.getMessage(input.spaceId, input.secret.messageId);
    enforce(canCompleteSetupInChat(superAgent, request.agentId, secretMessage?.author.memberId));
    if (request.state !== 'open') throw new HarborError('invalid_request', `this setup card is already ${request.state}`);
    const action = request.action;
    const connection = action.connection;
    if (!setupTakesKeyInChat(action)) {
      throw new HarborError('invalid_request', `a ${kindLabel(action.agentKind)} on ${CONNECTION_LABELS[connection!] ?? connection} is set up where it runs: your owner finishes it on its card`);
    }
    const key = (await this.feed.readMessageSecret(ctx, input.spaceId, input.secret.messageId, input.secret.name)).trim();
    const owner: ActorCtx = { memberId: superAgent.ownerId! };

    if (connection === undefined) {
      const { agent, hosting } = await this.hosting.createManaged(owner, { displayName: action.displayName, kind: action.agentKind, anthropicApiKey: key }, superAgent.id);
      await this.completeSetup(owner, request, agent);
      return { status: 'done', agent, hosting };
    }

    let instance = input.instance;
    if (INSTANCE_CONNECTIONS.includes(connection) && instance === undefined) {
      const canCreate = this.agents.canCreateInstance(connection);
      if (input.newInstance && canCreate) {
        const slug = action.displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
        instance = (await this.agents.createSetupInstance(owner, connection, { key, kind: action.agentKind, name: `rowboat-${slug}`, monthlyBudgetUsd: input.newInstance.monthlyBudgetUsd, autoSleep: true })).id;
      } else {
        const instances = (await this.agents.listSetupInstances(owner, connection, key)).filter((i) => !i.kind || i.kind === action.agentKind);
        return { status: 'needs_instance', instances, canCreate };
      }
    }
    const { agent, key: agentKey } = await this.agents.add(owner, {
      displayName: action.displayName,
      kind: action.agentKind,
      connection,
      credential: key,
      ...(INSTANCE_CONNECTIONS.includes(connection) ? { instance: instance! } : {}),
    });
    await this.completeSetup(owner, request, agent);
    if (!KEY_BY_HAND.includes(connection)) return { status: 'done', agent };
    const keyMessageId = await this.handKey(ctx, input, superAgent, agent, connection, agentKey.secret);
    return { status: 'done', agent, ...(keyMessageId ? { keyMessageId } : {}) };
  }

  /** The new agent's setup step for its owner, with its Rowboat key to them alone where it needs one: best effort, since the agent exists either way and its page mints another. */
  private async handKey(ctx: ActorCtx, where: { spaceId: string; threadRootId: string }, superAgent: Member, agent: Member, connection: string, key: string): Promise<string | undefined> {
    const owner = await this.k.store.getMember(superAgent.ownerId!);
    const orgUrl = this.agents.orgUrl();
    if (!owner || !orgUrl) return undefined;
    const tag = mentionToken({ kind: 'member', id: owner.id, label: owner.displayName });
    if (connection === 'replicas') {
      // No key: the workspace's own token says which agent it is, so agents sharing an environment stay apart (2026-12-10).
      const body = [
        `${tag} To give ${agent.displayName} the Spaces tools, open the Replicas environment it uses, then Tools, Add MCP: name rowboat, URL ${orgUrl}/mcp, and under Advanced choose Workspace identity token with audience ${orgUrl}. No key is needed, and agents sharing the environment each act as themselves.`,
        `For files, set ROWBOAT_URL to ${orgUrl} there too. The rowboat-spaces skill teaches it Spaces: ${SKILL_URL}`,
      ].join('\n\n');
      try {
        return (await this.feed.postMessage(ctx, where.spaceId, { body, threadRoot: where.threadRootId, actingMode: 'direct' })).message.id;
      } catch {
        return undefined;
      }
    }
    const place = 'its Agent37 instance’s harness config, then restart it';
    const body = [
      `${tag} ${agent.displayName}’s Rowboat key is in this message, for you alone (ROWBOAT_AGENT_KEY).`,
      `To give it the Spaces tools, add an MCP server at ${orgUrl}/mcp with the header \`Authorization: Bearer <this key>\` in ${place}. For files, set ROWBOAT_URL to ${orgUrl} and ROWBOAT_AGENT_KEY to the key there too. The rowboat-spaces skill teaches it Spaces: ${SKILL_URL}`,
    ].join('\n\n');
    try {
      const { message } = await this.feed.postMessage(ctx, where.spaceId, { body, threadRoot: where.threadRootId, actingMode: 'direct', secrets: [{ name: 'ROWBOAT_AGENT_KEY', value: key }] });
      return message.id;
    } catch {
      return undefined;
    }
  }

  async delete(ctx: ActorCtx, input: { spaceId: string; threadRootId: string; agentId: string; reason: string }): Promise<SuperAgentResult> {
    const superAgent = await this.caller(ctx);
    const row = await this.k.store.getAgentHosting(input.agentId);
    enforce(canSuperAgentDelete(superAgent, row?.requestedBy));
    const target = await this.k.store.getMember(input.agentId);
    if (!target || !row) throw new HarborError('not_found', 'no such agent');
    await this.k.requireMember(ctx, input.spaceId);
    const action: ApprovalAction = { kind: 'delete_agent', agentId: target.id };
    if (superAgent.superAgent?.askBeforeDelete === false) {
      return { status: 'done', agent: target, hosting: await this.hosting.deleteForSuperAgent(superAgent, target.id) };
    }
    const owner = await this.k.store.getMember(superAgent.ownerId!);
    const request: ApprovalRequest = {
      requestKey: `super-agent:${this.k.ulid()}`,
      title: `Delete the agent ${target.displayName}`,
      detail: `${target.displayName} (${KIND_LABELS[row.kind] ?? row.kind}), which ${superAgent.displayName} created. Its keys stop at once and its machine is removed.`,
      reason: input.reason,
      choices: ['allow_once', 'deny'],
    };
    return { status: 'pending', approval: await this.ask(ctx, superAgent, owner, input, request, action) };
  }

  /**
   * Apply a decided request (service.decideApproval, after the decision's
   * commit, since the platform is called): an allowed one is carried out with
   * the rights the super agent has now, and its outcome or error goes on the
   * card. Anything else is returned as it is.
   */
  async apply(approval: Approval): Promise<Approval> {
    // A connection's action is the connections core's to run (2026-12-01), not a super agent's request.
    if (!approval.action || approval.action.kind === 'connection_tool' || approval.state !== 'allowed' || approval.appliedAt) return approval;
    const superAgent = await this.k.store.getMember(approval.agentId);
    try {
      if (!superAgent) throw new HarborError('not_found', 'the agent that asked is gone');
      if (approval.action.kind === 'create_agent') {
        const { agent } = await this.createNow(superAgent, approval.conversation.spaceId, approval.action);
        return await this.invocations.recordOutcome(approval.id, { agentId: agent.id });
      }
      await this.hosting.deleteForSuperAgent(superAgent, approval.action.agentId);
      return await this.invocations.recordOutcome(approval.id, { agentId: approval.action.agentId });
    } catch (err) {
      return this.invocations.recordOutcome(approval.id, { error: (err as Error).message.slice(0, 1000) });
    }
  }

  private async createNow(superAgent: Member, spaceId: string, action: Extract<ApprovalAction, { kind: 'create_agent' }>) {
    const created = await this.hosting.createForSuperAgent(superAgent, { displayName: action.displayName, kind: action.agentKind });
    const agent = await this.giveRole(created.agent, action.role);
    await this.join(superAgent.id, spaceId, agent.id);
    return { agent, hosting: created.hosting };
  }

  /**
   * The role create_agent named (2026-12-25), on the owner's behalf: its
   * label, and the preset's description and instructions where the agent has
   * none yet, so what its owner wrote on a setup card stays theirs.
   */
  private async giveRole(agent: Member, role: AgentRoleId | undefined): Promise<Member> {
    if (!role) return agent;
    const preset = agentRolePreset(role);
    return this.agents.writeProfile(agent, {
      agentRole: presetRole(role),
      ...(agent.title ? {} : { title: preset.title }),
      ...(agent.instructions ? {} : { instructions: preset.instructions }),
    });
  }

  /** The super agent brings the new agent into the space, best effort: the agent exists either way, and its owner can add it from its page. */
  private async join(superAgentId: string, spaceId: string, agentId: string): Promise<void> {
    try {
      await this.spaces.addMembers({ memberId: superAgentId, agent: true }, spaceId, { memberIds: [agentId], actingMode: 'direct' });
    } catch {
      // left the space, or the space is gone
    }
  }

  /** The card, on the super agent's turn in the thread it names, addressed to its owner. */
  private async ask(
    ctx: ActorCtx,
    superAgent: Member,
    owner: Member | undefined,
    where: { spaceId: string; threadRootId: string },
    request: ApprovalRequest,
    action: ApprovalAction,
  ): Promise<Approval> {
    const turn = (await this.k.store.listSpaceInvocations(where.spaceId, where.threadRootId, 50)).find(
      (i) => i.agentId === superAgent.id && (i.state === 'working' || i.state === 'waiting'),
    );
    if (!turn) throw new HarborError('invalid_request', 'ask in the thread you are working in: pass its spaceId and threadRootId');
    const to = owner ? `${mentionToken({ kind: 'member', id: owner.id, label: owner.displayName })} ` : '';
    const body = `${to}${request.choices.includes('allow_once') ? approvalCardBody(superAgent.displayName, request) : setupCardBody(superAgent.displayName, request)}`;
    const { message } = await this.feed.postMessage(ctx, where.spaceId, { body, threadRoot: turn.conversation.threadRootId, actingMode: 'direct' }, { approval: { invocationId: turn.id, request, action } });
    return message.approval!;
  }

  private async caller(ctx: ActorCtx): Promise<Member> {
    const member = await this.k.store.getMember(ctx.memberId);
    if (!member) throw new HarborError('not_a_member', 'not a member of this org');
    if (!ctx.agent) throw new HarborError('forbidden', 'only an agent, on its own key, can do this');
    return member;
  }
}

/** A setup card's text, for clients that can't show the card: what it asks for, and that it is set up in Rowboat. */
function setupCardBody(agentName: string, request: ApprovalRequest): string {
  const plain = (text: string) => mentionsAsText(text, new Map()).replace(/\s+/g, ' ').trim();
  const parts = [`**${plain(request.title)}**`, plain(request.detail)];
  if (request.reason) parts.push(`Why: ${plain(request.reason)}`);
  parts.push(`_${plain(agentName)} is waiting for this to be set up on its card in Rowboat, or for a key handed to it as a secret in this thread._`);
  return parts.join('\n\n');
}
