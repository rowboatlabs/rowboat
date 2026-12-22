import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Targeted edits by id and the todo.md watcher (2026-12-21, sprint T2).
//
// Modules load only after WorkDir is mocked: the real config module starts
// async work (git init of knowledge/) that would otherwise land in a test's
// temp dir while it is being removed.
vi.mock('../config/config.js', () => ({ WorkDir: path.join(os.tmpdir(), 'rowboat-todo-ops-unused') }));

let root: string;
const todoPath = () => path.join(root, 'todo.md');
const disk = () => fs.readFile(todoPath(), 'utf8');

const FILE = [
    '- [ ] Plan offsite <!-- id:tplan0001 -->',
    '  - → [Venues](knowledge/venues.md) — three options',
    '  - [ ] book venue <!-- id:tbook0001 -->',
    '  - [ ] send invites <!-- id:tsend0001 -->',
    '- [ ] call Sam due:2026-12-22 !1 <!-- id:tcall0001 -->',
    '',
    '## Later',
    '- [ ] tidy desk <!-- id:ttidy0001 -->',
    '',
].join('\n');

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-todo-ops-'));
    await fs.writeFile(todoPath(), FILE);
    vi.resetModules();
    vi.doMock('../config/config.js', () => ({ WorkDir: root }));
});
afterEach(async () => {
    vi.doUnmock('../config/config.js');
    vi.resetModules();
    await fs.rm(root, { recursive: true, force: true });
});

const ops = () => import('./fileops.js');

describe('updateItem', () => {
    it('renames one line and leaves the rest of the file byte-for-byte', async () => {
        const { updateItem } = await ops();
        const item = await updateItem('tcall0001', { text: 'call Sam about the lease due:2026-12-22 !1' });
        expect(item).toMatchObject({ key: 'tcall0001', text: 'call Sam about the lease', due: '2026-12-22', priority: 1 });
        expect(await disk()).toBe(FILE.replace('call Sam due:', 'call Sam about the lease due:'));
    });

    it('clears a token the edited text no longer has', async () => {
        const { updateItem } = await ops();
        const item = await updateItem('tcall0001', { text: 'call Sam !1' });
        expect(item).not.toHaveProperty('due');
        expect(await disk()).toContain('- [ ] call Sam !1 <!-- id:tcall0001 -->');
    });

    it('sets and clears fields directly', async () => {
        const { updateItem } = await ops();
        await updateItem('ttidy0001', { due: '2026-12-31', priority: 3 });
        expect(await disk()).toContain('- [ ] tidy desk due:2026-12-31 !3 <!-- id:ttidy0001 -->');
        await updateItem('ttidy0001', { due: null, priority: null, snoozeUntil: '2027-01-02' });
        expect(await disk()).toContain('- [ ] tidy desk snooze:2027-01-02 <!-- id:ttidy0001 -->');
    });

    it('keeps a step\'s receipts and its parent\'s when the step is renamed', async () => {
        const { updateItem } = await ops();
        await updateItem('tbook0001', { text: 'book the venue' });
        expect(await disk()).toBe(FILE.replace('book venue', 'book the venue'));
    });

    it('takes a due with a time (sprint T5)', async () => {
        const { updateItem } = await ops();
        await updateItem('ttidy0001', { due: '2026-12-31T17:30' });
        expect(await disk()).toContain('- [ ] tidy desk due:2026-12-31T17:30 <!-- id:ttidy0001 -->');
    });

    it('rejects a bad date and empty text, and misses a gone item', async () => {
        const { updateItem } = await ops();
        await expect(updateItem('tcall0001', { due: '22/12/2026' })).rejects.toThrow('YYYY-MM-DD');
        await expect(updateItem('tcall0001', { due: '2026-12-22T24:00' })).rejects.toThrow('YYYY-MM-DD');
        await expect(updateItem('tcall0001', { text: '   ' })).rejects.toThrow('empty');
        expect(await updateItem('tgone0001', { text: 'x' })).toBeNull();
        expect(await disk()).toBe(FILE);
    });
});

describe('toggleItem', () => {
    it('checks a parent with its steps, and unchecks them together', async () => {
        const { toggleItem } = await ops();
        await toggleItem('tplan0001', true);
        let md = await disk();
        expect(md).toContain('- [x] Plan offsite');
        expect(md).toContain('  - [x] book venue');
        expect(md).toContain('  - [x] send invites');
        await toggleItem('tplan0001', false);
        md = await disk();
        expect(md).toBe(FILE);
    });

    it('checks one step alone', async () => {
        const { toggleItem } = await ops();
        await toggleItem('tsend0001', true);
        expect(await disk()).toBe(FILE.replace('  - [ ] send invites', '  - [x] send invites'));
    });
});

describe('appending (2026-12-22)', () => {
    it('adds an item right after the last line, with no blank line above it', async () => {
        await fs.writeFile(todoPath(), '- [ ] first <!-- id:tfirst001 -->\n');
        const { addItem } = await ops();
        const item = await addItem('second');
        expect(await disk()).toBe(`- [ ] first <!-- id:tfirst001 -->\n- [ ] second <!-- id:${item.key} -->\n`);
    });

    it('restores a dismissed item to the end with no blank line above it', async () => {
        const { dismissItem, listArchived, restoreItem } = await ops();
        await dismissItem('tcall0001', new Date(2026, 11, 22));
        const [entry] = await listArchived(30, new Date(2026, 11, 22));
        expect(await restoreItem(entry.month, entry.blockIndex, 'tcall0001')).toBe(true);
        expect((await disk()).endsWith('- [ ] tidy desk <!-- id:ttidy0001 -->\n- [ ] call Sam due:2026-12-22 !1 <!-- id:tcall0001 -->\n')).toBe(true);
    });
});

describe('removeItem', () => {
    it('removes a step, or a parent with its steps and receipts', async () => {
        const { removeItem } = await ops();
        expect(await removeItem('tbook0001')).toBe(true);
        expect(await disk()).not.toContain('book venue');
        expect(await removeItem('tplan0001')).toBe(true);
        const md = await disk();
        expect(md).not.toContain('Plan offsite');
        expect(md).not.toContain('Venues');
        expect(md).toContain('## Later');
        expect(await removeItem('tplan0001')).toBe(false);
    });
});

describe('moveItem', () => {
    it('moves a top-level item, keeping headings in place', async () => {
        const { moveItem } = await ops();
        expect(await moveItem('ttidy0001', 'tplan0001', 'before')).toBe(true);
        expect((await disk()).split('\n').filter(l => l.startsWith('- [') || l.startsWith('##'))).toEqual([
            '- [ ] tidy desk <!-- id:ttidy0001 -->',
            '- [ ] Plan offsite <!-- id:tplan0001 -->',
            '- [ ] call Sam due:2026-12-22 !1 <!-- id:tcall0001 -->',
            '## Later',
        ]);
    });

    it('moves the parent together with its steps and receipts', async () => {
        const { moveItem } = await ops();
        await moveItem('tplan0001', 'tcall0001', 'after');
        const md = await disk();
        expect(md.indexOf('call Sam')).toBeLessThan(md.indexOf('Plan offsite'));
        expect(md).toContain('- [ ] Plan offsite <!-- id:tplan0001 -->\n  - → [Venues](knowledge/venues.md) — three options\n  - [ ] book venue');
    });

    it('reorders steps, and moves a step out to the top level', async () => {
        const { moveItem } = await ops();
        await moveItem('tsend0001', 'tbook0001', 'before');
        let md = await disk();
        expect(md.indexOf('send invites')).toBeLessThan(md.indexOf('book venue'));
        await moveItem('tsend0001', 'tcall0001', 'after');
        md = await disk();
        expect(md).toContain('- [ ] call Sam due:2026-12-22 !1 <!-- id:tcall0001 -->\n- [ ] send invites <!-- id:tsend0001 -->');
    });

    it('refuses to make a parent a step, or move onto itself', async () => {
        const { moveItem } = await ops();
        expect(await moveItem('tplan0001', 'tbook0001', 'after')).toBe(false);
        expect(await moveItem('tcall0001', 'tcall0001', 'after')).toBe(false);
        expect(await moveItem('tcall0001', 'tgone0001', 'after')).toBe(false);
        expect(await disk()).toBe(FILE);
    });
});

describe('an agent receipt landing between edits', () => {
    it('is never overwritten by a targeted edit', async () => {
        const { attachReceipt, toggleItem, updateItem } = await ops();
        await attachReceipt('tbook0001', { kind: 'result', text: 'Booked the barn', links: [] });
        await updateItem('tbook0001', { text: 'book the barn' });
        await toggleItem('tbook0001', true);
        expect(await disk()).toContain('  - [x] book the barn <!-- id:tbook0001 -->\n    - → Booked the barn');
    });
});

describe('todo.md watcher', () => {
    it('publishes list_changed for a hand edit, not for core\'s own writes', async () => {
        const { updateItem } = await ops();
        const { onTodoFileChanged } = await import('./watch.js');
        const { todoBus } = await import('./bus.js');
        const events: string[] = [];
        const off = todoBus.subscribe((e) => events.push(e.type));

        await updateItem('tcall0001', { text: 'call Sam today' });
        expect(await onTodoFileChanged()).toBe(false);

        await fs.writeFile(todoPath(), (await disk()) + '- [ ] typed in vim\n');
        expect(await onTodoFileChanged()).toBe(true);
        expect(events).toEqual(['list_changed']);
        off();
    });

    it('reports a real external edit through chokidar', async () => {
        const { startTodoFileWatcher, stopTodoFileWatcher } = await import('./watch.js');
        const { todoBus } = await import('./bus.js');
        const seen = new Promise<void>((resolve) => {
            const off = todoBus.subscribe((e) => { if (e.type === 'list_changed') { off(); resolve(); } });
        });
        startTodoFileWatcher();
        await new Promise((r) => setTimeout(r, 300));
        await fs.appendFile(todoPath(), '- [ ] from another editor\n');
        await expect(Promise.race([seen.then(() => 'seen'), new Promise((r) => setTimeout(() => r('timeout'), 4000))])).resolves.toBe('seen');
        await stopTodoFileWatcher();
    }, 10_000);
});

// Snooze and source links (2026-12-22, sprint T6).
describe('snooze and source', () => {
    const SOURCED = '- [ ] send Maya the deck !2 from:[Re: Q3 pricing](gmail_sync/18c3f.md) (via rowboat) <!-- id:tsend0002 -->';

    it('snoozes one item by its field and leaves its text and source alone', async () => {
        await fs.writeFile(todoPath(), `${SOURCED}\n`);
        const { updateItem } = await ops();
        const item = await updateItem('tsend0002', { snoozeUntil: '2026-12-26T08:00' });
        expect(item).toMatchObject({ text: 'send Maya the deck', snoozeUntil: '2026-12-26T08:00', source: { label: 'Re: Q3 pricing', path: 'gmail_sync/18c3f.md' } });
        expect(await disk()).toBe('- [ ] send Maya the deck snooze:2026-12-26T08:00 !2 from:[Re: Q3 pricing](gmail_sync/18c3f.md) (via rowboat) <!-- id:tsend0002 -->\n');
        await updateItem('tsend0002', { snoozeUntil: null });
        expect(await disk()).toBe(`${SOURCED}\n`);
    });

    it('keeps the source through a rename, whose draft does not show it', async () => {
        await fs.writeFile(todoPath(), `${SOURCED}\n`);
        const { updateItem } = await ops();
        const item = await updateItem('tsend0002', { text: 'send Maya the new deck !2' });
        expect(item?.source).toEqual({ label: 'Re: Q3 pricing', path: 'gmail_sync/18c3f.md' });
        expect(await disk()).toContain('send Maya the new deck !2 from:[Re: Q3 pricing](gmail_sync/18c3f.md) (via rowboat)');
    });

    it('adds an accepted suggestion with its source token', async () => {
        const { addItem, readTodo } = await ops();
        const added = await addItem('prep the board agenda from:[Board sync](calendar_sync/ev42.json)', { proposed: true });
        expect(added.source).toEqual({ label: 'Board sync', path: 'calendar_sync/ev42.json' });
        const list = await readTodo();
        const found = list.blocks.find(b => b.kind === 'item' && b.item.key === added.key);
        expect(found).toMatchObject({ item: { text: 'prep the board agenda', proposed: true, source: { path: 'calendar_sync/ev42.json' } } });
    });
});
