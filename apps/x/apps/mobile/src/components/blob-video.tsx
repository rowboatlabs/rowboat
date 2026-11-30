import { useEvent } from 'expo';
import { useVideoPlayer, VideoView } from 'expo-video';
import { useCallback, useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, Text, View, useWindowDimensions } from 'react-native';

import { Image as SymbolImage } from '@/components/sf-image';
import { blobHost, parseBlobLink } from '@/components/space-blob-image';
import { useSpacesAccount } from '@/lib/spaces/account';
import { friendlyError } from '@/lib/spaces/errors';
import { videoSource, type VideoSource } from '@/lib/spaces/open-blob';
import { useColors } from '@/theme/colors';

/** Where to pick up after a fresh storage link: the position, and whether it was playing. */
type Resume = { at: number; play: boolean };

/**
 * A video blob with the system player (2026-11-07). It streams (2026-12-01,
 * #1449 item 8): the first frame shows once the player has the start of the
 * file, not the whole of it. Paused until the play button is hit, as Slack
 * and iMessage do.
 */
export function BlobVideo({ org, spaceId, hash, name, dark = true }: {
  org: string;
  spaceId: string;
  hash: string;
  name: string;
  /** White text on black (the full-screen player); off follows the theme. */
  dark?: boolean;
}) {
  const colors = useColors();
  const account = useSpacesAccount();
  const [source, setSource] = useState<VideoSource | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [resume, setResume] = useState<Resume | null>(null);
  const text = dark ? '#fff' : colors.label;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    setSource(null);
    account
      .getAccessToken()
      .then((token) => videoSource(org, spaceId, hash, name, token))
      .then((s) => {
        if (!cancelled) setSource(s);
      })
      .catch((err) => {
        if (!cancelled) setError(friendlyError(err, "You're offline. Try again when you're back online."));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one source per blob (and per retry)
  }, [org, spaceId, hash, name, attempt]);

  const retry = useCallback(() => {
    setResume(null);
    setAttempt((n) => n + 1);
  }, []);
  // A presigned link runs out after 5 minutes: fetch another and carry on.
  const renew = useCallback((at: number, play: boolean) => {
    setResume({ at, play });
    setAttempt((n) => n + 1);
  }, []);

  if (error) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 8, padding: 16 }}>
        <Text style={{ fontSize: 15, color: text, textAlign: 'center' }}>{"Couldn't load the video"}</Text>
        <Pressable onPress={retry} hitSlop={10}>
          <Text style={{ fontSize: 15, fontWeight: '600', color: text }}>Try again</Text>
        </Pressable>
      </View>
    );
  }
  if (!source) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <ActivityIndicator color={text} />
      </View>
    );
  }
  return (
    <Player
      key={source.uri}
      source={source}
      resume={resume}
      onExpired={renew}
      onFailed={() => setError("Couldn't load the video")}
    />
  );
}

// The system controls stay hidden until the video is touched, so until it
// first plays a play button sits over the frame, as in Slack.
function Player({ source, resume, onExpired, onFailed }: {
  source: VideoSource;
  resume: Resume | null;
  onExpired: (at: number, play: boolean) => void;
  onFailed: () => void;
}) {
  const player = useVideoPlayer({ uri: source.uri, headers: source.headers }, (p) => {
    if (!resume) return;
    p.currentTime = resume.at;
    if (resume.play) p.play();
  });
  const { isPlaying } = useEvent(player, 'playingChange', { isPlaying: player.playing });
  const { status } = useEvent(player, 'statusChange', { status: player.status });
  const [started, setStarted] = useState(resume?.play === true);
  useEffect(() => {
    if (isPlaying) setStarted(true);
  }, [isPlaying]);

  const expired = () => source.expiresAt !== undefined && Date.now() >= source.expiresAt;
  useEffect(() => {
    if (status !== 'error') return;
    // Only a spent link is renewed; any other failure would just fail again.
    // A link runs out when the player next asks for bytes: it was playing.
    if (expired()) onExpired(player.currentTime, started);
    else onFailed();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- react to the status only
  }, [status]);

  const play = () => {
    if (expired()) onExpired(player.currentTime, true);
    else player.play();
  };

  return (
    <View style={{ flex: 1 }}>
      <VideoView player={player} style={{ flex: 1 }} contentFit="contain" nativeControls fullscreenOptions={{ enable: true }} />
      {started ? null : (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel="Play video"
          onPress={play}
          style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, alignItems: 'center', justifyContent: 'center' }}
        >
          <View style={{ width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: 'rgba(0,0,0,0.55)' }}>
            <SymbolImage source="sf:play.fill" style={{ width: 22, height: 22, marginLeft: 3 }} contentFit="contain" tintColor="#fff" />
          </View>
        </Pressable>
      )}
    </View>
  );
}

/**
 * A video attached to a message, in the message like an image (2026-11-07):
 * the first frame with the player's controls, at the message column's width.
 * Links carry no dimensions for videos, so the box is 16:9 and the frame fits
 * inside it. `org`: the address of the org the message is read in, which
 * serves the video whatever host the link carries (SpaceBlobImage).
 */
export function MessageVideo({ src, name, org }: { src: string; name: string; org: string }) {
  const colors = useColors();
  const { width: screenWidth } = useWindowDimensions();
  const link = parseBlobLink(src);
  if (!link) return null;
  const width = Math.min(screenWidth - 76, 420);
  const aspect = link.dims ? link.dims.width / link.dims.height : 16 / 9;
  return (
    <View style={{ marginVertical: 6, gap: 4 }}>
      <View style={{ width, height: width / aspect, borderRadius: 10, borderCurve: 'continuous', overflow: 'hidden', backgroundColor: '#000' }}>
        <BlobVideo org={blobHost(link.host, org)} spaceId={link.spaceId} hash={link.hash} name={name} />
      </View>
      <Text numberOfLines={1} style={{ fontSize: 12, color: colors.secondaryLabel, maxWidth: width }}>{name}</Text>
    </View>
  );
}
