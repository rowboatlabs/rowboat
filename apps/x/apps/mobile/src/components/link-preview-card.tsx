import { Image } from 'expo-image';
import { memo, useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';

import { fetchLinkPreview, peekLinkPreview, previewUrls, type LinkPreview } from '@/lib/spaces/link-preview';
import { useColors } from '@/theme/colors';

// Unfurls under a message: one compact row — the favicon in a 32pt tile, the
// title on one line in the text's ink, the site and description on one muted
// line (2026-12-11, desktop #1635 "calm session view", issue #1636). The
// og:image under it is gone: at phone width it doubled the card's height and a
// page screenshot was unreadable; the two-line blue title and two-line
// description made each unfurl taller than its message. Tap opens the link.
// Nothing renders until the fetch answers with something card-worthy.

export const MessageLinkPreviews = memo(function MessageLinkPreviews({ body }: { body: string }) {
  const urls = previewUrls(body);
  if (urls.length === 0) return null;
  return (
    <View style={{ gap: 6, marginTop: 6 }}>
      {urls.map((url) => (
        <LinkPreviewCard key={url} url={url} />
      ))}
    </View>
  );
});

/** "github.com" for a card without a site name. */
function siteOf(preview: Pick<LinkPreview, 'siteName' | 'url'>): string {
  if (preview.siteName) return preview.siteName;
  try {
    return new URL(preview.url).hostname.replace(/^www\./, '');
  } catch {
    return preview.url;
  }
}

function LinkPreviewCard({ url }: { url: string }) {
  const colors = useColors();
  const [preview, setPreview] = useState<LinkPreview | null>(() => peekLinkPreview(url) ?? null);
  const [faviconFailed, setFaviconFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchLinkPreview(url).then((p) => !cancelled && p && setPreview(p));
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (!preview) return null;
  const site = siteOf(preview);
  const showFavicon = !!preview.favicon && !faviconFailed;

  return (
    <Pressable
      onPress={() => void Linking.openURL(preview.url)}
      accessibilityRole="link"
      accessibilityLabel={[preview.title, site].filter(Boolean).join(', ')}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'stretch', maxWidth: 420,
        paddingHorizontal: 10, paddingVertical: 8, borderRadius: 12, borderCurve: 'continuous',
        borderWidth: 1, borderColor: colors.separator, opacity: pressed ? 0.6 : 1,
      })}
    >
      {/* In dark mode a favicon sits on a light tile: most are drawn for white
          pages, and GitHub's black mark vanished on the dark fill (simulator, 2026-12-12). */}
      <View style={{ width: 32, height: 32, borderRadius: 7, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: showFavicon && colors.isDark ? colors.label : colors.secondaryBackground }}>
        {showFavicon ? (
          <Image source={{ uri: preview.favicon! }} onError={() => setFaviconFailed(true)} style={{ width: 16, height: 16, borderRadius: 3 }} />
        ) : (
          <Image source="sf:globe" style={{ width: 16, height: 16 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
        )}
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>
        <Text numberOfLines={1} style={{ fontSize: 15, lineHeight: 20, fontWeight: '500', color: colors.label }}>
          {preview.title ?? site}
        </Text>
        <Text numberOfLines={1} style={{ fontSize: 13, lineHeight: 17, color: colors.secondaryLabel }}>
          {site}{preview.description ? ` · ${preview.description}` : ''}
        </Text>
      </View>
    </Pressable>
  );
}
