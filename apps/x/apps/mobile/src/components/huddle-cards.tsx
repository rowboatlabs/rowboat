import { useMemo } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';
import { huddleRecapAgents } from '@x/spaces-client/dist/huddle-post.js';

import { AgentOrb } from '@/components/avatar';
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

// Each part of the summary's mark (2026-12-14, Gagan: the recap should "look much better"): done in green,
// still broken in red, asked for in the label's grey, so the three read apart at a glance.
function sectionMark(label: string, colors: Colors): { icon: string; tint: string } {
  if (label === 'Done') return { icon: 'sf:checkmark.circle.fill', tint: colors.success };
  if (label === 'Still broken') return { icon: 'sf:exclamationmark.circle.fill', tint: colors.destructive };
  return { icon: 'sf:text.bubble.fill', tint: colors.secondaryLabel };
}

// The subtitle's words for each part: "1 asked for" doesn't read, so asks are counted as requests.
const count = (n: number, label: string) => (label === 'Asked for' ? `${n} ${n === 1 ? 'request' : 'requests'}` : `${n} ${label.toLowerCase()}`);

/**
 * The summary that starts a huddle's thread (2026-12-14, Gagan: "make the after-huddle message look much
 * better"): led by the agent's orb, as the desktop's (renderer huddle-message.tsx), in the calendar card's
 * shape, with a line counting each part and the parts set apart by hairlines.
 */
/** At most this many of a group's orbs; the title names them all (2026-12-20, Gagan; the desktop's since #1724). */
const MAX_ORBS = 3;

export function HuddleRecapCard({ recap, memberNames }: { recap: HuddleRecap; memberNames: ReadonlyMap<string, string> }) {
  const colors = useColors();
  // The summary names the agents and nothing else; each orb takes the metal of the member by that name,
  // and a group's "Atlas, Nova and Sparta" is three (spaces-client's huddleRecapAgents, 2026-12-22, #1798).
  const agents = useMemo(() => huddleRecapAgents(recap.agentName, memberNames), [recap.agentName, memberNames]);
  const lines = recap.sections.reduce((n, s) => n + s.lines.length, 0);
  const subtitle = lines === 0 ? 'Nothing to report' : recap.sections.map((s) => count(s.lines.length, s.label)).join(' · ');
  return (
    <View style={{ marginTop: 4, maxWidth: 460, borderRadius: 16, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, padding: 12 }}>
        {agents.length > 1 ? (
          <View style={{ flexDirection: 'row' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
            {agents.slice(0, MAX_ORBS).map((a, i) => (
              <View key={a.id} style={{ marginLeft: i === 0 ? 0 : -12, borderRadius: 19, borderWidth: 2, borderColor: colors.secondaryBackground }}>
                <AgentOrb id={a.id} size={34} />
              </View>
            ))}
          </View>
        ) : <AgentOrb id={agents[0]!.id} size={44} />}
        <View style={{ flex: 1, gap: 2 }}>
          <Text style={{ fontSize: 16, fontWeight: '600', letterSpacing: -0.2, color: colors.label }} accessibilityRole="header">Huddle with {recap.agentName}</Text>
          <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>{subtitle}</Text>
        </View>
      </View>
      {recap.sections.map((s) => {
        const mark = sectionMark(s.label, colors);
        return (
          <View key={s.label} style={{ borderTopWidth: 0.5, borderTopColor: colors.separator, paddingHorizontal: 12, paddingTop: 10, paddingBottom: 12, gap: 6 }}>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <Image source={mark.icon} style={{ width: 14, height: 14 }} contentFit="contain" tintColor={mark.tint} />
              <Text style={{ fontSize: 13, fontWeight: '600', color: colors.secondaryLabel }}>{s.label}</Text>
            </View>
            {s.lines.map((line, i) => (
              <View key={i} style={{ flexDirection: 'row', alignItems: 'flex-start', gap: 10, paddingLeft: 4 }}>
                <View style={{ width: 5, height: 5, borderRadius: 2.5, marginTop: 8.5, backgroundColor: colors.tertiaryLabel }} />
                <Text style={{ flex: 1, fontSize: 15, lineHeight: 21, color: colors.label }}>{plain(line)}</Text>
              </View>
            ))}
          </View>
        );
      })}
    </View>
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

/**
 * The message that wakes the agent when a huddle starts (2026-12-22, desktop #1724): one quiet line for what
 * happened, as the desktop's, rather than the instructions to the agent it is.
 */
export function HuddleStartedLine() {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }} testID="huddle-started">
      <Image source="sf:waveform" style={{ width: 15, height: 15 }} contentFit="contain" tintColor={colors.secondaryLabel} />
      <Text style={{ fontSize: 15, color: colors.secondaryLabel }}>Huddle started</Text>
    </View>
  );
}
