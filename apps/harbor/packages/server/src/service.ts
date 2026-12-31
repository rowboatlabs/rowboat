import { Imports } from './core/imports.js';
import { isManagedHermesPlugin } from '@rowboat/spaces-protocol';
import type { LinkPreview } from '@rowboat/spaces-protocol';
import { linkPreviews as sharedLinkPreviews, type LinkPreviews } from './link-previews.js';
import { LinkCards } from './core/link-cards.js';
import { Graph, type GraphOptions, type SetSpaceGraphInput } from './core/graph.js';
import { SpaceAgents, type SetSpaceAgentInput, type SpaceAgentDeps } from './core/space-agent.js';
import { Connections, type ConnectionsDeps, type ConnectionsOptions } from './core/connections.js';
import { Slack, type SlackDeps, type SlackOptions } from './core/slack.js';
import type { ConnectionApp, ConnectionCall, ConnectionTool, ConnectionEvent, ConnectionEventOutcome, ConnectionTriggerType, SpaceConnection, routes as protocolRoutes } from '@rowboat/spaces-protocol';
import type { JevApi } from './jev.js';
import type { SpaceGraph, ThreadFollowState } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import type { BlobStore } from './blobs.js';
import { Agents, type AgentConnectorHooks } from './core/agents.js';
import { HumanPresence } from './core/human-presence.js';
import { AgentPresence } from './core/agent-presence.js';
import { Hosting, type HostingHooks, type HostingProvider } from './core/hosting.js';
import type { BillingAccounts } from './billing.js';
import { Assets } from './core/assets.js';
import { Images } from './core/images.js';
import { Feed } from './core/feed.js';
import { Calendar, type CalendarWrite, type DeleteCalendarEntryInput } from './core/calendar.js';
import { Tasks, type TakeTaskInput, type TaskWrite } from './core/tasks.js';
import { Autonomy, checkDri } from './core/autonomy.js';
import { Reporting } from './core/reporting.js';
import { OrgChart, type ApplyChartResult, type DismissChartProposalInput } from './core/chart.js';
import { HarborError } from './errors.js';
import { canGiveNewSpaceAgent, enforce } from './policy.js';
import { approvalCardBody } from './core/approval-card.js';
import { Invocations } from './core/invocations.js';
import { Kernel, type ActorCtx, type BindIdentity, type OrgInfo } from './core/kernel.js';
import { ReadState } from './core/read-state.js';
import { Spaces } from './core/spaces.js';
import { SuperAgents, type CompleteSetupInput } from './core/super-agents.js';
import { OrgModelKeys, type SetOrgModelKeyInput } from './core/model-key.js';
import type { OpenRouterApi } from './openrouter.js';
import { Apps } from './core/apps.js';
import type { AddMembersInput, ArchiveSpaceInput, CreateInviteInput, RemoveMemberInput, RenameSpaceInput, SetDefaultSpaceInput, SetMemberGuestInput, SetMemberRoleInput, SetSpaceVisibilityInput, UpdateOrgSettingsInput } from './core/spaces.js';
import type { ArchiveThreadInput, SetSessionInput, CreateTopicInput, DeleteMessageInput, EditMessageInput, EndPollInput, ManageTopicAction, NewMessage, PageOpts, ReactInput, VotePollInput } from './core/feed.js';
import type { MarkReadInput, UnreadSnapshot } from './core/read-state.js';
import type { SpaceHub } from './hub.js';
import type { Notifier } from './notify.js';
import type { PushLevel, Store, StoredAgentSignal, StoredEvent } from './store.js';
import type {
  ActingMode,
  AcceptInviteResult,
  ActivityKind,
  ActivityPage,
  Asset,
  CalendarEntry,
  CalendarEntryPatch,
  CalendarOccurrence,
  NewCalendarEntry,
  ApplyChart,
  Chart,
  ChartProposal,
  ProposeChart,
  SetAutonomy,
  SetReportsTo,
  Reporting as ReportingView,
  NewTask,
  Task,
  TaskPatch,
  TaskRefInfo,
  TaskStatus,
  BlobInfo,
  ChangeSet,
  CreateAsset,
  CreateAssetResult,
  CreateInviteResult,
  DeleteAssetResult,
  Member,
  OrgModel,
  OrgModelKey,
  OrgSettings,
  App,
  AppDataEntry,
  AppDataScope,
  AppPatch,
  AppVersion,
  NewApp,
  UpdateProfile,
  AgentKey,
  AgentCredential,
  AgentHosting,
  HostingPowerAction, LlmProvider,
  AgentHook,
  SignalNote,
  AgentKeySecret,
  AgentListing,
  ConnectorCapabilities,
  Approval,
  ApprovalClose,
  ApprovalDecision,
  ApprovalRequest,
  Invocation,
  SpaceTeam,
  InvocationOptionValues,
  InvocationUpdate,
  Membership,
  StreamEvent,
  Message,
  MoveAssetResult,
  PresenceState,
  ProposeChange,
  ProposeChangeResult,
  ReadAssetResult,
  ResolveInviteResult,
  RestoreAssetResult,
  Routes,
  SearchKind,
  SearchResults,
  ThreadListing,
  Space,
  PlatformInstance,
  SuperAgent,
  SuperAgentResult,
  Topic,
  TopicListing,
} from '@rowboat/spaces-protocol';

// The one service core (spec §9: one core, three doors). REST (http.ts), the
// live face (ws.ts) and MCP (mcp.ts) are thin projections over this class;
// neither has a privileged path. The class is a facade: the work lives in
// core/ — one aggregate per file over a shared Kernel (the space lock, the
// log, the access gate) — and every public method here delegates to it, so
// the faces and the tests see one object with one surface. Add a feature in
// its aggregate; add its delegate here.

export type { ActorCtx, BindIdentity, OrgInfo } from './core/kernel.js';
export type { ActingMode };

export class HarborService {
  private readonly k: Kernel;
  private readonly imports: Imports;
  private readonly spaces: Spaces;
  private readonly assets: Assets;
  private readonly images: Images;
  private readonly feed: Feed;
  private readonly linkPreviews: LinkPreviews;
  private readonly calendar: Calendar;
  private readonly tasks: Tasks;
  private readonly autonomy: Autonomy;
  private readonly reporting: Reporting;
  private readonly chart: OrgChart;
  private readonly readState: ReadState;
  private readonly agents: Agents;
  private readonly hosting: Hosting;
  private readonly invocations: Invocations;
  private readonly presence: AgentPresence;
  private readonly humanPresence: HumanPresence;
  private readonly superAgents: SuperAgents;
  private readonly graph: Graph;
  private readonly connections: Connections;
  private readonly slack: Slack;
  private readonly spaceAgents: SpaceAgents;
  private readonly orgModelKeys: OrgModelKeys;
  private readonly apps: Apps;

  constructor(
    store: Store,
    hub: SpaceHub,
    org: OrgInfo,
    /** Absent = uploads unconfigured on this org (routes refuse loudly, everything else works). */
    blobs?: BlobStore,
    /** Absent = no notifications on this org (notify.ts: frames + push). */
    notifier?: Notifier,
    /** Test knob: how long an agent may be away before it is announced offline (default 15s). */
    options: { presenceGraceMs?: number; linkPreviews?: LinkPreviews; checkInAfterMs?: number } = {},
  ) {
    this.k = new Kernel(store, hub, org);
    this.imports = new Imports(this.k);
    this.spaces = new Spaces(this.k, blobs);
    this.assets = new Assets(this.k, blobs);
    this.images = new Images(this.k, blobs);
    this.invocations = new Invocations(this.k);
    // Link cards (2026-12-20): the process-wide cache, or a stand-in fetcher in tests.
    this.linkPreviews = options.linkPreviews ?? sharedLinkPreviews;
    this.feed = new Feed(this.k, this.assets, notifier, this.invocations, new LinkCards(this.k, this.linkPreviews));
    this.calendar = new Calendar(this.k, this.feed);
    this.tasks = new Tasks(this.k, this.feed);
    this.autonomy = new Autonomy(this.k, this.assets);
    this.reporting = new Reporting(this.k);
    this.chart = new OrgChart(this.k, this.feed, this.assets);
    this.readState = new ReadState(this.k, this.spaces, this.feed);
    this.agents = new Agents(this.k, this.spaces);
    this.hosting = new Hosting(this.k, this.spaces, this.agents);
    this.humanPresence = new HumanPresence(this.k, undefined, options.presenceGraceMs);
    notifier?.skipPushWhen(id => this.humanPresence.active(id));
    this.presence = new AgentPresence(this.k, options.presenceGraceMs);
    this.superAgents = new SuperAgents(this.k, this.hosting, this.spaces, this.feed, this.invocations, this.agents);
    this.graph = new Graph(this.k);
    this.connections = new Connections(this.k, this.spaces, this.feed, this.invocations);
    this.slack = new Slack(this.k, this.spaces, this.feed, this.imports, this.assets);
    this.spaceAgents = new SpaceAgents(this.k, this.spaces, this.feed, this.reporting, options.checkInAfterMs !== undefined ? { checkInAfterMs: options.checkInAfterMs } : {});
    this.feed.attachCheckIns(this.spaceAgents);
    this.orgModelKeys = new OrgModelKeys(this.k);
    this.apps = new Apps(this.k);
  }

  /** The kernel's clock, for code outside the core that stamps rows (connectors/host.ts). */
  now(): string {
    return this.k.now();
  }

  /** The connector host, for creating agents Harbor reaches through a platform (runtime.ts). */
  attachConnectors(hooks: AgentConnectorHooks): void {
    this.agents.attachConnectors(hooks);
  }

  /** Managed hosting (spec §8 Maritime, 2026-10-26): the platform Rowboat's own account creates agents on, when the deployment has its key (runtime.ts). */
  attachHosting(provider: HostingProvider, hooks: HostingHooks, options: { trialMs?: number; billing?: BillingAccounts; settleEveryMs?: number } = {}): void {
    this.hosting.attach(provider, hooks, options);
  }
  /** The hosting worker: follows each managed agent from creation to ready, and through deletion. */
  startHosting(tickMs?: number): void {
    this.hosting.start(tickMs);
  }
  stopHosting(): Promise<void> {
    return this.hosting.stop();
  }

  /** The space graph (spec §8 Space graph, 2026-11-12): the Jev it judges with, when the deployment has its key (runtime.ts). */
  attachGraph(jev: JevApi, options: GraphOptions = {}): void {
    this.graph.attach(jev, options);
    // The same Jev decides which of a connection's events are worth a post (spec §8 Space connections, 2026-11-28).
    this.connections.attachJev(jev);
  }

  /** Space connections (spec §8 Space connections, 2026-11-28): the control plane they reach apps through, when the deployment has one (runtime.ts). */
  attachConnections(deps: ConnectionsDeps, options: ConnectionsOptions = {}): void {
    this.connections.attach(deps, options);
  }
  /** The connections worker: decides and posts the events that were taken. */
  startConnections(): void {
    this.connections.start();
  }
  stopConnections(): Promise<void> {
    return this.connections.stop();
  }
  listConnectionApps(ctx: ActorCtx, opts: { search?: string; limit?: number } = {}): Promise<{ apps: ConnectionApp[]; available: boolean; truncated?: boolean }> {
    return this.connections.apps(ctx, opts);
  }
  listConnectionTools(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { search?: string; limit?: number } = {}): Promise<ConnectionTool[]> {
    return this.connections.tools(ctx, spaceId, connectionId, opts);
  }
  callConnectionTool(ctx: ActorCtx, spaceId: string, connectionId: string, input: z.infer<(typeof protocolRoutes)['callConnectionTool']['request']>): Promise<z.infer<(typeof protocolRoutes)['callConnectionTool']['response']>> {
    return this.connections.call(ctx, spaceId, connectionId, input);
  }
  listConnectionCalls(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { limit?: number } = {}): Promise<ConnectionCall[]> {
    return this.connections.calls(ctx, spaceId, connectionId, opts);
  }
  listConnectionTriggers(ctx: ActorCtx, app: string): Promise<ConnectionTriggerType[]> {
    return this.connections.triggerTypes(ctx, app);
  }
  listSpaceConnections(ctx: ActorCtx, spaceId: string): Promise<{ connections: SpaceConnection[]; available: boolean; filterAvailable: boolean }> {
    return this.connections.list(ctx, spaceId);
  }
  createSpaceConnection(ctx: ActorCtx, spaceId: string, input: z.infer<(typeof protocolRoutes)['createSpaceConnection']['request']>): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    return this.connections.create(ctx, spaceId, input);
  }
  openConnectionBrowser(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<{ url: string }> {
    return this.connections.openBrowser(ctx, spaceId, connectionId);
  }
  authorizeSpaceConnection(ctx: ActorCtx, spaceId: string, connectionId: string, input: z.infer<(typeof protocolRoutes)['authorizeSpaceConnection']['request']>): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    return this.connections.authorize(ctx, spaceId, connectionId, input);
  }
  updateSpaceConnection(ctx: ActorCtx, spaceId: string, connectionId: string, input: z.infer<(typeof protocolRoutes)['updateSpaceConnection']['request']>): Promise<SpaceConnection> {
    return this.connections.update(ctx, spaceId, connectionId, input);
  }
  deleteSpaceConnection(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<void> {
    return this.connections.remove(ctx, spaceId, connectionId);
  }
  listConnectionEvents(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { outcome?: ConnectionEventOutcome; limit?: number } = {}): Promise<ConnectionEvent[]> {
    return this.connections.events(ctx, spaceId, connectionId, opts);
  }
  /** One event from the control plane (pre-auth: its signature is the credential). */
  receiveConnectionEvent(delivery: { timestamp: string | undefined; signature: string | undefined; body: string }): Promise<boolean> {
    return this.connections.receive(delivery);
  }

  // --- Slack channels (spec §8 Slack channels, 2026-12-10) ---------------------------
  attachSlack(deps: SlackDeps, options: SlackOptions = {}): void {
    this.slack.attach(deps, options);
  }
  /** The Slack worker: sends what mirrored spaces queued. */
  startSlack(): Promise<void> {
    return this.slack.start();
  }
  stopSlack(): Promise<void> {
    return this.slack.stop();
  }
  getSlack(ctx: ActorCtx) {
    return this.slack.status(ctx);
  }
  connectSlack(ctx: ActorCtx) {
    return this.slack.connect(ctx);
  }
  installSlack(ctx: ActorCtx) {
    return this.slack.install(ctx);
  }
  /** Slack sent the browser back (pre-auth: the signed state is the credential). */
  completeSlackSignIn(query: { code?: string; state?: string; error?: string }) {
    return this.slack.complete(query);
  }
  disconnectSlack(ctx: ActorCtx, workspaceId: string) {
    return this.slack.disconnect(ctx, workspaceId);
  }
  removeSlackInstall(ctx: ActorCtx, workspaceId: string) {
    return this.slack.removeInstall(ctx, workspaceId);
  }
  listSlackChannels(ctx: ActorCtx, workspaceId: string, search?: string) {
    return this.slack.channels(ctx, workspaceId, search);
  }
  /** A request to Slack's events address, as sent (pre-auth: Slack's signature is the credential). */
  receiveSlackEvent(raw: { timestamp: string | undefined; signature: string | undefined; body: string }): Promise<{ ok: true } | { challenge: string }> {
    return this.slack.request(raw);
  }
  getSlackMirror(ctx: ActorCtx, spaceId: string) {
    return this.slack.getMirror(ctx, spaceId);
  }
  setSlackMirror(ctx: ActorCtx, spaceId: string, input: { workspaceId: string; channelId: string; actingMode: ActingMode; agentName?: string }) {
    return this.slack.setMirror(ctx, spaceId, input);
  }
  removeSlackMirror(ctx: ActorCtx, spaceId: string) {
    return this.slack.removeMirror(ctx, spaceId);
  }
  /** The graph worker: keeps every graph space's judgments current. */
  startGraph(): void {
    this.graph.start();
  }
  stopGraph(): Promise<void> {
    return this.graph.stop();
  }
  /** The space agent (spec §8 The space agent, 2026-12-02): what turning one on needs, when the deployment has a model for it (runtime.ts). */
  attachSpaceAgents(deps: SpaceAgentDeps): void {
    this.spaceAgents.attach(deps);
  }
  get spaceAgentAvailable(): boolean {
    return this.spaceAgents.available;
  }
  setSpaceAgent(ctx: ActorCtx, spaceId: string, input: SetSpaceAgentInput): Promise<Space> {
    return this.spaceAgents.setEnabled(ctx, spaceId, input);
  }
  setSpaceGraph(ctx: ActorCtx, spaceId: string, input: SetSpaceGraphInput): Promise<Space> {
    return this.graph.setEnabled(ctx, spaceId, input);
  }
  getSpaceGraph(ctx: ActorCtx, spaceId: string, opts: { about?: string; limit?: number } = {}): Promise<SpaceGraph> {
    return this.graph.read(ctx, spaceId, opts);
  }

  /** The org this service serves — `address` is set once the listener knows its port (server.ts). */
  get org(): OrgInfo {
    return this.k.org;
  }

  /** Over-limit means read-only, never lockout (spec §4). Flip via the control plane; here a knob for tests. */
  get readOnly(): boolean {
    return this.k.readOnly;
  }
  set readOnly(value: boolean) {
    this.k.readOnly = value;
  }

  // --- the kernel (core/kernel.ts) -------------------------------------------------
  requireMember(ctx: ActorCtx, spaceId: string): Promise<Space> {
    return this.k.requireMember(ctx, spaceId);
  }

  // --- spaces & membership (core/spaces.ts) ----------------------------------------
  me(ctx: ActorCtx): Promise<Member> {
    return this.spaces.me(ctx);
  }
  async updateProfile(ctx: ActorCtx, input: UpdateProfile): Promise<Member> {
    const member = await this.spaces.updateProfile(ctx, input);
    await this.humanPresence.refresh(ctx.memberId);
    return member;
  }
  createAgent(input: { displayName: string; ownerId?: string }): Promise<Member> {
    return this.spaces.createAgent(input);
  }

  // --- invocations (core/invocations.ts) -------------------------------------------
  listAgentInvocations(ctx: ActorCtx): Promise<Invocation[]> {
    return this.invocations.listForAgent(ctx);
  }
  async acknowledgeInvocation(ctx: ActorCtx, invocationId: string, steers?: string): Promise<Invocation> {
    const member = ctx.agent ? await this.k.store.getMember(ctx.memberId) : undefined;
    const gate = isManagedHermesPlugin(member) ? () => this.hosting.adapterTurnRefusal(member.id) : undefined;
    return this.invocations.acknowledge(ctx, invocationId, gate, steers);
  }
  failPendingInvocation(ctx: ActorCtx, invocationId: string, error: string): Promise<Invocation> {
    return this.invocations.update(ctx, invocationId, { state: 'failed', error }, true);
  }
  async updateInvocation(ctx: ActorCtx, invocationId: string, update: InvocationUpdate): Promise<Invocation> {
    if (ctx.agent && update.state === 'failed' && update.error) {
      const member = await this.k.store.getMember(ctx.memberId);
      if (isManagedHermesPlugin(member)) {
        update = { ...update, error: await this.hosting.explainFailure(member.id, update.error) };
      }
    }
    return this.invocations.update(ctx, invocationId, update);
  }
  declareCapabilities(ctx: ActorCtx, capabilities: ConnectorCapabilities): Promise<ConnectorCapabilities> {
    return this.invocations.declareCapabilities(ctx, capabilities);
  }
  getAgentOptionDefaults(agentId: string): Promise<InvocationOptionValues> {
    return this.invocations.optionDefaults(agentId);
  }
  renameAgent(ctx: ActorCtx, agentId: string, input: { displayName: string }): Promise<Member> {
    return this.agents.rename(ctx, agentId, input);
  }
  setAgentPersonal(ctx: ActorCtx, agentId: string, input: { personal: boolean }): Promise<Member> {
    return this.agents.setPersonal(ctx, agentId, input);
  }
  listSetupInstances(ctx: ActorCtx, connection: string, key: string): Promise<PlatformInstance[]> {
    return this.agents.listSetupInstances(ctx, connection, key);
  }
  createSetupInstance(ctx: ActorCtx, connection: string, input: { key: string; kind: string; name: string; monthlyBudgetUsd: number; autoSleep: boolean }): Promise<PlatformInstance> {
    return this.agents.createSetupInstance(ctx, connection, input);
  }
  setAgentSuper(ctx: ActorCtx, agentId: string, input: { superAgent: SuperAgent | null }): Promise<Member> {
    return this.agents.setSuper(ctx, agentId, input);
  }
  /** A super agent's create_agent and delete_agent (spec §4 Agent members, 2026-11-02). */
  superAgentCreate(ctx: ActorCtx, input: { spaceId: string; threadRootId: string; displayName: string; kind: string; connection?: string; reason: string }): Promise<SuperAgentResult> {
    return this.superAgents.create(ctx, input);
  }
  /** A super agent finishing its setup card from its owner's secret in the thread (2026-12-02). */
  superAgentCompleteSetup(ctx: ActorCtx, input: CompleteSetupInput): Promise<SuperAgentResult> {
    return this.superAgents.completeFromChat(ctx, input);
  }
  superAgentDelete(ctx: ActorCtx, input: { spaceId: string; threadRootId: string; agentId: string; reason: string }): Promise<SuperAgentResult> {
    return this.superAgents.delete(ctx, input);
  }

  setAgentOptionDefaults(ctx: ActorCtx, agentId: string, defaults: InvocationOptionValues): Promise<InvocationOptionValues> {
    return this.agents.setOptionDefaults(ctx, agentId, defaults);
  }
  getAgentCapabilities(agentId: string): Promise<ConnectorCapabilities> {
    return this.invocations.capabilities(agentId);
  }
  listInvocations(ctx: ActorCtx, spaceId: string, threadRootId?: string): Promise<Invocation[]> {
    return this.invocations.listForSpace(ctx, spaceId, threadRootId);
  }
  getSpaceTeam(ctx: ActorCtx, spaceId: string, days?: number): Promise<SpaceTeam> {
    return this.invocations.teamOfSpace(ctx, spaceId, days);
  }
  cancelInvocation(ctx: ActorCtx, invocationId: string): Promise<Invocation> {
    return this.invocations.cancel(ctx, invocationId);
  }

  // --- agents and their keys (core/agents.ts) --------------------------------------
  async listAgents(ctx: ActorCtx): Promise<AgentListing[]> {
    const listing = await this.agents.list(ctx);
    const hosting = await this.hosting.listFor(listing.map((l) => l.agent.id));
    return listing.map((l) => (hosting.has(l.agent.id) ? { ...l, hosting: hosting.get(l.agent.id)! } : l));
  }
  /** The kinds of agent this Harbor creates on Rowboat's own platform account: none without the deployment's key; and whether they bill (2026-11-04). */
  managedAgentKinds(ctx: ActorCtx): Promise<{ kinds: string[]; billed?: true; upgradeUrl?: string }> {
    return this.hosting.kinds(ctx);
  }
  /** Create a managed agent on the platform Rowboat's account runs (spec §8 Maritime, 2026-10-26). */
  async createManagedAgent(
    ctx: ActorCtx,
    input: { displayName: string; kind: string; anthropicApiKey?: string; env?: Array<{ key: string; value: string; secret?: boolean }>; personal?: boolean; request?: string },
  ): Promise<{ agent: Member; key: AgentKeySecret; hosting: AgentHosting }> {
    const { request: requestId, ...rest } = input;
    const request = requestId ? await this.superAgents.assertSetup(ctx, requestId, undefined) : undefined;
    const created = await this.hosting.createManaged(ctx, rest, request?.agentId);
    if (request) await this.superAgents.completeSetup(ctx, request, created.agent);
    return created;
  }
  /** Delete a managed agent's hosting: the owner or an admin; its keys go now, the platform's resources in the background. */
  deleteManagedAgent(ctx: ActorCtx, agentId: string): Promise<AgentHosting> {
    return this.hosting.deleteManaged(ctx, agentId);
  }
  deleteAgent(ctx: ActorCtx, agentId: string): Promise<{ agent: Member; hosting?: AgentHosting }> {
    return this.hosting.deleteAgent(ctx, agentId);
  }
  /** Managing a managed agent's VM (the management area, 2026-10-27): the owner or an admin, through the deployment's key. */
  getHosting(ctx: ActorCtx, agentId: string) {
    return this.hosting.get(ctx, agentId);
  }
  /** The owner's own provider key for a managed agent, the end of its trial (2026-10-27). */
  setHostingLlm(ctx: ActorCtx, agentId: string, input: { provider: LlmProvider; apiKey: string; model?: string }) {
    return this.hosting.setLlm(ctx, agentId, input);
  }
  /** For a managed agent's connector before a turn: on Rowboat's trial credit, and whether that is over. */
  hostingFundingOf(agentId: string) {
    return this.hosting.fundingOf(agentId);
  }
  closeHostingTrial(agentId: string, reason: 'exhausted' | 'expired') {
    return this.hosting.closeTrial(agentId, reason);
  }
  /** For a billed agent's connector before a turn (2026-11-04): its sentence when the owner has no credits left. */
  hostingTurnRefusal(agentId: string) {
    return this.hosting.turnRefusal(agentId);
  }
  /** For a billed agent's connector after a failed turn (2026-11-04): the reason said the owner's way. */
  explainHostingFailure(agentId: string, failure: string, signIn?: 'chatgpt' | 'none') {
    return this.hosting.explainFailure(agentId, failure, signIn);
  }
  /** A managed agent's machine size, and resizing it (2026-11-04). */
  getHostingSize(ctx: ActorCtx, agentId: string) {
    return this.hosting.size(ctx, agentId);
  }
  setHostingSize(ctx: ActorCtx, agentId: string, input: { memMb: number; diskGb: number }) {
    return this.hosting.resize(ctx, agentId, input);
  }
  setHostingEnv(ctx: ActorCtx, agentId: string, key: string, value: string, secret: boolean) {
    return this.hosting.setEnv(ctx, agentId, key, value, secret);
  }
  deleteHostingEnv(ctx: ActorCtx, agentId: string, key: string) {
    return this.hosting.deleteEnv(ctx, agentId, key);
  }
  hostingPower(ctx: ActorCtx, agentId: string, action: HostingPowerAction) {
    return this.hosting.power(ctx, agentId, action);
  }
  runHostingCommand(ctx: ActorCtx, agentId: string, command: string, timeoutSeconds?: number) {
    return this.hosting.run(ctx, agentId, command, timeoutSeconds);
  }
  getHostingCommand(ctx: ActorCtx, agentId: string, executionId: string) {
    return this.hosting.execution(ctx, agentId, executionId);
  }
  cancelHostingCommand(ctx: ActorCtx, agentId: string, executionId: string) {
    return this.hosting.cancel(ctx, agentId, executionId);
  }
  openHostingConsole(ctx: ActorCtx, agentId: string) {
    return this.hosting.console(ctx, agentId);
  }
  /** A sign-in to a plan made from the Terminal (2026-10-30): asked, Harbor has the VM say whether one is there, and the agent runs on it from then on. */
  startHostingSignIn(ctx: ActorCtx, agentId: string) {
    return this.hosting.startSignIn(ctx, agentId);
  }

  checkHostingSignIn(ctx: ActorCtx, agentId: string) {
    return this.hosting.checkSignIn(ctx, agentId);
  }
  revokeHostingSignIn(ctx: ActorCtx, agentId: string) {
    return this.hosting.revokeSignIn(ctx, agentId);
  }
  /** For a managed agent's connector after a turn: what the turn script said about the sign-in. */
  noteHostingSignIn(agentId: string, state: 'chatgpt' | 'none') {
    return this.hosting.observeSignIn(agentId, state);
  }
  getHostingLogs(ctx: ActorCtx, agentId: string, opts: { limit?: number; before?: string; level?: string }) {
    return this.hosting.logs(ctx, agentId, opts);
  }
  listHostingFiles(ctx: ActorCtx, agentId: string, path: string) {
    return this.hosting.files(ctx, agentId, path);
  }
  readHostingFile(ctx: ActorCtx, agentId: string, path: string) {
    return this.hosting.readFile(ctx, agentId, path);
  }
  writeHostingFile(ctx: ActorCtx, agentId: string, path: string, content: string) {
    return this.hosting.writeFile(ctx, agentId, path, content);
  }
  makeHostingDir(ctx: ActorCtx, agentId: string, path: string) {
    return this.hosting.mkdir(ctx, agentId, path);
  }
  moveHostingFile(ctx: ActorCtx, agentId: string, from: string, to: string) {
    return this.hosting.moveFile(ctx, agentId, from, to);
  }
  deleteHostingFile(ctx: ActorCtx, agentId: string, path: string) {
    return this.hosting.deleteFile(ctx, agentId, path);
  }
  listHostingSkills(ctx: ActorCtx, agentId: string, q?: string) {
    return this.hosting.skills(ctx, agentId, q);
  }
  installHostingSkill(ctx: ActorCtx, agentId: string, name: string) {
    return this.hosting.installSkill(ctx, agentId, name);
  }
  removeHostingSkill(ctx: ActorCtx, agentId: string, name: string) {
    return this.hosting.removeSkill(ctx, agentId, name);
  }
  listHostingTriggers(ctx: ActorCtx, agentId: string) {
    return this.hosting.triggers(ctx, agentId);
  }
  createHostingTrigger(ctx: ActorCtx, agentId: string, input: { type: string; config: Record<string, unknown>; enabled?: boolean }) {
    return this.hosting.createTrigger(ctx, agentId, input);
  }
  updateHostingTrigger(ctx: ActorCtx, agentId: string, triggerId: string, input: { config?: Record<string, unknown>; enabled?: boolean }) {
    return this.hosting.updateTrigger(ctx, agentId, triggerId, input);
  }
  deleteHostingTrigger(ctx: ActorCtx, agentId: string, triggerId: string) {
    return this.hosting.deleteTrigger(ctx, agentId, triggerId);
  }
  async addAgent(
    ctx: ActorCtx,
    input: { displayName: string; kind: string; connection: string; credential?: string; instance?: string; personal?: boolean; request?: string },
  ): Promise<{ agent: Member; key: AgentKeySecret }> {
    // Completing a super agent's setup card (2026-11-02): checked before the agent exists, recorded once it does.
    const { request: requestId, ...rest } = input;
    const request = requestId ? await this.superAgents.assertSetup(ctx, requestId, input.connection) : undefined;
    const added = await this.agents.add(ctx, rest);
    if (request) await this.superAgents.completeSetup(ctx, request, added.agent);
    return added;
  }
  setAgentCredential(ctx: ActorCtx, agentId: string, secret: string): Promise<AgentCredential> {
    return this.agents.setCredential(ctx, agentId, secret);
  }
  testAgentCredential(ctx: ActorCtx, agentId: string): Promise<void> {
    return this.agents.testCredential(ctx, agentId);
  }
  setAgentHook(ctx: ActorCtx, agentId: string, spaceId: string): Promise<{ hook: AgentHook; token: string }> {
    return this.agents.setHook(ctx, agentId, spaceId);
  }
  clearAgentHook(ctx: ActorCtx, agentId: string): Promise<void> {
    return this.agents.clearHook(ctx, agentId);
  }
  /** An alert at an agent's address (spec §8 Alerts, 2026-10-03), posted by the agent in its space; false when it has nothing to say. */
  async receiveAgentHook(agentId: string, token: string, payload: unknown): Promise<boolean> {
    const alert = await this.agents.hookAlert(agentId, token, payload);
    if (!alert) return false;
    await this.feed.postMessage({ memberId: agentId, agent: true }, alert.spaceId, { body: alert.body, actingMode: 'direct' });
    return true;
  }
  // An agent's signal (2026-12-17, Muse as an agent): the public address it checks for work.
  agentSignal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    return this.agents.signal(ctx, agentId);
  }
  replaceAgentSignal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    return this.agents.replaceSignal(ctx, agentId);
  }
  testAgentSignal(ctx: ActorCtx, agentId: string): Promise<StoredAgentSignal> {
    return this.agents.testSignal(ctx, agentId);
  }
  readSignal(token: string, since?: string): Promise<SignalNote> {
    return this.agents.readSignal(token, since, (agentId, invocationId) => this.invocations.acknowledge({ memberId: agentId, agent: true }, invocationId));
  }
  /** The agent read its work through its tools (list_my_invocations): a waiting signal test is answered. */
  agentReadWork(ctx: ActorCtx): Promise<void> {
    return ctx.agent ? this.agents.signalAnswered(ctx.memberId) : Promise.resolve();
  }
  createAgentKey(ctx: ActorCtx, agentId: string): Promise<AgentKeySecret> {
    return this.agents.createKey(ctx, agentId);
  }
  revokeAgentKey(ctx: ActorCtx, agentId: string, keyId: string): Promise<AgentKey> {
    return this.agents.revokeKey(ctx, agentId, keyId);
  }
  listSpaces(ctx: ActorCtx, opts: { includeDirect?: boolean } = {}): Promise<Space[]> {
    return this.spaces.listSpaces(ctx, opts);
  }
  requireSlackImportAdmin(ctx: ActorCtx) { return this.imports.requireAdmin(ctx); }
  listSlackSuggestions(ctx: ActorCtx) { return this.imports.suggestions(ctx); }
  reviewSlackSuggestion(ctx: ActorCtx, input: import('@rowboat/spaces-protocol').ReviewSlackSuggestion) { return this.imports.reviewSuggestion(ctx, input); }
  startImports() { this.imports.startWorker(); }
  stopImports() { return this.imports.stopWorker(); }
  getSlackProfile(ctx: ActorCtx, spaceId: string, messageId: string) { return this.imports.getProfile(ctx, spaceId, messageId); }
  linkSlackProfile(ctx: ActorCtx, spaceId: string, messageId: string, memberId: string | null) { return this.imports.linkProfile(ctx, spaceId, messageId, memberId); }
  previewSlackPeople(ctx: ActorCtx, input: import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string }) {
    return this.imports.previewPeople(ctx, Buffer.from(input.bytes, 'base64'), input.channelIds);
  }
  startSlackImport(ctx: ActorCtx, input: import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string }) { return this.imports.start(ctx, Buffer.from(input.bytes, 'base64'), input); }
  listSlackImports(ctx: ActorCtx) { return this.imports.list(ctx); }
  getSlackImport(ctx: ActorCtx, id: string) { return this.imports.get(ctx, id); }
  retrySlackImport(ctx: ActorCtx, id: string) { return this.imports.retry(ctx, id); }
  previewSlackImport(ctx: ActorCtx, bytes: Uint8Array) {
    return this.imports.previewSlack(ctx, bytes);
  }

  browseSpaces(ctx: ActorCtx): Promise<Array<{ space: Space; joined: boolean }>> {
    return this.spaces.browseSpaces(ctx);
  }
  joinSpace(ctx: ActorCtx, spaceId: string): Promise<{ space: Space; membership: Membership }> {
    return this.spaces.joinSpace(ctx, spaceId);
  }
  /**
   * Every new shared space starts with its agent, as its creator (2026-12-02,
   * SpaceAgents.onNewSpace). Best effort: no model, no account to bill, or an
   * agent creating the space, and the space starts without one.
   *
   * `autonomous` makes it an autonomous space (2026-12-02): its DRI is checked
   * before the space is made, then named, with its charter, as the creator.
   * With no DRI named, the space's own agent runs it (Arjun, 2026-12-02: "use
   * that as the default DRI"): whether this server can is asked first, so a
   * refusal makes no space. Any person may, since 2026-12-20; it was an org
   * admin's. A failure after that (billing) leaves a regular space, which the
   * error says.
   */
  async createSpace(ctx: ActorCtx, name: string, visibility: Space['visibility'] = 'private', opts: { isDefault?: boolean; autonomous?: { dri?: string; charter?: string }; acting?: { actingMode: ActingMode; agentName?: string } } = {}): Promise<Space> {
    const acting = opts.acting ?? { actingMode: 'direct' as const };
    const own = opts.autonomous !== undefined && opts.autonomous.dri === undefined;
    if (opts.autonomous?.dri !== undefined) await checkDri(this.k, opts.autonomous.dri);
    if (own) {
      // Whoever may be given the new space's agent may have it run the space (2026-12-20, Arjun: "let anyone create one run by its own
      // agent"): it is theirs and bills to them either way. Until then only an org admin could, and everyone else named a team agent.
      enforce(canGiveNewSpaceAgent(await this.k.store.getMember(ctx.memberId), { kind: 'shared' } as Space));
      if (ctx.agent) throw new HarborError('forbidden', 'only a person’s new space gets its agent: name an agent to run it');
      if (!this.spaceAgents.available) throw new HarborError('invalid_request', 'the space agent is not available on this server: name an agent to run it, or make a regular space and pick who runs it in its settings');
    }
    let space = await this.spaces.createSpace(ctx, name, visibility, opts.isDefault ? { isDefault: true } : {});
    let agentError: string | undefined;
    if (!ctx.agent && this.spaceAgents.available) {
      space = await this.spaceAgents.onNewSpace(ctx, space).catch((err) => {
        agentError = err instanceof Error ? err.message : String(err);
        console.error(`[harbor] space ${space.id} starts without its agent:`, agentError);
        return space;
      });
    }
    if (!opts.autonomous) return space;
    let dri = opts.autonomous.dri;
    if (own) {
      dri = space.agentId;
      // Its agent could not be turned on (no account to bill): the space is there, regular, and the error says why.
      if (!dri) throw new HarborError('invalid_request', `#${space.name} was made as a regular space: its agent could not be turned on${agentError ? ` (${agentError})` : ''}`);
    }
    return this.autonomy.setAutonomy(ctx, space.id, { dri: dri!, ...(opts.autonomous.charter ? { charter: opts.autonomous.charter } : {}), ...acting });
  }
  renameSpace(ctx: ActorCtx, spaceId: string, input: RenameSpaceInput): Promise<Space> {
    return this.spaces.renameSpace(ctx, spaceId, input);
  }
  archiveSpace(ctx: ActorCtx, spaceId: string, input: ArchiveSpaceInput): Promise<Space> {
    return this.spaces.archiveSpace(ctx, spaceId, input);
  }
  unarchiveSpace(ctx: ActorCtx, spaceId: string, input: ArchiveSpaceInput): Promise<Space> {
    return this.spaces.unarchiveSpace(ctx, spaceId, input);
  }
  setDefaultSpace(ctx: ActorCtx, spaceId: string, input: SetDefaultSpaceInput): Promise<Space> {
    return this.spaces.setDefaultSpace(ctx, spaceId, input);
  }
  async deleteSpace(ctx: ActorCtx, spaceId: string): Promise<void> {
    // A space's connections hold an authorisation and triggers outside Harbor, which no cascade reaches (spec §8 Space connections, 2026-11-28).
    const connections = await this.connections.forSpace(spaceId);
    // A mirror's member outlives the cascade that removes its row (spec §8 Slack channels, 2026-12-10).
    const mirror = await this.slack.forSpace(spaceId);
    await this.spaces.deleteSpace(ctx, spaceId);
    await this.connections.cleanUp(connections);
    await this.slack.cleanUp(mirror);
  }
  setSpaceVisibility(ctx: ActorCtx, spaceId: string, input: SetSpaceVisibilityInput): Promise<Space> {
    return this.spaces.setSpaceVisibility(ctx, spaceId, input);
  }
  removeMember(ctx: ActorCtx, spaceId: string, memberId: string, input: RemoveMemberInput): Promise<{ removed: boolean }> {
    return this.spaces.removeMember(ctx, spaceId, memberId, input);
  }
  removeOrgMember(ctx: ActorCtx, memberId: string, input: RemoveMemberInput): Promise<Member> {
    return this.spaces.removeOrgMember(ctx, memberId, input);
  }
  setMemberRole(ctx: ActorCtx, memberId: string, input: SetMemberRoleInput): Promise<Member> {
    return this.spaces.setMemberRole(ctx, memberId, input);
  }
  setMemberGuest(ctx: ActorCtx, memberId: string, input: SetMemberGuestInput): Promise<Member> {
    return this.spaces.setMemberGuest(ctx, memberId, input);
  }
  getOrgSettings(ctx: ActorCtx): Promise<OrgSettings> {
    return this.spaces.getOrgSettings(ctx);
  }
  /** A link's card, for any member of the org (api.ts linkPreview, 2026-12-09); the fetch and its guard are link-previews.ts. */
  async linkPreview(ctx: ActorCtx, url: string): Promise<LinkPreview | null> {
    await this.k.requireOrgMember(ctx);
    return this.linkPreviews.read(url);
  }
  updateOrgSettings(ctx: ActorCtx, input: UpdateOrgSettingsInput): Promise<OrgSettings> {
    return this.spaces.updateOrgSettings(ctx, input);
  }
  /** The org's own model key (2026-12-20, core/model-key.ts): what holding one needs, from runtime.ts. */
  attachOrgModelKeys(deps: { orgId: string; openRouter: OpenRouterApi }): void {
    this.orgModelKeys.attach(deps);
  }
  getOrgModelKey(ctx: ActorCtx): Promise<OrgModelKey | undefined> {
    return this.orgModelKeys.get(ctx);
  }
  setOrgModelKey(ctx: ActorCtx, input: SetOrgModelKeyInput): Promise<OrgModelKey> {
    return this.orgModelKeys.set(ctx, input);
  }
  clearOrgModelKey(ctx: ActorCtx): Promise<void> {
    return this.orgModelKeys.clear(ctx);
  }
  listOrgModels(ctx: ActorCtx): Promise<OrgModel[]> {
    return this.orgModelKeys.models(ctx);
  }
  /** The org's key and model for a space agent's turn, unsealed for the connector alone; none while the org has no key. */
  orgModelForTurn(): Promise<{ key: string; model: string; baseUrl: string } | undefined> {
    return this.orgModelKeys.forTurn();
  }
  openDirect(ctx: ActorCtx, otherMemberId: string): Promise<{ space: Space; created: boolean }> {
    return this.spaces.openDirect(ctx, otherMemberId);
  }
  listMembers(ctx: ActorCtx, spaceId: string): Promise<Member[]> {
    return this.spaces.listMembers(ctx, spaceId);
  }
  /** An agent's description and instructions, by its owner (2026-10-29). */
  setAgentProfile(ctx: ActorCtx, agentId: string, input: { title?: string; instructions?: string }): Promise<Member> {
    return this.agents.setProfile(ctx, agentId, input);
  }
  listOrgMembers(ctx: ActorCtx): Promise<Member[]> {
    return this.spaces.listOrgMembers(ctx);
  }
  /** Of these members, the agents whose connector is connected now (local agents, 2026-10-28). */
  onlinePeople(members: readonly Member[]): string[] {
    return this.humanPresence.online(members);
  }

  onlineAgents(members: readonly Member[]): string[] {
    return this.presence.online(members);
  }
  /** A live connection opened or closed for a member (ws.ts): an agent's presence follows its connections. */
  reportActivity(memberId: string, session: object, active: boolean): Promise<void> {
    return this.humanPresence.activity(memberId, session, active);
  }
  agentConnected(memberId: string): boolean {
    return this.presence.connected(memberId);
  }
  adapterTurnRefusal(memberId: string) {
    return this.hosting.adapterTurnRefusal(memberId);
  }
  ensureHermesConnection(memberId: string) {
    return this.hosting.ensureHermesConnection(memberId);
  }
  liveOpened(memberId: string): Promise<void> {
    return this.presence.opened(memberId);
  }
  liveClosed(memberId: string, session?: object): void {
    if (session) void this.humanPresence.closed(memberId, session).catch(() => {});
    this.presence.closed(memberId);
  }
  /** Drop the presence timers (runtime close). */
  /** The minute check for turns gone silent (core/invocations.ts). */
  startInvocations(everyMs?: number): void {
    this.invocations.start(everyMs);
  }
  stopInvocations(): Promise<void> {
    return this.invocations.stop();
  }
  closePresence(): void {
    this.presence.close();
    this.humanPresence.close();
  }
  addMembers(ctx: ActorCtx, spaceId: string, input: AddMembersInput): Promise<Membership[]> {
    return this.spaces.addMembers(ctx, spaceId, input);
  }
  leaveSpace(ctx: ActorCtx, spaceId: string): Promise<void> {
    return this.spaces.leaveSpace(ctx, spaceId);
  }
  createInvite(ctx: ActorCtx, input: CreateInviteInput): Promise<CreateInviteResult> {
    return this.spaces.createInvite(ctx, input);
  }
  resolveInvite(token: string): Promise<ResolveInviteResult> {
    return this.spaces.resolveInvite(token);
  }
  bindInvite(identity: BindIdentity, token: string): Promise<AcceptInviteResult> {
    return this.spaces.bindInvite(identity, token);
  }
  acceptInvite(ctx: ActorCtx, token: string): Promise<AcceptInviteResult> {
    return this.spaces.acceptInvite(ctx, token);
  }
  registerPush(ctx: ActorCtx, input: { token: string; level: PushLevel }): Promise<{ ok: true }> {
    return this.spaces.registerPush(ctx, input);
  }
  unregisterPush(ctx: ActorCtx, input: { token: string }): Promise<{ ok: true }> {
    return this.spaces.unregisterPush(ctx, input);
  }
  deactivateSelf(ctx: ActorCtx): Promise<void> {
    return this.spaces.deactivateSelf(ctx);
  }
  publishPresence(
    ctx: ActorCtx,
    spaceId: string,
    state: PresenceState,
    threadRootId?: string,
    assetId?: string,
  ): Promise<void> {
    return this.spaces.publishPresence(ctx, spaceId, state, threadRootId, assetId);
  }
  publishWhiteboard(ctx: ActorCtx, spaceId: string, boardId: string, payload: unknown): Promise<void> {
    return this.spaces.publishWhiteboard(ctx, spaceId, boardId, payload);
  }
  replay(ctx: ActorCtx, spaceId: string, afterOffset?: number): Promise<{ head: number; events: StoredEvent[] }> {
    return this.spaces.replay(ctx, spaceId, afterOffset);
  }

  // --- files (core/assets.ts) ------------------------------------------------------
  listAssets(ctx: ActorCtx, spaceId: string, includeDeleted = false): Promise<Asset[]> {
    return this.assets.listAssets(ctx, spaceId, includeDeleted);
  }
  readAsset(ctx: ActorCtx, spaceId: string, assetId: string, version?: number): Promise<ReadAssetResult> {
    return this.assets.readAsset(ctx, spaceId, assetId, version);
  }
  createAsset(ctx: ActorCtx, spaceId: string, input: CreateAsset): Promise<CreateAssetResult> {
    return this.assets.createAsset(ctx, spaceId, input);
  }
  moveAsset(
    ctx: ActorCtx,
    spaceId: string,
    input: z.infer<Routes['moveAsset']['request']>,
  ): Promise<MoveAssetResult> {
    return this.assets.moveAsset(ctx, spaceId, input);
  }
  deleteAsset(
    ctx: ActorCtx,
    spaceId: string,
    input: z.infer<Routes['deleteAsset']['request']>,
  ): Promise<DeleteAssetResult> {
    return this.assets.deleteAsset(ctx, spaceId, input);
  }
  restoreAsset(
    ctx: ActorCtx,
    spaceId: string,
    input: z.infer<Routes['restoreAsset']['request']>,
  ): Promise<RestoreAssetResult> {
    return this.assets.restoreAsset(ctx, spaceId, input);
  }
  pinAsset(
    ctx: ActorCtx,
    spaceId: string,
    input: z.infer<Routes['pinAsset']['request']>,
  ): Promise<z.infer<Routes['pinAsset']['response']>> {
    return this.assets.pinAsset(ctx, spaceId, input);
  }
  uploadBlob(
    ctx: ActorCtx,
    spaceId: string,
    bytes: Uint8Array,
    opts: { declaredSha256: string; declaredMime?: string },
  ): Promise<BlobInfo> {
    return this.assets.uploadBlob(ctx, spaceId, bytes, opts);
  }
  setAvatar(ctx: ActorCtx, bytes: Uint8Array, origin: string): Promise<Member> {
    return this.images.setAvatar(ctx, bytes, origin);
  }
  clearAvatar(ctx: ActorCtx): Promise<Member> {
    return this.images.clearAvatar(ctx);
  }
  // --- server apps (spec §8 Server apps, 2026-12-26) --------------------------

  listApps(ctx: ActorCtx): Promise<App[]> {
    return this.apps.list(ctx);
  }
  readApp(ctx: ActorCtx, appId: string, version?: number): Promise<{ app: App; version: AppVersion; html: string }> {
    return this.apps.read(ctx, appId, version);
  }
  createApp(ctx: ActorCtx, input: NewApp & { actingMode: ActingMode; agentName?: string }): Promise<App> {
    return this.apps.create(ctx, input);
  }
  updateApp(ctx: ActorCtx, appId: string, input: AppPatch & { actingMode: ActingMode; agentName?: string }): Promise<App> {
    return this.apps.update(ctx, appId, input);
  }
  deleteApp(ctx: ActorCtx, appId: string): Promise<void> {
    return this.apps.delete(ctx, appId);
  }
  enableApp(ctx: ActorCtx, appId: string, input: { version: number | null; actingMode: ActingMode }): Promise<App> {
    return this.apps.enable(ctx, appId, input);
  }
  authorizeAppCall(ctx: ActorCtx, appId: string, version: number, tool: string): Promise<{ agentName: string }> {
    return this.apps.authorizeCall(ctx, appId, version, tool);
  }
  listAppData(ctx: ActorCtx, appId: string, query: { scope?: AppDataScope | undefined; key?: string | undefined }): Promise<AppDataEntry[]> {
    return this.apps.listData(ctx, appId, query);
  }
  setAppData(ctx: ActorCtx, appId: string, key: string, input: { value?: unknown; scope?: AppDataScope | undefined }): Promise<AppDataEntry> {
    return this.apps.setData(ctx, appId, key, input);
  }
  deleteAppData(ctx: ActorCtx, appId: string, key: string, scope?: AppDataScope): Promise<void> {
    return this.apps.deleteData(ctx, appId, key, scope);
  }

  orgLogoUrl(ctx: ActorCtx, origin: string): Promise<string | undefined> {
    return this.images.orgLogoUrl(ctx, origin);
  }
  setOrgLogo(ctx: ActorCtx, bytes: Uint8Array, origin: string): Promise<{ logoUrl: string }> {
    return this.images.setOrgLogo(ctx, bytes, origin);
  }
  clearOrgLogo(ctx: ActorCtx): Promise<Record<string, never>> {
    return this.images.clearOrgLogo(ctx);
  }
  getImage(ctx: ActorCtx, hash: string, opts?: { inline?: boolean }): Promise<{ blob: BlobInfo; url?: string; bytes?: Uint8Array; stream?: ReadableStream<Uint8Array> }> {
    return this.images.getImage(ctx, hash, opts);
  }
  downloadBlob(
    ctx: ActorCtx,
    spaceId: string,
    hash: string,
    name?: string,
    opts?: { expiresInSeconds?: number; inline?: boolean; attachment?: boolean },
  ): Promise<{ blob: BlobInfo; disposition: string; url?: string; bytes?: Uint8Array; stream?: ReadableStream<Uint8Array> }> {
    return this.assets.downloadBlob(ctx, spaceId, hash, name, opts);
  }
  proposeChange(ctx: ActorCtx, spaceId: string, input: ProposeChange): Promise<ProposeChangeResult> {
    return this.assets.proposeChange(ctx, spaceId, input);
  }
  assetHistory(
    ctx: ActorCtx,
    spaceId: string,
    opts: { assetId?: string; beforeOffset?: number; limit?: number },
  ): Promise<ChangeSet[]> {
    return this.assets.assetHistory(ctx, spaceId, opts);
  }
  diff(ctx: ActorCtx, spaceId: string, assetId: string, from: number, to: number): Promise<string> {
    return this.assets.diff(ctx, spaceId, assetId, from, to);
  }

  // --- the feed (core/feed.ts) -----------------------------------------------------
  listTopics(ctx: ActorCtx, spaceId: string, includeArchived = false): Promise<TopicListing[]> {
    return this.feed.listTopics(ctx, spaceId, includeArchived);
  }
  listStream(
    ctx: ActorCtx,
    spaceId: string,
    opts?: PageOpts & { replies?: boolean },
  ): Promise<{ messages: Message[]; topics: Topic[]; threadRoots: Message[]; hasMore: boolean; hasMoreAfter: boolean; readOffset: number; events: StreamEvent[] }> {
    return this.feed.listStream(ctx, spaceId, opts);
  }
  listThread(
    ctx: ActorCtx,
    spaceId: string,
    rootMessageId: string,
    opts?: PageOpts,
  ): Promise<{
    root: Message;
    topic: Topic | null;
    messages: Message[];
    hasMore: boolean;
    hasMoreAfter: boolean;
    readOffset: number | null;
    following: boolean;
  }> {
    return this.feed.listThread(ctx, spaceId, rootMessageId, opts);
  }
  getMessage(ctx: ActorCtx, spaceId: string, messageId: string): Promise<Message> {
    return this.feed.getMessage(ctx, spaceId, messageId);
  }
  postMessage(ctx: ActorCtx, spaceId: string, input: NewMessage): Promise<{ message: Message; invocations: Invocation[] }> {
    // A message about a calendar entry goes to the entry's thread, which the calendar finds or starts (2026-11-28).
    const { calendarEntryId } = input;
    // A message about a task goes to the task's thread the same way (2026-12-01); tasks.post refuses both at once.
    if (input.taskId) return this.tasks.post(ctx, spaceId, { ...input, taskId: input.taskId });
    if (calendarEntryId) return this.calendar.post(ctx, spaceId, { ...input, calendarEntryId });
    return this.feed.postMessage(ctx, spaceId, input);
  }

  // --- the space calendar (2026-11-28, "channel calendar" in rowboat) ---
  listCalendarEntries(ctx: ActorCtx, spaceId: string, range: { from: string; to: string }): Promise<{ entries: CalendarEntry[]; occurrences: CalendarOccurrence[] }> {
    return this.calendar.list(ctx, spaceId, range);
  }
  allCalendarEntries(ctx: ActorCtx, range: { from: string; to: string }): Promise<{ entries: CalendarEntry[]; occurrences: CalendarOccurrence[] }> {
    return this.calendar.everywhere(ctx, range);
  }
  createCalendarEntry(ctx: ActorCtx, spaceId: string, input: NewCalendarEntry): Promise<CalendarWrite> {
    return this.calendar.create(ctx, spaceId, input);
  }
  updateCalendarEntry(ctx: ActorCtx, spaceId: string, entryId: string, input: CalendarEntryPatch): Promise<CalendarWrite> {
    return this.calendar.update(ctx, spaceId, entryId, input);
  }
  deleteCalendarEntry(ctx: ActorCtx, spaceId: string, entryId: string, input: DeleteCalendarEntryInput): Promise<CalendarWrite> {
    return this.calendar.delete(ctx, spaceId, entryId, input);
  }

  // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ---
  listTasks(ctx: ActorCtx, spaceId: string, filter: { status?: TaskStatus[]; assignee?: string } = {}): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    return this.tasks.list(ctx, spaceId, filter);
  }
  getTask(ctx: ActorCtx, spaceId: string, taskId: string): Promise<{ task: Task; refs: TaskRefInfo[]; children: TaskRefInfo[] }> {
    return this.tasks.get(ctx, spaceId, taskId);
  }
  myTasks(ctx: ActorCtx): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    return this.tasks.mine(ctx);
  }
  allTasks(ctx: ActorCtx, opts: { finishedSince?: string } = {}): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    return this.tasks.everywhere(ctx, opts);
  }
  createTask(ctx: ActorCtx, spaceId: string, input: NewTask): Promise<TaskWrite> {
    return this.tasks.create(ctx, spaceId, input);
  }
  updateTask(ctx: ActorCtx, spaceId: string, taskId: string, input: TaskPatch): Promise<TaskWrite> {
    return this.tasks.update(ctx, spaceId, taskId, input);
  }
  takeTask(ctx: ActorCtx, spaceId: string, taskId: string, input: TakeTaskInput): Promise<TaskWrite & { taken: boolean }> {
    return this.tasks.take(ctx, spaceId, taskId, input);
  }
  // --- autonomous spaces and the chart (2026-12-02, "autonomous channels") ---
  setAutonomy(ctx: ActorCtx, spaceId: string, input: SetAutonomy): Promise<Space> {
    return this.autonomy.setAutonomy(ctx, spaceId, input);
  }
  // --- spaces that report to spaces (2026-12-18, "channel agents joining other channels") ---
  setReportsTo(ctx: ActorCtx, spaceId: string, input: SetReportsTo): Promise<Space> {
    return this.reporting.set(ctx, spaceId, input);
  }
  getReporting(ctx: ActorCtx, spaceId: string): Promise<ReportingView> {
    return this.reporting.read(ctx, spaceId);
  }
  // --- the org chart (2026-12-01, "pods, org charts and tasks" in rowboat) ---
  getChart(ctx: ActorCtx): Promise<Chart> {
    return this.chart.read(ctx);
  }
  applyChart(ctx: ActorCtx, input: ApplyChart): Promise<ApplyChartResult> {
    return this.chart.apply(ctx, input);
  }
  proposeChart(ctx: ActorCtx, spaceId: string, input: ProposeChart): Promise<{ proposal: ChartProposal; message: Message; invocations: Invocation[] }> {
    return this.chart.propose(ctx, spaceId, input);
  }
  dismissChartProposal(ctx: ActorCtx, spaceId: string, proposalId: string, input: DismissChartProposalInput): Promise<ChartProposal> {
    return this.chart.dismiss(ctx, spaceId, proposalId, input);
  }

  readMessageSecret(ctx: ActorCtx, spaceId: string, messageId: string, name: string): Promise<string> {
    return this.feed.readMessageSecret(ctx, spaceId, messageId, name);
  }
  /**
   * A connector's answer to one of its agent's invocations: posted in its
   * thread and marked done in one transaction, or not at all if the
   * invocation has already finished (spec §8 Connectors, 2026-09-30).
   * In-process only; nothing on the wire takes `finishes`.
   */
  async answerInvocation(ctx: ActorCtx, invocationId: string, body: string): Promise<{ message: Message; invocations: Invocation[] }> {
    const invocation = await this.invocations.ownInvocation(ctx, invocationId);
    const { spaceId, threadRootId } = invocation.conversation;
    return this.feed.postMessage(ctx, spaceId, { body, threadRoot: threadRootId, actingMode: 'direct' }, { finishes: invocationId });
  }

  /**
   * Jev's tags for one message (spec §8 Jev, 2026-10-07): a reply in its
   * thread whose mentions take that message's hand-off depth, so an agent
   * and Jev passing work back and forth stop at the hop limit. In-process
   * only, like `finishes`.
   */
  async relayMentions(ctx: ActorCtx, spaceId: string, messageId: string, body: string): Promise<{ message: Message; invocations: Invocation[] }> {
    const message = await this.feed.getMessage(ctx, spaceId, messageId);
    return this.feed.postMessage(ctx, spaceId, { body, threadRoot: message.threadRoot ?? message.id, actingMode: 'direct' }, { relayOf: messageId });
  }
  /** The depth an agent this message mentions is invoked at: what Jev checks before it tags an agent. */
  async messageHandOffDepth(ctx: ActorCtx, spaceId: string, messageId: string): Promise<number> {
    await this.k.requireReadableSpace(ctx, spaceId);
    return this.k.store.getMessageHops(spaceId, messageId);
  }

  // --- approvals (core/invocations.ts, spec §8 part 4, 2026-10-01) ----------------------

  /** The connector raises an approval: the agent's card in the invocation's thread, with the approval on it. Idempotent by requestKey. */
  async requestApproval(ctx: ActorCtx, invocationId: string, request: ApprovalRequest): Promise<{ approval: Approval; message: Message }> {
    const invocation = await this.invocations.ownInvocation(ctx, invocationId);
    const { spaceId, threadRootId } = invocation.conversation;
    const raised = async () => {
      const existing = await this.invocations.findApproval(invocationId, request.requestKey);
      return existing ? { approval: existing, message: await this.feed.getMessage(ctx, spaceId, existing.messageId) } : undefined;
    };
    const already = await raised();
    if (already) return already;
    const agent = await this.k.store.getMember(ctx.memberId);
    const body = approvalCardBody(agent?.displayName ?? 'The agent', request);
    try {
      const { message } = await this.feed.postMessage(ctx, spaceId, { body, threadRoot: threadRootId, actingMode: 'direct' }, { approval: { invocationId, request } });
      return { approval: message.approval!, message };
    } catch (err) {
      // The same request raised twice at once: the unique key let one through.
      const raced = await raised();
      if (raced) return raced;
      throw err;
    }
  }
  async decideApproval(ctx: ActorCtx, spaceId: string, approvalId: string, input: ApprovalDecision & { actingMode: ActingMode }): Promise<Approval> {
    // A super agent's request is applied by Harbor once decided (2026-11-02), and so is a write through a
    // space connection (2026-12-01); any other goes to its connector.
    return this.connections.applyApproval(await this.superAgents.apply(await this.invocations.decideApproval(ctx, spaceId, approvalId, input)));
  }
  closeApproval(ctx: ActorCtx, approvalId: string, close: ApprovalClose): Promise<Approval> {
    return this.invocations.closeApproval(ctx, approvalId, close);
  }
  applyApproval(ctx: ActorCtx, approvalId: string): Promise<Approval> {
    return this.invocations.applyApproval(ctx, approvalId);
  }
  listApprovalDecisions(ctx: ActorCtx): Promise<Approval[]> {
    return this.invocations.listDecisionsForAgent(ctx);
  }
  createTopic(
    ctx: ActorCtx,
    spaceId: string,
    input: CreateTopicInput,
  ): Promise<{ topic: Topic; rootMessage: Message }> {
    return this.feed.createTopic(ctx, spaceId, input);
  }
  migrateMentions(opts: { force?: boolean } = {}): Promise<{ messages: number; titles: number; restamped: number }> {
    return this.feed.migrateMentions(opts);
  }
  deleteMessage(
    ctx: ActorCtx,
    spaceId: string,
    messageId: string,
    input: DeleteMessageInput,
  ): Promise<Message> {
    return this.feed.deleteMessage(ctx, spaceId, messageId, input);
  }
  editMessage(
    ctx: ActorCtx,
    spaceId: string,
    messageId: string,
    input: EditMessageInput,
  ): Promise<Message> {
    return this.feed.editMessage(ctx, spaceId, messageId, input);
  }
  reactToMessage(ctx: ActorCtx, spaceId: string, messageId: string, input: ReactInput): Promise<Message> {
    return this.feed.reactToMessage(ctx, spaceId, messageId, input);
  }
  votePoll(ctx: ActorCtx, spaceId: string, messageId: string, input: VotePollInput): Promise<Message> {
    return this.feed.votePoll(ctx, spaceId, messageId, input);
  }
  endPoll(ctx: ActorCtx, spaceId: string, messageId: string, input: EndPollInput): Promise<Message> {
    return this.feed.endPoll(ctx, spaceId, messageId, input);
  }
  manageTopic(ctx: ActorCtx, spaceId: string, topicId: string, action: ManageTopicAction): Promise<Topic> {
    return this.feed.manageTopic(ctx, spaceId, topicId, action);
  }

  archiveThread(ctx: ActorCtx, spaceId: string, rootMessageId: string, input: ArchiveThreadInput): Promise<Message> {
    return this.feed.archiveThread(ctx, spaceId, rootMessageId, input);
  }

  listArchivedThreads(ctx: ActorCtx, spaceId: string): Promise<Message[]> {
    return this.feed.listArchivedThreads(ctx, spaceId);
  }

  setSession(ctx: ActorCtx, spaceId: string, rootMessageId: string, input: SetSessionInput): Promise<Message> {
    return this.feed.setSession(ctx, spaceId, rootMessageId, input);
  }

  myThreads(ctx: ActorCtx, opts: { archived?: boolean } = {}): Promise<ThreadListing[]> {
    return this.readState.myThreads(ctx, opts);
  }
  search(
    ctx: ActorCtx,
    spaceId: string | undefined,
    rawQuery: string,
    opts?: { kinds?: SearchKind[]; limit?: number },
  ): Promise<SearchResults> {
    return this.feed.search(ctx, spaceId, rawQuery, opts);
  }

  // --- read state & activity (core/read-state.ts) ----------------------------------
  markRead(ctx: ActorCtx, spaceId: string, input: MarkReadInput): Promise<{ readOffset: number }> {
    return this.readState.markRead(ctx, spaceId, input);
  }
  followThread(
    ctx: ActorCtx,
    spaceId: string,
    rootMessageId: string,
    input: { following?: boolean; state?: ThreadFollowState },
  ): Promise<{ following: boolean; state: ThreadFollowState; readOffset: number }> {
    return this.readState.followThread(ctx, spaceId, rootMessageId, input);
  }
  activity(
    ctx: ActorCtx,
    q: { kinds?: ActivityKind[]; spaceId?: string; unread?: boolean; cursor?: string; limit?: number },
  ): Promise<ActivityPage> {
    return this.readState.activity(ctx, q);
  }
  markActivitySeen(ctx: ActorCtx, at: string): Promise<{ seenAt: string }> {
    return this.readState.markActivitySeen(ctx, at);
  }
  readAll(ctx: ActorCtx, input: { spaceId?: string }): Promise<{ spaces: Array<{ spaceId: string; readOffset: number }>; threads: number; seenAt: string }> {
    return this.readState.readAll(ctx, input);
  }
  unread(ctx: ActorCtx): Promise<UnreadSnapshot> {
    return this.readState.unread(ctx);
  }
}
