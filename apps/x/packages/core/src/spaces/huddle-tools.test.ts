import { describe, expect, it, vi } from 'vitest';
import type { HuddleLine, HuddleLiveTask, HuddleTeamMember } from '@x/shared/dist/huddle.js';
import { addressedMember, callState, huddleTools, teamMember } from './huddle-tools.js';

// The talker's tools (2026-11-30), with the org stubbed.

const NOW = Date.parse('2026-11-30T12:00:00Z');
const task = (id: string, title: string): HuddleLiveTask => ({ id, kind: 'pr', title, detail: '', quote: 'do it', asked: true });
const msg = (id: string, offset: number, author: string, body: string, extra: object = {}) => ({ id, offset, author: { memberId: author }, body, postedAt: '2026-11-30T11:30:00Z', ...extra });

function setup(opts: { lines?: HuddleLine[]; tasks?: HuddleLiveTask[]; checks?: Array<{ id: string; question: string; seconds: number }>; dropped?: Array<{ title: string; said: number }>; client?: Record<string, unknown>; team?: HuddleTeamMember[]; focus?: string } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const lines = opts.lines ?? [
    { who: 'agent', text: 'Last time Arjun flagged that people are not showing up in DMs.' },
    { who: 'you', text: 'That is resolved. Can you make the settings page scroll, and yes, look at the icons.' },
  ];
  const tools = huddleTools({
    input: { agentName: 'Atlas', briefing: '', lines, where: { orgId: 'O', spaceId: 'S', agentId: 'A' }, tasks: opts.tasks, checks: opts.checks, dropped: opts.dropped, ...(opts.team ? { team: opts.team } : {}), ...(opts.focus ? { focus: opts.focus } : {}) },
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

// Ending by voice (2026-12-10): only on a yes to the voice's own question.
describe('end_call', () => {
  const call = (...pairs: Array<[HuddleLine['who'], string]>) => pairs.map(([who, text]) => ({ who, text }) as HuddleLine);

  it('ends on a yes to "want me to end the call?"', async () => {
    const { run, events } = setup({ lines: call(['you', 'okay that is all for today, bye'], ['agent', 'Want me to end the call?'], ['you', 'yeah go ahead']) });
    expect(await run('end_call', { quote: 'yeah go ahead' })).toMatch(/Ending the call/);
    expect(events).toEqual([{ type: 'end_call' }]);
  });

  it('does not end on a bare bye, an old yes, or the agent\'s own words', async () => {
    const bye = setup({ lines: call(['agent', 'Sure, added it.'], ['you', 'cool, bye']) });
    expect(await bye.run('end_call', { quote: 'bye' })).toMatch(/first ask/);
    const old = setup({ lines: call(['agent', 'Should we wrap up?'], ['you', 'yes'], ['agent', 'Okay, one more thing: the icons.'], ['you', 'tell me more']) });
    expect(await old.run('end_call', { quote: 'yes' })).toMatch(/first ask/);
    const theirs = setup({ lines: call(['agent', 'Want me to end the call?'], ['you', 'hmm']) });
    expect(await theirs.run('end_call', { quote: 'end the call' })).toMatch(/first ask/);
    expect([...bye.events, ...old.events, ...theirs.events]).toEqual([]);
  });
});

// The manager (exp/huddle-manager, 2026-12-10): questions and tasks each name an agent on the team.
describe('with the manager', () => {
  const team: HuddleTeamMember[] = [
    { id: 'A1', name: 'sparta-cloud', about: 'the Rowboat repo', mine: true },
    { id: 'A2', name: 'QA Agent', about: 'tests the app' },
  ];

  it('knows an agent by its name as heard', () => {
    expect(teamMember(team, 'Sparta Cloud')?.id).toBe('A1');
    expect(teamMember(team, 'qa')?.id).toBe('A2');
    expect(teamMember(team, 'A2')?.id).toBe('A2');
    expect(teamMember(team, 'Jarvis')).toBeNull();
  });

  it('asks the agent named, and says who is on the team when the name is wrong', async () => {
    const { run, events } = setup({ team });
    expect(await run('ask_agent', { question: 'Is the build green?', agent: 'QA agent' })).toMatch(/Being checked/);
    expect(await run('ask_agent', { question: 'Why?', agent: 'Jarvis' })).toMatch(/one of: sparta-cloud, QA Agent/);
    expect(await run('ask_agent', { question: 'Why?' })).toMatch(/Say which agent/);
    expect(events).toEqual([{ type: 'asked', question: 'Is the build green?', agentId: 'A2' }]);
  });

  it('adds each task for an agent, hands one to another, and says so in the call state', async () => {
    const { run, events } = setup({ team });
    expect(await run('add_task', { kind: 'pr', title: 'Make the settings page scroll', quote: 'make the settings page scroll', agent: 'sparta-cloud' })).toMatch(/for sparta-cloud/);
    expect(await run('edit_task', { id: 't1', agent: 'QA Agent' })).toBe('Changed.');
    expect(events).toEqual([
      { type: 'task_added', task: expect.objectContaining({ id: 't1', agentId: 'A1' }) },
      { type: 'task_edited', taskId: 't1', patch: { agentId: 'A2' } },
    ]);
    expect(callState({ team, tasks: [{ ...task('t1', 'Scroll'), agentId: 'A2' }], checks: [{ id: 'q1', question: 'Green?', seconds: 3, agent: 'QA Agent' }] }))
      .toBe('Task list now: t1 (PR, for QA Agent) Scroll. Questions out: q1 to QA Agent "Green?" (3s). Don\'t ask these again.');
  });

  it('checks what the named agent is working on', async () => {
    const listInvocations = vi.fn(async () => [{ agentId: 'A2', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R' }, trigger: { body: 'run the tests' } }, { agentId: 'A', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R2' }, trigger: { body: 'not this' } }]);
    const { run } = setup({ team, client: { listInvocations } });
    expect(await run('agent_status', { agent: 'QA Agent' })).toMatch(/run the tests/);
    expect(await run('agent_status', { agent: 'QA Agent' })).not.toMatch(/not this/);
    expect(await run('agent_status', {})).toMatch(/Say which agent/);
  });
});

// A group huddle (2026-12-17): the agents the person picked, one in focus; what names no one is for it.
describe('in a group huddle', () => {
  const team: HuddleTeamMember[] = [
    { id: 'A1', name: 'Atlas', about: 'the Rowboat repo', mine: true },
    { id: 'A2', name: 'sparta-cloud', about: 'the cloud infra', mine: true },
    { id: 'A3', name: 'QA Agent', about: 'tests the app' },
  ];

  it('asks and adds for the agent in focus unless another is named', async () => {
    const { run, events } = setup({ team, focus: 'A2' });
    expect(await run('ask_agent', { question: 'Is the deploy green?' })).toMatch(/Being checked/);
    expect(await run('ask_agent', { question: 'Do the tests pass?', agent: 'QA Agent' })).toMatch(/Being checked/);
    expect(await run('add_task', { kind: 'pr', title: 'Make the settings page scroll', quote: 'make the settings page scroll' })).toMatch(/for sparta-cloud/);
    expect(events).toEqual([
      { type: 'asked', question: 'Is the deploy green?', agentId: 'A2' },
      { type: 'asked', question: 'Do the tests pass?', agentId: 'A3' },
      { type: 'task_added', task: expect.objectContaining({ agentId: 'A2' }) },
    ]);
  });

  it('checks the status of the agent in focus, and says who it is in the call state', async () => {
    const listInvocations = vi.fn(async () => [{ agentId: 'A2', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R' }, trigger: { body: 'scale the db' } }]);
    const { run } = setup({ team, focus: 'A2', client: { listInvocations } });
    expect(await run('agent_status', {})).toMatch(/scale the db/);
    expect(callState({ team, focus: 'A2' })).toBe('They are talking to sparta-cloud.');
  });

  it('moves focus when they call on an agent by name, not when they talk about one', () => {
    const who = (said: string) => addressedMember(team, said)?.id ?? null;
    expect(who('Atlas, can you check the login bug?')).toBe('A1');
    expect(who('hey atlas what are you on today')).toBe('A1');
    expect(who('Okay. Sparta cloud, how is the deploy?')).toBe('A2');
    expect(who('QA agent?')).toBe('A3');
    expect(who('Let me talk to QA Agent about the release.')).toBe('A3');
    expect(who('switch to sparta-cloud')).toBe('A2');
    expect(who('Atlas fixed the login bug yesterday.')).toBeNull();
    expect(who('I think Atlas, or maybe QA, should look.')).toBeNull();
    expect(who('Jarvis, are you there?')).toBeNull();
  });
});

describe('lookups', () => {
  it('searches this space and says who, when and where', async () => {
    const search = vi.fn(async () => ({ messages: [{ threadRootId: 'R1', author: { memberId: 'M' }, snippet: 'the icons\n are wrong', postedAt: '2026-11-30T11:30:00Z' }], topics: [], assets: [] }));
    const { run, events } = setup({ client: { search } });
    expect(await run('search_space', { query: 'icons' })).toBe('- thread R1, 30 min ago, Arjun: the icons are wrong');
    expect(search).toHaveBeenCalledWith('S', { q: 'icons', kinds: ['messages'], limit: 8 });
    expect(events).toEqual([{ type: 'lookup', label: 'Searched the space for “icons”' }]);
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

  it('reads an earlier huddle by its thread, and lists the huddles with this agent, newest first', async () => {
    const listThread = vi.fn(async (_s: string, id: string) => ({ root: msg(id, 1, 'M', 'older summary', { session: { title: 'Huddle with Atlas · Nov 20' } }), messages: [] }));
    const { run } = setup({ client: {
      listStream: async () => ({ messages: [
        msg('h1', 1, 'M', 'older\nsummary', { session: { title: 'Huddle with Atlas · Nov 20' } }),
        msg('h2', 5, 'M', 'newer summary', { session: { title: 'Huddle with Atlas · Nov 28' } }),
        msg('x', 6, 'M', 'not a huddle'),
      ] }),
      listThread,
    } });
    expect(await run('list_huddles')).toBe('- thread h2, 30 min ago (2026-11-30): newer summary\n- thread h1, 30 min ago (2026-11-30): older summary');
    const out = await run('last_huddle', { thread_id: 'h1' });
    expect(listThread).toHaveBeenCalledWith('S', 'h1', { limit: 50 });
    expect(out).toContain('older summary');
    expect(out).toContain('No tasks were approved.');
  });

  // Start afresh, fetch what it needs (2026-12-05, Gagan): the briefing carries no messages.
  it('reads the newest messages oldest first, or those since a date, with who, where and replies', async () => {
    const listStream = vi.fn(async () => ({ messages: [
      msg('r3', 3, 'A', 'shipped [@Arjun](#member:M) the fix', { postedAt: '2026-11-30T11:50:00Z', replyCount: 2 }),
      msg('r1', 1, 'M', 'old one', { postedAt: '2026-11-20T10:00:00Z' }),
      msg('r2', 2, 'M', '', { postedAt: '2026-11-29T10:00:00Z' }),
    ] }));
    const { run, events } = setup({ client: { listStream } });
    expect(await run('recent_messages', { count: 5 })).toBe('- thread r1, 10 days ago, Arjun: old one\n- thread r3, 10 min ago, You (2 replies): shipped @Arjun the fix');
    expect(listStream).toHaveBeenLastCalledWith('S', { limit: 5 });
    expect(await run('recent_messages', { since: '2026-11-25' })).toBe('- thread r3, 10 min ago, You (2 replies): shipped @Arjun the fix');
    expect(listStream).toHaveBeenLastCalledWith('S', { limit: 100 });
    expect(await run('recent_messages', { since: '2026-12-01' })).toBe('No messages here since 2026-12-01.');
    expect(events.map((e) => e.label)).toEqual(['Read the latest messages', 'Read messages since 2026-11-25', 'Read messages since 2026-12-01']);
  });

  it("lists the Space's open tasks with who has them and why they're blocked, or the finished ones", async () => {
    const listTasks = vi.fn(async (_s: string, f: { status: string[] }) => ({ refs: [], tasks: f.status.includes('done')
      ? [{ title: 'Old thing', status: 'done', result: 'PR merged' }]
      : [{ title: 'Fix login', status: 'in_progress', assignee: 'A', due: '2026-12-01' }, { title: 'Icons', status: 'blocked', assignee: 'M', blocked: 'needs designs' }, { title: 'Docs', status: 'open' }] }));
    const { run } = setup({ client: { listTasks } });
    expect(await run('space_tasks')).toBe('- Fix login — in progress, yours; due 2026-12-01\n- Icons — blocked, with Arjun; blocked: needs designs\n- Docs — open, with nobody');
    expect(listTasks).toHaveBeenLastCalledWith('S', { status: ['open', 'in_progress', 'blocked', 'in_review'] });
    expect(await run('space_tasks', { done: true })).toBe('- Old thing — done, with nobody; result: PR merged');
  });

  it('reads the calendar around now, in order', async () => {
    const listCalendarEntries = vi.fn(async () => ({
      entries: [{ id: 'e1', title: 'Standup', allDay: false, timeZone: 'Asia/Kolkata' }, { id: 'e2', title: 'Launch', allDay: true, timeZone: 'UTC', description: 'v2 goes out' }],
      occurrences: [{ entryId: 'e2', start: '2026-12-03' }, { entryId: 'e1', start: '2026-12-01T09:30:00' }],
    }));
    const { run } = setup({ client: { listCalendarEntries } });
    expect(await run('calendar')).toBe('- 2026-12-01 09:30 (Asia/Kolkata): Standup\n- 2026-12-03: Launch — v2 goes out');
    expect(listCalendarEntries).toHaveBeenCalledWith('S', '2026-11-29T12:00:00.000Z', '2026-12-07T12:00:00.000Z');
  });

  it('lists the files newest first, and reads one by its path or name', async () => {
    const files = [
      { id: 'f1', path: 'docs/plan.md', updatedAt: '2026-11-30T11:00:00Z' },
      { id: 'f2', path: 'notes.md', updatedAt: '2026-11-30T11:55:00Z' },
      { id: 'f3', path: 'gone.md', updatedAt: '2026-11-30T11:59:00Z', state: 'deleted' },
      { id: 'f4', path: 'logo.png', updatedAt: '2026-11-29T11:00:00Z' },
    ];
    const readAsset = vi.fn(async (_s: string, id: string) => (id === 'f4' ? { path: 'logo.png', content: '', blob: {} } : { path: 'docs/plan.md', content: '# Plan\nShip it.' }));
    const { run } = setup({ client: { listAssets: async () => files, readAsset } });
    expect(await run('list_files')).toBe('- notes.md, changed 5 min ago\n- docs/plan.md, changed 1 h ago\n- logo.png, changed 25 h ago');
    expect(await run('read_file', { path: 'plan.md' })).toBe('docs/plan.md:\n# Plan\nShip it.');
    expect(readAsset).toHaveBeenCalledWith('S', 'f1');
    expect(await run('read_file', { path: 'logo.png' })).toMatch(/isn't text/);
    expect(await run('read_file', { path: 'gone.md' })).toMatch(/No file gone.md here/);
  });

  it('says who is here, and which one is the agent itself', async () => {
    const { run } = setup({ client: { listMembers: async () => [
      { id: 'M', displayName: 'Arjun', kind: 'human', title: 'Founder' },
      { id: 'A', displayName: 'Atlas', kind: 'agent' },
      { id: 'X', displayName: 'Gone', kind: 'human', removedAt: '2026-11-01' },
    ] } });
    expect(await run('members')).toBe('- Arjun, person, Founder\n- Atlas (you), agent');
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

describe("the space agent's tools (2026-12-10)", () => {
  it('has every tool the space agent has that a person may use, and keeps its own versions', async () => {
    const { mcpTools, agentOnlyMcpToolNames, spaceWorkWithheldToolNames } = await import('@rowboat/spaces-protocol');
    const { tools } = setup({ client: {} });
    for (const def of mcpTools) {
      const given = !agentOnlyMcpToolNames.has(def.name) && !spaceWorkWithheldToolNames.has(def.name);
      expect(def.name in tools, def.name).toBe(given);
    }
    expect(tools.search_space!.description).toMatch(/Search the messages in this Space/);
  });

  it('reads in this Space by default, as the person via the huddle', async () => {
    const callTool = vi.fn(async () => ({ text: '{"tasks":[]}', isError: false }));
    const { run, events } = setup({ client: { callTool } });
    expect(await run('list_tasks', {})).toBe('{"tasks":[]}');
    expect(callTool).toHaveBeenCalledWith('list_tasks', { spaceId: 'S' }, { agentName: 'Huddle' });
    expect(events).toEqual([{ type: 'lookup', label: 'List tasks' }]);
  });

  // 2026-12-10: searching Discord's tools over and over left no step to answer in.
  it('searches one app’s tools at most twice a turn', async () => {
    const callTool = vi.fn(async () => ({ text: '{"tools":[]}', isError: false }));
    const { run } = setup({ client: { callTool } });
    await run('list_connection_tools', { connectionId: 'C1', search: 'messages' });
    await run('list_connection_tools', { connectionId: 'C1', search: 'channel history' });
    expect(await run('list_connection_tools', { connectionId: 'C1', search: 'read' })).toMatch(/can't be read from the call/);
    expect(await run('list_connection_tools', { connectionId: 'C2' })).toBe('{"tools":[]}');
    expect(callTool).toHaveBeenCalledTimes(3);
  });

  it('changes the Space only on the person’s own words', async () => {
    const callTool = vi.fn(async () => ({ text: '{"messageId":"m1"}', isError: false }));
    const { run } = setup({ client: { callTool } });
    expect(await run('post_message', { body: 'Scroll fix is next', quote: 'people are not showing up in DMs' })).toMatch(/Not done/);
    expect(callTool).not.toHaveBeenCalled();
    expect(await run('post_message', { body: 'Scroll fix is next', quote: 'can you make the settings page scroll' })).toBe('{"messageId":"m1"}');
    expect(callTool).toHaveBeenCalledWith('post_message', { body: 'Scroll fix is next', spaceId: 'S' }, { agentName: 'Huddle' });
  });

  it("says a tool's failure in words", async () => {
    const failed = setup({ client: { callTool: async () => ({ text: '{"code":"forbidden"}', isError: true }) } });
    expect(await failed.run('read_task', { taskId: 'T' })).toMatch(/It failed: .*forbidden/);
    const lost = setup({ client: { callTool: async () => { throw new Error('offline'); } } });
    expect(await lost.run('create_task', { task: { title: 'x' }, quote: 'make the settings page scroll' })).toMatch(/may not have gone through \(offline\)/);
  });
});
