import { randomInt } from 'node:crypto';
import { siteAssociation } from './http.js';
import { Hono } from 'hono';
import { protectedResourceMetadata, wwwAuthenticate, type AuthDriver } from './auth.js';
import { consentPageHtml } from './consent.js';
import { webCors } from './cors.js';
import { WATCH_CONNECTION, routes } from '@rowboat/spaces-protocol';
import { clearedSessionCookie, sessionCookie, sessionToken, type SessionCookieConfig } from './session.js';
import type { OrgConfig, OrgDirectory } from './directory.js';
import { HarborError } from './errors.js';
import { publicOrigin } from './origin.js';
import { PgStore } from './pg-store.js';
import type { HarborService } from './service.js';
import type { SqlDb } from './sql.js';

// The deployment face, served on the APEX domain (spaces.rowboatlabs.com) —
// as opposed to org subdomains. Self-serve org creation, free (decided
// 2026-08-20: no billing norms for now; /internal + limit knobs are parked
// until the knob discussion lands, and a billing world later puts a check in
// front of these same calls rather than replacing them).
//
// Auth here is IDENTITY-level only (the deployment's AS): creating an org is
// the one act with no org to be a member of yet. The (iss, sub) becomes the
// org's provisioned first admin. Tokens from a shared AS realm are
// deliberately realm-generic (spike finding), so the token that created an
// org works at the org's own subdomain immediately.

const SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,38}[a-z0-9])?$/;
const RESERVED_SLUGS = new Set([
  'www', 'api', 'app', 'apex', 'internal', 'admin', 'mail', 'smtp', 'ftp',
  'auth', 'oauth', 'consent', 'status', 'docs', 'help', 'support', 'billing',
]);

export interface ApexDeps {
  db: SqlDb;
  directory: OrgDirectory;
  auth: AuthDriver;
  /**
   * The org's assembled service (runtime.ts, through the deployment's
   * per-org cache): a new org's landing space is seeded on the exact wiring
   * that will serve it, and its runtime is warm before its first request.
   */
  serviceFor(org: OrgConfig): Promise<HarborService>;
  /** e.g. spaces.rowboatlabs.com — org domains are `<slug>.<apexDomain>`. */
  apexDomain: string;
  /** The deployment's AS — every created org pins this issuer. */
  issuer: string;
  /**
   * Mounts /oauth/consent here. The AS has ONE consent URL per project and
   * the page is org-agnostic (it only talks to the AS), so the apex is its
   * home — point the AS's authorization/consent URL at
   * https://<apexDomain>/oauth/consent.
   */
  consentPublishableKey?: string;
  /** Browser origins allowed to call the apex cross-origin (cors.ts). */
  webOrigins?: readonly string[];
}

export function buildApexApp(deps: ApexDeps): Hono {
  const app = new Hono();

  app.onError((err, c) => {
    const e = err instanceof HarborError ? err : new HarborError('internal', 'unexpected error');
    if (!(err instanceof HarborError)) console.error('[harbor] apex error:', err);
    if (e.code === 'unauthorized') c.header('WWW-Authenticate', wwwAuthenticate(publicOrigin(c)));
    return c.json(e.toBody(), e.status as 400);
  });

  app.use('*', webCors(deps.webOrigins ?? []));
  // The web app's session (session.ts) is minted here, scoped to the apex
  // domain, so one cookie covers the apex and every org beneath it.
  const session: SessionCookieConfig = { webOrigins: new Set(deps.webOrigins ?? []), domain: deps.apexDomain };
  /** The header, else the session cookie from a listed origin. */
  const identityOf = (c: { req: { header(name: string): string | undefined } }) => {
    const authorization = c.req.header('authorization');
    const cookie = authorization ? undefined : sessionToken({ cookie: c.req.header('cookie'), origin: c.req.header('origin') }, session.webOrigins);
    return deps.auth.authenticate(authorization, cookie);
  };

  app.post(routes.createSession.path, async (c) => {
    const authorization = c.req.header('authorization');
    if (!authorization?.startsWith('Bearer ')) throw new HarborError('unauthorized', 'a session starts from a bearer in the Authorization header');
    await deps.auth.authenticate(authorization);
    const cookie = sessionCookie(authorization.slice('Bearer '.length), session);
    c.header('set-cookie', cookie.header);
    return c.json({ ok: true, ...(cookie.expiresAt ? { expiresAt: cookie.expiresAt } : {}) });
  });

  app.delete(routes.deleteSession.path, (c) => {
    c.header('set-cookie', clearedSessionCookie(session));
    return c.json({ ok: true });
  });

  app.get('/.well-known/apple-app-site-association', siteAssociation);
  app.get('/apple-app-site-association', siteAssociation);
  app.get('/v1/health', (c) => c.json({ ok: true, apex: deps.apexDomain }));

  if (deps.consentPublishableKey) {
    const publishableKey = deps.consentPublishableKey;
    app.get('/oauth/consent', (c) =>
      c.html(consentPageHtml({ issuer: deps.issuer, publishableKey, orgName: deps.apexDomain })),
    );
  }

  // Same discovery shape as an org, so the app's existing OAuth dance works
  // against the apex unchanged.
  app.get('/.well-known/oauth-protected-resource', (c) => {
    return c.json(protectedResourceMetadata(publicOrigin(c), [deps.issuer]));
  });

  /**
   * A new org's general gets its own agent, turned on as its founder
   * (2026-12-02, "agent onboarding" in rowboat): the founder lands in general
   * and is greeted by the agent, which sets up the rest in the chat. Best
   * effort, like the founder turning it on: where the deployment has no model
   * or the founder no Rowboat account to bill, general starts without one.
   */
  async function welcomeFounder(org: OrgConfig, founderId: string): Promise<void> {
    try {
      const service = await deps.serviceFor(org);
      if (!service.spaceAgentAvailable) return;
      const general = (await new PgStore(deps.db, org.id).listDefaultSpaces()).find((s) => s.isDefault);
      if (general) await service.setSpaceAgent({ memberId: founderId }, general.id, { enabled: true, actingMode: 'direct' });
    } catch (err) {
      console.error(`[harbor] could not turn on general's agent in ${org.id}:`, err instanceof Error ? err.message : err);
    }
  }

  /** Create an org: {name, slug} → org at slug.<apexDomain>, caller = first admin. */
  app.post('/v1/orgs', async (c) => {
    const identity = await identityOf(c);
    const body = (await c.req.json().catch(() => ({}))) as { name?: unknown; slug?: unknown };
    const name = typeof body.name === 'string' ? body.name.trim() : '';
    const slug = typeof body.slug === 'string' ? body.slug.trim().toLowerCase() : '';
    if (name.length < 1 || name.length > 128) throw new HarborError('invalid_request', 'name must be 1–128 characters');
    if (!SLUG_RE.test(slug)) {
      throw new HarborError('invalid_request', 'slug must be 1–40 characters: lowercase letters, digits, inner hyphens');
    }
    if (RESERVED_SLUGS.has(slug)) throw new HarborError('invalid_request', `"${slug}" is reserved`);

    const domain = `${slug}.${deps.apexDomain}`;
    let org;
    try {
      org = await deps.directory.createOrg({
        name,
        domains: [domain],
        issuer: deps.issuer,
        firstAdmin: { iss: identity.iss, sub: identity.sub, displayName: adminDisplayName(identity) },
      });
    } catch (err) {
      if (err instanceof Error && /already routes/.test(err.message)) {
        throw new HarborError('invalid_request', `"${slug}" is taken`);
      }
      throw err;
    }
    const store = new PgStore(deps.db, org.id);
    const member = await store.getMemberByIdentity(identity.iss, identity.sub);
    if (org.created && member) await welcomeFounder(org, member.id);
    return c.json({
      org: { id: org.id, name: org.name, address: domain },
      member: { id: member?.id ?? '', displayName: member?.displayName ?? '', role: 'admin' },
    });
  });

  app.get('/v1/links/:kind/:id', async (c) => {
    const { kind, id } = c.req.param();
    if (!['s', 'u', 'join'].includes(kind)) throw new HarborError('not_found', 'unknown link kind');
    const address = await deps.directory.domainForLink(kind, id);
    if (!address) throw new HarborError('not_found', 'unknown link');
    return c.json({ address });
  });

  app.post('/v1/orgs/ensure', async (c) => {
    const identity = await identityOf(c);
    const displayName = adminDisplayName(identity);
    const first = (identity.name?.trim().split(/\s+/)[0] || identity.email?.split(/[@._+\-]/)[0] || '').slice(0, 115);
    const name = first ? first[0]!.toLocaleUpperCase() + first.slice(1) + "'s space" : 'My space';
    const prefix = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 35).replace(/^-+|-+$/g, '') || 'space';
    for (let attempt = 0; ; attempt++) {
      const suffix = randomInt(36 ** 4).toString(36).padStart(4, '0');
      try {
        const org = await deps.directory.createOrg({
          name, domains: [`${prefix}-${suffix}.${deps.apexDomain}`], issuer: deps.issuer,
          firstAdmin: { iss: identity.iss, sub: identity.sub, displayName }, onlyIfFirstMembership: true,
        });
        const member = org.created ? await new PgStore(deps.db, org.id).getMemberByIdentity(identity.iss, identity.sub) : undefined;
        if (org.created && member) await welcomeFounder(org, member.id);
        break;
      } catch (err) {
        if (!(err instanceof HarborError) || !err.message.includes('already routes') || attempt >= 2) throw err;
      }
    }
    return c.json({ orgs: await deps.directory.listOrgsForIdentity(identity.iss, identity.sub) });
  });

  /** The caller's orgs on this deployment — what the app lists after sign-in. */
  // Signing an agent in on the consent page (2026-12-20, Muse): the page is
  // served here, the apex, so it asks here for the person's agents in every
  // org, and links through that org's own service as that person.
  app.get(routes.listSignInAgents.path, async (c) => {
    const identity = await identityOf(c);
    const agents: Array<{ orgId: string; orgName: string; agentId: string; displayName: string; agentKind?: string }> = [];
    for (const row of await deps.directory.listOrgsForIdentity(identity.iss, identity.sub)) {
      const org = await deps.directory.getById(row.id);
      if (!org) continue;
      const service = await deps.serviceFor(org);
      const listing = await service.listAgents({ memberId: row.memberId }).catch(() => []);
      for (const { agent } of listing) {
        if (agent.ownerId !== row.memberId || agent.agentConnection !== WATCH_CONNECTION || agent.deactivatedAt || agent.removedAt) continue;
        agents.push({ orgId: org.id, orgName: org.name, agentId: agent.id, displayName: agent.displayName, ...(agent.agentKind ? { agentKind: agent.agentKind } : {}) });
      }
    }
    return c.json(routes.listSignInAgents.response.parse({ agents }));
  });
  app.put(routes.linkSignInAgent.path, async (c) => {
    const identity = await identityOf(c);
    const { orgId, agentId } = routes.linkSignInAgent.params.parse(c.req.param());
    const input = routes.linkSignInAgent.request.safeParse(await c.req.json().catch(() => ({})));
    if (!input.success) throw new HarborError('invalid_request', 'clientId is required');
    const row = (await deps.directory.listOrgsForIdentity(identity.iss, identity.sub)).find((r) => r.id === orgId);
    const org = row ? await deps.directory.getById(orgId) : undefined;
    if (!row || !org) throw new HarborError('not_found', 'no such org');
    await (await deps.serviceFor(org)).linkAgentOAuth({ memberId: row.memberId }, agentId, input.data.clientId);
    return c.json({ ok: true });
  });

  app.get('/v1/orgs', async (c) => {
    const identity = await identityOf(c);
    // One statement over the identity table, whatever the number of orgs on the deployment (2026-09-22).
    return c.json({ orgs: await deps.directory.listOrgsForIdentity(identity.iss, identity.sub) });
  });

  /**
   * Account deletion, minimal v1 (2026-10-08, App Store 5.1.1(v)): the caller
   * leaves every org on the deployment — each member deactivated in place
   * (core/spaces.ts deactivateSelf). The app calls this before the account
   * API bans the login, while the token is still good. Idempotent: a repeat
   * finds no orgs and returns an empty list.
   */
  app.delete('/v1/me', async (c) => {
    const identity = await deps.auth.authenticate(c.req.header('authorization'));
    const rows = await deps.directory.listOrgsForIdentity(identity.iss, identity.sub);
    for (const row of rows) {
      const org = await deps.directory.getById(row.id);
      if (!org) continue;
      const service = await deps.serviceFor(org);
      await service.deactivateSelf({ memberId: row.memberId });
    }
    return c.json({ deactivated: rows.map((r) => r.id) });
  });

  return app;
}

function adminDisplayName(identity: { sub: string; email?: string; name?: string }): string {
  const name = identity.name?.trim();
  if (name) return name.slice(0, 128);
  const local = identity.email?.split('@')[0];
  if (local) return local.slice(0, 128);
  return identity.sub.slice(0, 24);
}
