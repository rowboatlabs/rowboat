import { describe, expect, it } from 'vitest';
import type { ChangeSet } from '@rowboat/spaces-protocol';

import { filesChangedInThread } from './thread-files';

const cs = (over: Partial<ChangeSet>): ChangeSet => ({
  id: 'c1', assetId: 'a1', assetPath: 'notes/plan.md', baseVersion: 0, resultVersion: 1,
  attribution: { memberId: 'm1' }, committedAt: '2026-12-11T10:00:00.000Z', ...over,
}) as unknown as ChangeSet;

describe('filesChangedInThread', () => {
  it('is empty for a thread that changed nothing', () => {
    expect(filesChangedInThread([cs({ threadRootId: 'other' }), cs({ id: 'c2' })], 'root')).toEqual([]);
  });

  it('groups by file under its latest path, newest first', () => {
    const files = filesChangedInThread([
      cs({ id: 'c1', threadRootId: 'root' }),
      cs({ id: 'c2', threadRootId: 'root', assetPath: 'notes/plan-v2.md', committedAt: '2026-12-11T12:00:00.000Z' }),
      cs({ id: 'c3', assetId: 'a2', assetPath: 'todo.md', threadRootId: 'root', committedAt: '2026-12-11T11:00:00.000Z' }),
    ], 'root');
    expect(files.map((f) => [f.path, f.changes])).toEqual([['notes/plan-v2.md', 2], ['todo.md', 1]]);
  });

  it('reads the thread from the reason suffix', () => {
    expect(filesChangedInThread([cs({ reason: 'Tighten the intro · thread:root' })], 'root')).toHaveLength(1);
  });

  it('marks a file the thread deleted', () => {
    const [file] = filesChangedInThread([cs({ threadRootId: 'root' }), cs({ id: 'c2', threadRootId: 'root', op: 'delete', committedAt: '2026-12-12T00:00:00.000Z' })], 'root');
    expect(file?.deleted).toBe(true);
  });
});
