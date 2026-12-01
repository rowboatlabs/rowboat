import { Stack, router, useLocalSearchParams } from 'expo-router';
import { useEffect, useState } from 'react';
import { ScrollView, Text, TextInput, View } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { Chevron, Glyph, Group, PrimaryButton, Row } from '@/components/grouped';
import { DueField, MemberLine, MemberPickSheet } from '@/components/task-sheets';
import { loadRoster, peekRoster, saveRoster } from '@/lib/spaces/cache';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrgClient } from '@/lib/spaces/invites';
import { memberLabel } from '@/lib/spaces/profiles';
import { createTask } from '@/lib/spaces/tasks';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Opening a task (2026-12-01, "pods, org charts and tasks"; harbor spec §7
// Tasks; the desktop's task-dialog.tsx): what is wanted, what done looks
// like, who it is for, who checks it, and when it is wanted by. Only the
// title is needed. Giving it to anyone but yourself is what makes Harbor post
// its card in the space, so the footer says who will be told before the
// person saves, and that nothing is posted when no one will be. What a task
// is part of and waits on is set on the desktop; the phone shows both.
export default function NewTaskScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; title?: string; me: string; kind?: string }>();
  const { org, space, me } = params;
  const client = useOrgClient(org);
  const spaceLabel = params.title ? (params.kind === 'direct' ? params.title : `#${params.title}`) : 'this space';

  const [roster, setRoster] = useState<Member[]>(() => peekRoster(org, space) ?? []);
  useEffect(() => {
    let cancelled = false;
    void loadRoster(org, space).then((saved) => {
      if (!cancelled && saved) setRoster((prev) => (prev.length ? prev : saved));
    });
    client
      .listMembers(space)
      .then((list) => {
        if (cancelled) return;
        setRoster(list);
        saveRoster(org, space, list);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, org, space]);

  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [assignee, setAssignee] = useState<string | undefined>(undefined);
  const [reviewer, setReviewer] = useState<string | undefined>(undefined);
  const [due, setDue] = useState<string | undefined>(undefined);
  const [picking, setPicking] = useState<'assignee' | 'reviewer' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const canCreate = title.trim().length > 0 && !busy;
  const memberOf = (id: string | undefined) => (id ? roster.find((m) => m.id === id) : undefined);
  const given = memberOf(assignee);
  const tell = assignee && assignee !== me
    ? `${given ? memberLabel(given) : 'They'} will get a message in ${spaceLabel} about this task.`
    : !assignee ? 'With no assignee, any member can take it. No message is posted.' : undefined;

  const create = async () => {
    if (!canCreate) return;
    setBusy(true);
    setError(null);
    const words = description.trim();
    try {
      await createTask(client, org, space, {
        title: title.trim(),
        ...(words ? { description: words } : {}),
        ...(assignee ? { assignee } : {}),
        ...(reviewer ? { reviewer } : {}),
        ...(due ? { due } : {}),
      });
      router.back();
    } catch (err) {
      // What was typed stays for another try, under Harbor's words.
      setError(friendlyError(err, "You're offline. Try again when you're back online."));
      setBusy(false);
    }
  };

  const field = { paddingVertical: 13, ...type.body, color: colors.label } as const;
  const memberRow = (which: 'assignee' | 'reviewer', label: string, value: string | undefined, none: string, first: boolean) => {
    const member = memberOf(value);
    return (
      <Row first={first} onPress={() => setPicking(which)}>
        {member ? (
          <MemberLine member={member} />
        ) : (
          <>
            <Glyph icon="sf:person" />
            <Text style={{ flex: 1, ...type.body, color: colors.tertiaryLabel }}>{none}</Text>
          </>
        )}
        <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>{label}</Text>
        <Chevron />
      </Row>
    );
  };

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={{ padding: 16, paddingBottom: 40, gap: 24 }}
    >
      <Stack.Screen options={{ title: 'New task' }} />
      <Group>
        <View style={{ paddingHorizontal: 14 }}>
          <TextInput
            autoFocus
            accessibilityLabel="Title"
            value={title}
            onChangeText={(text) => {
              setTitle(text);
              setError(null);
            }}
            placeholder="What needs doing?"
            placeholderTextColor={colors.tertiaryLabel}
            maxLength={200}
            style={{ ...field, fontWeight: '600' }}
          />
        </View>
        <View style={{ height: 0.5, marginLeft: 14, backgroundColor: colors.separator }} />
        <View style={{ paddingHorizontal: 14 }}>
          <TextInput
            multiline
            accessibilityLabel="Description"
            value={description}
            onChangeText={setDescription}
            placeholder="What does done look like?"
            placeholderTextColor={colors.tertiaryLabel}
            maxLength={10_000}
            textAlignVertical="top"
            style={{ ...field, minHeight: 92 }}
          />
        </View>
      </Group>

      <Group footer={tell}>
        {memberRow('assignee', 'Assignee', assignee, 'Unassigned', true)}
        {memberRow('reviewer', 'Reviewer', reviewer, 'No reviewer', false)}
        <View style={{ height: 0.5, marginLeft: 54, backgroundColor: colors.separator }} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 46, paddingHorizontal: 14 }}>
          <Glyph icon="sf:calendar" />
          <View style={{ flex: 1, alignItems: 'flex-start' }}>
            <DueField value={due} onChange={(next) => setDue(next ?? undefined)} />
          </View>
          <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Due</Text>
        </View>
      </Group>

      {error ? <Text accessibilityRole="alert" selectable style={{ ...type.caption, lineHeight: 18, color: colors.destructive, paddingHorizontal: 16 }}>{error}</Text> : null}
      <PrimaryButton label={busy ? 'Creating' : 'Create'} busy={busy} disabled={!canCreate} onPress={() => void create()} />

      <MemberPickSheet visible={picking === 'assignee'} title="Assignee" members={roster} value={assignee} clearLabel="Unassigned" onPick={setAssignee} onClose={() => setPicking(null)} />
      <MemberPickSheet visible={picking === 'reviewer'} title="Reviewer" members={roster} value={reviewer} clearLabel="No reviewer" onPick={setReviewer} onClose={() => setPicking(null)} />
    </ScrollView>
  );
}
