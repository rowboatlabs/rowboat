import { Stack, router } from 'expo-router';
import { DrawerActions } from 'expo-router/react-navigation';
import { Pressable, useColorScheme } from 'react-native';
import { Image } from '@/components/sf-image';

// Spaces is a stack inside the drawer: the org/space list → a space's chat
// pushes with a native back button (same shape as the notes section).
// The tabs sit under every Spaces screen (2026-12-16, Gagan: no back button
// on New agent): a screen opened from the sidebar, a notification or a link
// started a stack of its own, with nothing to go back to.
export const unstable_settings = { initialRouteName: '(tabs)' };

export default function SpacesLayout() {
  const colorScheme = useColorScheme();
  const tint = colorScheme === 'dark' ? '#ffffff' : '#000000';
  return (
    <Stack
      screenOptions={{
        headerShadowVisible: false,
        headerTintColor: tint,
        // iOS 26: content scrolls under a see-through bar and fades out
        // softly instead of meeting a hard edge. Screens inset themselves
        // (contentInsetAdjustmentBehavior / header height).
        // Android has no automatic content inset, so content slid under the
        // header there; it gets a solid header instead (2026-10-28).
        headerTransparent: process.env.EXPO_OS !== 'android',
        scrollEdgeEffects: { top: 'soft' },
      }}
    >
      {/* The tabs (Home, DMs, Activity, More, search) share this header; the focused tab sets its title and right button. */}
      <Stack.Screen
        name="(tabs)"
        options={({ navigation }) => ({
          title: 'Spaces',
          headerLeft: () => (
            <Pressable
              onPress={() => navigation.dispatch(DrawerActions.openDrawer())}
              hitSlop={10}
              // Android's header sets the title flush against the left button (2026-10-28).
              style={process.env.EXPO_OS === 'android' ? { marginRight: 20 } : undefined}
            >
              <Image source="sf:line.3.horizontal" style={{ width: 22, height: 22 }} tintColor={tint} />
            </Pressable>
          ),
          headerRight: () => (
            <Pressable onPress={() => router.push('/spaces/activity')} hitSlop={10}>
              <Image source="sf:bell" style={{ width: 21, height: 21 }} tintColor={tint} />
            </Pressable>
          ),
        })}
      />
      <Stack.Screen name="activity" options={{ title: 'Activity', headerBackButtonDisplayMode: 'minimal' }} />
      {/* Title set by the screen from its params; native back chevron, no label. */}
      <Stack.Screen name="chat" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="thread" options={{ title: 'Thread', headerBackButtonDisplayMode: 'minimal' }} />
      {/* A huddle covers the screen, like a call (2026-12-12, docs/huddles.md). */}
      <Stack.Screen name="huddle" options={{ presentation: 'fullScreenModal', headerShown: false }} />
      {/* A first huddle's intro, once, as a sheet before the start screen (2026-12-14, lib/huddle/intro.ts). */}
      <Stack.Screen name="huddle-intro" options={{ presentation: 'modal', headerShown: false }} />
      <Stack.Screen name="files" options={{ title: 'Files', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="file" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="video" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="search" options={{ title: 'Search', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="settings" options={{ title: 'Settings', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="notifications" options={{ title: 'Notifications', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="availability" options={{ title: 'Status & availability', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="account" options={{ title: 'Account', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="blocked" options={{ title: 'Blocked users', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="join" options={{ title: 'Join a space', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="invite" options={{ title: 'Invite people', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="member" options={{ title: 'Profile', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="members" options={{ title: 'Members', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="add-people" options={{ title: 'Add people', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="new-space" options={{ title: 'New space', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="new-poll" options={{ title: 'New poll', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="forward" options={{ title: 'Forward', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="saved" options={{ title: 'Pinned and saved', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="agents" options={{ title: 'Agents', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="new-agent" options={{ title: 'New agent', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="connect-agent" options={{ title: 'Connect an agent', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="agent" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="threads" options={{ title: 'Threads', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="my-threads" options={{ title: 'Your threads', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="tasks" options={{ title: 'Tasks', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="task" options={{ title: 'Task', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="new-task" options={{ title: 'New task', headerBackButtonDisplayMode: 'minimal' }} />
      {/* A space's calendar (2026-12-12, #1446): the list, one event, and the form, which is a sheet as iOS Calendar's New Event is. */}
      <Stack.Screen name="calendar" options={{ title: 'Calendar', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="calendar-event" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="calendar-edit" options={{ title: 'New Event', presentation: 'modal' }} />
      <Stack.Screen name="my-tasks" options={{ title: 'My tasks', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="chart" options={{ title: 'Org chart', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="position" options={{ title: 'Position', headerBackButtonDisplayMode: 'minimal' }} />
      {/* A space's connections (2026-12-12, #1465): the list, one connection, what it posts, and connecting an app, which is a sheet as a picker is. */}
      <Stack.Screen name="connections" options={{ title: 'Connections', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="connection" options={{ title: '', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="connection-posts" options={{ title: 'What It Posts', headerBackButtonDisplayMode: 'minimal' }} />
      <Stack.Screen name="connect-app" options={{ title: 'Connect an App', presentation: 'modal' }} />
      <Stack.Screen name="browse" options={{ title: 'Browse spaces', headerBackButtonDisplayMode: 'minimal' }} />
    </Stack>
  );
}
