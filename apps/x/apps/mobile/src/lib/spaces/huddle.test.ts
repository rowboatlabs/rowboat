import { describe, expect, it } from 'vitest';
import type { Invocation, Message } from '@rowboat/spaces-protocol';

import { activityWords, huddleDoneOnly, huddleProgress, huddleTasksOf, parseHuddleRecap } from './huddle';

const msg = (extra: Partial<Message>): Message =>
  ({ id: 'm', spaceId: 'S', offset: 1, author: { memberId: 'gagan', actingMode: 'direct' }, body: '', postedAt: '2026-12-10T00:00:00Z', reactions: [], replyCount: 0, ...extra }) as Message;

const ROOT = '**Huddle with Echo**\n\n**Done since last time**\n- Shipped the banner\n\n**Still broken**\n- Calendar card stays stale';
const TASKS = [
  '[@Echo](#member:echo) here are the tasks from our huddle, approved. Work through them one at a time, in order:',
  '1. **PR:** Fix the calendar card\n   It never updates\n2. **Issue:** Track the theme port',
  'For each one: …',
].join('\n\n');

describe('huddle cards', () => {
  it('reads the recap, and leaves an edited one as text', () => {
    const root = msg({ body: ROOT, session: { title: 'Huddle with Echo · Dec 10' } as Message['session'] });
    expect(parseHuddleRecap(root)).toEqual({
      agentName: 'Echo',
      sections: [{ label: 'Done', lines: ['Shipped the banner'] }, { label: 'Still broken', lines: ['Calendar card stays stale'] }],
    });
    expect(parseHuddleRecap({ ...root, editedAt: '2026-12-10T01:00:00Z' })).toBeNull();
    expect(parseHuddleRecap({ ...root, session: undefined })).toBeNull();
  });

  it('reads the list, the done replies and where the work is', () => {
    const tasksMsg = msg({ id: 't', threadRoot: 'r', offset: 2, body: TASKS });
    const done = msg({ id: 'd', threadRoot: 'r', offset: 3, author: { memberId: 'echo', actingMode: 'direct' } as Message['author'], body: 'Done: 1. Fix the calendar card\nhttps://github.com/x/y/pull/9' });
    const list = huddleTasksOf(tasksMsg, [tasksMsg, done])!;
    expect(list.tasks.map((t) => [t.n, t.done, t.link])).toEqual([[1, true, 'https://github.com/x/y/pull/9'], [2, false, undefined]]);
    expect(huddleDoneOnly(done, list.tasks)).toEqual([1]);
    const run = { id: 'i', agentId: 'echo', state: 'working', activity: 'is running `npm test`', createdAt: '2026-12-10T00:00:00Z', conversation: { spaceId: 'S', threadRootId: 'r' }, trigger: { messageId: 't', authorId: 'gagan', body: TASKS } } as unknown as Invocation;
    expect(huddleProgress({ agentId: 'echo', message: tasksMsg, tasks: list.tasks, invocations: [run] })).toEqual({ kind: 'working', current: 2, activity: 'is running `npm test`' });
    expect(activityWords('is running `npm test`')).toBe('Running a command');
  });
});
