import * as Crypto from 'expo-crypto';
import * as Haptics from 'expo-haptics';
import { Image } from '@/components/sf-image';
import { useEffect, useRef, useState } from 'react';
import { Linking, Modal, Pressable, ScrollView, StatusBar, Text, View, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { onServer } from '@rowboat/spaces-protocol';

import { useSpacesAccount } from '@/lib/spaces/account';
import { indexAfterRemove } from '@/lib/spaces/draft-gallery';
import { blobLinkName, safeFileName, saveActions } from '@/lib/spaces/file-download';
import { downloadUrl, saveToPhotos, shareFile } from '@/lib/spaces/open-blob';
import { DownloadPill, useDownload } from '@/components/download-progress';
import { dark, useColors } from '@/theme/colors';

// Message bodies reference uploads as canonical wire links
// (https://<org>/s/<spaceId>/b/<sha256>?name=…&w=…&h=…). The short form isn't
// a servable route — the bytes live behind the authed API route — so this
// component swaps the URL and rides a bearer on the request (expo-image
// forwards source.headers).
const BLOB_LINK = /^https?:\/\/([^/]+)\/s\/([^/?#]+)\/b\/([0-9a-f]{64})(?:\?([^#]*))?/;

/**
 * The host that serves a link's bytes: this org's address when the link is
 * the server's (protocol `onServer` — the address, an old org host under it,
 * or the deployment's apex where the one server lived from 2026-11-09 to
 * 2026-11-24), else the link's own host, for another server's link.
 */
export function blobHost(linkHost: string, org: string): string {
  return onServer(linkHost, org) ? org : linkHost;
}

export function parseBlobLink(src: string): { host: string; spaceId: string; hash: string; dims: { width: number; height: number } | null } | null {
  const m = BLOB_LINK.exec(src);
  if (!m) return null;
  const params = new URLSearchParams(m[4] ?? '');
  const width = Number(params.get('w'));
  const height = Number(params.get('h'));
  const dims = Number.isInteger(width) && Number.isInteger(height) && width > 0 && height > 0 ? { width, height } : null;
  return { host: m[1], spaceId: decodeURIComponent(m[2]), hash: m[3], dims };
}

// The last bearer seen, shared by every image: a remounted row (the list
// recycles rows as you scroll) paints from expo-image's cache in the same
// frame instead of flashing a grey box while a token is fetched again.
let lastToken: string | null = null;

/** `org`: the address of the org the message is read in, which serves its blobs whatever host the link carries. */
export function SpaceBlobImage({ src, org }: { src: string; org: string }) {
  const colors = useColors();
  const account = useSpacesAccount();
  const { width: screenWidth } = useWindowDimensions();
  const [token, setToken] = useState<string | null>(lastToken);
  const [open, setOpen] = useState(false);

  const link = parseBlobLink(src);

  useEffect(() => {
    if (!link) return;
    let cancelled = false;
    account
      .getAccessToken()
      .then((t) => {
        lastToken = t;
        // Same string → React skips the render; a rotated token just re-keys
        // the request, and cacheKey still serves the bytes from cache.
        if (!cancelled) setToken(t);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one token per mount; expiry is ~1h, image loads once
  }, [src]);

  if (!link) return <ExternalImage src={src} />;

  // Message column ≈ screen minus avatar gutter + paddings; w/h hints give the
  // exact box so the layout never jumps when bytes land.
  const maxWidth = screenWidth - 76;
  const aspect = link.dims ? link.dims.width / link.dims.height : 4 / 3;
  const width = link.dims ? Math.min(link.dims.width, maxWidth) : maxWidth;
  const height = width / aspect;

  if (!token) {
    return <View style={{ width, height, borderRadius: 10, marginVertical: 6, backgroundColor: colors.secondaryBackground }} />;
  }

  const source = {
    uri: `https://${blobHost(link.host, org)}/v1/spaces/${encodeURIComponent(link.spaceId)}/blobs/${link.hash}`,
    headers: { authorization: `Bearer ${token}` },
    // Content-addressed: the hash IS the bytes, whatever token fetched them.
    cacheKey: link.hash,
  };
  return (
    <>
      <Pressable onPress={() => setOpen(true)}>
        <Image
          source={source}
          style={{ width, height, borderRadius: 10, marginVertical: 6, backgroundColor: colors.secondaryBackground }}
          contentFit="cover"
          cachePolicy="memory-disk"
          recyclingKey={link.hash}
        />
      </Pressable>
      <ImageViewer
        visible={open}
        images={[{ key: link.hash, source, save: { url: source.uri, headers: source.headers, folder: ['blobs', link.hash], name: blobLinkName(src, 'image.jpg') } }]}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

// Shapes already seen, so a recycled row opens at its final size.
const externalAspects = new Map<string, number>();
const MAX_EXTERNAL_HEIGHT = 420;

/**
 * An image hosted elsewhere, as agents attach them (their platform's media URL,
 * a chart service). The box is in points (2026-11-30): a markdown paragraph is
 * a wrapping row, where width '100%' under an unsized Pressable is zero, so
 * these images took up space and drew nothing. The URL carries no dimensions;
 * the shape comes from the loaded bytes. One that never loads becomes its link,
 * as on the desktop.
 */
function ExternalImage({ src }: { src: string }) {
  const colors = useColors();
  const { width: screenWidth } = useWindowDimensions();
  const [aspect, setAspect] = useState<number | null>(externalAspects.get(src) ?? null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);

  if (failed) {
    return (
      <Text onPress={() => void Linking.openURL(src).catch(() => {})} style={{ fontSize: 16, lineHeight: 24, width: '100%', color: colors.label, textDecorationLine: 'underline' }}>
        {src}
      </Text>
    );
  }

  const maxWidth = screenWidth - 76;
  const shape = aspect ?? 16 / 9;
  const width = Math.min(maxWidth, MAX_EXTERNAL_HEIGHT * shape);
  return (
    // A full row of the paragraph, so a narrow image never sits beside its text.
    <View style={{ width: '100%' }}>
      <Pressable onPress={() => setOpen(true)} style={{ width, maxWidth: '100%', aspectRatio: shape, marginVertical: 6 }}>
        <Image
          source={{ uri: src }}
          style={{ flex: 1, borderRadius: 10, backgroundColor: colors.secondaryBackground }}
          contentFit="contain"
          cachePolicy="memory-disk"
          recyclingKey={src}
          onLoad={({ source }) => {
            if (!source.width || !source.height) return;
            externalAspects.set(src, source.width / source.height);
            setAspect(source.width / source.height);
          }}
          onError={() => setFailed(true)}
        />
      </Pressable>
      <ImageViewer visible={open} images={[{ key: src, source: { uri: src }, save: { url: src, name: externalImageName(src) } }]} onClose={() => setOpen(false)} />
    </View>
  );
}

/** The last part of the URL's path, or a name Photos reads as a picture. */
function externalImageName(src: string): string {
  try {
    const last = decodeURIComponent(new URL(src).pathname.split('/').pop() ?? '');
    return /\.[a-z0-9]+$/i.test(last) ? safeFileName(last) : 'image.jpg';
  } catch {
    return 'image.jpg';
  }
}

type ViewerSource = { uri: string; headers?: Record<string, string> };
/**
 * Where the viewer downloads an image from to save it. `folder` names the
 * bytes in the cache (a blob's hash); an image hosted elsewhere is keyed by
 * its URL's hash when absent.
 */
export type ViewerSave = { url: string; headers?: Record<string, string>; folder?: string[]; name: string };
type ViewerImage = { key: string; source: ViewerSource; save?: ViewerSave };

// Full-screen viewer: black ground, pinch-to-zoom (the native scroll view's
// zoom), tap or × to close — the Photos/iMessage lightbox. Given several
// images it pages between them with a swipe and counts "2 of 3" at the top;
// given onRemove it carries "Remove from message" along the bottom, for the
// composer's draft (2026-12-12, the phone's half of desktop PR #1631).
// An image given `save` carries Download and Save to Photos along the bottom
// (2026-12-22, "can't download files on the mobile app"): a picture in a
// message could be looked at but never kept.
export function ImageViewer({
  visible,
  images,
  initialIndex = 0,
  onRemove,
  onClose,
}: {
  visible: boolean;
  images: readonly ViewerImage[];
  initialIndex?: number;
  /** Take the image at this index out; the viewer moves to its neighbour, or closes when none are left. */
  onRemove?: (index: number) => void;
  onClose: () => void;
}) {
  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={onClose}>
      <StatusBar hidden />
      {/* Mounted per opening, so the pager starts on the tapped image. */}
      {visible && images.length > 0 ? <Gallery images={images} initialIndex={initialIndex} onRemove={onRemove} onClose={onClose} /> : null}
    </Modal>
  );
}

function Gallery({
  images,
  initialIndex,
  onRemove,
  onClose,
}: {
  images: readonly ViewerImage[];
  initialIndex: number;
  onRemove?: (index: number) => void;
  onClose: () => void;
}) {
  const { width, height } = useWindowDimensions();
  const insets = useSafeAreaInsets();
  const pager = useRef<ScrollView>(null);
  const [index, setIndex] = useState(() => Math.min(Math.max(initialIndex, 0), images.length - 1));
  const at = Math.min(index, images.length - 1);

  // A removal shrinks the pager under us: sit on the image that took the removed one's place.
  useEffect(() => {
    pager.current?.scrollTo({ x: at * width, animated: false });
  }, [images.length, at, width]);

  const saving = useDownload();
  const [saved, setSaved] = useState<string | null>(null);
  const current = images[at];
  const fetchImage = async (onProgress: (fraction: number | null) => void) => {
    const save = current?.save;
    if (!save) throw new Error('This image can’t be saved.');
    const folder = save.folder ?? ['links', await Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, save.url)];
    return downloadUrl({ url: save.url, headers: save.headers, folder, name: save.name, onProgress });
  };
  const download = () => void saving.run(fetchImage, (file) => shareFile(file, undefined, file.name), 'Couldn’t download the image');
  const savePhotos = () =>
    void saving.run(fetchImage, async (file) => {
      await saveToPhotos(file);
      if (process.env.EXPO_OS === 'ios') void Haptics.notificationAsync(Haptics.NotificationFeedbackType.Success);
      setSaved(current?.key ?? null);
    }, 'Couldn’t save to Photos');

  const remove = () => {
    if (!onRemove) return;
    const next = indexAfterRemove(images.length, at);
    onRemove(at);
    if (next === null) onClose();
    else setIndex(next);
  };

  return (
    <View style={{ flex: 1, backgroundColor: '#000' }}>
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        scrollEnabled={images.length > 1}
        contentOffset={{ x: at * width, y: 0 }}
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(e) => setIndex(Math.round(e.nativeEvent.contentOffset.x / width))}
        style={{ flex: 1 }}
      >
        {images.map((img) => (
          <ScrollView
            key={img.key}
            style={{ width, height }}
            contentContainerStyle={{ width, height }}
            minimumZoomScale={1}
            maximumZoomScale={4}
            bouncesZoom
            centerContent
            showsVerticalScrollIndicator={false}
            showsHorizontalScrollIndicator={false}
          >
            <Pressable onPress={onClose} style={{ width, height }}>
              <Image source={img.source} style={{ width, height }} contentFit="contain" />
            </Pressable>
          </ScrollView>
        ))}
      </ScrollView>
      {images.length > 1 ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: insets.top + 8, left: 0, right: 0, height: 34, alignItems: 'center', justifyContent: 'center' }}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: '#fff', fontVariant: ['tabular-nums'] }}>
            {at + 1} of {images.length}
          </Text>
        </View>
      ) : null}
      <Pressable
        onPress={onClose}
        hitSlop={10}
        accessibilityRole="button"
        accessibilityLabel="Close"
        style={{
          position: 'absolute', top: insets.top + 8, right: 16, width: 34, height: 34, borderRadius: 17,
          alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(255,255,255,0.18)',
        }}
      >
        <Image source="sf:xmark" style={{ width: 14, height: 14 }} tintColor="#fff" />
      </Pressable>
      {current?.save && !onRemove ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 12, flexDirection: 'row', justifyContent: 'center', gap: 12 }}>
          {[
            { label: 'Download', icon: 'sf:square.and.arrow.down', onPress: download },
            ...(saveActions(current.save.name, undefined, process.env.EXPO_OS).includes('photos')
              ? [{ label: saved === current.key ? 'Saved to Photos' : 'Save to Photos', icon: saved === current.key ? 'sf:checkmark' : 'sf:photo.badge.plus', onPress: savePhotos }]
              : []),
          ].map((b) => (
            <Pressable
              key={b.label}
              onPress={b.onPress}
              disabled={saving.active}
              accessibilityRole="button"
              style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 18, borderRadius: 22,
                backgroundColor: pressed ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.18)',
                opacity: saving.active ? 0.5 : 1,
              })}
            >
              <Image source={b.icon} style={{ width: 16, height: 17 }} contentFit="contain" tintColor="#fff" />
              <Text style={{ fontSize: 16, fontWeight: '600', color: '#fff' }}>{b.label}</Text>
            </Pressable>
          ))}
        </View>
      ) : null}
      <DownloadPill progress={saving.progress} dark />
      {onRemove ? (
        <View style={{ position: 'absolute', left: 0, right: 0, bottom: insets.bottom + 12, alignItems: 'center' }}>
          <Pressable
            onPress={remove}
            accessibilityRole="button"
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 8, height: 44, paddingHorizontal: 18, borderRadius: 22,
              backgroundColor: pressed ? 'rgba(255,255,255,0.28)' : 'rgba(255,255,255,0.18)',
            })}
          >
            {/* The viewer is always dark, so the dark palette's red. */}
            <Image source="sf:trash" style={{ width: 16, height: 17 }} tintColor={dark.destructive} />
            <Text style={{ fontSize: 16, fontWeight: '600', color: dark.destructive }}>Remove from message</Text>
          </Pressable>
        </View>
      ) : null}
    </View>
  );
}
