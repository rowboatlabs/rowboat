import fs from 'fs';
import path from 'path';
import { normalizeVipEntry } from '@x/shared/dist/email-vip.js';
import { WorkDir } from '../../config/config.js';

// VIP senders (2026-12-18, 18:00 IST email cycle, Split Inbox / VIP triage):
// addresses and @domains whose threads are always Important, whatever the
// classifier said. Local to this machine, in one workdir file like snippets
// and snoozes, and kept across a change of email provider. The matching rule
// is shared (@x/shared email-vip) so the renderer's chip agrees with core.

export const VIP_FILE = path.join(WorkDir, 'email_vip.json');

const MAX_ENTRIES = 2000;

export function listVips(): string[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(VIP_FILE, 'utf-8')) as { entries?: unknown };
        const raw = Array.isArray(parsed?.entries) ? parsed.entries : [];
        const out = new Set<string>();
        for (const value of raw) {
            const entry = typeof value === 'string' ? normalizeVipEntry(value) : null;
            if (entry) out.add(entry);
        }
        return [...out].sort();
    } catch {
        return [];
    }
}

function writeVips(entries: string[]): void {
    fs.mkdirSync(path.dirname(VIP_FILE), { recursive: true });
    const tmp = `${VIP_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ entries: [...entries].sort() }, null, 2));
    fs.renameSync(tmp, VIP_FILE);
}

/** Add (vip true) or remove an address or @domain. Idempotent. */
export function setVip(input: string, vip: boolean): { ok: true; entries: string[] } | { ok: false; error: string } {
    const entry = normalizeVipEntry(input);
    if (!entry) return { ok: false, error: 'That is not an email address or @domain.' };
    try {
        const all = listVips();
        const has = all.includes(entry);
        if (vip === has) return { ok: true, entries: all };
        if (vip && all.length >= MAX_ENTRIES) return { ok: false, error: `At most ${MAX_ENTRIES} VIPs.` };
        const next = vip ? [...all, entry] : all.filter((e) => e !== entry);
        writeVips(next);
        return { ok: true, entries: listVips() };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
