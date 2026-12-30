import { BUILT_IN_CONNECTION, SPACE_AGENT_KIND, aloneWithSpaceAgent, defaultSpaceAgentName, mentionToken, type AgentCredential, type Member, type Message, type Routes, type Space } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import type { BillingAccounts } from '../billing.js';
import { HarborError } from '../errors.js';
import { canGiveNewSpaceAgent, canSetSpaceAgent, enforce } from '../policy.js';
import type { Feed } from './feed.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Reporting } from './reporting.js';
import type { Spaces } from './spaces.js';

// The space agent's switch (spec §8 The space agent, 2026-12-02): an org admin
// turns a shared space's own agent on or off. On makes the agent: a member
// the admin owns, like one they added from the Agents page, joined to this
// one space, with a model credential Harbor's connector for it calls with
// (connectors/rowboat/). Off deletes it the way a managed agent goes. The
// agent leaves a space only through this switch (Spaces.removeMember and
// Agents.delete refuse it), so `space.agentId` is never left pointing at
// nothing.
//
// Who pays is who turned it on, as with a space connection: on a deployment
// that bills, a gateway key minted for their Rowboat account; on one that
// names its own model (HARBOR_SPACE_AGENT_MODEL_URL), that deployment's key,
// which is never stored per agent.

/**
 * How long after something is said a proactive space's agent looks (Arjun,
 * 2026-12-24: "every 15 minutes when there is any activity in the channel").
 * Counted from the first new message, not on the clock, so a burst is read
 * once, after it has settled.
 */
export const CHECK_IN_AFTER_MS = 15 * 60_000;

export type SetSpaceAgentInput = z.infer<Routes['setSpaceAgent']['request']>;

/** What the switch needs from outside the core (runtime.ts). */
export interface SpaceAgentDeps {
  /** Present on a deployment that bills: the agent's gateway key is minted for whoever turns it on. */
  billing?: Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'>;
  /** Seal and keep the agent's model credential (the connector host's, as for a platform agent). */
  save(agentId: string, secret: string, setBy: string): Promise<AgentCredential>;
  /** Start the agent's connector. */
  added(agent: Member): void;
  /** Stop it. */
  stop(agentId: string): Promise<void>;
}

export class SpaceAgents {
  private deps: SpaceAgentDeps | undefined;

  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
    private readonly reporting: Reporting,
    /** Test knob: the wait before a check-in, in place of the quarter hour. */
    private readonly options: { checkInAfterMs?: number } = {},
  ) {}

  /**
   * Something was said in a space, inside that message's transaction
   * (Feed.postWithin): where the space's own agent is proactive
   * (Space.agentProactive, off by default), it is owed a look, a quarter of
   * an hour on. The store keeps a time already owed. The agent's own posts
   * make nothing due, or it would wake itself. What carries the look out is
   * connectors/space-agent/check-ins.ts.
   */
  async said(space: Space, message: Message): Promise<void> {
    if (!space.agentId || !space.agentProactive || space.archived || space.agentId === message.author.memberId) return;
    const at = Date.parse(message.postedAt);
    await this.k.store.noteCheckInActivity({
      spaceId: space.id,
      offset: message.offset,
      dueAt: new Date(at + (this.options.checkInAfterMs ?? CHECK_IN_AFTER_MS)).toISOString(),
      at: message.postedAt,
    });
  }

  attach(deps: SpaceAgentDeps): void {
    this.deps = deps;
  }

  /** Whether this server can run a space agent at all: the model it would call is configured. */
  get available(): boolean {
    return this.deps !== undefined;
  }

  async setEnabled(ctx: ActorCtx, spaceId: string, input: SetSpaceAgentInput): Promise<Space> {
    const space = await this.k.requireMember(ctx, spaceId);
    const actor = await this.k.store.getMember(ctx.memberId);
    enforce(canSetSpaceAgent(actor, space, input.enabled));
    this.k.guardWrite();
    const by = this.k.attributionOf(ctx, input);
    if (!input.enabled) return this.turnOff(ctx, space, by);
    const on = await this.turnOn(ctx, space, by, input);
    const homed = input.homeOnly === undefined ? on : await this.setHomeOnly(ctx, on, input.homeOnly, by);
    return input.proactive === undefined ? homed : this.setProactive(ctx, homed, input.proactive, by);
  }

  /**
   * A new space's agent, turned on as the person who just created it
   * (canGiveNewSpaceAgent, 2026-12-02): every shared space starts with one,
   * like a new org's general. The caller treats a refusal as "no agent".
   */
  async onNewSpace(ctx: ActorCtx, space: Space): Promise<Space> {
    enforce(canGiveNewSpaceAgent(await this.k.store.getMember(ctx.memberId), space));
    const input: SetSpaceAgentInput = { enabled: true, actingMode: 'direct' };
    return this.turnOn(ctx, space, this.k.attributionOf(ctx, input), input);
  }

  /**
   * Who may ask the agent outside its own space (2026-12-19, Space.agentHomeOnly): the same admin's
   * call as the switch, since the agent bills to whoever turned it on. Unchanged is a no-op with no event.
   */
  private async setHomeOnly(ctx: ActorCtx, space: Space, homeOnly: boolean, by: ReturnType<Kernel['attributionOf']>): Promise<Space> {
    if (!space.agentId || (space.agentHomeOnly === true) === homeOnly) return space;
    return this.k.lockedAs(ctx, space.id, async () => {
      const current = (await this.k.store.getSpace(space.id)) ?? space;
      if (!current.agentId || (current.agentHomeOnly === true) === homeOnly) return current;
      const { agentHomeOnly: _was, ...rest } = current;
      const next: Space = homeOnly ? { ...rest, agentHomeOnly: true } : rest;
      await this.k.store.putSpace(next);
      await this.k.appendNext(space.id, this.k.now(), { type: 'space_agent_changed', space: next, by });
      return next;
    });
  }

  /**
   * Whether the agent looks in on its space after something is said (2026-12-24, Space.agentProactive; spec §8 The space agent):
   * the same admin's call as the switch, since each look bills to whoever turned the agent on. Unchanged is a no-op
   * with no event. Turning it on makes nothing due: the next thing said does (`said`).
   */
  private async setProactive(ctx: ActorCtx, space: Space, proactive: boolean, by: ReturnType<Kernel['attributionOf']>): Promise<Space> {
    if (!space.agentId || (space.agentProactive === true) === proactive) return space;
    return this.k.lockedAs(ctx, space.id, async () => {
      const current = (await this.k.store.getSpace(space.id)) ?? space;
      if (!current.agentId || (current.agentProactive === true) === proactive) return current;
      const { agentProactive: _was, ...rest } = current;
      const next: Space = proactive ? { ...rest, agentProactive: true } : rest;
      await this.k.store.putSpace(next);
      await this.k.appendNext(space.id, this.k.now(), { type: 'space_agent_changed', space: next, by });
      return next;
    });
  }

  private async turnOn(ctx: ActorCtx, space: Space, by: ReturnType<Kernel['attributionOf']>, input: SetSpaceAgentInput): Promise<Space> {
    if (space.agentId) return space; // idempotent, no event
    const deps = this.deps;
    if (!deps) throw new HarborError('invalid_request', 'the space agent is not available on this server');
    // The admin's name for it, else the space's (protocol defaultSpaceAgentName), which follows the space's renames.
    const name = input.name?.replace(/\s+/g, ' ').trim() || defaultSpaceAgentName(space.name);
    // The account first: nothing is made for an admin the deployment cannot bill.
    const customer = deps.billing ? deps.billing.accountFor(await this.k.store.listIdentitiesOf(ctx.memberId)) : undefined;
    if (deps.billing && !customer) {
      throw new HarborError('invalid_request', 'A space’s agent bills to the Rowboat account of whoever turns it on, and you have none here');
    }
    const made = await this.spaces.createAgent({ displayName: name, ownerId: ctx.memberId, agentKind: SPACE_AGENT_KIND, agentConnection: BUILT_IN_CONNECTION });
    // It sets up agents for the space (a super agent), each its owner's to approve: the admin who turned it on may make it one, and does by turning it on.
    const agent: Member = { ...made, superAgent: { askBeforeCreate: true, askBeforeDelete: true } };
    try {
      await this.k.store.setAgentSuper(agent.id, agent.superAgent!);
      if (deps.billing && customer) {
        const key = await this.platform(() => deps.billing!.mintGatewayKey(customer, { ref: agent.id, name }));
        await deps.save(agent.id, key.key, ctx.memberId);
      }
      await this.spaces.addConnectionMember(space.id, agent.id, by);
      const updated = await this.k.lockedAs(ctx, space.id, async () => {
        const current = (await this.k.store.getSpace(space.id)) ?? space;
        // Two admins at once: the first one's agent stays, this one's is undone below.
        if (current.agentId) return undefined;
        const next: Space = { ...current, agentId: agent.id };
        await this.k.store.putSpace(next);
        await this.k.appendNext(space.id, this.k.now(), { type: 'space_agent_changed', space: next, by });
        return next;
      });
      if (!updated) {
        await this.discard(agent.id, customer);
        return (await this.k.store.getSpace(space.id)) ?? space;
      }
      deps.added(agent);
      // A space that reports to another, or is reported to, sends its new agent to visit (2026-12-18, core/reporting.ts).
      await this.reporting.agentTurnedOn(space.id, by).catch((err) => console.error(`[harbor] space agent ${agent.id} could not visit the spaces around its own:`, err));
      await this.welcome(updated, agent, ctx.memberId).catch((err) => console.error(`[harbor] space agent ${agent.id} could not say hello:`, err));
      return updated;
    } catch (err) {
      // Nothing half-made is left behind: the key, the member, its seat.
      await this.discard(agent.id, customer).catch(() => undefined);
      throw err;
    }
  }

  /**
   * The agent's first message (2026-12-02, "agent onboarding" in rowboat): it
   * introduces itself as the space's manager and asks what the space is for,
   * so a person meets it in the stream instead of finding it in settings. A
   * fixed text, not a turn: there at once, the same every time, and free.
   * Alone with its owner it says just to type, since every message reaches it
   * (aloneWithSpaceAgent); otherwise how to mention it. Best effort: the
   * agent is on whether or not the hello lands.
   */
  private async welcome(space: Space, agent: Member, ownerId: string): Promise<void> {
    const alone = aloneWithSpaceAgent(space, await this.k.store.listSpaceMembers(space.id), ownerId);
    const me = mentionToken({ kind: 'member', id: agent.id, label: agent.displayName });
    const body = [
      `Hi, I'm ${me}, the manager for #${space.name}.`,
      'I can set up agents to work here (Hermes, Codex, Claude Code and others), bring in your team, connect apps like GitHub or Linear, and keep notes and files in this space.',
      'What is this space for? Tell me and I’ll suggest where to start.',
      alone ? '_Just type here: while it’s only us, every message reaches me._' : `_Mention ${me} whenever you want me._`,
    ].join('\n\n');
    await this.feed.postMessage({ memberId: agent.id, agent: true }, space.id, { body, actingMode: 'direct' });
  }

  private async turnOff(ctx: ActorCtx, space: Space, by: ReturnType<Kernel['attributionOf']>): Promise<Space> {
    if (!space.agentId) return space; // idempotent, no event
    const agentId = space.agentId;
    const agent = await this.k.store.getMember(agentId);
    const updated = await this.k.lockedAs(ctx, space.id, async () => {
      const current = (await this.k.store.getSpace(space.id)) ?? space;
      if (!current.agentId) return current;
      const { agentId: _gone, agentHomeOnly: _only, agentProactive: _looks, ...rest } = current;
      const next: Space = rest;
      await this.k.store.putSpace(next);
      await this.k.appendNext(space.id, this.k.now(), { type: 'space_agent_changed', space: next, by });
      return next;
    }, { archived: 'allow' });
    // Billed to its owner, who may not be the admin turning it off.
    const customer = agent?.ownerId && this.deps?.billing ? this.deps.billing.accountFor(await this.k.store.listIdentitiesOf(agent.ownerId)) : undefined;
    await this.discard(agentId, customer);
    return updated;
  }

  /** The agent, gone the way a managed one goes: its connector stopped, its key revoked, deactivated and out of the space. */
  private async discard(agentId: string, customer: string | undefined): Promise<void> {
    await this.deps?.stop(agentId);
    if (customer) {
      await this.deps?.billing?.revokeGatewayKey(customer, agentId).catch((e) => console.log('[harbor] space agent: could not revoke a gateway key', { id: agentId, error: (e as Error).message }));
    }
    await this.spaces.deactivateAgent(agentId);
  }

  /** A call to the control plane: its refusal is the caller's to read, not an internal error. */
  private async platform<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      if (err instanceof HarborError) throw err;
      throw new HarborError('invalid_request', `Rowboat could not set this up: ${(err as Error).message}`.slice(0, 300));
    }
  }
}
