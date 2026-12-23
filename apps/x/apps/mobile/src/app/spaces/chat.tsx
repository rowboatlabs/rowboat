import { PrimaryButton } from '@/components/grouped';
import { reportMobileActivity, useReloadOnResume } from '../../lib/spaces/activity';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Alert, FlatList, Linking, Pressable, ScrollView, Text, View, type LayoutChangeEvent, type ListRenderItem, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useHomeBackButton } from '@/components/home-back';
import { openMember } from '@/lib/spaces/open-member';
import { useKeyboardVisible } from '@/lib/use-keyboard-visible';
import { isConnectionMember, onServer, type Approval, type Invocation, type Member, type Message, type Space, type Task } from '@rowboat/spaces-protocol';
import { spaces } from '@x/shared';

import { FloatingDay, useFloatingDay } from '@/components/floating-day';
import { DayHeader, MessageActionSheet, MessageRow, applyReaction, dayKey } from '@/components/space-message';
import { SpaceComposer, type SendExtras, type SpaceComposerHandle } from '@/components/space-composer';
import { SpaceHeaderMenu } from '@/components/space-header-menu';
import { huddleAudioAvailable } from '../../../modules/huddle-audio';
import { applyPollVote } from '@/components/poll-card';
import { ApprovalCard } from '@/components/approval-card';
import { copyMessageSecret } from '@/components/message-secrets';
import { BrowserLoginCard } from '@/components/browser-login-card';
import { useConnectionAppsOf } from '@/lib/spaces/use-connections';
import { useVisitorCaptions } from '@/lib/spaces/use-visitors';
import { TaskCard, useTakeTask } from '@/components/task-parts';
import { ChartProposalCard } from '@/components/chart-parts';
import { AgentActivity, InvocationLines, cancelRequestActions } from '@/components/invocation-lines';
import { UNDER_MESSAGE, atWork, foldInvocations, frameInvocation, invocationsByMessage, useAgentsCanStop } from '@/lib/spaces/invocations';
import { useUnfollowed } from '@/lib/spaces/follow';
import { CalendarCard } from '@/components/calendar-card';
import { noteCalendarEntries } from '@/lib/spaces/calendar';
import { HuddleRecapCard, HuddleStartedLine } from '@/components/huddle-cards';
import { huddleEntry } from '@/lib/huddle/intro';
import { refreshUnread, useDirectory } from '@/lib/spaces/directory';
import { isHuddleQuiet, isHuddleWarm, parseHuddleRecap, stuckHuddleThreads } from '@/lib/spaces/huddle';
import { AgentOptionsCaret, AgentOptionsChip } from '@/components/agent-options';
import { agentOptionsFor, lastUsed, mentionedIds, usualSettings, useAgentOffers, type OptionValues } from '@/lib/spaces/agent-options';
import { setActiveSpace } from '@/lib/push';
import { enterView } from '@/lib/spaces/notify-banner';
import { useSpacesAccount, useSpacesToken } from '@/lib/spaces/account';
import { STREAM_CACHE_LIMIT, loadRoster, loadValue, peekRoster, peekValue, saveRoster, saveValue, seedThreadRoot } from '@/lib/spaces/cache';
import { StatusBanner } from '@/components/status-banner';
import { isNetworkError } from '@/lib/spaces/errors';
import { blobLinkName, downloadBlob, isVideoName, shareFile } from '@/lib/spaces/open-blob';
import { DownloadPill, useDownload } from '@/components/download-progress';
import { secretReaders, secretsPayload, withPendingSecrets } from '@/lib/spaces/message-secrets';
import { foldLive, lastConfirmedOffset, pendingMessage, postMessageReliably, settlePending, withoutPending } from '@/lib/spaces/send';
import { toggleSaved, useSaved } from '@/lib/spaces/saved';
import { feedbackOf } from '@/lib/spaces/feedback';
import { sessionTitleOf } from '@/lib/spaces/session';
import { noteTasks } from '@/lib/spaces/tasks';
import { noteProposals } from '@/lib/spaces/chart';
import { fetchLinkPreview, peekCard, previewUrls, primeLinkPreviews, readPreviewsVia } from '@/lib/spaces/link-preview';
import { rowNodes, useRowNode } from '@/lib/spaces/row-nodes';

/**
 * Rows whose link cards must be in before a channel is revealed, and how long
 * we'll wait. Cards already on disk paint with their rows; this only waits on
 * new links, and 700ms held every first open of a busy space (2026-11-30, #1449).
 * The wait runs from when the messages are known, not from the list's first
 * layout: a card that landed after the reveal grew its row under you, and the
 * list jumped to follow (2026-12-20, #1449, seen on a simulator).
 */
const TAIL_ROWS = 8;
const TAIL_WAIT_MS = 450;
import { PAGE_ROWS, olderWindow, windowStart, withLatest, withOlder, type StreamWindow } from '@/lib/spaces/stream-window';
import { useOrgClient } from '@/lib/spaces/invites';
import { keepList, keepMembers } from '@/lib/spaces/keep';
import { isDeparted, isOthersPersonalAgent, memberLabel, useFileNames, useMemberNames, useProfiles } from '@/lib/spaces/profiles';
import { blockMember, reportMessage, useBlockedIds } from '@/lib/spaces/moderation';
import { SpacesLive } from '@x/spaces-client';
import { useColors } from '@/theme/colors';
import { SkeletonMessages } from '@/components/skeleton';

type StreamRow = { message: Message; newDay: boolean };
const rowKey = (row: StreamRow) => row.message.id;
const OLDER = <SkeletonMessages count={2} still />;
/** Rows in the first frame: about a screenful, since the push animation waits for them. */
const INITIAL_ROWS = 8;
// The list's props are constants or kept: a new object or closure re-renders it, and every cell, on each screen render (2026-12-20, #1449).
const LIST_CONTENT = { paddingVertical: 12 } as const;
const KEEP_POSITION = { minIndexForVisible: 0 } as const;
const LIST_SHOWN = { flex: 1, opacity: 1 } as const;
const LIST_HIDDEN = { flex: 1, opacity: 0 } as const;

// One space's stream (S2): root messages newest at the bottom, live over the
// org WS, composer to post. Long-press a row for reactions / reply-in-thread;
// replies live on the thread screen.
export default function SpaceChatScreen() {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  const account = useSpacesAccount();
  const params = useLocalSearchParams<{ org: string; space: string; title: string; me: string; kind?: string; fresh?: string }>();
  const { org, space, me } = params;
  // The space as Home last listed it (2026-11-10): links and pushes open the
  // chat with no title or kind, so the name and kind come from here, or from
  // the server when the list hasn't seen this space yet.
  // Keyed by id: the router reuses this screen when a link opens another space.
  const [fetchedSpace, setFetchedSpace] = useState<Space | undefined>();
  const spaceInfo = useMemo(
    () => (fetchedSpace?.id === space ? fetchedSpace : peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space)),
    [fetchedSpace, org, space],
  );
  // A DM's membership is fixed, so it has no Members button (2026-11-02). Home
  // says so in the params; other ways in fall back to the space list.
  const direct = params.kind === 'direct' || spaceInfo?.kind === 'direct';

  const client = useOrgClient(org);

  // Stream tail cache: paint the last visit instantly (and offline), then the
  // server's answer replaces it.
  const streamCacheKey = `stream:${org}:${space}`;
  // Opened from a notification (fresh=1, 2026-12-14): the saved tail can't hold
  // the message it was about, so wait briefly for the server instead.
  const fresh = params.fresh === '1';
  const [messages, setMessages] = useState<Message[] | null>(() => (fresh ? null : peekValue<Message[]>(streamCacheKey) ?? null));
  const [members, setMembers] = useState<Map<string, Member>>(() => new Map((peekRoster(org, space) ?? []).map((m) => [m.id, m])));
  // A DM's secrets go to its other member, mention or not (Harbor's rule, 2026-11-04).
  const directWith = direct ? [...members.keys()].find((id) => id !== me) : undefined;
  // A connection member's posts carry its app's logo (2026-12-12, #1465): its space's connections are read once it shows up.
  useConnectionAppsOf(client, org, space, members.values());
  // A visiting agent's mention says which space it is from (2026-12-22, #1774).
  const visitorNotes = useVisitorCaptions(client, org, space, members.values());
  const profiles = useProfiles(client, org, members);
  // A tapped name, avatar or mention opens that person's profile (2026-11-30).
  const openProfile = useCallback((id: string) => openMember({ org, me, id, member: profiles.get(id), space }), [org, me, profiles, space]);
  useEffect(() => {
    if (params.title || spaceInfo) return;
    let cancelled = false;
    client
      .listSpaces({ includeDirect: true })
      .then((all) => !cancelled && setFetchedSpace(all.find((s) => s.id === space)))
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [client, space, params.title, spaceInfo]);
  // A DM is named for the other person; notes to self for you.
  const dmName = useMemo(() => {
    if (!direct) return undefined;
    const other = [...members.values()].find((m) => m.id !== me);
    if (other) return memberLabel(other);
    const self = members.get(me);
    return self ? `${self.displayName} (you)` : undefined;
  }, [direct, members, me]);
  const title = params.title ?? dmName ?? spaceInfo?.name;
  const fileNames = useFileNames(client, org, space);
  // People you blocked (2026-10-20): their messages are hidden on this phone.
  const blockedIds = useBlockedIds(org);
  const blockedKey = [...blockedIds].join(',');
  const memberNames = useMemberNames(profiles);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [actionMessage, setActionMessage] = useState<Message | null>(null);
  const [reactionsOnly, setReactionsOnly] = useState(false);
  // Virtualized (2026-11-30, #1449): a ScrollView mounted every loaded row at
  // once; the list keeps a few screens around the viewport mounted.
  const listRef = useRef<FlatList<StreamRow>>(null);
  // The ScrollView's own scrollToEnd: FlatList's estimates the end from row
  // metrics and stops short of the content's bottom padding.
  // (Typed as an element in RN's .d.ts; it is the ScrollView.)
  // Android's header is solid (spaces/_layout.tsx), so content already starts below it.
  const headerHeight = useHeaderHeight() * (process.env.EXPO_OS === 'android' ? 0 : 1);
  // A stream shorter than the screen ends where it starts, below the header:
  // iOS's scrollToEnd stops at offset 0, which put a short DM's messages under
  // the see-through header (2026-12-20, #1449, seen on a simulator).
  const contentHeight = useRef(0);
  const viewportHeight = useRef(0);
  const scrollToEnd = useCallback(
    (animated: boolean) => {
      const list = listRef.current?.getScrollResponder() as unknown as ScrollView | undefined;
      if (contentHeight.current > 0 && contentHeight.current <= viewportHeight.current - headerHeight) list?.scrollTo({ y: -headerHeight, animated });
      else list?.scrollToEnd({ animated });
    },
    [headerHeight],
  );
  // Bottom-anchored by hand (so iOS's soft scroll edge can run under the
  // see-through header — an inverted list breaks it):
  //  - first paint is hidden until we've jumped to the newest message;
  //  - content growth follows the bottom only while you're AT the bottom
  //    and not touching the list;
  //  - maintainVisibleContentPosition keeps your place when rows above you
  //    grow (late link cards/images) — the old flicker.
  const [positioned, setPositioned] = useState(false);
  const revealing = useRef(false);
  const messagesRef = useRef<Message[] | null>(null);
  // "Follow the bottom" is YOUR intent, decided only when a drag settles —
  // never by programmatic or keep-position scrolls (those fooled it before).
  // Keep-position (maintainVisibleContentPosition) is always on: when rows
  // ABOVE the viewport change height — a first open lands a dozen link cards
  // in ~1.5s — iOS corrects the offset natively in the same frame. Doing it
  // from JS a frame late was the flicker.
  const atBottom = useRef(true);
  const dragging = useRef(false);
  // Jump-to-latest button: shown once you're more than a screenful-ish up,
  // with a dot when something new landed while you were away.
  const [away, setAway] = useState(false);
  const [newWhileAway, setNewWhileAway] = useState(false);
  const awayRef = useRef(false);
  const onScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = e.nativeEvent;
    const gap = contentSize.height + (contentInset?.bottom ?? 0) - (contentOffset.y + layoutMeasurement.height);
    const next = gap > 400;
    if (next !== awayRef.current) {
      awayRef.current = next;
      setAway(next);
      if (!next) setNewWhileAway(false);
    }
  }, []);
  const jumpToLatest = useCallback(() => {
    if (process.env.EXPO_OS === 'ios') void Haptics.selectionAsync();
    atBottom.current = true;
    programmaticUntil.current = Date.now() + 800;
    scrollToEnd(true);
  }, [scrollToEnd]);
  // Our own scrolls end with a momentum-end event too; only a finger's
  // scroll may change whether we're following the bottom.
  const programmaticUntil = useRef(0);
  const onDragBegin = useCallback(() => {
    dragging.current = true;
  }, []);
  const settle = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const byHand = dragging.current || Date.now() > programmaticUntil.current;
    dragging.current = false;
    if (!byHand) return;
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = e.nativeEvent;
    atBottom.current = contentSize.height + (contentInset?.bottom ?? 0) - (contentOffset.y + layoutMeasurement.height) < 80;
  }, []);
  // After layout commits (a frame later), not mid-layout.
  const toEnd = useCallback(() => {
    requestAnimationFrame(() => scrollToEnd(false));
  }, [scrollToEnd]);
  const onContentSizeChange = useCallback((_w: number, h: number) => {
    contentHeight.current = h;
    if (!positioned) {
      toEnd();
      if (revealing.current) return;
      revealing.current = true;
      // Reveal once the last screenful's link cards are in (they'd grow rows
      // you're looking at), capped so a slow site can't hold the screen.
      void (tailCards.current ?? Promise.resolve()).then(() =>
        requestAnimationFrame(() => {
          scrollToEnd(false);
          requestAnimationFrame(() => setPositioned(true));
        }),
      );
      return;
    }
    // Pinned now, not a frame later: the rows already grew on screen, and a
    // late pin showed the list a screen up before it caught up (2026-12-20, #1449).
    if (atBottom.current && !dragging.current) {
      scrollToEnd(false);
      toEnd();
    }
  }, [positioned, toEnd, scrollToEnd]);
  // The viewport changes size too — the composer and header settle after a
  // push transition, the keyboard comes and goes. Same rule: re-pin if following.
  const onViewportLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height;
      if (h === viewportHeight.current) return;
      viewportHeight.current = h;
      if (atBottom.current && !dragging.current) toEnd();
    },
    [toEnd],
  );
  const composerRef = useRef<SpaceComposerHandle>(null);
  const lastOffset = useRef<number | undefined>(undefined);

  // Fold one live message into the stream: roots append; replies bump their
  // root's reply chip.
  // Idempotent: the live socket replays from an offset the (cached or fresh)
  // snapshot may already include, so a reply counts only once — by id, and
  // only if it's newer than the root's lastReplyAt the server already folded.
  const countedReplies = useRef(new Set<string>());
  const countedDeletes = useRef(new Set<string>());
  const foldMessage = useCallback((message: Message) => {
    setMessages((prev) => {
      if (!prev) return prev;
      if (message.threadRoot) {
        if (countedReplies.current.has(message.id)) return prev;
        countedReplies.current.add(message.id);
        return prev.map((m) =>
          m.id === message.threadRoot && (!m.lastReplyAt || message.postedAt > m.lastReplyAt)
            ? { ...m, replyCount: m.replyCount + 1, lastReplyAt: message.postedAt }
            : m,
        );
      }
      if (prev.some((m) => m.id === message.id)) return prev;
      // Your own echo may take its pending copy's place (2026-11-13).
      const next = foldLive(prev, message);
      if (awayRef.current && next.length > prev.length) setNewWhileAway(true);
      return next;
    });
  }, []);

  // Refs are written after render, not during it (2026-11-30, #1449). Layout
  // effects run before the list reports its size and before the live socket
  // subscribes.
  // The last screenful's link cards, asked for as soon as the messages are
  // known (cached or read), so the reveal waits on fetches already under way.
  const tailCards = useRef<Promise<unknown> | null>(null);
  // Before the asks below, which run in a layout effect too.
  useLayoutEffect(() => readPreviewsVia(client), [client]);
  useLayoutEffect(() => {
    messagesRef.current = messages;
    if (messages && tailCards.current === null) {
      // The cards the read carried (2026-12-20) are kept first, so only the rest are asked for.
      primeLinkPreviews(messages.flatMap((m) => m.linkPreviews ?? []));
      const urls = messages.slice(-TAIL_ROWS).flatMap((m) => previewUrls(m.body)).filter((u) => peekCard(u) === undefined);
      tailCards.current = urls.length ? Promise.race([Promise.allSettled(urls.map((u) => fetchLinkPreview(u))), new Promise((r) => setTimeout(r, TAIL_WAIT_MS))]) : Promise.resolve();
    }
    if (lastOffset.current === undefined && messages?.length) lastOffset.current = lastConfirmedOffset(messages);
  }, [messages]);

  // Scrolling up past what the first read brought (2026-12-14): the phone read
  // one page and stopped there, so a busy space ended a week back. Null until
  // the server has said whether there is more.
  const [hasOlder, setHasOlder] = useState<boolean | null>(null);
  const readingOlder = useRef(false);
  const olderFailedAt = useRef(0);
  const readOlder = useCallback(() => {
    const before = withoutPending(messagesRef.current ?? [])[0]?.offset;
    // Every scroll event near the top asks, so after a failure wait a little.
    if (!before || !hasOlder || readingOlder.current || Date.now() - olderFailedAt.current < 3_000) return;
    readingOlder.current = true;
    client
      .listStream(space, { beforeOffset: before })
      .then((page) => {
        // A reload swapped the stream meanwhile: this page continues the one that left.
        if (messagesRef.current?.[0]?.offset !== before) return;
        setMessages((prev) => prev && withOlder(prev, page.messages, before));
        setHasOlder(page.hasMore && page.messages.length > 0);
      })
      .catch(() => {
        olderFailedAt.current = Date.now();
      })
      .finally(() => {
        readingOlder.current = false;
      });
  }, [client, space, hasOlder]);

  const [reloadKey, setReloadKey] = useState(0);
  // Back from the background: read what the frozen socket missed (2026-12-14).
  useReloadOnResume(() => setReloadKey((k) => k + 1));
  useEffect(() => {
    let cancelled = false;
    let cached: Message[] | null = null;
    let fallback: ReturnType<typeof setTimeout> | undefined;
    const paintCached = () => {
      if (cancelled || !cached) return;
      const tail = cached;
      setMessages((prev) => {
        if (prev) return prev;
        lastOffset.current = tail.at(-1)?.offset;
        return tail;
      });
    };
    // Disk cache after a relaunch — names and messages land in the same
    // render, so rows never flash raw member ids before names arrive.
    void Promise.all([loadValue<Message[]>(streamCacheKey), loadRoster(org, space)]).then(([saved, roster]) => {
      if (cancelled) return;
      if (roster) setMembers((prev) => (prev.size ? prev : new Map(roster.map((m) => [m.id, m]))));
      cached = saved ?? null;
      // From a notification, the saved tail is the fallback: shown only if
      // the server is slow (1.5s) or fails.
      if (fresh) fallback = setTimeout(paintCached, 1_500);
      else paintCached();
    });
    const rosterReq = client
      .listMembers(space)
      .then((memberList) => {
        if (cancelled) return;
        setMembers((prev) => keepMembers(prev, memberList));
        saveRoster(org, space, memberList);
      })
      .catch(() => {});
    client
      .listStream(space)
      .then(async (stream) => {
        // Names first on a first open: rows painted with raw member ids
        // reflow when the roster lands. A space seen before already has its
        // roster cached, so the stream paints without waiting (2026-11-30, #1449).
        if (!(await loadRoster(org, space))) await rosterReq;
        if (cancelled) return;
        const freshLast = stream.messages.at(-1)?.offset ?? 0;
        // Keep anything live delivered after the server's snapshot.
        // Rows the cache already drew right are left alone (2026-12-14).
        const merged = withLatest(messagesRef.current, stream.messages);
        // Older messages that stayed were already read past this page: if they reached the first one, they still do.
        const keptOlder = merged[0]?.offset !== stream.messages[0]?.offset;
        setHasOlder((was) => (keptOlder && was === false ? false : stream.hasMore));
        setMessages((prev) => keepList(prev, withLatest(prev, stream.messages)));
        lastOffset.current = Math.max(lastOffset.current ?? 0, freshLast) || undefined;
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        paintCached();
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
      if (fallback) clearTimeout(fallback);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- streamCacheKey derives from org+space; fresh is fixed for the screen
  }, [client, org, space, reloadKey]);

  // Write-through (tail only).
  useEffect(() => {
    // Pending sends (2026-11-13) are never saved: they have no real id yet.
    if (messages) saveValue(streamCacheKey, withoutPending(messages).slice(-STREAM_CACHE_LIMIT));
  }, [streamCacheKey, messages]);

  // Deleted messages vanish (Slack) unless replies still hang off them.
  // Threads you unfollowed aren't drawn (2026-12-07, desktop #1529); Threads › Unfollowed has them.
  const unfollowed = useUnfollowed(org, space);
  const visible = useMemo(
    () => messages?.filter((m) => (!m.deletedAt || m.replyCount > 0) && !blockedIds.has(m.author.memberId) && !unfollowed.has(m.threadRoot ?? m.id)) ?? [],
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blockedKey stands for blockedIds
    [messages, blockedKey, unfollowed],
  );
  const rows = useMemo(
    () => visible.map((message, i): StreamRow => ({ message, newDay: i === 0 || dayKey(visible[i - 1]!.postedAt) !== dayKey(message.postedAt) })),
    [visible],
  );
  // Only the newest rows, and more as you scroll up (lib/spaces/stream-window.ts).
  const [shown, setShown] = useState<StreamWindow | null>(null);
  const start = windowStart(rows, shown);
  if (positioned && shown === null && rows.length > 0) setShown({ from: rows[start]!.message.offset, count: rows.length - start });
  const stream = useMemo(() => rows.slice(start), [rows, start]);
  // The day floats over a scrolled stream (2026-12-11, issue #1636).
  const getList = useCallback(() => listRef.current?.getNativeScrollRef() as unknown as { measureInWindow: (cb: (x: number, y: number, w: number, h: number) => void) => void } | null | undefined, []);
  const floatingDay = useFloatingDay(stream, headerHeight, getList);
  const { measure: measureDay, dividerRef } = floatingDay;
  // A screen from the top: the next page up, and the server is asked for more
  // before the ones here run out. Not the list's onStartReached, which fires
  // once per height: a short page would use it up before it is placed at the
  // bottom, and never ask again.
  const nearTop = useRef(false);
  const showOlder = useCallback(() => {
    if (!nearTop.current) return;
    if (start < PAGE_ROWS) readOlder();
    if (start === 0) return;
    // The rows put above move you away from the top; the next scroll says if not.
    nearTop.current = false;
    // A tap on the status bar scrolls here with no drag to settle: the rows
    // arriving would pin the bottom again and throw you back down.
    if (awayRef.current) atBottom.current = false;
    setShown(olderWindow(rows, start));
  }, [rows, start, readOlder]);
  const onStreamScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    onScroll(e);
    measureDay();
    nearTop.current = positioned && e.nativeEvent.contentOffset.y < e.nativeEvent.layoutMeasurement.height;
    showOlder();
  }, [onScroll, measureDay, positioned, showOlder]);
  // Older messages that arrive while you wait at the top are shown without another scroll.
  useEffect(() => {
    showOlder();
  }, [showOlder]);
  useEffect(() => {
    if (positioned) requestAnimationFrame(measureDay);
  }, [positioned, measureDay]);

  // Live: one socket for this screen's lifetime, replay from the last offset
  // the initial fetch saw (subscribe waits until that fetch lands).
  useEffect(() => {
    if (messages === null) return;
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    const stopActivity = reportMobileActivity(live);
    const off = live.subscribe(
      space,
      (frame) => {
        if (frame.kind === 'invocation_state') {
          setInvocations((prev) => foldInvocations(prev, [frameInvocation(frame)]));
          return;
        }
        // State frames are never replayed: each (re)subscribe reads the snapshot.
        if (frame.kind === 'subscribed') {
          client.listInvocations(space).then((list) => setInvocations((prev) => foldInvocations(prev, list))).catch(() => {});
          return;
        }
        // Cards Harbor fetched after the post (2026-12-20): the message takes them, so its row redraws whole.
        if (frame.kind === 'link_previews') {
          primeLinkPreviews(frame.previews);
          setMessages((prev) => prev?.map((m) => (m.id === frame.messageId ? { ...m, linkPreviews: frame.previews } : m)) ?? null);
          return;
        }
        if (frame.kind !== 'event') return;
        const event = frame.event;
        if (event.type === 'approval') patchApproval(event.approval);
        // A task's card shows the task as it stands (2026-12-01): the store folds each change onto it by id.
        else if (event.type === 'task') noteTasks(org, [event.task]);
        // A calendar card shows its event as it stands (2026-12-10): moved, or cancelled.
        else if (event.type === 'calendar_entry') noteCalendarEntries(org, [event.entry]);
        // A chart proposal's card follows its proposal the same way: applied, or dismissed.
        else if (event.type === 'chart_proposal') noteProposals(org, [event.proposal]);
        else if (event.type === 'message') foldMessage(event.message);
        else if (event.type === 'message_deleted') {
          // A deleted reply leaves its root's count (the server's count is live replies only).
          const { messageId, threadRoot, at } = event.deletion;
          setMessages((prev) =>
            prev?.map((m) =>
              m.id === messageId
                ? { ...m, body: '', deletedAt: at }
                : threadRoot && m.id === threadRoot && !countedDeletes.current.has(messageId)
                  ? (countedDeletes.current.add(messageId), { ...m, replyCount: Math.max(0, m.replyCount - 1) })
                  : m,
            ) ?? null,
          );
        } else if (event.type === 'message_edited') {
          setMessages((prev) => prev?.map((m) => (m.id === event.edit.messageId ? { ...m, body: event.edit.body, editedAt: event.edit.at } : m)) ?? null);
        } else if (event.type === 'reaction') {
          // Reactions fold server-side on reads; refetch the one message set is
          // overkill — apply the toggle locally.
          setMessages((prev) => prev?.map((m) => (m.id === event.reaction.messageId ? applyReaction(m, event.reaction.emoji, event.reaction.by.memberId, event.action) : m)) ?? null);
        } else if (event.type === 'poll_vote') {
          setMessages((prev) => prev?.map((m) => (m.id === event.vote.messageId && m.poll ? { ...m, poll: applyPollVote(m.poll, { answerId: event.vote.answerId, memberId: event.vote.by.memberId, action: event.action }) } : m)) ?? null);
        } else if (event.type === 'poll_ended') {
          setMessages((prev) => prev?.map((m) => (m.id === event.end.messageId && m.poll ? { ...m, poll: { ...m.poll, endedAt: event.end.at } } : m)) ?? null);
        }
      },
      lastOffset.current,
    );
    return () => {
      off();
      stopActivity();
      live.close();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- connect once per screen after first load
  }, [messages === null, org, space]);


  // Alone with the space's agent (2026-12-02, "agent onboarding" in rowboat):
  // a new message goes to it, as in a DM, so a new org's founder talks to it
  // before learning mentions. Harbor decides the same; the line above the box
  // names it, and its × sends the next message to people only.
  const [peopleOnly, setPeopleOnly] = useState(false);
  const [draftMentions, setDraftMentions] = useState(false);
  // Agent options for the message being written (2026-12-10, desktop #1507): picks per agent, cleared on send.
  const [draftAgentIds, setDraftAgentIds] = useState<string[]>([]);
  const [picks, setPicks] = useState<Record<string, OptionValues>>({});
  const streamAgent = useMemo(() => {
    const id = spaceInfo ? spaces.followUpAgentId([], undefined, me, members, [], spaceInfo) : undefined;
    return id ? members.get(id) : undefined;
  }, [spaceInfo, me, members]);

  const send = async (body: string, extras: SendExtras = {}): Promise<boolean> => {
    if (sending) return false;
    // `/feedback <message>` goes to the Rowboat team, not into this space, as on desktop.
    const feedback = feedbackOf(body);
    if (feedback === '') {
      setError('Type your feedback after /feedback.');
      return false;
    }
    if (feedback !== null) {
      setSending(true);
      try {
        await client.sendFeedback(feedback);
        Alert.alert('Thanks!', 'Your feedback went to the Rowboat team.');
        return true;
      } catch (err) {
        setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setSending(false);
      }
    }
    // `/session <title>` posts the title as a session's first message and opens it, as on desktop.
    const sessionTitle = sessionTitleOf(body);
    if (sessionTitle === '') {
      setError('Type a title after /session.');
      return false;
    }
    setSending(true);
    // The × holds for one message.
    const toPeople = peopleOnly && streamAgent !== undefined && !spaces.mentionsAnyone(body);
    setPeopleOnly(false);
    // Picks reach only the agents this message invokes: those it mentions, else the space's agent it goes to.
    const mentioned = mentionedIds(body).filter((id) => members.get(id)?.kind === 'agent');
    const agentOptions = agentOptionsFor(picks, mentioned.length > 0 ? mentioned : streamAgent && !toPeople ? [streamAgent.id] : []);
    setPicks({});
    // Show it now, not when the POST returns (2026-11-13): a pending copy,
    // faded, settled by the server's message or removed on failure.
    const pending = withPendingSecrets(pendingMessage(space, me, sessionTitle ?? body), extras.secrets, secretReaders(body, directWith));
    setMessages((prev) => (prev ? [...prev, pending] : prev));
    // Your own message: always land on it, wherever you were scrolled.
    // (2026-10-05) The old animated scroll started BEFORE the new row was
    // laid out, aimed at the old end, and kept running over the follow-up
    // jump — the message stayed just below the fold until you re-entered.
    // Now: follow the bottom, and scroll once the row exists.
    atBottom.current = true;
    dragging.current = false;
    programmaticUntil.current = Date.now() + 800;
    setTimeout(() => scrollToEnd(false), 60);
    setTimeout(() => scrollToEnd(false), 250);
    try {
      const { message, invocations: started } = await postMessageReliably(
        client,
        space,
        sessionTitle ? { body: sessionTitle, session: { title: sessionTitle } } : { body, ...(toPeople ? { peopleOnly: true } : {}), ...(agentOptions ? { agentOptions } : {}), ...secretsPayload(extras.secrets ?? []) },
        me,
      );
      setMessages((prev) => (prev ? settlePending(prev, pending.id, message) : prev));
      setInvocations((prev) => foldInvocations(prev, started));
      if (sessionTitle) openThread(message);
      return true;
    } catch (err) {
      // The composer brings the text back as "Not sent"; the pending row goes.
      setMessages((prev) => prev?.filter((m) => m.id !== pending.id) ?? null);
      // Offline is said by the composer ("Not sent"); anything else is the server's words.
      if (!isNetworkError(err)) setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSending(false);
    }
  };

  // Read state (org-owned, CONTRACT.md): the newest offset on screen is our
  // stream mark. Debounced — Slack's advice, don't mark on every tick.
  // A pending send's offset is a placeholder (2026-11-13), never a mark.
  const newest = lastConfirmedOffset(messages);
  useEffect(() => {
    if (newest === undefined) return;
    const t = setTimeout(() => void client.markRead(space, { offset: newest }).catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [client, space, newest]);

  // A quiet huddle's "Ready." is hidden and its thread has nothing to open, so one the org counted (it came
  // while the app was closed, or before 2026-12-22) could never be cleared: seeing the stream reads it
  // (2026-12-22, desktop #1806's general-stream.tsx on the phone). Only on success is the count read again.
  const { unread } = useDirectory(org);
  // As a key, so a stream that moves doesn't mark the same threads again.
  const stuck = JSON.stringify(stuckHuddleThreads(messages ?? [], unread, space));
  useEffect(() => {
    const threads = JSON.parse(stuck) as { threadRootId: string; offset: number }[];
    if (threads.length === 0) return;
    void Promise.all(threads.map((t) => client.markRead(space, t)))
      .then(() => refreshUnread(client, org))
      .catch(() => {});
  }, [client, org, space, stuck]);

  // No push banner for the space on screen.
  useEffect(() => {
    setActiveSpace(space);
    // The in-app banner stays quiet for what is on screen (2026-12-10, lib/spaces/notify-banner.ts).
    const leave = enterView({ org, space });
    return () => {
      setActiveSpace(null);
      leave();
    };
  }, [space, org]);

  const replaceMessage = useCallback((folded: Message) => {
    setMessages((prev) => prev?.map((m) => (m.id === folded.id ? folded : m)) ?? null);
  }, []);

  // Agent lines under the messages that invoked an agent, and approval cards
  // (2026-11-13, desktop parity): the space's invocations, read on every
  // (re)subscribe and folded from live `invocation_state` frames.
  const [invocations, setInvocations] = useState<Invocation[]>([]);
  const self = members.get(me);
  // The roster is held as Member; listMembers' rows carry the space role. An admin may stop anyone's agent.
  const isAdmin = !!self && 'role' in self && self.role === 'admin';
  const linesByMessage = useMemo(() => invocationsByMessage(invocations), [invocations]);
  const runningAgents = useMemo(
    () => [...new Set(invocations.filter((i) => i.state === 'working' || i.state === 'waiting').map((i) => i.agentId))],
    [invocations],
  );
  const canStop = useAgentsCanStop(client, org, runningAgents);
  const offerIds = useMemo(() => [...new Set([...(streamAgent ? [streamAgent.id] : []), ...draftAgentIds])], [streamAgent, draftAgentIds]);
  const offers = useAgentOffers(client, org, offerIds);
  const optionsFor = (agentId: string) => {
    const offer = offers.get(agentId);
    if (!offer) return null;
    return {
      name: memberLabel(members.get(agentId) ?? { displayName: 'Agent' }),
      offer,
      usual: usualSettings(offer, lastUsed(invocations, agentId, '')),
      picked: picks[agentId] ?? {},
      onChange: (next: OptionValues) => setPicks((prev) => ({ ...prev, [agentId]: next })),
    };
  };
  const foldInvocation = useCallback((updated: Invocation) => setInvocations((prev) => foldInvocations(prev, [updated])), []);
  // An approval event carries the whole approval; keep whichever copy is newer.
  const patchApproval = useCallback((approval: Approval) => {
    setMessages((prev) => prev?.map((m) => (m.approval?.id === approval.id && m.approval.updatedAt <= approval.updatedAt ? { ...m, approval } : m)) ?? null);
  }, []);
  const vote = useCallback(
    (message: Message, answerIds: number[]) => {
      void (async () => {
        try {
          let latest = message;
          for (const answerId of answerIds) latest = await client.votePoll(space, message.id, { answerId, action: 'add', actingMode: 'direct' });
          replaceMessage(latest);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [client, space, replaceMessage],
  );
  const removeVote = useCallback(
    (message: Message) => {
      const mine = message.poll?.votes.filter((g) => g.memberIds.includes(me)).map((g) => g.answerId) ?? [];
      void (async () => {
        let latest = message;
        for (const answerId of mine) latest = await client.votePoll(space, message.id, { answerId, action: 'remove', actingMode: 'direct' }).catch(() => latest);
        replaceMessage(latest);
      })();
    },
    [client, space, me, replaceMessage],
  );
  const endPoll = useCallback(
    (message: Message) => {
      client.endPoll(space, message.id, { actingMode: 'direct' }).then(replaceMessage).catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, space, replaceMessage],
  );

  // Optimistic toggle; the server's folded message (and the live echo — both
  // idempotent) settle the final state.
  const toggleReaction = useCallback(
    (message: Message, emoji: string) => {
      const mine = message.reactions.some((g) => g.emoji === emoji && g.memberIds.includes(me));
      const action = mine ? ('removed' as const) : ('added' as const);
      setMessages((prev) => prev?.map((m) => (m.id === message.id ? applyReaction(m, emoji, me, action) : m)) ?? null);
      client
        .reactToMessage(space, message.id, { emoji, action: mine ? 'remove' : 'add', actingMode: 'direct' })
        .then((folded) => setMessages((prev) => prev?.map((m) => (m.id === folded.id ? folded : m)) ?? null))
        .catch(() => {
          // Revert the optimistic fold.
          setMessages((prev) => prev?.map((m) => (m.id === message.id ? applyReaction(m, emoji, me, mine ? 'added' : 'removed') : m)) ?? null);
        });
    },
    [client, space, me],
  );

  // "+" media: upload the bytes to the space's blob store and hand the
  // composer the canonical wire link (space-blob-image.tsx renders it).
  const uploadMedia = useCallback(
    async (file: { uri: string; mime: string; name: string }) => {
      const bytes = new Uint8Array(await (await fetch(file.uri)).arrayBuffer());
      const blob = await client.uploadBlob(space, bytes, { declaredMime: file.mime });
      const qs = new URLSearchParams({ name: file.name });
      if (blob.width && blob.height) {
        qs.set('w', String(blob.width));
        qs.set('h', String(blob.height));
      }
      const link = `https://${org}/s/${space}/b/${blob.hash}?${qs.toString()}`;
      // Brackets in a file name would end the markdown label early.
      const label = file.name.replace(/[\[\]]/g, '_');
      return blob.mime.startsWith('image/') ? `![${label}](${link})` : `[${label}](${link})`;
    },
    [client, org, space],
  );

  const quote = useCallback((message: Message) => composerRef.current?.quote(spaces.resolveMentions(message.body, memberNames)), [memberNames]);
  const beginEdit = useCallback((message: Message) => composerRef.current?.beginEdit(message.id, message.body), []);
  const saveEdit = useCallback(
    (id: string, body: string) =>
      client.editMessage(space, id, { body, actingMode: 'direct' }).then(
        (m) => {
          replaceMessage(m);
          return true;
        },
        (err) => {
          if (!isNetworkError(err)) setError(err instanceof Error ? err.message : String(err));
          return false;
        },
      ),
    [client, space, replaceMessage],
  );
  const confirmDelete = useCallback(
    (message: Message) => {
      Alert.alert('Delete message?', 'This cannot be undone.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            client.deleteMessage(space, message.id, { actingMode: 'direct' }).then(replaceMessage).catch((err) => setError(err instanceof Error ? err.message : String(err)));
          },
        },
      ]);
    },
    [client, space, replaceMessage],
  );
  const linkFor = useCallback((message: Message) => `https://${org}/s/${space}/m/${message.id}`, [org, space]);
  // Forward, polls, saved (2026-11-13): each is its own screen.
  const saved = useSaved(org, space);
  const savedIds = useMemo(() => new Set(saved.map((s) => s.messageId)), [saved]);
  const forward = useCallback((message: Message) => router.push({ pathname: '/spaces/forward', params: { org, space, message: message.id, me } }), [org, space, me]);

  // A tapped attachment: this org's videos play in the app; other files
  // download with the bearer and open in the share sheet (Quick Look, Save to
  // Files); other hosts go to the browser. The download is native, with a
  // progress pill (2026-12-22, open-blob.ts).
  const getToken = useSpacesToken();
  const attachment = useDownload();
  const runDownload = attachment.run;
  const openBlobLink = useCallback(
    (link: { host: string; spaceId: string; hash: string; url: string }) => {
      if (!onServer(link.host, org)) {
        void Linking.openURL(link.url);
        return;
      }
      const name = blobLinkName(link.url, 'file');
      if (isVideoName(name)) {
        router.push({ pathname: '/spaces/video', params: { org, space: link.spaceId, hash: link.hash, name } });
        return;
      }
      void runDownload(
        async (onProgress) => downloadBlob(org, link.spaceId, link.hash, name, await getToken(), onProgress),
        (file) => shareFile(file, undefined, file.name),
        "Couldn't open the file",
      );
    },
    [org, getToken, runDownload],
  );

  // A file link in a message: this org's files open in the file screen (by
  // id, so a rename never breaks it); any other host goes to the browser.
  const openAssetLink = useCallback(
    (link: { host: string; spaceId: string; assetId: string }) => {
      if (!onServer(link.host, org)) {
        void Linking.openURL(`https://${link.host}/s/${link.spaceId}/a/${link.assetId}`);
        return;
      }
      router.push({ pathname: '/spaces/file', params: { org, space: link.spaceId, assetId: link.assetId, path: '', title: 'File', mime: '' } });
    },
    [org],
  );

  const openThread = useCallback(
    (message: Message) => {
      seedThreadRoot(org, space, message);
      router.push({ pathname: '/spaces/thread', params: { org, space, root: message.id, title: title ?? 'Thread', me } });
    },
    [org, space, title, me],
  );

  // Row props are kept stable by hand (2026-11-30, #1449): the React Compiler
  // skips this screen (it disables a hooks lint rule), so an inline closure
  // here re-rendered every row on every keystroke, toast or live event.
  // The card slots are kept per message the same way (lib/spaces/row-nodes.ts).
  const openActions = useCallback((m: Message) => {
    setReactionsOnly(false);
    setActionMessage(m);
  }, []);
  const openReactions = useCallback((m: Message) => {
    setReactionsOnly(true);
    setActionMessage(m);
  }, []);

  // Every invocation frame regroups the lists, so a row's lines are kept by the
  // invocations in them, which keep their identity while unchanged (foldInvocations):
  // a frame redraws only the rows whose agents it is about (2026-12-20, #1449).
  // A new cache whenever what the lines read besides their invocations changes.
  const keptLines = useMemo(() => rowNodes<Message>(), [openThread, memberNames, me, isAdmin, canStop, client, foldInvocation]);
  const linesFor = useCallback(
    (message: Message) => {
      // The thread's agents at work show as dots on its root; the rest is in the thread (2026-12-07, desktop #1518).
      const list = linesByMessage.get(message.id) ?? [];
      const working = message.threadRoot ? [] : atWork(invocations, message.id);
      if (working.length === 0 && !list.some((i) => UNDER_MESSAGE.includes(i.state))) return undefined;
      return keptLines(message, [...list, null, ...working], () => (
        <InvocationLines compact onOpen={() => openThread(message)} invocations={list} working={working} memberNames={memberNames} me={me} isAdmin={isAdmin} canStop={canStop} client={client} onUpdated={foldInvocation} />
      ));
    },
    [keptLines, linesByMessage, invocations, openThread, memberNames, me, isAdmin, canStop, client, foldInvocation],
  );
  const cardFor = useRowNode(useCallback(
    (message: Message) =>
      message.approval ? (
        <ApprovalCard approval={message.approval} client={client} me={me} memberNames={memberNames} ownerOf={(id) => members.get(id)?.ownerId} onDecided={patchApproval} />
      ) : message.browserLogin ? (
        // The space's browser asking someone to sign in (2026-12-12, #1465): the same slot, since it too is a decision the thread waits on.
        <BrowserLoginCard card={message.browserLogin} message={message} client={client} memberNames={memberNames} />
      ) : undefined,
    [client, me, memberNames, members, patchApproval],
  ));
  // A task's card (2026-12-01, "pods, org charts and tasks"): the message Harbor
  // posts when a task is given to someone. It opens the task's own screen.
  const openTask = useCallback(
    (task: Task) => {
      // The task screen draws this task at once: it has to know it before it has asked for it.
      noteTasks(org, [task]);
      router.push({ pathname: '/spaces/task', params: { org, space: task.spaceId, task: task.id, me, ...(title ? { title } : {}), ...(direct ? { kind: 'direct' } : {}) } });
    },
    [org, me, title, direct],
  );
  const { take: takeTask, taking: takingTask } = useTakeTask(client, org, profiles);
  const isMember = members.size === 0 || members.has(me);
  // A calendar event's card (2026-12-10, desktop #1437).
  const calendarCardFor = useRowNode(useCallback(
    (message: Message) => (message.calendarEntry ? (
        <CalendarCard
          org={org}
          entry={message.calendarEntry}
          members={profiles}
          onOpenCalendar={(entry) => router.push({ pathname: '/spaces/calendar', params: { org, space: entry.spaceId, me, entry: entry.id, ...(title ? { title } : {}), ...(direct ? { kind: 'direct' } : {}) } })}
        />
      ) : undefined),
    [org, profiles, me, title, direct],
  ));
  // A huddle's summary as its recap card (2026-12-10, desktop #1455); the task list is in its thread.
  // The message that wakes a huddle's agent is "Huddle started" (2026-12-22, desktop #1724).
  const huddleCardFor = useRowNode(useCallback((m: Message) => {
    if (!m.threadRoot && !m.deletedAt && isHuddleWarm(m.body)) return <HuddleStartedLine />;
    const recap = !m.threadRoot && !m.deletedAt ? parseHuddleRecap(m) : null;
    return recap ? <HuddleRecapCard recap={recap} memberNames={memberNames} /> : undefined;
  }, [memberNames]));
  const taskCardFor = useRowNode(useCallback(
    (message: Message) =>
      message.task ? <TaskCard client={client} org={org} task={message.task} members={profiles} onOpen={openTask} taking={takingTask === message.task.id} {...(isMember ? { onTake: takeTask } : {})} /> : undefined,
    [client, org, profiles, openTask, takingTask, isMember, takeTask],
  ));
  // A chart proposal's card (2026-12-01): its changes in words, applied or dismissed from its own sheet.
  const chartCardFor = useRowNode(useCallback(
    (message: Message) => (message.chartProposal ? <ChartProposalCard client={client} org={org} proposal={message.chartProposal} members={profiles} /> : undefined),
    [client, org, profiles],
  ));
  // A secret handed to you (2026-12-12): Copy reads it on the tap, straight to the clipboard.
  const copySecret = useCallback((m: Message, name: string) => copyMessageSecret(client, m, name), [client]);
  const renderRow: ListRenderItem<StreamRow> = useCallback(
    ({ item: { message: m, newDay }, index }) => (
      <>
        {newDay ? <DayHeader iso={m.postedAt} ref={dividerRef(index)} /> : null}
        <MessageRow
          message={m}
          org={org}
          member={profiles.get(m.author.memberId)}
          memberNames={memberNames}
          fileNames={fileNames}
          members={profiles}
          me={me}
          onToggleReaction={toggleReaction}
          onCopySecret={copySecret}
          // A huddle nobody asked anything in has only the hidden "Ready." behind it: nothing to open (desktop #1724).
          onOpenThread={isHuddleQuiet(m) ? undefined : openThread}
          onLongPress={openActions}
          onAddReaction={openReactions}
          onVote={vote}
          onRemoveVote={removeVote}
          onEndPoll={endPoll}
          onOpenAsset={openAssetLink}
          onOpenBlob={openBlobLink}
          onOpenMember={openProfile}
          approvalCard={cardFor(m)}
          taskCard={taskCardFor(m)} calendarCard={calendarCardFor(m)}
          huddleCard={huddleCardFor(m)}
          chartCard={chartCardFor(m)}
          invocationLines={linesFor(m)}
        />
      </>
    ),
    [org, profiles, memberNames, fileNames, me, toggleReaction, copySecret, openThread, openActions, openReactions, vote, removeVote, endPoll, openAssetLink, openBlobLink, openProfile, cardFor, taskCardFor, calendarCardFor, chartCardFor, linesFor, huddleCardFor, dividerRef],
  );

  const homeBack = useHomeBackButton();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding" keyboardVerticalOffset={0}>
      <Stack.Screen
        options={{
          headerLeft: homeBack,
          title: title ?? 'Space',
        }}
      />
      {/* Two buttons in every chat so the title stays centred (2026-11-13): Search, or Huddle in a space, then ⋯ with the rest. */}
      <SpaceHeaderMenu
        onSearch={() => router.push({ pathname: '/spaces/search', params: { org, space, title, me, ...(direct ? { kind: 'direct' } : {}) } })}
        // Huddles (2026-12-12, docs/huddles.md): in a space, not a DM, on an iPhone build that has the call's audio.
        {...(!direct && huddleAudioAvailable ? { onHuddle: () => void huddleEntry().then((pathname) => router.push({ pathname, params: { org, space, me, ...(title ? { title } : {}) } })) } : {})}
        items={[
          ...(direct ? [] : [{ key: 'members', label: 'Members', icon: 'person.2' as const, onPress: () => router.push({ pathname: '/spaces/members', params: { org, space, title, me } }) }]),
          // Every thread in this space (2026-11-13, the web's Threads tab).
          { key: 'threads', label: 'Threads', icon: 'bubble.left.and.bubble.right', onPress: () => router.push({ pathname: '/spaces/threads', params: { org, space, title, me } }) },
          // The space's tasks (2026-12-01, the web's Tasks tab): every space has them, a DM included.
          { key: 'tasks', label: 'Tasks', icon: 'checklist', onPress: () => router.push({ pathname: '/spaces/tasks', params: { org, space, me, ...(title ? { title } : {}), ...(direct ? { kind: 'direct' } : {}) } }) },
          // The space's calendar (2026-12-12, #1446, the web's Calendar tab): every space has one, a DM included, as Harbor has.
          { key: 'calendar', label: 'Calendar', icon: 'calendar', onPress: () => router.push({ pathname: '/spaces/calendar', params: { org, space, me, ...(title ? { title } : {}), ...(direct ? { kind: 'direct' } : {}) } }) },
          { key: 'saved', label: 'Pinned & saved', icon: 'bookmark', onPress: () => router.push({ pathname: '/spaces/saved', params: { org, space, title, me } }) },
          { key: 'files', label: 'Files', icon: 'folder', onPress: () => router.push({ pathname: '/spaces/files', params: { org, space, title } }) },
          // The apps connected to this space (2026-12-12, #1465, the web's Space settings → Connections). A DM has none.
          ...(direct ? [] : [{ key: 'connections', label: 'Connections', icon: 'powerplug' as const, onPress: () => router.push({ pathname: '/spaces/connections', params: { org, space, me, ...(title ? { title } : {}) } }) }]),
        ]}
      />
      <View pointerEvents="box-none" style={{ position: 'absolute', top: headerHeight, left: 0, right: 0, zIndex: 2 }}>
      <StatusBanner
        error={error}
        offlineText={messages ? "You're offline. Showing saved messages." : "You're offline. This space will load when you're back online."}
        onRetry={() => {
          setError(null);
          setReloadKey((k) => k + 1);
        }}
      />
      </View>
      {messages === null && !error ? (
        <SkeletonMessages count={8} style={{ flex: 1, justifyContent: 'flex-end' }} />
      ) : messages === null || visible.length === 0 ? (
        <ScrollView contentInsetAdjustmentBehavior="automatic" keyboardDismissMode="interactive" keyboardShouldPersistTaps="handled" alwaysBounceVertical style={{ flex: 1 }}>
          {messages && visible.length === 0 ? (
            direct ? (
              <Text style={{ textAlign: 'center', marginTop: 48, fontSize: 14, color: colors.tertiaryLabel }}>
                No messages yet — say hi.
              </Text>
            ) : (
              /* A space with no messages yet (2026-11-09, as the web's first-run page): its first steps. */
              <View style={{ marginTop: 40, paddingHorizontal: 24, gap: 10, alignItems: 'center' }}>
                <Text style={{ fontSize: 20, fontWeight: '700', color: colors.label, textAlign: 'center' }}>Welcome to #{title}</Text>
                <Text style={{ fontSize: 14, lineHeight: 20, color: colors.secondaryLabel, textAlign: 'center', marginBottom: 8 }}>
                  {members.size > 1
                    ? "No messages yet. Say what this space is for, or bring in more people."
                    : "It's just you here so far. Bring in the people who should work on this, then say what it's for."}
                </Text>
                <View style={{ alignSelf: 'stretch', gap: 10 }}>
                  <PrimaryButton label="Add people" onPress={() => router.push({ pathname: '/spaces/add-people', params: { org, space, title, me } })} />
                  <Pressable
                    onPress={() => router.push({ pathname: '/spaces/invite', params: { org, space, title } })}
                    style={({ pressed }) => ({ paddingVertical: 12, borderRadius: 12, borderCurve: 'continuous', alignItems: 'center', borderWidth: 1, borderColor: colors.separator, opacity: pressed ? 0.6 : 1 })}
                  >
                    <Text style={{ fontSize: 15, fontWeight: '600', color: colors.label }}>Share the link</Text>
                  </Pressable>
                </View>
              </View>
            )
          ) : null}
        </ScrollView>
      ) : (
        <FlatList
          ref={listRef}
          data={stream}
          renderItem={renderRow}
          keyExtractor={rowKey}
          // Mount the newest rows first; the reveal below pins the bottom.
          initialNumToRender={INITIAL_ROWS}
          // More above: skeletons, there until the first message is reached, so nothing moves as pages land.
          ListHeaderComponent={start > 0 || hasOlder ? OLDER : null}
          initialScrollIndex={Math.max(0, stream.length - INITIAL_ROWS)}
          // Rows above it aren't measured yet; the reveal pins the bottom anyway.
          onScrollToIndexFailed={toEnd}
          windowSize={7}
          maxToRenderPerBatch={5}
          contentInsetAdjustmentBehavior="automatic"
          keyboardDismissMode="interactive"
          keyboardShouldPersistTaps="handled"
          alwaysBounceVertical
          style={positioned ? LIST_SHOWN : LIST_HIDDEN}
          contentContainerStyle={LIST_CONTENT}
          maintainVisibleContentPosition={KEEP_POSITION}
          onScrollBeginDrag={onDragBegin}
          onScrollEndDrag={settle}
          onMomentumScrollEnd={settle}
          onContentSizeChange={onContentSizeChange}
          onLayout={onViewportLayout}
          onScroll={onStreamScroll}
          onViewableItemsChanged={floatingDay.onViewableItemsChanged}
          scrollEventThrottle={100}
        />
      )}
      {positioned ? <FloatingDay label={floatingDay.label} top={headerHeight} /> : null}

      {away && positioned ? (
        <View pointerEvents="box-none" style={{ height: 0, alignItems: 'flex-end', zIndex: 3 }}>
          <Pressable
            onPress={jumpToLatest}
            hitSlop={8}
            style={({ pressed }) => ({
              position: 'absolute', right: 16, bottom: 10, width: 38, height: 38, borderRadius: 19,
              alignItems: 'center', justifyContent: 'center',
              backgroundColor: colors.background, borderWidth: 0.5, borderColor: colors.separator,
              shadowColor: '#000', shadowOpacity: 0.12, shadowRadius: 8, shadowOffset: { width: 0, height: 2 },
              opacity: pressed ? 0.7 : 1,
            })}
          >
            <Image source="sf:arrow.down" style={{ width: 15, height: 15 }} tintColor={colors.label} />
            {newWhileAway ? (
              <View style={{ position: 'absolute', top: 1, right: 1, width: 10, height: 10, borderRadius: 5, backgroundColor: '#0a84ff', borderWidth: 1.5, borderColor: colors.background }} />
            ) : null}
          </Pressable>
        </View>
      ) : null}
      {messages !== null && visible.length > 0 && !positioned ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: headerHeight, left: 0, right: 0, bottom: 0, justifyContent: 'flex-end', overflow: 'hidden' }}>
          <SkeletonMessages count={8} />
        </View>
      ) : null}

      {/* Composer */}
      <View style={{ paddingTop: 8, paddingBottom: keyboardVisible ? 16 : insets.bottom + 10 }}>
        {/* A deleted account only stays on a DM roster (shared spaces drop
            it), so one here means the other person is gone (2026-10-19). */}
        {[...members.values()].some((m) => m.deactivatedAt) ? (
          <Text style={{ fontSize: 13, textAlign: 'center', color: colors.secondaryLabel, paddingHorizontal: 32, paddingVertical: 12 }}>
            This account was deleted. You can still read your conversation.
          </Text>
        ) : members.size === 2 && [...members.keys()].some((id) => blockedIds.has(id)) ? (
          <Text style={{ fontSize: 13, textAlign: 'center', color: colors.secondaryLabel, paddingHorizontal: 32, paddingVertical: 12 }}>
            You blocked this person. Unblock them in Account → Blocked users.
          </Text>
        ) : (
        <>
        {streamAgent && !draftMentions ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingBottom: 6 }}>
            {peopleOnly ? (
              <>
                <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>To people only ·</Text>
                <Pressable onPress={() => setPeopleOnly(false)} hitSlop={8} accessibilityRole="button">
                  <Text style={{ fontSize: 13, color: colors.label }}>Include {memberLabel(streamAgent)}</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
                  To <Text style={{ fontWeight: '600', color: colors.label }}>{memberLabel(streamAgent)}</Text>
                </Text>
                {optionsFor(streamAgent.id) ? <AgentOptionsCaret {...optionsFor(streamAgent.id)!} /> : null}
                <Pressable
                  onPress={() => setPeopleOnly(true)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={`Send to people only, not ${memberLabel(streamAgent)}`}
                >
                  <Image source="sf:xmark" style={{ width: 10, height: 10 }} tintColor={colors.secondaryLabel} />
                </Pressable>
              </>
            )}
          </View>
        ) : null}
        {draftAgentIds.some((id) => offers.has(id)) ? (
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, paddingHorizontal: 16, paddingBottom: 6 }}>
            {draftAgentIds.map((id) => (optionsFor(id) ? <AgentOptionsChip key={id} {...optionsFor(id)!} /> : null))}
          </View>
        ) : null}
        <SpaceComposer
          ref={composerRef}
          onDraftChange={(draft) => {
            setDraftMentions(spaces.mentionsAnyone(draft));
            // The same agents keep the same array: a new one re-rendered the screen on every keystroke (2026-12-20, #1449).
            const ids = mentionedIds(draft).filter((id) => members.get(id)?.kind === 'agent');
            setDraftAgentIds((prev) => (prev.length === ids.length && prev.every((id, i) => id === ids[i]) ? prev : ids));
          }}
          // A DM is a person, not a channel: no # (2026-12-20).
          placeholder={direct ? `Message ${title ?? ''}` : `Message #${title ?? ''}`}
          // Nor a space connection's member (2026-12-12, #1465): nothing answers a mention of it.
          members={[...members.values()].filter((m) => !isDeparted(m) && !isOthersPersonalAgent(m, me) && !isConnectionMember(m))}
          me={me}
          sending={sending}
          onSend={send}
          secrets
          notes={visitorNotes}
          {...(directWith ? { directWith } : {})}
          onPickMedia={uploadMedia}
          onEdit={saveEdit}
          draftKey={`${org}:${space}`}
          onCreatePoll={() => router.push({ pathname: '/spaces/new-poll', params: { org, space, me } })}
        />
        </>
        )}
      </View>

      <MessageActionSheet
        reactionsOnly={reactionsOnly}
        message={actionMessage}
        me={me}
        onClose={() => setActionMessage(null)}
        onToggleReaction={toggleReaction}
        onReply={openThread}
        onQuote={quote}
        onForward={forward}
        onToggleSave={(m) => void toggleSaved(org, space, m)}
        isSaved={(m) => savedIds.has(m.id)}
        onEdit={beginEdit}
        onDelete={confirmDelete}
        onReport={(m) => reportMessage({ org, message: m, author: profiles.get(m.author.memberId), getAccessToken: () => account.getAccessToken() })}
        onBlock={(m) => blockMember({ org, spaceId: space, member: { id: m.author.memberId, name: profiles.get(m.author.memberId)?.displayName ?? 'this person' }, getAccessToken: () => account.getAccessToken() })}
        linkFor={linkFor}
        cancelRequests={(m) => cancelRequestActions(linesByMessage.get(m.id), { me, memberNames, client, onUpdated: foldInvocation })}
      />
      <DownloadPill progress={attachment.progress} />
    </KeyboardAvoidingView>
  );
}
