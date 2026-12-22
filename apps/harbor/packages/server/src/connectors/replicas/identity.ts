import { createRemoteJWKSet, decodeJwt, jwtVerify, type JWTVerifyGetKey } from 'jose';
import type { Member } from '@rowboat/spaces-protocol';
import type { AuthIdentity } from '../../auth.js';
import { HarborError } from '../../errors.js';
import type { Store } from '../../store.js';

// Replicas workspace identity (2026-12-10,
// https://docs.replicas.dev/features/workspaces/workspace-identity). Until now
// a Replicas environment's MCP server held one agent's rbk_ key, pasted by
// hand, so every Rowboat agent sharing the environment posted as that one: in
// shared spaces under the wrong name, and in its own owner's DM not at all
// (seen 2026-12-10, sparta-cloud on Ramnique's "Claude Code" key). Now the
// environment's MCP server is set to "Workspace identity" with the org's URL
// as audience, and Replicas attaches a 15-minute RS256 token naming the
// workspace to every request. Harbor verifies it and acts as the agent whose
// connector created that workspace, exactly as that agent's own key would.
// A workspace Rowboat did not create is refused: before, any workspace on the
// environment got the tools.

export const REPLICAS_ISSUER = 'https://api.replicas.dev';

/** The clock skew Replicas's docs allow on `exp` and `nbf`. */
const SKEW_SECONDS = 30;

export interface WorkspaceIdentityOptions {
  /** The issuer the tokens carry: Replicas Cloud's, or a stand-in in tests. */
  issuer?: string;
  /** Its public keys; default `<issuer>/.well-known/jwks.json`. */
  jwks?: JWTVerifyGetKey;
}

export interface WorkspaceIdentityDeps {
  store: Store;
  /** The org's public URL: the audience its environments are set to, matched exactly. */
  audience(): string;
  /** The Replicas organization an agent's Replicas key belongs to, or undefined when it has no key or Replicas won't say. */
  replicasOrganization(agentId: string): Promise<string | undefined>;
}

/**
 * One key set per issuer for the whole process, shared by every org. jose
 * caches it by kid and refetches on an unknown kid, rate-limited, so Replicas
 * rotating its keys needs nothing from us.
 */
const keySets = new Map<string, JWTVerifyGetKey>();
function keysOf(issuer: string): JWTVerifyGetKey {
  let keys = keySets.get(issuer);
  if (!keys) keySets.set(issuer, (keys = createRemoteJWKSet(new URL(`${issuer}/.well-known/jwks.json`))));
  return keys;
}

/** What a verified token says: Replicas's own ids, never ours. */
interface WorkspaceClaims {
  organizationId: string;
  workspaceId: string;
}

/** Verifies Replicas workspace tokens for one org and resolves each to the agent that owns its workspace. */
export class ReplicasWorkspaceIdentity {
  readonly issuer: string;
  private readonly jwks: JWTVerifyGetKey;

  constructor(
    private readonly deps: WorkspaceIdentityDeps,
    options: WorkspaceIdentityOptions = {},
  ) {
    this.issuer = options.issuer ?? REPLICAS_ISSUER;
    this.jwks = options.jwks ?? keysOf(this.issuer);
  }

  /** Whether the bearer is a JWT Replicas claims to have issued: the unverified look that routes it here. */
  claims(bearer: string): boolean {
    if (bearer.split('.').length !== 3) return false;
    try {
      return decodeJwt(bearer).iss === this.issuer;
    } catch {
      return false;
    }
  }

  async authenticate(bearer: string): Promise<AuthIdentity> {
    let payload: Record<string, unknown>;
    try {
      ({ payload } = await jwtVerify(bearer, this.jwks, {
        issuer: this.issuer,
        audience: this.deps.audience(),
        algorithms: ['RS256'],
        clockTolerance: SKEW_SECONDS,
        requiredClaims: ['exp', 'nbf'],
      }));
    } catch {
      throw new HarborError('unauthorized', 'invalid or expired Replicas workspace token');
    }
    const { organization_id: organizationId, workspace_id: workspaceId } = payload;
    if (typeof organizationId !== 'string' || !organizationId || typeof workspaceId !== 'string' || !workspaceId) {
      throw new HarborError('unauthorized', 'Replicas workspace token names no workspace');
    }
    return { iss: this.issuer, sub: JSON.stringify({ organizationId, workspaceId } satisfies WorkspaceClaims) };
  }

  /** The agent whose Replicas connector created the workspace, in the Replicas org its key belongs to. */
  async resolveMember(identity: AuthIdentity): Promise<Member> {
    const { organizationId, workspaceId } = JSON.parse(identity.sub) as WorkspaceClaims;
    const refuse = (why: string): never => {
      throw new HarborError('unauthorized', `Replicas workspace ${workspaceId}: ${why}`);
    };
    const owners = await this.deps.store.findConnectionWorkspace(workspaceId);
    const agents = (await Promise.all(owners.map((id) => this.deps.store.getMember(id)))).filter(
      (m): m is Member => !!m && m.kind === 'agent' && m.agentConnection === 'replicas' && !m.deactivatedAt && !m.removedAt,
    );
    // One workspace is one thread of one agent; two claimants would mean a record we can't trust.
    if (agents.length !== 1) return refuse(agents.length ? 'claimed by more than one agent' : 'not started by a Rowboat agent');
    const agent = agents[0]!;
    if ((await this.deps.replicasOrganization(agent.id)) !== organizationId) return refuse(`not in ${agent.displayName}'s Replicas organization`);
    return agent;
  }
}
