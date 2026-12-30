import { isManagedHermesPlugin, isSpaceAgent, type AgentCredential, type CalendarEntry, type Member } from '@rowboat/spaces-protocol';
import { ulid } from 'ulid';
import { hashAgentKey, mintAgentKeySecret } from '../agent-keys.js';
import { HarborError } from '../errors.js';
import type { SpaceHub } from '../hub.js';
import { assertSealingConfigured, credentialHint, seal, unseal } from '../sealing.js';
import type { HarborService } from '../service.js';
import type { Store } from '../store.js';
import type { CredentialTarget, PlatformSetup } from '../core/agents.js';
import type { WakeUpOutcome } from './space-agent/wake-ups.js';
import type { CheckInInput, CheckInOutcome } from './space-agent/check-ins.js';
import { HOSTED_CONNECTIONS, PLATFORMS, type ConnectorEnv, type ConnectorPlatform, type RunningConnector } from './platforms.js';
import type { SpaceAgentModels } from './space-agent/models.js';
import { spaceAgentPlatform } from './space-agent/index.js';

// Runs one org's connectors (spec §8 Connectors, 2026-09-30): one per agent
// whose connection is a platform Harbor calls. Started at boot for every such
// agent, and when one is added. One instance only for now: two Harbor
// instances would both start each connector and could act on the same
// invocation; the ownership lease that fixes it is on the list in SPEC.md §4
// "Running more than one instance".

export class HostedConnectors {
  private readonly running = new Map<string, RunningConnector>();
  /** One mint at a time per agent: two turns starting together share one key. */
  private readonly minting = new Map<string, Promise<string>>();

  constructor(
    private readonly deps: {
      store: Store;
      hub: SpaceHub;
      service: HarborService;
      orgId: string;
      /** The space agent's model (spec §8 The space agent, 2026-12-02), when the deployment has one; `pollMs` for tests. */
      spaceAgent?: { models: SpaceAgentModels; pollMs?: number };
    },
  ) {
    const sa = deps.spaceAgent;
    this.spaceAgent = sa ? spaceAgentPlatform(deps.store, sa.models, sa.pollMs !== undefined ? { pollMs: sa.pollMs } : {}) : undefined;
  }

  /** A space's own agent runs on the built-in connection, as Harbor itself, and needs the org's store for its turns. */
  private readonly spaceAgent: ConnectorPlatform | undefined;

  /** Check a platform credential before anything is saved: that this Harbor can seal it, then with the platform. */
  async verify(connection: string, secret: string, target: CredentialTarget): Promise<void> {
    const platform = PLATFORMS[connection];
    if (!platform) throw new HarborError('invalid_request', `this Harbor has no connector for ${connection}`);
    assertSealingConfigured();
    await platform.verify(secret, target);
  }

  /** Seal and store an agent's credential for this org (a replacement clears a rejection). */
  async save(agentId: string, secret: string, setBy: string): Promise<AgentCredential> {
    const agent = await this.deps.store.getMember(agentId);
    const hint = (agent ? this.platformOf(agent)?.hint?.(secret) : undefined) ?? credentialHint(secret);
    const credential = { hint, setBy, setAt: this.deps.service.now() };
    await this.deps.store.putAgentCredential({ agentId, sealed: seal(secret, this.deps.orgId, agentId), ...credential });
    return credential;
  }

  /** The agent's platform's words for an alert, or undefined when it says nothing (spec §8 Alerts). */
  alert(connection: string, payload: unknown): string | undefined {
    return PLATFORMS[connection]?.alert?.(payload);
  }

  /** The platform's setup for the Add flow (2026-11-02), when its agent is an instance. */
  setup(connection: string): PlatformSetup | undefined {
    return PLATFORMS[connection]?.setup;
  }

  async startAll(): Promise<void> {
    for (const agent of await this.deps.store.listAgentsByConnection([...HOSTED_CONNECTIONS, 'plugin'])) this.ensure(agent);
  }

  /** Start the agent's connector if Harbor runs one for its connection and it isn't running yet. */
  ensure(agent: Member): void {
    if (agent.deactivatedAt || agent.removedAt || this.running.has(agent.id) || !agent.agentConnection) return;
    const platform = isSpaceAgent(agent) ? this.spaceAgent
      : isManagedHermesPlugin(agent) ? PLATFORMS.maritime : PLATFORMS[agent.agentConnection];
    if (!platform) return;
    this.running.set(agent.id, platform.start(this.env(agent)));
  }

  /** Hand a wake-up's run to its agent's connector (wake-ups.ts, 2026-12-05); undefined when the agent isn't running here. */
  wakeUp(agentId: string, entry: CalendarEntry, signal: AbortSignal): Promise<WakeUpOutcome> | undefined {
    return this.running.get(agentId)?.wakeUp?.(entry, signal);
  }

  /** Hand a check-in to its agent's connector (check-ins.ts, 2026-12-24); undefined when the agent isn't running here. */
  checkIn(agentId: string, input: CheckInInput, signal: AbortSignal): Promise<CheckInOutcome> | undefined {
    return this.running.get(agentId)?.checkIn?.(input, signal);
  }

  /** A test call with the agent's saved credential (2026-12-15, Grok Bot): throws what to fix. */
  async test(agent: Member): Promise<void> {
    const platform = this.platformOf(agent);
    if (!platform?.test) throw new HarborError('invalid_request', `${agent.displayName} has nothing to test`);
    await platform.test(this.env(agent));
  }

  private platformOf(agent: Member): ConnectorPlatform | undefined {
    if (!agent.agentConnection) return undefined;
    return isSpaceAgent(agent) ? this.spaceAgent : isManagedHermesPlugin(agent) ? PLATFORMS.maritime : PLATFORMS[agent.agentConnection];
  }

  /** Stop one agent's connector (a managed agent being deleted, 2026-10-26). Idempotent. */
  async stop(agentId: string): Promise<void> {
    const running = this.running.get(agentId);
    if (!running) return;
    this.running.delete(agentId);
    await running.stop();
  }

  async stopAll(): Promise<void> {
    const running = [...this.running.values()];
    this.running.clear();
    await Promise.allSettled(running.map((connector) => connector.stop()));
  }

  /** An agent's platform credential, unsealed for one call; undefined when it has none. */
  async credential(agentId: string): Promise<string | undefined> {
    const stored = await this.deps.store.getAgentCredential(agentId);
    return stored ? unseal(stored.sealed, stored.sealedScope ?? this.deps.orgId, agentId) : undefined;
  }

  private env(agent: Member): ConnectorEnv {
    const { store, hub, service, orgId } = this.deps;
    const tag = `[harbor] connector ${agent.agentConnection} ${agent.id}:`;
    return {
      agent,
      orgUrl: orgUrl(service.org.address),
      service,
      ctx: { memberId: agent.id, agent: true },
      subscribe: (fn) => hub.subscribeMember(agent.id, fn),
      subscribeSpace: (spaceId, fn) => hub.subscribe(spaceId, fn),
      credential: async () => {
        const secret = await this.credential(agent.id);
        if (secret === undefined) throw new HarborError('invalid_request', 'this agent has no platform key');
        return secret;
      },
      rejectCredential: (reason) => store.rejectAgentCredential(agent.id, service.now(), reason),
      agentKey: () => this.agentKey(agent.id),
      thread: {
        get: (spaceId, threadRootId) => store.getConnectionThread(agent.id, spaceId, threadRootId),
        put: (spaceId, threadRootId, data) => store.putConnectionThread(agent.id, spaceId, threadRootId, data, service.now()),
      },
      log: (message, detail) => (detail === undefined ? console.log(tag, message) : console.log(tag, message, detail)),
    };
  }

  /**
   * The key the agent's workspaces call Spaces with (spec §8 Connectors,
   * 2026-10-06): the one kept for it, or a new one when there is none or its
   * owner revoked it. Created by the agent itself, so the agent page lists it
   * beside the owner's keys.
   */
  agentKey(agentId: string): Promise<string> {
    const inFlight = this.minting.get(agentId);
    if (inFlight) return inFlight;
    const work = (async () => {
      const { store, service, orgId } = this.deps;
      const kept = await store.getConnectorKey(agentId);
      if (kept) {
        const key = await store.getAgentKey(kept.keyId);
        if (key && !key.revokedAt) return unseal(kept.sealed, kept.sealedScope, connectorKeyBinding(agentId));
      }
      assertSealingConfigured();
      const secret = mintAgentKeySecret();
      const keyId = ulid();
      const at = service.now();
      await store.putAgentKey({ id: keyId, agentId, hash: hashAgentKey(secret), createdBy: agentId, createdAt: at });
      await store.putConnectorKey(agentId, keyId, seal(secret, orgId, connectorKeyBinding(agentId)), at);
      return secret;
    })().finally(() => this.minting.delete(agentId));
    this.minting.set(agentId, work);
    return work;
  }
}

/** Sealed under a binding of its own, so it can never be swapped for the agent's platform credential. */
const connectorKeyBinding = (agentId: string) => `${agentId}#workspace-key`;

/** `host[:port]` → a URL: plain http only on this machine. */
export function orgUrl(address: string): string {
  return /^(localhost|127\.0\.0\.1)(:\d+)?$/.test(address) ? `http://${address}` : `https://${address}`;
}
