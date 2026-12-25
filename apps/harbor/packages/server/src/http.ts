import { Hono, type Context } from 'hono';
import { agentOnlyMcpToolNames, MAX_SLACK_ZIP_BYTES, routes } from '@rowboat/spaces-protocol';
import type { z } from 'zod';
import { authenticateRequest, protectedResourceMetadata, wwwAuthenticate, type AuthIdentity, type OrgAuth } from './auth.js';
import { consentPageHtml } from './consent.js';
import { webCors } from './cors.js';
import { clearedSessionCookie, sessionCookie, sessionToken, type SessionCookieConfig } from './session.js';
import { MAX_PROFILE_IMAGE_BYTES } from './core/images.js';
import { HarborError } from './errors.js';
import { runMcpTool } from './mcp.js';
import { publicOrigin } from './origin.js';
import { MAX_DELIVERY_BYTES } from './core/connections.js';
import type { HarborService } from './service.js';

// The render face: every route in the protocol's api.ts, nothing more. Bodies
// and queries are validated with the contract schemas; responses are validated
// too before they leave, so contract drift fails loudly in the stub instead of
// silently in a client.

type Env = { Variables: { memberId: string; agent?: boolean; identity?: AuthIdentity; viaSession?: boolean } };
const MAX_BODY_BYTES = 2 * 1024 * 1024;
/** Uploads only (raw-bytes route). 100MB across the board — dogfood decision 2026-08-24. */
const DEFAULT_MAX_BLOB_BYTES = 100 * 1024 * 1024;
/** A service's alert is a small JSON event (spec §8 Alerts, 2026-10-03). */
const MAX_HOOK_BYTES = 256 * 1024;

function parseWith<S extends z.ZodType>(schema: S, value: unknown): z.infer<S> {
  const r = schema.safeParse(value);
  if (!r.success) {
    throw new HarborError('invalid_request', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  return r.data;
}

async function body<S extends z.ZodType>(c: Context<Env>, schema: S): Promise<z.infer<S>> {
  const len = Number(c.req.header('content-length') ?? '0');
  if (len > MAX_BODY_BYTES) throw new HarborError('payload_too_large', 'request body too large');
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new HarborError('invalid_request', 'body is not valid JSON');
  }
  return parseWith(schema, raw);
}

async function slackImportBody(c: Context<Env>) {
  const limit = Math.ceil(MAX_SLACK_ZIP_BYTES / 3) * 4 + 65536;
  if (Number(c.req.header('content-length') ?? '0') > limit) throw new HarborError('payload_too_large', 'Import request too large');
  const reader = c.req.raw.body?.getReader();
  if (!reader) throw new HarborError('invalid_request', 'Import body required');
  const chunks: Uint8Array[] = []; let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      size += value.byteLength;
      if (size > limit) { await reader.cancel(); throw new HarborError('payload_too_large', 'Import request too large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  let raw: unknown;
  try { raw = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HarborError('invalid_request', 'Invalid JSON'); }
  return parseWith(routes.startSlackImport.request, raw);
}

/** Outbound contract check: the stub refuses to send a shape the schemas don't bless. */
function reply<S extends z.ZodType>(c: Context<Env>, schema: S, data: z.infer<S>) {
  const r = schema.safeParse(data);
  if (!r.success) throw new HarborError('internal', `response failed contract validation: ${r.error.message}`);
  return c.json(r.data as object);
}

/** A blob or an image read: the routes a browser loads with no Origin (an <img>, a link opened in a tab). */
function blobRead(method: string, path: string): boolean {
  return (method === 'GET' || method === 'HEAD') && /^\/v1\/(spaces\/[^/]+\/blobs|images)\/[0-9a-f]{64}$/.test(path);
}

/** A served blob's body: its stream (a store that streams), else its bytes. */
function bodyOf(result: { bytes?: Uint8Array; stream?: ReadableStream<Uint8Array> }): ArrayBuffer | ReadableStream<Uint8Array> {
  if (result.stream) return result.stream;
  const bytes = result.bytes!;
  return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer;
}

// One `Range: bytes=…` request, served as 206 when Harbor serves the bytes
// itself (2026-11-04: a video in a message plays inline, and seeking asks for
// the bytes it jumps to; a presigned store answers ranges on its own).
// Several ranges, or a header that doesn't parse, get the whole blob, as
// RFC 9110 §14.2 allows.
function parseByteRange(header: string | undefined, size: number): { start: number; end: number } | 'unsatisfiable' | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header?.trim() ?? '');
  if (!m || (m[1] === '' && m[2] === '')) return null;
  if (m[1] === '') {
    const n = Number(m[2]);
    return n === 0 || size === 0 ? 'unsatisfiable' : { start: Math.max(0, size - n), end: size - 1 };
  }
  const start = Number(m[1]);
  const end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1);
  if (start >= size) return 'unsatisfiable';
  return end < start ? null : { start, end };
}

/** Bytes start..end (inclusive) of a body; a stream is read only as far as it needs. */
function sliceBody(body: ArrayBuffer | ReadableStream<Uint8Array>, start: number, end: number): ArrayBuffer | ReadableStream<Uint8Array> {
  if (body instanceof ArrayBuffer) return body.slice(start, end + 1);
  const reader = body.getReader();
  let offset = 0;
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) return controller.close();
        const from = Math.max(0, start - offset);
        const to = Math.min(value.byteLength, end + 1 - offset);
        offset += value.byteLength;
        if (to > from) controller.enqueue(value.subarray(from, to));
        if (offset > end) {
          controller.close();
          await reader.cancel();
          return;
        }
        if (to > from) return;
      }
    },
    cancel: (reason) => reader.cancel(reason),
  });
}

function actor(c: Context<Env>): { memberId: string; agent?: boolean } {
  return { memberId: c.get('memberId'), ...(c.get('agent') ? { agent: true } : {}) };
}

export function buildHttpApp(deps: {
  service: HarborService;
  auth: OrgAuth;
  /** Mounts the login/consent page (Supabase-flagship glue; consent.ts). */
  consent?: { issuer: string; publishableKey: string };
  /** Upload cap for the raw-bytes blob route (default 100MB). */
  maxBlobBytes?: number;
  /** Browser origins allowed to call this org cross-origin (cors.ts), and to use the session cookie (session.ts). */
  webOrigins?: readonly string[];
  /** The session cookie's Domain: the apex on a deployment, so one cookie covers every org. */
  sessionCookieDomain?: string;
  /** The Spaces web app, which a browser-opened org link offers beside the desktop app (the landings below). */
  webAppUrl?: string;
}): Hono<Env> {
  const { service, auth, consent } = deps;
  const maxBlobBytes = deps.maxBlobBytes ?? DEFAULT_MAX_BLOB_BYTES;
  const app = new Hono<Env>();

  app.onError((err, c) => {
    const e = err instanceof HarborError ? err : new HarborError('internal', 'unexpected error');
    if (!(err instanceof HarborError)) console.error('[harbor] internal error:', err);
    // RFC 9728: 401s point clients at the resource metadata so any MCP-style
    // client can find the OAuth dance mechanically.
    if (e.code === 'unauthorized' && auth.metadata()) c.header('WWW-Authenticate', wwwAuthenticate(publicOrigin(c)));
    if (e.retryAfter !== undefined) c.header('Retry-After', String(e.retryAfter));
    return c.json(e.toBody(), e.status as 400);
  });

  app.use('*', webCors(deps.webOrigins ?? []));
  const session: SessionCookieConfig = {
    webOrigins: new Set(deps.webOrigins ?? []),
    ...(deps.sessionCookieDomain ? { domain: deps.sessionCookieDomain } : {}),
  };

  // RFC 9728 protected-resource metadata: the org names its authorization
  // server here (the org is only ever a resource server — spec §4). 404 under
  // the dev driver, which has no AS.
  app.get('/.well-known/oauth-protected-resource', (c) => {
    const meta = auth.metadata();
    if (!meta) throw new HarborError('not_found', 'no authorization server configured (dev auth)');
    return c.json(protectedResourceMetadata(publicOrigin(c), meta.authorizationServers));
  });

  // The human moment of the OAuth dance (pre-auth by nature — the person is
  // here to GET a session). The AS's authorize endpoint redirects browsers
  // here with an authorization_id.
  if (consent) {
    app.get('/oauth/consent', (c) =>
      c.html(consentPageHtml({ ...consent, orgName: service.org.name })),
    );
  }

  const credentialsOf = (c: Context<Env>) => {
    const authorization = c.req.header('authorization');
    const query = new URL(c.req.url).searchParams.get('token');
    // The web app's cookie (session.ts) counts only when neither the header
    // nor a query token came, and only from a listed origin. A blob read may
    // come with no Origin at all: an <img>, or a link opened in a tab.
    const cookie = authorization || query
      ? undefined
      : sessionToken({ cookie: c.req.header('cookie'), origin: c.req.header('origin') }, session.webOrigins, { originless: blobRead(c.req.method, c.req.path) });
    return { credentials: { authorization, queryToken: query ?? cookie }, cookie };
  };

  // Auth on everything under /v1 except pre-auth invite resolution (spec §4)
  // and the health probe. Accept-invite is the one route whose caller is
  // legitimately authenticated-but-not-yet-a-member: it gets the identity and
  // the handler runs the bind ceremony instead.
  app.use('/v1/*', async (c, next) => {
    if (c.req.path === routes.resolveInvite.path || c.req.path === '/v1/health' || c.req.path === routes.createSession.path) return next();
    // A service's alert carries no bearer: the secret in its address is the credential (spec §8 Alerts, 2026-10-03).
    if (c.req.path.startsWith('/v1/hooks/')) return next();
    // The public face (2026-12-25): its reads take no credential, and its one post checks its own.
    if (c.req.path.startsWith('/v1/public/')) return next();
    // An agent's signal is read without a bearer: the token in its address is the credential (2026-12-17, Muse).
    if (c.req.path.startsWith('/v1/signals/')) return next();
    // The control plane's delivery of a connection's event is signed, not bearer-authenticated (spec §8 Space connections, 2026-11-28).
    if (c.req.path === routes.receiveConnectionEvent.path) return next();
    // Slack's events are signed by Slack, and its sign-in redirect carries a state Harbor signed (spec §8 Slack channels, 2026-12-10).
    if (c.req.path === routes.receiveSlackEvent.path || c.req.path === routes.slackOAuthCallback.path) return next();
    const { credentials, cookie } = credentialsOf(c);
    if (cookie) c.set('viaSession', true);
    if (c.req.path === routes.acceptInvite.path) {
      const { identity, member } = await authenticateRequest(auth, credentials, { allowUnmapped: true });
      c.set('identity', identity);
      if (member) c.set('memberId', member.id);
      return next();
    }
    const { member } = await authenticateRequest(auth, credentials);
    c.set('memberId', member.id);
    // An agent presenting its own key acts as itself (2026-09-29).
    if (member.kind === 'agent') c.set('agent', true);
    return next();
  });

  // The build that is answering (2026-11-01): Render's commit for the running deploy, or whatever the deployment set
  // as HARBOR_BUILD, so a reader can tell a merge from a deploy; absent where neither is set (local runs).
  app.get('/v1/health', (c) => {
    const build = (process.env.RENDER_GIT_COMMIT ?? process.env.HARBOR_BUILD ?? '').trim().slice(0, 12);
    return c.json({ ok: true, org: { name: service.org.name, address: service.org.address }, ...(build ? { build } : {}) });
  });

  // The web app's session (session.ts): the bearer in, the cookie out. The
  // token only has to be valid here; membership is checked per org on use.
  app.post(routes.createSession.path, async (c) => {
    const authorization = c.req.header('authorization');
    if (!authorization?.startsWith('Bearer ')) throw new HarborError('unauthorized', 'a session starts from a bearer in the Authorization header');
    await auth.authenticate(authorization);
    const cookie = sessionCookie(authorization.slice('Bearer '.length), session);
    c.header('set-cookie', cookie.header);
    return reply(c, routes.createSession.response, { ok: true, ...(cookie.expiresAt ? { expiresAt: cookie.expiresAt } : {}) });
  });

  app.delete(routes.deleteSession.path, (c) => {
    c.header('set-cookie', clearedSessionCookie(session));
    return reply(c, routes.deleteSession.response, { ok: true });
  });

  app.get(routes.me.path, async (c) => reply(c, routes.me.response, { member: await service.me(actor(c)) }));

  app.put(routes.updateMe.path, async (c) => {
    const input = await body(c, routes.updateMe.request);
    return reply(c, routes.updateMe.response, { member: await service.updateProfile(actor(c), input) });
  });

  // --- profile images (2026-10-02) -------------------------------------------
  // The body is the image; the limit is checked on the claim and again on the bytes.
  const imageBody = async (c: Context<Env>): Promise<Uint8Array> => {
    if (Number(c.req.header('content-length') ?? '0') > MAX_PROFILE_IMAGE_BYTES) {
      throw new HarborError('payload_too_large', `profile images are limited to ${MAX_PROFILE_IMAGE_BYTES} bytes`);
    }
    return new Uint8Array(await c.req.arrayBuffer());
  };

  app.put(routes.setAvatar.path, async (c) =>
    reply(c, routes.setAvatar.response, { member: await service.setAvatar(actor(c), await imageBody(c), publicOrigin(c)) }));

  app.delete(routes.clearAvatar.path, async (c) =>
    reply(c, routes.clearAvatar.response, { member: await service.clearAvatar(actor(c)) }));

  app.get(routes.getOrgLogo.path, async (c) => {
    const logoUrl = await service.orgLogoUrl(actor(c), publicOrigin(c));
    return reply(c, routes.getOrgLogo.response, logoUrl ? { logoUrl } : {});
  });

  app.put(routes.setOrgLogo.path, async (c) =>
    reply(c, routes.setOrgLogo.response, await service.setOrgLogo(actor(c), await imageBody(c), publicOrigin(c))));

  app.delete(routes.clearOrgLogo.path, async (c) =>
    reply(c, routes.clearOrgLogo.response, await service.clearOrgLogo(actor(c))));

  // Immutable by address → cache forever, privately. Always an image (sniffed at upload).
  app.get(routes.getImage.path, async (c) => {
    const { hash } = parseWith(routes.getImage.params, c.req.param());
    // On the session cookie the bytes come through Harbor, so a browser caches
    // them forever and needs no CORS from the store (2026-10-12).
    const result = await service.getImage(actor(c), hash, { inline: c.get('viaSession') === true });
    if (result.url) {
      c.header('cache-control', 'private, max-age=240');
      return c.redirect(result.url, 302);
    }
    c.header('content-type', result.blob.mime);
    c.header('content-length', String(result.blob.size));
    c.header('content-disposition', 'inline');
    c.header('cache-control', 'private, max-age=31536000, immutable');
    c.header('x-content-type-options', 'nosniff');
    c.header('content-security-policy', "default-src 'none'");
    return c.body(bodyOf(result));
  });

  // --- the public face (core/public.ts, 2026-12-25) ----------------------------
  // Never cached: turning a space's switch off must be the end of it.
  const pageQuery = (c: Context) => (c.req.query('beforeOffset') !== undefined ? { beforeOffset: c.req.query('beforeOffset') } : {});
  const upTo = (q: { beforeOffset?: number | undefined }) => (q.beforeOffset !== undefined ? { beforeOffset: q.beforeOffset } : {});

  app.get(routes.readPublicSpace.path, async (c) => {
    c.header('cache-control', 'no-store');
    const { spaceId } = parseWith(routes.readPublicSpace.params, c.req.param());
    const q = parseWith(routes.readPublicSpace.query, pageQuery(c));
    return reply(c, routes.readPublicSpace.response, await service.publicSpaces.readStream(spaceId, upTo(q)));
  });

  app.get(routes.readPublicThread.path, async (c) => {
    c.header('cache-control', 'no-store');
    const { spaceId, messageId } = parseWith(routes.readPublicThread.params, c.req.param());
    const q = parseWith(routes.readPublicThread.query, pageQuery(c));
    return reply(c, routes.readPublicThread.response, await service.publicSpaces.readThread(spaceId, messageId, upTo(q)));
  });

  app.post(routes.postPublicMessage.path, async (c) => {
    c.header('cache-control', 'no-store');
    const { spaceId } = parseWith(routes.postPublicMessage.params, c.req.param());
    const identity = await auth.authenticatePerson(credentialsOf(c).credentials);
    const input = await body(c, routes.postPublicMessage.request);
    return reply(c, routes.postPublicMessage.response, await service.publicSpaces.post(identity, spaceId, input));
  });

  const publicBytes = (c: Context, result: { blob: { mime: string; size: number }; url?: string; bytes?: Uint8Array; stream?: ReadableStream<Uint8Array> }, disposition: string) => {
    c.header('cache-control', 'no-store');
    if (result.url) return c.redirect(result.url, 302);
    c.header('content-type', result.blob.mime);
    c.header('content-length', String(result.blob.size));
    c.header('content-disposition', disposition);
    c.header('x-content-type-options', 'nosniff');
    c.header('content-security-policy', "default-src 'none'");
    return c.body(bodyOf(result));
  };

  app.get(routes.getPublicBlob.path, async (c) => {
    const { spaceId, hash } = parseWith(routes.getPublicBlob.params, c.req.param());
    const q = parseWith(routes.getPublicBlob.query, c.req.query('name') !== undefined ? { name: c.req.query('name') } : {});
    const result = await service.publicSpaces.readBlob(spaceId, hash, q.name);
    return publicBytes(c, result, result.disposition);
  });

  app.get(routes.getPublicImage.path, async (c) => {
    const { spaceId, hash } = parseWith(routes.getPublicImage.params, c.req.param());
    return publicBytes(c, await service.publicSpaces.readImage(spaceId, hash), 'inline');
  });

  // The link an admin shares (protocol publicSpaceUrl). It looks nothing up: the page says when a space is not public.
  app.get('/p/:spaceId', (c) => {
    const { spaceId } = parseWith(routes.readPublicSpace.params, c.req.param());
    if (!deps.webAppUrl) throw new HarborError('not_found', 'this server has no web app to show public spaces in');
    return c.redirect(`${deps.webAppUrl.replace(/\/$/, '')}/public/${encodeURIComponent(service.org.address)}/${spaceId}`, 302);
  });

  // --- spaces & membership ---------------------------------------------------

  app.get(routes.listSpaces.path, async (c) => {
    // Any present value counts as true (coerce semantics; clients send the flag only when they mean it).
    const q = parseWith(routes.listSpaces.query, {
      ...(c.req.query('includeDirect') !== undefined ? { includeDirect: c.req.query('includeDirect') } : {}),
    });
    const spaces = await service.listSpaces(actor(c), { includeDirect: q.includeDirect ?? false });
    return reply(c, routes.listSpaces.response, { spaces, groupChat: false });
  });

  app.get(routes.browseSpaces.path, async (c) =>
    reply(c, routes.browseSpaces.response, { spaces: await service.browseSpaces(actor(c)) }));

  app.post(routes.joinSpace.path, async (c) => {
    const { spaceId } = parseWith(routes.joinSpace.params, c.req.param());
    return reply(c, routes.joinSpace.response, await service.joinSpace(actor(c), spaceId));
  });

  app.get(routes.getSlackProfile.path, async c => {
    c.header('Cache-Control', 'no-store');
    const p = parseWith(routes.getSlackProfile.params, c.req.param());
    return reply(c, routes.getSlackProfile.response, await service.getSlackProfile(actor(c), p.spaceId, p.messageId));
  });
  app.put(routes.linkSlackProfile.path, async c => {
    c.header('Cache-Control', 'no-store');
    const p = parseWith(routes.linkSlackProfile.params, c.req.param());
    const input = await body(c, routes.linkSlackProfile.request);
    return reply(c, routes.linkSlackProfile.response, await service.linkSlackProfile(actor(c), p.spaceId, p.messageId, input.memberId));
  });
  app.use('/v1/imports/slack/*', async (c, next) => {
    await service.requireSlackImportAdmin(actor(c));
    await next();
  });
  app.post(routes.previewSlackPeople.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.previewSlackPeople.response, await service.previewSlackPeople(actor(c), await slackImportBody(c)));
  });
  app.post(routes.startSlackImport.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.startSlackImport.response, await service.startSlackImport(actor(c), await slackImportBody(c)));
  });
  app.get(routes.listSlackSuggestions.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.listSlackSuggestions.response, await service.listSlackSuggestions(actor(c)));
  });
  app.post(routes.reviewSlackSuggestion.path, async c => {
    const input = await body(c, routes.reviewSlackSuggestion.request);
    return reply(c, routes.reviewSlackSuggestion.response, await service.reviewSlackSuggestion(actor(c), input));
  });
  app.get(routes.listSlackImports.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.listSlackImports.response, await service.listSlackImports(actor(c)));
  });
  app.get(routes.getSlackImport.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.getSlackImport.response, await service.getSlackImport(actor(c), c.req.param('jobId')));
  });
  app.post(routes.retrySlackImport.path, async c => {
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.retrySlackImport.response, await service.retrySlackImport(actor(c), c.req.param('jobId')));
  });

  app.put(routes.previewSlackImport.path, async (c) => {
    if (Number(c.req.header('content-length') ?? '0') > MAX_SLACK_ZIP_BYTES) {
      throw new HarborError('payload_too_large', 'ZIP exceeds the 100 MiB preview limit');
    }
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new HarborError('invalid_request', 'ZIP body is required');
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_SLACK_ZIP_BYTES) {
          await reader.cancel();
          throw new HarborError('payload_too_large', 'ZIP exceeds the 100 MiB preview limit');
        }
        chunks.push(value);
      }
    } finally { reader.releaseLock(); }
    c.header('Cache-Control', 'no-store');
    return reply(c, routes.previewSlackImport.response, await service.previewSlackImport(actor(c), Buffer.concat(chunks)));
  });

  app.post(routes.createSpace.path, async (c) => {
    const input = await body(c, routes.createSpace.request);
    return reply(c, routes.createSpace.response, { space: await service.createSpace(actor(c), input.name, input.visibility, input.autonomous ? { autonomous: input.autonomous } : {}) });
  });

  app.post('/v1/spaces/:spaceId/rename', async (c) => {
    const { spaceId } = parseWith(routes.renameSpace.params, c.req.param());
    const input = await body(c, routes.renameSpace.request);
    return reply(c, routes.renameSpace.response, { space: await service.renameSpace(actor(c), spaceId, input) });
  });

  app.post(routes.setSpaceAgent.path, async (c) => {
    const { spaceId } = parseWith(routes.setSpaceAgent.params, c.req.param());
    const input = await body(c, routes.setSpaceAgent.request);
    return reply(c, routes.setSpaceAgent.response, { space: await service.setSpaceAgent(actor(c), spaceId, input) });
  });
  app.post(routes.setSpaceGraph.path, async (c) => {
    const { spaceId } = parseWith(routes.setSpaceGraph.params, c.req.param());
    const input = await body(c, routes.setSpaceGraph.request);
    return reply(c, routes.setSpaceGraph.response, { space: await service.setSpaceGraph(actor(c), spaceId, input) });
  });
  app.get(routes.getSpaceGraph.path, async (c) => {
    const { spaceId } = parseWith(routes.getSpaceGraph.params, c.req.param());
    const q = parseWith(routes.getSpaceGraph.query, {
      ...(c.req.query('about') !== undefined ? { about: c.req.query('about') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.getSpaceGraph.response, await service.getSpaceGraph(actor(c), spaceId, q));
  });
  app.post(routes.archiveSpace.path, async (c) => {
    const { spaceId } = parseWith(routes.archiveSpace.params, c.req.param());
    const input = await body(c, routes.archiveSpace.request);
    return reply(c, routes.archiveSpace.response, { space: await service.archiveSpace(actor(c), spaceId, input) });
  });

  app.delete(routes.deleteSpace.path, async (c) => {
    const { spaceId } = parseWith(routes.deleteSpace.params, c.req.param());
    await service.deleteSpace(actor(c), spaceId);
    return reply(c, routes.deleteSpace.response, { deleted: true });
  });

  app.post(routes.setSpaceVisibility.path, async (c) => {
    const { spaceId } = parseWith(routes.setSpaceVisibility.params, c.req.param());
    const input = await body(c, routes.setSpaceVisibility.request);
    return reply(c, routes.setSpaceVisibility.response, { space: await service.setSpaceVisibility(actor(c), spaceId, input) });
  });
  app.post(routes.setSpacePublicAccess.path, async (c) => {
    const { spaceId } = parseWith(routes.setSpacePublicAccess.params, c.req.param());
    const input = await body(c, routes.setSpacePublicAccess.request);
    return reply(c, routes.setSpacePublicAccess.response, { space: await service.setSpacePublicAccess(actor(c), spaceId, input) });
  });

  app.post(routes.removeMember.path, async (c) => {
    const { spaceId, memberId } = parseWith(routes.removeMember.params, c.req.param());
    const input = await body(c, routes.removeMember.request);
    return reply(c, routes.removeMember.response, await service.removeMember(actor(c), spaceId, memberId, input));
  });

  app.post(routes.unarchiveSpace.path, async (c) => {
    const { spaceId } = parseWith(routes.unarchiveSpace.params, c.req.param());
    const input = await body(c, routes.unarchiveSpace.request);
    return reply(c, routes.unarchiveSpace.response, { space: await service.unarchiveSpace(actor(c), spaceId, input) });
  });

  app.post(routes.setDefaultSpace.path, async (c) => {
    const { spaceId } = parseWith(routes.setDefaultSpace.params, c.req.param());
    const input = await body(c, routes.setDefaultSpace.request);
    return reply(c, routes.setDefaultSpace.response, { space: await service.setDefaultSpace(actor(c), spaceId, input) });
  });

  app.post(routes.openDirect.path, async (c) => {
    const input = await body(c, routes.openDirect.request);
    return reply(c, routes.openDirect.response, await service.openDirect(actor(c), input.memberId));
  });

  app.post(routes.registerPush.path, async (c) => {
    const input = await body(c, routes.registerPush.request);
    return reply(c, routes.registerPush.response, await service.registerPush(actor(c), input));
  });

  app.post(routes.unregisterPush.path, async (c) => {
    const input = await body(c, routes.unregisterPush.request);
    return reply(c, routes.unregisterPush.response, await service.unregisterPush(actor(c), input));
  });

  app.get('/v1/spaces/:spaceId/members', async (c) => {
    const { spaceId } = parseWith(routes.listMembers.params, c.req.param());
    return reply(c, routes.listMembers.response, { members: await service.listMembers(actor(c), spaceId) });
  });

  app.post(routes.removeOrgMember.path, async (c) => {
    const { memberId } = parseWith(routes.removeOrgMember.params, c.req.param());
    const input = await body(c, routes.removeOrgMember.request);
    return reply(c, routes.removeOrgMember.response, { member: await service.removeOrgMember(actor(c), memberId, input) });
  });

  app.post(routes.setMemberGuest.path, async (c) => {
    const { memberId } = parseWith(routes.setMemberGuest.params, c.req.param());
    const input = await body(c, routes.setMemberGuest.request);
    return reply(c, routes.setMemberGuest.response, { member: await service.setMemberGuest(actor(c), memberId, input) });
  });
  app.post(routes.setMemberRole.path, async (c) => {
    const { memberId } = parseWith(routes.setMemberRole.params, c.req.param());
    const input = await body(c, routes.setMemberRole.request);
    return reply(c, routes.setMemberRole.response, { member: await service.setMemberRole(actor(c), memberId, input) });
  });

  app.get(routes.getOrgSettings.path, async (c) => {
    return reply(c, routes.getOrgSettings.response, { settings: await service.getOrgSettings(actor(c)) });
  });

  app.get(routes.linkPreview.path, async (c) => {
    const { url } = parseWith(routes.linkPreview.query, c.req.query());
    return reply(c, routes.linkPreview.response, { preview: await service.linkPreview(actor(c), url) });
  });

  app.patch(routes.updateOrgSettings.path, async (c) => {
    const input = await body(c, routes.updateOrgSettings.request);
    return reply(c, routes.updateOrgSettings.response, { settings: await service.updateOrgSettings(actor(c), input) });
  });

  // The org's own model key (2026-12-20): admins only, and never on the agent face, since a secret passes through no tool.
  app.get(routes.getOrgModelKey.path, async (c) => {
    const modelKey = await service.getOrgModelKey(actor(c));
    return reply(c, routes.getOrgModelKey.response, modelKey ? { modelKey } : {});
  });
  app.put(routes.setOrgModelKey.path, async (c) => {
    const input = await body(c, routes.setOrgModelKey.request);
    return reply(c, routes.setOrgModelKey.response, { modelKey: await service.setOrgModelKey(actor(c), input) });
  });
  app.delete(routes.clearOrgModelKey.path, async (c) => {
    await service.clearOrgModelKey(actor(c));
    return reply(c, routes.clearOrgModelKey.response, {});
  });
  app.get(routes.listOrgModels.path, async (c) => {
    return reply(c, routes.listOrgModels.response, { models: await service.listOrgModels(actor(c)) });
  });

  app.get(routes.listOrgMembers.path, async (c) => {
    const members = await service.listOrgMembers(actor(c));
    return reply(c, routes.listOrgMembers.response, { members, online: service.onlineAgents(members), onlinePeople: service.onlinePeople(members) });
  });

  app.post('/v1/spaces/:spaceId/leave', async (c) => {
    const { spaceId } = parseWith(routes.leaveSpace.params, c.req.param());
    await service.leaveSpace(actor(c), spaceId);
    return reply(c, routes.leaveSpace.response, { left: true });
  });

  // --- invocations (spec §8): the connector's operations, on an agent's own key ----

  app.get(routes.listAgentInvocations.path, async (c) =>
    reply(c, routes.listAgentInvocations.response, {
      invocations: await service.listAgentInvocations(actor(c)),
      approvals: await service.listApprovalDecisions(actor(c)),
    }));

  // Approvals (spec §8 part 4, 2026-10-01): the connector raises and settles; a person decides, REST only.
  app.post(routes.requestApproval.path, async (c) => {
    const { invocationId } = parseWith(routes.requestApproval.params, c.req.param());
    const request = await body(c, routes.requestApproval.request);
    return reply(c, routes.requestApproval.response, await service.requestApproval(actor(c), invocationId, request));
  });

  app.post(routes.applyApproval.path, async (c) => {
    const { approvalId } = parseWith(routes.applyApproval.params, c.req.param());
    return reply(c, routes.applyApproval.response, { approval: await service.applyApproval(actor(c), approvalId) });
  });

  app.post(routes.closeApproval.path, async (c) => {
    const { approvalId } = parseWith(routes.closeApproval.params, c.req.param());
    const close = await body(c, routes.closeApproval.request);
    return reply(c, routes.closeApproval.response, { approval: await service.closeApproval(actor(c), approvalId, close) });
  });

  app.post(routes.decideApproval.path, async (c) => {
    const { spaceId, approvalId } = parseWith(routes.decideApproval.params, c.req.param());
    const decision = await body(c, routes.decideApproval.request);
    return reply(c, routes.decideApproval.response, { approval: await service.decideApproval(actor(c), spaceId, approvalId, decision) });
  });

  app.post(routes.acknowledgeInvocation.path, async (c) => {
    const { invocationId } = parseWith(routes.acknowledgeInvocation.params, c.req.param());
    const { steers } = parseWith(routes.acknowledgeInvocation.query, c.req.query());
    return reply(c, routes.acknowledgeInvocation.response, { invocation: await service.acknowledgeInvocation(actor(c), invocationId, steers) });
  });

  app.post(routes.updateInvocation.path, async (c) => {
    const { invocationId } = parseWith(routes.updateInvocation.params, c.req.param());
    const update = await body(c, routes.updateInvocation.request);
    return reply(c, routes.updateInvocation.response, { invocation: await service.updateInvocation(actor(c), invocationId, update) });
  });

  app.post(routes.declareCapabilities.path, async (c) => {
    const capabilities = await body(c, routes.declareCapabilities.request);
    return reply(c, routes.declareCapabilities.response, { capabilities: await service.declareCapabilities(actor(c), capabilities) });
  });

  // --- invocations: people's side ----------------------------------------------------

  app.get(routes.getAgentCapabilities.path, async (c) => {
    const { agentId } = parseWith(routes.getAgentCapabilities.params, c.req.param());
    return reply(c, routes.getAgentCapabilities.response, {
      capabilities: await service.getAgentCapabilities(agentId),
      defaults: await service.getAgentOptionDefaults(agentId),
    });
  });

  app.get(routes.getSpaceTeam.path, async (c) => {
    const { spaceId } = parseWith(routes.getSpaceTeam.params, c.req.param());
    const q = parseWith(routes.getSpaceTeam.query, c.req.query());
    return reply(c, routes.getSpaceTeam.response, await service.getSpaceTeam(actor(c), spaceId, q.days));
  });

  app.get(routes.listInvocations.path, async (c) => {
    const { spaceId } = parseWith(routes.listInvocations.params, c.req.param());
    const q = parseWith(routes.listInvocations.query, c.req.query());
    return reply(c, routes.listInvocations.response, { invocations: await service.listInvocations(actor(c), spaceId, q.threadRootId) });
  });

  app.post(routes.cancelInvocation.path, async (c) => {
    const { invocationId } = parseWith(routes.cancelInvocation.params, c.req.param());
    return reply(c, routes.cancelInvocation.response, { invocation: await service.cancelInvocation(actor(c), invocationId) });
  });

  // --- agents and their keys (render face only: secrets never cross a tool) ----

  app.get(routes.listAgents.path, async (c) =>
    reply(c, routes.listAgents.response, { agents: await service.listAgents(actor(c)) }));

  app.post(routes.createAgent.path, async (c) => {
    const input = await body(c, routes.createAgent.request);
    return reply(
      c,
      routes.createAgent.response,
      await service.addAgent(actor(c), {
        displayName: input.displayName,
        kind: input.kind,
        connection: input.connection,
        ...(input.credential !== undefined ? { credential: input.credential } : {}),
        ...(input.instance !== undefined ? { instance: input.instance } : {}),
        personal: input.personal,
        ...(input.request !== undefined ? { request: input.request } : {}),
      }),
    );
  });

  // Managed agents (spec §8 Maritime, 2026-10-26): created on the platform Rowboat's own account runs.
  app.get(routes.managedAgentKinds.path, async (c) => reply(c, routes.managedAgentKinds.response, await service.managedAgentKinds(actor(c))));

  app.post(routes.createManagedAgent.path, async (c) => {
    const input = await body(c, routes.createManagedAgent.request);
    return reply(
      c,
      routes.createManagedAgent.response,
      await service.createManagedAgent(actor(c), {
        displayName: input.displayName,
        kind: input.kind,
        ...(input.anthropicApiKey !== undefined ? { anthropicApiKey: input.anthropicApiKey } : {}),
        ...(input.env !== undefined ? { env: input.env } : {}),
        personal: input.personal,
        ...(input.request !== undefined ? { request: input.request } : {}),
      }),
    );
  });

  app.delete(routes.deleteAgent.path, async (c) => {
    const { agentId } = parseWith(routes.deleteAgent.params, c.req.param());
    return reply(c, routes.deleteAgent.response, await service.deleteAgent(actor(c), agentId));
  });
  app.delete(routes.deleteManagedAgent.path, async (c) => {
    const { agentId } = parseWith(routes.deleteManagedAgent.params, c.req.param());
    return reply(c, routes.deleteManagedAgent.response, { hosting: await service.deleteManagedAgent(actor(c), agentId) });
  });

  // Managing a managed agent's VM (the management area, 2026-10-27).
  app.get(routes.getHosting.path, async (c) => {
    const { agentId } = parseWith(routes.getHosting.params, c.req.param());
    return reply(c, routes.getHosting.response, await service.getHosting(actor(c), agentId));
  });
  app.put(routes.setHostingLlm.path, async (c) => {
    const { agentId } = parseWith(routes.setHostingLlm.params, c.req.param());
    const input = await body(c, routes.setHostingLlm.request);
    return reply(c, routes.setHostingLlm.response, { hosting: await service.setHostingLlm(actor(c), agentId, input) });
  });
  app.put(routes.setHostingEnv.path, async (c) => {
    const { agentId, key } = parseWith(routes.setHostingEnv.params, c.req.param());
    const input = await body(c, routes.setHostingEnv.request);
    return reply(c, routes.setHostingEnv.response, { env: await service.setHostingEnv(actor(c), agentId, key, input.value, input.secret ?? false) });
  });
  app.delete(routes.deleteHostingEnv.path, async (c) => {
    const { agentId, key } = parseWith(routes.deleteHostingEnv.params, c.req.param());
    return reply(c, routes.deleteHostingEnv.response, { env: await service.deleteHostingEnv(actor(c), agentId, key) });
  });
  app.post(routes.hostingPower.path, async (c) => {
    const { agentId } = parseWith(routes.hostingPower.params, c.req.param());
    const input = await body(c, routes.hostingPower.request);
    return reply(c, routes.hostingPower.response, { machine: await service.hostingPower(actor(c), agentId, input.action) });
  });
  app.get(routes.getHostingSize.path, async (c) => {
    const { agentId } = parseWith(routes.getHostingSize.params, c.req.param());
    return reply(c, routes.getHostingSize.response, { size: await service.getHostingSize(actor(c), agentId) });
  });
  app.put(routes.setHostingSize.path, async (c) => {
    const { agentId } = parseWith(routes.setHostingSize.params, c.req.param());
    const input = await body(c, routes.setHostingSize.request);
    return reply(c, routes.setHostingSize.response, { size: await service.setHostingSize(actor(c), agentId, input) });
  });
  app.post(routes.runHostingCommand.path, async (c) => {
    const { agentId } = parseWith(routes.runHostingCommand.params, c.req.param());
    const input = await body(c, routes.runHostingCommand.request);
    return reply(c, routes.runHostingCommand.response, { execution: await service.runHostingCommand(actor(c), agentId, input.command, input.timeoutSeconds) });
  });
  app.get(routes.getHostingCommand.path, async (c) => {
    const { agentId, executionId } = parseWith(routes.getHostingCommand.params, c.req.param());
    return reply(c, routes.getHostingCommand.response, { execution: await service.getHostingCommand(actor(c), agentId, executionId) });
  });
  app.delete(routes.cancelHostingCommand.path, async (c) => {
    const { agentId, executionId } = parseWith(routes.cancelHostingCommand.params, c.req.param());
    return reply(c, routes.cancelHostingCommand.response, { execution: await service.cancelHostingCommand(actor(c), agentId, executionId) });
  });
  app.post(routes.openHostingConsole.path, async (c) => {
    const { agentId } = parseWith(routes.openHostingConsole.params, c.req.param());
    return reply(c, routes.openHostingConsole.response, { console: await service.openHostingConsole(actor(c), agentId) });
  });
  app.post(routes.startHostingSignIn.path, async (c) => {
    const { agentId } = parseWith(routes.startHostingSignIn.params, c.req.param());
    return reply(c, routes.startHostingSignIn.response, { signIn: await service.startHostingSignIn(actor(c), agentId) });
  });
  app.post(routes.checkHostingSignIn.path, async (c) => {
    const { agentId } = parseWith(routes.checkHostingSignIn.params, c.req.param());
    return reply(c, routes.checkHostingSignIn.response, await service.checkHostingSignIn(actor(c), agentId));
  });
  app.delete(routes.revokeHostingSignIn.path, async (c) => {
    const { agentId } = parseWith(routes.revokeHostingSignIn.params, c.req.param());
    return reply(c, routes.revokeHostingSignIn.response, { hosting: await service.revokeHostingSignIn(actor(c), agentId) });
  });
  app.get(routes.getHostingLogs.path, async (c) => {
    const { agentId } = parseWith(routes.getHostingLogs.params, c.req.param());
    const q = parseWith(routes.getHostingLogs.query, c.req.query());
    return reply(c, routes.getHostingLogs.response, await service.getHostingLogs(actor(c), agentId, q));
  });
  app.get(routes.listHostingFiles.path, async (c) => {
    const { agentId } = parseWith(routes.listHostingFiles.params, c.req.param());
    const q = parseWith(routes.listHostingFiles.query, c.req.query());
    return reply(c, routes.listHostingFiles.response, await service.listHostingFiles(actor(c), agentId, q.path ?? '/'));
  });
  app.get(routes.readHostingFile.path, async (c) => {
    const { agentId } = parseWith(routes.readHostingFile.params, c.req.param());
    const q = parseWith(routes.readHostingFile.query, c.req.query());
    return reply(c, routes.readHostingFile.response, await service.readHostingFile(actor(c), agentId, q.path));
  });
  app.put(routes.writeHostingFile.path, async (c) => {
    const { agentId } = parseWith(routes.writeHostingFile.params, c.req.param());
    const input = await body(c, routes.writeHostingFile.request);
    await service.writeHostingFile(actor(c), agentId, input.path, input.content);
    return reply(c, routes.writeHostingFile.response, { ok: true });
  });
  app.post(routes.makeHostingDir.path, async (c) => {
    const { agentId } = parseWith(routes.makeHostingDir.params, c.req.param());
    const input = await body(c, routes.makeHostingDir.request);
    await service.makeHostingDir(actor(c), agentId, input.path);
    return reply(c, routes.makeHostingDir.response, { ok: true });
  });
  app.post(routes.moveHostingFile.path, async (c) => {
    const { agentId } = parseWith(routes.moveHostingFile.params, c.req.param());
    const input = await body(c, routes.moveHostingFile.request);
    await service.moveHostingFile(actor(c), agentId, input.from, input.to);
    return reply(c, routes.moveHostingFile.response, { ok: true });
  });
  app.delete(routes.deleteHostingFile.path, async (c) => {
    const { agentId } = parseWith(routes.deleteHostingFile.params, c.req.param());
    const q = parseWith(routes.deleteHostingFile.query, c.req.query());
    await service.deleteHostingFile(actor(c), agentId, q.path);
    return reply(c, routes.deleteHostingFile.response, { ok: true });
  });
  app.get(routes.listHostingSkills.path, async (c) => {
    const { agentId } = parseWith(routes.listHostingSkills.params, c.req.param());
    const q = parseWith(routes.listHostingSkills.query, c.req.query());
    return reply(c, routes.listHostingSkills.response, { skills: await service.listHostingSkills(actor(c), agentId, q.q) });
  });
  app.post(routes.installHostingSkill.path, async (c) => {
    const { agentId } = parseWith(routes.installHostingSkill.params, c.req.param());
    const input = await body(c, routes.installHostingSkill.request);
    return reply(c, routes.installHostingSkill.response, { skills: await service.installHostingSkill(actor(c), agentId, input.name) });
  });
  app.delete(routes.removeHostingSkill.path, async (c) => {
    const { agentId, name } = parseWith(routes.removeHostingSkill.params, c.req.param());
    return reply(c, routes.removeHostingSkill.response, { skills: await service.removeHostingSkill(actor(c), agentId, name) });
  });
  app.get(routes.listHostingTriggers.path, async (c) => {
    const { agentId } = parseWith(routes.listHostingTriggers.params, c.req.param());
    return reply(c, routes.listHostingTriggers.response, { triggers: await service.listHostingTriggers(actor(c), agentId) });
  });
  app.post(routes.createHostingTrigger.path, async (c) => {
    const { agentId } = parseWith(routes.createHostingTrigger.params, c.req.param());
    const input = await body(c, routes.createHostingTrigger.request);
    return reply(c, routes.createHostingTrigger.response, { triggers: await service.createHostingTrigger(actor(c), agentId, input) });
  });
  app.put(routes.updateHostingTrigger.path, async (c) => {
    const { agentId, triggerId } = parseWith(routes.updateHostingTrigger.params, c.req.param());
    const input = await body(c, routes.updateHostingTrigger.request);
    return reply(c, routes.updateHostingTrigger.response, { triggers: await service.updateHostingTrigger(actor(c), agentId, triggerId, input) });
  });
  app.delete(routes.deleteHostingTrigger.path, async (c) => {
    const { agentId, triggerId } = parseWith(routes.deleteHostingTrigger.params, c.req.param());
    return reply(c, routes.deleteHostingTrigger.response, { triggers: await service.deleteHostingTrigger(actor(c), agentId, triggerId) });
  });

  app.put(routes.setAgentCredential.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentCredential.params, c.req.param());
    const input = await body(c, routes.setAgentCredential.request);
    return reply(c, routes.setAgentCredential.response, { credential: await service.setAgentCredential(actor(c), agentId, input.secret) });
  });

  app.post(routes.testAgentCredential.path, async (c) => {
    const { agentId } = parseWith(routes.testAgentCredential.params, c.req.param());
    await service.testAgentCredential(actor(c), agentId);
    return reply(c, routes.testAgentCredential.response, { ok: true as const });
  });

  app.put(routes.renameAgent.path, async (c) => {
    const { agentId } = parseWith(routes.renameAgent.params, c.req.param());
    const input = await body(c, routes.renameAgent.request);
    return reply(c, routes.renameAgent.response, { agent: await service.renameAgent(actor(c), agentId, input) });
  });

  app.put(routes.setAgentProfile.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentProfile.params, c.req.param());
    const input = await body(c, routes.setAgentProfile.request);
    return reply(c, routes.setAgentProfile.response, { agent: await service.setAgentProfile(actor(c), agentId, input) });
  });

  app.put(routes.setAgentPersonal.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentPersonal.params, c.req.param());
    const input = await body(c, routes.setAgentPersonal.request);
    return reply(c, routes.setAgentPersonal.response, { agent: await service.setAgentPersonal(actor(c), agentId, input) });
  });

  app.post(routes.listSetupInstances.path, async (c) => {
    const { connection } = parseWith(routes.listSetupInstances.params, c.req.param());
    const { key } = await body(c, routes.listSetupInstances.request);
    return reply(c, routes.listSetupInstances.response, { instances: await service.listSetupInstances(actor(c), connection, key) });
  });

  app.post(routes.createSetupInstance.path, async (c) => {
    const { connection } = parseWith(routes.createSetupInstance.params, c.req.param());
    const input = await body(c, routes.createSetupInstance.request);
    return reply(c, routes.createSetupInstance.response, { instance: await service.createSetupInstance(actor(c), connection, input) });
  });

  app.put(routes.setAgentSuper.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentSuper.params, c.req.param());
    const input = await body(c, routes.setAgentSuper.request);
    return reply(c, routes.setAgentSuper.response, { agent: await service.setAgentSuper(actor(c), agentId, input) });
  });

  app.put(routes.setAgentOptionDefaults.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentOptionDefaults.params, c.req.param());
    const input = await body(c, routes.setAgentOptionDefaults.request);
    return reply(c, routes.setAgentOptionDefaults.response, { defaults: await service.setAgentOptionDefaults(actor(c), agentId, input.defaults) });
  });

  app.put(routes.setAgentHook.path, async (c) => {
    const { agentId } = parseWith(routes.setAgentHook.params, c.req.param());
    const input = await body(c, routes.setAgentHook.request);
    const { hook, token } = await service.setAgentHook(actor(c), agentId, input.spaceId);
    return reply(c, routes.setAgentHook.response, { hook, url: `${publicOrigin(c)}/v1/hooks/${agentId}/${token}` });
  });

  app.delete(routes.clearAgentHook.path, async (c) => {
    const { agentId } = parseWith(routes.clearAgentHook.params, c.req.param());
    await service.clearAgentHook(actor(c), agentId);
    return reply(c, routes.clearAgentHook.response, {});
  });

  // --- an agent's signal (2026-12-17, Muse as an agent) ---------------------------
  const signalView = (c: Parameters<typeof publicOrigin>[0], s: { token: string; polledAt?: string; testedAt?: string; testAnsweredAt?: string }) => ({
    url: `${publicOrigin(c)}/v1/signals/${s.token}`,
    ...(s.polledAt ? { polledAt: s.polledAt } : {}),
    ...(s.testedAt ? { testedAt: s.testedAt } : {}),
    ...(s.testAnsweredAt ? { testAnsweredAt: s.testAnsweredAt } : {}),
  });
  app.get(routes.getAgentSignal.path, async (c) => {
    const { agentId } = parseWith(routes.getAgentSignal.params, c.req.param());
    return reply(c, routes.getAgentSignal.response, { signal: signalView(c, await service.agentSignal(actor(c), agentId)) });
  });
  app.post(routes.replaceAgentSignal.path, async (c) => {
    const { agentId } = parseWith(routes.replaceAgentSignal.params, c.req.param());
    return reply(c, routes.replaceAgentSignal.response, { signal: signalView(c, await service.replaceAgentSignal(actor(c), agentId)) });
  });
  app.post(routes.testAgentSignal.path, async (c) => {
    const { agentId } = parseWith(routes.testAgentSignal.params, c.req.param());
    return reply(c, routes.testAgentSignal.response, { signal: signalView(c, await service.testAgentSignal(actor(c), agentId)) });
  });
  app.get(routes.readSignal.path, async (c) => {
    const { token } = parseWith(routes.readSignal.params, c.req.param());
    const { since } = parseWith(routes.readSignal.query, c.req.query());
    // Never cached between checks: the note is only worth what it says now.
    c.header('cache-control', 'no-store');
    return reply(c, routes.readSignal.response, await service.readSignal(token, since));
  });

  app.post(routes.receiveAgentHook.path, async (c) => {
    const { agentId, token } = parseWith(routes.receiveAgentHook.params, c.req.param());
    if (Number(c.req.header('content-length') ?? '0') > MAX_HOOK_BYTES) throw new HarborError('payload_too_large', `alerts are limited to ${MAX_HOOK_BYTES} bytes`);
    const text = await c.req.text();
    if (text.length > MAX_HOOK_BYTES) throw new HarborError('payload_too_large', `alerts are limited to ${MAX_HOOK_BYTES} bytes`);
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new HarborError('invalid_request', 'an alert is a JSON body');
    }
    return reply(c, routes.receiveAgentHook.response, { posted: await service.receiveAgentHook(agentId, token, payload) });
  });

  // --- space connections (spec §8 Space connections, 2026-11-28) -------------------
  // The fixed paths come before the ones with a connection id, so `apps` and `events` are never read as one.
  app.get(routes.listConnectionApps.path, async (c) => {
    const q = parseWith(routes.listConnectionApps.query, {
      ...(c.req.query('search') !== undefined ? { search: c.req.query('search') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.listConnectionApps.response, await service.listConnectionApps(actor(c), q));
  });
  app.get(routes.listConnectionTriggers.path, async (c) => {
    const { app: slug } = parseWith(routes.listConnectionTriggers.params, c.req.param());
    return reply(c, routes.listConnectionTriggers.response, { triggers: await service.listConnectionTriggers(actor(c), slug) });
  });
  app.post(routes.receiveConnectionEvent.path, async (c) => {
    if (Number(c.req.header('content-length') ?? '0') > MAX_DELIVERY_BYTES) throw new HarborError('payload_too_large', `an event is limited to ${MAX_DELIVERY_BYTES} bytes`);
    // The raw text: the signature covers the bytes as sent, not a re-serialisation of them.
    const text = await c.req.text();
    if (text.length > MAX_DELIVERY_BYTES) throw new HarborError('payload_too_large', `an event is limited to ${MAX_DELIVERY_BYTES} bytes`);
    let taken: boolean;
    try {
      taken = await service.receiveConnectionEvent({ timestamp: c.req.header('x-rowboat-timestamp'), signature: c.req.header('x-rowboat-signature'), body: text });
    } catch (err) {
      // A connection that is gone is 410, not the 404 of not_found elsewhere: the control plane deletes the
      // trigger on this answer, and a proxy's 404 while Harbor deploys must never be mistaken for it (2026-11-28).
      if (err instanceof HarborError && err.code === 'not_found') return c.json({ code: err.code, message: err.message }, 410);
      throw err;
    }
    return reply(c, routes.receiveConnectionEvent.response, { ok: true, taken });
  });
  // --- Slack channels (spec §8 Slack channels, 2026-12-10) ---------------------------
  app.get(routes.getSlack.path, async (c) => reply(c, routes.getSlack.response, await service.getSlack(actor(c))));
  app.post(routes.connectSlack.path, async (c) => {
    await body(c, routes.connectSlack.request);
    return reply(c, routes.connectSlack.response, await service.connectSlack(actor(c)));
  });
  app.post(routes.installSlack.path, async (c) => {
    await body(c, routes.installSlack.request);
    return reply(c, routes.installSlack.response, await service.installSlack(actor(c)));
  });
  app.get(routes.slackOAuthCallback.path, async (c) => {
    const q = parseWith(routes.slackOAuthCallback.query, {
      ...(c.req.query('code') !== undefined ? { code: c.req.query('code') } : {}),
      ...(c.req.query('state') !== undefined ? { state: c.req.query('state') } : {}),
      ...(c.req.query('error') !== undefined ? { error: c.req.query('error') } : {}),
    });
    let outcome: { ok: boolean; message: string };
    try {
      outcome = await service.completeSlackSignIn(q);
    } catch (err) {
      console.log('[harbor] slack: sign-in failed', (err as Error).message);
      outcome = { ok: false, message: err instanceof HarborError ? err.message : 'Something went wrong connecting Slack. Try again from Rowboat.' };
    }
    const back = deps.webAppUrl ? `<a class="b" href="${escapeHtml(deps.webAppUrl)}">Back to Rowboat</a>` : '';
    return c.html(
      `${PAGE_HEAD}<title>Slack · Rowboat</title>${PAGE_STYLE}<main><h1>${outcome.ok ? 'Done' : 'Not connected'}</h1>` +
        `<p>${escapeHtml(outcome.message)}</p><p class="m">You can close this tab and return to Rowboat.</p>${back}</main>`,
      outcome.ok ? 200 : 400,
    );
  });
  app.delete(routes.disconnectSlack.path, async (c) => {
    const { workspaceId } = parseWith(routes.disconnectSlack.params, c.req.param());
    await service.disconnectSlack(actor(c), workspaceId);
    return reply(c, routes.disconnectSlack.response, {});
  });
  app.delete(routes.removeSlackInstall.path, async (c) => {
    const { workspaceId } = parseWith(routes.removeSlackInstall.params, c.req.param());
    await service.removeSlackInstall(actor(c), workspaceId);
    return reply(c, routes.removeSlackInstall.response, {});
  });
  app.get(routes.listSlackChannels.path, async (c) => {
    const { workspaceId } = parseWith(routes.listSlackChannels.params, c.req.param());
    const q = parseWith(routes.listSlackChannels.query, { ...(c.req.query('search') !== undefined ? { search: c.req.query('search') } : {}) });
    return reply(c, routes.listSlackChannels.response, { channels: await service.listSlackChannels(actor(c), workspaceId, q.search) });
  });
  app.post(routes.receiveSlackEvent.path, async (c) => {
    if (Number(c.req.header('content-length') ?? '0') > MAX_DELIVERY_BYTES) throw new HarborError('payload_too_large', `an event is limited to ${MAX_DELIVERY_BYTES} bytes`);
    // The raw text: Slack's signature covers the bytes as sent.
    const text = await c.req.text();
    if (text.length > MAX_DELIVERY_BYTES) throw new HarborError('payload_too_large', `an event is limited to ${MAX_DELIVERY_BYTES} bytes`);
    const answer = await service.receiveSlackEvent({ timestamp: c.req.header('x-slack-request-timestamp'), signature: c.req.header('x-slack-signature'), body: text });
    return reply(c, routes.receiveSlackEvent.response, answer);
  });
  app.get(routes.getSlackMirror.path, async (c) => {
    const { spaceId } = parseWith(routes.getSlackMirror.params, c.req.param());
    return reply(c, routes.getSlackMirror.response, await service.getSlackMirror(actor(c), spaceId));
  });
  app.put(routes.setSlackMirror.path, async (c) => {
    const { spaceId } = parseWith(routes.setSlackMirror.params, c.req.param());
    const input = await body(c, routes.setSlackMirror.request);
    return reply(c, routes.setSlackMirror.response, { mirror: await service.setSlackMirror(actor(c), spaceId, input) });
  });
  app.delete(routes.removeSlackMirror.path, async (c) => {
    const { spaceId } = parseWith(routes.removeSlackMirror.params, c.req.param());
    await service.removeSlackMirror(actor(c), spaceId);
    return reply(c, routes.removeSlackMirror.response, {});
  });

  app.get(routes.listSpaceConnections.path, async (c) => {
    const { spaceId } = parseWith(routes.listSpaceConnections.params, c.req.param());
    return reply(c, routes.listSpaceConnections.response, await service.listSpaceConnections(actor(c), spaceId));
  });
  app.post(routes.createSpaceConnection.path, async (c) => {
    const { spaceId } = parseWith(routes.createSpaceConnection.params, c.req.param());
    const input = await body(c, routes.createSpaceConnection.request);
    return reply(c, routes.createSpaceConnection.response, await service.createSpaceConnection(actor(c), spaceId, input));
  });
  app.post(routes.openConnectionBrowser.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.openConnectionBrowser.params, c.req.param());
    await body(c, routes.openConnectionBrowser.request);
    return reply(c, routes.openConnectionBrowser.response, await service.openConnectionBrowser(actor(c), spaceId, connectionId));
  });
  app.post(routes.authorizeSpaceConnection.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.authorizeSpaceConnection.params, c.req.param());
    const input = await body(c, routes.authorizeSpaceConnection.request);
    return reply(c, routes.authorizeSpaceConnection.response, await service.authorizeSpaceConnection(actor(c), spaceId, connectionId, input));
  });
  app.post(routes.updateSpaceConnection.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.updateSpaceConnection.params, c.req.param());
    const input = await body(c, routes.updateSpaceConnection.request);
    return reply(c, routes.updateSpaceConnection.response, { connection: await service.updateSpaceConnection(actor(c), spaceId, connectionId, input) });
  });
  app.delete(routes.deleteSpaceConnection.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.deleteSpaceConnection.params, c.req.param());
    await service.deleteSpaceConnection(actor(c), spaceId, connectionId);
    return reply(c, routes.deleteSpaceConnection.response, {});
  });
  app.get(routes.listConnectionTools.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.listConnectionTools.params, c.req.param());
    const q = parseWith(routes.listConnectionTools.query, {
      ...(c.req.query('search') !== undefined ? { search: c.req.query('search') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.listConnectionTools.response, { tools: await service.listConnectionTools(actor(c), spaceId, connectionId, q) });
  });
  app.post(routes.callConnectionTool.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.callConnectionTool.params, c.req.param());
    const input = await body(c, routes.callConnectionTool.request);
    return reply(c, routes.callConnectionTool.response, await service.callConnectionTool(actor(c), spaceId, connectionId, input));
  });
  // One agent-face tool, run as the caller through /mcp's own path (2026-12-10, the huddle's backend).
  // A person is never handed an agent-only tool, as /mcp never lists one to them.
  app.post(routes.callTool.path, async (c) => {
    const { name } = parseWith(routes.callTool.params, c.req.param());
    const input = await body(c, routes.callTool.request);
    const who = actor(c);
    if (!who.agent && agentOnlyMcpToolNames.has(name)) throw new HarborError('forbidden', 'only an agent, on its own key, can do this');
    const result = await runMcpTool(service, who.agent
      ? { memberId: who.memberId, actingMode: 'direct', agent: true }
      : { memberId: who.memberId, actingMode: 'agent', ...(input.agentName ? { agentName: input.agentName } : {}) },
    publicOrigin(c), name, input.arguments ?? {});
    return reply(c, routes.callTool.response, { text: result.content.map((part) => part.text).join('\n\n'), isError: result.isError === true });
  });
  app.get(routes.listConnectionCalls.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.listConnectionCalls.params, c.req.param());
    const q = parseWith(routes.listConnectionCalls.query, { ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}) });
    return reply(c, routes.listConnectionCalls.response, { calls: await service.listConnectionCalls(actor(c), spaceId, connectionId, q) });
  });
  app.get(routes.listConnectionEvents.path, async (c) => {
    const { spaceId, connectionId } = parseWith(routes.listConnectionEvents.params, c.req.param());
    const q = parseWith(routes.listConnectionEvents.query, {
      ...(c.req.query('outcome') !== undefined ? { outcome: c.req.query('outcome') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.listConnectionEvents.response, { events: await service.listConnectionEvents(actor(c), spaceId, connectionId, q) });
  });

  app.post(routes.createAgentKey.path, async (c) => {
    const { agentId } = parseWith(routes.createAgentKey.params, c.req.param());
    return reply(c, routes.createAgentKey.response, { key: await service.createAgentKey(actor(c), agentId) });
  });

  app.post(routes.revokeAgentKey.path, async (c) => {
    const { agentId, keyId } = parseWith(routes.revokeAgentKey.params, c.req.param());
    return reply(c, routes.revokeAgentKey.response, { key: await service.revokeAgentKey(actor(c), agentId, keyId) });
  });

  app.post(routes.addMembers.path, async (c) => {
    const { spaceId } = parseWith(routes.addMembers.params, c.req.param());
    const input = await body(c, routes.addMembers.request);
    return reply(c, routes.addMembers.response, { memberships: await service.addMembers(actor(c), spaceId, input) });
  });

  // --- invites ---------------------------------------------------------------

  app.post(routes.createInvite.path, async (c) => {
    const input = await body(c, routes.createInvite.request);
    return reply(c, routes.createInvite.response, await service.createInvite(actor(c), input));
  });

  app.post(routes.resolveInvite.path, async (c) => {
    const input = await body(c, routes.resolveInvite.request);
    return reply(c, routes.resolveInvite.response, await service.resolveInvite(input.token));
  });

  app.post(routes.acceptInvite.path, async (c) => {
    const input = await body(c, routes.acceptInvite.request);
    // Existing member (dev driver, or a mapped identity joining another
    // space) → plain accept. Unmapped identity → the bind ceremony.
    const memberId = c.get('memberId');
    const result = memberId
      ? await service.acceptInvite({ memberId }, input.token)
      : await service.bindInvite(c.get('identity')!, input.token);
    return reply(c, routes.acceptInvite.response, result);
  });

  // Where a browser-opened link goes. The web app, when this Harbor names one
  // (2026-11-09: most people opening a link have no desktop app, and a browser
  // cannot tell whether one is installed, so the page used to dead-end them on
  // a launch that did nothing); its /open takes the deep link's query
  // unchanged, so it resolves the link the way the desktop does (the
  // renderer's parseSpacesLink). Without a web app, the hand-off page of
  // 2026-10-13: the desktop app launched at once, and its download.
  const openers = (query: string): Openers => ({
    deep: `rowboat://open?${query}`,
    ...(deps.webAppUrl ? { web: `${deps.webAppUrl.replace(/\/$/, '')}/open?${query}` } : {}),
  });
  /**
   * The web app when there is one, else the hand-off page. A phone's browser
   * (by user agent) gets the hand-off page even then (2026-11-09, evening):
   * the app it may have is the phone app, which the page offers along with
   * the App Store and the browser; the web app is built for a desktop. The
   * phone page launches nothing by itself — a scheme the phone has no app
   * for is an error dialog on iOS.
   */
  const handOff = (c: Context, o: Openers, page: (phone: boolean) => string) => {
    const phone = /iPhone|iPad|iPod|Android/i.test(c.req.header('user-agent') ?? '');
    return o.web && !phone ? c.redirect(o.web, 302) : c.html(page(phone));
  };

  // The invite link's landing (2026-09-15): a browser-opened /join/<token>
  // hands the invite into the app as rowboat://open?type=spaces&org=…&invite=…
  // — the same deep-link grammar as the org link landings below, the org
  // named by its address — and shows what is being joined meanwhile (invite
  // resolution is pre-auth by design, spec §4). A dead invite says so and
  // launches nothing.
  app.get('/join/:token', async (c) => {
    const token = c.req.param('token');
    const resolved = await service.resolveInvite(token);
    if (resolved.state !== 'ok') return c.html(invitePage({ state: resolved.state }), 410);
    const query = `type=spaces&org=${encodeURIComponent(service.org.address)}&invite=${encodeURIComponent(token)}`;
    const o = openers(query);
    return handOff(c, o, (phone) => invitePage({ state: 'ok', phone, spaces: resolved.spaces.map(s => s.name), org: resolved.org.name, invitedBy: resolved.invitedBy, ...o }));
  });

  // Apple's site association (2026-11-09): with it, and the domain declared in
  // the phone app, iOS opens a link on this server in the app directly when
  // it is installed, and in the browser otherwise — no page in between. The
  // app id is the team and the bundle; the paths are the links the app can
  // open: an invite, a space (and anything under it), a person.
  app.get('/.well-known/apple-app-site-association', siteAssociation);
  app.get('/apple-app-site-association', siteAssociation);

  // --- link landings ---------------------------------------------------------
  // Every org link (ids.ts grammar) opened in a browser lands here and is
  // handed on, the org named by its address. Nothing is looked up and nothing
  // is rendered about the target, so a link says nothing to someone who
  // cannot open it. The app itself intercepts these URLs before they ever
  // reach a browser.
  const landing = (c: Context, target: URLSearchParams) => {
    target.set('org', service.org.address);
    const o = openers(`type=spaces&${target.toString()}`);
    return handOff(c, o, (phone) => landingPage({ ...o, phone }));
  };
  app.get('/', (c) => landing(c, new URLSearchParams()));
  app.get('/s/:spaceId', (c) => landing(c, new URLSearchParams({ spaceId: c.req.param('spaceId') })));
  app.get('/s/:spaceId/m/:messageId', (c) =>
    landing(c, new URLSearchParams({ spaceId: c.req.param('spaceId'), messageId: c.req.param('messageId') })),
  );
  app.get('/s/:spaceId/a/:assetId', (c) =>
    landing(c, new URLSearchParams({ spaceId: c.req.param('spaceId'), assetId: c.req.param('assetId') })),
  );
  app.get('/u/:memberId', (c) => landing(c, new URLSearchParams({ memberId: c.req.param('memberId') })));

  // --- assets ----------------------------------------------------------------

  app.get('/v1/spaces/:spaceId/assets', async (c) => {
    const { spaceId } = parseWith(routes.listAssets.params, c.req.param());
    // NOTE: any present value counts as true (z.coerce.boolean; clients send the flag only when they mean it).
    const q = parseWith(routes.listAssets.query, {
      ...(c.req.query('includeDeleted') !== undefined ? { includeDeleted: c.req.query('includeDeleted') } : {}),
    });
    const entries = await service.listAssets(actor(c), spaceId, q.includeDeleted ?? false);
    return reply(c, routes.listAssets.response, { entries });
  });

  app.post('/v1/spaces/:spaceId/assets', async (c) => {
    const { spaceId } = parseWith(routes.createAsset.params, c.req.param());
    const input = await body(c, routes.createAsset.request);
    return reply(c, routes.createAsset.response, await service.createAsset(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/assets/move', async (c) => {
    const { spaceId } = parseWith(routes.moveAsset.params, c.req.param());
    const input = await body(c, routes.moveAsset.request);
    // 200 for both outcomes, conflict included (same posture as propose).
    return reply(c, routes.moveAsset.response, await service.moveAsset(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/assets/delete', async (c) => {
    const { spaceId } = parseWith(routes.deleteAsset.params, c.req.param());
    const input = await body(c, routes.deleteAsset.request);
    return reply(c, routes.deleteAsset.response, await service.deleteAsset(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/assets/pin', async (c) => {
    const { spaceId } = parseWith(routes.pinAsset.params, c.req.param());
    const input = await body(c, routes.pinAsset.request);
    return reply(c, routes.pinAsset.response, await service.pinAsset(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/assets/restore', async (c) => {
    const { spaceId } = parseWith(routes.restoreAsset.params, c.req.param());
    const input = await body(c, routes.restoreAsset.request);
    return reply(c, routes.restoreAsset.response, await service.restoreAsset(actor(c), spaceId, input));
  });

  app.get('/v1/spaces/:spaceId/assets/:assetId', async (c) => {
    const { spaceId, assetId } = parseWith(routes.readAsset.params, c.req.param());
    const q = parseWith(routes.readAsset.query, {
      ...(c.req.query('version') !== undefined ? { version: c.req.query('version') } : {}),
    });
    return reply(c, routes.readAsset.response, await service.readAsset(actor(c), spaceId, assetId, q.version));
  });

  app.post('/v1/spaces/:spaceId/changes', async (c) => {
    const { spaceId } = parseWith(routes.proposeChange.params, c.req.param());
    const input = await body(c, routes.proposeChange.request);
    // 200 for all three outcomes, conflict included (CONTRACT.md decision 6).
    return reply(c, routes.proposeChange.response, await service.proposeChange(actor(c), spaceId, input));
  });

  app.get('/v1/spaces/:spaceId/history', async (c) => {
    const { spaceId } = parseWith(routes.assetHistory.params, c.req.param());
    const q = parseWith(routes.assetHistory.query, {
      ...(c.req.query('assetId') !== undefined ? { assetId: c.req.query('assetId') } : {}),
      ...(c.req.query('beforeOffset') !== undefined ? { beforeOffset: c.req.query('beforeOffset') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    const changeSets = await service.assetHistory(actor(c), spaceId, q);
    return reply(c, routes.assetHistory.response, { changeSets });
  });

  app.get('/v1/spaces/:spaceId/diff', async (c) => {
    const { spaceId } = parseWith(routes.diff.params, c.req.param());
    const q = parseWith(routes.diff.query, {
      assetId: c.req.query('assetId'),
      from: c.req.query('from'),
      to: c.req.query('to'),
    });
    const unified = await service.diff(actor(c), spaceId, q.assetId, q.from, q.to);
    return reply(c, routes.diff.response, { unified });
  });

  // --- blobs -----------------------------------------------------------------

  // Phase 1 of every upload: raw bytes in, {hash, size, mime} out (spec §6).
  // The x-blob-sha256 header is the client's claim of the address; the service
  // recomputes and refuses a mismatch, so a truncated body can't be stored.
  app.put('/v1/spaces/:spaceId/blobs', async (c) => {
    const { spaceId } = parseWith(routes.uploadBlob.params, c.req.param());
    const declared = c.req.header('x-blob-sha256')?.toLowerCase();
    if (!declared || !/^[0-9a-f]{64}$/.test(declared)) {
      throw new HarborError('invalid_request', 'x-blob-sha256 header (sha256 hex of the body) is required');
    }
    const claimedLen = Number(c.req.header('content-length') ?? '0');
    if (claimedLen > maxBlobBytes) {
      throw new HarborError('payload_too_large', `blob exceeds the ${maxBlobBytes}-byte upload limit`);
    }
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.byteLength > maxBlobBytes) {
      throw new HarborError('payload_too_large', `blob exceeds the ${maxBlobBytes}-byte upload limit`);
    }
    const blob = await service.uploadBlob(actor(c), spaceId, bytes, {
      declaredSha256: declared,
      ...(c.req.header('content-type') ? { declaredMime: c.req.header('content-type') } : {}),
    });
    return reply(c, routes.uploadBlob.response, { blob });
  });

  // The bytes back: 302 to a presigned URL (S3-family drivers) or a direct
  // stream (disk/memory). Immutable by address → cache forever, privately.
  app.get('/v1/spaces/:spaceId/blobs/:hash', async (c) => {
    const { spaceId, hash } = parseWith(routes.getBlob.params, c.req.param());
    const q = parseWith(routes.getBlob.query, {
      ...(c.req.query('name') !== undefined ? { name: c.req.query('name') } : {}),
      ...(c.req.query('download') !== undefined ? { download: c.req.query('download') } : {}),
    });
    const result = await service.downloadBlob(actor(c), spaceId, hash, q.name, {
      inline: c.get('viaSession') === true,
      attachment: q.download === '1',
    });
    if (result.url) {
      // Do not cache the redirect itself beyond the presign window.
      c.header('cache-control', 'private, max-age=240');
      return c.redirect(result.url, 302);
    }
    c.header('content-type', result.blob.mime);
    c.header('content-disposition', result.disposition);
    c.header('cache-control', 'private, max-age=31536000, immutable');
    c.header('x-content-type-options', 'nosniff');
    c.header('content-security-policy', "default-src 'none'");
    c.header('accept-ranges', 'bytes');
    const size = result.blob.size;
    const range = parseByteRange(c.req.header('range'), size);
    if (range === 'unsatisfiable') {
      c.header('content-range', `bytes */${size}`);
      return c.body(null, 416);
    }
    if (range) {
      c.header('content-range', `bytes ${range.start}-${range.end}/${size}`);
      c.header('content-length', String(range.end - range.start + 1));
      return c.body(sliceBody(bodyOf(result), range.start, range.end), 206);
    }
    c.header('content-length', String(size));
    return c.body(bodyOf(result));
  });

  // --- feed ------------------------------------------------------------------

  app.get('/v1/spaces/:spaceId/topics', async (c) => {
    const { spaceId } = parseWith(routes.listTopics.params, c.req.param());
    // NOTE: any present value counts as true (z.coerce.boolean coerces "false" to true;
    // clients send the flag only when they mean it).
    const q = parseWith(routes.listTopics.query, {
      ...(c.req.query('includeArchived') !== undefined ? { includeArchived: c.req.query('includeArchived') } : {}),
    });
    const topics = await service.listTopics(actor(c), spaceId, q.includeArchived ?? false);
    return reply(c, routes.listTopics.response, { topics });
  });

  app.get('/v1/spaces/:spaceId/search', async (c) => {
    const { spaceId } = parseWith(routes.search.params, c.req.param());
    const q = parseWith(routes.search.query, {
      q: c.req.query('q'),
      ...(c.req.query('kinds') !== undefined ? { kinds: c.req.query('kinds') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    const results = await service.search(actor(c), spaceId, q.q, {
      ...(q.kinds !== undefined ? { kinds: q.kinds } : {}),
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
    });
    return reply(c, routes.search.response, results);
  });

  // The org's search (2026-12-10): every space the caller is in, or one.
  app.get(routes.searchOrg.path, async (c) => {
    const q = parseWith(routes.searchOrg.query, {
      q: c.req.query('q'),
      ...(c.req.query('spaceId') !== undefined ? { spaceId: c.req.query('spaceId') } : {}),
      ...(c.req.query('kinds') !== undefined ? { kinds: c.req.query('kinds') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    const results = await service.search(actor(c), q.spaceId, q.q, {
      ...(q.kinds !== undefined ? { kinds: q.kinds } : {}),
      ...(q.limit !== undefined ? { limit: q.limit } : {}),
    });
    return reply(c, routes.searchOrg.response, results);
  });

  app.get('/v1/spaces/:spaceId/stream', async (c) => {
    const { spaceId } = parseWith(routes.listStream.params, c.req.param());
    const q = parseWith(routes.listStream.query, {
      ...(c.req.query('beforeOffset') !== undefined ? { beforeOffset: c.req.query('beforeOffset') } : {}),
      ...(c.req.query('afterOffset') !== undefined ? { afterOffset: c.req.query('afterOffset') } : {}),
      ...(c.req.query('aroundOffset') !== undefined ? { aroundOffset: c.req.query('aroundOffset') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
      ...(c.req.query('replies') !== undefined ? { replies: c.req.query('replies') } : {}),
    });
    return reply(c, routes.listStream.response, await service.listStream(actor(c), spaceId, q));
  });

  app.get('/v1/spaces/:spaceId/messages/:messageId', async (c) => {
    const { spaceId, messageId } = parseWith(routes.getMessage.params, c.req.param());
    return reply(c, routes.getMessage.response, { message: await service.getMessage(actor(c), spaceId, messageId) });
  });

  app.get('/v1/spaces/:spaceId/threads/:rootMessageId', async (c) => {
    const { spaceId, rootMessageId } = parseWith(routes.listThread.params, c.req.param());
    const q = parseWith(routes.listThread.query, {
      ...(c.req.query('beforeOffset') !== undefined ? { beforeOffset: c.req.query('beforeOffset') } : {}),
      ...(c.req.query('afterOffset') !== undefined ? { afterOffset: c.req.query('afterOffset') } : {}),
      ...(c.req.query('aroundOffset') !== undefined ? { aroundOffset: c.req.query('aroundOffset') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.listThread.response, await service.listThread(actor(c), spaceId, rootMessageId, q));
  });

  app.post('/v1/spaces/:spaceId/topics', async (c) => {
    const { spaceId } = parseWith(routes.createTopic.params, c.req.param());
    const input = await body(c, routes.createTopic.request);
    return reply(c, routes.createTopic.response, await service.createTopic(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/messages', async (c) => {
    const { spaceId } = parseWith(routes.postMessage.params, c.req.param());
    const input = await body(c, routes.postMessage.request);
    return reply(c, routes.postMessage.response, await service.postMessage(actor(c), spaceId, input));
  });

  // A secret goes to its recipient as text, never cached (2026-11-04): `curl` puts it straight where it is used.
  app.get('/v1/spaces/:spaceId/messages/:messageId/secrets/:name', async (c) => {
    const { spaceId, messageId, name } = parseWith(routes.readMessageSecret.params, c.req.param());
    const value = await service.readMessageSecret(actor(c), spaceId, messageId, name);
    c.header('content-type', 'text/plain; charset=utf-8');
    c.header('cache-control', 'no-store');
    c.header('x-content-type-options', 'nosniff');
    return c.body(value);
  });

  app.post('/v1/spaces/:spaceId/messages/:messageId/delete', async (c) => {
    const { spaceId, messageId } = parseWith(routes.deleteMessage.params, c.req.param());
    const input = await body(c, routes.deleteMessage.request);
    const message = await service.deleteMessage(actor(c), spaceId, messageId, input);
    return reply(c, routes.deleteMessage.response, { message });
  });

  app.post('/v1/spaces/:spaceId/messages/:messageId/edit', async (c) => {
    const { spaceId, messageId } = parseWith(routes.editMessage.params, c.req.param());
    const input = await body(c, routes.editMessage.request);
    const message = await service.editMessage(actor(c), spaceId, messageId, input);
    return reply(c, routes.editMessage.response, { message });
  });

  app.post('/v1/spaces/:spaceId/messages/:messageId/reactions', async (c) => {
    const { spaceId, messageId } = parseWith(routes.reactToMessage.params, c.req.param());
    const input = await body(c, routes.reactToMessage.request);
    const message = await service.reactToMessage(actor(c), spaceId, messageId, input);
    return reply(c, routes.reactToMessage.response, { message });
  });

  app.post('/v1/spaces/:spaceId/messages/:messageId/poll/votes', async (c) => {
    const { spaceId, messageId } = parseWith(routes.votePoll.params, c.req.param());
    const input = await body(c, routes.votePoll.request);
    const message = await service.votePoll(actor(c), spaceId, messageId, input);
    return reply(c, routes.votePoll.response, { message });
  });

  app.post('/v1/spaces/:spaceId/messages/:messageId/poll/end', async (c) => {
    const { spaceId, messageId } = parseWith(routes.endPoll.params, c.req.param());
    const input = await body(c, routes.endPoll.request);
    const message = await service.endPoll(actor(c), spaceId, messageId, input);
    return reply(c, routes.endPoll.response, { message });
  });

  // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) ----------------

  app.get(routes.myTasks.path, async (c) => reply(c, routes.myTasks.response, await service.myTasks(actor(c))));
  app.get(routes.allTasks.path, async (c) => {
    const { finishedSince } = parseWith(routes.allTasks.query, c.req.query());
    return reply(c, routes.allTasks.response, await service.allTasks(actor(c), finishedSince ? { finishedSince } : {}));
  });

  app.get('/v1/spaces/:spaceId/tasks', async (c) => {
    const { spaceId } = parseWith(routes.listTasks.params, c.req.param());
    const filter = parseWith(routes.listTasks.query, c.req.query());
    return reply(c, routes.listTasks.response, await service.listTasks(actor(c), spaceId, { ...(filter.status ? { status: filter.status } : {}), ...(filter.assignee ? { assignee: filter.assignee } : {}) }));
  });

  app.post('/v1/spaces/:spaceId/tasks', async (c) => {
    const { spaceId } = parseWith(routes.createTask.params, c.req.param());
    const input = await body(c, routes.createTask.request);
    return reply(c, routes.createTask.response, await service.createTask(actor(c), spaceId, input));
  });

  app.get('/v1/spaces/:spaceId/tasks/:taskId', async (c) => {
    const { spaceId, taskId } = parseWith(routes.getTask.params, c.req.param());
    return reply(c, routes.getTask.response, await service.getTask(actor(c), spaceId, taskId));
  });

  app.post('/v1/spaces/:spaceId/tasks/:taskId', async (c) => {
    const { spaceId, taskId } = parseWith(routes.updateTask.params, c.req.param());
    const input = await body(c, routes.updateTask.request);
    return reply(c, routes.updateTask.response, await service.updateTask(actor(c), spaceId, taskId, input));
  });

  app.post('/v1/spaces/:spaceId/tasks/:taskId/take', async (c) => {
    const { spaceId, taskId } = parseWith(routes.takeTask.params, c.req.param());
    const input = await body(c, routes.takeTask.request);
    return reply(c, routes.takeTask.response, await service.takeTask(actor(c), spaceId, taskId, input));
  });

  // --- the org chart (2026-12-01, "pods, org charts and tasks" in rowboat) --------

  app.get(routes.getChart.path, async (c) => reply(c, routes.getChart.response, await service.getChart(actor(c))));

  app.post(routes.applyChart.path, async (c) => {
    const input = await body(c, routes.applyChart.request);
    return reply(c, routes.applyChart.response, await service.applyChart(actor(c), input));
  });

  app.post('/v1/spaces/:spaceId/chart-proposals', async (c) => {
    const { spaceId } = parseWith(routes.proposeChart.params, c.req.param());
    const input = await body(c, routes.proposeChart.request);
    return reply(c, routes.proposeChart.response, await service.proposeChart(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/chart-proposals/:proposalId/dismiss', async (c) => {
    const { spaceId, proposalId } = parseWith(routes.dismissChartProposal.params, c.req.param());
    const input = await body(c, routes.dismissChartProposal.request);
    return reply(c, routes.dismissChartProposal.response, { proposal: await service.dismissChartProposal(actor(c), spaceId, proposalId, input) });
  });

  // --- autonomous spaces (2026-12-02, "autonomous channels") ----------------------

  app.put(routes.setAutonomy.path, async (c) => {
    const { spaceId } = parseWith(routes.setAutonomy.params, c.req.param());
    const input = await body(c, routes.setAutonomy.request);
    return reply(c, routes.setAutonomy.response, { space: await service.setAutonomy(actor(c), spaceId, input) });
  });

  app.put(routes.setReportsTo.path, async (c) => {
    const { spaceId } = parseWith(routes.setReportsTo.params, c.req.param());
    const input = await body(c, routes.setReportsTo.request);
    return reply(c, routes.setReportsTo.response, { space: await service.setReportsTo(actor(c), spaceId, input) });
  });

  app.get(routes.getReporting.path, async (c) => {
    const { spaceId } = parseWith(routes.getReporting.params, c.req.param());
    return reply(c, routes.getReporting.response, await service.getReporting(actor(c), spaceId));
  });

  // --- the space calendar (2026-11-28, "channel calendar" in rowboat) -----------

  app.get(routes.allCalendarEntries.path, async (c) => {
    const range = parseWith(routes.allCalendarEntries.query, c.req.query());
    return reply(c, routes.allCalendarEntries.response, await service.allCalendarEntries(actor(c), range));
  });

  app.get('/v1/spaces/:spaceId/calendar', async (c) => {
    const { spaceId } = parseWith(routes.listCalendarEntries.params, c.req.param());
    const range = parseWith(routes.listCalendarEntries.query, c.req.query());
    return reply(c, routes.listCalendarEntries.response, await service.listCalendarEntries(actor(c), spaceId, range));
  });

  app.post('/v1/spaces/:spaceId/calendar', async (c) => {
    const { spaceId } = parseWith(routes.createCalendarEntry.params, c.req.param());
    const input = await body(c, routes.createCalendarEntry.request);
    return reply(c, routes.createCalendarEntry.response, await service.createCalendarEntry(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/calendar/:entryId', async (c) => {
    const { spaceId, entryId } = parseWith(routes.updateCalendarEntry.params, c.req.param());
    const input = await body(c, routes.updateCalendarEntry.request);
    return reply(c, routes.updateCalendarEntry.response, await service.updateCalendarEntry(actor(c), spaceId, entryId, input));
  });

  app.post('/v1/spaces/:spaceId/calendar/:entryId/delete', async (c) => {
    const { spaceId, entryId } = parseWith(routes.deleteCalendarEntry.params, c.req.param());
    const input = await body(c, routes.deleteCalendarEntry.request);
    return reply(c, routes.deleteCalendarEntry.response, await service.deleteCalendarEntry(actor(c), spaceId, entryId, input));
  });

  app.post('/v1/spaces/:spaceId/topics/:topicId', async (c) => {
    const { spaceId, topicId } = parseWith(routes.manageTopic.params, c.req.param());
    const input = await body(c, routes.manageTopic.request);
    const topic = await service.manageTopic(actor(c), spaceId, topicId, input);
    return reply(c, routes.manageTopic.response, { topic });
  });

  app.post('/v1/spaces/:spaceId/threads/:rootMessageId/archive', async (c) => {
    const { spaceId, rootMessageId } = parseWith(routes.archiveThread.params, c.req.param());
    const input = await body(c, routes.archiveThread.request);
    return reply(c, routes.archiveThread.response, { root: await service.archiveThread(actor(c), spaceId, rootMessageId, input) });
  });

  app.post('/v1/spaces/:spaceId/threads/:rootMessageId/session', async (c) => {
    const { spaceId, rootMessageId } = parseWith(routes.setSession.params, c.req.param());
    const input = await body(c, routes.setSession.request);
    return reply(c, routes.setSession.response, { root: await service.setSession(actor(c), spaceId, rootMessageId, input) });
  });

  app.get('/v1/spaces/:spaceId/archived-threads', async (c) => {
    const { spaceId } = parseWith(routes.listArchivedThreads.params, c.req.param());
    return reply(c, routes.listArchivedThreads.response, { threads: await service.listArchivedThreads(actor(c), spaceId) });
  });

  // --- read state ------------------------------------------------------------

  app.post('/v1/spaces/:spaceId/read', async (c) => {
    const { spaceId } = parseWith(routes.markRead.params, c.req.param());
    const input = await body(c, routes.markRead.request);
    return reply(c, routes.markRead.response, await service.markRead(actor(c), spaceId, input));
  });

  app.post('/v1/spaces/:spaceId/threads/:rootMessageId/follow', async (c) => {
    const { spaceId, rootMessageId } = parseWith(routes.followThread.params, c.req.param());
    const input = await body(c, routes.followThread.request);
    return reply(
      c,
      routes.followThread.response,
      await service.followThread(actor(c), spaceId, rootMessageId, input),
    );
  });

  app.get(routes.unread.path, async (c) => reply(c, routes.unread.response, await service.unread(actor(c))));
  app.get(routes.myThreads.path, async (c) => {
    const q = parseWith(routes.myThreads.query, { ...(c.req.query('archived') !== undefined ? { archived: c.req.query('archived') } : {}) });
    return reply(c, routes.myThreads.response, { threads: await service.myThreads(actor(c), q) });
  });

  app.get(routes.activity.path, async (c) => {
    const q = parseWith(routes.activity.query, {
      ...(c.req.query('kinds') !== undefined ? { kinds: c.req.query('kinds') } : {}),
      ...(c.req.query('spaceId') !== undefined ? { spaceId: c.req.query('spaceId') } : {}),
      ...(c.req.query('unread') !== undefined ? { unread: c.req.query('unread') } : {}),
      ...(c.req.query('cursor') !== undefined ? { cursor: c.req.query('cursor') } : {}),
      ...(c.req.query('limit') !== undefined ? { limit: c.req.query('limit') } : {}),
    });
    return reply(c, routes.activity.response, await service.activity(actor(c), q));
  });
  app.post(routes.markActivitySeen.path, async (c) => {
    const input = await body(c, routes.markActivitySeen.request);
    return reply(c, routes.markActivitySeen.response, await service.markActivitySeen(actor(c), input.at));
  });
  app.post(routes.readAll.path, async (c) => {
    const input = await body(c, routes.readAll.request);
    return reply(c, routes.readAll.response, await service.readAll(actor(c), input));
  });

  return app;
}

const DOWNLOAD_URL = 'https://github.com/rowboatlabs/rowboat/releases/latest';

function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}

const PAGE_HEAD = `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width">`;
const PAGE_STYLE =
  `<style>body{font:15px/1.5 system-ui,sans-serif;margin:0;display:grid;place-items:center;min-height:100vh;color:#222;background:#fafafa}` +
  `main{text-align:center;padding:2rem;max-width:26rem}h1{font-size:1.25rem;margin:0 0 .25rem}p{margin:.25rem 0}.m{color:#666}` +
  `a.b{display:inline-block;margin-top:1rem;padding:.6rem 1.1rem;border-radius:8px;background:#111;color:#fff;text-decoration:none}` +
  `.s{margin-top:1.25rem;font-size:13px;color:#666}.s+.s{margin-top:.25rem}.s a{color:inherit}</style>`;

/** The app's deep link, and the web app's address for the same link when the Harbor names one. */
interface Openers {
  deep: string;
  web?: string;
  /** A phone's browser: offer the phone app and the store, launch nothing. */
  phone?: boolean;
}

/** The phone app, on the App Store (2026-11-09); the one listing serves iPhone and iPad. */
const APP_STORE_URL = 'https://apps.apple.com/app/id6818016444';

/** Launch the desktop app at once; offer the download, and the web app. On a phone: the app, the store, the browser. */
function openerLinks(o: Openers): string {
  if (o.phone) {
    return (
      `<a class="b" href="${escapeHtml(o.deep)}">Open in the Rowboat app</a>` +
      `<p class="s">Don't have it? <a href="${APP_STORE_URL}">Get it on the App Store</a>, then open this link again.</p>` +
      (o.web ? `<p class="s">Or <a href="${escapeHtml(o.web)}">continue in your browser</a>.</p>` : '')
    );
  }
  return (
    `<a class="b" href="${escapeHtml(o.deep)}">Open in Rowboat</a>` +
    `<p class="s">Don't have the app? <a href="${DOWNLOAD_URL}">Download Rowboat</a>, then open this link again.</p>` +
    (o.web ? `<p class="s">You can also <a href="${escapeHtml(o.web)}">open this link in your browser</a>.</p>` : '') +
    `<script>location.replace(${JSON.stringify(o.deep)})</script>`
  );
}

/** An org link's landing. */
function landingPage(o: Openers): string {
  return `${PAGE_HEAD}<title>Open in Rowboat</title>${PAGE_STYLE}<main><h1>This link opens in Rowboat</h1>${openerLinks(o)}</main>`;
}

type InvitePage =
  | ({ state: 'ok'; spaces: string[]; org: string; invitedBy?: string } & Openers)
  | { state: 'expired' | 'revoked' };

/** "a", "a and b", "a, b and c". */
function listNames(names: string[]): string {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** The /join landing: launch the app with the invite, or say why not. */
function invitePage(page: InvitePage): string {
  if (page.state !== 'ok') {
    const why = page.state === 'expired' ? 'This invite has expired.' : 'This invite was revoked.';
    return `${PAGE_HEAD}<title>Invite ${page.state}</title>${PAGE_STYLE}<main><h1>${why}</h1><p class="m">Ask whoever sent it for a new link.</p></main>`;
  }
  // An invite is to the org (2026-10-19): the org is the headline, the
  // spaces accepting joins the line under it.
  const joins = page.spaces.length > 0 ? `<p class="m">You'll join ${escapeHtml(listNames(page.spaces))}</p>` : '';
  const by = page.invitedBy ? `<p class="m">Invited by ${escapeHtml(page.invitedBy)}</p>` : '';
  return (
    `${PAGE_HEAD}<title>Join ${escapeHtml(page.org)}</title>${PAGE_STYLE}<main>` +
    `<h1>You're invited to ${escapeHtml(page.org)}</h1>${joins}${by}` +
    `${openerLinks(page)}</main>`
  );
}

export const siteAssociation = (c: Context) =>
    c.json({
      applinks: {
        details: [{ appIDs: ['9526N79222.com.rowboatlabs.spaces'], components: [{ '/': '/join/*' }, { '/': '/s/*' }, { '/': '/u/*' }] }],
      },
    });
