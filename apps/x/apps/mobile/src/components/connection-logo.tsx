import { Image } from 'expo-image';
import { useState } from 'react';
import { View } from 'react-native';
import { connectionLogo } from '@x/spaces-client/dist/connection-display.js';

import { Image as SfImage } from '@/components/sf-image';
import { useColors } from '@/theme/colors';

/**
 * A connected app's mark (spec §8 Space connections; desktop
 * connection-logo.tsx): its logo from the catalogue on a white tile, or a plug
 * where the phone holds none or it did not load. A rounded square, since a
 * circle is a person's and a connection is not one: nobody asks it anything.
 */
export function ConnectionLogo({ app, size = 34, radius = 8 }: { app: { logo?: string | undefined } | undefined; size?: number; radius?: number }) {
  const colors = useColors();
  const logo = connectionLogo(app);
  const [failed, setFailed] = useState<string>();
  const drawn = logo && failed !== logo;
  return (
    <View
      style={{
        width: size, height: size, borderRadius: radius, borderCurve: 'continuous', overflow: 'hidden',
        alignItems: 'center', justifyContent: 'center',
        // Logos are drawn for a light ground; the plug sits on the app's own fill.
        backgroundColor: drawn ? '#ffffff' : colors.secondaryBackground,
        borderWidth: 0.5, borderColor: colors.separator,
      }}
    >
      {drawn ? (
        <Image source={{ uri: logo }} style={{ width: size * 0.68, height: size * 0.68 }} contentFit="contain" onError={() => setFailed(logo)} />
      ) : (
        <SfImage source="sf:powerplug" style={{ width: size * 0.48, height: size * 0.48 }} contentFit="contain" tintColor={colors.secondaryLabel} />
      )}
    </View>
  );
}
