import type { HuddleItem } from '@x/shared/dist/huddle.js';

// 2026-12-20 (Gagan): the call lists what it started, read-only; the tasks and
// threads are real already. The words are the desktop's (huddle-stage.tsx,
// huddle-words.ts), so the list reads the same on both.

/** A task made or a thread started in this call; `id` is its tool event's. */
export type StartedItem = HuddleItem & { id: string };

export const startedCount = (n: number): string => (n === 0 ? 'Nothing started yet' : `${n} started`);

/** What an item is and who it went to. */
export const startedWhat = (item: Pick<HuddleItem, 'kind' | 'to'>): string =>
  item.kind === 'task' ? (item.to ? `Task · assigned to ${item.to}` : 'Task · not assigned') : item.to ? `Thread · for ${item.to}` : 'Thread';
