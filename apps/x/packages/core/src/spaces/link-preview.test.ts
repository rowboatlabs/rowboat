import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchLinkPreview } from './link-preview.js';

// Link cards must show the text the page declared: quotes inside a value, named
// entities, single-pass decoding, and non-UTF-8 pages (2026-12-09, #1561).

let n = 0;
/** Serves `body` for one fetch; each call gets its own URL so the preview cache never answers. */
async function previewOf(body: string | Uint8Array, contentType = 'text/html; charset=utf-8') {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(body as BodyInit, { headers: { 'content-type': contentType } })),
  );
  return fetchLinkPreview(`https://example.test/page-${n++}`);
}

const meta = (property: string, content: string, quote = '"') =>
  `<html><head><meta property=${quote}${property}${quote} content=${quote}${content}${quote}></head></html>`;

const fromHex = (hex: string) => Uint8Array.from(hex.match(/../g)!.map((b) => parseInt(b, 16)));
const bytes = (head: string, hex: string, tail = '') =>
  Buffer.concat([Buffer.from(head, 'latin1'), fromHex(hex), Buffer.from(tail, 'latin1')]);

afterEach(() => vi.unstubAllGlobals());

describe('fetchLinkPreview text', () => {
  it('keeps an apostrophe inside a double-quoted value', async () => {
    const p = await previewOf(
      `<meta property="og:title" content="Don't Panic: A Hitchhiker's Guide"><meta property="og:description" content="It's the answer">`,
    );
    expect(p?.title).toBe("Don't Panic: A Hitchhiker's Guide");
    expect(p?.description).toBe("It's the answer");
  });

  it('keeps a double quote inside a single-quoted value', async () => {
    const p = await previewOf(meta('og:title', 'The "best" page', "'"));
    expect(p?.title).toBe('The "best" page');
  });

  it('decodes common named entities', async () => {
    const p = await previewOf(
      meta('og:title', 'Tom &amp; Jerry &mdash; the &hellip; &ldquo;classic&rdquo; &eacute;pisode &copy; 2026 &Eacute;'),
    );
    expect(p?.title).toBe('Tom & Jerry — the … “classic” épisode © 2026 É');
  });

  it('decodes once: &amp;lt; stays the literal text &lt;', async () => {
    const p = await previewOf(meta('og:title', 'Write &amp;lt;b&amp;gt; to get &lt;b&gt;'));
    expect(p?.title).toBe('Write &lt;b&gt; to get <b>');
  });

  it('leaves unknown and out-of-range references as written', async () => {
    const p = await previewOf(meta('og:title', 'a &notanentity; b &#99999999; c &#x41;'));
    expect(p?.title).toBe('a &notanentity; b &#99999999; c A');
  });

  it('reads a favicon href that contains the other quote character', async () => {
    const p = await previewOf(`<link rel="icon" href="/it's.png"><meta property="og:title" content="T">`);
    expect(p?.favicon).toBe("https://example.test/it's.png");
  });
});

describe('fetchLinkPreview charset', () => {
  const cases: [string, string, string, string][] = [
    ['shift_jis', '93fa967b8cea82cc836a8385815b83588ca98f6f82b5', '日本語のニュース見出し', 'Shift_JIS'],
    ['gbk', 'd6d0cec4d0c2cec5b1eacce2', '中文新闻标题', 'GBK'],
    ['euc-kr', 'c7d1b1b9beee20b4babdba20c1a6b8f1', '한국어 뉴스 제목', 'EUC-KR'],
    ['windows-1252', '436166e920536f6369e974e92096204d656e75', 'Café Société – Menu', 'windows-1252'],
  ];

  for (const [label, hex, expected, header] of cases) {
    it(`uses the Content-Type charset (${label})`, async () => {
      const body = bytes('<meta property="og:title" content="', hex, '">');
      const p = await previewOf(body, `text/html; charset=${header}`);
      expect(p?.title).toBe(expected);
    });

    it(`uses <meta charset> when the header has none (${label})`, async () => {
      const body = bytes(`<meta charset="${label}"><meta property="og:title" content="`, hex, '">');
      const p = await previewOf(body, 'text/html');
      expect(p?.title).toBe(expected);
    });
  }

  it('uses the http-equiv form of the meta declaration', async () => {
    const body = bytes(
      '<meta http-equiv="Content-Type" content="text/html; charset=gbk"><meta property="og:title" content="',
      'd6d0cec4d0c2cec5b1eacce2',
      '">',
    );
    expect((await previewOf(body, 'text/html'))?.title).toBe('中文新闻标题');
  });

  it('falls back to UTF-8 for an unknown charset label', async () => {
    const p = await previewOf(meta('og:title', 'Café'), 'text/html; charset=not-a-charset');
    expect(p?.title).toBe('Café');
  });
});
