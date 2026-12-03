import { describe, expect, it, vi } from 'vitest';
import type { Message } from '@rowboat/spaces-protocol';

import { postMessageReliably } from './send';

// A message addressed to a task (2026-12-01): `taskId` rides in place of
// `threadRoot`, and a send that may have landed when the connection dropped
// is looked for in the task's thread before it is posted again.

const SPACE = '01HSPACE0000000000000000AA';
const TASK = '01HTASK0000000000000000001';
const ROOT = '01HMSG00000000000000000001';
const ME = 'mem_ana';

function aMessage(over: Partial<Message> = {}): Message {
  return {
    id: '01HMSG00000000000000000002',
    spaceId: SPACE,
    threadRoot: ROOT,
    author: { memberId: ME, actingMode: 'direct' },
    body: 'Half done',
    postedAt: new Date().toISOString(),
    offset: 7,
    replyCount: 0,
    replyAuthors: [],
    reactions: [],
    mentions: [],
    mentionsHere: false,
    mentionsRowboat: false,
    ...over,
  };
}

type Client = Parameters<typeof postMessageReliably>[0];
const dropped = () => new Error('The network connection was lost.');

describe('a message addressed to a task', () => {
  it('posts with the task as its one address', async () => {
    const posted = { message: aMessage(), invocations: [] };
    const client = { postMessage: vi.fn().mockResolvedValue(posted) };
    await expect(postMessageReliably(client as unknown as Client, SPACE, { body: 'Half done', taskId: TASK }, ME, ROOT)).resolves.toBe(posted);
    expect(client.postMessage).toHaveBeenCalledTimes(1);
    expect(client.postMessage).toHaveBeenCalledWith(SPACE, { body: 'Half done', taskId: TASK, actingMode: 'direct' });
  });

  it('finds a send that landed in the task’s thread instead of posting it twice', async () => {
    const landed = aMessage();
    const client = {
      postMessage: vi.fn().mockRejectedValue(dropped()),
      listThread: vi.fn().mockResolvedValue({ messages: [landed] }),
      getTask: vi.fn(),
    };
    await expect(postMessageReliably(client as unknown as Client, SPACE, { body: 'Half done', taskId: TASK }, ME, ROOT)).resolves.toEqual({ message: landed, invocations: [] });
    expect(client.listThread).toHaveBeenCalledWith(SPACE, ROOT, { limit: 20 });
    expect(client.postMessage).toHaveBeenCalledTimes(1);
    expect(client.getTask).not.toHaveBeenCalled();
  });

  it('asks the task for its thread when the first message about it may have started one', async () => {
    const landed = aMessage();
    const client = {
      postMessage: vi.fn().mockRejectedValue(dropped()),
      getTask: vi.fn().mockResolvedValue({ task: { id: TASK, threadRoot: ROOT }, refs: [], children: [] }),
      listThread: vi.fn().mockResolvedValue({ messages: [landed] }),
    };
    await expect(postMessageReliably(client as unknown as Client, SPACE, { body: 'Half done', taskId: TASK }, ME)).resolves.toEqual({ message: landed, invocations: [] });
    expect(client.getTask).toHaveBeenCalledWith(SPACE, TASK);
    expect(client.postMessage).toHaveBeenCalledTimes(1);
  });

  it('posts again when the task still has no thread: nothing landed', async () => {
    const posted = { message: aMessage(), invocations: [] };
    const client = {
      postMessage: vi.fn().mockRejectedValueOnce(dropped()).mockResolvedValueOnce(posted),
      getTask: vi.fn().mockResolvedValue({ task: { id: TASK }, refs: [], children: [] }),
      listThread: vi.fn(),
      listStream: vi.fn(),
    };
    await expect(postMessageReliably(client as unknown as Client, SPACE, { body: 'Half done', taskId: TASK }, ME)).resolves.toBe(posted);
    expect(client.postMessage).toHaveBeenCalledTimes(2);
    // Never the space's stream: the message is a reply, wherever it lands.
    expect(client.listStream).not.toHaveBeenCalled();
    expect(client.listThread).not.toHaveBeenCalled();
  });
});
