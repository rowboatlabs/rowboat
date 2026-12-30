import { expect, it, vi } from 'vitest';
import { diskNoteIndexIO } from './note_index.js';

vi.mock('../config/config.js', () => ({ WorkDir: '/fixture' }));
vi.mock('node:fs/promises', () => ({
  default: {
    readdir: async (dir: string) => dir.endsWith('knowledge')
      ? [{ name: 'Notes', isDirectory: () => true }]
      : Array.from({ length: 150_000 }, (_, i) => ({
          name: `${i}.md`,
          isDirectory: () => false,
          isFile: () => true,
        })),
    stat: async () => ({ mtimeMs: 1 }),
  },
}));

it('lists a folder larger than the JavaScript argument limit', async () => {
  const files = await diskNoteIndexIO().list('knowledge');
  expect(files).toHaveLength(150_000);
  expect(files[0]?.path).toBe('knowledge/Notes/0.md');
  expect(files.at(-1)?.path).toBe('knowledge/Notes/149999.md');
});
