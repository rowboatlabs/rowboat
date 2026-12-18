import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

// The native side of a huddle's audio (ios/HuddleAudioModule.swift): iOS only,
// since huddles are on the iPhone app (2026-12-12). Elsewhere it is absent and
// every call here does nothing.

export type AudioRoute = { kind: 'speaker' | 'phone' | 'bluetooth' | 'headphones' | 'airplay' | 'other'; name: string };

type Native = {
  configure(): void;
  setAudioEnabled(enabled: boolean): void;
  currentRoute(): AudioRoute;
  addListener(event: 'onRouteChange', listener: (route: AudioRoute) => void): { remove(): void };
};

// Null on Android and the web, and in a build from before this module.
const native = process.env.EXPO_OS === 'ios' ? requireOptionalNativeModule<Native>('HuddleAudio') : null;

export const huddleAudioAvailable = native !== null;

/** Sets the call's audio to start on the speaker, with Bluetooth allowed; before the call connects. */
export function configureHuddleAudio(): void {
  native?.configure();
}

/**
 * Whether the call's audio may run: off for a call made ahead, so it opens no mic; on at Start.
 * A no-op without the module.
 */
export function setHuddleAudioEnabled(enabled: boolean): void {
  native?.setAudioEnabled(enabled);
}

export function currentAudioRoute(): AudioRoute {
  return native?.currentRoute() ?? { kind: 'speaker', name: 'Speaker' };
}

export function onAudioRouteChange(listener: (route: AudioRoute) => void): () => void {
  const sub = native?.addListener('onRouteChange', listener);
  return () => sub?.remove();
}

/** The system's route picker; tapping it opens iOS's list of speakers and headsets. */
export const RoutePickerView: ComponentType<ViewProps & { tint?: string }> | null = native ? requireNativeView('HuddleAudio') : null;
