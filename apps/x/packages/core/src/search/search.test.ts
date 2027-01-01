import fs from 'node:fs/promises';
import nodeFs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Brain search hardening (2026-12-21, Brain & Todo sprint B1).
//
// search.js is only imported after WorkDir is mocked: the real config module
// starts async work (git init of knowledge/, the Today.md deprecation) that
// would otherwise land in a test's temp dir while it is being removed.
vi.mock('../config/config.js', () => ({ WorkDir: path.join(os.tmpdir(), 'rowboat-search-unused') }));

describe('match scores', () => {
    it('ranks a title exact, then prefix, then word start, then anywhere', async () => {
        const { titleMatchScore } = await import('./search.js');
        expect(titleMatchScore('Pricing', 'pricing')).toBe(100);
        expect(titleMatchScore('Pricing models', 'pricing')).toBe(80);
        expect(titleMatchScore('EU pricing', 'pricing')).toBe(60);
        expect(titleMatchScore('Repricing', 'pricing')).toBe(40);
        expect(titleMatchScore('Plans', 'pricing')).toBe(0);
    });

    it('counts body occurrences and rewards a matching heading', async () => {
        const { contentMatchScore } = await import('./search.js');
        expect(contentMatchScore('a pricing b\npricing pricing', 'pricing')).toEqual({ score: 6, line: 'a pricing b' });
        expect(contentMatchScore('## Pricing\ntext', 'pricing').score).toBe(17);
        expect(contentMatchScore('nothing here', 'pricing')).toEqual({ score: 0, line: '' });
    });
});

describe('knowledge search', () => {
    let root: string;
    const note = async (rel: string, body: string, mtime?: Date) => {
        const file = path.join(root, 'knowledge', rel);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, body);
        if (mtime) await fs.utimes(file, mtime, mtime);
    };
    const run = async (query: string, limit = 20) => {
        const { search } = await import('./search.js');
        return (await search(query, limit, ['knowledge'])).results.map((r) => r.title);
    };

    beforeEach(async () => {
        root = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-search-'));
        vi.resetModules();
        vi.doMock('../config/config.js', () => ({ WorkDir: root }));
        await note('Topics/Pricing.md', '# Pricing\nWe compared pricing models.\n');
        await note('Topics/EU launch.md', 'Mentions pricing once.\n');
        await note('Meetings/Standup.md', 'pricing pricing pricing\n## Pricing follow-ups\n');
        await note('Notes/Regex.md', 'Version 1.2 shipped; see a*b and [draft].\n');
        await note('Notes/Flags.md', 'Use -rf with care.\n');
        await note('Notes/Other.md', 'Version 152 is unrelated. axb.\n');
    });
    afterEach(async () => {
        vi.doUnmock('../config/config.js');
        vi.resetModules();
        vi.unstubAllEnvs();
        await fs.rm(root, { recursive: true, force: true });
    });

    it('puts the title match first, then the strongest bodies', async () => {
        expect(await run('pricing')).toEqual(['Pricing', 'Standup', 'EU launch']);
    });

    it('lists a note matching by title and text once, under its workspace path', async () => {
        const { search } = await import('./search.js');
        expect((await search('pricing', 20, ['knowledge'])).results.map((r) => r.path)).toEqual([
            'knowledge/Topics/Pricing.md',
            'knowledge/Meetings/Standup.md',
            'knowledge/Topics/EU launch.md',
        ]);
    });

    it('breaks ties by the most recently edited note', async () => {
        await note('Notes/Old.md', 'quarterly review\n', new Date(2026, 0, 1));
        await note('Notes/New.md', 'quarterly review\n', new Date(2026, 11, 1));
        expect(await run('quarterly')).toEqual(['New', 'Old']);
    });

    it('matches regex characters literally', async () => {
        expect(await run('1.2')).toEqual(['Regex']);
        expect(await run('a*b')).toEqual(['Regex']);
        expect(await run('[draft]')).toEqual(['Regex']);
    });

    it('treats a query starting with "-" as text, not a grep option', async () => {
        expect(await run('-rf')).toEqual(['Flags']);
    });

    it('keeps a title result when the file disappears before preview loading', async () => {
        await note('Notes/Vanishing.md', 'body');
        const { search } = await import('./search.js');
        const missing = path.join(root, 'missing.md');
        const open = nodeFs.createReadStream;
        const reader = vi.spyOn(nodeFs, 'createReadStream').mockImplementationOnce(() => open(missing));
        try {
            const { results } = await search('Vanishing', 1, ['knowledge']);
            expect(results).toMatchObject([{ title: 'Vanishing', preview: '' }]);
            expect(reader).toHaveBeenCalled();
        } finally {
            reader.mockRestore();
        }
    });

    it('skips Git metadata in both title and body searches', async () => {
        await note('.git/HiddenTitle.md', 'hiddenbody');
        await note('Notes/Visible.md', 'hiddenbody');
        expect(await run('HiddenTitle')).toEqual([]);
        expect(await run('hiddenbody')).toEqual(['Visible']);
    });

    it('respects the limit', async () => {
        expect(await run('pricing', 2)).toEqual(['Pricing', 'Standup']);
    });

    it('finds the same notes without grep on the PATH', async () => {
        vi.stubEnv('PATH', '');
        const { resetGrepProbe } = await import('./search.js');
        resetGrepProbe();
        expect(await run('pricing')).toEqual(['Pricing', 'Standup', 'EU launch']);
        expect(await run('1.2')).toEqual(['Regex']);
    });

    it('skips the knowledge repo\'s .git directory in the Node scan', async () => {
        await note('.git/notes.md', 'pricing in git internals\n');
        const { scanFilesContaining } = await import('./search.js');
        const files = await scanFilesContaining('pricing', path.join(root, 'knowledge'), ['*.md']);
        expect(files.some((f) => f.includes('.git'))).toBe(false);
        expect(files).toHaveLength(3);
    });
});
