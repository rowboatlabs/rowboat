// Which links in a message get a preview card, and how a card's title reads.
// Pure text, no React Native, so it is tested in Node (unfurl.test.ts). The
// fetching and caching is link-preview.ts.
//
// The desktop's twins are renderer lib/spaces-unfurl.ts (previewUrls,
// withoutPreviews) and components/spaces/link-preview-card.tsx (cleanTitle),
// from desktop #1645 (2026-12-12). They are mirrored, not shared: #1645 is on
// main and not on ios-release, so moving the renderer's copy into a package
// from this branch would rewrite a file the two branches disagree on.
// Harbor's twin, which picks the links it fetches cards for when a message is
// posted, is the protocol's previewUrls (link-preview.ts, 2026-12-20). A link
// one side skips and the other doesn't only costs the phone its own fetch.

/** The message's links worth a card, at most this many. */
export const MAX_UNFURLS = 3;

/**
 * The message's links worth a card, in order: skips code (fences and inline),
 * image embeds, direct image links, links into a space (a file, attachment or
 * message opens in the app; a web preview of it says nothing, 2026-10-28), and
 * links written `[url](<url>)`: the author removed that preview in a composer
 * (2026-12-14, desktop #1688). It is plain CommonMark, so every client still
 * renders the link. A bare `<url>` is how the desktop writes a pasted link.
 */
export function previewUrls(body: string): string[] {
  const stripped = body
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ');
  const removed = new Set([...stripped.matchAll(/\]\(<(https:\/\/[^\s<>]+)>\)/g)].map((m) => m[1]!));
  const found: string[] = [];
  for (const m of stripped.matchAll(/https:\/\/[^\s<>)"'\]]+/g)) {
    const url = m[0]!.replace(/[.,;:!?]+$/, '');
    if (removed.has(url)) continue;
    if (/\.(png|jpe?g|gif|webp|heic|svg)(\?|$)/i.test(url)) continue;
    if (/^https:\/\/[^/]+\/s\/[^/]+\/[abm]\//.test(url)) continue;
    if (!found.includes(url)) found.push(url);
    if (found.length >= MAX_UNFURLS) break;
  }
  return found;
}

/** The body with each of `urls` written `[url](<url>)`, so it sends with no preview (2026-12-14, desktop #1688). */
export function withoutPreviews(body: string, urls: readonly string[]): string {
  let out = body;
  for (const url of urls) {
    const esc = url.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const marked = `[${url}](<${url}>)`;
    out = out
      .replace(new RegExp(`\\[${esc}\\]\\(${esc}\\)|<${esc}>`, 'g'), () => marked)
      .replace(new RegExp(`(^|[^<(\\[\\w/])${esc}(?![\\w/>\\]])`, 'g'), (_, lead: string) => lead + marked);
  }
  return out;
}

/**
 * The title as Slack would show it (2026-12-12, desktop #1645): a page's own
 * title often ends with the site's name, which the line above already says.
 * GitHub's PR and issue titles become "#N Title"; X's "Name (@handle) on X"
 * loses "on X".
 */
export function cleanTitle(title: string, site: string): string {
  const gh = /^(.*?) by \S+ · (?:Pull Request|Issue|Discussion) #(\d+) · \S+$/.exec(title);
  if (gh) return `#${gh[2]} ${gh[1]}`;
  let out = title.replace(/ on (?:X|Twitter)$/, '');
  for (const sep of [' · ', ' | ', ' - ', ' — ', ' – ']) {
    const at = out.lastIndexOf(sep);
    if (at > 0 && out.slice(at + sep.length).trim().toLowerCase() === site.trim().toLowerCase()) out = out.slice(0, at);
  }
  return out.trim() || title;
}

/** "github.com" for a card without a site name. */
export function siteOf(preview: { siteName?: string; url: string }): string {
  if (preview.siteName) return preview.siteName;
  try {
    return new URL(preview.url).hostname.replace(/^www\./, '');
  } catch {
    return preview.url;
  }
}

/** Wider than this, a page's image is a banner: it shows under the text, not as a square thumbnail. */
export const WIDE_RATIO = 1.4;

export function imageShape(width: number, height: number): 'wide' | 'thumb' {
  return width / Math.max(1, height) > WIDE_RATIO ? 'wide' : 'thumb';
}
