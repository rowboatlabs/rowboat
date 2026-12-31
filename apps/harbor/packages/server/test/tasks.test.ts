import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpTools, routes, taskIsLive, taskWaitsOn, type Invocation, type Member, type Message, type Task, type TaskRefInfo } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor } from './helpers.js';

// Tasks (2026-12-01, "pods, org charts and tasks" in rowboat): work a member
// asks for in a space, told to the members a change concerns through a
// message in the space and nothing else. Every case speaks the wire.

let harbor: RunningHarbor;
let spaceId: string; // OSS: private; arjun (admin), tushar, priya, the agent
let openId: string; // Frontend: open, tushar's; arjun reads it without joining
let secretId: string; // Secret: private, tushar's alone
let scout: Member;
let scoutTools: Client;
const as = (token: string) => restClient(harbor, token);
const arjun = () => as('dev-arjun');
const tushar = () => as('dev-tushar');
const priya = () => as('dev-priya');
const tasks = (path = '', space = spaceId) => `/v1/spaces/${space}/tasks${path}`;

async function create(input: Record<string, unknown> = {}, client = arjun(), space = spaceId) {
  const r = await client.post(tasks('', space), { title: 'Fix the export', actingMode: 'direct', ...input });
  expect(r.status).toBe(200);
  return routes.createTask.response.parse(r.body);
}
async function update(taskId: string, input: Record<string, unknown>, client = arjun(), space = spaceId) {
  const r = await client.post(tasks(`/${taskId}`, space), { actingMode: 'direct', ...input });
  expect(r.status).toBe(200);
  return routes.updateTask.response.parse(r.body);
}
async function take(taskId: string, client = arjun()) {
  const r = await client.post(tasks(`/${taskId}/take`), { actingMode: 'direct' });
  expect(r.status).toBe(200);
  return routes.takeTask.response.parse(r.body);
}
async function read(taskId: string, client = arjun(), space = spaceId) {
  const r = await client.get(tasks(`/${taskId}`, space));
  expect(r.status).toBe(200);
  return routes.getTask.response.parse(r.body);
}
async function listed(query = '', client = arjun()) {
  const r = await client.get(`${tasks()}${query}`);
  expect(r.status).toBe(200);
  return routes.listTasks.response.parse(r.body);
}
const thread = async (rootId: string) => (await arjun().get(`/v1/spaces/${spaceId}/threads/${rootId}`)).body as { root: Message; messages: Message[] };
const stream = async () => (await arjun().get(`/v1/spaces/${spaceId}/stream`)).body.messages as Message[];
const taskEvents = async () => (await harbor.store.listEventsAfter(spaceId, 0)).map((e) => e.event).filter((e) => e.type === 'task');
const invocationsOf = async (agentId: string) =>
  ((await arjun().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === agentId);
const token = (member: { displayName: string; id: string }) => `[@${member.displayName}](#member:${member.id})`;
const TUSHAR = { displayName: 'Tushar', id: 'tushar' };
const PRIYA = { displayName: 'Priya', id: 'priya' };
const ARJUN = { displayName: 'Arjun', id: 'arjun' };

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'arjun', displayName: 'Arjun' },
      { id: 'tushar', displayName: 'Tushar' },
      { id: 'priya', displayName: 'Priya' },
      { id: 'outsider', displayName: 'Outsider' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'arjun' }],
  });
  spaceId = (await arjun().post('/v1/spaces', { name: 'OSS', visibility: 'private' })).body.space.id;
  const added = await arjun().post('/v1/agents', { displayName: 'Scout' });
  scout = added.body.agent;
  await arjun().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['tushar', 'priya', scout.id], actingMode: 'direct' });
  scoutTools = await agentClient(harbor, added.body.key.secret);
  openId = (await tushar().post('/v1/spaces', { name: 'Frontend', visibility: 'open' })).body.space.id;
  secretId = (await tushar().post('/v1/spaces', { name: 'Secret', visibility: 'private' })).body.space.id;
});

afterAll(async () => {
  await scoutTools.close();
  await harbor.close();
});

describe('a task given to someone else', () => {
  it('posts its card as the creator, mentions the assignee and not the reviewer, and invokes an agent it is for', async () => {
    const before = (await stream()).length;
    const { task, message, invocations } = await create({ description: 'One row short', assignee: scout.id, reviewer: 'priya', due: '2026-12-03' });

    expect(task).toMatchObject({ spaceId, title: 'Fix the export', status: 'open', assignee: scout.id, reviewer: 'priya', due: '2026-12-03', waitsOn: [], outputs: [], createdBy: { memberId: 'arjun', actingMode: 'direct' } });
    // The card is a new root in the stream, and it is the task's thread.
    expect(message).toMatchObject({ author: { memberId: 'arjun' }, mentions: [scout.id] });
    expect(message!.threadRoot).toBeUndefined();
    expect(task.threadRoot).toBe(message!.id);
    expect(message!.task).toEqual(task);
    expect(await stream()).toHaveLength(before + 1);
    expect(message!.body).toBe(`📋 **Fix the export**\n\nFor ${token(scout)} · review by @Priya · due 2026-12-03\n\nOne row short`);

    // The agent is invoked by the card, in the task's thread.
    expect(invocations).toEqual([expect.objectContaining({ agentId: scout.id, state: 'pending' })]);
    expect(await invocationsOf(scout.id)).toContainEqual(expect.objectContaining({ conversation: { spaceId, threadRootId: message!.id } }));
    expect((await taskEvents()).at(-1)).toMatchObject({ action: 'created', task: { id: task.id, threadRoot: message!.id }, by: { memberId: 'arjun' } });
  });

  it('asked for in a thread takes that thread as its own: the card is a reply and nothing new starts', async () => {
    const ask = (await arjun().post(`/v1/spaces/${spaceId}/messages`, { body: 'Client A says exports are short', actingMode: 'direct' })).body.message as Message;
    const reply = (await tushar().post(`/v1/spaces/${spaceId}/messages`, { body: 'I can look', threadRoot: ask.id, actingMode: 'direct' })).body.message as Message;
    const before = (await stream()).length;
    const { task, message } = await create({ assignee: 'tushar', threadRoot: reply.id });
    expect(task.threadRoot).toBe(ask.id);
    expect(message).toMatchObject({ threadRoot: ask.id, mentions: ['tushar'] });
    expect(await stream()).toHaveLength(before);
  });
});

describe('a task for yourself, or for no one', () => {
  it('posts nothing and has no thread, and is listed', async () => {
    const before = (await stream()).length;
    const mine = await create({ title: 'Mine', assignee: 'arjun' });
    const open = await create({ title: 'Anyone' });
    for (const written of [mine, open]) {
      expect(written.message).toBeUndefined();
      expect(written.task.threadRoot).toBeUndefined();
    }
    expect(await stream()).toHaveLength(before);
    expect((await listed()).tasks.map((t) => t.id)).toEqual(expect.arrayContaining([mine.task.id, open.task.id]));
  });

  it('is taken by one member: the next is told who has it, and taking it again changes nothing', async () => {
    const { task } = await create({ title: 'Up for grabs' });
    const first = await take(task.id, tushar());
    expect(first).toMatchObject({ taken: true, task: { assignee: 'tushar', status: 'in_progress', updatedBy: { memberId: 'tushar' } } });
    expect(first.message).toBeUndefined(); // no thread, no one to tell

    const second = await take(task.id, priya());
    expect(second).toMatchObject({ taken: false, task: { assignee: 'tushar' } });
    const events = (await taskEvents()).length;
    expect(await take(task.id, tushar())).toMatchObject({ taken: true, task: { assignee: 'tushar' } });
    expect(await taskEvents()).toHaveLength(events);
  });

  it('two members taking at once: exactly one gets it', async () => {
    const { task } = await create({ title: 'Race' });
    const results = await Promise.all([take(task.id, tushar()), take(task.id, priya()), take(task.id, arjun())]);
    expect(results.filter((r) => r.taken)).toHaveLength(1);
    const winner = results.find((r) => r.taken)!.task.assignee;
    expect((await read(task.id)).task.assignee).toBe(winner);
  });

  it('a finished task is not taken', async () => {
    const { task } = await create({ title: 'Over' });
    await update(task.id, { status: 'cancelled' });
    expect((await tushar().post(tasks(`/${task.id}/take`), { actingMode: 'direct' })).status).toBe(400);
  });
});

describe('handing a task on', () => {
  it('is one line in its thread to the new assignee, with the note; the member acting is never told', async () => {
    const { task, message } = await create({ title: 'SSO login', assignee: 'tushar' });
    const handed = await update(task.id, { assignee: 'priya', note: 'Endpoint is done in PR #212. Left: the staging check.' }, tushar());
    expect(handed.task).toMatchObject({ assignee: 'priya', threadRoot: message!.id, updatedBy: { memberId: 'tushar' } });
    expect(handed.message).toMatchObject({ threadRoot: message!.id, author: { memberId: 'tushar' }, mentions: ['priya'] });
    expect(handed.message!.body).toBe(`📋 **SSO login** handed to ${token(PRIYA)}\n\nEndpoint is done in PR #212. Left: the staging check.`);
    expect((await taskEvents()).at(-1)).toMatchObject({ action: 'updated', task: { id: task.id, assignee: 'priya' } });
  });

  it('a task with no thread gets its card first, quietly, then the line', async () => {
    const { task } = await create({ title: 'Quiet start', assignee: 'arjun' });
    const before = (await stream()).length;
    const handed = await update(task.id, { assignee: 'tushar' });
    const card = (await thread(handed.task.threadRoot!)).root;
    expect(card).toMatchObject({ mentions: [], task: { id: task.id } });
    expect(card.body).toBe('📋 **Quiet start**\n\nFor @Tushar');
    expect(handed.message).toMatchObject({ threadRoot: card.id, mentions: ['tushar'] });
    expect(await stream()).toHaveLength(before + 1);
  });

  it('refuses a member outside the space, and taking the assignee away tells no one new', async () => {
    const { task, message } = await create({ title: 'Members only', assignee: 'tushar' });
    const stranger = await arjun().post(tasks(`/${task.id}`), { assignee: 'outsider', actingMode: 'direct' });
    expect(stranger.status).toBe(400);
    expect(stranger.body.message).toContain('not a member of this space');
    const dropped = await update(task.id, { assignee: null });
    expect(dropped.task.assignee).toBeUndefined();
    expect(dropped.message).toMatchObject({ threadRoot: message!.id, mentions: [] });
    expect(dropped.message!.body).toBe('📋 **Members only** no longer assigned');
  });

  it('a change that changes nothing writes nothing; a new title alone is silent', async () => {
    const { task } = await create({ title: 'Same', assignee: 'tushar' });
    const events = (await taskEvents()).length;
    const again = await update(task.id, { title: 'Same', assignee: 'tushar', status: 'open' });
    expect(again.message).toBeUndefined();
    expect(await taskEvents()).toHaveLength(events);
    const renamed = await update(task.id, { title: 'Renamed', description: 'More detail', due: '2026-12-09', outputs: [{ title: 'PR #212', url: 'https://github.com/acme/app/pull/212' }] });
    expect(renamed.message).toBeUndefined();
    expect(renamed.task).toMatchObject({ title: 'Renamed', description: 'More detail', due: '2026-12-09', outputs: [{ title: 'PR #212' }] });
    expect(await taskEvents()).toHaveLength(events + 1);
    const cleared = await update(task.id, { description: null, due: null });
    expect(cleared.task.description).toBeUndefined();
    expect(cleared.task.due).toBeUndefined();
  });
});

describe('where a task stands', () => {
  it('blocked needs a reason and tells the member who asked; moving on drops the reason', async () => {
    const { task } = await create({ title: 'Eval set', assignee: 'tushar' });
    expect((await tushar().post(tasks(`/${task.id}`), { status: 'blocked', actingMode: 'direct' })).status).toBe(400);
    expect((await tushar().post(tasks(`/${task.id}`), { blocked: 'no data', actingMode: 'direct' })).status).toBe(400);
    const stuck = await update(task.id, { status: 'blocked', blocked: 'Needs 50 labelled summaries' }, tushar());
    expect(stuck.task).toMatchObject({ status: 'blocked', blocked: 'Needs 50 labelled summaries' });
    expect(stuck.message).toMatchObject({ mentions: ['arjun'] });
    expect(stuck.message!.body).toBe(`📋 **Eval set** blocked: Needs 50 labelled summaries · ${token(ARJUN)}`);
    const moving = await update(task.id, { status: 'in_progress' }, tushar());
    expect(moving.task.blocked).toBeUndefined();
    expect(moving.message!.body).toBe('📋 **Eval set** in progress');
  });

  it('done needs what came of it, and tells the member who asked and the one who had it', async () => {
    const { task } = await create({ title: 'Rotate keys', assignee: 'tushar' });
    expect((await tushar().post(tasks(`/${task.id}`), { status: 'done', actingMode: 'direct' })).status).toBe(400);
    const done = await update(task.id, { status: 'done', result: 'Rotated, old keys revoked.' }, priya());
    expect(done.task).toMatchObject({ status: 'done', result: 'Rotated, old keys revoked.' });
    expect(done.message!.mentions.sort()).toEqual(['arjun', 'tushar']);
    expect(done.message!.body).toBe(`📋 **Rotate keys** done · ${token(ARJUN)} ${token(TUSHAR)}\n\nRotated, old keys revoked.`);
    expect(taskIsLive(done.task.status)).toBe(false);
    // When it finished and who finished it stay put through a later edit, and go when it reopens.
    expect(done.task.finishedBy).toMatchObject({ memberId: 'priya' });
    const edited = await update(task.id, { title: 'Rotate the keys' });
    expect(edited.task.finishedAt).toBe(done.task.finishedAt);
    expect(edited.task.finishedBy).toMatchObject({ memberId: 'priya' });
    // Either end reopens.
    const reopened = await update(task.id, { status: 'open' });
    expect(reopened.task.status).toBe('open');
    expect(reopened.task.finishedAt).toBeUndefined();
    expect(reopened.task.finishedBy).toBeUndefined();
  });

  it('a reviewed task goes to its reviewer, who alone marks it done or sends it back', async () => {
    const { task } = await create({ title: 'CSV fix', assignee: 'tushar', reviewer: 'priya' });
    const ready = await update(task.id, { status: 'in_review', note: 'PR #212, with a test.' }, tushar());
    expect(ready.message).toMatchObject({ mentions: ['priya'] });
    expect(ready.message!.body).toBe(`📋 **CSV fix** ready for review · ${token(PRIYA)}\n\nPR #212, with a test.`);

    // Not the assignee, and not the admin who opened it: the reviewer.
    for (const client of [tushar(), arjun()]) {
      const r = await client.post(tasks(`/${task.id}`), { status: 'done', result: 'Shipped', actingMode: 'direct' });
      expect(r.status).toBe(403);
      expect(r.body.message).toContain('only they can mark it done');
    }
    const back = await update(task.id, { status: 'in_progress', note: 'Staging still drops a row.' }, priya());
    expect(back.message!.body).toBe(`📋 **CSV fix** sent back · ${token(TUSHAR)}\n\nStaging still drops a row.`);

    await update(task.id, { status: 'in_review' }, tushar());
    const done = await update(task.id, { status: 'done', result: '4,200 rows in, 4,200 out.' }, priya());
    expect(done.task.status).toBe('done');
    expect(done.message!.mentions.sort()).toEqual(['arjun', 'tushar']);
  });

  it('review needs a reviewer; only the reviewer, the creator or an admin changes who that is', async () => {
    const { task } = await create({ title: 'Audit log', assignee: 'priya' }, tushar());
    expect((await priya().post(tasks(`/${task.id}`), { status: 'in_review', actingMode: 'direct' })).status).toBe(400);
    // Naming the first reviewer is anyone's.
    expect((await update(task.id, { reviewer: 'tushar' }, priya())).task.reviewer).toBe('tushar');
    // Then the assignee cannot take the reviewer off to finish it themselves.
    const dropped = await priya().post(tasks(`/${task.id}`), { reviewer: null, actingMode: 'direct' });
    expect(dropped.status).toBe(403);
    const both = await priya().post(tasks(`/${task.id}`), { reviewer: 'priya', status: 'done', result: 'x', actingMode: 'direct' });
    expect(both.status).toBe(403);
    // The creator may, and so may an admin.
    expect((await update(task.id, { reviewer: 'priya' }, tushar())).task.reviewer).toBe('priya');
    expect((await update(task.id, { reviewer: null }, arjun())).task.reviewer).toBeUndefined();
  });
});

describe('tasks that name other tasks', () => {
  it('a part of a larger task, and one that waits: the reader is told what they may know', async () => {
    const whole = await create({ title: 'Client A wants SSO' });
    const backend = await create({ title: 'SAML endpoint', parent: { spaceId, taskId: whole.task.id } });
    // A task in an open space arjun has not joined is still his to read, and to name.
    const elsewhere = routes.createTask.response.parse((await tushar().post(tasks('', openId), { title: 'Login screen', actingMode: 'direct' })).body);
    const roles = await create({ title: 'Map roles', parent: { spaceId, taskId: whole.task.id }, waitsOn: [{ spaceId, taskId: backend.task.id }, { spaceId: openId, taskId: elsewhere.task.id }, { spaceId, taskId: backend.task.id }] });
    expect(roles.task.waitsOn).toEqual([{ spaceId, taskId: backend.task.id }, { spaceId: openId, taskId: elsewhere.task.id }]);

    const got = await read(roles.task.id);
    expect(got.refs).toEqual(
      expect.arrayContaining<TaskRefInfo>([
        { spaceId, taskId: whole.task.id, title: 'Client A wants SSO', status: 'open' },
        { spaceId, taskId: backend.task.id, title: 'SAML endpoint', status: 'open' },
        { spaceId: openId, taskId: elsewhere.task.id, title: 'Login screen', status: 'open' },
      ]),
    );
    expect(taskWaitsOn(got.task, got.refs)).toHaveLength(2);
    // Finishing one in another space writes nothing here, and the wait is worked out on the next read.
    const events = (await taskEvents()).length;
    await tushar().post(tasks(`/${elsewhere.task.id}`, openId), { status: 'done', result: 'Shipped', actingMode: 'direct' });
    await update(backend.task.id, { status: 'cancelled' });
    expect(await taskEvents()).toHaveLength(events + 1);
    const after = await read(roles.task.id);
    expect(taskWaitsOn(after.task, after.refs)).toEqual([]);

    expect((await read(whole.task.id)).children.map((c) => c.title).sort()).toEqual(['Map roles', 'SAML endpoint']);
  });

  it('a task in a space the reader cannot read is its ids and nothing more, and is no one else’s to name', async () => {
    const hidden = routes.createTask.response.parse((await tushar().post(tasks('', secretId), { title: 'Fundraise deck', actingMode: 'direct' })).body);
    // Tushar reads both spaces, so he may make an OSS task wait on the hidden one.
    const waiting = await create({ title: 'Announce', waitsOn: [{ spaceId: secretId, taskId: hidden.task.id }] }, tushar());
    const forArjun = await read(waiting.task.id);
    expect(forArjun.refs).toEqual([{ spaceId: secretId, taskId: hidden.task.id }]);
    expect(JSON.stringify(forArjun)).not.toContain('Fundraise');
    expect(taskWaitsOn(forArjun.task, forArjun.refs)).toHaveLength(1); // unknown counts as waiting
    expect((await read(waiting.task.id, tushar())).refs).toEqual([{ spaceId: secretId, taskId: hidden.task.id, title: 'Fundraise deck', status: 'open' }]);

    // A part of an OSS task that lives in the hidden space shows only to who can read it.
    const whole = await create({ title: 'Launch' }, tushar());
    await tushar().post(tasks('', secretId), { title: 'Investor update', parent: { spaceId, taskId: whole.task.id }, actingMode: 'direct' });
    expect((await read(whole.task.id)).children).toEqual([]);
    expect((await read(whole.task.id, tushar())).children.map((c) => c.title)).toEqual(['Investor update']);

    // Arjun cannot name it, and is told no more than for a task that is not there.
    const named = await arjun().post(tasks(), { title: 'Peek', waitsOn: [{ spaceId: secretId, taskId: hidden.task.id }], actingMode: 'direct' });
    const missing = await arjun().post(tasks(), { title: 'Peek', waitsOn: [{ spaceId, taskId: '01HZZZZZZZZZZZZZZZZZZZZZZZ' }], actingMode: 'direct' });
    expect(named.status).toBe(400);
    expect(missing.status).toBe(400);
    expect(named.body.message.replace(hidden.task.id, 'X')).toBe(missing.body.message.replace('01HZZZZZZZZZZZZZZZZZZZZZZZ', 'X'));
    // A wait already there survives someone else's edit of the list.
    const kept = await update(waiting.task.id, { waitsOn: [{ spaceId: secretId, taskId: hidden.task.id }], title: 'Announce it' }, arjun());
    expect(kept.task.waitsOn).toHaveLength(1);
  });

  it('refuses a task that names itself, or a parent that is already part of it', async () => {
    const a = await create({ title: 'A' });
    const b = await create({ title: 'B', parent: { spaceId, taskId: a.task.id } });
    const c = await create({ title: 'C', parent: { spaceId, taskId: b.task.id } });
    expect((await arjun().post(tasks(`/${a.task.id}`), { parent: { spaceId, taskId: a.task.id }, actingMode: 'direct' })).status).toBe(400);
    expect((await arjun().post(tasks(`/${a.task.id}`), { waitsOn: [{ spaceId, taskId: a.task.id }], actingMode: 'direct' })).status).toBe(400);
    const loop = await arjun().post(tasks(`/${a.task.id}`), { parent: { spaceId, taskId: c.task.id }, actingMode: 'direct' });
    expect(loop.status).toBe(400);
    expect(loop.body.message).toContain('already part of this one');
    expect((await update(c.task.id, { parent: null })).task.parent).toBeUndefined();
  });
});

describe('reading tasks', () => {
  it('a space’s tasks narrow by status and by assignee', async () => {
    const one = await create({ title: 'Filter me', assignee: 'priya' });
    await update(one.task.id, { status: 'blocked', blocked: 'waiting' }, priya());
    const blocked = await listed('?status=blocked,in_review');
    expect(blocked.tasks.map((t) => t.id)).toContain(one.task.id);
    expect(blocked.tasks.every((t) => t.status === 'blocked' || t.status === 'in_review')).toBe(true);
    const hers = await listed('?assignee=priya');
    expect(hers.tasks.map((t) => t.id)).toContain(one.task.id);
    expect(hers.tasks.every((t) => t.assignee === 'priya')).toBe(true);
    expect((await arjun().get(`${tasks()}?status=nope`)).status).toBe(400);
  });

  it('my tasks are the live ones I have and the ones waiting for my review, in every space I am in', async () => {
    const mine = await create({ title: 'Priya has this', assignee: 'priya' });
    const finished = await create({ title: 'Priya finished this', assignee: 'priya' });
    await update(finished.task.id, { status: 'done', result: 'ok' }, priya());
    const toReview = await create({ title: 'Priya reviews this', assignee: 'tushar', reviewer: 'priya' });
    const notYet = await create({ title: 'Priya reviews this later', assignee: 'tushar', reviewer: 'priya' });
    await update(toReview.task.id, { status: 'in_review' }, tushar());
    const lobby = (await arjun().get('/v1/spaces')).body.spaces.find((s: { name: string }) => s.name === 'Lobby').id as string;
    const inLobby = routes.createTask.response.parse((await arjun().post(tasks('', lobby), { title: 'In the lobby', assignee: 'priya', actingMode: 'direct' })).body);

    const r = await priya().get('/v1/tasks');
    expect(r.status).toBe(200);
    const ids = routes.myTasks.response.parse(r.body).tasks.map((t) => t.id);
    expect(ids).toEqual(expect.arrayContaining([mine.task.id, toReview.task.id, inLobby.task.id]));
    expect(ids).not.toContain(finished.task.id);
    expect(ids).not.toContain(notYet.task.id);
  });

  it('everyone’s tasks are the live ones in every space I am in, whoever has them', async () => {
    const hers = await create({ title: 'Priya has this one' });
    await update(hers.task.id, { assignee: 'priya' });
    const noOnes = await create({ title: 'No one has this' });
    const finished = await create({ title: 'Finished by Tushar', assignee: 'tushar' });
    await update(finished.task.id, { status: 'done', result: 'ok' }, tushar());
    const elsewhere = (await arjun().post('/v1/spaces', { name: 'Arjun alone', visibility: 'private' })).body.space.id as string;
    const hidden = await create({ title: 'Where Tushar is not' }, arjun(), elsewhere);

    const all = routes.allTasks.response.parse((await tushar().get('/v1/tasks/all')).body).tasks.map((t) => t.id);
    expect(all).toEqual(expect.arrayContaining([hers.task.id, noOnes.task.id]));
    expect(all).not.toContain(finished.task.id);
    expect(all).not.toContain(hidden.task.id);
    expect(routes.allTasks.response.parse((await arjun().get('/v1/tasks/all')).body).tasks.map((t) => t.id)).toContain(hidden.task.id);

    // An archived space's tasks are left off.
    expect((await arjun().post(`/v1/spaces/${elsewhere}/archive`, { actingMode: 'direct' })).status).toBe(200);
    expect(routes.allTasks.response.parse((await arjun().get('/v1/tasks/all')).body).tasks.map((t) => t.id)).not.toContain(hidden.task.id);

    // The agent face reads the same list by leaving the space out.
    const agents = await call<{ tasks: Task[] }>(scoutTools, 'list_tasks', {});
    expect(agents.tasks.map((t) => t.id)).toEqual(expect.arrayContaining([hers.task.id, noOnes.task.id]));
    expect(agents.tasks.map((t) => t.id)).not.toContain(finished.task.id);

    // With `finishedSince`, what ended since then comes too (2026-12-20): a cancelled one as well, and nothing from before.
    const dropped = await create({ title: 'Dropped by Tushar', assignee: 'tushar' });
    await update(dropped.task.id, { status: 'cancelled' }, tushar());
    const since = (at: string) => tushar().get(`/v1/tasks/all?finishedSince=${encodeURIComponent(at)}`);
    const recent = routes.allTasks.response.parse((await since('2020-01-01T00:00:00+05:30')).body).tasks.map((t) => t.id);
    expect(recent).toEqual(expect.arrayContaining([hers.task.id, noOnes.task.id, finished.task.id, dropped.task.id]));
    const later = routes.allTasks.response.parse((await since(new Date(Date.now() + 60_000).toISOString())).body).tasks.map((t) => t.id);
    expect(later).toEqual(expect.arrayContaining([hers.task.id, noOnes.task.id]));
    expect(later).not.toContain(finished.task.id);
    expect((await since('yesterday')).status).toBe(400);
    const withDone = await call<{ tasks: Task[] }>(scoutTools, 'list_tasks', { finishedSince: '2020-01-01T00:00:00Z' });
    expect(withDone.tasks.map((t) => t.id)).toContain(finished.task.id);
  });

  it('is for who can read the space, and writing is for members', async () => {
    const outsider = as('dev-outsider');
    const { task } = await create({ title: 'Members only' });
    expect((await outsider.get(tasks())).status).toBe(403);
    expect((await outsider.get(tasks(`/${task.id}`))).status).toBe(403);
    expect((await outsider.post(tasks(), { title: 'x', actingMode: 'direct' })).status).toBe(403);
    expect((await outsider.post(tasks(`/${task.id}`), { title: 'Mine now', actingMode: 'direct' })).status).toBe(403);
    expect((await outsider.post(tasks(`/${task.id}/take`), { actingMode: 'direct' })).status).toBe(403);
    expect((await outsider.post(`/v1/spaces/${spaceId}/messages`, { taskId: task.id, body: 'hi', actingMode: 'direct' })).status).toBe(403);
    expect((await outsider.get('/v1/tasks')).body.tasks).toEqual([]);
    // An open space is read without joining, and written only after.
    expect((await arjun().get(tasks('', openId))).status).toBe(200);
    expect((await arjun().post(tasks('', openId), { title: 'x', actingMode: 'direct' })).status).toBe(403);
    expect((await arjun().get(tasks('/01HZZZZZZZZZZZZZZZZZZZZZZZ'))).status).toBe(404);
  });
});

describe('the task’s thread', () => {
  it('the first message about a task starts its one thread, with its card first; later ones reply there', async () => {
    const { task } = await create({ title: 'Talk about me' });
    const before = (await stream()).length;
    const first = (await tushar().post(`/v1/spaces/${spaceId}/messages`, { taskId: task.id, body: 'Is this still wanted?', actingMode: 'direct' })).body.message as Message;
    const root = (await read(task.id)).task.threadRoot!;
    expect(first.threadRoot).toBe(root);
    expect((await thread(root)).root).toMatchObject({ author: { memberId: 'tushar' }, task: { id: task.id, threadRoot: root } });
    const second = (await arjun().post(`/v1/spaces/${spaceId}/messages`, { taskId: task.id, body: 'Yes', actingMode: 'direct' })).body.message as Message;
    expect(second.threadRoot).toBe(root);
    expect(await stream()).toHaveLength(before + 1);
    // Once it has a thread, a change of status shows there even with no one to tell.
    const started = await update(task.id, { status: 'in_progress' });
    expect(started.message).toMatchObject({ threadRoot: root, mentions: [] });
    expect((await arjun().post(`/v1/spaces/${spaceId}/messages`, { taskId: task.id, threadRoot: root, body: 'x', actingMode: 'direct' })).status).toBe(400);
  });

  it('the card cannot be edited; deleting it leaves the task', async () => {
    const { task, message } = await create({ title: 'Card', assignee: 'tushar' });
    expect((await arjun().post(`/v1/spaces/${spaceId}/messages/${message!.id}/edit`, { body: 'rewritten', actingMode: 'direct' })).status).toBe(400);
    const gone = await arjun().post(`/v1/spaces/${spaceId}/messages/${message!.id}/delete`, { actingMode: 'direct' });
    expect(gone.status).toBe(200);
    expect(gone.body.message.task).toBeUndefined();
    expect((await read(task.id)).task.title).toBe('Card');
  });

  it('the card shows the task as it stands, and reaches live clients as the message, then the task', async () => {
    const live = await liveClient(harbor, 'dev-tushar');
    try {
      live.send({ kind: 'subscribe', spaceId });
      await live.until((frames) => frames.some((f) => f.kind === 'subscribed'), 'subscribed');
      const { task, message } = await create({ title: 'Live', assignee: 'tushar' });
      await live.until(() => live.events().some((f) => f.event.type === 'task' && f.event.task.id === task.id), 'the task');
      const posted = live.events().find((f) => f.event.type === 'message' && f.event.message.id === message!.id)!;
      const created = live.events().find((f) => f.event.type === 'task' && f.event.task.id === task.id)!;
      expect(created.offset).toBeGreaterThan(posted.offset);
      expect(created.event).toMatchObject({ action: 'created', task: { threadRoot: message!.id } });
      await update(task.id, { status: 'in_progress' }, tushar());
      expect((await thread(message!.id)).root.task).toMatchObject({ status: 'in_progress' });
    } finally {
      live.close();
    }
  });
});

describe('agents and tasks', () => {
  it('an agent finds its work, takes it, hands it on with a note, and is told when a person gives it more', async () => {
    const open = await create({ title: 'Sweep stale issues' });
    const given = await create({ title: 'Draft release notes', assignee: scout.id });
    const mine = await call<{ tasks: Task[] }>(scoutTools, 'list_my_tasks', {});
    expect(mine.tasks.map((t) => t.id)).toContain(given.task.id);
    expect(mine.tasks.map((t) => t.id)).not.toContain(open.task.id);

    const unassigned = await call<{ tasks: Task[] }>(scoutTools, 'list_tasks', { spaceId, status: ['open'] });
    expect(unassigned.tasks.map((t) => t.id)).toContain(open.task.id);
    const taken = await call<{ task: Task; taken: boolean }>(scoutTools, 'take_task', { spaceId, taskId: open.task.id });
    expect(taken).toMatchObject({ taken: true, task: { assignee: scout.id, status: 'in_progress', updatedBy: { memberId: scout.id } } });
    expect((await call<{ taken: boolean }>(scoutTools, 'take_task', { spaceId, taskId: (await create({ title: 'Has an owner', assignee: 'tushar' })).task.id })).taken).toBe(false);

    const handed = await call<{ task: Task; messageId?: string }>(scoutTools, 'update_task', {
      spaceId,
      taskId: open.task.id,
      assignee: 'tushar',
      outputs: [{ title: 'Closed issues', url: 'https://github.com/acme/app/issues?q=is%3Aclosed' }],
      note: 'Closed 4 stale issues. Left: two need an owner.',
    });
    expect(handed.task).toMatchObject({ assignee: 'tushar', outputs: [{ title: 'Closed issues' }] });
    const line = (await thread(handed.task.threadRoot!)).messages.at(-1)!;
    expect(line).toMatchObject({ id: handed.messageId, author: { memberId: scout.id }, mentions: ['tushar'] });
    expect(line.body).toContain('Closed 4 stale issues. Left: two need an owner.');

    const got = await call<{ task: Task; refs: TaskRefInfo[]; children: TaskRefInfo[] }>(scoutTools, 'read_task', { spaceId, taskId: open.task.id });
    expect(got.task.id).toBe(open.task.id);
    const said = await call<{ messageId: string; threadRoot?: string }>(scoutTools, 'post_message', { spaceId, taskId: open.task.id, body: 'One more closed.' });
    expect(said.threadRoot).toBe(handed.task.threadRoot);
  });

  it('an agent opens a task for a person, who is told; one it opens for itself is silent', async () => {
    const before = (await stream()).length;
    const own = await call<{ task: Task; messageId?: string }>(scoutTools, 'create_task', { spaceId, title: 'Weekly sweep', assignee: scout.id });
    expect(own.messageId).toBeUndefined();
    expect(await stream()).toHaveLength(before);
    const forArjun = await call<{ task: Task; messageId?: string }>(scoutTools, 'create_task', { spaceId, title: 'Pick an owner for #88', assignee: 'arjun', parent: { spaceId, taskId: own.task.id } });
    expect((await thread(forArjun.messageId!)).root).toMatchObject({ author: { memberId: scout.id }, mentions: ['arjun'] });
    expect(forArjun.task.parent).toEqual({ spaceId, taskId: own.task.id });
  });
});

describe('a task made from a message', () => {
  const say = async (body: string, threadRoot?: string) =>
    ((await arjun().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) })).body as { message: Message }).message;

  it('keeps the exact message, and lives in its thread', async () => {
    const root = await say('Are payment retries safe?');
    const reply = await say('Someone should check', root.id);
    const { task, message } = await create({ title: 'Check retries', source: reply.id, assignee: 'tushar' });
    expect(task).toMatchObject({ source: reply.id, threadRoot: root.id });
    expect(message?.threadRoot).toBe(root.id);
    expect((await read(task.id)).task.source).toBe(reply.id);
    // The same message may give a second piece of work.
    expect((await create({ title: 'Check timeouts', source: reply.id })).task.id).not.toBe(task.id);
  });

  it('refuses a message that is not in the space, and a thread the message is not in', async () => {
    const [one, two] = [await say('One'), await say('Two')];
    expect((await arjun().post(tasks(), { title: 'x', actingMode: 'direct', source: '01HZZZZZZZZZZZZZZZZZZZZZZA' })).status).toBe(404);
    expect((await arjun().post(tasks(), { title: 'x', actingMode: 'direct', source: one.id, threadRoot: two.id })).status).toBe(400);
  });

  it('one save makes one task, however often or at once it is sent', async () => {
    const source = (await say(`${token(scout)} can you look?`)).id;
    const input = { title: 'Look at it', source, assignee: scout.id, key: 'draft-1' };
    const invoked = (await invocationsOf(scout.id)).length;
    const events = (await taskEvents()).length;
    const made = await Promise.all([create(input), create(input), create(input)]);
    made.push(await create(input));
    expect(new Set(made.map((m) => m.task.id)).size).toBe(1);
    expect(made.filter((m) => m.message)).toHaveLength(1);
    expect((await taskEvents()).length).toBe(events + 1);
    expect((await invocationsOf(scout.id)).length).toBe(invoked + 1);
    expect((await thread(source)).messages).toHaveLength(1);
  });

  it('answers a repeated save with the task as it stands, and refuses the key with other words', async () => {
    const { task } = await create({ title: 'Write it up', key: 'draft-2' });
    await update(task.id, { status: 'in_progress' });
    expect((await create({ title: 'Write it up', key: 'draft-2' })).task).toMatchObject({ id: task.id, status: 'in_progress' });
    const changed = await arjun().post(tasks(), { title: 'Write it up well', actingMode: 'direct', key: 'draft-2' });
    expect(changed.status).toBe(400);
    // A key is its member's own: another member's is another draft.
    expect((await create({ title: 'Write it up', key: 'draft-2' }, tushar())).task.id).not.toBe(task.id);
  });

  it('checks access before answering a repeated save', async () => {
    const { task } = await create({ title: 'Private', key: 'draft-3' }, tushar(), secretId);
    expect(task.title).toBe('Private');
    const outside = await arjun().post(tasks('', secretId), { title: 'Private', actingMode: 'direct', key: 'draft-3' });
    expect([403, 404]).toContain(outside.status);
  });

  it('an agent can do both', async () => {
    const source = (await say('Tidy the labels')).id;
    const args = { spaceId, title: 'Tidy the labels', source, key: 'scout-1' };
    const a = await call<{ task: Task }>(scoutTools, 'create_task', args);
    const b = await call<{ task: Task }>(scoutTools, 'create_task', args);
    expect(a.task.source).toBe(source);
    expect(b.task.id).toBe(a.task.id);
  });
});
