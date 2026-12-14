import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus } from 'react-native';
import type { SpacesLive } from '@x/spaces-client';

// Back from the background (2026-12-14, Gagan: messages arrived seconds late
// after returning to the app). iOS freezes the app and its socket in the
// background; the socket's own watchdog only notices after a tick plus its
// silence window, then waits out a backoff. A return from 'background' is the
// moment we KNOW it is suspect. 'inactive' (Control Center, a notification
// pulled down, the app switcher) never froze anything, so it doesn't count.
function onReturnFromBackground(cb: () => void): () => void {
  let last: AppStateStatus = AppState.currentState;
  const subscription = AppState.addEventListener('change', (next) => {
    const wasBackground = last === 'background';
    last = next;
    if (next === 'active' && wasBackground) cb();
  });
  return () => subscription.remove();
}

// Mobile availability follows the foreground app, independent of DND (2026-11-05).
export function reportMobileActivity(live: SpacesLive): () => void {
  const report = () => live.activity(AppState.currentState === 'active');
  const subscription = AppState.addEventListener('change', report);
  const stopResume = onReturnFromBackground(() => live.bounce());
  const timer = setInterval(report, 15_000);
  report();
  return () => { clearInterval(timer); subscription.remove(); stopResume(); live.activity(false); };
}

/** Calls `reload` each time the app comes back from the background, so a screen reads what it missed. */
export function useReloadOnResume(reload: () => void): void {
  const latest = useRef(reload);
  useEffect(() => {
    latest.current = reload;
  });
  useEffect(() => onReturnFromBackground(() => latest.current()), []);
}
