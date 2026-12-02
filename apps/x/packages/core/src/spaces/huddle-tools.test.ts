import { describe, expect, it, vi } from 'vitest';
import type { HuddleLine, HuddleLiveTask } from '@x/shared/dist/huddle.js';
import { callState, huddleTools } from './huddle-tools.js';

// The talker's tools (2026-11-30), with the org stubbed.

const NOW = Date.parse('2026-11-30T12:00:00Z');
const task = (id: string, title: string): HuddleLiveTask => ({ id, kind: 'pr', title, detail: '', quote: 'do it', asked: true });
const msg = (id: string, offset: number, author: string, body: string, extra: object = {}) => ({ id, offset, author: { memberId: author }, body, postedAt: '2026-11-30T11:30:00Z', ...extra });

function setup(opts: { lines?: HuddleLine[]; tasks?: HuddleLiveTask[]; checks?: Array<{ id: string; question: string; seconds: number }>; dropped?: Array<{ title: string; said: number }>; client?: Record<string, unknown> } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const lines = opts.lines ?? [
    { who: 'agent', text: 'Last time Arjun flagged that people are not showing up in DMs.' },
    { who: 'you', text: 'That is resolved. Can you make the settings page scroll, and yes, look at the icons.' },
  ];
  const tools = huddleTools({
    input: { agentName: 'Atlas', briefing: '', lines, where: { orgId: 'O', spaceId: 'S', agentId: 'A' }, tasks: opts.tasks, checks: opts.checks, dropped: opts.dropped },
    lines,
    client: opts.client === undefined ? undefined : { listMembers: async () => [{ id: 'M', displayName: 'Arjun' }], ...opts.client } as never,
    emit: (e) => events.push(e),
    now: () => NOW,
  });
  const run = async (name: string, args: object = {}) => (tools[name] as unknown as { execute: (a: object) => Promise<string> }).execute(args);
  return { run, events, tools };
}

describe('the task list', () => {
  it('adds what the person asked for, in their words', async () => {
    const { run, events } = setup({ tasks: [task('t4', 'Old one entirely')] });
    expect(await run('add_task', { kind: 'pr', title: ' Scroll the settings page ', quote: 'can you make the settings page scroll' })).toMatch(/Added as t5/);
    expect(events).toEqual([{ type: 'task_added', task: { id: 't5', kind: 'pr', title: 'Scroll the settings page', detail: '', quote: 'can you make the settings page scroll', asked: true } }]);
  });

  it('refuses what only the agent said, what nobody said, and a missing quote', async () => {
    const { run, events } = setup();
    expect(await run('add_task', { kind: 'pr', title: 'Fix DMs', quote: 'people are not showing up in DMs' })).toMatch(/Not added/);
    expect(await run('add_task', { kind: 'pr', title: 'Rewrite billing', quote: 'rewrite billing in rust' })).toMatch(/Not added/);
    expect(await run('add_task', { kind: 'pr', title: 'Anything', quote: '' })).toMatch(/Not added/);
    expect(events).toEqual([]);
  });

  it('takes the same work once, even twice in one turn', async () => {
    const { run, events } = setup();
    await run('add_task', { kind: 'pr', title: 'Scroll the settings page', quote: 'make the settings page scroll' });
    expect(await run('add_task', { kind: 'pr', title: 'Make settings page scroll', quote: 'make the settings page scroll' })).toMatch(/Already on the list as t1/);
    expect(events).toHaveLength(1);
  });

  it('keeps off the list what was taken off it, until the person asks again (2026-11-30)', async () => {
    const lines: HuddleLine[] = [{ who: 'you', text: 'Make the settings page scroll.' }, { who: 'agent', text: 'Added.' }];
    const add = { kind: 'pr', title: 'Scroll the settings page', quote: 'make the settings page scroll' };
    const dropped = [{ title: 'Make settings page scroll', said: 1 }];
    const before = setup({ lines, dropped });
    expect(await before.run('add_task', add)).toMatch(/took this off the list/);
    expect(before.events).toEqual([]);
    const on = setup({ lines: [...lines, { who: 'you', text: 'Next, the icons are a bit off.' }], dropped });
    expect(await on.run('add_task', add)).toMatch(/took this off the list/);
    const after = setup({ lines: [...lines, { who: 'you', text: 'Actually, put the settings scroll back.' }], dropped });
    expect(await after.run('add_task', { ...add, quote: 'put the settings scroll back' })).toMatch(/Added/);
  });

  it('tells the talker what was taken off and stopped', () => {
    const said = callState({ dropped: [{ title: 'Android icons', said: 2 }], stopped: ['Why does it flicker?'] });
    expect(said).toContain('Taken off the list: Android icons.');
    expect(said).toContain('Questions they stopped: "Why does it flicker?"');
    expect(callState({})).toBe('');
  });

  it('edits and removes by id, and says which ids there are', async () => {
    const { run, events } = setup({ tasks: [task('t1', 'Fix the flicker')] });
    expect(await run('edit_task', { id: 't1', kind: 'issue' })).toBe('Changed.');
    expect(await run('edit_task', { id: 't9', title: 'x' })).toMatch(/no task t9.*t1/);
    expect(await run('remove_task', { id: 't1' })).toBe('Removed.');
    expect(await run('remove_task', { id: 't1' })).toMatch(/no task t1.*nothing/);
    expect(events).toEqual([{ type: 'task_edited', taskId: 't1', patch: { kind: 'issue' } }, { type: 'task_removed', taskId: 't1' }]);
  });
});

describe('questions', () => {
  it('asks at most twice a turn and stops only what is out', async () => {
    const { run, events } = setup({ checks: [{ id: 'q1', question: 'x', seconds: 5 }] });
    await run('ask_agent', { question: ' Why? ' });
    await run('ask_agent', { question: 'How?' });
    expect(await run('ask_agent', { question: 'Who?' })).toMatch(/Enough/);
    expect(await run('cancel_question', { id: 'q2' })).toMatch(/No question/);
    expect(await run('cancel_question', { id: 'q1' })).toBe('Stopped.');
    expect(events).toEqual([{ type: 'asked', question: 'Why?' }, { type: 'asked', question: 'How?' }, { type: 'cancelled', questionId: 'q1' }]);
  });
});

describe('lookups', () => {
  it('searches this space and says who, when and where', async () => {
    const search = vi.fn(async () => ({ messages: [{ threadRootId: 'R1', author: { memberId: 'M' }, snippet: 'the icons\n are wrong', postedAt: '2026-11-30T11:30:00Z' }], topics: [], assets: [] }));
    const { run, events } = setup({ client: { search } });
    expect(await run('search_space', { query: 'icons' })).toBe('- thread R1, 30 min ago, Arjun: the icons are wrong');
    expect(search).toHaveBeenCalledWith('S', { q: 'icons', kinds: ['messages'], limit: 8 });
    expect(events).toEqual([{ type: 'lookup', label: 'Searched the channel for “icons”' }]);
  });

  it('reads a thread, keeping the newest when it is long', async () => {
    const messages = Array.from({ length: 30 }, (_, i) => msg(`m${i}`, i, 'A', `${i} ${'x'.repeat(400)}`));
    const { run } = setup({ client: { listThread: async () => ({ root: msg('r', 0, 'M', 'the root'), messages }) } });
    const out = await run('read_thread', { thread_id: 'R1' });
    expect(out.length).toBeLessThanOrEqual(4000);
    expect(out).toContain('Arjun: the root');
    expect(out).toContain('You: 29 ');
    expect(out).not.toContain('You: 0 ');
  });

  it('says what the agent is doing and did, and nobody else', async () => {
    const run1 = (state: string, agentId = 'A', extra: object = {}) => ({ agentId, state, updatedAt: '2026-11-30T11:58:00Z', conversation: { threadRootId: 'R1' }, trigger: { body: 'Fix the flicker' }, ...extra });
    const { run } = setup({ client: { listInvocations: async () => [run1('working', 'A', { activity: 'Running tests' }), run1('failed', 'A', { error: 'no disk' }), run1('working', 'B', { trigger: { body: 'Not mine' } })] } });
    const out = await run('agent_status');
    expect(out).toContain('working (Running tests), 2 min ago, thread R1: Fix the flicker');
    expect(out).toContain('error: no disk');
    expect(out).not.toContain('Not mine');
  });

  it('tells the last huddle with this agent, and which of its tasks were reported done', async () => {
    const tasks = '[@Atlas](#member:A) here are the tasks from our huddle, approved. Work through them one at a time, in order:\n\n1. **PR:** Fix the flicker\n2. **Issue:** Android icons';
    const { run } = setup({ client: {
      listStream: async () => ({ messages: [
        msg('h1', 1, 'M', 'older', { session: { title: 'Huddle with Atlas · Nov 20' } }),
        msg('h2', 5, 'M', 'newer summary', { session: { title: 'Huddle with Atlas · Nov 28' } }),
        msg('h3', 9, 'M', 'another agent', { session: { title: 'Huddle with Atlas2 · Nov 29' } }),
      ] }),
      listThread: async (_s: string, id: string) => ({ root: msg(id, 5, 'M', ''), messages: [msg('t', 6, 'M', tasks), msg('d', 7, 'A', 'Done: 1. Fix the flicker https://x/1')] }),
    } });
    const out = await run('last_huddle');
    expect(out).toContain('newer summary');
    expect(out).toContain('- Fix the flicker: reported done');
    expect(out).toContain('- Android icons: not reported done');
    expect(out).toContain('history');
  });

  it('answers in words when the org fails, is slow, or has nothing', async () => {
    vi.useFakeTimers();
    try {
      const { run } = setup({ client: {
        search: async () => { throw new Error('offline'); },
        listThread: () => new Promise(() => {}),
        listInvocations: async () => [],
        listStream: async () => ({ messages: [] }),
      } });
      expect(await run('search_space', { query: 'x' })).toMatch(/Couldn't look that up: offline/);
      const slow = run('read_thread', { thread_id: 'R' });
      await vi.advanceTimersByTimeAsync(6_000);
      expect(await slow).toMatch(/took too long/);
      expect(await run('agent_status')).toMatch(/Nothing running/);
      expect(await run('last_huddle')).toMatch(/No earlier huddle/);
    } finally {
      vi.useRealTimers();
    }
  });
});
