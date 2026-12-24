import type { Member } from '@rowboat/spaces-protocol';
import { describe, expect, it } from 'vitest';
import { containsRowboatAddress, queriesManager, decorateMentions, followUpAgentId, mentionToken, mentionsAnyone, messageLinkThread, resolveMentions, threadLanding } from './spaces.js';
import type { Invocation } from '@rowboat/spaces-protocol';

// The app's faces over the protocol's mention grammar: a token carries the id,
// the roster supplies the name, and nothing is ever read out of a bare word.

const arjun = { id: '01M0F8S2MC8HYMF4MYWM61MR7B', displayName: 'Arjun Kumar' };
const names = new Map([[arjun.id, arjun.displayName]]);
const tok = (id: string, label: string) => mentionToken({ kind: 'member', id, label });

describe('containsRowboatAddress', () => {
  it('is the token, never the word', () => {
    expect(containsRowboatAddress('[@rowboat](#rowboat) move SSO to P1')).toBe(true);
    expect(containsRowboatAddress('yes — [@rowboat](#rowboat) do it')).toBe(true);
    expect(containsRowboatAddress('@rowboat move SSO to P1')).toBe(false);
    expect(containsRowboatAddress('the rowboat brand is growing on me')).toBe(false);
    expect(containsRowboatAddress('the trigger is `[@rowboat](#rowboat)` in a message')).toBe(false);
    expect(containsRowboatAddress('```\n[@rowboat](#rowboat) do the thing\n```')).toBe(false);
  });
});

describe('decorateMentions / resolveMentions', () => {
  it('render a token by its CURRENT name, keep an unknown id\'s label, and leave code alone', () => {
    const body = `ping ${tok(arjun.id, 'Old Name')} and ${tok('ghost', 'Ghost')} and [@here](#here) \`${tok(arjun.id, 'x')}\``;
    expect(decorateMentions(body, names)).toBe(`ping **@Arjun Kumar** and **@Ghost** and **@here** \`${tok(arjun.id, 'x')}\``);
    expect(resolveMentions(body, names)).toBe(`ping @Arjun Kumar and @Ghost and @here \`${tok(arjun.id, 'x')}\``);
  });

  it('a space token renders as #Name from the listing, or its label when the reader is not in that space', () => {
    const body = `see [#Old](#space:S1) and [#Hidden](#space:S2)`;
    const spaceNames = new Map([['S1', 'General']]);
    expect(decorateMentions(body, names, spaceNames)).toBe('see **#General** and **#Hidden**');
    expect(resolveMentions(body, names, spaceNames)).toBe('see #General and #Hidden');
    expect(resolveMentions(body, names)).toBe('see #Old and #Hidden');
  });

  it('a bare @name or @id is prose and renders as typed', () => {
    expect(decorateMentions('@Arjun Kumar and @01M0F8S2MC8HYMF4MYWM61MR7B', names)).toBe('@Arjun Kumar and @01M0F8S2MC8HYMF4MYWM61MR7B');
    expect(resolveMentions('mail arjun@rowboat.com', names)).toBe('mail arjun@rowboat.com');
  });
});

describe('thread follow-ups (Harbor spec §8, 2026-10-27)', () => {
  const inv = (id: string, agentId: string, authorId: string, createdAt: string, state: Invocation['state'] = 'done', threadRootId = 'root') =>
    ({
      id, agentId, state, depth: 0, createdAt, updatedAt: createdAt,
      conversation: { spaceId: 's', threadRootId },
      trigger: { messageId: id, authorId, body: '' },
      where: { spaceKind: 'shared', spaceName: 'S' },
    }) as Invocation;
  const members = new Map([['ro', { agentKind: 'jev' }], ['hermes', {}], ['codex', {}]]);
  const msg = (id: string, memberId: string) => ({ id, author: { memberId } });

  it('is the agent this person invoked last in this thread', () => {
    const all = [inv('1', 'hermes', 'me', '2026-10-27T09:00:00Z'), inv('2', 'codex', 'me', '2026-10-27T09:05:00Z')];
    expect(followUpAgentId(all, 'root', 'me', members, [msg('2', 'me')])).toBe('codex');
  });

  it('only while that conversation is the thread’s latest (2026-11-05)', () => {
    const all = [inv('1', 'hermes', 'me', '2026-10-27T09:00:00Z')];
    expect(followUpAgentId(all, 'root', 'me', members, [msg('1', 'me'), msg('a', 'hermes')])).toBe('hermes');
    expect(followUpAgentId(all, 'root', 'me', members, [msg('1', 'me'), msg('a', 'hermes'), msg('cc', 'ro')])).toBe('hermes');
    expect(followUpAgentId(all, 'root', 'me', members, [msg('1', 'me'), msg('b', 'alex')])).toBeUndefined();
    expect(followUpAgentId(all, 'root', 'me', members, [msg('1', 'me'), msg('c', 'me')])).toBeUndefined();
    expect(followUpAgentId(all, 'root', 'me', members, [])).toBeUndefined();
  });

  it('skips other people’s, other threads’, refused ones and Ro', () => {
    const all = [
      inv('1', 'hermes', 'me', '2026-10-27T09:00:00Z'),
      inv('2', 'codex', 'alex', '2026-10-27T09:01:00Z'),
      inv('3', 'codex', 'me', '2026-10-27T09:02:00Z', 'done', 'elsewhere'),
      inv('4', 'codex', 'me', '2026-10-27T09:03:00Z', 'refused'),
      inv('5', 'ro', 'me', '2026-10-27T09:04:00Z'),
    ];
    expect(followUpAgentId(all, 'root', 'me', members, [msg('1', 'me')])).toBe('hermes');
    expect(followUpAgentId(all, 'root', 'sam', members, [msg('1', 'me')])).toBeUndefined();
  });

  // 2026-12-02, "agent onboarding" in rowboat.
  it('else the agent that started the thread, while its message is the latest; not a connection, a command bot or another’s personal agent', () => {
    const roster = new Map<string, Partial<Member>>([
      ['me', { kind: 'human' }], ['alex', { kind: 'human' }], ['hermes', { kind: 'agent' }],
      ['gh', { kind: 'agent', agentKind: 'connection' }], ['ph', { kind: 'agent', agentKind: 'posthog', agentConnection: 'posthog' }],
      ['mine', { kind: 'agent', personal: true, ownerId: 'me' }], ['theirs', { kind: 'agent', personal: true, ownerId: 'alex' }],
    ]);
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'hermes')])).toBe('hermes');
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'hermes'), msg('a', 'alex')])).toBeUndefined();
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'alex')])).toBeUndefined();
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'gh')])).toBeUndefined();
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'ph')])).toBeUndefined();
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'mine')])).toBe('mine');
    expect(followUpAgentId([], 'root', 'me', roster, [msg('root', 'theirs')])).toBeUndefined();
  });

  it('alone with the space’s agent, every message goes to it, in the stream too; a second person ends it', () => {
    const space = { kind: 'shared', agentId: 'sa' };
    const solo = new Map<string, Partial<Member>>([['me', { kind: 'human' }], ['sa', { kind: 'agent' }], ['hermes', { kind: 'agent' }]]);
    expect(followUpAgentId([], undefined, 'me', solo, [], space)).toBe('sa');
    expect(followUpAgentId([], 'root', 'me', solo, [msg('root', 'me')], space)).toBe('sa');
    expect(followUpAgentId([], undefined, 'me', solo, [], { kind: 'shared' })).toBeUndefined();
    const two = new Map([...solo, ['alex', { kind: 'human' }]]);
    expect(followUpAgentId([], undefined, 'me', two, [], space)).toBeUndefined();
  });

  it('a mention of anyone, @here or Ro counts; a bare name does not', () => {
    expect(mentionsAnyone(`${tok(arjun.id, 'Arjun')} look`)).toBe(true);
    expect(mentionsAnyone('[@here](#here) heads up')).toBe(true);
    expect(mentionsAnyone('[@rowboat](#rowboat) do it')).toBe(true);
    expect(mentionsAnyone('Arjun, look')).toBe(false);
  });
});

describe('threadLanding (2026-12-15)', () => {
  const reply = (offset: number, by = 'gagan') => ({ offset, author: { memberId: by } });
  const page = (offsets: number[], readOffset: number | null, hasMore = false, by?: string) => ({ messages: offsets.map((o) => reply(o, by)), hasMore, readOffset });

  it('opens a thread never read at the newest reply', () => {
    expect(threadLanding(page([10, 11, 12], null), 'me')).toEqual({ kind: 'latest' });
  });
  it('opens a read thread at the newest reply', () => {
    expect(threadLanding(page([10, 11, 12], 12), 'me')).toEqual({ kind: 'latest' });
  });
  it('lands on the first unread reply the page holds', () => {
    expect(threadLanding(page([10, 11, 12], 10, true), 'me')).toEqual({ kind: 'reply', offset: 11 });
  });
  it('skips your own replies and deleted ones', () => {
    const p = { messages: [reply(10), reply(11, 'me'), { ...reply(12), deletedAt: '2026-12-15T00:00:00Z' }, reply(13)], hasMore: false, readOffset: 10 };
    expect(threadLanding(p, 'me')).toEqual({ kind: 'reply', offset: 13 });
    expect(threadLanding({ ...p, messages: p.messages.slice(0, 3) }, 'me')).toEqual({ kind: 'latest' });
  });
  it('reads around the mark when the first unread is older than the page', () => {
    expect(threadLanding(page([50, 51, 52], 20, true), 'me')).toEqual({ kind: 'around', offset: 21 });
  });
  it('stays on the page when the page starts right after the mark', () => {
    expect(threadLanding(page([21, 22], 20, true), 'me')).toEqual({ kind: 'reply', offset: 21 });
  });
});

describe('messageLinkThread (2026-12-16)', () => {
  it('opens the thread a reply is in', () => {
    expect(messageLinkThread({ id: 'r1', threadRoot: 'm1', replyCount: 0 })).toBe('m1');
  });
  it('opens a root with replies as its own thread', () => {
    expect(messageLinkThread({ id: 'm1', replyCount: 3 })).toBe('m1');
  });
  it('leaves a lone root in the stream', () => {
    expect(messageLinkThread({ id: 'm1', replyCount: 0 })).toBeUndefined();
    expect(messageLinkThread({ id: 'm1' })).toBeUndefined();
  });
});

describe('queriesManager', () => {
  it('matches a prefix of @manager, any case, at least one letter', () => {
    expect(queriesManager('m')).toBe(true);
    expect(queriesManager('Mana')).toBe(true);
    expect(queriesManager('manager')).toBe(true);
    expect(queriesManager('')).toBe(false);
    expect(queriesManager('managers')).toBe(false);
    expect(queriesManager('arjun')).toBe(false);
  });
});
