import { isSpaceAgent, type Member, type Reporting, type Space } from '@rowboat/spaces-protocol';

// Spaces that report to spaces on the phone (2026-12-22, #1774; desktop and
// web #1764, harbor spec §5). A space may name one other it reports to; while
// it does, its own agent is in that space as a visitor, there to report and to
// answer, and does its own work at home. A space's own agent can also be added
// to another space by hand, and there too it is a visitor. The phone says
// where a visitor is from, in a space's members, its mentions and the agent's
// page, and shows a space's Reports to read-only: Harbor lets only an org admin
// who is in both spaces set it (policy.ts canSetReportsTo), and that stays on
// the desktop and web.
//
// No React Native import in this file: its tests run in Node.

type Agentish = Pick<Member, 'id' | 'kind' | 'agentKind' | 'agentConnection'>;

/**
 * The space a member of `here` is the own agent of, when that is another
 * space: the renderer's visitingFrom (lib/spaces-reporting.ts). `null` when it
 * is a visitor from a space this reader is not in, undefined when it is no
 * visitor.
 */
export function visitingFrom(member: Agentish, here: Pick<Space, 'agentId'>, all: readonly Space[]): Space | null | undefined {
  if (!isSpaceAgent(member) || member.id === here.agentId) return undefined;
  return all.find((s) => s.agentId === member.id) ?? null;
}

/**
 * The name of a visitor's home space, or `null` when the reader can't see it,
 * or undefined when the member is no visitor. The spaces the reader is in name
 * it first; else Harbor's reporting view, which names a space that reports
 * here whoever reads.
 */
export function visitorHome(member: Agentish, here: Pick<Space, 'agentId'>, all: readonly Space[], reporting?: Pick<Reporting, 'reports'>): string | null | undefined {
  const home = visitingFrom(member, here, all);
  if (home !== null) return home?.name;
  return reporting?.reports.find((r) => r.agent === member.id)?.name ?? null;
}

/** How a member row or mention says where a visitor is from: "From #socials", or "From another space". */
export function visitorCaption(home: string | null | undefined): string | undefined {
  if (home === undefined) return undefined;
  return home === null ? 'From another space' : `From #${home}`;
}

/** The line on a space agent's own page: whose agent it is, and where that space reports. */
export function homeLine(agentId: string, all: readonly Space[]): string | undefined {
  const home = all.find((s) => s.agentId === agentId);
  if (!home) return undefined;
  const above = home.reportsTo ? all.find((s) => s.id === home.reportsTo?.spaceId) : undefined;
  return home.reportsTo ? `The agent of #${home.name}, which reports to ${above ? `#${above.name}` : 'another space'}` : `The agent of #${home.name}`;
}

/** The space this one reports to, as its settings name it: "#Engineering", "A space you can’t see", or "No space". */
export function reportsToName(space: Pick<Space, 'reportsTo'>, all: readonly Space[], reporting?: Pick<Reporting, 'reportsTo'>): string {
  if (!space.reportsTo) return 'No space';
  const name = all.find((s) => s.id === space.reportsTo?.spaceId)?.name ?? (reporting?.reportsTo?.spaceId === space.reportsTo.spaceId ? reporting.reportsTo.name : undefined);
  return name ? `#${name}` : 'A space you can’t see';
}

/**
 * What the Reports to group's footer says (the desktop's wording, shortened):
 * what the visitor does there, and that an org admin changes it elsewhere.
 * `agentName` is this space's own agent's; `toName` the agent its reports go to.
 */
export function reportsToFooter(space: Pick<Space, 'reportsTo' | 'agentId'>, names: { agentName?: string | undefined; toName?: string | undefined }): string {
  const who = 'An org admin in both spaces changes this on the desktop or web.';
  if (!space.reportsTo) return `Reports to no space. When it does, its agent joins that space as a visitor to post its updates there. ${who}`;
  if (!space.agentId) return `This space has no agent of its own, so nothing is reported from it. ${who}`;
  const agent = names.agentName ?? 'Its agent';
  const mention = names.toName ? `mentions ${names.toName} when it needs something` : 'mentions no agent, since none hears reports there';
  return `${agent} is a visitor there: it posts what this space finished, and ${mention}. It does its own work here. ${who}`;
}

/** The spaces that report to this one, by name: the reporting view's, else those of the reader's spaces that do. */
export function reportingHere(space: Pick<Space, 'id'>, all: readonly Space[], reporting?: Pick<Reporting, 'reports'>): string[] {
  const names = reporting ? reporting.reports.map((r) => r.name ?? 'A space you can’t see') : all.filter((s) => s.reportsTo?.spaceId === space.id).map((s) => s.name);
  return names.sort((a, b) => a.localeCompare(b));
}
