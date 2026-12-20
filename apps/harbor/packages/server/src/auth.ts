import type { Member } from '@rowboat/spaces-protocol';
import { AGENT_KEY_PREFIX, hashAgentKey } from './agent-keys.js';
import { HarborError } from './errors.js';
import { canSignIn, enforce } from './policy.js';
import type { Store } from './store.js';

// The auth-driver boundary (spec §4). Two steps the dev stub used to conflate:
//
//   authenticate(token)        → identity (iss, sub, profile claims)
//   resolveMember(identity)    → member of THIS org, or not_a_member
//
// The `dev` driver below keeps the stub behavior (bearer `dev-<memberId>` IS
// the identity; first sight creates the member) — it runs every existing test
// and stays the local-dev default, guarded by a loud warning in main.ts. The
// real driver is auth-oidc.ts: pinned issuer, JWKS-verified JWTs, and a
// lookup that NEVER auto-creates — a valid token with no mapping is the
// not_a_member state the invite ceremony converts.

/** Who the token proves you are. `iss` namespaces `sub` (spec §4). */
export interface AuthIdentity {
  iss: string;
  sub: string;
  /** IdP-verified profile claims, used to seed displayName at invite binding. */
  email?: string;
  name?: string;
  /**
   * The OAuth client the token was issued to (its `client_id` claim), when it
   * came from the authorization server's OAuth flow rather than a sign-in of
   * Rowboat's own (2026-12-20): an owner may have signed an agent in with it.
   */
  clientId?: string;
}

export interface AuthDriver {
  /**
   * Validate credentials → identity. `queryToken` supports the WS face
   * (browsers cannot set headers on WebSocket upgrades).
   * Throws HarborError('unauthorized') for missing/invalid/expired tokens.
   */
  authenticate(authorization: string | undefined, queryToken?: string | null): Promise<AuthIdentity>;
  /** Identity → member. Throws HarborError('not_a_member') when unmapped. */
  resolveMember(store: Store, identity: AuthIdentity): Promise<Member>;
  /**
   * RFC 9728 protected-resource metadata source. Undefined = no AS configured
   * (dev driver): the well-known route 404s and 401s carry no pointer.
   */
  metadata?(): { authorizationServers: string[] } | undefined;
}

/**
 * A driver bound to one org's store — what the faces receive. They
 * authenticate and resolve; the store never reaches them, so the service is
 * the only door to data by construction (CONTRACT.md "one core, three doors").
 */
export interface OrgAuth {
  authenticate(authorization: string | undefined, queryToken?: string | null): Promise<AuthIdentity>;
  resolveMember(identity: AuthIdentity): Promise<Member>;
  /** RFC 9728 metadata; undefined under the dev driver (no AS). */
  metadata(): { authorizationServers: string[] } | undefined;
}

export async function rememberProfileEmail(store: Store, member: Member, identity: AuthIdentity) {
  if (member.kind === 'human') await store.recordProfileEmail(member.id, identity.email?.trim().toLowerCase() || null);
}

/**
 * A platform's tokens naming its workspaces (Replicas workspace identity,
 * 2026-12-10): `claims` is the unverified look that routes a bearer to it;
 * `authenticate` verifies; `resolveMember` finds the agent that owns the
 * workspace. Implemented by connectors/replicas/identity.ts.
 */
export interface WorkspaceTokens {
  readonly issuer: string;
  claims(bearer: string): boolean;
  authenticate(bearer: string): Promise<AuthIdentity>;
  resolveMember(identity: AuthIdentity): Promise<Member>;
}

export function bindAuth(driver: AuthDriver, store: Store, canWrite = () => true, workspaces?: WorkspaceTokens): OrgAuth {
  return {
    authenticate: async (authorization, queryToken) => {
      // Agent keys (spec §4 Agent members, 2026-09-29) are the org's own
      // credential, checked ahead of any driver: an rbk_ bearer is never a
      // JWT or a dev token, and every face (REST, live, MCP) gets agents
      // through this one door.
      const bearer = bearerOf(authorization, queryToken);
      if (bearer?.startsWith(AGENT_KEY_PREFIX)) {
        const key = await store.getAgentKeyByHash(hashAgentKey(bearer));
        if (!key || key.revokedAt) throw new HarborError('unauthorized', 'unknown or revoked agent key');
        return { iss: AGENT_KEY_ISSUER, sub: key.id };
      }
      // A workspace's token, ahead of the driver too: it acts as the agent that owns the workspace, as that agent's key would.
      if (bearer && workspaces?.claims(bearer)) return workspaces.authenticate(bearer);
      return driver.authenticate(authorization, queryToken);
    },
    resolveMember: async (identity) => {
      if (identity.iss === AGENT_KEY_ISSUER) return resolveAgentKey(store, identity.sub);
      if (workspaces && identity.iss === workspaces.issuer) return workspaces.resolveMember(identity);
      const member = await driver.resolveMember(store, identity);
      enforce(canSignIn(member));
      // An agent its owner signed in with this OAuth client (2026-12-20, Muse): the token acts as the agent.
      if (identity.clientId) {
        const agent = await resolveOAuthAgent(store, member, identity.clientId, canWrite());
        if (agent) return agent;
      }
      if (canWrite()) await rememberProfileEmail(store, member, identity);
      return member;
    },
    metadata: () => driver.metadata?.(),
  };
}

/** The issuer an agent key's identity carries: not a URL, so no IdP's `iss` can ever equal it. */
export const AGENT_KEY_ISSUER = 'harbor:agent-key';

/** How often a key's last use is recorded: a busy agent writes at most this often. */
const TOUCH_EVERY_MS = 60 * 60 * 1000;

function bearerOf(authorization: string | undefined, queryToken?: string | null): string | undefined {
  if (authorization?.startsWith('Bearer ')) return authorization.slice('Bearer '.length);
  return queryToken ?? undefined;
}

/** A key id → its agent, re-checked (revoked since authenticate, or no longer an agent → unauthorized). */
async function resolveAgentKey(store: Store, keyId: string): Promise<Member> {
  const key = await store.getAgentKey(keyId);
  const agent = key && !key.revokedAt ? await store.getMember(key.agentId) : undefined;
  if (!key || !agent || agent.kind !== 'agent' || agent.deactivatedAt || agent.removedAt) throw new HarborError('unauthorized', 'unknown or revoked agent key');
  const now = new Date();
  await store.touchAgentKey(key.id, now.toISOString(), new Date(now.getTime() - TOUCH_EVERY_MS).toISOString());
  return agent;
}

/**
 * The agent an owner signed in with an OAuth client, re-checked on every use:
 * a deleted agent, or one that changed hands, is no longer reachable this way
 * and the token is the person's again.
 */
async function resolveOAuthAgent(store: Store, owner: Member, clientId: string, canWrite: boolean): Promise<Member | undefined> {
  const link = await store.getAgentOAuthLink(owner.id, clientId);
  if (!link) return undefined;
  const agent = await store.getMember(link.agentId);
  if (!agent || agent.kind !== 'agent' || agent.ownerId !== owner.id || agent.deactivatedAt || agent.removedAt) return undefined;
  if (canWrite) {
    const now = new Date();
    await store.touchAgentOAuthLink(owner.id, clientId, now.toISOString(), new Date(now.getTime() - TOUCH_EVERY_MS / 60).toISOString());
  }
  return agent;
}

/** What a request's credentials resolve to on an org. */
export interface Principal {
  identity: AuthIdentity;
  member: Member;
}

export interface RequestCredentials {
  authorization: string | undefined;
  /** The WS face's substitute for the header (browsers cannot set headers on upgrades). */
  queryToken?: string | null;
}

/**
 * The two-step dance every face runs, in one place: bearer → identity →
 * member of THIS org. Throws the driver's HarborErrors (unauthorized,
 * not_a_member). `allowUnmapped` is for the one route whose caller may be
 * authenticated-but-not-yet-a-member — accept-invite — where the identity
 * comes back with no member instead of not_a_member.
 */
export async function authenticateRequest(auth: OrgAuth, credentials: RequestCredentials): Promise<Principal>;
export async function authenticateRequest(
  auth: OrgAuth,
  credentials: RequestCredentials,
  opts: { allowUnmapped: true },
): Promise<{ identity: AuthIdentity; member?: Member }>;
export async function authenticateRequest(
  auth: OrgAuth,
  credentials: RequestCredentials,
  opts?: { allowUnmapped: true },
): Promise<{ identity: AuthIdentity; member?: Member }> {
  const identity = await auth.authenticate(credentials.authorization, credentials.queryToken);
  try {
    return { identity, member: await auth.resolveMember(identity) };
  } catch (err) {
    if (opts?.allowUnmapped && err instanceof HarborError && err.code === 'not_a_member') return { identity };
    throw err;
  }
}

// --- RFC 9728, spelled once for every face -------------------------------------

/** The 401's pointer at the resource metadata, so MCP-style clients find the OAuth dance mechanically. */
export function wwwAuthenticate(origin: string): string {
  return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
}

/** The protected-resource metadata document: the org (or the apex) names its authorization server(s). */
export function protectedResourceMetadata(
  origin: string,
  authorizationServers: string[],
): { resource: string; authorization_servers: string[]; bearer_methods_supported: string[] } {
  return { resource: origin, authorization_servers: authorizationServers, bearer_methods_supported: ['header'] };
}

// --- dev driver --------------------------------------------------------------

export const DEV_ISSUER = 'dev';

export function parseDevToken(authorization: string | undefined, queryToken?: string | null): string {
  const raw = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length) : (queryToken ?? undefined);
  if (!raw) throw new HarborError('unauthorized', 'missing bearer token');
  if (!raw.startsWith('dev-')) {
    throw new HarborError('unauthorized', 'this Harbor accepts dev-<memberId> tokens only (dev auth)');
  }
  const memberId = raw.slice('dev-'.length);
  if (!memberId) throw new HarborError('unauthorized', 'empty member id in dev token');
  return memberId;
}

/** First sight of a dev token creates the member — the stub's stand-in for the invite ceremony. */
export async function ensureMember(store: Store, memberId: string): Promise<Member> {
  const existing = await store.getMember(memberId);
  if (existing) return existing;
  const member: Member = { id: memberId, displayName: prettify(memberId), role: 'member', kind: 'human' };
  await store.putMember(member);
  return member;
}

export class DevAuthDriver implements AuthDriver {
  async authenticate(authorization: string | undefined, queryToken?: string | null): Promise<AuthIdentity> {
    return { iss: DEV_ISSUER, sub: parseDevToken(authorization, queryToken) };
  }

  async resolveMember(store: Store, identity: AuthIdentity): Promise<Member> {
    return ensureMember(store, identity.sub);
  }
}

function prettify(id: string): string {
  const name = id
    .split(/[-_.]+/)
    .filter(Boolean)
    .map((w) => (w[0]?.toUpperCase() ?? '') + w.slice(1))
    .join(' ');
  return name || id;
}
