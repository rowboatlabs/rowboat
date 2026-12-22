import { reportMobileActivity } from '../../lib/spaces/activity';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import * as DocumentPicker from 'expo-document-picker';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Alert, Pressable, RefreshControl, ScrollView, Text, View } from 'react-native';

import { useSpacesAccount } from '@/lib/spaces/account';
import { SpacesClient } from '@/lib/spaces/client';
import { SpacesLive } from '@x/spaces-client';
import { friendlyError } from '@/lib/spaces/errors';
import { FileActionSheet, FolderActionSheet, type SheetFile } from '@/components/file-action-sheet';
import { baseName, joinPath, saveUpload, type UploadChoice, type UploadClash } from '@/lib/spaces/file-actions';
import { fileCountLabel, folderListing } from '@/lib/spaces/files-browse';
import { FilesCrumbs, useOpenFilesFolder } from '@/components/files-crumbs';
import type { Asset } from '@rowboat/spaces-protocol';
import { useColors } from '@/theme/colors';
import { SkeletonRows } from '@/components/skeleton';

// A space's files, one folder at a time (2026-12-22, #1744's browse mode,
// issue #1799): subfolders then files, with a crumb above to climb back up.
// Opening a folder pushes this screen again with its `folder`, so the native
// Back goes up the way you came down, as the web's Back does; a link to
// …/files/<folder> lands here in that folder. Changesets arriving over the WS
// refresh the listing.
// Long-press a row, or its ⋯, to rename, move or trash it (2026-11-13; the ⋯
// mirrors the web rows' menu, #1744). Trash in the header brings deleted
// files back.

type Entry = Asset;

export default function SpaceFilesScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; title: string; folder?: string }>();
  const { org, space, title } = params;
  const folder = params.folder ?? '';
  const openFolder = useOpenFilesFolder({ org, space, title });

  const client = useMemo(
    () => new SpacesClient({ baseUrl: `https://${org}`, token: (opts) => account.getAccessToken(opts) }),
    [org, account],
  );

  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const loaded = useRef(false);

  // Upload (2026-10-07): a picked file becomes a space asset under its own
  // name — bytes to the blob store, then createAsset. It lands in the folder
  // being browsed (2026-12-22, #1744).
  const [uploading, setUploading] = useState(false);
  const upload = async () => {
    if (uploading) return;
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return;
    setUploading(true);
    try {
      const name = asset.name.replace(/[/\\]/g, '_');
      // A name already taken asks Replace / Keep both (2026-11-13, the
      // desktop's file-conflict.tsx); the bytes upload once, after the choice.
      const saved = await saveUpload(client, space, {
        path: joinPath(folder, name),
        reason: 'Uploaded from the phone',
        ask: askUploadClash,
        getBlob: async () => {
          const bytes = new Uint8Array(await (await fetch(asset.uri)).arrayBuffer());
          return (await client.uploadBlob(space, bytes, { declaredMime: asset.mimeType ?? 'application/octet-stream' })).hash;
        },
      });
      if (saved) await refresh();
    } catch (err) {
      Alert.alert("Couldn't upload", friendlyError(err));
    } finally {
      setUploading(false);
    }
  };

  const refresh = useCallback(async () => {
    try {
      const result = await client.listAssets(space);
      setEntries(result);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    }
  }, [client, space]);

  useEffect(() => {
    void refresh().then(() => {
      loaded.current = true;
    });
  }, [refresh]);

  // A changeset means some file changed — refetch the cheap listing.
  useEffect(() => {
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    const stopActivity = reportMobileActivity(live);
    const off = live.subscribe(space, (frame) => {
      if (frame.kind === 'event' && frame.event.type === 'change' && loaded.current) void refresh();
    });
    return () => {
      off();
      stopActivity();
      live.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one socket per screen
  }, [org, space]);

  const listing = useMemo(() => folderListing(entries ?? [], folder), [entries, folder]);
  const [sheetFile, setSheetFile] = useState<SheetFile | null>(null);
  const [sheetFolder, setSheetFolder] = useState<string | null>(null);

  const openFile = (entry: Entry) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    // inFiles: the file shows the crumb back into Files (#1744's file mode, …/a/<id>/files).
    router.push({ pathname: '/spaces/file', params: { org, space, assetId: entry.id, path: entry.path, title: baseName(entry.path), mime: entry.blob?.mime ?? '', inFiles: '1', ...(title ? { spaceTitle: title } : {}) } });
  };
  const fileActions = (entry: Entry) => setSheetFile({ assetId: entry.id, name: baseName(entry.path), path: entry.path, version: entry.version, mime: entry.blob?.mime });
  const longPress = (run: () => void) => () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    run();
  };

  const row = (key: string, props: { icon: string; name: string; detail?: string; folder?: boolean; onPress: () => void; onActions: () => void }) => (
    <Pressable
      key={key}
      onPress={props.onPress}
      onLongPress={longPress(props.onActions)}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 48,
        paddingLeft: 16, paddingRight: 8,
        backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
      })}
    >
      <Image source={props.icon} style={{ width: 20, height: 20 }} contentFit="contain" tintColor={props.folder ? colors.label : colors.secondaryLabel} />
      <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 16, color: colors.label, fontWeight: props.folder ? '600' : '400' }}>{props.name}</Text>
      {props.detail ? <Text style={{ fontSize: 13, color: colors.tertiaryLabel }}>{props.detail}</Text> : null}
      <View style={{ flex: 1 }} />
      <Pressable hitSlop={8} accessibilityLabel={`Actions for ${props.name}`} onPress={props.onActions} style={{ padding: 8 }}>
        <Image source="sf:ellipsis" style={{ width: 16, height: 16 }} contentFit="contain" tintColor={colors.tertiaryLabel} />
      </Pressable>
      {/* A file keeps the chevron's width, so every row's ⋯ lines up. */}
      {props.folder ? <Image source="sf:chevron.right" style={{ width: 8, height: 13 }} contentFit="contain" tintColor={colors.tertiaryLabel} /> : <View style={{ width: 8 }} />}
    </Pressable>
  );

  const groupHeader = (label: string, count: number) => (
    <Text style={{ fontSize: 13, fontWeight: '600', color: colors.secondaryLabel, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 4 }}>
      {label} <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}>{count}</Text>
    </Text>
  );
  const both = listing.folders.length > 0 && listing.files.length > 0;

  return (
    <ScrollView
      contentInsetAdjustmentBehavior="automatic"
      style={{ flex: 1, backgroundColor: colors.background }}
      contentContainerStyle={{ paddingVertical: 8 }}
      refreshControl={
        <RefreshControl
          refreshing={refreshing}
          onRefresh={() => {
            setRefreshing(true);
            void refresh().finally(() => setRefreshing(false));
          }}
        />
      }
    >
      <Stack.Screen
        options={{
          title: folder ? baseName(folder) : title ? `${title} files` : 'Files',
          headerRight: () => (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
              <Pressable hitSlop={10} accessibilityLabel="Trash" onPress={() => router.push({ pathname: '/spaces/file-trash', params: { org, space } })}>
                <Image source="sf:trash" style={{ width: 20, height: 22 }} contentFit="contain" tintColor={colors.label} />
              </Pressable>
              <Pressable hitSlop={10} accessibilityLabel="Upload a file" disabled={uploading} onPress={() => void upload()} style={{ opacity: uploading ? 0.5 : 1 }}>
                {uploading ? <ActivityIndicator size="small" /> : <Image source="sf:square.and.arrow.up" style={{ width: 20, height: 22 }} contentFit="contain" tintColor={colors.label} />}
              </Pressable>
            </View>
          ),
        }}
      />
      {error ? <Text style={{ fontSize: 13, color: colors.destructive, paddingHorizontal: 16, paddingBottom: 8 }}>{error}</Text> : null}
      {entries === null && !error ? <SkeletonRows count={8} subtitle card={false} /> : null}
      <FilesCrumbs folder={folder} onOpen={openFolder} />
      {entries !== null ? (
        <>
          {both ? groupHeader('Folders', listing.folders.length) : null}
          {listing.folders.map((f) =>
            row(`dir:${f.path}`, { icon: 'sf:folder', name: f.name, detail: fileCountLabel(f.fileCount), folder: true, onPress: () => {
              if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
              openFolder(f.path);
            }, onActions: () => setSheetFolder(f.path) }),
          )}
          {both ? groupHeader('Files', listing.files.length) : null}
          {listing.files.map((e) => row(`file:${e.id}`, { icon: fileIcon(e), name: baseName(e.path), onPress: () => openFile(e), onActions: () => fileActions(e) }))}
        </>
      ) : null}
      {entries !== null && listing.folders.length === 0 && listing.files.length === 0 ? (
        <Text style={{ textAlign: 'center', marginTop: 48, fontSize: 14, color: colors.tertiaryLabel }}>{folder ? 'This folder is empty.' : 'No files yet.'}</Text>
      ) : null}
      <FileActionSheet file={sheetFile} client={client} org={org} space={space} spaceName={title} onClose={() => setSheetFile(null)} onDeleted={() => void refresh()} />
      <FolderActionSheet folder={sheetFolder} entries={entries ?? []} client={client} org={org} space={space} onClose={() => setSheetFolder(null)} onChanged={() => void refresh()} />
    </ScrollView>
  );
}

/** The desktop's clash notice as a system alert: Keep both, Replace, or Cancel. */
function askUploadClash(clash: UploadClash): Promise<UploadChoice> {
  return new Promise((resolve) => {
    Alert.alert(
      clash.changed ? `“${clash.path}” changed while saving` : `“${clash.path}” already exists`,
      'Keep both saves a numbered copy. Replace saves a new version and keeps the existing file’s history.',
      [
        { text: 'Keep both', onPress: () => resolve('keep') },
        { text: 'Replace', onPress: () => resolve('replace') },
        { text: 'Cancel', style: 'cancel', onPress: () => resolve('cancel') },
      ],
      { cancelable: true, onDismiss: () => resolve('cancel') },
    );
  });
}

function fileIcon(entry: Entry): string {
  const mime = entry.blob?.mime ?? '';
  if (mime.startsWith('image/')) return 'sf:photo';
  if (entry.path.endsWith('.md')) return 'sf:doc.text';
  if (mime) return 'sf:doc';
  return 'sf:doc.text';
}
