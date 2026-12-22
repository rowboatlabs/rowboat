import { ACCOUNT_API_URL } from '@/lib/spaces/endpoints';

// Rowboat's own API from the phone (2026-12-12, huddles on the phone,
// docs/huddles.md): the model gateway and the voice service's address. The
// phone signs in to the same login desk as the desktop and the web, so its
// Spaces token is a Rowboat account token there too, and these calls bill the
// person's credits as theirs do.

export type TokenGetter = (opts?: { forceRefresh?: boolean }) => Promise<string>;

/** A call as the signed-in person; a refused token is refreshed once. */
export async function rowboatFetch(getToken: TokenGetter, path: string, init: RequestInit = {}): Promise<Response> {
  const send = async (opts?: { forceRefresh: true }) => {
    const headers = new Headers(init.headers);
    headers.set('Authorization', `Bearer ${await getToken(opts)}`);
    return fetch(`${ACCOUNT_API_URL}/v1/${path.replace(/^\//, '')}`, { ...init, headers });
  };
  const first = await send();
  if (first.status !== 401) return first;
  return send({ forceRefresh: true });
}

/** An error worth showing: the API says why in JSON, or only with a status. */
export async function apiError(response: Response, doing: string): Promise<Error> {
  const body = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null;
  const said = typeof body?.error === 'string' ? body.error : body?.error?.message;
  return new Error(said ? `${doing}: ${said}` : `${doing} (${response.status})`);
}

/**
 * Rowboat's voice config: where its voice sockets are, and whether GPT-Live is offered. Read once a
 * launch: the answer changes only with a deploy; a failed read is tried again on the next huddle.
 */
type VoiceConfig = { liveVoice?: boolean; websocketApiUrl?: string };
let config: Promise<VoiceConfig | null> | null = null;
function voiceConfig(): Promise<VoiceConfig | null> {
  config ??= fetch(`${ACCOUNT_API_URL}/v1/config`)
    .then(async (response) => (response.ok ? ((await response.json()) as VoiceConfig) : null))
    .catch(() => null)
    .then((read) => {
      if (!read?.websocketApiUrl) config = null;
      return read;
    });
  return config;
}

/** Where GPT-Live calls start, or null when Rowboat doesn't offer them here. */
export async function liveGateway(): Promise<string | null> {
  const read = await voiceConfig();
  return read?.liveVoice && read.websocketApiUrl ? read.websocketApiUrl : null;
}

/**
 * Where a group huddle's speech-to-text listens (2026-12-22, #1798): Rowboat's Deepgram proxy, on the
 * same sockets as GPT-Live but offered whether or not GPT-Live is.
 */
export async function listenGateway(): Promise<string | null> {
  return (await voiceConfig())?.websocketApiUrl ?? null;
}
