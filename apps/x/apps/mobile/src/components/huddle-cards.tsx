import { Linking, Pressable, Text, View } from 'react-native';

import { Image } from '@/components/sf-image';
import { activityWords, type HuddleProgress, type HuddleRecap, type HuddleTaskStatus } from '@/lib/spaces/huddle';
import { useColors, type Colors } from '@/theme/colors';

// A huddle's messages as cards (2026-12-10, desktop #1455 on the phone; the
// reading is lib/spaces/huddle.ts). The recap stands in for the summary that
// starts the thread; the tasks card for the message that hands the agent its
// list, with each task's state and link and a line for where the work is.
// The desktop's actions on the card (Add a task, Try again, Carry on) are not
// here yet: Stop and approvals are the thread's own rows on the phone.

const plain = (s: string) => s.replace(/\*\*|__|`/g, '');

function Card({ children }: { children: React.ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ marginTop: 4, padding: 12, gap: 10, maxWidth: 460, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground }}>
      {children}
    </View>
  );
}

/** The summary that starts a huddle's thread. */
export function HuddleRecapCard({ recap }: { recap: HuddleRecap }) {
  const colors = useColors();
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <Image source="sf:waveform" style={{ width: 15, height: 15 }} contentFit="contain" tintColor={colors.secondaryLabel} />
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Huddle with {recap.agentName}</Text>
      </View>
      {recap.sections.length === 0 ? <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>Nothing to report.</Text> : null}
      {recap.sections.map((s) => (
        <View key={s.label} style={{ gap: 3 }}>
          <Text style={{ fontSize: 12, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase', color: colors.secondaryLabel }}>{s.label}</Text>
          {s.lines.map((line, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 6 }}>
              <Text style={{ fontSize: 14, lineHeight: 20, color: colors.tertiaryLabel }}>•</Text>
              <Text style={{ flex: 1, fontSize: 14, lineHeight: 20, color: colors.label }}>{plain(line)}</Text>
            </View>
          ))}
        </View>
      ))}
    </Card>
  );
}

function progressLine(progress: HuddleProgress, name: string, total: number, doneCount: number, colors: Colors): { icon: string; text: string; tone: string } {
  switch (progress.kind) {
    case 'working':
      return {
        icon: 'sf:ellipsis',
        text: progress.current !== null ? `${name} is on task ${progress.current} · ${activityWords(progress.activity)}` : `${name} is working · ${activityWords(progress.activity)}`,
        tone: colors.secondaryLabel,
      };
    case 'needs':
      return { icon: 'sf:hand.raised', text: `${name} needs you${progress.activity ? `: ${progress.activity}` : ''}`, tone: colors.label };
    case 'queued':
      return { icon: 'sf:clock', text: `Waiting for ${name} to pick these up`, tone: colors.secondaryLabel };
    case 'failed':
      return { icon: 'sf:exclamationmark.circle', text: progress.error ? `${name} couldn’t finish: ${progress.error}` : `${name} couldn’t finish`, tone: colors.destructive };
    case 'done':
      return { icon: 'sf:checkmark.circle.fill', text: total === 1 ? 'Done' : `All ${total} done`, tone: colors.success };
    case 'ended':
      return { icon: 'sf:pause.circle', text: `${progress.stopped ? 'Stopped' : 'Ended early'} · ${total - doneCount} left`, tone: colors.secondaryLabel };
  }
}

/** The message that hands the agent the huddle's tasks. */
export function HuddleTasksCard({ agentName, tasks, progress }: { agentName: string; tasks: readonly HuddleTaskStatus[]; progress: HuddleProgress | null }) {
  const colors = useColors();
  const doneCount = tasks.filter((t) => t.done).length;
  const line = progress ? progressLine(progress, agentName, tasks.length, doneCount, colors) : null;
  const current = progress?.kind === 'working' ? progress.current : null;
  return (
    <Card>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' }}>
        <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Tasks for {agentName}</Text>
        <Text style={{ fontSize: 13, color: colors.secondaryLabel, fontVariant: ['tabular-nums'] }}>{doneCount}/{tasks.length}</Text>
      </View>
      <View style={{ gap: 8 }}>
        {tasks.map((t) => (
          <View key={t.n} testID="huddle-task" style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 8 }}>
            <Image
              source={t.done ? 'sf:checkmark.circle.fill' : t.n === current ? 'sf:circle.dotted' : 'sf:circle'}
              style={{ width: 17, height: 17, marginTop: 1 }}
              contentFit="contain"
              tintColor={t.done ? colors.success : colors.tertiaryLabel}
            />
            <View style={{ flex: 1, gap: 2 }}>
              <Text style={{ fontSize: 14, lineHeight: 19, color: t.done ? colors.secondaryLabel : colors.label }}>
                <Text style={{ fontWeight: '600' }}>{t.kind === 'pr' ? 'PR' : 'Issue'} · </Text>
                {plain(t.title)}
              </Text>
              {t.link ? (
                <Pressable hitSlop={6} onPress={() => void Linking.openURL(t.link!).catch(() => {})} accessibilityRole="link">
                  <Text numberOfLines={1} style={{ fontSize: 13, color: colors.secondaryLabel, textDecorationLine: 'underline' }}>{t.link.replace(/^https?:\/\/(www\.)?/, '')}</Text>
                </Pressable>
              ) : null}
            </View>
          </View>
        ))}
      </View>
      {line ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 2 }}>
          <Image source={line.icon} style={{ width: 14, height: 14 }} contentFit="contain" tintColor={line.tone} />
          <Text numberOfLines={2} style={{ flex: 1, fontSize: 13, color: line.tone }}>{line.text}</Text>
        </View>
      ) : null}
    </Card>
  );
}

/** An agent's reply that only says tasks are done. */
export function HuddleDoneLine({ numbers }: { numbers: number[] }) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
      <Image source="sf:checkmark.circle.fill" style={{ width: 14, height: 14 }} contentFit="contain" tintColor={colors.secondaryLabel} />
      <Text style={{ fontSize: 14, color: colors.secondaryLabel }}>Done: task {numbers.join(', ')}</Text>
    </View>
  );
}
