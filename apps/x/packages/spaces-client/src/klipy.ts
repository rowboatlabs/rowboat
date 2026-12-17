import { z } from 'zod';

// GIFs from KLIPY (https://docs.klipy.com), shared by the desktop, the web
// app and the phone (2026-12-15, Spaces thread "support posting gifs").
//
// KLIPY's standard integration terms (docs.klipy.com/integration-requirements)
// decide the shape: API calls and media loads come from the person's own app,
// never through Harbor; media URLs are used exactly as returned (no copying,
// no rewritten query strings); results keep KLIPY's order. So a posted GIF is
// a markdown image of KLIPY's own URL in the message body, which every client
// already renders inline, and this module only talks to KLIPY.

export const KLIPY_API = 'https://api.klipy.com/api/v1';

/** Required by KLIPY's attribution guidelines as the search field's placeholder. */
export const KLIPY_SEARCH_PLACEHOLDER = 'Search KLIPY';

const Media = z.object({ url: z.string().url(), width: z.number(), height: z.number() });
const Rendition = z.object({ gif: Media.optional(), webp: Media.optional() }).passthrough();

const Item = z
  .object({
    slug: z.string(),
    title: z.string().optional(),
    type: z.string().optional(),
    file: z.object({ hd: Rendition.optional(), md: Rendition.optional(), sm: Rendition.optional(), xs: Rendition.optional() }).passthrough().optional(),
  })
  .passthrough();

const Page = z.object({
  result: z.boolean().optional(),
  data: z.object({
    data: z.array(z.unknown()),
    current_page: z.number().optional(),
    has_next: z.boolean().optional(),
  }),
});

export type KlipyMedia = z.infer<typeof Media>;

/** One GIF as the pickers need it: a small preview for the grid and the rendition a message posts. */
export interface KlipyGif {
  slug: string;
  title: string;
  /** Shown in the picker's grid. */
  preview: KlipyMedia;
  /** Put in the message. */
  post: KlipyMedia;
}

export interface KlipyPage {
  gifs: KlipyGif[];
  page: number;
  hasNext: boolean;
}

/**
 * The renditions picked from a result. WebP, not GIF: KLIPY's own size table
 * puts an hd WebP at about a fifth of the hd GIF, and every client animates
 * it (Chromium, expo-image). A result without WebP falls back to its GIF.
 */
export function readKlipyGif(raw: unknown): KlipyGif | null {
  const item = Item.safeParse(raw);
  if (!item.success) return null;
  const { slug, title, type, file } = item.data;
  if (type !== undefined && type !== 'gif') return null;
  const pick = (...sizes: ('hd' | 'md' | 'sm' | 'xs')[]) => {
    for (const size of sizes) {
      const r = file?.[size];
      const media = r?.webp ?? r?.gif;
      if (media) return media;
    }
    return undefined;
  };
  const post = pick('hd', 'md', 'sm', 'xs');
  const preview = pick('sm', 'xs', 'md', 'hd');
  if (!post || !preview) return null;
  return { slug, title: title?.trim() || 'GIF', preview, post };
}

export interface KlipyClientOptions {
  /** The app key KLIPY issued. */
  appKey: string;
  /** A stable, anonymous id for the person (KLIPY's `customer_id`). */
  customerId: string;
  locale?: string;
  fetch?: typeof fetch;
}

/** The calls the pickers make, straight to KLIPY from the person's own app. */
export class KlipyClient {
  private readonly fetch: typeof fetch;

  constructor(private readonly opts: KlipyClientOptions) {
    this.fetch = opts.fetch ?? globalThis.fetch.bind(globalThis);
  }

  /** Trending when the query is blank, else search. */
  async gifs(query: string, page = 1, signal?: AbortSignal): Promise<KlipyPage> {
    const q = query.trim();
    const params = new URLSearchParams({ page: String(page), per_page: '24', customer_id: this.opts.customerId });
    if (this.opts.locale) params.set('locale', this.opts.locale);
    if (q) params.set('q', q);
    const res = await this.fetch(`${this.base()}/gifs/${q ? 'search' : 'trending'}?${params}`, { signal });
    if (!res.ok) throw new Error(`KLIPY answered ${res.status}`);
    const body = Page.parse(await res.json());
    return {
      gifs: body.data.data.map(readKlipyGif).filter((g): g is KlipyGif => g !== null),
      page: body.data.current_page ?? page,
      hasNext: body.data.has_next ?? false,
    };
  }

  /**
   * Tell KLIPY a GIF was sent (its Share Trigger), with the search that found
   * it. Best effort: a failure never blocks the post.
   */
  async shared(slug: string, query: string): Promise<void> {
    const q = query.trim();
    await this.fetch(`${this.base()}/gifs/share/${encodeURIComponent(slug)}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ customer_id: this.opts.customerId, ...(q ? { q } : {}) }),
    }).catch(() => undefined);
  }

  private base(): string {
    return `${KLIPY_API}/${encodeURIComponent(this.opts.appKey)}`;
  }
}

/** What a picked GIF puts in a message: a markdown image of KLIPY's URL, untouched. */
export function klipyGifMarkdown(gif: Pick<KlipyGif, 'title' | 'post'>): string {
  const alt = gif.title.replace(/[[\]\\\n]/g, ' ').trim() || 'GIF';
  // CommonMark's <…> form keeps a URL with spaces or parentheses whole without changing it.
  const url = /[\s()<>]/.test(gif.post.url) ? `<${gif.post.url}>` : gif.post.url;
  return `![${alt}](${url})`;
}
