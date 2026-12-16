import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {
  APP_SDK_FILE,
  APP_SDK_SOURCE,
  AppFolder,
  SpaceAppManifest,
  appDistPrefix,
  appManifestPath,
} from '@rowboat/spaces-protocol';
import type { BlobStore } from '../blobs.js';
import { HarborError } from '../errors.js';
import { Kernel, type ActorCtx } from './kernel.js';

// Space apps (spec §5 Space apps, 2026-12-15): an app is files in the space,
// and this serves its page files to a frame the client sandboxes. Nothing is
// stored here. Opening an app mints an address whose token reads that one
// app's `dist/` for an hour; the frame holds that and never the member's
// session, since what runs in it was written by an agent.

/** How long an app's address serves. The client opens the app again for a new one. */
export const APP_FRAME_TTL_MS = 60 * 60 * 1000;

// What a frame may do, sent with every file. `sandbox` gives the page an
// origin of its own even when the address is opened in a tab, so it can never
// read the org's cookie or storage. `connect-src 'none'` and the rest leave
// it no request to make but its own files: what it shows, it is handed by the
// client over postMessage. Leaving by navigating is the client's to stop (its
// frame-src on the web, the main process on the desktop), since a page's own
// policy cannot.
export const APP_FRAME_CSP = [
  'sandbox allow-scripts',
  "default-src 'none'",
  "script-src 'self' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

// By extension, because a text asset has no type of its own and a page's
// script must arrive as script. Anything else is a blob's sniffed type, or text.
const TYPES: Record<string, string> = {
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  css: 'text/css; charset=utf-8',
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  json: 'application/json; charset=utf-8',
  svg: 'image/svg+xml',
  txt: 'text/plain; charset=utf-8',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  ico: 'image/x-icon',
  woff: 'font/woff',
  woff2: 'font/woff2',
  wasm: 'application/wasm',
};

export interface AppFile {
  type: string;
  body: string | Uint8Array;
}

interface FrameClaim {
  /** Space. */
  s: string;
  /** App folder. */
  f: string;
  /** Expiry, ms. */
  e: number;
}

export class SpaceApps {
  // The signing key lives with the process: a restart ends every open
  // address, and the client opens the app again. One instance is what a
  // deployment runs (spec §4 Running more than one instance); a second needs
  // this shared.
  private readonly key = randomBytes(32);

  constructor(
    private readonly k: Kernel,
    private readonly blobs?: BlobStore,
  ) {}

  private sign(payload: string): string {
    return createHmac('sha256', this.key).update(payload).digest('base64url');
  }

  private claimOf(token: string): FrameClaim {
    const [payload, mac, ...rest] = token.split('.');
    const gone = new HarborError('not_found', 'this app address has expired; open the app again');
    if (!payload || !mac || rest.length > 0) throw gone;
    const expected = Buffer.from(this.sign(payload));
    const given = Buffer.from(mac);
    if (expected.length !== given.length || !timingSafeEqual(expected, given)) throw gone;
    const claim = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as FrameClaim;
    if (claim.e <= Date.parse(this.k.now())) throw gone;
    return claim;
  }

  private async manifest(spaceId: string, folder: string): Promise<SpaceAppManifest> {
    const record = await this.k.store.getLiveAssetByPath(spaceId, appManifestPath(folder));
    if (!record) throw new HarborError('not_found', `no app at ${appManifestPath(folder)}`);
    const data = await this.k.store.getAssetVersion(spaceId, record.id, record.version);
    let json: unknown;
    try {
      json = JSON.parse(data?.content ?? '');
    } catch {
      throw new HarborError('invalid_request', `${appManifestPath(folder)} is not JSON`);
    }
    const parsed = SpaceAppManifest.safeParse(json);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new HarborError('invalid_request', `${appManifestPath(folder)}: ${issue?.path.join('.') || 'manifest'}: ${issue?.message ?? 'invalid'}`);
    }
    return parsed.data;
  }

  /** Anyone who may read the space may open its apps; the path is `/v1/app-frames/<token>/<entry>`. */
  async openFrame(ctx: ActorCtx, spaceId: string, folder: string): Promise<{ path: string; expiresAt: string; manifest: SpaceAppManifest }> {
    await this.k.requireReadableSpace(ctx, spaceId);
    if (!AppFolder.safeParse(folder).success) throw new HarborError('not_found', 'no such app');
    const manifest = await this.manifest(spaceId, folder);
    const entry = `${appDistPrefix(folder)}${manifest.entry}`;
    if (!(await this.k.store.getLiveAssetByPath(spaceId, entry))) {
      throw new HarborError('invalid_request', `the app's page is missing: ${entry}`);
    }
    const expires = Date.parse(this.k.now()) + APP_FRAME_TTL_MS;
    const payload = Buffer.from(JSON.stringify({ s: spaceId, f: folder, e: expires } satisfies FrameClaim)).toString('base64url');
    return {
      path: `/v1/app-frames/${payload}.${this.sign(payload)}/${manifest.entry.split('/').map(encodeURIComponent).join('/')}`,
      expiresAt: new Date(expires).toISOString(),
      manifest,
    };
  }

  /** One file of the app the token names. The token is the whole credential: no member is asked for. */
  async readFile(token: string, path: string): Promise<AppFile> {
    const claim = this.claimOf(token);
    if (path === APP_SDK_FILE) return { type: TYPES.js!, body: APP_SDK_SOURCE };
    if (path.startsWith('/') || path.split('/').some((seg) => seg === '' || seg === '.' || seg === '..')) {
      throw new HarborError('not_found', 'no such file');
    }
    const record = await this.k.store.getLiveAssetByPath(claim.s, `${appDistPrefix(claim.f)}${path}`);
    if (!record) throw new HarborError('not_found', 'no such file');
    const data = await this.k.store.getAssetVersion(claim.s, record.id, record.version);
    const ext = path.slice(path.lastIndexOf('.') + 1).toLowerCase();
    if (data?.blob) {
      const bytes = await this.blobs?.get(data.blob.hash);
      if (!bytes) throw new HarborError('not_found', 'no such file');
      return { type: TYPES[ext] ?? data.blob.mime, body: bytes };
    }
    return { type: TYPES[ext] ?? TYPES.txt!, body: data?.content ?? '' };
  }
}
