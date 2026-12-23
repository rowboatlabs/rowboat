import { expect, it, vi } from 'vitest';
import { listLiveNotes } from './fileops.js';

vi.mock('../../config/config.js', () => ({ WorkDir: '/fixture' }));
vi.mock('fs/promises', () => {
    let pending = 0;
    return {
        default: {
            readdir: async () => Array.from({ length: 100 }, (_, i) => ({
                name: `note-${i}.md`,
                isDirectory: () => false,
                isFile: () => true,
            })),
            readFile: async () => {
                if (pending >= 64) throw new Error('EMFILE');
                pending++;
                await Promise.resolve();
                pending--;
                return '---\nlive:\n  objective: Monitor changes\n  active: true\n---\n';
            },
            stat: async () => ({ birthtimeMs: 1 }),
        },
    };
});

it('lists every live note when only 64 files can be open at once', async () => {
    expect(await listLiveNotes()).toHaveLength(100);
});
