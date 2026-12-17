import AsyncStorage from '@react-native-async-storage/async-storage';
import * as Crypto from 'expo-crypto';
import { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, FlatList, Modal, Pressable, Text, TextInput, View, useWindowDimensions } from 'react-native';
import { KlipyClient, KLIPY_SEARCH_PLACEHOLDER, type KlipyGif } from '@x/spaces-client';

import { Image } from '@/components/sf-image';
import { useFieldStyle } from '@/components/task-sheets';
import { useColors } from '@/theme/colors';
import { type } from '@/theme/type';

// The phone's GIF picker (2026-12-15, Spaces thread "support posting gifs"),
// the desktop's gif-picker.tsx as a sheet: trending, or KLIPY's search, in
// KLIPY's order, the field saying "Search KLIPY" (their attribution rule).
// The phone calls KLIPY itself, as their standard terms require (see
// @x/spaces-client klipy.ts). Off unless the build has EXPO_PUBLIC_KLIPY_API_KEY.

const APP_KEY = process.env.EXPO_PUBLIC_KLIPY_API_KEY ?? '';
const CUSTOMER_KEY = 'spaces.klipyCustomerId';
const SEARCH_DEBOUNCE_MS = 300;

/** Whether this build offers GIFs. */
export const gifsEnabled = APP_KEY.length > 0;

let client: Promise<KlipyClient> | null = null;
/** One client, with KLIPY's `customer_id` a random id kept per install: anonymous, but stable. */
function klipy(): Promise<KlipyClient> {
  client ??= (async () => {
    let id = await AsyncStorage.getItem(CUSTOMER_KEY).catch(() => null);
    if (!id) {
      id = Crypto.randomUUID();
      await AsyncStorage.setItem(CUSTOMER_KEY, id).catch(() => {});
    }
    return new KlipyClient({ appKey: APP_KEY, customerId: id });
  })();
  return client;
}

type Results = { query: string; gifs: KlipyGif[]; page: number; hasNext: boolean; error: boolean };

export function GifSheet({ visible, onPick, onClose }: { visible: boolean; onPick: (gif: KlipyGif) => void; onClose: () => void }) {
  const colors = useColors();
  const field = useFieldStyle();
  const { width } = useWindowDimensions();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<Results | null>(null);
  const loadingMore = useRef(false);

  useEffect(() => {
    if (!visible) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      klipy()
        .then((k) => k.gifs(query, 1))
        .then(
          (page) => { if (!cancelled) setResults({ query, gifs: page.gifs, page: page.page, hasNext: page.hasNext, error: false }); },
          () => { if (!cancelled) setResults({ query, gifs: [], page: 0, hasNext: false, error: true }); },
        );
    }, query.trim() ? SEARCH_DEBOUNCE_MS : 0);
    return () => { cancelled = true; clearTimeout(timer); };
  }, [query, visible]);

  const current = results?.query === query ? results : null;
  const more = () => {
    if (loadingMore.current || !current?.hasNext) return;
    loadingMore.current = true;
    klipy()
      .then((k) => k.gifs(query, current.page + 1))
      .then(
        (page) => setResults((r) => (r?.query === query ? { ...r, gifs: [...r.gifs, ...page.gifs], page: page.page, hasNext: page.hasNext } : r)),
        () => setResults((r) => (r?.query === query ? { ...r, hasNext: false } : r)),
      )
      .finally(() => { loadingMore.current = false; });
  };

  const close = () => {
    setQuery('');
    onClose();
  };
  const pick = (gif: KlipyGif) => {
    void klipy().then((k) => k.shared(gif.slug, query));
    setQuery('');
    onPick(gif);
  };

  const cell = (width - 16 * 2 - 6) / 2;
  return (
    <Modal visible={visible} animationType="slide" presentationStyle="pageSheet" onRequestClose={close}>
      <View style={{ flex: 1, backgroundColor: colors.background, paddingTop: 16 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingBottom: 10 }}>
          <TextInput
            autoFocus
            accessibilityLabel="Search GIFs"
            value={query}
            onChangeText={setQuery}
            placeholder={KLIPY_SEARCH_PLACEHOLDER}
            placeholderTextColor={colors.tertiaryLabel}
            autoCorrect={false}
            returnKeyType="search"
            style={{ ...field, flex: 1, fontSize: 16 }}
          />
          <Pressable accessibilityRole="button" accessibilityLabel="Close" hitSlop={8} onPress={close}>
            <Image source="sf:xmark" style={{ width: 16, height: 16 }} tintColor={colors.secondaryLabel} />
          </Pressable>
        </View>
        {!current ? (
          <ActivityIndicator style={{ marginTop: 40 }} />
        ) : current.error || current.gifs.length === 0 ? (
          <Text style={{ ...type.body, color: colors.secondaryLabel, textAlign: 'center', marginTop: 40 }}>
            {current.error ? "Couldn't reach KLIPY." : 'No GIFs match.'}
          </Text>
        ) : (
          <FlatList
            data={current.gifs}
            keyExtractor={(g) => g.slug}
            numColumns={2}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="on-drag"
            columnWrapperStyle={{ gap: 6 }}
            contentContainerStyle={{ paddingHorizontal: 16, paddingBottom: 40, gap: 6 }}
            onEndReached={more}
            onEndReachedThreshold={0.5}
            renderItem={({ item }) => (
              <Pressable accessibilityRole="button" accessibilityLabel={`Send ${item.title}`} onPress={() => pick(item)}>
                <Image
                  source={{ uri: item.preview.url }}
                  style={{ width: cell, height: cell * 0.75, borderRadius: 8, backgroundColor: colors.secondaryBackground }}
                  contentFit="cover"
                  recyclingKey={item.slug}
                />
              </Pressable>
            )}
          />
        )}
      </View>
    </Modal>
  );
}
