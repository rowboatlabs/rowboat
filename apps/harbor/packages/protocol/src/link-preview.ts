import { z } from 'zod';
import { parseOrgUrl } from './ids.js';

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
  /**
   * The image's size in pixels, both or neither (2026-12-20): the page's
   * og:image:width/height, else read by Harbor from the image's first bytes.
   * A client places the image (a wide banner or a thumbnail) before loading it,
   * so a card lands at its final height.
   */
  imageWidth: z.number().int().positive().optional(),
  imageHeight: z.number().int().positive().optional(),
});
export type LinkPreview = z.infer<typeof LinkPreview>;

/** Read at most this much of a page: og tags live in <head>. */
export const LINK_PREVIEW_MAX_HTML_BYTES = 512 * 1024;

// Latin-1 block, U+00A0..U+00FF in order.
const LATIN1_ENTITIES =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'.split(' ');

const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  ndash: '\u2013',
  mdash: '\u2014',
  lsquo: '\u2018',
  rsquo: '\u2019',
  sbquo: '\u201A',
  ldquo: '\u201C',
  rdquo: '\u201D',
  bdquo: '\u201E',
  bull: '\u2022',
  hellip: '\u2026',
  prime: '\u2032',
  Prime: '\u2033',
  euro: '\u20AC',
  trade: '\u2122',
  larr: '\u2190',
  rarr: '\u2192',
};
LATIN1_ENTITIES.forEach((name, i) => {
  // A non-breaking space reads as a plain space on a card.
  NAMED_ENTITIES[name] = name === 'nbsp' ? ' ' : String.fromCharCode(0xa0 + i);
});

/**
 * One pass over the text, so `&amp;lt;` becomes the literal `&lt;` and is not
 * decoded a second time. Unknown or out-of-range references are left as written.
 */
export function decodeHtmlEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** A quoted attribute value: the quote that opens it is the one that closes it, so `'` may sit inside "…". */
const QUOTED = `(?:"([^"]*)"|'([^']*)')`;

/** content of the first matching <meta property|name=... content=...>; attribute order varies in the wild. */
function metaContent(html: string, key: string): string | null {
  const attr = `(?:property|name)\\s*=\\s*["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`;
  const m =
    new RegExp(`<meta\\s[^>]*${attr}[^>]*?content\\s*=\\s*${QUOTED}[^>]*>`, 'i').exec(html) ??
    new RegExp(`<meta\\s[^>]*?content\\s*=\\s*${QUOTED}[^>]*${attr}[^>]*>`, 'i').exec(html);
  const raw = m ? (m[1] ?? m[2]) : undefined;
  const value = raw ? decodeHtmlEntities(raw).trim() : '';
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
    new RegExp(`<link\\s[^>]*${rel}[^>]*?href\\s*=\\s*${QUOTED}[^>]*>`, 'i').exec(html) ??
    new RegExp(`<link\\s[^>]*?href\\s*=\\s*${QUOTED}[^>]*${rel}[^>]*>`, 'i').exec(html);
  const raw = m ? (m[1] ?? m[2]) : undefined;
  const href = raw ? decodeHtmlEntities(raw).trim() : null;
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
  const imageUrl = image ? httpsUrl(image, base) : undefined;
  const width = imageUrl ? pixels(metaContent(html, 'og:image:width')) : undefined;
  const height = imageUrl ? pixels(metaContent(html, 'og:image:height')) : undefined;
  return {
    url,
    title: clip(title, 200),
    description: clip(description, 300),
    imageUrl,
    siteName: clip(metaContent(html, 'og:site_name'), 100),
    favicon: faviconFor(html, base),
    ...(width && height ? { imageWidth: width, imageHeight: height } : {}),
  };
}

/** A declared pixel size: a whole positive number, within reason. */
function pixels(value: string | null): number | undefined {
  if (!value || !/^\d{1,5}$/.test(value)) return undefined;
  const n = Number(value);
  return n > 0 ? n : undefined;
}

// Which links get a card (2026-12-20, moved here from the renderer's
// spaces-unfurl.ts): Harbor fetches a message's cards when it is posted, so
// it asks the same question the clients do. The phone keeps its mirror in
// lib/spaces/unfurl.ts (its branches disagree on the renderer's file); a link
// one side skips and the other doesn't only costs a client its own fetch.

/** The message's links worth a card, at most this many. */
export const MAX_UNFURLS = 3;

/** A link straight to an image renders as the image, not a card. */
export function isDirectImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && /\.(gif|png|jpe?g|webp|heic|svg)$/i.test(u.pathname);
  } catch {
    return false;
  }
}

/**
 * The message's links worth a card, in order: skips code (fences and inline),
 * image embeds, direct image links (those already render as images), org
 * links (a space, file, message, or person renders as a chip, and the org's
 * hand-off page would only ever unfurl as "Open in Rowboat"), a space's blob
 * and change-set links (they open in the app), and links whose preview the
 * author removed in the composer, written `[url](<url>)` (2026-12-14: the
 * 12-12 marker was a bare `<url>`, but that is how the composer writes every
 * pasted link, so pasted links lost their cards. An angle-bracketed
 * destination is plain CommonMark that no editor writes.) `orgAddresses` are
 * the orgs whose root page is a hand-off: every other homepage unfurls.
 */
export function previewUrls(body: string, orgAddresses: readonly string[] = []): string[] {
  const stripped = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const removed = new Set([...stripped.matchAll(/\]\(<(https:\/\/[^\s<>]+)>\)/g)].map((m) => m[1]!));
  const found: string[] = [];
  for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
    const url = m[0]!.replace(/[.,;:!?]+$/, '');
    if (removed.has(url)) continue;
    if (isDirectImageUrl(url)) continue;
    if (/^https:\/\/[^/]+\/s\/[^/]+\/[abcm]\//.test(url)) continue;
    const link = parseOrgUrl(url);
    if (link && (link.kind !== 'org' || orgAddresses.includes(link.orgAddress))) continue;
    if (!found.includes(url)) found.push(url);
    if (found.length >= MAX_UNFURLS) break;
  }
  return found;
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
