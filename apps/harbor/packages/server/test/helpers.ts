import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { exportJWK, generateKeyPair, SignJWT, type CryptoKey, type JWK } from 'jose';
import WebSocket from 'ws';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { ServerFrame } from '@rowboat/spaces-protocol';
import { PgStore } from '../src/pg-store.js';
import { startHarbor, type HarborOptions, type RunningHarbor } from '../src/server.js';
import { pgliteDb } from '../src/sql-pglite.js';
import type { SqlDb } from '../src/sql.js';

// --- the store every test runs on --------------------------------------------
// Postgres in-process (sql-pglite.ts), schema applied: the production SQL, a
// fresh database per harbor, closed with it.

export async function freshStore(): Promise<{ db: SqlDb; store: PgStore }> {
  const db = await pgliteDb();
  const store = new PgStore(db);
  await store.init();
  return { db, store };
}

/** startHarbor over a fresh store; close() takes the database down with the server. */
export async function startTestHarbor(options: Omit<HarborOptions, 'store'> = {}): Promise<RunningHarbor> {
  const { db, store } = await freshStore();
  const harbor = await startHarbor({ ...options, store });
  return {
    ...harbor,
    close: async () => {
      await harbor.close();
      await db.close();
    },
  };
}

/**
 * startHarbor on a store a test restarts it over, at the address it had
 * before (2026-12-08). A deployed org keeps its address across a restart, so
 * what a platform was handed before one (a workspace's ROWBOAT_URL, the MCP
 * server in an instance's config) still reaches it; on a fresh ephemeral port
 * a turn recovered after the restart would find its agent cut off from the tools.
 */
const PORTS = new WeakMap<object, number>();
export async function startHarborAgain(options: HarborOptions & { store: object }): Promise<RunningHarbor> {
  const port = PORTS.get(options.store);
  const harbor = await startHarbor({ ...options, ...(port !== undefined ? { port } : {}) });
  PORTS.set(options.store, harbor.port);
  return harbor;
}

// --- fake authorization server ----------------------------------------------
// RFC 8414 discovery + JWKS + JWTs minted in-test — CI never needs a real IdP.

const KID = 'test-key-1';

export interface FakeAs {
  issuer: string;
  server: Server;
  privateKey: CryptoKey;
  mint(claims: { sub?: string; iss?: string; exp?: string | number; email?: string; name?: string }): Promise<string>;
}

export async function startFakeAs(): Promise<FakeAs> {
  const { publicKey, privateKey } = await generateKeyPair('ES256', { extractable: true });
  const jwk: JWK = { ...(await exportJWK(publicKey)), kid: KID, alg: 'ES256' };

  let issuer = '';
  const server = createServer((req, res) => {
    if (req.url === '/.well-known/oauth-authorization-server') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ issuer, jwks_uri: `${issuer}/jwks` }));
    } else if (req.url === '/jwks') {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ keys: [jwk] }));
    } else {
      res.writeHead(404).end();
    }
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  issuer = `http://localhost:${(server.address() as AddressInfo).port}`;

  return {
    issuer,
    server,
    privateKey,
    async mint(claims) {
      return new SignJWT({
        ...(claims.email ? { email: claims.email } : {}),
        // GoTrue's placement for social profile names.
        ...(claims.name ? { user_metadata: { full_name: claims.name } } : {}),
      })
        .setProtectedHeader({ alg: 'ES256', kid: KID })
        .setIssuer(claims.iss ?? issuer)
        .setSubject(claims.sub ?? 'sub-ramnique')
        .setIssuedAt()
        .setExpirationTime(claims.exp ?? '5m')
        .sign(privateKey);
    },
  };
}

export function restClient(harbor: RunningHarbor, token: string) {
  return {
    async get(path: string) {
      const res = await fetch(`${harbor.url}${path}`, { headers: { authorization: `Bearer ${token}` } });
      return { status: res.status, body: (await res.json()) as any };
    },
    async put(path: string, body?: unknown) {
      const res = await fetch(`${harbor.url}${path}`, {
        method: 'PUT',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      return { status: res.status, body: (await res.json()) as any };
    },
    async patch(path: string, body?: unknown) {
      const res = await fetch(`${harbor.url}${path}`, {
        method: 'PATCH',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      return { status: res.status, body: (await res.json()) as any };
    },
    async post(path: string, body?: unknown) {
      const res = await fetch(`${harbor.url}${path}`, {
        method: 'POST',
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
        body: JSON.stringify(body ?? {}),
      });
      return { status: res.status, body: (await res.json()) as any };
    },
    async delete(path: string) {
      const res = await fetch(`${harbor.url}${path}`, { method: 'DELETE', headers: { authorization: `Bearer ${token}` } });
      return { status: res.status, body: (await res.json()) as any };
    },
  };
}

/** An MCP client the way a member's agent connects: their token, a display name, optionally scheduled. */
export async function agentClient(
  harbor: RunningHarbor,
  token: string,
  opts: { agentName?: string; scheduled?: boolean } = {},
): Promise<Client> {
  const client = new Client({ name: 'test-agent', version: '0.0.1' });
  const transport = new StreamableHTTPClientTransport(new URL(harbor.mcpUrl), {
    requestInit: {
      headers: {
        authorization: `Bearer ${token}`,
        ...(opts.agentName ? { 'x-agent-name': opts.agentName } : {}),
        ...(opts.scheduled ? { 'x-acting-mode': 'scheduled' } : {}),
      },
    },
  });
  await client.connect(transport);
  return client;
}

/**
 * What a harness does with the Rowboat MCP server in its config when it
 * starts a turn: connects on the key and lists the tools (2026-12-08). The
 * fake platforms call this with what they were handed and nothing else, so an
 * agent in a test has the tools exactly where a real one would. Answers the
 * tool names; none when the server or the key is refused, as a harness that
 * fails to load a server carries on without it.
 */
export async function loadTools(orgUrl: string, key: string): Promise<string[]> {
  const client = new Client({ name: 'fake-harness', version: '0.0.1' });
  try {
    await client.connect(new StreamableHTTPClientTransport(new URL(`${orgUrl}/mcp`), { requestInit: { headers: { authorization: `Bearer ${key}` } } }));
    return (await client.listTools()).tools.map((t) => t.name);
  } catch {
    return [];
  } finally {
    await client.close().catch(() => {});
  }
}

export async function callStructured<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) {
    throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  }
  return result.structuredContent as T;
}

export interface LiveClient {
  frames: ServerFrame[];
  events: () => Array<Extract<ServerFrame, { kind: 'event' }>>;
  send(frame: unknown): void;
  until(pred: (frames: ServerFrame[]) => boolean, label?: string): Promise<void>;
  close(): void;
}

export async function liveClient(harbor: RunningHarbor, token: string): Promise<LiveClient> {
  const ws = new WebSocket(`ws://localhost:${harbor.port}/v1/live?token=${token}`);
  await new Promise<void>((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  const frames: ServerFrame[] = [];
  let waiters: Array<() => void> = [];
  ws.on('message', (data) => {
    frames.push(JSON.parse(String(data)) as ServerFrame);
    const w = waiters;
    waiters = [];
    for (const fn of w) fn();
  });
  return {
    frames,
    events: () => frames.filter((f): f is Extract<ServerFrame, { kind: 'event' }> => f.kind === 'event'),
    send: (frame) => ws.send(JSON.stringify(frame)),
    async until(pred, label = 'condition') {
      const deadline = Date.now() + 3000;
      while (!pred(frames)) {
        if (Date.now() > deadline) {
          throw new Error(`timeout waiting for ${label}; got: ${JSON.stringify(frames, null, 2)}`);
        }
        await new Promise<void>((resolve) => {
          waiters.push(resolve);
          setTimeout(resolve, 25);
        });
      }
    },
    close: () => ws.close(),
  };
}
