import { z } from 'zod';
import { BlobInfo } from './blob.js';
import { Attribution, ActingMode } from './core.js';
import { AssetId, AssetPath, AssetVersion, BlobHash, ChangeSetId, MessageId, SpaceId, StreamOffset } from './ids.js';

// Decision 1 (CONTRACT.md): a proposal is full new content against a declared
// base version; the org performs a line-level three-way merge. No operation
// encoding on the wire. Decision 6: a conflict response carries everything a
// human draft UI or an agent retry needs — no second round trip.
//
// Binary variant (spec §6): a proposal may carry an uploaded blob's hash
// instead of text. One namespace, one log — `design.pdf` beside `README.md`,
// only the populated field differs. Binary staleness never merges: a stale
// binary base (or a binary head) is conflict-or-replace, never a three-way.

/**
 * A file, as every listing, read, search hit, and create result describes it
 * (2026-09-14): the id is the identity every operation addresses; the path is
 * its display name and tree position, changed only by moveAsset. Folders are
 * display: clients group paths on `/`.
 */
export const Asset = z.object({
  id: AssetId,
  path: AssetPath,
  version: AssetVersion,
  updatedAt: z.iso.datetime(),
  /** Present when the head version is binary. */
  blob: BlobInfo.optional(),
  /** Present only on trash entries (listAssets includeDeleted); absent = live. */
  state: z.literal('deleted').optional(),
  /**
   * Who made the head version: the attribution of the change-set that produced
   * it (2026-12-17, Files view's "Last edited by"). Moves, deletes and restores
   * are not edits, so they never set it. Absent from an older org.
   */
  lastEditedBy: Attribution.optional(),
  /**
   * Pinned to the top of the space's Files (2026-12-21, the Files redesign):
   * one shared list, like a channel's pins, so everyone sees the same few
   * files first. Who pinned it and when. Absent = not pinned.
   */
  pinned: z.object({ by: Attribution, at: z.iso.datetime() }).optional(),
});
export type Asset = z.infer<typeof Asset>;

/** The durable record of one applied change (spec §6). Content is fetched via read/history/diff, not carried here. */
export const ChangeSet = z.object({
  id: ChangeSetId,
  spaceId: SpaceId,
  /** The file this change belongs to — the lineage key history filters on. */
  assetId: AssetId,
  /** The file's path WHEN the change committed: a point-in-time record for rendering history, never an address. */
  assetPath: AssetPath,
  /** 0 means the change created the asset. */
  baseVersion: z.number().int().nonnegative(),
  resultVersion: AssetVersion,
  attribution: Attribution,
  /** Commit-message-style reasoning. Optional for humans; the MCP face requires it (mcp.ts). */
  reason: z.string().max(1_000).optional(),
  /** The thread the change was made from (its root message id), when it was made from one (provenance). */
  threadRootId: MessageId.optional(),
  /** Present when the change produced a binary version (proposeChange's blob variant). */
  blob: BlobInfo.optional(),
  /**
   * Namespace operations (absent = a content edit). Only content edits bump
   * the version — an op change-set carries baseVersion === resultVersion:
   * the version the file had when it was moved/deleted/restored.
   */
  op: z.enum(['move', 'delete', 'restore']).optional(),
  /** op 'move' only: where the file lived before (assetPath is where it lives now). */
  movedFrom: AssetPath.optional(),
  committedAt: z.iso.datetime(),
  offset: StreamOffset,
});
export type ChangeSet = z.infer<typeof ChangeSet>;

export const ProposeChange = z.object({
  assetId: AssetId,
  /** Version the proposer last read; stale values trigger merge or conflict. New files are born via createAsset. */
  baseVersion: z.number().int().positive(),
  /** Text variant: full desired content (inline cap 1MB — over that, or non-UTF-8, attach a blob instead). */
  newContent: z.string().max(1_048_576).optional(),
  /** Binary variant: the address of bytes already uploaded to this space (uploadBlob). Exactly one of newContent/blob. */
  blob: BlobHash.optional(),
  reason: z.string().max(1_000).optional(),
  /** Provenance: the thread this change was made from (root message id). Omitted by prompt-driven agents, which append "· thread:<id>" to the reason instead — the org derives threadRootId from that suffix (threadRootFromReason). */
  threadRootId: MessageId.optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
}).superRefine((v, ctx) => {
  if ((v.newContent === undefined) === (v.blob === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'exactly one of newContent or blob' });
  }
});
export type ProposeChange = z.infer<typeof ProposeChange>;

/**
 * Birth (2026-09-14): the one operation that addresses a file by name, because
 * the file has no id yet. The path must be free among the living (the trash
 * never blocks a name); the result carries the new id every later call uses.
 */
export const CreateAsset = z.object({
  path: AssetPath,
  /** Text variant: full content (inline cap 1MB — over that, or non-UTF-8, attach a blob instead). */
  newContent: z.string().max(1_048_576).optional(),
  /** Binary variant: the address of bytes already uploaded to this space (uploadBlob). Exactly one of newContent/blob. */
  blob: BlobHash.optional(),
  reason: z.string().max(1_000).optional(),
  threadRootId: MessageId.optional(),
  actingMode: ActingMode,
  agentName: z.string().max(64).optional(),
}).superRefine((v, ctx) => {
  if ((v.newContent === undefined) === (v.blob === undefined)) {
    ctx.addIssue({ code: 'custom', message: 'exactly one of newContent or blob' });
  }
});
export type CreateAsset = z.infer<typeof CreateAsset>;

/** Occupied path = invalid_request. Never a conflict: nothing existed to be stale against. */
export const CreateAssetResult = z.object({
  asset: Asset,
  changeSet: ChangeSet,
});
export type CreateAssetResult = z.infer<typeof CreateAssetResult>;

/**
 * The reason-suffix convention, owned here so both faces parse it identically:
 * a change made from a thread may carry "· thread:<root message id>" at the
 * end of its reason (legacy spelling "topic:<id>", which pre-011 servers
 * stamped as a topic id). The org stamps the parsed value into
 * ChangeSet.threadRootId at commit time.
 */
export function threadRootFromReason(reason: string | undefined): string | null {
  if (!reason) return null;
  const suffixed = /\s*·\s*(?:topic|thread):([0-9A-Za-z_-]+)\s*$/.exec(reason);
  if (suffixed) return suffixed[1]!;
  const bare = /^(?:topic|thread):([0-9A-Za-z_-]+)$/.exec(reason.trim());
  return bare ? bare[1]! : null;
}

/** A base-file line range where both sides changed. Line numbers are 1-based on the base version. */
export const ConflictRegion = z.object({
  baseStart: z.number().int().positive(),
  baseEnd: z.number().int().nonnegative(),
  /** What the current asset has for that region (the earlier writer won it, so far). */
  current: z.array(z.string()),
  /** What the stale proposal wanted there. */
  proposed: z.array(z.string()),
});
export type ConflictRegion = z.infer<typeof ConflictRegion>;

export const ProposeChangeResult = z.discriminatedUnion('outcome', [
  /** Base was current. Content stored verbatim. */
  z.object({
    outcome: z.literal('applied'),
    changeSet: ChangeSet,
    version: AssetVersion,
  }),
  /**
   * Base was stale but the three-way merge was clean. The org stored
   * `mergedContent` — the proposer MUST treat it, not `newContent`, as what
   * now exists (principle 5: no write is ever silently lost, in either direction).
   */
  z.object({
    outcome: z.literal('merged'),
    changeSet: ChangeSet,
    version: AssetVersion,
    mergedContent: z.string(),
  }),
  /**
   * Overlapping edits. NOTHING was written. The proposer adjusts against
   * `currentContent`/`currentVersion` and re-proposes (spec §6 merge-then-correct).
   * `recentHistory` is the read-before-write bundle for agent retries.
   *
   * Binary: when either side of a stale propose is binary there is nothing to
   * three-way-merge, so the conflict comes with `regions: []` — the current
   * head is `currentBlob` (binary, `currentContent` is '') or `currentContent`
   * (text). Re-proposing at `currentVersion` is the explicit replace.
   */
  z.object({
    outcome: z.literal('conflict'),
    currentVersion: AssetVersion,
    currentContent: z.string(),
    currentBlob: BlobInfo.optional(),
    regions: z.array(ConflictRegion),
    recentHistory: z.array(ChangeSet),
  }),
]);
export type ProposeChangeResult = z.infer<typeof ProposeChangeResult>;

/**
 * Stale-base bundle for namespace ops (move/delete): the file changed while
 * you were deciding. Same retry contract as a propose conflict, minus merge
 * regions — there is nothing to line-merge in a move or a delete.
 */
const StaleAsset = z.object({
  outcome: z.literal('conflict'),
  currentVersion: AssetVersion,
  currentContent: z.string(),
  currentBlob: BlobInfo.optional(),
  recentHistory: z.array(ChangeSet),
});

export const MoveAssetResult = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('moved'), changeSet: ChangeSet, version: AssetVersion }),
  StaleAsset,
]);
export type MoveAssetResult = z.infer<typeof MoveAssetResult>;

export const DeleteAssetResult = z.discriminatedUnion('outcome', [
  z.object({ outcome: z.literal('deleted'), changeSet: ChangeSet }),
  StaleAsset,
]);
export type DeleteAssetResult = z.infer<typeof DeleteAssetResult>;

/** Restore never conflicts (the file is frozen while deleted); an occupied path refuses as an error. */
export const RestoreAssetResult = z.object({
  outcome: z.literal('restored'),
  changeSet: ChangeSet,
  version: AssetVersion,
});
export type RestoreAssetResult = z.infer<typeof RestoreAssetResult>;

/** Read is bundled with recent history everywhere (spec §6: read-before-write is mechanical fact). */
export const ReadAssetResult = z.object({
  id: AssetId,
  /** The file's current path — display only (a rename changes it, the id does not). */
  path: AssetPath,
  /** '' for binary versions — the bytes live behind getBlob, addressed by `blob.hash`. */
  content: z.string(),
  /** Present when this version is binary. */
  blob: BlobInfo.optional(),
  version: AssetVersion,
  recentHistory: z.array(ChangeSet),
});
export type ReadAssetResult = z.infer<typeof ReadAssetResult>;
