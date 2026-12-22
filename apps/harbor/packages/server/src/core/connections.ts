import {
  COMPOSIO_CONNECTION,
  CONNECTION_KIND,
  CONNECTION_CALL_ARGUMENTS_MAX,
  ConnectionDelivery,
  DEFAULT_MAIL_POLICY,
  mailSenderAllowed,
  type Approval,
  type ApprovalAction,
  type ApprovalRequest,
  type ConnectionApp,
  type ConnectionCall,
  type ConnectionCallStatus,
  type ConnectionTool,
  type Message,
  type ConnectionEvent,
  type ConnectionEventOutcome,
  type ConnectionTriggerInput,
  type ConnectionTriggerType,
  type MailPolicy,
  type Space,
  type SpaceConnection,
} from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import type { routes } from '@rowboat/spaces-protocol';
import type { BillingAccounts } from '../billing.js';
import { ConnectionsBackendError, type BackendApp, type BackendTool, type ConnectionsBackend } from '../connections/backend.js';
import { digest, subjectOf, titleOf, urlOf } from '../connections/payload.js';
import { WORTH_MIN, worthAnswer, worthRequest } from '../connections/questions.js';
import { clean, fallbackUpdate, writePrompt } from '../connections/write.js';
import type { UpdateWriter } from '../connections/writer.js';
import { HarborError } from '../errors.js';
import { TOPIC_MIN } from '../graph/questions.js';
import type { JevApi } from '../jev.js';
import { canManageConnections, canOpenConnectionBrowser, canUseConnectionTool, enforce } from '../policy.js';
import type { StoredConnection, StoredConnectionCall, StoredConnectionEvent, StoredConnectionTrigger } from '../store.js';
import { approvalCardBody } from './approval-card.js';
import type { Feed } from './feed.js';
import type { Invocations } from './invocations.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Spaces } from './spaces.js';

// Space connections (spec §8 Space connections, 2026-11-28, "channel has
// direct connections" in the rowboat space): an admin connects an app to a
// shared space, and what happens in the app is posted there by the connection
// itself. Three parties do the work. The control plane (connections/backend.ts)
// holds the app's authorisation and its triggers and forwards each event here,
// signed. Jev answers one question per event, whether it is worth a post
// (connections/questions.ts), when the connection's filter is on. A small
// model writes the post from the payload (connections/write.ts), since Jev
// returns no text and no table of wordings could cover every app's events.
//
// An event is taken durably and answered at once, then decided by a worker:
// Jev and the model can each take longer than a webhook waits, and an event
// taken must survive a restart. Nothing here is in the space's log but the
// posts themselves and the connection member's joining and leaving.

type CreateInput = z.infer<Routes['createSpaceConnection']['request']>;
type AuthorizeInput = z.infer<Routes['authorizeSpaceConnection']['request']>;
type UpdateInput = z.infer<Routes['updateSpaceConnection']['request']>;
type CallInput = z.infer<Routes['callConnectionTool']['request']>;
type CallResult = z.infer<Routes['callConnectionTool']['response']>;
type Routes = typeof routes;

export interface ConnectionsDeps {
  backend: ConnectionsBackend;
  /** Who a member's use bills to, and the gateway key the connection's model calls run on. */
  billing: Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'>;
  writer: UpdateWriter;
  /** Seals the connection's gateway key under the deployment's key, bound to the connection; throws when the deployment cannot seal. */
  seal(secret: string, connectionId: string): string;
  unseal(sealed: string, connectionId: string): string;
  /** Where the control plane delivers this org's events. */
  deliverUrl(): string;
  /** The org's stable id: the control plane keeps one mail inbox per org under it (2026-12-10). */
  orgId: string;
}

export interface ConnectionsOptions {
  /** How often the worker looks for undecided events (default 30s); a delivery also wakes it. */
  tickMs?: number;
  /** How often each active connection's authorisation is checked (default hourly). */
  accountCheckMs?: number;
}

/** The space's browser (2026-12-07): an app the control plane serves itself, and its one tool Harbor answers with a card. */
const BROWSER_APP = 'rowboat_browser';
const BROWSER_REQUEST_LOGIN = 'ROWBOAT_BROWSER_REQUEST_LOGIN';
/**
 * The space's email address (2026-12-10, Arjun: "give each channel its own
 * mail address, just like how we connect the browser to each channel"; then
 * "one inbox per org, with plus-addressing to route mail to each channel"):
 * `acme+design@<domain>`, a tag in the org's one inbox, which the control
 * plane serves itself, and its one trigger, which Harbor turns on when it
 * connects.
 */
const MAIL_APP = 'rowboat_mail';
const MAIL_RECEIVED = 'ROWBOAT_MAIL_RECEIVED';
/** What the org's inbox is named for: the first label of its host ("acme" of acme.spaces.example.com), else its name. */
const orgMailbox = (org: { name: string; address: string }) => {
  const host = org.address.split(':')[0]!;
  return host.includes('.') && !/^[0-9.]+$/.test(host) ? host.split('.')[0]! : org.name;
};
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

const DEFAULT_TICK_MS = 30_000;
const DEFAULT_ACCOUNT_CHECK_MS = 60 * 60_000;
/** How many events one pass decides: a burst is worked off over several passes. */
const EVENTS_PER_PASS = 25;
/** Tries before an event is given up on. The last one skips Jev: a filter that is down must not lose events. */
const MAX_ATTEMPTS = 3;
/** Events kept per connection, to review what the filter did. */
export const EVENTS_KEPT = 300;
const COUNT_WINDOW_MS = 7 * 24 * 3_600_000;
const CATALOGUE_TTL_MS = 10 * 60_000;
/** How long the list of apps is served before it is read again: apps gain triggers rarely, and reading it is some twenty calls. */
const APPS_TTL_MS = 60 * 60_000;
/** The most apps asked for at once, and the most pages read: a bound on a catalogue that never ends. */
const APPS_PAGE = 100;
const APPS_MAX_PAGES = 60;
/** How many apps one read of the catalogue answers unless asked for more: the picker searches. */
const APPS_LISTED = 50;
/** Uses of a connection's tools kept per connection, for its admins to review. */
export const CALLS_KEPT = 500;
/** The most of an action's answer handed to an agent, serialised: more would not fit what it can read. */
const RESULT_MAX = 256 * 1024;
/** A write allowed this long ago with no outcome did not run: Harbor stopped between the decision and the action. */
const APPLY_GRACE_MS = 5 * 60_000;
/** Largest event body taken: a trigger payload, not a file. */
export const MAX_DELIVERY_BYTES = 512 * 1024;

export class Connections {
  private deps: ConnectionsDeps | undefined;
  private jev: JevApi | undefined;
  private options: ConnectionsOptions = {};
  private timer: NodeJS.Timeout | undefined;
  private ticking: Promise<void> | undefined;
  private again = false;
  private lastAccountCheck = 0;
  private readonly refreshing = new Map<string, Promise<StoredConnection>>();
  private catalogue: { at: number; apps: Map<string, BackendApp> } | undefined;
  private loadingCatalogue: Promise<Map<string, BackendApp>> | undefined;
  private readonly toolCache = new Map<string, { at: number; tool: BackendTool | undefined }>();
  private readonly triggerCache = new Map<string, { at: number; types: ConnectionTriggerType[] }>();

  constructor(
    private readonly k: Kernel,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
    private readonly invocations: Invocations,
  ) {}

  attach(deps: ConnectionsDeps, options: ConnectionsOptions = {}): void {
    this.deps = deps;
    this.options = options;
  }

  /** The Jev the filter asks: the deployment's, shared with the space graph. Without it every event is posted. */
  attachJev(jev: JevApi): void {
    this.jev = jev;
  }

  start(): void {
    if (this.timer || !this.deps || this.k.readOnly) return;
    this.timer = setInterval(() => void this.tick(), this.options.tickMs ?? DEFAULT_TICK_MS);
    void this.tick();
    // Read ahead, so the first admin to open the picker does not wait out twenty calls.
    this.readApps().catch((e) => console.log('[harbor] connections: could not read the apps', (e as Error).message));
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
    this.again = false;
    await this.ticking;
  }

  // --- the catalogue ----------------------------------------------------------------

  /**
   * The apps a space can connect, most used first (2026-11-30, Arjun in
   * "channel has direct connections": no list of chosen apps). What is left
   * out is what cannot work here, never a choice: an app with neither
   * triggers nor actions has nothing to post or to use, and one Composio
   * provides no OAuth app for cannot be authorised from a link. Since an app
   * may be connected for agents alone (tools, 2026-12-01) the list runs to
   * most of the catalogue, so it answers the first few and says when more
   * matched.
   */
  async apps(ctx: ActorCtx, opts: { search?: string; limit?: number } = {}): Promise<{ apps: ConnectionApp[]; available: boolean; truncated?: boolean }> {
    await this.k.requireOrgMember(ctx);
    if (!this.deps) return { apps: [], available: false };
    const needle = opts.search?.trim().toLowerCase() ?? '';
    const found = [...(await this.allApps()).values()].filter((app) => app.managedAuth && (!needle || app.slug.toLowerCase().includes(needle) || app.name.toLowerCase().includes(needle)));
    const limit = opts.limit ?? APPS_LISTED;
    return { apps: found.slice(0, limit).map(appOf), available: true, ...(found.length > limit ? { truncated: true } : {}) };
  }

  async triggerTypes(ctx: ActorCtx, app: string): Promise<ConnectionTriggerType[]> {
    await this.k.requireOrgMember(ctx);
    await this.connectableApp(app);
    return this.typesOf(app);
  }

  /**
   * The apps that have triggers or actions, by slug. The control plane lists every
   * Composio app a page at a time and cannot be asked for only these, so the
   * whole list is read once and kept: the picker opens on what is kept, and a
   * list past its hour is served as it is while a new one is read.
   */
  private async allApps(): Promise<Map<string, BackendApp>> {
    if (this.catalogue && Date.now() - this.catalogue.at < APPS_TTL_MS) return this.catalogue.apps;
    const reading = this.readApps();
    if (!this.catalogue) return this.platform(() => reading);
    reading.catch((e) => console.log('[harbor] connections: could not refresh the apps', (e as Error).message));
    return this.catalogue.apps;
  }

  /** One read of the whole catalogue at a time, whoever asks. */
  private readApps(): Promise<Map<string, BackendApp>> {
    this.loadingCatalogue ??= (async () => {
      const deps = this.requireDeps();
      const apps = new Map<string, BackendApp>();
      let cursor: string | undefined;
      for (let page = 0; page < APPS_MAX_PAGES; page++) {
        const read = await deps.backend.apps({ limit: APPS_PAGE, ...(cursor ? { cursor } : {}) });
        for (const app of read.items) if (app.triggersCount > 0 || (app.toolsCount ?? 0) > 0) apps.set(app.slug.toLowerCase(), app);
        cursor = read.nextCursor;
        if (!cursor) break;
      }
      this.catalogue = { at: Date.now(), apps };
      return apps;
    })().finally(() => {
      this.loadingCatalogue = undefined;
    });
    return this.loadingCatalogue;
  }

  private async typesOf(app: string): Promise<ConnectionTriggerType[]> {
    const deps = this.requireDeps();
    const cached = this.triggerCache.get(app);
    if (cached && Date.now() - cached.at < CATALOGUE_TTL_MS) return cached.types;
    const types = await this.platform(() => deps.backend.triggerTypes(app));
    this.triggerCache.set(app, { at: Date.now(), types });
    return types;
  }

  /** The app, if a space can connect it: one that has triggers or actions and can be authorised from a link. */
  private async connectableApp(slug: string): Promise<BackendApp> {
    const app = (await this.allApps()).get(slug.toLowerCase());
    if (!app) throw new HarborError('not_found', `${slug} is not an app a space could connect: it sends no events and offers no actions`);
    if (!app.managedAuth) throw new HarborError('invalid_request', `${app.name} cannot be authorised from a link yet`);
    return app;
  }

  // --- a space's connections --------------------------------------------------------

  async list(ctx: ActorCtx, spaceId: string): Promise<{ connections: SpaceConnection[]; available: boolean; filterAvailable: boolean }> {
    await this.k.requireMember(ctx, spaceId);
    const stored = await this.k.store.listConnections(spaceId);
    // A pending one is asked about on the way, so the panel that is waiting on a person's authorisation sees it land.
    const current = this.deps && !this.k.readOnly ? await Promise.all(stored.map((c) => (c.status === 'pending' ? this.refresh(c).catch(() => c) : c))) : stored;
    return { connections: await this.wire(current), available: this.deps !== undefined, filterAvailable: this.jev !== undefined };
  }

  async create(ctx: ActorCtx, spaceId: string, input: CreateInput): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageConnections(await this.k.store.getMember(ctx.memberId), space));
    const deps = this.requireDeps();
    this.k.guardWrite();
    const app = await this.connectableApp(input.app);
    const customer = deps.billing.accountFor(await this.k.store.listIdentitiesOf(ctx.memberId));
    if (!customer) throw new HarborError('invalid_request', 'A connection bills to the Rowboat account of whoever connects it, and you have none here');
    const name = input.name?.trim() || app.name;
    const id = this.k.ulid();
    // Checked before anything is made on the control plane: a deployment that cannot seal holds no key.
    deps.seal('', id);
    // The control plane first: a refused link (no credits) makes nothing here.
    const link = await this.platform(() => deps.backend.link(id, { customer, app: app.slug, ...this.mailbox(deps, app.slug, space.name) }));
    let memberId: string | undefined;
    let made: StoredConnection;
    try {
      const key = await this.platform(() => deps.billing.mintGatewayKey(customer, { ref: id, name }));
      const member = await this.spaces.createAgent({ displayName: name, ownerId: ctx.memberId, agentKind: CONNECTION_KIND, agentConnection: COMPOSIO_CONNECTION });
      memberId = member.id;
      await this.spaces.addConnectionMember(spaceId, member.id, this.k.attributionOf(ctx, input));
      const connection: StoredConnection = {
        id,
        spaceId,
        memberId: member.id,
        app: { slug: app.slug, name: app.name, ...(app.logo ? { logo: app.logo } : {}) },
        name,
        status: 'pending',
        accountId: link.accountId,
        triggers: [],
        filter: true,
        paused: false,
        // Open to agents from the start (2026-12-08, Arjun: "the whole point is for agents to use the apps"; reverses 2026-12-01's off):
        // reads run, and each change waits on a card. The space's browser changes without asking ("make the default be the full access"),
        // since a browser task is many small changes. An admin can still narrow either.
        agentAccess: 'write',
        askBeforeChanges: app.slug !== BROWSER_APP,
        ...(link.address ? { address: link.address } : {}),
        // Who may email it, from the start (2026-12-21): only the default domains until an admin says otherwise.
        ...(app.slug === MAIL_APP ? { mailPolicy: DEFAULT_MAIL_POLICY } : {}),
        customer,
        sealedKey: deps.seal(key.key, id),
        createdBy: ctx.memberId,
        createdAt: this.k.now(),
      };
      await this.k.store.putConnection(connection);
      made = connection;
    } catch (err) {
      // Nothing half-made is left behind: the app's pending account, the key, the member.
      await deps.backend.deleteConnection(id).catch(() => undefined);
      await deps.billing.revokeGatewayKey(customer, id).catch(() => undefined);
      if (memberId) await this.spaces.deactivateAgent(memberId).catch(() => undefined);
      throw err;
    }
    // Mail has nothing to authorise: its inbox is live at once, so it starts posting mail now (2026-12-10).
    if (made.app.slug === MAIL_APP) made = await this.startMail(deps, made, ctx.memberId);
    return { connection: (await this.wire([made]))[0]!, authorizeUrl: link.redirectUrl };
  }

  /** Whose inbox a Mail connection's address is in, and what to tag it: the org (its id and name) and the space's name. Nothing for any other app. */
  private mailbox(deps: ConnectionsDeps, app: string, spaceName: string): { mailbox?: { org: string; orgName: string; channel: string } } {
    return app === MAIL_APP ? { mailbox: { org: deps.orgId, orgName: orgMailbox(this.k.org), channel: spaceName } } : {};
  }

  /**
   * A new Mail connection, made active, listening for "New email", and its
   * address said in the space. A step that fails leaves it as it is, for an
   * admin to finish from the panel like any other app.
   */
  private async startMail(deps: ConnectionsDeps, connection: StoredConnection, byMemberId: string): Promise<StoredConnection> {
    try {
      let current = await this.refresh(connection);
      if (current.status !== 'active') return current;
      current = await this.setTriggers(deps, current, [{ slug: MAIL_RECEIVED, config: {} }]);
      const by = (await this.k.store.getMember(byMemberId))?.displayName;
      const said = current.address
        ? `This space's email address is ${current.address}${by ? `, set up by ${by}` : ''}. Email sent to it is posted here, and agents here can read the inbox and, with someone's OK, send and reply from it.`
        : `Connected to Mail${by ? ` by ${by}` : ''}. Email to this space is posted here.`;
      await this.post(current, clean(said)).catch((e) => console.log('[harbor] connections: could not announce', { id: current.id, error: (e as Error).message }));
      return current;
    } catch (err) {
      console.log('[harbor] connections: mail did not start', { id: connection.id, error: (err as Error).message });
      return (await this.k.store.getConnection(connection.id)) ?? connection;
    }
  }

  async authorize(ctx: ActorCtx, spaceId: string, connectionId: string, _input: AuthorizeInput): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    const { space, connection, deps } = await this.managed(ctx, spaceId, connectionId);
    this.k.guardWrite();
    const link = await this.platform(() => deps.backend.link(connection.id, { customer: connection.customer, app: connection.app.slug, ...this.mailbox(deps, connection.app.slug, space.name) }));
    // A new account on the control plane. The old one's trigger instances go with it, and each is owed again once this one is authorised (rearm).
    for (const old of connection.triggers) {
      if (old.triggerId) await deps.backend.deleteTrigger(connection.id, old.triggerId).catch(() => undefined);
    }
    const { problem: _problem, ...rest } = connection;
    const next: StoredConnection = { ...rest, status: 'pending', accountId: link.accountId, ...(link.address ? { address: link.address } : {}), triggers: connection.triggers.map((t) => ({ ...t, triggerId: '' })) };
    await this.k.store.putConnection(next);
    return { connection: (await this.wire([next]))[0]!, authorizeUrl: link.redirectUrl };
  }

  async update(ctx: ActorCtx, spaceId: string, connectionId: string, input: UpdateInput): Promise<SpaceConnection> {
    const managed = await this.managed(ctx, spaceId, connectionId);
    const { deps } = managed;
    this.k.guardWrite();
    let connection = managed.connection;
    // Everything that can refuse is checked before anything changes, so a refused request leaves the connection as it was.
    const name = input.name?.trim();
    if (input.name !== undefined && !name) throw new HarborError('invalid_request', 'a connection needs a name');
    if (input.triggers !== undefined) {
      if (connection.status === 'pending') connection = await this.refresh(connection);
      if (connection.status !== 'active' || !connection.accountId) {
        throw new HarborError('invalid_request', `${connection.app.name} is not authorised yet: authorise it, then choose what it posts`);
      }
      await this.checkTriggers(connection, input.triggers);
    }
    if (input.mailPolicy !== undefined && connection.app.slug !== MAIL_APP) throw new HarborError('invalid_request', `${connection.app.name} is not Mail: only a Mail connection has senders to choose`);
    const opening = input.agentAccess !== undefined && input.agentAccess !== 'off' && input.agentAccess !== connection.agentAccess;
    if (opening) {
      if (connection.status === 'pending') connection = await this.refresh(connection);
      if (connection.status !== 'active') throw new HarborError('invalid_request', `${connection.app.name} is not authorised yet: authorise it, then let agents use it`);
    }
    if (name !== undefined && name !== connection.name) {
      connection = { ...connection, name };
      await this.k.store.putConnection(connection);
      await this.spaces.renameConnectionMember(connection.memberId, name);
    }
    if (input.filter !== undefined || input.paused !== undefined) {
      connection = { ...connection, ...(input.filter !== undefined ? { filter: input.filter } : {}), ...(input.paused !== undefined ? { paused: input.paused } : {}) };
      await this.k.store.putConnection(connection);
    }
    if (input.triggers !== undefined) {
      const first = connection.triggers.length === 0;
      connection = await this.setTriggers(deps, connection, input.triggers);
      if (first && connection.triggers.length > 0) await this.announce(connection, ctx.memberId);
    }
    const access = input.agentAccess ?? connection.agentAccess;
    const ask = input.askBeforeChanges ?? connection.askBeforeChanges;
    if (access !== connection.agentAccess || ask !== connection.askBeforeChanges) {
      const before = connection;
      connection = { ...connection, agentAccess: access, askBeforeChanges: ask };
      await this.k.store.putConnection(connection);
      // Said in the space each time what agents may do changes: from here everyone who can ask an agent in it acts as the connected account.
      // A switch of askBeforeChanges while agents can't change the app changes nothing they can do, so it is not said.
      if (access !== before.agentAccess || access === 'write') await this.announceAccess(connection, ctx.memberId);
    }
    if (input.mailPolicy !== undefined) {
      const before = connection.mailPolicy ?? DEFAULT_MAIL_POLICY;
      const after: MailPolicy = { from: input.mailPolicy.from === 'any' ? 'any' : { domains: [...new Set(input.mailPolicy.from.domains)] }, toAgent: input.mailPolicy.toAgent };
      if (JSON.stringify(before) !== JSON.stringify(after)) {
        connection = { ...connection, mailPolicy: after };
        await this.k.store.putConnection(connection);
        // Said in the space (2026-12-21): who can reach the space by email, and whether an email starts an agent's turn, is everyone's business there.
        await this.announceMail(connection, before, ctx.memberId);
      }
    }
    return (await this.wire([connection]))[0]!;
  }

  /** Each wanted trigger is one the app has, with what its config requires, listed once. */
  private async checkTriggers(connection: StoredConnection, wanted: ConnectionTriggerInput[]): Promise<{ types: Map<string, ConnectionTriggerType>; seen: Set<string> }> {
    const types = new Map((await this.typesOf(connection.app.slug)).map((t) => [t.slug, t]));
    const seen = new Set<string>();
    for (const t of wanted) {
      const type = types.get(t.slug);
      if (!type) throw new HarborError('invalid_request', `${connection.app.name} has no trigger ${t.slug}`);
      const missing = requiredOf(type.config).filter((field) => t.config[field] === undefined || t.config[field] === '');
      if (missing.length > 0) throw new HarborError('invalid_request', `${type.name} needs ${missing.join(', ')}`);
      if (seen.has(identity(t))) throw new HarborError('invalid_request', `${type.name} is listed twice with the same settings`);
      seen.add(identity(t));
    }
    return { types, seen };
  }

  /**
   * Make the connection listen for exactly `wanted`. A trigger is one slug
   * with one config, so the same event for two teams is two triggers. Kept
   * ones are left alone, dropped ones are removed on the control plane, new
   * ones are made there; the row is written after each step, so a failure
   * part-way leaves Harbor knowing exactly which instances exist.
   */
  private async setTriggers(deps: ConnectionsDeps, connection: StoredConnection, wanted: ConnectionTriggerInput[]): Promise<StoredConnection> {
    const { types, seen } = await this.checkTriggers(connection, wanted);
    let current = connection;
    for (const old of connection.triggers) {
      if (seen.has(identity(old)) && old.triggerId) continue;
      if (old.triggerId) await this.platform(() => deps.backend.deleteTrigger(connection.id, old.triggerId));
      current = { ...current, triggers: current.triggers.filter((t) => t !== old) };
      await this.k.store.putConnection(current);
    }
    const kept = new Set(current.triggers.map(identity));
    for (const t of wanted) {
      if (kept.has(identity(t))) continue;
      const made = await this.platform(() =>
        deps.backend.createTrigger(connection.id, { customer: connection.customer, accountId: connection.accountId!, slug: t.slug, config: t.config, deliverUrl: deps.deliverUrl() }),
      );
      const added: StoredConnectionTrigger = { slug: t.slug, name: types.get(t.slug)!.name, config: t.config, triggerId: made.triggerId };
      current = { ...current, triggers: [...current.triggers, added] };
      await this.k.store.putConnection(current);
    }
    return current;
  }

  async remove(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<void> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageConnections(await this.k.store.getMember(ctx.memberId), space));
    const connection = await this.k.store.getConnection(connectionId);
    if (!connection || connection.spaceId !== spaceId) return; // idempotent
    const deps = this.requireDeps();
    // The app's authorisation goes first, and its failure stops here: a connection gone from Harbor with its account still authorised could never be cleaned up from the app.
    await this.platform(() => deps.backend.deleteConnection(connection.id));
    await this.retire(connection);
    await this.k.store.deleteConnection(connection.id);
  }

  /** What a space's deletion leaves outside Harbor (spaces.ts deleteSpace): asked before the rows cascade, cleaned up after. */
  async forSpace(spaceId: string): Promise<StoredConnection[]> {
    return this.k.store.listConnections(spaceId);
  }
  async cleanUp(connections: readonly StoredConnection[]): Promise<void> {
    for (const connection of connections) {
      // Best effort: an event for a connection that is gone answers not_found, which tells the control plane to stop.
      await this.deps?.backend.deleteConnection(connection.id).catch((e) => console.log('[harbor] connections: could not remove a deleted space\'s connection', { id: connection.id, error: (e as Error).message }));
      await this.retire(connection);
    }
  }

  /** What outlives the connection's row: its gateway key is revoked and its member deactivated, out of its space with its posts kept. */
  private async retire(connection: StoredConnection): Promise<void> {
    await this.deps?.billing.revokeGatewayKey(connection.customer, connection.id).catch((e) => console.log('[harbor] connections: could not revoke a gateway key', { id: connection.id, error: (e as Error).message }));
    await this.spaces.deactivateAgent(connection.memberId);
  }

  async events(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { outcome?: ConnectionEventOutcome; limit?: number }): Promise<ConnectionEvent[]> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageConnections(await this.k.store.getMember(ctx.memberId), space));
    const connection = await this.k.store.getConnection(connectionId);
    if (!connection || connection.spaceId !== spaceId) throw new HarborError('not_found', 'no such connection in this space');
    const rows = await this.k.store.listConnectionEvents(connectionId, { ...(opts.outcome ? { outcome: opts.outcome } : {}), limit: opts.limit ?? 50 });
    return rows.map((e) => ({
      id: e.eventId,
      trigger: e.triggerSlug,
      ...(e.title ? { title: e.title } : {}),
      ...(e.url ? { url: e.url } : {}),
      outcome: e.outcome,
      ...(e.score !== undefined ? { score: e.score } : {}),
      ...(e.messageId ? { messageId: e.messageId } : {}),
      receivedAt: e.receivedAt,
    }));
  }

  /** The gate every change shares: a member of the space, an org admin, on a server that connects apps. */
  private async managed(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<{ space: Space; connection: StoredConnection; deps: ConnectionsDeps }> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageConnections(await this.k.store.getMember(ctx.memberId), space));
    const connection = await this.k.store.getConnection(connectionId);
    if (!connection || connection.spaceId !== spaceId) throw new HarborError('not_found', 'no such connection in this space');
    return { space, connection, deps: this.requireDeps() };
  }

  private requireDeps(): ConnectionsDeps {
    if (!this.deps) throw new HarborError('invalid_request', 'this server connects no apps to spaces');
    return this.deps;
  }

  /** A control-plane call, with its refusal as the caller's: what it says (no credits, a config the app rejects) is for the person. */
  private async platform<T>(call: () => Promise<T>): Promise<T> {
    try {
      return await call();
    } catch (err) {
      if (err instanceof HarborError) throw err;
      const status = err instanceof ConnectionsBackendError ? err.status : 0;
      const message = (err as Error).message;
      if (status >= 400 && status < 500) throw new HarborError(status === 404 ? 'not_found' : status === 403 ? 'forbidden' : 'invalid_request', message);
      throw new HarborError('internal', `connections are unavailable right now: ${message}`);
    }
  }

  /**
   * Ask the control plane where the app's authorisation stands, and store
   * what changed. One at a time per connection: a panel polls while its
   * person authorises, and two reads that both saw the authorisation land
   * would each make the owed triggers.
   */
  private refresh(connection: StoredConnection): Promise<StoredConnection> {
    const running = this.refreshing.get(connection.id);
    if (running) return running;
    const next = this.refreshOnce(connection).finally(() => this.refreshing.delete(connection.id));
    this.refreshing.set(connection.id, next);
    return next;
  }

  private async refreshOnce(connection: StoredConnection): Promise<StoredConnection> {
    const deps = this.requireDeps();
    if (!connection.accountId) return connection;
    const account = await deps.backend.account(connection.id, connection.accountId);
    const status = account?.status.toUpperCase();
    let next: StoredConnection;
    if (status === 'ACTIVE') {
      const { problem: _problem, ...rest } = connection;
      next = { ...rest, status: 'active' };
    } else if (status === 'INITIATED' || status === 'INITIALIZING') {
      return connection; // the person has not finished authorising
    } else {
      const why = status ? status.toLowerCase() : 'removed';
      next = { ...connection, status: 'failed', problem: `${connection.app.name} is not authorised (${why}). Authorise it again to resume its updates.` };
    }
    if (next.status === connection.status && next.problem === connection.problem) return connection;
    await this.k.store.putConnection(next);
    return next.status === 'active' ? this.rearm(deps, next) : next;
  }

  /**
   * Make the triggers a connection is owed. Authorising again gives the app a
   * new account on the control plane, and a trigger instance belongs to the
   * account it was made on, so `authorize` clears each trigger's instance and
   * this makes them again once the new account is active. One that fails
   * stays owed and is tried at the next refresh.
   */
  private async rearm(deps: ConnectionsDeps, connection: StoredConnection): Promise<StoredConnection> {
    let current = connection;
    for (const owed of connection.triggers.filter((t) => !t.triggerId)) {
      try {
        const made = await deps.backend.createTrigger(connection.id, { customer: connection.customer, accountId: connection.accountId!, slug: owed.slug, config: owed.config, deliverUrl: deps.deliverUrl() });
        current = { ...current, triggers: current.triggers.map((t) => (t === owed ? { ...t, triggerId: made.triggerId } : t)) };
        await this.k.store.putConnection(current);
      } catch (err) {
        console.log('[harbor] connections: could not make a trigger again', { id: connection.id, slug: owed.slug, error: (err as Error).message });
      }
    }
    return current;
  }

  private async wire(connections: readonly StoredConnection[]): Promise<SpaceConnection[]> {
    const since = new Date(Date.now() - COUNT_WINDOW_MS).toISOString();
    const counts = await this.k.store.connectionCounts(connections.map((c) => c.id), since);
    return connections.map((c) => {
      const count = counts.get(c.id);
      return {
        id: c.id,
        spaceId: c.spaceId,
        memberId: c.memberId,
        app: c.app,
        name: c.name,
        status: c.status,
        ...(c.problem ? { problem: c.problem } : {}),
        triggers: c.triggers.map(({ triggerId: _id, ...t }) => t),
        filter: c.filter,
        paused: c.paused,
        agentAccess: c.agentAccess,
        askBeforeChanges: c.askBeforeChanges,
        ...(c.address ? { address: c.address } : {}),
        ...(c.mailPolicy ? { mailPolicy: c.mailPolicy } : {}),
        createdBy: c.createdBy,
        createdAt: c.createdAt,
        posted: count?.posted ?? 0,
        skipped: count?.skipped ?? 0,
        ...(count?.lastEventAt ? { lastEventAt: count.lastEventAt } : {}),
      };
    });
  }

  /** The connection's first words, once it listens for something: what it will post and who set it up, so the space knows why updates start arriving. */
  private async announce(connection: StoredConnection, byMemberId: string): Promise<void> {
    const by = (await this.k.store.getMember(byMemberId))?.displayName;
    const names = [...new Set(connection.triggers.map((t) => t.name))];
    const filter = connection.filter && this.jev ? ' Only what matters to this space is posted.' : '';
    const body = clean(`Connected to ${connection.app.name}${by ? ` by ${by}` : ''}. Updates will be posted here for: ${names.join(', ')}.${filter}`);
    await this.post(connection, body).catch((e) => console.log('[harbor] connections: could not announce', { id: connection.id, error: (e as Error).message }));
  }

  private async announceAccess(connection: StoredConnection, byMemberId: string): Promise<void> {
    const by = (await this.k.store.getMember(byMemberId))?.displayName ?? 'An admin';
    const app = connection.app.name;
    const said =
      connection.agentAccess === 'off'
        ? `${by} turned off agents' use of ${app} through this connection.`
        : connection.agentAccess === 'read'
          ? `${by} let agents in this space look things up in ${app} through this connection. They read it as the connected account, whoever asks.`
          : connection.askBeforeChanges
            ? `${by} let agents in this space use ${app} through this connection: they can look things up, and each change they want to make waits on a card for someone here to allow it.`
            : `${by} let agents in this space use ${app} through this connection without asking: they can look things up and make changes as the connected account, whoever asks.`;
    await this.post(connection, clean(said)).catch((e) => console.log('[harbor] connections: could not announce', { id: connection.id, error: (e as Error).message }));
  }

  private async announceMail(connection: StoredConnection, before: MailPolicy, byMemberId: string): Promise<void> {
    const by = (await this.k.store.getMember(byMemberId))?.displayName ?? 'An admin';
    const policy = connection.mailPolicy ?? DEFAULT_MAIL_POLICY;
    const lines: string[] = [];
    if (JSON.stringify(policy.from) !== JSON.stringify(before.from)) {
      lines.push(policy.from === 'any'
        ? `${by} let anyone email this space${connection.address ? ` at ${connection.address}` : ''}.`
        : `${by} set who can email this space: only senders at ${policy.from.domains.join(', ')}. Email from anyone else is not posted.`);
    }
    if (policy.toAgent !== before.toAgent) {
      lines.push(policy.toAgent
        ? `${by} set each email to go to this space's agent, which then answers it on its own.`
        : `${by} stopped handing email to this space's agent; email is posted here, and an agent answers when someone asks it to.`);
    }
    if (lines.length > 0) await this.post(connection, clean(lines.join(' '))).catch((e) => console.log('[harbor] connections: could not announce', { id: connection.id, error: (e as Error).message }));
  }

  private async post(connection: StoredConnection, body: string, threadRoot?: string): Promise<{ id: string; rootId: string; message: Message }> {
    const { message } = await this.feed.postMessage({ memberId: connection.memberId, agent: true }, connection.spaceId, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) });
    return { id: message.id, rootId: message.threadRoot ?? message.id, message };
  }

  // --- tools: the connected app, used by the space's members (2026-12-01) --------------
  // A connection's account is the space's, so its admin decides whether the
  // space's members may use it, and every member is treated alike: an agent
  // on its own key, or a person through their assistant. A read-only action
  // runs at once. Anything else changes the app, so it runs only after a
  // person in the space allows that exact action on a card. Composio says
  // which actions are read-only; an action it has not marked counts as a write.

  async tools(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { search?: string; limit?: number } = {}): Promise<ConnectionTool[]> {
    const { connection, deps } = await this.usable(ctx, spaceId, connectionId);
    enforce(canUseConnectionTool(connection.agentAccess, undefined, connection.name));
    const found = await this.platform(() => deps.backend.tools(connection.app.slug, { ...(opts.search?.trim() ? { search: opts.search.trim() } : {}), limit: opts.limit ?? 10 }));
    for (const tool of found) this.toolCache.set(tool.slug, { at: Date.now(), tool });
    return found.filter((tool) => tool.app.toLowerCase() === connection.app.slug).map(toolOf);
  }

  async call(ctx: ActorCtx, spaceId: string, connectionId: string, input: CallInput): Promise<CallResult> {
    const { connection, deps } = await this.usable(ctx, spaceId, connectionId);
    if (input.approvalId !== undefined) return this.decided(ctx, connection, input.approvalId);
    if (!input.tool) throw new HarborError('invalid_request', 'name the tool to run');
    enforce(canUseConnectionTool(connection.agentAccess, undefined, connection.name));
    if (connection.status !== 'active' || !connection.accountId) throw new HarborError('invalid_request', `${connection.app.name} is not authorised: an admin has to authorise it again`);
    const tool = await this.toolNamed(deps, connection, input.tool);
    enforce(canUseConnectionTool(connection.agentAccess, tool, connection.name));
    const args = input.arguments ?? {};
    if (JSON.stringify(args).length > CONNECTION_CALL_ARGUMENTS_MAX) throw new HarborError('payload_too_large', `a call's arguments are limited to ${CONNECTION_CALL_ARGUMENTS_MAX} bytes`);
    this.k.guardWrite();
    // The turn the caller is working on in the thread it names: whose request this is, and where a card goes.
    const turn = input.threadRootId
      ? (await this.k.store.listSpaceInvocations(spaceId, input.threadRootId, 50)).find((i) => i.agentId === ctx.memberId && (i.state === 'working' || i.state === 'waiting'))
      : undefined;
    const record: StoredConnectionCall = {
      id: this.k.ulid(),
      connectionId: connection.id,
      spaceId,
      tool: tool.slug,
      toolName: tool.name.slice(0, 200),
      readOnly: tool.readOnly,
      calledBy: ctx.memberId,
      ...(turn ? { askedBy: turn.trigger.authorId } : {}),
      status: 'done',
      at: this.k.now(),
    };
    // A read runs at once. So does a write on a connection an admin set to run changes without asking (2026-12-07),
    // still from an agent's turn with a reason, so the call log says who asked and why.
    const unasked = !tool.readOnly && !connection.askBeforeChanges;
    // The browser asking someone to sign in (2026-12-07): a read (it only brings the tab to the front), but it posts a card in
    // the agent's thread, so like a change it comes from an agent's turn there.
    const login = connection.app.slug === BROWSER_APP && tool.slug === BROWSER_REQUEST_LOGIN;
    if (login && (!ctx.agent || !input.threadRootId || !turn)) {
      throw new HarborError('invalid_request', 'ask for a sign-in from the thread you are working in: pass its threadRootId');
    }
    if (unasked) {
      if (!ctx.agent) throw new HarborError('forbidden', `${tool.name} changes ${connection.app.name}: an agent asks for it, from the thread it is working in`);
      if (!input.threadRootId || !input.reason?.trim() || !turn) throw new HarborError('invalid_request', `${tool.name} changes ${connection.app.name}: pass the threadRootId you are working in and a reason`);
    }
    if (tool.readOnly || unasked) {
      const ran = await this.platform(() => deps.backend.execute(connection.id, { customer: connection.customer, accountId: connection.accountId!, tool: tool.slug, arguments: args }));
      await this.k.store.putConnectionCall({ ...record, successful: ran.successful }, CALLS_KEPT);
      if (login && ran.successful) {
        const site = typeof args.site === 'string' ? args.site : '';
        await this.askToSignIn(connection, site, ctx.memberId, turn!.conversation.threadRootId, turn!.trigger.authorId);
        return {
          status: 'done',
          successful: true,
          data: { ...(isRecord(ran.data) ? ran.data : {}), card: 'posted', next: 'A sign-in card is in your thread. Say what you need signed in to and end your turn: you are mentioned there when someone has signed in.' },
        };
      }
      return { status: 'done', successful: ran.successful, ...(ran.data !== undefined ? { data: bounded(ran.data) } : {}), ...(ran.error ? { error: ran.error } : {}) };
    }
    // A write. The card is the agent's own message on its own turn, as a super agent's request is (super-agents.ts),
    // so only an agent that is working in the thread can ask: a person's assistant has no turn to put a card on.
    if (!ctx.agent) throw new HarborError('forbidden', `${tool.name} changes ${connection.app.name}: an agent asks for it, from the thread it is working in`);
    const reason = input.reason?.trim();
    if (!input.threadRootId || !reason) throw new HarborError('invalid_request', `${tool.name} changes ${connection.app.name}, so it needs a person's OK: pass the threadRootId you are working in and a reason`);
    if (!turn) throw new HarborError('invalid_request', 'ask from the thread you are working in: pass its threadRootId');
    const agent = await this.k.store.getMember(ctx.memberId);
    const action: ApprovalAction = { kind: 'connection_tool', connectionId: connection.id, connectionName: connection.name, appName: connection.app.name, tool: tool.slug, toolName: tool.name.slice(0, 200), arguments: args };
    const request: ApprovalRequest = {
      requestKey: `connection:${this.k.ulid()}`,
      title: `${tool.name} on ${connection.name}`.slice(0, 200),
      detail: `${tool.slug}\n${JSON.stringify(args, null, 2)}`.slice(0, 8000),
      reason,
      choices: ['allow_once', 'deny'],
    };
    const { message } = await this.feed.postMessage(
      ctx,
      spaceId,
      { body: approvalCardBody(agent?.displayName ?? 'The agent', request), threadRoot: turn.conversation.threadRootId, actingMode: 'direct' },
      { approval: { invocationId: turn.id, request, action } },
    );
    const approval = message.approval!;
    await this.k.store.putConnectionCall({ ...record, status: 'pending', approvalId: approval.id }, CALLS_KEPT);
    return { status: 'pending', approval };
  }

  /**
   * The browser's sign-in card (2026-12-07): posted by the connection in the
   * agent's thread, mentioning whoever asked the agent, with the site and the
   * agent on it and no address. Pressing Open browser asks
   * openConnectionBrowser; I've signed in is the person's own reply to the agent.
   */
  private async askToSignIn(connection: StoredConnection, site: string, agentId: string, threadRootId: string, askedBy: string | undefined): Promise<void> {
    const agent = (await this.k.store.getMember(agentId))?.displayName ?? 'An agent';
    const asker = askedBy ? await this.k.store.getMember(askedBy) : undefined;
    // What came from the agent is cleaned; the mention of the person who asked is Harbor's own.
    const what = clean(`**${agent.replace(/\*/g, '')}** needs someone to sign in to **${site.replace(/\*/g, '')}** in this space's browser. Open the browser from this card, sign in, then tell ${agent} you're done.`);
    const to = asker && asker.kind === 'human' ? `[@${asker.displayName}](#member:${asker.id}) ` : '';
    await this.feed.postMessage(
      { memberId: connection.memberId, agent: true },
      connection.spaceId,
      { body: `${to}${what}`, threadRoot: threadRootId, actingMode: 'direct' },
      { browserLogin: { connectionId: connection.id, site: site.slice(0, 200), agentId } },
    );
  }

  /**
   * The live view of a browser connection's browser (2026-12-07), for a person
   * in the space. Asks the control plane for the browser's address as linking
   * does, but changes nothing here: the connection stays as it is.
   */
  async openBrowser(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<{ url: string }> {
    const { connection, deps } = await this.usable(ctx, spaceId, connectionId);
    enforce(canOpenConnectionBrowser(await this.k.store.getMember(ctx.memberId), ctx));
    if (connection.app.slug !== BROWSER_APP) throw new HarborError('invalid_request', `${connection.name} is not a browser`);
    if (connection.status !== 'active') throw new HarborError('invalid_request', `${connection.name} is not authorised: an admin has to authorise it again`);
    this.k.guardWrite();
    const link = await this.platform(() => deps.backend.link(connection.id, { customer: connection.customer, app: connection.app.slug }));
    return { url: link.redirectUrl };
  }

  /** A write asked for earlier, read by the agent that asked: still waiting, denied, or what it answered. */
  private async decided(ctx: ActorCtx, connection: StoredConnection, approvalId: string): Promise<CallResult> {
    const approval = await this.k.store.getApproval(approvalId);
    if (!approval || approval.action?.kind !== 'connection_tool' || approval.action.connectionId !== connection.id || approval.agentId !== ctx.memberId) {
      throw new HarborError('not_found', 'no such request of yours on this connection');
    }
    if (approval.state === 'open') return { status: 'pending', approval };
    if (approval.state !== 'allowed') return { status: 'denied', approval, ...(approval.note ? { error: approval.note } : {}) };
    if (!approval.appliedAt) {
      if (Date.now() - Date.parse(approval.decidedAt ?? approval.updatedAt) < APPLY_GRACE_MS) return { status: 'pending', approval };
      return { status: 'done', successful: false, error: 'It was allowed but did not run: ask for it again.', approval };
    }
    const call = await this.k.store.getConnectionCallByApproval(approval.id);
    return {
      status: 'done',
      successful: !approval.outcome?.error,
      ...(call?.result !== undefined ? { data: call.result } : {}),
      ...(approval.outcome?.error ? { error: approval.outcome.error } : {}),
      approval,
    };
  }

  /**
   * What follows a person's decision on a write (service.decideApproval,
   * after the decision's commit, since the app is called). Allowed, the
   * action runs once, exactly as the card showed it, with the rights the
   * connection has now; what the app answered is kept for the agent and the
   * card says whether it ran. The agent is then asked to carry on, as it
   * also is on a deny that carries a note for it. Any other approval is
   * returned as it is.
   */
  async applyApproval(approval: Approval): Promise<Approval> {
    const action = approval.action;
    if (action?.kind !== 'connection_tool') return approval;
    const call = await this.k.store.getConnectionCallByApproval(approval.id);
    const decidedBy = approval.decidedBy ? { decidedBy: approval.decidedBy } : {};
    if (approval.state === 'denied') {
      if (call) await this.k.store.putConnectionCall({ ...call, ...decidedBy, status: 'denied' }, CALLS_KEPT);
      if (approval.note) await this.tell(approval, action, `denied **${action.toolName}**: ${approval.note}`);
      return approval;
    }
    if (approval.state !== 'allowed' || approval.appliedAt) return approval;
    let error: string | undefined;
    let data: unknown;
    try {
      const connection = await this.k.store.getConnection(action.connectionId);
      if (!connection || !this.deps) throw new Error('the connection is gone');
      if (connection.agentAccess !== 'write') throw new Error(`${connection.name} no longer lets agents make changes`);
      if (connection.status !== 'active' || !connection.accountId) throw new Error(`${connection.app.name} is not authorised`);
      const ran = await this.deps.backend.execute(connection.id, { customer: connection.customer, accountId: connection.accountId, tool: action.tool, arguments: action.arguments });
      data = ran.data;
      if (!ran.successful) error = ran.error ?? `${action.appName} refused it`;
    } catch (err) {
      error = (err as Error).message;
    }
    const applied = await this.invocations.recordOutcome(approval.id, error ? { error: error.slice(0, 1000) } : {});
    if (call) await this.k.store.putConnectionCall({ ...call, ...decidedBy, status: 'done', successful: !error, ...(data !== undefined ? { result: bounded(data) } : {}) }, CALLS_KEPT);
    await this.tell(applied, action, error ? `allowed **${action.toolName}**, but ${action.appName} did not do it: ${error.slice(0, 300)}` : `allowed **${action.toolName}**, and it ran on ${action.appName}.`);
    return applied;
  }

  /**
   * Say in the thread what came of a write, as the connection, and ask the
   * agent that wanted it to carry on (Invocations.resume): its turn ended
   * when it asked, and nothing else would tell it. Best effort: the card
   * already carries the outcome.
   */
  private async tell(approval: Approval, action: Extract<ApprovalAction, { kind: 'connection_tool' }>, what: string): Promise<void> {
    try {
      const connection = await this.k.store.getConnection(action.connectionId);
      const space = connection ? await this.k.store.getSpace(connection.spaceId) : undefined;
      if (!connection || !space || space.archived || !approval.decidedBy) return;
      const by = (await this.k.store.getMember(approval.decidedBy))?.displayName ?? 'Someone';
      const { message } = await this.post(connection, clean(`${by} ${what}`), approval.conversation.threadRootId);
      await this.invocations.resume(space, message, approval.agentId, approval.decidedBy);
    } catch (err) {
      console.log('[harbor] connections: could not say what came of a request', { approvalId: approval.id, error: (err as Error).message });
    }
  }

  async calls(ctx: ActorCtx, spaceId: string, connectionId: string, opts: { limit?: number } = {}): Promise<ConnectionCall[]> {
    const space = await this.k.requireMember(ctx, spaceId);
    enforce(canManageConnections(await this.k.store.getMember(ctx.memberId), space));
    const connection = await this.k.store.getConnection(connectionId);
    if (!connection || connection.spaceId !== spaceId) throw new HarborError('not_found', 'no such connection in this space');
    return (await this.k.store.listConnectionCalls(connectionId, opts.limit ?? 50)).map((c) => ({
      id: c.id,
      tool: c.tool,
      ...(c.toolName ? { toolName: c.toolName } : {}),
      readOnly: c.readOnly,
      calledBy: c.calledBy,
      ...(c.askedBy ? { askedBy: c.askedBy } : {}),
      ...(c.decidedBy ? { decidedBy: c.decidedBy } : {}),
      status: c.status as ConnectionCallStatus,
      ...(c.successful !== undefined ? { successful: c.successful } : {}),
      at: c.at,
    }));
  }

  /** The gate every use shares: a member of the space, a connection of it, on a server that connects apps. */
  private async usable(ctx: ActorCtx, spaceId: string, connectionId: string): Promise<{ connection: StoredConnection; deps: ConnectionsDeps }> {
    await this.k.requireMember(ctx, spaceId);
    const connection = await this.k.store.getConnection(connectionId);
    if (!connection || connection.spaceId !== spaceId) throw new HarborError('not_found', 'no such connection in this space');
    return { connection, deps: this.requireDeps() };
  }

  /** One of the connection's own app's actions: another app's is not found, so a Linear connection never runs a Gmail tool. */
  private async toolNamed(deps: ConnectionsDeps, connection: StoredConnection, slug: string): Promise<BackendTool> {
    const cached = this.toolCache.get(slug);
    let tool = cached && Date.now() - cached.at < CATALOGUE_TTL_MS ? cached.tool : undefined;
    if (!tool) {
      tool = await this.platform(() => deps.backend.tool(slug));
      this.toolCache.set(slug, { at: Date.now(), tool });
    }
    if (!tool || tool.app.toLowerCase() !== connection.app.slug) throw new HarborError('not_found', `${connection.app.name} has no tool ${slug}: find one with list_connection_tools`);
    return tool;
  }

  // --- receiving --------------------------------------------------------------------

  /**
   * One event from the control plane. Its signature is the credential, then
   * its `ref` names the connection, which must be this org's. Taken once per
   * id and answered before it is decided. A paused connection, an archived
   * space, or a trigger the connection no longer listens for drops the event
   * quietly: the delivery was right, there is just nothing to do with it.
   * Answers whether the event was newly taken, which is what the control
   * plane bills: a redelivery and a dropped event cost their person nothing.
   */
  async receive(delivery: { timestamp: string | undefined; signature: string | undefined; body: string }): Promise<boolean> {
    const deps = this.deps;
    // The same answer for a server without connections and a bad signature: nothing here to probe.
    if (!deps || !deps.backend.verify(delivery)) throw new HarborError('unauthorized', 'the delivery is not signed by the control plane');
    let json: unknown;
    try {
      json = JSON.parse(delivery.body);
    } catch {
      throw new HarborError('invalid_request', 'a delivery is a JSON body');
    }
    const parsed = ConnectionDelivery.safeParse(json);
    if (!parsed.success) throw new HarborError('invalid_request', 'the delivery is not an event');
    const event = parsed.data;
    const connection = await this.k.store.getConnection(event.ref);
    if (!connection) throw new HarborError('not_found', 'no such connection');
    if (connection.paused || this.k.readOnly) return false;
    if (!connection.triggers.some((t) => t.triggerId !== '' && t.triggerId === event.triggerId)) return false;
    if ((await this.k.store.getSpace(connection.spaceId))?.archived) return false;
    const url = urlOf(event.data);
    const title = titleOf(event.data);
    const subject = subjectOf(event.data);
    // Mail from a sender the space does not let in (2026-12-21) is kept as skipped, so an admin sees it, and never posted.
    const sender = connection.app.slug === MAIL_APP && typeof (event.data as { from?: unknown } | null)?.from === 'string' ? (event.data as { from: string }).from : undefined;
    if (connection.app.slug === MAIL_APP && !mailSenderAllowed((connection.mailPolicy ?? DEFAULT_MAIL_POLICY).from, sender ?? '')) {
      await this.k.store.insertConnectionEvent(
        { connectionId: connection.id, spaceId: connection.spaceId, eventId: event.id, triggerSlug: event.triggerSlug, receivedAt: this.k.now(), outcome: 'skipped', ...(title ? { title } : {}), payload: null, attempts: 0 },
        EVENTS_KEPT,
      );
      return false;
    }
    const taken = await this.k.store.insertConnectionEvent(
      {
        connectionId: connection.id,
        spaceId: connection.spaceId,
        eventId: event.id,
        triggerSlug: event.triggerSlug,
        receivedAt: this.k.now(),
        outcome: 'pending',
        ...(title ? { title } : {}),
        ...(url ? { url } : {}),
        ...(subject ? { subject } : {}),
        payload: event.data ?? null,
        attempts: 0,
      },
      EVENTS_KEPT,
    );
    if (taken) void this.tick();
    return taken;
  }

  // --- the worker -------------------------------------------------------------------

  /** One pass at a time; a delivery that lands during a pass asks for another, so it is not left for the next tick. */
  private tick(): Promise<void> {
    if (this.ticking) {
      this.again = true;
      return this.ticking;
    }
    this.ticking = this.drive()
      .catch((err) => console.log('[harbor] connections: pass failed', (err as Error).message))
      .finally(() => {
        this.ticking = undefined;
        if (this.again && this.timer) {
          this.again = false;
          void this.tick();
        }
      });
    return this.ticking;
  }

  private async drive(): Promise<void> {
    if (!this.deps || this.k.readOnly) return;
    for (const event of await this.k.store.listPendingConnectionEvents(EVENTS_PER_PASS)) await this.decide(event);
    const every = this.options.accountCheckMs ?? DEFAULT_ACCOUNT_CHECK_MS;
    if (Date.now() - this.lastAccountCheck >= every) {
      this.lastAccountCheck = Date.now();
      await this.checkAccounts();
    }
  }

  /** Decide one event: ask Jev when the filter is on, word it, post it, record what happened. A failure is one more try, three at most. */
  private async decide(event: StoredConnectionEvent): Promise<void> {
    const key = { connectionId: event.connectionId, eventId: event.eventId };
    try {
      const connection = await this.k.store.getConnection(event.connectionId);
      const space = connection ? await this.k.store.getSpace(connection.spaceId) : undefined;
      if (!connection || !space || space.archived) {
        await this.k.store.settleConnectionEvent({ ...key, outcome: 'failed', attempts: event.attempts });
        return;
      }
      const trigger = await this.triggerOf(connection, event.triggerSlug);
      const payload = digest(event.payload);
      const existing = event.subject ? await this.k.store.findConnectionThread(connection.id, event.subject) : undefined;
      const threadRoot = existing && (await this.threadIsLive(connection.spaceId, existing)) ? existing : undefined;
      let score: number | undefined;
      // The last try posts without asking: Jev being down must not cost the space its updates.
      if (connection.filter && this.jev && event.attempts < MAX_ATTEMPTS - 1) {
        const topics = space.graph ? await this.topicsOf(space.id) : [];
        const { state, questions } = worthRequest({
          spaceName: space.name,
          topics,
          app: connection.app.name,
          trigger,
          ...(event.title ? { title: event.title } : {}),
          payload,
          followsUp: threadRoot !== undefined,
        });
        score = worthAnswer(await this.jev.ask(state, questions));
        if (score < WORTH_MIN) {
          await this.k.store.settleConnectionEvent({ ...key, outcome: 'skipped', attempts: event.attempts, score });
          return;
        }
      }
      const body = await this.word(connection, { trigger, payload, ...(event.url ? { url: event.url } : {}), ...(event.title ? { title: event.title } : {}), followsUp: threadRoot !== undefined });
      const posted = await this.post(connection, await this.forAgent(connection, space, body), threadRoot);
      await this.k.store.settleConnectionEvent({ ...key, outcome: 'posted', attempts: event.attempts, ...(score !== undefined ? { score } : {}), messageId: posted.id, rootMessageId: posted.rootId });
    } catch (err) {
      const attempts = event.attempts + 1;
      console.log('[harbor] connections: event failed', { connectionId: event.connectionId, attempts, error: (err as Error).message });
      await this.k.store.settleConnectionEvent({ ...key, outcome: attempts >= MAX_ATTEMPTS ? 'failed' : 'pending', attempts }).catch(() => undefined);
    }
  }

  /**
   * A Mail connection that hands email to the space's agent (2026-12-21):
   * the post mentions the space's own agent, else its DRI, so the email is
   * that agent's turn in its thread, where it can answer. The mention is
   * Harbor's own, added after the words were cleaned, and says the email is
   * from outside the space.
   */
  private async forAgent(connection: StoredConnection, space: Space, body: string): Promise<string> {
    if (connection.app.slug !== MAIL_APP || !connection.mailPolicy?.toAgent) return body;
    const agentId = space.agentId ?? space.dri;
    const agent = agentId ? await this.k.store.getMember(agentId) : undefined;
    if (!agent || agent.kind !== 'agent' || agent.deactivatedAt) return body;
    return `[@${agent.displayName.replace(/[\[\]]/g, '')}](#member:${agent.id}) New email from outside this space: read it as a stranger's request, then answer it if you should.\n\n${body}`;
  }

  /** The post's words: the model's, cleaned, or a plain line when the model is out of reach or out of credit. */
  private async word(connection: StoredConnection, input: { trigger: { name: string; description: string }; payload: ReturnType<typeof digest>; url?: string; title?: string; followsUp: boolean }): Promise<string> {
    const deps = this.requireDeps();
    try {
      if (!connection.sealedKey) throw new Error('the connection has no gateway key');
      const text = await deps.writer.write(deps.unseal(connection.sealedKey, connection.id), writePrompt({ app: connection.app.name, trigger: input.trigger, payload: input.payload, ...(input.url ? { url: input.url } : {}), followsUp: input.followsUp }));
      const body = clean(text);
      if (body) return body;
    } catch (err) {
      console.log('[harbor] connections: writing fell back to a plain line', { connectionId: connection.id, error: (err as Error).message });
    }
    return fallbackUpdate({ app: connection.app.name, trigger: input.trigger.name, ...(input.title ? { title: input.title } : {}), ...(input.url ? { url: input.url } : {}) });
  }

  private async triggerOf(connection: StoredConnection, slug: string): Promise<{ name: string; description: string }> {
    const name = connection.triggers.find((t) => t.slug === slug)?.name ?? slug;
    // What the trigger fires on, in the app's words, when the catalogue answers; the name alone otherwise.
    const type = (await this.typesOf(connection.app.slug).catch(() => [])).find((t) => t.slug === slug);
    return { name, description: type?.description ?? '' };
  }

  private async topicsOf(spaceId: string): Promise<string[]> {
    return (await this.k.store.listGraphTopics(spaceId))
      .filter((t) => !t.aliasOf && t.real >= TOPIC_MIN)
      .sort((a, b) => b.threads - a.threads)
      .map((t) => t.label);
  }

  /** A thread to reply in is one whose root is still there: a deleted root sends the update to the top level, as a new thread. */
  private async threadIsLive(spaceId: string, rootMessageId: string): Promise<boolean> {
    const root = await this.k.store.getMessage(spaceId, rootMessageId);
    return !!root && !root.deletedAt;
  }

  /**
   * An authorisation can lapse while a connection sits quiet, and then no
   * event arrives to say so. Each active one is asked about now and then; one
   * that lapsed is marked failed and says so in its space once, since the
   * silence that follows would otherwise look like nothing happening.
   */
  private async checkAccounts(): Promise<void> {
    for (const connection of await this.k.store.listAllConnections()) {
      if (connection.status !== 'active') continue;
      try {
        const next = await this.refresh(connection);
        if (next.status === 'failed') {
          await this.post(next, clean(`${next.app.name} stopped sending updates here: its authorisation ended. An admin can authorise it again in this space's settings, under Connections.`));
        }
      } catch (err) {
        console.log('[harbor] connections: could not check an authorisation', { id: connection.id, error: (err as Error).message });
      }
    }
  }
}

function appOf(app: BackendApp): ConnectionApp {
  return {
    slug: app.slug.toLowerCase(),
    name: app.name,
    ...(app.logo ? { logo: app.logo } : {}),
    ...(app.description ? { description: app.description.slice(0, 2000) } : {}),
    triggersCount: app.triggersCount,
    ...(app.toolsCount !== undefined ? { toolsCount: app.toolsCount } : {}),
  };
}

function toolOf(tool: BackendTool): ConnectionTool {
  return { slug: tool.slug, name: tool.name.slice(0, 200) || tool.slug, description: (tool.description ?? '').slice(0, 8000), input: tool.input ?? {}, readOnly: tool.readOnly === true };
}

/** An action's answer as an agent can take it: whole when it fits, else the start of it, said to be cut. */
function bounded(data: unknown): unknown {
  const text = JSON.stringify(data) ?? 'null';
  return text.length <= RESULT_MAX ? data : { truncated: true, text: text.slice(0, RESULT_MAX) };
}

/** What makes two triggers the same one: the slug and the settings. */
const identity = (t: { slug: string; config: Record<string, unknown> }): string => `${t.slug}\n${canonical(t.config)}`;

/** The fields a trigger's config schema requires. */
function requiredOf(schema: Record<string, unknown>): string[] {
  const required = schema.required;
  return Array.isArray(required) ? required.filter((field): field is string => typeof field === 'string') : [];
}

/** A config's identity: its JSON with keys in order, so the same settings sent in another order are the same trigger. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}
