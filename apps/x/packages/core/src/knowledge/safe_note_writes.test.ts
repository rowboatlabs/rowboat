import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

// What writes to a note besides the editor never undoes an edit made meanwhile
// (2026-12-27, safe note saves).

let root: string;
let history: typeof import('./version_history.js');
let workspace: typeof import('../workspace/workspace.js');
let update: typeof import('../filesystem/update-text-file.js');
let tasks: typeof import('./inline_tasks.js');

beforeAll(async () => {
    root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-notes-')));
    vi.stubEnv('ROWBOAT_WORKDIR', root);
    vi.resetModules();
    await fs.mkdir(path.join(root, 'knowledge'), { recursive: true });
    history = await import('./version_history.js');
    workspace = await import('../workspace/workspace.js');
    update = await import('../filesystem/update-text-file.js');
    tasks = await import('./inline_tasks.js');
}, 60_000);
afterAll(async () => {
    vi.unstubAllEnvs();
    await fs.rm(root, { recursive: true, force: true });
});

const at = (name: string) => path.join(root, 'knowledge', name);

describe('updateTextFile', () => {
    it('changes the file as the write ahead of it left it, and fails a stale one behind it', async () => {
        await fs.writeFile(at('a.md'), '');
        const add = (text: string) => update.updateTextFile(at('a.md'), async (now) => {
            await new Promise((r) => setTimeout(r, 5));
            return now + text;
        });
        await Promise.all([add('1'), add('2'), add('3')]);
        expect(await fs.readFile(at('a.md'), 'utf8')).toBe('123');
        const { etag } = await workspace.readFile('knowledge/a.md');
        const results = await Promise.allSettled([add('4'), workspace.writeFile('knowledge/a.md', 'stale', { encoding: 'utf8', expectedEtag: etag })]);
        expect(results.map((r) => r.status)).toEqual(['fulfilled', 'rejected']);
        expect(await fs.readFile(at('a.md'), 'utf8')).toBe('1234');
    });
});

describe('restoring an old version', () => {
    it('puts edits that were not in history yet into it first', async () => {
        await fs.writeFile(at('b.md'), 'old');
        await history.initRepo();
        const [first] = await history.getFileHistory('b.md');
        await fs.writeFile(at('b.md'), 'an edit from a minute ago');
        await history.restoreFile('b.md', first!.oid);
        expect(await fs.readFile(at('b.md'), 'utf8')).toBe('old');
        const versions = await Promise.all((await history.getFileHistory('b.md')).map((c) => history.getFileAtCommit('b.md', c.oid)));
        expect(versions).toEqual(['old', 'an edit from a minute ago', 'old']);
    });
});

describe('a finished @rowboat task', () => {
    const block = (data: object) => '```task\n' + JSON.stringify(data) + '\n```';
    const task = { instruction: 'sum up', targetId: null, lastRunAt: null };
    const note = (...body: string[]) => `---\nlive_note: true\n---\n${body.join('\n')}`;

    it('lands under its block in the note as it is now', () => {
        const now = note('typed above', '', block({ instruction: 'sum up' }), 'typed below');
        expect(tasks.applyTaskResult(now, task, 'RESULT', 'T')).toBe(
            `---\nlive_note: false\n---\ntyped above\n\n${block({ instruction: 'sum up', lastRunAt: 'T' })}\n\nRESULT\ntyped below`);
    });

    it('fills its target region, even one above a block written over several lines', () => {
        const target = { instruction: 'sum up', targetId: 'x' };
        const now = note('<!--task-target:x-->', 'old', '<!--/task-target:x-->', '```task', JSON.stringify(target, null, 2), '```', 'mine');
        expect(tasks.applyTaskResult(now, { ...task, targetId: 'x' }, 'NEW', 'T')).toBe(
            `---\nlive_note: false\n---\n<!--task-target:x-->\nNEW\n<!--/task-target:x-->\n${block({ ...target, lastRunAt: 'T' })}\nmine`);
    });

    it('is dropped if the task was removed or reworded', () => {
        expect(tasks.applyTaskResult(note('nothing here'), task, 'RESULT', 'T')).toBeNull();
        expect(tasks.applyTaskResult(note(block({ instruction: 'sum up briefly' })), task, 'RESULT', 'T')).toBeNull();
    });
});
