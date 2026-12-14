// The composer's draft as a gallery (2026-12-12, the phone's follow-up to
// desktop PR #1631): tapping a picked image opens the full-screen viewer over
// the draft's images, and "Remove from message" takes one out from there.
// Only still images take part — a video or a file keeps its tile and nothing more.

/** The attachments the viewer pages through, in the order the composer shows them. */
export function draftImages<T extends { video: boolean; file?: string }>(attachments: readonly T[]): T[] {
  return attachments.filter((a) => !a.video && !a.file);
}

/**
 * Which image the viewer shows after the one at `removed` goes, out of `count`
 * before the removal: the one that slid into its place, or the new last one
 * when the last went (as Photos does). null when none are left and the viewer closes.
 */
export function indexAfterRemove(count: number, removed: number): number | null {
  const left = count - 1;
  if (left <= 0) return null;
  return Math.min(removed, left - 1);
}
