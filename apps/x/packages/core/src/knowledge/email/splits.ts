import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import {
    EmailSplitSchema, MAX_SPLITS, isEmptyFilter, normalizeSplitFilter, type EmailSplit,
} from '@x/shared/dist/email-splits.js';
import { WorkDir } from '../../config/config.js';

// Custom split inboxes (2026-12-19, 18:00 IST email cycle, Custom Split
// Inboxes & Multi-Tab Triage): saved filters the inbox shows as tabs after
// VIP. Local to this machine, in one workdir file like VIPs and snippets, and
// kept across a change of email provider. The matching rule and its
// precedence are shared (@x/shared email-splits), so the renderer's tabs agree
// with the counts and the "Archive all" core works out here.

export const SPLITS_FILE = path.join(WorkDir, 'email_splits.json');

type SplitResult = { ok: true; splits: EmailSplit[] } | { ok: false; error: string };

/** Every saved split, valid ones only, in tab order. */
export function listSplits(): EmailSplit[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(SPLITS_FILE, 'utf-8')) as { splits?: unknown };
        const raw = Array.isArray(parsed?.splits) ? parsed.splits : [];
        const out: EmailSplit[] = [];
        const ids = new Set<string>();
        for (const value of raw) {
            const parsedSplit = EmailSplitSchema.safeParse(value);
            if (!parsedSplit.success || ids.has(parsedSplit.data.id)) continue;
            ids.add(parsedSplit.data.id);
            out.push({ ...parsedSplit.data, filter: normalizeSplitFilter(parsedSplit.data.filter) });
        }
        return out.sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
    } catch {
        return [];
    }
}

function writeSplits(splits: EmailSplit[]): void {
    fs.mkdirSync(path.dirname(SPLITS_FILE), { recursive: true });
    const tmp = `${SPLITS_FILE}.tmp`;
    // Orders are rewritten 0..n-1, so the file always says the tab order plainly.
    const ordered = [...splits].sort((a, b) => a.order - b.order).map((s, i) => ({ ...s, order: i }));
    fs.writeFileSync(tmp, JSON.stringify({ splits: ordered }, null, 2));
    fs.renameSync(tmp, SPLITS_FILE);
}

function validate(input: unknown, taken: EmailSplit[]): { ok: true; split: EmailSplit } | { ok: false; error: string } {
    const parsed = EmailSplitSchema.safeParse(input);
    if (!parsed.success) return { ok: false, error: 'Give the split a name of at most 40 characters.' };
    const split = { ...parsed.data, name: parsed.data.name.trim(), filter: normalizeSplitFilter(parsed.data.filter) };
    if (!split.name) return { ok: false, error: 'Give the split a name.' };
    if (isEmptyFilter(split.filter)) return { ok: false, error: 'Add a sender, a domain, a keyword or a category.' };
    const clash = taken.find((s) => s.id !== split.id && s.name.toLowerCase() === split.name.toLowerCase());
    if (clash) return { ok: false, error: `A split named “${clash.name}” already exists.` };
    return { ok: true, split };
}

/** Create (no id: it goes last) or replace (id) one split. */
export function saveSplit(input: Omit<Partial<EmailSplit>, 'id'> & { id?: string; name: string }): SplitResult {
    try {
        const all = listSplits();
        if (input.id && !all.some((s) => s.id === input.id)) return { ok: false, error: 'That split no longer exists.' };
        if (!input.id && all.length >= MAX_SPLITS) return { ok: false, error: `At most ${MAX_SPLITS} splits.` };
        const existing = all.find((s) => s.id === input.id);
        const result = validate({
            ...existing,
            ...input,
            id: input.id ?? randomUUID(),
            order: input.order ?? existing?.order ?? (all.length ? Math.max(...all.map((s) => s.order)) + 1 : 0),
        }, all);
        if (!result.ok) return result;
        writeSplits([...all.filter((s) => s.id !== result.split.id), result.split]);
        return { ok: true, splits: listSplits() };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function deleteSplit(id: string): SplitResult {
    try {
        const all = listSplits();
        writeSplits(all.filter((s) => s.id !== id));
        return { ok: true, splits: listSplits() };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

/**
 * Replace the whole list: a reorder, a "move sender to split" worked out by
 * the renderer (shared moveSenderToSplit), and the undo of either. All or
 * nothing: one invalid split refuses the lot.
 */
export function setSplits(input: unknown[]): SplitResult {
    try {
        if (input.length > MAX_SPLITS) return { ok: false, error: `At most ${MAX_SPLITS} splits.` };
        const out: EmailSplit[] = [];
        for (const value of input) {
            const result = validate(value, out);
            if (!result.ok) return result;
            if (out.some((s) => s.id === result.split.id)) return { ok: false, error: 'Two splits share an id.' };
            out.push(result.split);
        }
        writeSplits(out);
        return { ok: true, splits: listSplits() };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
