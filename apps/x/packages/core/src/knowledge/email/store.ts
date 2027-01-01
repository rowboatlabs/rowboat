import fs from 'fs';
import path from 'path';
import { NodeHtmlMarkdown } from 'node-html-markdown';
import { WorkDir } from '../../config/config.js';
import { createEvent } from '../../events/producer.js';
import { recordImportanceCorrection } from '../email_importance_feedback.js';
import { recordCategoryCorrection } from '../email_category_feedback.js';
import { notifyIfEnabled } from '../../application/notification/notifier.js';
import { readSnoozes, snoozeState } from './snooze.js';
import { isThreadMuted, readMutes } from './mute.js';
import { readReminders, reminderState, settleReminders, type ReminderState } from './reminders.js';
import { threadVipEntry } from '@x/shared/dist/email-vip.js';
import { listVips } from './vip.js';
import { threadSplitId } from '@x/shared/dist/email-splits.js';
import { listSplits } from './splits.js';

// Provider-independent email store: the snapshot cache (inbox_lists/), the
// search index (search_index/), the markdown mirror directory (gmail_sync/ —
// kept under its historical name because the knowledge-graph builder, the
// draft-emails skill, and every stored savedPath reference it; it is the
// generic email artifact dir for ALL providers), and the pure helpers shared
// by the Gmail and Outlook sync backends.

export type EmailCategory = string;

/** The markdown mirror + attachments dir shared by all email providers. */
export const SYNC_DIR = path.join(WorkDir, 'gmail_sync');
const LEGACY_CACHE_DIR = path.join(SYNC_DIR, 'cache');
export const CACHE_DIR = path.join(WorkDir, 'inbox_lists');
// Local index of full-text search results. Kept separate from inbox_lists/ so it
// never leaks non-inbox threads into the inbox view. Grows as you search; we
// don't prune it (the user wants a durable local index).
export const SEARCH_CACHE_DIR = path.join(WorkDir, 'search_index');

(function migrateLegacyCacheDir() {
    try {
        if (fs.existsSync(LEGACY_CACHE_DIR) && !fs.existsSync(CACHE_DIR)) {
            fs.renameSync(LEGACY_CACHE_DIR, CACHE_DIR);
            console.log(`[Email store] Migrated cache from ${LEGACY_CACHE_DIR} → ${CACHE_DIR}`);
        }
    } catch (err) {
        console.warn('[Email store] Cache directory migration failed:', err);
    }
})();

const MAX_THREADS_IN_DIGEST = 10;
const nhm = new NodeHtmlMarkdown();

// Bump whenever snapshot-building logic changes in a way that should invalidate
// previously cached snapshots (e.g. attachment / recipient parsing fixes). The
// short-circuit in the sync backends only reuses a cache whose version matches,
// so stale entries are transparently rebuilt on the next sync.
export const SNAPSHOT_PARSER_VERSION = 3;

export type EmailProviderTag = 'gmail' | 'outlook';

export interface EmailThreadSnapshot {
    threadId: string;
    threadUrl: string;
    summary?: string;
    subject?: string;
    from?: string;
    to?: string;
    date?: string;
    latest_email?: string;
    past_summary?: string;
    /**
     * Provider-supplied plain-text preview of the latest message (Gmail's
     * `snippet`, Graph's `bodyPreview`) — what the native clients show in
     * their list rows. Unlike latest_email (markdown), it never leads with
     * table scaffolding from HTML→markdown conversion.
     */
    preview?: string;
    unread?: boolean;
    importance?: 'important' | 'other';
    /** 'user' when the user explicitly set importance in the UI — sticky; re-classification never overrides it. */
    importanceSource?: 'user';
    /** What kind of email this is (chip in the inbox UI, context for the knowledge pipeline). */
    category?: EmailCategory;
    /** 'user' when the user explicitly picked the category in the UI — sticky; re-classification never overrides it. */
    categorySource?: 'user';
    /** Knowledge-graph admission verdict, stamped into the gmail_sync markdown frontmatter. */
    knowledge?: 'extract' | 'skip';
    /** 2027-01-01, background pause: retry a full classification on resume, including drafts. */
    classificationPending?: boolean;
    draft_response?: string;
    gmail_draft?: string;
    /** Provider-side draft id, present on entries from listDraftThreads. */
    draftId?: string;
    /** ISO wake time, set only on entries from listSnoozedThreads. */
    snoozedUntil?: string;
    /** ISO time a snooze ended, set on inbox entries it floated to the top. */
    snoozeWokeAt?: string;
    /** Set on inbox entries from a VIP sender (vip.ts): always in Important. */
    vip?: boolean;
    /** Set on threads the user muted (mute.ts), wherever they are read from. */
    muted?: boolean;
    /** ISO time a follow-up reminder is set for, while it waits (reminders.ts). */
    reminderAt?: string;
    /** ISO time a reminder came due with no reply: the thread is back on top of Important. */
    reminderDueAt?: string;
    messages: Array<{
        id?: string;
        from?: string;
        to?: string;
        cc?: string;
        date?: string;
        subject?: string;
        body?: string;
        bodyHtml?: string;
        unread?: boolean;
        bodyHeight?: number;
        attachments?: Array<{
            filename: string;
            mimeType?: string;
            sizeBytes?: number;
            savedPath: string;
            messageId?: string;
            attachmentId?: string;
        }>;
        messageIdHeader?: string;
        /** Raw List-Unsubscribe / List-Unsubscribe-Post (shared email-unsubscribe). */
        listUnsubscribe?: string;
        listUnsubscribePost?: string;
        isDraft?: boolean;
        /**
         * The draft's own stored In-Reply-To / References headers. Only set
         * on draft messages — the composer reuses them on send since the
         * Drafts pseudo-thread has no other messages to rebuild the reply
         * chain from. (Gmail only; the Outlook send path threads server-side.)
         */
        inReplyToHeader?: string;
        referencesHeader?: string;
    }>;
}

export interface SnapshotCacheEntry {
    /** Gmail historyId, or the Outlook change-fingerprint — an opaque freshness token. */
    historyId: string;
    fetchedAt: string;
    parserVersion?: number;
    /** Which provider wrote this entry. Absent = legacy Gmail entry. */
    provider?: EmailProviderTag;
    snapshot: EmailThreadSnapshot;
}

export function cachePath(threadId: string): string {
    return path.join(CACHE_DIR, `${encodeURIComponent(threadId)}.json`);
}

export function readCachedSnapshot(threadId: string): SnapshotCacheEntry | null {
    try {
        const raw = fs.readFileSync(cachePath(threadId), 'utf-8');
        return JSON.parse(raw) as SnapshotCacheEntry;
    } catch {
        return null;
    }
}

export function writeCachedSnapshot(
    threadId: string,
    historyId: string,
    snapshot: EmailThreadSnapshot,
    provider: EmailProviderTag,
): void {
    try {
        if (!fs.existsSync(CACHE_DIR)) fs.mkdirSync(CACHE_DIR, { recursive: true });
        const entry: SnapshotCacheEntry = {
            historyId,
            fetchedAt: new Date().toISOString(),
            parserVersion: SNAPSHOT_PARSER_VERSION,
            provider,
            snapshot,
        };
        fs.writeFileSync(cachePath(threadId), JSON.stringify(entry), 'utf-8');
    } catch (err) {
        console.warn(`[Email cache] write failed for ${threadId}:`, err);
    }
}

// 2027-01-01, background pause: an inbox thread is already visible while
// resumed classification runs. Merge into the latest cache entry so a draft,
// a user correction or an archive made in the meantime wins.
export function saveSnapshotClassification(entry: SnapshotCacheEntry): EmailThreadSnapshot | null {
    const result = entry.snapshot;
    const latest = readCachedSnapshot(result.threadId);
    if (!latest || latest.historyId !== entry.historyId || latest.provider !== entry.provider) return null;
    const { snapshot } = latest;
    if (snapshot.importanceSource !== 'user') snapshot.importance = result.importance;
    if (snapshot.categorySource !== 'user') snapshot.category = result.category;
    snapshot.knowledge = result.knowledge;
    if (result.summary) snapshot.summary = result.summary;
    if (result.draft_response && !snapshot.gmail_draft) snapshot.draft_response = result.draft_response;
    delete snapshot.classificationPending;
    writeCachedSnapshot(snapshot.threadId, latest.historyId, snapshot, latest.provider ?? 'gmail');
    return snapshot;
}

// 2027-01-01, background pause: both sync loops interpret an empty cache
// as a reconnect. If pruning removed every thread, repeating full sync on
// each tick would keep spending the budget on the first archived threads.
// purgeEmailCaches removes this marker on a real disconnect.
export function markPrunedInbox(): void {
    if (fs.readdirSync(CACHE_DIR).length === 0) {
        fs.writeFileSync(path.join(CACHE_DIR, '.pruned'), '');
    }
}

export function deleteCachedSnapshot(threadId: string): void {
    try {
        fs.rmSync(cachePath(threadId), { force: true });
    } catch (err) {
        console.warn(`[Email cache] delete failed for ${threadId}:`, err);
    }
}

// Local search index — same on-disk shape as the inbox cache, separate dir.
function searchCachePath(threadId: string): string {
    return path.join(SEARCH_CACHE_DIR, `${encodeURIComponent(threadId)}.json`);
}

export function readSearchSnapshot(threadId: string): SnapshotCacheEntry | null {
    try {
        const raw = fs.readFileSync(searchCachePath(threadId), 'utf-8');
        return JSON.parse(raw) as SnapshotCacheEntry;
    } catch {
        return null;
    }
}

export function writeSearchSnapshot(
    threadId: string,
    historyId: string,
    snapshot: EmailThreadSnapshot,
    provider: EmailProviderTag,
): void {
    try {
        if (!fs.existsSync(SEARCH_CACHE_DIR)) fs.mkdirSync(SEARCH_CACHE_DIR, { recursive: true });
        const entry: SnapshotCacheEntry = {
            historyId,
            fetchedAt: new Date().toISOString(),
            parserVersion: SNAPSHOT_PARSER_VERSION,
            provider,
            snapshot,
        };
        fs.writeFileSync(searchCachePath(threadId), JSON.stringify(entry), 'utf-8');
    } catch (err) {
        console.warn(`[Email search index] write failed for ${threadId}:`, err);
    }
}

/**
 * User explicitly flips a thread's importance in the UI. Two effects:
 *  1. The verdict is applied to the cached snapshot and marked sticky
 *     (importanceSource: 'user') so re-classification never overrides it.
 *  2. The disagreement is recorded as a correction the classifier learns from
 *     (few-shot + distilled rules) for FUTURE threads.
 */
export function setThreadImportance(
    threadId: string,
    importance: 'important' | 'other',
): { success: boolean; previous?: 'important' | 'other'; error?: string } {
    const cached = readCachedSnapshot(threadId);
    if (!cached) {
        return { success: false, error: `No inbox entry found for thread ${threadId}` };
    }
    const previous = cached.snapshot.importance === 'other' ? 'other' as const : 'important' as const;
    cached.snapshot.importance = importance;
    cached.snapshot.importanceSource = 'user';
    try {
        fs.writeFileSync(cachePath(threadId), JSON.stringify(cached), 'utf-8');
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
    recordImportanceCorrection({
        threadId,
        subject: cached.snapshot.subject || '(no subject)',
        from: cached.snapshot.from || 'unknown',
        agentVerdict: previous,
        userVerdict: importance,
        at: new Date().toISOString(),
    });
    // Keep the markdown mirror's stamped importance truthful. The knowledge
    // verdict is deliberately untouched — "stop showing me this" must never
    // silently starve the knowledge graph.
    stampClassificationFrontmatter(threadId, cached.snapshot);
    return { success: true, previous };
}

/**
 * User explicitly picks a thread's category in the UI. Sticky on the thread
 * (categorySource: 'user'; re-classification never overrides it) and recorded
 * as a correction the classifier learns from as few-shot examples. Like
 * importance flips, this never touches the knowledge verdict.
 */
export function setThreadCategory(
    threadId: string,
    category: EmailCategory,
): { success: boolean; error?: string } {
    const cached = readCachedSnapshot(threadId);
    if (!cached) {
        return { success: false, error: `No inbox entry found for thread ${threadId}` };
    }
    const previous = cached.snapshot.category;
    cached.snapshot.category = category;
    cached.snapshot.categorySource = 'user';
    try {
        fs.writeFileSync(cachePath(threadId), JSON.stringify(cached), 'utf-8');
    } catch (err) {
        return { success: false, error: err instanceof Error ? err.message : String(err) };
    }
    recordCategoryCorrection({
        threadId,
        subject: cached.snapshot.subject || '(no subject)',
        from: cached.snapshot.from || 'unknown',
        agentCategory: previous ?? 'unknown',
        userCategory: category,
        at: new Date().toISOString(),
    });
    stampClassificationFrontmatter(threadId, cached.snapshot);
    return { success: true };
}

export function saveMessageBodyHeight(threadId: string, messageId: string, height: number): void {
    const cached = readCachedSnapshot(threadId);
    if (!cached) return;
    const message = cached.snapshot.messages.find((m) => m.id === messageId);
    if (!message) return;
    if (message.bodyHeight === height) return;
    message.bodyHeight = height;
    try {
        fs.writeFileSync(cachePath(threadId), JSON.stringify(cached), 'utf-8');
    } catch (err) {
        console.warn(`[Email cache] height write failed for ${threadId}/${messageId}:`, err);
    }
}

/** Mirror a new read state onto every message in the cached thread. */
export function mirrorThreadReadState(threadId: string, read: boolean): void {
    const cached = readCachedSnapshot(threadId);
    if (!cached) return;
    for (const m of cached.snapshot.messages) m.unread = !read;
    cached.snapshot.unread = !read;
    try {
        fs.writeFileSync(cachePath(threadId), JSON.stringify(cached), 'utf-8');
    } catch (err) {
        console.warn(`[Email cache] markRead write failed for ${threadId}:`, err);
    }
}

/**
 * Mirror the composer's autosaved draft body onto the thread's cached snapshot
 * so reopening the reply composer shows the text. Surgical — draft autosaves
 * must never wake the whole sync loop (md/event writes + LLM reclassification).
 */
export function mirrorThreadDraft(threadId: string, bodyText: string | undefined): void {
    const cached = readCachedSnapshot(threadId);
    if (!cached) return;
    cached.snapshot.gmail_draft = bodyText?.trim() || undefined;
    try {
        fs.writeFileSync(cachePath(threadId), JSON.stringify(cached), 'utf-8');
    } catch (err) {
        console.warn(`[Email cache] draft write failed for ${threadId}:`, err);
    }
}

// --- Inbox listing ---

export type InboxSection = 'important' | 'other';

export interface InboxPageOptions {
    section: InboxSection;
    cursor?: string;
    limit?: number;
    /** Restrict the page to threads of this category (used by the "Everything else" filter pills). */
    category?: string;
}

export interface InboxPageResult {
    threads: EmailThreadSnapshot[];
    nextCursor: string | null;
    /**
     * Threads per category across the WHOLE section (ignoring `category` and
     * pagination) — drives the filter pills. Threads with no verdict yet count
     * under 'unclassified'.
     */
    categoryCounts: Record<string, number>;
    /**
     * Unread VIP threads across the WHOLE Important section, newest first —
     * the VIP rail counter. Ids rather than a number, so the renderer can drop
     * the ones it has since read or archived without waiting for a reload.
     */
    vipUnreadIds?: string[];
    /**
     * Unread thread ids of each custom split across the WHOLE inbox (both
     * sections), on the Important call only: the split tabs' badges
     * (splits.ts). Ids for the same reason as vipUnreadIds.
     */
    splitUnreadIds?: Record<string, string[]>;
}

interface IndexedEntry {
    threadId: string;
    dateMs: number;
    snapshot: EmailThreadSnapshot;
}

export function snapshotImportance(s: EmailThreadSnapshot): InboxSection {
    return s.importance === 'other' ? 'other' : 'important';
}

/** Every sender on the thread, for the VIP rule ("any message from a VIP"). */
export function snapshotSenders(s: EmailThreadSnapshot): Array<string | undefined> {
    return [s.from, ...s.messages.map((m) => m.from)];
}

/** The section a thread lists in: a VIP sender's thread is always Important. */
function effectiveSection(s: EmailThreadSnapshot, section: InboxSection, vips: string[]): { section: InboxSection; vip: boolean } {
    const vip = threadVipEntry(snapshotSenders(s), vips) !== null;
    return { section: vip ? 'important' : section, vip };
}

export function snapshotDateMs(s: EmailThreadSnapshot): number {
    const latest = s.messages[s.messages.length - 1];
    const raw = latest?.date || s.date;
    if (!raw) return 0;
    const ms = Date.parse(raw);
    return Number.isFinite(ms) ? ms : 0;
}

/** The fields a listed thread carries for its reminder. */
function reminderStamp(state: ReminderState): Pick<EmailThreadSnapshot, 'reminderAt' | 'reminderDueAt'> {
    if (state.kind === 'pending') return { reminderAt: new Date(state.remindMs).toISOString() };
    if (state.kind === 'due') return { reminderDueAt: new Date(state.remindMs).toISOString() };
    return {};
}

function parseCursor(cursor: string | undefined): { dateMs: number; threadId: string } | null {
    if (!cursor) return null;
    const idx = cursor.indexOf('|');
    if (idx < 0) return null;
    const dateMs = Number(cursor.slice(0, idx));
    const threadId = cursor.slice(idx + 1);
    if (!Number.isFinite(dateMs) || !threadId) return null;
    return { dateMs, threadId };
}

function encodeCursor(entry: { dateMs: number; threadId: string }): string {
    return `${entry.dateMs}|${entry.threadId}`;
}

export function listImportantThreads(opts: { cursor?: string; limit?: number } = {}): InboxPageResult {
    return listInboxPage({ section: 'important', ...opts });
}

export function listEverythingElseThreads(opts: { cursor?: string; limit?: number; category?: string } = {}): InboxPageResult {
    return listInboxPage({ section: 'other', ...opts });
}

// In-memory index of parsed snapshots, keyed by cache filename and validated by
// file mtime. listInboxPage runs on every inbox open, every "load more", and
// every throttled live reload during a sync — without this it re-reads and
// JSON.parses every cached thread (message bodies included) on each call. The
// cache lets unchanged files skip the read+parse, so e.g. the "Everything else"
// page right after "Important", reloads mid-sync, and re-opening the inbox cost
// a cheap stat() per file instead of a full parse of the whole cache.
interface ListCacheEntry {
    mtimeMs: number;
    dateMs: number;
    section: InboxSection;
    snapshot: EmailThreadSnapshot;
}
const listCache = new Map<string, ListCacheEntry>();

export function listInboxPage(opts: InboxPageOptions): InboxPageResult {
    const limit = Math.max(1, Math.min(100, opts.limit ?? 25));
    const cursor = parseCursor(opts.cursor);
    const categoryCounts: Record<string, number> = {};

    // No cache yet still lists: a due reminder can bring back a thread from
    // its own copy (reminders.ts).
    let names: string[] = [];
    if (fs.existsSync(CACHE_DIR)) {
        try {
            names = fs.readdirSync(CACHE_DIR);
        } catch {
            return { threads: [], nextCursor: null, categoryCounts };
        }
    }

    const seen = new Set<string>();
    const entries: IndexedEntry[] = [];
    // Snoozed threads stay out of the inbox; woken ones sort by their wake
    // time so they come back on top (snooze.ts).
    const snoozes = readSnoozes();
    // Muted threads (mute.ts) stay out whatever arrives on them.
    const mutes = readMutes();
    const vips = listVips();
    const vipUnread: Array<{ threadId: string; dateMs: number }> = [];
    // Split badges span both sections, so only the Important call (one per
    // reload) works them out.
    const splits = opts.section === 'important' ? listSplits() : [];
    const splitUnread: Record<string, Array<{ threadId: string; dateMs: number }>> = {};
    const nowMs = Date.now();
    // Follow-up reminders (reminders.ts): a due one puts its thread on top of
    // Important, from the cache or, when the thread is not in the inbox, from
    // the copy the reminder kept. One a reply has settled is dropped.
    const reminders = readReminders();
    const replied: string[] = [];
    const listedIds = new Set<string>();
    for (const name of names) {
        if (!name.endsWith('.json')) continue;
        seen.add(name);
        const filePath = path.join(CACHE_DIR, name);

        let mtimeMs: number;
        try {
            mtimeMs = fs.statSync(filePath).mtimeMs;
        } catch {
            listCache.delete(name);
            continue;
        }

        let cached = listCache.get(name);
        if (!cached || cached.mtimeMs !== mtimeMs) {
            try {
                const raw = fs.readFileSync(filePath, 'utf-8');
                const wrapper = JSON.parse(raw) as SnapshotCacheEntry;
                const snapshot = wrapper.snapshot;
                if (!snapshot) {
                    listCache.delete(name);
                    continue;
                }
                cached = {
                    mtimeMs,
                    dateMs: snapshotDateMs(snapshot),
                    section: snapshotImportance(snapshot),
                    snapshot,
                };
                listCache.set(name, cached);
            } catch (err) {
                console.warn(`[Inbox lists] read failed for ${name}:`, err);
                listCache.delete(name);
                continue;
            }
        }

        const threadId = cached.snapshot.threadId;
        listedIds.add(threadId);
        if (isThreadMuted(threadId, mutes)) continue;
        const reminder = reminderState(reminders[threadId], cached.snapshot, nowMs);
        if (reminder.kind === 'replied') replied.push(threadId);
        // VIP is checked per call, not cached: the list changes without the
        // thread's file changing. A due reminder lists in Important too.
        const effective = effectiveSection(cached.snapshot, cached.section, vips);
        const vip = effective.vip;
        const section = reminder.kind === 'due' ? 'important' : effective.section;
        const snooze = snoozeState(snoozes[threadId], cached.dateMs, nowMs);
        if (snooze.kind === 'snoozed') continue;
        if (splits.length && cached.snapshot.unread) {
            const splitId = threadSplitId(cached.snapshot, splits, vips);
            if (splitId) (splitUnread[splitId] ??= []).push({ threadId, dateMs: cached.dateMs });
        }
        if (section !== opts.section) continue;
        let dateMs = snooze.kind === 'woken' ? Math.max(cached.dateMs, snooze.wokeMs) : cached.dateMs;
        if (reminder.kind === 'due') dateMs = Math.max(dateMs, reminder.remindMs);
        if (vip && cached.snapshot.unread) vipUnread.push({ threadId: cached.snapshot.threadId, dateMs });
        const cat = cached.snapshot.category ?? 'unclassified';
        categoryCounts[cat] = (categoryCounts[cat] ?? 0) + 1;
        if (opts.category && cat !== opts.category) continue;
        // A copy when stamping: listCache's snapshot is shared across calls.
        const extra = {
            ...(snooze.kind === 'woken' ? { snoozeWokeAt: new Date(snooze.wokeMs).toISOString() } : {}),
            ...(vip ? { vip: true } : {}),
            ...reminderStamp(reminder),
        };
        entries.push({
            threadId: cached.snapshot.threadId,
            dateMs,
            snapshot: Object.keys(extra).length ? { ...cached.snapshot, ...extra } : cached.snapshot,
        });
    }

    // Evict cache entries for files that are gone (archived/trashed/pruned).
    for (const key of listCache.keys()) {
        if (!seen.has(key)) listCache.delete(key);
    }

    // Due reminders on threads not in the inbox (sent, or archived after
    // sending) come back from their kept copy, into Important only.
    if (opts.section === 'important') {
        for (const [threadId, entry] of Object.entries(reminders)) {
            if (listedIds.has(threadId) || !entry?.snapshot) continue;
            if (isThreadMuted(threadId, mutes)) continue;
            const reminder = reminderState(entry, undefined, nowMs);
            if (reminder.kind === 'replied') { replied.push(threadId); continue; }
            if (reminder.kind !== 'due') continue;
            const ownDateMs = snapshotDateMs(entry.snapshot);
            if (snoozeState(snoozes[threadId], ownDateMs, nowMs).kind === 'snoozed') continue;
            const cat = entry.snapshot.category ?? 'unclassified';
            categoryCounts[cat] = (categoryCounts[cat] ?? 0) + 1;
            if (opts.category && cat !== opts.category) continue;
            entries.push({
                threadId,
                dateMs: Math.max(ownDateMs, reminder.remindMs),
                snapshot: { ...entry.snapshot, threadId, unread: false, ...reminderStamp(reminder) },
            });
        }
    }
    settleReminders(replied);

    // Newest first, threadId asc as tiebreak.
    entries.sort((a, b) => {
        if (b.dateMs !== a.dateMs) return b.dateMs - a.dateMs;
        return a.threadId < b.threadId ? -1 : 1;
    });

    let startIdx = 0;
    if (cursor) {
        startIdx = entries.findIndex((e) => {
            if (e.dateMs < cursor.dateMs) return true;
            if (e.dateMs === cursor.dateMs && e.threadId > cursor.threadId) return true;
            return false;
        });
        if (startIdx < 0) startIdx = entries.length;
    }

    const slice = entries.slice(startIdx, startIdx + limit);
    const hasMore = startIdx + slice.length < entries.length;
    const last = slice[slice.length - 1];

    return {
        threads: slice.map((e) => e.snapshot),
        nextCursor: hasMore && last ? encodeCursor({ dateMs: last.dateMs, threadId: last.threadId }) : null,
        categoryCounts,
        ...(opts.section === 'important'
            ? {
                vipUnreadIds: vipUnread.sort((a, b) => b.dateMs - a.dateMs).slice(0, 500).map((e) => e.threadId),
                splitUnreadIds: Object.fromEntries(Object.entries(splitUnread).map(([id, list]) => [
                    id, list.sort((a, b) => b.dateMs - a.dateMs).slice(0, 500).map((e) => e.threadId),
                ])),
            }
            : {}),
    };
}

/**
 * Thread ids of every inbox thread a custom split claims (shared
 * threadSplitId: VIP first, then splits in order), across both sections: the
 * split's "Archive all" (Shift+E). Snoozed threads are out of sight, so left
 * be. Walks the local cache only, like listCategoryThreadIds.
 */
export function listSplitThreadIds(splitId: string): string[] {
    const splits = listSplits();
    if (!splits.some((s) => s.id === splitId && s.enabled) || !fs.existsSync(CACHE_DIR)) return [];
    let names: string[];
    try {
        names = fs.readdirSync(CACHE_DIR);
    } catch {
        return [];
    }
    const vips = listVips();
    const snoozes = readSnoozes();
    const mutes = readMutes();
    const nowMs = Date.now();
    const out: Array<{ threadId: string; dateMs: number }> = [];
    for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const threadId = decodeURIComponent(name.replace(/\.json$/, ''));
        const snapshot = readCachedSnapshot(threadId)?.snapshot;
        if (!snapshot) continue;
        const dateMs = snapshotDateMs(snapshot);
        if (snoozeState(snoozes[threadId], dateMs, nowMs).kind === 'snoozed') continue;
        if (isThreadMuted(threadId, mutes)) continue;
        if (threadSplitId(snapshot, splits, vips) !== splitId) continue;
        out.push({ threadId: snapshot.threadId, dateMs });
    }
    return out.sort((a, b) => b.dateMs - a.dateMs).map((e) => e.threadId);
}

/**
 * Thread ids of every "Everything else" thread of the given category — the
 * bulk-archive gesture behind the category filter pills. Walks the local cache
 * (never the live mailbox), so it can only touch threads the user can see in
 * the section.
 */
export function listCategoryThreadIds(category: string): string[] {
    if (!fs.existsSync(CACHE_DIR)) return [];
    let names: string[];
    try {
        names = fs.readdirSync(CACHE_DIR);
    } catch {
        return [];
    }
    const targets: string[] = [];
    const snoozes = readSnoozes();
    const reminders = readReminders();
    const mutes = readMutes();
    const vips = listVips();
    const nowMs = Date.now();
    for (const name of names) {
        if (!name.endsWith('.json')) continue;
        const threadId = decodeURIComponent(name.replace(/\.json$/, ''));
        const snapshot = readCachedSnapshot(threadId)?.snapshot;
        if (!snapshot) continue;
        // A snoozed thread is out of sight, so a bulk archive leaves it be.
        if (snoozeState(snoozes[threadId], snapshotDateMs(snapshot), nowMs).kind === 'snoozed') continue;
        if (isThreadMuted(threadId, mutes)) continue;
        // A due reminder lists its thread in Important, as a VIP does.
        if (reminderState(reminders[threadId], snapshot, nowMs).kind === 'due') continue;
        // A VIP's thread lists in Important, so the Everything-else pill never archives it.
        if (effectiveSection(snapshot, snapshotImportance(snapshot), vips).section !== 'other') continue;
        if ((snapshot.category ?? 'unclassified') !== category) continue;
        targets.push(threadId);
    }
    return targets;
}

/**
 * Threads snoozed right now, soonest wake first, each with `snoozedUntil` —
 * the Snoozed view. A snoozed thread whose snapshot is gone from the cache
 * (archived or deleted elsewhere) is left out.
 */
export function listSnoozedThreads(nowMs: number = Date.now()): EmailThreadSnapshot[] {
    const out: Array<{ untilMs: number; snapshot: EmailThreadSnapshot }> = [];
    // A muted thread is in the Muted view only (2026-12-20 state-clash pass):
    // entries from before muteThread cleared them stay out of this one.
    const mutes = readMutes();
    for (const [threadId, entry] of Object.entries(readSnoozes())) {
        if (isThreadMuted(threadId, mutes)) continue;
        const snapshot = readCachedSnapshot(threadId)?.snapshot;
        if (!snapshot) continue;
        const state = snoozeState(entry, snapshotDateMs(snapshot), nowMs);
        if (state.kind !== 'snoozed') continue;
        out.push({ untilMs: state.untilMs, snapshot: { ...snapshot, snoozedUntil: new Date(state.untilMs).toISOString() } });
    }
    out.sort((a, b) => a.untilMs - b.untilMs);
    return out.map((e) => e.snapshot);
}

/**
 * Threads with a reminder still waiting, soonest first, each with
 * `reminderAt`: the Reminders view. Uses the cached copy when the thread is
 * in the inbox, otherwise the copy the reminder kept.
 */
export function listReminderThreads(nowMs: number = Date.now()): EmailThreadSnapshot[] {
    const out: Array<{ remindMs: number; snapshot: EmailThreadSnapshot }> = [];
    // Muted threads never resurface for a reminder, so they do not list here either.
    const mutes = readMutes();
    for (const [threadId, entry] of Object.entries(readReminders())) {
        if (isThreadMuted(threadId, mutes)) continue;
        const cached = readCachedSnapshot(threadId)?.snapshot;
        const snapshot = cached ?? entry?.snapshot;
        if (!snapshot) continue;
        const state = reminderState(entry, cached, nowMs);
        if (state.kind !== 'pending') continue;
        out.push({ remindMs: state.remindMs, snapshot: { ...snapshot, threadId, ...reminderStamp(state) } });
    }
    out.sort((a, b) => a.remindMs - b.remindMs);
    return out.map((e) => e.snapshot);
}

/**
 * Wipe the provider-specific email caches. Called when an email provider is
 * disconnected: thread/message/draft ids in these caches belong to that
 * provider's API and would 404 against the other one. The gmail_sync/ markdown
 * mirror is deliberately kept — it is knowledge source material, not an API
 * cache. Outlook's delta state goes too so a reconnect starts with a full sync.
 */
export function purgeEmailCaches(): void {
    // Empty the cache directories IN PLACE rather than rm -rf'ing them:
    // inbox_lists/ is a workspace-watcher root, and chokidar cannot re-attach
    // to a watched root that is deleted and recreated — the email view would
    // stop receiving live updates until app restart (stuck on the empty state
    // while the reconnect sync refills the cache behind it). Per-entry deletes
    // also emit change events, so the inbox clears — and later refills —
    // without a manual refresh.
    for (const dir of [CACHE_DIR, SEARCH_CACHE_DIR, path.join(WorkDir, 'outlook_sync')]) {
        try {
            if (!fs.existsSync(dir)) continue;
            for (const name of fs.readdirSync(dir)) {
                fs.rmSync(path.join(dir, name), { recursive: true, force: true });
            }
        } catch (err) {
            console.warn(`[Email store] cache purge failed for ${dir}:`, err);
        }
    }
    // Snoozes and reminders are keyed by the provider's thread ids too.
    for (const file of ['contacts_sent.json', 'outlook_contacts_sent.json', 'email_snoozes.json', 'email_reminders.json', 'email_muted.json']) {
        try {
            fs.rmSync(path.join(WorkDir, file), { force: true });
        } catch (err) {
            console.warn(`[Email store] cache purge failed for ${file}:`, err);
        }
    }
}

/** All threadIds currently present in the inbox cache. */
export function listCachedThreadIds(): string[] {
    if (!fs.existsSync(CACHE_DIR)) return [];
    let names: string[];
    try {
        names = fs.readdirSync(CACHE_DIR);
    } catch {
        return [];
    }
    return names
        .filter((n) => n.endsWith('.json'))
        .map((n) => decodeURIComponent(n.replace(/\.json$/, '')));
}

// --- Classification frontmatter ---

/**
 * Path of a thread's markdown mirror under gmail_sync/. The filename is the
 * URI-encoded threadId: identity for Gmail's hex ids (so existing files keep
 * their names), and filesystem-safe for Graph conversation ids, which are
 * base64-ish and can contain path-hostile characters.
 */
export function emailMarkdownPath(threadId: string): string {
    return path.join(SYNC_DIR, `${encodeURIComponent(threadId)}.md`);
}

/** Drop a leading YAML frontmatter block, returning just the document body. */
function stripLeadingFrontmatter(content: string): string {
    if (!content.startsWith('---\n')) return content;
    const end = content.indexOf('\n---', 4);
    if (end === -1) return content;
    const afterClose = content.indexOf('\n', end + 4);
    if (afterClose === -1) return '';
    return content.slice(afterClose + 1).replace(/^\n+/, '');
}

/**
 * Stamp the classification verdict into the thread's gmail_sync markdown as
 * YAML frontmatter. The knowledge-graph builder holds any email file without
 * frontmatter (it can't tell noise from signal yet), so this stamp is what
 * admits — or permanently excludes — the thread from knowledge extraction.
 *
 * No-op when the snapshot carries no verdict (LLM failure → the sweep in the
 * sync backend retries later) or when the file already carries this verdict.
 *
 * Exported for tests.
 */
export function stampClassificationFrontmatter(
    threadId: string,
    snapshot: Pick<EmailThreadSnapshot, 'importance' | 'category' | 'knowledge'>,
): boolean {
    if (!snapshot.category || !snapshot.knowledge) return false;
    const mdPath = emailMarkdownPath(threadId);
    let content: string;
    try {
        content = fs.readFileSync(mdPath, 'utf-8');
    } catch {
        return false; // no markdown mirror for this thread (e.g. draft-only)
    }
    const importance = snapshot.importance === 'other' ? 'other' : 'important';
    const frontmatter = [
        '---',
        `importance: ${importance}`,
        `category: ${snapshot.category}`,
        `knowledge: ${snapshot.knowledge}`,
        `classified_at: "${new Date().toISOString()}"`,
        '---',
        '',
    ].join('\n');
    if (
        content.startsWith('---') &&
        content.includes(`\nimportance: ${importance}\n`) &&
        content.includes(`\ncategory: ${snapshot.category}\n`) &&
        content.includes(`\nknowledge: ${snapshot.knowledge}\n`)
    ) {
        return true; // already stamped with this exact verdict
    }
    try {
        fs.writeFileSync(mdPath, frontmatter + stripLeadingFrontmatter(content));
        return true;
    } catch (err) {
        console.warn(`[Email store] frontmatter stamp failed for ${threadId}:`, err);
        return false;
    }
}

// --- New-mail notifications ---

/**
 * A "new email" notification for a message older than this is treated as a
 * stale backlog item — e.g. the provider replaying history after the app
 * reopens from a long offline period — and suppressed, so a reopen doesn't
 * surface day-old mail as if it just arrived.
 */
export const NEW_EMAIL_MAX_AGE_MS = 5 * 60 * 1000;

/**
 * True when an email is too old to be worth a "new email" ping. A `dateMs` of 0
 * means the age couldn't be determined, in which case we err toward notifying
 * rather than risk silently dropping genuinely-new mail.
 */
export function isEmailTooOldToNotify(dateMs: number, now: number = Date.now()): boolean {
    return dateMs > 0 && now - dateMs > NEW_EMAIL_MAX_AGE_MS;
}

/**
 * Fire one OS notification per genuinely-new email thread. Only ever called
 * from the incremental sync path, so a first-time connect (full sync) never
 * notifies. The Gmail caller pre-filters out threads whose only new mail is
 * the user's own outbound (SENT) messages. Suppressed while the app is
 * focused, and for stale backlog (see isEmailTooOldToNotify).
 */
export function notifyNewEmailThreads(threadIds: string[]): void {
    const now = Date.now();
    const mutes = readMutes();
    for (const threadId of threadIds) {
        // A muted thread is silent (mute.ts).
        if (isThreadMuted(threadId, mutes)) continue;
        const snapshot = readCachedSnapshot(threadId)?.snapshot;
        // A VIP's mail notifies like Important mail, whatever the classifier said.
        if (!snapshot || (snapshot.importance !== 'important' && !threadVipEntry(snapshotSenders(snapshot), listVips()))) continue;
        if (snapshot && isEmailTooOldToNotify(snapshotDateMs(snapshot), now)) continue;
        const subject = snapshot?.subject?.trim() || '(no subject)';
        const from = snapshot?.from?.trim();
        void notifyIfEnabled('new_email', {
            title: from ? `New email from ${from}` : 'New email',
            message: subject,
            link: `rowboat://open?type=email&threadId=${threadId}`,
            actionLabel: 'Open',
            onlyWhenBackground: true,
        });
    }
}

// --- Sync events (knowledge pipeline) ---

export interface SyncedThread {
    threadId: string;
    markdown: string;
}

function summarizeEmailSync(threads: SyncedThread[]): string {
    const lines: string[] = [
        `# Gmail sync update`,
        ``,
        `${threads.length} new/updated thread${threads.length === 1 ? '' : 's'}.`,
        ``,
    ];

    const shown = threads.slice(0, MAX_THREADS_IN_DIGEST);
    const hidden = threads.length - shown.length;

    if (shown.length > 0) {
        lines.push(`## Threads`, ``);
        for (const { markdown } of shown) {
            lines.push(markdown.trimEnd(), ``, `---`, ``);
        }
        if (hidden > 0) {
            lines.push(`_…and ${hidden} more thread(s) omitted from digest._`, ``);
        }
    }

    return lines.join('\n');
}

/**
 * Publish the synced-threads digest to the event pipeline. The `source` stays
 * 'gmail' for all providers — it is a free-form tag nothing filters on, and
 * keeping it stable avoids touching every event consumer.
 */
export async function publishEmailSyncEvent(threads: SyncedThread[]): Promise<void> {
    if (threads.length === 0) return;
    try {
        await createEvent({
            source: 'gmail',
            type: 'email.synced',
            createdAt: new Date().toISOString(),
            payload: summarizeEmailSync(threads),
        });
    } catch (err) {
        console.error('[Email store] Failed to publish sync event:', err);
    }
}

// --- Body helpers ---

export function cleanFilename(name: string): string {
    return name.replace(/[\\/*?:":<>|]/g, "").substring(0, 100).trim();
}

export function normalizeBody(body: string): string {
    return body.replace(/\r\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

/** HTML body → markdown with quoted-reply lines dropped. */
export function htmlToMarkdownBody(html: string): string {
    const md = nhm.translate(html);
    return md.split('\n').filter((line: string) => !line.trim().startsWith('>')).join('\n');
}

/** Plain-text body with quoted-reply lines dropped. */
export function plainTextBody(text: string): string {
    return text.split('\n').filter((line: string) => !line.trim().startsWith('>')).join('\n');
}

/**
 * Parse an RFC 2822 address-list header value into name/email pairs,
 * respecting quoted display names and angle brackets
 * (`"Last, First" <a@b>, c@d`). Emails are lowercased.
 */
export function parseAddressList(header: string): Array<{ name: string; email: string }> {
    if (!header) return [];
    const parts: string[] = [];
    let buf = '';
    let inQuotes = false;
    let inBrackets = 0;
    for (const ch of header) {
        if (ch === '"' && inBrackets === 0) inQuotes = !inQuotes;
        else if (ch === '<') inBrackets++;
        else if (ch === '>') inBrackets = Math.max(0, inBrackets - 1);
        if (ch === ',' && !inQuotes && inBrackets === 0) {
            if (buf.trim()) parts.push(buf.trim());
            buf = '';
        } else {
            buf += ch;
        }
    }
    if (buf.trim()) parts.push(buf.trim());

    const out: Array<{ name: string; email: string }> = [];
    for (const part of parts) {
        const angled = part.match(/^(.*?)<\s*([^>]+?)\s*>\s*$/);
        if (angled) {
            const name = angled[1].trim().replace(/^"|"$/g, '').trim();
            const email = angled[2].trim().toLowerCase();
            if (email.includes('@')) out.push({ name, email });
        } else if (part.includes('@')) {
            out.push({ name: '', email: part.trim().toLowerCase() });
        }
    }
    return out;
}

// --- Quoted-reply stripping (shared by composer send/draft paths) ---

function isGmailQuoteAttribution(line: string): boolean {
    const trimmed = line.trim();
    return /^On\b.+\bwrote:\s*$/i.test(trimmed);
}

function isOriginalMessageBoundary(line: string): boolean {
    return /^-{2,}\s*Original Message\s*-{2,}$/i.test(line.trim());
}

function isForwardedMessageBoundary(line: string): boolean {
    return /^-{2,}\s*Forwarded message\s*-{2,}$/i.test(line.trim());
}

function isOutlookHeaderBoundary(lines: string[], index: number): boolean {
    if (!/^From:\s+\S/i.test(lines[index]?.trim() || '')) return false;
    const next = lines.slice(index + 1, index + 6).map((line) => line.trim());
    return next.some((line) => /^(Sent|Date):\s+\S/i.test(line))
        && next.some((line) => /^To:\s+\S/i.test(line))
        && next.some((line) => /^Subject:\s+\S/i.test(line));
}

function findQuotedReplyBoundary(lines: string[]): number {
    for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i] || '';
        if (
            isGmailQuoteAttribution(line)
            || isOriginalMessageBoundary(line)
            || isForwardedMessageBoundary(line)
            || isOutlookHeaderBoundary(lines, i)
        ) {
            return i;
        }

        // Plain text drafts often carry older messages as a quoted block.
        // Treat a trailing blockquote as history, but avoid stripping an inline
        // quote the user is actively writing at the top of the reply.
        if (i > 0 && line.trim().startsWith('>') && (lines[i - 1]?.trim() === '' || lines[i - 1]?.trim().startsWith('>'))) {
            return i;
        }
    }
    return -1;
}

export function stripQuotedReplyText(text: string): string {
    const normalized = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    const lines = normalized.split('\n');
    const boundary = findQuotedReplyBoundary(lines);
    const visible = boundary >= 0 ? lines.slice(0, boundary) : lines;
    return visible
        .join('\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
}

function htmlQuoteBoundaryIndex(html: string): number {
    const candidates: number[] = [];
    const patterns = [
        /<[^>]+\bclass\s*=\s*["'][^"']*\bgmail_(?:quote|attr)\b[^"']*["'][^>]*>/i,
        /<blockquote\b[^>]*(?:type\s*=\s*["']cite["']|class\s*=\s*["'][^"']*\bgmail_quote\b[^"']*["'])[^>]*>/i,
        /<(p|div|li)\b[^>]*>\s*(?:<(?:span|b|strong|i|em)\b[^>]*>\s*)*On\b[\s\S]{0,800}?\bwrote:\s*(?:<br\s*\/?>\s*)?(?:<\/(?:span|b|strong|i|em)>\s*)*<\/\1>/i,
        /<(p|div|li)\b[^>]*>\s*-{2,}\s*(?:Original Message|Forwarded message)\s*-{2,}\s*<\/\1>/i,
    ];

    for (const pattern of patterns) {
        const match = pattern.exec(html);
        if (match?.index !== undefined) candidates.push(match.index);
    }

    return candidates.length > 0 ? Math.min(...candidates) : -1;
}

export function stripQuotedReplyHtml(html: string): string {
    const boundary = htmlQuoteBoundaryIndex(html);
    const visible = boundary >= 0 ? html.slice(0, boundary) : html;
    return visible.trim();
}

export function textToHtml(text: string): string {
    return text
        .split(/\n{2,}/)
        .map((para) => `<p>${escapeHtml(para).replace(/\n/g, '<br />')}</p>`)
        .join('');
}

/**
 * Decode the HTML entities Gmail's `snippet` field ships with (`&#39;`,
 * `&amp;`, …). Handles numeric (decimal/hex) and the common named entities;
 * unknown entities are left as-is. Single-pass — no double decoding.
 */
export function decodeHtmlEntities(value: string): string {
    const named: Record<string, string> = {
        amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
    };
    return value.replace(/&(#[xX]?[0-9a-fA-F]+|[a-zA-Z]+);/g, (match, body: string) => {
        if (body.startsWith('#')) {
            const isHex = body[1] === 'x' || body[1] === 'X';
            const code = Number.parseInt(body.slice(isHex ? 2 : 1), isHex ? 16 : 10);
            if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return match;
            return String.fromCodePoint(code);
        }
        return named[body.toLowerCase()] ?? match;
    });
}

export function escapeHtml(value: string): string {
    return value
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export function sanitizeReplyBody(bodyHtml: string, bodyText: string): { bodyHtml: string; bodyText: string } {
    const cleanText = stripQuotedReplyText(bodyText);
    const cleanHtml = stripQuotedReplyHtml(bodyHtml);
    const textWasStripped = cleanText !== bodyText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
    const htmlWasStripped = cleanHtml !== bodyHtml.trim();

    return {
        bodyText: cleanText,
        bodyHtml: textWasStripped && !htmlWasStripped ? textToHtml(cleanText) : cleanHtml,
    };
}
