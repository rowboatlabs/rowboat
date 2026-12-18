import { Stack, useLocalSearchParams } from 'expo-router';
import { Image } from '@/components/sf-image';
import { useMemo, useState } from 'react';
import { ScrollView, TextInput, View } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { SearchHits, SearchStatus, useOrgSearch } from '@/components/search-results';
import { peekValue } from '@/lib/spaces/cache';
import { useOrgClient } from '@/lib/spaces/invites';
import type { SearchPlace } from '@/lib/spaces/search';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// Search one space, from the top of its ⋯ menu (#1658): the org's search
// narrowed to this space (GET /v1/search?spaceId, 2026-12-12, #1606), drawn
// as the Search tab draws it — one result per conversation, names first —
// minus where each lives, which is here.
export default function SpaceSearchScreen() {
  const colors = useColors();
  const params = useLocalSearchParams<{ org: string; space: string; title: string; me: string; kind?: string }>();
  const { org, space, title, me } = params;
  const client = useOrgClient(org);
  const [query, setQuery] = useState('');
  const search = useOrgSearch(client, query, space);

  // Names for mentions and authors: the org's roster as Home last loaded it.
  const roster = useMemo(() => {
    const byId = new Map<string, Member>();
    for (const [, list] of peekValue<[string, Member[]][]>(`orgMembers:${org}`) ?? []) for (const m of list) byId.set(m.id, m);
    return byId;
  }, [org]);
  const names = useMemo(() => new Map([...roster.values()].map((m) => [m.id, m.displayName])), [roster]);
  const places = useMemo(
    () => new Map<string, SearchPlace>([[space, { id: space, name: title ?? '', direct: params.kind === 'direct' }]]),
    [space, title, params.kind],
  );
  const direct = params.kind === 'direct';

  return (
    <ScrollView
      style={{ flex: 1, backgroundColor: colors.groupedBackground }}
      contentInsetAdjustmentBehavior="automatic"
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingHorizontal: 16, paddingTop: 8, paddingBottom: 32, gap: 16 }}
    >
      <Stack.Screen options={{ title: 'Search' }} />
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 12, borderRadius: 14, borderCurve: 'continuous', backgroundColor: colors.card }}>
        <Image source="sf:magnifyingglass" style={{ width: 16, height: 16 }} tintColor={colors.tertiaryLabel} />
        <TextInput
          autoFocus
          // Uncontrolled (2026-12-12): every keystroke re-renders the results, and a
          // controlled field then lost the last letters of fast typing.
          defaultValue=""
          onChangeText={setQuery}
          placeholder={direct ? `Search ${title ?? 'this conversation'}` : `Search #${title ?? ''}`}
          placeholderTextColor={colors.tertiaryLabel}
          autoCorrect={false}
          autoCapitalize="none"
          returnKeyType="search"
          clearButtonMode="while-editing"
          style={{ flex: 1, paddingVertical: 12, ...type.body, color: colors.label }}
        />
      </View>
      <SearchStatus search={search} query={query} />
      <SearchHits
        search={search}
        org={org}
        me={me}
        places={places}
        names={names}
        avatarOf={(id) => roster.get(id)?.avatarUrl}
        scoped
      />
    </ScrollView>
  );
}
