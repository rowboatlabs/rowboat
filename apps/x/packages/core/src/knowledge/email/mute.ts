import fs from 'fs';
import path from 'path';
import { WorkDir } from '../../config/config.js';
import type { ThreadActionResult } from './provider.js';

// Mute (2026-12-20, Day 3 10:00 IST email cycle, Shift+M): a muted thread is
// archived and stays out of the inbox, including when later replies arrive.
// The list lives on this machine in one small file beside snoozes. Muting
// archives at the provider too (the renderer runs the usual archive with undo).
// A reply adds the thread back to the provider's inbox, so the sync archives
// it again (rearchiveMutedThreads). Until then the inbox lists hide it and it
// sends no notification. Unmuting only removes the entry: the thread comes
// back with its next message, as in Gmail.

export const MUTE_FILE = path.join(WorkDir, 'email_muted.json');

const MAX_ENTRIES = 5000;

export interface MuteEntry {
    /** ISO time the user muted it. */
    mutedAt: string;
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

export function muteThread(threadId: string, nowMs: number = Date.now()): { ok: boolean; error?: string } {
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
        map[threadId] = { mutedAt: new Date(nowMs).toISOString() };
        writeMutes(map);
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
): Promise<string[]> {
    const mutes = readMutes();
    const muted = threadIds.filter((id) => isThreadMuted(id, mutes));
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
