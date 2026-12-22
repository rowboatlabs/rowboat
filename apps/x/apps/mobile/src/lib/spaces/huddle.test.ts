import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Invocation, Message, UnreadSnapshot } from '@rowboat/spaces-protocol';
import { huddleWarmBody } from '@x/spaces-client/dist/huddle-ask.js';

import { activityWords, huddleDoneOnly, huddleProgress, huddleTasksOf, isHuddleQuiet, isHuddleReady, isReadyToHuddle, parseHuddleRecap, resetHuddleRoots, stuckHuddleThreads } from './huddle';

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

// A huddle starting wakes the agent in the DM, and its "Ready." is nothing to read (2026-12-22, desktop #1724 and #1806).
describe('a huddle’s wake-up and its "Ready."', () => {
  const warm = msg({ id: 'H', spaceId: 'dm', body: huddleWarmBody({ id: 'mimi', name: 'mimi' }), replyCount: 1, replyAuthors: ['mimi'] });
  const ready = msg({ id: 'R', spaceId: 'dm', threadRoot: 'H', offset: 5, author: { memberId: 'mimi', actingMode: 'direct' } as Message['author'], body: 'Ready.' });

  it('leaves out the "Ready." to it, unless someone reacted', () => {
    expect(isHuddleReady(warm, ready)).toBe(true);
    expect(isHuddleReady(warm, { ...ready, reactions: [{ emoji: '👍', memberIds: ['gagan'] }] } as Message)).toBe(false);
    expect(isHuddleReady(msg({ body: 'Tell me when the build is up.' }), ready)).toBe(false);
    expect(isHuddleReady(warm, { ...ready, body: 'It is in pane.tsx.' })).toBe(false);
  });

  it('has nothing to open until something is asked', () => {
    expect(isHuddleQuiet(warm)).toBe(true);
    expect(isHuddleQuiet({ ...warm, replyCount: 2, replyAuthors: ['mimi', 'gagan'] })).toBe(false);
    expect(isHuddleQuiet(msg({ body: 'Tell me when the build is up.', replyCount: 1 }))).toBe(false);
  });

  it('clears a quiet huddle’s stuck count, and nothing else', () => {
    const other = msg({ id: 'Q', body: 'Is it up?', replyCount: 1 });
    const thread = (rootMessageId: string, lastReplyOffset: number) => ({ rootMessageId, readOffset: 0, lastReplyOffset, unreadReplies: 1, unreadMentions: 1 });
    const unread = { spaces: [{ spaceId: 'dm', threads: [thread('H', 5), thread('Q', 7)] }] } as unknown as UnreadSnapshot;
    expect(stuckHuddleThreads([warm, other], unread, 'dm')).toEqual([{ threadRootId: 'H', offset: 5 }]);
    expect(stuckHuddleThreads([warm, other], unread, 'elsewhere')).toEqual([]);
    expect(stuckHuddleThreads([warm], null, 'dm')).toEqual([]);
  });

  describe('as it lands, with only its thread to go on', () => {
    const listThread = vi.fn();
    const client = { listThread };
    beforeEach(() => {
      resetHuddleRoots();
      listThread.mockReset();
      listThread.mockImplementation(async (_space: string, root: string) => {
        if (root === 'GONE') throw new Error('offline');
        return { root: { body: root === 'H' ? warm.body : 'Tell me when the build is up.' } };
      });
    });

    it('is quiet for a "Ready." to a huddle starting; any other, or one it can’t place, is news', async () => {
      expect(await isReadyToHuddle(client, 'org', 'dm', 'H', 'Ready.')).toBe(true);
      expect(await isReadyToHuddle(client, 'org', 'dm', 'ASK', 'Ready.')).toBe(false);
      expect(await isReadyToHuddle(client, 'org', 'dm', 'GONE', 'Ready.')).toBe(false);
      expect(await isReadyToHuddle(client, 'org', 'dm', 'H', 'It is in pane.tsx.')).toBe(false);
    });

    it('reads a thread’s first message once, however many relays ask', async () => {
      await Promise.all([isReadyToHuddle(client, 'org', 'dm', 'H', 'Ready.'), isReadyToHuddle(client, 'org', 'dm', 'H', 'Ready.')]);
      expect(listThread).toHaveBeenCalledTimes(1);
      expect(listThread).toHaveBeenCalledWith('dm', 'H', { limit: 1 });
    });
  });
});
