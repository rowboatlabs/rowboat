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
 * Where GPT-Live calls start, or null when Rowboat doesn't offer them here.
 * Read once a launch: the answer changes only with a deploy.
 */
let gateway: Promise<string | null> | null = null;
export function liveGateway(): Promise<string | null> {
  gateway ??= fetch(`${ACCOUNT_API_URL}/v1/config`)
    .then(async (response) => {
      if (!response.ok) return null;
      const config = (await response.json()) as { liveVoice?: boolean; websocketApiUrl?: string };
      return config.liveVoice && config.websocketApiUrl ? config.websocketApiUrl : null;
    })
    .catch(() => null)
    .then((url) => {
      // A failed read is tried again on the next huddle.
      if (!url) gateway = null;
      return url;
    });
  return gateway;
}
