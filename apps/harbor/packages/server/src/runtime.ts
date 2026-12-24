import type { GraphOptions } from './core/graph.js';
import type { LinkPreviews } from './link-previews.js';
import { jevFromEnv, type JevApi } from './jev.js';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { getRequestListener } from '@hono/node-server';
import { bindAuth, type AuthDriver, type OrgAuth } from './auth.js';
import { billingFromEnv, type BillingAccounts } from './billing.js';
import { connectionsBackendFromEnv, type ConnectionsBackend } from './connections/backend.js';
import { gatewayWriter, type UpdateWriter } from './connections/writer.js';
import type { ConnectionsOptions } from './core/connections.js';
import type { SlackOptions } from './core/slack.js';
import { slackApiFromEnv, type SlackApi } from './slack/api.js';
import { seal, unseal } from './sealing.js';
import type { BlobStore } from './blobs.js';
import { HostedConnectors, orgUrl } from './connectors/host.js';
import { PLATFORMS } from './connectors/platforms.js';
import { ReplicasWorkspaceIdentity } from './connectors/replicas/identity.js';
import { openRouterApi, type OpenRouterApi } from './openrouter.js';
import { spaceAgentModelsFromEnv, type SpaceAgentModels } from './connectors/space-agent/models.js';
import { WakeUps, wakeUpFailedBody } from './connectors/space-agent/wake-ups.js';
import { CheckIns } from './connectors/space-agent/check-ins.js';
import { OwnAgents } from './connectors/own-agent/index.js';
import { Looks } from './connectors/own-agent/looks.js';
import { maritimeProvisioner } from './connectors/maritime/provisioning.js';
import type { HostingProvider } from './core/hosting.js';
import { buildHttpApp } from './http.js';
import type { SpaceHub } from './hub.js';
import { handleMcpRequest, isMcpPath } from './mcp.js';
import { Notifier } from './notify.js';
import { PushSender } from './push.js';
import { HarborService, type OrgInfo } from './service.js';
import type { Store } from './store.js';
import type { LiveDeps } from './ws.js';

// The one place an org's object graph is assembled: the service core, the
// notifier and its push sender, the store-bound auth handle, the render and
// agent faces, and what the live face needs. The single-org server
// (server.ts) and the multi-org deployment (deployment.ts) both build their
// orgs here, so the assembly that ships is the assembly every test
// exercises — and there is exactly one answer to "how is an org wired".

export interface OrgRuntimeInput {
  /** The org's store: a PgStore scoped to the org on a deployment, the whole store single-org. */
  store: Store;
  /** The org’s hub keeps member-addressed notifications within its runtime. */
  hub: SpaceHub;
  org: OrgInfo;
  /** The org's id as the store knows it; push payloads carry it so phones route to the right org. */
  orgId: string;
  /** Token → identity. Per issuer: orgs on the same AS share one driver and its JWKS cache. */
  auth: AuthDriver;
  /** Absent = uploads unconfigured on this org (the routes refuse loudly, everything else works). */
  blobs?: BlobStore;
  /** Test injection; default = Expo push for this org. */
  pushSender?: PushSender;
  /** Mounts /oauth/consent; takes effect only with an oidc driver (the issuer comes from its metadata). */
  consentPublishableKey?: string;
  /** Upload cap for the raw-bytes blob route (default 100MB). */
  maxBlobBytes?: number;
  /** Browser origins allowed to call the render face cross-origin (cors.ts), and to use the session cookie (session.ts). */
  webOrigins?: readonly string[];
  /** The session cookie's Domain: the apex on a deployment. */
  sessionCookieDomain?: string;
  /** The Spaces web app, which an org link opened in a browser offers beside the desktop app (http.ts, the landings). */
  webAppUrl?: string;
  /** Managed hosting (spec §8 Maritime, 2026-10-26): a stand-in provider and tick in tests; absent = from HARBOR_MARITIME_API_KEY. */
  hosting?: { provider: HostingProvider; tickMs?: number; trialMs?: number; billing?: BillingAccounts; settleEveryMs?: number };
  /** Test knob: how long an agent may be away before it is announced offline (default 15s). */
  agentPresenceGraceMs?: number;
  /** Link cards (2026-12-20): a stand-in fetcher in tests; absent = the process-wide cache over the network. */
  linkPreviews?: LinkPreviews;
  /** Test knob: how often turns gone silent are looked for (default a minute). */
  silentCheckMs?: number;
  /** The space graph (spec §8 Space graph, 2026-11-12): a stand-in Jev and faster clocks in tests; absent = from HARBOR_JEV_OPENROUTER_KEY. */
  graph?: { jev: JevApi } & GraphOptions;
  /**
   * Space connections (spec §8 Space connections, 2026-11-28): stand-ins for
   * the control plane, billing and the model in tests, with faster clocks;
   * absent = from HARBOR_BILLING_URL and HARBOR_BILLING_KEY, and none without them.
   */
  connections?: { backend: ConnectionsBackend; billing: Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'>; writer: UpdateWriter } & ConnectionsOptions;
  /**
   * The space agent (spec §8 The space agent, 2026-12-02): a stand-in model and
   * billing in tests; absent = the gateway on a deployment that bills, else
   * HARBOR_SPACE_AGENT_MODEL_URL and _KEY, else none.
   */
  /** OpenRouter, for an org's own model key (2026-12-20): a stand-in in tests; absent = openrouter.ai. */
  openRouter?: OpenRouterApi;
  spaceAgent?: { models: SpaceAgentModels; billing?: Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'>; pollMs?: number; wakeMs?: number; wakeRetryMs?: number; checkInTickMs?: number; checkInAfterMs?: number; lookTickMs?: number; lookAfterMs?: number };
  /**
   * Slack channels (spec §8 Slack channels, 2026-12-10): a stand-in Slack in
   * tests; absent = Rowboat's Slack app from HARBOR_SLACK_CLIENT_ID, _SECRET and
   * _SIGNING_SECRET, and none without them. `redirectUri` defaults to
   * HARBOR_SLACK_REDIRECT_URL, else this org's own callback.
   */
  slack?: { api: SlackApi; redirectUri?: string } & SlackOptions;
}

/** What space agents run on in production: the gateway on each agent's key where the deployment bills, else the deployment's own model, else nothing. */
function spaceAgentFromEnv(): OrgRuntimeInput['spaceAgent'] {
  const billing = billingFromEnv();
  const models = spaceAgentModelsFromEnv(billing);
  if (!models) return undefined;
  return { models, ...(billing ? { billing } : {}) };
}

/** What space connections run on in production: the control plane's routes, billing's accounts and its LLM gateway, or nothing when the deployment names no control plane. */
function connectionsFromEnv(): OrgRuntimeInput['connections'] {
  const backend = connectionsBackendFromEnv();
  const billing = billingFromEnv();
  if (!backend || !billing) return undefined;
  return { backend, billing, writer: gatewayWriter(billing.gatewayUrl) };
}

/** The managed-hosting provider the deployment's own Maritime key makes, or none. */
function hostingFromEnv(): HostingProvider | undefined {
  const apiKey = process.env.HARBOR_MARITIME_API_KEY;
  if (!apiKey) return undefined;
  const cap = Number(process.env.HARBOR_MARITIME_LLM_CAP_CENTS);
  const idle = Number(process.env.HARBOR_MARITIME_IDLE_SECONDS);
  return maritimeProvisioner({
    apiKey,
    ...(Number.isFinite(cap) && cap > 0 ? { llmCapCents: cap } : {}),
    ...(Number.isFinite(idle) && idle > 0 ? { idleSeconds: idle } : {}),
  });
}

export interface OrgRuntime {
  service: HarborService;
  auth: OrgAuth;
  /** Every HTTP request addressed to this org: /mcp to the agent face, the rest to the render face. */
  handle(req: IncomingMessage, res: ServerResponse): void;
  /** What the live face needs for a connection to this org. */
  live: LiveDeps;
  /** Stops the connectors Harbor runs for this org. */
  close(): Promise<void>;
}

export async function buildOrgRuntime(input: OrgRuntimeInput): Promise<OrgRuntime> {
  const { store, hub } = input;
  const service = new HarborService(
    store,
    hub,
    input.org,
    input.blobs,
    new Notifier(store, hub, input.pushSender ?? new PushSender(store, input.orgId)),
    {
      ...(input.agentPresenceGraceMs !== undefined ? { presenceGraceMs: input.agentPresenceGraceMs } : {}),
      ...(input.linkPreviews ? { linkPreviews: input.linkPreviews } : {}),
      ...(input.spaceAgent?.checkInAfterMs !== undefined ? { checkInAfterMs: input.spaceAgent.checkInAfterMs } : {}),
    },
  );
  // The mentions backfill (service.migrateMentions): idempotent, ledgered once per org, before the faces serve.
  await service.migrateMentions();
  // Connectors Harbor runs (spec §8 Connectors, 2026-09-30): one per agent whose
  // connection is a platform, from boot, and for each such agent added later.
  const spaceAgent = input.spaceAgent ?? spaceAgentFromEnv();
  const connectors = new HostedConnectors({
    store, hub, service, orgId: input.orgId,
    ...(spaceAgent ? { spaceAgent: { models: spaceAgent.models, ...(spaceAgent.pollMs !== undefined ? { pollMs: spaceAgent.pollMs } : {}) } } : {}),
  });
  service.attachConnectors({
    verify: (connection, secret, target) => connectors.verify(connection, secret, target),
    save: (agentId, secret, setBy) => connectors.save(agentId, secret, setBy),
    added: (agent) => connectors.ensure(agent),
    alert: (connection, payload) => connectors.alert(connection, payload),
    setup: (connection) => connectors.setup(connection),
    stop: (agentId) => connectors.stop(agentId),
    orgUrl: () => orgUrl(service.org.address),
    test: (agent) => connectors.test(agent),
  });
  // Managed hosting (spec §8 Maritime, 2026-10-26): agents Rowboat's own account creates, when the deployment has its key.
  const provider = input.hosting?.provider ?? hostingFromEnv();
  if (provider) {
    // Billing (2026-11-04): what managed agents cost goes to their owners' Rowboat accounts, when the deployment says where.
    const billing = input.hosting ? input.hosting.billing : billingFromEnv();
    service.attachHosting(
      provider,
      {
        agentKey: (id) => connectors.agentKey(id),
        orgUrl: () => orgUrl(service.org.address),
        connected: (id) => service.agentConnected(id),
        save: (agentId, secret, setBy) => connectors.save(agentId, secret, setBy),
        added: (agent) => connectors.ensure(agent),
        stop: (agentId) => connectors.stop(agentId),
      },
      {
        ...(input.hosting?.trialMs !== undefined ? { trialMs: input.hosting.trialMs } : {}),
        ...(input.hosting?.settleEveryMs !== undefined ? { settleEveryMs: input.hosting.settleEveryMs } : {}),
        ...(billing ? { billing } : {}),
      },
    );
  }
  // An org's own model key (2026-12-20, core/model-key.ts): held wherever Harbor can seal one, used by its space agents' turns.
  service.attachOrgModelKeys({ orgId: input.orgId, openRouter: input.openRouter ?? openRouterApi() });
  if (spaceAgent) {
    service.attachSpaceAgents({
      ...(spaceAgent.billing ? { billing: spaceAgent.billing } : {}),
      save: (agentId, secret, setBy) => connectors.save(agentId, secret, setBy),
      added: (agent) => connectors.ensure(agent),
      stop: (agentId) => connectors.stop(agentId),
    });
  }
  // People's own agents (spec §8 Your Rowboat on the server, 2026-12-24): run on the model a space's agent runs on,
  // so where the deployment has that. A read-only org takes no message, so none is ever asked there.
  const ownAgents = spaceAgent
    ? new OwnAgents({
        store, service, orgId: input.orgId,
        orgUrl: () => orgUrl(service.org.address),
        models: spaceAgent.models,
        ...(spaceAgent.billing ? { billing: spaceAgent.billing } : {}),
        ...(spaceAgent.pollMs !== undefined ? { pollMs: spaceAgent.pollMs } : {}),
      })
    : undefined;
  if (ownAgents) service.attachOwnAgents(ownAgents, { ...(spaceAgent?.lookAfterMs !== undefined ? { lookAfterMs: spaceAgent.lookAfterMs } : {}) });
  await connectors.startAll();
  ownAgents?.start();
  service.startImports();
  service.startInvocations(input.silentCheckMs);
  // The space agents' wake-ups (spec §8 The space agent, 2026-12-05): one scheduler for the org, where it can run a space agent at all.
  // A read-only org runs none: the turn could write nothing.
  const wakeUps = spaceAgent
    ? new WakeUps(
        store,
        (agentId, entry, signal) => (service.readOnly ? Promise.resolve({ status: 'cancelled' as const }) : connectors.wakeUp(agentId, entry, signal)),
        // As the agent, like its hello (core/space-agent.ts): a new root, so it is seen where the work would have been.
        async (agentId, entry, error) => {
          await service.postMessage({ memberId: agentId, agent: true }, entry.spaceId, { body: wakeUpFailedBody(entry, error), actingMode: 'direct' });
        },
        { ...(spaceAgent.wakeMs !== undefined ? { tickMs: spaceAgent.wakeMs } : {}), ...(spaceAgent.wakeRetryMs !== undefined ? { retryAfterMs: spaceAgent.wakeRetryMs } : {}) },
      )
    : undefined;
  wakeUps?.start();
  // The space agents' check-ins (spec §8 The space agent, 2026-12-24): the same, for what is said in a space whose agent is proactive. A read-only org runs none.
  const checkIns = spaceAgent
    ? new CheckIns(
        store,
        (agentId, check, signal) => (service.readOnly ? Promise.resolve({ status: 'cancelled' as const }) : connectors.checkIn(agentId, check, signal)),
        { ...(spaceAgent.checkInTickMs !== undefined ? { tickMs: spaceAgent.checkInTickMs } : {}) },
      )
    : undefined;
  checkIns?.start();
  // People's own agents' looks across their spaces (spec §8 Your Rowboat on the server, 2026-12-24): the same, per person with a Home. A read-only org runs none.
  const looks = ownAgents
    ? new Looks(
        store,
        (memberId, look, signal) => (service.readOnly ? Promise.resolve({ status: 'cancelled' as const }) : ownAgents.look(memberId, look, signal)),
        { ...(spaceAgent?.lookTickMs !== undefined ? { tickMs: spaceAgent.lookTickMs } : {}) },
      )
    : undefined;
  looks?.start();
  if (provider) service.startHosting(input.hosting?.tickMs);
  // The space graph (spec §8 Space graph, 2026-11-12): judged with Jev, when the deployment has its key.
  const jev = input.graph?.jev ?? jevFromEnv();
  if (jev) {
    const { jev: _stand, ...graphOptions } = input.graph ?? { jev };
    service.attachGraph(jev, graphOptions);
    service.startGraph();
  }
  // Space connections (spec §8 Space connections, 2026-11-28): apps reached through the control plane, when the deployment has one.
  const connections = input.connections ?? connectionsFromEnv();
  if (connections) {
    const { backend, billing, writer, ...connectionOptions } = connections;
    // The gateway key is sealed like a platform credential, bound to the org and to the connection, never to an agent's id.
    const scope = (connectionId: string) => `connection:${connectionId}`;
    service.attachConnections(
      {
        backend,
        billing,
        writer,
        seal: (secret, connectionId) => seal(secret, input.orgId, scope(connectionId)),
        unseal: (sealed, connectionId) => unseal(sealed, input.orgId, scope(connectionId)),
        deliverUrl: () => `${orgUrl(service.org.address)}/v1/connections/events`,
        orgId: input.orgId,
      },
      connectionOptions,
    );
    service.startConnections();
  }
  // Slack channels (spec §8 Slack channels, 2026-12-10): Rowboat's own Slack app, when the deployment has one.
  const slack: OrgRuntimeInput['slack'] = input.slack ?? (() => {
    const api = slackApiFromEnv();
    return api ? { api } : undefined;
  })();
  if (slack) {
    const { api, redirectUri, ...slackOptions } = slack;
    // Tokens are sealed like a platform credential, bound to the org and to whose they are (core/slack.ts names the scope).
    service.attachSlack(
      {
        api,
        orgId: input.orgId,
        seal: (secret, scope) => seal(secret, input.orgId, scope),
        unseal: (sealed, scope) => unseal(sealed, input.orgId, scope),
        redirectUri: () => redirectUri ?? process.env.HARBOR_SLACK_REDIRECT_URL ?? `${orgUrl(service.org.address)}/v1/slack/oauth/callback`,
      },
      slackOptions,
    );
    await service.startSlack();
  }
  const auth = bindAuth(input.auth, store, () => !service.readOnly, replicasWorkspaces(store, service, connectors));
  const issuer = input.auth.metadata?.()?.authorizationServers[0];
  const render = getRequestListener(
    buildHttpApp({
      service,
      auth,
      ...(input.consentPublishableKey && issuer ? { consent: { issuer, publishableKey: input.consentPublishableKey } } : {}),
      ...(input.maxBlobBytes !== undefined ? { maxBlobBytes: input.maxBlobBytes } : {}),
      ...(input.webOrigins ? { webOrigins: input.webOrigins } : {}),
      ...(input.sessionCookieDomain ? { sessionCookieDomain: input.sessionCookieDomain } : {}),
      ...(input.webAppUrl ? { webAppUrl: input.webAppUrl } : {}),
    }).fetch,
  );
  return {
    service,
    auth,
    handle: (req, res) => {
      if (isMcpPath(req.url)) {
        void handleMcpRequest(req, res, { service, auth });
        return;
      }
      render(req, res);
    },
    live: { service, hub, auth, webOrigins: new Set(input.webOrigins ?? []) },
    close: async () => {
      await service.stopImports();
      service.closePresence();
      await service.stopInvocations();
      await service.stopHosting();
      await service.stopGraph();
      await service.stopConnections();
      await service.stopSlack();
      // Before the connectors, whose stop ends the turns its runs wait on.
      const wakeUpsStopped = wakeUps?.stop();
      const checkInsStopped = checkIns?.stop();
      const looksStopped = looks?.stop();
      await connectors.stopAll();
      await ownAgents?.stop();
      await wakeUpsStopped;
      await checkInsStopped;
      await looksStopped;
    },
  };
}

/**
 * Replicas workspace tokens for this org (2026-12-10): the audience is the
 * org's URL, and each agent's Replicas organization is asked of Replicas once
 * per key, then kept until the key is replaced.
 */
function replicasWorkspaces(store: Store, service: HarborService, connectors: HostedConnectors): ReplicasWorkspaceIdentity | undefined {
  const platform = PLATFORMS.replicas?.workspaceIdentity;
  if (!platform) return undefined;
  const organizations = new Map<string, { sealed: string; organization: Promise<string | undefined> }>();
  return new ReplicasWorkspaceIdentity(
    {
      store,
      audience: () => orgUrl(service.org.address),
      async replicasOrganization(agentId) {
        const stored = await store.getAgentCredential(agentId);
        if (!stored) return undefined;
        const kept = organizations.get(agentId);
        if (kept?.sealed === stored.sealed) return kept.organization;
        const organization = (async () => {
          const secret = await connectors.credential(agentId);
          return secret === undefined ? undefined : platform.organization(secret);
        })();
        organizations.set(agentId, { sealed: stored.sealed, organization });
        // A failed ask is not kept: the next request asks again.
        organization.catch(() => organizations.delete(agentId));
        return organization;
      },
    },
    platform.options,
  );
}
