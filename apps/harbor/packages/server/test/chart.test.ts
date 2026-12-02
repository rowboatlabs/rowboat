import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  chartTemplate,
  describeChartOps,
  leadOf,
  mcpTools,
  positionsIn,
  reportsTo,
  rootPods,
  routes,
  standingParagraph,
  type Chart,
  type ChartOp,
  type ChartProposal,
  type Invocation,
  type Member,
  type Message,
  type Position,
  type Task,
} from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor } from './helpers.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat): pods
// are the teams, each pointing at a space, its channel (2026-12-02: its own
// autonomous one by default, or one pods share); positions are the jobs in
// them, and the chart changes by a batch applied all or none. Every case
// speaks the wire.

let harbor: RunningHarbor;
let scout: Member; // a team agent
let scoutTools: Client;
let mine: Member; // arjun's personal agent
const as = (token: string) => restClient(harbor, token);
const arjun = () => as('dev-arjun'); // admin
const tushar = () => as('dev-tushar');
const priya = () => as('dev-priya');
const outsider = () => as('dev-outsider');

type Rest = ReturnType<typeof restClient>;
async function apply(ops: ChartOp[], client: Rest = arjun(), extra: Record<string, unknown> = {}) {
  const r = await client.post('/v1/chart', { ops, actingMode: 'direct', ...extra });
  if (r.status !== 200) throw new Error(`apply refused (${r.status}): ${r.body.message}`);
  return routes.applyChart.response.parse(r.body);
}
/** The refusal of a batch: its status and why. */
async function refused(ops: ChartOp[], client: Rest = arjun(), extra: Record<string, unknown> = {}): Promise<{ status: number; message: string }> {
  const r = await client.post('/v1/chart', { ops, actingMode: 'direct', ...extra });
  expect(r.status).not.toBe(200);
  return { status: r.status, message: r.body.message as string };
}
async function chart(client: Rest = arjun()): Promise<Chart> {
  const r = await client.get('/v1/chart');
  expect(r.status).toBe(200);
  return routes.getChart.response.parse(r.body);
}
const pod = (c: Chart, name: string) => c.pods.find((p) => p.name === name);
const titled = (c: Chart, podId: string, title: string): Position => c.positions.find((p) => p.podId === podId && p.title === title)!;
const members = async (spaceId: string, client: Rest = arjun()) => ((await client.get(`/v1/spaces/${spaceId}/members`)).body.members as Member[]).map((m) => m.id);
const stream = async (spaceId: string, client: Rest = arjun()) => (await client.get(`/v1/spaces/${spaceId}/stream`)).body.messages as Message[];
const spaceNames = async (client: Rest = arjun()) => ((await client.get('/v1/spaces')).body.spaces as Array<{ name: string }>).map((s) => s.name);
const token = (member: { displayName: string; id: string }) => `[@${member.displayName}](#member:${member.id})`;
const task = async (spaceId: string, input: Record<string, unknown>, client: Rest = arjun()) =>
  routes.createTask.response.parse((await client.post(`/v1/spaces/${spaceId}/tasks`, { title: 'Do it', actingMode: 'direct', ...input })).body).task;
const readTask = async (spaceId: string, taskId: string, client: Rest = arjun()) => routes.getTask.response.parse((await client.get(`/v1/spaces/${spaceId}/tasks/${taskId}`)).body).task;

const newPodsOf = (made: { created: { pods: Record<string, string> } }) => new Set(Object.values(made.created.pods));

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

/** A pod with arjun leading it, made in one batch; answers its id and its channel's. */
async function makePod(name: string, extra: ChartOp[] = [], create: Partial<Extract<ChartOp, { op: 'create_pod' }>> = {}): Promise<{ pod: string; space: string }> {
  const made = await apply([{ op: 'create_pod', ref: 'new:p', name, lead: { title: 'Lead', holder: 'arjun' }, ...create }, ...extra]);
  const id = made.created.pods['new:p']!;
  return { pod: id, space: made.chart.pods.find((p) => p.id === id)!.spaceId };
}
/** The space a pod's channel is. */
const spaceOf = (c: Chart, podId: string): string => c.pods.find((p) => p.id === podId)!.spaceId;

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
  const added = await arjun().post('/v1/agents', { displayName: 'Scout' });
  scout = added.body.agent;
  scoutTools = await agentClient(harbor, added.body.key.secret);
  mine = (await arjun().post('/v1/agents', { displayName: "Arjun's helper", personal: true })).body.agent;
});

afterAll(async () => {
  await scoutTools.close();
  await harbor.close();
});

describe('making a pod', () => {
  it('makes its space, puts it on the chart with its lead, and tells every member the chart changed', async () => {
    const live = await liveClient(harbor, 'dev-outsider');
    try {
      const before = live.frames.length;
      const made = await apply([{ op: 'create_pod', ref: 'new:eng', name: 'engineering', purpose: 'What we build', lead: { title: 'Head of Engineering', holder: 'arjun' } }]);
      const podId = made.created.pods['new:eng']!;
      const spaceId = spaceOf(made.chart, podId);

      expect(await spaceNames()).toContain('engineering');
      expect(await members(spaceId)).toEqual(['arjun']);
      const p = pod(made.chart, 'engineering')!;
      // Its channel is its own: named after it, open, and autonomous, with no DRI while a person leads it (2026-12-02).
      expect(p).toMatchObject({ id: podId, spaceId, name: 'engineering', spaceName: 'engineering', visibility: 'open', archived: false, autonomous: true, purpose: 'What we build', liveTasks: 0, createdBy: { memberId: 'arjun', actingMode: 'direct' } });
      expect(p.dri).toBeUndefined();
      expect(spaceId).not.toBe(podId);
      expect(p.parent).toBeUndefined();
      expect(positionsIn(made.chart, podId)).toEqual([expect.objectContaining({ title: 'Head of Engineering', lead: true, holder: 'arjun', liveTasks: 0 })]);
      // Arjun put himself in it, so no one is told in the space.
      expect(await stream(spaceId)).toEqual([]);
      // An open pod is on everyone's chart; the frame says only that it changed.
      await live.until((frames) => frames.slice(before).some((f) => f.kind === 'chart_changed'), 'chart_changed');
      expect(pod(await chart(outsider()), 'engineering')).toMatchObject({ id: podId, spaceId });
    } finally {
      live.close();
    }
  });

  it('fills positions: holders join the space and are named in one message, which tells a person and starts no agent’s turn', async () => {
    const { pod: podId, space: spaceId } = await makePod('backend', [
      { op: 'create_position', pod: 'new:p', title: 'Backend Engineer', holder: scout.id, manual: { path: 'manuals/backend-engineer.md', content: '# Backend Engineer\n\nOwns the API.' } },
      { op: 'create_position', pod: 'new:p', title: 'QA Tester', holder: 'tushar' },
      { op: 'create_position', pod: 'new:p', title: 'Backend Engineer', count: 2, manual: { path: 'manuals/backend-engineer.md', content: 'ignored: the file is already there' } },
    ]);
    expect((await members(spaceId)).sort()).toEqual(['arjun', scout.id, 'tushar'].sort());

    const c = await chart();
    const engineers = c.positions.filter((p) => p.podId === podId && p.title === 'Backend Engineer');
    expect(engineers).toHaveLength(3);
    // One manual, written once and shared by the three.
    expect(new Set(engineers.map((p) => p.manual?.assetId)).size).toBe(1);
    expect(engineers[0]!.manual!.path).toBe('manuals/backend-engineer.md');
    const file = await arjun().get(`/v1/spaces/${spaceId}/assets/${engineers[0]!.manual!.assetId}`);
    expect(file.body.content).toBe('# Backend Engineer\n\nOwns the API.');
    expect(engineers.filter((p) => p.holder).map((p) => p.holder)).toEqual([scout.id]);

    const [message] = await stream(spaceId);
    expect(message).toMatchObject({ author: { memberId: 'arjun' } });
    // A person is mentioned, which notifies them. The agent is named in plain words: being given a position starts no turn
    // (Arjun, 2026-12-01: it is up to the DRI to assign and wake the agents).
    expect(message!.mentions).toEqual(['tushar']);
    expect(message!.body).toContain(`- @${scout.displayName} holds **Backend Engineer**. Manual: \`manuals/backend-engineer.md\`.`);
    expect(message!.body).toContain(`- ${token({ displayName: 'Tushar', id: 'tushar' })} holds **QA Tester**.`);
    const turns = async () => ((await arjun().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === scout.id);
    expect(await turns()).toEqual([]);

    // The turn someone does start for it tells it its position and the manual to read.
    expect((await arjun().post(`/v1/spaces/${spaceId}/messages`, { body: `${token(scout)} start on the export API`, actingMode: 'direct' })).status).toBe(200);
    const [turn] = await turns();
    expect(turn).toBeDefined();
    expect(turn!.where).toMatchObject({ spaceName: 'backend', position: { title: 'Backend Engineer', lead: false, manual: 'manuals/backend-engineer.md' } });
    expect(standingParagraph({ invocation: turn!, agentId: scout.id, names: new Map(), orgAddress: 'x' })).toContain(
      'In this space you hold the position "Backend Engineer". Its manual is the file manuals/backend-engineer.md in this space: read it with read_asset before you work',
    );
    // And it finds itself on the chart through its own tool.
    const seen = await call<Chart>(scoutTools, 'read_chart', {});
    expect(seen.positions.filter((p) => p.holder === scout.id).map((p) => p.title)).toContain('Backend Engineer');
  });

  it('puts an existing space on the chart, and takes a pod off it without touching the space', async () => {
    const spaceId = (await arjun().post('/v1/spaces', { name: 'design', visibility: 'private' })).body.space.id as string;
    await arjun().post(`/v1/spaces/${spaceId}/messages`, { body: 'history stays', actingMode: 'direct' });
    await apply([{ op: 'adopt_space', spaceId, lead: { title: 'Design Lead', holder: 'arjun' } }]);
    const adopted = pod(await chart(), 'design')!;
    // An adopted space stays as it was: regular, private.
    expect(adopted).toMatchObject({ spaceId, spaceName: 'design', visibility: 'private', autonomous: false });

    await apply([{ op: 'remove_pod', pod: adopted.id }]);
    const after = await chart();
    expect(pod(after, 'design')).toBeUndefined();
    expect(after.positions.some((p) => p.podId === adopted.id)).toBe(false);
    expect((await stream(spaceId)).map((m) => m.body)).toEqual(['history stays']);
    // Not a member, not theirs to adopt, and told no more than that.
    expect((await refused([{ op: 'adopt_space', spaceId, lead: { holder: 'tushar' } }], tushar())).message).toContain('no space');
  });

  it('is all or none: a batch that fails at its last change writes nothing', async () => {
    const before = await spaceNames();
    const failed = await refused([
      { op: 'create_pod', ref: 'new:a', name: 'never-made', lead: { holder: 'arjun' } },
      { op: 'create_position', pod: 'new:a', title: 'Engineer', holder: 'tushar' },
      { op: 'create_position', pod: 'new:missing', title: 'Ghost' },
    ]);
    expect(failed).toMatchObject({ status: 400 });
    expect(failed.message).toContain('new:missing');
    expect(await spaceNames()).toEqual(before);
    expect(pod(await chart(), 'never-made')).toBeUndefined();
  });
});

describe('what the chart must stay', () => {
  it('a top-level pod is led by a person; a pod under one may be led by an agent or stand open', async () => {
    expect((await refused([{ op: 'create_pod', ref: 'new:x', name: 'x' }])).message).toContain('must be a person');
    expect((await refused([{ op: 'create_pod', ref: 'new:x', name: 'x', lead: { holder: scout.id } }])).message).toContain('must be a person');
    const { pod: top } = await makePod('ops');
    const made = await apply([
      { op: 'create_pod', ref: 'new:a', name: 'ops-agents', parent: top, lead: { holder: scout.id } },
      { op: 'create_pod', ref: 'new:b', name: 'ops-open', parent: top },
    ]);
    // Lifting the agent-led one to the top is refused; so is emptying a top-level lead.
    expect((await refused([{ op: 'update_pod', pod: made.created.pods['new:a']!, parent: null }])).message).toContain('must be a person');
    const lead = leadOf(await chart(), top)!;
    expect((await refused([{ op: 'update_position', position: lead.id, holder: null }])).message).toContain('must be a person');
  });

  it('a member holds one position in a pod, a personal agent none, and a stranger to the org none', async () => {
    const { pod: podId } = await makePod('one-each');
    expect((await refused([{ op: 'create_position', pod: podId, title: 'Second', holder: 'arjun' }])).message).toContain('holds one position in a pod');
    expect((await refused([{ op: 'create_position', pod: podId, title: 'Helper', holder: mine.id }])).message).toContain('personal agent');
    expect((await refused([{ op: 'create_position', pod: podId, title: 'Nobody', holder: 'nobody-here' }])).message).toContain('no member');
    // The same member in two pods is fine.
    await makePod('one-each-too');
  });

  it('every pod keeps exactly one lead, and two positions can swap who holds them', async () => {
    const { pod: podId } = await makePod('swap', [
      { op: 'create_position', ref: 'new:a', pod: 'new:p', title: 'A', holder: 'tushar' },
      { op: 'create_position', ref: 'new:b', pod: 'new:p', title: 'B', holder: 'priya' },
    ]);
    const c = await chart();
    const [lead, a, b] = [leadOf(c, podId)!, titled(c, podId, 'A'), titled(c, podId, 'B')];
    expect((await refused([{ op: 'remove_position', position: lead.id }])).message).toContain('no lead position');
    // Making another the lead and removing the old one, in one batch, is fine.
    await apply([{ op: 'update_position', position: a.id, lead: true }, { op: 'update_position', position: a.id, holder: 'arjun' }, { op: 'remove_position', position: lead.id }, { op: 'update_position', position: b.id, holder: 'tushar' }]);
    const after = await chart();
    expect(positionsIn(after, podId).map((p) => [p.title, p.lead, p.holder])).toEqual([['A', true, 'arjun'], ['B', false, 'tushar']]);
    // A straight swap of two holders, which a unique holder per pod must not get in the way of.
    const swapped = await apply([{ op: 'update_position', position: a.id, holder: 'tushar' }, { op: 'update_position', position: b.id, holder: 'arjun' }]);
    expect(positionsIn(swapped.chart, podId).map((p) => [p.title, p.holder])).toEqual([['A', 'tushar'], ['B', 'arjun']]);
  });

  it('a batch names what it made, a new pod’s lead included, to change or remove it', async () => {
    const { pod: top } = await makePod('refs', [{ op: 'create_position', pod: 'new:p', title: 'Engineer', holder: 'tushar' }]);
    const engineer = titled(await chart(), top, 'Engineer');
    // A new pod whose lead is a position that already exists: move it in, make it the lead, and drop the lead the pod was made with.
    const made = await apply([
      { op: 'create_pod', ref: 'new:x', name: 'refs-under', parent: top, lead: { ref: 'new:l' } },
      { op: 'update_pod', pod: 'new:x', purpose: 'Named by its ref' },
      { op: 'update_position', position: engineer.id, pod: 'new:x', lead: true },
      { op: 'remove_position', position: 'new:l' },
    ]);
    const under = made.created.pods['new:x']!;
    expect(made.created.positions).toEqual({});
    expect(pod(made.chart, 'refs-under')).toMatchObject({ purpose: 'Named by its ref', parent: top });
    expect(positionsIn(made.chart, under).map((p) => [p.id, p.title, p.lead, p.holder])).toEqual([[engineer.id, 'Engineer', true, 'tushar']]);
    // In words, what was made and removed in the same batch is not counted.
    expect(describeChartOps([
      { op: 'create_pod', ref: 'new:x', name: 'n', lead: { ref: 'new:l' } },
      { op: 'update_position', position: engineer.id, pod: 'new:x', lead: true },
      { op: 'remove_position', position: 'new:l' },
    ])).toBe('1 pod and 1 change');
    expect(describeChartOps([{ op: 'create_pod', ref: 'new:z', name: 'n' }, { op: 'create_position', pod: 'new:z', title: 'Ghost' }, { op: 'remove_pod', pod: 'new:z' }])).toBe('no changes');
    // A lead named by its ref is in the answer, and can be filled later in the batch.
    const named = await apply([{ op: 'create_pod', ref: 'new:y', name: 'refs-named', parent: top, lead: { ref: 'new:l', title: 'Head' } }, { op: 'update_position', position: 'new:l', holder: 'priya' }]);
    expect(leadOf(named.chart, named.created.pods['new:y']!)).toMatchObject({ id: named.created.positions['new:l'], title: 'Head', holder: 'priya' });

    // Made and removed in one batch, a pod was never there: no space, nothing in the answer.
    const before = await spaceNames();
    const none = await apply([{ op: 'create_pod', ref: 'new:z', name: 'refs-never', parent: top }, { op: 'create_position', pod: 'new:z', title: 'Ghost' }, { op: 'remove_pod', pod: 'new:z' }, { op: 'update_pod', pod: top, purpose: 'Still here' }]);
    expect(none.created.pods).toEqual({});
    expect(await spaceNames()).toEqual(before);
    // But not while another pod the batch made is under it.
    expect((await refused([{ op: 'create_pod', ref: 'new:a', name: 'refs-a', parent: top }, { op: 'create_pod', ref: 'new:b', name: 'refs-b', parent: 'new:a' }, { op: 'remove_pod', pod: 'new:a' }])).message).toContain('move or remove it first');
    expect(await spaceNames()).toEqual(before);
  });

  it('a pod and the pods under it go in one batch in any order, and an admin moves a pod out from under one they cannot see', async () => {
    const { pod: top } = await makePod('going', [{ op: 'create_pod', ref: 'new:c', name: 'going-child', parent: 'new:p', lead: { holder: 'tushar' } }]);
    const child = pod(await chart(), 'going-child')!.id;
    // Parent first: the pod it was under is judged on the chart as it stood.
    const gone = await apply([{ op: 'remove_pod', pod: top }, { op: 'remove_pod', pod: child }]);
    expect(gone.chart.pods.some((p) => p.id === top || p.id === child)).toBe(false);

    const { space: hidden } = await makePod('veiled', [{ op: 'create_pod', ref: 'new:c', name: 'veiled-child', parent: 'new:p', lead: { holder: 'tushar' } }], { visibility: 'private' });
    const under = pod(await chart(), 'veiled-child')!.id;
    await arjun().post(`/v1/spaces/${hidden}/leave`, {});
    expect(pod(await chart(), 'veiled')).toBeUndefined();
    expect(pod(await chart(), 'veiled-child')).toMatchObject({ parentHidden: true });
    const lifted = await apply([{ op: 'update_pod', pod: under, parent: null }]);
    expect(pod(lifted.chart, 'veiled-child')).not.toHaveProperty('parentHidden');
    // Tushar leads it, but it is not his to lift out: he does not lead what it was under, and the refusal does not name that pod.
    const { pod: back } = await makePod('veiled-again', [], { visibility: 'private' });
    await apply([{ op: 'update_pod', pod: under, parent: back }]);
    const no = await refused([{ op: 'update_pod', pod: under, parent: null }], tushar());
    expect(no).toMatchObject({ status: 403 });
    expect(no.message).not.toContain('veiled-again');
  });

  it('no pod is under itself, and one with pods under it is not removed', async () => {
    const { pod: a } = await makePod('loop-a');
    const made = await apply([{ op: 'create_pod', ref: 'new:b', name: 'loop-b', parent: a }, { op: 'create_pod', ref: 'new:c', name: 'loop-c', parent: 'new:b' }]);
    const c = made.created.pods['new:c']!;
    expect((await refused([{ op: 'update_pod', pod: a, parent: c }])).message).toContain('under itself');
    expect((await refused([{ op: 'update_pod', pod: a, parent: a }])).message).toContain('under itself');
    expect((await refused([{ op: 'remove_pod', pod: made.created.pods['new:b']! }])).message).toContain('move or remove it first');
    // Moved out first, in the same batch, it goes.
    await apply([{ op: 'update_pod', pod: c, parent: a }, { op: 'remove_pod', pod: made.created.pods['new:b']! }]);
    expect(pod(await chart(), 'loop-c')).toMatchObject({ parent: a });
  });
});

describe('who may change the chart', () => {
  it('a person, acting directly: an agent on its own key and a person’s assistant are refused', async () => {
    const ops: ChartOp[] = [{ op: 'create_pod', ref: 'new:x', name: 'by-agent', lead: { holder: 'arjun' } }];
    const asAssistant = await arjun().post('/v1/chart', { ops, actingMode: 'agent', agentName: 'Rowboat' });
    expect(asAssistant.status).toBe(403);
    expect(asAssistant.body.message).toContain('propose the change instead');
    const key = (await arjun().post('/v1/agents', { displayName: 'Keyed' })).body.key.secret as string;
    expect((await as(key).post('/v1/chart', { ops, actingMode: 'direct' })).status).toBe(403);
    // And there is no tool for it.
    expect(mcpTools.map((t) => t.name)).not.toContain('apply_chart');
  });

  it('a top-level pod is an admin’s to make; a lead makes pods and positions under their own', async () => {
    expect(await refused([{ op: 'create_pod', ref: 'new:x', name: 'mine', lead: { holder: 'tushar' } }], tushar())).toMatchObject({ status: 403, message: expect.stringContaining('only an admin can make a top-level pod') });
    const { pod: top } = await makePod('sales');
    const made = await apply([{ op: 'create_pod', ref: 'new:s', name: 'sdrs', parent: top, lead: { title: 'SDR Lead', holder: 'tushar' } }]);
    const sdrs = made.created.pods['new:s']!;

    // Tushar leads sdrs: he adds positions to it and a pod under it, and fills them.
    const under = await apply(
      [
        { op: 'create_position', pod: sdrs, title: 'SDR', holder: 'priya' },
        { op: 'create_pod', ref: 'new:t', name: 'sdrs-emea', parent: sdrs, lead: { holder: 'priya' } },
      ],
      tushar(),
    );
    expect(pod(under.chart, 'sdrs-emea')).toMatchObject({ parent: sdrs });
    // Not the pod above his own, nor lifting his own out, nor a pod he neither leads nor sits above.
    expect(await refused([{ op: 'create_position', pod: top, title: 'Closer' }], tushar())).toMatchObject({ status: 403, message: expect.stringContaining('only an admin, or the person who leads sales') });
    expect((await refused([{ op: 'update_pod', pod: sdrs, parent: null }], tushar())).status).toBe(403);
    expect((await refused([{ op: 'remove_pod', pod: sdrs }], tushar())).status).toBe(403);
    // Priya holds a position in sdrs but leads nothing above it.
    expect((await refused([{ op: 'create_position', pod: sdrs, title: 'Another' }], priya())).status).toBe(403);
    // She does lead sdrs-emea.
    await apply([{ op: 'create_position', pod: under.created.pods['new:t']!, title: 'SDR' }], priya());
  });

  it('changing a pod is an act in its space: an admin who is not in it joins first', async () => {
    const spaceId = (await tushar().post('/v1/spaces', { name: 'tushars-open', visibility: 'open' })).body.space.id as string;
    await apply([{ op: 'adopt_space', spaceId, lead: { holder: 'tushar' } }], arjun()).then(
      () => { throw new Error('adopted a space arjun is not in'); },
      (err: Error) => expect(err.message).toContain('no space'),
    );
    await arjun().post(`/v1/spaces/${spaceId}/join`, {});
    const adopted = (await apply([{ op: 'adopt_space', spaceId, lead: { holder: 'tushar' } }])).chart.pods.find((p) => p.spaceId === spaceId)!;
    await arjun().post(`/v1/spaces/${spaceId}/leave`, {});
    expect(await refused([{ op: 'create_position', pod: adopted.id, title: 'Engineer' }])).toMatchObject({ status: 403, message: expect.stringContaining('join tushars-open to change it') });
  });
});

describe('who sees what', () => {
  it('a private pod is on its members’ chart only, and a pod under it says only that something is above', async () => {
    const { pod: hidden, space: hiddenSpace } = await makePod('exec', [], { visibility: 'private' });
    const made = await apply([{ op: 'create_pod', ref: 'new:e', name: 'eng-under-exec', parent: hidden, lead: { title: 'Eng Head', holder: 'tushar' } }]);
    const under = made.created.pods['new:e']!;
    const underSpace = spaceOf(made.chart, under);

    const forArjun = await chart();
    expect(pod(forArjun, 'eng-under-exec')).toMatchObject({ parent: hidden });
    expect(reportsTo(forArjun, leadOf(forArjun, under)!)).toEqual({ position: expect.objectContaining({ podId: hidden, holder: 'arjun' }) });

    const forTushar = await chart(tushar());
    expect(pod(forTushar, 'exec')).toBeUndefined();
    expect(forTushar.positions.some((p) => p.podId === hidden)).toBe(false);
    const seen = pod(forTushar, 'eng-under-exec')!;
    expect(seen.parent).toBeUndefined();
    expect(seen.parentHidden).toBe(true);
    expect(JSON.stringify(forTushar)).not.toContain(hidden);
    expect(JSON.stringify(forTushar)).not.toContain(hiddenSpace);
    expect(reportsTo(forTushar, leadOf(forTushar, under)!)).toEqual({ hidden: true });
    expect(rootPods(forTushar).map((p) => p.name)).toContain('eng-under-exec');
    // Membership flows down, never up: the lead above is in the pod below, and not the other way.
    expect((await members(underSpace)).sort()).toEqual(['arjun', 'tushar']);
    expect(await members(hiddenSpace)).toEqual(['arjun']);
    // He cannot name the pod he cannot see.
    expect((await refused([{ op: 'create_position', pod: hidden, title: 'Spy' }], tushar())).message).toContain('that you can see');
  });

  it('a pod’s new lead joins the pods under it', async () => {
    const { pod: top } = await makePod('growth', [{ op: 'create_pod', ref: 'new:c', name: 'growth-content', parent: 'new:p', lead: { holder: scout.id }, visibility: 'private' }]);
    const c = await chart();
    const childPod = pod(c, 'growth-content')!;
    const child = childPod.spaceId;
    // An agent leads it, so its new channel is autonomous with that agent its DRI (2026-12-02).
    expect(childPod).toMatchObject({ autonomous: true, dri: scout.id, visibility: 'private' });
    expect((await members(child)).sort()).toEqual(['arjun', scout.id].sort());
    await apply([{ op: 'update_position', position: leadOf(c, top)!.id, holder: 'priya' }]);
    expect(await members(child, priya())).toContain('priya');
    // She joined when she became the lead above. Having left, she is not put back by a change that is not about her.
    await priya().post(`/v1/spaces/${child}/leave`, {});
    await apply([{ op: 'create_position', pod: childPod.id, title: 'Writer' }]);
    expect(await members(child)).not.toContain('priya');
  });
});

describe('changing pods and positions', () => {
  it('renaming a pod renames its channel when it is the only pod there; its purpose and where it sits change with it', async () => {
    const { pod: a, space: aSpace } = await makePod('rename-me');
    const { pod: b } = await makePod('new-home');
    const after = await apply([{ op: 'update_pod', pod: a, name: 'renamed', purpose: 'Now with a purpose', parent: b }]);
    expect(pod(after.chart, 'renamed')).toMatchObject({ spaceId: aSpace, spaceName: 'renamed', purpose: 'Now with a purpose', parent: b, updatedBy: { memberId: 'arjun' } });
    expect(await spaceNames()).toContain('renamed');
    expect((await apply([{ op: 'update_pod', pod: a, purpose: null, parent: null }])).chart.pods.find((p) => p.id === a)).not.toHaveProperty('purpose');
    // With a second pod in its channel, a pod's name is its own.
    const shared = await apply([{ op: 'create_pod', ref: 'new:s', name: 'rename-sharer', parent: b, space: aSpace }]);
    const renamed = await apply([{ op: 'update_pod', pod: shared.created.pods['new:s']!, name: 'sharer-renamed' }]);
    expect(pod(renamed.chart, 'sharer-renamed')).toMatchObject({ spaceId: aSpace, spaceName: 'renamed' });
  });

  it('an archived pod is not changed until its space is unarchived', async () => {
    const { pod: podId, space: spaceId } = await makePod('frozen');
    await arjun().post(`/v1/spaces/${spaceId}/archive`, { actingMode: 'direct' });
    expect(pod(await chart(), 'frozen')).toMatchObject({ archived: true });
    expect((await refused([{ op: 'create_position', pod: podId, title: 'Late' }])).message).toContain('archived');
  });

  it('a manual is a file in the pod’s own space, and can be set, shared and cleared', async () => {
    const { pod: podId, space: spaceId } = await makePod('manuals', [{ op: 'create_position', ref: 'new:e', pod: 'new:p', title: 'Engineer' }]);
    const elsewhere = (await arjun().post(`/v1/spaces/${(await makePod('other-manuals')).space}/assets`, { path: 'manuals/x.md', newContent: 'x', actingMode: 'direct' })).body.asset.id as string;
    const position = titled(await chart(), podId, 'Engineer');
    expect((await refused([{ op: 'update_position', position: position.id, manual: { assetId: elsewhere } }])).message).toContain("a file in the pod's own channel");
    const file = (await arjun().post(`/v1/spaces/${spaceId}/assets`, { path: 'manuals/engineer.md', newContent: '# Engineer', actingMode: 'direct' })).body.asset.id as string;
    expect(titled((await apply([{ op: 'update_position', position: position.id, manual: { assetId: file } }])).chart, podId, 'Engineer').manual).toEqual({ assetId: file, path: 'manuals/engineer.md' });
    expect(titled((await apply([{ op: 'update_position', position: position.id, manual: null }])).chart, podId, 'Engineer').manual).toBeUndefined();
  });
});

describe('tasks follow positions', () => {
  it('a task records its assignee’s position, goes to the next holder, and waits when the position is empty', async () => {
    const { pod: podId, space: spaceId } = await makePod('follow', [{ op: 'create_position', ref: 'new:e', pod: 'new:p', title: 'Engineer', holder: 'tushar' }]);
    const engineer = titled(await chart(), podId, 'Engineer');
    const given = await task(spaceId, { title: 'Ship it', assignee: 'tushar' });
    const done = await task(spaceId, { title: 'Shipped', assignee: 'tushar' });
    await tushar().post(`/v1/spaces/${spaceId}/tasks/${done.id}`, { status: 'done', result: 'ok', actingMode: 'direct' });
    expect(given.position).toBe(engineer.id);
    // The chart shows the work that follows the position.
    expect(titled(await chart(), podId, 'Engineer')).toMatchObject({ liveTasks: 1, current: { taskId: given.id, title: 'Ship it', status: 'open' } });
    expect(pod(await chart(), 'follow')!.liveTasks).toBe(1);

    // A new holder gets it, and is told once, in the pod.
    const before = (await stream(spaceId)).length;
    await apply([{ op: 'update_position', position: engineer.id, holder: 'priya' }]);
    expect(await readTask(spaceId, given.id)).toMatchObject({ assignee: 'priya', position: engineer.id, updatedBy: { memberId: 'arjun' } });
    expect((await readTask(spaceId, done.id)).assignee).toBe('tushar'); // finished work is history
    const told = (await stream(spaceId)).slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toBe(`📌 ${token({ displayName: 'Priya', id: 'priya' })} now holds **Engineer** in this pod. 1 open task came with the position.`);

    // Emptied, the task waits with the position; filled, it goes to whoever holds it now.
    await apply([{ op: 'update_position', position: engineer.id, holder: null }]);
    const waiting = await readTask(spaceId, given.id);
    expect(waiting.assignee).toBeUndefined();
    expect(waiting.position).toBe(engineer.id);
    await apply([{ op: 'update_position', position: engineer.id, holder: 'tushar' }]);
    expect(await readTask(spaceId, given.id)).toMatchObject({ assignee: 'tushar', position: engineer.id });
  });

  it('a member who leaves a pod’s space leaves its positions, and their tasks wait for the next holder', async () => {
    const { pod: podId, space: spaceId } = await makePod('leavers', [{ op: 'create_position', pod: 'new:p', title: 'Engineer', holder: 'tushar' }]);
    const given = await task(spaceId, { assignee: 'tushar' });
    const live = await liveClient(harbor, 'dev-priya');
    try {
      const before = live.frames.length;
      expect((await tushar().post(`/v1/spaces/${spaceId}/leave`, {})).status).toBe(200);
      await live.until((frames) => frames.slice(before).some((f) => f.kind === 'chart_changed'), 'chart_changed');
    } finally {
      live.close();
    }
    expect(titled(await chart(), podId, 'Engineer').holder).toBeUndefined();
    expect((await readTask(spaceId, given.id)).assignee).toBeUndefined();
    // Anyone may take it meanwhile; it is then theirs, and no longer the position's.
    const taken = routes.takeTask.response.parse((await arjun().post(`/v1/spaces/${spaceId}/tasks/${given.id}/take`, { actingMode: 'direct' })).body);
    expect(taken.task).toMatchObject({ assignee: 'arjun', position: leadOf(await chart(), podId)!.id });
  });

  it('a position that moves takes a copy of its manual; its tasks stay in the pod, for anyone', async () => {
    const { pod: fromPod, space: from } = await makePod('move-from', [{ op: 'create_position', pod: 'new:p', title: 'Engineer', holder: 'tushar', manual: { path: 'manuals/engineer.md', content: '# Engineer' } }]);
    const { pod: toPod, space: to } = await makePod('move-to');
    const engineer = titled(await chart(), fromPod, 'Engineer');
    const given = await task(from, { assignee: 'tushar' });
    const moved = await apply([{ op: 'update_position', position: engineer.id, pod: toPod }]);
    const there = titled(moved.chart, toPod, 'Engineer');
    expect(there).toMatchObject({ id: engineer.id, holder: 'tushar', lead: false, manual: { path: 'manuals/engineer.md' } });
    expect(there.manual!.assetId).not.toBe(engineer.manual!.assetId);
    expect(await members(to)).toContain('tushar');
    expect(await members(from)).toContain('tushar'); // leaving a position is not leaving the space
    const left = await readTask(from, given.id);
    expect(left.assignee).toBeUndefined();
    expect(left.position).toBeUndefined();
  });

  it('a removed position’s tasks stay with whoever has them', async () => {
    const { pod: podId, space: spaceId } = await makePod('removed', [{ op: 'create_position', pod: 'new:p', title: 'Temp', holder: 'tushar' }]);
    const given = await task(spaceId, { assignee: 'tushar' });
    await apply([{ op: 'remove_position', position: titled(await chart(), podId, 'Temp').id }]);
    const after = await readTask(spaceId, given.id);
    expect(after.assignee).toBe('tushar');
    expect(after.position).toBeUndefined();
  });

  it('work a member already had in the pod follows the position they are given', async () => {
    const { pod: podId, space: spaceId } = await makePod('already', [{ op: 'create_position', pod: 'new:p', title: 'Engineer' }]);
    await arjun().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['priya'], actingMode: 'direct' });
    const hers = await task(spaceId, { assignee: 'priya' });
    expect(hers.position).toBeUndefined();
    const engineer = titled(await chart(), podId, 'Engineer');
    await apply([{ op: 'update_position', position: engineer.id, holder: 'priya' }]);
    expect((await readTask(spaceId, hers.id)).position).toBe(engineer.id);
  });
});

describe('proposals', () => {
  it('an agent proposes, a person applies it adjusted, and the card says so', async () => {
    const { pod: top, space: topSpace } = await makePod('proposals');
    await arjun().post(`/v1/spaces/${topSpace}/members`, { memberIds: [scout.id, 'tushar'], actingMode: 'direct' });
    const ask = (await arjun().post(`/v1/spaces/${topSpace}/messages`, { body: `${token(scout)} set up a QA pod`, actingMode: 'direct' })).body.message as Message;
    const ops: ChartOp[] = [
      { op: 'create_pod', ref: 'new:qa', name: 'proposed-qa', parent: top, lead: { title: 'QA Lead', holder: scout.id } },
      { op: 'create_position', pod: 'new:qa', title: 'QA Tester', count: 2 },
    ];
    const proposed = await call<{ proposal: ChartProposal; messageId: string }>(scoutTools, 'propose_chart', { spaceId: topSpace, ops, note: 'A lead and two testers.', threadRoot: ask.id });
    expect(proposed.proposal).toMatchObject({ spaceId: topSpace, state: 'open', by: { memberId: scout.id }, note: 'A lead and two testers.', messageId: proposed.messageId });
    expect(describeChartOps(ops)).toBe('1 pod and 3 positions');
    const card = ((await arjun().get(`/v1/spaces/${topSpace}/threads/${ask.id}`)).body.messages as Message[]).find((m) => m.id === proposed.messageId)!;
    expect(card).toMatchObject({ author: { memberId: scout.id }, mentions: [], chartProposal: { id: proposed.proposal.id, state: 'open' } });
    expect(card.body).toBe('🗂 **Proposed chart change:** 1 pod and 3 positions.\n\nA lead and two testers.\n\n_Nothing on the chart changes until a person who manages these pods applies it._');
    // Nothing changed yet.
    expect(pod(await chart(), 'proposed-qa')).toBeUndefined();

    // Tushar manages nothing here, so applying it is not his to do.
    expect((await refused(ops, tushar(), { proposal: { spaceId: topSpace, id: proposed.proposal.id } })).status).toBe(403);
    // Arjun applies it with one tester instead of two.
    const adjusted: ChartOp[] = [ops[0]!, { op: 'create_position', pod: 'new:qa', title: 'QA Tester' }];
    const applied = await apply(adjusted, arjun(), { proposal: { spaceId: topSpace, id: proposed.proposal.id } });
    const qa = pod(applied.chart, 'proposed-qa')!;
    expect(positionsIn(applied.chart, qa.id).map((p) => p.title)).toEqual(['QA Lead', 'QA Tester']);
    const after = ((await arjun().get(`/v1/spaces/${topSpace}/threads/${ask.id}`)).body.messages as Message[]).find((m) => m.id === proposed.messageId)!;
    expect(after.chartProposal).toMatchObject({ state: 'applied', decidedBy: { memberId: 'arjun' } });
    // Once only.
    expect((await refused(adjusted, arjun(), { proposal: { spaceId: topSpace, id: proposed.proposal.id } })).message).toContain('already applied');
    // The card is Harbor's text.
    expect((await as('dev-arjun').post(`/v1/spaces/${topSpace}/messages/${proposed.messageId}/edit`, { body: 'x', actingMode: 'direct' })).status).not.toBe(200);
  });

  it('a proposal that could never apply is refused with why; an open one is dismissed by a person or its proposer', async () => {
    const { pod: top, space: topSpace } = await makePod('dismissals');
    await arjun().post(`/v1/spaces/${topSpace}/members`, { memberIds: [scout.id, 'tushar'], actingMode: 'direct' });
    const bad = await scoutTools.callTool({ name: 'propose_chart', arguments: { spaceId: topSpace, ops: [{ op: 'create_pod', ref: 'new:x', name: 'agent-led-top', lead: { holder: scout.id } }] } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain('must be a person');

    const one = await call<{ proposal: ChartProposal }>(scoutTools, 'propose_chart', { spaceId: topSpace, ops: [{ op: 'create_position', pod: top, title: 'Analyst' }] });
    const dismiss = (id: string, client: Rest, mode = 'direct') => client.post(`/v1/spaces/${topSpace}/chart-proposals/${id}/dismiss`, { actingMode: mode });
    expect((await dismiss(one.proposal.id, tushar(), 'agent')).status).toBe(403);
    const gone = await dismiss(one.proposal.id, tushar());
    expect(routes.dismissChartProposal.response.parse(gone.body).proposal).toMatchObject({ state: 'dismissed', decidedBy: { memberId: 'tushar' } });
    expect((await dismiss(one.proposal.id, arjun())).body.proposal.decidedBy.memberId).toBe('tushar'); // a no-op
    expect((await refused([{ op: 'create_position', pod: top, title: 'Analyst' }], arjun(), { proposal: { spaceId: topSpace, id: one.proposal.id } })).message).toContain('already dismissed');
    expect((await outsider().post(`/v1/spaces/${topSpace}/chart-proposals`, { ops: [{ op: 'create_position', pod: top, title: 'x' }], actingMode: 'direct' })).status).toBe(403);
  });

  it('a person proposes too, and a template is proposed with who leads it', async () => {
    const lobby = ((await arjun().get('/v1/spaces')).body.spaces as Array<{ id: string; name: string }>).find((s) => s.name === 'Lobby')!.id;
    const r = await tushar().post(`/v1/spaces/${lobby}/chart-proposals`, { template: 'startup', leads: 'arjun', note: 'Shall we?', actingMode: 'direct' });
    expect(r.status).toBe(200);
    const { proposal } = routes.proposeChart.response.parse(r.body);
    expect(proposal.ops).toEqual(chartTemplate('startup', 'arjun'));
    expect((await tushar().post(`/v1/spaces/${lobby}/chart-proposals`, { template: 'startup', actingMode: 'direct' })).status).toBe(400);
    expect((await tushar().post(`/v1/spaces/${lobby}/chart-proposals`, { actingMode: 'direct' })).status).toBe(400);
  });
});

describe('the startup template', () => {
  it('stands up the pods, positions and manuals in one batch, with the person leading the top', async () => {
    const before = await chart();
    const made = await apply(chartTemplate('startup', 'arjun'));
    const names = made.chart.pods.filter((p) => !before.pods.some((b) => b.id === p.id)).map((p) => p.name).sort();
    expect(names).toEqual(['backend-ai', 'frontend', 'marketing', 'product', 'qa', 'sales', 'sdrs']);
    const product = made.created.pods['new:product']!;
    expect(leadOf(made.chart, product)).toMatchObject({ title: 'Product Manager', holder: 'arjun', manual: { path: 'manuals/product-manager.md' } });
    expect(made.chart.pods.filter((p) => p.parent === product).map((p) => p.name).sort()).toEqual(['backend-ai', 'frontend', 'qa']);
    const sdrs = made.created.pods['new:sdrs']!;
    expect(positionsIn(made.chart, sdrs).map((p) => [p.title, p.holder])).toEqual([['SDR Lead', undefined], ['SDR', undefined], ['SDR', undefined]]);
    // Each is its own autonomous channel. Arjun leads sales, so he is in the pod under it; every other position is open.
    expect(made.chart.pods.filter((p) => newPodsOf(made).has(p.id)).every((p) => p.autonomous && p.spaceName === p.name)).toBe(true);
    expect(await members(spaceOf(made.chart, sdrs))).toEqual(['arjun']);
    const newPods = new Set(Object.values(made.created.pods));
    const fresh = made.chart.positions.filter((p) => newPods.has(p.podId));
    expect(fresh.filter((p) => p.holder).map((p) => p.title).sort()).toEqual(['Head of Marketing', 'Head of Sales', 'Product Manager']);
    expect(fresh.every((p) => p.manual !== undefined)).toBe(true);
    const manual = await arjun().get(`/v1/spaces/${spaceOf(made.chart, sdrs)}/assets/${positionsIn(made.chart, sdrs)[1]!.manual!.assetId}`);
    expect(manual.body.content).toContain('# SDR');
    expect(manual.body.content).toContain('## How we work');
  });
});

describe('a task from one pod to another', () => {
  it('the eng head splits work across the pods below, and each part follows its pod’s position', async () => {
    const { pod: engPod, space: eng } = await makePod('eng-split', [
      { op: 'create_pod', ref: 'new:be', name: 'split-backend', parent: 'new:p', lead: { title: 'Backend Lead', holder: scout.id } },
      { op: 'create_pod', ref: 'new:fe', name: 'split-frontend', parent: 'new:p', lead: { title: 'Frontend Lead', holder: 'tushar' } },
    ]);
    const c = await chart();
    const [bePod, fePod] = [pod(c, 'split-backend')!, pod(c, 'split-frontend')!];
    const [be, fe] = [bePod.spaceId, fePod.spaceId];
    void engPod;
    const whole = await task(eng, { title: 'Client A wants SSO' });
    const backend = await task(be, { title: 'SAML endpoint', assignee: scout.id, parent: { spaceId: eng, taskId: whole.id } });
    const frontend = await task(fe, { title: 'Login screen', assignee: 'tushar', parent: { spaceId: eng, taskId: whole.id }, waitsOn: [{ spaceId: be, taskId: backend.id }] });
    expect(backend.position).toBe(leadOf(c, bePod.id)!.id);
    expect(frontend.position).toBe(leadOf(c, fePod.id)!.id);
    const read = routes.getTask.response.parse((await arjun().get(`/v1/spaces/${eng}/tasks/${whole.id}`)).body);
    expect(read.children.map((x) => x.title).sort()).toEqual(['Login screen', 'SAML endpoint']);
    const mineNow = await call<{ tasks: Task[] }>(scoutTools, 'list_my_tasks', {});
    expect(mineNow.tasks.map((t) => t.id)).toContain(backend.id);
  });
});

describe('a pod’s space', () => {
  it('renamed, archived or deleted, tells every member the chart changed; a deleted pod’s pods become top-level', async () => {
    const { pod: topPod, space: top } = await makePod('doomed', [{ op: 'create_pod', ref: 'new:c', name: 'orphan-to-be', parent: 'new:p', lead: { holder: 'tushar' } }]);
    const live = await liveClient(harbor, 'dev-priya');
    try {
      const nudged = async (act: () => Promise<unknown>) => {
        const before = live.frames.length;
        await act();
        await live.until((frames) => frames.slice(before).some((f) => f.kind === 'chart_changed'), 'chart_changed');
      };
      await nudged(() => arjun().post(`/v1/spaces/${top}/rename`, { name: 'doomed-renamed', actingMode: 'direct' }));
      // The space's name is the channel's; the pod keeps its own.
      expect(pod(await chart(), 'doomed')).toMatchObject({ id: topPod, spaceId: top, spaceName: 'doomed-renamed' });
      await nudged(() => arjun().post(`/v1/spaces/${top}/archive`, { actingMode: 'direct' }));
      await nudged(() => arjun().post(`/v1/spaces/${top}/unarchive`, { actingMode: 'direct' }));
      await nudged(() => arjun().delete(`/v1/spaces/${top}`));
    } finally {
      live.close();
    }
    const after = await chart();
    // Deleting the space deletes its pods (pods.space_id cascades), and the pods under them become top-level.
    expect(after.pods.some((p) => p.spaceId === top || p.id === topPod)).toBe(false);
    const orphan = pod(after, 'orphan-to-be')!;
    expect(orphan.parent).toBeUndefined();
    expect(orphan.parentHidden).toBeUndefined();
  });
});

describe('a pod’s channel (2026-12-02)', () => {
  it('a new pod led by a team agent gets its own open autonomous channel with that agent its DRI; a person-led one has none', async () => {
    const { pod: top, space: topSpace } = await makePod('channels-top');
    expect(pod(await chart(), 'channels-top')).toMatchObject({ autonomous: true, visibility: 'open' });
    expect(pod(await chart(), 'channels-top')!.dri).toBeUndefined();
    const made = await apply([{ op: 'create_pod', ref: 'new:a', name: 'channels-agent', parent: top, lead: { title: 'Runner', holder: scout.id } }]);
    const agentPod = pod(made.chart, 'channels-agent')!;
    expect(agentPod.spaceId).not.toBe(topSpace);
    expect(agentPod).toMatchObject({ spaceName: 'channels-agent', visibility: 'open', autonomous: true, dri: scout.id });
    const space = ((await arjun().get('/v1/spaces')).body.spaces as Array<{ id: string; autonomous?: boolean; dri?: string }>).find((x) => x.id === agentPod.spaceId);
    expect(space).toMatchObject({ autonomous: true, dri: scout.id });
    expect((await members(agentPod.spaceId)).sort()).toEqual(['arjun', scout.id].sort());

    // A regular channel when asked for one.
    const regular = await apply([{ op: 'create_pod', ref: 'new:r', name: 'channels-regular', parent: top, autonomous: false, lead: { holder: scout.id } }]);
    expect(pod(regular.chart, 'channels-regular')).toMatchObject({ autonomous: false });
    expect(pod(regular.chart, 'channels-regular')!.dri).toBeUndefined();
  });

  it('the DRI is the channel’s: a new lead does not change it, and a DRI who leaves the space no longer runs it', async () => {
    const { pod: top } = await makePod('dri-top');
    const made = await apply([{ op: 'create_pod', ref: 'new:a', name: 'dri-pod', parent: top, lead: { holder: scout.id } }]);
    const p = pod(made.chart, 'dri-pod')!;
    const other = (await arjun().post('/v1/agents', { displayName: 'Other' })).body.agent as Member;
    await apply([{ op: 'update_position', position: leadOf(made.chart, p.id)!.id, holder: other.id }]);
    expect(pod(await chart(), 'dri-pod')).toMatchObject({ dri: scout.id });
    expect((await arjun().post(`/v1/spaces/${p.spaceId}/members/${scout.id}/remove`, { actingMode: 'direct' })).status).toBe(200);
    const after = pod(await chart(), 'dri-pod')!;
    expect(after.autonomous).toBe(true);
    expect(after.dri).toBeUndefined();
  });

  it('two pods share one channel, by a space id or by the ref of a pod made earlier in the batch', async () => {
    const { pod: top, space: topSpace } = await makePod('share-top');
    const made = await apply([
      { op: 'create_pod', ref: 'new:a', name: 'share-a', parent: top, lead: { holder: 'tushar' } },
      { op: 'create_pod', ref: 'new:b', name: 'share-b', parent: top, space: 'new:a', lead: { holder: 'priya' } },
      { op: 'create_pod', ref: 'new:c', name: 'share-top-too', parent: top, space: topSpace, lead: { holder: 'tushar' } },
    ]);
    const [a, b, c] = ['share-a', 'share-b', 'share-top-too'].map((n) => pod(made.chart, n)!);
    expect(b!.spaceId).toBe(a!.spaceId);
    expect(b).toMatchObject({ spaceName: 'share-a', autonomous: true });
    expect(c!.spaceId).toBe(topSpace);
    // One space made, not two; both pods' holders are in it.
    expect((await spaceNames()).filter((n) => n === 'share-a' || n === 'share-b')).toEqual(['share-a']);
    expect((await members(a!.spaceId)).sort()).toEqual(['arjun', 'priya', 'tushar']);
    // A pod in a shared channel is named in the message that tells its holders.
    const [told] = (await stream(a!.spaceId)).slice(-1);
    expect(told!.body).toContain('in share-b');
    // Leaving the space empties the positions in every pod there.
    await tushar().post(`/v1/spaces/${a!.spaceId}/leave`, {});
    expect(leadOf(await chart(), a!.id)!.holder).toBeUndefined();
    expect(leadOf(await chart(), b!.id)!.holder).toBe('priya');
    // A shared channel's visibility and autonomy are its own.
    expect((await refused([{ op: 'create_pod', ref: 'new:x', name: 'x', parent: top, space: topSpace, visibility: 'private' }])).message).toContain('shares a channel');
    // Only a member shares a space.
    const theirs = (await tushar().post('/v1/spaces', { name: 'tushars-private', visibility: 'private' })).body.space.id as string;
    expect((await refused([{ op: 'create_pod', ref: 'new:x', name: 'x', parent: top, space: theirs }])).message).toContain('no space');
  });

  it('a pod moves to another channel: its holders join there, manuals are copied, and its tasks stay behind without the position', async () => {
    const { pod: top, space: topSpace } = await makePod('move-top');
    const made = await apply([
      { op: 'create_pod', ref: 'new:m', name: 'mover', parent: top, lead: { holder: 'tushar', manual: { path: 'manuals/mover.md', content: '# Mover' } } },
    ]);
    const mover = pod(made.chart, 'mover')!;
    const lead = leadOf(made.chart, mover.id)!;
    const given = await task(mover.spaceId, { assignee: 'tushar' });
    expect(given.position).toBe(lead.id);

    const moved = await apply([{ op: 'update_pod', pod: mover.id, space: topSpace }]);
    const after = pod(moved.chart, 'mover')!;
    expect(after).toMatchObject({ id: mover.id, spaceId: topSpace, spaceName: 'move-top' });
    expect(await members(topSpace)).toContain('tushar');
    const there = leadOf(moved.chart, mover.id)!;
    expect(there).toMatchObject({ id: lead.id, holder: 'tushar', manual: { path: 'manuals/mover.md' } });
    expect(there.manual!.assetId).not.toBe(lead.manual!.assetId);
    const left = await readTask(mover.spaceId, given.id);
    expect(left.position).toBeUndefined();
    expect(left.assignee).toBe('tushar');
    // The old space stays.
    expect(await spaceNames()).toContain('mover');
  });

  it('removing a pod leaves its channel; deleting the channel removes its pods and their positions', async () => {
    const { pod: gone, space } = await makePod('leaves-space', [{ op: 'create_position', pod: 'new:p', title: 'Engineer' }]);
    await apply([{ op: 'remove_pod', pod: gone }]);
    expect(await spaceNames()).toContain('leaves-space');
    expect((await chart()).pods.some((p) => p.id === gone)).toBe(false);

    const { pod: kept, space: keptSpace } = await makePod('deleted-space', [{ op: 'create_position', pod: 'new:p', title: 'Engineer' }]);
    void space;
    expect((await arjun().delete(`/v1/spaces/${keptSpace}`)).status).toBeLessThan(300);
    const after = await chart();
    expect(after.pods.some((p) => p.id === kept)).toBe(false);
    expect(after.positions.some((p) => p.podId === kept)).toBe(false);
  });
});
