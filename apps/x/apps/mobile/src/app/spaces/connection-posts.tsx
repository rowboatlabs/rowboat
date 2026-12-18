import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as Haptics from 'expo-haptics';
import { useEffect, useMemo, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import { CONNECTION_TRIGGERS_MAX, type ConnectionTriggerType } from '@rowboat/spaces-protocol';
import type { ConfigField } from '@x/spaces-client/dist/connection-display.js';

import { Chevron, Group, Row, RowSwitch, Tick } from '@/components/grouped';
import {
  draftProblems,
  draftsFor,
  fieldsByType,
  rememberConnection,
  toggleDraft,
  triggersToSave,
  withdrawnTriggers,
  type TriggerDraft,
} from '@/lib/spaces/connections';
import { friendlyError } from '@/lib/spaces/errors';
import { useOrg, useOrgClient } from '@/lib/spaces/invites';
import { appEventsOf, useConnections } from '@/lib/spaces/use-connections';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';
import { SkeletonRows } from '@/components/skeleton';

// What a connection posts (spec §8 Space connections, 2026-12-12, #1465; the
// desktop editor's "What it posts"): the app's kinds of event, each with the
// settings its trigger needs, drawn from the JSON Schema the app publishes
// (spaces-client connection-display.ts). Saved as a whole, as Harbor takes the
// set: what is left out stops being listened for.
export default function ConnectionPostsScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; id: string }>();
  const client = useOrgClient(params.org);
  const admin = useOrg(params.org)?.role === 'admin';
  const connection = useConnections(params.org, params.space)?.connections.find((c) => c.id === params.id);
  const [types, setTypes] = useState<ConnectionTriggerType[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<TriggerDraft[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [saving, setSaving] = useState(false);
  // The triggers as they stood when the screen opened: a later read must not undo what is being chosen.
  const [saved] = useState(connection?.triggers ?? []);
  const app = connection?.app.slug;
  const appName = connection?.app.name ?? 'The app';

  useEffect(() => {
    if (!app) return;
    let gone = false;
    appEventsOf(client, params.org, app).then(
      (list) => {
        if (gone) return;
        setTypes(list);
        setDrafts(draftsFor(saved, fieldsByType(list)));
      },
      (err: unknown) => !gone && setError(friendlyError(err, "You're offline. What it can post loads when you're back online.")),
    );
    return () => {
      gone = true;
    };
  }, [client, params.org, app, saved]);

  const fields = useMemo(() => fieldsByType(types ?? []), [types]);
  const withdrawn = types ? withdrawnTriggers(saved, fields) : [];
  const tooMany = drafts.length > CONNECTION_TRIGGERS_MAX;
  const invalid = drafts.some((d) => Object.keys(draftProblems(d, fields)).length > 0);

  const save = async () => {
    setAttempted(true);
    if (!types || tooMany || invalid || saving) {
      if (invalid && process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Error);
      return;
    }
    setSaving(true);
    try {
      rememberConnection(params.org, await client.updateSpaceConnection(params.space, params.id, { triggers: triggersToSave(drafts, fields) }));
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      router.back();
    } catch (err) {
      // As Harbor worded it ("Issue created needs team_id").
      Alert.alert('Couldn’t save', friendlyError(err, "You're offline. Try again when you're back online."));
      setSaving(false);
    }
  };

  const setValue = (draftId: number, key: string, value: string | boolean) =>
    setDrafts((prev) => prev.map((d) => (d.id === draftId ? { ...d, values: { ...d.values, [key]: value } } : d)));

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      contentContainerStyle={{ padding: 16, paddingBottom: 48, gap: 24 }}
    >
      <Stack.Screen
        options={{
          title: 'What It Posts',
          headerRight: admin
            ? () =>
                saving ? (
                  <ActivityIndicator />
                ) : (
                  <Pressable hitSlop={10} disabled={!types} onPress={() => void save()}>
                    <Text style={{ ...type.bodyStrong, color: types ? colors.label : colors.tertiaryLabel }}>Save</Text>
                  </Pressable>
                )
            : undefined,
        }}
      />
      {error ? <Text style={{ ...type.caption, color: colors.destructive, textAlign: 'center' }}>{error}</Text> : null}
      {!types && !error ? <SkeletonRows count={5} leading="none" /> : null}
      {types && types.length === 0 ? <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center' }}>{appName} has no events a space can receive.</Text> : null}

      {types && types.length > 0 ? (
        <Group
          label="Kinds of event"
          footer={tooMany ? `A connection listens for at most ${CONNECTION_TRIGGERS_MAX} kinds of event.` : `Each one you choose is posted in the space as it happens in ${appName}.`}
        >
          {types.map((t, i) => {
            const on = drafts.some((d) => d.slug === t.slug);
            return (
              <Row key={t.slug} first={i === 0} disabled={!admin || saving} onPress={() => setDrafts((prev) => toggleDraft(prev, t.slug, !on, fields))}>
                <View style={{ flex: 1, paddingVertical: 9, gap: 2 }}>
                  <Text style={{ ...type.body, color: colors.label }}>{t.name}</Text>
                  {t.description ? <Text numberOfLines={3} style={{ ...type.caption, color: colors.secondaryLabel }}>{t.description}</Text> : null}
                  {/* A polled event is not pushed by the app, so it arrives late (connection.ts `delivery`). */}
                  {t.delivery === 'poll' ? <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Checked on a timer, so it arrives with a delay.</Text> : null}
                </View>
                <Tick on={on} />
              </Row>
            );
          })}
        </Group>
      ) : null}

      {/* The same event for two teams is two triggers (Harbor tells them apart by config), so each has its own settings. */}
      {types
        ? drafts.map((draft) => {
            const t = types.find((x) => x.slug === draft.slug);
            const list = fields.get(draft.slug) ?? [];
            if (!t || list.length === 0) return null;
            const problems = attempted ? draftProblems(draft, fields) : {};
            return (
              <Group key={draft.id} label={`${t.name} settings`} footer={Object.values(problems)[0]}>
                {list.map((field, i) => (
                  <FieldRow key={field.key} first={i === 0} field={field} value={draft.values[field.key]} problem={!!problems[field.key]} editable={admin && !saving} onChange={(v) => setValue(draft.id, field.key, v)} />
                ))}
              </Group>
            );
          })
        : null}

      {withdrawn.length > 0 ? (
        <Text style={{ ...type.caption, lineHeight: 18, color: colors.secondaryLabel, paddingHorizontal: 16 }}>
          {appName} no longer offers {withdrawn.map((t) => t.name).join(', ')}. Saving removes {withdrawn.length === 1 ? 'it' : 'them'}.
        </Text>
      ) : null}
    </ScrollView>
  );
}

/** One setting of a trigger: text and numbers typed, a yes/no as a switch, a choice from an action sheet. */
function FieldRow({ first, field, value, problem, editable, onChange }: {
  first: boolean;
  field: ConfigField;
  value: string | boolean | undefined;
  problem: boolean;
  editable: boolean;
  onChange: (value: string | boolean) => void;
}) {
  const colors = useColors();
  const name = (
    <Text numberOfLines={1} style={{ ...type.body, color: problem ? colors.destructive : colors.label, maxWidth: '45%' }}>
      {field.label}
    </Text>
  );
  if (field.kind === 'boolean') {
    return (
      <Row first={first}>
        <Text style={{ flex: 1, ...type.body, color: colors.label }}>{field.label}</Text>
        <RowSwitch label={field.label} value={value === true} disabled={!editable} onValueChange={onChange} />
      </Row>
    );
  }
  if (field.kind === 'enum') {
    const options = (field.options ?? []).map((o) => (typeof o === 'string' ? o : JSON.stringify(o)));
    const index = typeof value === 'string' && value !== '' ? Number(value) : -1;
    const choose = () => {
      const all = [field.required ? undefined : 'Not set', ...options].filter((o): o is string => o !== undefined);
      const pick = (i: number) => {
        const at = field.required ? i : i - 1;
        if (i < 0 || i >= all.length) return;
        onChange(at < 0 ? '' : String(at));
      };
      if (process.env.EXPO_OS === 'ios') {
        ActionSheetIOS.showActionSheetWithOptions({ title: field.label, message: field.description, options: [...all, 'Cancel'], cancelButtonIndex: all.length }, pick);
        return;
      }
      Alert.alert(field.label, field.description, [...all.map((text, i) => ({ text, onPress: () => pick(i) })), { text: 'Cancel', style: 'cancel' as const }], { cancelable: true });
    };
    return (
      <Row first={first} disabled={!editable} onPress={choose}>
        {name}
        <Text numberOfLines={1} style={{ flex: 1, textAlign: 'right', ...type.body, color: index >= 0 ? colors.secondaryLabel : colors.tertiaryLabel }}>
          {index >= 0 ? options[index] : field.required ? 'Choose' : 'Not set'}
        </Text>
        <Chevron />
      </Row>
    );
  }
  return (
    <Row first={first}>
      {name}
      <TextInput
        value={typeof value === 'string' ? value : ''}
        onChangeText={onChange}
        editable={editable}
        placeholder={field.required ? 'Required' : field.description ? 'Optional' : 'Not set'}
        placeholderTextColor={problem ? colors.destructive : colors.tertiaryLabel}
        keyboardType={field.kind === 'number' ? 'numbers-and-punctuation' : 'default'}
        autoCapitalize="none"
        autoCorrect={false}
        returnKeyType="done"
        style={{ flex: 1, textAlign: 'right', paddingVertical: 12, ...type.body, color: colors.label }}
      />
    </Row>
  );
}
