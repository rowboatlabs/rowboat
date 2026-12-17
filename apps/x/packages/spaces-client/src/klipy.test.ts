import { describe, expect, it, vi } from 'vitest';
import { KlipyClient, klipyGifMarkdown, readKlipyGif } from './klipy.js';

// The item shape is KLIPY's documented search response (docs.klipy.com, GIF - Search API).
const media = (name: string, width = 498, height = 498) => ({ url: `https://static.klipy.com/ii/abc/14/af/${name}`, width, height, size: 1 });
const item = (slug: string, extra: Record<string, unknown> = {}) => ({
  id: 1,
  slug,
  title: 'Hello',
  type: 'gif',
  file: {
    hd: { gif: media('hd.gif'), webp: media('hd.webp'), mp4: media('hd.mp4') },
    sm: { gif: media('sm.gif', 220, 220), webp: media('sm.webp', 220, 220) },
  },
  ...extra,
});

describe('readKlipyGif', () => {
  it('posts the hd WebP and previews the sm WebP', () => {
    const gif = readKlipyGif(item('hello-hi-662'))!;
    expect(gif.slug).toBe('hello-hi-662');
    expect(gif.post.url).toBe('https://static.klipy.com/ii/abc/14/af/hd.webp');
    expect(gif.preview).toMatchObject({ url: 'https://static.klipy.com/ii/abc/14/af/sm.webp', width: 220 });
  });

  it('falls back to the GIF rendition and to other sizes', () => {
    const gif = readKlipyGif(item('x', { file: { md: { gif: media('md.gif') } } }))!;
    expect(gif.post.url).toMatch(/md\.gif$/);
    expect(gif.preview.url).toMatch(/md\.gif$/);
  });

  it('skips what is not a GIF, or has no media', () => {
    expect(readKlipyGif(item('ad', { type: 'ad' }))).toBeNull();
    expect(readKlipyGif({ slug: 'empty', file: {} })).toBeNull();
    expect(readKlipyGif('nope')).toBeNull();
  });
});

describe('KlipyClient', () => {
  const page = (data: unknown[]) => new Response(JSON.stringify({ result: true, data: { data, current_page: 2, per_page: 24, has_next: true } }));

  it('asks trending for a blank query and search otherwise', async () => {
    const fetch = vi.fn(async () => page([item('a'), { slug: 'broken' }]));
    const klipy = new KlipyClient({ appKey: 'k/ey', customerId: 'c1', fetch });
    const trending = await klipy.gifs('  ');
    expect(trending).toMatchObject({ page: 2, hasNext: true });
    expect(trending.gifs.map((g) => g.slug)).toEqual(['a']);
    await klipy.gifs('happy cat', 3);
    const urls = fetch.mock.calls.map((c) => new URL(String((c as unknown[])[0])));
    expect(urls[0]!.pathname).toBe('/api/v1/k%2Fey/gifs/trending');
    expect(urls[0]!.searchParams.get('q')).toBeNull();
    expect(urls[1]!.pathname).toBe('/api/v1/k%2Fey/gifs/search');
    expect(Object.fromEntries(urls[1]!.searchParams)).toMatchObject({ q: 'happy cat', page: '3', customer_id: 'c1' });
  });

  it('throws on a failed answer', async () => {
    const klipy = new KlipyClient({ appKey: 'k', customerId: 'c', fetch: async () => new Response('', { status: 429 }) });
    await expect(klipy.gifs('x')).rejects.toThrow('429');
  });

  it('reports a share with its query, and never throws', async () => {
    const fetch = vi.fn(async () => new Response('{}'));
    await new KlipyClient({ appKey: 'k', customerId: 'c', fetch }).shared('hello-hi', 'hi');
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://api.klipy.com/api/v1/k/gifs/share/hello-hi');
    expect(JSON.parse(String(init.body))).toEqual({ customer_id: 'c', q: 'hi' });
    const failing = new KlipyClient({ appKey: 'k', customerId: 'c', fetch: async () => { throw new Error('offline'); } });
    await expect(failing.shared('x', '')).resolves.toBeUndefined();
  });
});

describe('klipyGifMarkdown', () => {
  it('writes an image of the URL as KLIPY gave it', () => {
    const url = 'https://static.klipy.com/ii/abc/hd.webp?t=1&x=2';
    expect(klipyGifMarkdown({ title: 'Hi [there]', post: { url, width: 1, height: 1 } })).toBe(`![Hi  there](${url})`);
    expect(klipyGifMarkdown({ title: '', post: { url: 'https://a.b/c (1).webp', width: 1, height: 1 } })).toBe('![GIF](<https://a.b/c (1).webp>)');
  });
});
