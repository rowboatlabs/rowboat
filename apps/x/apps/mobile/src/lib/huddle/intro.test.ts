import { beforeEach, describe, expect, it, vi } from 'vitest';

// The intro shows once (2026-12-14): the first Huddle tap, never again once finished or skipped.

const store = new Map<string, string>();
const failing = { get: false, set: false };
vi.mock('@react-native-async-storage/async-storage', () => ({
  default: {
    getItem: async (k: string) => {
      if (failing.get) throw new Error('disk');
      return store.get(k) ?? null;
    },
    setItem: async (k: string, v: string) => {
      if (failing.set) throw new Error('disk');
      store.set(k, v);
    },
  },
}));

/** A fresh launch: the module's memory is new, the disk is kept. */
const launch = async () => {
  vi.resetModules();
  return import('./intro');
};

describe('huddle intro, shown once', () => {
  beforeEach(() => {
    store.clear();
    failing.get = failing.set = false;
  });

  it('opens the intro on the first tap, and the start screen once it is seen', async () => {
    const intro = await launch();
    expect(await intro.huddleEntry()).toBe('/spaces/huddle-intro');
    // Swiped away without finishing or skipping: it is offered again.
    expect(await intro.huddleEntry()).toBe('/spaces/huddle-intro');
    await intro.markHuddleOnboardingSeen();
    expect(await intro.huddleEntry()).toBe('/spaces/huddle');
    expect(store.get(intro.HAS_SEEN_HUDDLE_ONBOARDING)).toBe('1');
  });

  it('stays seen after a relaunch', async () => {
    await (await launch()).markHuddleOnboardingSeen();
    const again = await launch();
    expect(await again.hasSeenHuddleOnboarding()).toBe(true);
    expect(await again.huddleEntry()).toBe('/spaces/huddle');
  });

  it('never stands in front of a call when storage fails', async () => {
    failing.get = true;
    expect(await (await launch()).huddleEntry()).toBe('/spaces/huddle');
  });

  it('is seen for this launch even when it can’t be saved', async () => {
    failing.set = true;
    const intro = await launch();
    await intro.markHuddleOnboardingSeen();
    expect(await intro.huddleEntry()).toBe('/spaces/huddle');
  });
});
