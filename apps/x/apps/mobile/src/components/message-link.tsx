import { router } from 'expo-router';
import { memo, useMemo } from 'react';
import { Pressable, Text, View } from 'react-native';
import { spaces } from '@x/shared';

import { Avatar } from '@/components/avatar';
import { Image } from '@/components/sf-image';
import { useLinkedMessage, type LinkedMessage } from '@/lib/spaces/message-links';
import { useColors } from '@/theme/colors';

// Message links as Slack shows them (2026-12-11, Ramnique in rowboat; the
// desktop's components/spaces/message-link.tsx): the link reads "Arjun in
// #general" on the mention wash, and a quote card of the message sits under
// the post. Both open the message's thread.

const LINK_BLUE = '#0a84ff';

function openLinked(linked: LinkedMessage): void {
  router.push({
    pathname: '/spaces/thread',
    params: { org: linked.org.address, space: linked.message.spaceId, root: linked.message.id, title: 'Thread', focus: 'latest', me: linked.org.memberId },
  });
}

/** The link in the text. An explicit [label](link) keeps its label; a bare link names the message once it loads. */
export function MessageLinkChip({ url, label, memberNames }: { url: string; label: string; memberNames?: ReadonlyMap<string, string> }) {
  const linked = useLinkedMessage(url, memberNames);
  const own = label && !/^https:\/\//.test(label) ? label : null;
  const text = own ?? (linked ? spaces.messageLinkLabel(linked.author, linked.place) : 'Message');
  return (
    <Pressable
      onPress={() => (linked ? openLinked(linked) : undefined)}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 3, backgroundColor: 'rgba(10,132,255,0.13)', borderRadius: 4, borderCurve: 'continuous', paddingHorizontal: 3, transform: [{ translateY: 4 }] }}
    >
      <Image source="sf:bubble.left" style={{ width: 13, height: 13 }} contentFit="contain" tintColor={LINK_BLUE} />
      <Text style={{ fontSize: 16, lineHeight: 20, color: LINK_BLUE }}>{text}</Text>
    </Pressable>
  );
}

/** The quote cards under a message, one per linked message the reader can open (at most three). */
export const MessageLinkCards = memo(function MessageLinkCards({ body, messageId, memberNames }: { body: string; messageId?: string; memberNames?: ReadonlyMap<string, string> }) {
  const links = useMemo(() => spaces.messageLinks(body).filter((l) => l.messageId !== messageId), [body, messageId]);
  if (links.length === 0) return null;
  return (
    <View style={{ gap: 8, marginTop: 6 }}>
      {links.map((l) => (
        <MessageLinkCard key={l.url} url={l.url} memberNames={memberNames} />
      ))}
    </View>
  );
});

function MessageLinkCard({ url, memberNames }: { url: string; memberNames?: ReadonlyMap<string, string> }) {
  const colors = useColors();
  const linked = useLinkedMessage(url, memberNames);
  if (!linked) return null;
  const { message, author, place } = linked;
  const excerpt = spaces.messageLinkExcerpt(message.body, memberNames ?? new Map());
  const at = new Date(message.postedAt);
  const now = new Date();
  const when = at.toDateString() === now.toDateString()
    ? at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })
    : at.toLocaleDateString([], at.getFullYear() === now.getFullYear() ? { day: 'numeric', month: 'short' } : { day: 'numeric', month: 'short', year: 'numeric' });
  return (
    <Pressable
      onPress={() => openLinked(linked)}
      style={({ pressed }) => ({
        gap: 8, padding: 12, borderRadius: 12, borderCurve: 'continuous', borderWidth: 0.5, borderColor: colors.separator,
        backgroundColor: pressed ? colors.separator : colors.secondaryBackground,
      })}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
        <Avatar id={message.author.memberId} name={author} size={32} radius={8} />
        <View style={{ flexShrink: 1 }}>
          <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 6 }}>
            <Text numberOfLines={1} style={{ flexShrink: 1, fontSize: 15, fontWeight: '700', color: colors.label }}>{author}</Text>
            <Text style={{ fontSize: 12, color: colors.secondaryLabel }}>{when}</Text>
          </View>
          {place ? <Text numberOfLines={1} style={{ fontSize: 13, color: colors.secondaryLabel }}>Posted in {place}</Text> : null}
        </View>
      </View>
      {excerpt ? <Text numberOfLines={4} style={{ fontSize: 15, lineHeight: 20, color: colors.label }}>{excerpt}</Text> : null}
    </Pressable>
  );
}
