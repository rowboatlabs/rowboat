// OpenGraph unfurling for link cards in Spaces chat. Lives in core so both
// hosts serve it — the Electron main handler and the rowboat-server RPC
// handler call the same fetcher (the renderer can't cross-origin either way).
// Failures are nulls, never errors: a card is decoration.

export interface LinkPreview {
  url: string;
  title?: string;
  description?: string;
  imageUrl?: string;
  siteName?: string;
  /** Absolute https favicon address (falls back to /favicon.ico on the final origin). */
  favicon?: string;
}

const FETCH_TIMEOUT_MS = 8_000;
/** Read at most this much of the page — og tags live in <head>. */
const MAX_HTML_BYTES = 512 * 1024;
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
function decodeEntities(text: string): string {
  return text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|([a-z][a-z0-9]*));/gi, (whole, hex?: string, dec?: string, name?: string) => {
    if (name !== undefined) return NAMED_ENTITIES[name] ?? whole;
    const code = hex !== undefined ? parseInt(hex, 16) : parseInt(dec!, 10);
    return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : whole;
  });
}

/** A quoted attribute value: the quote that opens it is the one that closes it, so `'` may sit inside "…". */
const QUOTED = `(?:"([^"]*)"|'([^']*)')`;

/** content of the first matching <meta property|name=... content=...> — attribute order varies in the wild. */
function metaContent(html: string, key: string): string | null {
  const attr = `(?:property|name)\\s*=\\s*["']${key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`;
  const m =
    new RegExp(`<meta\\s[^>]*${attr}[^>]*?content\\s*=\\s*${QUOTED}[^>]*>`, 'i').exec(html) ??
    new RegExp(`<meta\\s[^>]*?content\\s*=\\s*${QUOTED}[^>]*${attr}[^>]*>`, 'i').exec(html);
  const raw = m ? (m[1] ?? m[2]) : undefined;
  const value = raw ? decodeEntities(raw).trim() : '';
  return value.length > 0 ? value : null;
}

/** The page's declared icon (either attribute order), else /favicon.ico on the final origin. https only. */
function faviconFor(html: string, base: string): string | undefined {
  const rel = `rel\\s*=\\s*["'](?:shortcut icon|icon|apple-touch-icon)["']`;
  const m =
    new RegExp(`<link\\s[^>]*${rel}[^>]*?href\\s*=\\s*${QUOTED}[^>]*>`, 'i').exec(html) ??
    new RegExp(`<link\\s[^>]*?href\\s*=\\s*${QUOTED}[^>]*${rel}[^>]*>`, 'i').exec(html);
  const rawHref = m ? (m[1] ?? m[2]) : undefined;
  const href = rawHref ? decodeEntities(rawHref).trim() || null : null;
  if (href) {
    try {
      const abs = new URL(href, base);
      if (abs.protocol === 'https:') return abs.href;
    } catch {
      // unusable icon address — fall through to the well-known path
    }
  }
  try {
    const origin = new URL(base);
    if (origin.protocol === 'https:') return new URL('/favicon.ico', origin).href;
  } catch {
    // no usable base
  }
  return undefined;
}

function clip(text: string | null, max: number): string | undefined {
  if (!text) return undefined;
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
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

async function readCapped(res: Response): Promise<string> {
  const reader = res.body?.getReader();
  if (!reader) return '';
  const chunks: Uint8Array[] = [];
  let total = 0;
  while (total < MAX_HTML_BYTES) {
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
      const html = await readCapped(res);
      const title =
        metaContent(html, 'og:title') ??
        metaContent(html, 'twitter:title') ??
        (() => {
          const t = /<title[^>]*>([^<]*)<\/title>/i.exec(html)?.[1];
          return t ? decodeEntities(t).trim() || null : null;
        })();
      const description = metaContent(html, 'og:description') ?? metaContent(html, 'twitter:description') ?? metaContent(html, 'description');
      const image = metaContent(html, 'og:image') ?? metaContent(html, 'twitter:image');
      // Redirects may have landed elsewhere; resolve relative addresses there.
      const base = res.url || target.href;
      let imageUrl: string | undefined;
      if (image) {
        try {
          const abs = new URL(image, base);
          if (abs.protocol === 'https:') imageUrl = abs.href;
        } catch {
          // unusable image address — card renders without one
        }
      }
      if (title || description) {
        preview = {
          url: target.href,
          title: clip(title, 200),
          description: clip(description, 300),
          imageUrl,
          siteName: clip(metaContent(html, 'og:site_name'), 100),
          favicon: faviconFor(html, base),
        };
      }
    }
  } catch {
    preview = null;
  }
  cachePut(target.href, preview);
  return preview;
}
