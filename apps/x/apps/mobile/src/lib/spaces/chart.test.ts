import { beforeEach, describe, expect, it, vi } from 'vitest';
import { chartTemplate, type Chart, type ChartProposal, type Pod, type Position, type Task } from '@rowboat/spaces-protocol';

import {
  addPosition,
  applyChart,
  applyProposal,
  canChangePod,
  canEmptyPosition,
  canHoldPosition,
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
  isTopLevel,
  leadsPodOrAbove,
  liveTasksLine,
  newerProposal,
  noteChart,
  positionTasks,
  positionWork,
  proposalStateLabel,
  refreshChart,
  renamePosition,
  resetChartStore,
  type ChartSelf,
  unknownHolders,
} from './chart';

const ORG = 'acme.spaces.test';
const BY = { memberId: 'ana', actingMode: 'direct' as const };
const AT = '2026-12-01T10:00:00.000Z';

// A small chart: product at the top with frontend and qa under it, and a pod under one this reader cannot see.
const PRODUCT = '01HPOD000000000000000000PR';
const FRONTEND = '01HPOD000000000000000000FE';
const QA = '01HPOD000000000000000000QA';
const VAULT = '01HPOD000000000000000000VA';

const pod = (spaceId: string, name: string, over: Partial<Pod> = {}): Pod => ({ spaceId, name, visibility: 'open', archived: false, liveTasks: 0, createdBy: BY, createdAt: AT, ...over });
let n = 0;
const position = (podId: string, title: string, over: Partial<Position> = {}): Position => {
  n += 1;
  return { id: `01HPOS${String(n).padStart(20, '0')}`, podId, title, lead: false, liveTasks: 0, createdBy: BY, createdAt: AT, ...over };
};

const members = new Map([
  ['ana', { id: 'ana', displayName: 'Ana', kind: 'human' as const }],
  ['bo', { id: 'bo', displayName: 'Bo', kind: 'human' as const }],
  ['cy', { id: 'cy', displayName: 'Cy', kind: 'human' as const }],
  ['pixel', { id: 'pixel', displayName: 'Pixel', kind: 'agent' as const }],
  ['quill', { id: 'quill', displayName: 'Quill', kind: 'agent' as const }],
  ['echo', { id: 'echo', displayName: 'Echo', kind: 'agent' as const, personal: true }],
  ['gone', { id: 'gone', displayName: 'Gone', kind: 'human' as const, removedAt: AT }],
  ['jev', { id: 'jev', displayName: 'Jev', kind: 'agent' as const, agentKind: 'jev' }],
]);

function aChart(): { chart: Chart; pm: Position; feLead: Position; fe1: Position; fe2: Position; qaLead: Position; vaultLead: Position } {
  n = 0;
  const pm = position(PRODUCT, 'Product Manager', { lead: true, holder: 'ana' });
  const feLead = position(FRONTEND, 'Frontend Lead', { lead: true, holder: 'bo' });
  const fe1 = position(FRONTEND, 'Frontend Engineer', { holder: 'pixel', liveTasks: 2, current: { taskId: '01HTASK0000000000000000001', title: 'Build the checklist', status: 'in_progress' } });
  const fe2 = position(FRONTEND, 'Frontend Engineer');
  const qaLead = position(QA, 'QA Tester', { lead: true, holder: 'quill' });
  const vaultLead = position(VAULT, 'Keeper', { lead: true });
  const chart: Chart = {
    pods: [pod(QA, 'qa', { parent: PRODUCT }), pod(PRODUCT, 'product', { liveTasks: 1 }), pod(FRONTEND, 'frontend', { parent: PRODUCT, liveTasks: 4 }), pod(VAULT, 'vault', { visibility: 'private', parentHidden: true })],
    positions: [fe2, pm, qaLead, fe1, feLead, vaultLead],
  };
  return { chart, pm, feLead, fe1, fe2, qaLead, vaultLead };
}

const self = (memberId: string, over: Partial<ChartSelf> = {}): ChartSelf => ({ memberId, admin: false, memberOf: new Set([PRODUCT, FRONTEND, QA, VAULT]), ...over });

beforeEach(() => {
  resetChartStore();
});

describe('what the chart says', () => {
  it('is an outline: roots by name, each followed by the pods under it, and a pod under a hidden one is a root', () => {
    const { chart } = aChart();
    expect(chartOutline(chart).map((r) => `${'  '.repeat(r.depth)}${r.pod.name}`)).toEqual(['product', '  frontend', '  qa', 'vault']);
    expect(chartOutline(chart).find((r) => r.pod.name === 'product')?.under).toBe(2);
  });

  it('folds a pod: it keeps its own row and hides what is under it', () => {
    const { chart } = aChart();
    expect(chartOutline(chart, new Set([PRODUCT])).map((r) => r.pod.name)).toEqual(['product', 'vault']);
  });

  it('a pod under one the reader cannot see is drawn as a root, but is not top-level', () => {
    const { chart } = aChart();
    const named = (name: string) => chart.pods.find((p) => p.name === name)!;
    expect(isTopLevel(named('product'))).toBe(true);
    expect(isTopLevel(named('frontend'))).toBe(false);
    expect(isTopLevel(named('vault'))).toBe(false);
  });

  it('counts different people and agents, and what stands open', () => {
    const { chart } = aChart();
    expect(countHolders(chart.positions, members)).toEqual({ people: 2, agents: 2, open: 2 });
    expect(holdersLine({ people: 1, agents: 1, open: 1 })).toBe('1 person · 1 agent · 1 open');
    expect(holdersLine({ people: 2, agents: 0, open: 0 })).toBe('2 people · 0 agents');
    expect(chartLine(chart, members)).toBe('2 people · 2 agents · 4 pods');
    // A member in two pods is one.
    expect(countHolders([{ holder: 'ana' }, { holder: 'ana' }], members).people).toBe(1);
    // A holder the roster does not know yet reads as a person.
    expect(holderKind({ holder: 'stranger' }, members)).toBe('person');
    expect(liveTasksLine({ liveTasks: 0 })).toBe('No live tasks');
    expect(liveTasksLine({ liveTasks: 1 })).toBe('1 live task');
    expect(liveTasksLine({ liveTasks: 4 })).toBe('4 live tasks');
  });

  it('names the holders the roster does not know, for the roster to be read again', () => {
    const { chart } = aChart();
    expect(unknownHolders(chart, members)).toBe('');
    // An agent made after the roster was read, then seated twice: asked for once, and the open positions never.
    const seated = { positions: [...chart.positions, { holder: 'newer' }, { holder: 'new' }, { holder: 'new' }, { holder: undefined }] };
    expect(unknownHolders(seated, members)).toBe('new,newer');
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
    const { fe1 } = aChart();
    const task = (id: string, status: Task['status'], positionId?: string): Task => ({ id, spaceId: FRONTEND, title: id, status, waitsOn: [], outputs: [], createdBy: BY, createdAt: AT, ...(positionId ? { position: positionId } : {}) });
    const tasks = [task('open', 'open', fe1.id), task('done', 'done', fe1.id), task('other', 'in_progress', 'someone-else'), task('blocked', 'blocked', fe1.id), task('doing', 'in_progress', fe1.id), task('none', 'open')];
    expect(positionTasks(tasks, fe1.id).map((t) => t.id)).toEqual(['doing', 'blocked', 'open']);
  });
});

describe('who is offered the changes', () => {
  it('an admin, or the person who leads the pod or one above it', () => {
    const { chart } = aChart();
    const named = (name: string) => chart.pods.find((p) => p.name === name)!;
    // ana leads product, which is above frontend and qa.
    expect(leadsPodOrAbove(chart, FRONTEND, 'ana')).toBe(true);
    expect(leadsPodOrAbove(chart, FRONTEND, 'bo')).toBe(true);
    // It never reaches up, or across.
    expect(leadsPodOrAbove(chart, PRODUCT, 'bo')).toBe(false);
    expect(leadsPodOrAbove(chart, QA, 'bo')).toBe(false);
    expect(canChangePod(chart, named('qa'), self('bo'))).toBe(false);
    expect(canChangePod(chart, named('frontend'), self('bo'))).toBe(true);
    expect(canChangePod(chart, named('qa'), self('cy', { admin: true }))).toBe(true);
    expect(canChangePod(chart, named('qa'), self('cy'))).toBe(false);
  });

  it('only to a member of the pod’s space, and never for an archived pod', () => {
    const { chart } = aChart();
    const frontend = chart.pods.find((p) => p.name === 'frontend')!;
    // Changing a pod is an act in its space: an admin who is not in it joins first.
    expect(canChangePod(chart, frontend, self('cy', { admin: true, memberOf: new Set([PRODUCT]) }))).toBe(false);
    expect(canChangePod(chart, { ...frontend, archived: true }, self('cy', { admin: true }))).toBe(false);
    expect(canChangePod(chart, frontend, { memberId: undefined, admin: false, memberOf: new Set([FRONTEND]) })).toBe(false);
  });

  it('offers as holder a person or a team agent, never a personal agent or someone who has left', () => {
    expect(canHoldPosition(members.get('ana')!)).toBe(true);
    expect(canHoldPosition(members.get('pixel')!)).toBe(true);
    expect(canHoldPosition(members.get('echo')!)).toBe(false);
    expect(canHoldPosition(members.get('gone')!)).toBe(false);
    expect(canHoldPosition(members.get('jev')!)).toBe(false);
  });

  it('leaves out the holder and anyone who already holds another position in the pod', () => {
    const { chart, fe1, fe2 } = aChart();
    // Open seat in frontend: bo leads it and pixel holds the other engineer's position.
    expect(holderCandidates(chart, fe2, members.values()).map((m) => m.id)).toEqual(['ana', 'cy', 'quill']);
    // Changing who holds pixel's position: pixel is who has it, bo is elsewhere in the pod.
    expect(holderCandidates(chart, fe1, members.values()).map((m) => m.id)).toEqual(['ana', 'cy', 'quill']);
  });

  it('offers only people for the lead of a top-level pod, which also cannot stand open', () => {
    const { chart, pm, qaLead, vaultLead } = aChart();
    expect(holderCandidates(chart, pm, members.values()).map((m) => m.id)).toEqual(['bo', 'cy']);
    expect(canEmptyPosition(chart, pm)).toBe(false);
    // A pod under another may be led by an agent, or stand open.
    expect(holderCandidates(chart, qaLead, members.values()).map((m) => m.id)).toEqual(['ana', 'bo', 'cy', 'pixel']);
    expect(canEmptyPosition(chart, qaLead)).toBe(true);
    // So may one under a pod this reader cannot see: it is not top-level.
    expect(holderCandidates(chart, vaultLead, members.values()).some((m) => m.kind === 'agent')).toBe(true);
    // Nothing to empty in a position no one holds.
    expect(canEmptyPosition(chart, vaultLead)).toBe(false);
  });

  it('makes each change one change in a batch of one', () => {
    expect(fillPosition('p1', 'bo')).toEqual([{ op: 'update_position', position: 'p1', holder: 'bo' }]);
    expect(emptyPosition('p1')).toEqual([{ op: 'update_position', position: 'p1', holder: null }]);
    expect(renamePosition('p1', '  Staff Engineer ')).toEqual([{ op: 'update_position', position: 'p1', title: 'Staff Engineer' }]);
    expect(addPosition(FRONTEND, ' Designer ')).toEqual([{ op: 'create_position', pod: FRONTEND, title: 'Designer' }]);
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
    const client = fakeClient({ applyChart: vi.fn().mockResolvedValue({ chart: after, created: { pods: {}, positions: {} } }), getChart: vi.fn().mockResolvedValue(after) });
    noteChart(ORG, chart);
    await applyChart(client, ORG, fillPosition(fe2.id, 'cy'));
    expect(client.applyChart).toHaveBeenCalledWith([{ op: 'update_position', position: fe2.id, holder: 'cy' }], undefined);
  });

  it('throws a refusal as Harbor worded it', async () => {
    const client = fakeClient({ applyChart: vi.fn().mockRejectedValue(new Error('only an admin, or the person who leads qa or a pod above it, can change it')) });
    await expect(applyChart(client, ORG, addPosition(QA, 'Tester'))).rejects.toThrow('only an admin, or the person who leads qa or a pod above it, can change it');
  });
});

describe('a proposal', () => {
  const proposal = (over: Partial<ChartProposal> = {}): ChartProposal => ({
    id: '01HPROPOSAL000000000000001', spaceId: FRONTEND, messageId: '01HMSG00000000000000000001',
    ops: [{ op: 'create_position', pod: QA, title: 'Release Tester', holder: 'cy' }], state: 'open', by: { memberId: 'bo', actingMode: 'direct' }, at: AT, ...over,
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
    const client = { getChart: vi.fn(), applyChart: vi.fn().mockResolvedValue({ chart, created: { pods: {}, positions: {} } }), dismissChartProposal: vi.fn() } as unknown as Parameters<typeof applyProposal>[0] & { applyChart: ReturnType<typeof vi.fn> };
    const open = proposal();
    await applyProposal(client, ORG, open);
    expect(client.applyChart).toHaveBeenCalledWith(open.ops, { spaceId: FRONTEND, id: open.id });
  });

  it('is dismissed, and answered as it stands when someone decided it first', async () => {
    const applied = proposal({ state: 'applied', decidedBy: BY, decidedAt: '2026-12-01T11:00:00.000Z' });
    const client = { getChart: vi.fn(), applyChart: vi.fn(), dismissChartProposal: vi.fn().mockResolvedValue(applied) } as unknown as Parameters<typeof dismissProposal>[0] & { dismissChartProposal: ReturnType<typeof vi.fn> };
    await expect(dismissProposal(client, ORG, proposal())).resolves.toBe(applied);
    expect(client.dismissChartProposal).toHaveBeenCalledWith(FRONTEND, '01HPROPOSAL000000000000001');
  });

  it('says its changes in plain words, naming what the chart has and what the batch makes', () => {
    const { chart, fe2 } = aChart();
    const nameOf = (id: string) => members.get(id)?.displayName ?? 'Unknown member';
    expect(
      describeOps(
        [
          { op: 'create_position', pod: QA, title: 'Release Tester', holder: 'cy' },
          { op: 'update_position', position: fe2.id, holder: 'ana' },
          { op: 'create_pod', ref: 'new:design', name: 'design', parent: PRODUCT, lead: { title: 'Design Lead' } },
          { op: 'create_position', pod: 'new:design', title: 'Designer', count: 2 },
          { op: 'update_pod', pod: FRONTEND, name: 'web', parent: null },
          { op: 'update_position', position: fe2.id, title: 'Web Engineer', holder: null },
          { op: 'remove_position', position: fe2.id },
          { op: 'remove_pod', pod: QA },
          { op: 'update_position', position: '01HPOSHIDDEN00000000000000', lead: true },
        ],
        chart,
        nameOf,
      ),
    ).toEqual([
      { text: 'New position in #qa: Release Tester', detail: 'Held by Cy' },
      { text: 'Change Frontend Engineer: give it to Ana' },
      { text: 'New pod #design under #product', detail: 'Lead: Design Lead, open' },
      { text: '2 new positions in #design: Designer', detail: 'All open' },
      { text: 'Change #frontend: rename it #web, make it top-level' },
      { text: 'Change Frontend Engineer: rename it Web Engineer, empty it' },
      // A later change names it by what an earlier one called it.
      { text: 'Remove the position Web Engineer' },
      { text: 'Take #qa off the chart', detail: 'Its space stays as it is.' },
      // One this reader cannot see is never its id.
      { text: 'Change a position: make it its pod’s lead' },
    ]);
  });

  it('names what the batch itself made: a new pod, and its lead, by their refs', () => {
    const { chart, fe1 } = aChart();
    const nameOf = (id: string) => members.get(id)?.displayName ?? 'Unknown member';
    expect(
      describeOps(
        [
          { op: 'create_pod', ref: 'new:design', name: 'design', parent: PRODUCT, lead: { ref: 'new:lead', title: 'Design Lead' } },
          // An existing position moves in as the lead, and the lead the pod was made with goes.
          { op: 'update_position', position: fe1.id, pod: 'new:design', lead: true },
          { op: 'remove_position', position: 'new:lead' },
          { op: 'update_pod', pod: 'new:design', purpose: 'How the product looks.' },
          { op: 'remove_pod', pod: 'new:design' },
        ],
        chart,
        nameOf,
      ),
    ).toEqual([
      { text: 'New pod #design under #product', detail: 'Lead: Design Lead, open' },
      { text: 'Change Frontend Engineer: move it to #design, make it its pod’s lead' },
      { text: 'Remove the position Design Lead' },
      { text: 'Change #design: say what it is for', detail: 'How the product looks.' },
      { text: 'Take #design off the chart', detail: 'Its space stays as it is.' },
    ]);
  });

  it('puts the startup template into words without an id in sight', () => {
    const lines = describeOps(chartTemplate('startup', 'ana'), { pods: [], positions: [] }, (id) => members.get(id)?.displayName ?? 'Unknown member');
    expect(lines[0]).toEqual({ text: 'New pod #product', detail: 'Lead: Product Manager, held by Ana' });
    expect(lines[1]).toEqual({ text: 'New pod #frontend under #product', detail: 'Lead: Frontend Lead, open' });
    expect(lines.some((l) => /new:|01H/.test(`${l.text} ${l.detail ?? ''}`))).toBe(false);
  });
});
