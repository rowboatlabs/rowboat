import { describe, expect, it } from 'vitest';
import { DocumentError, DocumentTexts, MAX_DOCUMENT_BYTES, documentFormat, drain, extractDocument } from '../src/connectors/space-agent/documents.js';
import { docx, pdf } from './document-fixtures.js';

// What the space agent's read_document can read, and the bounds it reads
// within (2026-12-18). The tool itself, over the wire, is in space-agent.test.ts.

const refused = async (work: Promise<unknown>): Promise<string> => {
  const err = await work.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(DocumentError);
  return (err as Error).message;
};

describe('documentFormat', () => {
  it('goes by the bytes’ recorded type and the name; says why for what it can’t read', () => {
    expect(documentFormat('report.bin', 'application/pdf')).toBe('pdf');
    expect(documentFormat('Q3 Report.PDF', 'application/octet-stream')).toBe('pdf');
    expect(documentFormat('notes.docx', 'application/zip')).toBe('docx');
    expect(documentFormat('leads.csv', 'application/octet-stream')).toBe('csv');
    expect(documentFormat('readme', 'text/plain')).toBe('text');
    expect(documentFormat('data.json', 'application/octet-stream')).toBe('text');
    expect(documentFormat('sheet.xlsx', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')).toMatchObject({ unsupported: expect.stringContaining('CSV') });
    expect(documentFormat('photo.png', 'image/png')).toMatchObject({ unsupported: expect.stringContaining('Images') });
    expect(documentFormat('old.doc', 'application/msword')).toMatchObject({ unsupported: expect.stringContaining('.docx') });
    expect(documentFormat('a.zip', 'application/zip')).toMatchObject({ unsupported: expect.stringContaining('PDF, Word (.docx), CSV and text') });
  });
});

describe('extractDocument', () => {
  it('a PDF: each page under its marker, with the line each starts on', async () => {
    const text = await extractDocument(pdf([['Quarterly report', 'Revenue rose 12%.'], ['Costs fell.'], ['The end']]), 'pdf');
    expect(text).toEqual({
      format: 'pdf',
      pages: 3,
      pageStarts: [1, 5, 8],
      lines: ['[Page 1 of 3]', 'Quarterly report', 'Revenue rose 12%.', '', '[Page 2 of 3]', 'Costs fell.', '', '[Page 3 of 3]', 'The end'],
    });
  });

  it('a PDF with no text is said to be a scan; a file that is not a PDF is said to be unreadable', async () => {
    expect(await refused(extractDocument(pdf([[], []]), 'pdf'))).toBe('This PDF has 2 pages and no text in them: it is probably a scan. Scanned PDFs can’t be read yet.');
    expect(await refused(extractDocument(Buffer.from('not a pdf at all'), 'pdf'))).toContain('This PDF could not be read');
  });

  it('a Word file: its paragraphs, a line each', async () => {
    expect(await extractDocument(docx(['Launch plan', 'Ship on <Friday> & tell sales.']), 'docx')).toEqual({ format: 'docx', lines: ['Launch plan', 'Ship on <Friday> & tell sales.'] });
  });

  it('a Word file that expands past the limit is refused before its parser is given it', async () => {
    // 80 MB of zeros deflate to about 80 KB: small to upload, large to open.
    const bomb = docx(['x'], { 'word/media/filler.bin': '\0'.repeat(80 * 1024 * 1024) });
    expect(bomb.byteLength).toBeLessThan(1024 * 1024);
    expect(await refused(extractDocument(bomb, 'docx'))).toBe('This Word file expands to more than can be read here.');
    expect(await refused(extractDocument(Buffer.from('PK not a zip'), 'docx'))).toContain('not a valid .docx');
  });

  it('CSV and text: their lines, whatever the line endings; bytes that are not text are refused', async () => {
    expect(await extractDocument(Buffer.from('name,stage\r\nAcme,won\r\nGlobex,open'), 'csv')).toEqual({ format: 'csv', lines: ['name,stage', 'Acme,won', 'Globex,open'] });
    expect(await extractDocument(Buffer.from('héllo\nwörld'), 'text')).toEqual({ format: 'text', lines: ['héllo', 'wörld'] });
    expect(await refused(extractDocument(new Uint8Array([0xff, 0xfe, 0x00, 0xd8]), 'text'))).toContain('not text');
  });

  it('refuses a file over the size it parses', async () => {
    expect(await refused(extractDocument(new Uint8Array(MAX_DOCUMENT_BYTES + 1), 'text'))).toBe('This file is 20.0 MB; documents over 20 MB can’t be read here.');
  });
});

describe('drain', () => {
  // How an S3 store hands bytes over: a stream, counted as it comes.
  const stream = (chunks: number[]) => new ReadableStream<Uint8Array>({
    start(controller) {
      for (const size of chunks) controller.enqueue(new Uint8Array(size).fill(7));
      controller.close();
    },
  });

  it('gathers a stream’s bytes, and stops at one that runs past the limit', async () => {
    expect((await drain(stream([3, 4]), 10)).byteLength).toBe(7);
    expect(await refused(drain(stream([6, 6]), 10))).toContain('can’t be read here');
  });
});

describe('DocumentTexts', () => {
  it('extracts a document once, for reads that follow and reads that arrive meanwhile; a failure is not kept', async () => {
    const texts = new DocumentTexts();
    let runs = 0;
    const extract = async () => {
      runs += 1;
      await new Promise((r) => setTimeout(r, 5));
      return { format: 'text' as const, lines: ['a'] };
    };
    const [first, second] = await Promise.all([texts.get('k', extract), texts.get('k', extract)]);
    expect(first).toBe(second);
    await texts.get('k', extract);
    expect(runs).toBe(1);

    let fails = 0;
    const broken = async () => {
      fails += 1;
      throw new DocumentError('damaged');
    };
    await refused(texts.get('bad', broken));
    await refused(texts.get('bad', broken));
    expect(fails).toBe(2);
  });

  it('keeps the latest read and lets the oldest go', async () => {
    const texts = new DocumentTexts();
    for (let i = 0; i < 17; i++) await texts.get(`k${i}`, async () => ({ format: 'text', lines: [String(i)] }));
    expect(texts.has('k0')).toBe(false);
    expect(texts.has('k1')).toBe(true);
    expect(texts.has('k16')).toBe(true);
  });
});
