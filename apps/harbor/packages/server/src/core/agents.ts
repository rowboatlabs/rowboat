import { randomBytes, timingSafeEqual } from 'node:crypto';
import { CREDENTIAL_LATER_CONNECTIONS, HARBOR_RUN_CONNECTIONS, INSTANCE_CONNECTIONS, NO_CREDENTIAL_CONNECTIONS, WATCH_CONNECTION, type SignalEvent, type SignalNote, PERSONAL_ONLY_CONNECTIONS, isAgentPair, isConnectionMember, isSpaceAgent, type AgentCredential, type AgentHook, type AgentKey, type AgentKeySecret, type AgentListing, type InvocationOptionValues, type Member, type PlatformInstance, type SuperAgent } from '@rowboat/spaces-protocol';
import { hashAgentKey, mintAgentKeySecret } from '../agent-keys.js';
import { HarborError } from '../errors.js';
import { agentsManagedBy, canAddAgent, canClearAgentHook, canCreateAgentKey, canDeleteAgent, canRenameAgent, canRevokeAgentKey, canSetAgentHook, canSetAgentPersonal, canSetAgentProfile, canSetSuperAgent, enforce, canRemoveSpaceAgent } from '../policy.js';
import type { StoredAgentKey, StoredAgentSignal } from '../store.js';
import type { Kernel, ActorCtx } from './kernel.js';
import { oneLine, type Spaces } from './spaces.js';

// Agent members and their keys (spec §4 Agent members, 2026-09-29). Any
// person adds an agent and owns it; the owner alone creates its keys; the
// owner or an admin revokes them. A key is a bearer secret presented as the
// agent itself — auth.ts resolves it on every face — and the org keeps only
// its hash. Render face only: a secret never passes through a tool.
//
// An agent's kind and connection (2026-09-30) are set here and never change.
// A platform connection's credential is checked and stored by the connector
// host (connectors/host.ts), which seals it for this org; this module keeps
// the rules: who may set it, and that only a platform agent has one.

/** What the connector host does for agent creation. Absent = this org runs no connectors. */
/** What a platform credential is checked against: the agent's kind and, for an instance connection, its instance. */
export interface CredentialTarget {
  kind: string;
  instance?: string;
}

/** A platform's setup for the Add flow (2026-11-02): see ConnectorPlatform.setup. */
export interface PlatformSetup {
  list(secret: string): Promise<PlatformInstance[]>;
  create?(secret: string, input: { kind: string; name: string; monthlyBudgetUsd: number; autoSleep: boolean }): Promise<PlatformInstance>;
}

export interface AgentConnectorHooks {
  verify(connection: string, secret: string, target: CredentialTarget): Promise<void>;
  save(agentId: string, secret: string, setBy: string): Promise<AgentCredential>;
  added(agent: Member): void;
  /** What the agent's connector says about an alert its service sent (spec §8 Alerts): a message, or nothing to say. */
  alert(connection: string, payload: unknown): string | undefined;
  /** The platform's setup for the Add flow, when its agent is an instance (2026-11-02). */
  setup(connection: string): PlatformSetup | undefined;
  /** Stop the agent's connector, if Harbor runs one (an agent deleted, 2026-11-13). */
  stop(agentId: string): Promise<void>;
  /** The org's address with its scheme, for the MCP server a super agent's new agent is pointed at (2026-12-02). */
  orgUrl(): string;
  /** A test call with the agent's saved credential (2026-12-15, Grok Bot's Send test). */
  test(agent: Member): Promise<void>;
}

/** The secret in a hook's address: like an agent key, random enough that a fast hash is safe to store. */
const HOOK_TOKEN_PREFIX = 'rbh_';
/** A signal's address token (2026-12-17): its own prefix, so one is never mistaken for a key. */
const SIGNAL_TOKEN_PREFIX = 'rbs_';
/** What an agent's page shows of its OAuth sign-in (2026-12-20). */
type OAuthSummary = { linkedAt: string; lastUsedAt?: string };
/** Muse checks every ten seconds: six reads a minute, twenty allowed, as Roma's (2026-12-17). Tests change it, as wakeTransport lets them reach a local server. */
export const signalLimits = { readsPerMinute: 20 };
const SIGNAL_WINDOW_MS = 60_000;
/** A first read's cursor sits this far back, so work landing during it is handed out on the next. */
const SIGNAL_FIRST_LOOKBACK_MS = 5_000;
/** How often a check is written down: the page says when it last checked, to the half minute. */
const SIGNAL_TOUCH_MS = 30_000;

export class Agents {
  private hooks: AgentConnectorHooks | undefined;

  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
  ) {}

  attachConnectors(hooks: AgentConnectorHooks): void {
    this.hooks = hooks;
  }

  private async actor(ctx: ActorCtx): Promise<Member> {
    const member = await this.k.store.getMember(ctx.memberId);
    if (!member) throw new HarborError('not_a_member', 'not a member of this org');
    return member;
  }

  private async agent(agentId: string): Promise<Member> {
    const agent = await this.k.store.getMember(agentId);
    // A space connection's member is Harbor's to manage, through its connection (spec §8 Space connections, 2026-11-28): no keys, no rename, no deleting it here.
    if (!agent || agent.kind !== 'agent' || isConnectionMember(agent)) throw new HarborError('not_found', 'no such agent');
    return agent;
  }

  /** The agents the caller manages, each with its keys (never their secrets). */
  async list(ctx: ActorCtx): Promise<AgentListing[]> {
    const actor = await this.actor(ctx);
    const agents = (await this.k.store.listAgents(agentsManagedBy(actor) === 'all' ? null : actor.id)).filter((a) => !isConnectionMember(a));
    const keys = await this.k.store.listAgentKeys(agents.map((a) => a.id));
    const credentials = await this.k.store.listAgentCredentials(agents.map((a) => a.id));
    const hooks = await this.k.store.listAgentHooks(agents.map((a) => a.id));
    return agents.map((agent) => {
      const stored = credentials.find((c) => c.agentId === agent.id);
      const { agentId: _agentId, sealed: _sealed, sealedScope: _scope, ...credential } = stored ?? ({} as never);
      const hook = hooks.find((h) => h.agentId === agent.id);
      return {
        agent,
        keys: keys.filter((k) => k.agentId === agent.id),
        ...(stored ? { credential } : {}),
        ...(hook ? { hook: { spaceId: hook.spaceId, setBy: hook.setBy, setAt: hook.setAt } } : {}),
      };
    });
  }

  /**
   * Add an agent: the caller owns it and gets its first key, shown this once.
   * A platform agent's credential is checked with the platform first, so a
   * refused key creates nothing.
   */
  async add(
    ctx: ActorCtx,
    input: { displayName: string; kind: string; connection: string; credential?: string; instance?: string; personal?: boolean },
  ): Promise<{ agent: Member; key: AgentKeySecret }> {
    enforce(canAddAgent(await this.actor(ctx)));
    if (!isAgentPair(input.kind, input.connection)) {
      throw new HarborError('invalid_request', `${input.kind} through ${input.connection} is not a kind of agent this Harbor knows`);
    }
    // A Grok Bot's wake URL comes after the agent (2026-12-09): its routine needs the agent's MCP address first.
    const later = CREDENTIAL_LATER_CONNECTIONS.includes(input.connection);
    // A Muse takes no credential at all (2026-12-17): Harbor never calls it.
    const none = NO_CREDENTIAL_CONNECTIONS.includes(input.connection);
    const platform = HARBOR_RUN_CONNECTIONS.includes(input.connection) && !none && (input.credential !== undefined || !later);
    if (platform && input.credential === undefined) throw new HarborError('invalid_request', `a ${input.connection} agent needs its ${input.connection} key`);
    if (!platform && input.credential !== undefined) throw new HarborError('invalid_request', 'only an agent Harbor reaches through a platform takes a credential');
    // An instance connection's agent is one instance on the platform (2026-10-05): named at Add, never after.
    const onInstance = INSTANCE_CONNECTIONS.includes(input.connection);
    if (onInstance && input.instance === undefined) throw new HarborError('invalid_request', `a ${input.connection} agent is one ${input.connection} instance: name it`);
    if (!onInstance && input.instance !== undefined) throw new HarborError('invalid_request', `a ${input.connection} agent runs on no instance of its own`);
    if (platform) {
      if (!this.hooks) throw new HarborError('invalid_request', `this Harbor runs no ${input.connection} connector`);
      await this.hooks.verify(input.connection, input.credential!, { kind: input.kind, ...(input.instance ? { instance: input.instance } : {}) });
    }
    const agent = await this.spaces.createAgent({
      displayName: input.displayName,
      ownerId: ctx.memberId,
      agentKind: input.kind,
      agentConnection: input.connection,
      ...(input.instance ? { agentInstance: input.instance } : {}),
      // A local agent runs on its owner's computer: always personal (2026-10-28).
      ...(input.personal || PERSONAL_ONLY_CONNECTIONS.includes(input.connection) ? { personal: true } : {}),
    });
    if (platform) await this.hooks!.save(agent.id, input.credential!, ctx.memberId);
    const key = await this.mint(ctx, agent.id);
    this.hooks?.added(agent);
    return { agent, key };
  }

  /** Replace a platform agent's credential: the owner only, checked with the platform first; clears a rejection. */
  async setCredential(ctx: ActorCtx, agentId: string, secret: string): Promise<AgentCredential> {
    const agent = await this.agent(agentId);
    enforce(canCreateAgentKey(await this.actor(ctx), agent));
    const connection = agent.agentConnection ?? '';
    if (!HARBOR_RUN_CONNECTIONS.includes(connection)) throw new HarborError('invalid_request', 'only an agent Harbor reaches through a platform has a credential');
    if (!this.hooks) throw new HarborError('invalid_request', `this Harbor runs no ${connection} connector`);
    this.k.guardWrite();
    // The new key must still reach the agent's own instance.
    await this.hooks.verify(connection, secret, { kind: agent.agentKind ?? '', ...(agent.agentInstance ? { instance: agent.agentInstance } : {}) });
    return this.hooks.save(agentId, secret, ctx.memberId);
  }

  /**
   * Test a platform agent's saved credential (2026-12-15, Harshvardhan: "no
   * way to know it works"): the owner only. For a Grok Bot, a wake that
   * names no work, so its routine runs, finds nothing and stops.
   */
  async testCredential(ctx: ActorCtx, agentId: string): Promise<void> {
    const agent = await this.agent(agentId);
    enforce(canCreateAgentKey(await this.actor(ctx), agent));
    if (!this.hooks) throw new HarborError('invalid_request', 'this Harbor runs no connectors');
    await this.hooks.test(agent);
  }

  /**
   * Rename an agent (spec §4 Agent members, amended 2026-10-21): the owner
   * only. An org fact, like a person's rename: no event, no lock, and history
   * keeps its attribution because it keys on the id.
   */
  async rename(ctx: ActorCtx, agentId: string, input: { displayName: string }): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canRenameAgent(await this.actor(ctx), agent));
    const displayName = oneLine(input.displayName);
    if (!displayName) throw new HarborError('invalid_request', 'an agent’s name needs at least one character');
    if (displayName === agent.displayName) return agent; // idempotent no-op: no write
    this.k.guardWrite();
    const updated: Member = { ...agent, displayName };
    await this.k.store.putMember(updated);
    return updated;
  }

  /**
   * Set an agent's description and instructions (spec §4 Agent members,
   * 2026-10-29): the owner only. A field left out keeps its value; an empty
   * one clears it. The description is one line, like a person's title; the
   * instructions keep their lines. An org fact like a rename, told to every
   * member as a profile change so rosters show the new description.
   */
  async setProfile(ctx: ActorCtx, agentId: string, input: { title?: string; instructions?: string }): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canSetAgentProfile(await this.actor(ctx), agent));
    const title = input.title === undefined ? agent.title : oneLine(input.title) || undefined;
    const instructions = input.instructions === undefined ? agent.instructions : input.instructions.trim() || undefined;
    if (title === agent.title && instructions === agent.instructions) return agent; // idempotent no-op: no write
    this.k.guardWrite();
    await this.k.store.setAgentProfile(agentId, { title: title ?? null, instructions: instructions ?? null });
    const updated = await this.agent(agentId);
    await this.k.publishProfile(updated);
    return updated;
  }

  /**
   * Switch an agent between channel and personal (spec §4 Agent members,
   * amended 2026-10-27): the owner only. Like a rename, an org fact with no
   * event. The invocation rule reads the flag when a message arrives, so what
   * is already queued finishes and everything asked after follows the new
   * setting; Jev's candidates read it the same way.
   */
  async setPersonal(ctx: ActorCtx, agentId: string, input: { personal: boolean }): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canSetAgentPersonal(await this.actor(ctx), agent));
    // A space's own agent is for everyone in its space (spec §8 The space agent, 2026-12-02).
    if (isSpaceAgent(agent)) throw new HarborError('invalid_request', `${agent.displayName} is a space’s own agent: anyone in its space can ask it`);
    if ((agent.personal === true) === input.personal) return agent; // idempotent no-op: no write
    if (!input.personal && PERSONAL_ONLY_CONNECTIONS.includes(agent.agentConnection ?? '')) {
      throw new HarborError('invalid_request', `${agent.displayName} runs on its owner’s computer, so only its owner can use it`);
    }
    this.k.guardWrite();
    await this.k.store.setAgentPersonal(agentId, input.personal);
    return this.agent(agentId);
  }

  /**
   * The Add flow's platform setup (2026-11-02, in Harbor so it works on the
   * web): the instances a pasted key reaches, and a new one where the
   * platform makes them. A person, as only a person adds an agent; the key is
   * used for the call and kept nowhere.
   */
  async listSetupInstances(ctx: ActorCtx, connection: string, key: string): Promise<PlatformInstance[]> {
    const setup = this.setupFor(await this.actor(ctx), connection);
    return this.onPlatform(() => setup.list(key));
  }

  async createSetupInstance(ctx: ActorCtx, connection: string, input: { key: string; kind: string; name: string; monthlyBudgetUsd: number; autoSleep: boolean }): Promise<PlatformInstance> {
    const setup = this.setupFor(await this.actor(ctx), connection);
    if (!setup.create) throw new HarborError('invalid_request', `Rowboat can’t create one on ${connection}; pick an existing one`);
    const { key, ...rest } = input;
    return this.onPlatform(() => setup.create!(key, rest));
  }

  /** Whether this platform's setup can make a new instance (agent37), for a super agent's chat setup (2026-12-02). */
  canCreateInstance(connection: string): boolean {
    return this.hooks?.setup(connection)?.create !== undefined;
  }

  orgUrl(): string | undefined {
    return this.hooks?.orgUrl();
  }

  private setupFor(actor: Member, connection: string) {
    enforce(canAddAgent(actor));
    const setup = this.hooks?.setup(connection);
    if (!setup) throw new HarborError('invalid_request', `${connection} has nothing to set up here`);
    return setup;
  }

  /** A platform's refusal, in its own words, as the caller's to fix. */
  private async onPlatform<T>(fn: () => Promise<T>): Promise<T> {
    try {
      return await fn();
    } catch (err) {
      throw new HarborError('invalid_request', (err as Error).message.slice(0, 1000));
    }
  }

  /**
   * Make an agent a super agent, change what it may do, or make it ordinary
   * again with null (spec §4 Agent members, 2026-11-02): an admin. The same
   * value is a no-op: no write.
   */
  async setSuper(ctx: ActorCtx, agentId: string, input: { superAgent: SuperAgent | null }): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canSetSuperAgent(await this.actor(ctx), agent));
    const next = input.superAgent ? { askBeforeCreate: input.superAgent.askBeforeCreate, askBeforeDelete: input.superAgent.askBeforeDelete } : null;
    const current = agent.superAgent ? { askBeforeCreate: agent.superAgent.askBeforeCreate, askBeforeDelete: agent.superAgent.askBeforeDelete } : null;
    if (JSON.stringify(current) === JSON.stringify(next)) return agent; // idempotent no-op: no write
    this.k.guardWrite();
    await this.k.store.setAgentSuper(agentId, next);
    return this.agent(agentId);
  }

  /**
   * Set the agent's option defaults (spec §8 Invocation options, 2026-10-01):
   * the owner only, like its keys; each for an option its connector declared,
   * a declared choice or a toggle's value. Replaces them all.
   */
  async setOptionDefaults(ctx: ActorCtx, agentId: string, defaults: InvocationOptionValues): Promise<InvocationOptionValues> {
    const agent = await this.agent(agentId);
    enforce(canCreateAgentKey(await this.actor(ctx), agent));
    this.k.guardWrite();
    const declared = (await this.k.store.getAgentCapabilities(agentId))?.options ?? [];
    for (const [key, value] of Object.entries(defaults)) {
      const option = declared.find((o) => o.key === key);
      if (!option) throw new HarborError('invalid_request', `${agent.displayName} has no option "${key}"`);
      const fits = option.type === 'toggle' ? typeof value === 'boolean' : typeof value === 'string' && option.choices.some((c) => c.id === value);
      if (!fits) throw new HarborError('invalid_request', `that is not one of ${option.label}'s choices`);
    }
    await this.k.store.putAgentOptionDefaults(agentId, defaults, ctx.memberId, this.k.now());
    return defaults;
  }

  /**
   * Point a platform agent's alerts at a space (spec §8 Alerts, 2026-10-03):
   * the owner, in a space they and the agent are both members of. A new
   * secret every time, returned this once; the old address stops working.
   */
  async setHook(ctx: ActorCtx, agentId: string, spaceId: string): Promise<{ hook: AgentHook; token: string }> {
    const agent = await this.agent(agentId);
    enforce(canSetAgentHook(await this.actor(ctx), agent));
    if (!HARBOR_RUN_CONNECTIONS.includes(agent.agentConnection ?? '')) throw new HarborError('invalid_request', 'only an agent Harbor reaches through a platform takes alerts');
    await this.k.requireMember(ctx, spaceId);
    if (!(await this.k.store.getMembership(spaceId, agentId))) throw new HarborError('invalid_request', `add ${agent.displayName} to the space first`);
    this.k.guardWrite();
    const token = HOOK_TOKEN_PREFIX + randomBytes(32).toString('base64url');
    const hook: AgentHook = { spaceId, setBy: ctx.memberId, setAt: this.k.now() };
    await this.k.store.putAgentHook({ ...hook, agentId, tokenHash: hashAgentKey(token) });
    return { hook, token };
  }

  /** Turn an agent's alerts off. Idempotent. */
  async clearHook(ctx: ActorCtx, agentId: string): Promise<void> {
    enforce(canClearAgentHook(await this.actor(ctx), await this.agent(agentId)));
    this.k.guardWrite();
    await this.k.store.deleteAgentHook(agentId);
  }

  /**
   * An alert at an agent's address: where it goes and what the agent says,
   * or nothing to say. An unknown agent and a wrong secret are the same
   * not_found, so the address reveals nothing.
   */
  async hookAlert(agentId: string, token: string, payload: unknown): Promise<{ spaceId: string; body: string } | undefined> {
    const hook = await this.k.store.getAgentHook(agentId);
    const given = Buffer.from(hashAgentKey(token), 'hex');
    if (!hook || !timingSafeEqual(given, Buffer.from(hook.tokenHash, 'hex'))) throw new HarborError('not_found', 'no such hook');
    const agent = await this.agent(agentId);
    if (!this.hooks) throw new HarborError('not_found', 'no such hook');
    const body = this.hooks.alert(agent.agentConnection ?? '', payload);
    return body ? { spaceId: hook.spaceId, body } : undefined;
  }

  /** Another key, for rotation: create, switch the agent over, revoke the old one. */
  async createKey(ctx: ActorCtx, agentId: string): Promise<AgentKeySecret> {
    enforce(canCreateAgentKey(await this.actor(ctx), await this.agent(agentId)));
    this.k.guardWrite();
    return this.mint(ctx, agentId);
  }

  /** Whether the caller may delete this agent: its owner (2026-11-13). Answers the agent. */
  async deletable(ctx: ActorCtx, agentId: string): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canDeleteAgent(await this.actor(ctx), agent));
    enforce(canRemoveSpaceAgent(agent));
    return agent;
  }

  /**
   * Delete an agent no platform of Rowboat's hosts (2026-11-13), the way a
   * managed one goes: deactivated, its keys revoked, out of every shared
   * space, its connector and alert hook stopped. Its messages and DMs stay.
   * Idempotent.
   */
  async delete(ctx: ActorCtx, agentId: string): Promise<Member> {
    await this.deletable(ctx, agentId);
    this.k.guardWrite();
    await this.spaces.deactivateAgent(agentId);
    await this.hooks?.stop(agentId);
    await this.k.store.deleteAgentHook(agentId);
    await this.k.store.deleteAgentSignal(agentId);
    await this.k.store.deleteAgentOAuthLinks(agentId);
    return (await this.k.store.getMember(agentId))!;
  }

  // --- an agent's signal (2026-12-17, Muse as an agent) ------------------------------
  // Muse can't be called and keeps its key only in its connector's secure
  // field, so it checks a public address of its agent's own every few seconds.
  // The address says only whether work waits and since when: never what,
  // where or whose, so a leaked one tells a stranger next to nothing, and its
  // owner replaces it.

  /** The signal of an agent its caller owns, made on first read. */
  async signal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    const agent = await this.watcher(ctx, agentId);
    const stored = await this.k.store.getAgentSignal(agent.id);
    if (stored) return stored;
    this.k.guardWrite();
    return this.newSignal(agent.id);
  }

  /** A new address: the old one stops working at once. */
  async replaceSignal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    const agent = await this.watcher(ctx, agentId);
    this.k.guardWrite();
    return this.newSignal(agent.id);
  }

  /** A test: the note says work waits until the agent next reads its work. */
  async testSignal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    const signal = await this.signal(ctx, agentId);
    this.k.guardWrite();
    await this.k.store.testAgentSignal(signal.agentId, this.k.now());
    return (await this.k.store.getAgentSignal(signal.agentId))!;
  }

  /** The agent read its work through the tools: a waiting test is answered. */
  async signalAnswered(agentId: string): Promise<void> {
    if (this.k.readOnly) return;
    await this.k.store.answerAgentSignalTest(agentId, this.k.now());
  }

  /**
   * The public address's events after `since` (2026-12-17, the shape of
   * Roma's signal): waiting invocations and an unanswered test, each an
   * opaque id, a type and a time. The cursor is the newest time handed out;
   * without one, no events and a cursor a few seconds back, so work that
   * lands while the first read runs is still handed out next time (a repeat
   * does nothing: the agent reads its work from its tools). Unknown,
   * replaced and deleted agents' tokens are all not_found; more than twenty
   * reads a minute is rate_limited with Retry-After. A read is recorded at
   * most once every half minute.
   */
  async readSignal(token: string, since?: string): Promise<SignalNote> {
    const nowMs = Date.parse(this.k.now());
    const window = this.signalReads.get(token);
    if (window && nowMs - window.start < SIGNAL_WINDOW_MS && window.count >= signalLimits.readsPerMinute) {
      const error = new HarborError('rate_limited', `read this address at most ${signalLimits.readsPerMinute} times a minute`);
      error.retryAfter = Math.max(1, Math.ceil((window.start + SIGNAL_WINDOW_MS - nowMs) / 1000));
      throw error;
    }
    const signal = await this.k.store.getAgentSignalByToken(token);
    const agent = signal ? await this.k.store.getMember(signal.agentId) : undefined;
    if (!signal || !agent || agent.deactivatedAt || agent.removedAt) throw new HarborError('not_found', 'no such signal');
    if (!window || nowMs - window.start >= SIGNAL_WINDOW_MS) this.signalReads.set(token, { start: nowMs, count: 1 });
    else window.count += 1;
    if (this.signalReads.size > 10_000) this.signalReads.clear();
    if (!this.k.readOnly) await this.k.store.touchAgentSignal(agent.id, new Date(nowMs).toISOString(), new Date(nowMs - SIGNAL_TOUCH_MS).toISOString());
    const after = since && !Number.isNaN(Date.parse(since)) ? new Date(Date.parse(since)).toISOString() : undefined;
    if (!after) return { events: [], cursor: new Date(nowMs - SIGNAL_FIRST_LOOKBACK_MS).toISOString() };
    const events: SignalEvent[] = (await this.k.store.listInvocationsForAgent(agent.id, ['pending']))
      .filter((i) => i.createdAt > after)
      .map((i) => ({ id: i.id, type: 'work' as const, at: i.createdAt }));
    if (signal.testedAt && !signal.testAnsweredAt && signal.testedAt > after) events.push({ id: `ping-${Date.parse(signal.testedAt)}`, type: 'ping', at: signal.testedAt });
    events.sort((a, b) => a.at.localeCompare(b.at));
    return { events, cursor: events.at(-1)?.at ?? after };
  }

  private readonly signalReads = new Map<string, { start: number; count: number }>();

  /**
   * Sign the agent in with an OAuth client (2026-12-20, Muse): the consent
   * page, as its owner, links the client to it. One link per (owner, client);
   * linking again moves it to this agent.
   */
  async linkOAuth(ctx: ActorCtx, agentId: string, clientId: string): Promise<StoredAgentSignal & { oauth?: OAuthSummary }> {
    if (ctx.agent) throw new HarborError('forbidden', 'only a person signs an agent in');
    const agent = await this.watcher(ctx, agentId);
    this.k.guardWrite();
    await this.k.store.putAgentOAuthLink({ ownerId: ctx.memberId, clientId, agentId: agent.id, linkedAt: this.k.now() });
    return this.signalWithOAuth(ctx, agent.id);
  }

  /** Sign the agent out of OAuth: its clients' tokens act as their owner again. Idempotent. */
  async unlinkOAuth(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal & { oauth?: OAuthSummary }> {
    const agent = await this.watcher(ctx, agentId);
    this.k.guardWrite();
    await this.k.store.deleteAgentOAuthLinks(agent.id);
    return this.signalWithOAuth(ctx, agent.id);
  }

  /** The signal with how its agent signs in by OAuth, for the agent's page. */
  async signalWithOAuth(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal & { oauth?: OAuthSummary }> {
    const signal = await this.signal(ctx, agentId);
    const links = await this.k.store.listAgentOAuthLinks(signal.agentId);
    if (links.length === 0) return signal;
    const linkedAt = links.map((l) => l.linkedAt).sort().at(-1)!;
    const lastUsedAt = links.map((l) => l.lastUsedAt).filter((t): t is string => Boolean(t)).sort().at(-1);
    return { ...signal, oauth: { linkedAt, ...(lastUsedAt ? { lastUsedAt } : {}) } };
  }

  private async watcher(ctx: ActorCtx, agentId: string): Promise<Member> {
    const agent = await this.agent(agentId);
    enforce(canCreateAgentKey(await this.actor(ctx), agent));
    if (agent.agentConnection !== WATCH_CONNECTION) throw new HarborError('invalid_request', `${agent.displayName} has no signal: Harbor reaches it another way`);
    return agent;
  }

  private async newSignal(agentId: string): Promise<StoredAgentSignal> {
    const signal: StoredAgentSignal = { agentId, token: SIGNAL_TOKEN_PREFIX + randomBytes(24).toString('base64url'), createdAt: this.k.now() };
    await this.k.store.putAgentSignal(signal);
    return signal;
  }

  /** Revoke a key. Idempotent: a revoked key keeps its first revocation time. */
  async revokeKey(ctx: ActorCtx, agentId: string, keyId: string): Promise<AgentKey> {
    enforce(canRevokeAgentKey(await this.actor(ctx), await this.agent(agentId)));
    const key = await this.k.store.getAgentKey(keyId);
    if (!key || key.agentId !== agentId) throw new HarborError('not_found', 'no such key for this agent');
    await this.k.store.revokeAgentKey(keyId, this.k.now());
    const { hash: _hash, ...revoked } = (await this.k.store.getAgentKey(keyId))!;
    return revoked;
  }

  private async mint(ctx: ActorCtx, agentId: string): Promise<AgentKeySecret> {
    const secret = mintAgentKeySecret();
    const key: StoredAgentKey = { id: this.k.ulid(), agentId, hash: hashAgentKey(secret), createdBy: ctx.memberId, createdAt: this.k.now() };
    await this.k.store.putAgentKey(key);
    const { hash: _hash, ...metadata } = key;
    return { ...metadata, secret };
  }
}
