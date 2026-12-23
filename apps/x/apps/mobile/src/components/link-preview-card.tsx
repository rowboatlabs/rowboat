import { Image } from 'expo-image';
import { memo, useEffect, useState } from 'react';
import { Linking, Pressable, Text, View } from 'react-native';

import { declaredShape, fetchLinkPreview, noteImageShape, peekCard, peekImageShape, previewUrls, primeLinkPreviews, type ImageShape, type LinkPreview } from '@/lib/spaces/link-preview';
import { cleanTitle, imageShape, siteOf } from '@/lib/spaces/unfurl';
import { useColors, type Colors } from '@/theme/colors';

// Unfurls under a message, laid out as Slack lays them out (2026-12-12,
// desktop #1645 "link previews laid out like Slack's unfurls"): no card, a
// thin rule down the left, the favicon and site name on top, the title in
// bold up to two lines, up to three lines of description, and the page's
// image: a square-ish one as an 80pt thumbnail on the right, a wide one
// (GitHub's card, an article's banner) under the text instead of cropped.
// Before that (2026-12-11, #1649) it was a one-row bordered card that cut the
// description after the site name. Tap opens the link. Nothing renders until
// the fetch answers with something card-worthy. Since 2026-12-20 a message
// read from Harbor carries the cards it already has (`linkPreviews`) with
// their image's size, so the row is drawn whole; the fetch is for the rest.

/** iOS's link blue, as the composer's mention pills use it. */
const LINK = { light: '#007aff', dark: '#0a84ff' };

export const MessageLinkPreviews = memo(function MessageLinkPreviews({ body, previews }: { body: string; previews?: readonly LinkPreview[] }) {
  const urls = previewUrls(body);
  if (urls.length === 0) return null;
  return (
    <View style={{ gap: 10, marginTop: 6 }}>
      {urls.map((url) => (
        <LinkPreviewCard key={url} url={url} given={previews?.find((p) => p.url === url)} />
      ))}
    </View>
  );
});

/** The preview for `url`: the card the message carries, else the cache at once when it is whole (peekCard), then the fetch. */
export function useLinkPreview(url: string, given?: LinkPreview): LinkPreview | null {
  const [preview, setPreview] = useState<LinkPreview | null>(() => given ?? peekCard(url) ?? null);
  useEffect(() => {
    if (given) {
      // Kept for the composer and other rows; nothing to fetch.
      primeLinkPreviews([given]);
      return;
    }
    let cancelled = false;
    setPreview(peekCard(url) ?? null);
    fetchLinkPreview(url).then((p) => !cancelled && p && setPreview(p));
    return () => {
      cancelled = true;
    };
  }, [url, given]);
  return given ?? preview;
}

/** The favicon, or a globe when the site has none. In dark mode it sits on a light
 * tile: most are drawn for white pages, and GitHub's black mark vanished (2026-12-12). */
export function SiteIcon({ favicon, colors }: { favicon?: string; colors: Colors }) {
  const [failed, setFailed] = useState(false);
  if (!favicon || failed) {
    return <Image source="sf:globe" style={{ width: 16, height: 16 }} contentFit="contain" tintColor={colors.tertiaryLabel} />;
  }
  return (
    <View style={{ width: 16, height: 16, borderRadius: 4, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: colors.isDark ? colors.label : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
      <Image source={{ uri: favicon }} onError={() => setFailed(true)} style={{ width: colors.isDark ? 14 : 16, height: colors.isDark ? 14 : 16 }} />
    </View>
  );
}

function LinkPreviewCard({ url, given }: { url: string; given?: LinkPreview }) {
  const colors = useColors();
  const preview = useLinkPreview(url, given);
  const src = preview?.imageUrl;
  // Read from the cache each draw, so it is there on the same frame as the preview; set here only when this card measured it.
  // A size the card carries decides it without loading the image (2026-12-20).
  const [measuredHere, setMeasuredHere] = useState<{ src: string; shape: ImageShape } | null>(null);
  const shape = !src ? undefined : measuredHere?.src === src ? measuredHere.shape : (declaredShape(preview) ?? peekImageShape(url));

  if (!preview) return null;
  const site = siteOf(preview);
  const title = preview.title ? cleanTitle(preview.title, site) : site;
  const linkColor = colors.isDark ? LINK.dark : LINK.light;
  // Only when the fetch's own measure ran out of time.
  const measured = (next: ImageShape) => {
    if (!src) return;
    noteImageShape(url, next);
    setMeasuredHere({ src, shape: next });
  };
  const image = src && shape !== 'failed' ? src : undefined;

  return (
    <Pressable
      onPress={() => void Linking.openURL(preview.url).catch(() => {})}
      accessibilityRole="link"
      accessibilityLabel={[site, title, preview.description].filter(Boolean).join(', ')}
      style={({ pressed }) => ({ flexDirection: 'row', gap: 12, alignSelf: 'stretch', maxWidth: 480, paddingLeft: 12, opacity: pressed ? 0.6 : 1 })}
    >
      <View style={{ position: 'absolute', left: 0, top: 0, bottom: 0, width: 3, borderRadius: 1.5, backgroundColor: colors.separator }} />
      <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <SiteIcon favicon={preview.favicon} colors={colors} />
          <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 14, lineHeight: 19, fontWeight: '600', color: colors.label }}>{site}</Text>
        </View>
        <Text numberOfLines={2} style={{ fontSize: 15, lineHeight: 20, fontWeight: '600', color: linkColor }}>{title}</Text>
        {preview.description ? (
          // One paragraph, as the desktop's CSS folds it: GitHub's descriptions carry the PR body's line breaks.
          <Text numberOfLines={3} style={{ fontSize: 14, lineHeight: 19, color: colors.secondaryLabel }}>{preview.description.replace(/\s+/g, ' ').trim()}</Text>
        ) : null}
        {image && shape === 'wide' ? (
          <Image
            source={{ uri: image }}
            onError={() => measured('failed')}
            contentFit="cover"
            style={{ marginTop: 6, width: '100%', maxWidth: 400, aspectRatio: 1.91, borderRadius: 8, borderWidth: 0.5, borderColor: colors.separator, backgroundColor: colors.secondaryBackground }}
          />
        ) : null}
      </View>
      {image && shape === 'thumb' ? (
        <Image
          source={{ uri: image }}
          onError={() => measured('failed')}
          contentFit="cover"
          style={{ width: 80, height: 80, borderRadius: 8, borderWidth: 0.5, borderColor: colors.separator, backgroundColor: colors.secondaryBackground }}
        />
      ) : null}
      {/* Measured unseen until it loads; its shape then decides its place. */}
      {image && shape === undefined ? (
        <Image
          source={{ uri: image }}
          onLoad={(e) => measured(imageShape(e.source.width, e.source.height))}
          onError={() => measured('failed')}
          style={{ position: 'absolute', width: 1, height: 1, opacity: 0 }}
        />
      ) : null}
    </Pressable>
  );
}

/**
 * The previews a draft will send with, above the words in the composer, as
 * Slack shows them while you type (2026-12-12, desktop #1645): one compact
 * card per link; its × leaves that link without a preview when the message
 * goes (unfurl.ts's withoutPreviews writes it as `[url](<url>)`).
 */
export function ComposerLinkPreviews({ urls, onRemove }: { urls: readonly string[]; onRemove: (url: string) => void }) {
  if (urls.length === 0) return null;
  return (
    <View style={{ gap: 6, paddingTop: 2, paddingBottom: 6 }}>
      {urls.map((url) => (
        <ComposerLinkPreview key={url} url={url} onRemove={() => onRemove(url)} />
      ))}
    </View>
  );
}

function ComposerLinkPreview({ url, onRemove }: { url: string; onRemove: () => void }) {
  const colors = useColors();
  const preview = useLinkPreview(url);
  if (!preview) return null;
  const site = siteOf(preview);
  const title = preview.title ? cleanTitle(preview.title, site) : site;
  return (
    <View
      style={{
        paddingLeft: 10, paddingRight: 34, paddingVertical: 8, borderRadius: 10, borderCurve: 'continuous',
        backgroundColor: colors.background, borderWidth: 0.5, borderColor: colors.separator,
      }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
        <SiteIcon favicon={preview.favicon} colors={colors} />
        <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 13, lineHeight: 18, fontWeight: '600', color: colors.label }}>{site}</Text>
      </View>
      <Text numberOfLines={1} style={{ marginTop: 1, fontSize: 13, lineHeight: 18, color: colors.secondaryLabel }}>
        <Text style={{ fontWeight: '600', color: colors.isDark ? LINK.dark : LINK.light }}>{title}</Text>
        {preview.description ? ` · ${preview.description}` : ''}
      </Text>
      <Pressable
        onPress={onRemove}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Remove preview"
        style={({ pressed }) => ({
          position: 'absolute', top: 8, right: 8, width: 20, height: 20, borderRadius: 10,
          alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground, opacity: pressed ? 0.5 : 1,
        })}
      >
        <Image source="sf:xmark" style={{ width: 9, height: 9 }} tintColor={colors.secondaryLabel} />
      </Pressable>
    </View>
  );
}
