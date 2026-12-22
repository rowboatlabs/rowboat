import { lookup as dnsLookup, type LookupAddress } from 'node:dns';
import { request } from 'node:https';
import { BlockList, isIP, type LookupFunction } from 'node:net';
import {
  LINK_PREVIEW_MAX_HTML_BYTES,
  readLinkPreview,
  readTweetOembed,
  tweetOembedUrl,
  type LinkPreview,
} from '@rowboat/spaces-protocol';
import { imageDimensions, sniffMime } from './mime.js';

// Link cards for the web app (api.ts linkPreview, 2026-12-09). The desktop
// and the phone fetch pages themselves; a browser can't, so Harbor does it
// for any member. Harbor sits beside the database, the internal routes and
// the cloud's metadata service, so a URL a member types must never reach
// them: every address a name resolves to is checked at connect time (so a
// name that resolves differently on the second ask still can't get through),
// every redirect is checked again, and only port 443 is dialed.

const FETCH_TIMEOUT_MS = 8_000;
const MAX_REDIRECTS = 5;
const MAX_JSON_BYTES = 64 * 1024;
/**
 * How much of a card's image is read for its size (2026-12-20). PNG, GIF and
 * WebP say it in their first 30 bytes; a JPEG's frame header follows its
 * metadata segments, which a camera's EXIF can push past a few kilobytes.
 */
const MAX_IMAGE_HEAD_BYTES = 64 * 1024;
const CACHE_TTL_MS = 30 * 60 * 1000;
const CACHE_MAX = 500;
const USER_AGENT = 'Mozilla/5.0 (compatible; Rowboat/1.0; link-preview)';

/** Addresses no public page lives at: loopback, private, link-local (the metadata service), CGNAT, multicast, reserved. */
const blocked = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
  ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) blocked.addSubnet(net, prefix, 'ipv4');
for (const [net, prefix] of [
  ['::', 128], ['::1', 128], ['64:ff9b::', 96], ['100::', 64], ['2001:db8::', 32], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
] as const) blocked.addSubnet(net, prefix, 'ipv6');

/** Whether a page may be fetched from this address. An IPv4-mapped IPv6 address is judged as the IPv4 address it carries. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return !blocked.check(address, 'ipv4');
  if (family !== 6) return false;
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address)?.[1];
  if (mapped) return !blocked.check(mapped, 'ipv4');
  return !blocked.check(address, 'ipv6');
}

/** dns.lookup that fails rather than hand the socket a non-public address. */
const publicLookup: LookupFunction = (hostname, options, callback) => {
  dnsLookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err, '', 0);
    const list = addresses as LookupAddress[];
    const refused = list.find((a) => !isPublicAddress(a.address));
    if (list.length === 0 || refused) {
      return callback(Object.assign(new Error(`refused address for ${hostname}`), { code: 'EADDRNOTAVAIL' }), '', 0);
    }
    if (options.all) return (callback as unknown as (e: null, a: LookupAddress[]) => void)(null, list);
    callback(null, list[0]!.address, list[0]!.family);
  });
};

/** Only an https URL on the default port, whose host isn't a literal non-public address. */
function allowedTarget(raw: string): URL | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || (url.port !== '' && url.port !== '443') || url.username || url.password) return null;
  const host = url.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host) && !isPublicAddress(host)) return null;
  return url;
}

export interface FetchedPage {
  /** Where the fetch landed after redirects. */
  url: string;
  contentType: string;
  body: string;
}

/** What turns a URL into a page (or null); tests replace it. */
export type PageFetcher = (url: string, accept: string, maxBytes: number) => Promise<FetchedPage | null>;

/** What reads the first bytes of an image (or null); tests replace it. */
export type ImageHeadFetcher = (url: string, maxBytes: number) => Promise<Uint8Array | null>;

function fetchOnce(url: URL, accept: string, maxBytes: number, signal: AbortSignal): Promise<{ status: number; location?: string; contentType: string; body: Buffer }> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: 'GET', lookup: publicLookup, signal, headers: { accept, 'user-agent': USER_AGENT, 'accept-encoding': 'identity' } }, (res) => {
      const status = res.statusCode ?? 0;
      const contentType = String(res.headers['content-type'] ?? '');
      const location = res.headers.location;
      if (status >= 300 && status < 400) {
        res.resume();
        return resolve({ status, location, contentType, body: Buffer.alloc(0) });
      }
      const chunks: Buffer[] = [];
      let total = 0;
      res.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        total += chunk.length;
        // og tags live in <head>, an image's size in its header: stop reading once the cap is reached.
        if (total >= maxBytes) res.destroy();
      });
      const done = () => resolve({ status, contentType, body: Buffer.concat(chunks).subarray(0, maxBytes) });
      res.on('end', done);
      res.on('close', done);
      res.on('error', reject);
    });
    req.on('error', reject);
    req.end();
  });
}

/** https only, public addresses only, redirects followed by hand and each one checked. */
async function fetchGuarded(raw: string, accept: string, maxBytes: number): Promise<{ url: string; contentType: string; body: Buffer } | null> {
  const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  let target = allowedTarget(raw);
  for (let hop = 0; target && hop <= MAX_REDIRECTS; hop++) {
    const res = await fetchOnce(target, accept, maxBytes, signal);
    if (res.status >= 300 && res.status < 400) {
      target = res.location ? allowedTarget(new URL(res.location, target).href) : null;
      continue;
    }
    if (res.status < 200 || res.status >= 300) return null;
    return { url: target.href, contentType: res.contentType, body: res.body };
  }
  return null;
}

/** The network fetcher for pages. */
export const fetchPublicPage: PageFetcher = async (raw, accept, maxBytes) => {
  const res = await fetchGuarded(raw, accept, maxBytes);
  return res && { url: res.url, contentType: res.contentType, body: res.body.toString('utf8') };
};

/** The network fetcher for an image's first bytes (2026-12-20): the same guard as a page, since a page names any address as its image. */
export const fetchPublicImageHead: ImageHeadFetcher = async (raw, maxBytes) => {
  const res = await fetchGuarded(raw, 'image/*', maxBytes);
  return res ? new Uint8Array(res.body) : null;
};

/**
 * A card with its image's size (2026-12-20): what the page declared, else read
 * from the image's header bytes (PNG, JPEG, GIF, WebP; mime.ts, the same
 * reading an upload gets). A card whose image can't be measured keeps it
 * without a size: the client measures it as it always has.
 */
export async function withImageSize(preview: LinkPreview, fetchHead: ImageHeadFetcher): Promise<LinkPreview> {
  if (!preview.imageUrl || (preview.imageWidth && preview.imageHeight)) return preview;
  const head = await fetchHead(preview.imageUrl, MAX_IMAGE_HEAD_BYTES).catch(() => null);
  const mime = head ? sniffMime(head) : undefined;
  const dims = head && mime ? imageDimensions(head, mime) : undefined;
  return dims ? { ...preview, imageWidth: dims.width, imageHeight: dims.height } : preview;
}

/**
 * The card for one URL, through a fetcher: the page's own tags, then X's
 * oEmbed for a tweet whose page reads as nothing. With `fetchHead`, a card's
 * image is measured when the page didn't say its size.
 */
export async function readPreview(url: string, fetchPage: PageFetcher, fetchHead?: ImageHeadFetcher): Promise<LinkPreview | null> {
  const page = await fetchPage(url, 'text/html,application/xhtml+xml', LINK_PREVIEW_MAX_HTML_BYTES).catch(() => null);
  const fromPage = page && /text\/html|application\/xhtml/i.test(page.contentType) ? readLinkPreview(page.body, url, page.url) : null;
  if (fromPage) return fetchHead ? withImageSize(fromPage, fetchHead) : fromPage;
  const oembed = tweetOembedUrl(url);
  if (!oembed) return null;
  const answer = await fetchPage(oembed, 'application/json', MAX_JSON_BYTES).catch(() => null);
  if (!answer || !/json/i.test(answer.contentType)) return null;
  try {
    return readTweetOembed(JSON.parse(answer.body), url);
  } catch {
    return null;
  }
}

/** One process-wide cache: a public page's card is the same for every org and member. */
export class LinkPreviews {
  private readonly cache = new Map<string, { at: number; preview: Promise<LinkPreview | null> }>();

  constructor(
    private readonly fetchPage: PageFetcher = fetchPublicPage,
    private readonly fetchHead: ImageHeadFetcher = fetchPublicImageHead,
  ) {}

  read(raw: string): Promise<LinkPreview | null> {
    const target = allowedTarget(raw);
    if (!target) return Promise.resolve(null);
    const key = target.href;
    const hit = this.cache.get(key);
    if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.preview;
    // Insertion-ordered Map: evict the oldest entry once full.
    if (this.cache.size >= CACHE_MAX) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
    const preview = readPreview(key, this.fetchPage, this.fetchHead).catch(() => null);
    this.cache.delete(key);
    this.cache.set(key, { at: Date.now(), preview });
    return preview;
  }
}

export const linkPreviews = new LinkPreviews();
