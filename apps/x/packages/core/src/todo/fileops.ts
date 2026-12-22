import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import { isTodoDate, splitTodoSource, todoSourceToken, todoTokenSuffix, type TodoBlock, type TodoItem, type TodoLink, type TodoList, type TodoPriority, type TodoReceipt } from '@x/shared/dist/todo.js';
import { randomBytes } from 'crypto';
import { WorkDir } from '../config/config.js';
import { withFileLock } from '../knowledge/file-lock.js';
import { PrefixLogger } from '@x/shared/dist/prefix-logger.js';

const log = new PrefixLogger('Todo:Fileops');

// ---------------------------------------------------------------------------
// One rolling list at ~/.rowboat/todo.md — the file is the whole truth.
// Top-level task lines are items; task lines indented under one are its
// sub-items (one level only). Receipts (agent outcomes) are indented
// "- → …" lines under their line. Completed/dismissed items get archived to
// todo/archive/<YYYY-MM>.md.
//
// A task line ends with metadata tokens, the planner marker, then its id:
//   - [ ] call Sam due:2026-12-22 snooze:2026-12-21 !1 (via rowboat) <!-- id:t8k2m4q9z -->
// Tokens are read only from the end of the line, so "!1" or "due:" inside
// the sentence stays text (2026-12-21, sprint T1). A planner item's source
// (`from:[label](target)`, shared/todo.ts) sits among the tokens, before the
// marker (2026-12-22, sprint T6).
// ---------------------------------------------------------------------------

const TODO_PATH = path.join(WorkDir, 'todo.md');
const ARCHIVE_DIR = path.join(WorkDir, 'todo', 'archive');

/** Workspace-relative path handed to the agent's file tools. */
export const TODO_REL_PATH = 'todo.md';

const ROWBOAT_MENTION_RE = /(^|\s)@rowboat\b/i;
const TASK_LINE_RE = /^- \[( |x|X)\] (.*\S)\s*$/;
const SUB_TASK_LINE_RE = /^\s{2,6}- \[( |x|X)\] (.*\S)\s*$/;
const RECEIPT_LINE_RE = /^\s+- → (.*\S)\s*$/;
const LINK_RE = /\[([^\]]+)\]\(([^)]+)\)/g;
/** Receipt stamped onto a dismissed sub-item so restore can re-nest it. */
const FROM_RE = /^from: (.+)$/;
/** Planner provenance marker — visible in the file, badge in the UI. */
const PROPOSED_RE = /\s*\(via rowboat\)\s*$/i;
const ID_COMMENT_RE = /\s*<!--\s*id:([0-9a-z]+)\s*-->\s*$/i;
const ID_RE = /^t[0-9a-z]{8}$/;
// A day, or a day and a local time (2026-12-22, sprint T5); isTodoDate
// turns away an impossible one, which then stays line text.
const DUE_RE = /\s+due:(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)$/i;
const SNOOZE_RE = /\s+snooze:(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)$/i;
const PRIORITY_RE = /\s+!([123])$/;

/** A fresh item id: `t` + 8 base-36 chars (~2.8e12 values). */
export function newItemId(): string {
    const bytes = randomBytes(8);
    let id = 't';
    for (const b of bytes) id += (b % 36).toString(36);
    return id;
}

export function isItemId(key: string): boolean {
    return ID_RE.test(key);
}

export function normalizeKey(text: string): string {
    return text.replace(/\s+/g, ' ').trim().toLowerCase();
}

/** A sub-item's identity: scoped by its parent so same-named steps under
 * different projects never collide. */
export function subKey(parentText: string, subText: string): string {
    return `${normalizeKey(parentText)} :: ${normalizeKey(subText)}`;
}

export function isDelegated(text: string): boolean {
    return ROWBOAT_MENTION_RE.test(text);
}

// ---------------------------------------------------------------------------
// Parse / serialize
// ---------------------------------------------------------------------------

function parseReceipt(body: string): TodoReceipt {
    let kind: TodoReceipt['kind'] = 'result';
    let rest = body;
    if (/^needs you:\s*/i.test(body)) {
        kind = 'question';
        rest = body.replace(/^needs you:\s*/i, '');
    } else if (/^failed:\s*/i.test(body)) {
        kind = 'error';
        rest = body.replace(/^failed:\s*/i, '');
    }
    const links: TodoLink[] = [];
    const text = rest
        .replace(LINK_RE, (_m, label: string, target: string) => {
            links.push(/^[a-z][a-z0-9+.-]*:\/\//i.test(target) ? { label, url: target } : { label, path: target });
            return '';
        })
        .replace(/\s*—\s*/g, ' — ')
        .replace(/^[\s,—-]+|[\s,—-]+$/g, '')
        .replace(/\s+/g, ' ');
    return { kind, text, links };
}

function serializeReceipt(r: TodoReceipt, indent: string): string {
    // A receipt is exactly one line — embedded newlines (e.g. multi-line
    // provider errors) would leak raw text lines into the file.
    const text = r.text.replace(/\s+/g, ' ').trim();
    // (2026-09-25) parseReceipt lifts links out of every kind, so every kind writes them
    // back — otherwise a question or error's links vanish on the next save.
    const prefix = r.kind === 'question' ? 'needs you: ' : r.kind === 'error' ? 'failed: ' : '';
    const links = r.links.map(l => `[${l.label}](${l.url ?? l.path ?? ''})`).join(', ');
    if (links && text) return `${indent}- → ${prefix}${links} — ${text}`;
    if (links) return `${indent}- → ${prefix}${links}`;
    return `${indent}- → ${prefix}${text}`;
}

type LineMeta = {
    text: string;
    id?: string;
    proposed: boolean;
    due?: string;
    snoozeUntil?: string;
    priority?: TodoPriority;
    source?: TodoLink;
};

/** Split a raw line's text into its sentence and trailing metadata: the id
 * comment, then any order of the planner marker and `due:` / `snooze:` /
 * `!N` tokens. A line that is nothing but tokens stays plain text. */
export function parseLineMeta(raw: string): LineMeta {
    let rest = raw;
    const meta: LineMeta = { text: raw.trim(), proposed: false };
    const id = ID_COMMENT_RE.exec(rest);
    if (id) {
        rest = rest.slice(0, id.index);
        if (ID_RE.test(id[1].toLowerCase())) meta.id = id[1].toLowerCase();
    }
    rest = ' ' + rest.trimEnd();
    for (;;) {
        let m: RegExpExecArray | null;
        if (PROPOSED_RE.test(rest)) {
            rest = rest.replace(PROPOSED_RE, '');
            meta.proposed = true;
        } else if ((m = DUE_RE.exec(rest)) && meta.due === undefined && isTodoDate(m[1].toUpperCase())) {
            meta.due = m[1].toUpperCase();
            rest = rest.slice(0, m.index);
        } else if ((m = SNOOZE_RE.exec(rest)) && meta.snoozeUntil === undefined && isTodoDate(m[1].toUpperCase())) {
            meta.snoozeUntil = m[1].toUpperCase();
            rest = rest.slice(0, m.index);
        } else if ((m = PRIORITY_RE.exec(rest)) && meta.priority === undefined) {
            meta.priority = Number(m[1]) as TodoPriority;
            rest = rest.slice(0, m.index);
        } else if (meta.source === undefined && splitTodoSource(rest.trim()).source) {
            const split = splitTodoSource(rest.trim());
            meta.source = split.source;
            rest = ' ' + split.text;
        } else break;
    }
    const text = rest.trim();
    if (!text) return { text: raw.replace(ID_COMMENT_RE, '').trim() || raw.trim(), id: meta.id, proposed: false };
    return { ...meta, text };
}

function newItem(meta: LineMeta, checked: boolean, legacyKey: string): TodoItem {
    const item: TodoItem = {
        key: meta.id ?? legacyKey,
        text: meta.text,
        checked,
        delegated: isDelegated(meta.text),
        receipts: [],
        children: [],
    };
    if (meta.proposed) item.proposed = true;
    if (meta.due) item.due = meta.due;
    if (meta.snoozeUntil) item.snoozeUntil = meta.snoozeUntil;
    if (meta.priority) item.priority = meta.priority;
    if (meta.source) item.source = meta.source;
    return item;
}

export function parseTodoFile(markdown: string): TodoList {
    const blocks: TodoBlock[] = [];
    // Receipts and sub-items attach to the immediately preceding line's
    // item; any other line breaks the block.
    let parent: TodoItem | null = null;
    let current: TodoItem | null = null;

    for (const line of markdown.split('\n')) {
        const receipt = RECEIPT_LINE_RE.exec(line);
        if (receipt && current) {
            current.receipts.push(parseReceipt(receipt[1]));
            continue;
        }
        const task = TASK_LINE_RE.exec(line);
        if (task) {
            const meta = parseLineMeta(task[2]);
            const item = newItem(meta, task[1].toLowerCase() === 'x', normalizeKey(meta.text));
            blocks.push({ kind: 'item', item });
            parent = item;
            current = item;
            continue;
        }
        const sub = SUB_TASK_LINE_RE.exec(line);
        if (sub && parent) {
            const meta = parseLineMeta(sub[2]);
            const child = newItem(meta, sub[1].toLowerCase() === 'x', subKey(parent.text, meta.text));
            parent.children.push(child);
            current = child;
            continue;
        }
        blocks.push({ kind: 'raw', text: line });
        parent = null;
        current = null;
    }
    // Drop trailing empty raw lines beyond one — keeps repeated saves from
    // growing the file.
    while (blocks.length > 1) {
        const last = blocks[blocks.length - 1];
        const prev = blocks[blocks.length - 2];
        if (last.kind === 'raw' && last.text.trim() === '' && prev.kind === 'raw' && prev.text.trim() === '') {
            blocks.pop();
        } else break;
    }
    return { blocks };
}

/** Everything after the sentence: tokens, planner marker, id comment. */
function lineSuffix(i: TodoItem): string {
    let s = todoTokenSuffix(i);
    if (i.source) s += todoSourceToken(i.source);
    if (i.proposed) s += ' (via rowboat)';
    if (ID_RE.test(i.key)) s += ` <!-- id:${i.key} -->`;
    return s;
}

function serializeItem(item: TodoItem): string[] {
    const mark = lineSuffix;
    const out = [
        `- [${item.checked ? 'x' : ' '}] ${item.text.trim()}${mark(item)}`,
        ...item.receipts.map(r => serializeReceipt(r, '  ')),
    ];
    for (const child of item.children) {
        out.push(`  - [${child.checked ? 'x' : ' '}] ${child.text.trim()}${mark(child)}`);
        out.push(...child.receipts.map(r => serializeReceipt(r, '    ')));
    }
    return out;
}

export function serializeTodoFile(list: TodoList): string {
    const out: string[] = [];
    for (const block of list.blocks) {
        if (block.kind === 'raw') out.push(block.text);
        else out.push(...serializeItem(block.item));
    }
    let md = out.join('\n');
    if (!md.endsWith('\n')) md += '\n';
    return md;
}

// ---------------------------------------------------------------------------
// Walking & key resolution
// ---------------------------------------------------------------------------

export type FoundItem = { item: TodoItem; parent: TodoItem | null };

function* walkItems(list: TodoList): Generator<FoundItem> {
    for (const block of list.blocks) {
        if (block.kind !== 'item') continue;
        yield { item: block.item, parent: null };
        for (const child of block.item.children) {
            yield { item: child, parent: block.item };
        }
    }
}

/** The key an item had before ids: its normalized (scoped) text. */
function textKey(found: FoundItem): string {
    return found.parent ? subKey(found.parent.text, found.item.text) : normalizeKey(found.item.text);
}

/** An item whose text key was replaced by a fresh id — the session index
 * moves its thread over (session-index.ts migrateSessionKeys). */
export type KeyMigration = { from: string; to: string };

/**
 * Give every item without an id (or with a duplicate one, from a copied
 * line) a fresh id, and refresh derived fields. Returns the text keys that
 * were replaced. Archive files never go through this: their pre-id items
 * keep their text keys, which restore and delete guard on.
 */
export function ensureIds(list: TodoList): KeyMigration[] {
    const seen = new Set<string>();
    const migrated: KeyMigration[] = [];
    for (const found of walkItems(list)) {
        const { item } = found;
        item.delegated = isDelegated(item.text);
        if (found.parent) item.children = [];
        if (ID_RE.test(item.key) && !seen.has(item.key)) {
            seen.add(item.key);
            continue;
        }
        const from = ID_RE.test(item.key) ? textKey(found) : item.key;
        let id = newItemId();
        while (seen.has(id)) id = newItemId();
        seen.add(id);
        item.key = id;
        migrated.push({ from, to: id });
    }
    return migrated;
}

/**
 * Find by key. An id matches exactly. A text key — what the item agent's
 * todo-report tool sends, and every key from before ids — matches the
 * item's normalized (scoped) text; a bare text that misses at the top
 * level falls back to a unique sub-item text match, so an agent reporting
 * without parent context still lands when unambiguous.
 */
function resolveLocked(list: TodoList, key: string): FoundItem | null {
    const norm = normalizeKey(key);
    for (const found of walkItems(list)) {
        if (found.item.key === norm) return found;
    }
    for (const found of walkItems(list)) {
        if (textKey(found) === norm) return found;
    }
    if (!norm.includes(' :: ')) {
        const matches = [...walkItems(list)].filter(
            f => f.parent && normalizeKey(f.item.text) === norm,
        );
        if (matches.length === 1) return matches[0];
    }
    return null;
}

// ---------------------------------------------------------------------------
// First-run seed — the tutorial is real data in the real file.
// ---------------------------------------------------------------------------

const SEED = `- [ ] Add your first to-do — just type below
- [ ] @rowboat introduce yourself — what can you do here?
- [ ] Dismiss anything you don't want — hover a row and hit ✕ (it lands in Done & dismissed below, restorable)
`;

function ensureDirs(): void {
    if (!fsSync.existsSync(ARCHIVE_DIR)) fsSync.mkdirSync(ARCHIVE_DIR, { recursive: true });
}

async function readRaw(): Promise<string> {
    try {
        return await fs.readFile(TODO_PATH, 'utf-8');
    } catch {
        return '';
    }
}

/** What this process last wrote to todo.md, newest last — so the file
 * watcher can tell its own writes from a hand edit (2026-12-21, sprint T2). */
const recentWrites: string[] = [];

/** True when `markdown` is one of the last few things core wrote. */
export function isOwnTodoWrite(markdown: string): boolean {
    return recentWrites.includes(markdown);
}

export const TODO_FILE_PATH = TODO_PATH;

async function writeRaw(markdown: string): Promise<void> {
    ensureDirs();
    recentWrites.push(markdown);
    if (recentWrites.length > 8) recentWrites.shift();
    await fs.writeFile(TODO_PATH, markdown, 'utf-8');
}

function withTodoLock<T>(fn: () => Promise<T>): Promise<T> {
    return withFileLock(TODO_PATH, fn);
}

/**
 * Parse todo.md with every item holding an id. When any line was missing
 * one, the ids are written to disk at once — an id that exists only in
 * memory would change on the next read — and the session index follows.
 * Call under the todo lock.
 */
async function readListLocked(): Promise<TodoList> {
    const list = parseTodoFile(await readRaw());
    const migrated = ensureIds(list);
    if (migrated.length > 0) {
        await writeRaw(serializeTodoFile(list));
        await migrateSessions(migrated);
    }
    return list;
}

async function migrateSessions(migrated: KeyMigration[]): Promise<void> {
    if (migrated.length === 0) return;
    // Lazy import: session-index imports normalizeKey from this module.
    const { migrateSessionKeys } = await import('./session-index.js');
    await migrateSessionKeys(migrated).catch((err: unknown) => {
        log.log(`session index migration failed: ${err instanceof Error ? err.message : String(err)}`);
    });
}

// ---------------------------------------------------------------------------
// Reads & writes (all mutations run under the file lock)
// ---------------------------------------------------------------------------

/** Read the list, seeding the tutorial content on first run. */
export async function readTodo(): Promise<TodoList> {
    return withTodoLock(async () => {
        if (!fsSync.existsSync(TODO_PATH)) {
            log.log('first run — seeding todo.md');
            await writeRaw(SEED);
        }
        return readListLocked();
    });
}

const receiptId = (r: TodoReceipt) => serializeReceipt(r, '');

/** Add an item at the end of the list, before the file's trailing blank
 * lines. Pushed after them, every added or restored item landed with a
 * blank line above it (2026-12-22, a T1 bug found while building T3). */
function appendItemBlock(list: TodoList, item: TodoItem): void {
    let at = list.blocks.length;
    while (at > 0) {
        const prev = list.blocks[at - 1];
        if (prev.kind !== 'raw' || prev.text.trim() !== '') break;
        at--;
    }
    list.blocks.splice(at, 0, { kind: 'item', item });
}

/** A new item from typed text; trailing tokens become its fields. */
function itemFromText(text: string): TodoItem {
    const meta = parseLineMeta(text.replace(/\s+/g, ' ').trim());
    const item = newItem({ ...meta, id: undefined }, false, '');
    item.key = newItemId();
    return item;
}

/** Append one task line to the end of the list. `links` (attachments) go
 * after the sentence, before the tokens, so a typed `due:` still counts. */
export async function addItem(text: string, opts?: { proposed?: boolean; links?: TodoLink[] }): Promise<TodoItem> {
    const item = itemFromText(text);
    if (opts?.links && opts.links.length > 0) item.text = `${item.text} ${linksToText(opts.links)}`;
    if (opts?.proposed) item.proposed = true;
    await withTodoLock(async () => {
        const list = await readListLocked();
        appendItemBlock(list, item);
        await writeRaw(serializeTodoFile(list));
    });
    return item;
}

/** Add a sub-item under an existing top-level item. */
export async function addSubItem(parentKey: string, text: string): Promise<TodoItem | null> {
    const norm = normalizeKey(parentKey);
    return withTodoLock(async () => {
        const list = await readListLocked();
        // An id, or (from the todo-add tool) the parent's line text.
        const found = resolveLocked(list, norm);
        for (const block of list.blocks) {
            if (block.kind !== 'item' || block.item !== found?.item) continue;
            const child = itemFromText(text);
            block.item.children.push(child);
            await writeRaw(serializeTodoFile(list));
            return child;
        }
        return null;
    });
}

export async function getItem(key: string): Promise<TodoItem | null> {
    return (await findItem(key))?.item ?? null;
}

/** Find an item (top-level or sub) with its parent context. */
export async function findItem(key: string): Promise<FoundItem | null> {
    const list = await readTodo();
    return resolveLocked(list, key);
}

/**
 * Attach a receipt under the item and optionally check its box. Returns
 * false when the line no longer exists — the user deleted or rewrote it
 * mid-run, which means dismiss: the receipt is dropped.
 */
export async function attachReceipt(
    key: string,
    receipt: TodoReceipt,
    opts?: { check?: boolean },
): Promise<boolean> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        if (!found) {
            log.log(`receipt dropped — item vanished: "${normalizeKey(key)}"`);
            return false;
        }
        const have = new Set(found.item.receipts.map(receiptId));
        if (!have.has(receiptId(receipt))) found.item.receipts.push(receipt);
        // A parent's done means the whole block is done — its steps included.
        if (opts?.check) {
            found.item.checked = true;
            if (!found.parent) for (const child of found.item.children) child.checked = true;
        }
        await writeRaw(serializeTodoFile(list));
        return true;
    });
}

/** Set an item's checkbox. Deliberately touches ONLY this line — the
 * parent↔steps cascade lives in the UI toggle and in attachReceipt's
 * parent-done check, so a comment reopening a done parent never silently
 * reopens its finished steps. Returns false when the line no longer
 * exists. */
export async function setChecked(key: string, checked: boolean): Promise<boolean> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        if (!found) return false;
        if (found.item.checked !== checked) {
            found.item.checked = checked;
            await writeRaw(serializeTodoFile(list));
        }
        return true;
    });
}

// ---------------------------------------------------------------------------
// Targeted edits from the renderer, one item at a time by id (2026-12-21,
// sprint T2). They replaced saveTodo, which took the whole list on every
// committed edit: each reads, changes one item and writes under
// the lock, so a receipt the agent lands meanwhile is never overwritten.
// ---------------------------------------------------------------------------

export type TodoPatch = {
    /** New line text. Tokens at its end set due/snooze/priority, and a
     * token missing from it clears that field — the inline edit sends
     * the tokens as text. */
    text?: string;
    due?: string | null;
    snoozeUntil?: string | null;
    priority?: TodoPriority | null;
};

/** Change one item's text and/or metadata. Returns the item, or null when
 * it no longer exists. Throws on a malformed date. */
export async function updateItem(key: string, patch: TodoPatch): Promise<TodoItem | null> {
    for (const field of ['due', 'snoozeUntil'] as const) {
        const v = patch[field];
        if (typeof v === 'string' && !isTodoDate(v)) throw new Error(`${field} must be YYYY-MM-DD or YYYY-MM-DDTHH:mm`);
    }
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        if (!found) return null;
        const { item } = found;
        if (patch.text !== undefined) {
            const meta = parseLineMeta(patch.text.replace(/\s+/g, ' ').trim());
            if (!meta.text) throw new Error('text is empty — remove the item instead');
            item.text = meta.text;
            item.delegated = isDelegated(meta.text);
            item.due = meta.due;
            item.snoozeUntil = meta.snoozeUntil;
            item.priority = meta.priority;
            // The edit draft never shows the source, so a rename keeps it;
            // a typed token replaces it.
            if (meta.source) item.source = meta.source;
        }
        if (patch.due !== undefined) item.due = patch.due ?? undefined;
        if (patch.snoozeUntil !== undefined) item.snoozeUntil = patch.snoozeUntil ?? undefined;
        if (patch.priority !== undefined) item.priority = patch.priority ?? undefined;
        for (const field of ['due', 'snoozeUntil', 'priority'] as const) {
            if (item[field] === undefined) delete item[field];
        }
        await writeRaw(serializeTodoFile(list));
        return item;
    });
}

/** Check or uncheck an item. A top-level item carries its steps both ways,
 * as the list's checkbox always has. (setChecked, for the agent, touches
 * only the one line.) */
export async function toggleItem(key: string, checked: boolean): Promise<TodoItem | null> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        if (!found) return null;
        found.item.checked = checked;
        if (!found.parent) for (const child of found.item.children) child.checked = checked;
        await writeRaw(serializeTodoFile(list));
        return found.item;
    });
}

/** Delete one line outright (clearing its text in the list). Dismiss is
 * the archive-first way out; this mirrors the old save, which dropped the
 * line. A parent goes with its steps. */
export async function removeItem(key: string): Promise<boolean> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        if (!found) return false;
        if (found.parent) {
            found.parent.children = found.parent.children.filter(c => c !== found.item);
        } else {
            list.blocks = list.blocks.filter(b => !(b.kind === 'item' && b.item === found.item));
        }
        await writeRaw(serializeTodoFile(list));
        return true;
    });
}

/**
 * Move an item next to another: `before` or `after` `targetKey`. Top-level
 * items move among top-level items, keeping the raw lines (headings,
 * notes) where they are. A step moves among steps, into another parent
 * when the target is there, or out to the top level when the target is a
 * top-level item. A parent never becomes a step (steps are one level).
 */
export async function moveItem(key: string, targetKey: string, position: 'before' | 'after'): Promise<boolean> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, key);
        const target = resolveLocked(list, targetKey);
        if (!found || !target || found.item === target.item) return false;
        if (!found.parent && target.parent) return false;
        if (target.parent === found.item) return false;

        // Take the item out.
        if (found.parent) {
            found.parent.children = found.parent.children.filter(c => c !== found.item);
        } else {
            list.blocks = list.blocks.filter(b => !(b.kind === 'item' && b.item === found.item));
        }
        // Put it back beside the target.
        if (target.parent) {
            const siblings = target.parent.children;
            const at = siblings.indexOf(target.item);
            siblings.splice(position === 'before' ? at : at + 1, 0, found.item);
        } else {
            const at = list.blocks.findIndex(b => b.kind === 'item' && b.item === target.item);
            list.blocks.splice(position === 'before' ? at : at + 1, 0, { kind: 'item', item: found.item });
        }
        await writeRaw(serializeTodoFile(list));
        return true;
    });
}

// ---------------------------------------------------------------------------
// Attachments — files given to a to-do at creation. Copied into the
// workspace so the links on the item's line survive the source moving;
// the agent reads them like any workspace file.
// ---------------------------------------------------------------------------

const ATTACHMENTS_DIR = path.join(WorkDir, 'todo', 'attachments');

/** Copy files into todo/attachments and return links for the item's line. */
export async function importTodoAttachments(
    files: { path: string; name: string }[],
): Promise<TodoLink[]> {
    if (files.length === 0) return [];
    if (!fsSync.existsSync(ATTACHMENTS_DIR)) fsSync.mkdirSync(ATTACHMENTS_DIR, { recursive: true });
    const links: TodoLink[] = [];
    for (const file of files) {
        const base = file.name.replace(/[^\w.\- ]+/g, '_') || 'attachment';
        let target = path.join(ATTACHMENTS_DIR, base);
        for (let n = 1; fsSync.existsSync(target); n++) {
            const ext = path.extname(base);
            target = path.join(ATTACHMENTS_DIR, `${path.basename(base, ext)}-${n}${ext}`);
        }
        try {
            await fs.copyFile(file.path, target);
            links.push({ label: file.name, path: `todo/attachments/${path.basename(target)}` });
        } catch (err) {
            log.log(`attachment copy failed for ${file.path}: ${err instanceof Error ? err.message : String(err)}`);
        }
    }
    return links;
}

/** Serialize links for inclusion in an item's line text. */
export function linksToText(links: TodoLink[]): string {
    return links.map(l => `[${l.label}](${l.url ?? l.path ?? ''})`).join(' ');
}

// ---------------------------------------------------------------------------
// Archive
// ---------------------------------------------------------------------------

function archivePath(now: Date): string {
    const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
    return path.join(ARCHIVE_DIR, `${month}.md`);
}

function localDateStr(d: Date): string {
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${d.getFullYear()}-${m}-${day}`;
}

async function appendToArchive(items: TodoItem[], now: Date): Promise<void> {
    ensureDirs();
    const target = archivePath(now);
    const existing = await fs.readFile(target, 'utf-8').catch(() => '');
    const stamp = `\n## ${localDateStr(now)}\n\n`;
    const body = items.map(i => serializeItem(i).join('\n')).join('\n') + '\n';
    await fs.writeFile(target, existing + stamp + body, 'utf-8');
}

/** Move checked TOP-LEVEL items (children and receipts intact) into the
 * monthly archive. Checked sub-items of an open parent stay — they are the
 * parent's progress record until the parent itself clears. */
export async function clearCompleted(now: Date = new Date()): Promise<number> {
    return withTodoLock(async () => {
        const list = await readListLocked();
        const kept: TodoBlock[] = [];
        const archived: TodoItem[] = [];
        for (const block of list.blocks) {
            if (block.kind === 'item' && block.item.checked) archived.push(block.item);
            else kept.push(block);
        }
        if (archived.length === 0) return 0;

        await appendToArchive(archived, now);
        await writeRaw(serializeTodoFile({ blocks: kept }));
        log.log(`archived ${archived.length} item(s) → ${path.basename(archivePath(now))}`);
        return archived.length;
    });
}

/**
 * Dismiss = move to the monthly archive, not delete. A parent takes its
 * whole block (children included); a sub-item is archived standalone with a
 * "from: <parent>" receipt so restore can re-nest it. Everything stays
 * restorable; nothing typed into the list is ever lost from disk.
 */
export async function dismissItem(key: string, now: Date = new Date()): Promise<boolean> {
    const norm = normalizeKey(key);
    return withTodoLock(async () => {
        const list = await readListLocked();
        const found = resolveLocked(list, norm);
        if (!found) return false;

        if (found.parent) {
            found.parent.children = found.parent.children.filter(c => c !== found.item);
            const standalone: TodoItem = {
                ...found.item,
                receipts: [...found.item.receipts, { kind: 'result', text: `from: ${found.parent.text}`, links: [] }],
                children: [],
            };
            await appendToArchive([standalone], now);
        } else {
            const idx = list.blocks.findIndex(b => b.kind === 'item' && b.item === found.item);
            if (idx === -1) return false;
            list.blocks.splice(idx, 1);
            await appendToArchive([found.item], now);
        }
        await writeRaw(serializeTodoFile(list));
        log.log(`dismissed "${norm}" → ${path.basename(archivePath(now))}`);
        return true;
    });
}

export type ArchivedTodo = {
    /** YYYY-MM — which archive file. */
    month: string;
    /** Block index inside that file — the restore handle. */
    blockIndex: number;
    /** YYYY-MM-DD stamp the item was archived under, when present. */
    date: string | null;
    item: TodoItem;
};

const ARCHIVE_DATE_RE = /^## (\d{4}-\d{2}-\d{2})\s*$/;

/** Pure helper: archive-file markdown → items with their date stamps. */
export function parseArchive(month: string, markdown: string): ArchivedTodo[] {
    const out: ArchivedTodo[] = [];
    let date: string | null = null;
    const blocks = parseTodoFile(markdown).blocks;
    for (let i = 0; i < blocks.length; i++) {
        const block = blocks[i];
        if (block.kind === 'raw') {
            const m = ARCHIVE_DATE_RE.exec(block.text);
            if (m) date = m[1];
            continue;
        }
        out.push({ month, blockIndex: i, date, item: block.item });
    }
    return out;
}

function monthStr(d: Date): string {
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
}

/** Recent archived items (this month + last), newest first. */
export async function listArchived(limit = 30, now: Date = new Date()): Promise<ArchivedTodo[]> {
    const prev = new Date(now.getFullYear(), now.getMonth() - 1, 1);
    const months = [monthStr(now), monthStr(prev)];
    const out: ArchivedTodo[] = [];
    for (const month of months) {
        const raw = await fs.readFile(path.join(ARCHIVE_DIR, `${month}.md`), 'utf-8').catch(() => '');
        // 2026-11-13: reverse each append-only month independently so the
        // previous month never jumps ahead of current-month entries.
        if (raw) out.push(...parseArchive(month, raw).reverse());
    }
    return out.slice(0, limit);
}

/** Permanently remove an archived item. The one true delete in the system —
 * only reachable from the archive, so the list itself stays loss-proof. */
export async function deleteArchived(month: string, blockIndex: number, key: string): Promise<boolean> {
    if (!/^\d{4}-\d{2}$/.test(month)) return false;
    const norm = normalizeKey(key);
    return withTodoLock(async () => {
        const target = path.join(ARCHIVE_DIR, `${month}.md`);
        const raw = await fs.readFile(target, 'utf-8').catch(() => '');
        if (!raw) return false;
        const blocks = parseTodoFile(raw).blocks;
        const block = blocks[blockIndex];
        if (!block || block.kind !== 'item' || block.item.key !== norm) return false;
        blocks.splice(blockIndex, 1);
        await fs.writeFile(target, serializeTodoFile({ blocks }), 'utf-8');
        log.log(`deleted "${norm}" from archive ${month}`);
        return true;
    });
}

/**
 * Bring an archived item back onto the list, unchecked (restoring means
 * "this is active again"). A "from: <parent>" stamp re-nests the item under
 * its parent when that parent still exists; otherwise it lands top-level.
 * The handle is (month, blockIndex) from listArchived; `key` guards against
 * the file having changed since.
 */
export async function restoreItem(month: string, blockIndex: number, key: string): Promise<boolean> {
    if (!/^\d{4}-\d{2}$/.test(month)) return false;
    const norm = normalizeKey(key);
    return withTodoLock(async () => {
        const target = path.join(ARCHIVE_DIR, `${month}.md`);
        const raw = await fs.readFile(target, 'utf-8').catch(() => '');
        if (!raw) return false;
        const blocks = parseTodoFile(raw).blocks;
        const block = blocks[blockIndex];
        if (!block || block.kind !== 'item' || block.item.key !== norm) return false;
        blocks.splice(blockIndex, 1);

        const list = await readListLocked();
        const fromIdx = block.item.receipts.findIndex(r => FROM_RE.test(r.text));
        const parentText = fromIdx >= 0 ? FROM_RE.exec(block.item.receipts[fromIdx].text)![1] : null;
        const restored: TodoItem = { ...block.item, checked: false };
        if (fromIdx >= 0) restored.receipts = restored.receipts.filter((_r, i) => i !== fromIdx);

        const parent = parentText
            ? list.blocks.find(
                  (b): b is Extract<TodoBlock, { kind: 'item' }> =>
                      b.kind === 'item' && normalizeKey(b.item.text) === normalizeKey(parentText),
              )
            : undefined;
        // A pre-id archive item takes its old text key back, so ensureIds
        // below moves its thread onto the id it gets.
        if (!isItemId(restored.key)) {
            restored.key = parent ? subKey(parent.item.text, restored.text) : normalizeKey(restored.text);
        }
        if (parent) {
            restored.children = [];
            parent.item.children.push(restored);
        } else {
            appendItemBlock(list, restored);
        }
        // A pre-id archive item gets its id here, and keeps its thread.
        const migrated = ensureIds(list);
        // 2026-11-13: preserve the archive until the active copy is saved.
        // A cleanup failure can leave a duplicate; it must not lose the item.
        await writeRaw(serializeTodoFile(list));
        await migrateSessions(migrated);
        await fs.writeFile(target, serializeTodoFile({ blocks }), 'utf-8');
        log.log(`restored "${norm}" from ${month}`);
        return true;
    });
}
