import { describe, expect, it } from 'vitest';

import {
  binaryPreview,
  blobLinkName,
  canSaveToPhotos,
  downloadErrorText,
  downloadName,
  formatBytes,
  isVideoName,
  progressFraction,
  safeFileName,
  saveActions,
} from './file-download';

const bytes = (s: string) => new TextEncoder().encode(s).length;

describe('safeFileName', () => {
  it('keeps an ordinary name', () => {
    expect(safeFileName('Q4 report (final).pdf')).toBe('Q4 report (final).pdf');
    expect(safeFileName('résumé 履歴書.docx')).toBe('résumé 履歴書.docx');
  });

  it('never carries a path separator or a character the file system refuses', () => {
    expect(safeFileName('../../etc/passwd')).toBe('.._.._etc_passwd');
    expect(safeFileName('a/b\\c:d*e?f"g<h>i|j.txt')).toBe('a_b_c_d_e_f_g_h_i_j.txt');
    expect(safeFileName('line\nbreak\u0000.md')).toBe('line_break_.md');
  });

  it('falls back for names that are empty, dots or spaces', () => {
    expect(safeFileName('')).toBe('file');
    expect(safeFileName('   ')).toBe('file');
    expect(safeFileName('.')).toBe('file');
    expect(safeFileName('..')).toBe('file');
    expect(safeFileName('', 'image.jpg')).toBe('image.jpg');
    expect(safeFileName('..', '/')).toBe('_');
  });

  it('drops trailing dots and spaces, which Files hides or refuses', () => {
    expect(safeFileName(' notes.md. ')).toBe('notes.md');
  });

  it('keeps a dotfile', () => {
    expect(safeFileName('.env')).toBe('.env');
  });

  it('cuts a long name in the stem, keeping the extension, under the byte limit', () => {
    const long = `${'a'.repeat(300)}.pdf`;
    const cut = safeFileName(long);
    expect(cut.endsWith('.pdf')).toBe(true);
    expect(bytes(cut)).toBeLessThanOrEqual(200);

    // Multi-byte characters count as bytes, and are never split.
    const wide = `${'語'.repeat(150)}.png`;
    const cutWide = safeFileName(wide);
    expect(cutWide.endsWith('.png')).toBe(true);
    expect(bytes(cutWide)).toBeLessThanOrEqual(200);
    expect(cutWide).toMatch(/^語+\.png$/);

    const emoji = '😀'.repeat(80);
    expect([...safeFileName(emoji)].every((c) => c === '😀')).toBe(true);
  });
});

describe('blobLinkName', () => {
  it('takes the name from the link, made safe', () => {
    expect(blobLinkName(`https://acme.spaces.x/s/S1/b/${'a'.repeat(64)}?name=design%2Fv2.pdf`, 'file')).toBe('design_v2.pdf');
  });

  it('falls back when the link has no name or is not a URL', () => {
    expect(blobLinkName(`https://acme.spaces.x/s/S1/b/${'a'.repeat(64)}`, 'file')).toBe('file');
    expect(blobLinkName('not a url', 'image.jpg')).toBe('image.jpg');
  });
});

describe('downloadName', () => {
  it('uses the last part of the path', () => {
    expect(downloadName('reports/2026/q4.pdf', 'application/pdf')).toBe('q4.pdf');
  });

  it('gives a binary without an extension the one its type implies', () => {
    expect(downloadName('docs/contract', 'application/pdf')).toBe('contract.pdf');
    expect(downloadName('photo', 'image/jpeg')).toBe('photo.jpg');
    expect(downloadName('blob', 'application/x-unknown')).toBe('blob');
  });

  it('saves an extensionless text file as markdown', () => {
    expect(downloadName('notes/standup')).toBe('standup.md');
    expect(downloadName('data.csv')).toBe('data.csv');
  });
});

describe('which actions a file offers', () => {
  it('lets every file download', () => {
    for (const [name, mime] of [['a.pdf', 'application/pdf'], ['a.zip', 'application/zip'], ['notes', undefined], ['a.png', 'image/png']] as const) {
      expect(saveActions(name, mime, 'ios')).toContain('download');
      expect(saveActions(name, mime, 'android')).toEqual(['download']);
    }
  });

  it('offers Save to Photos on an iPhone for pictures and videos only', () => {
    expect(saveActions('a.png', 'image/png', 'ios')).toEqual(['download', 'photos']);
    expect(saveActions('a.HEIC', undefined, 'ios')).toEqual(['download', 'photos']);
    expect(saveActions('clip.mov', undefined, 'ios')).toEqual(['download', 'photos']);
    expect(saveActions('a.pdf', 'application/pdf', 'ios')).toEqual(['download']);
    expect(saveActions('logo.svg', 'image/svg+xml', 'ios')).toEqual(['download']);
    expect(saveActions('notes.md', undefined, 'ios')).toEqual(['download']);
  });

  it('trusts the stored type over the name', () => {
    expect(canSaveToPhotos('scan', 'image/jpeg; charset=binary')).toBe(true);
    expect(canSaveToPhotos('scan.svg', 'image/svg+xml')).toBe(false);
  });
});

describe('binaryPreview', () => {
  it('shows images and videos, and a download card for anything else', () => {
    expect(binaryPreview('a/photo.png', 'image/png')).toBe('image');
    expect(binaryPreview('clip.mp4', 'video/mp4')).toBe('video');
    expect(binaryPreview('clip.MOV', 'application/octet-stream')).toBe('video');
    expect(binaryPreview('report.pdf', 'application/pdf')).toBe('none');
    expect(binaryPreview('archive.zip', 'application/zip')).toBe('none');
    expect(binaryPreview('logo.svg', 'image/svg+xml')).toBe('none');
    expect(binaryPreview('clip.webm', 'video/webm')).toBe('none');
  });

  it('agrees with isVideoName', () => {
    expect(isVideoName('a.m4v')).toBe(true);
    expect(isVideoName('a.webm')).toBe(false);
  });
});

describe('progress and sizes', () => {
  it('is a fraction, or unknown without a size', () => {
    expect(progressFraction(50, 200)).toBe(0.25);
    expect(progressFraction(300, 200)).toBe(1);
    expect(progressFraction(10, -1)).toBeNull();
    expect(progressFraction(10, 0)).toBeNull();
  });

  it('formats sizes', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(2048)).toBe('2.0 KB');
    expect(formatBytes(2.4 * 1024 * 1024)).toBe('2.4 MB');
    expect(formatBytes(150 * 1024 * 1024)).toBe('150 MB');
  });
});

describe('downloadErrorText', () => {
  it('reads the native download’s status', () => {
    expect(downloadErrorText(new Error('Unable to download a file: response has status 403'))).toMatch(/access/);
    expect(downloadErrorText(new Error('response has status 404'))).toMatch(/isn’t on the server/);
    expect(downloadErrorText(new Error('response has status 502'))).toMatch(/Try again/);
  });

  it('says offline calmly and passes other messages through', () => {
    expect(downloadErrorText(new Error('The Internet connection appears to be offline.'))).toMatch(/offline/);
    expect(downloadErrorText(new Error('Rowboat isn’t allowed to add to Photos.'))).toBe('Rowboat isn’t allowed to add to Photos.');
  });
});
