import { describe, expect, it, vi } from 'vitest';
import type { HuddleLine, HuddleTeamMember, HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import { callState, huddleTools, teamMember } from './huddle-tools.js';

// The talker's tools (2026-11-30), with the org stubbed.

const NOW = Date.parse('2026-11-30T12:00:00Z');
const msg = (id: string, offset: number, author: string, body: string, extra: object = {}) => ({ id, offset, author: { memberId: author }, body, postedAt: '2026-11-30T11:30:00Z', ...extra });

function setup(opts: { lines?: HuddleLine[]; checks?: Array<{ id: string; question: string; seconds: number }>; done?: HuddleTurnRequest['done']; client?: Record<string, unknown>; team?: HuddleTeamMember[]; focus?: string; card?: string } = {}) {
  const events: Array<Record<string, unknown>> = [];
  const lines = opts.lines ?? [
    { who: 'agent', text: 'Last time Arjun flagged that people are not showing up in DMs.' },
    { who: 'you', text: 'That is resolved. Can you make the settings page scroll, and yes, look at the icons.' },
  ];
  const tools = huddleTools({
    input: { agentName: 'Atlas', briefing: '', lines, where: { orgId: 'O', spaceId: 'S', agentId: 'A', ...(opts.card ? { threadRoot: opts.card } : {}) }, checks: opts.checks, ...(opts.done ? { done: opts.done } : {}), ...(opts.team ? { team: opts.team } : {}), ...(opts.focus ? { focus: opts.focus } : {}) },
    lines,
    client: opts.client === undefined ? undefined : { listMembers: async () => [{ id: 'M', displayName: 'Arjun' }], ...opts.client } as never,
    emit: (e) => events.push(e),
    now: () => NOW,
  });
  const run = async (name: string, args: object = {}) => (tools[name] as unknown as { execute: (a: object) => Promise<string> }).execute(args);
  return { run, events, tools };
}

// 2026-12-19: the call keeps no task list of its own (add_task, edit_task and remove_task went with
// the review after the call). What the person asks for is done in the Space, by the space tools below.
describe('no list of its own', () => {
  it('has no tools that hold work for after the call', () => {
    const { tools } = setup({ client: {} });
    for (const gone of ['add_task', 'edit_task', 'remove_task']) expect(tools[gone]).toBeUndefined();
    expect(tools['post_message']).toBeDefined();
    expect(tools['create_task']).toBeDefined();
  });

  it('tells the talker what the call did, what is out and what was stopped', () => {
    const said = callState({ done: [{ tool: 'post_message', label: 'Posted a message: Fix the login bug', quote: 'start a thread' }], stopped: ['Why does it flicker?'] });
    expect(said).toContain("Done in this call already: Posted a message: Fix the login bug. Don't do these again unless they ask for another.");
    expect(said).toContain('Questions they stopped: "Why does it flicker?"');
    expect(callState({})).toBe('');
  });

  it('says a question goes in the huddle’s thread, and never how a thread is started', () => {
    expect(setup().tools['ask_agent']!.description).toMatch(/asked in this huddle's thread in the Space[\s\S]*Never for a thread, a message or work they asked for/);
  });
});

describe('questions', () => {
  // 2026-12-20 ("huddle clarification" in rowboat): a call with one agent asks another agent in its Space by name.
  it('asks another agent in the Space by name, and its own agent as itself', async () => {
    const members = [
      { id: 'A', displayName: 'Atlas', kind: 'agent' }, { id: 'CC', displayName: 'Claude Code', kind: 'agent' },
      { id: 'M', displayName: 'Arjun', kind: 'person' }, { id: 'OLD', displayName: 'Claude Old', kind: 'agent', removedAt: '2026-12-01' },
    ];
    const { run, events } = setup({ client: { listMembers: async () => members } });
    expect(await run('ask_agent', { question: 'Which PRs merged today?', agent: 'claude code' })).toMatch(/Being checked/);
    expect(await run('ask_agent', { question: 'Why?', agent: 'Atlas' })).toMatch(/Being checked/);
    expect(await run('ask_agent', { question: 'Who?', agent: 'Arjun' })).toMatch(/No agent "Arjun" in this Space. It has: Atlas, Claude Code/);
    expect(events).toEqual([{ type: 'asked', question: 'Which PRs merged today?', agentId: 'CC', agentName: 'Claude Code' }, { type: 'asked', question: 'Why?' }]);
  });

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

// The manager (exp/huddle-manager, 2026-12-10): each question names an agent on the team.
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

  it('says who each question out is with, in the call state', () => {
    expect(callState({ team, checks: [{ id: 'q1', question: 'Green?', seconds: 3, agent: 'QA Agent' }] }))
      .toBe('Questions out: q1 to QA Agent "Green?" (3s). Don\'t ask these again.');
  });

  it('checks what the named agent is working on', async () => {
    const listInvocations = vi.fn(async () => [{ agentId: 'A2', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R' }, trigger: { body: 'run the tests' } }, { agentId: 'A', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R2' }, trigger: { body: 'not this' } }]);
    const { run } = setup({ team, client: { listInvocations } });
    expect(await run('agent_status', { agent: 'QA Agent' })).toMatch(/run the tests/);
    expect(await run('agent_status', { agent: 'QA Agent' })).not.toMatch(/not this/);
    expect(await run('agent_status', {})).toMatch(/Say which agent/);
  });
});

// A group huddle (2026-12-17): the agents the person picked; what names no one is for the one they last talked to.
describe('in a group huddle', () => {
  const team: HuddleTeamMember[] = [
    { id: 'A1', name: 'Atlas', about: 'the Rowboat repo', mine: true },
    { id: 'A2', name: 'sparta-cloud', about: 'the cloud infra', mine: true },
    { id: 'A3', name: 'QA Agent', about: 'tests the app' },
  ];

  it('asks the agent last talked to unless another is named', async () => {
    const { run, events } = setup({ team, focus: 'A2' });
    expect(await run('ask_agent', { question: 'Is the deploy green?' })).toMatch(/Being checked/);
    expect(await run('ask_agent', { question: 'Do the tests pass?', agent: 'QA Agent' })).toMatch(/Being checked/);
    expect(events).toEqual([
      { type: 'asked', question: 'Is the deploy green?', agentId: 'A2' },
      { type: 'asked', question: 'Do the tests pass?', agentId: 'A3' },
    ]);
  });

  it('makes a task for each on the same words in one turn, and still not the same one twice', async () => {
    const callTool = vi.fn(async (_n: string, args: Record<string, unknown>) => ({ text: JSON.stringify({ task: { title: args['title'], spaceId: 'S' } }), isError: false }));
    const lines: HuddleLine[] = [{ who: 'you', text: 'Make a task for each of you.' }];
    const quote = 'make a task for each of you';
    const { run } = setup({ team, focus: 'A2', lines, client: { callTool } });
    await run('create_task', { title: 'Fix the icons', assignee: 'A1', quote });
    await run('create_task', { title: 'Scale the db', assignee: 'A2', quote });
    expect(await run('create_task', { title: 'Scale the db', assignee: 'A2', quote })).toMatch(/Already done/);
    expect(callTool).toHaveBeenCalledTimes(2);
    const later = setup({ team, focus: 'A2', lines, client: { callTool }, done: [{ tool: 'create_task', label: 'Made a task: Fix the icons', quote }] });
    expect(await later.run('create_task', { title: 'Fix icons', assignee: 'A1', quote })).toMatch(/Already done/);
  });

  it('checks the status of the agent last talked to, and says who it is in the call state', async () => {
    const listInvocations = vi.fn(async () => [{ agentId: 'A2', state: 'working', updatedAt: '2026-11-30T11:55:00Z', conversation: { threadRootId: 'R' }, trigger: { body: 'scale the db' } }]);
    const { run } = setup({ team, focus: 'A2', client: { listInvocations } });
    expect(await run('agent_status', {})).toMatch(/scale the db/);
    expect(callState({ team, focus: 'A2' })).toBe('They were last talking to sparta-cloud.');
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
    // A huddle since 2026-12-19 has only its recap: no tasks are named, and none are said to be missing.
    expect(out).not.toMatch(/tasks/i);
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

  // With each one's mention token (2026-12-19): a thread is handed to an agent by mentioning it.
  it('says who is here, which one is the agent itself, and how to mention each', async () => {
    const { run } = setup({ client: { listMembers: async () => [
      { id: 'M', displayName: 'Arjun', kind: 'human', title: 'Founder' },
      { id: 'A', displayName: 'Atlas', kind: 'agent' },
      { id: 'X', displayName: 'Gone', kind: 'human', removedAt: '2026-11-01' },
    ] } });
    expect(await run('members')).toBe('- Arjun, person, Founder; mention as [@Arjun](#member:M)\n- Atlas (you), agent; mention as [@Atlas](#member:A)');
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

  // 2026-12-23, Gagan: everything a call starts in its Space goes under the huddle's card.
  it('starts threads, tasks and calendar entries under the huddle’s card, and leaves a named place alone', async () => {
    const lines: HuddleLine[] = [{ who: 'you', text: 'start a thread for the login bug and make a task for the icons and post in the deploy thread' }];
    const callTool = vi.fn(async (name: string, args: Record<string, unknown>) => ({ text: JSON.stringify(name === 'create_task' ? { task: { title: args['title'], spaceId: 'S' } } : { messageId: 'M9' }), isError: false }));
    const { run, events } = setup({ lines, card: 'CARD', client: { callTool } });
    const quote = lines[0]!.text;
    await run('post_message', { body: 'The login bug', quote: 'start a thread for the login bug' });
    await run('create_task', { title: 'Fix the icons', quote: 'make a task for the icons' });
    await run('post_message', { body: 'Deployed', threadRoot: 'DEPLOY', quote });
    await run('post_message', { body: 'Hi there', spaceId: 'OTHER', quote: 'and post' });
    expect(callTool.mock.calls.map(([name, args]) => [name, args['threadRoot'], args['spaceId']])).toEqual([
      ['post_message', 'CARD', 'S'],
      ['create_task', 'CARD', 'S'],
      ['post_message', 'DEPLOY', 'S'],
      ['post_message', undefined, 'OTHER'],
    ]);
    expect(events.find((e) => e['type'] === 'did' && (e['item'] as { kind?: string } | undefined)?.kind === 'thread')).toMatchObject({ item: { rootMessageId: 'CARD' } });
  });

  // 2026-12-24, Arjun: the agent may start a hand-off as its own session, which is not put under the card.
  it('leaves a session the agent starts as a new root, and never a huddle session', async () => {
    const lines: HuddleLine[] = [{ who: 'you', text: 'have Atlas fix the login redirect' }];
    const callTool = vi.fn(async () => ({ text: JSON.stringify({ messageId: 'M9' }), isError: false }));
    const { run, events } = setup({ lines, card: 'CARD', client: { callTool } });
    await run('post_message', { body: 'Fix the login redirect', session: { title: 'Fix: login redirect', kind: 'huddle' }, quote: lines[0]!.text });
    expect(callTool).toHaveBeenCalledWith('post_message', { body: 'Fix the login redirect', session: { title: 'Fix: login redirect' }, spaceId: 'S' }, { agentName: 'Huddle' });
    expect(events.find((e) => e['type'] === 'did')).toMatchObject({ item: { kind: 'thread', rootMessageId: 'M9' } });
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
    const { run, events } = setup({ client: { callTool } });
    expect(await run('post_message', { body: 'Scroll fix is next', quote: 'people are not showing up in DMs' })).toMatch(/Not done/);
    expect(callTool).not.toHaveBeenCalled();
    expect(await run('post_message', { body: 'Scroll fix is next', quote: 'can you make the settings page scroll' })).toBe('{"messageId":"m1"}');
    expect(callTool).toHaveBeenCalledWith('post_message', { body: 'Scroll fix is next', spaceId: 'S' }, { agentName: 'Huddle' });
    // Shown in the call as what it did, once it went through.
    expect(events).toEqual([{ type: 'did', tool: 'post_message', label: 'Posted a message: Scroll fix is next', quote: 'can you make the settings page scroll', item: { kind: 'thread', title: 'Scroll fix is next', spaceId: 'S', rootMessageId: 'm1' } }]);
  });

  // 2026-12-19 (Arjun: "if I ask it to create a thread, it should probably create a thread in that
  // channel"): a thread is a new message in the call's Space that mentions the agent, who is then
  // invoked as by any mention. It is not a question in the DM.
  it('starts a thread in the call’s Space, for the agent it mentions', async () => {
    const callTool = vi.fn(async () => ({ text: '{"messageId":"m1"}', isError: false }));
    const { run, events } = setup({ client: { callTool } });
    await run('post_message', { body: '[@Atlas](#member:A) Make the settings page scroll.', quote: 'can you make the settings page scroll' });
    expect(callTool).toHaveBeenCalledWith('post_message', { body: '[@Atlas](#member:A) Make the settings page scroll.', spaceId: 'S' }, { agentName: 'Huddle' });
    expect(events).toEqual([expect.objectContaining({ type: 'did', label: 'Posted a message: @Atlas Make the settings page scroll.' })]);
    expect(events.some((e) => e.type === 'asked')).toBe(false);
  });

  // GPT-Live can hand the same request over twice; the call's list used to catch the second.
  it('does the same thing on the same words once, in a turn and across turns', async () => {
    const callTool = vi.fn(async () => ({ text: '{"messageId":"m1"}', isError: false }));
    const first = setup({ client: { callTool } });
    const post = { body: 'Make the settings page scroll.', quote: 'Can you make the settings page scroll' };
    await first.run('post_message', post);
    expect(await first.run('post_message', { ...post, body: 'Scroll the settings page.' })).toMatch(/Already done in this call \(Posted a message: Make the settings page scroll\.\)/);
    const next = setup({ client: { callTool }, done: [{ tool: 'post_message', label: 'Posted a message: Make the settings page scroll.', quote: 'can you make the settings page scroll' }] });
    expect(await next.run('post_message', post)).toMatch(/Already done in this call/);
    expect(callTool).toHaveBeenCalledTimes(1);
    // Another tool on those words, or the same tool on new ones, still runs.
    await next.run('create_task', { title: 'Scroll the settings page', quote: 'can you make the settings page scroll' });
    await next.run('post_message', { body: 'Icons next.', quote: 'look at the icons' });
    expect(callTool).toHaveBeenCalledTimes(3);
    expect(next.events.map((e) => e.label)).toEqual(['Made a task: Scroll the settings page', 'Posted a message: Icons next.']);
  });

  // 2026-12-20 (Gagan: "i still want whatever task was added to show within the call"): a task made
  // or a thread started comes with what the call's list shows: its title, who it went to, its thread.
  it('says what to list for a task made and a thread started, and nothing for a reply', async () => {
    const task = setup({ client: { callTool: async () => ({ text: JSON.stringify({ task: { id: 'T1', spaceId: 'S', title: 'Scroll the settings page', assignee: 'M' }, messageId: 'card1' }), isError: false }) } });
    await task.run('create_task', { title: 'Scroll the settings page', assignee: 'M', quote: 'can you make the settings page scroll' });
    expect(task.events[0]).toMatchObject({ type: 'did', item: { kind: 'task', title: 'Scroll the settings page', to: 'Arjun', spaceId: 'S', rootMessageId: 'card1' } });

    const open = setup({ client: { callTool: async () => ({ text: JSON.stringify({ task: { id: 'T2', spaceId: 'S', title: 'Icons' } }), isError: false }) } });
    await open.run('create_task', { title: 'Icons', quote: 'look at the icons' });
    expect(open.events[0]!.item).toEqual({ kind: 'task', title: 'Icons', spaceId: 'S' });

    const thread = setup({ client: { callTool: async () => ({ text: '{"messageId":"m1"}', isError: false }) } });
    await thread.run('post_message', { body: '[@Atlas](#member:A) Make the settings page scroll.', quote: 'can you make the settings page scroll' });
    expect(thread.events[0]!.item).toEqual({ kind: 'thread', title: 'Make the settings page scroll.', to: 'Atlas', spaceId: 'S', rootMessageId: 'm1' });

    const reply = setup({ client: { callTool: async () => ({ text: '{"messageId":"m2","threadRoot":"m1"}', isError: false }) } });
    await reply.run('post_message', { body: 'Icons too.', threadRoot: 'm1', quote: 'look at the icons' });
    expect(reply.events[0]).toMatchObject({ type: 'did', label: 'Posted a message: Icons too.' });
    expect(reply.events[0]!.item).toBeUndefined();
  });

  it('shows nothing as done when the change failed', async () => {
    const { run, events } = setup({ client: { callTool: async () => ({ text: '{"code":"forbidden"}', isError: true }) } });
    expect(await run('post_message', { body: 'x', quote: 'look at the icons' })).toMatch(/It failed/);
    expect(events).toEqual([]);
  });

  it("says a tool's failure in words", async () => {
    const failed = setup({ client: { callTool: async () => ({ text: '{"code":"forbidden"}', isError: true }) } });
    expect(await failed.run('read_task', { taskId: 'T' })).toMatch(/It failed: .*forbidden/);
    const lost = setup({ client: { callTool: async () => { throw new Error('offline'); } } });
    expect(await lost.run('create_task', { task: { title: 'x' }, quote: 'make the settings page scroll' })).toMatch(/may not have gone through \(offline\)/);
  });
});
