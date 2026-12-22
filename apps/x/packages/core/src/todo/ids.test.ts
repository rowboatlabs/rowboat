import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { TodoItem, TodoList } from '@x/shared/dist/todo.js';
import { ensureIds, isItemId, parseLineMeta, parseTodoFile, serializeTodoFile } from './fileops.js';

// Stable ids and trailing metadata tokens (2026-12-21, sprint T1).
//
// WorkDir is mocked before fileops loads: the real config module starts
// async work (git init of knowledge/) that would otherwise land in a
// test's temp dir while it is being removed.
vi.mock('../config/config.js', () => ({ WorkDir: path.join(os.tmpdir(), 'rowboat-todo-ids-unused') }));

function items(list: TodoList): TodoItem[] {
    return list.blocks.flatMap(b => (b.kind === 'item' ? [b.item] : []));
}

describe('line metadata', () => {
    it('reads due, snooze, priority, marker and id from the end of the line', () => {
        expect(parseLineMeta('call Sam due:2026-12-22 snooze:2026-12-21 !1 (via rowboat) <!-- id:tabc12345 -->')).toEqual({
            text: 'call Sam',
            id: 'tabc12345',
            proposed: true,
            due: '2026-12-22',
            snoozeUntil: '2026-12-21',
            priority: 1,
        });
    });

    it('reads a source link among the tokens (sprint T6)', () => {
        expect(parseLineMeta('send the deck due:2026-12-23 from:[Re: Q3](gmail_sync/abc.md) (via rowboat) <!-- id:tabc12345 -->')).toEqual({
            text: 'send the deck',
            id: 'tabc12345',
            proposed: true,
            due: '2026-12-23',
            source: { label: 'Re: Q3', path: 'gmail_sync/abc.md' },
        });
        expect(parseLineMeta('read from:[x](y.md) slowly')).toMatchObject({ text: 'read from:[x](y.md) slowly' });
    });

    it('accepts the tokens in any order', () => {
        expect(parseLineMeta('ship it !2 due:2027-01-05')).toMatchObject({ text: 'ship it', priority: 2, due: '2027-01-05' });
    });

    it('leaves tokens inside the sentence as text', () => {
        const meta = parseLineMeta('reply !1 to due:2026-12-22 thread then rest');
        expect(meta).toEqual({ text: 'reply !1 to due:2026-12-22 thread then rest', proposed: false });
    });

    it('keeps a line that is only tokens as text', () => {
        expect(parseLineMeta('!1').text).toBe('!1');
        expect(parseLineMeta('due:2026-12-22').text).toBe('due:2026-12-22');
    });

    it('does not take !4 or a malformed date', () => {
        expect(parseLineMeta('x !4').text).toBe('x !4');
        expect(parseLineMeta('x due:2026-1-2').text).toBe('x due:2026-1-2');
    });

    // 2026-12-22, sprint T5: a due or snooze can carry a local time.
    it('reads a due or snooze with a time, and a day-only one as before', () => {
        expect(parseLineMeta('call Sam due:2026-12-26T15:00 !1')).toMatchObject({ text: 'call Sam', due: '2026-12-26T15:00', priority: 1 });
        expect(parseLineMeta('ping snooze:2026-12-23t09:30')).toMatchObject({ text: 'ping', snoozeUntil: '2026-12-23T09:30' });
        expect(parseLineMeta('ship due:2026-12-26')).toMatchObject({ text: 'ship', due: '2026-12-26' });
    });

    it('leaves an impossible date or time in the text', () => {
        expect(parseLineMeta('x due:2026-02-30')).toEqual({ text: 'x due:2026-02-30', proposed: false });
        expect(parseLineMeta('x due:2026-12-26T25:00')).toEqual({ text: 'x due:2026-12-26T25:00', proposed: false });
        expect(parseLineMeta('x due:2026-12-26T9:00')).toEqual({ text: 'x due:2026-12-26T9:00', proposed: false });
    });

    it('round-trips times byte-for-byte', () => {
        const md = '- [ ] call Sam due:2026-12-26T15:00 snooze:2026-12-24T08:00 !1 <!-- id:tabc12345 -->\n';
        expect(serializeTodoFile(parseTodoFile(md))).toBe(md);
    });

    it('round-trips a file with metadata byte-for-byte', () => {
        const md = [
            '- [ ] call Sam due:2026-12-22 !1 <!-- id:tabc12345 -->',
            '  - → needs you: which number?',
            '  - [x] find number snooze:2026-12-23 <!-- id:tdef67890 -->',
            '- [ ] plain line from before ids',
            '- [ ] proposal !3 (via rowboat) <!-- id:tghi24680 -->',
            '',
        ].join('\n');
        expect(serializeTodoFile(parseTodoFile(md))).toBe(md);
    });
});

describe('ensureIds', () => {
    it('gives every id-less line an id and reports the text key it replaced', () => {
        const list = parseTodoFile('- [ ] Build deck\n  - [ ] Research TAM\n- [ ] kept <!-- id:tabc12345 -->\n');
        const migrated = ensureIds(list);
        const [deck, kept] = items(list);
        expect(isItemId(deck.key)).toBe(true);
        expect(isItemId(deck.children[0].key)).toBe(true);
        expect(kept.key).toBe('tabc12345');
        expect(migrated).toEqual([
            { from: 'build deck', to: deck.key },
            { from: 'build deck :: research tam', to: deck.children[0].key },
        ]);
        // The ids are written, and read back unchanged.
        const again = parseTodoFile(serializeTodoFile(list));
        expect(ensureIds(again)).toEqual([]);
        expect(items(again).map(i => i.key)).toEqual([deck.key, 'tabc12345']);
    });

    it('splits identical lines into distinct items', () => {
        const list = parseTodoFile('- [ ] same\n- [ ] same\n');
        ensureIds(list);
        const [a, b] = items(list);
        expect(a.key).not.toBe(b.key);
    });

    it('re-ids a copied line whose id is already taken', () => {
        const list = parseTodoFile('- [ ] a <!-- id:tabc12345 -->\n- [ ] a copy <!-- id:tabc12345 -->\n');
        const migrated = ensureIds(list);
        const [a, copy] = items(list);
        expect(a.key).toBe('tabc12345');
        expect(copy.key).not.toBe('tabc12345');
        expect(migrated).toEqual([{ from: 'a copy', to: copy.key }]);
    });
});

describe('todo.md with ids on disk', () => {
    let root: string;
    const todoPath = () => path.join(root, 'todo.md');
    const indexPath = () => path.join(root, 'todo', 'sessions.json');

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-todo-ids-'));
        vi.resetModules();
        vi.doMock('../config/config.js', () => ({ WorkDir: root }));
    });
    afterEach(async () => {
        vi.doUnmock('../config/config.js');
        vi.resetModules();
        await fs.rm(root, { recursive: true, force: true });
    });

    it('migrates an old file and its threads on first read', async () => {
        await fs.writeFile(todoPath(), '- [ ] @rowboat research pricing\n  - [ ] @rowboat find sources\n- [ ] untouched\n');
        await fs.mkdir(path.dirname(indexPath()), { recursive: true });
        await fs.writeFile(indexPath(), JSON.stringify({
            '@rowboat research pricing': 'session-a',
            '@rowboat research pricing :: @rowboat find sources': 'session-b',
            'something archived': 'session-c',
        }));
        const todos = await import('./fileops.js');
        const list = await todos.readTodo();
        const [pricing] = items(list);
        const sources = pricing.children[0];

        const disk = await fs.readFile(todoPath(), 'utf8');
        expect(disk).toContain(`- [ ] @rowboat research pricing <!-- id:${pricing.key} -->`);
        expect(disk).toContain(`  - [ ] @rowboat find sources <!-- id:${sources.key} -->`);
        expect(JSON.parse(await fs.readFile(indexPath(), 'utf8'))).toEqual({
            [pricing.key]: 'session-a',
            [sources.key]: 'session-b',
            'something archived': 'session-c',
        });
        // A second read changes nothing.
        expect(items(await todos.readTodo()).map(i => i.key)).toEqual(items(list).map(i => i.key));
        expect(await fs.readFile(todoPath(), 'utf8')).toBe(disk);
    });

    it('keeps the id, receipts and thread when the renderer renames an item', async () => {
        await fs.writeFile(todoPath(), '- [ ] @rowboat draft memo <!-- id:tabc12345 -->\n  - → [Memo](knowledge/memo.md) — first draft\n');
        const todos = await import('./fileops.js');
        const { setSessionId, getSessionId } = await import('./session-index.js');
        await setSessionId('tabc12345', 'session-memo');
        await todos.updateItem('tabc12345', { text: '@rowboat draft the Q1 memo' });

        const found = await todos.findItem('tabc12345');
        expect(found?.item.text).toBe('@rowboat draft the Q1 memo');
        expect(found?.item.receipts).toHaveLength(1);
        expect(await getSessionId(found!.item.key)).toBe('session-memo');
    });

    it('still finds an item by its line text (the item agent reports that way)', async () => {
        await fs.writeFile(todoPath(), '- [ ] Plan offsite <!-- id:tabc12345 -->\n  - [ ] @rowboat book venue <!-- id:tdef67890 -->\n');
        const todos = await import('./fileops.js');
        expect(await todos.attachReceipt('plan offsite :: @rowboat book venue', { kind: 'result', text: 'Booked', links: [] }, { check: true })).toBe(true);
        expect(await todos.attachReceipt('Plan Offsite', { kind: 'result', text: 'Planned', links: [] })).toBe(true);
        const disk = await fs.readFile(todoPath(), 'utf8');
        expect(disk).toBe([
            '- [ ] Plan offsite <!-- id:tabc12345 -->',
            '  - → Planned',
            '  - [x] @rowboat book venue <!-- id:tdef67890 -->',
            '    - → Booked',
            '',
        ].join('\n'));
    });

    it('turns typed tokens into fields when adding', async () => {
        await fs.writeFile(todoPath(), '');
        const todos = await import('./fileops.js');
        const item = await todos.addItem('call Sam   due:2026-12-22 !1');
        expect(item).toMatchObject({ text: 'call Sam', due: '2026-12-22', priority: 1 });
        expect(isItemId(item.key)).toBe(true);
        const sub = await todos.addSubItem(item.key, 'find number snooze:2026-12-21');
        expect(sub).toMatchObject({ text: 'find number', snoozeUntil: '2026-12-21' });
        expect(await fs.readFile(todoPath(), 'utf8')).toBe(
            `- [ ] call Sam due:2026-12-22 !1 <!-- id:${item.key} -->\n  - [ ] find number snooze:2026-12-21 <!-- id:${sub!.key} -->\n`,
        );
    });

    it('dismisses and restores an item by id, keeping the id', async () => {
        await fs.writeFile(todoPath(), '- [ ] keep me due:2026-12-30 <!-- id:tabc12345 -->\n');
        const todos = await import('./fileops.js');
        expect(await todos.dismissItem('tabc12345', new Date(2026, 11, 21))).toBe(true);
        const [entry] = await todos.listArchived(30, new Date(2026, 11, 21));
        expect(entry.item).toMatchObject({ key: 'tabc12345', due: '2026-12-30' });
        expect(await todos.restoreItem(entry.month, entry.blockIndex, entry.item.key)).toBe(true);
        expect(await fs.readFile(todoPath(), 'utf8')).toBe('- [ ] keep me due:2026-12-30 <!-- id:tabc12345 -->\n');
    });

    it('gives a pre-id archived item an id on restore, with its thread', async () => {
        await fs.writeFile(todoPath(), '');
        await fs.mkdir(path.join(root, 'todo', 'archive'), { recursive: true });
        await fs.writeFile(path.join(root, 'todo', 'archive', '2026-11.md'), '## 2026-11-01\n\n- [x] @rowboat old run\n');
        await fs.writeFile(indexPath(), JSON.stringify({ '@rowboat old run': 'session-old' }));
        const todos = await import('./fileops.js');
        const { getSessionId } = await import('./session-index.js');
        const [entry] = todos.parseArchive('2026-11', await fs.readFile(path.join(root, 'todo', 'archive', '2026-11.md'), 'utf8'));
        expect(entry.item.key).toBe('@rowboat old run');
        expect(await todos.restoreItem('2026-11', entry.blockIndex, entry.item.key)).toBe(true);
        const [restored] = items(await todos.readTodo());
        expect(isItemId(restored.key)).toBe(true);
        expect(await getSessionId(restored.key)).toBe('session-old');
    });
});
