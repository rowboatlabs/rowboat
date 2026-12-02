import { useSyncExternalStore } from 'react';
import {
  directReports,
  isConnectionMember,
  positionsAbove,
  rootPositions,
  taskIsLive,
  teamHeadedBy,
  teamOf,
  type Chart,
  type ChartOp,
  type ChartProposal,
  type Member,
  type Position,
  type Task,
  type TaskStatus,
  type Team,
} from '@rowboat/spaces-protocol';
import type { SpacesClient } from '@x/spaces-client';

// The org chart on the phone (2026-12-01, "pods, org charts and tasks";
// harbor spec §5 The org chart and teams; the desktop's lib/spaces-chart.ts).
// One chart per org, as this member may see it: the chart screen, a
// position's screen, a task's position and a proposal's sheet read the same
// store.
//
// The chart is on no space's log, so there is nothing to fold: Harbor says
// only that it changed (`chart_changed`, to every member) and the app reads
// it again. A member's own chart also changes when they join or leave a
// channel (`space_added`, `space_removed`), and what a position is working
// on moves with the tasks in its channel, so the screens read again for
// those too.
//
// One tree of positions since 2026-12-02 (Arjun: "a team is a named
// collection of positions … not every position is part of a named team";
// "an agent can report to another agent"): each position stores whom it
// reports to, and a named team is a name on a manager's position, with a
// channel of its own (autonomous by default) or one it shares. Positions
// under no named team are the default team, whose channel is the org's
// default space. A position's channel (`spaceId`) is worked out by Harbor
// and read with it; tasks, manuals and the chat live there.
//
// Who a position reports to, its direct reports, the roots and a position's
// team are never worked out here: they are the protocol's `reportsTo`,
// `directReports`, `rootPositions`, `teamOf` and `positionsAbove`, the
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

export const EMPTY_CHART: Chart = { positions: [], teams: [] };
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
 * The members the chart names that the roster does not know, as one string ('' when it knows them all): what a
 * screen hands the roster so that it is read again (2026-12-01). The chart can name a member made after the roster
 * was read. A team's channel's DRI is named too (2026-12-02), and may hold no position: a space's own agent is
 * made with its space.
 */
export function unknownHolders(chart: { positions: readonly Pick<Position, 'holder'>[]; teams?: readonly Pick<Team, 'dri'>[] }, members: Roster): string {
  const unknown = new Set<string>();
  for (const position of chart.positions) if (position.holder && !members.has(position.holder)) unknown.add(position.holder);
  for (const team of chart.teams ?? []) if (team.dri && !members.has(team.dri)) unknown.add(team.dri);
  return [...unknown].sort().join(',');
}

const plural = (n: number, one: string, many: string): string => `${n} ${n === 1 ? one : many}`;

/** How many different people and agents hold the positions given, and how many stand open. A member in two positions is one. */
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

/** A team's own line: "3 people · 10 agents", with "2 open" when positions stand open. */
export function holdersLine(counts: { people: number; agents: number; open: number }): string {
  return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), ...(counts.open > 0 ? [`${counts.open} open`] : [])].join(' · ');
}

/** The screen's own line: "3 people · 10 agents · 2 teams". */
export function chartLine(chart: Chart, members: Roster): string {
  const counts = countHolders(chart.positions, members);
  return [plural(counts.people, 'person', 'people'), plural(counts.agents, 'agent', 'agents'), plural(chart.teams.length, 'team', 'teams')].join(' · ');
}

/** "4 live tasks", for a team's line. */
export function liveTasksLine(team: Pick<Team, 'liveTasks'>): string {
  return team.liveTasks === 0 ? 'No live tasks' : plural(team.liveTasks, 'live task', 'live tasks');
}

// A named team's channel (2026-12-02, Arjun: "a named team could default to
// a separate channel"): the chart says when the channel is autonomous, names
// it when it is not the team's own name (shared, or renamed), and tags the
// holder who is its DRI. The DRI is the channel's setting, so every team in a
// shared channel says the same.

/** Whether a position's holder is the DRI of its team's channel, the agent that runs it. */
export function holdsDri(team: Pick<Team, 'autonomous' | 'dri'> | undefined, position: Pick<Position, 'holder'>): boolean {
  return !!team && team.autonomous && team.dri !== undefined && position.holder === team.dri;
}

/** The channel's name when it is not the team's own, or undefined. */
export function otherChannelName(team: Pick<Team, 'name' | 'spaceName'>): string | undefined {
  return team.spaceName !== team.name ? team.spaceName : undefined;
}

/**
 * A team's line about its channel, or null when there is nothing to say (a
 * regular channel of the team's own name): "In #ops" for a channel by
 * another name, and for an autonomous one who runs it, "DRI: Ada", when the
 * DRI holds none of the team's positions (one who does is tagged on its
 * row), or "No DRI". That the channel is autonomous is the team's tag.
 */
export function teamChannelLine(team: Pick<Team, 'name' | 'spaceName' | 'autonomous' | 'dri'>, positions: readonly Pick<Position, 'holder'>[], nameOf: (memberId: string) => string): string | null {
  const other = otherChannelName(team);
  const parts = other !== undefined ? [`In #${other}`] : [];
  if (team.autonomous) {
    if (!team.dri) parts.push('No DRI');
    else if (!positions.some((p) => p.holder === team.dri)) parts.push(`DRI: ${nameOf(team.dri)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

/**
 * A position's channel and its name: its team's channel, or the org's
 * default space for a position in the default team; undefined when it has
 * none (the default team of an org with no default space).
 */
export function channelOf(chart: Chart, position: Pick<Position, 'id' | 'spaceId'>): { spaceId: string; name: string } | undefined {
  if (!position.spaceId) return undefined;
  const team = teamOf(chart, position.id);
  if (team && team.spaceId === position.spaceId) return { spaceId: team.spaceId, name: team.spaceName };
  if (chart.defaultSpace?.spaceId === position.spaceId) return chart.defaultSpace;
  const named = chart.teams.find((t) => t.spaceId === position.spaceId);
  return { spaceId: position.spaceId, name: named?.spaceName ?? 'its channel' };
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

/** A position at the top of the chart: it reports to no one. One under a manager this reader cannot see is drawn at the top, but is not one. */
export function isRoot(position: Pick<Position, 'reportsTo' | 'reportsToHidden'>): boolean {
  return position.reportsTo === undefined && position.reportsToHidden !== true;
}

export interface OutlineRow {
  position: Position;
  depth: number;
  /** The named team it heads, whose header it carries. */
  team?: Team;
  /** How many positions report to it directly. */
  reports: number;
}

/**
 * The chart as an outline by reporting: the positions this reader sees at
 * the top (the protocol's `rootPositions`, which includes one whose manager
 * they cannot see), each followed by its direct reports (`directReports`),
 * in the order they were made. A position in `collapsed` keeps its own row
 * and hides everything under it.
 */
export function chartOutline(chart: Pick<Chart, 'positions' | 'teams'>, collapsed: ReadonlySet<string> = new Set()): OutlineRow[] {
  const rows: OutlineRow[] = [];
  const walk = (positions: Position[], depth: number): void => {
    for (const position of positions) {
      const reports = directReports(chart, position.id);
      const team = teamHeadedBy(chart, position.id);
      rows.push({ position, depth, reports: reports.length, ...(team ? { team } : {}) });
      // A chart is a tree, so the depth is bounded; the guard is for an answer that is not one.
      if (!collapsed.has(position.id) && depth < 50) walk(reports, depth + 1);
    }
  };
  walk(rootPositions(chart), 0);
  return rows;
}

/** The live tasks in a channel that follow a position, the ones being worked on first. */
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

/**
 * Does this member hold a position above this one (or, with `self`, this
 * one itself)? Harbor's `holdsAbove`, over the chart this reader sees.
 */
export function holdsAbove(chart: Pick<Chart, 'positions'>, positionId: string, memberId: string | undefined, self = false): boolean {
  if (!memberId) return false;
  if (self && chart.positions.find((p) => p.id === positionId)?.holder === memberId) return true;
  return positionsAbove(chart, positionId).some((p) => p.holder === memberId);
}

/**
 * Changing anything on the chart is an act in the channel of what it
 * changes, so the member is in it, and nothing in an archived channel
 * changes. A position with no channel (the default team of an org with no
 * default space) asks neither.
 */
function mayActAt(chart: Chart, position: Pick<Position, 'id' | 'spaceId'>, self: ChartSelf): boolean {
  if (position.spaceId && !self.memberOf.has(position.spaceId)) return false;
  return teamOf(chart, position.id)?.archived !== true;
}

/**
 * Whether the phone offers this member the changes to a position (fill,
 * empty, rename): an admin, or a person who holds a position above it
 * (harbor policy.ts `canManagePosition`: a manager edits their subtree).
 */
export function canChangePosition(chart: Chart, position: Pick<Position, 'id' | 'spaceId'>, self: ChartSelf): boolean {
  if (!mayActAt(chart, position, self)) return false;
  return self.admin || holdsAbove(chart, position.id, self.memberId);
}

/** Whether the phone offers to add a report under a position: an admin, or the person who holds it or a position above it. */
export function canAddReport(chart: Chart, position: Pick<Position, 'id' | 'spaceId'>, self: ChartSelf): boolean {
  if (!mayActAt(chart, position, self)) return false;
  return self.admin || holdsAbove(chart, position.id, self.memberId, true);
}

/**
 * Who may hold a position at all (harbor policy.ts `canHoldPosition`): a
 * person or a team agent still in the org. A personal agent works for its
 * owner alone, and a connection only posts its app's updates.
 */
export function canHoldPosition(member: Pick<Member, 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind'>): boolean {
  if (member.deactivatedAt || member.removedAt) return false;
  // Jev stays on rosters and can be given nothing.
  if (member.agentKind === 'jev' || isConnectionMember(member)) return false;
  return !(member.kind === 'agent' && member.personal === true);
}

/**
 * The members a position can be given to, by name: whoever may hold one,
 * less its own holder, and, at the top of the chart, people only (a chain of
 * who reports to whom ends at a person, who takes what an agent cannot
 * settle). Below the top an agent may report to an agent.
 */
export function holderCandidates<M extends Pick<Member, 'id' | 'displayName' | 'kind' | 'personal' | 'deactivatedAt' | 'removedAt' | 'agentKind'>>(
  position: Pick<Position, 'holder' | 'reportsTo' | 'reportsToHidden'>,
  members: Iterable<M>,
): M[] {
  const peopleOnly = isRoot(position);
  return [...members]
    .filter((m) => canHoldPosition(m) && m.id !== position.holder && (!peopleOnly || m.kind !== 'agent'))
    .sort((a, b) => a.displayName.localeCompare(b.displayName));
}

/** Whether a position can stand open: any but one at the top of the chart, which a person must hold. */
export function canEmptyPosition(position: Pick<Position, 'holder' | 'reportsTo' | 'reportsToHidden'>): boolean {
  return !!position.holder && !isRoot(position);
}

// The four changes the phone makes, each one change in a batch of one.
// Moves, removals and naming teams are the desktop's.

export const fillPosition = (positionId: string, holder: string): ChartOp[] => [{ op: 'update_position', position: positionId, holder }];
export const emptyPosition = (positionId: string): ChartOp[] => [{ op: 'update_position', position: positionId, holder: null }];
export const renamePosition = (positionId: string, title: string): ChartOp[] => [{ op: 'update_position', position: positionId, title: title.trim() }];
export const addReport = (managerId: string, title: string): ChartOp[] => [{ op: 'create_position', title: title.trim(), reportsTo: managerId }];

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
 * makes (`new:<name>`); a position, team or channel this reader cannot see
 * is "a position", "a team" or "a channel", never its id.
 */
export function describeOps(ops: readonly ChartOp[], chart: Chart, nameOf: (memberId: string) => string): OpWords[] {
  const positionTitles = new Map(chart.positions.map((p) => [p.id, p.title]));
  const teamNames = new Map(chart.teams.map((t) => [t.id, t.name]));
  const channelNames = new Map<string, string>([...(chart.defaultSpace ? [[chart.defaultSpace.spaceId, chart.defaultSpace.name] as const] : []), ...chart.teams.map((t) => [t.spaceId, t.spaceName] as const)]);
  const position = (ref: string): string => positionTitles.get(ref) ?? 'a position';
  const team = (ref: string): string => (teamNames.has(ref) ? `#${teamNames.get(ref)}` : 'a team');
  const channel = (ref: string): string => (channelNames.has(ref) ? `#${channelNames.get(ref)}` : 'a channel');
  const out: OpWords[] = [];
  for (const op of ops) {
    switch (op.op) {
      case 'create_position': {
        if (op.ref) positionTitles.set(op.ref, op.title);
        const count = op.count ?? 1;
        const where = op.reportsTo ? `reports to ${position(op.reportsTo)}` : 'at the top of the chart';
        const held = count > 1 ? 'All open' : op.holder ? `Held by ${nameOf(op.holder)}` : 'Open';
        out.push({ text: `${count > 1 ? `${count} new positions` : 'New position'}: ${op.title}`, detail: `${held} · ${where}` });
        break;
      }
      case 'update_position': {
        const what = [
          ...(op.title !== undefined ? [`rename it ${op.title}`] : []),
          ...(op.holder === null ? ['empty it'] : op.holder !== undefined ? [`give it to ${nameOf(op.holder)}`] : []),
          ...(op.reportsTo === null ? ['put it at the top of the chart'] : op.reportsTo !== undefined ? [`it reports to ${position(op.reportsTo)}`] : []),
          ...(op.manual === null ? ['clear its manual'] : op.manual !== undefined ? ['set its manual'] : []),
        ];
        out.push({ text: `Change ${position(op.position)}: ${what.join(', ') || 'nothing'}` });
        if (op.title !== undefined) positionTitles.set(op.position, op.title);
        break;
      }
      case 'remove_position':
        out.push({ text: `Remove the position ${position(op.position)}`, detail: 'Its reports move up to whoever it reports to.' });
        break;
      case 'name_team': {
        if (op.ref) {
          teamNames.set(op.ref, op.name);
          // A team with a channel of its own makes one named after it, which a later team may share by the team's ref.
          if (op.space === undefined) channelNames.set(op.ref, op.name);
        }
        const own = op.space !== undefined ? `shares ${channel(op.space)}` : `its own ${op.visibility === 'private' ? 'private ' : ''}${op.autonomous === false ? 'regular' : 'autonomous'} channel`;
        out.push({ text: `New team #${op.name}, headed by ${position(op.position)}`, detail: op.purpose ? `${own} · ${op.purpose}` : own });
        break;
      }
      case 'update_team': {
        const what = [
          ...(op.name !== undefined ? [`rename it #${op.name}`] : []),
          ...(op.space !== undefined ? [`move it to ${channel(op.space)}`] : []),
          ...(op.purpose === null ? ['clear what it is for'] : op.purpose !== undefined ? ['say what it is for'] : []),
        ];
        out.push({ text: `Change ${team(op.team)}: ${what.join(', ') || 'nothing'}`, ...(typeof op.purpose === 'string' ? { detail: op.purpose } : {}) });
        if (op.name !== undefined) teamNames.set(op.team, op.name);
        break;
      }
      case 'unname_team':
        out.push({ text: `Take the name ${team(op.team)} off`, detail: 'Its positions join the team above. Its channel stays as it is.' });
        break;
    }
  }
  return out;
}
