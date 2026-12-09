import { getAccessToken } from './account'

// Rowboat's own API from the web app (2026-12-01, web huddles): models, voice
// and config. The API takes no cross-origin calls, so the page asks its own
// domain, which passes these few paths on (vercel.json; the dev server does
// the same). Nothing else is reachable through it.

export const ROWBOAT_API = '/_rowboat/v1'

/** A call as the signed-in person; a refused token is refreshed once. */
export async function rowboatFetch(path: string, init: RequestInit = {}): Promise<Response> {
    const send = async (opts?: { forceRefresh: true }) => {
        const headers = new Headers(init.headers)
        headers.set('Authorization', `Bearer ${await getAccessToken(opts)}`)
        // A browser decides its own; naming one only costs a refusal in some.
        headers.delete('User-Agent')
        return fetch(path.startsWith('/') ? path : `${ROWBOAT_API}/${path}`, { ...init, headers, credentials: 'omit' })
    }
    const first = await send()
    if (first.status !== 401) return first
    await first.body?.cancel().catch(() => {})
    return send({ forceRefresh: true })
}

/** An error worth showing: the API says why in JSON, or only with a status. */
export async function apiError(response: Response, doing: string): Promise<Error> {
    const body = (await response.json().catch(() => null)) as { error?: string | { message?: string } } | null
    const said = typeof body?.error === 'string' ? body.error : body?.error?.message
    return new Error(said ? `${doing}: ${said}` : `${doing} (${response.status})`)
}

/** The page answers unknown paths with itself, so a path that isn't passed on comes back as a web page. */
export const isPage = (response: Response): boolean => (response.headers.get('content-type') ?? '').includes('text/html')
