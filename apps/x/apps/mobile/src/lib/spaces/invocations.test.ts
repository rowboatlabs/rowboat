import { describe, expect, it } from 'vitest';
import type { Invocation } from '@rowboat/spaces-protocol';

import { atWork, plainActivity } from './invocations';

const at = (id: string, state: Invocation['state'], extra: Partial<Invocation> = {}): Invocation =>
  ({
    id, state, agentId: 'echo', createdAt: `2026-12-10T00:00:0${id.length}Z`, updatedAt: '2026-12-10T00:00:00Z',
    conversation: { spaceId: 'S', threadRootId: 'root' }, trigger: { messageId: 'm1', authorId: 'me' }, ...extra,
  }) as Invocation;

describe('atWork', () => {
  it('lists each agent at work in the thread once, its working turn first, and skips folded follow-ups', () => {
    const rows = atWork(
      [
        at('q', 'queued'),
        at('w', 'working'),
        at('s', 'working', { steers: 'w', foldedAt: '2026-12-10T00:00:00Z' }),
        at('p', 'pending', { agentId: 'claude' }),
        at('d', 'done', { agentId: 'bot' }),
        at('o', 'working', { agentId: 'other', conversation: { spaceId: 'S', threadRootId: 'elsewhere' } }),
      ],
      'root',
    );
    expect(rows.map((i) => i.id)).toEqual(['w', 'p']);
  });
});

describe('plainActivity', () => {
  it('reads a command as running one, a path as its file, and nothing as working', () => {
    expect(plainActivity('is running `npm test`')).toBe('Running a command');
    expect(plainActivity('is reading /home/user/rowboat/src/invocation-lines.tsx')).toBe('Reading invocation-lines.tsx');
    expect(plainActivity('Starting a workspace')).toBe('Starting a workspace');
    expect(plainActivity(undefined)).toBe('Working');
  });
});
