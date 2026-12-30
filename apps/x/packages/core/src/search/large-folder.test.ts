import { expect, it, vi } from 'vitest';
import { search } from './search.js';

vi.mock('../config/config.js', () => ({ WorkDir: '/fixture' }));
vi.mock('fs', () => ({ default: { existsSync: () => true } }));
vi.mock('child_process', () => ({ execFile: () => { throw new Error('No body matches'); } }));
vi.mock('fs/promises', () => {
    const file = (name: string) => ({ name, isDirectory: () => false, isFile: () => true });
    return {
        default: {
            readdir: async (dir: string) => dir.endsWith('knowledge')
                ? [{ name: 'Bulk', isDirectory: () => true }, file('Report B.xlsx')]
                : Array.from({ length: 150_000 }, (_, i) => file(i === 0 ? 'Report A.xlsx' : `${i}.xlsx`)),
            stat: async () => ({ mtimeMs: 1 }),
        },
    };
});

it('finds filenames inside and after a large subfolder', async () => {
    const { results } = await search('Report', 10, ['knowledge']);
    expect(results.map((result) => result.title)).toEqual(['Report A.xlsx', 'Report B.xlsx']);
});
