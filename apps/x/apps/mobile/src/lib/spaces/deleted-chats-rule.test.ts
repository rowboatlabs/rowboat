import { describe, expect, it } from 'vitest';

import { keepDeleted } from './deleted-chats-rule';

describe('keepDeleted', () => {
  it('brings back a chat with a new message, keeps the quiet ones deleted', () => {
    const unread = new Map([['a', 0], ['b', 3]]);
    expect(keepDeleted(['a', 'b', 'c'], (id) => unread.get(id) ?? 0)).toEqual(['a', 'c']);
  });
});
