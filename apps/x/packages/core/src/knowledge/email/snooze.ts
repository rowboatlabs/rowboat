import fs from 'fs';
import path from 'path';
import { WorkDir } from '../../config/config.js';

// Snooze (2026-12-18, Superhuman-style triage in the local email view): a
// snoozed thread leaves the inbox until a chosen time, then comes back on
// top. Snoozes live only on this machine, in one small file beside the inbox
// cache. The mailbox itself is untouched, so Gmail and Outlook behave alike
// and nothing has to be undone at the provider when a snooze ends.
//
// A snooze ends when its time passes ("woken") or when the thread gets a
// message newer than the snooze, since a reply is worth seeing now. A woken
// entry is kept for a while so the thread sorts by its wake time and lands at
// the top of the inbox rather than back at its old date.

export const SNOOZE_FILE = path.join(WorkDir, 'email_snoozes.json');

// How long a woken entry keeps floating its thread before it is pruned.
const WOKEN_KEEP_MS = 14 * 24 * 60 * 60 * 1000;

export interface SnoozeEntry {
    /** ISO time the thread comes back. */
    until: string;
    /** ISO time the user snoozed it. */
    snoozedAt: string;
}

export type SnoozeMap = Record<string, SnoozeEntry>;

export function readSnoozes(): SnoozeMap {
    try {
        const parsed = JSON.parse(fs.readFileSync(SNOOZE_FILE, 'utf-8')) as unknown;
        return parsed && typeof parsed === 'object' ? parsed as SnoozeMap : {};
    } catch {
        return {};
    }
}

function writeSnoozes(map: SnoozeMap): void {
    fs.mkdirSync(path.dirname(SNOOZE_FILE), { recursive: true });
    const tmp = `${SNOOZE_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(map, null, 2));
    fs.renameSync(tmp, SNOOZE_FILE);
}

function prune(map: SnoozeMap, nowMs: number): SnoozeMap {
    const out: SnoozeMap = {};
    for (const [threadId, entry] of Object.entries(map)) {
        const untilMs = Date.parse(entry.until);
        if (!Number.isFinite(untilMs)) continue;
        if (untilMs + WOKEN_KEEP_MS < nowMs) continue;
        out[threadId] = entry;
    }
    return out;
}

export function snoozeThread(threadId: string, until: string, nowMs: number = Date.now()): { ok: boolean; error?: string } {
    const untilMs = Date.parse(until);
    if (!Number.isFinite(untilMs)) return { ok: false, error: 'Invalid snooze time.' };
    if (untilMs <= nowMs) return { ok: false, error: 'Snooze time must be in the future.' };
    try {
        const map = prune(readSnoozes(), nowMs);
        map[threadId] = { until: new Date(untilMs).toISOString(), snoozedAt: new Date(nowMs).toISOString() };
        writeSnoozes(map);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function unsnoozeThread(threadId: string): { ok: boolean; error?: string } {
    try {
        const map = readSnoozes();
        if (!(threadId in map)) return { ok: true };
        delete map[threadId];
        writeSnoozes(map);
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export type SnoozeState =
    | { kind: 'none' }
    /** Hidden from the inbox until `untilMs`. */
    | { kind: 'snoozed'; untilMs: number }
    /** Back in the inbox; sorts as if it arrived at `wokeMs`. */
    | { kind: 'woken'; wokeMs: number };

/**
 * Where a thread stands, given its snooze entry and the date of its latest
 * message. A message newer than the snooze ends it early.
 */
export function snoozeState(entry: SnoozeEntry | undefined, latestMessageMs: number, nowMs: number): SnoozeState {
    if (!entry) return { kind: 'none' };
    const untilMs = Date.parse(entry.until);
    const snoozedAtMs = Date.parse(entry.snoozedAt);
    if (!Number.isFinite(untilMs)) return { kind: 'none' };
    if (Number.isFinite(snoozedAtMs) && latestMessageMs > snoozedAtMs) return { kind: 'none' };
    if (untilMs > nowMs) return { kind: 'snoozed', untilMs };
    return { kind: 'woken', wokeMs: untilMs };
}
