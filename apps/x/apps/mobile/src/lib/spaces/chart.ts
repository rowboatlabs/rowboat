import { useSyncExternalStore } from 'react';
import {
  leadOf,
  podsUnder,
  positionsIn,
  rootPods,
  taskIsLive,
  type Chart,
  type ChartOp,
  type ChartProposal,
  type Member,
  type Pod,
  type Position,
  type Task,
  type TaskStatus,
} from '@rowboat/spaces-protocol';
import type { SpacesClient } from '@x/spaces-client';

// The org chart on the phone (2026-12-01, "pods, org charts and tasks";
// harbor spec §5 Pods and the org chart; the desktop's lib/spaces-chart.ts).
// One chart per org, as this member may see it: the chart screen, a
// position's screen, a task's position and a proposal's sheet read the same
// store.
//
// The chart is on no space's log, so there is nothing to fold: Harbor says
// only that it changed (`chart_changed`, to every member) and the app reads
// it again. A member's own chart also changes when they join or leave a
// pod's space (`space_added`, `space_removed`), and what a position is
// working on moves with its pod's tasks, so the screens read again for
// those too.
//
// Who a position reports to, a pod's lead, its positions in order and the
// pods under a pod are never worked out here: they are the protocol's
// `reportsTo`, `leadOf`, `positionsIn`, `rootPods` and `podsUnder`, the
// functions Harbor uses. What is here is what the phone draws from them, and
// the rules for what it offers, which follow Harbor's (CONTRACT.md, The org
// chart) so a menu that is shown is one Harbor accepts. Harbor still
// decides; a refusal is shown as it comes back.
//
// No React Native import in this file: its tests run in Node.

/** The chart routes of the shared client, which is all this file asks of one. */
type ChartClient = Pick<SpacesClient, 'getChart' | 'applyChart' | 'dismissChartProposal'>;
type Roster = ReadonlyMap<string, Pick<Member, 'kind'>>;

export interface ChartEntry {
  chart: Chart;
  loaded: boolean;
}

export const EMPTY_CHART: Chart = { pods: [], positions: [] };
const NONE: ChartEntry = { chart: EMPTY_CHART, loaded: false };

const entries = new Map<string, ChartEntry>();
const listeners = new Set<() => void>();
const inFlight = new Map<string, Promise<void>>();
/** Orgs whose chart moved while a read was in the air: that read may be older than the change. */
const stale = new Set<string>();

function emit(): void {
  for (const listener of listeners) listener();
}

/** The chart Harbor answered with: a read, or what `applyChart` returned. */
export function noteChart(org: string, chart: Chart): void {
  entries.set(org, { chart, loaded: true });
  emit();
}

/**
 * Read the chart. One request per org at a time: a second ask while one is
 * in the air waits for it and then reads once more, since the first may have
 * left before the change that prompted the second. A failure is thrown for
 * the screen to say.
 */
export function refreshChart(client: ChartClient, org: string): Promise<void> {
  const running = inFlight.get(org);
  if (running) {
    stale.add(org);
    return running;
  }
  const run = client
    .getChart()
    .then((chart) => noteChart(org, chart))
    .finally(() => {
      inFlight.delete(org);
      if (stale.delete(org)) void refreshChart(client, org).catch(() => {});
    });
  inFlight.set(org, run);
  return run;
}

/** The chart as Harbor last answered it. */
export function useChart(org: string | undefined): ChartEntry {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => (org ? entries.get(org) ?? NONE : NONE),
  );
}

/**
 * Apply a batch of changes, all or none. Harbor's answer carries the chart
 * afterwards, so the store has it before `chart_changed` arrives. A refusal
 * is thrown as Harbor worded it, for whoever asked to show.
 */
export async function applyChart(client: ChartClient, org: string, ops: ChartOp[], proposal?: { spaceId: string; id: string }): Promise<void> {
  const applied = await client.applyChart(ops, proposal);
  noteChart(org, applied.chart);
}

/** Forget everything: on sign-out, and in tests. */
export function resetChartStore(): void {
  entries.clear();
  inFlight.clear();
  stale.clear();
  proposals.clear();
  emit();
}

// --- what a chart says -----------------------------------------------------------------

export type HolderKind = 'person' | 'agent' | 'open';

/** Whether a position is held by a person, by an agent, or by no one. A holder the roster does not know yet reads as a person. */
export function holderKind(position: Pick<Position, 'holder'>, members: Roster): HolderKind {
  if (!position.holder) return 'open';
  return members.get(position.holder)?.kind === 'agent' ? 'agent' : 'person';
}

/**
 * The holders the roster does not know, as one string ('' when it knows them all): what a screen hands the roster
 * so that it is read again (2026-12-01). The chart can name a member made after the roster was read.
 */
export function unknownHolders(chart: { positions: readonly Pick<Position, 'holder'>[] }, members: Roster): string {
  const unknown = new Set<string>();
  for (const position of chart.positions) if (position.holder && !members.has(position.holder)) unknown.add(position.holder);
  return [...unknown].sort().join(',');
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** How many different people and agents hold the positions given, and how many stand open. A member in two pods is one. */
export function countHolders(positions: readonly Pick<Position, 'holder'>[], members: Roster): { people: number; agents: number; open: number } {
  const people = new Set<string>();
  const agents = new Set<string>();
  let open = 0;
  for (const position of positions) {
    const kind = holderKind(position, members);
    if (kind === 'open') open += 1;
    else (kind === 'agent' ? agents : people).add(position.holder!);
  }
  return { people: people.size, agents: agents.size, open };
}

/** A pod's own line: "3 people · 10 agents", with "2 open" when positions stand open. */
export function holdersLine(counts: { people: number; agents: number; open: number }): string {
  return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), ...(counts.open > 0 ? [`${counts.open} open`] : [])].join(' · ');
}

/** The screen's own line: "3 people · 10 agents · 8 pods". */
export function chartLine(chart: Chart, members: Roster): string {
  const counts = countHolders(chart.positions, members);
  return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), plural(chart.pods.length, 'pod', 'pods')].join(' · ');
}

/** "4 live tasks", for a pod's line. */
export function liveTasksLine(pod: Pick<Pod, 'liveTasks'>): string {
  return pod.liveTasks === 0 ? 'No live tasks' : plural(pod.liveTasks, 'live task', 'live tasks');
}

/** What a position's row says it is doing. The dot is a task status, or none for a position with nothing live. */
export interface PositionWork {
  status?: TaskStatus;
  text: string;
}

/**
 * What a position is working on, from what the chart read worked out: the
 * task in hand by its title, and "Idle" when nothing live follows it. An
 * open position's tasks wait for whoever holds it next.
 */
export function positionWork(position: Pick<Position, 'holder' | 'liveTasks' | 'current'>): PositionWork {
  const live = position.liveTasks;
  if (live === 0 || !position.current) return { text: position.holder ? 'Idle' : 'No tasks waiting' };
  if (!position.holder) return { status: 'open', text: `${plural(live, 'task', 'tasks')} waiting` };
  return { status: position.current.status, text: live > 1 ? `${position.current.title} and ${live - 1} more` : position.current.title };
}

/** Whose positions stand out: everyone's, or one kind with the other dimmed. An open position is never dimmed: it is what either could fill. */
export type ChartFilter = 'everyone' | 'people' | 'agents';

export function dimmed(filter: ChartFilter, kind: HolderKind): boolean {
  return (filter === 'people' && kind === 'agent') || (filter === 'agents' && kind === 'person');
}

/** A pod with nothing above it. One under a pod this reader cannot see is drawn as a root, but is not top-level. */
export function isTopLevel(pod: Pick<Pod, 'parent' | 'parentHidden'>): boolean {
  return pod.parent === undefined && pod.parentHidden !== true;
}

export interface OutlineRow {
  pod: Pod;
  depth: number;
  /** How many pods are directly under it. */
  under: number;
}

const byName = (a: Pick<Pod, 'name'>, b: Pick<Pod, 'name'>): number => a.name.localeCompare(b.name);

/**
 * The chart as an outline: the pods this reader sees with nothing above them
 * (the protocol's `rootPods`, which includes a pod under one they cannot
 * see), each followed by the pods under it (`podsUnder`), by name. A pod in
 * `collapsed` keeps its own row and hides everything under it.
 */
export function chartOutline(chart: Pick<Chart, 'pods'>, collapsed: ReadonlySet<string> = new Set()): OutlineRow[] {
  const rows: OutlineRow[] = [];
  const walk = (pods: Pod[], depth: number): void => {
    for (const pod of [...pods].sort(byName)) {
      const under = podsUnder(chart, pod.spaceId);
      rows.push({ pod, depth, under: under.length });
      // A chart is a forest, so the depth is bounded; the guard is for an answer that is not one.
      if (!collapsed.has(pod.spaceId) && depth < 50) walk(under, depth + 1);
    }
  };
  walk(rootPods(chart), 0);
  return rows;
}

/** The live tasks of a pod that follow a position, the ones being worked on first. */
export function positionTasks(tasks: readonly Task[], positionId: string): Task[] {
  const rank: Record<TaskStatus, number> = { in_progress: 0, in_review: 1, blocked: 2, open: 3, done: 9, cancelled: 9 };
  return tasks.filter((task) => task.position === positionId && taskIsLive(task.status)).sort((a, b) => rank[a.status] - rank[b.status]);
}

// --- who may change it, and what they are offered ---------------------------------------

export interface ChartSelf {
  memberId: string | undefined;
  /** An admin of the org. */
  admin: boolean;
  /** The spaces this member is in. */
  memberOf: ReadonlySet<string>;
}

/** Does this member lead the pod, or one above it? Harbor's `leadsOrAbove`, over the chart this reader sees. */
export function leadsPodOrAbove(chart: Chart, podId: string, memberId: string | undefined): boolean {
  if (!memberId) return false;
  let at: string | undefined = podId;
  for (let depth = 0; at !== undefined && depth < 100; depth++) {
    if (leadOf(chart, at)?.holder === memberId) return true;
    const here: string = at;
    at = chart.pods.find((p) => p.spaceId === here)?.parent;
  }
  return false;
}

/**
 * Whether the phone offers this member the changes to a pod: an admin, or
 * the person who leads it or a pod above it (harbor policy.ts
 * `canManagePod`), who is in the pod's space, since changing a pod is an act
 * in its space, and the pod is not archived, since an archived pod is not
 * changed.
 */
export function canChangePod(chart: Chart, pod: Pick<Pod, 'spaceId' | 'archived'>, self: ChartSelf): boolean {
  if (pod.archived || !self.memberOf.has(pod.spaceId)) return false;
  return self.admin || leadsPodOrAbove(chart, pod.spaceId, self.memberId);
}

/** Who may hold a position at all (harbor policy.ts `canHoldPosition`): a person or a team agent still in the org. A personal agent works for its owner alone. */
export function canHoldPosition(member: Pick<Member, 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind'>): boolean {
  if (member.deactivatedAt || member.removedAt) return false;
  // Jev stays on rosters and can be given nothing.
  if (member.agentKind === 'jev') return false;
  return !(member.kind === 'agent' && member.personal === true);
}

/**
 * The members a position can be given to, by name: whoever may hold one,
 * less its own holder, less anyone who already holds another position in
 * the pod (a member holds one position in a pod), and, for the lead of a
 * top-level pod, people only (nothing is above it to take what an agent
 * cannot settle).
 */
export function holderCandidates<M extends Pick<Member, 'id' | 'displayName' | 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind'>>(
  chart: Chart,
  position: Pick<Position, 'id' | 'podId' | 'lead' | 'holder'>,
  members: Iterable<M>,
): M[] {
  const pod = chart.pods.find((p) => p.spaceId === position.podId);
  const peopleOnly = position.lead && pod !== undefined && isTopLevel(pod);
  const taken = new Set(positionsIn(chart, position.podId).flatMap((p) => (p.holder && p.id !== position.id ? [p.holder] : [])));
  return [...members]
    .filter((m) => canHoldPosition(m) && m.id !== position.holder && !taken.has(m.id) && (!peopleOnly || m.kind !== 'agent'))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Whether a position can stand open: any but the lead of a top-level pod, which a person must hold. */
export function canEmptyPosition(chart: Chart, position: Pick<Position, 'podId' | 'lead' | 'holder'>): boolean {
  if (!position.holder) return false;
  const pod = chart.pods.find((p) => p.spaceId === position.podId);
  return !(position.lead && pod !== undefined && isTopLevel(pod));
}

// The four changes the phone makes, each one change in a batch of one. New
// pods, moves and removals are the desktop's.

export const fillPosition = (positionId: string, holder: string): ChartOp[] => [{ op: 'update_position', position: positionId, holder }];
export const emptyPosition = (positionId: string): ChartOp[] => [{ op: 'update_position', position: positionId, holder: null }];
export const renamePosition = (positionId: string, title: string): ChartOp[] => [{ op: 'update_position', position: positionId, title: title.trim() }];
export const addPosition = (podId: string, title: string): ChartOp[] => [{ op: 'create_position', pod: podId, title: title.trim() }];

// --- proposals ---------------------------------------------------------------------------

// A proposal rides on its card, a message; `chart_proposal` events carry
// each decision. The newer copy of each is kept here by id, so a card shows
// the proposal as it stands wherever it is drawn.
const proposals = new Map<string, ChartProposal>();
const proposalKey = (org: string, id: string): string => `${org}/${id}`;

/** A proposal's place in its life: an open one has none of its two ends yet. */
const decided = (proposal: ChartProposal): string => proposal.decidedAt ?? '';

/** The newer of two copies of one proposal: the one that was decided, or decided later. */
export function newerProposal(a: ChartProposal, b: ChartProposal): ChartProposal {
  return decided(b) > decided(a) ? b : a;
}

/** Fold proposals in: what a `chart_proposal` event carried, or what a decision answered. */
export function noteProposals(org: string, list: readonly ChartProposal[]): void {
  let changed = false;
  for (const proposal of list) {
    const key = proposalKey(org, proposal.id);
    const current = proposals.get(key);
    const next = current ? newerProposal(current, proposal) : proposal;
    if (next === current) continue;
    proposals.set(key, next);
    changed = true;
  }
  if (changed) emit();
}

/** A card's proposal as it stands: the store's copy when it is newer than the message's. */
export function useProposal(org: string, proposal: ChartProposal): ChartProposal {
  const known = useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => proposals.get(proposalKey(org, proposal.id)),
  );
  return known ? newerProposal(known, proposal) : proposal;
}

/** Apply a proposal as it was proposed: its own changes, and its id, so Harbor marks it applied in the same step. */
export async function applyProposal(client: ChartClient, org: string, proposal: Pick<ChartProposal, 'spaceId' | 'id' | 'ops'>): Promise<void> {
  await applyChart(client, org, proposal.ops, { spaceId: proposal.spaceId, id: proposal.id });
}

/** Dismiss an open proposal. One already decided is answered as it stands, which the card then shows. */
export async function dismissProposal(client: ChartClient, org: string, proposal: Pick<ChartProposal, 'spaceId' | 'id'>): Promise<ChartProposal> {
  const answered = await client.dismissChartProposal(proposal.spaceId, proposal.id);
  noteProposals(org, [answered]);
  return answered;
}

/** "Applied", "Dismissed", or nothing while it is open. */
export function proposalStateLabel(proposal: Pick<ChartProposal, 'state'>): string | null {
  return proposal.state === 'applied' ? 'Applied' : proposal.state === 'dismissed' ? 'Dismissed' : null;
}

export interface OpWords {
  /** What the change does, as a sentence without its full stop. */
  text: string;
  /** More about it, on a quieter line. */
  detail?: string;
}

/**
 * A batch of chart changes in plain words, one line each, in order. Names
 * come from the chart for what exists and from the batch itself for what it
 * makes (`new:<name>`); a pod or position this reader cannot see is "a pod"
 * or "a position", never its id.
 */
export function describeOps(ops: readonly ChartOp[], chart: Chart, nameOf: (memberId: string) => string): OpWords[] {
  const podNames = new Map(chart.pods.map((p) => [p.spaceId, p.name]));
  const positionTitles = new Map(chart.positions.map((p) => [p.id, p.title]));
  const pod = (ref: string): string => (podNames.has(ref) ? `#${podNames.get(ref)}` : 'a pod');
  const position = (ref: string): string => positionTitles.get(ref) ?? 'a position';
  const held = (holder: string | undefined): string => (holder ? `held by ${nameOf(holder)}` : 'open');
  const out: OpWords[] = [];
  for (const op of ops) {
    switch (op.op) {
      case 'create_pod': {
        podNames.set(op.ref, op.name);
        // A later change may name the new pod's lead by its own ref.
        if (op.lead?.ref) positionTitles.set(op.lead.ref, op.lead.title ?? 'Lead');
        const where = op.parent ? ` under ${pod(op.parent)}` : '';
        out.push({ text: `New ${op.visibility === 'private' ? 'private ' : ''}pod #${op.name}${where}`, detail: `Lead: ${op.lead?.title ?? 'Lead'}, ${held(op.lead?.holder)}` });
        break;
      }
      case 'adopt_space': {
        if (op.lead?.ref) positionTitles.set(op.lead.ref, op.lead.title ?? 'Lead');
        const where = op.parent ? ` under ${pod(op.parent)}` : '';
        out.push({ text: `Put ${pod(op.spaceId) === 'a pod' ? 'a space' : pod(op.spaceId)} on the chart${where}`, detail: `Lead: ${op.lead?.title ?? 'Lead'}, ${held(op.lead?.holder)}` });
        break;
      }
      case 'update_pod': {
        const what = [
          ...(op.name !== undefined ? [`rename it #${op.name}`] : []),
          ...(op.parent === null ? ['make it top-level'] : op.parent !== undefined ? [`move it under ${pod(op.parent)}`] : []),
          ...(op.purpose === null ? ['clear what it is for'] : op.purpose !== undefined ? ['say what it is for'] : []),
        ];
        out.push({ text: `Change ${pod(op.pod)}: ${what.join(', ') || 'nothing'}`, ...(typeof op.purpose === 'string' ? { detail: op.purpose } : {}) });
        if (op.name !== undefined) podNames.set(op.pod, op.name);
        break;
      }
      case 'remove_pod':
        out.push({ text: `Take ${pod(op.pod)} off the chart`, detail: 'Its space stays as it is.' });
        break;
      case 'create_position': {
        if (op.ref) positionTitles.set(op.ref, op.title);
        const count = op.count ?? 1;
        out.push({ text: `${count > 1 ? `${count} new positions` : 'New position'} in ${pod(op.pod)}: ${op.title}`, detail: count > 1 ? 'All open' : op.holder ? `Held by ${nameOf(op.holder)}` : 'Open' });
        break;
      }
      case 'update_position': {
        const what = [
          ...(op.title !== undefined ? [`rename it ${op.title}`] : []),
          ...(op.holder === null ? ['empty it'] : op.holder !== undefined ? [`give it to ${nameOf(op.holder)}`] : []),
          ...(op.pod !== undefined ? [`move it to ${pod(op.pod)}`] : []),
          ...(op.lead ? ['make it its pod’s lead'] : []),
          ...(op.manual === null ? ['clear its manual'] : op.manual !== undefined ? ['set its manual'] : []),
        ];
        out.push({ text: `Change ${position(op.position)}: ${what.join(', ') || 'nothing'}` });
        if (op.title !== undefined) positionTitles.set(op.position, op.title);
        break;
      }
      case 'remove_position':
        out.push({ text: `Remove the position ${position(op.position)}` });
        break;
    }
  }
  return out;
}
