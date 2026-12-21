import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { previewUrls, readLinkPreview, routes, type LinkPreview, type ServerFrame } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { fetchPublicImageHead, LinkPreviews, withImageSize, type FetchedPage, type ImageHeadFetcher } from '../src/link-previews.js';
import { liveClient, restClient, startTestHarbor, type LiveClient } from './helpers.js';

// Link cards on reads (2026-12-20): Harbor fetches a message's cards once the
// post commits, folds them into reads, and says so live, so no client's row
// grows after it is shown. Pinned here: the image's size on the card, the
// post that never waits for a fetch, the reads, the frame, and the log that
// stays as written.

const u32be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const png = (width: number, height: number) =>
  new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32be(13), 0x49, 0x48, 0x44, 0x52, ...u32be(width), ...u32be(height)]);

const page = (title: string, extra = ''): FetchedPage => ({
  url: '',
  contentType: 'text/html; charset=utf-8',
  body: `<head><meta property="og:title" content="${title}">${extra}</head>`,
});

describe("a card's image has its size", () => {
  it('reads og:image:width and og:image:height, both or neither', () => {
    const tags = (w: string, h?: string) =>
      `<meta property="og:title" content="T"><meta property="og:image" content="https://a.example/i.png"><meta property="og:image:width" content="${w}">${h ? `<meta property="og:image:height" content="${h}">` : ''}`;
    expect(readLinkPreview(tags('1200', '630'), 'https://a.example/')).toMatchObject({ imageWidth: 1200, imageHeight: 630 });
    expect(readLinkPreview(tags('1200'), 'https://a.example/')).not.toHaveProperty('imageWidth');
    expect(readLinkPreview(tags('wide', '630'), 'https://a.example/')).not.toHaveProperty('imageWidth');
    expect(readLinkPreview('<meta property="og:title" content="T"><meta property="og:image:width" content="10"><meta property="og:image:height" content="10">', 'https://a.example/')).not.toHaveProperty('imageWidth');
  });

  it("otherwise reads the image's header bytes, and only then", async () => {
    const asked: string[] = [];
    const head: ImageHeadFetcher = async (url) => {
      asked.push(url);
      return url.endsWith('.png') ? png(1200, 600) : new Uint8Array([1, 2, 3]);
    };
    const card: LinkPreview = { url: 'https://a.example/', title: 'T', imageUrl: 'https://a.example/i.png' };
    expect(await withImageSize(card, head)).toMatchObject({ imageWidth: 1200, imageHeight: 600 });
    expect(await withImageSize({ ...card, imageWidth: 10, imageHeight: 10 }, head)).toMatchObject({ imageWidth: 10 });
    expect(await withImageSize({ url: card.url, title: 'T' }, head)).not.toHaveProperty('imageWidth');
    expect(asked).toEqual(['https://a.example/i.png']);
    // Bytes that are no image we know keep the card, without a size.
    expect(await withImageSize({ ...card, imageUrl: 'https://a.example/i.bin' }, head)).not.toHaveProperty('imageWidth');
    expect(await withImageSize(card, async () => { throw new Error('down'); })).toEqual(card);
  });

  it("reads an image under the page fetch's guard", async () => {
    for (const url of ['http://example.com/i.png', 'https://127.0.0.1/i.png', 'https://169.254.169.254/i.png', 'https://example.com:8443/i.png']) {
      expect(await fetchPublicImageHead(url, 1024), url).toBeNull();
    }
    await expect(fetchPublicImageHead('https://localhost/i.png', 1024)).rejects.toThrow(/refused address/);
  });
});

describe('which links get a card', () => {
  it("is the clients' rule: no code, images, org links, removed previews; three at most", () => {
    const body = [
      '`https://a.example/code`',
      'https://a.example/shot.png',
      'https://acme.example/s/01ARZ3NDEKTSV4RRFFQ69G5FAV/m/01ARZ3NDEKTSV4RRFFQ69G5FC0',
      'https://acme.example/s/01ARZ3NDEKTSV4RRFFQ69G5FAV/b/abc?name=x',
      '[https://a.example/gone](<https://a.example/gone>)',
      'https://acme.example/',
      'https://a.example/1 https://a.example/2. https://a.example/1 https://a.example/3 https://a.example/4',
    ].join('\n');
    expect(previewUrls(body, ['acme.example'])).toEqual(['https://a.example/1', 'https://a.example/2', 'https://a.example/3']);
  });
});

describe('cards on post, on read and live', () => {
  let harbor: RunningHarbor;
  let spaceId: string;
  let live: LiveClient;
  const as = (token: string) => restClient(harbor, token);
  const fetched: string[] = [];
  const pages: Record<string, FetchedPage> = {
    'https://docs.example/a': page('Docs A', '<meta property="og:image" content="https://docs.example/a.png">'),
    'https://docs.example/b': page('Docs B'),
    'https://docs.example/c': page('Docs C'),
  };
  // A fetch waits on its gate when one is set, so a test can hold it open.
  const gates = new Map<string, Promise<void>>();
  const fake = new LinkPreviews(
    async (url) => {
      fetched.push(url);
      await gates.get(url);
      if (url.includes('broken')) throw new Error('connection reset');
      const hit = pages[url];
      return hit ? { ...hit, url } : null;
    },
    async (url) => (url.endsWith('.png') ? png(1200, 600) : null),
  );
  const cardsOf = (frames: ServerFrame[], messageId: string) =>
    frames.flatMap((f) => (f.kind === 'link_previews' && f.messageId === messageId ? [f] : []));
  const post = async (body: string, threadRoot?: string) => {
    const res = await as('dev-gagan').post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) });
    expect(res.status).toBe(200);
    return routes.postMessage.response.parse(res.body).message;
  };
  const stream = async () => routes.listStream.response.parse((await as('dev-harsh').get(`/v1/spaces/${spaceId}/stream`)).body);

  beforeAll(async () => {
    harbor = await startTestHarbor({
      linkPreviews: fake,
      seedMembers: [
        { id: 'gagan', displayName: 'Gagan' },
        { id: 'harsh', displayName: 'Harsh' },
      ],
    });
    spaceId = (await as('dev-gagan').post('/v1/spaces', { name: 'Links' })).body.space.id;
    await as('dev-gagan').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
    live = await liveClient(harbor, 'dev-harsh');
    live.send({ kind: 'subscribe', spaceId });
    await live.until((f) => f.some((x) => x.kind === 'subscribed'), 'subscribed');
  });
  afterAll(async () => {
    live.close();
    await harbor.close();
  });

  it('never waits for a fetch: the post answers while the page is still loading, and its card follows live', async () => {
    let release!: () => void;
    gates.set('https://docs.example/a', new Promise<void>((resolve) => { release = resolve; }));
    const message = await post('read https://docs.example/a and https://docs.example/b');
    expect(message.linkPreviews).toBeUndefined();
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews).toBeUndefined();

    release();
    await live.until((f) => cardsOf(f, message.id).length > 0, 'link_previews');
    const [frame] = cardsOf(live.frames, message.id);
    expect(frame).toMatchObject({ spaceId, messageId: message.id });
    expect(frame).not.toHaveProperty('threadRootId');
    expect(frame!.previews.map((p) => p.title)).toEqual(['Docs A', 'Docs B']);
    // The image was measured from its header bytes.
    expect(frame!.previews[0]).toMatchObject({ url: 'https://docs.example/a', imageWidth: 1200, imageHeight: 600 });
    gates.clear();
  });

  it('reads carry the cards, in the body\'s order, from the table rather than a fetch', async () => {
    const message = await post('first https://docs.example/c then https://docs.example/a');
    await live.until((f) => cardsOf(f, message.id).length > 0, 'link_previews');
    const before = fetched.length;

    const fromStream = (await stream()).messages.find((m) => m.id === message.id)!;
    expect(fromStream.linkPreviews?.map((p) => p.url)).toEqual(['https://docs.example/c', 'https://docs.example/a']);
    const byId = routes.getMessage.response.parse((await as('dev-harsh').get(`/v1/spaces/${spaceId}/messages/${message.id}`)).body);
    expect(byId.message.linkPreviews).toEqual(fromStream.linkPreviews);
    expect(fetched.length).toBe(before);

    // The log is as written: the message event replayed carries no cards.
    const replay = await liveClient(harbor, 'dev-harsh');
    replay.send({ kind: 'subscribe', spaceId, afterOffset: 0 });
    await replay.until((f) => f.some((x) => x.kind === 'event' && x.event.type === 'message' && x.event.message.id === message.id), 'replay');
    const replayed = replay.events().find((e) => e.event.type === 'message' && e.event.message.id === message.id)!;
    expect(replayed.event.type === 'message' && replayed.event.message.linkPreviews).toBeFalsy();
    replay.close();
  });

  it("a reply's frame names its thread, and the thread read carries the cards", async () => {
    const root = await post('a root');
    const reply = await post('see https://docs.example/b', root.id);
    await live.until((f) => cardsOf(f, reply.id).length > 0, 'link_previews');
    expect(cardsOf(live.frames, reply.id)[0]).toMatchObject({ threadRootId: root.id });
    const thread = routes.listThread.response.parse((await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root.id}`)).body);
    expect(thread.messages.find((m) => m.id === reply.id)?.linkPreviews?.map((p) => p.title)).toEqual(['Docs B']);
  });

  it('a fetch that fails or finds nothing fails nothing, and sends no frame', async () => {
    const message = await post('https://broken.example/x and https://nothing.example/y');
    await expect.poll(() => fetched.filter((u) => u.includes('broken.example') || u.includes('nothing.example')).length).toBe(2);
    const later = await post('marker https://docs.example/c');
    await live.until((f) => cardsOf(f, later.id).length > 0, 'marker');
    expect(cardsOf(live.frames, message.id)).toEqual([]);
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews).toBeUndefined();
  });

  it('a message with no stored card gets it on its first read, which tells open clients; later reads ask no more', async () => {
    const message = await post('older https://docs.example/b');
    await live.until((f) => cardsOf(f, message.id).length === 1, 'card on post');
    // As a message posted before cards were kept (migration 091, 2026-12-20): no row.
    await (harbor.store as unknown as { sql: { query(q: string, p: unknown[]): Promise<unknown> } }).sql.query('delete from message_link_previews where message_id = $1', [message.id]);
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews).toBeUndefined();

    await live.until((f) => cardsOf(f, message.id).length === 2, 'card from the read');
    expect(cardsOf(live.frames, message.id)[1]!.previews.map((p) => p.title)).toEqual(['Docs B']);
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews?.map((p) => p.title)).toEqual(['Docs B']);
    await stream();
    expect(cardsOf(live.frames, message.id)).toHaveLength(2);
  });

  it("an edit's links get their cards; a link the edit dropped loses its card; a deleted message has none", async () => {
    const message = await post('https://docs.example/a');
    await live.until((f) => cardsOf(f, message.id).length === 1, 'first card');
    const edit = await as('dev-gagan').post(`/v1/spaces/${spaceId}/messages/${message.id}/edit`, { body: 'now https://docs.example/b', actingMode: 'direct' });
    expect(edit.status).toBe(200);
    expect(edit.body.message.linkPreviews).toBeUndefined();
    await live.until((f) => cardsOf(f, message.id).length === 2, 'card after the edit');
    expect(cardsOf(live.frames, message.id)[1]!.previews.map((p) => p.url)).toEqual(['https://docs.example/b']);
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews?.map((p) => p.url)).toEqual(['https://docs.example/b']);

    const deleted = await as('dev-gagan').post(`/v1/spaces/${spaceId}/messages/${message.id}/delete`, { actingMode: 'direct' });
    expect(deleted.status).toBe(200);
    expect((await stream()).messages.find((m) => m.id === message.id)?.linkPreviews).toBeUndefined();
  });
});
