import { Directory, File, Paths } from 'expo-file-system';
import * as MediaLibrary from 'expo-media-library';
import * as Sharing from 'expo-sharing';

import type { SpacesClient } from '@/lib/spaces/client';
import { downloadName, progressFraction, safeFileName } from '@/lib/spaces/file-download';

export { blobLinkName, isVideoName } from '@/lib/spaces/file-download';

// Opening an attached file from a message (2026-10-05). The org serves blobs
// to members only, so a browser can't follow the link: fetch the bytes with
// the bearer, drop them in the cache under the file's own name, and hand them
// to the iOS share sheet — Quick Look, Save to Files, open in another app.
// One download path for every file (2026-12-22, "can't download files"): the
// attachment, the Files tab's sheet, the file screen and the image viewer all
// download natively here. Attachments used to come through JS whole
// (client.fetchBlob), into one flat cache folder by name, so a large file could
// fail and two files with one name overwrote each other.

/** Called with the fraction downloaded, or null while the size is unknown. */
export type OnProgress = (fraction: number | null) => void;

/**
 * A blob as a local file, downloaded natively (a video can be large, so the
 * bytes never pass through JS). The blob route doesn't serve byte ranges, which
 * AVPlayer needs to stream, so a video plays from this file. Blobs are
 * content-addressed: a file already cached under its hash is the same bytes.
 * The download lands in a temporary file and moves into place only when
 * complete, so a failed one never leaves a partial file to be reused.
 */
export async function downloadBlob(org: string, spaceId: string, hash: string, name: string, token: string, onProgress?: OnProgress): Promise<File> {
  return downloadUrl({
    url: `https://${org}/v1/spaces/${encodeURIComponent(spaceId)}/blobs/${hash}`,
    headers: { authorization: `Bearer ${token}` },
    folder: ['blobs', hash],
    name,
    onProgress,
  });
}

/**
 * Any URL into the cache under `folder`, reused when already there. `folder`
 * must name the bytes (a blob's hash), so one name never stands for two files.
 */
export async function downloadUrl({ url, headers, folder, name, onProgress }: {
  url: string;
  headers?: Record<string, string>;
  folder: string[];
  name: string;
  onProgress?: OnProgress;
}): Promise<File> {
  const dir = new Directory(Paths.cache, ...folder.map((part) => safeFileName(part)));
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, safeFileName(name));
  if (file.exists && file.size > 0) return file;
  return File.downloadFileAsync(url, file, {
    headers,
    idempotent: true,
    onProgress: onProgress ? ({ bytesWritten, totalBytes }) => onProgress(progressFraction(bytesWritten, totalBytes)) : undefined,
  });
}

export interface DownloadedFile {
  file: File;
  name: string;
  mime: string | undefined;
}

/**
 * A space file by id, on the phone: a binary downloads as above; a text file
 * is written from its content, keyed by id and version so a newer version
 * never reuses an older one.
 */
export async function downloadAsset(client: SpacesClient, org: string, space: string, assetId: string, token: string, onProgress?: OnProgress): Promise<DownloadedFile> {
  const asset = await client.readAsset(space, assetId);
  const name = downloadName(asset.path, asset.blob?.mime);
  if (asset.blob) {
    return { file: await downloadBlob(org, space, asset.blob.hash, name, token, onProgress), name, mime: asset.blob.mime };
  }
  const dir = new Directory(Paths.cache, 'assets', safeFileName(assetId), String(asset.version));
  dir.create({ intermediates: true, idempotent: true });
  const file = new File(dir, name);
  file.create({ overwrite: true });
  file.write(asset.content);
  return { file, name, mime: name.endsWith('.md') ? 'text/markdown' : 'text/plain' };
}

export async function shareFile(file: File, mime: string | undefined, name: string): Promise<void> {
  if (!(await Sharing.isAvailableAsync())) throw new Error('Opening files is not available on this device.');
  await Sharing.shareAsync(file.uri, { mimeType: mime, dialogTitle: name });
}

/**
 * Into the Photos library. Add-only access is all it asks for (the
 * NSPhotoLibraryAddUsageDescription string in app.json), so the person is never
 * asked to hand over their whole library to save one picture.
 */
export async function saveToPhotos(file: File): Promise<void> {
  const permission = await MediaLibrary.requestPermissionsAsync(true);
  if (!permission.granted) {
    throw new Error('Rowboat isn’t allowed to add to Photos. Turn it on in Settings › Rowboat › Photos.');
  }
  await MediaLibrary.Asset.create(file.uri);
}
