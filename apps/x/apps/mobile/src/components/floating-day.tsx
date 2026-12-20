import { useCallback, useRef, useState } from 'react';
import { View, type ViewToken } from 'react-native';
import Animated, { FadeIn, FadeOut } from 'react-native-reanimated';
import type { Message } from '@rowboat/spaces-protocol';

import { DayChip, dayLabel } from '@/components/space-message';
import { floatingDayRow, type MeasuredDivider } from '@/lib/spaces/floating-day';

// The day of the top of the stream, floating 8pt under the header once that
// day's divider has scrolled away (2026-12-11, desktop #1635 "calm session
// view", issue #1636), as Messages and Slack do. The list is virtualized, so
// only the mounted dividers are measured (on scroll, already throttled); a
// row on screen stands in when none is mounted.

type Row = { message: Message; newDay: boolean };
type Measurable = { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void };

export function useFloatingDay(rows: readonly Row[], topInset: number, getList: () => Measurable | null | undefined) {
  const dividers = useRef(new Map<number, View>());
  const firstVisible = useRef<number | null>(null);
  const [label, setLabel] = useState<string | null>(null);

  /** The ref for row `index`'s divider: the same callback per index, so a redrawn row doesn't detach and reattach it (2026-12-20, #1449). */
  const refs = useRef(new Map<number, (node: View | null) => void>());
  const dividerRef = useCallback((index: number) => {
    let ref = refs.current.get(index);
    if (!ref) {
      ref = (node: View | null) => {
        if (node) dividers.current.set(index, node);
        else dividers.current.delete(index);
      };
      refs.current.set(index, ref);
    }
    return ref;
  }, []);

  const measure = useCallback(() => {
    const list = getList();
    if (!list) return;
    const mounted = [...dividers.current];
    const inWindow = (node: Measurable) => new Promise<{ y: number; h: number }>((resolve) => node.measureInWindow((_x, y, _w, h) => resolve({ y, h })));
    void Promise.all([inWindow(list), ...mounted.map(([, node]) => inWindow(node))]).then(([top, ...frames]) => {
      const measured: MeasuredDivider[] = mounted.map(([index], i) => ({ index, top: frames[i]!.y, bottom: frames[i]!.y + frames[i]!.h }));
      const row = floatingDayRow(measured, top!.y + topInset + 8, firstVisible.current);
      const at = row === null ? undefined : rows[row];
      setLabel(at ? dayLabel(at.message.postedAt) : null);
    });
  }, [rows, topInset, getList]);

  const onViewableItemsChanged = useRef(({ viewableItems }: { viewableItems: ViewToken[] }) => {
    const indexes = viewableItems.map((t) => t.index).filter((i): i is number => i !== null);
    firstVisible.current = indexes.length ? Math.min(...indexes) : null;
  }).current;

  return { dividerRef, measure, onViewableItemsChanged, label };
}

export function FloatingDay({ label, top }: { label: string | null; top: number }) {
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: top + 8, left: 0, right: 0, alignItems: 'center', zIndex: 4 }}>
      {label ? <Animated.View key={label} entering={FadeIn.duration(120)} exiting={FadeOut.duration(120)} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <DayChip label={label} floating />
      </Animated.View> : null}
    </View>
  );
}
