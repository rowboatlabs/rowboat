import { Directory, File, Paths } from 'expo-file-system';
import * as Sharing from 'expo-sharing';

import type { SpacesClient } from '@/lib/spaces/client';

// Opening an attached file from a message (2026-10-05). The org serves blobs
// to members only, so a browser can't follow the link: fetch the bytes with
// the bearer, drop them in the cache under the file's own name, and hand them
// to the iOS share sheet — Quick Look, Save to Files, open in another app.

/** `…/s/<space>/b/<hash>?name=<file name>` → the name, made safe as a file name. */
export function blobLinkName(url: string, fallback: string): string {
  let name = fallback;
  try {
    name = new URL(url).searchParams.get('name') ?? fallback;
  } catch {
    // keep the fallback
  }
  return name.replace(/[/\\:*?"<>|\u0000-\u001f]/g, '_').slice(0, 120) || fallback;
}

// Videos play in the app (2026-11-07): the share sheet could save one but
// never play it. Only containers AVPlayer and ExoPlayer both open.
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v']);

export function isVideoName(name: string): boolean {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  return ext !== undefined && VIDEO_EXTENSIONS.has(ext);
}

function blobUrl(org: string, spaceId: string, hash: string): string {
  return `https://${org}/v1/spaces/${encodeURIComponent(spaceId)}/blobs/${hash}`;
}

function cachedBlobFile(hash: string, name: string): File {
  return new File(Paths.cache, 'blobs', hash, name);
}

/**
 * A blob as a local file, downloaded natively (a video can be large, so the
 * bytes never pass through JS). Blobs are content-addressed: a file already
 * cached under its hash is the same bytes.
 */
export async function downloadBlob(org: string, spaceId: string, hash: string, name: string, token: string): Promise<File> {
  const file = cachedBlobFile(hash, name);
  if (file.exists && file.size > 0) return file;
  new Directory(Paths.cache, 'blobs', hash).create({ intermediates: true, idempotent: true });
  return File.downloadFileAsync(blobUrl(org, spaceId, hash), file, {
    headers: { authorization: `Bearer ${token}` },
    idempotent: true,
  });
}

/** Where the player reads a video from; `expiresAt` (ms) when it's a presigned storage link. */
export type VideoSource = { uri: string; headers?: Record<string, string>; expiresAt?: number };

// Harbor presigns storage links for 5 minutes (core/assets.ts downloadBlob);
// treat one as spent a little early.
const PRESIGNED_LIFETIME_MS = 270_000;

/**
 * Where a video streams from (2026-12-01, #1449 item 8). The blob route serves
 * byte ranges (#1306), so AVPlayer reads the first frame and the start of the
 * video instead of waiting for the whole file. With a presigned store the
 * route redirects to storage: follow it here with a one-byte range and hand
 * the player the storage link bare, because AVPlayer may resend the bearer on
 * the redirect and S3 refuses a request that carries both. A file already in
 * the cache plays from disk.
 */
export async function videoSource(org: string, spaceId: string, hash: string, name: string, token: string): Promise<VideoSource> {
  const file = cachedBlobFile(hash, name);
  if (file.exists && file.size > 0) return { uri: file.uri };
  const url = blobUrl(org, spaceId, hash);
  const headers = { authorization: `Bearer ${token}` };
  // no-store: a cached redirect would hand back a link already part spent.
  const res = await fetch(url, { headers: { ...headers, range: 'bytes=0-0' }, cache: 'no-store' });
  const final = res.url || url;
  if (new URL(final).host !== org) return { uri: final, expiresAt: Date.now() + PRESIGNED_LIFETIME_MS };
  if (!res.ok) throw new Error(`The video couldn't be loaded (${res.status}).`);
  return { uri: url, headers };
}

export async function shareFile(file: File, mime: string | undefined, name: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Opening files is not available on this device.');
  await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: name });
}

export async function openBlobFile(client: SpacesClient, spaceId: string, hash: string, name: string): Promise<void> {
  const { bytes, mime } = await client.fetchBlob(spaceId, hash);
  const file = new File(Paths.cache, name);
  file.create({ overwrite: true });
  file.write(bytes);
  await shareFile(file, mime, name);
}
