import { z } from 'zod';
import { ActingMode } from './core.js';
import { MemberId, SpaceId } from './ids.js';

// Spaces that report to spaces (2026-12-18, "channel agents joining other
// channels" in rowboat). Arjun: "each channel being a pod, and channels can
// report to other heads, with me only wanting to talk to one person instead
// of everybody"; "we select a channel to report (optional) to and optionally
// an agent within the channel to report to. the default is the parent's
// channel agent."
//
// A shared space may name one other it reports to (Space.reportsTo). That
// one setting puts the reporting space's own agent in the space reported to
// as a visitor (Membership.visitingFrom): it is there to report and to
// answer, and does its own work at home. That is what it is told, not a
// limit Harbor holds it to: a visitor may do what any member may. The visit goes up only (Arjun,
// 2026-12-18, of the agent above joining the space below: "it shouldn't"):
// the agent above knows a space under it by what that space's agent posts
// and answers. It is not the org chart, which is a tree of positions: a
// space reports to a space whether or not either is on it.

/** How many spaces up a chain of reports is followed when a loop is looked for. No org is this deep. */
export const REPORTS_TO_DEPTH_MAX = 32;

/**
 * Name the space this one reports to, with `agent` the agent in it to report
 * to, or (`spaceId: null`) report to none. Without `agent` it is that
 * space's own agent, or its DRI when it has none.
 */
export const SetReportsTo = z.object({
  spaceId: SpaceId.nullable(),
  agent: MemberId.optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
});
export type SetReportsTo = z.infer<typeof SetReportsTo>;

/** One end of a report, as a reader may know it: `agent` is its own agent. A space reported to is named only to a reader who can read it; one that reports here always is, since its agent is here. */
export const ReportingSpace = z.object({
  spaceId: SpaceId,
  name: z.string().optional(),
  agent: MemberId.optional(),
});
export type ReportingSpace = z.infer<typeof ReportingSpace>;

/**
 * Who a space reports to and who reports to it. `reportsTo.to` is the agent
 * reports go to as it stands now: the one picked while it is still in that
 * space, else that space's own agent, else its DRI, else no one.
 */
export const Reporting = z.object({
  reportsTo: ReportingSpace.extend({ to: MemberId.optional(), picked: z.boolean() }).optional(),
  reports: z.array(ReportingSpace),
});
export type Reporting = z.infer<typeof Reporting>;

/**
 * The agent a space's reports go to in the space it reports to: the one
 * picked while it is a member there, else that space's own agent, else its
 * DRI. Answered here so Harbor and the app name the same one.
 */
export function reportsToAgent(
  reportsTo: { agent?: string | undefined },
  parent: { agentId?: string | undefined; dri?: string | undefined },
  isMember: (memberId: string) => boolean,
): string | undefined {
  if (reportsTo.agent !== undefined && isMember(reportsTo.agent)) return reportsTo.agent;
  return parent.agentId ?? (parent.dri !== undefined && isMember(parent.dri) ? parent.dri : undefined);
}
