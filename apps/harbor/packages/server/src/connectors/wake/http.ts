import { createHmac, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';

// What every wake leaves Harbor through (2026-12-03, chat apps as agents): a
// POST to an address a person or ChatGPT gave us. The address is someone
// else's to choose, so it must be public HTTPS: no redirects, and no
// loopback, private, link-local or metadata address, checked on every call.
// A host that resolves to a public address at the check and a private one at
// the connection (DNS rebinding) remains possible; OpenAI's guidance names
// it, and pinning the address is the follow-up if a wake ever needs it.

/** Tests deliver to fakes on this machine; nothing else turns this on. */
export const wakeTransport = { allowPrivate: false };

const TIMEOUT_MS = 15_000;
/** OpenAI's limit on an event body (MCP Events, 256 KiB). */
export const MAX_BODY_BYTES = 262_144;

export class WakeError extends Error {
  constructor(
    message: string,
    /** The far side refused our credentials: a 401 or 403. */
    readonly refused = false,
    /** Stop: a 410 or 413 (MCP Events: never retried). */
    readonly gone = false,
  ) {
    super(message);
  }
}

/** A wake address's problem in words, or undefined when it may be called. */
export async function unsafeAddress(raw: string): Promise<string | undefined> {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return 'not a URL';
  }
  if (wakeTransport.allowPrivate && url.protocol === 'http:') return undefined;
  if (url.protocol !== 'https:') return 'must be https';
  if (url.username || url.password) return 'must not carry a user name or password';
  if (wakeTransport.allowPrivate) return undefined;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  let addresses: string[];
  try {
    addresses = isIP(host) ? [host] : (await lookup(host, { all: true })).map((a) => a.address);
  } catch {
    return `${host} does not resolve`;
  }
  if (addresses.length === 0) return `${host} does not resolve`;
  return addresses.some(isPrivate) ? `${host} is not a public address` : undefined;
}

function isPrivate(address: string): boolean {
  if (address.includes(':')) {
    const a = address.toLowerCase();
    if (a.startsWith('::ffff:')) return isPrivate(a.slice(7));
    return a === '::' || a === '::1' || a.startsWith('fc') || a.startsWith('fd') || a.startsWith('fe8') || a.startsWith('fe9') || a.startsWith('fea') || a.startsWith('feb');
  }
  const [a = 0, b = 0] = address.split('.').map(Number);
  return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254)
    || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 198 && (b === 18 || b === 19)) || a >= 224;
}

/** POST JSON to a checked address; the response's text. Throws WakeError on any failure. */
export async function postJson(url: string, body: unknown, headers: Record<string, string>): Promise<{ status: number; text: string }> {
  const problem = await unsafeAddress(url);
  if (problem) throw new WakeError(`The wake address ${problem}.`, false, true);
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) throw new WakeError('The wake is too large to send.', false, true);
  let res: Response;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: text,
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch (err) {
    throw new WakeError(`Could not reach the wake address: ${err instanceof Error ? err.message : String(err)}`);
  }
  const reply = await res.text().catch(() => '');
  if (res.status >= 300 && res.status < 400) throw new WakeError('The wake address redirected; it must answer itself.', false, true);
  if (res.status === 401 || res.status === 403) throw new WakeError(`The wake address refused the token (${res.status}).`, true);
  if (res.status === 410 || res.status === 413) throw new WakeError(`The wake address answered ${res.status}.`, false, true);
  if (res.status < 200 || res.status >= 300) throw new WakeError(`The wake address answered ${res.status}${reply ? `: ${reply.slice(0, 200)}` : ''}.`);
  return { status: res.status, text: reply };
}

/**
 * Standard Webhooks signing (MCP Events, 2026-12-03): HMAC-SHA256 over
 * `id.timestamp.body` with the base64 key after `whsec_`, sent as `v1,<sig>`.
 */
export function signedHeaders(secret: string, body: string, id: string = `msg_${randomUUID()}`, at: Date = new Date()): Record<string, string> {
  const timestamp = Math.floor(at.getTime() / 1000).toString();
  const key = Buffer.from(secret.replace(/^whsec_/, ''), 'base64');
  const signature = createHmac('sha256', key).update(`${id}.${timestamp}.${body}`).digest('base64');
  return { 'webhook-id': id, 'webhook-timestamp': timestamp, 'webhook-signature': `v1,${signature}` };
}

/** A signing secret OpenAI accepts: `whsec_` and base64 of 24 to 64 bytes. */
export function validSigningSecret(secret: unknown): secret is string {
  if (typeof secret !== 'string' || !secret.startsWith('whsec_')) return false;
  const body = secret.slice(6);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(body)) return false;
  const bytes = Buffer.from(body, 'base64').length;
  return bytes >= 24 && bytes <= 64;
}
