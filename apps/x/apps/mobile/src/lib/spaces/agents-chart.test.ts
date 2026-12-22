import { describe, expect, it } from 'vitest';
import type { Member, Space } from '@rowboat/spaces-protocol';
import { agentsChart } from '@x/spaces-client/dist/agents-chart.js';

import { agentMenuItems, alsoInLine, canOpenAgent, homeOf, podAgentLine, readLayout, reportsToLine, shownAgents, stackTree, MAX_INDENT } from './agents-chart';

// The phone's Agents chart and menus (2026-12-22, #1779, #1784): the desktop's model, stacked one box wide.

const space = (id: string, extra: Partial<Space> = {}): Space => ({
  id, name: id, createdAt: '2026-12-19T00:00:00.000Z', kind: 'shared', visibility: 'private', archived: false, graph: false, isDefault: false, ...extra,
});
const agent = (id: string, extra: Partial<Member> = {}): Member => ({ id, displayName: id, role: 'member', kind: 'agent', ...extra });
const own = { agentKind: 'rowboat', agentConnection: 'builtin' } as const;


describe('the stacked chart', () => {
  const top = space('Top', { agentId: 'top-agent' });
  const mid = space('Mid', { agentId: 'mid-agent', reportsTo: { spaceId: 'Top' } });
  const low = space('Low', { agentId: 'low-agent', reportsTo: { spaceId: 'Mid' } });
  const side = space('Side', { agentId: 'side-agent', reportsTo: { spaceId: 'Top' } });
  const rosters = new Map<string, Member[]>([
    ['Top', [agent('top-agent', own), agent('mid-agent', own), agent('side-agent', own)]],
    ['Mid', [agent('mid-agent', own), agent('low-agent', own)]],
    ['Low', [agent('low-agent', own)]],
    ['Side', [agent('side-agent', own)]],
  ]);

  it('walks a line of reports top down, each box indented under the one it reports to', () => {
    const chart = agentsChart([top, mid, low, side], rosters, []);
    expect(stackTree(chart.trees[0]!).map(({ pod, depth }) => [pod.space.name, depth])).toEqual([['Top', 0], ['Mid', 1], ['Low', 2], ['Side', 1]]);
    expect(reportsToLine(chart.trees[0]!.children[0]!.reportsTo)).toBe('Reports to top-agent');
  });

  it('stops indenting past a few levels, so a deep line still fits the phone', () => {
    const deep = Array.from({ length: 6 }, (_, i) => space(`s${i}`, { agentId: `a${i}`, ...(i > 0 ? { reportsTo: { spaceId: `s${i - 1}` } } : {}) }));
    const deepRosters = new Map(deep.map((s, i) => [s.id, [agent(`a${i}`, own), ...(i < 5 ? [agent(`a${i + 1}`, own)] : [])]]));
    const rows = stackTree(agentsChart(deep, deepRosters, []).trees[0]!);
    expect(rows.map((r) => r.depth)).toEqual([0, 1, 2, MAX_INDENT, MAX_INDENT, MAX_INDENT]);
  });

  it('says when the space reported to is not one of yours', () => {
    expect(reportsToLine({ hidden: true })).toBe('Reports to a space you’re not in');
    expect(reportsToLine(undefined)).toBeNull();
  });
});

describe('a box', () => {
  it('shows six agents until opened, or all seven rather than hide one', () => {
    const pod = (n: number) => ({ space: space('x'), agents: Array.from({ length: n }, (_, i) => ({ member: agent(`a${i}`), hears: [], alsoIn: [] })), children: [] });
    expect(shownAgents(pod(7), false)).toHaveLength(7);
    expect(shownAgents(pod(28), false)).toHaveLength(6);
    expect(shownAgents(pod(28), true)).toHaveLength(28);
  });

  it('says what each agent is there', () => {
    const s = space('Ops', { agentId: 'own', autonomous: true, dri: 'finn' });
    expect(podAgentLine({ member: agent('own', own), role: 'own', hears: [], alsoIn: [] }, s, 'Rowboat')).toBe('This space’s own agent');
    expect(podAgentLine({ member: agent('finn'), role: 'dri', hears: [], alsoIn: [] }, s, 'Codex')).toBe('Runs this space · Codex');
    expect(podAgentLine({ member: agent('v', own), from: null, hears: [], alsoIn: [] }, s, 'Rowboat')).toBe('From another space');
    expect(podAgentLine({ member: agent('p', { personal: true }), hears: [], alsoIn: [] }, s, 'Hermes')).toBe('Hermes · personal');
    expect(alsoInLine(['a', 'b', 'c', 'd'])).toBe('Also in a, b +2');
    expect(alsoInLine([])).toBeNull();
  });
});

describe('an agent’s menu', () => {
  const spaces = [space('eng', { agentId: 'eng-agent' })];
  const labels = (m: Member, canOpen: boolean) => agentMenuItems(m, 'me', homeOf(m, spaces), canOpen).map((i) => i.label);

  it('offers a DM, and settings and delete to its owner', () => {
    const mine = agent('mine', { ownerId: 'me' });
    expect(labels(mine, canOpenAgent(mine, 'me', false))).toEqual(['Message', 'Settings', 'Delete agent']);
  });

  it('asks a space’s own agent in its space, and never deletes it', () => {
    const engAgent = agent('eng-agent', own);
    expect(labels(engAgent, canOpenAgent(engAgent, 'me', true))).toEqual(['Ask it in #eng', 'Settings']);
    // Not in its space: nowhere to ask it.
    expect(labels(agent('far-agent', own), false)).toEqual([]);
  });

  it('shows someone else’s personal agent as only its owner’s, and an admin its settings', () => {
    const theirs = agent('theirs', { ownerId: 'ann', personal: true });
    const items = agentMenuItems(theirs, 'me', undefined, canOpenAgent(theirs, 'me', true));
    expect(items[0]).toEqual({ id: 'personal', label: 'Only its owner can message it', disabled: true });
    expect(items.map((i) => i.id)).toEqual(['personal', 'settings', 'delete']);
    expect(canOpenAgent(theirs, 'me', false)).toBe(false);
  });

  it('gives Ro, built in, no settings', () => {
    expect(canOpenAgent(agent('ro', { agentKind: 'ro', agentConnection: 'builtin' }), 'me', true)).toBe(false);
  });
});

describe('the layout', () => {
  it('opens on the chart unless the list was picked last', () => {
    expect(readLayout(undefined)).toBe('chart');
    expect(readLayout('list')).toBe('list');
    expect(readLayout('chart')).toBe('chart');
  });
});

