import type { z } from 'zod';
import { WorkspaceChangeEvent } from '@x/shared/dist/workspace.js';
import { invalidateKnowledgeIndex } from './knowledge_index.js';
import { noteIndex } from './note_index.js';

// What main's knowledge indexes do with one workspace watcher event (moved out
// of main's ipc.ts, 2026-12-23). With rowboat-server as a child process, the
// default, main runs no watcher: the child watches the disk and its events
// reach main over the WS relay. Only main's own watcher fed the B3 note index,
// so in a normal install it was read once at launch and never moved on: ⌘K
// titles, [[, the graph and backlinks missed every note made, renamed or moved
// after that. Main's watcher and the relay now both come through here.

type ChangeEvent = z.infer<typeof WorkspaceChangeEvent>;

export interface KnowledgeIndexes {
  /** Drop the agents' cached entity index (knowledge_index.ts). */
  invalidate(): void;
  /** The note index's incremental update (note_index.ts). */
  apply(event: ChangeEvent): Promise<void>;
}

const mainIndexes = (): KnowledgeIndexes => ({
  invalidate: invalidateKnowledgeIndex,
  apply: (event) => noteIndex().apply(event),
});

export function touchesKnowledge(event: ChangeEvent): boolean {
  const hit = (p: string | undefined) => typeof p === 'string' && p.startsWith('knowledge/');
  switch (event.type) {
    case 'created':
    case 'changed':
    case 'deleted':
      return hit(event.path);
    case 'moved':
      return hit(event.from) || hit(event.to);
    case 'bulkChanged':
      return !event.paths || event.paths.some(hit);
    default:
      return false;
  }
}

/** Bring the indexes up to date with one event. Events outside knowledge/ cost nothing. */
export function followWorkspaceChange(event: ChangeEvent, indexes: KnowledgeIndexes = mainIndexes()): Promise<void> {
  if (!touchesKnowledge(event)) return Promise.resolve();
  indexes.invalidate();
  return indexes.apply(event);
}

/**
 * Follow a server's relayed `workspace:didChange` events (its events client's
 * `on`). A payload that is not a workspace event is dropped, not thrown: the
 * relay carries whatever the server sends. Returns the unsubscribe.
 */
export function followRelayedWorkspaceEvents(
  on: (channel: 'workspace:didChange', listener: (payload: unknown) => void) => () => void,
  indexes: KnowledgeIndexes = mainIndexes(),
): () => void {
  return on('workspace:didChange', (payload) => {
    const event = WorkspaceChangeEvent.safeParse(payload);
    if (event.success) void followWorkspaceChange(event.data, indexes);
  });
}
