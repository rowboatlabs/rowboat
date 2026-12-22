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
  addListener(event: 'onVoiceMic', listener: (e: { audio: string; level: number }) => void): { remove(): void };
  addListener(event: 'onVoiceClip', listener: (e: { kind: 'start' | 'end'; id: string }) => void): { remove(): void };
  addListener(event: 'onVoiceInterrupted', listener: () => void): { remove(): void };
  startVoice?(): Promise<void>;
  stopVoice?(): void;
  setVoiceMuted?(muted: boolean): void;
  playClip?(id: string, base64: string): Promise<void>;
  clearClips?(): void;
  voiceLevels?(): { mic: number; out: number };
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

// A group huddle's own speech loop (2026-12-22, #1798, ios/HuddleVoice.swift): the mic as 16 kHz PCM
// for speech-to-text, and each agent's lines played as clips, on one engine that cancels their voices
// out of the mic. Absent in a build from before it, where a group can't be started.
export const huddleVoiceAvailable = typeof native?.startVoice === 'function';

export type HuddleVoiceHandlers = {
  /** About a tenth of a second of the mic: 16 kHz, 16-bit PCM in base64, and how loud, 0 to 1. */
  onMic: (audio: string, level: number) => void;
  /** A clip began to sound, or played to its end. A clip that was cleared says neither. */
  onClip: (kind: 'start' | 'end', id: string) => void;
  /** A phone call or Siri took the audio. */
  onInterrupted: () => void;
};

/** Opens the mic and the speaker; the returned function closes both. */
export async function startHuddleVoice(handlers: HuddleVoiceHandlers): Promise<() => void> {
  if (!native?.startVoice) throw new Error('Update Rowboat to huddle with a group from your phone.');
  const subs = [
    native.addListener('onVoiceMic', (e) => handlers.onMic(e.audio, e.level)),
    native.addListener('onVoiceClip', (e) => handlers.onClip(e.kind, e.id)),
    native.addListener('onVoiceInterrupted', () => handlers.onInterrupted()),
  ];
  try {
    await native.startVoice();
  } catch (err) {
    subs.forEach((s) => s.remove());
    throw err;
  }
  return () => {
    subs.forEach((s) => s.remove());
    native?.stopVoice?.();
  };
}

export const huddleVoice = {
  setMuted: (muted: boolean) => native?.setVoiceMuted?.(muted),
  play: (id: string, base64: string) => native?.playClip?.(id, base64) ?? Promise.resolve(),
  clear: () => native?.clearClips?.(),
  levels: () => native?.voiceLevels?.() ?? { mic: 0, out: 0 },
};

/** The system's route picker; tapping it opens iOS's list of speakers and headsets. */
export const RoutePickerView: ComponentType<ViewProps & { tint?: string }> | null = native ? requireNativeView('HuddleAudio') : null;
