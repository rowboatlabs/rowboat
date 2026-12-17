import { z } from 'zod';

// Link cards in Spaces chat (2026-12-09): what a card shows, and how a page or
// a tweet becomes one. Only the reading is here, shared by every host that
// fetches: Harbor for the web app (api.ts linkPreview), the desktop's core,
// and the phone. Each host fetches its own way; a card is decoration, so a
// page that reads as nothing is a null, never an error.

export const LinkPreview = z.object({
  url: z.string(),
  title: z.string().optional(),
  description: z.string().optional(),
  imageUrl: z.string().optional(),
  siteName: z.string().optional(),
  /** Absolute https favicon address (falls back to /favicon.ico on the final origin). */
  favicon: z.string().optional(),
});
export type LinkPreview = z.infer<typeof LinkPreview>;

/** Read at most this much of a page: og tags live in <head>. */
export const LINK_PREVIEW_MAX_HTML_BYTES = 512 * 1024;

const NAMED_ENTITIES: Readonly<Record<string, string>> = { mdash: '—', amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

// One pass (2026-12-17): decoding entity by entity turned "&amp;lt;" into "<", not "&lt;".
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(mdash|amp|lt|gt|quot|apos|nbsp));/gi, (raw, hex?: string, dec?: string, name?: string) =>
    hex ? String.fromCodePoint(parseInt(hex, 16)) : dec ? String.fromCodePoint(parseInt(dec, 10)) : (NAMED_ENTITIES[name!] ?? raw),
  );
}

/** content of the first matching <meta property|name=... content=...>; attribute order varies in the wild. */
function metaContent(html: string, key: string): string | null {
  const attr = `(?:property|name)\\s*=\\s*["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`;
  const m =
    new RegExp(`<meta\\s[^>]*${attr}[^>]*?content\\s*=\\s*["']([^"']*)["'][^>]*>`, 'i').exec(html) ??
    new RegExp(`<meta\\s[^>]*?content\\s*=\\s*["']([^"']*)["'][^>]*${attr}[^>]*>`, 'i').exec(html);
  const value = m?.[1] ? decodeHtmlEntities(m[1]).trim() : '';
  return value.length > 0 ? value : null;
}

function httpsUrl(href: string, base: string): string | undefined {
  try {
    const abs = new URL(href, base);
    return abs.protocol === 'https:' ? abs.href : undefined;
  } catch {
    return undefined;
  }
}

/** The page's declared icon (either attribute order), else /favicon.ico on the final origin. https only. */
function faviconFor(html: string, base: string): string | undefined {
  const rel = `rel\\s*=\\s*["'](?:shortcut icon|icon|apple-touch-icon)["']`;
  const m =
    new RegExp(`<link\\s[^>]*${rel}[^>]*?href\\s*=\\s*["']([^"']+)["'][^>]*>`, 'i').exec(html) ??
    new RegExp(`<link\\s[^>]*?href\\s*=\\s*["']([^"']+)["'][^>]*${rel}[^>]*>`, 'i').exec(html);
  const href = m?.[1] ? decodeHtmlEntities(m[1]).trim() : null;
  return (href ? httpsUrl(href, base) : undefined) ?? httpsUrl('/favicon.ico', base);
}

function clip(text: string | null | undefined, max: number): string | undefined {
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

/**
 * A page's card from its HTML: OpenGraph, then Twitter tags, then <title>.
 * `base` is where the fetch landed after redirects, for relative addresses.
 */
export function readLinkPreview(html: string, url: string, base: string = url): LinkPreview | null {
  const title =
    metaContent(html, 'og:title') ??
    metaContent(html, 'twitter:title') ??
    (() => {
      const t = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
      return t ? decodeHtmlEntities(t).trim() || null : null;
    })();
  const description = metaContent(html, 'og:description') ?? metaContent(html, 'twitter:description') ?? metaContent(html, 'description');
  if (!title && !description) return null;
  const image = metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image');
  return {
    url,
    title: clip(title, 200),
    description: clip(description, 300),
    imageUrl: image ? httpsUrl(image, base) : undefined,
    siteName: clip(metaContent(html, 'og:site_name'), 100),
    favicon: faviconFor(html, base),
  };
}

// Tweets (2026-12-09): x.com serves its og tags only to some fetchers and some
// networks, and a JavaScript shell with none to the rest. X's public oEmbed
// endpoint answers for every public post without a key, so a tweet whose page
// reads as nothing is asked there instead.

const TWEET = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/[A-Za-z0-9_]{1,15}\/status(?:es)?\/\d+/;

/** The oEmbed address for a link to a post on X, or null when it isn't one. */
export function tweetOembedUrl(url: string): string | null {
  const m = TWEET.exec(url);
  if (!m) return null;
  return `https://publish.twitter.com/oembed?omit_script=1&dnt=1&url=${encodeURIComponent(m[0])}`;
}

const TweetOembed = z.object({
  author_name: z.string().optional(),
  author_url: z.string().optional(),
  html: z.string(),
});

/** A tweet's card from X's oEmbed answer: the author as the title, the post's text as the description. */
export function readTweetOembed(json: unknown, url: string): LinkPreview | null {
  const parsed = TweetOembed.safeParse(json);
  if (!parsed.success) return null;
  const { author_name: author, author_url: authorUrl, html } = parsed.data;
  const paragraph = /<p[^>]*>([\s\S]*?)<\/p>/i.exec(html)?.[1] ?? '';
  const text = decodeHtmlEntities(paragraph.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '')).trim();
  const handle = authorUrl ? /\/([A-Za-z0-9_]{1,15})\/?$/.exec(authorUrl)?.[1] : undefined;
  if (!author && !text) return null;
  return {
    url,
    title: clip(author ? (handle ? `${author} (@${handle}) on X` : `${author} on X`) : 'Post on X', 200),
    description: clip(text, 300),
    siteName: 'X',
    favicon: 'https://abs.twimg.com/favicons/twitter.3.ico',
  };
}
