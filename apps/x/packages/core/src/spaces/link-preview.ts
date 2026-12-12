// OpenGraph unfurling for link cards in Spaces chat. Lives in core so both
// hosts serve it — the Electron main handler and the rowboat-server RPC
// handler call the same fetcher (the renderer can't cross-origin either way).
// Failures are nulls, never errors: a card is decoration. Reading a page into
// a card is the protocol's (link-preview.ts, 2026-12-09), shared with Harbor,
// which fetches for the web app, and with the phone.

import { LINK_PREVIEW_MAX_HTML_BYTES, readLinkPreview, readTweetOembed, tweetOembedUrl, type LinkPreview } from '@rowboat/spaces-protocol';

export type { LinkPreview };

const FETCH_TIMEOUT_MS = 8_000;
const MAX_JSON_BYTES = 64 * 1024;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;

const cache = new Map<string, { at: number; preview: LinkPreview | null }>();

function cacheGet(url: string): { preview: LinkPreview | null } | null {
  const hit = cache.get(url);
  if (!hit) return null;
  if (Date.now() - hit.at > CACHE_TTL_MS) {
    cache.delete(url);
    return null;
  }
  return hit;
}

function cachePut(url: string, preview: LinkPreview | null) {
  // Insertion-ordered Map: evict the oldest entry once full.
  if (cache.size >= CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(url, { at: Date.now(), preview });
}

/** Header charset first, then a <meta> declaration in the first 1 KiB, else UTF-8. Unknown labels fall back to UTF-8. */
function pickCharset(contentType: string, head: Uint8Array): string {
  const fromHeader = /charset\s*=\s*["']?([\w.:-]+)/i.exec(contentType)?.[1];
  const sniffed = Buffer.from(head.subarray(0, 1024)).toString('latin1');
  const fromMeta =
    /<meta\s[^>]*charset\s*=\s*["']?\s*([\w.:-]+)/i.exec(sniffed)?.[1] ??
    /<meta\s[^>]*http-equiv\s*=\s*["']?content-type["']?[^>]*charset\s*=\s*([\w.:-]+)/i.exec(sniffed)?.[1];
  for (const label of [fromHeader, fromMeta]) {
    if (!label) continue;
    try {
      return new TextDecoder(label).encoding;
    } catch {
      // unknown label — try the next source
    }
  }
  return 'utf-8';
}

async function readCapped(res: Response, maxBytes: number): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < maxBytes) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
    total += value.byteLength;
  }
  void reader.cancel().catch(() => {});
  const bytes = Buffer.concat(chunks);
  return new TextDecoder(pickCharset(res.headers.get('content-type') ?? '', bytes), { fatal: false }).decode(bytes);
}

export async function fetchLinkPreview(rawUrl: string): Promise<LinkPreview | null> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return null;
  }
  if (target.protocol !== 'https:') return null;
  const cached = cacheGet(target.href);
  if (cached) return cached.preview;

  let preview: LinkPreview | null = null;
  try {
    const res = await fetch(target.href, {
      signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      headers: {
        accept: 'text/html,application/xhtml+xml',
        // Some sites refuse UA-less requests outright.
        'user-agent': 'Mozilla/5.0 (compatible; Rowboat/1.0; link-preview)',
      },
    });
    const type = res.headers.get('content-type') ?? '';
    if (res.ok && /text\/html|application\/xhtml/i.test(type)) {
      // Redirects may have landed elsewhere; relative addresses resolve there.
      preview = readLinkPreview(await readCapped(res, LINK_PREVIEW_MAX_HTML_BYTES), target.href, res.url || target.href);
    }
  } catch {
    preview = null;
  }
  // A post on X whose page reads as nothing (2026-12-09): X's oEmbed instead.
  const oembed = preview ? null : tweetOembedUrl(target.href);
  if (oembed) {
    try {
      const res = await fetch(oembed, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS), headers: { accept: 'application/json' } });
      if (res.ok) preview = readTweetOembed(JSON.parse(await readCapped(res, MAX_JSON_BYTES)), target.href);
    } catch {
      preview = null;
    }
  }
  cachePut(target.href, preview);
  return preview;
}
