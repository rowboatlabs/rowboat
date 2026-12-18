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
import { saveUpload, type UploadChoice, type UploadClash } from '@/lib/spaces/file-actions';
import type { Asset } from '@rowboat/spaces-protocol';
import { useColors } from '@/theme/colors';
import { SkeletonRows } from '@/components/skeleton';

// A space's files: entries grouped into a collapsible tree on
// '/' (folders are display only — same shape as the Brain tree). Changesets
// arriving over the WS refresh the listing.
// Long-press a folder to rename, move or trash it (2026-11-13); Trash in the
// header brings deleted files back.

type Entry = Asset;

interface Node {
  name: string;
  path: string;
  kind: 'dir' | 'file';
  entry?: Entry;
  children: Node[];
}

function buildTree(entries: Entry[]): Node[] {
  const root: Node = { name: '', path: '', kind: 'dir', children: [] };
  for (const entry of entries) {
    const parts = entry.path.split('/');
    let node = root;
    parts.forEach((part, i) => {
      const leaf = i === parts.length - 1;
      let child = node.children.find((c) => c.name === part && c.kind === (leaf ? 'file' : 'dir'));
      if (!child) {
        child = { name: part, path: parts.slice(0, i + 1).join('/'), kind: leaf ? 'file' : 'dir', children: [] };
        if (leaf) child.entry = entry;
        node.children.push(child);
      }
      node = child;
    });
  }
  const sort = (nodes: Node[]): Node[] => {
    nodes.sort((a, b) => (a.kind !== b.kind ? (a.kind === 'dir' ? -1 : 1) : a.name.localeCompare(b.name, undefined, { sensitivity: 'base' })));
    nodes.forEach((n) => sort(n.children));
    return nodes;
  };
  return sort(root.children);
}

export default function SpaceFilesScreen() {
  const colors = useColors();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; title: string }>();
  const { org, space, title } = params;

  const client = useMemo(
    () => new SpacesClient({ baseUrl: `https://${org}`, token: (opts) => account.getAccessToken(opts) }),
    [org, account],
  );

  const [entries, setEntries] = useState<Entry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const loaded = useRef(false);

  // Upload (2026-10-07): a picked file becomes a space asset at the top
  // level under its own name — bytes to the blob store, then createAsset.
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
        path: name,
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

  const tree = useMemo(() => buildTree(entries ?? []), [entries]);
  const [sheetFile, setSheetFile] = useState<SheetFile | null>(null);
  const [sheetFolder, setSheetFolder] = useState<string | null>(null);

  const open = (node: Node) => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    if (!node.entry) return;
    router.push({ pathname: '/spaces/file', params: { org, space, assetId: node.entry.id, path: node.path, title: node.name, mime: node.entry.blob?.mime ?? '' } });
  };

  const toggle = (path: string) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  };

  const renderNodes = (nodes: Node[], depth: number): React.ReactNode =>
    nodes.map((node) => (
      <View key={`${node.kind}:${node.path}`}>
        <Pressable
          onPress={() => (node.kind === 'dir' ? toggle(node.path) : open(node))}
          // Long-press a file: send it in the chat, copy or share its link (2026-10-28);
          // rename, history, Trash (2026-11-13). A folder: rename or Trash.
          onLongPress={() => {
            if (node.kind === 'file' && !node.entry) return;
            if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
            if (node.kind === 'dir') setSheetFolder(node.path);
            else setSheetFile({ assetId: node.entry!.id, name: node.name, path: node.path, version: node.entry!.version });
          }}
          style={({ pressed }) => ({
            flexDirection: 'row', alignItems: 'center', gap: 8,
            paddingVertical: 10, paddingRight: 16, paddingLeft: 16 + depth * 18,
            backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
          })}
        >
          <Image
            source={node.kind === 'dir' ? (collapsed.has(node.path) ? 'sf:chevron.right' : 'sf:chevron.down') : fileIcon(node)}
            style={{ width: node.kind === 'dir' ? 12 : 16, height: node.kind === 'dir' ? 12 : 16 }}
            tintColor={node.kind === 'dir' ? colors.tertiaryLabel : colors.secondaryLabel}
          />
          <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, color: colors.label, fontWeight: node.kind === 'dir' ? '600' : '400' }}>
            {node.name}
          </Text>
        </Pressable>
        {node.kind === 'dir' && !collapsed.has(node.path) ? renderNodes(node.children, depth + 1) : null}
      </View>
    ));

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
          title: title ? `${title} files` : 'Files',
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
      {entries !== null ? renderNodes(tree, 0) : null}
      {entries?.length === 0 ? (
        <Text style={{ textAlign: 'center', marginTop: 48, fontSize: 14, color: colors.tertiaryLabel }}>No files yet.</Text>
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

function fileIcon(node: Node): string {
  const mime = node.entry?.blob?.mime ?? '';
  if (mime.startsWith('image/')) return 'sf:photo';
  if (node.name.endsWith('.md')) return 'sf:doc.text';
  if (mime) return 'sf:doc';
  return 'sf:doc.text';
}
