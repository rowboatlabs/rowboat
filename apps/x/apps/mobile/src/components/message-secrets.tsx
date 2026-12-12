import * as Clipboard from 'expo-clipboard';
import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { ActivityIndicator, Alert, Platform, Pressable, Text, TextInput, View } from 'react-native';
import type { Message } from '@rowboat/spaces-protocol';

import { Image } from '@/components/sf-image';
import type { SpacesClient } from '@/lib/spaces/client';
import { FormSheet, useFieldStyle } from '@/components/task-sheets';
import { readersLabel, validSecretName, type DraftSecret } from '@/lib/spaces/message-secrets';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The composer's Add secret sheet, its chips, and the card on a posted
// message (2026-12-12, #1477; desktop message-secrets.tsx). Rules are in
// lib/spaces/message-secrets.ts. The value field is a secure field with
// autofill and the keyboard's suggestions off; nothing here keeps a value past
// the composer's memory, and a posted message shows only names and readers:
// the phone has no Reveal (2026-12-12), so a key is never on a phone's screen
// once it is sent. A reader copies one instead: the value is read from Harbor
// on the tap and goes straight to the clipboard, which is how an owner takes
// the Rowboat key Harbor hands back after an in-chat setup (#1476) to the
// platform that runs the agent.

const MONO = Platform.select({ ios: 'Menlo', default: 'monospace' });

export function AddSecretSheet({ visible, readers, names, me, initialName, onAdd, onClose }: {
  visible: boolean;
  /** Who the draft mentions, who will read it. */
  readers: string[];
  names: ReadonlyMap<string, string>;
  me: string;
  /** A suggested name, e.g. the key a setup card waits for. */
  initialName?: string;
  onAdd: (secret: DraftSecret) => void;
  onClose: () => void;
}) {
  const colors = useColors();
  const field = useFieldStyle();
  const [name, setName] = useState<string | null>(null);
  const [value, setValue] = useState('');
  const shownName = name ?? initialName ?? '';
  // Trimmed when checked and added, not as it is typed: rewriting a field mid-keystroke drops characters.
  const trimmed = shownName.trim();
  const nameOk = validSecretName(trimmed);
  const ready = readers.length > 0 && nameOk && value.length > 0;
  // Each opening starts empty: the value must not outlive the sheet.
  const close = () => {
    setName(null);
    setValue('');
    onClose();
  };
  return (
    <FormSheet
      visible={visible}
      title="Add a secret"
      confirm="Add"
      ready={ready}
      onClose={close}
      onSubmit={async () => {
        onAdd({ name: trimmed, value });
        setName(null);
        setValue('');
      }}
    >
      <View style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 4 }}>
        <Image source="sf:key.fill" style={{ width: 15, height: 15, marginTop: 2 }} tintColor={readers.length > 0 ? colors.secondaryLabel : colors.destructive} />
        <Text style={{ flex: 1, ...type.caption, lineHeight: 18, color: readers.length > 0 ? colors.secondaryLabel : colors.destructive }}>
          {readers.length === 0
            ? 'Mention who should read it first: only the people and agents your message mentions can read it.'
            : `Only ${readersLabel(readers, names, me)} can read it. Everyone else sees its name, not its value.`}
        </Text>
      </View>
      {readers.length > 0 ? (
        <>
          <TextInput
            autoFocus={!initialName}
            accessibilityLabel="Name"
            value={shownName}
            onChangeText={setName}
            placeholder="OPENAI_API_KEY"
            placeholderTextColor={colors.tertiaryLabel}
            autoCapitalize="characters"
            autoCorrect={false}
            spellCheck={false}
            maxLength={64}
            style={{ ...field, fontFamily: MONO, fontSize: 15 }}
          />
          {trimmed && !nameOk ? (
            <Text style={{ ...type.caption, color: colors.destructive, paddingHorizontal: 4, marginTop: -6 }}>Letters, digits and underscores, not starting with a digit.</Text>
          ) : null}
          <TextInput
            autoFocus={!!initialName}
            accessibilityLabel="Value"
            value={value}
            onChangeText={setValue}
            placeholder="Paste the value"
            placeholderTextColor={colors.tertiaryLabel}
            secureTextEntry
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            textContentType="none"
            importantForAutofill="no"
            maxLength={8192}
            style={{ ...field, fontFamily: MONO, fontSize: 15 }}
          />
        </>
      ) : null}
    </FormSheet>
  );
}

/** What this message will share, and with whom, removable before sending. */
export function DraftSecretChips({ secrets, readers, names, me, onRemove }: {
  secrets: DraftSecret[];
  readers: string[];
  names: ReadonlyMap<string, string>;
  me: string;
  onRemove: (secret: DraftSecret) => void;
}) {
  const colors = useColors();
  if (secrets.length === 0) return null;
  return (
    <View style={{ flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 6, paddingTop: 10 }}>
      {secrets.map((s) => (
        <View
          key={s.name}
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 5, paddingLeft: 8, paddingRight: 4, paddingVertical: 4,
            borderRadius: 8, borderCurve: 'continuous', backgroundColor: colors.background, borderWidth: 0.5, borderColor: colors.separator,
          }}
        >
          <Image source="sf:key.fill" style={{ width: 11, height: 11 }} tintColor={colors.secondaryLabel} />
          <Text numberOfLines={1} style={{ fontFamily: MONO, fontSize: 13, color: colors.label, maxWidth: 180 }}>{s.name}</Text>
          <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel={`Remove ${s.name}`} onPress={() => onRemove(s)} style={{ padding: 2 }}>
            <Image source="sf:xmark.circle.fill" style={{ width: 15, height: 15 }} tintColor={colors.tertiaryLabel} />
          </Pressable>
        </View>
      ))}
      <Text style={{ ...type.caption, color: readers.length === 0 ? colors.destructive : colors.secondaryLabel }}>
        {readers.length === 0 ? 'Mention who should read it' : `Only ${readersLabel(readers, names, me)}`}
      </Text>
    </View>
  );
}

/** The card on a posted message: its secrets' names and readers, never a value. */
export function MessageSecretsCard({ message, names, me, onCopy }: {
  message: Pick<Message, 'secrets'>;
  names?: ReadonlyMap<string, string>;
  me: string;
  /** Read one secret to the clipboard: offered only to a reader. */
  onCopy?: (name: string) => Promise<void>;
}) {
  const colors = useColors();
  const secrets = message.secrets;
  if (!secrets) return null;
  const reader = onCopy !== undefined && secrets.readers.includes(me);
  return (
    <View style={{ marginTop: 6, gap: 4, alignItems: 'flex-start' }}>
      {secrets.names.map((name) => (
        <View
          key={name}
          accessibilityLabel={`Secret ${name}`}
          style={{
            flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 9, paddingVertical: 5,
            borderRadius: 8, borderCurve: 'continuous', backgroundColor: colors.secondaryBackground,
          }}
        >
          <Image source="sf:key.fill" style={{ width: 11, height: 11 }} tintColor={colors.secondaryLabel} />
          <Text style={{ fontFamily: MONO, fontSize: 13, color: colors.label }}>{name}</Text>
          <Text style={{ fontSize: 13, letterSpacing: 1, color: colors.tertiaryLabel }}>••••••</Text>
          {reader ? <CopySecret name={name} onCopy={onCopy!} /> : null}
        </View>
      ))}
      <Text style={{ ...type.caption, color: colors.tertiaryLabel }}>Only {readersLabel(secrets.readers, names ?? new Map(), me)} can read {secrets.names.length === 1 ? 'it' : 'them'}</Text>
    </View>
  );
}

function CopySecret({ name, onCopy }: { name: string; onCopy: (name: string) => Promise<void> }) {
  const colors = useColors();
  const [state, setState] = useState<'idle' | 'busy' | 'copied'>('idle');
  const copy = async () => {
    if (state === 'busy') return;
    setState('busy');
    try {
      await onCopy(name);
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setState('copied');
      setTimeout(() => setState('idle'), 1500);
    } catch (err) {
      setState('idle');
      Alert.alert('Couldn’t copy it', err instanceof Error ? err.message : String(err));
    }
  };
  return (
    <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel={`Copy ${name}`} onPress={() => void copy()} style={{ marginLeft: 4 }}>
      {state === 'busy' ? (
        <ActivityIndicator size="small" />
      ) : (
        <Text style={{ fontSize: 13, fontWeight: '600', color: colors.accent }}>{state === 'copied' ? 'Copied' : 'Copy'}</Text>
      )}
    </Pressable>
  );
}

/** A secret this message handed you, read from Harbor and put on the clipboard: never rendered, never kept. */
export async function copyMessageSecret(client: SpacesClient, message: Pick<Message, 'spaceId' | 'id'>, name: string): Promise<void> {
  await Clipboard.setStringAsync(await client.readMessageSecret(message.spaceId, message.id, name));
}
