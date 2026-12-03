import { z } from 'zod';
import { ActingMode, CHART_OPS_MAX, ChartOp, type Chart, type ChartRef, type Position, type Team } from './core.js';
import { MemberId, MessageId, SpaceId, Ulid } from './ids.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat; one
// tree of positions with named teams since 2026-12-02): what a
// member sends to change it or to propose a change, the questions Harbor and
// the app both ask of it, answered here so the two sides cannot disagree, and
// the templates a chart can start from.
//
// Autonomous spaces (2026-12-02, Arjun: "autonomous channels"; spec §5
// Autonomous spaces) live beside it: a space with a DRI, the agent that runs
// it, and a charter, the file at CHARTER_PATH. A named team's channel is a
// space, autonomous by default (2026-12-02, Arjun: "a named team could
// default to a separate channel"), and its DRI is the channel's setting,
// not the team's.

// --- autonomous spaces ----------------------------------------------------------

/** Where a space's charter is: what the space is for and how it runs, read by every agent asked for something there. */
export const CHARTER_PATH = 'CHARTER.md';

/** The charter written when an autonomous space is made, at most this long. */
export const CHARTER_MAX = 20_000;

/**
 * Make a space autonomous with `dri` as its DRI, change its DRI, or (`dri:
 * null`) make it a regular space again. `charter` writes CHARTER.md when the
 * space has none yet; a charter already there is edited as any file.
 */
export const SetAutonomy = z.object({
  dri: MemberId.nullable(),
  charter: z.string().trim().min(1).max(CHARTER_MAX).optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
});
export type SetAutonomy = z.infer<typeof SetAutonomy>;

// --- what a member sends --------------------------------------------------------

/**
 * A batch of chart changes to apply now, all or none. `proposal` names the
 * proposal these came from, which is then marked applied; the changes sent
 * are what is applied, so a person may adjust a proposal before applying it.
 */
export const ApplyChart = z.object({
  ops: z.array(ChartOp).min(1).max(CHART_OPS_MAX),
  proposal: z.object({ spaceId: SpaceId, id: Ulid }).optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
});
export type ApplyChart = z.infer<typeof ApplyChart>;

export const ChartTemplateId = z.enum(['startup']);
export type ChartTemplateId = z.infer<typeof ChartTemplateId>;

/**
 * Chart changes for a person to apply: `ops`, or a `template` with `leads`,
 * the person who holds each root position in it. `threadRoot` puts
 * the proposal's card in a thread that already exists.
 */
export const ProposeChart = z
  .object({
    ops: z.array(ChartOp).min(1).max(CHART_OPS_MAX).optional(),
    template: ChartTemplateId.optional(),
    leads: MemberId.optional(),
    note: z.string().trim().min(1).max(2_000).optional(),
    threadRoot: MessageId.optional(),
    actingMode: ActingMode,
    agentName: z.string().max(64).optional(),
  })
  .refine((v) => (v.ops === undefined) !== (v.template === undefined), 'pass ops or a template, not both')
  .refine((v) => v.template === undefined || v.leads !== undefined, 'a template needs leads: the person who holds its root positions');
export type ProposeChart = z.infer<typeof ProposeChart>;

// --- the questions --------------------------------------------------------------

/**
 * Whom a position reports to: stored since 2026-12-02. `hidden` is a
 * manager this reader cannot see; `undefined` is a root, who reports to no
 * one.
 */
export function reportsTo(chart: Pick<Chart, 'positions'>, position: Position): { position: Position } | { hidden: true } | undefined {
  if (position.reportsToHidden) return { hidden: true };
  if (!position.reportsTo) return undefined;
  const above = chart.positions.find((p) => p.id === position.reportsTo);
  return above ? { position: above } : { hidden: true };
}

/** The positions that report to this one, in the order they were made. */
export function directReports(chart: Pick<Chart, 'positions'>, positionId: string): Position[] {
  return chart.positions.filter((p) => p.reportsTo === positionId).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The positions a reader sees at the top: roots, and those whose manager they cannot see. */
export function rootPositions(chart: Pick<Chart, 'positions'>): Position[] {
  const seen = new Set(chart.positions.map((p) => p.id));
  return chart.positions.filter((p) => !p.reportsTo || !seen.has(p.reportsTo)).sort((a, b) => (a.id < b.id ? -1 : 1));
}

/** The named team a position heads, if any. */
export function teamHeadedBy(chart: Pick<Chart, 'teams'>, positionId: string): Team | undefined {
  return chart.teams.find((t) => t.headId === positionId);
}

/** The positions above this one, nearest first, as far as the reader can see. */
export function positionsAbove(chart: Pick<Chart, 'positions'>, positionId: string): Position[] {
  const byId = new Map(chart.positions.map((p) => [p.id, p]));
  const out: Position[] = [];
  let at = byId.get(positionId)?.reportsTo;
  for (let depth = 0; at !== undefined && depth < 200; depth++) {
    const p = byId.get(at);
    if (!p) break;
    out.push(p);
    at = p.reportsTo;
  }
  return out;
}

/** The nearest named team at or above a position, as far as the reader can see; undefined in the default team. */
export function teamOf(chart: Pick<Chart, 'positions' | 'teams'>, positionId: string): Team | undefined {
  const own = teamHeadedBy(chart, positionId);
  if (own) return own;
  for (const p of positionsAbove(chart, positionId)) {
    const t = teamHeadedBy(chart, p.id);
    if (t) return t;
  }
  return undefined;
}

/** Every position in a named team: its head and everything under it down to the next named team (whose head is in that team, not this one). */
export function positionsInTeam(chart: Pick<Chart, 'positions' | 'teams'>, teamId: string): Position[] {
  const team = chart.teams.find((t) => t.id === teamId);
  if (!team) return [];
  const out: Position[] = [];
  const walk = (id: string, top: boolean): void => {
    const p = chart.positions.find((x) => x.id === id);
    if (!p) return;
    if (!top && teamHeadedBy(chart, id)) return;
    out.push(p);
    for (const r of directReports(chart, id)) walk(r.id, false);
  };
  walk(team.headId, true);
  return out;
}

/** The named teams directly under a team: the nearest ones in its subtree. */
export function teamsUnder(chart: Pick<Chart, 'positions' | 'teams'>, teamId: string): Team[] {
  const team = chart.teams.find((t) => t.id === teamId);
  if (!team) return [];
  return chart.teams.filter((t) => t.id !== teamId && teamOf(chart, chart.positions.find((p) => p.id === t.headId)?.reportsTo ?? '')?.id === teamId);
}

/**
 * What a batch of changes adds up to, for a line of text: how many
 * positions and teams it makes, changes and removes. What a batch makes and
 * then removes was never there, so neither is counted.
 */
export function summarizeChartOps(ops: readonly ChartOp[]): { positions: number; teams: number; changes: number; removals: number } {
  const undone = new Set<string>();
  for (const op of ops) {
    if (op.op === 'remove_position' && op.position.startsWith('new:')) undone.add(op.position);
    if (op.op === 'unname_team' && op.team.startsWith('new:')) undone.add(op.team);
  }
  const gone = (ref: string | undefined): boolean => ref !== undefined && undone.has(ref);
  const out = { positions: 0, teams: 0, changes: 0, removals: 0 };
  for (const op of ops) {
    if (op.op === 'create_position') {
      if (!gone(op.ref)) out.positions += op.count ?? 1;
    } else if (op.op === 'name_team') {
      if (!gone(op.ref) && !gone(op.position)) out.teams += 1;
    } else if (op.op === 'update_position') {
      if (!gone(op.position)) out.changes += 1;
    } else if (op.op === 'update_team') {
      if (!gone(op.team)) out.changes += 1;
    } else if (op.op === 'remove_position') {
      if (!gone(op.position)) out.removals += 1;
    } else if (!gone(op.team)) out.removals += 1;
  }
  return out;
}

/** The same in words: "7 positions, 2 teams and 1 change". */
export function describeChartOps(ops: readonly ChartOp[]): string {
  const n = summarizeChartOps(ops);
  const parts = [
    ...(n.positions > 0 ? [`${n.positions} ${n.positions === 1 ? 'position' : 'positions'}`] : []),
    ...(n.teams > 0 ? [`${n.teams} ${n.teams === 1 ? 'team' : 'teams'}`] : []),
    ...(n.changes > 0 ? [`${n.changes} ${n.changes === 1 ? 'change' : 'changes'}`] : []),
    ...(n.removals > 0 ? [`${n.removals} ${n.removals === 1 ? 'removal' : 'removals'}`] : []),
  ];
  if (parts.length <= 1) return parts[0] ?? 'no changes';
  return `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

// --- templates ------------------------------------------------------------------

/** A chart to start from. Its changes are worked out for a person (`chartTemplate`), since a top-level lead is a person. */
export interface ChartTemplateInfo {
  id: ChartTemplateId;
  name: string;
  description: string;
}

export const CHART_TEMPLATES: readonly ChartTemplateInfo[] = [
  {
    id: 'startup',
    name: 'Startup',
    description: 'Product with frontend, backend and QA teams, marketing, and sales with a team of SDRs. You hold the three top positions; every other position is open for a person or an agent.',
  },
];

const HOW_WE_WORK = [
  '## How we work',
  '',
  '- Work is tasks in this space. Start from your own list, and take an open task when you have none.',
  '- Keep a task\'s status true: in progress when you start, blocked with the reason when you cannot go on, done with what came of it.',
  '- Hand a task on with a note: what is done, what is left, and where the outputs are.',
  '- When you are blocked, say so on the task and mention whoever holds the position you report to.',
  '- Ask before anything leaves the company: an email, a post, a message to a client.',
].join('\n');

function manual(title: string, owns: readonly string[], more: readonly string[] = []): { path: string; content: string } {
  const slug = title.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const content = [`# ${title}`, '', '## What this job owns', '', ...owns.map((line) => `- ${line}`), '', ...(more.length > 0 ? [...more, ''] : []), HOW_WE_WORK, ''].join('\n');
  return { path: `manuals/${slug}.md`, content };
}

/**
 * A startup: product (with frontend, backend and AI, and QA under it),
 * marketing, and sales (with its SDRs), as positions and the teams named on
 * them (2026-12-02). `leads` holds the three root positions; every other
 * position is left open. Each team gets its own autonomous channel.
 */
function startup(leads: string): ChartOp[] {
  const ref = (name: string): ChartRef => `new:${name}`;
  const team = (head: string, name: string, purpose: string): ChartOp => ({ op: 'name_team', position: ref(head), ref: ref(`team-${name}`), name, purpose, visibility: 'open' });
  return [
    { op: 'create_position', ref: ref('pm'), title: 'Product Manager', holder: leads, manual: manual('Product Manager', ['What gets built next, and why.', 'Splitting work that spans frontend, backend and QA into a task for each team, and saying which waits on which.', 'Reviewing the whole before it ships.', 'Answering what the teams below cannot settle between themselves.']) },
    team('pm', 'product', 'What we build and in what order. Work that spans the teams below starts here.'),
    { op: 'create_position', ref: ref('fe'), title: 'Frontend Lead', reportsTo: ref('pm'), manual: manual('Frontend Lead', ['The frontend as a whole: what is in progress, what is stuck, and what ships.', 'Giving this team\'s open tasks to its engineers, and reviewing their work.', 'Agreeing the API with the backend team before either side builds.']) },
    team('fe', 'frontend', 'The product people see and use.'),
    { op: 'create_position', title: 'Frontend Engineer', reportsTo: ref('fe'), count: 2, manual: manual('Frontend Engineer', ['Building and fixing the screens and flows of the product.', 'A pull request for every change, with what you checked.']) },
    { op: 'create_position', ref: ref('be'), title: 'Backend Lead', reportsTo: ref('pm'), manual: manual('Backend Lead', ['The backend as a whole: what is in progress, what is stuck, and what ships.', 'Giving this team\'s open tasks to its engineers, and reviewing their work.', 'The shape of the API, agreed with the frontend team.']) },
    team('be', 'backend-ai', 'The API, the data, and the AI behind the product.'),
    { op: 'create_position', title: 'Backend Engineer', reportsTo: ref('be'), manual: manual('Backend Engineer', ['The API, the data model and client integrations.', 'A pull request for every change, with a test.']) },
    { op: 'create_position', title: 'AI Engineer', reportsTo: ref('be'), manual: manual('AI Engineer', ['The models, prompts and evaluations behind the product\'s AI features.', 'An evaluation for every change to what a model is asked or given.']) },
    { op: 'create_position', ref: ref('qa'), title: 'QA Tester', reportsTo: ref('pm'), manual: manual('QA Tester', ['Reviewing work the other teams send for review, against what the task said done looks like.', 'Sending a task back with what failed and how to see it.', 'A note of what you checked on every task you approve.']) },
    team('qa', 'qa', 'Checking that what ships works.'),
    { op: 'create_position', ref: ref('mkt'), title: 'Head of Marketing', holder: leads, manual: manual('Head of Marketing', ['What we say, to whom, and how often.', 'Reviewing everything before it is published.']) },
    team('mkt', 'marketing', 'What we say about the product, and where.'),
    { op: 'create_position', title: 'Content Creator', reportsTo: ref('mkt'), manual: manual('Content Creator', ['Posts for LinkedIn and other channels, two or three a week.', 'A draft as a file in this space for every post, sent for review before anything is published.']) },
    { op: 'create_position', title: 'Collateral Writer', reportsTo: ref('mkt'), manual: manual('Collateral Writer', ['One-pagers, decks and documents the sales team sends.', 'A draft as a file in this space, sent for review before it is used.']) },
    { op: 'create_position', ref: ref('sales'), title: 'Head of Sales', holder: leads, manual: manual('Head of Sales', ['The pipeline: who we are talking to and where each conversation stands.', 'The long conversations with customers and prospects.', 'What a customer asks for, opened as a task in the product team.']) },
    team('sales', 'sales', 'Finding customers and keeping them.'),
    { op: 'create_position', ref: ref('sdr-lead'), title: 'SDR Lead', reportsTo: ref('sales'), manual: manual('SDR Lead', ['The outreach as a whole: which lists, which messages, and what came back.', 'Giving this team\'s open tasks to its SDRs.']) },
    team('sdr-lead', 'sdrs', 'First contact with prospects.'),
    { op: 'create_position', title: 'SDR', reportsTo: ref('sdr-lead'), count: 2, manual: manual('SDR', ['Reaching out to the prospects on your list, and following up.', 'A draft of every message as a file or in the task\'s thread, approved before it is sent.', 'Passing a prospect who replies to the Head of Sales, with the conversation so far.']) },
  ];
}

/** A template's changes, with `leads` holding its top-level lead positions. */
export function chartTemplate(id: ChartTemplateId, leads: string): ChartOp[] {
  switch (id) {
    case 'startup':
      return startup(leads);
  }
}
