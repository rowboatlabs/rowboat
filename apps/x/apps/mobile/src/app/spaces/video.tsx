import { Stack, useLocalSearchParams } from 'expo-router';
import { useState } from 'react';
import { ActivityIndicator, Alert, Pressable, View } from 'react-native';

import { BlobVideo } from '@/components/blob-video';
import { Image as SymbolImage } from '@/components/sf-image';
import { useSpacesAccount } from '@/lib/spaces/account';
import { friendlyError } from '@/lib/spaces/errors';
import { downloadBlob, shareFile } from '@/lib/spaces/open-blob';

// A video attached to a message (2026-11-07): plays here, and the share
// button keeps what tapping used to do — Save Video, Save to Files, send on.
// The video streams (2026-12-01), so the file is downloaded only to share it.
export default function SpaceVideoScreen() {
  const { org, space, hash, name } = useLocalSearchParams<{ org: string; space: string; hash: string; name: string }>();
  const account = useSpacesAccount();
  const [sharing, setSharing] = useState(false);

  const share = async () => {
    setSharing(true);
    try {
      const file = await downloadBlob(org, space, hash, name, await account.getAccessToken());
      await shareFile(file, undefined, name);
    } catch (err) {
      Alert.alert("Couldn't share the video", friendlyError(err, 'Try again.'));
    } finally {
      setSharing(false);
    }
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <Stack.Screen
        options={{
          title: name,
          headerStyle: { backgroundColor: '#000' },
          headerTintColor: '#fff',
          headerTitleStyle: { color: '#fff' },
          headerRight: () =>
            sharing ? (
              <ActivityIndicator color="#fff" />
            ) : (
              <Pressable hitSlop={10} accessibilityLabel="Share video" onPress={share}>
                <SymbolImage source="sf:square.and.arrow.up" style={{ width: 19, height: 22 }} contentFit="contain" tintColor="#fff" />
              </Pressable>
            ),
        }}
      />
      <BlobVideo org={org} spaceId={space} hash={hash} name={name} />
    </View>
  );
}
