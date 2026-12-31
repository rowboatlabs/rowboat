import { Image } from '@/components/sf-image';
import { ImageViewer } from '@/components/space-blob-image';
import * as Clipboard from 'expo-clipboard';
import * as DocumentPicker from 'expo-document-picker';
import { File, Paths } from 'expo-file-system';
import * as ImagePicker from 'expo-image-picker';
import { shrinkPhoto } from '@/lib/spaces/shrink-photo';
import * as Haptics from 'expo-haptics';
import { TextInputWrapper, type PasteEventPayload } from 'expo-paste-input';
import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { ActionSheetIOS, ActivityIndicator, Alert, Keyboard, Pressable, ScrollView, Text, TextInput, View } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';

import { AddSecretSheet, DraftSecretChips } from '@/components/message-secrets';
import { ComposerLinkPreviews } from '@/components/link-preview-card';
import { draftImages } from '@/lib/spaces/draft-gallery';
import { GifSheet, gifsEnabled } from '@/components/gif-sheet';
import { klipyGifMarkdown } from '@x/spaces-client';
import { FIXED_MENTIONS, tokenizeMentions, type MentionPick } from '@/lib/spaces/mention-tokens';
import { secretReaders, valueInBody, withSecret, type DraftSecret } from '@/lib/spaces/message-secrets';
import { previewUrls, withoutPreviews } from '@/lib/spaces/unfurl';
import { clearUnsent, loadUnsent, newUnsentId, saveUnsent, trackSend } from '@/lib/spaces/unsent';
import { Avatar, useIsAgent } from '@/components/avatar';
import { useColors } from '@/theme/colors';

// The space composer (Slack's rounded field) with @-mentions. Pill in, token
// out: typing "@" opens a picker over the roster (+ @here; no @rowboat, see
// lib/spaces/mention-tokens.ts); a pick writes "@Name" into the field and
// remembers name → id; on send every remembered "@Name" (and a bare @here)
// becomes the wire token `[@Name](#member:<id>)` — the only spelling the org
// stamps (mentions.ts).
// A bare @word nobody picked stays prose, as the contract says it should.

export interface SpaceComposerHandle {
  focus(): void;
  /** Prefill a quote of another message ("> …") and focus. */
  quote(text: string): void;
  /** Switch to editing an existing message: its body in the field, send = save. */
  beginEdit(id: string, body: string): void;
  /**
   * Hand a member a secret (2026-12-12, #1477): mention them if the draft
   * doesn't yet, and open Add secret with this name. A setup card's "Reply
   * with the key" uses it.
   */
  handSecret(to: { id: string; label: string }, name: string): void;
}

/** What goes with the words: the secrets added in the composer (2026-12-12). */
export interface SendExtras {
  secrets?: DraftSecret[];
}

/** File extension of a pasted image (expo-paste-input names the temp file by its type) → upload mime. */
const PASTE_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif',
  webp: 'image/webp', heic: 'image/heic', heif: 'image/heif', tiff: 'image/tiff',
};

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The "@query" the cursor sits in, if any. */
function activeMention(text: string, cursor: number): { start: number; query: string } | null {
  const before = text.slice(0, cursor);
  const at = before.lastIndexOf('@');
  if (at < 0) return null;
  if (at > 0 && !/[\s([{]/.test(before[at - 1]!)) return null;
  const query = before.slice(at + 1);
  if (/[\n]/.test(query)) return null;
  return { start: at, query };
}

// Memoized (2026-12-24): the chat and thread screens redraw on every live frame, and the
// box redrew with them. They pass it stable props (useStableCallback) so it doesn't.
export const SpaceComposer = memo(forwardRef<SpaceComposerHandle, {
  placeholder: string;
  members: Member[];
  me: string;
  sending: boolean;
  /** Resolve false when the send failed — the composer puts the draft back. */
  onSend: (body: string, extras: SendExtras) => Promise<boolean> | boolean | void;
  /** Offer Add secret in the "+" menu (absent = no secrets). */
  secrets?: boolean;
  /** In a DM, the other member: a DM's secrets go to them, mention or not (Harbor's rule). */
  directWith?: string;
  /** Upload a picked photo/video and return the markdown to insert (absent = no + button). */
  onPickMedia?: (file: { uri: string; mime: string; name: string }) => Promise<string>;
  /** Save an edit begun with beginEdit (absent = editing unsupported). */
  onEdit?: (id: string, body: string) => Promise<boolean> | boolean | void;
  /** Every change to the text, mentions as tokens: the thread's follow-up line follows it (2026-10-27). */
  onDraftChange?: (body: string) => void;
  /** The chat this box posts to: an unsent message is saved under it until the server confirms (lib/spaces/unsent.ts). */
  draftKey?: string;
  /** Opens poll creation from the "+" menu (absent = no Poll item). */
  onCreatePoll?: () => void;
  /** A word after a suggestion's name, by member id: where a visiting agent is from (2026-12-22, #1774). */
  notes?: ReadonlyMap<string, string>;
  /** This space's own agent, which `@manager` suggests (2026-12-24; @x/shared MANAGER_HANDLE). */
  managerId?: string | undefined;
}>(function SpaceComposer({ placeholder, members, me, sending, onSend, onPickMedia, onEdit, onDraftChange, draftKey, onCreatePoll, notes, managerId, secrets: allowSecrets = false, directWith }, ref) {
  const colors = useColors();
  const inputRef = useRef<TextInput>(null);
  const [text, setText] = useState('');
  const [cursor, setCursor] = useState(0);
  const [picked, setPicked] = useState<Map<string, MentionPick>>(new Map());
  const [uploading, setUploading] = useState(false);
  // The native multiline field keeps its grown height after the text is
  // cleared — remount it after a send so it snaps back to one line.
  const [inputKey, setInputKey] = useState(0);
  // Picked media rides as thumbnails above the field (iMessage/Slack); the
  // wire markdown joins the body only on send.
  const [attachments, setAttachments] = useState<{ key: string; uri: string; md: string; video: boolean; file?: string }[]>([]);
  // The draft image open in the full-screen viewer (2026-12-12, desktop PR #1631's phone half).
  const [previewKey, setPreviewKey] = useState<string | null>(null);
  // Secrets waiting to go with the message (2026-12-12, #1477): in memory only,
  // never in the saved unsent copy, cleared on send and gone with the screen.
  const [secrets, setSecrets] = useState<DraftSecret[]>([]);
  const [secretSheet, setSecretSheet] = useState<{ name?: string } | null>(null);
  const [gifOpen, setGifOpen] = useState(false);
  const memberNames = useMemo(() => new Map(members.map((m) => [m.id, m.displayName])), [members]);
  const previewImages = useMemo(() => draftImages(attachments).map((a) => ({ key: a.key, source: { uri: a.uri } })), [attachments]);
  // Links whose preview the author removed in this draft (2026-12-12, desktop
  // #1645): they send as `<url>`, which no client unfurls.
  const [unpreviewed, setUnpreviewed] = useState<ReadonlySet<string>>(() => new Set());
  // Settled text only: a link being typed would fetch a card per keystroke.
  const [settledText, setSettledText] = useState('');
  useEffect(() => {
    const timer = setTimeout(() => setSettledText(text), 500);
    return () => clearTimeout(timer);
  }, [text]);
  const draftPreviews = useMemo(
    () => previewUrls(settledText).filter((url) => !unpreviewed.has(url) && text.includes(url)),
    [settledText, text, unpreviewed],
  );

  // "+" → photos and videos, any file, or an image on the clipboard, and a
  // poll (2026-11-13, the desktop composer's poll button). 2026-11-13: the
  // field itself now takes an image paste (long-press → Paste, ⌘V; see
  // TextInputWrapper below); "Paste image" stays here because people don't
  // know a chat box accepts images until they see it offered.
  const openAttachMenu = async () => {
    if (!onPickMedia || uploading) return;
    const offerSecret = allowSecrets && !editing;
    if (process.env.EXPO_OS !== 'ios') {
      const offerGif = gifsEnabled && !editing;
      if (!onCreatePoll && !offerSecret && !offerGif) {
        void pickMedia();
        return;
      }
      Alert.alert('Add', undefined, [
        { text: 'Photo or video', onPress: () => void pickMedia() },
        ...(offerGif ? [{ text: 'GIF', onPress: () => setGifOpen(true) }] : []),
        ...(onCreatePoll ? [{ text: 'Poll', onPress: onCreatePoll }] : []),
        ...(offerSecret ? [{ text: 'Secret', onPress: () => setSecretSheet({}) }] : []),
        { text: 'Cancel', style: 'cancel' as const },
      ]);
      return;
    }
    const clip = await Clipboard.hasImageAsync().catch(() => false);
    const options = ['Photo or video', ...(gifsEnabled && !editing ? ['GIF'] : []), 'File', ...(clip ? ['Paste image'] : []), ...(onCreatePoll ? ['Poll'] : []), ...(offerSecret ? ['Secret'] : []), 'Cancel'];
    ActionSheetIOS.showActionSheetWithOptions({ options, cancelButtonIndex: options.length - 1 }, (i) => {
      const picked = options[i];
      if (picked === 'Photo or video') void pickMedia();
      else if (picked === 'GIF') setGifOpen(true);
      else if (picked === 'File') void pickFile();
      else if (picked === 'Paste image') void pasteImage();
      else if (picked === 'Poll') onCreatePoll?.();
      else if (picked === 'Secret') setSecretSheet({});
    });
  };

  const pasteImage = async () => {
    if (!onPickMedia || uploading) return;
    setUploading(true);
    try {
      const image = await Clipboard.getImageAsync({ format: 'png' });
      if (!image) return;
      // A data URL → bytes on disk, so the upload path is the same as a picked photo.
      const base64 = image.data.replace(/^data:[^,]*,/, '');
      const file = new File(Paths.cache, `pasted-${Date.now()}.png`);
      file.create({ overwrite: true });
      file.write(Uint8Array.from(atob(base64), (c) => c.charCodeAt(0)));
      const md = await onPickMedia({ uri: file.uri, mime: 'image/png', name: 'pasted-image.png' });
      setAttachments((prev) => [...prev, { key: `${Date.now()}`, uri: file.uri, md, video: false }]);
    } catch (err) {
      Alert.alert("Couldn't paste the image", err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  // Images pasted straight into the field (2026-11-13). expo-paste-input
  // stops the native paste, writes each image to a temp file and hands us the
  // file URIs; they go up one by one through the same path as "Paste image".
  // Text pastes are left to the TextInput, so they need nothing here.
  const onPaste = async (payload: PasteEventPayload) => {
    if (payload.type !== 'images' || payload.uris.length === 0) return;
    if (!onPickMedia || uploading) return;
    setUploading(true);
    try {
      for (const [i, uri] of payload.uris.entries()) {
        const ext = (uri.match(/\.(\w+)$/)?.[1] ?? 'png').toLowerCase();
        const mime = PASTE_MIME[ext] ?? 'image/png';
        const md = await onPickMedia({ uri, mime, name: `pasted-image.${ext}` });
        setAttachments((prev) => [...prev, { key: `${Date.now()}-${i}`, uri, md, video: false }]);
      }
    } catch (err) {
      Alert.alert("Couldn't paste the image", err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const pickFile = async () => {
    if (!onPickMedia || uploading) return;
    const result = await DocumentPicker.getDocumentAsync({ copyToCacheDirectory: true, multiple: false });
    const asset = result.canceled ? null : result.assets[0];
    if (!asset) return;
    setUploading(true);
    try {
      const mime = asset.mimeType ?? 'application/octet-stream';
      const md = await onPickMedia({ uri: asset.uri, mime, name: asset.name });
      const image = mime.startsWith('image/');
      setAttachments((prev) => [...prev, { key: `${Date.now()}`, uri: asset.uri, md, video: false, ...(image ? {} : { file: asset.name }) }]);
    } catch (err) {
      Alert.alert("Couldn't attach the file", err instanceof Error ? err.message : String(err));
    } finally {
      setUploading(false);
    }
  };

  const pickMedia = async () => {
    if (!onPickMedia || uploading) return;
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images', 'videos'], quality: 0.85 });
    const asset = result.assets?.[0];
    if (result.canceled || !asset) return;
    setUploading(true);
    try {
      const video = asset.type === 'video';
      const picked = {
        uri: asset.uri,
        mime: asset.mimeType ?? (video ? 'video/mp4' : 'image/jpeg'),
        name: asset.fileName ?? `${video ? 'video' : 'photo'}-${Date.now()}`,
      };
      const md = await onPickMedia(video ? picked : await shrinkPhoto({ ...picked, width: asset.width, height: asset.height }));
      setAttachments((prev) => [...prev, { key: `${Date.now()}`, uri: asset.uri, md, video }]);
    } finally {
      setUploading(false);
    }
  };

  const [editing, setEditing] = useState<string | null>(null);
  /** The last send failed and its draft is back in the box. */
  const [failed, setFailed] = useState(false);
  /** The saved unsent copy this box last wrote or restored — the only one it may clear. */
  const ownedUnsent = useRef<string | undefined>(undefined);
  /** Sends not yet answered: the saved copy is theirs until they settle. */
  const [pending, setPending] = useState(0);

  useImperativeHandle(
    ref,
    () => ({
      focus: () => inputRef.current?.focus(),
      quote: (quoted: string) => {
        const block = quoted.split('\n').map((l) => `> ${l}`).join('\n') + '\n\n';
        setText((prev) => (prev.trim() ? `${prev}\n${block}` : block));
        setCursor((c) => c + block.length);
        inputRef.current?.focus();
      },
      beginEdit: (id: string, body: string) => {
        setEditing(id);
        setText(body);
        setCursor(body.length);
        setAttachments([]);
        setSecrets([]);
        inputRef.current?.focus();
      },
      handSecret: (to: { id: string; label: string }, name: string) => {
        setEditing(null);
        const already = [...pickedRef.current.values()].some((p) => p.id === to.id) && textRef.current.includes(`@${to.label}`);
        if (!already) {
          const insert = `@${to.label} `;
          setText((prev) => (prev.trim() ? `${insert}${prev}` : insert));
          setCursor((c) => c + insert.length);
          setPicked((prev) => new Map(prev).set(to.label, { label: to.label, id: to.id }));
        }
        Keyboard.dismiss();
        setSecretSheet({ name });
      },
    }),
    [],
  );

  const cancelEdit = () => {
    setEditing(null);
    setText('');
    setUnpreviewed(new Set());
    setInputKey((k) => k + 1);
  };

  const onDraftChangeRef = useRef(onDraftChange);
  useEffect(() => {
    onDraftChangeRef.current = onDraftChange;
  });
  useEffect(() => {
    onDraftChangeRef.current?.(tokenizeMentions(text, picked));
  }, [text, picked]);

  const active = useMemo(() => activeMention(text, cursor), [text, cursor]);
  const suggestions = useMemo(() => {
    if (!active) return [];
    const q = active.query.toLowerCase();
    // "@man…" puts the space's own agent first (2026-12-24, desktop's same rule):
    // it is picked as itself, so the wire carries its ordinary member token.
    const manager = managerId && spaces.queriesManager(q) ? members.find((m) => m.id === managerId) : undefined;
    const people: MentionPick[] = members
      .filter((m) => m.id !== me && m.id !== manager?.id && m.displayName.toLowerCase().includes(q))
      .slice(0, manager ? 5 : 6)
      .map((m) => ({ label: m.displayName, id: m.id }));
    const fixed = FIXED_MENTIONS.filter((f) => f.label.startsWith(q));
    return [...(manager ? [{ label: manager.displayName, id: manager.id }] : []), ...people, ...fixed];
  }, [active, members, me, managerId]);

  const pick = useCallback(
    (p: MentionPick) => {
      if (!active) return;
      if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
      const insert = `@${p.label} `;
      const next = text.slice(0, active.start) + insert + text.slice(cursor);
      setText(next);
      setCursor(active.start + insert.length);
      setPicked((prev) => new Map(prev).set(p.label, p));
    },
    [active, text, cursor],
  );

  const canSend = (text.trim().length > 0 || attachments.length > 0) && !sending && !uploading;
  // Who the secrets go to, as Harbor will decide it from the mentions.
  const readers = useMemo(() => secretReaders(tokenizeMentions(text, picked), directWith), [text, picked, directWith]);
  const send = () => {
    if (!canSend) return;
    const words = withoutPreviews(tokenizeMentions(text.trim(), picked), [...unpreviewed]);
    const body = [words, ...attachments.map((a) => a.md)].filter(Boolean).join('\n');
    const handing = editing ? [] : secrets;
    if (handing.length > 0 && secretReaders(body, directWith).length === 0) {
      Alert.alert('Who should read it?', 'Mention the people or agents who should read the secret, or remove it.');
      return;
    }
    if (valueInBody(body, handing)) {
      Alert.alert('The secret is in your message', 'Take the value out of the text: it goes only in the secret, so the space never sees it.');
      return;
    }
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    Keyboard.dismiss();
    const editingId = editing;
    // Clear at once (it feels sent), but hold the draft: if the send fails
    // it goes back in the box instead of vanishing (2026-10-03).
    const draft = { text, picked, attachments, unpreviewed, secrets: handing };
    // Edits aren't saved: the message they change is already posted.
    const unsentId = draftKey && !editingId ? newUnsentId() : undefined;
    if (draftKey && unsentId) {
      saveUnsent(draftKey, { id: unsentId, text, picked: [...picked], attachments });
      ownedUnsent.current = unsentId;
    }
    setFailed(false);
    setEditing(null);
    setText('');
    setPicked(new Map());
    setAttachments([]);
    setSecrets([]);
    setUnpreviewed(new Set());
    setInputKey((k) => k + 1);
    setPending((n) => n + 1);
    const settled = Promise.resolve(editingId && onEdit ? onEdit(editingId, body) : onSend(body, handing.length > 0 ? { secrets: handing } : {}))
      .catch(() => false)
      .then((ok) => {
        setPending((n) => n - 1);
        if (ok !== false) {
          if (draftKey && unsentId) clearUnsent(draftKey, unsentId);
          return;
        }
        setFailed(true);
        // Don't clobber anything typed while the send was in flight.
        let restored = false;
        setText((now) => {
          if (now.length > 0) return now;
          restored = true;
          return draft.text;
        });
        setPicked((now) => (now.size > 0 ? now : draft.picked));
        setAttachments((now) => (now.length > 0 ? now : draft.attachments));
        // Back in memory only, as before the send; never into the saved copy.
        setSecrets((now) => (now.length > 0 ? now : draft.secrets));
        setUnpreviewed((now) => (now.size > 0 ? now : draft.unpreviewed));
        if (editingId) setEditing((now) => now ?? editingId);
        if (restored) setInputKey((k) => k + 1);
      });
    if (draftKey && unsentId) trackSend(draftKey, settled);
  };

  // A send that failed after you left this chat, or text you typed and left,
  // comes back on the next open.
  const textRef = useRef(text);
  textRef.current = text;
  const pickedRef = useRef(picked);
  pickedRef.current = picked;
  const boxRef = useRef({ text, attachments });
  boxRef.current = { text, attachments };
  useEffect(() => {
    if (!draftKey) return;
    let cancelled = false;
    void loadUnsent(draftKey).then((draft) => {
      if (cancelled || !draft) return;
      // Don't clobber anything typed while we looked.
      if (boxRef.current.text.length > 0 || boxRef.current.attachments.length > 0) return;
      setText(draft.text);
      setCursor(draft.text.length);
      setPicked(new Map(draft.picked));
      setAttachments(draft.attachments);
      ownedUnsent.current = draft.id;
      setFailed(!draft.typed);
      setInputKey((k) => k + 1);
    });
    return () => {
      cancelled = true;
    };
  }, [draftKey]);

  // The saved copy follows the box: leave and it comes back; clear the box
  // and it's gone. While a send is in flight the slot holds that send, so
  // typing waits until it settles (2026-11-17).
  useEffect(() => {
    if (!draftKey || editing || pending > 0) return;
    if (text.trim() || attachments.length > 0) {
      const id = newUnsentId();
      saveUnsent(draftKey, { id, text, picked: [...picked], attachments, ...(failed ? {} : { typed: true }) });
      ownedUnsent.current = id;
    } else if (ownedUnsent.current) {
      clearUnsent(draftKey, ownedUnsent.current);
    }
  }, [draftKey, failed, editing, pending, text, picked, attachments]);

  // Picked mentions read as pills: bold spans inside the field.
  const styled = useMemo(() => {
    // An old draft's 'rowboat' pick sends as prose (mention-tokens.ts), so it is no pill.
    const labels = [...picked.keys()].filter((label) => picked.get(label)!.id !== 'rowboat').sort((a, b) => b.length - a.length);
    if (labels.length === 0) return text;
    const re = new RegExp(`(@(?:${labels.map(escapeRe).join('|')}))(?![\\w])`, 'g');
    const parts = text.split(re);
    return parts.map((part, i) =>
      i % 2 === 1 ? (
        <Text key={i} style={{ fontWeight: '600', color: '#0a84ff' }}>{part}</Text>
      ) : (
        part
      ),
    );
  }, [text, picked]);

  return (
    <View>
      {suggestions.length > 0 ? (
        <ScrollView
          horizontal
          keyboardShouldPersistTaps="always"
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={{ paddingHorizontal: 12, gap: 6, paddingBottom: 6 }}
        >
          {suggestions.map((s) => (
            <Pressable
              key={s.id}
              onPress={() => pick(s)}
              style={({ pressed }) => ({
                flexDirection: 'row', alignItems: 'center', gap: 6,
                paddingLeft: 6, paddingRight: 10, paddingVertical: 5, borderRadius: 16,
                backgroundColor: pressed ? colors.separator : colors.secondaryBackground,
              })}
            >
              <View style={{ width: 20, height: 20, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.separator }}>
                {s.id === 'here' ? (
                  <Image source="sf:megaphone" style={{ width: 11, height: 11 }} tintColor={colors.label} />
                ) : (
                  <MentionFace id={s.id} label={s.label} />
                )}
              </View>
              <Text style={{ fontSize: 14, color: colors.label }}>@{s.label}</Text>
              {s.id === managerId ? <Text style={{ fontSize: 12, color: colors.secondaryLabel }}>@{spaces.MANAGER_HANDLE}</Text> : null}
              {notes?.get(s.id) ? <Text style={{ fontSize: 12, color: colors.secondaryLabel }}>{notes.get(s.id)}</Text> : null}
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {failed ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 18, paddingBottom: 6 }}>
          <Image source="sf:exclamationmark.circle" style={{ width: 13, height: 13 }} tintColor={colors.destructive} />
          <Text style={{ flex: 1, fontSize: 13, color: colors.destructive }}>Not sent. Check your connection and try again.</Text>
        </View>
      ) : null}
      {/* Slack's composer card: field on top, toolbar below (@ · send). */}
      <View
        style={{
          marginHorizontal: 12,
          borderRadius: 18, borderCurve: 'continuous',
          borderWidth: 0.5, borderColor: colors.separator,
          backgroundColor: colors.secondaryBackground,
          paddingHorizontal: 14, paddingTop: 4, paddingBottom: 6,
        }}
      >
        {editing ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 10 }}>
            <Image source="sf:pencil" style={{ width: 13, height: 13 }} tintColor={colors.secondaryLabel} />
            <Text style={{ flex: 1, fontSize: 13, fontWeight: '600', color: colors.secondaryLabel }}>Editing message</Text>
            <Pressable hitSlop={8} onPress={cancelEdit}>
              <Text style={{ fontSize: 13, color: '#0a84ff' }}>Cancel</Text>
            </Pressable>
          </View>
        ) : null}
        <DraftSecretChips secrets={secrets} readers={readers} names={memberNames} me={me} onRemove={(gone) => setSecrets((all) => all.filter((x) => x !== gone))} />
        {attachments.length > 0 ? (
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingTop: 10, paddingBottom: 2 }}>
            {attachments.map((a) => (
              <View key={a.key} style={{ width: a.file ? 150 : 64, height: 64 }}>
                {a.file ? (
                  <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 10, borderRadius: 10, borderCurve: 'continuous', backgroundColor: colors.background, borderWidth: 0.5, borderColor: colors.separator }}>
                    <Image source="sf:doc" style={{ width: 18, height: 22 }} tintColor={colors.secondaryLabel} />
                    <Text numberOfLines={2} style={{ flex: 1, fontSize: 13, color: colors.label }}>{a.file}</Text>
                  </View>
                ) : a.video ? (
                  <Image source={{ uri: a.uri }} style={{ width: 64, height: 64, borderRadius: 10 }} contentFit="cover" />
                ) : (
                  <Pressable onPress={() => setPreviewKey(a.key)} accessibilityRole="imagebutton" accessibilityLabel="Preview image">
                    <Image source={{ uri: a.uri }} style={{ width: 64, height: 64, borderRadius: 10 }} contentFit="cover" />
                  </Pressable>
                )}
                {a.video ? (
                  <View style={{ position: 'absolute', inset: 0, alignItems: 'center', justifyContent: 'center' }}>
                    <Image source="sf:play.circle.fill" style={{ width: 22, height: 22 }} tintColor="#ffffff" />
                  </View>
                ) : null}
                <Pressable
                  hitSlop={6}
                  onPress={() => setAttachments((prev) => prev.filter((x) => x.key !== a.key))}
                  style={{
                    position: 'absolute', top: -6, right: -6, width: 20, height: 20, borderRadius: 10,
                    alignItems: 'center', justifyContent: 'center', backgroundColor: colors.label,
                  }}
                >
                  <Image source="sf:xmark" style={{ width: 9, height: 9 }} tintColor={colors.background} />
                </Pressable>
              </View>
            ))}
          </ScrollView>
        ) : null}
        {/* A picked GIF goes out at once as its own message (2026-12-15), as on the desktop; the draft stays. */}
        {gifsEnabled ? (
          <GifSheet
            visible={gifOpen}
            onClose={() => setGifOpen(false)}
            onPick={(gif) => {
              setGifOpen(false);
              void Promise.resolve(onSend(klipyGifMarkdown(gif), {})).catch(() => {});
            }}
          />
        ) : null}
        <AddSecretSheet
          visible={secretSheet !== null}
          readers={readers}
          names={memberNames}
          me={me}
          {...(secretSheet?.name ? { initialName: secretSheet.name } : {})}
          onAdd={(added) => setSecrets((all) => withSecret(all, added))}
          onClose={() => setSecretSheet(null)}
        />
        <ImageViewer
          visible={previewKey !== null}
          images={previewImages}
          initialIndex={Math.max(0, previewImages.findIndex((img) => img.key === previewKey))}
          onRemove={(i) => {
            const key = previewImages[i]?.key;
            if (key) setAttachments((prev) => prev.filter((x) => x.key !== key));
          }}
          onClose={() => setPreviewKey(null)}
        />
        {/* The wrapper finds the TextInput inside it again after each inputKey remount. */}
        <TextInputWrapper onPaste={(p) => void onPaste(p)}>
          <TextInput
            ref={inputRef}
            key={inputKey}
            style={{ minHeight: 40, maxHeight: 140, fontSize: 16, lineHeight: 22, color: colors.label, paddingVertical: 8 }}
            placeholder={placeholder}
            placeholderTextColor={colors.tertiaryLabel}
            onChangeText={setText}
            onSelectionChange={(e) => setCursor(e.nativeEvent.selection.end)}
            multiline
          >
            {styled}
          </TextInput>
        </TextInputWrapper>
        <ComposerLinkPreviews urls={draftPreviews} onRemove={(url) => setUnpreviewed((all) => new Set(all).add(url))} />
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18, paddingTop: 2 }}>
          {onPickMedia ? (
            <Pressable
              hitSlop={8}
              disabled={uploading}
              onPress={() => void openAttachMenu()}
              style={{
                width: 26, height: 26, borderRadius: 13, alignItems: 'center', justifyContent: 'center',
                backgroundColor: colors.isDark ? 'rgba(255,255,255,0.08)' : 'rgba(0,0,0,0.05)',
                opacity: uploading ? 0.5 : 1,
              }}
            >
              {uploading ? <ActivityIndicator size="small" /> : <Image source="sf:plus" style={{ width: 14, height: 14 }} tintColor={colors.secondaryLabel} />}
            </Pressable>
          ) : null}
          <Pressable
            hitSlop={8}
            onPress={() => {
              // Insert "@" at the cursor and open the picker.
              const at = cursor;
              const needsSpace = at > 0 && !/[\s([{]/.test(text[at - 1] ?? '');
              const insert = `${needsSpace ? ' ' : ''}@`;
              setText(text.slice(0, at) + insert + text.slice(at));
              setCursor(at + insert.length);
              inputRef.current?.focus();
            }}
          >
            <Image source="sf:at" style={{ width: 22, height: 22 }} tintColor={colors.secondaryLabel} />
          </Pressable>
          <View style={{ flex: 1 }} />
          <Pressable
            hitSlop={8}
            onPress={send}
            disabled={!canSend}
            style={{ opacity: canSend ? 1 : 0.3 }}
          >
            <Image source={editing ? "sf:checkmark.circle.fill" : "sf:paperplane.fill"} style={{ width: 22, height: 22 }} tintColor={colors.label} />
          </Pressable>
        </View>
      </View>
    </View>
  );
}));

/** A mention suggestion's face: an agent as it is everywhere, its orb or photo (2026-12-12, desktop #1609); else the initial. */
function MentionFace({ id, label }: { id: string; label: string }) {
  const colors = useColors();
  if (useIsAgent(id)) return <Avatar id={id} name={label} size={20} agent />;
  return <Text style={{ fontSize: 10, fontWeight: '600', color: colors.label }}>{(label[0] ?? '?').toUpperCase()}</Text>;
}
