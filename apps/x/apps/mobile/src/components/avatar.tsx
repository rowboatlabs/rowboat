import { Image } from 'expo-image';
import { useEffect, useState } from 'react';
import { Text, View, type ImageStyle, type StyleProp } from 'react-native';
import type { Member } from '@rowboat/spaces-protocol';

import { orbTintIndex } from '@x/spaces-client/dist/huddle-orb-tint.js';

import { ORB_PICTURES } from '@/components/orb-pictures';
import { useSpacesAccount } from '@/lib/spaces/account';
import { isAgentFace, useMemberFace } from '@/lib/spaces/member-faces';
import { useColors } from '@/theme/colors';

// Profile images (Harbor CONTRACT.md, 2026-10-02): avatars and org logos are
// served by the org at …/v1/images/<sha256>, to members only — so every image
// needs the bearer. The last token is shared so a remounted row paints from
// expo-image's cache in the same frame; the hash is the cache key (a changed
// picture is a changed URL).
let lastToken: string | null = null;

export function AuthedImage({ url, style }: { url: string; style: StyleProp<ImageStyle> }) {
  const account = useSpacesAccount();
  const [token, setToken] = useState<string | null>(lastToken);
  useEffect(() => {
    let cancelled = false;
    account
      .getAccessToken()
      .then((t) => {
        lastToken = t;
        if (!cancelled) setToken(t);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [account, url]);
  if (!token) return null;
  return (
    <Image
      source={{ uri: url, headers: { authorization: `Bearer ${token}` }, cacheKey: url.split('/').pop() ?? url }}
      style={style}
      contentFit="cover"
      cachePolicy="memory-disk"
      recyclingKey={url}
    />
  );
}

const HUES = [211, 262, 174, 32, 340, 90];
export function hueOf(id: string): number {
  let h = 0;
  for (let i = 0; i < id.length; i++) h = (h * 31 + id.charCodeAt(i)) >>> 0;
  return HUES[h % HUES.length]!;
}

/**
 * An agent without a photo, as its orb (2026-12-12, desktop #1609: "the orb profile for agents should appear
 * everywhere"): the desktop shader's still picture in the agent's own metal (spaces-client orbTintIndex, so it
 * is the same metal on both), never a live orb, since a list can hold dozens. The pictures ship with the app,
 * one per metal, theme and size, so expo-image decodes each once and every row of that agent shares it.
 * Always a circle, as on the desktop, where circles are kept for agents.
 */
export function AgentOrb({ id, size }: { id: string; size: number }) {
  const colors = useColors();
  const pictures = ORB_PICTURES[orbTintIndex(id)]![colors.isDark ? 'dark' : 'light'];
  return (
    <Image
      source={size <= 36 ? pictures.sm : pictures.lg}
      style={{ width: size, height: size, borderRadius: size / 2 }}
      contentFit="cover"
      cachePolicy="memory"
      accessibilityIgnoresInvertColors
    />
  );
}

/**
 * Whether a surface that draws its own tile for a member (the stream's author, the activity row) draws
 * this one as an agent instead: its orb, or its photo. `member` when the caller holds it, else the rosters.
 */
export function useIsAgent(id: string, member?: Pick<Member, 'kind' | 'agentKind'>): boolean {
  const face = useMemberFace(id);
  return (isAgentFace(member) ?? face?.agent) === true;
}

/** {@link useIsAgent}, and it has no photo: the tile is its orb. */
export function useShowsOrb(id: string, member?: Pick<Member, 'kind' | 'agentKind' | 'avatarUrl'>): boolean {
  const face = useMemberFace(id);
  return (isAgentFace(member) ?? face?.agent) === true && !(member ?? face)?.avatarUrl;
}

/**
 * A member: their photo when they have one, else their initial on a soft tint of their own hue; an agent
 * without a photo is its orb. `radius` makes a rounded square instead of a circle (the stream's reply row,
 * 2026-11-13); an orb stays round. `agent` is for a caller that holds the member; otherwise the rosters
 * the phone has read say (lib/spaces/member-faces.ts), and an agent's photo comes from there too.
 */
export function Avatar({ id, name, size, url, radius, agent }: { id: string; name: string; size: number; url?: string; radius?: number; agent?: boolean }) {
  const colors = useColors();
  const known = useMemberFace(id);
  const isAgent = agent ?? known?.agent ?? false;
  const photo = url ?? (isAgent ? known?.avatarUrl : undefined);
  if (isAgent && !photo) return <AgentOrb id={id} size={size} />;
  const hue = hueOf(id);
  return (
    <View
      style={{
        width: size, height: size, borderRadius: isAgent ? size / 2 : radius ?? size / 2, borderCurve: radius !== undefined && !isAgent ? 'continuous' : undefined,
        overflow: 'hidden', alignItems: 'center', justifyContent: 'center',
        backgroundColor: colors.isDark ? `hsl(${hue}, 32%, 26%)` : `hsl(${hue}, 62%, 90%)`,
      }}
    >
      <Text style={{ fontSize: size * 0.43, fontWeight: '600', color: colors.isDark ? `hsl(${hue}, 70%, 82%)` : `hsl(${hue}, 48%, 34%)` }}>
        {(name[0] ?? '?').toUpperCase()}
      </Text>
      {photo ? <AuthedImage url={photo} style={{ position: 'absolute', top: 0, left: 0, width: size, height: size }} /> : null}
    </View>
  );
}
