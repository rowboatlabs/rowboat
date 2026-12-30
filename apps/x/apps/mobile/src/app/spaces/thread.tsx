import { reportMobileActivity, useReloadOnResume } from '../../lib/spaces/activity';
import { formatWhen } from '@/lib/when';
import { Stack, router, useLocalSearchParams } from 'expo-router';
import { Image } from '@/components/sf-image';
import * as Haptics from 'expo-haptics';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Alert, FlatList, Linking, Pressable, ScrollView, StyleSheet, Text, View, type LayoutChangeEvent, type ListRenderItem, type NativeScrollEvent, type NativeSyntheticEvent } from 'react-native';
import { KeyboardAvoidingView } from 'react-native-keyboard-controller';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useHeaderHeight } from 'expo-router/react-navigation';
import { useHomeBackButton } from '@/components/home-back';
import { openMember } from '@/lib/spaces/open-member';
import { useKeyboardVisible } from '@/lib/use-keyboard-visible';
import { isConnectionMember, onServer, type Approval, type ChangeSet, type Invocation, type Member, type Message, type Space, type Task, type Topic } from '@rowboat/spaces-protocol';

import { spaces } from '@x/shared';

import { ChatMarkdown } from '@/components/markdown';
import { MessageLinkPreviews } from '@/components/link-preview-card';
import { fetchLinkPreview, peekCard, previewUrls, primeLinkPreviews, readPreviewsVia } from '@/lib/spaces/link-preview';
import { keepRows, rowNodes, useRowNode } from '@/lib/spaces/row-nodes';
import { screenfulAt, waitLeft, type ThreadLandingSpot } from '@/lib/spaces/thread-reveal';
import { MessageLinkCards } from '@/components/message-link';
import { SpaceBlobImage, parseBlobLink } from '@/components/space-blob-image';
import { DayHeader, MessageActionSheet, MessageBody, MEMBER_HREF, MessageRow, SessionPill, dayKey, applyReaction, chipMentions, fileLinkRule, nameFileLinks, parseAssetLink } from '@/components/space-message';
import { JumpToLatest } from '@/components/jump-to-latest';
import { bottomPin } from '@/lib/spaces/bottom-pin';
import { SpaceComposer, type SendExtras, type SpaceComposerHandle } from '@/components/space-composer';
import { PollCard, applyPollVote } from '@/components/poll-card';
import { ApprovalCard } from '@/components/approval-card';
import { copyMessageSecret } from '@/components/message-secrets';
import { BrowserLoginCard } from '@/components/browser-login-card';
import { useConnectionAppsOf } from '@/lib/spaces/use-connections';
import { useSpaceAgentId, useVisitorCaptions } from '@/lib/spaces/use-visitors';
import { TaskCard, useTakeTask } from '@/components/task-parts';
import { ChartProposalCard } from '@/components/chart-parts';
import { AgentActivity, InvocationLines, cancelRequestActions } from '@/components/invocation-lines';
import { UNDER_MESSAGE, atWork, foldInvocations, frameInvocation, invocationsByMessage, useAgentsCanStop } from '@/lib/spaces/invocations';
import { FollowSheet, followIcon } from '@/components/follow-sheet';
import { followNote, followStateOf, noteFollowState, type FollowState } from '@/lib/spaces/follow';
import { CalendarCard } from '@/components/calendar-card';
import { noteCalendarEntries } from '@/lib/spaces/calendar';
import { HuddleDoneLine, HuddleRecapCard, HuddleStartedLine, HuddleTasksCard } from '@/components/huddle-cards';
import { huddleDoneOnly, huddleProgress, huddleTasksOf, isHuddleReady, isHuddleWarm, parseHuddleRecap } from '@/lib/spaces/huddle';
import { AgentOptionsCaret, AgentOptionsChip } from '@/components/agent-options';
import { agentOptionsFor, lastUsed, mentionedIds, usualSettings, useAgentOffers, type OptionValues } from '@/lib/spaces/agent-options';
import { setActiveSpace } from '@/lib/push';
import { enterView } from '@/lib/spaces/notify-banner';
import { useSpacesAccount, useSpacesToken } from '@/lib/spaces/account';
import { AgentOrb, AuthedImage, useShowsOrb } from '@/components/avatar';
import { StatusBanner } from '@/components/status-banner';
import { isNetworkError } from '@/lib/spaces/errors';
import { blobLinkName, downloadBlob, isVideoName, shareFile } from '@/lib/spaces/open-blob';
import { DownloadPill, useDownload } from '@/components/download-progress';
import { secretReaders, secretsPayload, withPendingSecrets } from '@/lib/spaces/message-secrets';
import { foldLive, lastConfirmedOffset, pendingMessage, postMessageReliably, settlePending, withoutPending } from '@/lib/spaces/send';
import { PIN_EMOJI } from '@/lib/spaces/pins';
import { toggleSaved, useSaved } from '@/lib/spaces/saved';
import { sessionKind, sessionTitleFromBody, sessionTitleOf } from '@/lib/spaces/session';
import { loadRoster, loadThread, peekRoster, peekThread, peekValue, saveRoster, saveThread } from '@/lib/spaces/cache';
import { useOrgClient } from '@/lib/spaces/invites';
import { keep, keepList, keepMembers } from '@/lib/spaces/keep';
import { withLatest, withOlder } from '@/lib/spaces/stream-window';
import { isDeparted, isOthersPersonalAgent, memberLabel, useFileNames, useMemberNames, useProfiles } from '@/lib/spaces/profiles';
import { blockMember, reportMessage, useBlockedIds } from '@/lib/spaces/moderation';
import { SpacesLive } from '@x/spaces-client';
import { ThreadOptionsSheet, type ThreadChange } from '@/components/thread-options';
import { withArchived, withSession } from '@/lib/spaces/threads';
import { noteTasks } from '@/lib/spaces/tasks';
import { noteProposals } from '@/lib/spaces/chart';
import { useColors } from '@/theme/colors';
import { filesChangedInThread, type ThreadFile } from '@/lib/spaces/thread-files';
import { baseName } from '@/lib/spaces/file-actions';
import { SkeletonMessages } from '@/components/skeleton';

type ReplyRow = { message: Message; newDay: boolean };
const replyKey = (row: ReplyRow) => row.message.id;
/**
 * Rows whose link cards must be in before a thread is revealed, and how long
 * we'll wait, from when the replies are known: the space chat's rule
 * (chat.tsx TAIL_ROWS, 2026-12-20, #1449), so a card doesn't grow a row under you.
 */
const TAIL_ROWS = 8;
const TAIL_WAIT_MS = 450;
// The list's props are constants or kept, as in chat.tsx: a new object or
// closure re-rendered the list on each screen render (2026-12-20, #1449).
const LIST_CONTENT = { paddingVertical: 12 } as const;
const KEEP_POSITION = { minIndexForVisible: 0 } as const;
const LIST_SHOWN = { flex: 1, opacity: 1 } as const;
const LIST_HIDDEN = { flex: 1, opacity: 0 } as const;
const NOOP = () => {};

export default function SpaceThreadScreen() {
  const params = useLocalSearchParams<{ org: string; space: string; root: string; title: string; me: string; focus?: string }>();
  return <SpaceThread org={params.org} space={params.space} root={params.root} me={params.me} title={params.title} {...(params.focus ? { focus: params.focus } : {})} onRoot={(id) => router.setParams({ root: id })} />;
}

/**
 * A thread drawn under its task (2026-12-01, "pods, org charts and tasks"):
 * the task screen is this thread with the task above it. A reply is then
 * addressed to the task and Harbor finds its thread, the task's own card is
 * left out, since the task is what is above it, and the header is the task's.
 */
export interface ThreadTask {
  id: string;
  /** The task itself, drawn above the thread and scrolling with it. */
  details: ReactNode;
  /** Opens the task's ⋯ menu, which takes the place of the thread's options. Absent for a reader who cannot change the task. */
  onMenu?: () => void;
}

// One flat thread: root pinned on top, replies below, composer posts with
// threadRoot. Live folds replies + reactions addressed to this thread.
// Exported from the route's own file (2026-12-01) so the task screen can draw
// the same thread under a task without a second copy of it.
export function SpaceThread({ org, space, root, me, title: titleParam, focus, onRoot, task }: {
  org: string;
  space: string;
  root: string;
  me: string;
  /** The space's name, when whoever opened the thread knew it. */
  title?: string;
  /**
   * Under a task, 'latest' lands like any thread; otherwise a task's thread
   * opens on the task above it. Any other value is a reply's id (a search
   * result passes it): the thread lands on that reply (2026-12-20, #1802).
   */
  focus?: string;
  /** A message link may name a reply: called with the root Harbor answered, to load again under it. */
  onRoot?: (rootMessageId: string) => void;
  task?: ThreadTask;
}) {
  const colors = useColors();
  const insets = useSafeAreaInsets();
  const keyboardVisible = useKeyboardVisible();
  // The header is see-through (soft scroll edge): content insets itself.
  // Android's header is solid (spaces/_layout.tsx), so content already starts below it.
  const headerHeight = useHeaderHeight() * (process.env.EXPO_OS === 'android' ? 0 : 1);
  const account = useSpacesAccount();
  const client = useOrgClient(org);
  // Link cards read through Harbor first (lib/spaces/link-preview.ts). A
  // layout effect, before the tail's cards are asked for in one below.
  useLayoutEffect(() => readPreviewsVia(client), [client]);

  // Paint from cache synchronously when we can (stream-seeded root, or a
  // thread opened earlier this session); the fetch below replaces it. The
  // cache is the thread's newest page, the same rows the fetch reads.
  const [initial] = useState(() => peekThread(org, space, root));
  const [rootMessage, setRootMessage] = useState<Message | null>(initial?.root ?? null);
  const [replies, setReplies] = useState<Message[] | null>(initial?.messages ?? null);
  const [reloadKey, setReloadKey] = useState(0);
  // Back from the background: read what the frozen socket missed (2026-12-14).
  useReloadOnResume(() => setReloadKey((k) => k + 1));
  const [members, setMembers] = useState<Map<string, Member>>(() => new Map((peekRoster(org, space) ?? []).map((m) => [m.id, m])));
  // A DM's secrets go to its other member, mention or not (Harbor's rule, 2026-11-04).
  const directWith = peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space)?.kind === 'direct' ? [...members.keys()].find((id) => id !== me) : undefined;
  // A connection member's posts carry its app's logo (2026-12-12, #1465): its space's connections are read once it shows up.
  useConnectionAppsOf(client, org, space, members.values());
  // A visiting agent's mention says which space it is from (2026-12-22, #1774).
  const managerId = useSpaceAgentId(org, space);
  const visitorNotes = useVisitorCaptions(client, org, space, members.values());
  const profiles = useProfiles(client, org, members);
  // A tapped name, avatar or mention opens that person's profile (2026-11-30).
  const openProfile = useCallback((id: string) => openMember({ org, me, id, member: profiles.get(id), space }), [org, me, profiles, space]);
  const fileNames = useFileNames(client, org, space);
  // People you blocked (2026-10-20): their messages are hidden on this phone.
  const blockedIds = useBlockedIds(org);
  const blockedKey = [...blockedIds].join(',');
  const memberNames = useMemberNames(profiles);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [changeSets, setChangeSets] = useState<ChangeSet[]>([]);
  const threadFiles = useMemo(() => filesChangedInThread(changeSets, root), [changeSets, root]);
  const [actionMessage, setActionMessage] = useState<Message | null>(null);
  const [reactionsOnly, setReactionsOnly] = useState(false);
  // Follow and the bell, one state (2026-12-07, desktop #1529): the cache keeps only the bell.
  const [followState, setFollowState] = useState<FollowState | null>(initial ? (initial.following === null ? null : initial.following ? 'notify' : 'followed') : null);
  const [followOpen, setFollowOpen] = useState(false);
  // The thread's discussion row (2026-11-13): null = a plain thread or a
  // session, undefined = not loaded yet. Its options sheet changes both.
  const [topic, setTopic] = useState<Topic | null | undefined>(undefined);
  const [optionsOpen, setOptionsOpen] = useState(false);
  const applyChange = useCallback((change: ThreadChange) => {
    if (change.root) setRootMessage(change.root);
    if (change.topic !== undefined) setTopic(change.topic);
  }, []);
  // Thread follow-ups (Harbor spec §8, 2026-10-27): a reply that mentions
  // nobody goes to the agent you last invoked here. The line over the composer
  // names it; its × sends the next reply to people only.
  // The thread's invocations are also the agent lines under messages
  // (2026-11-13): read on open and on every resubscribe, folded from live
  // `invocation_state` frames and from your own posts.
  const [invocations, setInvocations] = useState<Invocation[]>([]);
  const [peopleOnly, setPeopleOnly] = useState(false);
  const [draftMentions, setDraftMentions] = useState(false);
  // Agent options for the message being written (2026-12-10, desktop #1507): picks per agent, cleared on send.
  const [draftAgentIds, setDraftAgentIds] = useState<string[]>([]);
  const [picks, setPicks] = useState<Record<string, OptionValues>>({});
  // Only while that conversation is the thread's latest (2026-11-05, "reply ux" in Main).
  const followUp = useMemo(() => {
    // Not a pending send (2026-11-13): it isn't the thread's yet.
    const thread = rootMessage ? [rootMessage, ...withoutPending(replies ?? [])] : [];
    // The space as Home last listed it: alone with its agent, a reply goes to it (2026-12-02).
    const listed = peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space);
    const id = spaces.followUpAgentId(invocations, root, me, members, thread, listed);
    const agent = id ? members.get(id) : undefined;
    return agent && !isOthersPersonalAgent(agent, me) ? agent : undefined;
  }, [invocations, root, me, members, rootMessage, replies, org, space]);
  // Virtualized like the space chat (2026-11-30, #1449): the root and its
  // header ride along as the list's header.
  const scrollRef = useRef<FlatList<ReplyRow>>(null);
  // The ScrollView's own scrollToEnd (typed as an element in RN's .d.ts): FlatList's
  // estimates the end from row metrics and stops short of the bottom padding.
  // A thread shorter than the screen ends where it starts, below the header:
  // iOS's scrollToEnd stops at offset 0, under the see-through header
  // (2026-12-20, #1449, as chat.tsx).
  const contentHeight = useRef(0);
  const viewportHeight = useRef(0);
  const scrollToEnd = useCallback(
    (animated: boolean) => {
      const list = scrollRef.current?.getScrollResponder() as unknown as ScrollView | undefined;
      if (contentHeight.current > 0 && contentHeight.current <= viewportHeight.current - headerHeight) list?.scrollTo({ y: -headerHeight, animated });
      else list?.scrollToEnd({ animated });
    },
    [headerHeight],
  );
  const composerRef = useRef<SpaceComposerHandle>(null);
  const lastOffset = useRef<number | undefined>(undefined);
  // The bell's answer: a line that says what tapping it just did.
  const [note, setNote] = useState<string | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const flashNote = useCallback((text: string) => {
    setNote(text);
    if (noteTimer.current) clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 2200);
  }, []);
  useEffect(() => () => { if (noteTimer.current) clearTimeout(noteTimer.current); }, []);

  // Every thread opens the same way, here and on desktop (2026-12-15,
  // spaces.threadLanding): on its newest page, at the first reply you haven't
  // read, else at the newest. The screen holds that spot while rows grow
  // (images, previews), until you scroll yourself. It used to read the whole
  // thread on open, and on a long one every page it added moved the end it
  // was holding: the list jumped for seconds and drew blank frames.
  // null = where the reader scrolled; 'bottom' = the newest reply; a number =
  // that reply's offset, at the top; { id } = a reply named by `focus`, until
  // the thread's first read finds its offset.
  const focusReply = focus && focus !== 'latest' ? focus : undefined;
  const landing = useRef<ThreadLandingSpot | null>(focusReply ? { id: focusReply } : task && focus !== 'latest' ? null : 'bottom');
  // The replies stay hidden (the root and a skeleton show over them) until the
  // list is placed and the screenful it lands on has its link cards, then show
  // in one frame, as chat.tsx's reveal (2026-12-20, #1802, seen on a
  // simulator: replies drew a message short of the bottom, and a card landing
  // a beat later snapped the list down).
  const [revealed, setRevealed] = useState(landing.current === null);
  const rowsRef = useRef<ReplyRow[]>([]);
  const rootRef = useRef<Message | null>(null);
  // Holding that spot can't turn into a loop of scrolls (2026-12-16, lib/spaces/bottom-pin.ts),
  // and a reply that can't be scrolled to is given up after a few tries, for the newest.
  const [pin] = useState(bottomPin);
  const indexTries = useRef(0);
  const land = useCallback(() => {
    const at = landing.current;
    if (at === null) return;
    if (at === 'bottom') scrollToEnd(false);
    else if (typeof at === 'object') {
      // Placed once the first read finds it; until then, nowhere.
      const index = rowsRef.current.findIndex((r) => r.message.id === at.id);
      if (index >= 0) scrollRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: 8 });
    } else {
      const index = rowsRef.current.findIndex((r) => r.message.offset >= at);
      if (index >= 0) scrollRef.current?.scrollToIndex({ index, animated: false, viewPosition: 0, viewOffset: 8 });
      else scrollToEnd(false);
    }
  }, [scrollToEnd]);
  /** When the replies were first known (cached or read): the cards' wait runs from here. */
  const repliesKnownAt = useRef<number | null>(null);
  const revealing = useRef(false);
  const revealedRef = useRef(revealed);
  const reveal = useCallback(() => {
    revealedRef.current = true;
    setRevealed(true);
  }, []);
  // Once the replies are known and the spot is: wait on the cards of the
  // screenful there (whatever of TAIL_WAIT_MS is left), place the list, show it.
  const tryReveal = useCallback(() => {
    if (revealedRef.current || revealing.current) return;
    const at = landing.current;
    if (at === null) return reveal();
    if (repliesKnownAt.current === null || typeof at === 'object') return;
    revealing.current = true;
    const messages = [...(rootRef.current ? [rootRef.current] : []), ...rowsRef.current.map((r) => r.message)];
    // The cards the read carried (2026-12-20) are kept first, so the reveal waits only on the rest.
    primeLinkPreviews(messages.flatMap((m) => m.linkPreviews ?? []));
    const urls = screenfulAt(messages, at, TAIL_ROWS).flatMap((m) => previewUrls(m.body)).filter((u) => peekCard(u) === undefined);
    const wait = waitLeft(repliesKnownAt.current, Date.now(), TAIL_WAIT_MS);
    const cards = urls.length && wait > 0 ? Promise.race([Promise.allSettled(urls.map((u) => fetchLinkPreview(u))), new Promise((r) => setTimeout(r, wait))]) : Promise.resolve();
    void cards.then(() =>
      requestAnimationFrame(() => {
        land();
        // A card that just landed grew its row this frame: placed again, then shown.
        requestAnimationFrame(() => {
          land();
          reveal();
        });
      }),
    );
  }, [land, reveal]);
  const onThreadContentSize = useCallback(
    (_w: number, h: number) => {
      contentHeight.current = h;
      if (landing.current === null) return;
      // Held now, not a frame later, hidden or shown: a late pin showed the
      // list a step off before it caught up (2026-12-20, #1449, as chat.tsx).
      // The frame after catches a late layout. The bottom pin keeps it from looping.
      if (pin.shouldPin(h, rowsRef.current.length, Date.now())) {
        land();
        requestAnimationFrame(() => land());
      }
      tryReveal();
    },
    [land, tryReveal, pin],
  );
  // The viewport changes size too (the composer settling, the keyboard): re-held if following, as chat.tsx does.
  const onViewportLayout = useCallback(
    (e: LayoutChangeEvent) => {
      const h = e.nativeEvent.layout.height;
      if (h === viewportHeight.current) return;
      viewportHeight.current = h;
      if (landing.current === 'bottom') requestAnimationFrame(() => land());
    },
    [land],
  );
  const onDragBegin = useCallback(() => {
    landing.current = null;
  }, []);
  // Never hidden for long once there is something to show: a list whose size
  // never changes, or a focused reply whose read never answers, still shows.
  const repliesKnown = replies !== null;
  useEffect(() => {
    if (revealed || (!repliesKnown && !error)) return;
    const t = setTimeout(reveal, TAIL_WAIT_MS + 750);
    return () => clearTimeout(t);
  }, [revealed, repliesKnown, error, reveal]);
  const scrollToNewest = useCallback(() => {
    landing.current = 'bottom';
    pin.reset();
    // After the new row is laid out — an earlier scroll aims at the old end.
    setTimeout(() => scrollToEnd(true), 120);
  }, [scrollToEnd, pin]);
  // The jump-to-latest arrow (2026-12-16, as in a space's chat): shown once
  // you are more than a screenful up from the newest reply, with a dot when a
  // reply arrived while you were up there.
  const [away, setAway] = useState(false);
  const [unseen, setUnseen] = useState(false);
  const awayRef = useRef(false);
  const onThreadScroll = useCallback((e: NativeSyntheticEvent<NativeScrollEvent>) => {
    const { contentOffset, contentSize, layoutMeasurement, contentInset } = e.nativeEvent;
    const next = contentSize.height + (contentInset?.bottom ?? 0) - (contentOffset.y + layoutMeasurement.height) > 400;
    if (next === awayRef.current) return;
    awayRef.current = next;
    setAway(next);
    if (!next) setUnseen(false);
  }, []);

  // The window of replies held: older ones below it (hasOlder), and newer
  // ones above it when it was read around your first unread (hasNewer).
  // Each end pages in as you scroll to it. Refs for the async continuations.
  const [hasOlder, setHasOlderState] = useState(false);
  const [hasNewer, setHasNewerState] = useState(false);
  const hasOlderRef = useRef(false);
  const hasNewerRef = useRef(false);
  const setHasOlder = (next: boolean) => {
    hasOlderRef.current = next;
    setHasOlderState(next);
  };
  const setHasNewer = (next: boolean) => {
    hasNewerRef.current = next;
    setHasNewerState(next);
  };
  const pagingOlder = useRef(false);
  const pagingNewer = useRef(false);
  /** Bumped when a page replaces the window: a page read for the window that left must not join the new one. */
  const windowGen = useRef(0);
  const landedOnce = useRef(false);
  const repliesRef = useRef<Message[] | null>(null);
  useLayoutEffect(() => {
    rootRef.current = rootMessage;
  }, [rootMessage]);
  useLayoutEffect(() => {
    repliesRef.current = replies;
    if (replies && repliesKnownAt.current === null) {
      repliesKnownAt.current = Date.now();
      // The last screenful's link cards, asked for as soon as the replies are
      // known, so the reveal waits on fetches already under way (2026-12-20,
      // #1449, as chat.tsx); the root shows above a short thread, so it counts.
      const tail = [...(rootMessage ? [rootMessage] : []), ...replies].slice(-TAIL_ROWS);
      primeLinkPreviews(tail.flatMap((m) => m.linkPreviews ?? []));
      for (const u of tail.flatMap((m) => previewUrls(m.body))) if (peekCard(u) === undefined) void fetchLinkPreview(u);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- the root is read once, with the first replies
  }, [replies]);

  // After render, not during it (2026-11-30, #1449).
  useLayoutEffect(() => {
    if (lastOffset.current === undefined && initial?.messages) lastOffset.current = initial.messages.at(-1)?.offset ?? initial.root.offset;
  }, [initial]);

  useEffect(() => {
    let cancelled = false;
    // Disk cache (after a relaunch) — only if nothing better is on screen yet.
    void Promise.all([loadThread(org, space, root), loadRoster(org, space)]).then(([cached, roster]) => {
      if (cancelled) return;
      if (roster) setMembers((prev) => (prev.size ? prev : new Map(roster.map((m) => [m.id, m]))));
      if (!cached?.messages) return;
      setRootMessage((prev) => prev ?? cached.root);
      setReplies((prev) => {
        if (prev) return prev;
        lastOffset.current = cached.messages!.at(-1)?.offset ?? cached.root.offset;
        return cached.messages!;
      });
      setFollowState((prev) => prev ?? (cached.following === null ? null : cached.following ? 'notify' : 'followed'));
    });
    // Names don't block the thread: each request lands on its own.
    client
      .listMembers(space)
      .then((memberList) => {
        if (cancelled) return;
        setMembers((prev) => keepMembers(prev, memberList));
        saveRoster(org, space, memberList);
      })
      .catch(() => {});
    client
      .listInvocations(space, root)
      .then((list) => !cancelled && setInvocations((prev) => foldInvocations(prev, list)))
      .catch(() => {});
    // The space's recent changes, for the files this thread changed (issue #1636).
    client
      .assetHistory(space, { limit: 200 })
      .then((list) => !cancelled && setChangeSets(list))
      .catch(() => {});
    const gen = windowGen.current;
    client
      .listThread(space, root, { limit: spaces.THREAD_PAGE_MOBILE })
      .then(async (thread) => {
        if (cancelled) return;
        // A message link may name a reply (2026-11-10); the server answers with
        // its root. Live replies, read marks and sends key on the root, so take
        // the root's id as the param and load again under it.
        if (thread.root.id !== root) {
          onRoot?.(thread.root.id);
          return;
        }
        const freshLast = thread.messages.at(-1)?.offset ?? thread.root.offset;
        setRootMessage((prev) => keep(prev, thread.root));
        setTopic(thread.topic);
        setFollowState(followStateOf(thread));
        noteFollowState(org, space, root, followStateOf(thread));
        lastOffset.current = Math.max(lastOffset.current ?? 0, freshLast);
        // A window read around your first unread floats below the newest page: it stays as it is.
        if (gen !== windowGen.current || hasNewerRef.current) return;
        const first = !landedOnce.current;
        landedOnce.current = true;
        let where = first && landing.current !== null ? spaces.threadLanding(thread, me) : null;
        // A reply named by `focus` (2026-12-20, #1802): on the newest page, or
        // read once for its offset and the window around it.
        let exact = false;
        const named = landing.current;
        if (first && named !== null && typeof named === 'object') {
          const hit = thread.messages.find((m) => m.id === named.id);
          const found = hit ?? (await client.getMessage(space, named.id).catch(() => null));
          if (cancelled || gen !== windowGen.current) return;
          if (found && found.threadRoot === root && !found.deletedAt) {
            where = hit ? { kind: 'reply', offset: hit.offset } : { kind: 'around', offset: found.offset };
            exact = true;
          }
          // Not found, or no longer this thread's: where any thread lands.
          if (landing.current === named) landing.current = 'bottom';
        }
        if (where?.kind === 'around') {
          const around = await client.listThread(space, root, { aroundOffset: where.offset, limit: spaces.THREAD_PAGE_MOBILE }).catch(() => null);
          if (cancelled || gen !== windowGen.current) return;
          // Still the reader's to place, and the page arrived: it replaces the window.
          if (around && landing.current !== null) {
            windowGen.current += 1;
            const firstUnread = around.messages.find((m) => m.offset >= where.offset && !m.deletedAt && m.author.memberId !== me);
            landing.current = exact ? where.offset : firstUnread?.offset ?? 'bottom';
            indexTries.current = 0;
            pin.reset();
            setReplies(around.messages);
            setHasOlder(around.hasMore);
            setHasNewer(around.hasMoreAfter ?? false);
            return;
          }
        }
        if (where?.kind === 'reply') {
          landing.current = where.offset;
          indexTries.current = 0;
        }
        // Keep anything live delivered after the server's snapshot, and the
        // older pages you already scrolled to. Rows the cache already drew
        // right are left alone (2026-12-14).
        const prev = repliesRef.current;
        const merged = withLatest(prev, thread.messages);
        const keptOlder = thread.messages.length > 0 && merged[0] !== undefined && merged[0].offset < thread.messages[0]!.offset;
        setReplies((current) => keepList(current, withLatest(current, thread.messages)));
        setHasOlder(keptOlder && !first ? hasOlderRef.current : thread.hasMore);
        // A thread whose newest page lands nothing new keeps its size, so land
        // (and maybe reveal: the spot may only be known now) here too.
        requestAnimationFrame(() => {
          land();
          tryReveal();
        });
      })
      .catch((err) => {
        if (cancelled) return;
        setError(err instanceof Error ? err.message : String(err));
      });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- onRoot is the caller's inline closure; loads per root, and again on resume
  }, [client, org, space, root, reloadKey]);

  // Scroll up: the page before the oldest reply held, added above it. The
  // list keeps what you are looking at in place (maintainVisibleContentPosition).
  const loadOlder = useCallback(async () => {
    const oldest = withoutPending(repliesRef.current ?? [])[0];
    if (!oldest || !hasOlderRef.current || pagingOlder.current) return;
    pagingOlder.current = true;
    const gen = windowGen.current;
    try {
      const page = await client.listThread(space, root, { beforeOffset: oldest.offset, limit: spaces.THREAD_PAGE_MOBILE });
      if (gen !== windowGen.current) return;
      setReplies((prev) => prev && withOlder(prev, page.messages, oldest.offset));
      setHasOlder(page.hasMore);
    } catch {
      // The next scroll to the top tries again.
    } finally {
      pagingOlder.current = false;
    }
  }, [client, space, root]);
  // Scroll down a window read around your first unread: the page after the
  // newest reply held. Reaching the newest joins the live thread again.
  const loadNewer = useCallback(async () => {
    const newest = lastConfirmedOffset(repliesRef.current);
    if (newest === undefined || !hasNewerRef.current || pagingNewer.current) return;
    pagingNewer.current = true;
    const gen = windowGen.current;
    try {
      const page = await client.listThread(space, root, { afterOffset: newest, limit: spaces.THREAD_PAGE_MOBILE });
      if (gen !== windowGen.current) return;
      setReplies((prev) => prev && [...prev, ...page.messages.filter((m) => m.offset > newest && !prev.some((p) => p.id === m.id))]);
      setHasNewer(page.hasMoreAfter ?? false);
    } catch {
      // The next scroll to the bottom tries again.
    } finally {
      pagingNewer.current = false;
    }
  }, [client, space, root]);
  // Sending from a window that floats below the newest replies: the newest
  // page replaces it first, so your reply lands under the ones before it.
  const joinLatest = useCallback(async () => {
    if (!hasNewerRef.current) return;
    const page = await client.listThread(space, root, { limit: spaces.THREAD_PAGE_MOBILE });
    windowGen.current += 1;
    setReplies(page.messages);
    setHasOlder(page.hasMore);
    setHasNewer(false);
    landing.current = 'bottom';
    pin.reset();
  }, [client, space, root, pin]);
  // A window read around your first unread stops short of the newest replies:
  // the arrow reads the newest page first, which then lands at its end.
  const jumpToLatest = useCallback(() => {
    setUnseen(false);
    if (hasNewerRef.current) {
      void joinLatest().catch(() => {});
      return;
    }
    landing.current = 'bottom';
    pin.reset();
    scrollToEnd(true);
  }, [joinLatest, scrollToEnd, pin]);

  // Deleted replies vanish (Slack) — they anchor nothing. So does an agent's
  // "Ready." to a huddle starting (2026-12-22, desktop #1724's thread-pane.tsx).
  const visibleReplies = useMemo(
    () => replies?.filter((m) => !m.deletedAt && !blockedIds.has(m.author.memberId) && !isHuddleReady(rootMessage, m)) ?? null,
    // eslint-disable-next-line react-hooks/exhaustive-deps -- blockedKey stands for blockedIds
    [replies, blockedKey, rootMessage],
  );
  // A reply on a later day than the one before it (the root's, first) gets its day's header (2026-11-17).
  // Unchanged rows keep their objects (keepRows, 2026-12-20, #1449): a new row
  // for every reply on each live message, reaction or root edit drew every cell again.
  const keptRows = useRef<ReplyRow[]>([]);
  const rows = useMemo(() => {
    const next =
      visibleReplies?.map((message, i): ReplyRow => {
        const before = i === 0 ? rootMessage : visibleReplies[i - 1];
        return { message, newDay: dayKey(before?.postedAt ?? message.postedAt) !== dayKey(message.postedAt) };
      }) ?? [];
    return keepRows(keptRows.current, next);
  }, [visibleReplies, rootMessage]);
  // After render, not during it (2026-11-30, #1449).
  useLayoutEffect(() => {
    keptRows.current = rows;
    rowsRef.current = rows;
  }, [rows]);
  // A window doesn't hold the whole thread: the root counts its replies.
  const replyTotal = hasOlder || hasNewer ? Math.max(rootMessage?.replyCount ?? 0, rows.length) : rows.length;

  // Write-through: the next open paints the newest page from here. Never a
  // window read around an unread reply: the cache is the thread's newest end.
  useEffect(() => {
    // Pending sends (2026-11-13) are never saved: they have no real id yet.
    if (rootMessage && replies && !hasNewer) saveThread(org, space, { root: rootMessage, messages: withoutPending(replies).slice(-spaces.THREAD_PAGE_MOBILE), following: followState === null ? null : followState === 'notify' });
  }, [org, space, rootMessage, replies, followState, hasNewer]);

  useEffect(() => {
    if (replies === null) return;
    const live = new SpacesLive({ baseUrl: `https://${org}`, token: () => account.getAccessToken() });
    const stopActivity = reportMobileActivity(live);
    const off = live.subscribe(
      space,
      (frame) => {
        if (frame.kind === 'invocation_state') {
          if (frame.invocation.conversation.threadRootId === root) setInvocations((prev) => foldInvocations(prev, [frameInvocation(frame)]));
          return;
        }
        // State frames are never replayed: a resubscribe reads the snapshot again.
        if (frame.kind === 'subscribed') {
          client.listInvocations(space, root).then((list) => setInvocations((prev) => foldInvocations(prev, list))).catch(() => {});
          return;
        }
        // Cards Harbor fetched after the post (2026-12-20): the message takes them, so its row redraws whole.
        if (frame.kind === 'link_previews') {
          primeLinkPreviews(frame.previews);
          const patch = (m: Message) => (m.id === frame.messageId ? { ...m, linkPreviews: frame.previews } : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
          return;
        }
        if (frame.kind !== 'event') return;
        const event = frame.event;
        if (event.type === 'approval') {
          patchApproval(event.approval);
        } else if (event.type === 'task') {
          // A task's card, and the task above this thread, follow the task as it stands (2026-12-01).
          noteTasks(org, [event.task]);
        } else if (event.type === 'change') {
          setChangeSets((prev) => [...prev, event.changeSet]);
        } else if (event.type === 'calendar_entry') {
          // A calendar card shows its event as it stands (2026-12-10): moved, or cancelled.
          noteCalendarEntries(org, [event.entry]);
        } else if (event.type === 'chart_proposal') {
          // A chart proposal's card follows its proposal the same way.
          noteProposals(org, [event.proposal]);
        } else if (event.type === 'message' && event.message.threadRoot === root) {
          // A window read around your first unread doesn't reach the newest
          // replies: this one is paged in when you scroll down to it.
          if (hasNewerRef.current) {
            if (event.message.author.memberId !== me) setUnseen(true);
            return;
          }
          setReplies((prev) => {
            if (!prev || prev.some((m) => m.id === event.message.id)) return prev;
            // Your own echo may take its pending copy's place (2026-11-13).
            const next = foldLive(prev, event.message);
            // Only while you are at the newest reply: scrolled up, or under a
            // task you are looking at, the screen stays where it is (2026-12-01).
            if (next.length > prev.length && landing.current === 'bottom') scrollToNewest();
            else if (next.length > prev.length && awayRef.current && event.message.author.memberId !== me) setUnseen(true);
            return next;
          });
        } else if (event.type === 'message_deleted') {
          const patch = (m: Message) => (m.id === event.deletion.messageId ? { ...m, body: '', deletedAt: event.deletion.at } : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
        } else if (event.type === 'message_edited') {
          const patch = (m: Message) => (m.id === event.edit.messageId ? { ...m, body: event.edit.body, editedAt: event.edit.at } : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
        } else if (event.type === 'reaction') {
          const patch = (m: Message) => (m.id === event.reaction.messageId ? applyReaction(m, event.reaction.emoji, event.reaction.by.memberId, event.action) : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
        } else if (event.type === 'poll_vote') {
          const patch = (m: Message) => (m.id === event.vote.messageId && m.poll ? { ...m, poll: applyPollVote(m.poll, { answerId: event.vote.answerId, memberId: event.vote.by.memberId, action: event.action }) } : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
        } else if (event.type === 'poll_ended') {
          const patch = (m: Message) => (m.id === event.end.messageId && m.poll ? { ...m, poll: { ...m.poll, endedAt: event.end.at } } : m);
          setRootMessage((prev) => (prev ? patch(prev) : prev));
          setReplies((prev) => prev?.map(patch) ?? null);
        } else if (event.type === 'thread_archive' && event.rootMessageId === root) {
          // Archived, ended or revived from anywhere (2026-11-13): the header and menu follow.
          setRootMessage((prev) => (prev ? withArchived(prev, event.action === 'archived') : prev));
        } else if (event.type === 'thread_session' && event.rootMessageId === root) {
          setRootMessage((prev) => (prev ? withSession(prev, event.session) : prev));
        } else if (event.type === 'topic' && event.topic.rootMessageId === root) {
          setTopic(event.topic);
        } else if (event.type === 'topic_removed' && event.removal.rootMessageId === root) {
          setTopic(null);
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
  }, [replies === null, org, space, root]);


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

  const send = async (body: string, extras: SendExtras = {}): Promise<boolean> => {
    if (sending) return false;
    // `/session [title]` makes this thread a session, or renames it, as on desktop.
    const sessionTitle = sessionTitleOf(body);
    if (sessionTitle !== null) {
      if (!rootMessage) return false;
      setSending(true);
      try {
        const title = sessionTitle || rootMessage.session?.title || sessionTitleFromBody(spaces.resolveMentions(rootMessage.body, memberNames));
        setRootMessage(await client.setSession(space, root, { title }));
        return true;
      } catch (err) {
        if (!isNetworkError(err)) setError(err instanceof Error ? err.message : String(err));
        return false;
      } finally {
        setSending(false);
      }
    }
    setSending(true);
    // The × holds for one reply.
    const toPeople = peopleOnly && followUp !== undefined && !spaces.mentionsAnyone(body);
    setPeopleOnly(false);
    // Picks reach only the agents this message invokes: those it mentions, else the one it follows up.
    const mentioned = mentionedIds(body).filter((id) => members.get(id)?.kind === 'agent');
    const agentOptions = agentOptionsFor(picks, mentioned.length > 0 ? mentioned : followUp && !toPeople ? [followUp.id] : []);
    setPicks({});
    // Show it now, not when the POST returns (2026-11-13): a pending copy,
    // faded, settled by the server's message or removed on failure. Follow-ups
    // and invocations still read only the server's message.
    const pending = withPendingSecrets({ ...pendingMessage(space, me, body, root), ...(toPeople ? { peopleOnly: true as const } : {}) }, extras.secrets, secretReaders(body, directWith));
    await joinLatest().catch(() => {});
    setReplies((prev) => (prev ? [...prev, pending] : prev));
    scrollToNewest();
    try {
      const { message, invocations: started } = await postMessageReliably(
        client,
        space,
        // Harbor takes one address: the task, or the thread's root.
        { body, ...(task ? { taskId: task.id } : { threadRoot: root }), ...(toPeople ? { peopleOnly: true } : {}), ...(agentOptions ? { agentOptions } : {}), ...secretsPayload(extras.secrets ?? []) },
        me,
        root,
      );
      setInvocations((prev) => foldInvocations(prev, started));
      setReplies((prev) => (prev ? settlePending(prev, pending.id, message) : prev));
      return true;
    } catch (err) {
      // The composer brings the text back as "Not sent"; the pending row goes.
      setReplies((prev) => prev?.filter((m) => m.id !== pending.id) ?? null);
      if (!isNetworkError(err)) setError(err instanceof Error ? err.message : String(err));
      return false;
    } finally {
      setSending(false);
    }
  };

  // Thread read mark: the newest reply on screen (a thread takes a mark
  // whether or not we follow it — CONTRACT.md amendment 2026-09-11).
  // A pending send's offset is a placeholder (2026-11-13), never a mark.
  const newestReply = lastConfirmedOffset(replies);
  useEffect(() => {
    if (newestReply === undefined) return;
    const t = setTimeout(() => void client.markRead(space, { threadRootId: root, offset: newestReply }).catch(() => {}), 800);
    return () => clearTimeout(t);
  }, [client, space, root, newestReply]);

  useEffect(() => {
    setActiveSpace(space);
    // The in-app banner stays quiet for what is on screen (2026-12-10, lib/spaces/notify-banner.ts).
    const leave = enterView({ org, space, thread: root });
    return () => {
      setActiveSpace(null);
      leave();
    };
  }, [space, org, root]);

  const patchBoth = useCallback((folded: Message) => {
    setRootMessage((prev) => (prev && prev.id === folded.id ? folded : prev));
    setReplies((prev) => prev?.map((m) => (m.id === folded.id ? folded : m)) ?? null);
  }, []);

  // Agent lines and approval cards (2026-11-13, desktop parity). Roles are the
  // space's: an admin may stop anyone's agent. Harbor refuses anything else.
  // The roster is held as Member; listMembers' rows carry the space role.
  const self = members.get(me);
  const isAdmin = !!self && 'role' in self && self.role === 'admin';
  const linesByMessage = useMemo(() => invocationsByMessage(invocations), [invocations]);
  const runningAgents = useMemo(
    () => [...new Set(invocations.filter((i) => i.state === 'working' || i.state === 'waiting').map((i) => i.agentId))],
    [invocations],
  );
  const canStop = useAgentsCanStop(client, org, runningAgents);
  const offerIds = useMemo(() => [...new Set([...(followUp ? [followUp.id] : []), ...draftAgentIds])], [followUp, draftAgentIds]);
  const offers = useAgentOffers(client, org, offerIds);
  const optionsFor = (agentId: string) => {
    const offer = offers.get(agentId);
    if (!offer) return null;
    return {
      name: memberLabel(members.get(agentId) ?? { displayName: 'Agent' }),
      offer,
      usual: usualSettings(offer, lastUsed(invocations, agentId, root)),
      picked: picks[agentId] ?? {},
      onChange: (next: OptionValues) => setPicks((prev) => ({ ...prev, [agentId]: next })),
    };
  };
  const foldInvocation = useCallback((updated: Invocation) => setInvocations((prev) => foldInvocations(prev, [updated])), []);
  // Every invocation frame regroups the lists, so a row's lines are kept by the
  // invocations in them, which keep their identity while unchanged
  // (foldInvocations): a frame redraws only the rows it is about (2026-12-20,
  // #1449, as chat.tsx). A new cache when what else the lines read changes.
  const keptLines = useMemo(() => rowNodes<Message>(), [memberNames, me, isAdmin, canStop, client, foldInvocation]);
  const linesFor = useCallback(
    (message: Message) => {
      const list = linesByMessage.get(message.id);
      if (!list?.some((i) => UNDER_MESSAGE.includes(i.state))) return undefined;
      return keptLines(message, list, () => <InvocationLines invocations={list} memberNames={memberNames} me={me} isAdmin={isAdmin} canStop={canStop} client={client} onUpdated={foldInvocation} />);
    },
    [keptLines, linesByMessage, memberNames, me, isAdmin, canStop, client, foldInvocation],
  );
  // An approval event carries the whole approval; keep whichever copy is newer.
  const patchApproval = useCallback((approval: Approval) => {
    const patch = (m: Message) => (m.approval?.id === approval.id && m.approval.updatedAt <= approval.updatedAt ? { ...m, approval } : m);
    setRootMessage((prev) => (prev ? patch(prev) : prev));
    setReplies((prev) => prev?.map(patch) ?? null);
  }, []);
  // The card slots are kept per message (lib/spaces/row-nodes.ts, 2026-12-20, #1449): a new element each render broke the rows' memo.
  const cardFor = useRowNode(useCallback(
    (message: Message) =>
      message.approval ? (
        <ApprovalCard
          approval={message.approval}
          client={client}
          me={me}
          memberNames={memberNames}
          ownerOf={(id) => members.get(id)?.ownerId}
          onDecided={patchApproval}
          onReplyWithKey={(agent, name) => composerRef.current?.handSecret(agent, name)}
        />
      ) : message.browserLogin ? (
        // The space's browser asking someone to sign in (2026-12-12, #1465): the same slot, since it too is a decision the thread waits on.
        <BrowserLoginCard card={message.browserLogin} message={message} client={client} memberNames={memberNames} />
      ) : undefined,
    [client, me, memberNames, members, patchApproval],
  ));
  // A task's card (2026-12-01): the task as it stands, opening its own screen.
  const openTask = useCallback(
    (t: Task) => {
      noteTasks(org, [t]);
      router.push({ pathname: '/spaces/task', params: { org, space: t.spaceId, task: t.id, me } });
    },
    [org, me],
  );
  const { take: takeTask, taking: takingTask } = useTakeTask(client, org, profiles);
  const isMember = members.size === 0 || members.has(me);
  // A calendar event's card (2026-12-10, desktop #1437).
  const calendarCardFor = useRowNode(useCallback(
    (message: Message) =>
      message.calendarEntry ? (
        <CalendarCard
          org={org}
          entry={message.calendarEntry}
          members={profiles}
          onOpenCalendar={(entry) => {
            // The space's name from Home's cached list, as the header finds it; a DM's other person goes unnamed.
            const known = peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === entry.spaceId);
            const named = known?.kind === 'direct' ? { kind: 'direct' } : known ? { title: known.name } : {};
            router.push({ pathname: '/spaces/calendar', params: { org, space: entry.spaceId, me, entry: entry.id, ...named } });
          }}
        />
      ) : undefined,
    [org, profiles, me],
  ));
  // A huddle's messages as cards (2026-12-10, desktop #1455): the recap at the
  // root, the tasks message with each task's state, and a reply that only says
  // tasks are done as one quiet line.
  const huddleLists = useMemo(() => {
    const all = replies ?? [];
    return all.flatMap((m) => {
      const list = huddleTasksOf(m, all);
      return list ? [{ message: m, ...list }] : [];
    });
  }, [replies]);
  // The lists are read again on every reply and the progress on every
  // invocation frame, in new objects, so a card is kept by what it shows,
  // as text (2026-12-20, #1449): a frame redraws only a card it changed.
  const keptHuddles = useMemo(() => rowNodes<Message>(), [memberNames]);
  const huddleCardFor = useCallback(
    (m: Message) => {
      if (m.deletedAt) return undefined;
      if (!m.threadRoot) {
        return keptHuddles(m, [], () => {
          if (isHuddleWarm(m.body)) return <HuddleStartedLine />;
          const recap = parseHuddleRecap(m);
          return recap ? <HuddleRecapCard recap={recap} memberNames={memberNames} /> : undefined;
        });
      }
      const own = huddleLists.find((h) => h.message.id === m.id);
      if (own) {
        const progress = huddleProgress({ agentId: own.agentId, message: m, tasks: own.tasks, invocations });
        return keptHuddles(m, ['tasks', own.agentId, JSON.stringify(own.tasks), JSON.stringify(progress)], () => (
          <HuddleTasksCard agentName={memberNames.get(own.agentId) ?? 'The agent'} tasks={own.tasks} progress={progress} />
        ));
      }
      const theirs = huddleLists.find((h) => h.agentId === m.author.memberId && h.message.offset < m.offset);
      const done = theirs ? huddleDoneOnly(m, theirs.tasks) : null;
      return keptHuddles(m, ['done', done?.join(',')], () => (done ? <HuddleDoneLine numbers={done} /> : undefined));
    },
    [keptHuddles, huddleLists, invocations, memberNames],
  );
  const taskCardFor = useRowNode(useCallback(
    (message: Message) =>
      message.task ? <TaskCard client={client} org={org} task={message.task} members={profiles} onOpen={openTask} taking={takingTask === message.task.id} {...(isMember ? { onTake: takeTask } : {})} /> : undefined,
    [client, org, profiles, openTask, takingTask, isMember, takeTask],
  ));
  const chartCardFor = useRowNode(useCallback(
    (message: Message) => (message.chartProposal ? <ChartProposalCard client={client} org={org} proposal={message.chartProposal} members={profiles} /> : undefined),
    [client, org, profiles],
  ));
  const quote = useCallback((message: Message) => composerRef.current?.quote(spaces.resolveMentions(message.body, memberNames)), [memberNames]);
  const beginEdit = useCallback((message: Message) => composerRef.current?.beginEdit(message.id, message.body), []);
  const saveEdit = useCallback(
    (id: string, body: string) =>
      client.editMessage(space, id, { body, actingMode: 'direct' }).then(
        (m) => {
          patchBoth(m);
          return true;
        },
        (err) => {
          if (!isNetworkError(err)) setError(err instanceof Error ? err.message : String(err));
          return false;
        },
      ),
    [client, space, patchBoth],
  );
  const confirmDelete = useCallback(
    (message: Message) => {
      Alert.alert('Delete message?', 'This cannot be undone.', [
        { text: 'Cancel', style: 'cancel' },
        {
          text: 'Delete',
          style: 'destructive',
          onPress: () => {
            client.deleteMessage(space, message.id, { actingMode: 'direct' }).then(patchBoth).catch((err) => setError(err instanceof Error ? err.message : String(err)));
          },
        },
      ]);
    },
    [client, space, patchBoth],
  );
  const linkFor = useCallback((message: Message) => `https://${org}/s/${space}/m/${message.id}`, [org, space]);
  // Forward, polls, saved (2026-11-13): each is its own screen.
  const saved = useSaved(org, space);
  const savedIds = useMemo(() => new Set(saved.map((s) => s.messageId)), [saved]);
  const forward = useCallback((message: Message) => router.push({ pathname: '/spaces/forward', params: { org, space, message: message.id, me } }), [org, space, me]);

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

  const vote = useCallback(
    (message: Message, answerIds: number[]) => {
      void (async () => {
        try {
          let latest = message;
          for (const answerId of answerIds) latest = await client.votePoll(space, message.id, { answerId, action: 'add', actingMode: 'direct' });
          patchBoth(latest);
        } catch (err) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    [client, space, patchBoth],
  );
  const removeVote = useCallback(
    (message: Message) => {
      const mine = message.poll?.votes.filter((g) => g.memberIds.includes(me)).map((g) => g.answerId) ?? [];
      void (async () => {
        let latest = message;
        for (const answerId of mine) latest = await client.votePoll(space, message.id, { answerId, action: 'remove', actingMode: 'direct' }).catch(() => latest);
        patchBoth(latest);
      })();
    },
    [client, space, me, patchBoth],
  );
  const endPoll = useCallback(
    (message: Message) => {
      client.endPoll(space, message.id, { actingMode: 'direct' }).then(patchBoth).catch((err) => setError(err instanceof Error ? err.message : String(err)));
    },
    [client, space, patchBoth],
  );

  const toggleReaction = useCallback(
    (message: Message, emoji: string) => {
      const mine = message.reactions.some((g) => g.emoji === emoji && g.memberIds.includes(me));
      const patchWith = (folded: Message) => {
        setRootMessage((prev) => (prev && prev.id === folded.id ? folded : prev));
        setReplies((prev) => prev?.map((m) => (m.id === folded.id ? folded : m)) ?? null);
      };
      patchWith(applyReaction(message, emoji, me, mine ? 'removed' : 'added'));
      client
        .reactToMessage(space, message.id, { emoji, action: mine ? 'remove' : 'add', actingMode: 'direct' })
        .then(patchWith)
        .catch(() => patchWith(message));
    },
    [client, space, me],
  );

  // Links and pushes pass no space name (title 'Thread', 2026-11-10): name it
  // from Home's cached list, and leave a DM unnamed.
  const cachedSpace = peekValue<Space[]>(`spaces:${org}`)?.find((s) => s.id === space);
  const spaceName = titleParam && titleParam !== 'Thread' ? titleParam : cachedSpace?.kind === 'direct' ? undefined : cachedSpace?.name;

  // Row props are kept stable by hand (2026-11-30, #1449): the React Compiler
  // skips this screen (it disables a hooks lint rule), so an inline closure
  // here re-rendered every row on every keystroke, toast or live event.
  const openActions = useCallback((m: Message) => {
    setReactionsOnly(false);
    setActionMessage(m);
  }, []);
  const openReactions = useCallback((m: Message) => {
    setReactionsOnly(true);
    setActionMessage(m);
  }, []);

  // A secret handed to you (2026-12-12): Copy reads it on the tap, straight to the clipboard.
  const copySecret = useCallback((m: Message, name: string) => copyMessageSecret(client, m, name), [client]);
  const renderRow: ListRenderItem<ReplyRow> = useCallback(
    ({ item: { message: m, newDay } }) => (
      <>
        {newDay ? <DayHeader iso={m.postedAt} /> : null}
        <MessageRow message={m} org={org} member={profiles.get(m.author.memberId)} memberNames={memberNames} fileNames={fileNames} me={me} onToggleReaction={toggleReaction} onLongPress={openActions} onOpenAsset={openAssetLink} onOpenBlob={openBlobLink} onOpenMember={openProfile} onCopySecret={copySecret}
          onAddReaction={openReactions} onVote={vote} onRemoveVote={removeVote} onEndPoll={endPoll}
          approvalCard={cardFor(m)} taskCard={taskCardFor(m)} calendarCard={calendarCardFor(m)} huddleCard={huddleCardFor(m)} chartCard={chartCardFor(m)} invocationLines={linesFor(m)} />
      </>
    ),
    [org, profiles, memberNames, fileNames, me, toggleReaction, openActions, openAssetLink, openBlobLink, openProfile, copySecret, openReactions, vote, removeVote, endPoll, cardFor, taskCardFor, calendarCardFor, huddleCardFor, chartCardFor, linesFor],
  );

  // The rest of the list's props, kept the same way (2026-12-20, #1449).
  const onStartReached = useCallback(() => void loadOlder(), [loadOlder]);
  const onEndReached = useCallback(() => void loadNewer(), [loadNewer]);
  const onScrollToIndexFailed = useCallback(
    ({ index, averageItemLength }: { index: number; averageItemLength: number }) => {
      // Not measured yet: get close, then land once it is.
      if (++indexTries.current > 4) {
        landing.current = 'bottom';
        scrollToEnd(false);
        return;
      }
      scrollRef.current?.scrollToOffset({ offset: index * averageItemLength, animated: false });
      requestAnimationFrame(() => land());
    },
    [land, scrollToEnd],
  );
  const openThreadFile = useCallback(
    (f: ThreadFile) => router.push({ pathname: '/spaces/file', params: { org, space, assetId: f.assetId, path: f.path, title: baseName(f.path), mime: '' } }),
    [org, space],
  );
  const openTopicFile = useCallback(
    (assetId: string) => router.push({ pathname: '/spaces/file', params: { org, space, assetId, path: '', title: 'File', mime: '' } }),
    [org, space],
  );
  const footer = useMemo(
    () =>
      // Still (2026-12-20, 236de0c3d): it stays mounted below what you read, and a pulse runs a UI-thread frame loop the whole time.
      hasNewer ? <SkeletonMessages count={2} still /> : <AgentActivity invocations={invocations} threadRootId={root} profiles={profiles} memberNames={memberNames} me={me} isAdmin={isAdmin} canStop={canStop} client={client} onUpdated={foldInvocation} />,
    [hasNewer, invocations, root, profiles, memberNames, me, isAdmin, canStop, client, foldInvocation],
  );
  // The composer's roster, the same array while the roster is (it was a new one every render).
  const composerMembers = useMemo(() => [...members.values()].filter((m) => !isDeparted(m) && !isOthersPersonalAgent(m, me) && !isConnectionMember(m)), [members, me]);
  const onDraftChange = useCallback(
    (draft: string) => {
      setDraftMentions(spaces.mentionsAnyone(draft));
      // The same agents keep the same array: a new one re-rendered the screen on every keystroke (2026-12-20, #1449).
      const ids = mentionedIds(draft).filter((id) => members.get(id)?.kind === 'agent');
      setDraftAgentIds((prev) => (prev.length === ids.length && prev.every((id, i) => id === ids[i]) ? prev : ids));
    },
    [members],
  );

  // The list's header: the root and what leads to its replies. Drawn over the
  // hidden list too, so the push shows the root while the replies are placed.
  const listHeader = (
    <>
      {task?.details}
      <StatusBanner error={error} offlineText={replies ? "You're offline. Showing saved replies." : "You're offline. Replies will load when you're back online."} />
      {rootMessage ? (
        <ThreadHeading
          topic={topic ?? null}
          root={rootMessage}
          fileName={topic?.documentAssetId ? fileNames.get(topic.documentAssetId) : undefined}
          onOpenFile={openTopicFile}
        />
      ) : null}
      {task && rootMessage?.task?.id === task.id ? null : rootMessage?.deletedAt ? (
        <MessageRow message={rootMessage} org={org} me={me} onToggleReaction={toggleReaction} onLongPress={NOOP} />
      ) : rootMessage ? (
        <RootMessage
          message={rootMessage}
          org={org}
          member={profiles.get(rootMessage.author.memberId)}
          memberNames={memberNames} fileNames={fileNames}
          me={me}
          onToggleReaction={toggleReaction}
          onLongPress={openActions}
          onAddReaction={openReactions}
          onVote={vote}
          onRemoveVote={removeVote}
          onEndPoll={endPoll}
          onOpenAsset={openAssetLink} onOpenBlob={openBlobLink} onOpenMember={openProfile}
          approvalCard={cardFor(rootMessage)}
          taskCard={taskCardFor(rootMessage)}
          calendarCard={calendarCardFor(rootMessage)}
          huddleCard={huddleCardFor(rootMessage)}
          chartCard={chartCardFor(rootMessage)}
          invocationLines={linesFor(rootMessage)}
        />
      ) : null}
      {threadFiles.length > 0 ? (
        <ThreadFiles files={threadFiles} onOpen={openThreadFile} />
      ) : null}
      {rootMessage && visibleReplies !== null ? (
        visibleReplies.length === 0 ? (
          <Pressable
            onPress={() => composerRef.current?.focus()}
            style={{
              flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: task ? 0 : 8, marginBottom: 4,
              paddingHorizontal: 16, paddingVertical: 12,
              borderTopWidth: 0.5, borderBottomWidth: 0.5, borderColor: colors.separator,
            }}
          >
            <Image source="sf:bubble.left" style={{ width: 17, height: 17 }} tintColor={colors.secondaryLabel} />
            <Text style={{ fontSize: 15, fontWeight: '600', color: colors.secondaryLabel }}>Reply in Thread</Text>
          </Pressable>
        ) : (
          // Where the replies begin, quietly (2026-12-11 desktop #1635, firmer
          // 2026-12-12 #1638; issue #1636): a small semibold count just inside
          // the gutter and a solid hairline after it. The full-width bordered
          // band read as a toolbar; without any mark the opener read as just
          // another message.
          <View
            accessibilityRole="header"
            style={{ flexDirection: 'row', alignItems: 'center', gap: 10, minHeight: 28, marginTop: task ? 0 : 8, paddingLeft: 18, paddingRight: 16, paddingTop: 8, paddingBottom: 4 }}
          >
            <Text style={{ fontSize: 12, fontWeight: '600', color: colors.secondaryLabel }}>
              {replyTotal} {replyTotal === 1 ? 'reply' : 'replies'}
            </Text>
            <View style={{ flex: 1, height: StyleSheet.hairlineWidth * 2, backgroundColor: colors.isDark ? 'rgba(242,239,233,0.22)' : 'rgba(28,27,25,0.22)' }} />
          </View>
        )
      ) : null}
      {/* Root painted from the stream; replies still on their way. */}
      {rootMessage && replies === null && !error ? <SkeletonMessages count={3} /> : null}
      {/* Older replies, read as you scroll up to them. */}
      {/* Still, like the footer's: mounted off screen until you scroll up to it. */}
      {hasOlder ? <SkeletonMessages count={2} still /> : null}
    </>
  );

  const homeBack = useHomeBackButton();
  return (
    <KeyboardAvoidingView style={{ flex: 1, backgroundColor: colors.background }} behavior="padding" keyboardVerticalOffset={0}>
      <Stack.Screen
        options={{
          headerLeft: homeBack,
          // A discussion's or session's title leads the header, its kind and space
          // under it (2026-11-13): a title line above the root message repeated the
          // root's own text, since a session is usually named after it.
          headerTitle: () => {
            // Under a task the header is the task's; its title is the first thing on the screen.
            const kind = task ? 'Task' : topic ? 'Discussion' : rootMessage?.session ? sessionKind(rootMessage.session) : 'Thread';
            const named = task ? undefined : topic?.title ?? rootMessage?.session?.title;
            // A plain thread is "Thread · #space" on one line (2026-12-11, desktop #1635,
            // issue #1636): a second line under the bare word made the header taller than its news.
            if (!named && kind === 'Thread' && spaceName) {
              return (
                <Text numberOfLines={1} style={{ maxWidth: 240, fontSize: 17, fontWeight: '600', color: colors.label }}>
                  Thread<Text style={{ fontWeight: '400', color: colors.tertiaryLabel }}> · #{spaceName}</Text>
                </Text>
              );
            }
            return (
              <View style={{ alignItems: 'center', maxWidth: 220 }}>
                <Text numberOfLines={1} style={{ fontSize: 17, fontWeight: '600', color: colors.label }}>{named ?? kind}</Text>
                {named || spaceName ? (
                  <Text numberOfLines={1} style={{ fontSize: 12, color: colors.tertiaryLabel }}>
                    {[named ? kind : null, spaceName ? `#${spaceName}` : null].filter(Boolean).join(' · ')}
                  </Text>
                ) : null}
              </View>
            );
          },
          // The bell: every reply, following quietly, or unfollowed (FollowSheet, 2026-12-07).
          // The ⋯ beside it is the thread's options (2026-11-13), once the thread has loaded.
          headerRight: () => (
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 18 }}>
              {followState === null ? null : (
                <Pressable hitSlop={10} accessibilityRole="button" accessibilityLabel="Follow and notifications" onPress={() => setFollowOpen(true)}>
                  <Image source={followIcon(followState)} style={{ width: 20, height: 20 }} contentFit="contain" tintColor={followState === 'unfollowed' ? colors.tertiaryLabel : colors.label} />
                </Pressable>
              )}
              {task ? (
                task.onMenu ? (
                  <Pressable hitSlop={10} accessibilityLabel="Task options" onPress={task.onMenu}>
                    <Image source="sf:ellipsis.circle" style={{ width: 21, height: 21 }} contentFit="contain" tintColor={colors.label} />
                  </Pressable>
                ) : null
              ) : topic === undefined || !rootMessage || rootMessage.deletedAt ? null : (
                <Pressable hitSlop={10} accessibilityLabel="Thread options" onPress={() => setOptionsOpen(true)}>
                  <Image source="sf:ellipsis.circle" style={{ width: 21, height: 21 }} contentFit="contain" tintColor={colors.label} />
                </Pressable>
              )}
            </View>
          ),
        }}
      />
      {rootMessage === null && !error && !task ? (
        <SkeletonMessages count={4} style={{ flex: 1 }} />
      ) : (
        <View style={{ flex: 1 }}>
          <FlatList
            ref={scrollRef}
            data={rows}
            renderItem={renderRow}
            keyExtractor={replyKey}
            // A page mounts whole, so the spot it lands on is measured, not guessed.
            initialNumToRender={spaces.THREAD_PAGE_MOBILE}
            windowSize={11}
            maxToRenderPerBatch={10}
            onContentSizeChange={onThreadContentSize}
            onLayout={onViewportLayout}
            onScrollBeginDrag={onDragBegin}
            onScroll={onThreadScroll}
            scrollEventThrottle={100}
            // Older replies come in above what you are reading without moving it.
            maintainVisibleContentPosition={KEEP_POSITION}
            onStartReached={hasOlder ? onStartReached : undefined}
            onStartReachedThreshold={1}
            onEndReached={hasNewer ? onEndReached : undefined}
            onEndReachedThreshold={1}
            onScrollToIndexFailed={onScrollToIndexFailed}
            contentInsetAdjustmentBehavior="automatic"
            keyboardDismissMode="interactive"
            keyboardShouldPersistTaps="handled"
            alwaysBounceVertical
            style={revealed ? LIST_SHOWN : LIST_HIDDEN}
            contentContainerStyle={LIST_CONTENT}
            // The agents at work in the thread, at its end where the reply will land (2026-12-07, desktop #1518).
            ListFooterComponent={footer}
            ListHeaderComponent={listHeader}
          />
          {revealed ? null : (
            // The root and a skeleton while the replies are placed under them, unseen (2026-12-20, #1802).
            <View style={[StyleSheet.absoluteFill, { overflow: 'hidden', backgroundColor: colors.background, paddingTop: headerHeight + LIST_CONTENT.paddingVertical }]}>
              {listHeader}
              {replies !== null ? <SkeletonMessages count={3} /> : null}
            </View>
          )}
        </View>
      )}

      <JumpToLatest visible={revealed && rootMessage !== null && (away || hasNewer)} unseen={unseen} onPress={jumpToLatest} />
      {note ? (
        <View pointerEvents="none" style={{ position: 'absolute', top: headerHeight + 8, left: 0, right: 0, alignItems: 'center', zIndex: 5 }}>
          <View style={{ paddingHorizontal: 14, paddingVertical: 8, borderRadius: 16, backgroundColor: colors.label }}>
            <Text style={{ fontSize: 13, fontWeight: '500', color: colors.background }}>{note}</Text>
          </View>
        </View>
      ) : null}

      {/* Composer */}
      <View style={{ paddingTop: 8, paddingBottom: keyboardVisible ? 16 : insets.bottom + 10 }}>
        {followUp && !draftMentions ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingBottom: 6 }}>
            {peopleOnly ? (
              <>
                <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>To people only ·</Text>
                <Pressable onPress={() => setPeopleOnly(false)} hitSlop={8} accessibilityRole="button">
                  <Text style={{ fontSize: 13, color: colors.label }}>Include {memberLabel(followUp)}</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={{ fontSize: 13, color: colors.secondaryLabel }}>
                  Replying to <Text style={{ fontWeight: '600', color: colors.label }}>{memberLabel(followUp)}</Text>
                </Text>
                {optionsFor(followUp.id) ? <AgentOptionsCaret {...optionsFor(followUp.id)!} /> : null}
                <Pressable
                  onPress={() => setPeopleOnly(true)}
                  hitSlop={10}
                  accessibilityRole="button"
                  accessibilityLabel={`Send to people only, not ${memberLabel(followUp)}`}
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
          placeholder="Add a reply"
          // Nor a space connection's member (2026-12-12, #1465): nothing answers a mention of it.
          members={composerMembers}
          me={me}
          sending={sending}
          onSend={send}
          secrets
          notes={visitorNotes}
          managerId={managerId}
          {...(directWith ? { directWith } : {})}
          onPickMedia={uploadMedia}
          onEdit={saveEdit}
          onDraftChange={onDraftChange}
          draftKey={`${org}:${space}:${root}`}
          onCreatePoll={() => router.push({ pathname: '/spaces/new-poll', params: { org, space, root, me } })}
        />
      </View>

      <MessageActionSheet
        reactionsOnly={reactionsOnly}
        message={actionMessage}
        me={me}
        onClose={() => setActionMessage(null)}
        onToggleReaction={toggleReaction}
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
      {followState !== null ? (
        <FollowSheet
          visible={followOpen}
          state={followState}
          onClose={() => setFollowOpen(false)}
          onPick={(next) => {
            const was = followState;
            setFollowState(next);
            noteFollowState(org, space, root, next);
            flashNote(followNote(next));
            client.followThread(space, root, { state: next }).catch(() => {
              setFollowState(was);
              noteFollowState(org, space, root, was);
              flashNote('Couldn’t change that. Try again.');
            });
          }}
        />
      ) : null}
      <ThreadOptionsSheet
        visible={optionsOpen}
        onClose={() => setOptionsOpen(false)}
        client={client}
        org={org}
        space={space}
        root={rootMessage}
        topic={topic ?? null}
        onChange={applyChange}
      />
      <DownloadPill progress={attachment.progress} />
    </KeyboardAvoidingView>
  );
}

// The root, Slack-style: 40pt avatar, bold name with the timestamp UNDER it,
// full-size body, then reaction pills + the always-on emoji+ pill.
// Memoized like MessageRow (2026-12-20, #1449): the list's header is drawn
// again on every screen render, a keystroke or a live frame, and the root
// drew again with it.
const RootMessage = memo(function RootMessage({ message, org, member, memberNames, fileNames, me, onToggleReaction, onLongPress, onAddReaction, onVote, onRemoveVote, onEndPoll, onOpenAsset, onOpenBlob, onOpenMember, approvalCard, taskCard, calendarCard, huddleCard, chartCard, invocationLines }: {
  message: Message;
  /** As on MessageRow: the address of the org the thread is read in, which serves its attachments. */
  org: string;
  member?: Member;
  memberNames: ReadonlyMap<string, string>;
  fileNames?: ReadonlyMap<string, string>;
  me: string;
  onToggleReaction: (message: Message, emoji: string) => void;
  onLongPress: (message: Message) => void;
  onAddReaction: (message: Message) => void;
  onVote: (message: Message, answerIds: number[]) => void;
  onRemoveVote: (message: Message) => void;
  onEndPoll: (message: Message) => void;
  onOpenAsset?: (link: { host: string; spaceId: string; assetId: string; label: string }) => void;
  onOpenBlob?: (link: { host: string; spaceId: string; hash: string; url: string }) => void;
  onOpenMember: (memberId: string) => void;
  /** As on MessageRow (2026-11-13): an approval card in place of the body, and the agent lines under it. */
  approvalCard?: ReactNode;
  /** As on MessageRow (2026-12-01): a task's thread opens on its card, as the stream shows it. */
  taskCard?: ReactNode;
  calendarCard?: ReactNode;
  huddleCard?: ReactNode;
  /** And a chart proposal's (2026-12-01). */
  chartCard?: ReactNode;
  invocationLines?: ReactNode;
}) {
  const colors = useColors();
  const name = message.author.slack?.name ?? (member ? memberLabel(member) : message.author.memberId);
  // An agent without a photo is its orb (2026-12-12, desktop #1609).
  const orb = useShowsOrb(message.author.memberId, member) && !message.author.slack;
  const body = nameFileLinks(chipMentions(message.body, memberNames), fileNames);
  // Same authed blob-image rule the chat rows use — the default renderer
  // can't fetch Harbor blobs.
  const imageRule = useMemo(
    () => ({
      image: (node: { key: string; attributes: { src?: string } }) =>
        node.attributes.src ? <SpaceBlobImage key={node.key} src={node.attributes.src} org={org} /> : null,
      link: fileLinkRule(colors.label, memberNames),
    }),
    [colors.label, org, memberNames],
  );
  const posted = new Date(message.postedAt);
  const today = new Date().toDateString() === posted.toDateString();
  const stamp = `${today ? 'Today' : formatWhen(posted, 'day')} at ${formatWhen(posted, 'time')}`;

  return (
    <Pressable
      onLongPress={() => {
        if (process.env.EXPO_OS === 'ios') void Haptics.impactAsync(Haptics.ImpactFeedbackStyle.Medium);
        onLongPress(message);
      }}
      delayLongPress={250}
      style={{ paddingHorizontal: 16, paddingTop: 4 }}
    >
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginBottom: 8 }}>
        <Pressable
          accessibilityLabel={`${name}’s profile`}
          disabled={!!message.author.slack}
          onPress={() => onOpenMember(message.author.memberId)}
          style={orb ? { width: 40, height: 40 } : {
            width: 40, height: 40, borderRadius: 10, borderCurve: 'continuous',
            alignItems: 'center', justifyContent: 'center', backgroundColor: colors.secondaryBackground, overflow: 'hidden',
          }}
        >
          {orb ? <AgentOrb id={message.author.memberId} size={40} /> : (
            <>
              <Text style={{ fontSize: 17, fontWeight: '600', color: colors.label }}>{(name[0] ?? '?').toUpperCase()}</Text>
              {!message.author.slack && member?.avatarUrl ? <AuthedImage url={member.avatarUrl} style={{ position: 'absolute', top: 0, left: 0, width: 40, height: 40 }} /> : null}
            </>
          )}
        </Pressable>
        <View>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
            <Text onPress={message.author.slack ? undefined : () => onOpenMember(message.author.memberId)} suppressHighlighting style={{ fontSize: 16, fontWeight: '700', color: colors.label }}>{name}{message.author.slack ? ' · Slack' : ''}</Text>
            <SessionPill message={message} />
          </View>
          <Text style={{ fontSize: 13, color: colors.tertiaryLabel }}>{stamp}</Text>
        </View>
      </View>
      {message.approval && approvalCard ? (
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
        <PollCard message={message} poll={message.poll} me={me} onVote={onVote} onRemoveVote={onRemoveVote} onEndPoll={onEndPoll} />
      ) : (
        <>
          {message.author.slack ? <Text style={{ color: colors.label, fontSize: 15 }}>{message.body}{message.author.slack.reactions?.map(r => `\n:${r.name}: × ${r.count} (Slack)`).join('')}</Text> : <MessageBody
            body={body}
            org={org}
            fileNames={fileNames}
            rules={imageRule}
            onLinkPress={(url) => {
              if (url.startsWith(MEMBER_HREF)) {
                onOpenMember(url.slice(MEMBER_HREF.length));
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
            }}
          />}
          {!message.author.slack && <MessageLinkCards body={message.body} messageId={message.id} memberNames={memberNames} />}
          {!message.author.slack && <MessageLinkPreviews body={message.body} previews={message.linkPreviews} />}
        </>
      )}
      {invocationLines}
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
        {/* The 📌 group is the pin's storage, not a reaction to show (lib/spaces/pins.ts). */}
        {message.reactions.filter((g) => g.emoji !== PIN_EMOJI).map((g) => {
          const mine = g.memberIds.includes(me);
          return (
            <Pressable
              key={g.emoji}
              onPress={() => onToggleReaction(message, g.emoji)}
              style={{
                flexDirection: 'row', gap: 4, paddingHorizontal: 9, paddingVertical: 4,
                borderRadius: 14, backgroundColor: colors.secondaryBackground,
                borderWidth: 1, borderColor: mine ? colors.label : 'transparent',
              }}
            >
              <Text style={{ fontSize: 14 }}>{g.emoji}</Text>
              <Text style={{ fontSize: 14, fontWeight: mine ? '600' : '400', color: mine ? colors.label : colors.secondaryLabel }}>{g.memberIds.length}</Text>
            </Pressable>
          );
        })}
        <Pressable
          onPress={() => onAddReaction(message)}
          style={{
            flexDirection: 'row', alignItems: 'center', paddingHorizontal: 10, paddingVertical: 4,
            borderRadius: 14, backgroundColor: colors.secondaryBackground,
          }}
        >
          <Image source="sf:face.smiling" style={{ width: 16, height: 16 }} tintColor={colors.secondaryLabel} />
          <Text style={{ fontSize: 12, fontWeight: '700', color: colors.secondaryLabel, marginLeft: 1, marginTop: -7 }}>+</Text>
        </Pressable>
      </View>
    </Pressable>
  );
});

// What this thread is (2026-11-13, the web pane's title line), minus the
// title, which the header carries: whether it is archived or ended, and a
// discussion's linked file. A plain, active thread shows nothing here.
function ThreadHeading({ topic, root, fileName, onOpenFile }: {
  topic: Topic | null;
  root: Message;
  fileName?: string;
  onOpenFile: (assetId: string) => void;
}) {
  const colors = useColors();
  const archived = topic ? topic.archived : !!root.archived;
  if (!archived && !topic?.documentAssetId) return null;
  const state = archived ? (!topic && root.session ? 'Ended' : 'Archived') : null;
  return (
    <View style={{ paddingHorizontal: 16, paddingBottom: 12, gap: 8, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' }}>
      {state ? (
        <View style={{ paddingHorizontal: 8, paddingVertical: 2, borderRadius: 8, backgroundColor: colors.secondaryBackground }}>
          <Text style={{ fontSize: 12, fontWeight: '600', color: colors.secondaryLabel }}>{state}</Text>
        </View>
      ) : null}
      {topic?.documentAssetId ? (
        <Pressable
          onPress={() => onOpenFile(topic.documentAssetId!)}
          style={({ pressed }) => ({
            flexDirection: 'row', alignItems: 'center', gap: 8, alignSelf: 'flex-start',
            paddingHorizontal: 10, paddingVertical: 6, borderRadius: 10, borderCurve: 'continuous',
            backgroundColor: colors.secondaryBackground, opacity: pressed ? 0.6 : 1,
          })}
        >
          <Image source="sf:paperclip" style={{ width: 14, height: 14 }} tintColor={colors.secondaryLabel} />
          <Text numberOfLines={1} style={{ fontSize: 14, color: colors.label, maxWidth: 260 }}>{fileName ?? 'Linked file'}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

// The files this thread changed, under its opener (2026-12-12, issue #1636, as
// desktop #1635): only once there is one, so a thread that touched no file
// opens straight onto its conversation. A row opens the file.
const ThreadFiles = memo(function ThreadFiles({ files, onOpen }: { files: ThreadFile[]; onOpen: (file: ThreadFile) => void }) {
  const colors = useColors();
  return (
    <View style={{ marginHorizontal: 16, marginTop: 10, gap: 6 }}>
      <Text style={{ fontSize: 12, fontWeight: '600', color: colors.secondaryLabel }}>Files changed here</Text>
      <View style={{ borderRadius: 12, borderCurve: 'continuous', borderWidth: StyleSheet.hairlineWidth * 2, borderColor: colors.separator, overflow: 'hidden' }}>
        {files.map((file, i) => (
          <Pressable
            key={file.assetId}
            disabled={file.deleted}
            onPress={() => onOpen(file)}
            accessibilityRole="button"
            accessibilityLabel={`${file.path}, ${file.changes} ${file.changes === 1 ? 'change' : 'changes'}${file.deleted ? ', deleted' : ''}`}
            style={({ pressed }) => ({
              flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 9,
              borderTopWidth: i === 0 ? 0 : StyleSheet.hairlineWidth, borderColor: colors.separator,
              backgroundColor: pressed ? colors.secondaryBackground : 'transparent',
            })}
          >
            <Image source="sf:doc.text" style={{ width: 15, height: 15 }} contentFit="contain" tintColor={colors.secondaryLabel} />
            <Text numberOfLines={1} style={{ flex: 1, fontSize: 14, color: file.deleted ? colors.tertiaryLabel : colors.label, textDecorationLine: file.deleted ? 'line-through' : 'none' }}>
              {file.path}
            </Text>
            <Text style={{ fontSize: 12, color: colors.tertiaryLabel }}>
              {file.changes} {file.changes === 1 ? 'change' : 'changes'}
            </Text>
          </Pressable>
        ))}
      </View>
    </View>
  );
});
