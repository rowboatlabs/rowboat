import AsyncStorage from '@react-native-async-storage/async-storage';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as Notifications from 'expo-notifications';

import type { RpcClient } from '@x/client';

import type { SpacesOrg } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';

// Push notifications, phone side: ask permission, mint the Expo push token,
// and register {token, level} with the paired Mac — the Mac's mention watcher
// does the sending (see core/spaces/phone-push.ts). Levels are global v1.

export type PushLevel = 'off' | 'mentions' | 'dms' | 'all';
export const PUSH_LEVELS: { key: PushLevel; label: string; detail: string }[] = [
  { key: 'all', label: 'Everything', detail: 'Every message in your spaces and DMs' },
  { key: 'dms', label: 'DMs and mentions', detail: 'Direct messages, @you and @here' },
  { key: 'mentions', label: 'Mentions only', detail: '@you and @here' },
  { key: 'off', label: 'Off', detail: 'No push notifications' },
];

const LEVEL_KEY = 'rowboat.push.level.v1';
const DEFAULT_LEVEL: PushLevel = 'dms';

// The space the user is looking at right now — a push about it is noise
// (Slack: no banner for the open conversation). Screens set/clear it.
let activeSpaceId: string | null = null;
export function setActiveSpace(spaceId: string | null): void {
  activeSpaceId = spaceId;
}

// A push the app knows is nothing to tell (2026-12-22, desktop #1806 on the
// phone: an agent's "Ready." to a huddle starting). Set by the in-app banners,
// which hold the orgs' clients; a push while the app is open is rare, since
// Harbor skips one for a member connected anywhere, but a socket can lag it.
type QuietPush = (data: { orgId?: string; spaceId?: string; threadRootId?: string }, body: string) => Promise<boolean>;
let quietPush: QuietPush | null = null;
export function setQuietPush(check: QuietPush | null): void {
  quietPush = check;
}

// Foreground presentation: banners while the app is open, except for the
// space on screen.
Notifications.setNotificationHandler({
  handleNotification: async (notification) => {
    const data = notification.request.content.data as { orgId?: string; spaceId?: string; threadRootId?: string } | undefined;
    const quiet = !!data && !!quietPush && (await quietPush(data, notification.request.content.body ?? '').catch(() => false));
    const suppress = quiet || Boolean(activeSpaceId && data?.spaceId === activeSpaceId);
    return {
      shouldShowBanner: !suppress,
      shouldShowList: !suppress,
      shouldPlaySound: false,
      shouldSetBadge: false,
    };
  },
});

export async function getPushLevel(): Promise<PushLevel> {
  try {
    const raw = await AsyncStorage.getItem(LEVEL_KEY);
    return (raw as PushLevel | null) ?? DEFAULT_LEVEL;
  } catch {
    return DEFAULT_LEVEL;
  }
}

export async function setPushLevel(level: PushLevel): Promise<void> {
  await AsyncStorage.setItem(LEVEL_KEY, level).catch(() => {});
}

/** Permission + Expo push token. Null when denied or unavailable (simulator). */
export async function getPushToken(): Promise<string | null> {
  if (!Device.isDevice) return null; // simulators cannot receive remote pushes
  const existing = await Notifications.getPermissionsAsync();
  let granted = existing.granted;
  if (!granted && existing.canAskAgain) {
    granted = (await Notifications.requestPermissionsAsync()).granted;
  }
  if (!granted) return null;
  const projectId: string | undefined =
    Constants.expoConfig?.extra?.eas?.projectId ?? Constants.easConfig?.projectId;
  if (!projectId) return null;
  try {
    const { data } = await Notifications.getExpoPushTokenAsync({ projectId });
    return data;
  } catch {
    return null;
  }
}

/** Send the current token+level to the paired Mac. Safe to call repeatedly. */
export async function registerWithMac(rpc: RpcClient): Promise<'registered' | 'no-permission' | 'unavailable'> {
  const level = await getPushLevel();
  const token = await getPushToken();
  if (!token) return Device.isDevice ? 'no-permission' : 'unavailable';
  await rpc.call('phone:push:register', {
    token,
    level,
    deviceName: Device.deviceName ?? undefined,
  });
  return 'registered';
}

/**
 * Register this device with every org's Harbor (the real sender —
 * apps/harbor/CONTRACT.md, the push bullet). Permission is requested on the first call after sign-in.
 */
export async function registerWithHarbor(
  orgs: SpacesOrg[],
  getAccessToken: (opts?: { forceRefresh?: boolean }) => Promise<string>,
): Promise<'registered' | 'no-permission' | 'unavailable' | 'error'> {
  const level = await getPushLevel();
  const token = await getPushToken();
  if (!token) return Device.isDevice ? 'no-permission' : 'unavailable';
  const results = await Promise.all(
    orgs.map((org) =>
      new SpacesClient({ baseUrl: `https://${org.address}`, token: getAccessToken })
        .registerPush({ token, level })
        .then(() => true)
        .catch(() => false),
    ),
  );
  // Every org refused/failed = the registration did NOT land — say so.
  return results.some(Boolean) ? 'registered' : 'error';
}

/** Sign-out: forget this device on every org (the member's level stays). Best-effort. */
export async function unregisterFromHarbor(
  orgs: SpacesOrg[],
  getAccessToken: (opts?: { forceRefresh?: boolean }) => Promise<string>,
): Promise<void> {
  const token = await getPushToken().catch(() => null);
  if (!token) return;
  await Promise.all(
    orgs.map((org) =>
      new SpacesClient({ baseUrl: `https://${org.address}`, token: getAccessToken }).unregisterPush(token).catch(() => {}),
    ),
  );
}
