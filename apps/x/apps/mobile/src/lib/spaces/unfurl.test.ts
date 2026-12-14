import { describe, expect, it } from 'vitest';

import { cleanTitle, imageShape, previewUrls, withoutPreviews } from './unfurl';

// Mirrors the desktop's cases (renderer spaces-unfurl.test.ts and
// link-preview-card.test.tsx, desktop #1645, 2026-12-12) so the two stay in step.

describe('previewUrls', () => {
  it('finds bare links, trims trailing punctuation, skips code and images', () => {
    expect(previewUrls('see https://a.com/x. and `https://b.com` and ![i](https://c.com/i) https://d.com/p.png')).toEqual(['https://a.com/x']);
  });

  it('skips a link whose preview was removed in a composer, and keeps a pasted one', () => {
    expect(previewUrls('[https://a.com/x](<https://a.com/x>) and <https://b.com>')).toEqual(['https://b.com']);
  });

  it('skips links into a space', () => {
    expect(previewUrls('https://org.example.com/s/01ABC/m/01DEF')).toEqual([]);
  });
});

describe('withoutPreviews', () => {
  it('marks removed links, and those get no card', () => {
    const body = withoutPreviews('see https://a.com/x and [https://b.com](https://b.com), keep https://a.com/xy', ['https://a.com/x', 'https://b.com']);
    expect(body).toBe('see [https://a.com/x](<https://a.com/x>) and [https://b.com](<https://b.com>), keep https://a.com/xy');
    expect(previewUrls(body)).toEqual(['https://a.com/xy']);
  });

  it('marks a pasted link', () => {
    expect(withoutPreviews('<https://a.com>', ['https://a.com'])).toBe('[https://a.com](<https://a.com>)');
  });
});

describe('cleanTitle', () => {
  it('trims what the site line already says', () => {
    expect(cleanTitle('Activity: skeleton rows by replicas-connector[bot] · Pull Request #1633 · rowboatlabs/rowboat', 'GitHub')).toBe('#1633 Activity: skeleton rows');
    expect(cleanTitle('Ved (@vedaudits) on X', 'X (formerly Twitter)')).toBe('Ved (@vedaudits)');
    expect(cleanTitle('Pricing | Linear', 'Linear')).toBe('Pricing');
    expect(cleanTitle('A - B', 'Other')).toBe('A - B');
  });
});

describe('imageShape', () => {
  it('puts banners under the text and square-ish images on the right', () => {
    expect(imageShape(1200, 600)).toBe('wide');
    expect(imageShape(400, 400)).toBe('thumb');
    expect(imageShape(500, 400)).toBe('thumb');
  });
});
