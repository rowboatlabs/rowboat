import type { ActivityKind, ActivityPage, App, AppDataEntry, AppDataScope, AppPatch, AppVersion, NewApp, LinkPreview, Reporting, ThreadListing } from '@rowboat/spaces-protocol';
import {
  routes,
  type AcceptInviteResult,
  type Asset,
  type BlobInfo,
  type ChangeSet,
  type CreateAsset,
  type CreateAssetResult,
  type DeleteAssetResult,
  type CreateInviteResult,
  type AgentKey,
  type AgentCredential,
  type AgentHook,
  type AgentSignal,
  type AgentHosting,
  type HostingEnvVar,
  HostingSpend,
  HostingUsage,
  HostingSize,
  LlmProvider,
  type HostingConsole,
  type HostingDeviceSignIn,
  type HostingExecution,
  type HostingFileEntry,
  type HostingLogLine,
  type HostingMachine,
  type HostingPowerAction,
  type HostingSkill,
  type HostingTrigger,
  type AgentKeySecret,
  type AgentListing,
  type ConnectorCapabilities,
  type Approval,
  type Invocation,
  type InvocationOptionValues,
  type InvocationUpdate,
  type ApprovalRequest,
  type ApprovalClose,
  type InvitePolicy,
  type Member,
  type SuperAgent,
  type PlatformInstance,
  type MemberRole,
  type OrgModel,
  type OrgModelKey,
  type OrgSettings,
  type Membership,
  type StreamEvent,
  type Message,
  type MoveAssetResult,
  type ProposeChange,
  type ProposeChangeResult,
  type ReadAssetResult,
  type ResolveInviteResult,
  type RestoreAssetResult,
  type Routes,
  type CalendarEntry,
  type CalendarEntryPatch,
  type CalendarOccurrence,
  type NewCalendarEntry,
  type Chart,
  type ChartOp,
  type ChartProposal,
  type ProposeChart,
  type NewTask,
  type Task,
  type TaskPatch,
  type TaskRefInfo,
  type TaskStatus,
  type SearchKind,
  type SearchResults,
  type Space,
  type SpaceGraph,
  type SpaceTeam,
  type SpaceConnection,
  type ConnectionApp,
  type ConnectionTriggerType,
  type ConnectionTriggerInput,
  type ConnectionEvent,
  type ConnectionEventOutcome,
  type ConnectionAgentAccess,
  type ConnectionTool,
  type ConnectionCall,
  type SlackChannel,
  type SlackMirror,
  type SlackStatus,
  type Topic,
  type TopicListing,
  type UnreadSnapshot,
  type UpdateProfile,
} from '@rowboat/spaces-protocol';
import type { z } from 'zod';

// Typed client for one org's render face. Thin by design: every method is one
// route from the protocol's api.ts, request/response validated with the
// contract schemas — the same drift tripwire the stub server runs, from the
// other side of the wire.
//
// One client for every app that speaks to Harbor: the desktop's core and the
// phone, which kept its own copy until 2026-10-09, and a browser next (the
// Spaces web-app plan). So it uses only what all of them have — fetch,
// WebSocket, WebCrypto — and React Native, which lacks WebCrypto, passes its
// own sha256Hex.

export interface SpacesApiError {
  code: string;
  message: string;
  retryable: boolean;
}

/**
 * The shortest honest description of why the socket never answered: the
 * errno when there is one (undici nests it — sometimes an AggregateError over
 * ::1 and 127.0.0.1 — under `cause`), else the deepest message we can find.
 */
function describeTransportFailure(err: unknown): string {
  let cur: unknown = err;
  for (let depth = 0; cur instanceof Error && depth < 4; depth++) {
    const code = (cur as { code?: unknown }).code;
    if (typeof code === 'string' && code.length > 0) return code;
    if (cur instanceof AggregateError && cur.errors.length > 0) {
      cur = cur.errors[0];
      continue;
    }
    if (cur.cause === undefined) break;
    cur = cur.cause;
  }
  if (cur instanceof Error && cur.message) return cur.message;
  return err instanceof Error ? err.message : String(err);
}

export class SpacesRequestError extends Error {
  readonly status: number;
  readonly code: string;
  readonly retryable: boolean;

  constructor(status: number, body: SpacesApiError) {
    super(body.message);
    this.name = 'SpacesRequestError';
    this.status = status;
    this.code = body.code;
    this.retryable = body.retryable;
  }
}

/**
 * A live token source. `forceRefresh` is the 401 path: the token we just used
 * was rejected, get a genuinely new one (orgs.ts refreshes + persists).
 */
export type SpacesTokenProvider = (opts?: { forceRefresh?: boolean }) => Promise<string>;

/**
 * The web app's credential (2026-10-12): Harbor's session cookie, which the
 * host keeps holding a live token (CONTRACT.md: createSession). Requests go
 * with credentials and no bearer; a 401 asks the host for a fresh cookie once.
 */
export interface SpacesSessionCookie {
  readonly session: 'cookie';
  ensure(opts?: { forceRefresh?: boolean }): Promise<void>;
}

export function isSessionCookie(credential: unknown): credential is SpacesSessionCookie {
  return typeof credential === 'object' && credential !== null && (credential as { session?: unknown }).session === 'cookie';
}

export interface ActivityQueryInput {
  kinds?: ActivityKind[];
  spaceId?: string;
  unread?: boolean;
  cursor?: string;
  limit?: number;
}

export interface SpacesClientOptions {
  /** e.g. http://localhost:4272 — scheme + host[:port], no trailing slash. */
  baseUrl: string;
  /** Static bearer (dev tokens, tests), a provider (OAuth orgs — always fresh), or the web app's session cookie. */
  token: string | SpacesTokenProvider | SpacesSessionCookie;
  fetchImpl?: typeof fetch;
  /** Lowercase hex SHA-256 of a blob's bytes; WebCrypto unless given. */
  sha256Hex?: (bytes: Uint8Array) => Promise<string>;
}

async function webCryptoSha256Hex(bytes: Uint8Array): Promise<string> {
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

type NewMessage = z.infer<Routes['postMessage']['request']>;
type CreateTopicInput = z.infer<Routes['createTopic']['request']>;
type ManageTopicAction = z.infer<Routes['manageTopic']['request']>;
type ReactInput = z.infer<Routes['reactToMessage']['request']>;
type DeleteMessageInput = z.infer<Routes['deleteMessage']['request']>;
type EditMessageInput = z.infer<Routes['editMessage']['request']>;
type VotePollInput = z.infer<Routes['votePoll']['request']>;
type CalendarWriteResult = z.infer<Routes['createCalendarEntry']['response']>;
type TaskWriteResult = z.infer<Routes['createTask']['response']>;
type TaskTakeResult = z.infer<Routes['takeTask']['response']>;
type ChartApplyResult = z.infer<Routes['applyChart']['response']>;
type ChartProposeResult = z.infer<Routes['proposeChart']['response']>;
type EndPollInput = z.infer<Routes['endPoll']['request']>;
type DecideApprovalInput = z.infer<Routes['decideApproval']['request']>;

/** One page of a message list (protocol listStream / listThread query): at most one of the three offsets. */
export interface MessageWindowOpts {
  beforeOffset?: number;
  afterOffset?: number;
  aroundOffset?: number;
  limit?: number;
}

export class SpacesClient {
  private readonly baseUrl: string;
  private readonly token: string | SpacesTokenProvider | SpacesSessionCookie;
  private readonly fetchImpl: typeof fetch;
  private readonly sha256Hex: (bytes: Uint8Array) => Promise<string>;

  constructor(options: SpacesClientOptions) {
    this.baseUrl = options.baseUrl.replace(/\/$/, '');
    this.token = options.token;
    // Wrapped, not stored bare: a browser's fetch called as this client's
    // method throws "Illegal invocation".
    this.fetchImpl = options.fetchImpl ?? ((input, init) => fetch(input, init));
    this.sha256Hex = options.sha256Hex ?? webCryptoSha256Hex;
  }

  /**
   * One authorized call: the bearer in the header, or the session cookie
   * (credentials, no bearer). On a 401 with a live credential it asks for a
   * fresh one once, because an access token can be revoked before its expiry
   * says so.
   */
  private async authorizedFetch(url: string, init: RequestInit = {}): Promise<Response> {
    const attempt = async (refresh?: { forceRefresh: true }) => {
      if (isSessionCookie(this.token)) {
        await this.token.ensure(refresh);
        return this.transport(url, { ...init, credentials: 'include' });
      }
      const token = typeof this.token === 'string' ? this.token : await this.token(refresh);
      return this.transport(url, { ...init, headers: { ...(init.headers as Record<string, string> | undefined), authorization: `Bearer ${token}` } });
    };
    const res = await attempt();
    return res.status === 401 && typeof this.token !== 'string' ? attempt({ forceRefresh: true }) : res;
  }

  /**
   * Every request crosses here. A transport failure (nothing listening,
   * DNS, reset — undici's bare `TypeError: fetch failed`) becomes a
   * SpacesRequestError that names the org and the cause, so an org that is
   * down reads as such all the way up to the app's logs instead of as an
   * anonymous "fetch failed" with the errno dropped at the first serializer.
   */
  private async transport(url: string, init?: RequestInit): Promise<Response> {
    try {
      return await this.fetchImpl(url, init);
    } catch (err) {
      throw new SpacesRequestError(0, {
        code: 'unreachable',
        message: `Rowboat org at ${this.baseUrl} is unreachable (${describeTransportFailure(err)})`,
        retryable: true,
      });
    }
  }

  private async request<S extends z.ZodType>(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    path: string,
    responseSchema: S,
    body?: unknown,
    auth = true,
  ): Promise<z.infer<S>> {
    const init: RequestInit = {
      method,
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    };
    const url = `${this.baseUrl}${path}`;
    const res = auth ? await this.authorizedFetch(url, init) : await this.transport(url, init);
    return this.parse(res, responseSchema);
  }

  /** A PUT whose body is the bytes themselves (a blob, a profile image): `request` without the JSON. */
  private async putBytes<S extends z.ZodType>(
    path: string,
    responseSchema: S,
    bytes: Uint8Array,
    headers: Record<string, string>,
  ): Promise<z.infer<S>> {
    const res = await this.authorizedFetch(`${this.baseUrl}${path}`, { method: 'PUT', headers, body: bytes as unknown as BodyInit });
    return this.parse(res, responseSchema);
  }

  /** An error body becomes a SpacesRequestError; a success must match the route's schema. */
  private async parse<S extends z.ZodType>(res: Response, responseSchema: S): Promise<z.infer<S>> {
    const json = (await res.json().catch(() => undefined)) as unknown;
    if (!res.ok) {
      const parsed = (json ?? {}) as Partial<SpacesApiError>;
      throw new SpacesRequestError(res.status, {
        code: parsed.code ?? 'internal',
        message: parsed.message ?? `request failed with ${res.status}`,
        retryable: parsed.retryable ?? false,
      });
    }
    const result = responseSchema.safeParse(json);
    if (!result.success) {
      throw new SpacesRequestError(res.status, {
        code: 'internal',
        message: `response failed contract validation: ${result.error.message}`,
        retryable: false,
      });
    }
    return result.data;
  }

  private space(spaceId: string, rest: string): string {
    return `/v1/spaces/${encodeURIComponent(spaceId)}${rest}`;
  }

  // --- health ---------------------------------------------------------------

  /** Also the connectivity probe for "org unreachable" states. */
  async health(): Promise<{ ok: boolean; org: { name: string; address: string } }> {
    const res = await this.transport(`${this.baseUrl}/v1/health`);
    if (!res.ok) throw new SpacesRequestError(res.status, { code: 'internal', message: 'health check failed', retryable: true });
    return (await res.json()) as { ok: boolean; org: { name: string; address: string } };
  }

  // --- identity -------------------------------------------------------------

  /** Who this token is on the org — the only client-side source of our memberId under OAuth. */
  async me(): Promise<{ member: Member }> {
    return this.request('GET', routes.me.path, routes.me.response);
  }

  /** Your name and title on this org (CONTRACT.md, 2026-10-19). Leave a field out to keep it; an empty title removes it. */
  async updateProfile(input: UpdateProfile): Promise<Member> {
    return (await this.request('PUT', routes.updateMe.path, routes.updateMe.response, input)).member;
  }

  // --- profile images (CONTRACT.md, 2026-10-02) ------------------------------

  /** Your avatar on this org; the body is the image itself. */
  async setAvatar(image: { bytes: Uint8Array; mime: string }): Promise<Member> {
    return (await this.putBytes(routes.setAvatar.path, routes.setAvatar.response, image.bytes, { 'content-type': image.mime })).member;
  }

  async fetchProfileImage(hash: string): Promise<{ bytes: Uint8Array; mime: string }> {
    if (!/^[a-f0-9]{64}$/.test(hash)) throw new Error('Invalid profile image hash');
    const res = await this.authorizedFetch(`${this.baseUrl}/v1/images/${hash}`);
    if (!res.ok) throw new Error(`Profile image fetch failed with ${res.status}`);
    const mime = res.headers.get('content-type')?.split(';')[0] ?? '';
    if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mime)) throw new Error('Invalid profile image type');
    return { bytes: new Uint8Array(await res.arrayBuffer()), mime };
  }

  async clearAvatar(): Promise<Member> {
    return (await this.request('DELETE', routes.clearAvatar.path, routes.clearAvatar.response)).member;
  }

  /** The org's logo URL, or undefined when none is set. */
  async getOrgLogo(): Promise<string | undefined> {
    return (await this.request('GET', routes.getOrgLogo.path, routes.getOrgLogo.response)).logoUrl;
  }

  /** Admins only (the org refuses anyone else). */
  async setOrgLogo(image: { bytes: Uint8Array; mime: string }): Promise<string> {
    return (await this.putBytes(routes.setOrgLogo.path, routes.setOrgLogo.response, image.bytes, { 'content-type': image.mime })).logoUrl;
  }

  async clearOrgLogo(): Promise<void> {
    await this.request('DELETE', routes.clearOrgLogo.path, routes.clearOrgLogo.response);
  }

  // --- push (CONTRACT.md, the push bullet) -----------------------------------

  /** Register this device's push token and the member's level. */
  async registerPush(input: { token: string; level: 'off' | 'mentions' | 'dms' | 'all' }): Promise<{ ok: true }> {
    return this.request('POST', routes.registerPush.path, routes.registerPush.response, input);
  }

  async unregisterPush(token: string): Promise<{ ok: true }> {
    return this.request('POST', routes.unregisterPush.path, routes.unregisterPush.response, { token });
  }

  // --- spaces & membership --------------------------------------------------

  /** Shared spaces by default; `includeDirect` adds the member's DMs (api.ts listSpaces). */
  async listSpaces(opts: { includeDirect?: boolean } = {}): Promise<Space[]> {
    return (await this.listing(opts)).spaces;
  }

  /** The listing whole: the spaces, and whether the org is a group chat (absent from older servers). */
  async listing(opts: { includeDirect?: boolean } = {}) {
    const qs = opts.includeDirect ? '?includeDirect=true' : '';
    return this.request('GET', `${routes.listSpaces.path}${qs}`, routes.listSpaces.response);
  }

  /** Get-or-create the DM with another member — idempotent from either side (api.ts openDirect). */
  async openDirect(memberId: string): Promise<{ space: Space; created: boolean }> {
    return this.request('POST', routes.openDirect.path, routes.openDirect.response, { memberId });
  }

  getSlackProfile(spaceId: string, messageId: string) {
    return this.request('GET', this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/slack-profile`), routes.getSlackProfile.response);
  }
  linkSlackProfile(spaceId: string, messageId: string, memberId: string | null) {
    return this.request('PUT', this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/slack-profile`), routes.linkSlackProfile.response, { memberId });
  }
  previewSlackPeople(input: import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string }) {
    return this.request('POST', routes.previewSlackPeople.path, routes.previewSlackPeople.response, input);
  }
  startSlackImport(input: import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string }) {
    return this.request('POST', routes.startSlackImport.path, routes.startSlackImport.response, input);
  }
  listSlackSuggestions() { return this.request('GET', routes.listSlackSuggestions.path, routes.listSlackSuggestions.response); }
  reviewSlackSuggestion(input: import('@rowboat/spaces-protocol').ReviewSlackSuggestion) {
    return this.request('POST', routes.reviewSlackSuggestion.path, routes.reviewSlackSuggestion.response, input);
  }
  listSlackImports() { return this.request('GET', routes.listSlackImports.path, routes.listSlackImports.response); }
  getSlackImport(jobId: string) { return this.request('GET', routes.getSlackImport.path.replace(':jobId', encodeURIComponent(jobId)), routes.getSlackImport.response); }
  retrySlackImport(jobId: string) { return this.request('POST', routes.retrySlackImport.path.replace(':jobId', encodeURIComponent(jobId)), routes.retrySlackImport.response); }
  async previewSlackImport(bytes: Uint8Array) {
    return this.putBytes(routes.previewSlackImport.path, routes.previewSlackImport.response, bytes, { 'content-type': 'application/zip' });
  }

  async browseSpaces() {
    try {
      const result = await this.request('GET', routes.browseSpaces.path, routes.browseSpaces.response);
      return { supported: true as const, ...result };
    } catch (error) {
      if (error instanceof SpacesRequestError && error.status === 404) {
        return { supported: false as const, spaces: [] };
      }
      throw error;
    }
  }

  async joinSpace(spaceId: string) {
    return this.request('POST', this.space(spaceId, '/join'), routes.joinSpace.response);
  }

  async createSpace(name: string, visibility?: Space['visibility'], autonomous?: { dri?: string; charter?: string }): Promise<Space> {
    return (await this.request('POST', routes.createSpace.path, routes.createSpace.response, { name, ...(visibility ? { visibility } : {}), ...(autonomous ? { autonomous } : {}) })).space;
  }

  /** Turn the space's own agent on or off (api.ts setSpaceAgent, 2026-12-02): an org admin's act. An unchanged value is a no-op. */
  async setSpaceAgent(spaceId: string, enabled: boolean, name?: string, homeOnly?: boolean, proactive?: boolean): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/agent'), routes.setSpaceAgent.response, { enabled, ...(name ? { name } : {}), ...(homeOnly !== undefined ? { homeOnly } : {}), ...(proactive !== undefined ? { proactive } : {}), actingMode: 'direct' })).space;
  }

  /** Turn the space graph on or off (api.ts setSpaceGraph): an admin act. An unchanged value is a no-op. */
  async setSpaceGraph(spaceId: string, enabled: boolean): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/graph'), routes.setSpaceGraph.response, { enabled, actingMode: 'direct' })).space;
  }

  /** The space graph (api.ts getSpaceGraph): whole, or only what is `about` one thing. */
  async getSpaceGraph(spaceId: string, opts: { about?: string; limit?: number } = {}): Promise<SpaceGraph> {
    const qs = new URLSearchParams();
    if (opts.about !== undefined) qs.set('about', opts.about);
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    const query = qs.toString();
    return this.request('GET', this.space(spaceId, `/graph${query ? `?${query}` : ''}`), routes.getSpaceGraph.response);
  }

  /** Who asked which agent for work in a space over the last `days` (api.ts getSpaceTeam). */
  async getSpaceTeam(spaceId: string, days?: number): Promise<SpaceTeam> {
    return this.request('GET', this.space(spaceId, `/team${days !== undefined ? `?days=${days}` : ''}`), routes.getSpaceTeam.response);
  }

  // --- space connections (spec §8 Space connections, 2026-11-28) ---------------
  // An app connected to a shared space posts its events there. The client is
  // one method per route; what each means is api.ts's doc comment.

  /** The apps a space can connect (api.ts listConnectionApps). `available` false = this server connects none; `truncated` = more matched than came back (2026-12-01). */
  async listConnectionApps(opts: { search?: string; limit?: number } = {}): Promise<{ apps: ConnectionApp[]; available: boolean; truncated?: boolean }> {
    const qs = new URLSearchParams();
    if (opts.search) qs.set('search', opts.search);
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    const query = qs.toString();
    const { truncated, ...listed } = await this.request('GET', `${routes.listConnectionApps.path}${query ? `?${query}` : ''}`, routes.listConnectionApps.response);
    return { ...listed, ...(truncated !== undefined ? { truncated } : {}) };
  }

  /** The kinds of event one app can send, each with the config its setup needs (api.ts listConnectionTriggers). */
  async listConnectionTriggers(app: string): Promise<ConnectionTriggerType[]> {
    return (await this.request('GET', `/v1/connections/apps/${encodeURIComponent(app)}/triggers`, routes.listConnectionTriggers.response)).triggers;
  }

  /** A space's connections (api.ts listSpaceConnections). The read itself moves a `pending` one to `active` once its app is authorised. */
  async listSpaceConnections(spaceId: string): Promise<{ connections: SpaceConnection[]; available: boolean; filterAvailable: boolean }> {
    return this.request('GET', this.space(spaceId, '/connections'), routes.listSpaceConnections.response);
  }

  /** Connect an app (api.ts createSpaceConnection): `pending` until the person authorises it at `authorizeUrl`. */
  async createSpaceConnection(spaceId: string, input: { app: string; name?: string }): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    return this.request('POST', this.space(spaceId, '/connections'), routes.createSpaceConnection.response, { ...input, actingMode: 'direct' });
  }

  /** The live view of a space's browser (api.ts openConnectionBrowser, 2026-12-07). */
  async openConnectionBrowser(spaceId: string, connectionId: string): Promise<{ url: string }> {
    const { url } = await this.request('POST', this.connection(spaceId, connectionId, '/browser'), routes.openConnectionBrowser.response, {});
    return { url };
  }

  /** A new address to authorise a connection's app (api.ts authorizeSpaceConnection). */
  async authorizeSpaceConnection(spaceId: string, connectionId: string): Promise<{ connection: SpaceConnection; authorizeUrl: string }> {
    return this.request('POST', this.connection(spaceId, connectionId, '/authorize'), routes.authorizeSpaceConnection.response, { actingMode: 'direct' });
  }

  /** Change a connection (api.ts updateSpaceConnection): a field left out is left alone; `triggers` replaces the whole set. */
  async updateSpaceConnection(
    spaceId: string,
    connectionId: string,
    input: { name?: string; triggers?: ConnectionTriggerInput[]; filter?: boolean; paused?: boolean; agentAccess?: ConnectionAgentAccess; askBeforeChanges?: boolean },
  ): Promise<SpaceConnection> {
    return (await this.request('POST', this.connection(spaceId, connectionId, ''), routes.updateSpaceConnection.response, { ...input, actingMode: 'direct' })).connection;
  }

  /** Disconnect (api.ts deleteSpaceConnection). Idempotent. */
  async deleteSpaceConnection(spaceId: string, connectionId: string): Promise<void> {
    await this.request('DELETE', this.connection(spaceId, connectionId, ''), routes.deleteSpaceConnection.response);
  }

  /** What a connection received, newest first (api.ts listConnectionEvents). */
  async listConnectionEvents(spaceId: string, connectionId: string, opts: { outcome?: ConnectionEventOutcome; limit?: number } = {}): Promise<ConnectionEvent[]> {
    const qs = new URLSearchParams();
    if (opts.outcome !== undefined) qs.set('outcome', opts.outcome);
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    const query = qs.toString();
    return (await this.request('GET', this.connection(spaceId, connectionId, `/events${query ? `?${query}` : ''}`), routes.listConnectionEvents.response)).events;
  }

  /**
   * Run one agent-face tool as this member (api.ts callTool, 2026-12-10): the
   * huddle's backend gets the space agent's tools this way, on the desktop and
   * in the browser alike. `agentName` is the "via" label on what it writes. A
   * tool's own failure comes back as `isError`, in its words.
   */
  async callTool(name: string, args: Record<string, unknown>, opts: { agentName?: string } = {}): Promise<{ text: string; isError: boolean }> {
    return this.request('POST', `/v1/tools/${encodeURIComponent(name)}`, routes.callTool.response, { arguments: args, ...(opts.agentName ? { agentName: opts.agentName } : {}) });
  }

  // Tools (spec §8 Space connections, tools, 2026-12-01). Running one is not
  // here: callConnectionTool is an agent's, through the org's MCP face.

  /** The actions a connection's app offers (api.ts listConnectionTools). Refused while the connection's `agentAccess` is `off`. */
  async listConnectionTools(spaceId: string, connectionId: string, opts: { search?: string; limit?: number } = {}): Promise<ConnectionTool[]> {
    const qs = new URLSearchParams();
    if (opts.search) qs.set('search', opts.search);
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    const query = qs.toString();
    return (await this.request('GET', this.connection(spaceId, connectionId, `/tools${query ? `?${query}` : ''}`), routes.listConnectionTools.response)).tools;
  }

  /** How a connection's tools were used, newest first (api.ts listConnectionCalls): an org admin's. */
  async listConnectionCalls(spaceId: string, connectionId: string, opts: { limit?: number } = {}): Promise<ConnectionCall[]> {
    return (await this.request('GET', this.connection(spaceId, connectionId, `/calls${opts.limit !== undefined ? `?limit=${opts.limit}` : ''}`), routes.listConnectionCalls.response)).calls;
  }

  private connection(spaceId: string, connectionId: string, rest: string): string {
    return this.space(spaceId, `/connections/${encodeURIComponent(connectionId)}${rest}`);
  }

  // --- Slack channels (spec §8 Slack channels, 2026-12-10) --------------------
  // Rowboat's own Slack app, not a space connection. One method per route;
  // what each means is api.ts's doc comment. Connecting and installing answer
  // an address to sign in at: Slack sends the browser back to Harbor, so the
  // app learns how it went by reading getSlack again.

  /** Whether this server has the Slack app, the caller's connected identities, and the org's installs (api.ts getSlack). */
  async getSlack(): Promise<SlackStatus> {
    return this.request('GET', routes.getSlack.path, routes.getSlack.response);
  }

  /** Where the caller signs in with Slack to connect their own identity (api.ts connectSlack). */
  async connectSlack(): Promise<{ authorizeUrl: string }> {
    return this.request('POST', routes.connectSlack.path, routes.connectSlack.response, {});
  }

  /** Where an org admin adds the app to a Slack workspace (api.ts installSlack). */
  async installSlack(): Promise<{ authorizeUrl: string }> {
    return this.request('POST', routes.installSlack.path, routes.installSlack.response, {});
  }

  /** Disconnect the caller's identity in one Slack workspace (api.ts disconnectSlack). Idempotent. */
  async disconnectSlack(workspaceId: string): Promise<void> {
    await this.request('DELETE', `/v1/slack/identities/${encodeURIComponent(workspaceId)}`, routes.disconnectSlack.response);
  }

  /** Remove the app from one of the org's Slack workspaces (api.ts removeSlackInstall): refused while a space mirrors one of its channels. */
  async removeSlackInstall(workspaceId: string): Promise<void> {
    await this.request('DELETE', `/v1/slack/installs/${encodeURIComponent(workspaceId)}`, routes.removeSlackInstall.response);
  }

  /** The channels of an installed workspace a space can mirror, optionally narrowed by name (api.ts listSlackChannels). */
  async listSlackChannels(workspaceId: string, opts: { search?: string } = {}): Promise<SlackChannel[]> {
    const query = opts.search ? `?${new URLSearchParams({ search: opts.search }).toString()}` : '';
    return (await this.request('GET', `/v1/slack/installs/${encodeURIComponent(workspaceId)}/channels${query}`, routes.listSlackChannels.response)).channels;
  }

  /** The Slack channel a space mirrors, if any (api.ts getSlackMirror). `available` false = this server has no Slack app. */
  async getSlackMirror(spaceId: string): Promise<{ mirror: SlackMirror | null; available: boolean }> {
    return this.request('GET', this.space(spaceId, '/slack'), routes.getSlackMirror.response);
  }

  /** Mirror a Slack channel to a shared space, replacing its current one (api.ts setSlackMirror). */
  async setSlackMirror(spaceId: string, input: { workspaceId: string; channelId: string }): Promise<SlackMirror> {
    return (await this.request('PUT', this.space(spaceId, '/slack'), routes.setSlackMirror.response, { ...input, actingMode: 'direct' })).mirror;
  }

  /** Stop mirroring (api.ts removeSlackMirror). Idempotent. */
  async removeSlackMirror(spaceId: string): Promise<void> {
    await this.request('DELETE', this.space(spaceId, '/slack'), routes.removeSlackMirror.response);
  }

  /** Rename a shared space (api.ts renameSpace). Identical name = idempotent no-op. */
  async renameSpace(spaceId: string, name: string): Promise<Space> {
    return (
      await this.request('POST', this.space(spaceId, '/rename'), routes.renameSpace.response, {
        name,
        actingMode: 'direct',
      })
    ).space;
  }

  /** Archive a shared space, admin only (api.ts archiveSpace, 2026-10-13). Already archived = no-op. */
  async archiveSpace(spaceId: string): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/archive'), routes.archiveSpace.response, { actingMode: 'direct' })).space;
  }

  async unarchiveSpace(spaceId: string): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/unarchive'), routes.unarchiveSpace.response, { actingMode: 'direct' })).space;
  }

  /** Open or close a shared space, admin only (api.ts setSpaceVisibility, 2026-10-19). Same value = no-op. */
  async setSpaceVisibility(spaceId: string, visibility: Space['visibility']): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/visibility'), routes.setSpaceVisibility.response, { visibility, actingMode: 'direct' })).space;
  }

  /** Remove someone from a shared space, admin only (api.ts removeMember, 2026-10-19). Not in it = `false`. */
  async removeMember(spaceId: string, memberId: string): Promise<boolean> {
    return (await this.request('POST', this.space(spaceId, `/members/${encodeURIComponent(memberId)}/remove`), routes.removeMember.response, { actingMode: 'direct' })).removed;
  }

  /** Make a shared open space a default space, or take it off, admin only (api.ts setDefaultSpace, 2026-10-19). */
  async setDefaultSpace(spaceId: string, isDefault: boolean): Promise<Space> {
    return (await this.request('POST', this.space(spaceId, '/default'), routes.setDefaultSpace.response, { isDefault, actingMode: 'direct' })).space;
  }

  /** Delete a shared space and everything in it, admin only (api.ts deleteSpace, 2026-10-14). No undo. */
  async deleteSpace(spaceId: string): Promise<void> {
    await this.request('DELETE', this.space(spaceId, ''), routes.deleteSpace.response);
  }

  /** The agents this member manages, with their keys' metadata (api.ts listAgents). */
  async listAgents(): Promise<AgentListing[]> {
    return (await this.request('GET', routes.listAgents.path, routes.listAgents.response)).agents;
  }

  /**
   * Add an agent this member owns; the response carries its first key's
   * secret, the only time it is shown. `kind`/`connection` say what it is and
   * how Harbor reaches it (2026-09-30); a platform agent (Replicas) also
   * brings the platform's `credential`, which Harbor checks and seals, and an
   * Agent37 agent its `instance` (2026-10-05). `personal` makes it usable
   * by this member only (2026-10-26).
   */
  async addAgent(input: { displayName: string; kind?: string; connection?: string; credential?: string; instance?: string; personal?: boolean }): Promise<{ agent: Member; key: AgentKeySecret }> {
    return this.request('POST', routes.createAgent.path, routes.createAgent.response, input);
  }

  /**
   * The kinds of agent this org's Harbor creates on Rowboat's own platform account (api.ts managedAgentKinds,
   * 2026-10-26); none = no managed hosting. `billed` (2026-11-04): they bill to their creator's Rowboat plan.
   */
  async managedAgentKinds(): Promise<{ kinds: string[]; billed?: true; upgradeUrl?: string }> {
    return this.request('GET', routes.managedAgentKinds.path, routes.managedAgentKinds.response);
  }

  /** Create a managed agent (api.ts createManagedAgent): the member, its first key, and its hosting, `deploying` at first. */
  async createManagedAgent(input: {
    displayName: string;
    kind: string;
    anthropicApiKey?: string;
    env?: Array<{ key: string; value: string; secret?: boolean }>;
    personal?: boolean;
  }): Promise<{ agent: Member; key: AgentKeySecret; hosting: AgentHosting }> {
    return this.request('POST', routes.createManagedAgent.path, routes.createManagedAgent.response, input);
  }

  /** Delete an agent its owner made, whatever runs it (api.ts deleteAgent, 2026-11-13); a managed one's hosting goes too. */
  async deleteAgent(agentId: string): Promise<{ agent: Member; hosting?: AgentHosting }> {
    return this.request('DELETE', `/v1/agents/${encodeURIComponent(agentId)}`, routes.deleteAgent.response);
  }

  /** Delete a managed agent's hosting (api.ts deleteManagedAgent): its keys go at once, the platform's resources in the background. */
  async deleteManagedAgent(agentId: string): Promise<AgentHosting> {
    return (await this.request('DELETE', `/v1/agents/${encodeURIComponent(agentId)}/hosting`, routes.deleteManagedAgent.response)).hosting;
  }

  // --- Managing a managed agent's VM (api.ts getHosting and the hosting routes, 2026-10-27) ---
  private hostingPath(agentId: string, rest = ''): string {
    return `/v1/agents/${encodeURIComponent(agentId)}/hosting${rest}`;
  }
  async getHosting(agentId: string): Promise<{ hosting: AgentHosting; machine?: HostingMachine; env: HostingEnvVar[]; spend?: HostingSpend; usage?: HostingUsage }> {
    return this.request('GET', this.hostingPath(agentId), routes.getHosting.response);
  }
  /** The owner's own provider key for a managed agent (2026-10-27): the end of its trial; also how a key is replaced. */
  async setHostingLlm(agentId: string, input: { provider: LlmProvider; apiKey: string; model?: string }): Promise<AgentHosting> {
    return (await this.request('PUT', this.hostingPath(agentId, '/llm'), routes.setHostingLlm.response, input)).hosting;
  }
  async setHostingEnv(agentId: string, key: string, value: string, secret: boolean): Promise<HostingEnvVar[]> {
    return (await this.request('PUT', this.hostingPath(agentId, `/env/${encodeURIComponent(key)}`), routes.setHostingEnv.response, { value, secret })).env;
  }
  async deleteHostingEnv(agentId: string, key: string): Promise<HostingEnvVar[]> {
    return (await this.request('DELETE', this.hostingPath(agentId, `/env/${encodeURIComponent(key)}`), routes.deleteHostingEnv.response)).env;
  }
  /** The machine's size, the platform's range and estimate (api.ts getHostingSize, 2026-11-04). */
  async getHostingSize(agentId: string): Promise<HostingSize> {
    return (await this.request('GET', this.hostingPath(agentId, '/size'), routes.getHostingSize.response)).size;
  }
  /** Resize the machine; Harbor restarts it to apply (api.ts setHostingSize). */
  async setHostingSize(agentId: string, input: { memMb: number; diskGb: number }): Promise<HostingSize> {
    return (await this.request('PUT', this.hostingPath(agentId, '/size'), routes.setHostingSize.response, input)).size;
  }
  async hostingPower(agentId: string, action: HostingPowerAction): Promise<HostingMachine> {
    return (await this.request('POST', this.hostingPath(agentId, '/power'), routes.hostingPower.response, { action })).machine;
  }
  async runHostingCommand(agentId: string, command: string, timeoutSeconds?: number): Promise<HostingExecution> {
    return (await this.request('POST', this.hostingPath(agentId, '/commands'), routes.runHostingCommand.response, { command, ...(timeoutSeconds !== undefined ? { timeoutSeconds } : {}) })).execution;
  }
  async getHostingCommand(agentId: string, executionId: string): Promise<HostingExecution> {
    return (await this.request('GET', this.hostingPath(agentId, `/commands/${encodeURIComponent(executionId)}`), routes.getHostingCommand.response)).execution;
  }
  async cancelHostingCommand(agentId: string, executionId: string): Promise<HostingExecution> {
    return (await this.request('DELETE', this.hostingPath(agentId, `/commands/${encodeURIComponent(executionId)}`), routes.cancelHostingCommand.response)).execution;
  }
  /** One-click sign-in (2026-12-05): Harbor starts the runtime's device login on the VM and answers its page and code. */
  async startHostingSignIn(agentId: string): Promise<HostingDeviceSignIn> {
    return (await this.request('POST', this.hostingPath(agentId, '/sign-in/device'), routes.startHostingSignIn.response)).signIn;
  }
  /** A sign-in to a plan made from the Terminal (2026-10-30): asked, Harbor has the VM say whether one is there; the agent runs on it from then on. */
  async checkHostingSignIn(agentId: string): Promise<{ hosting: AgentHosting; signedIn: boolean }> {
    return this.request('POST', this.hostingPath(agentId, '/sign-in'), routes.checkHostingSignIn.response);
  }
  async revokeHostingSignIn(agentId: string): Promise<AgentHosting> {
    return (await this.request('DELETE', this.hostingPath(agentId, '/sign-in'), routes.revokeHostingSignIn.response)).hosting;
  }
  /** A console into the VM: the platform's terminal socket and a short-lived token that opens it; each call mints a new one. */
  async openHostingConsole(agentId: string): Promise<HostingConsole> {
    return (await this.request('POST', this.hostingPath(agentId, '/console'), routes.openHostingConsole.response)).console;
  }
  async getHostingLogs(agentId: string, opts: { limit?: number; before?: string; level?: string } = {}): Promise<{ logs: HostingLogLine[]; nextBefore?: string }> {
    const q = new URLSearchParams();
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    if (opts.before) q.set('before', opts.before);
    if (opts.level) q.set('level', opts.level);
    return this.request('GET', this.hostingPath(agentId, `/logs${q.size ? `?${q}` : ''}`), routes.getHostingLogs.response);
  }
  async listHostingFiles(agentId: string, path: string): Promise<{ path: string; entries: HostingFileEntry[] }> {
    return this.request('GET', this.hostingPath(agentId, `/files?path=${encodeURIComponent(path)}`), routes.listHostingFiles.response);
  }
  async readHostingFile(agentId: string, path: string): Promise<{ path: string; content: string; truncated: boolean }> {
    return this.request('GET', this.hostingPath(agentId, `/files/content?path=${encodeURIComponent(path)}`), routes.readHostingFile.response);
  }
  async writeHostingFile(agentId: string, path: string, content: string): Promise<void> {
    await this.request('PUT', this.hostingPath(agentId, '/files/content'), routes.writeHostingFile.response, { path, content });
  }
  async makeHostingDir(agentId: string, path: string): Promise<void> {
    await this.request('POST', this.hostingPath(agentId, '/files/mkdir'), routes.makeHostingDir.response, { path });
  }
  async moveHostingFile(agentId: string, from: string, to: string): Promise<void> {
    await this.request('POST', this.hostingPath(agentId, '/files/move'), routes.moveHostingFile.response, { from, to });
  }
  async deleteHostingFile(agentId: string, path: string): Promise<void> {
    await this.request('DELETE', this.hostingPath(agentId, `/files?path=${encodeURIComponent(path)}`), routes.deleteHostingFile.response);
  }
  async listHostingSkills(agentId: string, q?: string): Promise<HostingSkill[]> {
    return (await this.request('GET', this.hostingPath(agentId, `/skills${q ? `?q=${encodeURIComponent(q)}` : ''}`), routes.listHostingSkills.response)).skills;
  }
  async installHostingSkill(agentId: string, name: string): Promise<HostingSkill[]> {
    return (await this.request('POST', this.hostingPath(agentId, '/skills'), routes.installHostingSkill.response, { name })).skills;
  }
  async removeHostingSkill(agentId: string, name: string): Promise<HostingSkill[]> {
    return (await this.request('DELETE', this.hostingPath(agentId, `/skills/${encodeURIComponent(name)}`), routes.removeHostingSkill.response)).skills;
  }
  async listHostingTriggers(agentId: string): Promise<HostingTrigger[]> {
    return (await this.request('GET', this.hostingPath(agentId, '/triggers'), routes.listHostingTriggers.response)).triggers;
  }
  async createHostingTrigger(agentId: string, input: { type: string; config: Record<string, unknown>; enabled?: boolean }): Promise<HostingTrigger[]> {
    return (await this.request('POST', this.hostingPath(agentId, '/triggers'), routes.createHostingTrigger.response, input)).triggers;
  }
  async updateHostingTrigger(agentId: string, triggerId: string, input: { config?: Record<string, unknown>; enabled?: boolean }): Promise<HostingTrigger[]> {
    return (await this.request('PUT', this.hostingPath(agentId, `/triggers/${encodeURIComponent(triggerId)}`), routes.updateHostingTrigger.response, input)).triggers;
  }
  async deleteHostingTrigger(agentId: string, triggerId: string): Promise<HostingTrigger[]> {
    return (await this.request('DELETE', this.hostingPath(agentId, `/triggers/${encodeURIComponent(triggerId)}`), routes.deleteHostingTrigger.response)).triggers;
  }

  /** Replace a platform agent's credential (owner only); Harbor checks it with the platform first. */
  async setAgentCredential(agentId: string, secret: string): Promise<AgentCredential> {
    return (await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/credential`, routes.setAgentCredential.response, { secret })).credential;
  }

  /** Test a platform agent's saved credential (owner only, 2026-12-15): rejects with what to fix. */
  async testAgentCredential(agentId: string): Promise<{ ok: true }> {
    return this.request('POST', `/v1/agents/${encodeURIComponent(agentId)}/credential/test`, routes.testAgentCredential.response);
  }

  /** A Muse's signal (2026-12-17): the address it checks for work, made on first read (owner only). */
  async getAgentSignal(agentId: string): Promise<AgentSignal> {
    return (await this.request('GET', `/v1/agents/${encodeURIComponent(agentId)}/signal`, routes.getAgentSignal.response)).signal;
  }

  /** A new signal address; the old one stops at once. */
  async replaceAgentSignal(agentId: string): Promise<AgentSignal> {
    return (await this.request('POST', `/v1/agents/${encodeURIComponent(agentId)}/signal/replace`, routes.replaceAgentSignal.response)).signal;
  }

  /** Test the signal: it says work waits until the agent next reads its work. */
  async testAgentSignal(agentId: string): Promise<AgentSignal> {
    return (await this.request('POST', `/v1/agents/${encodeURIComponent(agentId)}/signal/test`, routes.testAgentSignal.response)).signal;
  }

  /** Point a platform agent's alerts at a space; the address is returned this once (api.ts setAgentHook). */
  async setAgentHook(agentId: string, spaceId: string): Promise<{ hook: AgentHook; url: string }> {
    return this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/hook`, routes.setAgentHook.response, { spaceId });
  }

  async clearAgentHook(agentId: string): Promise<void> {
    await this.request('DELETE', `/v1/agents/${encodeURIComponent(agentId)}/hook`, routes.clearAgentHook.response);
  }

  async createAgentKey(agentId: string): Promise<AgentKeySecret> {
    return (await this.request('POST', `/v1/agents/${encodeURIComponent(agentId)}/keys`, routes.createAgentKey.response)).key;
  }

  /** Rename an agent this member owns (api.ts renameAgent, 2026-10-21). */
  async renameAgent(agentId: string, displayName: string): Promise<Member> {
    return (await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/name`, routes.renameAgent.response, { displayName })).agent;
  }

  /** Set an agent's description and instructions: its owner only; a field left out is left alone, an empty one clears it (api.ts setAgentProfile, 2026-10-29). */
  async setAgentProfile(agentId: string, profile: { title?: string; instructions?: string }): Promise<Member> {
    return (await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/profile`, routes.setAgentProfile.response, profile)).agent;
  }

  /** The Add flow's platform setup through Harbor (api.ts listSetupInstances / createSetupInstance, 2026-11-02): the key is not kept. */
  async setupInstances(connection: string, key: string): Promise<PlatformInstance[]> {
    return (await this.request('POST', `/v1/setup/${encodeURIComponent(connection)}/instances`, routes.listSetupInstances.response, { key })).instances;
  }
  async createSetupInstance(connection: string, input: { key: string; kind: string; name: string; monthlyBudgetUsd: number; autoSleep: boolean }): Promise<PlatformInstance> {
    return (await this.request('POST', `/v1/setup/${encodeURIComponent(connection)}/instances/new`, routes.createSetupInstance.response, input)).instance;
  }

  /** Make an agent a super agent, or ordinary again with null (api.ts setAgentSuper, 2026-11-02): admins only. */
  async setAgentSuper(agentId: string, superAgent: SuperAgent | null): Promise<Member> {
    return (await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/super`, routes.setAgentSuper.response, { superAgent })).agent;
  }

  /** Switch an agent this member owns between channel and personal (api.ts setAgentPersonal, 2026-10-27). */
  async setAgentPersonal(agentId: string, personal: boolean): Promise<Member> {
    return (await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/personal`, routes.setAgentPersonal.response, { personal })).agent;
  }

  async revokeAgentKey(agentId: string, keyId: string): Promise<AgentKey> {
    return (
      await this.request('POST', `/v1/agents/${encodeURIComponent(agentId)}/keys/${encodeURIComponent(keyId)}/revoke`, routes.revokeAgentKey.response)
    ).key;
  }

  /** Add existing org members, people or agents, to a space the caller is in (api.ts addMembers). */
  async addMembers(spaceId: string, memberIds: string[]): Promise<Membership[]> {
    return (
      await this.request('POST', this.space(spaceId, '/members'), routes.addMembers.response, {
        memberIds,
        actingMode: 'direct',
      })
    ).memberships;
  }

  async listMembers(spaceId: string): Promise<Member[]> {
    return (await this.request('GET', this.space(spaceId, '/members'), routes.listMembers.response)).members;
  }

  /** Remove someone from the org, admin only (api.ts removeOrgMember, 2026-10-19). A later invite brings them back. */
  async removeOrgMember(memberId: string): Promise<Member> {
    return (await this.request('POST', `/v1/members/${encodeURIComponent(memberId)}/remove`, routes.removeOrgMember.response, { actingMode: 'direct' })).member;
  }

  /** Promote or demote an admin (api.ts setMemberRole, 2026-10-19). The org keeps at least one. */
  async setMemberRole(memberId: string, role: MemberRole): Promise<Member> {
    return (await this.request('POST', `/v1/members/${encodeURIComponent(memberId)}/role`, routes.setMemberRole.response, { role, actingMode: 'direct' })).member;
  }

  /** Make a person a guest, or a full member again (api.ts setMemberGuest, 2026-12-10): admins only. */
  async setMemberGuest(memberId: string, guest: boolean): Promise<Member> {
    return (await this.request('POST', `/v1/members/${encodeURIComponent(memberId)}/guest`, routes.setMemberGuest.response, { guest, actingMode: 'direct' })).member;
  }

  /** The org's settings any member reads (api.ts getOrgSettings, 2026-10-19). */
  async getOrgSettings(): Promise<OrgSettings> {
    return (await this.request('GET', routes.getOrgSettings.path, routes.getOrgSettings.response)).settings;
  }

  // --- server apps (harbor spec §8 Server apps, 2026-12-26) -------------------

  /** The org's apps, drafts included (api.ts listApps). */
  async listApps(): Promise<App[]> {
    return (await this.request('GET', routes.listApps.path, routes.listApps.response)).apps;
  }

  /** One version of an app with its document: the one turned on, else the newest, unless `version` names another (api.ts getApp). */
  async getApp(appId: string, version?: number): Promise<{ app: App; version: AppVersion; html: string }> {
    return this.request('GET', `/v1/apps/${encodeURIComponent(appId)}${version !== undefined ? `?version=${version}` : ''}`, routes.getApp.response);
  }

  async createApp(input: NewApp): Promise<App> {
    return (await this.request('POST', routes.createApp.path, routes.createApp.response, { ...input, actingMode: 'direct' })).app;
  }

  /** The app's next version, a draft (api.ts updateApp). */
  async updateApp(appId: string, patch: AppPatch): Promise<App> {
    return (await this.request('POST', `/v1/apps/${encodeURIComponent(appId)}/versions`, routes.updateApp.response, { ...patch, actingMode: 'direct' })).app;
  }

  async deleteApp(appId: string): Promise<void> {
    await this.request('DELETE', `/v1/apps/${encodeURIComponent(appId)}`, routes.deleteApp.response);
  }

  /** Turn one version on for everyone, or with null the app off; admin only (api.ts enableApp). */
  async enableApp(appId: string, version: number | null): Promise<App> {
    return (await this.request('PUT', `/v1/apps/${encodeURIComponent(appId)}/enabled`, routes.enableApp.response, { version, actingMode: 'direct' })).app;
  }

  /** One tool call an app makes for this member (api.ts callApp): refused unless the version lists the tool. */
  async callApp(appId: string, version: number, tool: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }> {
    return this.request('POST', `/v1/apps/${encodeURIComponent(appId)}/call`, routes.callApp.response, { version, tool, arguments: args });
  }

  async listAppData(appId: string, opts: { scope?: AppDataScope; key?: string } = {}): Promise<AppDataEntry[]> {
    const query = new URLSearchParams({ ...(opts.scope ? { scope: opts.scope } : {}), ...(opts.key !== undefined ? { key: opts.key } : {}) }).toString();
    return (await this.request('GET', `/v1/apps/${encodeURIComponent(appId)}/data${query ? `?${query}` : ''}`, routes.listAppData.response)).entries;
  }

  async setAppData(appId: string, key: string, value: unknown, scope?: AppDataScope): Promise<AppDataEntry> {
    return (await this.request('PUT', `/v1/apps/${encodeURIComponent(appId)}/data/${encodeURIComponent(key)}`, routes.setAppData.response, { value, ...(scope ? { scope } : {}) })).entry;
  }

  async deleteAppData(appId: string, key: string, scope?: AppDataScope): Promise<void> {
    await this.request('DELETE', `/v1/apps/${encodeURIComponent(appId)}/data/${encodeURIComponent(key)}${scope ? `?scope=${scope}` : ''}`, routes.deleteAppData.response);
  }

  /** The org's own OpenRouter key as an admin sees it (api.ts getOrgModelKey, 2026-12-20): its last characters and the model, or nothing. */
  async getOrgModelKey(): Promise<OrgModelKey | undefined> {
    return (await this.request('GET', routes.getOrgModelKey.path, routes.getOrgModelKey.response)).modelKey;
  }

  /** Set the org's OpenRouter key, the model its space agents run on, or both; admin only (api.ts setOrgModelKey). */
  async setOrgModelKey(input: { key?: string; model?: string }): Promise<OrgModelKey> {
    return (await this.request('PUT', routes.setOrgModelKey.path, routes.setOrgModelKey.response, input)).modelKey;
  }

  /** Forget the org's key: its space agents run on Rowboat's gateway again (api.ts clearOrgModelKey). */
  async clearOrgModelKey(): Promise<void> {
    await this.request('DELETE', routes.clearOrgModelKey.path, routes.clearOrgModelKey.response);
  }

  /** The models the org's key reaches that can call tools (api.ts listOrgModels). */
  async listOrgModels(): Promise<OrgModel[]> {
    return (await this.request('GET', routes.listOrgModels.path, routes.listOrgModels.response)).models;
  }

  /** A link's card, fetched by Harbor for a browser that can't (api.ts linkPreview, 2026-12-09). */
  async linkPreview(url: string): Promise<LinkPreview | null> {
    const query = new URLSearchParams({ url });
    return (await this.request('GET', `${routes.linkPreview.path}?${query}`, routes.linkPreview.response)).preview;
  }

  /** Set who may invite, admin only (api.ts updateOrgSettings, 2026-10-19). */
  async setInvitePolicy(invitePolicy: InvitePolicy): Promise<OrgSettings> {
    return (await this.request('PATCH', routes.updateOrgSettings.path, routes.updateOrgSettings.response, { invitePolicy })).settings;
  }


  /** The org roster: every member, people and agents, sorted by displayName (api.ts listOrgMembers; org-wide since 2026-09-29). */
  async listOrgMembers(): Promise<Member[]> {
    return (await this.orgRoster()).members;
  }

  /** The roster with the agents connected now (`online`, local agents 2026-10-28; absent from older servers). */
  async orgRoster(): Promise<{ members: Member[]; online?: string[]; onlinePeople?: string[] }> {
    return this.request('GET', routes.listOrgMembers.path, routes.listOrgMembers.response);
  }

  // --- the connector's side (spec §8 Invoking agent members), on an agent's own key ---
  // Used by the desktop's local agents (2026-10-28): the app is the connector
  // for its owner's Claude Code or Codex.

  /** This agent's open invocations, and approval decisions it has not confirmed applying. */
  async listAgentInvocations(): Promise<{ invocations: Invocation[]; approvals: Approval[] }> {
    return this.request('GET', routes.listAgentInvocations.path, routes.listAgentInvocations.response);
  }

  /** pending → working. Idempotent. */
  async acknowledgeInvocation(invocationId: string): Promise<Invocation> {
    return (await this.request('POST', `/v1/agent/invocations/${encodeURIComponent(invocationId)}/ack`, routes.acknowledgeInvocation.response)).invocation;
  }

  async updateInvocation(invocationId: string, update: InvocationUpdate): Promise<Invocation> {
    return (await this.request('POST', `/v1/agent/invocations/${encodeURIComponent(invocationId)}/update`, routes.updateInvocation.response, update)).invocation;
  }

  async requestApproval(invocationId: string, request: ApprovalRequest): Promise<Approval> {
    return (await this.request('POST', `/v1/agent/invocations/${encodeURIComponent(invocationId)}/approvals`, routes.requestApproval.response, request)).approval;
  }

  async applyApproval(approvalId: string): Promise<Approval> {
    return (await this.request('POST', `/v1/agent/approvals/${encodeURIComponent(approvalId)}/applied`, routes.applyApproval.response)).approval;
  }

  async closeApproval(approvalId: string, state: ApprovalClose['state']): Promise<Approval> {
    return (await this.request('POST', `/v1/agent/approvals/${encodeURIComponent(approvalId)}/close`, routes.closeApproval.response, { state })).approval;
  }

  async declareCapabilities(capabilities: ConnectorCapabilities): Promise<ConnectorCapabilities> {
    return (await this.request('POST', routes.declareCapabilities.path, routes.declareCapabilities.response, capabilities)).capabilities;
  }

  async leaveSpace(spaceId: string): Promise<void> {
    await this.request('POST', this.space(spaceId, '/leave'), routes.leaveSpace.response, {});
  }

  // --- invites --------------------------------------------------------------

  /** An invite to the org, listing spaces the caller is in (api.ts createInvite, 2026-10-19). None = the org's default spaces only. */
  async createInvite(opts: { spaceIds?: string[]; expiresInHours?: number; guest?: boolean } = {}): Promise<CreateInviteResult> {
    return this.request('POST', routes.createInvite.path, routes.createInvite.response, {
      ...(opts.spaceIds ? { spaceIds: opts.spaceIds } : {}),
      // A guest invite (2026-12-10): an admin's, joining only the listed spaces.
      ...(opts.guest ? { guest: true } : {}),
      ...(opts.expiresInHours !== undefined ? { expiresInHours: opts.expiresInHours } : {}),
    });
  }

  /** Pre-auth: works before the org has been added. */
  async resolveInvite(token: string): Promise<ResolveInviteResult> {
    return this.request('POST', routes.resolveInvite.path, routes.resolveInvite.response, { token }, false);
  }

  async acceptInvite(token: string): Promise<AcceptInviteResult> {
    return this.request('POST', routes.acceptInvite.path, routes.acceptInvite.response, { token });
  }

  // --- assets ---------------------------------------------------------------

  async listAssets(spaceId: string, opts: { includeDeleted?: boolean } = {}): Promise<Asset[]> {
    const qs = opts.includeDeleted ? '?includeDeleted=true' : '';
    return (await this.request('GET', this.space(spaceId, `/assets${qs}`), routes.listAssets.response)).entries;
  }

  /** Birth: the one call that names a file by path. The result carries the id every later call uses. */
  async createAsset(spaceId: string, input: CreateAsset): Promise<CreateAssetResult> {
    return this.request('POST', this.space(spaceId, '/assets'), routes.createAsset.response, input);
  }

  /** Move or rename. Conflict comes back as a value (the file changed meanwhile). */
  async moveAsset(spaceId: string, input: z.infer<Routes['moveAsset']['request']>): Promise<MoveAssetResult> {
    return this.request('POST', this.space(spaceId, '/assets/move'), routes.moveAsset.response, input);
  }

  /** Delete to trash — nothing is destroyed; restore undoes it. */
  async deleteAsset(spaceId: string, input: z.infer<Routes['deleteAsset']['request']>): Promise<DeleteAssetResult> {
    return this.request('POST', this.space(spaceId, '/assets/delete'), routes.deleteAsset.response, input);
  }

  /** Pin a file to the top of Files, or unpin it (2026-12-21). */
  async pinAsset(spaceId: string, input: z.infer<Routes['pinAsset']['request']>): Promise<z.infer<Routes['pinAsset']['response']>> {
    return this.request('POST', this.space(spaceId, '/assets/pin'), routes.pinAsset.response, input);
  }

  async restoreAsset(spaceId: string, input: z.infer<Routes['restoreAsset']['request']>): Promise<RestoreAssetResult> {
    return this.request('POST', this.space(spaceId, '/assets/restore'), routes.restoreAsset.response, input);
  }

  async readAsset(spaceId: string, assetId: string, version?: number): Promise<ReadAssetResult> {
    const qs = version !== undefined ? `?version=${version}` : '';
    return this.request('GET', this.space(spaceId, `/assets/${encodeURIComponent(assetId)}${qs}`), routes.readAsset.response);
  }

  /** All three outcomes come back as values — a conflict is a result, not an exception. */
  async proposeChange(spaceId: string, input: ProposeChange): Promise<ProposeChangeResult> {
    return this.request('POST', this.space(spaceId, '/changes'), routes.proposeChange.response, input);
  }

  async assetHistory(
    spaceId: string,
    opts: { assetId?: string; beforeOffset?: number; limit?: number } = {},
  ): Promise<ChangeSet[]> {
    const q = new URLSearchParams();
    if (opts.assetId !== undefined) q.set('assetId', opts.assetId);
    if (opts.beforeOffset !== undefined) q.set('beforeOffset', String(opts.beforeOffset));
    if (opts.limit !== undefined) q.set('limit', String(opts.limit));
    const qs = q.size > 0 ? `?${q}` : '';
    return (await this.request('GET', this.space(spaceId, `/history${qs}`), routes.assetHistory.response)).changeSets;
  }

  async diff(spaceId: string, assetId: string, from: number, to: number): Promise<string> {
    const q = new URLSearchParams({ assetId, from: String(from), to: String(to) });
    return (await this.request('GET', this.space(spaceId, `/diff?${q}`), routes.diff.response)).unified;
  }

  // --- blobs ----------------------------------------------------------------

  /**
   * Upload phase 1 (spec §6): raw bytes → {hash, size, mime}. The client-side
   * sha256 rides as x-blob-sha256 so a truncated body can never be stored
   * under a healthy address. Idempotent — re-uploading the same bytes is a
   * no-op with the same hash.
   */
  async uploadBlob(spaceId: string, bytes: Uint8Array, opts: { declaredMime?: string } = {}): Promise<BlobInfo> {
    const hash = await this.sha256Hex(bytes);
    const headers = { 'x-blob-sha256': hash, ...(opts.declaredMime ? { 'content-type': opts.declaredMime } : {}) };
    return (await this.putBytes(this.space(spaceId, '/blobs'), routes.uploadBlob.response, bytes, headers)).blob;
  }

  /**
   * The bytes back. The org either streams or 302s to a presigned URL; fetch
   * follows the redirect, so this client never knows which driver served it.
   */
  async fetchBlob(spaceId: string, hash: string): Promise<{ bytes: Uint8Array; mime: string }> {
    const res = await this.authorizedFetch(`${this.baseUrl}${this.space(spaceId, `/blobs/${hash}`)}`);
    if (!res.ok) {
      const parsed = ((await res.json().catch(() => undefined)) ?? {}) as Partial<SpacesApiError>;
      throw new SpacesRequestError(res.status, {
        code: parsed.code ?? 'internal',
        message: parsed.message ?? `blob fetch failed with ${res.status}`,
        retryable: parsed.retryable ?? false,
      });
    }
    return {
      bytes: new Uint8Array(await res.arrayBuffer()),
      mime: res.headers.get('content-type') ?? 'application/octet-stream',
    };
  }

  /** A secret a message shared with the caller, as text (2026-11-04): Harbor answers its readers only. */
  async readMessageSecret(spaceId: string, messageId: string, name: string): Promise<string> {
    const res = await this.authorizedFetch(`${this.baseUrl}${this.space(spaceId, `/messages/${messageId}/secrets/${encodeURIComponent(name)}`)}`);
    if (!res.ok) {
      const parsed = ((await res.json().catch(() => undefined)) ?? {}) as Partial<SpacesApiError>;
      throw new SpacesRequestError(res.status, {
        code: parsed.code ?? 'internal',
        message: parsed.message ?? `secret read failed with ${res.status}`,
        retryable: parsed.retryable ?? false,
      });
    }
    return res.text();
  }

  // --- feed -----------------------------------------------------------------

  async listTopics(spaceId: string, includeArchived = false): Promise<TopicListing[]> {
    const qs = includeArchived ? '?includeArchived=true' : '';
    return (await this.request('GET', this.space(spaceId, `/topics${qs}`), routes.listTopics.response)).topics;
  }

  /** Categorized space search (protocol search.ts): messages / topics / assets, top-N each. */
  async search(
    spaceId: string,
    opts: { q: string; kinds?: SearchKind[]; limit?: number },
  ): Promise<SearchResults> {
    const qs = new URLSearchParams({ q: opts.q });
    if (opts.kinds !== undefined) qs.set('kinds', opts.kinds.join(','));
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    return this.request('GET', this.space(spaceId, `/search?${qs.toString()}`), routes.search.response);
  }

  /**
   * The org's search (protocol search.ts, 2026-12-10): every space and DM you
   * are in, each hit naming its space; `spaceId` narrows it to one.
   */
  async searchOrg(opts: { q: string; spaceId?: string; kinds?: SearchKind[]; limit?: number }): Promise<SearchResults> {
    const qs = new URLSearchParams({ q: opts.q });
    if (opts.spaceId !== undefined) qs.set('spaceId', opts.spaceId);
    if (opts.kinds !== undefined) qs.set('kinds', opts.kinds.join(','));
    if (opts.limit !== undefined) qs.set('limit', String(opts.limit));
    return this.request('GET', `${routes.searchOrg.path}?${qs.toString()}`, routes.searchOrg.response);
  }

  /** A page request: newest by default, back from `beforeOffset`, forward from `afterOffset`, or landing around `aroundOffset` (at most one). */
  private windowQuery(opts?: MessageWindowOpts): string {
    const q = new URLSearchParams();
    if (opts?.beforeOffset !== undefined) q.set('beforeOffset', String(opts.beforeOffset));
    if (opts?.afterOffset !== undefined) q.set('afterOffset', String(opts.afterOffset));
    if (opts?.aroundOffset !== undefined) q.set('aroundOffset', String(opts.aroundOffset));
    if (opts?.limit !== undefined) q.set('limit', String(opts.limit));
    return q.size > 0 ? `?${q.toString()}` : '';
  }

  /**
   * The stream, windowed newest-first: without beforeOffset the LATEST page —
   * never the full history. Roots only, unless `replies` (the inline view,
   * 2026-10-25) lists every reply too.
   */
  async listStream(
    spaceId: string,
    opts?: MessageWindowOpts & { replies?: boolean },
  ): Promise<{ messages: Message[]; topics: Topic[]; hasMore: boolean; hasMoreAfter?: boolean; readOffset: number; events: StreamEvent[] }> {
    const query = this.windowQuery(opts);
    const replies = opts?.replies ? `${query ? '&' : '?'}replies=true` : '';
    return this.request('GET', this.space(spaceId, `/stream${query}${replies}`), routes.listStream.response);
  }

  /** One flat thread: root + topic row (null = plain thread) + windowed replies. A reply id resolves to its root. */
  /** One message by id, folded — a reply carries its threadRoot. */
  async getMessage(spaceId: string, messageId: string): Promise<Message> {
    return (
      await this.request('GET', this.space(spaceId, `/messages/${encodeURIComponent(messageId)}`), routes.getMessage.response)
    ).message;
  }

  async listThread(
    spaceId: string,
    rootMessageId: string,
    opts?: MessageWindowOpts,
  ): Promise<{
    root: Message;
    topic: Topic | null;
    messages: Message[];
    hasMore: boolean;
    hasMoreAfter?: boolean;
    readOffset: number | null;
    following: boolean;
  }> {
    return this.request(
      'GET',
      this.space(spaceId, `/threads/${encodeURIComponent(rootMessageId)}${this.windowQuery(opts)}`),
      routes.listThread.response,
    );
  }

  // --- read state -----------------------------------------------------------
  // The org owns the cursors (offsets, per member); these are pass-throughs.

  /** Advance the stream mark (no threadRootId) or a followed thread's. Monotone; null = not following. */
  async markRead(spaceId: string, input: { threadRootId?: string; offset: number }): Promise<{ readOffset: number }> {
    return this.request('POST', this.space(spaceId, '/read'), routes.markRead.response, input);
  }

  /**
   * Follow and the bell (2026-12-07): a state sets both in one write; a
   * boolean is the bell alone, as before. An older org answers no `state`.
   */
  async followThread(
    spaceId: string,
    rootMessageId: string,
    change: boolean | { state: 'unfollowed' | 'followed' | 'notify' },
  ): Promise<{ following: boolean; state?: 'unfollowed' | 'followed' | 'notify'; readOffset: number }> {
    return this.request(
      'POST',
      this.space(spaceId, `/threads/${encodeURIComponent(rootMessageId)}/follow`),
      routes.followThread.response.partial({ state: true }),
      typeof change === 'boolean' ? { following: change } : change,
    );
  }

  /** The unread snapshot: every space with its cursor, unread roots, and unread followed threads. */
  async unread(): Promise<UnreadSnapshot> {
    return this.request('GET', routes.unread.path, routes.unread.response);
  }

  /** Activity: everything that involves the member, newest first, cursor paged (layer 3, 2026-09-10). */
  async activity(query: ActivityQueryInput = {}): Promise<ActivityPage> {
    const params = new URLSearchParams();
    if (query.kinds && query.kinds.length > 0) params.set('kinds', query.kinds.join(','));
    if (query.spaceId !== undefined) params.set('spaceId', query.spaceId);
    if (query.unread !== undefined) params.set('unread', String(query.unread));
    if (query.cursor !== undefined) params.set('cursor', query.cursor);
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    const qs = params.toString();
    return this.request('GET', `${routes.activity.path}${qs ? `?${qs}` : ''}`, routes.activity.response);
  }

  /** Reactions through `at` read as seen in Activity. Monotone. */
  async markActivitySeen(at: string): Promise<{ seenAt: string }> {
    return this.request('POST', routes.markActivitySeen.path, routes.markActivitySeen.response, { at });
  }

  async readAll(input: { spaceId?: string } = {}): Promise<{ spaces: Array<{ spaceId: string; readOffset: number }>; threads: number; seenAt: string }> {
    return this.request('POST', routes.readAll.path, routes.readAll.response, input);
  }

  /** A root (no threadRoot) or a reply (threadRoot) — never creates a topic. */
  async postMessage(spaceId: string, input: NewMessage): Promise<{ message: Message; invocations: Invocation[] }> {
    return this.request('POST', this.space(spaceId, '/messages'), routes.postMessage.response, input);
  }

  /** A space's agent invocations, newest first (api.ts listInvocations; one thread's with threadRootId). */
  async listInvocations(spaceId: string, threadRootId?: string): Promise<Invocation[]> {
    const q = threadRootId ? `?threadRootId=${encodeURIComponent(threadRootId)}` : '';
    return (await this.request('GET', this.space(spaceId, `/invocations${q}`), routes.listInvocations.response)).invocations;
  }

  /** Cancel a queued invocation, or stop a running one (api.ts cancelInvocation). */
  async cancelInvocation(invocationId: string): Promise<Invocation> {
    return (await this.request('POST', `/v1/invocations/${encodeURIComponent(invocationId)}/cancel`, routes.cancelInvocation.response)).invocation;
  }

  /** What an agent's connector declared, and the defaults its owner set for those options (api.ts getAgentCapabilities). */
  async getAgentCapabilities(agentId: string): Promise<{ capabilities: ConnectorCapabilities; defaults: InvocationOptionValues }> {
    return this.request('GET', `/v1/agents/${encodeURIComponent(agentId)}/capabilities`, routes.getAgentCapabilities.response);
  }

  /** Set an agent's option defaults: its owner only; `{}` clears them. */
  async setAgentOptionDefaults(agentId: string, defaults: InvocationOptionValues): Promise<InvocationOptionValues> {
    return (
      await this.request('PUT', `/v1/agents/${encodeURIComponent(agentId)}/option-defaults`, routes.setAgentOptionDefaults.response, { defaults })
    ).defaults;
  }

  /** The deliberate ceremony: promote a thread (rootMessageId) or post + annotate (body). */
  async createTopic(spaceId: string, input: CreateTopicInput): Promise<{ topic: Topic; rootMessage: Message }> {
    return this.request('POST', this.space(spaceId, '/topics'), routes.createTopic.response, input);
  }

  /** Author-only tombstone (idempotent). Returns the deleted message (body '', deletedAt set). */
  async deleteMessage(spaceId: string, messageId: string, input: DeleteMessageInput): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/delete`),
        routes.deleteMessage.response,
        input,
      )
    ).message;
  }

  /** Author-only body rewrite (identical body = no-op). Returns the edited message. */
  async editMessage(spaceId: string, messageId: string, input: EditMessageInput): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/edit`),
        routes.editMessage.response,
        input,
      )
    ).message;
  }

  /** Toggle a reaction (idempotent). Returns the message with reactions folded. */
  async reactToMessage(spaceId: string, messageId: string, input: ReactInput): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/reactions`),
        routes.reactToMessage.response,
        input,
      )
    ).message;
  }

  /** Decide an agent's approval (spec §8 part 4): a person acting directly; the first decision wins. */
  async decideApproval(spaceId: string, approvalId: string, input: DecideApprovalInput): Promise<Approval> {
    return (
      await this.request('POST', this.space(spaceId, `/approvals/${encodeURIComponent(approvalId)}/decide`), routes.decideApproval.response, input)
    ).approval;
  }

  /** Toggle a poll vote (idempotent; single-select add moves the vote). Returns the message with votes folded. */
  async votePoll(spaceId: string, messageId: string, input: VotePollInput): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/poll/votes`),
        routes.votePoll.response,
        input,
      )
    ).message;
  }

  /** End a poll early (author-only; idempotent once closed). Returns the message with endedAt set. */
  async endPoll(spaceId: string, messageId: string, input: EndPollInput): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/messages/${encodeURIComponent(messageId)}/poll/end`),
        routes.endPoll.response,
        input,
      )
    ).message;
  }

  // --- the space calendar (api.ts, 2026-11-28) ---

  /** One calendar of every space the member is in (api.ts allCalendarEntries, 2026-12-19). */
  async allCalendarEntries(from: string, to: string): Promise<{ entries: CalendarEntry[]; occurrences: CalendarOccurrence[] }> {
    const qs = new URLSearchParams({ from, to });
    return this.request('GET', `${routes.allCalendarEntries.path}?${qs.toString()}`, routes.allCalendarEntries.response);
  }

  /** The entries that happen in [from, to) and each time they do (api.ts listCalendarEntries). */
  async listCalendarEntries(spaceId: string, from: string, to: string): Promise<{ entries: CalendarEntry[]; occurrences: CalendarOccurrence[] }> {
    const qs = new URLSearchParams({ from, to });
    return this.request('GET', this.space(spaceId, `/calendar?${qs.toString()}`), routes.listCalendarEntries.response);
  }

  /** Put an entry on the calendar (api.ts createCalendarEntry): `message` is the card Harbor posted, when the entry tags someone else. */
  async createCalendarEntry(spaceId: string, input: Omit<NewCalendarEntry, 'actingMode' | 'agentName'>): Promise<CalendarWriteResult> {
    return this.request('POST', this.space(spaceId, '/calendar'), routes.createCalendarEntry.response, { ...input, actingMode: 'direct' });
  }

  /** Change the fields present (api.ts updateCalendarEntry); null clears the description or the repeat. */
  async updateCalendarEntry(spaceId: string, entryId: string, patch: Omit<CalendarEntryPatch, 'actingMode' | 'agentName'>): Promise<CalendarWriteResult> {
    return this.request('POST', this.space(spaceId, `/calendar/${encodeURIComponent(entryId)}`), routes.updateCalendarEntry.response, { ...patch, actingMode: 'direct' });
  }

  async deleteCalendarEntry(spaceId: string, entryId: string): Promise<CalendarWriteResult> {
    return this.request('POST', this.space(spaceId, `/calendar/${encodeURIComponent(entryId)}/delete`), routes.deleteCalendarEntry.response, { actingMode: 'direct' });
  }

  // --- tasks (api.ts, 2026-12-01, "pods, org charts and tasks") ---

  /** A space's tasks, newest first, narrowed by status or assignee when given, with what this reader may know of the tasks they name (api.ts listTasks). */
  async listTasks(spaceId: string, filter: { status?: TaskStatus[]; assignee?: string } = {}): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    const qs = new URLSearchParams();
    if (filter.status?.length) qs.set('status', filter.status.join(','));
    if (filter.assignee) qs.set('assignee', filter.assignee);
    const query = qs.toString();
    return this.request('GET', this.space(spaceId, `/tasks${query ? `?${query}` : ''}`), routes.listTasks.response);
  }

  /** One task, the tasks it names (`refs`) and the tasks that are part of it (`children`) (api.ts getTask). */
  async getTask(spaceId: string, taskId: string): Promise<{ task: Task; refs: TaskRefInfo[]; children: TaskRefInfo[] }> {
    return this.request('GET', this.space(spaceId, `/tasks/${encodeURIComponent(taskId)}`), routes.getTask.response);
  }

  /** Open a task (api.ts createTask): `message` is the card Harbor posted, when it is for someone else. */
  async createTask(spaceId: string, input: Omit<NewTask, 'actingMode' | 'agentName'>): Promise<TaskWriteResult> {
    return this.request('POST', this.space(spaceId, '/tasks'), routes.createTask.response, { ...input, actingMode: 'direct' });
  }

  /** Change the fields present (api.ts updateTask); null clears the description, assignee, reviewer, parent or due date. */
  async updateTask(spaceId: string, taskId: string, patch: Omit<TaskPatch, 'actingMode' | 'agentName'>): Promise<TaskWriteResult> {
    return this.request('POST', this.space(spaceId, `/tasks/${encodeURIComponent(taskId)}`), routes.updateTask.response, { ...patch, actingMode: 'direct' });
  }

  /** Take a task no one has (api.ts takeTask): `taken` false means another member has it, which is an outcome and not an error. */
  async takeTask(spaceId: string, taskId: string): Promise<TaskTakeResult> {
    return this.request('POST', this.space(spaceId, `/tasks/${encodeURIComponent(taskId)}/take`), routes.takeTask.response, { actingMode: 'direct' });
  }

  /** Everyone's tasks still to be done, in every space the member is in, and with `finishedSince` the ones finished since (api.ts allTasks, 2026-12-19; 2026-12-20). */
  async allTasks(opts: { finishedSince?: string } = {}): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    const qs = opts.finishedSince ? `?${new URLSearchParams({ finishedSince: opts.finishedSince }).toString()}` : '';
    return this.request('GET', `${routes.allTasks.path}${qs}`, routes.allTasks.response);
  }

  /** The member's own live tasks, and the ones waiting for their review, in every space they are in (api.ts myTasks). */
  async myTasks(): Promise<{ tasks: Task[]; refs: TaskRefInfo[] }> {
    return this.request('GET', routes.myTasks.path, routes.myTasks.response);
  }

  // --- the org chart (api.ts, 2026-12-01, "pods, org charts and tasks"; positions and named teams since 2026-12-02) ---

  /** The org chart as this member may see it: the positions and named teams whose channels they can read (api.ts getChart). Read it again on a `chart_changed` frame. */
  async getChart(): Promise<Chart> {
    return this.request('GET', routes.getChart.path, routes.getChart.response);
  }

  /**
   * Apply a batch of chart changes, in order, all or none (api.ts applyChart).
   * A person's direct act: Harbor refuses it from an agent, and from a member
   * who manages none of the positions it changes, with why. `proposal` names the
   * proposal these changes came from, which is then marked applied.
   */
  async applyChart(ops: ChartOp[], proposal?: { spaceId: string; id: string }): Promise<ChartApplyResult> {
    return this.request('POST', routes.applyChart.path, routes.applyChart.response, { ops, ...(proposal ? { proposal } : {}), actingMode: 'direct' });
  }

  /** Propose chart changes for a person to apply (api.ts proposeChart): `ops`, or a `template` with `leads`. Its card is posted in the space; nothing on the chart changes. */
  async proposeChart(spaceId: string, input: Omit<ProposeChart, 'actingMode' | 'agentName'>): Promise<ChartProposeResult> {
    return this.request('POST', this.space(spaceId, '/chart-proposals'), routes.proposeChart.response, { ...input, actingMode: 'direct' });
  }

  /** Dismiss an open proposal (api.ts dismissChartProposal); one already applied or dismissed answers as it stands. */
  async dismissChartProposal(spaceId: string, proposalId: string): Promise<ChartProposal> {
    return (await this.request('POST', this.space(spaceId, `/chart-proposals/${encodeURIComponent(proposalId)}/dismiss`), routes.dismissChartProposal.response, { actingMode: 'direct' })).proposal;
  }

  // --- autonomous spaces (api.ts, 2026-12-02, "autonomous channels") ---

  /** Make a space autonomous with `dri` as its DRI, give it another, or (`null`) make it regular (api.ts setAutonomy). `charter` writes CHARTER.md when there is none. */
  async setAutonomy(spaceId: string, dri: string | null, charter?: string): Promise<Space> {
    return (await this.request('PUT', this.space(spaceId, '/autonomy'), routes.setAutonomy.response, { dri, ...(charter ? { charter } : {}), actingMode: 'direct' })).space;
  }

  // --- spaces that report to spaces (api.ts, 2026-12-18, "channel agents joining other channels") ---

  /** Name the space this one reports to, with the agent there its reports go to, or (`null`) report to none (api.ts setReportsTo). */
  async setReportsTo(spaceId: string, reportsTo: string | null, agent?: string): Promise<Space> {
    return (await this.request('PUT', this.space(spaceId, '/reports-to'), routes.setReportsTo.response, { spaceId: reportsTo, ...(agent ? { agent } : {}), actingMode: 'direct' })).space;
  }

  /** Who a space reports to and which spaces report to it, named when the reader may read them (api.ts getReporting; 2026-12-22, the phone's read-only Reports to, #1774). */
  async getReporting(spaceId: string): Promise<Reporting> {
    return this.request('GET', this.space(spaceId, '/reporting'), routes.getReporting.response);
  }

  async archiveThread(spaceId: string, rootMessageId: string, archived: boolean): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/threads/${encodeURIComponent(rootMessageId)}/archive`),
        routes.archiveThread.response,
        { archived, actingMode: 'direct' },
      )
    ).root;
  }

  /** Mark a thread as a session, retitle it, or unmark it with null (api.ts setSession, 2026-11-05). */
  async setSession(spaceId: string, rootMessageId: string, session: { title: string } | null): Promise<Message> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/threads/${encodeURIComponent(rootMessageId)}/session`),
        routes.setSession.response,
        { session, actingMode: 'direct' },
      )
    ).root;
  }

  /** The member's threads in every space they are in, newest activity first; archived ones with `archived` (api.ts myThreads). */
  async myThreads(archived = false): Promise<ThreadListing[]> {
    return (await this.request('GET', `${routes.myThreads.path}${archived ? '?archived=true' : ''}`, routes.myThreads.response)).threads;
  }

  async listArchivedThreads(spaceId: string): Promise<Message[]> {
    return (await this.request('GET', this.space(spaceId, '/archived-threads'), routes.listArchivedThreads.response)).threads;
  }

  async manageTopic(spaceId: string, topicId: string, action: ManageTopicAction): Promise<Topic> {
    return (
      await this.request(
        'POST',
        this.space(spaceId, `/topics/${encodeURIComponent(topicId)}`),
        routes.manageTopic.response,
        action,
      )
    ).topic;
  }
}
