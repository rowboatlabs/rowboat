import { blobDownloadName } from '@rowboat/spaces-protocol';

import { errorText, friendlyError } from './errors';

// Downloading a space file to the phone (2026-12-22, "can't download files on
// the mobile app"): the names a file is saved under and which save actions a
// file offers. No React Native here, so it runs under vitest; the download
// itself is in open-blob.ts.

// APFS takes 255 bytes per name; stay well under it so a cache path with the
// hash in front never nears the system's path limit.
const MAX_NAME_BYTES = 200;
const UNSAFE = /[/\\:*?"<>|\u0000-\u001f\u007f]/g;
const utf8 = new TextEncoder();

function cutToBytes(text: string, max: number): string {
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = utf8.encode(ch).length;
    if (bytes + size > max) break;
    out += ch;
    bytes += size;
  }
  return out;
}

/**
 * A name the phone can write: no path separators or characters the file
 * system or the share sheet refuse, never `.`/`..` or empty, and short enough
 * for any file system, cut in the stem so the extension (what Quick Look and
 * Photos go by) stays.
 */
export function safeFileName(name: string, fallback = 'file'): string {
  const clean = name.normalize('NFC').replace(UNSAFE, '_').trim().replace(/[\s.]+$/, '');
  if (!clean || /^\.+$/.test(clean)) return fallback === 'file' ? 'file' : safeFileName(fallback, 'file');
  if (utf8.encode(clean).length <= MAX_NAME_BYTES) return clean;
  const dot = clean.lastIndexOf('.');
  const extension = dot > 0 && clean.length - dot <= 16 ? clean.slice(dot) : '';
  const stem = cutToBytes(clean.slice(0, clean.length - extension.length), MAX_NAME_BYTES - utf8.encode(extension).length).trimEnd();
  return `${stem || 'file'}${extension}`;
}

/**
 * The name a space file is saved under. A binary gets the extension its stored
 * MIME implies when its name has none (the protocol's rule, as the desktop
 * saves). Text without an extension is a space note, which is markdown
 * (file.tsx), so it saves as `.md` and opens as text in Files.
 */
export function downloadName(path: string, blobMime?: string): string {
  const name = path.split('/').pop() || path;
  if (blobMime) return safeFileName(blobDownloadName(name, blobMime));
  return safeFileName(/\.[a-z0-9]+$/i.test(name) ? name : `${name}.md`);
}

/** `…/s/<space>/b/<hash>?name=<file name>` → the name, made safe as a file name. */
export function blobLinkName(url: string, fallback: string): string {
  let name = fallback;
  try {
    name = new URL(url).searchParams.get('name') ?? fallback;
  } catch {
    // keep the fallback
  }
  return safeFileName(name, fallback);
}

const PHOTO_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'gif', 'heic', 'heif', 'webp', 'tif', 'tiff', 'bmp']);
// Videos play in the app (2026-11-07): the share sheet could save one but
// never play it. Only containers AVPlayer and ExoPlayer both open.
const VIDEO_EXTENSIONS = new Set(['mp4', 'mov', 'm4v']);

function extensionOf(name: string): string | undefined {
  return /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
}

export function isVideoName(name: string): boolean {
  const ext = extensionOf(name);
  return ext !== undefined && VIDEO_EXTENSIONS.has(ext);
}

/** Photos takes still images and the videos the phone plays; not SVG, PDF or anything else. */
export function canSaveToPhotos(name: string, mime?: string): boolean {
  const type = mime?.split(';')[0]?.trim().toLowerCase();
  if (type === 'image/svg+xml') return false;
  if (type?.startsWith('image/')) return true;
  const ext = extensionOf(name);
  return ext !== undefined && (PHOTO_EXTENSIONS.has(ext) || VIDEO_EXTENSIONS.has(ext));
}

export type SaveAction = 'download' | 'photos';

/**
 * Every file downloads (to the share sheet: Save to Files, AirDrop, another
 * app); on an iPhone pictures and videos also save straight to Photos. Android
 * keeps the share sheet only: saving to its gallery would add media
 * permissions to the app for something the share sheet already does there.
 */
export function saveActions(name: string, mime: string | undefined, os: string | undefined): SaveAction[] {
  return os === 'ios' && canSaveToPhotos(name, mime) ? ['download', 'photos'] : ['download'];
}

export type BinaryPreview = 'image' | 'video' | 'none';

/**
 * How the file screen shows a binary: images and videos in the app, anything
 * else as a card whose Download hands it to the share sheet (Quick Look's
 * preview, Save to Files) instead of the old dead end.
 */
export function binaryPreview(path: string, mime: string): BinaryPreview {
  if (isVideoName(path)) return 'video';
  const type = mime.split(';')[0]?.trim().toLowerCase() ?? '';
  // React Native's Image draws no SVG.
  if (type.startsWith('image/') && type !== 'image/svg+xml') return 'image';
  return 'none';
}

/** "2.4 MB" — the card's size line. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  const units = ['KB', 'MB', 'GB'];
  let value = bytes / 1024;
  let unit = 0;
  while (value >= 1024 && unit < units.length - 1) {
    value /= 1024;
    unit++;
  }
  return `${value < 10 ? value.toFixed(1) : Math.round(value)} ${units[unit]}`;
}

/** A download's progress as a fraction, or null while the size is unknown (no Content-Length). */
export function progressFraction(written: number, total: number): number | null {
  if (!(total > 0)) return null;
  return Math.min(1, Math.max(0, written / total));
}

/**
 * What a failed download says. The native download reports a refused request
 * as "response has status 404" and the like, which reads as nothing to a
 * person; offline keeps the app's usual sentence.
 */
export function downloadErrorText(err: unknown): string {
  const status = /status (\d{3})/.exec(errorText(err))?.[1];
  if (status === '401' || status === '403') return 'You don’t have access to this file anymore.';
  if (status === '404') return 'This file isn’t on the server anymore.';
  if (status?.startsWith('5')) return 'The server couldn’t send the file. Try again in a moment.';
  return friendlyError(err, 'You’re offline. Try again when you’re back online.');
}
