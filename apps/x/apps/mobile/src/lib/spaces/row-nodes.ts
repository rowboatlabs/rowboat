import { useMemo, type ReactNode } from 'react';

// A chat row's card slots (approval, task, calendar, huddle, chart, agent lines)
// are elements the screen builds, and a new element every render broke the
// row's memo: any live event, invocation frame or keystroke redrew every row
// that had a card (2026-12-20, #1449). Each slot is built once per message
// object and kept until that message, or what the slot reads, changes.

const NONE: readonly unknown[] = [];

/**
 * A cache of one slot's element per message. `inputs` are the per-message
 * values the element is drawn from besides the message itself (compared by
 * identity); `build` runs only when the message or one of them changed.
 * Make a new cache when anything else the elements read changes.
 */
export function rowNodes<M extends object>(): (message: M, inputs: readonly unknown[], build: () => ReactNode) => ReactNode {
  const kept = new WeakMap<M, { inputs: readonly unknown[]; node: ReactNode }>();
  return (message, inputs, build) => {
    const was = kept.get(message);
    if (was && was.inputs.length === inputs.length && was.inputs.every((v, i) => v === inputs[i])) return was.node;
    const node = build();
    kept.set(message, { inputs, node });
    return node;
  };
}

/** `build` once per message object, for as long as `build` itself is the same (keep it in a useCallback). */
export function useRowNode<M extends object>(build: (message: M) => ReactNode): (message: M) => ReactNode {
  return useMemo(() => {
    const kept = rowNodes<M>();
    return (message: M) => kept(message, NONE, () => build(message));
  }, [build]);
}
