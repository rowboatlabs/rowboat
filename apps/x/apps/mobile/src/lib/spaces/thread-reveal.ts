// What a thread waits on before it is shown (2026-12-20, #1802, seen on a
// simulator): the replies were drawn a message short of the bottom, and the
// last reply's link card landed a beat later and moved the list. The list now
// stays hidden until the screenful it lands on has its cards (bounded), and is
// placed, then shows in one frame. Pure, so it is tested in Node.

/** Where a thread lands: the newest reply, the reply at an offset (at the top), or a reply by id not read yet. */
export type ThreadLandingSpot = 'bottom' | number | { id: string };

/**
 * The messages on screen once the thread is at `at`, oldest first: the last
 * `count` for the bottom, else `count` from the first message at or after the
 * offset (the last `count` when none is). A reply known only by id: none yet.
 */
export function screenfulAt<M extends { offset: number }>(messages: readonly M[], at: ThreadLandingSpot, count: number): M[] {
  if (typeof at === 'object') return [];
  if (at === 'bottom') return messages.slice(-count);
  const from = messages.findIndex((m) => m.offset >= at);
  return from < 0 ? messages.slice(-count) : messages.slice(from, from + count);
}

/** How much of `cap` is left since `since`: the wait for cards runs from when the replies were known, not from the reveal. */
export function waitLeft(since: number, now: number, cap: number): number {
  return Math.max(0, Math.min(cap, since + cap - now));
}
