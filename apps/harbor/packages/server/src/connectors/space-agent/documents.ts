import { fromBuffer, type Entry, type ZipFile } from 'yauzl';

// Reading an uploaded document as text (2026-12-18, "rowboat harness" in
// rowboat, Arjun: "add the document reading tool now"). Until now the space
// agent could see that a PDF was in its space and nothing of what it said:
// file_read and read_asset answer a binary file with its size and type.
//
// This is the part that knows formats: bytes in, lines of text out. What
// reaches the model, and how much at a time, is tools.ts's read_document,
// which pages these lines as file_read pages a text file. Other harnesses
// read documents the same way, a part at a time by the model's own asking
// (Claude Code's Read takes `pages` for a PDF; Hermes and pi page by
// offset), where the desktop's parseFile still answers with the whole file.
//
// Parsing runs in Harbor's own process, on bytes any member uploaded, so
// everything here is bounded: the file's size before it is read, a Word
// file's real expanded size before its parser sees it, and how much
// extracted text is kept between reads.
//
// Not read here, each for a reason:
// - Excel. The parser the desktop uses (`xlsx` on npm, 0.18.5) has known
//   holes its author fixes only in builds published off npm. A person's own
//   machine opening their own file is one thing; a server opening every
//   member's uploads is another. A CSV export reads today.
// - Images, and PDFs that are scans. Those take a model call with the file
//   attached, which is the gateway's to carry.

export type DocumentFormat = 'pdf' | 'docx' | 'csv' | 'text';

export interface DocumentText {
  format: DocumentFormat;
  lines: string[];
  /** A PDF's page count, and the line (1 is the first) each page's marker is on. */
  pages?: number;
  pageStarts?: number[];
}

/** A document that cannot be read, in words for the model to pass on. */
export class DocumentError extends Error {}

// The most bytes of one document that are parsed. Uploads may be larger
// (HARBOR_MAX_BLOB_BYTES, 100 MB by default); a parser holds a file several
// times over while it works, in the one process that serves everyone.
export const MAX_DOCUMENT_BYTES = 20 * 1024 * 1024;
// A Word file is a ZIP: what it may expand to, and how many parts it may have.
const MAX_DOCX_EXPANDED_BYTES = 64 * 1024 * 1024;
const MAX_DOCX_ENTRIES = 2_000;

const TEXT_EXTENSIONS = new Set(['txt', 'md', 'markdown', 'json', 'jsonl', 'yaml', 'yml', 'xml', 'html', 'htm', 'log', 'tsv', 'ini', 'toml', 'rtf', 'tex', 'srt', 'vtt']);
const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

const extensionOf = (name: string | undefined): string => (name?.includes('.') ? name.slice(name.lastIndexOf('.') + 1).toLowerCase() : '');

/**
 * What a file is read as, from its name and the type Harbor recorded for its
 * bytes; or the reason it is not read. A sniffed PDF is a PDF whatever it is
 * called (mime.ts sniffs the magic bytes at upload).
 */
export function documentFormat(name: string | undefined, mime: string): DocumentFormat | { unsupported: string } {
  const ext = extensionOf(name);
  if (mime === 'application/pdf' || ext === 'pdf') return 'pdf';
  if (ext === 'docx' || mime === DOCX_MIME) return 'docx';
  if (ext === 'csv' || mime === 'text/csv') return 'csv';
  if (mime.startsWith('text/') || mime === 'application/json' || TEXT_EXTENSIONS.has(ext)) return 'text';
  if (['xlsx', 'xls', 'xlsm'].includes(ext) || mime.includes('spreadsheetml') || mime === 'application/vnd.ms-excel') {
    return { unsupported: 'Excel files can’t be read yet. Ask for the sheet as a CSV file, which can.' };
  }
  if (mime.startsWith('image/')) return { unsupported: 'Images can’t be read yet.' };
  if (ext === 'doc') return { unsupported: 'Old Word files (.doc) can’t be read. Ask for it as .docx or PDF.' };
  return { unsupported: `This kind of file (${ext ? `.${ext}, ` : ''}${mime}) can’t be read as a document. PDF, Word (.docx), CSV and text files can.` };
}

/** The text of a document, as lines. Throws DocumentError with the reason when it has none to give. */
export async function extractDocument(bytes: Uint8Array, format: DocumentFormat): Promise<DocumentText> {
  if (bytes.byteLength > MAX_DOCUMENT_BYTES) throw new DocumentError(tooLarge(bytes.byteLength));
  if (format === 'pdf') return pdfText(bytes);
  if (format === 'docx') return docxText(bytes);
  let text: string;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new DocumentError('This file is not text (it is not valid UTF-8).');
  }
  return { format, lines: text.replace(/\r\n?/g, '\n').split('\n') };
}

export const tooLarge = (size: number): string =>
  `This file is ${(size / 1024 / 1024).toFixed(1)} MB; documents over ${MAX_DOCUMENT_BYTES / 1024 / 1024} MB can’t be read here.`;

/** A stream's bytes, refusing one that runs past `max` (a size on record is a claim; the bytes are counted). */
export async function drain(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = stream.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) {
      await reader.cancel().catch(() => {});
      throw new DocumentError(tooLarge(size));
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}

// A parser's own words for what went wrong, without the full stop the sentence around them ends on.
const why = (err: unknown, otherwise: string): string => ((err as Error).message || otherwise).replace(/[.\s]+$/, '');

async function pdfText(bytes: Uint8Array): Promise<DocumentText> {
  // Loaded when first needed: pdf.js is large, and most spaces never read a PDF.
  const { PDFParse } = await import('pdf-parse');
  // A copy: pdf.js takes ownership of the buffer it is given.
  const parser = new PDFParse({ data: new Uint8Array(bytes) });
  let result: { total: number; pages: Array<{ num: number; text: string }> };
  try {
    result = await parser.getText();
  } catch (err) {
    throw new DocumentError(`This PDF could not be read: ${why(err, 'it is damaged or protected')}.`);
  } finally {
    await parser.destroy().catch(() => {});
  }
  if (result.pages.every((p) => p.text.trim() === '')) {
    throw new DocumentError(`This PDF has ${result.total} page${result.total === 1 ? '' : 's'} and no text in ${result.total === 1 ? 'it' : 'them'}: it is probably a scan. Scanned PDFs can’t be read yet.`);
  }
  // Each page under a marker of its own, so the model can cite a page and
  // read_document can start at one.
  const lines: string[] = [];
  const pageStarts: number[] = [];
  for (const page of result.pages) {
    pageStarts.push(lines.length + 1);
    lines.push(`[Page ${page.num} of ${result.total}]`, ...page.text.split('\n'), '');
  }
  lines.pop();
  return { format: 'pdf', lines, pages: result.total, pageStarts };
}

async function docxText(bytes: Uint8Array): Promise<DocumentText> {
  const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  await checkZip(buffer);
  const mammoth = (await import('mammoth')).default;
  let text: string;
  try {
    text = (await mammoth.extractRawText({ buffer })).value;
  } catch (err) {
    throw new DocumentError(`This Word file could not be read: ${why(err, 'it is damaged')}.`);
  }
  // Paragraphs come two line breaks apart; one reads the same and halves the lines.
  const lines = text.replace(/\n{2,}/g, '\n').replace(/\n$/, '').split('\n');
  if (lines.every((l) => l.trim() === '')) throw new DocumentError('This Word file has no text in it.');
  return { format: 'docx', lines };
}

/**
 * Inflates every part of a ZIP and counts, refusing one that expands past
 * the limits, before a parser that would hold it all in memory is given it.
 * The sizes a ZIP declares are not trusted: the bytes are counted as they
 * come (imports/slack.ts reads an export's ZIP under the same rule).
 */
function checkZip(buffer: Buffer): Promise<void> {
  const refuse = () => new DocumentError('This Word file expands to more than can be read here.');
  return new Promise((resolve, reject) => {
    fromBuffer(buffer, { lazyEntries: true, validateEntrySizes: true }, (error, zip?: ZipFile) => {
      if (error || !zip) return reject(new DocumentError('This Word file could not be read: it is not a valid .docx.'));
      let expanded = 0;
      let entries = 0;
      let settled = false;
      const stop = (err: Error) => {
        if (settled) return;
        settled = true;
        zip.close();
        reject(err instanceof DocumentError ? err : new DocumentError('This Word file could not be read: it is damaged.'));
      };
      zip.on('error', stop);
      zip.on('end', () => {
        if (!settled) { settled = true; resolve(); }
      });
      zip.on('entry', (entry: Entry) => {
        if (++entries > MAX_DOCX_ENTRIES || expanded + entry.uncompressedSize > MAX_DOCX_EXPANDED_BYTES) return stop(refuse());
        if (entry.fileName.endsWith('/')) return zip.readEntry();
        zip.openReadStream(entry, (err, stream) => {
          if (err || !stream) return stop(err ?? new Error('unreadable entry'));
          stream.on('data', (chunk: Buffer) => {
            expanded += chunk.length;
            if (expanded > MAX_DOCX_EXPANDED_BYTES) { stream.destroy(); stop(refuse()); }
          });
          stream.on('error', stop);
          stream.on('end', () => { if (!settled) zip.readEntry(); });
        });
      });
      zip.readEntry();
    });
  });
}

// --- extracted text, kept between reads -------------------------------------------------
//
// A long document is read over several calls, and each would parse it again.
// The text is kept by the blob's hash, which names its bytes exactly, so one
// extraction serves every read of that file in any space. Who may read it is
// decided before this is asked (tools.ts asks the service for the blob on
// every call); nothing here answers that.

const MAX_KEPT_DOCUMENTS = 16;
const MAX_KEPT_CHARS = 32 * 1024 * 1024;

export class DocumentTexts {
  private readonly kept = new Map<string, { text: DocumentText; chars: number }>();
  private readonly pending = new Map<string, Promise<DocumentText>>();
  private chars = 0;

  /** The text for `key`, extracted once: calls that arrive while it is being read wait for the same answer. */
  async get(key: string, extract: () => Promise<DocumentText>): Promise<DocumentText> {
    const hit = this.kept.get(key);
    if (hit) {
      // Read again: moved to the newest end, the last to be dropped.
      this.kept.delete(key);
      this.kept.set(key, hit);
      return hit.text;
    }
    const running = this.pending.get(key);
    if (running) return running;
    const work = extract().then((text) => {
      this.keep(key, text);
      return text;
    }).finally(() => this.pending.delete(key));
    this.pending.set(key, work);
    return work;
  }

  has(key: string): boolean {
    return this.kept.has(key) || this.pending.has(key);
  }

  private keep(key: string, text: DocumentText): void {
    const chars = text.lines.reduce((sum, line) => sum + line.length + 1, 0);
    if (chars > MAX_KEPT_CHARS) return;
    this.kept.set(key, { text, chars });
    this.chars += chars;
    for (const [oldest, entry] of this.kept) {
      if (this.kept.size <= MAX_KEPT_DOCUMENTS && this.chars <= MAX_KEPT_CHARS) break;
      this.kept.delete(oldest);
      this.chars -= entry.chars;
    }
  }
}
