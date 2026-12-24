import { createHmac, timingSafeEqual } from 'node:crypto';

// Rowboat's own Slack app (spec §8 Slack channels, 2026-12-10): the calls
// Harbor makes to Slack's Web API and the check of Slack's signature on the
// events it sends. One app for the whole deployment: its client id, secret and
// signing secret are the operator's (HARBOR_SLACK_*), and every org's installs
// and identities are tokens it was granted. Tests use a stand-in
// (test/fake-slack.ts) behind the same interface.

/** What the bot is granted when an admin installs the app: read the channels it is in, join public ones, post as itself under the author's name. */
export const SLACK_BOT_SCOPES = [
  'channels:history', 'groups:history', 'channels:read', 'groups:read', 'channels:join',
  'chat:write', 'chat:write.customize', 'users:read',
  // A space's files go to Slack as files, and the bot finds the message a file was posted in (2026-12-22, Harsh: "images are broken").
  'files:write', 'files:read',
] as const;
/**
 * What a person grants when they connect their identity: to post as them, and to read their own profile with
 * its email, which must be the one they sign in to Rowboat with (2026-12-10, Ramnique: "match on email").
 */
export const SLACK_USER_SCOPES = ['chat:write', 'users.profile:read', 'users:read', 'users:read.email', 'files:write'] as const;

export interface SlackOAuthResult {
  team: { id: string; name: string };
  /** Present when the bot scopes were granted (an install). */
  bot?: { token: string; userId: string };
  /** Present when the user scopes were granted. */
  user?: { id: string; token: string };
}

export interface SlackWho {
  teamId: string;
  teamName: string;
  /** `acme.slack.com`, from the workspace's address. */
  domain: string;
  userId: string;
}

export interface SlackPerson {
  name: string;
  image?: string;
  /** Present when the token may read it (users:read.email). */
  email?: string;
  bot: boolean;
}

export interface SlackChannelInfo {
  id: string;
  name: string;
  private: boolean;
  shared: boolean;
  member: boolean;
  archived: boolean;
}

export interface SlackPost {
  channel: string;
  text: string;
  threadTs?: string;
  /** The bot posting for someone: shown as this name and picture (chat:write.customize). */
  username?: string;
  iconUrl?: string;
}

/** Files posted as one Slack message, with its text: how a Rowboat message with attachments reaches Slack. */
export interface SlackUpload {
  channel: string;
  threadTs?: string;
  /** The message's text, Slack's `initial_comment`; empty for files alone. */
  text: string;
  files: Array<{ name: string; bytes: Uint8Array }>;
}

export interface SlackApi {
  authorizeUrl(input: { state: string; redirectUri: string; botScopes: readonly string[]; userScopes: readonly string[] }): string;
  exchange(code: string, redirectUri: string): Promise<SlackOAuthResult>;
  /** Who a token is: its workspace and user. */
  who(token: string): Promise<SlackWho>;
  /** A person's own profile, read with their own token. */
  ownProfile(userToken: string): Promise<SlackPerson>;
  /** Anyone in the workspace, read with the bot's token. */
  user(botToken: string, userId: string): Promise<SlackPerson>;
  channels(botToken: string): Promise<SlackChannelInfo[]>;
  channel(botToken: string, channelId: string): Promise<SlackChannelInfo>;
  join(botToken: string, channelId: string): Promise<void>;
  post(token: string, post: SlackPost): Promise<{ ts: string }>;
  /** Uploads files and shares them in the channel as one message with the text; answers the files' ids. */
  upload(token: string, upload: SlackUpload): Promise<{ fileIds: string[] }>;
  /** Where a file was shared in a channel: its message's ts, once Slack has shared it. */
  fileShare(botToken: string, fileId: string, channel: string): Promise<{ ts: string; threadTs?: string } | undefined>;
  revoke(token: string): Promise<void>;
  /** Slack's signature over the raw body, within five minutes. */
  verify(request: { timestamp: string | undefined; signature: string | undefined; body: string }): boolean;
  /** The OAuth `state`: what was asked, signed with the app's secret so Slack's redirect cannot be forged, valid for half an hour. */
  signState(state: SlackState): string;
  /** The state if it is this app's and still valid, else undefined. */
  readState(state: string): SlackState | undefined;
}

/** What a sign-in with Slack was for: a person's identity, or an admin's install (which connects their identity too). */
export interface SlackState {
  orgId: string;
  memberId: string;
  kind: 'identity' | 'install';
}

const STATE_TTL_MS = 30 * 60_000;

/** `state` = base64url(JSON) + "." + HMAC, so the org and member Slack sends back are the ones Harbor named. */
export function signSlackState(secret: string, state: SlackState, nowMs = Date.now()): string {
  const payload = Buffer.from(JSON.stringify({ ...state, exp: nowMs + STATE_TTL_MS })).toString('base64url');
  return `${payload}.${createHmac('sha256', `rowboat-slack-state:${secret}`).update(payload).digest('base64url')}`;
}

export function readSlackState(secret: string, state: string, nowMs = Date.now()): SlackState | undefined {
  const [payload, mac] = state.split('.', 2);
  if (!payload || !mac) return undefined;
  const expected = Buffer.from(createHmac('sha256', `rowboat-slack-state:${secret}`).update(payload).digest('base64url'));
  const given = Buffer.from(mac);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return undefined;
  try {
    const parsed = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Partial<SlackState> & { exp?: number };
    if (typeof parsed.exp !== 'number' || parsed.exp < nowMs) return undefined;
    if (typeof parsed.orgId !== 'string' || typeof parsed.memberId !== 'string' || (parsed.kind !== 'identity' && parsed.kind !== 'install')) return undefined;
    return { orgId: parsed.orgId, memberId: parsed.memberId, kind: parsed.kind };
  } catch {
    return undefined;
  }
}

/** Which org a state names, unverified: the deployment routes Slack's redirect by it, and that org's runtime verifies it. */
export function stateOrg(state: string): string | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(state.split('.', 1)[0] ?? '', 'base64url').toString('utf8')) as { orgId?: unknown };
    return typeof parsed.orgId === 'string' ? parsed.orgId : undefined;
  } catch {
    return undefined;
  }
}

/** A refusal from Slack: its error code (`channel_not_found`, `token_revoked`, …) and, when rate limited, when to try again. */
export class SlackApiError extends Error {
  constructor(
    readonly code: string,
    readonly retryAfterMs?: number,
  ) {
    super(`Slack: ${code}`);
  }
}

/** Slack errors that mean the token is gone for good, not that this call failed. */
export const SLACK_TOKEN_GONE = new Set(['token_revoked', 'token_expired', 'invalid_auth', 'account_inactive', 'not_authed', 'missing_scope']);

const TOLERANCE_S = 300;
const TIMEOUT_MS = 15_000;
/** A file's bytes take longer than a call. */
const UPLOAD_TIMEOUT_MS = 120_000;

/** Slack's v0 request signature (api.slack.com/authentication/verifying-requests-from-slack). */
export function signSlackRequest(signingSecret: string, timestamp: string, body: string): string {
  return `v0=${createHmac('sha256', signingSecret).update(`v0:${timestamp}:${body}`).digest('hex')}`;
}

export function verifySlackRequest(signingSecret: string, request: { timestamp: string | undefined; signature: string | undefined; body: string }, nowMs = Date.now()): boolean {
  const { timestamp, signature, body } = request;
  if (!timestamp || !signature || !/^\d{1,12}$/.test(timestamp)) return false;
  if (Math.abs(nowMs / 1000 - Number(timestamp)) > TOLERANCE_S) return false;
  const expected = Buffer.from(signSlackRequest(signingSecret, timestamp, body));
  const given = Buffer.from(signature);
  return expected.length === given.length && timingSafeEqual(expected, given);
}

/** `https://acme.slack.com/` → `acme.slack.com`. */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase();
  } catch {
    return '';
  }
}

type Json = Record<string, unknown>;
const str = (value: unknown): string | undefined => (typeof value === 'string' && value ? value : undefined);
const rec = (value: unknown): Json => (value && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {});

function channelOf(c: Json): SlackChannelInfo {
  return {
    id: String(c.id ?? ''),
    name: String(c.name ?? c.id ?? ''),
    private: c.is_private === true,
    shared: c.is_ext_shared === true || c.is_shared === true,
    member: c.is_member === true,
    archived: c.is_archived === true,
  };
}

function personOf(profile: Json, user: Json = {}): SlackPerson {
  const name = str(profile.display_name) ?? str(profile.real_name) ?? str(user.real_name) ?? str(user.name) ?? 'Slack user';
  const image = str(profile.image_192) ?? str(profile.image_72);
  const email = str(profile.email)?.trim().toLowerCase();
  return { name, ...(image ? { image } : {}), ...(email ? { email } : {}), bot: user.is_bot === true };
}

export function httpSlackApi(options: { clientId: string; clientSecret: string; signingSecret: string; fetch?: typeof fetch; base?: string }): SlackApi {
  const base = options.base ?? 'https://slack.com';
  const doFetch = options.fetch ?? fetch;

  async function call(method: string, token: string | undefined, params: Record<string, string | boolean | undefined>, form = false): Promise<Json> {
    const entries = Object.entries(params).filter((e): e is [string, string | boolean] => e[1] !== undefined);
    const headers: Record<string, string> = {};
    if (token) headers.authorization = `Bearer ${token}`;
    let res: Response;
    if (form) {
      headers['content-type'] = 'application/x-www-form-urlencoded';
      res = await doFetch(`${base}/api/${method}`, { method: 'POST', headers, body: new URLSearchParams(entries.map(([k, v]) => [k, String(v)])).toString(), signal: AbortSignal.timeout(TIMEOUT_MS) });
    } else {
      headers['content-type'] = 'application/json; charset=utf-8';
      res = await doFetch(`${base}/api/${method}`, { method: 'POST', headers, body: JSON.stringify(Object.fromEntries(entries)), signal: AbortSignal.timeout(TIMEOUT_MS) });
    }
    if (res.status === 429) {
      const after = Number(res.headers.get('retry-after'));
      throw new SlackApiError('ratelimited', Number.isFinite(after) && after > 0 ? after * 1000 : 30_000);
    }
    const json = rec(await res.json().catch(() => ({})));
    if (json.ok !== true) throw new SlackApiError(str(json.error) ?? `http_${res.status}`);
    return json;
  }

  return {
    authorizeUrl({ state, redirectUri, botScopes, userScopes }) {
      const url = new URL(`${base}/oauth/v2/authorize`);
      url.searchParams.set('client_id', options.clientId);
      if (botScopes.length) url.searchParams.set('scope', botScopes.join(','));
      if (userScopes.length) url.searchParams.set('user_scope', userScopes.join(','));
      url.searchParams.set('redirect_uri', redirectUri);
      url.searchParams.set('state', state);
      return url.toString();
    },
    async exchange(code, redirectUri) {
      const json = await call('oauth.v2.access', undefined, { client_id: options.clientId, client_secret: options.clientSecret, code, redirect_uri: redirectUri }, true);
      const team = rec(json.team);
      const authed = rec(json.authed_user);
      const botToken = json.token_type === 'bot' ? str(json.access_token) : undefined;
      const userToken = str(authed.access_token);
      return {
        team: { id: String(team.id ?? ''), name: String(team.name ?? '') },
        ...(botToken ? { bot: { token: botToken, userId: String(json.bot_user_id ?? '') } } : {}),
        ...(userToken ? { user: { id: String(authed.id ?? ''), token: userToken } } : {}),
      };
    },
    async who(token) {
      const json = await call('auth.test', token, {});
      return { teamId: String(json.team_id ?? ''), teamName: String(json.team ?? ''), domain: domainOf(String(json.url ?? '')), userId: String(json.user_id ?? '') };
    },
    async ownProfile(userToken) {
      const json = await call('users.profile.get', userToken, {}, true);
      return personOf(rec(json.profile));
    },
    async user(botToken, userId) {
      const json = await call('users.info', botToken, { user: userId }, true);
      const user = rec(json.user);
      return personOf(rec(user.profile), user);
    },
    async channels(botToken) {
      const found: SlackChannelInfo[] = [];
      let cursor: string | undefined;
      // A bound on a workspace with thousands of channels: the picker searches what was read.
      for (let page = 0; page < 10; page++) {
        const json = await call('conversations.list', botToken, { types: 'public_channel,private_channel', exclude_archived: 'true', limit: '200', cursor }, true);
        for (const c of Array.isArray(json.channels) ? json.channels : []) found.push(channelOf(rec(c)));
        cursor = str(rec(json.response_metadata).next_cursor);
        if (!cursor) break;
      }
      return found;
    },
    async channel(botToken, channelId) {
      const json = await call('conversations.info', botToken, { channel: channelId }, true);
      return channelOf(rec(json.channel));
    },
    async join(botToken, channelId) {
      await call('conversations.join', botToken, { channel: channelId });
    },
    async post(token, post) {
      const json = await call('chat.postMessage', token, {
        channel: post.channel,
        text: post.text,
        thread_ts: post.threadTs,
        username: post.username,
        icon_url: post.iconUrl,
        unfurl_links: false,
      });
      return { ts: String(json.ts ?? '') };
    },
    async upload(token, upload) {
      // Slack's external upload (files.uploadV2): an address per file, the bytes, then one call that shares them all.
      const ids: string[] = [];
      for (const file of upload.files) {
        const slot = await call('files.getUploadURLExternal', token, { filename: file.name, length: String(file.bytes.byteLength) }, true);
        const url = str(slot.upload_url);
        const id = str(slot.file_id);
        if (!url || !id) throw new SlackApiError('upload_url_missing');
        const sent = await doFetch(url, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: Buffer.from(file.bytes), signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
        if (!sent.ok) throw new SlackApiError(`upload_http_${sent.status}`);
        ids.push(id);
      }
      await call('files.completeUploadExternal', token, {
        files: JSON.stringify(ids.map((id, i) => ({ id, title: upload.files[i]!.name }))),
        channel_id: upload.channel,
        thread_ts: upload.threadTs,
        initial_comment: upload.text || undefined,
      }, true);
      return { fileIds: ids };
    },
    async fileShare(botToken, fileId, channel) {
      const json = await call('files.info', botToken, { file: fileId }, true);
      const shares = rec(rec(json.file).shares);
      for (const kind of ['public', 'private']) {
        const list = rec(shares[kind])[channel];
        const first = Array.isArray(list) ? rec(list[0]) : undefined;
        const ts = first ? str(first.ts) : undefined;
        if (ts) {
          const threadTs = str(first!.thread_ts);
          return { ts, ...(threadTs && threadTs !== ts ? { threadTs } : {}) };
        }
      }
      return undefined;
    },
    async revoke(token) {
      await call('auth.revoke', token, {}, true);
    },
    verify(request) {
      return verifySlackRequest(options.signingSecret, request);
    },
    signState: (state) => signSlackState(options.clientSecret, state),
    readState: (state) => readSlackState(options.clientSecret, state),
  };
}

/** The deployment's Slack app, when its operator configured one. */
export function slackApiFromEnv(): SlackApi | undefined {
  const clientId = process.env.HARBOR_SLACK_CLIENT_ID;
  const clientSecret = process.env.HARBOR_SLACK_CLIENT_SECRET;
  const signingSecret = process.env.HARBOR_SLACK_SIGNING_SECRET;
  if (!clientId || !clientSecret || !signingSecret) return undefined;
  return httpSlackApi({ clientId, clientSecret, signingSecret });
}
