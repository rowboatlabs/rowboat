/**
 * Merge Deepgram query params onto a Rowboat WebSocket base URL from account config.
 */
export function buildDeepgramListenUrl(baseWsUrl: string, params: URLSearchParams, version: "v1" | "v2" = "v1"): string {
  const url = new URL(`/deepgram/${version}/listen`, baseWsUrl);
  // A repeated parameter (Flux's keyterm) keeps every value.
  for (const key of new Set(params.keys())) url.searchParams.delete(key);
  for (const [key, value] of params) {
    url.searchParams.append(key, value);
  }
  return url.toString();
}
