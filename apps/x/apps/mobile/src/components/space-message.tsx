import * as Haptics from 'expo-haptics';
import { memo, useCallback, useMemo, useState, type ReactNode, type Ref } from 'react';
import { Linking, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { remember } from '@/lib/remember';
import { formatWhen } from '@/lib/when';
import { isConnectionMember, type Member, type Message } from '@rowboat/spaces-protocol';

import { Image } from '@/components/sf-image';
import * as Clipboard from 'expo-clipboard';
import { spaces } from '@x/shared';

import { ChatMarkdown } from '@/components/markdown';
import { MessageLinkPreviews } from '@/components/link-preview-card';
import { MessageLinkCards, MessageLinkChip } from '@/components/message-link';
import { MessageSecretsCard } from '@/components/message-secrets';
import { PollCard } from '@/components/poll-card';
import { SpaceBlobImage, parseBlobLink } from '@/components/space-blob-image';
import { EmojiPicker } from '@/components/emoji-picker';
import { AgentOrb, Avatar, AuthedImage, useShowsOrb } from '@/components/avatar';
import { isAgentFace, useMemberFace } from '@/lib/spaces/member-faces';
import { ConnectionLogo } from '@/components/connection-logo';
import { useConnectionApp } from '@/lib/spaces/use-connections';
import { BottomSheet } from '@/components/bottom-sheet';
import { useColors } from '@/theme/colors';
import { memberLabel } from '@/lib/spaces/profiles';
import { blobLinkName, isVideoName } from '@/lib/spaces/open-blob';
import { PIN_EMOJI, pinnedByMe } from '@/lib/spaces/pins';
import { isPending } from '@/lib/spaces/send';
import { MessageVideo } from '@/components/blob-video';
import { sessionKind } from '@/lib/spaces/session';

/** The contract's file link: https://<org>/s/<spaceId>/a/<assetId> (the label is the file's name at write time). */
const ASSET_LINK_RE = /^https:\/\/([^/?#]+)\/s\/([^/?#]+)\/a\/([^/?#]+)$/;
export function parseAssetLink(url: string): { host: string; spaceId: string; assetId: string; label: string } | null {
  const m = ASSET_LINK_RE.exec(url);
  if (!m) return null;
  return { host: m[1]!, spaceId: m[2]!, assetId: decodeURIComponent(m[3]!), label: '' };
}

/**
 * File links read as the file (2026-10-28): a bare link (pasted, or written by
 * an agent) has only its URL as text, so it gets the file's name from the
 * space's listing. Code is left alone.
 */
const BARE_ASSET_LINK_RE = /(^|[^(\[<])(https:\/\/[^\s/?#]+\/s\/[^\s/?#]+\/a\/[^\s)?#<>]+)/g;
export function nameFileLinks(body: string, fileNames?: ReadonlyMap<string, string>): string {
  const named = (url: string) => {
    const link = parseAssetLink(url);
    return ((link && fileNames?.get(link.assetId)?.split('/').pop()) || 'File').replace(/[[\]]/g, '');
  };
  return body
    .split(/(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g)
    .map((part, i) =>
      i % 2 === 1
        ? part
        : part
            // A link whose label is its own URL ([url](url), as the composer
            // writes a pasted link) is as good as bare.
            .replace(/\[(https:\/\/[^\]\s]+)\]\((https:\/\/[^)\s]+)\)/g, (m, label: string, url: string) =>
              label === url && parseAssetLink(url) ? `[${named(url)}](${url})` : m,
            )
            .replace(BARE_ASSET_LINK_RE, (_m, lead: string, url: string) => `${lead}[${named(url)}](${url})`),
    )
    .join('');
}

/** What kind of file a name is, for the card's second line. */
function fileKind(name: string): string {
  const ext = /\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase();
  if (!ext || ext === 'md' || ext === 'markdown') return 'Document';
  if (['png', 'jpg', 'jpeg', 'gif', 'webp', 'heic', 'svg'].includes(ext)) return 'Image';
  if (ext === 'pdf') return 'PDF';
  if (isVideoName(name)) return 'Video';
  if (['csv', 'tsv', 'xlsx'].includes(ext)) return 'Spreadsheet';
  return `${ext.toUpperCase()} file`;
}

const FILE_LINE_RE = /^\s*\[([^\]]+)\]\((https:\/\/[^\s/?#]+\/s\/[^\s/?#]+\/a\/[^\s)?#]+)\)\s*$/;
// An attached video on its own line plays in the message, like an image
// (2026-11-07); other attachments stay links.
const BLOB_LINE_RE = /^\s*\[([^\]]+)\]\((https:\/\/[^\s/?#]+\/s\/[^\s/?#]+\/b\/[0-9a-f]{64}(?:\?[^\s)#]*)?)\)\s*$/;
type BodySegment = { kind: 'markdown'; text: string } | { kind: 'file' | 'video'; name: string; url: string };

/** Split a message into markdown and the file links that stand on their own line. */
function splitFileCards(body: string): BodySegment[] {
  const out: BodySegment[] = [];
  let buffer: string[] = [];
  let fence = false;
  const flush = () => {
    const text = buffer.join('\n');
    if (text.trim()) out.push({ kind: 'markdown', text });
    buffer = [];
  };
  for (const line of body.split('\n')) {
    if (/^\s*(```|~~~)/.test(line)) fence = !fence;
    const m = fence ? null : FILE_LINE_RE.exec(line);
    const video = fence || m ? null : BLOB_LINE_RE.exec(line);
    if (m) {
      flush();
      out.push({ kind: 'file', name: m[1]!, url: m[2]! });
    } else if (video && isVideoName(video[1]!)) {
      flush();
      out.push({ kind: 'video', name: video[1]!, url: video[2]! });
    } else buffer.push(line);
  }
  flush();
  return out;
}

/**
 * A file shared on its own line (2026-10-28): a card — icon, name, and what it
 * is and where it lives — instead of an inline link. Tapping opens the file.
 */
function FileCard({ name, path, onPress }: { name: string; path?: string; onPress?: () => void }) {
  const colors = useColors();
  const folder = path && path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : null;
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => ({
        flexDirection: 'row', alignItems: 'center', gap: 10, alignSelf: 'flex-start', maxWidth: 320, minWidth: 220,
        marginVertical: 4, paddingVertical: 10, paddingHorizontal: 12,
        borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator,
        backgroundColor: pressed ? colors.separator : colors.secondaryBackground,
      })}
    >
      <Image source="sf:doc.text" style={{ width: 22, height: 22 }} contentFit="contain" tintColor={colors.secondaryLabel} />
      <View style={{ flexShrink: 1, gap: 1 }}>
        <Text numberOfLines={1} style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>{name}</Text>
        <Text numberOfLines={1} style={{ fontSize: 12, color: colors.secondaryLabel }}>{[fileKind(name), folder].filter(Boolean).join(' · ')}</Text>
      </View>
    </Pressable>
  );
}

/** A message body: markdown, with files on their own line as cards and videos as players. */
export function MessageBody({ body, org, fileNames, rules, onLinkPress }: {
  body: string;
  /** The address of the org the message is read in: it serves the body's attachments whatever host their links carry. */
  org: string;
  /** asset id → path in the space. */
  fileNames?: ReadonlyMap<string, string>;
  rules: Record<string, unknown>;
  onLinkPress: (url: string) => boolean;
}) {
  const segments = useMemo(() => splitFileCards(body), [body]);
  return (
    <>
      {segments.map((seg, i) =>
        seg.kind === 'markdown' ? (
          <ChatMarkdown key={i} extraRules={rules} onLinkPress={onLinkPress}>
            {seg.text}
          </ChatMarkdown>
        ) : seg.kind === 'video' ? (
          <MessageVideo key={i} src={seg.url} name={blobLinkName(seg.url, seg.name)} org={org} />
        ) : (
          <FileCard key={i} name={seg.name} path={fileNames?.get(parseAssetLink(seg.url)?.assetId ?? '')} onPress={() => void onLinkPress(seg.url)} />
        ),
      )}
    </>
  );
}

/**
 * Mentions read as Slack's chips (2026-11-13): tokens keep their link form with
 * the roster's current name ("[@Name](#member:id)", "[@here](#here)",
 * "[@rowboat-local](#rowboat)"), so the link rule can paint them; space tokens
 * stay bold "#Space" as before.
 */
export function chipMentions(body: string, memberNames: ReadonlyMap<string, string>): string {
  return spaces.mapMentionTokens(body, (ref) => {
    if (ref.kind === 'space') return `**#${ref.label}**`;
    // A tag keeps its ?tag (2026-12-17) so its chip reads as named, not asked.
    if (ref.kind === 'member') return `[@${(memberNames.get(ref.id) ?? ref.label).replace(/[[\]\n]/g, ' ').trim() || ref.id}](#member:${ref.id}${ref.tag ? '?tag' : ''})`;
    // The author's own Rowboat on their computer, named as the desktop names it (2026-12-12, desktop #1614).
    if (ref.kind === 'rowboat') return `[@${spaces.LOCAL_AGENT_HANDLE}](#rowboat)`;
    return `[@${ref.kind}](#${ref.kind})`;
  });
}

const orgLink = remember(spaces.parseOrgUrl);
const MENTION_HREF_RE = /^#(member:|here$|rowboat$)/;
export const MEMBER_HREF = '#member:';
/** The member id behind a chip's `#member:<id>` href, a tag's `?tag` aside (2026-12-17). */
export const memberOfHref = (href: string) => href.slice(MEMBER_HREF.length).replace(/\?tag$/, '');
// The link blue the reply chips already use, and a faint wash of it behind mentions.
const LINK_BLUE = '#0a84ff';

type LinkNode = { key: string; attributes: { href?: string }; content?: string; children?: LinkNode[] };
const nodeText = (node: LinkNode): string => node.content || (node.children ?? []).map(nodeText).join('');

/**
 * A mention chip: blue on a faint blue wash, small rounded corners (an inline view, so the corners round).
 * A tag (2026-12-17) names a member without asking them to act: blue without the wash.
 */
function MentionChip({ label, tag, onPress }: { label: string; tag?: boolean; onPress?: () => void }) {
  return (
    <View style={{ backgroundColor: tag ? 'transparent' : 'rgba(10,132,255,0.13)', borderRadius: 4, borderCurve: 'continuous', paddingHorizontal: 3, transform: [{ translateY: 4 }] }}>
      <Text onPress={onPress} style={{ fontSize: 16, lineHeight: 20, color: LINK_BLUE }}>{label}</Text>
    </View>
  );
}

/**
 * Markdown link rule: a file link is a file label (📄 name, no underline), a
 * mention is a chip, a message link names the message (2026-12-11,
 * MessageLinkChip); other links keep the default look. Taps go through
 * onLinkPress, except a message link's, which opens its thread.
 */
export function fileLinkRule(labelColor: string, memberNames?: ReadonlyMap<string, string>) {
  return (node: LinkNode, children: ReactNode, _parent: unknown, styles: { link?: object }, onLinkPress?: (url: string) => boolean) => {
    const href = String(node.attributes.href ?? '');
    if (MENTION_HREF_RE.test(href)) return <MentionChip key={node.key} label={nodeText(node)} tag={href.endsWith('?tag')} onPress={href.startsWith(MEMBER_HREF) ? () => onLinkPress?.(href) : undefined} />;
    if (orgLink(href)?.kind === 'message') return <MessageLinkChip key={node.key} url={href} label={nodeText(node)} memberNames={memberNames} />;
    const file = parseAssetLink(href) !== null;
    return (
      <Text
        key={node.key}
        style={file ? { fontWeight: '600', color: labelColor } : styles.link}
        onPress={() => {
          if (onLinkPress?.(href) !== false) void Linking.openURL(href).catch(() => {});
        }}
      >
        {file ? '📄 ' : null}
        {children}
      </Text>
    );
  };
}

// Shared message presentation for the stream and thread screens: row, reaction
// chips, long-press action sheet. All server calls stay in the screens — this
// file only renders and calls back.

export const QUICK_REACTIONS = ['👍', '❤️', '😂', '🎉', '😮', '🙏'];

/** Local fold of one reaction toggle — mirrors the server's read-side fold. */
export function applyReaction(message: Message, emoji: string, memberId: string, action: 'added' | 'removed'): Message {
  const groups = message.reactions.map((g) => ({ ...g, memberIds: [...g.memberIds] }));
  const group = groups.find((g) => g.emoji === emoji);
  if (action === 'added') {
    if (group) {
      if (!group.memberIds.includes(memberId)) group.memberIds.push(memberId);
    } else {
      groups.push({ emoji, memberIds: [memberId] });
    }
  } else if (group) {
    group.memberIds = group.memberIds.filter((id) => id !== memberId);
  }
  return { ...message, reactions: groups.filter((g) => g.memberIds.length > 0) };
}

// Deterministic avatar tint per author so rows scan like Slack's, without
// shipping profile images. Muted so both themes keep contrast with the initial.
const AVATAR_HUES = [211, 32, 145, 262, 90, 340, 174, 20];
function avatarColor(id: string, dark: boolean): string {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return `hsl(${AVATAR_HUES[h % AVATAR_HUES.length]}, 45%, ${dark ? 32 : 82}%)`;
}

/**
 * When the last reply landed, like Slack's reply row (2026-11-13): the time
 * today, "Yesterday at 10:02 PM", "Sep 1 at 11:02 PM", and the year once it
 * isn't this one.
 */
export function replyTimeLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  const time = formatWhen(at, 'time');
  if (at.toDateString() === now.toDateString()) return time;
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return `Yesterday at ${time}`;
  const day = formatWhen(at, at.getFullYear() === now.getFullYear() ? 'day' : 'dayYear');
  return `${day} at ${time}`;
}

/** Local calendar day of a timestamp, to tell when a day header is due. */
export function dayKey(iso: string): string {
  const at = new Date(iso);
  return `${at.getFullYear()}-${at.getMonth()}-${at.getDate()}`;
}

function ordinal(n: number): string {
  const tens = n % 100;
  if (tens >= 11 && tens <= 13) return `${n}th`;
  return `${n}${['th', 'st', 'nd', 'rd'][n % 10] ?? 'th'}`;
}

/** "Today", "Yesterday", "Oct 7th", and "Oct 7th, 2025" once it isn't this year — as Slack's day headers. */
export function dayLabel(iso: string, now = new Date()): string {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) return 'Today';
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  if (at.toDateString() === yesterday.toDateString()) return 'Yesterday';
  const day = `${formatWhen(at, 'month')} ${ordinal(at.getDate())}`;
  return at.getFullYear() === now.getFullYear() ? day : `${day}, ${at.getFullYear()}`;
}

/**
 * A day's divider over its first message (2026-11-17, Arjun: the phone showed
 * only times, the web has day dividers). Since 2026-12-11 (desktop #1635 "calm
 * session view", issue #1636) the day is a small bordered chip between
 * hairlines that fade out toward the edges: the bold date over a full-width
 * rule read as a second header under the navigation bar. In the stream the
 * same chip floats at the top once its divider scrolls away (FloatingDay).
 */
export function DayHeader({ iso, ref }: { iso: string; ref?: Ref<View> }) {
  const colors = useColors();
  const rule = { flex: 1, height: StyleSheet.hairlineWidth * 2 } as const;
  return (
    <View ref={ref} accessibilityRole="header" style={{ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 16, paddingTop: 14, paddingBottom: 6 }}>
      <View style={{ ...rule, experimental_backgroundImage: `linear-gradient(to right, transparent, ${colors.separator})` }} />
      <DayChip label={dayLabel(iso)} />
      <View style={{ ...rule, experimental_backgroundImage: `linear-gradient(to left, transparent, ${colors.separator})` }} />
    </View>
  );
}

/** The day's chip: on the divider, and floating over a scrolled stream (with a faint lift). */
export function DayChip({ label, floating = false }: { label: string; floating?: boolean }) {
  const colors = useColors();
  return (
    <View
      style={{
        height: 24, paddingHorizontal: 10, borderRadius: 12, justifyContent: 'center',
        borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.separator, backgroundColor: colors.background,
        ...(floating ? { shadowColor: '#000', shadowOpacity: colors.isDark ? 0.3 : 0.08, shadowRadius: 4, shadowOffset: { width: 0, height: 1 } } : null),
      }}
    >
      <Text style={{ fontSize: 12, fontWeight: '500', color: colors.secondaryLabel }}>{label}</Text>
    </View>
  );
}

/**
 * A session's pill on its first message's name line, as on desktop (#1321,
 * 2026-11-07): "Session" ("Huddle" for a huddle's), or "Ended" once it is archived.
 */
export function SessionPill({ message }: { message: Message }) {
  const colors = useColors();
  if (!message.session || message.threadRoot !== undefined) return null;
  const ended = !!message.archived;
  const kind = sessionKind(message.session);
  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={ended ? `${kind}, ended` : kind}
      style={{
        alignSelf: 'center', borderWidth: 1, borderColor: colors.separator, borderRadius: 9,
        paddingHorizontal: 6, height: 18, justifyContent: 'center',
      }}
    >
      <Text style={{ fontSize: 11, fontWeight: '500', color: colors.secondaryLabel }}>{ended ? 'Ended' : kind}</Text>
    </View>
  );
}

/** A connection among a thread's repliers: its app's mark, as its posts carry (2026-12-12, #1465). */
function ReplyConnectionMark({ org, memberId }: { org: string; memberId: string }) {
  return <ConnectionLogo app={useConnectionApp(org, memberId)} size={22} radius={5} />;
}

/**
 * Slack's reply row under a root in the stream (2026-11-13): who replied (the
 * first few, rounded squares), "N replies" in link blue, then when the last one
 * landed. One tap target that opens the thread. `trailing` sits at the end of
 * the row, vertically centered (the combined branches put the agent status there).
 */
export function ReplyRow({ message, org, members, memberNames, onPress, trailing }: {
  message: Message;
  /** The org the space is in, for a connection's logo (2026-12-12, #1465). */
  org: string;
  members?: ReadonlyMap<string, Member>;
  memberNames?: ReadonlyMap<string, string>;
  onPress: () => void;
  trailing?: ReactNode;
}) {
  const colors = useColors();
  const authors = message.replyAuthors.slice(0, 4);
  return (
    <Pressable
      onPress={onPress}
      hitSlop={6}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6, alignSelf: 'flex-start' }}
    >
      {authors.length > 0 ? (
        <View style={{ flexDirection: 'row', gap: 3 }}>
          {authors.map((id) => {
            const m = members?.get(id);
            if (isConnectionMember(m)) return <ReplyConnectionMark key={id} org={org} memberId={id} />;
            return <Avatar key={id} id={id} name={(m ? memberLabel(m) : memberNames?.get(id)) ?? '?'} url={m?.avatarUrl} agent={isAgentFace(m)} size={22} radius={5} />;
          })}
        </View>
      ) : null}
      <Text style={{ fontSize: 13, fontWeight: '500', color: LINK_BLUE }}>
        {message.replyCount} {message.replyCount === 1 ? 'reply' : 'replies'}
      </Text>
      {message.lastReplyAt ? (
        <Text style={{ fontSize: 12, color: colors.tertiaryLabel }}>{replyTimeLabel(message.lastReplyAt)}</Text>
      ) : null}
      {trailing}
    </Pressable>
  );
}

export const MessageRow = memo(function MessageRow({
  message,
  member,
  memberNames,
  fileNames,
  members,
  me,
  onToggleReaction,
  onOpenThread,
  onLongPress,
  onAddReaction,
  alwaysShowReactionBar,
  onVote,
  onRemoveVote,
  onEndPoll,
  onOpenAsset,
  onOpenBlob,
  onOpenMember,
  approvalCard,
  taskCard,
  calendarCard,
  huddleCard,
  chartCard,
  invocationLines,
  onCopySecret,
  org,
}: {
  message: Message;
  /** The address of the org the message is read in: it serves the message's attachments whatever host their links carry. */
  org: string;
  member?: Member;
  /** id → displayName for the whole space — resolves @<memberId> mentions. */
  memberNames?: ReadonlyMap<string, string>;
  /** asset id → file name, so bare file links show the file's name. */
  fileNames?: ReadonlyMap<string, string>;
  /** id → member, for the reply row's avatars. */
  members?: ReadonlyMap<string, Member>;
  me: string;
  onToggleReaction: (message: Message, emoji: string) => void;
  /** Omit on the thread screen (replies have no threads). */
  onOpenThread?: (message: Message) => void;
  onLongPress: (message: Message) => void;
  /** The emoji+ pill — a reactions-only picker (defaults to the full sheet). */
  onAddReaction?: (message: Message) => void;
  /** Thread root: keep the emoji+ pill visible even with zero reactions (Slack). */
  alwaysShowReactionBar?: boolean;
  /** Polls: cast / withdraw / end. Absent = read-only card. */
  onVote?: (message: Message, answerIds: number[]) => void;
  onRemoveVote?: (message: Message) => void;
  onEndPoll?: (message: Message) => void;
  /** A tapped file link (https://<org>/s/<spaceId>/a/<assetId>) — the screen opens the file or hands it to the browser. */
  onOpenAsset?: (link: { host: string; spaceId: string; assetId: string; label: string }) => void;
  /** A tapped attachment (https://<org>/s/<spaceId>/b/<hash>?name=…) — the screen downloads and opens it. */
  onOpenBlob?: (link: { host: string; spaceId: string; hash: string; url: string }) => void;
  /** A tapped author (avatar or name) or mention — the screen opens their profile. */
  onOpenMember?: (memberId: string) => void;
  /** An agent's approval card (2026-11-13), or the space's browser asking to sign in (2026-12-12, #1465): replaces the body, which is its text fallback. Pass only for a message with `approval` or `browserLogin`. */
  approvalCard?: ReactNode;
  /** A task's card (2026-12-01): replaces the body, which is Harbor's text for it, read by agents and older clients. Pass only for a message with `task`. */
  taskCard?: ReactNode;
  /** A calendar event's card (2026-12-10, desktop #1437): replaces the body, which is Harbor's text for it. Pass only for a message with `calendarEntry`. */
  calendarCard?: ReactNode;
  /** A huddle's recap, task list or done line (2026-12-10, desktop #1455): replaces the body, which stays the text agents read. */
  huddleCard?: ReactNode;
  /** A chart proposal's card (2026-12-01), as a task's: it replaces the body, which is Harbor's text for it. Pass only for a message with `chartProposal`. */
  chartCard?: ReactNode;
  /** What the agents this message invoked are doing (InvocationLines). Pass only when there is something to say, so other rows stay memoized. */
  invocationLines?: ReactNode;
  /** Copy a secret this message handed you (2026-12-12): read on the tap, never shown. Stable, so rows stay memoized. */
  onCopySecret?: (message: Message, name: string) => Promise<void>;
}) {
  const colors = useColors();
  const dark = colors.isDark;
  // An agent without a photo is its orb (2026-12-12, desktop #1609); a Slack import's author is a person.
  const orb = useShowsOrb(message.author.memberId, member) && !message.author.slack;
  const name = message.author.slack?.name ?? (member ? memberLabel(member) : message.author.memberId);
  const agent = !message.author.slack && message.author.actingMode !== 'direct';
  // A space connection's member posts its app's updates (spec §8 Space connections, 2026-12-12, #1465): its mark is the
  // app's logo where this phone has read the space's connections, a plug otherwise, and it is labelled a connection, not an agent.
  const connection = isConnectionMember(member);
  const connectionApp = useConnectionApp(org, connection ? message.author.memberId : undefined);
  // A send not yet confirmed (2026-11-13): faded, and no actions — it has no
  // real id for reactions, edits, deletes or a thread yet.
  const pending = isPending(message);
  const openAuthor = pending || !onOpenMember || message.author.slack ? undefined : () => onOpenMember(message.author.memberId);
  const longPress = pending ? undefined : () => {
    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
    onLongPress(message);
  };
  const time = formatWhen(new Date(message.postedAt), 'time');
  // Wire member addresses ("@01ABC…") → bold display names, code spans untouched.
  const body = useMemo(
    () => nameFileLinks(memberNames ? chipMentions(message.body, memberNames) : message.body, fileNames),
    [message.body, memberNames, fileNames],
  );

  // Long-press a reaction chip → who reacted (opens on that emoji's tab).
  const [reactorsFor, setReactorsFor] = useState<string | null>(null);
  // The 📌 group is the pin's storage, not a reaction to show (lib/spaces/pins.ts).
  const reactions = message.reactions.filter((g) => g.emoji !== PIN_EMOJI);

  const imageRule = useMemo(
    () => ({
      image: (node: { key: string; attributes: { src?: string } }) =>
        node.attributes.src ? <SpaceBlobImage key={node.key} src={node.attributes.src} org={org} /> : null,
      link: fileLinkRule(colors.label, memberNames),
    }),
    [colors.label, org, memberNames],
  );
  // Stable, so the body's markdown isn't re-parsed when the row re-renders (#1449).
  const onLinkPress = useCallback(
    (url: string) => {
      if (url.startsWith(MEMBER_HREF)) {
        if (!pending) onOpenMember?.(memberOfHref(url));
        return false;
      }
      const blob = parseBlobLink(url);
      if (blob && onOpenBlob) {
        onOpenBlob({ ...blob, url });
        return false;
      }
      const link = parseAssetLink(url);
      if (!link || !onOpenAsset) return true;
      onOpenAsset(link);
      return false;
    },
    [pending, onOpenMember, onOpenBlob, onOpenAsset],
  );

  // Deleted messages are filtered out by the screens (Slack); one that still
  // has replies stays as a placeholder so its thread remains reachable.
  if (message.deletedAt) {
    return (
      <Pressable
        onPress={onOpenThread && message.replyCount > 0 ? () => onOpenThread(message) : undefined}
        style={{ flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 6 }}
      >
        <View
          style={{
            width: 34, height: 34, borderRadius: 8, borderCurve: 'continuous', marginTop: 2,
            alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground,
          }}
        >
          <Image source="sf:trash" style={{ width: 15, height: 15 }} tintColor={colors.tertiaryLabel} />
        </View>
        <View style={{ flex: 1, justifyContent: 'center', gap: 4 }}>
          <Text style={{ fontSize: 15, color: colors.tertiaryLabel }}>This message was deleted.</Text>
          {onOpenThread && message.replyCount > 0 ? (
            <Text style={{ fontSize: 13, fontWeight: '600', color: '#0a84ff' }}>
              {message.replyCount} {message.replyCount === 1 ? 'reply' : 'replies'} ›
            </Text>
          ) : null}
        </View>
      </Pressable>
    );
  }

  return (
    <>
    <Pressable
      // Tap opens the thread (Slack); long-press keeps the action sheet.
      onPress={onOpenThread && !pending ? () => onOpenThread(message) : undefined}
      onLongPress={longPress}
      delayLongPress={250}
      style={({ pressed }) => ({
        flexDirection: 'row', gap: 10, paddingHorizontal: 16, paddingVertical: 6,
        backgroundColor: pressed && !pending ? colors.secondaryBackground : 'transparent',
        opacity: pending ? 0.6 : 1,
      })}
    >
      {/* The author's avatar and name open their profile (2026-11-30); the rest of the row is the thread's. */}
      <Pressable
        accessibilityLabel={`${name}’s profile`}
        hitSlop={4}
        disabled={!openAuthor}
        onPress={openAuthor}
        onLongPress={longPress}
        delayLongPress={250}
        style={connection ? { marginTop: 2 } : orb ? { width: 34, height: 34, marginTop: 2 } : {
          width: 34, height: 34, borderRadius: 8, borderCurve: 'continuous', marginTop: 2,
          alignItems: 'center', justifyContent: 'center', backgroundColor: avatarColor(message.author.memberId, dark), overflow: 'hidden',
        }}
      >
        {connection ? (
          <ConnectionLogo app={connectionApp} />
        ) : orb ? (
          <AgentOrb id={message.author.memberId} size={34} />
        ) : (
          <>
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>
              {(name[0] ?? '?').toUpperCase()}
            </Text>
            {!message.author.slack && member?.avatarUrl ? <AuthedImage url={member.avatarUrl} style={{ position: 'absolute', top: 0, left: 0, width: 34, height: 34 }} /> : null}
          </>
        )}
      </Pressable>
      <View style={{ flex: 1 }}>
        {/* The pill stays out of the baseline row (2026-11-30): with a bordered box
            in it Yoga measures the row 2.3pt taller than it lays it out, and every
            session in a stream left that much blank space under its last message. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6, flexShrink: 1 }}>
            <Text onPress={openAuthor} onLongPress={longPress} suppressHighlighting style={{ fontSize: 15, fontWeight: '600', color: colors.label, flexShrink: 1 }}>
              {name}{message.author.slack ? ' · Slack' : ''}
              {connection ? <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}>  {connectionApp && connectionApp.name !== name ? `${connectionApp.name} · ` : ''}Connection</Text> : agent ? <Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}>  (agent)</Text> : null}
            </Text>
            <Text style={{ fontSize: 12, color: colors.tertiaryLabel }}>{time}</Text>
            {message.editedAt ? <Text style={{ fontSize: 12, color: colors.tertiaryLabel }}>(edited)</Text> : null}
          </View>
          <SessionPill message={message} />
        </View>
        {(message.approval || message.browserLogin) && approvalCard ? (
          approvalCard
        ) : message.task && taskCard ? (
          taskCard
        ) : message.calendarEntry && calendarCard ? (
          calendarCard
        ) : huddleCard ? (
          huddleCard
        ) : message.chartProposal && chartCard ? (
          chartCard
        ) : message.poll ? (
          <PollCard
            message={message}
            poll={message.poll}
            me={me}
            onVote={onVote ?? (() => {})}
            onRemoveVote={onRemoveVote ?? (() => {})}
            onEndPoll={onEndPoll}
          />
        ) : (
          <>
            {message.author.slack ? <Text style={{ color: colors.label, fontSize: 15 }}>{message.body}{message.author.slack.reactions?.map(r => `\n:${r.name}: × ${r.count} (Slack)`).join('')}</Text> : <MessageBody body={body} org={org} fileNames={fileNames} rules={imageRule} onLinkPress={onLinkPress} />}
            {!message.author.slack && <MessageLinkCards body={message.body} messageId={message.id} memberNames={memberNames} />}
            {!message.author.slack && <MessageLinkPreviews body={message.body} previews={message.linkPreviews} />}
            <MessageSecretsCard message={message} names={memberNames} me={me} {...(onCopySecret && !pending ? { onCopy: (name: string) => onCopySecret(message, name) } : {})} />
          </>
        )}
        {!pending && (reactions.length > 0 || alwaysShowReactionBar) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 4 }}>
            {reactions.map((g) => {
              const mine = g.memberIds.includes(me);
              return (
                <Pressable
                  key={g.emoji}
                  onPress={() => {
                    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                    onToggleReaction(message, g.emoji);
                  }}
                  onLongPress={() => {
                    if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
                    setReactorsFor(g.emoji);
                  }}
                  delayLongPress={250}
                  style={{
                    flexDirection: 'row', gap: 4, paddingHorizontal: 8, paddingVertical: 3,
                    borderRadius: 12, backgroundColor: colors.secondaryBackground,
                    borderWidth: 1, borderColor: mine ? colors.label : 'transparent',
                  }}
                >
                  <Text style={{ fontSize: 13 }}>{g.emoji}</Text>
                  <Text style={{ fontSize: 13, fontWeight: mine ? '600' : '400', color: mine ? colors.label : colors.secondaryLabel }}>
                    {g.memberIds.length}
                  </Text>
                </Pressable>
              );
            })}
            {/* Slack's add-reaction pill: emoji picker only. */}
            <Pressable
              onPress={() => {
                if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                (onAddReaction ?? onLongPress)(message);
              }}
              style={{
                flexDirection: 'row', alignItems: 'center', paddingHorizontal: 8, paddingVertical: 3,
                borderRadius: 12, backgroundColor: colors.secondaryBackground,
              }}
            >
              <Image source="sf:face.smiling" style={{ width: 14, height: 14 }} tintColor={colors.secondaryLabel} />
              <Text style={{ fontSize: 11, fontWeight: '700', color: colors.secondaryLabel, marginLeft: 1, marginTop: -6 }}>+</Text>
            </Pressable>
          </View>
        ) : null}
        {/* The agent status closes the message (2026-11-13): in the stream a small
            icon beside the replies link (InvocationLines compact), in the thread the full line. */}
        {onOpenThread && message.replyCount > 0 ? (
          <ReplyRow message={message} org={org} members={members} memberNames={memberNames} onPress={() => onOpenThread(message)} trailing={invocationLines} />
        ) : invocationLines ? <View style={{ marginTop: 4 }}>{invocationLines}</View> : null}
      </View>
    </Pressable>
    {reactorsFor !== null ? (
      <ReactorsSheet
        message={message}
        initial={reactorsFor}
        me={me}
        memberNames={memberNames}
        onClose={() => setReactorsFor(null)}
      />
    ) : null}
    </>
  );
});

/**
 * Who reacted (Slack's reactions sheet): an "All" tab plus one tab per emoji,
 * each listing the people behind it. Names come from the space roster; you
 * show as "You".
 */
function ReactorsSheet({
  message,
  initial,
  me,
  memberNames,
  onClose,
}: {
  message: Message;
  initial: string;
  me: string;
  memberNames?: ReadonlyMap<string, string>;
  onClose: () => void;
}) {
  const colors = useColors();
  const dark = colors.isDark;
  const [tab, setTab] = useState<string>(initial);
  const nameOf = (id: string) => (id === me ? 'You' : memberNames?.get(id) ?? 'Unknown member');
  const reactions = message.reactions.filter((g) => g.emoji !== PIN_EMOJI);
  const total = reactions.reduce((n, g) => n + g.memberIds.length, 0);
  const rows =
    tab === 'all'
      ? reactions.flatMap((g) => g.memberIds.map((id) => ({ id, emoji: g.emoji })))
      : (reactions.find((g) => g.emoji === tab)?.memberIds ?? []).map((id) => ({ id, emoji: tab }));

  const tabs = [{ key: 'all', label: `All ${total}` }, ...reactions.map((g) => ({ key: g.emoji, label: `${g.emoji} ${g.memberIds.length}` }))];

  return (
    <BottomSheet visible={true} onClose={onClose} maxHeight={0.6}
      style={{ paddingTop: 10, paddingBottom: 34, borderTopLeftRadius: 20, borderTopRightRadius: 20, backgroundColor: colors.background }}
    >
          <View style={{ alignSelf: 'center', width: 36, height: 5, borderRadius: 3, backgroundColor: colors.separator, marginBottom: 12 }} />
          <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ flexGrow: 0 }} contentContainerStyle={{ paddingHorizontal: 16, gap: 8, paddingBottom: 10 }}>
            {tabs.map((t) => {
              const on = t.key === tab;
              return (
                <Pressable
                  key={t.key}
                  onPress={() => {
                    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                    setTab(t.key);
                  }}
                  style={{ paddingHorizontal: 12, paddingVertical: 6, borderRadius: 16, backgroundColor: on ? colors.label : colors.secondaryBackground }}
                >
                  <Text style={{ fontSize: 14, fontWeight: '600', color: on ? colors.background : colors.label }}>{t.label}</Text>
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{ height: 0.5, backgroundColor: colors.separator }} />
          <ScrollView contentContainerStyle={{ paddingVertical: 6 }}>
            {rows.map(({ id, emoji }) => {
              const name = nameOf(id);
              return (
                <View key={`${emoji}:${id}`} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingVertical: 9 }}>
                  <ReactorFace id={id} name={name} dark={dark} />
                  <Text numberOfLines={1} style={{ flex: 1, fontSize: 16, color: colors.label }}>{name}</Text>
                  {tab === 'all' ? <Text style={{ fontSize: 20 }}>{emoji}</Text> : null}
                </View>
              );
            })}
          </ScrollView>
    </BottomSheet>
  );
}

/** Who reacted: an agent as it is everywhere (its orb or photo), a person as the sheet's tile. */
function ReactorFace({ id, name, dark }: { id: string; name: string; dark: boolean }) {
  const colors = useColors();
  if (useMemberFace(id)?.agent) return <Avatar id={id} name={name} size={32} />;
  return (
    <View style={{ width: 32, height: 32, borderRadius: 8, borderCurve: 'continuous', alignItems: 'center', justifyContent: 'center', backgroundColor: avatarColor(id, dark) }}>
      <Text style={{ fontSize: 14, fontWeight: '600', color: colors.label }}>{(name[0] ?? '?').toUpperCase()}</Text>
    </View>
  );
}

/** Long-press sheet: quick reactions + reply. Kept dependency-free (RN Modal). */
export function MessageActionSheet({
  message,
  me,
  onClose,
  onToggleReaction,
  onReply,
  onQuote,
  onForward,
  onToggleSave,
  isSaved,
  onEdit,
  onDelete,
  onReport,
  onBlock,
  linkFor,
  reactionsOnly,
  cancelRequests,
}: {
  message: Message | null;
  me: string;
  onClose: () => void;
  onToggleReaction: (message: Message, emoji: string) => void;
  /** Omit on the thread screen — the composer is already the reply box. */
  onReply?: (message: Message) => void;
  onQuote?: (message: Message) => void;
  /** Opens the forward screen (2026-11-13). */
  onForward?: (message: Message) => void;
  /** Saved for later, this phone only (lib/spaces/saved.ts). */
  onToggleSave?: (message: Message) => void;
  isSaved?: (message: Message) => boolean;
  /** Author-only (the content plane is role-flat). */
  onEdit?: (message: Message) => void;
  onDelete?: (message: Message) => void;
  /** Someone else's message only (App Store Guideline 1.2, 2026-10-20). */
  onReport?: (message: Message) => void;
  onBlock?: (message: Message) => void;
  /** The message's canonical link (https://<org>/s/<space>/m/<id>). */
  linkFor?: (message: Message) => string;
  /** The emoji+ pill's mode: just the reactions row. */
  reactionsOnly?: boolean;
  /** Cancel what this message asked an agent for, while it isn't picked up (2026-12-07, desktop #1518; cancelRequestActions). */
  cancelRequests?: (message: Message) => { key: string; label: string; run: () => void }[];
}) {
  const colors = useColors();
  const [more, setMore] = useState(false);
  if (!message) return null;
  const mine = new Set(message.reactions.filter((g) => g.memberIds.includes(me)).map((g) => g.emoji));
  const isAuthor = message.author.memberId === me;

  // Slack's long-press menu, cut to what the org supports.
  const actions: { key: string; icon: string; label: string; destructive?: boolean; run: () => void }[] = [];
  if (onReply) actions.push({ key: 'reply', icon: 'sf:arrowshape.turn.up.left', label: 'Reply in thread', run: () => onReply(message) });
  if (onQuote) actions.push({ key: 'quote', icon: 'sf:quote.opening', label: 'Quote reply', run: () => onQuote(message) });
  actions.push({ key: 'copy', icon: 'sf:doc.on.doc', label: 'Copy message', run: () => void Clipboard.setStringAsync(message.body) });
  if (linkFor) actions.push({ key: 'link', icon: 'sf:link', label: 'Copy link', run: () => void Clipboard.setStringAsync(linkFor(message)) });
  if (onForward) actions.push({ key: 'forward', icon: 'sf:arrowshape.turn.up.right', label: 'Forward message', run: () => onForward(message) });
  // Pin = the 📌 reaction (lib/spaces/pins.ts); unpin takes back only yours.
  const pinned = pinnedByMe(message, me);
  actions.push({ key: 'pin', icon: pinned ? 'sf:pin.slash' : 'sf:pin', label: pinned ? 'Unpin message' : 'Pin message', run: () => onToggleReaction(message, PIN_EMOJI) });
  if (onToggleSave) {
    const saved = isSaved?.(message) ?? false;
    actions.push({ key: 'save', icon: saved ? 'sf:bookmark.fill' : 'sf:bookmark', label: saved ? 'Remove from saved' : 'Save for later', run: () => onToggleSave(message) });
  }
  for (const c of cancelRequests?.(message) ?? []) actions.push({ ...c, icon: 'sf:xmark.circle' });
  if (isAuthor && !message.author.slack && onEdit && !message.poll) actions.push({ key: 'edit', icon: 'sf:pencil', label: 'Edit message', run: () => onEdit(message) });
  if (isAuthor && onDelete) actions.push({ key: 'delete', icon: 'sf:trash', label: 'Delete message', destructive: true, run: () => onDelete(message) });
  if (!isAuthor && onReport) actions.push({ key: 'report', icon: 'sf:flag', label: 'Report message', destructive: true, run: () => onReport(message) });
  if (!message.author.slack && !isAuthor && onBlock) actions.push({ key: 'block', icon: 'sf:hand.raised', label: 'Block this person', destructive: true, run: () => onBlock(message) });

  return (
    <Modal transparent visible animationType="fade" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, justifyContent: 'flex-end', backgroundColor: 'rgba(0,0,0,0.35)' }} onPress={onClose}>
        <Pressable
          onPress={(e) => e.stopPropagation()}
          style={{
            marginHorizontal: 12, marginBottom: 40, padding: 10, gap: 6,
            borderRadius: 20, borderCurve: 'continuous', backgroundColor: colors.background,
          }}
        >
          <View style={{ flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 4, paddingBottom: reactionsOnly ? 0 : 4 }}>
            {QUICK_REACTIONS.map((emoji) => (
              <Pressable
                key={emoji}
                onPress={() => {
                  if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                  onToggleReaction(message, emoji);
                  onClose();
                }}
                style={{
                  width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center',
                  backgroundColor: mine.has(emoji) ? colors.secondaryBackground : 'transparent',
                }}
              >
                <Text style={{ fontSize: 26 }}>{emoji}</Text>
              </Pressable>
            ))}
            <Pressable
              onPress={() => setMore(true)}
              style={{ width: 46, height: 46, borderRadius: 23, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground }}
            >
              <Image source="sf:plus" style={{ width: 18, height: 18 }} tintColor={colors.secondaryLabel} />
            </Pressable>
          </View>
          <EmojiPicker
            visible={more}
            onClose={() => setMore(false)}
            onPick={(emoji) => {
              onToggleReaction(message, emoji);
              onClose();
            }}
          />
          {!reactionsOnly
            ? actions.map((a) => (
                <Pressable
                  key={a.key}
                  onPress={() => {
                    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
                    onClose();
                    // After the menu's fade-out (2026-10-20): presenting a sheet or
                    // alert over a dismissing modal can crash on iOS.
                    setTimeout(a.run, 350);
                  }}
                  style={({ pressed }) => ({
                    flexDirection: 'row', alignItems: 'center', gap: 14, minHeight: 46,
                    paddingHorizontal: 12, borderRadius: 12, borderCurve: 'continuous',
                    backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
                  })}
                >
                  <Image source={a.icon} style={{ width: 20, height: 20 }} tintColor={a.destructive ? colors.destructive : colors.secondaryLabel} />
                  <Text style={{ fontSize: 16, color: a.destructive ? colors.destructive : colors.label }}>{a.label}</Text>
                </Pressable>
              ))
            : null}
        </Pressable>
      </Pressable>
    </Modal>
  );
}
