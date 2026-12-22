// OpenGraph unfurling for link cards: from Harbor's cache when it has the card,
// else the phone fetches the page itself (RN fetch has no CORS wall). Reading a page or a post on X into a card is the
// protocol's (link-preview.ts, 2026-12-09), shared with the desktop and
// Harbor. Failures are nulls, never errors: a card is decoration.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { LINK_PREVIEW_MAX_HTML_BYTES, readLinkPreview, readTweetOembed, tweetOembedUrl, type LinkPreview } from '@rowboat/spaces-protocol';

import { remember } from '../remember';
import { imageShape } from './unfurl';

export type { LinkPreview };
// Which links get a card is unfurl.ts (pure, tested in Node, 2026-12-12).
export { MAX_UNFURLS, previewUrls } from './unfurl';

const FETCH_TIMEOUT_MS = 8_000;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 200;
/** How long a new card waits for its image's size before it shows without one. */
const MEASURE_WAIT_MS = 1_500;

/** Where a card's image goes: under the text, as a thumbnail, or nowhere. */
export type ImageShape = 'wide' | 'thumb' | 'failed';
// The image's shape is kept with its preview, on disk (2026-12-20, #1449): it
// was measured after the card showed and held in memory only, so every card
// with an image grew its row twice, and again after every relaunch.
type Entry = { at: number; preview: LinkPreview | null; shape?: ImageShape };
const cache = new Map<string, Entry>();

// Persisted so a cold launch paints cards with the messages instead of popping
// them in a beat later (that pop was a visible jump). Stale-but-shown for a
// week; refetched after CACHE_TTL_MS like before.
const DISK_KEY = 'rowboat.spaces.linkPreviews.v1';
const SHOW_STALE_MS = 7 * 24 * 60 * 60 * 1000;
// Every read waits for it (2026-12-20, #1449): a chat opened right after a
// cold launch asked before it was in, and fetched every card again.
const loaded = AsyncStorage.getItem(DISK_KEY)
  .then((raw) => {
    if (!raw) return;
    for (const [href, entry] of JSON.parse(raw) as [string, Entry][]) {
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

const hrefOf = remember((rawUrl: string): string | null => {
  try {
    return new URL(rawUrl).href;
  } catch {
    return null;
  }
});

/** Synchronous cache hit — lets a card paint on first render (no layout jump). */
export function peekLinkPreview(rawUrl: string): LinkPreview | null | undefined {
  const href = hrefOf(rawUrl);
  const hit = href === null ? undefined : cache.get(href);
  return hit && Date.now() - hit.at < SHOW_STALE_MS ? hit.preview : undefined;
}

/**
 * The card as it can be drawn now: undefined until its preview is in and, when
 * it has an image, that image's shape, so it lands at its final height in one
 * step (2026-12-20, #1449). Null when the link has no card.
 */
export function peekCard(rawUrl: string): LinkPreview | null | undefined {
  const preview = peekLinkPreview(rawUrl);
  return preview?.imageUrl && peekImageShape(rawUrl) === undefined ? undefined : preview;
}

/** The shape of the image in `rawUrl`'s card, once measured. */
export function peekImageShape(rawUrl: string): ImageShape | undefined {
  const href = hrefOf(rawUrl);
  return href === null ? undefined : cache.get(href)?.shape;
}

/**
 * Cards Harbor already has (2026-12-20): a message read with `linkPreviews`,
 * or a `link_previews` frame once they landed after the post. Kept like a
 * fetched card, its image's shape from the size Harbor read, so every row
 * showing the link draws it at once and nothing asks for it again.
 */
export function primeLinkPreviews(previews: readonly LinkPreview[]): void {
  for (const preview of previews) {
    const href = hrefOf(preview.url);
    if (href === null) continue;
    const was = cache.get(href);
    const shape = declaredShape(preview) ?? (was?.preview?.imageUrl === preview.imageUrl ? was?.shape : undefined);
    cache.delete(href);
    cache.set(href, { at: Date.now(), preview, ...(shape ? { shape } : {}) });
  }
  if (previews.length > 0) persistSoon();
}

/** The image's shape from the size the card carries (Harbor reads it, 2026-12-20), so it needs no measuring. */
export function declaredShape(preview: LinkPreview): ImageShape | undefined {
  return preview.imageUrl && preview.imageWidth && preview.imageHeight ? imageShape(preview.imageWidth, preview.imageHeight) : undefined;
}

/** A card that measured its own image (its preview came before the size did) keeps the answer. */
export function noteImageShape(rawUrl: string, shape: ImageShape): void {
  const href = hrefOf(rawUrl);
  const entry = href === null ? undefined : cache.get(href);
  if (!entry || entry.shape === shape) return;
  entry.shape = shape;
  persistSoon();
}

// Harbor first (2026-12-20, #1449): it keeps the cards members asked for, so a
// link someone already opened answers in ~100ms with ~600 bytes, where the
// phone read up to 512KB of the page itself (~240KB for a pull request on
// GitHub) over a cellular link. The page itself only when Harbor has no card.
type Source = { linkPreview(url: string): Promise<LinkPreview | null> };
let harbor: Source | undefined;
/** The signed-in org whose Harbor reads cards for us; any org's will do. */
export function readPreviewsVia(source: Source): void {
  harbor = source;
}

// One request per link at a time (2026-12-20, #1449): the reveal and each card asked at once.
const inFlight = new Map<string, Promise<LinkPreview | null>>();

/**
 * The preview for `rawUrl`, its image's shape measured before it answers (up
 * to MEASURE_WAIT_MS), so a new card lands at its final height in one step.
 */
export function fetchLinkPreview(rawUrl: string): Promise<LinkPreview | null> {
  let target: URL;
  try {
    target = new URL(rawUrl);
  } catch {
    return Promise.resolve(null);
  }
  if (target.protocol !== 'https:') return Promise.resolve(null);
  const href = target.href;
  const running = inFlight.get(href);
  if (running) return running;
  const request = loaded.then(() => readPreview(target)).finally(() => inFlight.delete(href));
  inFlight.set(href, request);
  return request;
}

async function readPreview(target: URL): Promise<LinkPreview | null> {
  const hit = cache.get(target.href);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    // A card saved before shapes were kept measures once.
    if (hit.preview?.imageUrl && hit.shape === undefined) await measureImage(target.href, hit.preview.imageUrl);
    return hit.preview;
  }

  let preview: LinkPreview | null = harbor ? await harbor.linkPreview(target.href).catch(() => null) : null;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
  if (!preview) {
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
  const was = cache.get(target.href);
  const kept = preview ?? was?.preview ?? null;
  // The same image keeps the shape it had; a new one is measured.
  const src = kept?.imageUrl;
  const shape = (kept && declaredShape(kept)) ?? (src && was?.preview?.imageUrl === src ? was.shape : undefined);
  cache.delete(target.href);
  cache.set(target.href, { at: Date.now(), preview: kept, ...(shape ? { shape } : {}) });
  if (src && !shape) await measureImage(target.href, src);
  persistSoon();
  return kept;
}

/**
 * The shape of `src`, the image in `href`'s card, read by loading it with
 * expo-image (downscaled: only its proportions matter). Undefined when it
 * takes longer than MEASURE_WAIT_MS: the card then shows and measures it
 * itself, and a late answer is still kept for the next time it is drawn.
 */
async function measureImage(href: string, src: string): Promise<ImageShape | undefined> {
  // Required here, not imported: expo-image is native, and loading it is the card's cost, not the module's.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const { Image } = require('expo-image') as typeof import('expo-image');
  const measured = Image.loadAsync(src, { maxWidth: 480 }).then(
    (ref): ImageShape => {
      const shape = ref.width > 0 && ref.height > 0 ? imageShape(ref.width, ref.height) : 'failed';
      ref.release();
      return shape;
    },
    (): ImageShape => 'failed',
  );
  void measured.then((shape) => {
    if (cache.get(href)?.preview?.imageUrl === src) noteImageShape(href, shape);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<undefined>((resolve) => {
    timer = setTimeout(() => resolve(undefined), MEASURE_WAIT_MS);
  });
  try {
    return await Promise.race([measured, late]);
  } finally {
    clearTimeout(timer);
  }
}
