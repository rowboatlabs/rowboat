import { z } from 'zod';
import { ActingMode, CHART_OPS_MAX, ChartOp, type Chart, type ChartRef, type Pod, type Position } from './core.js';
import { MemberId, MessageId, SpaceId, Ulid } from './ids.js';

// The org chart (2026-12-01, "pods, org charts and tasks" in rowboat): what a
// member sends to change it or to propose a change, the questions Harbor and
// the app both ask of it, answered here so the two sides cannot disagree, and
// the templates a chart can start from.
//
// Autonomous spaces (2026-12-02, Arjun: "autonomous channels"; spec §5
// Autonomous spaces) live beside it: a space with a DRI, the agent that runs
// it, and a charter, the file at CHARTER_PATH. A pod's channel is a space,
// autonomous by default (2026-12-02, Arjun: "by default each pod is a
// separate autonomous channel, but the user can change that so pods share
// the same channel"), and its DRI is the channel's setting, not the pod's.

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
 * the person who holds each top-level lead position in it. `threadRoot` puts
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
  .refine((v) => v.template === undefined || v.leads !== undefined, 'a template needs leads: the person who holds its top-level lead positions');
export type ProposeChart = z.infer<typeof ProposeChart>;

// --- the questions --------------------------------------------------------------

/** A pod's positions, its lead first, then in the order they were made. */
export function positionsIn(chart: Pick<Chart, 'positions'>, podId: string): Position[] {
  return chart.positions.filter((p) => p.podId === podId).sort((a, b) => (a.lead === b.lead ? (a.id < b.id ? -1 : 1) : a.lead ? -1 : 1));
}

export function leadOf(chart: Pick<Chart, 'positions'>, podId: string): Position | undefined {
  return chart.positions.find((p) => p.podId === podId && p.lead);
}

/**
 * Who a position reports to. It is never stored: a position reports to its
 * pod's lead, and a lead to the lead of the pod above. `hidden` is a lead
 * whose pod is under one this reader cannot see; `undefined` is the lead of a
 * top-level pod, who reports to no one.
 */
export function reportsTo(chart: Chart, position: Position): { position: Position } | { hidden: true } | undefined {
  if (!position.lead) {
    const lead = leadOf(chart, position.podId);
    return lead ? { position: lead } : undefined;
  }
  const pod = chart.pods.find((p) => p.id === position.podId);
  if (!pod) return undefined;
  if (pod.parentHidden) return { hidden: true };
  if (!pod.parent) return undefined;
  const above = leadOf(chart, pod.parent);
  return above ? { position: above } : undefined;
}

/** The top-level pods a reader sees: those with no pod above them that the reader can see. */
export function rootPods(chart: Pick<Chart, 'pods'>): Pod[] {
  return chart.pods.filter((p) => !p.parent);
}

export function podsUnder(chart: Pick<Chart, 'pods'>, podId: string): Pod[] {
  return chart.pods.filter((p) => p.parent === podId);
}

/**
 * What a batch of changes adds up to, for a line of text: how many pods and
 * positions it makes, changes and removes. What a batch makes and then
 * removes was never there (a new pod's own lead, swapped for a position that
 * already exists), so neither the making nor the removing is counted.
 */
export function summarizeChartOps(ops: readonly ChartOp[]): { pods: number; positions: number; changes: number; removals: number } {
  const undone = new Set<string>();
  for (const op of ops) {
    if (op.op === 'remove_position' && op.position.startsWith('new:')) undone.add(op.position);
    if (op.op === 'remove_pod' && op.pod.startsWith('new:')) undone.add(op.pod);
  }
  const gone = (ref: string | undefined): boolean => ref !== undefined && undone.has(ref);
  const out = { pods: 0, positions: 0, changes: 0, removals: 0 };
  for (const op of ops) {
    if (op.op === 'create_pod' || op.op === 'adopt_space') {
      if (op.op === 'create_pod' && gone(op.ref)) continue;
      out.pods += 1;
      if (!gone(op.lead?.ref)) out.positions += 1; // its lead
    } else if (op.op === 'create_position') {
      if (!gone(op.ref) && !gone(op.pod)) out.positions += op.count ?? 1;
    } else if (op.op === 'update_pod') {
      if (!gone(op.pod)) out.changes += 1;
    } else if (op.op === 'update_position') {
      if (!gone(op.position)) out.changes += 1;
    } else if (op.op === 'remove_position') {
      if (!gone(op.position)) out.removals += 1;
    } else if (!gone(op.pod)) out.removals += 1;
  }
  return out;
}

/** The same in words: "2 pods, 7 positions and 1 change". */
export function describeChartOps(ops: readonly ChartOp[]): string {
  const n = summarizeChartOps(ops);
  const parts = [
    ...(n.pods > 0 ? [`${n.pods} ${n.pods === 1 ? 'pod' : 'pods'}`] : []),
    ...(n.positions > 0 ? [`${n.positions} ${n.positions === 1 ? 'position' : 'positions'}`] : []),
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
    description: 'Product with frontend, backend and QA pods, marketing, and sales with a pod of SDRs. You lead the three top-level pods; every other position is open for a person or an agent.',
  },
];

const HOW_WE_WORK = [
  '## How we work',
  '',
  '- Work is tasks in this space. Start from your own list, and take an open task when you have none.',
  '- Keep a task\'s status true: in progress when you start, blocked with the reason when you cannot go on, done with what came of it.',
  '- Hand a task on with a note: what is done, what is left, and where the outputs are.',
  '- When you are blocked, say so on the task and mention the position you report to.',
  '- Ask before anything leaves the company: an email, a post, a message to a client.',
].join('\n');

function manual(title: string, owns: readonly string[], more: readonly string[] = []): { path: string; content: string } {
  const slug = title.toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const content = [`# ${title}`, '', '## What this job owns', '', ...owns.map((line) => `- ${line}`), '', ...(more.length > 0 ? [...more, ''] : []), HOW_WE_WORK, ''].join('\n');
  return { path: `manuals/${slug}.md`, content };
}

/**
 * A startup: product (with frontend, backend and AI, and QA under it),
 * marketing, and sales (with its SDRs). `leads` holds the three top-level
 * lead positions; every other position is left open.
 */
function startup(leads: string): ChartOp[] {
  const ref = (name: string): ChartRef => `new:${name}`;
  return [
    {
      op: 'create_pod', ref: ref('product'), name: 'product', visibility: 'open',
      purpose: 'What we build and in what order. Work that spans the pods below starts here.',
      lead: { title: 'Product Manager', holder: leads, manual: manual('Product Manager', ['What gets built next, and why.', 'Splitting work that spans frontend, backend and QA into a task for each pod, and saying which waits on which.', 'Reviewing the whole before it ships.', 'Answering what the pods below cannot settle between themselves.']) },
    },
    {
      op: 'create_pod', ref: ref('frontend'), name: 'frontend', visibility: 'open', parent: ref('product'),
      purpose: 'The product people see and use.',
      lead: { title: 'Frontend Lead', manual: manual('Frontend Lead', ['The frontend as a whole: what is in progress, what is stuck, and what ships.', 'Giving this pod\'s open tasks to its engineers, and reviewing their work.', 'Agreeing the API with the backend pod before either side builds.']) },
    },
    { op: 'create_position', pod: ref('frontend'), title: 'Frontend Engineer', count: 2, manual: manual('Frontend Engineer', ['Building and fixing the screens and flows of the product.', 'A pull request for every change, with what you checked.']) },
    {
      op: 'create_pod', ref: ref('backend'), name: 'backend-ai', visibility: 'open', parent: ref('product'),
      purpose: 'The API, the data, and the AI behind the product.',
      lead: { title: 'Backend Lead', manual: manual('Backend Lead', ['The backend as a whole: what is in progress, what is stuck, and what ships.', 'Giving this pod\'s open tasks to its engineers, and reviewing their work.', 'The shape of the API, agreed with the frontend pod.']) },
    },
    { op: 'create_position', pod: ref('backend'), title: 'Backend Engineer', manual: manual('Backend Engineer', ['The API, the data model and client integrations.', 'A pull request for every change, with a test.']) },
    { op: 'create_position', pod: ref('backend'), title: 'AI Engineer', manual: manual('AI Engineer', ['The models, prompts and evaluations behind the product\'s AI features.', 'An evaluation for every change to what a model is asked or given.']) },
    {
      op: 'create_pod', ref: ref('qa'), name: 'qa', visibility: 'open', parent: ref('product'),
      purpose: 'Checking that what ships works.',
      lead: { title: 'QA Tester', manual: manual('QA Tester', ['Reviewing work the other pods send for review, against what the task said done looks like.', 'Sending a task back with what failed and how to see it.', 'A note of what you checked on every task you approve.']) },
    },
    {
      op: 'create_pod', ref: ref('marketing'), name: 'marketing', visibility: 'open',
      purpose: 'What we say about the product, and where.',
      lead: { title: 'Head of Marketing', holder: leads, manual: manual('Head of Marketing', ['What we say, to whom, and how often.', 'Reviewing everything before it is published.']) },
    },
    { op: 'create_position', pod: ref('marketing'), title: 'Content Creator', manual: manual('Content Creator', ['Posts for LinkedIn and other channels, two or three a week.', 'A draft as a file in this space for every post, sent for review before anything is published.']) },
    { op: 'create_position', pod: ref('marketing'), title: 'Collateral Writer', manual: manual('Collateral Writer', ['One-pagers, decks and documents the sales team sends.', 'A draft as a file in this space, sent for review before it is used.']) },
    {
      op: 'create_pod', ref: ref('sales'), name: 'sales', visibility: 'open',
      purpose: 'Finding customers and keeping them.',
      lead: { title: 'Head of Sales', holder: leads, manual: manual('Head of Sales', ['The pipeline: who we are talking to and where each conversation stands.', 'The long conversations with customers and prospects.', 'What a customer asks for, opened as a task in the product pod.']) },
    },
    {
      op: 'create_pod', ref: ref('sdrs'), name: 'sdrs', visibility: 'open', parent: ref('sales'),
      purpose: 'First contact with prospects.',
      lead: { title: 'SDR Lead', manual: manual('SDR Lead', ['The outreach as a whole: which lists, which messages, and what came back.', 'Giving this pod\'s open tasks to its SDRs.']) },
    },
    { op: 'create_position', pod: ref('sdrs'), title: 'SDR', count: 2, manual: manual('SDR', ['Reaching out to the prospects on your list, and following up.', 'A draft of every message as a file or in the task\'s thread, approved before it is sent.', 'Passing a prospect who replies to the Head of Sales, with the conversation so far.']) },
  ];
}

/** A template's changes, with `leads` holding its top-level lead positions. */
export function chartTemplate(id: ChartTemplateId, leads: string): ChartOp[] {
  switch (id) {
    case 'startup':
      return startup(leads);
  }
}
