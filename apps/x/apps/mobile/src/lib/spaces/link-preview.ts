// OpenGraph unfurling for link cards (RN fetch has no CORS wall, so the phone
// fetches pages directly). Reading a page or a post on X into a card is the
// protocol's (link-preview.ts, 2026-12-09), shared with the desktop and
// Harbor. Failures are nulls, never errors: a card is decoration.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { LINK_PREVIEW_MAX_HTML_BYTES, readLinkPreview, readTweetOembed, tweetOembedUrl, type LinkPreview } from '@rowboat/spaces-protocol';

export type { LinkPreview };

const FETCH_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;

const cache = new Map<string, { at: number; preview: LinkPreview | null }>();

// Persisted so a cold launch paints cards with the messages instead of popping
// them in a beat later (that pop was a visible jump). Stale-but-shown for a
// week; refetched after CACHE_TTL_MS like before.
const DISK_KEY = 'rowboat.spaces.linkPreviews.v1';
const SHOW_STALE_MS = 7 * 24 * 60 * 60 * 1000;
void AsyncStorage.getItem(DISK_KEY)
  .then((raw) => {
    if (!raw) return;
    for (const [href, entry] of JSON.parse(raw) as [string, { at: number; preview: LinkPreview | null }][]) {
      if (!cache.has(href) && Date.now() - entry.at < SHOW_STALE_MS) cache.set(href, entry);
    }
  })
  .catch(() => {});
let persistTimer: ReturnType<typeof setTimeout> | undefined;
function persistSoon(): void {
  if (persistTimer) clearTimeout(persistTimer);
  persistTimer = setTimeout(() => {
    void AsyncStorage.setItem(DISK_KEY, JSON.stringify([...cache.entries()])).catch(() => {});
  }, 1000);
}

/** The message's links worth a card, in order — skips code and image embeds. */
export const MAX_UNFURLS = 3;
export function previewUrls(body: string): string[] {
  const stripped = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const removed = new Set([...stripped.matchAll(/\]\(<(https:\/\/[^\s<>]+)>\)/g)].map((m) => m[1]!));
  const found: string[] = [];
  for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
    const url = m[0]!.replace(/[.,;:!?]+$/, '');
    // `[url](<url>)`: the author removed this preview in the desktop or web
    // composer (2026-12-14, renderer lib/spaces-unfurl.ts; a bare <url> is a pasted link).
    if (removed.has(url)) continue;
    if (/\.(png|jpe?g|gif|webp|heic|svg)(\?|$)/i.test(url)) continue;
    // A link to a file, attachment or message in a space opens in the app;
    // a web preview of it says nothing (2026-10-28).
    if (/^https:\/\/[^/]+\/s\/[^/]+\/[abm]\//.test(url)) continue;
    if (!found.includes(url)) found.push(url);
    if (found.length >= MAX_UNFURLS) break;
  }
  return found;
}

/** Synchronous cache hit — lets a card paint on first render (no layout jump). */
export function peekLinkPreview(rawUrl: string): LinkPreview | null | undefined {
  try {
    const hit = cache.get(new URL(rawUrl).href);
    return hit && Date.now() - hit.at < SHOW_STALE_MS ? hit.preview : undefined;
  } catch {
    return undefined;
  }
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreview | null> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:') return null;
  const hit = cache.get(target.href);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.preview;

  let preview: LinkPreview | null = null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(target.href, {
      signal: controller.signal,
      headers: { accept: 'text/html,application/xhtml+xml' },
    });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && /text\/html|application\/xhtml/i.test(type)) {
      const html = (await res.text()).slice(0, LINK_PREVIEW_MAX_HTML_BYTES);
      preview = readLinkPreview(html, target.href, res.url || target.href);
    }
  } catch {
    // timeouts, DNS, refused UA — no card from the page
  }
  // A post on X whose page reads as nothing (2026-12-09): X's oEmbed instead.
  const oembed = preview ? null : tweetOembedUrl(target.href);
  try {
    if (oembed) {
      const answer = await fetch(oembed, { signal: controller.signal, headers: { accept: 'application/json' } });
      if (answer.ok) preview = readTweetOembed(await answer.json(), target.href);
    }
  } catch {
    // no card
  } finally {
    clearTimeout(timer);
  }
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  // A failed refetch never erases a card we already had.
  const previous = cache.get(target.href)?.preview ?? null;
  cache.delete(target.href);
  cache.set(target.href, { at: Date.now(), preview: preview ?? previous });
  persistSoon();
  return preview ?? previous;
}
