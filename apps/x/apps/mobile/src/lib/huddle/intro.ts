import AsyncStorage from '@react-native-async-storage/async-storage';

// A first huddle's intro, shown once (2026-12-14, huddle onboarding): the first tap on Huddle opens
// the two-step intro (app/spaces/huddle-intro.tsx), which goes on to the start screen; every later
// tap opens the start screen. Seen when it is finished or skipped, not when it is swiped away.

export const HAS_SEEN_HUDDLE_ONBOARDING = 'rowboat.huddle.hasSeenHuddleOnboarding.v1';

let seen: boolean | undefined;

/** Whether the intro has been seen. A storage that can't be read counts as seen: nothing stands between a person and a call. */
export async function hasSeenHuddleOnboarding(): Promise<boolean> {
  if (seen !== undefined) return seen;
  const raw = await AsyncStorage.getItem(HAS_SEEN_HUDDLE_ONBOARDING).catch(() => '1');
  seen = raw === '1';
  return seen;
}

export async function markHuddleOnboardingSeen(): Promise<void> {
  seen = true;
  await AsyncStorage.setItem(HAS_SEEN_HUDDLE_ONBOARDING, '1').catch(() => {});
}

/** Where the Huddle button goes: the intro the first time, then the start screen. */
export async function huddleEntry(): Promise<'/spaces/huddle-intro' | '/spaces/huddle'> {
  return (await hasSeenHuddleOnboarding()) ? '/spaces/huddle' : '/spaces/huddle-intro';
}
