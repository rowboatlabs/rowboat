import path from 'path';
import fs from 'fs';
import fsp from 'fs/promises';
import readline from 'readline';
import { execFile } from 'child_process';
import { WorkDir } from '../config/config.js';

interface SearchResult {
  type: 'knowledge' | 'chat';
  title: string;
  preview: string;
  path: string;
}

const KNOWLEDGE_DIR = path.join(WorkDir, 'knowledge');
// Chats live in the turn-runtime session store: session event logs carry the
// titles, turn logs carry the message content. (The legacy `runs/` dir holds
// pre-migration chats the app can no longer open, so search skips it.)
const TURNS_DIR = path.join(WorkDir, 'storage', 'turns');

type SearchType = 'knowledge' | 'chat';

/** Minimal session metadata the caller passes in (from the sessions index). */
export type ChatSessionMeta = {
  sessionId: string;
  title?: string;
};

/**
 * Search across knowledge files and chat history.
 * @param types - optional filter to search only specific types (default: both)
 * @param chatSessions - session index entries used for chat title search and
 *   for mapping content matches back to a titled, openable session.
 */
export async function search(
  query: string,
  limit = 20,
  types?: SearchType[],
  chatSessions: ChatSessionMeta[] = [],
): Promise<{ results: SearchResult[] }> {
  const trimmed = query.trim();
  if (!trimmed) {
    return { results: [] };
  }

  const searchKnowledgeEnabled = !types || types.includes('knowledge');
  const searchChatsEnabled = !types || types.includes('chat');

  const [knowledgeResults, chatResults] = await Promise.all([
    searchKnowledgeEnabled ? searchKnowledge(trimmed, limit) : Promise.resolve([]),
    searchChatsEnabled ? searchChats(trimmed, limit, chatSessions) : Promise.resolve([]),
  ]);

  const results = [...knowledgeResults, ...chatResults].slice(0, limit);
  return { results };
}

// Extensions surfaced by knowledge search beyond markdown. Binary formats
// (.xlsx/.xls) are filename-only; csv/tsv are plain text so grep covers them.
const SPREADSHEET_EXTS = ['.xlsx', '.xls', '.csv', '.tsv'];
const TEXT_CONTENT_GLOBS = ['*.md', '*.csv', '*.tsv'];

/** Display title for a knowledge file: notes drop .md, other files keep their extension. */
function knowledgeTitle(file: string): string {
  const base = path.basename(file);
  return base.toLowerCase().endsWith('.md') ? base.slice(0, -3) : base;
}

/** How many content-matching files are read in full for ranking. Past
 * this, files are taken in the order the scan found them. */
const MAX_RANKED_CONTENT_FILES = 300;

type KnowledgeCandidate = {
  file: string;
  title: string;
  titleScore: number;
  contentScore: number;
  preview: string;
  mtimeMs: number;
};

/**
 * How well a note's title matches: exact, then prefix, then the start of a
 * word, then anywhere. 0 when the title does not contain the query.
 */
export function titleMatchScore(title: string, lowerQuery: string): number {
  const t = title.toLowerCase();
  if (t === lowerQuery) return 100;
  if (t.startsWith(lowerQuery)) return 80;
  const at = t.indexOf(lowerQuery);
  if (at === -1) return 0;
  if (/[\s\-_./(]/.test(t[at - 1] ?? '')) return 60;
  return 40;
}

/**
 * How well a note's body matches: occurrences (up to ten), plus a bonus
 * when a heading holds the query. Also returns the first matching line for
 * the preview.
 */
export function contentMatchScore(content: string, lowerQuery: string): { score: number; line: string } {
  let count = 0;
  let heading = false;
  let line = '';
  for (const raw of content.split('\n')) {
    const lower = raw.toLowerCase();
    let at = lower.indexOf(lowerQuery);
    if (at === -1) continue;
    if (!line) line = raw;
    if (/^\s*#{1,6}\s/.test(raw)) heading = true;
    while (at !== -1 && count < 10) {
      count++;
      at = lower.indexOf(lowerQuery, at + lowerQuery.length);
    }
  }
  return { score: count * 2 + (heading ? 15 : 0), line };
}

/**
 * Search knowledge files (markdown + spreadsheets) by content and filename,
 * best first (2026-12-21, Brain & Todo sprint B1): title matches outrank
 * body matches, more occurrences and a matching heading rank higher, and
 * ties go to the most recently edited note.
 */
async function searchKnowledge(query: string, limit: number): Promise<SearchResult[]> {
  if (!fs.existsSync(KNOWLEDGE_DIR)) {
    return [];
  }

  const lowerQuery = query.toLowerCase();
  const candidates = new Map<string, KnowledgeCandidate>();
  const allFiles = await listKnowledgeFiles(KNOWLEDGE_DIR);

  // Titles: every note whose name holds the query.
  for (const file of allFiles) {
    const title = knowledgeTitle(file);
    const titleScore = titleMatchScore(title, lowerQuery);
    if (titleScore > 0) candidates.set(file, { file, title, titleScore, contentScore: 0, preview: '', mtimeMs: 0 });
  }

  // Bodies: files whose text holds the query, read in full to rank them.
  let contentFiles: string[] = [];
  try {
    contentFiles = await findFilesContaining(query, KNOWLEDGE_DIR, TEXT_CONTENT_GLOBS);
  } catch {
    // Scan failed (unreadable dir) — titles still answer.
  }
  for (const file of contentFiles.slice(0, MAX_RANKED_CONTENT_FILES)) {
    const content = await fsp.readFile(file, 'utf8').catch(() => '');
    const { score, line } = contentMatchScore(content, lowerQuery);
    if (score === 0) continue;
    const existing = candidates.get(file);
    if (existing) {
      existing.contentScore = score;
      existing.preview = line.trim().substring(0, 150);
    } else {
      candidates.set(file, { file, title: knowledgeTitle(file), titleScore: 0, contentScore: score, preview: line.trim().substring(0, 150), mtimeMs: 0 });
    }
  }

  const ranked = [...candidates.values()];
  await Promise.all(ranked.map(async (c) => {
    c.mtimeMs = await fsp.stat(c.file).then((st) => st.mtimeMs).catch(() => 0);
  }));
  ranked.sort((a, b) =>
    (b.titleScore + b.contentScore) - (a.titleScore + a.contentScore) || b.mtimeMs - a.mtimeMs,
  );

  const results: SearchResult[] = [];
  for (const c of ranked.slice(0, limit)) {
    let preview = c.preview;
    if (!preview) {
      const lower = c.file.toLowerCase();
      // xlsx/xls are zip archives — reading "first lines" yields garbage
      preview = lower.endsWith('.xlsx') || lower.endsWith('.xls') ? 'Spreadsheet' : await readFirstLines(c.file, 2);
    }
    results.push({ type: 'knowledge', title: c.title, preview, path: path.relative(WorkDir, c.file).split(path.sep).join('/') });
  }
  return results;
}

/**
 * Search chat history: titles come from the sessions index the caller passes
 * in; message content is grepped from the turn logs, with each matching turn
 * file mapped back to its session via the turn_created event's sessionId.
 */
async function searchChats(query: string, limit: number, sessions: ChatSessionMeta[]): Promise<SearchResult[]> {
  const results: SearchResult[] = [];
  const seenIds = new Set<string>();
  const lowerQuery = query.toLowerCase();
  const titleBySession = new Map(sessions.map((s) => [s.sessionId, s.title]));

  // Title search — the index is already newest-first.
  for (const session of sessions) {
    if (results.length >= limit) break;
    if (!session.title || !session.title.toLowerCase().includes(lowerQuery)) continue;
    seenIds.add(session.sessionId);
    results.push({
      type: 'chat',
      title: session.title,
      preview: session.title,
      path: session.sessionId,
    });
  }

  if (results.length >= limit || seenIds.size === titleBySession.size) return results;

  // Content search via grep on the turn logs.
  if (fs.existsSync(TURNS_DIR)) {
    try {
      const files = await findFilesContaining(query, TURNS_DIR, ['*.jsonl']);
      for (const file of files) {
        if (results.length >= limit) break;
        const sessionId = await readTurnSessionId(file);
        // Sessionless turns (background tasks etc.) aren't openable chats.
        if (!sessionId || seenIds.has(sessionId)) continue;
        // Only surface sessions the app can actually open.
        if (!titleBySession.has(sessionId)) continue;
        seenIds.add(sessionId);
        results.push({
          type: 'chat',
          title: titleBySession.get(sessionId) || sessionId,
          preview: extractPreview(await getFirstMatchingLine(file, query), lowerQuery),
          path: sessionId,
        });
      }
    } catch {
      // Scan failed — continue with title matches only
    }
  }

  return results;
}

/** Set once grep turns out to be missing (Windows has none by default), so
 * later queries go straight to the Node scan. */
let grepMissing = false;

/** Test hook: forget whether grep was found. */
export function resetGrepProbe(): void {
  grepMissing = false;
}

/**
 * Files under `dir` (matching `includeGlobs`, like `*.md`) whose text holds
 * `query`, case-insensitively and literally. Uses grep when it exists and
 * falls back to reading the files in Node.
 *
 * 2026-12-21 (sprint B1): grep gets `-F` and `--`. Without them `.`, `*` or
 * `[` in a query were regex syntax, a query starting with `-` was read as a
 * grep option, and an invalid pattern failed silently.
 */
export async function findFilesContaining(query: string, dir: string, includeGlobs: string[]): Promise<string[]> {
  if (!grepMissing) {
    try {
      return await grepFilesContaining(query, dir, includeGlobs);
    } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err;
      grepMissing = true;
    }
  }
  return scanFilesContaining(query, dir, includeGlobs);
}

function grepFilesContaining(query: string, dir: string, includeGlobs: string[]): Promise<string[]> {
  return new Promise((resolve, reject) => {
    execFile(
      'grep',
      ['-rilF', '--exclude-dir=.git', ...includeGlobs.map((g) => '--include=' + g), '--', query, dir],
      { maxBuffer: 8 * 1024 * 1024 },
      (error, stdout) => {
        // Exit code 1 = no matches.
        if (error && error.code === 1) return resolve([]);
        if (error) return reject(error);
        // Windows grep prints `/`. Write its paths the way the directory walk does,
        // so a note matching by title and text is listed once (2027-01-01).
        resolve(stdout.split('\n').filter(Boolean).map((f) => path.normalize(f)));
      },
    );
  });
}

/** `*.md` → matches names ending in `.md` (the only glob form we use). */
function globMatcher(includeGlobs: string[]): (name: string) => boolean {
  const suffixes = includeGlobs.map((g) => g.replace(/^\*/, '').toLowerCase());
  return (name) => {
    const lower = name.toLowerCase();
    return suffixes.some((suffix) => lower.endsWith(suffix));
  };
}

/** The Node fallback for grep: walk `dir`, skipping dot-directories such as
 * the knowledge repo's `.git`, and read each matching file. */
export async function scanFilesContaining(query: string, dir: string, includeGlobs: string[]): Promise<string[]> {
  const lowerQuery = query.toLowerCase();
  const matches = globMatcher(includeGlobs);
  const out: string[] = [];
  const walk = async (current: string): Promise<void> => {
    const entries = await fsp.readdir(current, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!entry.name.startsWith('.')) await walk(full);
      } else if (entry.isFile() && matches(entry.name)) {
        const text = await fsp.readFile(full, 'utf8').catch(() => '');
        if (text.toLowerCase().includes(lowerQuery)) out.push(full);
      }
    }
  };
  await walk(dir);
  return out;
}

/**
 * Get the first line in a file that matches the query (case-insensitive).
 */
function getFirstMatchingLine(filePath: string, query: string): Promise<string> {
  return new Promise((resolve) => {
    let resolved = false;
    const done = (value: string) => {
      if (resolved) return;
      resolved = true;
      resolve(value);
    };

    const lowerQuery = query.toLowerCase();
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    rl.on('line', (line) => {
      if (line.toLowerCase().includes(lowerQuery)) {
        done(line);
        rl.close();
        stream.destroy();
      }
    });

    rl.on('close', () => done(''));
    rl.on('error', () => {
      done('');
      rl.close();
    });
  });
}

/**
 * Read the sessionId from a turn log's first line (the turn_created event).
 * Returns null for sessionless turns (background tasks, live notes, etc.).
 */
function readTurnSessionId(filePath: string): Promise<string | null> {
  return new Promise((resolve) => {
    let resolved = false;
    const done = (value: string | null) => {
      if (resolved) return;
      resolved = true;
      resolve(value);
    };

    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });

    rl.on('line', (line) => {
      try {
        const parsed = JSON.parse(line);
        done(typeof parsed.sessionId === 'string' && parsed.sessionId ? parsed.sessionId : null);
      } catch {
        done(null);
      }
      rl.close();
      stream.destroy();
    });

    rl.on('close', () => done(null));
    rl.on('error', () => {
      done(null);
      rl.close();
    });
  });
}

/**
 * Pull a human-readable preview out of a matched JSONL line: the first string
 * value anywhere in the event that contains the query. Falls back to the raw
 * line so a match is never silently dropped.
 */
function extractPreview(line: string, lowerQuery: string): string {
  const clean = (s: string) =>
    s.replace(/<attached-files>[\s\S]*?<\/attached-files>/g, '').replace(/\s+/g, ' ').trim().substring(0, 150);
  try {
    const parsed: unknown = JSON.parse(line);
    let found = '';
    const visit = (value: unknown): void => {
      if (found) return;
      if (typeof value === 'string') {
        if (value.toLowerCase().includes(lowerQuery)) found = value;
      } else if (value && typeof value === 'object') {
        for (const v of Object.values(value)) visit(v);
      }
    };
    visit(parsed);
    if (found) return clean(found);
  } catch {
    // fall through to the raw line
  }
  return clean(line);
}

/**
 * Recursively list all searchable knowledge files (.md + spreadsheets) in a directory.
 */
async function listKnowledgeFiles(dir: string, results: string[] = []): Promise<string[]> {
  try {
    const entries = await fsp.readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === '.git') continue;
        await listKnowledgeFiles(fullPath, results);
      } else if (entry.isFile()) {
        const lower = entry.name.toLowerCase();
        if (lower.endsWith('.md') || SPREADSHEET_EXTS.some((ext) => lower.endsWith(ext))) {
          results.push(fullPath);
        }
      }
    }
  } catch {
    // ignore
  }
  return results;
}

/**
 * Read the first N non-empty lines of a file for preview.
 */
async function readFirstLines(filePath: string, n: number): Promise<string> {
  return new Promise((resolve) => {
    const stream = fs.createReadStream(filePath, { encoding: 'utf8' });
    const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
    const lines: string[] = [];

    rl.on('line', (line) => {
      const trimmed = line.trim();
      if (trimmed && !trimmed.startsWith('#')) {
        lines.push(trimmed);
      }
      if (lines.length >= n) {
        rl.close();
        stream.destroy();
      }
    });

    rl.on('close', () => {
      resolve(lines.join(' ').substring(0, 150));
    });

    rl.on('error', () => {
      resolve('');
      rl.close();
    });
  });
}
