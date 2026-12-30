import { expect, it, vi } from 'vitest';
import { execFile } from 'child_process';
import { search } from './search.js';

vi.mock('../config/config.js', () => ({ WorkDir: '/fixture' }));
vi.mock('fs', () => ({ default: { existsSync: () => true } }));
vi.mock('child_process', () => ({
  execFile: vi.fn(() => { throw new Error('unexpected turn scan'); }),
}));

it('skips turn logs when titles fill the result limit', async () => {
  const sessions = [{ sessionId: 'a', title: 'Pricing' }, { sessionId: 'b', title: 'Other' }];
  const { results } = await search('pricing', 1, ['chat'], sessions);
  expect(results.map((result) => result.path)).toEqual(['a']);
  expect(execFile).not.toHaveBeenCalled();
});

it('skips turn logs when all openable sessions already matched', async () => {
  const { results } = await search('pricing', 20, ['chat'], [{ sessionId: 'a', title: 'Pricing' }]);
  expect(results.map((result) => result.path)).toEqual(['a']);
  expect(execFile).not.toHaveBeenCalled();
});
