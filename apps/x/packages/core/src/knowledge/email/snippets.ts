import fs from 'fs';
import path from 'path';
import { randomUUID } from 'crypto';
import { WorkDir } from '../../config/config.js';

// Snippets (2026-12-18, Superhuman-style quick templates in the local email
// composer): named bodies the user inserts with `;` or Mod+;. They live on
// this machine only, in one file in the workdir, like snoozes. They belong to
// the user rather than to a mailbox, so switching email provider keeps them.

export const SNIPPETS_FILE = path.join(WorkDir, 'email_snippets.json');

const MAX_NAME = 80;
const MAX_BODY = 20_000;

export interface EmailSnippet {
    id: string;
    name: string;
    body: string;
    updatedAt: string;
}

export function listSnippets(): EmailSnippet[] {
    try {
        const parsed = JSON.parse(fs.readFileSync(SNIPPETS_FILE, 'utf-8')) as { snippets?: unknown };
        const list = Array.isArray(parsed?.snippets) ? parsed.snippets as EmailSnippet[] : [];
        return list
            .filter((s) => s && typeof s.id === 'string' && typeof s.name === 'string' && typeof s.body === 'string')
            .sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }));
    } catch {
        return [];
    }
}

function writeSnippets(snippets: EmailSnippet[]): void {
    fs.mkdirSync(path.dirname(SNIPPETS_FILE), { recursive: true });
    const tmp = `${SNIPPETS_FILE}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ snippets }, null, 2));
    fs.renameSync(tmp, SNIPPETS_FILE);
}

/** Create (no id) or replace (id) a snippet. Names are unique, ignoring case. */
export function saveSnippet(input: { id?: string; name: string; body: string }, now: Date = new Date()):
    { ok: true; snippet: EmailSnippet } | { ok: false; error: string } {
    const name = input.name.trim();
    const body = input.body.replace(/\s+$/, '');
    if (!name) return { ok: false, error: 'Give the snippet a name.' };
    if (name.length > MAX_NAME) return { ok: false, error: `Names are at most ${MAX_NAME} characters.` };
    if (!body.trim()) return { ok: false, error: 'The snippet is empty.' };
    if (body.length > MAX_BODY) return { ok: false, error: 'The snippet is too long.' };
    try {
        const all = listSnippets();
        if (input.id && !all.some((s) => s.id === input.id)) return { ok: false, error: 'That snippet no longer exists.' };
        const clash = all.find((s) => s.id !== input.id && s.name.toLowerCase() === name.toLowerCase());
        if (clash) return { ok: false, error: `A snippet named “${clash.name}” already exists.` };
        const snippet: EmailSnippet = { id: input.id ?? randomUUID(), name, body, updatedAt: now.toISOString() };
        writeSnippets([...all.filter((s) => s.id !== snippet.id), snippet]);
        return { ok: true, snippet };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}

export function deleteSnippet(id: string): { ok: boolean; error?: string } {
    try {
        const all = listSnippets();
        if (!all.some((s) => s.id === id)) return { ok: true };
        writeSnippets(all.filter((s) => s.id !== id));
        return { ok: true };
    } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
}
