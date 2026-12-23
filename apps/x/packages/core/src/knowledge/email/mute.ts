import fs from 'fs';
import path from 'path';
import { WorkDir } from '../../config/config.js';
import type { ThreadActionResult } from './provider.js';
import { readCachedSnapshot, type EmailThreadSnapshot } from './store.js';
import { clearReminder, compactSnapshot } from './reminders.js';
import { unsnoozeThread } from './snooze.js';
import { senderAddress } from '@x/shared/dist/email-vip.js';

// Mute (2026-12-20, Day 3 10:00 IST email cycle, Shift+M): a muted thread is
// archived and stays out of the inbox, including when later replies arrive.
// The list lives on this machine in one small file beside snoozes. Muting
// archives at the provider too (the renderer runs the usual archive with undo).
// A reply adds the thread back to the provider's inbox, so the sync archives
// it again (rearchiveMutedThreads). Until then the inbox lists hide it and it
// sends no notification. Unmuting only removes the entry: the thread comes
// back with its next message, as in Gmail.
//
// The Muted view (2026-12-20, Day 3 12:00 IST cycle, `g m`): archiving drops
// the thread from the inbox cache, so each entry keeps a compact copy of the
// thread to list from, refreshed whenever a sync brings it back. A new
// message that has the user's own address in To: (not only Cc:, not a list)
// unmutes the thread and leaves it in the inbox, as Gmail does
// (unmuteDirectlyAddressed).

interface UnmuteDeps {
    accountEmail: () => Promise<string | null>;
    cached: (threadId: string) => EmailThreadSnapshot | undefined;
}

const defaultDeps: UnmuteDeps = {
    accountEmail: async () => (await import('./dispatcher.js')).getAccountEmail(),
    cached: (threadId: string) => readCachedSnapshot(threadId)?.snapshot,
};

export const MUTE_FILE = path.join(WorkDir, 'email_muted.json');

const MAX_ENTRIES = 5000;

export interface MuteEntry {
    /** ISO time the user muted it. */
    mutedAt: string;
    /** Compact copy of the thread (reminders compactSnapshot), for the Muted view. */
    snapshot?: EmailThreadSnapshot;
}

export type MuteMap = Record<string, MuteEntry>;

export function readMutes(): MuteMap {
    try {
        const parsed = JSON.parse(fs.readFileSync(MUTE_FILE, 'utf-8')) as unknown;
        return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed as MuteMap : {};
    } catch {
        return {};
    }
}

function writeMutes(map: MuteMap): void {
    fs.mkdirSync(path.dirname(MUTE_FILE), { recursive: true });
    const tmp = `${MUTE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
    fs.renameSync(tmp, MUTE_FILE);
}

export function isThreadMuted(threadId: string, mutes: MuteMap = readMutes()): boolean {
    return Object.prototype.hasOwnProperty.call(mutes, threadId);
}

export function listMutedThreadIds(): string[] {
    return Object.keys(readMutes());
}

export function muteThread(
    threadId: string,
    nowMs: number = Date.now(),
    // A live binding: store.ts imports this file, and is loaded by call time.
    snapshot: EmailThreadSnapshot | undefined = readCachedSnapshot(threadId)?.snapshot,
): { ok: boolean; error?: string } {
    if (!threadId) return { ok: false, error: 'Missing thread.' };
    try {
        const map = readMutes();
        if (isThreadMuted(threadId, map)) return { ok: true };
        // Over the cap, the oldest mutes go first.
        const ids = Object.keys(map);
        if (ids.length >= MAX_ENTRIES) {
            ids.sort((a, b) => Date.parse(map[a]!.mutedAt) - Date.parse(map[b]!.mutedAt));
            for (const id of ids.slice(0, ids.length - MAX_ENTRIES + 1)) delete map[id];
        }
        map[threadId] = { mutedAt: new Date(nowMs).toISOString(), ...(snapshot ? { snapshot: compactSnapshot(snapshot) } : {}) };
        writeMutes(map);
        // Muting says you are done with the thread (2026-12-20, Day 3 18:00 IST
        // state-clash pass). A follow-up reminder or snooze left on it would
        // list in Reminders / Snoozed, set the renderer's wake timer, and come
        // back on top the moment it is unmuted. Best effort: the mute stands
        // either way, and the lists skip muted threads regardless.
        clearReminder(threadId);
        unsnoozeThread(threadId);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function unmuteThread(threadId: string): { ok: boolean; error?: string } {
    try {
        const map = readMutes();
        if (!isThreadMuted(threadId, map)) return { ok: true };
        delete map[threadId];
        writeMutes(map);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Archive again any muted thread a sync just brought back to the inbox. Each
 * provider passes its own archive. Failures are logged and retried on the
 * next sync that touches the thread; the lists keep it hidden meanwhile.
 */
export async function rearchiveMutedThreads(
    threadIds: string[],
    archive: (threadId: string) => Promise<ThreadActionResult>,
    deps: UnmuteDeps = defaultDeps,
): Promise<string[]> {
    // Mail To: the user stays in the inbox; only the rest goes back out.
    await unmuteDirectlyAddressed(threadIds, deps);
    const mutes = readMutes();
    const muted = threadIds.filter((id) => isThreadMuted(id, mutes));
    // Keep the view's copy current before the archive drops the cached one.
    let refreshed = false;
    for (const threadId of muted) {
        const cached = readCachedSnapshot(threadId)?.snapshot;
        if (!cached) continue;
        mutes[threadId] = { ...mutes[threadId]!, snapshot: compactSnapshot(cached) };
        refreshed = true;
    }
    if (refreshed) {
        try { writeMutes(mutes); } catch (err) { console.warn('[Email mute] snapshot refresh failed:', err); }
    }
    const done: string[] = [];
    for (const threadId of muted) {
        try {
            const result = await archive(threadId);
            if (result.ok) done.push(threadId);
            else console.warn(`[Email mute] re-archive failed for ${threadId}: ${result.error ?? 'unknown error'}`);
        } catch (err) {
            console.warn(`[Email mute] re-archive failed for ${threadId}:`, err);
        }
    }
    return done;
}

/** Every address in a To/Cc header, bare and lowercased. */
export function headerAddresses(header: string | undefined): string[] {
    if (!header) return [];
    return (header.match(/[^\s<>,;"']+@[^\s<>,;"']+/g) ?? []).map((a) => senderAddress(a));
}

/**
 * Whether someone else wrote to the user directly (their address in To:)
 * on the thread after it was muted. Cc and mailing lists do not count.
 */
export function directlyAddressed(snapshot: EmailThreadSnapshot | undefined, mutedAt: string, self: string | null): boolean {
    if (!snapshot || !self) return false;
    const me = self.toLowerCase();
    const sinceMs = Date.parse(mutedAt);
    return snapshot.messages.some((m) => {
        if (m.isDraft) return false;
        const at = Date.parse(m.date ?? '');
        if (!Number.isFinite(at) || !Number.isFinite(sinceMs) || at <= sinceMs) return false;
        if (senderAddress(m.from) === me) return false;
        return headerAddresses(m.to).includes(me);
    });
}


/**
 * Unmute the muted threads among `threadIds` that a new message addresses to
 * the user directly. Runs in the sync before notifications and the re-archive,
 * so the thread stays in the inbox and notifies as usual. Returns their ids.
 */
export async function unmuteDirectlyAddressed(
    threadIds: string[],
    deps: UnmuteDeps = defaultDeps,
): Promise<string[]> {
    const mutes = readMutes();
    const muted = threadIds.filter((id) => isThreadMuted(id, mutes));
    if (muted.length === 0) return [];
    let self: string | null = null;
    try {
        self = await deps.accountEmail();
    } catch {
        self = null;
    }
    if (!self) return [];
    const released = muted.filter((id) => directlyAddressed(deps.cached(id), mutes[id]!.mutedAt, self));
    if (released.length === 0) return [];
    for (const id of released) delete mutes[id];
    try {
        writeMutes(mutes);
    } catch (err) {
        console.warn('[Email mute] auto-unmute failed:', err);
        return [];
    }
    return released;
}

/**
 * The Muted view: muted threads, most recently muted first, each stamped
 * `muted`. The cached copy wins when the thread is in the inbox cache;
 * entries with no copy at all (muted before 2026-12-20) are left out.
 */
export function listMutedThreads(): EmailThreadSnapshot[] {
    const out: Array<{ mutedMs: number; snapshot: EmailThreadSnapshot }> = [];
    for (const [threadId, entry] of Object.entries(readMutes())) {
        const snapshot = readCachedSnapshot(threadId)?.snapshot ?? entry?.snapshot;
        if (!snapshot) continue;
        out.push({ mutedMs: Date.parse(entry.mutedAt) || 0, snapshot: { ...snapshot, threadId, muted: true } });
    }
    out.sort((a, b) => b.mutedMs - a.mutedMs);
    return out.map((e) => e.snapshot);
}
