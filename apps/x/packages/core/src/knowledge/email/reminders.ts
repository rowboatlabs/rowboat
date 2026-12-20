import fs from 'fs';
import path from 'path';
import { WorkDir } from '../../config/config.js';
import { readCachedSnapshot, type EmailThreadSnapshot } from './store.js';

// Follow-up reminders (2026-12-19, 14:00 IST email cycle, Superhuman's
// "Remind me if no reply"): after sending, the user asks to be reminded on a
// thread at a chosen time. If nobody else has written on the thread by then,
// it comes back on top of Important with a "No reply" chip. A message from
// someone else first settles the reminder, and it is dropped.
//
// Reminders live only on this machine, in one file beside the inbox cache,
// like snoozes. The inbox cache only holds threads in the mailbox's INBOX,
// and a sent email or a reply the user then archived is not there, so each
// reminder keeps a compact copy of its thread to resurface from. When the
// thread is in the cache, the cached copy wins: it is newer, and it is how a
// reply is seen.

export const REMINDER_FILE = path.join(WorkDir, 'email_reminders.json');

/** `no_reply`: only if nobody else writes first. `always`: whatever happens. */
export type ReminderTrigger = 'no_reply' | 'always';

export interface ReminderEntry {
    /** ISO time the user set it; only messages after this count as replies. */
    setAt: string;
    /** ISO time the thread comes back. */
    remindAt: string;
    trigger: ReminderTrigger;
    /** The account's own address, lowercased, so its own messages are not replies. */
    self?: string;
    /** The thread as it was when set, for resurfacing a thread not in the cache. */
    snapshot?: EmailThreadSnapshot;
}

export type ReminderMap = Record<string, ReminderEntry>;

// A due reminder stays until it is dismissed, archived or answered; this
// only clears ones nobody has looked at in a long time.
const DUE_KEEP_MS = 60 * 24 * 60 * 60 * 1000;
// The copy keeps the last few messages, without HTML bodies past this size or
// attachment bytes (which were never in the snapshot), so the file stays small.
const KEEP_MESSAGES = 5;
const MAX_HTML_CHARS = 60_000;

export function readReminders(): ReminderMap {
    try {
        const parsed = JSON.parse(fs.readFileSync(REMINDER_FILE, 'utf-8')) as unknown;
        return parsed && typeof parsed === 'object' ? parsed as ReminderMap : {};
    } catch {
        return {};
    }
}

function writeReminders(map: ReminderMap): void {
    fs.mkdirSync(path.dirname(REMINDER_FILE), { recursive: true });
    const tmp = `${REMINDER_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
    fs.renameSync(tmp, REMINDER_FILE);
}

function prune(map: ReminderMap, nowMs: number): ReminderMap {
    const out: ReminderMap = {};
    for (const [threadId, entry] of Object.entries(map)) {
        const remindMs = Date.parse(entry?.remindAt);
        if (!Number.isFinite(remindMs)) continue;
        if (remindMs + DUE_KEEP_MS < nowMs) continue;
        out[threadId] = entry;
    }
    return out;
}

// The listing's own stamps and the draft text, which are not the thread's.
const DROPPED_FIELDS = [
    'snoozedUntil', 'snoozeWokeAt', 'vip', 'muted', 'reminderAt', 'reminderDueAt',
    'draft_response', 'gmail_draft', 'draftId', 'past_summary',
] as const;

/** The thread trimmed for storage, without the listing's own stamps. */
export function compactSnapshot(snapshot: EmailThreadSnapshot): EmailThreadSnapshot {
    const rest: EmailThreadSnapshot = { ...snapshot };
    for (const key of DROPPED_FIELDS) delete rest[key];
    return {
        ...rest,
        messages: snapshot.messages
            .filter((m) => !m.isDraft)
            .slice(-KEEP_MESSAGES)
            .map((m) => (m.bodyHtml && m.bodyHtml.length > MAX_HTML_CHARS ? { ...m, bodyHtml: undefined } : m)),
    };
}

export function setReminder(
    threadId: string,
    input: { remindAt: string; trigger: ReminderTrigger; self?: string | null; snapshot?: EmailThreadSnapshot | null },
    nowMs: number = Date.now(),
): { ok: boolean; error?: string } {
    const remindMs = Date.parse(input.remindAt);
    if (!Number.isFinite(remindMs)) return { ok: false, error: 'Invalid reminder time.' };
    if (remindMs <= nowMs) return { ok: false, error: 'Reminder time must be in the future.' };
    try {
        const map = prune(readReminders(), nowMs);
        const previous = map[threadId];
        const snapshot = input.snapshot ?? previous?.snapshot;
        map[threadId] = {
            setAt: new Date(nowMs).toISOString(),
            remindAt: new Date(remindMs).toISOString(),
            trigger: input.trigger,
            ...(input.self || previous?.self ? { self: (input.self || previous?.self)!.toLowerCase() } : {}),
            ...(snapshot ? { snapshot: compactSnapshot(snapshot) } : {}),
        };
        writeReminders(map);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/** Drop a thread's reminder; with `onlyIfDue`, a pending one is kept. */
export function clearReminder(threadId: string, opts: { onlyIfDue?: boolean } = {}, nowMs: number = Date.now()): { ok: boolean; error?: string } {
    try {
        const map = readReminders();
        const entry = map[threadId];
        if (!entry) return { ok: true };
        if (opts.onlyIfDue && !(Date.parse(entry.remindAt) <= nowMs)) return { ok: true };
        delete map[threadId];
        writeReminders(map);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/** Drop the reminders a reply has settled (found while listing). */
export function settleReminders(threadIds: string[]): void {
    if (threadIds.length === 0) return;
    try {
        const map = readReminders();
        let changed = false;
        for (const id of threadIds) {
            if (id in map) {
                delete map[id];
                changed = true;
            }
        }
        if (changed) writeReminders(map);
    } catch (err) {
        console.warn('[Email reminders] settle failed:', err);
    }
}

/** The bare address in a From header ("Ann <ann@x.com>" → "ann@x.com"). */
export function senderAddress(from: string | undefined): string {
    if (!from) return '';
    const angle = /<([^>]+)>/.exec(from);
    return (angle ? angle[1] : from).trim().toLowerCase();
}

/**
 * True when someone other than the user wrote on the thread after the
 * reminder was set. Without a known own address, any newer message counts.
 */
export function hasReplyAfter(snapshot: EmailThreadSnapshot | undefined, entry: ReminderEntry): boolean {
    if (!snapshot) return false;
    const setAtMs = Date.parse(entry.setAt);
    if (!Number.isFinite(setAtMs)) return false;
    for (const m of snapshot.messages) {
        if (m.isDraft) continue;
        const ms = Date.parse(m.date ?? '');
        if (!Number.isFinite(ms) || ms <= setAtMs) continue;
        if (!entry.self || senderAddress(m.from) !== entry.self) return true;
    }
    return false;
}

export type ReminderState =
    | { kind: 'none' }
    /** Waiting: comes back at `remindMs` unless answered first. */
    | { kind: 'pending'; remindMs: number }
    /** Back on top of Important since `remindMs`. */
    | { kind: 'due'; remindMs: number }
    /** Someone answered; the reminder is settled. */
    | { kind: 'replied' };

/** Where a thread's reminder stands, given the freshest copy of the thread. */
export function reminderState(entry: ReminderEntry | undefined, snapshot: EmailThreadSnapshot | undefined, nowMs: number): ReminderState {
    if (!entry) return { kind: 'none' };
    const remindMs = Date.parse(entry.remindAt);
    if (!Number.isFinite(remindMs)) return { kind: 'none' };
    if (entry.trigger === 'no_reply' && hasReplyAfter(snapshot ?? entry.snapshot, entry)) return { kind: 'replied' };
    return remindMs > nowMs ? { kind: 'pending', remindMs } : { kind: 'due', remindMs };
}

/** What was just sent, for the kept copy when the thread is not cached yet. */
export interface SentMessage {
    to: string;
    cc?: string;
    subject: string;
    bodyText: string;
}

/** The thread with the message just sent on the end (or a new one-message thread). */
export function withSentMessage(
    threadId: string,
    base: EmailThreadSnapshot | undefined,
    sent: SentMessage,
    self: string | null,
    now: Date,
    threadUrl: string,
): EmailThreadSnapshot {
    const date = now.toISOString();
    const message = { from: self ?? undefined, to: sent.to, cc: sent.cc, date, subject: sent.subject, body: sent.bodyText };
    if (base) return { ...base, threadId, date, preview: sent.bodyText.slice(0, 200), messages: [...base.messages, message] };
    return {
        threadId,
        threadUrl,
        subject: sent.subject,
        from: self ?? undefined,
        to: sent.to,
        date,
        preview: sent.bodyText.slice(0, 200),
        messages: [message],
    };
}

/**
 * Set a reminder from the app (the composer, `Mod+Shift+R`, or a scheduled
 * send going out). The kept copy is the cached thread when there is one,
 * else the thread the caller had, with the message just sent added.
 */
export async function remindOnThread(
    threadId: string,
    input: { remindAt: string; trigger: ReminderTrigger; thread?: EmailThreadSnapshot; sent?: SentMessage },
    deps: {
        accountEmail: () => Promise<string | null>;
        cached: (threadId: string) => EmailThreadSnapshot | undefined;
        threadUrl: (threadId: string) => Promise<string>;
    } = defaultDeps,
    now: Date = new Date(),
): Promise<{ ok: boolean; error?: string }> {
    let self: string | null = null;
    try {
        self = await deps.accountEmail();
    } catch {
        self = null;
    }
    const base = deps.cached(threadId) ?? input.thread;
    const snapshot = input.sent
        ? withSentMessage(threadId, base, input.sent, self, now, base?.threadUrl ?? await deps.threadUrl(threadId))
        : base;
    return setReminder(threadId, { remindAt: input.remindAt, trigger: input.trigger, self, snapshot }, now.getTime());
}

const defaultDeps = {
    accountEmail: async () => (await import('./dispatcher.js')).getAccountEmail(),
    // A live binding: store.ts imports this file, and is loaded by call time.
    cached: (threadId: string) => readCachedSnapshot(threadId)?.snapshot,
    // The same links the syncs write (sync_gmail.ts, sync_outlook.ts).
    threadUrl: async (threadId: string) => {
        const provider = await (await import('./active-provider.js')).getActiveEmailProviderId();
        return provider === 'microsoft' ? 'https://outlook.office.com/mail/' : `https://mail.google.com/mail/u/0/#all/${threadId}`;
    },
};
