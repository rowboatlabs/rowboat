import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chartTemplate, type Chart, type ChartProposal, type Position, type Task, type Team } from '@rowboat/spaces-protocol';

import {
  addReport,
  applyChart,
  applyProposal,
  canAddReport,
  canChangePosition,
  canEmptyPosition,
  canHoldPosition,
  channelOf,
  chartLine,
  chartOutline,
  countHolders,
  describeOps,
  dimmed,
  dismissProposal,
  emptyPosition,
  fillPosition,
  holderCandidates,
  holderKind,
  holdersLine,
  holdsAbove,
  holdsDri,
  isRoot,
  liveTasksLine,
  newerProposal,
  noteChart,
  otherChannelName,
  positionTasks,
  positionWork,
  proposalStateLabel,
  refreshChart,
  renamePosition,
  resetChartStore,
  teamChannelLine,
  type ChartSelf,
  unknownHolders,
} from './chart';

// The org chart on the phone as one tree of positions with named teams (2026-12-02).

const ORG = 'acme.spaces.test';
const BY = { memberId: 'ana', actingMode: 'direct' as const };
const AT = '2026-12-01T10:00:00.000Z';

// Positions, in the order they were made (ids sort that way):
//   Product Manager (ana)            heads #product, a regular channel
//   ├ Frontend Lead (bo)             heads #frontend, autonomous, DRI pixel
//   │ ├ Frontend Engineer (pixel)
//   │ └ Frontend Engineer (open)
//   └ QA Tester (quill)              in #product
//   Keeper (open)                    under a position this reader cannot see
//   Ops (cy)                         no named team: the default space, #general
const PM = '01HPOS00000000000000000001';
const FE_LEAD = '01HPOS00000000000000000002';
const FE1 = '01HPOS00000000000000000003';
const FE2 = '01HPOS00000000000000000004';
const QA_ID = '01HPOS00000000000000000005';
const VAULT = '01HPOS00000000000000000006';
const OPS = '01HPOS00000000000000000007';
const T_PRODUCT = '01HTEAM0000000000000000PR';
const T_FRONTEND = '01HTEAM0000000000000000FE';
const S_PRODUCT = '01HSPC000000000000000000PR';
const S_FRONTEND = '01HSPC000000000000000000FE';
const S_VAULT = '01HSPC000000000000000000VA';
const S_GENERAL = '01HSPC000000000000000000GE';

const position = (id: string, title: string, over: Partial<Position> = {}): Position => ({ id, title, liveTasks: 0, createdBy: BY, createdAt: AT, ...over });
const team = (id: string, headId: string, name: string, spaceId: string, over: Partial<Team> = {}): Team => ({ id, headId, name, spaceId, spaceName: name, visibility: 'open', archived: false, autonomous: false, liveTasks: 0, createdBy: BY, createdAt: AT, ...over });

const members = new Map([
  ['ana', { id: 'ana', displayName: 'Ana', kind: 'human' as const }],
  ['bo', { id: 'bo', displayName: 'Bo', kind: 'human' as const }],
  ['cy', { id: 'cy', displayName: 'Cy', kind: 'human' as const }],
  ['pixel', { id: 'pixel', displayName: 'Pixel', kind: 'agent' as const }],
  ['quill', { id: 'quill', displayName: 'Quill', kind: 'agent' as const }],
  ['echo', { id: 'echo', displayName: 'Echo', kind: 'agent' as const, personal: true }],
  ['gone', { id: 'gone', displayName: 'Gone', kind: 'human' as const, removedAt: AT }],
  ['jev', { id: 'jev', displayName: 'Jev', kind: 'agent' as const, agentKind: 'jev' }],
  ['linear', { id: 'linear', displayName: 'Linear', kind: 'agent' as const, agentKind: 'connection' }],
]);

function aChart(): { chart: Chart; pm: Position; feLead: Position; fe1: Position; fe2: Position; qa: Position; vault: Position; ops: Position } {
  const pm = position(PM, 'Product Manager', { holder: 'ana', teamId: T_PRODUCT, spaceId: S_PRODUCT });
  const feLead = position(FE_LEAD, 'Frontend Lead', { holder: 'bo', reportsTo: PM, teamId: T_FRONTEND, spaceId: S_FRONTEND });
  const fe1 = position(FE1, 'Frontend Engineer', { holder: 'pixel', reportsTo: FE_LEAD, teamId: T_FRONTEND, spaceId: S_FRONTEND, liveTasks: 2, current: { taskId: '01HTASK0000000000000000001', title: 'Build the checklist', status: 'in_progress' } });
  const fe2 = position(FE2, 'Frontend Engineer', { reportsTo: FE_LEAD, teamId: T_FRONTEND, spaceId: S_FRONTEND });
  const qa = position(QA_ID, 'QA Tester', { holder: 'quill', reportsTo: PM, teamId: T_PRODUCT, spaceId: S_PRODUCT });
  const vault = position(VAULT, 'Keeper', { reportsToHidden: true, spaceId: S_VAULT });
  const ops = position(OPS, 'Ops', { holder: 'cy', spaceId: S_GENERAL });
  const chart: Chart = {
    // In no particular order: the outline puts them in order.
    positions: [fe2, ops, pm, qa, vault, fe1, feLead],
    teams: [team(T_FRONTEND, FE_LEAD, 'frontend', S_FRONTEND, { autonomous: true, dri: 'pixel', liveTasks: 4 }), team(T_PRODUCT, PM, 'product', S_PRODUCT, { liveTasks: 1 })],
    defaultSpace: { spaceId: S_GENERAL, name: 'general' },
  };
  return { chart, pm, feLead, fe1, fe2, qa, vault, ops };
}

const self = (memberId: string, over: Partial<ChartSelf> = {}): ChartSelf => ({ memberId, admin: false, memberOf: new Set([S_PRODUCT, S_FRONTEND, S_VAULT, S_GENERAL]), ...over });
const nameOf = (id: string) => members.get(id)?.displayName ?? 'Unknown member';

beforeEach(() => {
  resetChartStore();
});

describe('what the chart says', () => {
  it('is an outline by reporting: the top of the chart, each followed by its reports, and a team on the position it is named on', () => {
    const { chart } = aChart();
    const rows = chartOutline(chart);
    expect(rows.map((r) => `${'  '.repeat(r.depth)}${r.position.title}${r.team ? ` [${r.team.name}]` : ''}`)).toEqual([
      'Product Manager [product]',
      '  Frontend Lead [frontend]',
      '    Frontend Engineer',
      '    Frontend Engineer',
      '  QA Tester',
      // Under a position this reader cannot see: drawn at the top.
      'Keeper',
      'Ops',
    ]);
    expect(rows.find((r) => r.position.id === PM)?.reports).toBe(2);
    expect(rows.find((r) => r.position.id === FE1)?.reports).toBe(0);
  });

  it('folds a position: it keeps its own row and hides everything under it', () => {
    const { chart } = aChart();
    expect(chartOutline(chart, new Set([FE_LEAD])).map((r) => r.position.id)).toEqual([PM, FE_LEAD, QA_ID, VAULT, OPS]);
    expect(chartOutline(chart, new Set([PM])).map((r) => r.position.id)).toEqual([PM, VAULT, OPS]);
  });

  it('a position under one the reader cannot see is drawn at the top, but is not a root', () => {
    const { pm, qa, vault } = aChart();
    expect(isRoot(pm)).toBe(true);
    expect(isRoot(qa)).toBe(false);
    expect(isRoot(vault)).toBe(false);
  });

  it('counts different people and agents, and what stands open', () => {
    const { chart } = aChart();
    expect(countHolders(chart.positions, members)).toEqual({ people: 3, agents: 2, open: 2 });
    expect(holdersLine({ people: 1, agents: 1, open: 1 })).toBe('1 person · 1 agent · 1 open');
    expect(holdersLine({ people: 2, agents: 0, open: 0 })).toBe('2 people · 0 agents');
    expect(chartLine(chart, members)).toBe('3 people · 2 agents · 2 teams');
    // A member in two positions is one.
    expect(countHolders([{ holder: 'ana' }, { holder: 'ana' }], members).people).toBe(1);
    // A holder the roster does not know yet reads as a person.
    expect(holderKind({ holder: 'stranger' }, members)).toBe('person');
    expect(liveTasksLine({ liveTasks: 0 })).toBe('No live tasks');
    expect(liveTasksLine({ liveTasks: 1 })).toBe('1 live task');
    expect(liveTasksLine({ liveTasks: 4 })).toBe('4 live tasks');
  });

  it('names the members the roster does not know, for the roster to be read again', () => {
    const { chart } = aChart();
    expect(unknownHolders(chart, members)).toBe('');
    // An agent made after the roster was read, then seated twice: asked for once, and the open positions never.
    const seated = { positions: [...chart.positions, { holder: 'newer' }, { holder: 'new' }, { holder: 'new' }, { holder: undefined }] };
    expect(unknownHolders(seated, members)).toBe('new,newer');
    // A channel's DRI is named on the chart too, holding a position or not.
    expect(unknownHolders({ positions: [], teams: [{ dri: 'spaceagent' }, { dri: 'pixel' }, {}] }, members)).toBe('spaceagent');
    // Before the roster has been read every holder is unknown; the roster's hook waits for its first answer.
    expect(unknownHolders({ positions: [{ holder: 'ana' }] }, new Map())).toBe('ana');
  });

  it('says what a position is working on, or that it is idle', () => {
    const { fe1, fe2, pm } = aChart();
    expect(positionWork(fe1)).toEqual({ status: 'in_progress', text: 'Build the checklist and 1 more' });
    expect(positionWork({ ...fe1, liveTasks: 1 })).toEqual({ status: 'in_progress', text: 'Build the checklist' });
    expect(positionWork(pm)).toEqual({ text: 'Idle' });
    expect(positionWork(fe2)).toEqual({ text: 'No tasks waiting' });
    // An open position's tasks wait for whoever holds it next.
    expect(positionWork({ ...fe1, holder: undefined })).toEqual({ status: 'open', text: '2 tasks waiting' });
  });

  it('dims the other kind under a filter, and never an open position', () => {
    expect(dimmed('everyone', 'agent')).toBe(false);
    expect(dimmed('people', 'agent')).toBe(true);
    expect(dimmed('people', 'person')).toBe(false);
    expect(dimmed('agents', 'person')).toBe(true);
    expect(dimmed('agents', 'open')).toBe(false);
    expect(dimmed('people', 'open')).toBe(false);
  });

  it('lists the live tasks that follow a position, the ones in hand first', () => {
    const task = (id: string, status: Task['status'], positionId?: string): Task => ({ id, spaceId: S_FRONTEND, title: id, status, waitsOn: [], outputs: [], createdBy: BY, createdAt: AT, ...(positionId ? { position: positionId } : {}) });
    const tasks = [task('open', 'open', FE1), task('done', 'done', FE1), task('other', 'in_progress', 'someone-else'), task('blocked', 'blocked', FE1), task('doing', 'in_progress', FE1), task('none', 'open')];
    expect(positionTasks(tasks, FE1).map((t) => t.id)).toEqual(['doing', 'blocked', 'open']);
  });
});

describe('a team’s channel', () => {
  it('tags the holder who is the DRI of an autonomous channel, and no one in a regular one', () => {
    const { chart, fe1, feLead } = aChart();
    const frontend = chart.teams.find((t) => t.id === T_FRONTEND)!;
    expect(holdsDri(frontend, fe1)).toBe(true);
    expect(holdsDri(frontend, feLead)).toBe(false);
    expect(holdsDri({ ...frontend, autonomous: false }, fe1)).toBe(false);
    expect(holdsDri({ ...frontend, dri: undefined }, { holder: undefined })).toBe(false);
    // The default team has no DRI.
    expect(holdsDri(undefined, fe1)).toBe(false);
  });

  it('names the channel only when it is not the team’s own name', () => {
    expect(otherChannelName({ name: 'frontend', spaceName: 'frontend' })).toBeUndefined();
    expect(otherChannelName({ name: 'infra', spaceName: 'engineering' })).toBe('engineering');
  });

  it('says where the team talks and who runs its channel, when that is not already on a row', () => {
    const { chart } = aChart();
    const inTeam = chart.positions.filter((p) => p.teamId === T_FRONTEND);
    const frontend = chart.teams.find((t) => t.id === T_FRONTEND)!;
    const regular = { ...frontend, autonomous: false, dri: undefined };
    // A regular channel of its own name: nothing to say.
    expect(teamChannelLine(regular, inTeam, nameOf)).toBeNull();
    expect(teamChannelLine({ ...regular, spaceName: 'engineering' }, inTeam, nameOf)).toBe('In #engineering');
    // The DRI holds a position here: its row is tagged, the line says nothing more.
    expect(teamChannelLine(frontend, inTeam, nameOf)).toBeNull();
    // The DRI holds none of this team's positions (a shared channel's DRI, or the channel's own agent).
    expect(teamChannelLine({ ...frontend, spaceName: 'engineering', dri: 'quill' }, inTeam, nameOf)).toBe('In #engineering · DRI: Quill');
    expect(teamChannelLine({ ...frontend, dri: undefined }, inTeam, nameOf)).toBe('No DRI');
    // A regular channel has no DRI to name.
    expect(teamChannelLine({ ...regular, dri: 'quill' }, inTeam, nameOf)).toBeNull();
  });

  it('finds a position’s channel: its team’s, the default space, or none', () => {
    const { chart, fe1, qa, ops } = aChart();
    expect(channelOf(chart, fe1)).toEqual({ spaceId: S_FRONTEND, name: 'frontend' });
    expect(channelOf(chart, qa)).toEqual({ spaceId: S_PRODUCT, name: 'product' });
    expect(channelOf(chart, ops)).toEqual({ spaceId: S_GENERAL, name: 'general' });
    // The default team of an org with no default space has no channel.
    expect(channelOf({ ...chart, defaultSpace: undefined }, { id: OPS })).toBeUndefined();
  });
});

describe('who is offered the changes', () => {
  it('an admin, or a person who holds a position above it', () => {
    const { chart, pm, feLead, fe1, qa } = aChart();
    // ana holds the Product Manager, above everyone in product and frontend.
    expect(holdsAbove(chart, FE1, 'ana')).toBe(true);
    expect(canChangePosition(chart, fe1, self('ana'))).toBe(true);
    expect(canChangePosition(chart, feLead, self('ana'))).toBe(true);
    // bo manages his reports, not his own position, nor across, nor up.
    expect(canChangePosition(chart, fe1, self('bo'))).toBe(true);
    expect(canChangePosition(chart, feLead, self('bo'))).toBe(false);
    expect(canChangePosition(chart, qa, self('bo'))).toBe(false);
    expect(canChangePosition(chart, pm, self('bo'))).toBe(false);
    // No one is above the top: an admin changes it.
    expect(canChangePosition(chart, pm, self('ana'))).toBe(false);
    expect(canChangePosition(chart, pm, self('cy', { admin: true }))).toBe(true);
  });

  it('adds a report under a position its holder holds, or one above it', () => {
    const { chart, feLead, fe1, qa } = aChart();
    expect(holdsAbove(chart, FE1, 'pixel', true)).toBe(true);
    expect(canAddReport(chart, fe1, self('pixel'))).toBe(true);
    expect(canChangePosition(chart, fe1, self('pixel'))).toBe(false);
    expect(canAddReport(chart, feLead, self('bo'))).toBe(true);
    expect(canAddReport(chart, qa, self('bo'))).toBe(false);
    expect(canAddReport(chart, qa, self('cy', { admin: true }))).toBe(true);
  });

  it('only to a member of its channel, and never in an archived one', () => {
    const { chart, fe1, ops } = aChart();
    // Changing a position is an act in its channel: an admin who is not in it joins first.
    expect(canChangePosition(chart, fe1, self('cy', { admin: true, memberOf: new Set([S_PRODUCT]) }))).toBe(false);
    expect(canAddReport(chart, fe1, self('ana', { memberOf: new Set([S_PRODUCT]) }))).toBe(false);
    const archived = { ...chart, teams: chart.teams.map((t) => (t.id === T_FRONTEND ? { ...t, archived: true } : t)) };
    expect(canChangePosition(archived, fe1, self('cy', { admin: true }))).toBe(false);
    expect(canChangePosition(chart, fe1, { memberId: undefined, admin: false, memberOf: new Set([S_FRONTEND]) })).toBe(false);
    // A position with no channel asks no membership.
    expect(canChangePosition(chart, { id: ops.id }, self('cy', { admin: true, memberOf: new Set() }))).toBe(true);
  });

  it('offers as holder a person or a team agent, never a personal agent, a connection or someone who has left', () => {
    expect(canHoldPosition(members.get('ana')!)).toBe(true);
    expect(canHoldPosition(members.get('pixel')!)).toBe(true);
    expect(canHoldPosition(members.get('echo')!)).toBe(false);
    expect(canHoldPosition(members.get('gone')!)).toBe(false);
    expect(canHoldPosition(members.get('jev')!)).toBe(false);
    expect(canHoldPosition(members.get('linear')!)).toBe(false);
  });

  it('offers only people at the top of the chart, which also cannot stand open; below it, an agent may report to an agent', () => {
    const { pm, fe1, fe2, vault } = aChart();
    expect(holderCandidates(pm, members.values()).map((m) => m.id)).toEqual(['bo', 'cy']);
    expect(canEmptyPosition(pm)).toBe(false);
    // Under the Frontend Lead: anyone who may hold one, less its own holder.
    expect(holderCandidates(fe1, members.values()).map((m) => m.id)).toEqual(['ana', 'bo', 'cy', 'quill']);
    expect(holderCandidates(fe2, members.values()).map((m) => m.id)).toEqual(['ana', 'bo', 'cy', 'pixel', 'quill']);
    expect(canEmptyPosition(fe1)).toBe(true);
    // Under a manager this reader cannot see: not the top.
    expect(holderCandidates(vault, members.values()).some((m) => m.kind === 'agent')).toBe(true);
    // Nothing to empty in a position no one holds.
    expect(canEmptyPosition(vault)).toBe(false);
  });

  it('makes each change one change in a batch of one', () => {
    expect(fillPosition('p1', 'bo')).toEqual([{ op: 'update_position', position: 'p1', holder: 'bo' }]);
    expect(emptyPosition('p1')).toEqual([{ op: 'update_position', position: 'p1', holder: null }]);
    expect(renamePosition('p1', '  Staff Engineer ')).toEqual([{ op: 'update_position', position: 'p1', title: 'Staff Engineer' }]);
    expect(addReport(FE_LEAD, ' Designer ')).toEqual([{ op: 'create_position', title: 'Designer', reportsTo: FE_LEAD }]);
  });
});

describe('reading and changing through Harbor', () => {
  const fakeClient = (over: Record<string, unknown> = {}) =>
    ({ getChart: vi.fn(), applyChart: vi.fn(), dismissChartProposal: vi.fn(), ...over }) as unknown as Parameters<typeof refreshChart>[0] & Record<string, ReturnType<typeof vi.fn>>;

  it('reads once at a time, and once more when asked again while a read was in the air', async () => {
    const { chart } = aChart();
    let answer!: (value: Chart) => void;
    const client = fakeClient({ getChart: vi.fn().mockReturnValueOnce(new Promise((resolve) => { answer = resolve; })).mockResolvedValue(chart) });
    const first = refreshChart(client, ORG);
    // `chart_changed` arrives while the first read is out: that read may be older than the change.
    expect(refreshChart(client, ORG)).toBe(first);
    answer(chart);
    await first;
    await vi.waitFor(() => expect(client.getChart).toHaveBeenCalledTimes(2));
  });

  it('throws a read that failed, for the screen to say', async () => {
    const client = fakeClient({ getChart: vi.fn().mockRejectedValue(new Error('Network request failed')) });
    await expect(refreshChart(client, ORG)).rejects.toThrow('Network request failed');
  });

  it('applies a batch and has the chart Harbor answered before `chart_changed` arrives', async () => {
    const { chart, fe2 } = aChart();
    const after: Chart = { ...chart, positions: chart.positions.map((p) => (p.id === fe2.id ? { ...p, holder: 'cy' } : p)) };
    const client = fakeClient({ applyChart: vi.fn().mockResolvedValue({ chart: after, created: { positions: {}, teams: {} } }), getChart: vi.fn().mockResolvedValue(after) });
    noteChart(ORG, chart);
    await applyChart(client, ORG, fillPosition(fe2.id, 'cy'));
    expect(client.applyChart).toHaveBeenCalledWith([{ op: 'update_position', position: fe2.id, holder: 'cy' }], undefined);
  });

  it('throws a refusal as Harbor worded it', async () => {
    const client = fakeClient({ applyChart: vi.fn().mockRejectedValue(new Error('only an admin, or a person who holds a position above QA Tester, can change it')) });
    await expect(applyChart(client, ORG, addReport(QA_ID, 'Tester'))).rejects.toThrow('only an admin, or a person who holds a position above QA Tester, can change it');
  });
});

describe('a proposal', () => {
  const proposal = (over: Partial<ChartProposal> = {}): ChartProposal => ({
    id: '01HPROPOSAL000000000000001', spaceId: S_FRONTEND, messageId: '01HMSG00000000000000000001',
    ops: [{ op: 'create_position', title: 'Release Tester', reportsTo: QA_ID, holder: 'cy' }], state: 'open', by: { memberId: 'bo', actingMode: 'direct' }, at: AT, ...over,
  });

  it('is shown as it stands: a decision is newer than the open copy a message carries', () => {
    const open = proposal();
    const applied = proposal({ state: 'applied', decidedBy: BY, decidedAt: '2026-12-01T11:00:00.000Z' });
    expect(newerProposal(open, applied)).toBe(applied);
    expect(newerProposal(applied, open)).toBe(applied);
    expect(proposalStateLabel(open)).toBeNull();
    expect(proposalStateLabel(applied)).toBe('Applied');
    expect(proposalStateLabel(proposal({ state: 'dismissed' }))).toBe('Dismissed');
  });

  it('is applied with its own changes and its id, so Harbor marks it applied in the same step', async () => {
    const { chart } = aChart();
    const client = { getChart: vi.fn(), applyChart: vi.fn().mockResolvedValue({ chart, created: { positions: {}, teams: {} } }), dismissChartProposal: vi.fn() } as unknown as Parameters<typeof applyProposal>[0] & { applyChart: ReturnType<typeof vi.fn> };
    const open = proposal();
    await applyProposal(client, ORG, open);
    expect(client.applyChart).toHaveBeenCalledWith(open.ops, { spaceId: S_FRONTEND, id: open.id });
  });

  it('is dismissed, and answered as it stands when someone decided it first', async () => {
    const applied = proposal({ state: 'applied', decidedBy: BY, decidedAt: '2026-12-01T11:00:00.000Z' });
    const client = { getChart: vi.fn(), applyChart: vi.fn(), dismissChartProposal: vi.fn().mockResolvedValue(applied) } as unknown as Parameters<typeof dismissProposal>[0] & { dismissChartProposal: ReturnType<typeof vi.fn> };
    await expect(dismissProposal(client, ORG, proposal())).resolves.toBe(applied);
    expect(client.dismissChartProposal).toHaveBeenCalledWith(S_FRONTEND, '01HPROPOSAL000000000000001');
  });

  it('says its changes in plain words, naming what the chart has and what the batch makes', () => {
    const { chart } = aChart();
    expect(
      describeOps(
        [
          { op: 'create_position', title: 'Release Tester', reportsTo: QA_ID, holder: 'cy' },
          { op: 'update_position', position: FE2, holder: 'ana' },
          { op: 'create_position', ref: 'new:design', title: 'Design Lead', reportsTo: PM },
          { op: 'create_position', title: 'Designer', reportsTo: 'new:design', count: 2 },
          { op: 'update_position', position: FE2, title: 'Web Engineer', holder: null, reportsTo: 'new:design' },
          { op: 'update_position', position: OPS, reportsTo: null, manual: null },
          { op: 'remove_position', position: FE2 },
          { op: 'create_position', title: 'Founder' },
          // One this reader cannot see is never its id.
          { op: 'update_position', position: '01HPOSHIDDEN00000000000000', title: 'Vault Keeper' },
        ],
        chart,
        nameOf,
      ),
    ).toEqual([
      { text: 'New position: Release Tester', detail: 'Held by Cy · reports to QA Tester' },
      { text: 'Change Frontend Engineer: give it to Ana' },
      { text: 'New position: Design Lead', detail: 'Open · reports to Product Manager' },
      // A later change names it by what an earlier one called it.
      { text: '2 new positions: Designer', detail: 'All open · reports to Design Lead' },
      { text: 'Change Frontend Engineer: rename it Web Engineer, empty it, it reports to Design Lead' },
      { text: 'Change Ops: put it at the top of the chart, clear its manual' },
      { text: 'Remove the position Web Engineer', detail: 'Its reports move up to whoever it reports to.' },
      { text: 'New position: Founder', detail: 'Open · at the top of the chart' },
      { text: 'Change a position: rename it Vault Keeper' },
    ]);
  });

  it('says which channel a team gets: its own autonomous one, its own regular one, or one it shares, and where one moves', () => {
    const { chart } = aChart();
    expect(
      describeOps(
        [
          { op: 'create_position', ref: 'new:design', title: 'Design Lead', reportsTo: PM },
          { op: 'name_team', position: 'new:design', ref: 'new:t-design', name: 'design', purpose: 'How the product looks.' },
          { op: 'name_team', position: FE1, ref: 'new:t-brand', name: 'brand', space: 'new:t-design' },
          { op: 'name_team', position: QA_ID, name: 'qa', autonomous: false, visibility: 'private' },
          { op: 'name_team', position: FE2, name: 'infra', space: S_FRONTEND },
          { op: 'name_team', position: OPS, name: 'ops', space: S_GENERAL },
          { op: 'name_team', position: VAULT, name: 'secret', space: '01HSPC00000000000000000UNK' },
          { op: 'update_team', team: T_FRONTEND, name: 'web', space: S_PRODUCT },
          { op: 'update_team', team: 'new:t-brand', purpose: null },
          { op: 'unname_team', team: T_PRODUCT },
          { op: 'unname_team', team: '01HTEAMHIDDEN0000000000000' },
        ],
        chart,
        nameOf,
      ).map((l) => [l.text, l.detail]),
    ).toEqual([
      ['New position: Design Lead', 'Open · reports to Product Manager'],
      ['New team #design, headed by Design Lead', 'its own autonomous channel · How the product looks.'],
      ['New team #brand, headed by Frontend Engineer', 'shares #design'],
      ['New team #qa, headed by QA Tester', 'its own private regular channel'],
      ['New team #infra, headed by Frontend Engineer', 'shares #frontend'],
      ['New team #ops, headed by Ops', 'shares #general'],
      // A channel this reader cannot see is never its id.
      ['New team #secret, headed by Keeper', 'shares a channel'],
      ['Change #frontend: rename it #web, move it to #product', undefined],
      ['Change #brand: clear what it is for', undefined],
      ['Take the name #product off', 'Its positions join the team above. Its channel stays as it is.'],
      ['Take the name a team off', 'Its positions join the team above. Its channel stays as it is.'],
    ]);
  });

  it('puts the startup template into words without an id in sight', () => {
    const lines = describeOps(chartTemplate('startup', 'ana'), { positions: [], teams: [] }, nameOf);
    expect(lines.length).toBeGreaterThan(0);
    expect(lines.some((l) => /new:|01H/.test(`${l.text} ${l.detail ?? ''}`))).toBe(false);
  });
});
