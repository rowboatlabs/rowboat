import { useCallback, useLayoutEffect, useRef } from 'react';

/**
 * One function for the screen's lifetime that always calls the latest `fn` (2026-12-24).
 * For handlers passed to a memoized child — the composer — that read a lot of screen
 * state: a new closure each render redrew the child on every live frame. Call it from
 * events, not during render.
 */
export function useStableCallback<A extends unknown[], R>(fn: (...args: A) => R): (...args: A) => R {
  const latest = useRef(fn);
  useLayoutEffect(() => {
    latest.current = fn;
  });
  return useCallback((...args: A) => latest.current(...args), []);
}
