import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpTools, routes, standingParagraph, type Chart, type Invocation, type Member, type Message, type Space, type Task } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor } from './helpers.js';

// Autonomous spaces (2026-12-02, Arjun: "autonomous channels"): a space its
// DRI, a team agent, runs with no one having to step in. What reaches the
// DRI is what is asked of no one in the space; the charter is CHARTER.md;
// the chart is a read of every autonomous space. Every case speaks the wire.

let harbor: RunningHarbor;
let ada: Member; // a team agent: the DRI
let finn: Member; // a team agent: another member
let mine: Member; // arjun's personal agent
let adaTools: Client;
const as = (token: string) => restClient(harbor, token);
const arjun = () => as('dev-arjun');
const tushar = () => as('dev-tushar');
const outsider = () => as('dev-outsider');
type Rest = ReturnType<typeof restClient>;

const token = (m: { displayName: string; id: string }) => `[@${m.displayName}](#member:${m.id})`;
const stream = async (spaceId: string) => (await arjun().get(`/v1/spaces/${spaceId}/stream`)).body.messages as Message[];
const turns = async (spaceId: string, agentId: string) =>
  ((await arjun().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === agentId);
const members = async (spaceId: string) => ((await arjun().get(`/v1/spaces/${spaceId}/members`)).body.members as Member[]).map((m) => m.id);
async function chart(client: Rest = arjun()): Promise<Chart> {
  const r = await client.get('/v1/chart');
  expect(r.status).toBe(200);
  return routes.getChart.response.parse(r.body);
}
async function autonomous(name: string, extra: Record<string, unknown> = {}, client: Rest = arjun()): Promise<Space> {
  const r = await client.post('/v1/spaces', { name, visibility: 'open', autonomous: { dri: ada.id, ...extra } });
  if (r.status !== 200) throw new Error(`create refused (${r.status}): ${r.body.message}`);
  return r.body.space as Space;
}
async function task(spaceId: string, input: Record<string, unknown>, client: Rest = arjun()) {
  const r = await client.post(`/v1/spaces/${spaceId}/tasks`, { title: 'Do it', actingMode: 'direct', ...input });
  if (r.status !== 200) throw new Error(`task refused (${r.status}): ${r.body.message}`);
  return routes.createTask.response.parse(r.body);
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'arjun', displayName: 'Arjun' },
      { id: 'tushar', displayName: 'Tushar' },
      { id: 'outsider', displayName: 'Outsider' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'arjun' }],
  });
  const added = await arjun().post('/v1/agents', { displayName: 'Ada' });
  ada = added.body.agent;
  adaTools = await agentClient(harbor, added.body.key.secret);
  finn = (await arjun().post('/v1/agents', { displayName: 'Finn' })).body.agent;
  mine = (await arjun().post('/v1/agents', { displayName: "Arjun's Claude", personal: true })).body.agent;
});

afterAll(async () => {
  await adaTools.close();
  await harbor.close();
});

describe('making an autonomous space', () => {
  it('names a team agent its DRI, adds it, writes the charter, and starts nothing', async () => {
    const space = await autonomous('growth', { charter: '# Growth\n\nMore of the right customers.' });
    expect(space).toMatchObject({ name: 'growth', autonomous: true, dri: ada.id });
    expect((await members(space.id)).sort()).toEqual(['arjun', ada.id].sort());
    const charter = (await arjun().get(`/v1/spaces/${space.id}/assets`)).body.entries.find((e: { path: string }) => e.path === 'CHARTER.md');
    expect(charter).toBeDefined();
    expect((await arjun().get(`/v1/spaces/${space.id}/assets/${charter.id}`)).body.content).toBe('# Growth\n\nMore of the right customers.');
    // Being made DRI is not a request: no turn, no message.
    expect(await turns(space.id, ada.id)).toEqual([]);
    expect(await stream(space.id)).toEqual([]);
  });

  it('refuses a person, a personal agent, or no one as DRI, and makes no space', async () => {
    const before = (await arjun().get('/v1/spaces')).body.spaces.length;
    for (const dri of ['tushar', mine.id, 'ghost']) {
      const r = await arjun().post('/v1/spaces', { name: `nope-${dri}`, autonomous: { dri } });
      expect(r.status).toBe(400);
    }
    expect((await arjun().post('/v1/spaces', { name: 'nope', autonomous: { dri: 'tushar' } })).body.message).toContain('is a person');
    expect((await arjun().get('/v1/spaces')).body.spaces.length).toBe(before);
  });

  it('a regular space is made autonomous by any member, given another DRI, and made regular again', async () => {
    const spaceId = (await tushar().post('/v1/spaces', { name: 'support', visibility: 'private' })).body.space.id as string;
    const live = await liveClient(harbor, 'dev-arjun');
    try {
      const set = await tushar().put(`/v1/spaces/${spaceId}/autonomy`, { dri: finn.id, charter: 'Answer every customer the same day.', actingMode: 'direct' });
      expect(set.status).toBe(200);
      expect(set.body.space).toMatchObject({ autonomous: true, dri: finn.id });
      expect((await tushar().get(`/v1/spaces/${spaceId}/members`)).body.members.map((m: Member) => m.id).sort()).toEqual(['tushar', finn.id].sort());
      // Everyone is told the chart reads differently, without being told what.
      await live.until((frames) => frames.some((f) => f.kind === 'chart_changed'), 'chart_changed');
      // The same again changes nothing.
      const again = await tushar().put(`/v1/spaces/${spaceId}/autonomy`, { dri: finn.id, actingMode: 'direct' });
      expect(again.body.space).toEqual(set.body.space);
      const other = await tushar().put(`/v1/spaces/${spaceId}/autonomy`, { dri: ada.id, actingMode: 'direct' });
      expect(other.body.space).toMatchObject({ autonomous: true, dri: ada.id });
      const off = await tushar().put(`/v1/spaces/${spaceId}/autonomy`, { dri: null, actingMode: 'direct' });
      expect(off.body.space.autonomous).toBe(false);
      expect(off.body.space.dri).toBeUndefined();
      // Not a member: refused.
      expect((await outsider().put(`/v1/spaces/${spaceId}/autonomy`, { dri: ada.id, actingMode: 'direct' })).status).toBe(403);
    } finally {
      live.close();
    }
  });

  it('a DM is never autonomous', async () => {
    const dm = (await arjun().post('/v1/direct', { memberId: 'tushar' })).body.space.id as string;
    const r = await arjun().put(`/v1/spaces/${dm}/autonomy`, { dri: ada.id, actingMode: 'direct' });
    expect(r.status).toBe(400);
  });

  it('a DRI who leaves leaves the space autonomous with no DRI, until a member names another', async () => {
    const space = await autonomous('ops');
    expect((await arjun().post(`/v1/spaces/${space.id}/members/${ada.id}/remove`, { actingMode: 'direct' })).body).toEqual({ removed: true });
    const after = ((await arjun().get('/v1/spaces')).body.spaces as Space[]).find((s) => s.id === space.id)!;
    expect(after).toMatchObject({ autonomous: true });
    expect(after.dri).toBeUndefined();
    const named = await arjun().put(`/v1/spaces/${space.id}/autonomy`, { dri: ada.id, actingMode: 'direct' });
    expect(named.body.space).toMatchObject({ dri: ada.id });
    expect(await members(space.id)).toContain(ada.id);
  });
});

describe('what reaches the DRI', () => {
  it('a person’s message that mentions no one, telling it the space is its to run and where the charter is', async () => {
    const space = await autonomous('content', { charter: 'Two posts a week.' });
    await arjun().post(`/v1/spaces/${space.id}/members`, { memberIds: ['tushar', finn.id], actingMode: 'direct' });
    const posted = await tushar().post(`/v1/spaces/${space.id}/messages`, { body: 'We need a launch post for Friday', actingMode: 'direct' });
    expect(posted.status).toBe(200);
    const [turn] = await turns(space.id, ada.id);
    expect(turn).toMatchObject({ state: 'pending', trigger: { authorId: 'tushar' }, where: { autonomy: { dri: ada.id, charter: true } } });
    const told = standingParagraph({ invocation: turn!, agentId: ada.id, names: new Map(), orgAddress: 'x' });
    expect(told).toContain('This is an autonomous space: its charter is the file CHARTER.md in it.');
    expect(told).toContain('You are its DRI: you run it, and nothing here waits on a person.');
    // Another agent asked for something there is told who the DRI is.
    await tushar().post(`/v1/spaces/${space.id}/messages`, { body: `${token(finn)} draft it`, actingMode: 'direct' });
    const [finnTurn] = await turns(space.id, finn.id);
    expect(standingParagraph({ invocation: finnTurn!, agentId: finn.id, names: new Map([[ada.id, 'Ada']]), orgAddress: 'x' })).toContain(`Its DRI is [@Ada](#member:${ada.id})`);
    // That message named Finn, so it was not also the DRI's.
    expect(await turns(space.id, ada.id)).toHaveLength(1);
  });

  it('not a reply in a thread, not an agent’s message, not one sent to people only, and nothing in a regular space', async () => {
    const space = await autonomous('design');
    await arjun().post(`/v1/spaces/${space.id}/members`, { memberIds: ['tushar'], actingMode: 'direct' });
    const root = (await tushar().post(`/v1/spaces/${space.id}/messages`, { body: 'Logo ideas?', actingMode: 'direct' })).body.message as Message;
    expect(await turns(space.id, ada.id)).toHaveLength(1);
    await arjun().post(`/v1/spaces/${space.id}/messages`, { body: 'I like the second one', threadRoot: root.id, actingMode: 'direct', peopleOnly: true });
    await call(adaTools, 'post_message', { spaceId: space.id, body: 'Noted: I will pick one by Friday.' });
    expect(await turns(space.id, ada.id)).toHaveLength(1);
    // A regular space: the same message reaches no one.
    const plain = (await arjun().post('/v1/spaces', { name: 'plain' })).body.space.id as string;
    await arjun().post(`/v1/spaces/${plain}/members`, { memberIds: [ada.id], actingMode: 'direct' });
    await arjun().post(`/v1/spaces/${plain}/messages`, { body: 'Anyone around?', actingMode: 'direct' });
    expect(await turns(plain, ada.id)).toEqual([]);
  });

  it('a task opened for no one, posted mentioning the DRI', async () => {
    const space = await autonomous('backend');
    const { task: t, message } = await task(space.id, { title: 'Rate-limit the export API' });
    expect(message).toMatchObject({ mentions: [ada.id] });
    expect(message!.body).toContain(token(ada));
    expect(t.threadRoot).toBe(message!.id);
    expect((await turns(space.id, ada.id)).map((i) => i.trigger.messageId)).toEqual([message!.id]);
    // A task for someone else tells them, not the DRI; one the DRI opens tells no one.
    await arjun().post(`/v1/spaces/${space.id}/members`, { memberIds: [finn.id], actingMode: 'direct' });
    const forFinn = await task(space.id, { title: 'Write the migration', assignee: finn.id });
    expect(forFinn.message).toMatchObject({ mentions: [finn.id] });
    const own = await call<{ task: Task; messageId?: string }>(adaTools, 'create_task', { spaceId: space.id, title: 'Plan the week' });
    expect(own.messageId).toBeUndefined();
  });

  it('a task done, blocked or ready for review, and nothing else', async () => {
    const space = await autonomous('qa');
    await arjun().post(`/v1/spaces/${space.id}/members`, { memberIds: ['tushar', finn.id], actingMode: 'direct' });
    const { task: t } = await task(space.id, { title: 'Test SSO', assignee: 'tushar', reviewer: 'arjun' });
    const before = (await turns(space.id, ada.id)).length;
    const step = async (input: Record<string, unknown>, client: Rest = tushar()) => {
      const r = await client.post(`/v1/spaces/${space.id}/tasks/${t.id}`, { actingMode: 'direct', ...input });
      expect(r.status).toBe(200);
      return r.body.message as Message | undefined;
    };
    await step({ status: 'in_progress' });
    expect((await turns(space.id, ada.id)).length).toBe(before);
    const blocked = await step({ status: 'blocked', blocked: 'No staging account' });
    expect(blocked!.mentions).toContain(ada.id);
    await step({ status: 'in_progress' });
    const review = await step({ status: 'in_review' });
    expect(review!.mentions).toEqual(expect.arrayContaining(['arjun', ada.id]));
    const done = await step({ status: 'done', result: 'Passes on staging' }, arjun());
    expect(done!.mentions).toContain(ada.id);
  });
});

describe('the chart', () => {
  it('is every autonomous space the reader can read, with its DRI, members and work', async () => {
    const space = await autonomous('frontend');
    await arjun().post(`/v1/spaces/${space.id}/members`, { memberIds: ['tushar', finn.id], actingMode: 'direct' });
    await task(space.id, { title: 'Login screen', assignee: finn.id });
    await task(space.id, { title: 'Nobody’s yet' });
    const secret = (await arjun().post('/v1/spaces', { name: 'fundraise', visibility: 'private', autonomous: { dri: ada.id } })).body.space as Space;

    const c = await chart();
    const fe = c.spaces.find((s) => s.spaceId === space.id)!;
    expect(fe).toMatchObject({ name: 'frontend', visibility: 'open', archived: false, charter: false, liveTasks: 2, dri: { memberId: ada.id } });
    // People first, then agents; the DRI is not among the members.
    expect(fe.members.map((m) => m.memberId)).toEqual(['arjun', 'tushar', finn.id]);
    expect(fe.members.find((m) => m.memberId === finn.id)).toMatchObject({ liveTasks: 1, current: { title: 'Login screen', status: 'open' } });
    // Regular spaces are not on it; a private one only for its members.
    expect(c.spaces.every((s) => s.name !== 'Lobby')).toBe(true);
    expect(c.spaces.some((s) => s.spaceId === secret.id)).toBe(true);
    expect((await chart(tushar())).spaces.some((s) => s.spaceId === secret.id)).toBe(false);
    expect((await chart(tushar())).spaces.some((s) => s.spaceId === space.id)).toBe(true);
  });

  it('is read through read_chart, and set_autonomy and create_space work on the agent face too', async () => {
    const seen = await call<Chart>(adaTools, 'read_chart', {});
    expect(seen.spaces.length).toBeGreaterThan(0);
    const made = await call<{ space: Space }>(adaTools, 'create_space', { name: 'research', autonomous: { dri: finn.id, charter: 'Find out what customers want.' } });
    expect(made.space).toMatchObject({ autonomous: true, dri: finn.id });
    const changed = await call<{ space: Space }>(adaTools, 'set_autonomy', { spaceId: made.space.id, dri: null });
    expect(changed.space.autonomous).toBe(false);
  });
});

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}
