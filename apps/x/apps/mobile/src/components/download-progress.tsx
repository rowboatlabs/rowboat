import { useCallback, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Text, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { downloadErrorText } from '@/lib/spaces/file-download';
import type { OnProgress } from '@/lib/spaces/open-blob';
import { useColors } from '@/theme/colors';

// One way to show a download (2026-12-22): a pill floats over the screen with
// the percentage while the bytes come down, then the share sheet or Photos
// takes over; a failure is an alert that says why. A tapped attachment used
// to give no sign anything was happening until the share sheet appeared.

/** undefined = idle; null = downloading, size unknown; 0–1 = the fraction downloaded. */
export type DownloadState = number | null | undefined;

export function useDownload() {
  const [progress, setProgress] = useState<DownloadState>(undefined);
  const busy = useRef(false);

  /**
   * Download, hide the pill, then act on the file (the share sheet must not
   * open under a pill that is still counting). One at a time: a second tap
   * while one runs is ignored. Errors from either step alert under `failTitle`.
   */
  const run = useCallback(async <T,>(download: (onProgress: OnProgress) => Promise<T>, then: (value: T) => Promise<void> | void, failTitle: string) => {
    if (busy.current) return;
    busy.current = true;
    setProgress(null);
    try {
      const value = await download((fraction) => setProgress(fraction));
      setProgress(undefined);
      await then(value);
    } catch (err) {
      Alert.alert(failTitle, downloadErrorText(err));
    } finally {
      busy.current = false;
      setProgress(undefined);
    }
  }, []);

  return { run, progress, active: progress !== undefined };
}

export function progressLabel(progress: DownloadState): string {
  return typeof progress === 'number' ? `Downloading ${Math.round(progress * 100)}%` : 'Downloading…';
}

/** Floats at the bottom of its screen while `progress` is set. */
export function DownloadPill({ progress, dark }: { progress: DownloadState; dark?: boolean }) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  if (progress === undefined) return null;
  const fg = dark ? '#fff' : colors.label;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 72, alignItems: 'center' }}>
      <View
        accessibilityRole="progressbar"
        accessibilityLabel={progressLabel(progress)}
        style={{
          flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, height: 40, borderRadius: 20, borderCurve: 'continuous',
          backgroundColor: dark ? 'rgba(255,255,255,0.18)' : colors.secondaryBackground,
          boxShadow: dark ? undefined : '0 2px 12px rgba(0,0,0,0.15)',
        }}
      >
        <ActivityIndicator size="small" color={fg} />
        <Text style={{ fontSize: 15, fontWeight: '500', color: fg, fontVariant: ['tabular-nums'] }}>{progressLabel(progress)}</Text>
      </View>
    </View>
  );
}
