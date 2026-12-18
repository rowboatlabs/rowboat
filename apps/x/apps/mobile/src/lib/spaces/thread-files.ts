// The files a thread changed (2026-12-12, issue #1636, the phone's half of
// desktop #1635's "Files changed" under the opener): a change carries its
// thread as threadRootId, or as the "· thread:<id>" reason suffix older
// changes and prompt-driven agents wrote. One entry per file, the latest
// change first; the screen shows the section only when this is non-empty.

import { threadRootFromReason, type ChangeSet } from '@rowboat/spaces-protocol';

export type ThreadFile = { assetId: string; path: string; changes: number; deleted: boolean; latestAt: string };

export function filesChangedInThread(changeSets: readonly ChangeSet[], threadRootId: string): ThreadFile[] {
  const byAsset = new Map<string, ChangeSet[]>();
  for (const cs of changeSets) {
    if ((cs.threadRootId ?? threadRootFromReason(cs.reason)) !== threadRootId) continue;
    const list = byAsset.get(cs.assetId) ?? [];
    if (!list.some((c) => c.id === cs.id)) list.push(cs);
    byAsset.set(cs.assetId, list);
  }
  const files: ThreadFile[] = [];
  for (const [assetId, list] of byAsset) {
    const latest = list.reduce((a, b) => (b.committedAt > a.committedAt ? b : a));
    files.push({ assetId, path: latest.assetPath, changes: list.length, deleted: latest.op === 'delete', latestAt: latest.committedAt });
  }
  return files.sort((a, b) => b.latestAt.localeCompare(a.latestAt));
}
