import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { APP_SDK_SOURCE } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { restClient, startTestHarbor } from './helpers.js';

// Space apps (spec §5 Space apps, 2026-12-15), over the wire: an app is files
// in the space; opening it answers an address; the address serves that app's
// page files, sandboxed, to whoever holds it and to no one after it expires.

let harbor: RunningHarbor;
let spaceId: string;
let privateSpaceId: string;
let ramnique: ReturnType<typeof restClient>;
let gagan: ReturnType<typeof restClient>;

const write = (client: ReturnType<typeof restClient>, space: string, path: string, newContent: string) =>
  client.post(`/v1/spaces/${space}/assets`, { path, newContent, actingMode: 'direct' });

const frame = async (url: string) => {
  const res = await fetch(url);
  return { status: res.status, headers: res.headers, text: await res.text() };
};

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [{ id: 'ramnique', displayName: 'Ramnique' }, { id: 'gagan', displayName: 'Gagan' }],
  });
  ramnique = restClient(harbor, 'dev-ramnique');
  gagan = restClient(harbor, 'dev-gagan');
  spaceId = (await ramnique.post('/v1/spaces', { name: 'Apps', visibility: 'open' })).body.space.id;
  privateSpaceId = (await ramnique.post('/v1/spaces', { name: 'Private', visibility: 'private' })).body.space.id;
  await write(ramnique, spaceId, 'apps/activity/rowboat-app.json', JSON.stringify({ schemaVersion: 1, name: 'activity', title: 'GitHub activity', agents: ['x.yaml'] }));
  await write(ramnique, spaceId, 'apps/activity/dist/index.html', '<script src="rowboat.js"></script><script type="module" src="./app.js"></script>');
  await write(ramnique, spaceId, 'apps/activity/dist/app.js', 'export const x = 1;');
  await write(ramnique, spaceId, 'apps/activity/data/activity.json', '{"merged":3}');
  await write(ramnique, spaceId, 'notes/secret.md', 'not an app file');
  await write(ramnique, privateSpaceId, 'apps/board/rowboat-app.json', JSON.stringify({ schemaVersion: 1, name: 'board' }));
  await write(ramnique, privateSpaceId, 'apps/board/dist/index.html', '<p>board</p>');
});

afterAll(async () => {
  await harbor.close();
});

describe('opening an app', () => {
  it('answers an address at the manifest entry, with the manifest as read', async () => {
    const res = await ramnique.post(`/v1/spaces/${spaceId}/apps/activity/frame`);
    expect(res.status).toBe(200);
    expect(res.body.url).toMatch(new RegExp(`^${harbor.url}/v1/app-frames/[^/]+/index\\.html$`));
    expect(res.body.manifest).toMatchObject({ name: 'activity', title: 'GitHub activity', entry: 'index.html', description: '', agents: ['x.yaml'] });
    expect(Date.parse(res.body.expiresAt)).toBeGreaterThan(Date.now());
  });

  it('is open to whoever may read the space, and to no one else', async () => {
    // An open space is read without joining (spec §5), and so are its apps.
    expect((await gagan.post(`/v1/spaces/${spaceId}/apps/activity/frame`)).status).toBe(200);
    expect((await gagan.post(`/v1/spaces/${privateSpaceId}/apps/board/frame`)).status).toBe(403);
    expect((await ramnique.post(`/v1/spaces/${privateSpaceId}/apps/board/frame`)).status).toBe(200);
  });

  it('refuses a folder with no manifest, a manifest that does not parse, and a missing page', async () => {
    expect((await ramnique.post(`/v1/spaces/${spaceId}/apps/nothing/frame`)).status).toBe(404);
    await write(ramnique, spaceId, 'apps/broken/rowboat-app.json', '{"schemaVersion": 2, "name": "broken"}');
    const broken = await ramnique.post(`/v1/spaces/${spaceId}/apps/broken/frame`);
    expect(broken.status).toBe(400);
    expect(broken.body.message).toContain('schemaVersion');
    await write(ramnique, spaceId, 'apps/pageless/rowboat-app.json', '{"schemaVersion": 1, "name": "pageless"}');
    const pageless = await ramnique.post(`/v1/spaces/${spaceId}/apps/pageless/frame`);
    expect(pageless.status).toBe(400);
    expect(pageless.body.message).toContain('apps/pageless/dist/index.html');
  });
});

describe("an app's address", () => {
  let base: string;
  beforeAll(async () => {
    const opened = await ramnique.post(`/v1/spaces/${spaceId}/apps/activity/frame`);
    base = opened.body.url.slice(0, -'index.html'.length);
  });

  it('serves the page with no bearer, typed by extension, inside its sandbox', async () => {
    const page = await frame(`${base}index.html`);
    expect(page.status).toBe(200);
    expect(page.headers.get('content-type')).toBe('text/html; charset=utf-8');
    expect(page.text).toContain('rowboat.js');
    const csp = page.headers.get('content-security-policy')!;
    expect(csp).toContain('sandbox allow-scripts');
    expect(csp).not.toContain('allow-same-origin');
    expect(csp).toContain("connect-src 'none'");
    expect(page.headers.get('x-content-type-options')).toBe('nosniff');
    // A sandboxed page fetches its own modules cross-origin.
    expect(page.headers.get('access-control-allow-origin')).toBe('*');
    const script = await frame(`${base}app.js`);
    expect(script.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(script.text).toBe('export const x = 1;');
  });

  it('serves the bridge as rowboat.js', async () => {
    const sdk = await frame(`${base}rowboat.js`);
    expect(sdk.status).toBe(200);
    expect(sdk.headers.get('content-type')).toBe('text/javascript; charset=utf-8');
    expect(sdk.text).toBe(APP_SDK_SOURCE);
  });

  it('reads the latest version of a file', async () => {
    const listed = await ramnique.get(`/v1/spaces/${spaceId}/assets`);
    const app = listed.body.entries.find((e: { path: string }) => e.path === 'apps/activity/dist/app.js');
    await ramnique.post(`/v1/spaces/${spaceId}/changes`, { assetId: app.id, baseVersion: app.version, newContent: 'export const x = 2;', actingMode: 'direct' });
    expect((await frame(`${base}app.js`)).text).toBe('export const x = 2;');
  });

  it("reaches nothing outside the app's dist: not its data, not the manifest, not another file", async () => {
    for (const path of ['../data/activity.json', '..%2Fdata%2Factivity.json', '../rowboat-app.json', '..%2F..%2F..%2Fnotes%2Fsecret.md', 'missing.js']) {
      const res = await frame(`${base}${path}`);
      expect(res.status, path).toBe(404);
      expect(res.text, path).not.toContain('merged');
      expect(res.text, path).not.toContain('not an app file');
    }
  });

  it('refuses a token that was changed, sandboxed all the same', async () => {
    const [, token] = /app-frames\/([^/]+)\//.exec(base)!;
    const [payload, mac] = token!.split('.');
    const forged = Buffer.from(JSON.stringify({ s: privateSpaceId, f: 'board', e: Date.now() + 60_000 })).toString('base64url');
    for (const bad of [`${forged}.${mac}`, `${payload}.${mac!.slice(0, -2)}xx`, payload!, 'nonsense']) {
      const res = await frame(`${harbor.url}/v1/app-frames/${bad}/index.html`);
      expect(res.status, bad).toBe(404);
      expect(res.headers.get('content-security-policy')).toContain('sandbox');
    }
  });
});
