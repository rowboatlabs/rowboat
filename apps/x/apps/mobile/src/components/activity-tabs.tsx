import { SegmentedControl } from '@expo/ui/community/segmented-control';
import * as Haptics from 'expo-haptics';

// Activity's three tabs (2026-12-22, #1777; the desktop's ActivityTabs from
// #1776): what was said to you, what is planned, and what is owed, across
// every space you are in. A segmented control at the head of the list, as a
// space's Calendar switches Upcoming and Past: the bottom bar already holds
// Activity, and a second bar of tabs would not read as part of it. "Mark all
// read" and the filter pills belong to Messages alone.

export type ActivityTab = 'messages' | 'calendar' | 'tasks';
const TABS: readonly ActivityTab[] = ['messages', 'calendar', 'tasks'];

export function ActivityTabs({ value, onChange }: { value: ActivityTab; onChange: (next: ActivityTab) => void }) {
  return (
    <SegmentedControl
      values={['Messages', 'Calendar', 'Tasks']}
      selectedIndex={TABS.indexOf(value)}
      onChange={(e) => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onChange(TABS[e.nativeEvent.selectedSegmentIndex] ?? 'messages');
      }}
      style={{ marginHorizontal: 16 }}
    />
  );
}
