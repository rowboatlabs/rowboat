import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import {
  chartTemplate,
  describeChartOps,
  directReports,
  mcpTools,
  positionsInTeam,
  reportsTo,
  rootPositions,
  routes,
  standingParagraph,
  teamOf,
  teamsUnder,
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

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat) as one
// tree of positions with named teams (2026-12-02, Arjun: "a team is a named
// collection of positions … not every position is part of a named team …
// a named team could default to a separate channel"). A position reports to
// a position; a team is a name on a manager's position; a position's
// channel is its nearest team's space, else the org's default space. The
// chart changes by a batch applied all or none. Every case speaks the wire.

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
const titled = (c: Chart, title: string): Position => c.positions.find((p) => p.title === title)!;
const team = (c: Chart, name: string) => c.teams.find((t) => t.name === name);
const members = async (spaceId: string, client: Rest = arjun()) => ((await client.get(`/v1/spaces/${spaceId}/members`)).body.members as Member[]).map((m) => m.id);
const stream = async (spaceId: string, client: Rest = arjun()) => (await client.get(`/v1/spaces/${spaceId}/stream`)).body.messages as Message[];
const spaceNames = async (client: Rest = arjun()) => ((await client.get('/v1/spaces')).body.spaces as Array<{ name: string }>).map((s) => s.name);
const spaceOf = async (spaceId: string) => ((await arjun().get('/v1/spaces')).body.spaces as Array<{ id: string; name: string; autonomous?: boolean; dri?: string; visibility: string }>).find((s) => s.id === spaceId);
const token = (member: { displayName: string; id: string }) => `[@${member.displayName}](#member:${member.id})`;
const task = async (spaceId: string, input: Record<string, unknown>, client: Rest = arjun()) =>
  routes.createTask.response.parse((await client.post(`/v1/spaces/${spaceId}/tasks`, { title: 'Do it', actingMode: 'direct', ...input })).body).task;
const readTask = async (spaceId: string, taskId: string, client: Rest = arjun()) => routes.getTask.response.parse((await client.get(`/v1/spaces/${spaceId}/tasks/${taskId}`)).body).task;

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

/**
 * A root held by arjun with a team named on it, made in one batch, plus `extra`
 * (which may name the root `new:head` and the team `new:team`); answers the
 * root's id, the team's id and its channel.
 */
async function makeTeam(name: string, extra: ChartOp[] = [], naming: Partial<Extract<ChartOp, { op: 'name_team' }>> = {}): Promise<{ head: string; team: string; space: string; chart: Chart }> {
  const made = await apply([
    { op: 'create_position', ref: 'new:head', title: `Head of ${name}`, holder: 'arjun' },
    { op: 'name_team', position: 'new:head', ref: 'new:team', name, ...naming },
    ...extra,
  ]);
  const teamId = made.created.teams['new:team']!;
  return { head: made.created.positions['new:head']!, team: teamId, space: made.chart.teams.find((t) => t.id === teamId)!.spaceId, chart: made.chart };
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
  const added = await arjun().post('/v1/agents', { displayName: 'Scout' });
  scout = added.body.agent;
  scoutTools = await agentClient(harbor, added.body.key.secret);
  mine = (await arjun().post('/v1/agents', { displayName: "Arjun's helper", personal: true })).body.agent;
});

afterAll(async () => {
  await scoutTools.close();
  await harbor.close();
});

describe('the default team', () => {
  // An org always keeps a default space (an admin cannot unset the last one), so a position with no channel, and the
  // refusal of its manual, are not reachable here; positions.ts channelOf answers undefined for it.
  it('positions under no named team are the default team, whose channel is the default space', async () => {
    const general = (await chart()).defaultSpace!.spaceId;
    expect((await chart()).defaultSpace).toEqual({ spaceId: general, name: 'general' });
    // Changing a position there is an act in that channel.
    expect((await refused([{ op: 'create_position', title: 'CEO', holder: 'arjun' }])).message).toContain('join general');
    await arjun().post(`/v1/spaces/${general}/join`, {});
    const made = await apply([
      { op: 'create_position', ref: 'new:ceo', title: 'CEO', holder: 'arjun' },
      { op: 'create_position', ref: 'new:ea', title: 'Chief of Staff', reportsTo: 'new:ceo', holder: 'tushar', manual: { path: 'manuals/cos.md', content: '# CoS' } },
    ]);
    const ea = made.chart.positions.find((p) => p.id === made.created.positions['new:ea'])!;
    expect(ea).toMatchObject({ reportsTo: made.created.positions['new:ceo'], holder: 'tushar', spaceId: general, manual: { path: 'manuals/cos.md' } });
    expect(ea.teamId).toBeUndefined();
    expect(await members(general)).toContain('tushar');
    // An open default space is everyone's to read, so the default team is on everyone's chart.
    expect((await chart(outsider())).positions.some((p) => p.id === ea.id)).toBe(true);
  });
});

describe('naming a team', () => {
  it('gives it its own open autonomous channel named after it, with an agent head its DRI, and tells every member the chart changed', async () => {
    const live = await liveClient(harbor, 'dev-outsider');
    try {
      const before = live.frames.length;
      const { head, team: teamId, space, chart: c } = await makeTeam('engineering', [
        { op: 'create_position', ref: 'new:lead', title: 'Platform Lead', reportsTo: 'new:head', holder: scout.id },
        { op: 'name_team', position: 'new:lead', ref: 'new:platform', name: 'platform', purpose: 'The platform' },
        { op: 'create_position', title: 'Engineer', reportsTo: 'new:lead', holder: 'tushar' },
      ]);
      const eng = c.teams.find((t) => t.id === teamId)!;
      // A person heads it: autonomous, with no DRI until a member names one.
      expect(eng).toMatchObject({ headId: head, name: 'engineering', spaceName: 'engineering', visibility: 'open', autonomous: true });
      expect(eng.dri).toBeUndefined();
      const platform = team(c, 'platform')!;
      expect(platform).toMatchObject({ autonomous: true, dri: scout.id, purpose: 'The platform' });
      expect(await spaceOf(platform.spaceId)).toMatchObject({ autonomous: true, dri: scout.id, visibility: 'open' });
      expect(platform.spaceId).not.toBe(space);
      // Teams nest by definition; the head of the team above joins the channel of the one under it, never the other way.
      expect(teamsUnder(c, teamId).map((t) => t.name)).toEqual(['platform']);
      expect((await members(platform.spaceId)).sort()).toEqual(['arjun', scout.id, 'tushar'].sort());
      expect(await members(space)).toEqual(['arjun']);
      expect(positionsInTeam(c, platform.id).map((p) => p.title).sort()).toEqual(['Engineer', 'Platform Lead']);
      expect(teamOf(c, titled(c, 'Engineer').id)?.name).toBe('platform');
      expect(titled(c, 'Engineer')).toMatchObject({ spaceId: platform.spaceId, teamId: platform.id });
      await live.until((frames) => frames.slice(before).some((f) => f.kind === 'chart_changed'), 'chart_changed');
    } finally {
      live.close();
    }
  });

  it('fills positions: holders are named in one message in the channel, which tells a person and starts no agent’s turn', async () => {
    const { space } = await makeTeam('backend', [
      { op: 'create_position', title: 'Backend Engineer', reportsTo: 'new:head', holder: scout.id, manual: { path: 'manuals/backend-engineer.md', content: '# Backend Engineer\n\nOwns the API.' } },
      { op: 'create_position', title: 'QA Tester', reportsTo: 'new:head', holder: 'tushar' },
      { op: 'create_position', title: 'Backend Engineer', reportsTo: 'new:head', count: 2, manual: { path: 'manuals/backend-engineer.md', content: 'ignored: the file is already there' } },
    ]);
    const c = await chart();
    const engineers = c.positions.filter((p) => p.spaceId === space && p.title === 'Backend Engineer');
    expect(engineers).toHaveLength(3);
    expect(new Set(engineers.map((p) => p.manual?.assetId)).size).toBe(1);
    const file = await arjun().get(`/v1/spaces/${space}/assets/${engineers[0]!.manual!.assetId}`);
    expect(file.body.content).toBe('# Backend Engineer\n\nOwns the API.');

    const [message] = await stream(space);
    expect(message!.mentions).toEqual(['tushar']);
    expect(message!.body).toContain(`- @${scout.displayName} holds **Backend Engineer**. Manual: \`manuals/backend-engineer.md\`.`);
    const turns = async () => ((await arjun().get(`/v1/spaces/${space}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === scout.id);
    expect(await turns()).toEqual([]);

    // The turn someone does start for it tells it its position and the manual to read.
    expect((await arjun().post(`/v1/spaces/${space}/messages`, { body: `${token(scout)} start on the export API`, actingMode: 'direct' })).status).toBe(200);
    const [turn] = await turns();
    expect(turn!.where).toMatchObject({ spaceName: 'backend', position: { title: 'Backend Engineer', lead: false, manual: 'manuals/backend-engineer.md' } });
    expect(standingParagraph({ invocation: turn!, agentId: scout.id, names: new Map(), orgAddress: 'x' })).toContain('In this space you hold the position "Backend Engineer". Its manual is the file manuals/backend-engineer.md');
    const seen = await call<Chart>(scoutTools, 'read_chart', {});
    expect(seen.positions.filter((p) => p.holder === scout.id).map((p) => p.title)).toContain('Backend Engineer');
  });

  it('shares a channel by space id or by the ref of a team named earlier; a regular one when asked', async () => {
    const { head, space } = await makeTeam('share-top');
    const made = await apply([
      { op: 'create_position', ref: 'new:a', title: 'A Lead', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:a', ref: 'new:ta', name: 'share-a' },
      { op: 'create_position', ref: 'new:b', title: 'B Lead', reportsTo: head, holder: 'priya' },
      { op: 'name_team', position: 'new:b', name: 'share-b', space: 'new:ta' },
      { op: 'create_position', ref: 'new:c', title: 'C Lead', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:c', name: 'share-top-too', space },
      { op: 'create_position', ref: 'new:r', title: 'R Lead', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:r', name: 'share-regular', autonomous: false },
    ]);
    const [a, b, c, r] = ['share-a', 'share-b', 'share-top-too', 'share-regular'].map((n) => team(made.chart, n)!);
    expect(b!.spaceId).toBe(a!.spaceId);
    expect(b).toMatchObject({ spaceName: 'share-a', autonomous: true });
    expect(c!.spaceId).toBe(space);
    expect(r).toMatchObject({ autonomous: false });
    expect((await spaceNames()).filter((n) => n.startsWith('share-'))).toEqual(['share-top', 'share-a', 'share-regular']);
    expect((await members(a!.spaceId)).sort()).toEqual(['arjun', 'priya', 'tushar']);
    // A channel with two teams names the team in the message that tells its holders.
    expect((await stream(a!.spaceId)).at(-1)!.body).toContain('in share-b');
    // A shared channel's visibility and autonomy are its own; only a member shares a space.
    expect((await refused([{ op: 'create_position', ref: 'new:z', title: 'Z', reportsTo: head }, { op: 'name_team', position: 'new:z', name: 'x', space, visibility: 'private' }])).message).toContain('shares a channel');
    const theirs = (await tushar().post('/v1/spaces', { name: 'tushars-private', visibility: 'private' })).body.space.id as string;
    expect((await refused([{ op: 'create_position', ref: 'new:z', title: 'Z', reportsTo: head }, { op: 'name_team', position: 'new:z', name: 'x', space: theirs }])).message).toContain('no space');
    // One team per position.
    expect((await refused([{ op: 'name_team', position: head, name: 'again' }])).message).toContain('already heads');
  });

  it('the DRI is the channel’s: a new head does not change it, and a DRI who leaves the space no longer runs it', async () => {
    const { head } = await makeTeam('dri-top');
    const made = await apply([{ op: 'create_position', ref: 'new:a', title: 'Runner', reportsTo: head, holder: scout.id }, { op: 'name_team', position: 'new:a', name: 'dri-team' }]);
    const t = team(made.chart, 'dri-team')!;
    const other = (await arjun().post('/v1/agents', { displayName: 'Other' })).body.agent as Member;
    await apply([{ op: 'update_position', position: t.headId, holder: other.id }]);
    expect(team(await chart(), 'dri-team')).toMatchObject({ dri: scout.id });
    expect((await arjun().post(`/v1/spaces/${t.spaceId}/members/${scout.id}/remove`, { actingMode: 'direct' })).status).toBe(200);
    const after = team(await chart(), 'dri-team')!;
    expect(after.autonomous).toBe(true);
    expect(after.dri).toBeUndefined();
  });

  it('renaming a team renames its channel when it is the only team there; unnaming leaves the space and its positions fall to the team above', async () => {
    const { head, space } = await makeTeam('rename-top');
    const made = await apply([
      { op: 'create_position', ref: 'new:a', title: 'Sub Lead', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:a', ref: 'new:t', name: 'rename-me' },
      { op: 'create_position', title: 'Sub Engineer', reportsTo: 'new:a', holder: 'priya' },
    ]);
    const t = made.created.teams['new:t']!;
    const renamed = await apply([{ op: 'update_team', team: t, name: 'renamed', purpose: 'Now with a purpose' }]);
    expect(renamed.chart.teams.find((x) => x.id === t)).toMatchObject({ name: 'renamed', spaceName: 'renamed', purpose: 'Now with a purpose' });
    const sub = renamed.chart.teams.find((x) => x.id === t)!.spaceId;
    const off = await apply([{ op: 'unname_team', team: t }]);
    expect(off.chart.teams.some((x) => x.id === t)).toBe(false);
    expect(await spaceNames()).toContain('renamed');
    // Its positions are in the team above now: that channel, which their holders join.
    expect(titled(off.chart, 'Sub Engineer')).toMatchObject({ spaceId: space, teamId: made.chart.teams.find((x) => x.headId === head)!.id });
    expect(await members(space)).toContain('priya');
    void sub;
  });
});

describe('the tree', () => {
  it('a root is held by a person; an agent may report to an agent', async () => {
    expect((await refused([{ op: 'create_position', title: 'x' }])).message).toContain('held by a person');
    expect((await refused([{ op: 'create_position', title: 'x', holder: scout.id }])).message).toContain('held by a person');
    const { head } = await makeTeam('agents');
    const made = await apply([
      { op: 'create_position', ref: 'new:a', title: 'Agent Lead', reportsTo: head, holder: scout.id },
      { op: 'create_position', ref: 'new:b', title: 'Agent Worker', reportsTo: 'new:a' },
    ]);
    const lead = made.created.positions['new:a']!;
    expect(directReports(made.chart, lead).map((p) => p.title)).toEqual(['Agent Worker']);
    expect(reportsTo(made.chart, titled(made.chart, 'Agent Worker'))).toEqual({ position: expect.objectContaining({ id: lead, holder: scout.id }) });
    // Lifting the agent-held one to the top is refused; so is emptying a root.
    expect((await refused([{ op: 'update_position', position: lead, reportsTo: null }])).message).toContain('held by a person');
    expect((await refused([{ op: 'update_position', position: head, holder: null }])).message).toContain('held by a person');
    // A personal agent holds nothing.
    expect((await refused([{ op: 'update_position', position: made.created.positions['new:b']!, holder: mine.id }])).message).toContain('personal agent');
  });

  it('removing a position moves its reports up to its manager, and unnames the team it heads', async () => {
    const { head, team: top } = await makeTeam('removal');
    const made = await apply([
      { op: 'create_position', ref: 'new:mid', title: 'Middle', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:mid', ref: 'new:t', name: 'removal-mid' },
      { op: 'create_position', title: 'Leaf One', reportsTo: 'new:mid', holder: 'priya' },
      { op: 'create_position', title: 'Leaf Two', reportsTo: 'new:mid' },
    ]);
    const mid = made.created.positions['new:mid']!;
    const after = await apply([{ op: 'remove_position', position: mid }]);
    expect(after.chart.positions.some((p) => p.id === mid)).toBe(false);
    expect(after.chart.teams.some((t) => t.id === made.created.teams['new:t'])).toBe(false);
    expect(directReports(after.chart, head).map((p) => p.title).sort()).toEqual(['Leaf One', 'Leaf Two']);
    expect(titled(after.chart, 'Leaf One').teamId).toBe(top);
    // A root's reports become roots, which an admin must do and each must be a person's.
    expect((await refused([{ op: 'remove_position', position: head }])).message).toContain('held by a person');
  });

  it('a subtree moves under another: holders join the new channel, manuals are copied, tasks stay behind without the position', async () => {
    const { head: a, space: aSpace } = await makeTeam('move-from', [
      { op: 'create_position', ref: 'new:e', title: 'Mover', reportsTo: 'new:head', holder: 'tushar', manual: { path: 'manuals/mover.md', content: '# Mover' } },
      { op: 'create_position', title: 'Mover Report', reportsTo: 'new:e', holder: 'priya' },
    ]);
    const { head: b, space: bSpace } = await makeTeam('move-to');
    const mover = titled(await chart(), 'Mover');
    const given = await task(aSpace, { assignee: 'tushar' });
    expect(given.position).toBe(mover.id);
    const moved = await apply([{ op: 'update_position', position: mover.id, reportsTo: b }]);
    const there = moved.chart.positions.find((p) => p.id === mover.id)!;
    expect(there).toMatchObject({ reportsTo: b, spaceId: bSpace, manual: { path: 'manuals/mover.md' } });
    expect(there.manual!.assetId).not.toBe(mover.manual!.assetId);
    expect(titled(moved.chart, 'Mover Report').spaceId).toBe(bSpace);
    expect((await members(bSpace)).sort()).toEqual(['arjun', 'priya', 'tushar']);
    const left = await readTask(aSpace, given.id);
    expect(left.position).toBeUndefined();
    expect(left.assignee).toBe('tushar');
    // No position reports to itself through the ones under it.
    expect((await refused([{ op: 'update_position', position: mover.id, reportsTo: titled(moved.chart, 'Mover Report').id }])).message).toContain('report to itself');
    void a;
  });

  it('is all or none: a batch that fails at its last change writes nothing', async () => {
    const before = await spaceNames();
    const failed = await refused([
      { op: 'create_position', ref: 'new:a', title: 'Never', holder: 'arjun' },
      { op: 'name_team', position: 'new:a', name: 'never-made' },
      { op: 'create_position', title: 'Ghost', reportsTo: 'new:missing' },
    ]);
    expect(failed).toMatchObject({ status: 400 });
    expect(failed.message).toContain('new:missing');
    expect(await spaceNames()).toEqual(before);
  });

  it('a batch names what it made; made and removed in one batch, it was never there', async () => {
    const before = await spaceNames();
    const { head } = await makeTeam('refs');
    const none = await apply([
      { op: 'create_position', ref: 'new:x', title: 'Ghost', reportsTo: head },
      { op: 'name_team', position: 'new:x', ref: 'new:gt', name: 'refs-never' },
      { op: 'remove_position', position: 'new:x' },
    ]);
    expect(none.created).toEqual({ positions: {}, teams: {} });
    expect(await spaceNames()).toEqual([...before, 'refs']);
    expect(describeChartOps([{ op: 'create_position', ref: 'new:z', title: 'n' }, { op: 'remove_position', position: 'new:z' }])).toBe('no changes');
    expect(describeChartOps([{ op: 'create_position', ref: 'new:z', title: 'n', holder: 'a' }, { op: 'name_team', position: 'new:z', name: 't' }, { op: 'create_position', title: 'x', reportsTo: 'new:z', count: 2 }])).toBe('3 positions and 1 team');
  });
});

describe('one member on one line of reporting (2026-12-04)', () => {
  it('a member holds boxes side by side, never one below another, however deep or however it gets there', async () => {
    const { head } = await makeTeam('loops', [
      { op: 'create_position', ref: 'new:ada', title: 'Ada', reportsTo: 'new:head', holder: scout.id },
      { op: 'create_position', ref: 'new:mid', title: 'Middle', reportsTo: 'new:ada', holder: 'tushar' },
      { op: 'create_position', ref: 'new:leaf', title: 'Leaf', reportsTo: 'new:mid', holder: 'priya' },
    ]);
    const c = await chart();
    const [ada, mid, leaf] = ['Ada', 'Middle', 'Leaf'].map((t) => titled(c, t).id);
    // Directly under itself, and deep under itself: by a new box, a fill, and a move.
    expect((await refused([{ op: 'create_position', title: 'Again', reportsTo: mid, holder: scout.id }])).message).toBe(`${scout.displayName} is already above Tushar`);
    expect((await refused([{ op: 'create_position', title: 'Again', reportsTo: leaf, holder: scout.id }])).message).toBe(`${scout.displayName} is already above Priya`);
    expect((await refused([{ op: 'update_position', position: leaf, holder: scout.id }])).message).toBe(`${scout.displayName} is already above Tushar`);
    // Above itself: a box of its moved over the one it holds, and the whole subtree under its other box.
    const other = await apply([{ op: 'create_position', ref: 'new:o', title: 'Other', reportsTo: head, holder: scout.id }]);
    const o = other.created.positions['new:o']!;
    expect((await refused([{ op: 'update_position', position: ada, reportsTo: o }])).message).toBe(`${scout.displayName} cannot report to ${scout.displayName}`);
    expect((await refused([{ op: 'update_position', position: o, reportsTo: leaf }])).status).toBe(400);
    // Side by side is fine, and so is a proposal checked the same way.
    expect(titled((await apply([{ op: 'create_position', title: 'Beside', reportsTo: head, holder: 'priya' }])).chart, 'Beside')).toMatchObject({ holder: 'priya', reportsTo: head });
    const { space } = await makeTeam('loops-proposed');
    await arjun().post(`/v1/spaces/${space}/members`, { memberIds: [scout.id], actingMode: 'direct' });
    const bad = await scoutTools.callTool({ name: 'propose_chart', arguments: { spaceId: space, ops: [{ op: 'create_position', title: 'Loop', reportsTo: leaf, holder: scout.id }] } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain('is already above');
  });
});

describe('who may change the chart', () => {
  it('a person, acting directly: an agent on its own key and a person’s assistant are refused', async () => {
    const ops: ChartOp[] = [{ op: 'create_position', title: 'by-agent', holder: 'arjun' }];
    const asAssistant = await arjun().post('/v1/chart', { ops, actingMode: 'agent', agentName: 'Rowboat' });
    expect(asAssistant.status).toBe(403);
    expect(asAssistant.body.message).toContain('propose the change instead');
    const key = (await arjun().post('/v1/agents', { displayName: 'Keyed' })).body.key.secret as string;
    expect((await as(key).post('/v1/chart', { ops, actingMode: 'direct' })).status).toBe(403);
    expect(mcpTools.map((t) => t.name)).not.toContain('apply_chart');
  });

  it('a root is an admin’s; a manager edits their subtree and adds under it, never above or beside', async () => {
    expect(await refused([{ op: 'create_position', title: 'mine', holder: 'tushar' }], tushar())).toMatchObject({ status: 403, message: expect.stringContaining('only an admin can make or move a position at the top') });
    const { head, space } = await makeTeam('sales');
    await arjun().post(`/v1/spaces/${space}/members`, { memberIds: ['tushar', 'priya'], actingMode: 'direct' });
    const made = await apply([{ op: 'create_position', ref: 'new:s', title: 'SDR Lead', reportsTo: head, holder: 'tushar' }]);
    const sdrLead = made.created.positions['new:s']!;
    // Tushar adds under his own position, fills it, and names a team on it.
    const under = await apply(
      [
        { op: 'create_position', ref: 'new:sdr', title: 'SDR', reportsTo: sdrLead, holder: 'priya' },
        { op: 'name_team', position: 'new:sdr', ref: 'new:emea', name: 'sdrs-emea' },
      ],
      tushar(),
    );
    const sdr = under.created.positions['new:sdr']!;
    expect(team(under.chart, 'sdrs-emea')).toBeDefined();
    // But not his own position, not his manager's, and not lifting his own out.
    expect((await refused([{ op: 'update_position', position: sdrLead, title: 'Chief SDR' }], tushar())).status).toBe(403);
    expect((await refused([{ op: 'create_position', title: 'Closer', reportsTo: head }], tushar())).message).toContain('only an admin, or a person who holds a position above');
    expect((await refused([{ op: 'update_position', position: sdrLead, reportsTo: null }], tushar())).status).toBe(403);
    // Priya holds the SDR position and nothing above it.
    expect((await refused([{ op: 'update_position', position: sdr, title: 'x' }], priya())).status).toBe(403);
    await apply([{ op: 'update_position', position: sdr, title: 'Senior SDR' }], tushar());
  });

  it('a change is an act in its channel: an admin who is not in it joins first', async () => {
    const { head, space } = await makeTeam('elsewhere');
    await arjun().post(`/v1/spaces/${space}/leave`, {});
    expect(await refused([{ op: 'create_position', title: 'Engineer', reportsTo: head }])).toMatchObject({ status: 403, message: expect.stringContaining('join elsewhere to change it') });
  });
});

describe('who sees what', () => {
  it('a private team’s positions are on its members’ charts only, and one under it says only that someone is above', async () => {
    const { head, space } = await makeTeam('exec', [], { visibility: 'private' });
    const made = await apply([
      { op: 'create_position', ref: 'new:e', title: 'Eng Head', reportsTo: head, holder: 'tushar' },
      { op: 'name_team', position: 'new:e', name: 'eng-under-exec' },
    ]);
    const eng = made.created.positions['new:e']!;
    const forTushar = await chart(tushar());
    expect(forTushar.positions.some((p) => p.id === head)).toBe(false);
    expect(forTushar.teams.some((t) => t.name === 'exec')).toBe(false);
    const seen = forTushar.positions.find((p) => p.id === eng)!;
    expect(seen.reportsTo).toBeUndefined();
    expect(seen.reportsToHidden).toBe(true);
    expect(reportsTo(forTushar, seen)).toEqual({ hidden: true });
    expect(rootPositions(forTushar).map((p) => p.id)).toContain(eng);
    expect(JSON.stringify(forTushar)).not.toContain(space);
    expect((await refused([{ op: 'create_position', title: 'Spy', reportsTo: head }], tushar())).message).toContain('that you can see');
  });
});

describe('tasks follow positions', () => {
  it('a task records its assignee’s position, goes to the next holder, and waits when the position is empty', async () => {
    const { space } = await makeTeam('follow', [{ op: 'create_position', ref: 'new:e', title: 'Follow Engineer', reportsTo: 'new:head', holder: 'tushar' }]);
    const engineer = titled(await chart(), 'Follow Engineer');
    const given = await task(space, { title: 'Ship it', assignee: 'tushar' });
    expect(given.position).toBe(engineer.id);
    expect(titled(await chart(), 'Follow Engineer')).toMatchObject({ liveTasks: 1, current: { taskId: given.id, title: 'Ship it', status: 'open' } });

    const before = (await stream(space)).length;
    await apply([{ op: 'update_position', position: engineer.id, holder: 'priya' }]);
    expect(await readTask(space, given.id)).toMatchObject({ assignee: 'priya', position: engineer.id });
    const told = (await stream(space)).slice(before);
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toBe(`📌 ${token({ displayName: 'Priya', id: 'priya' })} now holds **Follow Engineer** here. 1 open task came with the position.`);

    await apply([{ op: 'update_position', position: engineer.id, holder: null }]);
    expect((await readTask(space, given.id)).assignee).toBeUndefined();
    await apply([{ op: 'update_position', position: engineer.id, holder: 'tushar' }]);
    expect(await readTask(space, given.id)).toMatchObject({ assignee: 'tushar', position: engineer.id });
  });

  it('a member who leaves a channel leaves the positions there, and their tasks wait for the next holder', async () => {
    const { space } = await makeTeam('leavers', [{ op: 'create_position', title: 'Leaver', reportsTo: 'new:head', holder: 'tushar' }]);
    const given = await task(space, { assignee: 'tushar' });
    expect((await tushar().post(`/v1/spaces/${space}/leave`, {})).status).toBe(200);
    expect(titled(await chart(), 'Leaver').holder).toBeUndefined();
    expect((await readTask(space, given.id)).assignee).toBeUndefined();
  });
});

describe('proposals', () => {
  it('an agent proposes, a person applies it adjusted, and the card says so', async () => {
    const { head, space } = await makeTeam('proposals');
    await arjun().post(`/v1/spaces/${space}/members`, { memberIds: [scout.id, 'tushar'], actingMode: 'direct' });
    const ask = (await arjun().post(`/v1/spaces/${space}/messages`, { body: `${token(scout)} set up QA`, actingMode: 'direct' })).body.message as Message;
    const ops: ChartOp[] = [
      { op: 'create_position', ref: 'new:qa', title: 'QA Lead', reportsTo: head, holder: scout.id },
      { op: 'name_team', position: 'new:qa', name: 'proposed-qa' },
      { op: 'create_position', title: 'QA Tester', reportsTo: 'new:qa', count: 2 },
    ];
    const proposed = await call<{ proposal: ChartProposal; messageId: string }>(scoutTools, 'propose_chart', { spaceId: space, ops, note: 'A lead and two testers.', threadRoot: ask.id });
    expect(proposed.proposal).toMatchObject({ spaceId: space, state: 'open', by: { memberId: scout.id } });
    const card = ((await arjun().get(`/v1/spaces/${space}/threads/${ask.id}`)).body.messages as Message[]).find((m) => m.id === proposed.messageId)!;
    expect(card.body).toBe('🗂 **Proposed chart change:** 3 positions and 1 team.\n\nA lead and two testers.\n\n_Nothing on the chart changes until a person who manages these positions applies it._');
    expect(team(await chart(), 'proposed-qa')).toBeUndefined();
    expect((await refused(ops, tushar(), { proposal: { spaceId: space, id: proposed.proposal.id } })).status).toBe(403);
    const adjusted: ChartOp[] = [ops[0]!, ops[1]!, { op: 'create_position', title: 'QA Tester', reportsTo: 'new:qa' }];
    const applied = await apply(adjusted, arjun(), { proposal: { spaceId: space, id: proposed.proposal.id } });
    expect(positionsInTeam(applied.chart, team(applied.chart, 'proposed-qa')!.id).map((p) => p.title)).toEqual(['QA Lead', 'QA Tester']);
    const after = ((await arjun().get(`/v1/spaces/${space}/threads/${ask.id}`)).body.messages as Message[]).find((m) => m.id === proposed.messageId)!;
    expect(after.chartProposal).toMatchObject({ state: 'applied', decidedBy: { memberId: 'arjun' } });
    expect((await refused(adjusted, arjun(), { proposal: { spaceId: space, id: proposed.proposal.id } })).message).toContain('already applied');
  });

  it('a proposal that could never apply is refused with why; an open one is dismissed by a person or its proposer', async () => {
    const { head, space } = await makeTeam('dismissals');
    await arjun().post(`/v1/spaces/${space}/members`, { memberIds: [scout.id, 'tushar'], actingMode: 'direct' });
    const bad = await scoutTools.callTool({ name: 'propose_chart', arguments: { spaceId: space, ops: [{ op: 'create_position', title: 'agent-root', holder: scout.id }] } });
    expect(bad.isError).toBe(true);
    expect(JSON.stringify(bad.content)).toContain('held by a person');
    const one = await call<{ proposal: ChartProposal }>(scoutTools, 'propose_chart', { spaceId: space, ops: [{ op: 'create_position', title: 'Analyst', reportsTo: head }] });
    const dismiss = (id: string, client: Rest, mode = 'direct') => client.post(`/v1/spaces/${space}/chart-proposals/${id}/dismiss`, { actingMode: mode });
    expect((await dismiss(one.proposal.id, tushar(), 'agent')).status).toBe(403);
    expect(routes.dismissChartProposal.response.parse((await dismiss(one.proposal.id, tushar())).body).proposal).toMatchObject({ state: 'dismissed' });
    expect((await outsider().post(`/v1/spaces/${space}/chart-proposals`, { ops: [{ op: 'create_position', title: 'x', reportsTo: head }], actingMode: 'direct' })).status).toBe(403);
  });
});

describe('the startup template', () => {
  it('stands up positions and named teams in one batch, each team its own autonomous channel, with the person at the top', async () => {
    const made = await apply(chartTemplate('startup', 'arjun'));
    const names = Object.values(made.created.teams).map((id) => made.chart.teams.find((t) => t.id === id)!.name).sort();
    expect(names).toEqual(['backend-ai', 'frontend', 'marketing', 'product', 'qa', 'sales', 'sdrs']);
    const product = made.chart.teams.find((t) => t.name === 'product')!;
    expect(teamsUnder(made.chart, product.id).map((t) => t.name).sort()).toEqual(['backend-ai', 'frontend', 'qa']);
    const fresh = made.chart.teams.filter((t) => Object.values(made.created.teams).includes(t.id));
    expect(fresh.every((t) => t.autonomous && t.spaceName === t.name)).toBe(true);
    const sdrs = fresh.find((t) => t.name === 'sdrs')!;
    expect(positionsInTeam(made.chart, sdrs.id).map((p) => [p.title, p.holder])).toEqual([['SDR Lead', undefined], ['SDR', undefined], ['SDR', undefined]]);
    // Arjun heads sales, so he is in the channel of the team under it.
    expect(await members(sdrs.spaceId)).toEqual(['arjun']);
    const sdr = positionsInTeam(made.chart, sdrs.id)[1]!;
    expect((await arjun().get(`/v1/spaces/${sdrs.spaceId}/assets/${sdr.manual!.assetId}`)).body.content).toContain('## How we work');
  });
});

describe('a team’s channel', () => {
  it('renamed, archived or deleted, tells every member the chart changed; a deleted channel unnames its team and its positions fall to the team above', async () => {
    const { head, team: top } = await makeTeam('doomed-top');
    const made = await apply([{ op: 'create_position', ref: 'new:c', title: 'Doomed Lead', reportsTo: head, holder: 'tushar' }, { op: 'name_team', position: 'new:c', ref: 'new:t', name: 'doomed' }]);
    const doomed = made.chart.teams.find((t) => t.id === made.created.teams['new:t'])!;
    const live = await liveClient(harbor, 'dev-priya');
    try {
      const nudged = async (act: () => Promise<unknown>) => {
        const before = live.frames.length;
        await act();
        await live.until((frames) => frames.slice(before).some((f) => f.kind === 'chart_changed'), 'chart_changed');
      };
      await nudged(() => arjun().post(`/v1/spaces/${doomed.spaceId}/rename`, { name: 'doomed-renamed', actingMode: 'direct' }));
      expect(team(await chart(), 'doomed')).toMatchObject({ spaceName: 'doomed-renamed' });
      await nudged(() => arjun().post(`/v1/spaces/${doomed.spaceId}/archive`, { actingMode: 'direct' }));
      await nudged(() => arjun().post(`/v1/spaces/${doomed.spaceId}/unarchive`, { actingMode: 'direct' }));
      await nudged(() => arjun().delete(`/v1/spaces/${doomed.spaceId}`));
    } finally {
      live.close();
    }
    const after = await chart();
    expect(after.teams.some((t) => t.id === doomed.id)).toBe(false);
    expect(titled(after, 'Doomed Lead')).toMatchObject({ teamId: top });
  });

  it('a task from one team to another: the head splits work, and each part follows its position', async () => {
    const { space: eng, chart: c0 } = await makeTeam('eng-split', [
      { op: 'create_position', ref: 'new:be', title: 'Backend Split Lead', reportsTo: 'new:head', holder: scout.id },
      { op: 'name_team', position: 'new:be', name: 'split-backend' },
    ]);
    const be = team(c0, 'split-backend')!;
    const whole = await task(eng, { title: 'Client A wants SSO' });
    const backend = await task(be.spaceId, { title: 'SAML endpoint', assignee: scout.id, parent: { spaceId: eng, taskId: whole.id } });
    expect(backend.position).toBe(be.headId);
    const mineNow = await call<{ tasks: Task[] }>(scoutTools, 'list_my_tasks', {});
    expect(mineNow.tasks.map((t) => t.id)).toContain(backend.id);
  });
});
