import * as Haptics from 'expo-haptics';
import { useEffect, useState, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { describeChartOps, type ChartProposal, type Member, type Position } from '@rowboat/spaces-protocol';

import { Avatar } from '@/components/avatar';
import { BottomSheet } from '@/components/bottom-sheet';
import { Image } from '@/components/sf-image';
import { TaskExcerpt, TaskStatusDot } from '@/components/task-parts';
import { FormSheet, SHEET, SheetBar, useFieldStyle } from '@/components/task-sheets';
import type { SpacesClient } from '@/lib/spaces/client';
import { applyProposal, describeOps, dimmed, dismissProposal, holderKind, positionWork, proposalStateLabel, refreshChart, useChart, useProposal, type ChartFilter } from '@/lib/spaces/chart';
import { friendlyError } from '@/lib/spaces/errors';
import { memberLabel } from '@/lib/spaces/profiles';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The org chart's parts on the phone (2026-12-01, "pods, org charts and
// tasks"; harbor spec §5 Pods and the org chart): who holds a position, a
// position's row in the outline, the sheet a position is named in, and the
// card on the message a chart proposal rides on, with the sheet that applies
// or dismisses it. Harbor decides every change; its refusal is shown as it
// comes back.

const LINK_BLUE = '#0a84ff';
const OFFLINE = "You're offline. Try again when you're back online.";

/** A small outlined word beside a title: "Lead", "DRI", "Autonomous", "Archived". */
export function ChartTag({ children }: { children: string }) {
  const colors = useColors();
  return (
    <View style={{ height: 18, paddingHorizontal: 6, justifyContent: 'center', borderRadius: 9, borderWidth: 1, borderColor: colors.separator }}>
      <Text style={{ fontSize: 11, fontWeight: '600', color: colors.secondaryLabel }}>{children}</Text>
    </View>
  );
}

/**
 * Who holds a position: their face and name, with the word that says an
 * agent is one, as in Tasks. No one is "Open".
 */
export function Holder({ memberId, members, me, size = 20 }: { memberId: string | undefined; members: ReadonlyMap<string, Member>; me?: string; size?: number }) {
  const colors = useColors();
  if (!memberId) return <Text numberOfLines={1} style={{ ...type.caption, color: colors.tertiaryLabel }}>Open</Text>;
  const member = members.get(memberId);
  const name = member ? memberLabel(member) : 'Unknown member';
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 1 }}>
      <Avatar id={memberId} name={name} size={size} url={member?.avatarUrl} />
      <Text numberOfLines={1} style={{ ...type.caption, color: colors.secondaryLabel, flexShrink: 1 }}>{name}</Text>
      {memberId === me ? <Text style={{ fontSize: 11, color: colors.tertiaryLabel }}>you</Text> : null}
      {member?.kind === 'agent' ? <Text style={{ fontSize: 11, color: colors.tertiaryLabel }}>Agent</Text> : null}
    </View>
  );
}

/** One position in the outline: its title, who holds it, and the task in hand, or that it is idle. */
export function PositionRow({ position, members, me, filter, first, dri = false, onOpen }: {
  position: Position;
  members: ReadonlyMap<string, Member>;
  me: string;
  filter: ChartFilter;
  first: boolean;
  /** Its holder is the DRI of the pod's channel (2026-12-02), the agent that runs it: tagged "DRI". */
  dri?: boolean;
  onOpen: () => void;
}) {
  const colors = useColors();
  const work = positionWork(position);
  const kind = holderKind(position, members);
  return (
    <Pressable
      accessibilityLabel={`${position.title}${position.lead ? ', lead' : ''}. ${kind === 'open' ? 'Open' : members.get(position.holder!)?.displayName ?? 'Held'}${dri ? ', DRI' : ''}. ${work.text}`}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onOpen();
      }}
      style={({ pressed }) => ({ backgroundColor: pressed ? colors.secondaryBackground : 'transparent', opacity: dimmed(filter, kind) ? 0.35 : 1 })}
    >
      {first ? null : <View style={{ height: 0.5, backgroundColor: colors.separator }} />}
      <View style={{ paddingVertical: 10, paddingRight: 14, gap: 5 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, fontWeight: '600', color: colors.label }}>{position.title}</Text>
          {position.lead ? <ChartTag>Lead</ChartTag> : null}
          {dri ? <ChartTag>DRI</ChartTag> : null}
        </View>
        <Holder memberId={position.holder} members={members} me={me} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          {work.status ? <TaskStatusDot status={work.status} /> : <View style={{ width: 8, height: 8, borderRadius: 4, borderWidth: 1, borderColor: colors.separator }} />}
          <Text numberOfLines={1} style={{ flex: 1, ...type.caption, color: work.status ? colors.secondaryLabel : colors.tertiaryLabel }}>{work.text}</Text>
        </View>
      </View>
    </Pressable>
  );
}

/** A position's title, typed: naming a new position, or renaming one. Harbor's refusal stays in the sheet with what was typed. */
export function PositionTitleSheet({ visible, heading, confirm, initial, about, onSubmit, onClose }: {
  visible: boolean;
  heading: string;
  confirm: string;
  /** What the field opens with: a position's own title, when renaming. */
  initial?: string;
  about?: string;
  /** Throws to keep the sheet open. */
  onSubmit: (title: string) => Promise<void>;
  onClose: () => void;
}) {
  const colors = useColors();
  const field = useFieldStyle();
  // What is being typed, or null while the field is the position's own title.
  const [title, setTitle] = useState<string | null>(null);
  const value = title ?? initial ?? '';
  const close = () => {
    setTitle(null);
    onClose();
  };
  return (
    <FormSheet visible={visible} title={heading} confirm={confirm} ready={value.trim().length > 0 && value.trim() !== (initial ?? '')} onClose={close} onSubmit={() => onSubmit(value.trim())}>
      {about ? <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>{about}</Text> : null}
      <TextInput
        autoFocus
        accessibilityLabel="Position title"
        value={value}
        onChangeText={setTitle}
        placeholder="Title, like Backend Engineer"
        placeholderTextColor={colors.tertiaryLabel}
        maxLength={120}
        style={{ ...field, fontWeight: '600' }}
      />
    </FormSheet>
  );
}

const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });

/**
 * The card on the message a chart proposal rides on (an agent's, or a
 * member's who may not apply it). It replaces the body, which is Harbor's
 * text for it. It shows the proposal as it stands: `chart_proposal` events
 * are folded onto it by id. Tapping it opens the changes, in plain words,
 * with Apply and Dismiss.
 */
export function ChartProposalCard({ client, org, proposal: posted, members }: {
  client: SpacesClient;
  org: string;
  proposal: ChartProposal;
  members: ReadonlyMap<string, Member>;
}) {
  const colors = useColors();
  const proposal = useProposal(org, posted);
  const [open, setOpen] = useState(false);
  const state = proposalStateLabel(proposal);
  const nameOf = (id: string) => {
    const m = members.get(id);
    return m ? memberLabel(m) : 'Unknown member';
  };
  return (
    <>
      <Pressable
        accessibilityLabel={`Proposed chart change: ${describeChartOps(proposal.ops)}. ${state ?? 'Open'}. Review`}
        onPress={() => {
          if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
          setOpen(true);
        }}
        style={({ pressed }) => ({
          alignSelf: 'stretch', marginTop: 4, marginBottom: 2, paddingHorizontal: 12, paddingVertical: 11, gap: 6,
          borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator,
          backgroundColor: pressed ? colors.separator : colors.secondaryBackground,
        })}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
          <Image source="sf:point.3.connected.trianglepath.dotted" style={{ width: 15, height: 15 }} contentFit="contain" tintColor={colors.secondaryLabel} />
          <Text style={{ flex: 1, ...type.caption, fontWeight: '600', color: colors.secondaryLabel }}>Proposed chart change</Text>
          {state ? <ChartTag>{state}</ChartTag> : null}
        </View>
        <Text style={{ fontSize: 16, fontWeight: '600', lineHeight: 21, color: state ? colors.tertiaryLabel : colors.label }}>{describeChartOps(proposal.ops)}</Text>
        {proposal.note ? <TaskExcerpt body={proposal.note} /> : null}
        {state && proposal.decidedBy ? (
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>
            {state} by {nameOf(proposal.decidedBy.memberId)}{proposal.decidedAt ? ` on ${day(proposal.decidedAt)}` : ''}
          </Text>
        ) : (
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Nothing on the chart changes until a person who manages these pods applies it.</Text>
        )}
        <Text style={{ fontSize: 13, fontWeight: '500', color: LINK_BLUE }}>{state ? 'See the changes' : 'Review the changes'}</Text>
      </Pressable>
      <ChartProposalSheet visible={open} client={client} org={org} proposal={proposal} nameOf={nameOf} onClose={() => setOpen(false)} />
    </>
  );
}

function SheetButton({ label, primary, disabled, busy, onPress }: { label: string; primary?: boolean; disabled?: boolean; busy?: boolean; onPress: () => void }) {
  const colors = useColors();
  return (
    <Pressable
      disabled={disabled || busy}
      onPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
        onPress();
      }}
      style={({ pressed }) => ({
        flex: 1, height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 14, borderCurve: 'continuous',
        borderWidth: 1, borderColor: primary ? colors.label : colors.separator, backgroundColor: primary ? colors.label : 'transparent',
        opacity: disabled || pressed ? 0.5 : 1,
      })}
    >
      {busy ? <ActivityIndicator size="small" color={primary ? colors.background : colors.label} /> : <Text style={{ ...type.bodyStrong, color: primary ? colors.background : colors.label }}>{label}</Text>}
    </Pressable>
  );
}

/**
 * A proposal's changes in plain words, one line each, with Apply and
 * Dismiss while it is open. Apply sends the proposal's own changes with its
 * id, so Harbor marks it applied in the same step; applying is a person's
 * act and Harbor says who may, so when it refuses, what it said is shown
 * here and the proposal stays open.
 */
function ChartProposalSheet({ visible, client, org, proposal, nameOf, onClose }: {
  visible: boolean;
  client: SpacesClient;
  org: string;
  proposal: ChartProposal;
  nameOf: (memberId: string) => string;
  onClose: () => void;
}) {
  const colors = useColors();
  const { chart, loaded } = useChart(org);
  const [busy, setBusy] = useState<'apply' | 'dismiss' | null>(null);
  const [error, setError] = useState<string | null>(null);
  // The changes name pods and positions by id: the chart gives them their names.
  useEffect(() => {
    if (visible && !loaded) void refreshChart(client, org).catch(() => {});
  }, [visible, loaded, client, org]);
  const lines = describeOps(proposal.ops, chart, nameOf);
  const state = proposalStateLabel(proposal);
  const close = () => {
    setError(null);
    onClose();
  };
  const run = (which: 'apply' | 'dismiss', work: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(which);
    setError(null);
    work().then(
      () => {
        if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
        close();
      },
      // Harbor's own words: "only an admin, or the person who leads qa or a pod above it, can change it".
      (err: unknown) => setError(friendlyError(err, OFFLINE)),
    ).finally(() => setBusy(null));
  };
  return (
    <BottomSheet visible={visible} onClose={close} maxHeight={0.86} style={{ ...SHEET, backgroundColor: colors.background }}>
      <View style={{ gap: 12, padding: 6 }}>
        <SheetBar title="" left="Close" onLeft={close} busy={false} />
        <View style={{ gap: 4 }}>
          <Text accessibilityRole="header" style={{ ...type.title, color: colors.label }}>Proposed chart change</Text>
          <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>
            {describeChartOps(proposal.ops)}, proposed by {nameOf(proposal.by.memberId)} on {day(proposal.at)}.
          </Text>
        </View>
        {proposal.note ? (
          <Text style={{ paddingHorizontal: 12, paddingVertical: 9, borderRadius: 10, overflow: 'hidden', backgroundColor: colors.secondaryBackground, fontSize: 14, lineHeight: 20, color: colors.label }}>
            {proposal.note}
          </Text>
        ) : null}
        <ScrollView style={{ flexGrow: 0, maxHeight: 300 }}>
          {lines.map((line, i) => (
            <View key={i} style={{ flexDirection: 'row', gap: 10, paddingVertical: 7 }}>
              <Text style={{ width: 18, ...type.caption, lineHeight: 20, textAlign: 'right', color: colors.tertiaryLabel, fontVariant: ['tabular-nums'] }}>{i + 1}</Text>
              <View style={{ flex: 1, gap: 1 }}>
                <Text style={{ fontSize: 15, lineHeight: 20, color: colors.label }}>{line.text}</Text>
                {line.detail ? <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel }}>{line.detail}</Text> : null}
              </View>
            </View>
          ))}
        </ScrollView>
        {error ? <Text accessibilityRole="alert" selectable style={{ ...type.caption, lineHeight: 18, color: colors.destructive }}>{error}</Text> : null}
        {state ? (
          <Text style={{ ...type.caption, color: colors.secondaryLabel }}>
            {state}{proposal.decidedBy ? ` by ${nameOf(proposal.decidedBy.memberId)}` : ''}{proposal.decidedAt ? ` on ${day(proposal.decidedAt)}` : ''}.
          </Text>
        ) : (
          <View style={{ gap: 8 }}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <SheetButton label="Dismiss" busy={busy === 'dismiss'} disabled={busy !== null} onPress={() => run('dismiss', () => dismissProposal(client, org, proposal))} />
              <SheetButton primary label="Apply" busy={busy === 'apply'} disabled={busy !== null} onPress={() => run('apply', () => applyProposal(client, org, proposal))} />
            </View>
            <Text style={{ fontSize: 12, lineHeight: 16, color: colors.tertiaryLabel }}>Applying makes every change, or none.</Text>
          </View>
        )}
      </View>
    </BottomSheet>
  );
}

/** A quiet section heading with what sits at its end. */
export function ChartSection({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const colors = useColors();
  return (
    <View style={{ gap: 6 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 24 }}>
        <Text style={{ flex: 1, ...type.section, fontSize: 12, fontWeight: '600', color: colors.secondaryLabel }}>{title}</Text>
        {action}
      </View>
      {children}
    </View>
  );
}
