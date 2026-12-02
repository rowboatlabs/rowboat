import { z } from 'zod';
import { ActingMode, SpaceVisibility, TaskId, TaskStatus } from './core.js';
import { MemberId, SpaceId } from './ids.js';

// Autonomous spaces and the chart that draws them (2026-12-02, Arjun:
// "autonomous channels"; spec §5 Autonomous spaces). An autonomous space is
// a space with a DRI, the agent that runs it, and a charter, the file at
// CHARTER_PATH. The chart is a read: every autonomous space a member can
// read, its DRI, its members and what each has in hand. Nothing is stored
// for it, so it cannot disagree with the spaces. It replaced an org chart of
// pods and positions built the day before, which was its own thing to edit.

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

/** What a member has in hand in a space: how many live tasks, and the one being worked on. */
export const ChartMember = z.object({
  memberId: MemberId,
  liveTasks: z.number().int().nonnegative(),
  current: z.object({ taskId: TaskId, title: z.string(), status: TaskStatus }).optional(),
});
export type ChartMember = z.infer<typeof ChartMember>;

/** One autonomous space on the chart. `members` are everyone in it but its DRI, people and agents. */
export const ChartSpace = z.object({
  spaceId: SpaceId,
  name: z.string(),
  visibility: SpaceVisibility,
  archived: z.boolean(),
  /** Absent while the space has no DRI. */
  dri: ChartMember.optional(),
  members: z.array(ChartMember),
  /** Whether CHARTER.md is in the space. */
  charter: z.boolean(),
  /** The space's tasks that are not done or cancelled. */
  liveTasks: z.number().int().nonnegative(),
});
export type ChartSpace = z.infer<typeof ChartSpace>;

/** The chart as one reader sees it: the autonomous spaces they can read, by name. */
export const Chart = z.object({ spaces: z.array(ChartSpace) });
export type Chart = z.infer<typeof Chart>;
