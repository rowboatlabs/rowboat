import * as Haptics from 'expo-haptics';
import { useState } from 'react';
import { Pressable, ScrollView, Switch, Text, View } from 'react-native';

import { BottomSheet } from '@/components/bottom-sheet';
import { Image } from '@/components/sf-image';
import { describePick, withPick, type Offer, type OptionValues } from '@/lib/spaces/agent-options';
import { useColors } from '@/theme/colors';

// The caret beside an agent's name and the sheet it opens (2026-12-10,
// desktop agent-chip.tsx from #1507; the rules are lib/spaces/agent-options.ts).
// Unopened, the caret says nothing; a dot marks picks made for this message.

/** The caret, small, beside a name on the line above the box. */
export function AgentOptionsCaret({ name, offer, usual, picked, onChange }: {
  name: string;
  offer: Offer;
  /** What the message runs on with no picks. */
  usual: OptionValues;
  /** Picks for this message: only what differs from `usual`. */
  picked: OptionValues;
  onChange: (next: OptionValues) => void;
}) {
  const colors = useColors();
  const [open, setOpen] = useState(false);
  const changed = Object.keys(picked).length > 0;
  return (
    <>
      <Pressable
        hitSlop={10}
        onPress={() => setOpen(true)}
        accessibilityRole="button"
        accessibilityLabel={changed ? `${name}: ${offer.options.filter((o) => picked[o.key] !== undefined).map((o) => describePick(o, picked[o.key]!)).join(', ')}` : `${name}'s options`}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 2, paddingHorizontal: 2 }}
      >
        <Image source="sf:chevron.down" style={{ width: 10, height: 10 }} contentFit="contain" tintColor={colors.secondaryLabel} />
        {changed ? <View testID="agent-picks-dot" style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: colors.label }} /> : null}
      </Pressable>
      <AgentOptionsSheet visible={open} onClose={() => setOpen(false)} name={name} offer={offer} usual={usual} picked={picked} onChange={onChange} />
    </>
  );
}

/** A chip for an agent the draft mentions: its name and the caret. */
export function AgentOptionsChip(props: Parameters<typeof AgentOptionsCaret>[0]) {
  const colors = useColors();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingLeft: 10, paddingRight: 6, height: 26, borderRadius: 13, backgroundColor: colors.secondaryBackground }}>
      <Text style={{ fontSize: 13, fontWeight: '600', color: colors.label }}>{props.name}</Text>
      <AgentOptionsCaret {...props} />
    </View>
  );
}

function AgentOptionsSheet({ visible, onClose, name, offer, usual, picked, onChange }: { visible: boolean; onClose: () => void; name: string; offer: Offer; usual: OptionValues; picked: OptionValues; onChange: (next: OptionValues) => void }) {
  const colors = useColors();
  const current = { ...usual, ...picked };
  const pick = (key: string, value: string | boolean) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    onChange(withPick(picked, usual, key, value));
  };
  const changed = Object.keys(picked).length > 0;
  return (
    <BottomSheet visible={visible} onClose={onClose} maxHeight={0.7}
      style={{ marginHorizontal: 12, marginBottom: 40, padding: 10, gap: 4, borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.background }}
    >
      <View style={{ paddingHorizontal: 10, paddingTop: 6, paddingBottom: 4, gap: 2 }}>
        <Text style={{ fontSize: 16, fontWeight: '600', color: colors.label }}>{name}</Text>
        <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>For this message. Without changes it runs on the usual settings.</Text>
      </View>
      <ScrollView contentContainerStyle={{ gap: 8, paddingBottom: 4 }}>
        {offer.options.map((option) =>
          option.type === 'toggle' ? (
            <View key={option.key} style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 46, paddingHorizontal: 10 }}>
              <Text style={{ fontSize: 16, color: colors.label }}>{option.label}</Text>
              <Switch value={current[option.key] === true} onValueChange={(on) => pick(option.key, on)} />
            </View>
          ) : (
            <View key={option.key} style={{ gap: 2 }}>
              <Text style={{ fontSize: 12, fontWeight: '600', letterSpacing: 0.3, textTransform: 'uppercase', color: colors.secondaryLabel, paddingHorizontal: 10, paddingTop: 6 }}>{option.label}</Text>
              {option.choices.map((choice) => {
                const chosen = current[option.key] === choice.id;
                return (
                  <Pressable
                    key={choice.id}
                    onPress={() => pick(option.key, choice.id)}
                    accessibilityRole="button"
                    accessibilityState={{ selected: chosen }}
                    style={({ pressed }) => ({
                      flexDirection: 'row', alignItems: 'center', minHeight: 44, paddingHorizontal: 10, borderRadius: 12, borderCurve: 'continuous',
                      backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
                    })}
                  >
                    <Text style={{ flex: 1, fontSize: 16, color: colors.label }}>
                      {choice.label}
                      {usual[option.key] === choice.id ? <Text style={{ fontSize: 13, color: colors.tertiaryLabel }}>  usual</Text> : null}
                    </Text>
                    {chosen ? <Image source="sf:checkmark" style={{ width: 15, height: 15 }} contentFit="contain" tintColor={colors.label} /> : null}
                  </Pressable>
                );
              })}
            </View>
          ),
        )}
      </ScrollView>
      {changed ? (
        <Pressable onPress={() => onChange({})} accessibilityRole="button" style={{ minHeight: 44, justifyContent: 'center', paddingHorizontal: 10 }}>
          <Text style={{ fontSize: 15, color: colors.secondaryLabel }}>Back to the usual settings</Text>
        </Pressable>
      ) : null}
    </BottomSheet>
  );
}
