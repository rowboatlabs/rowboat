import { HuddleThread } from '@x/spaces-client/dist/huddle-thread.js';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { HuddleLine, HuddleTeamMember } from '@x/shared/dist/huddle.js';
import { answerLine } from '@x/spaces-client/dist/huddle-live-tasks.js';
import { QUICK_LINES, wantsReply } from '@x/spaces-client/dist/huddle-quick.js';
import { cutLine, roomParts, roomVoices, sayLine } from '@x/spaces-client/dist/huddle-room.js';
import { huddleSpacesOf } from '@x/spaces-client/dist/huddle-spaces.js';
import { HUDDLE_MAX_MS, hearsEcho, isBackchannel, isBargeIn } from '@x/spaces-client/dist/huddle-voice.js';
import type { SpacesClient } from '@/lib/spaces/client';

import { huddleVoice, startHuddleVoice } from '../../../modules/huddle-audio';
import { huddleTurn, warmBrain } from './brain';
import { HuddleListener, pcmFromBase64 } from './listener';
import type { TokenGetter } from './rowboat-api';
import { SpeechQueue } from './speech-queue';
import type { HuddleEnded, HuddleStatus } from './use-huddle-call';
import { useHuddleWork } from './use-huddle-work';
import { speakLine } from './voices';

// A group huddle's call on the phone (2026-12-22, #1798; docs/huddles.md "A group"): the desktop's
// huddle-call.tsx with `group`, the agents the person picked all on one call. A group never runs on
// GPT-Live, which can't be kept quiet or take turns with others, so this is the desktop's own speech
// loop: the person speaks, the speech-to-text says when they've finished (listener.ts), the talker
// writes what is said next as a short script of who says what (spaces-client's huddle-room.ts), and
// each part is said in that agent's own voice (voices.ts, speech-queue.ts). Talking over them stops
// them, and the transcript keeps only what was heard: a line goes in as it starts to sound, with who
// said it. The questions out and the work started are use-huddle-work.ts, shared with the one-agent
// call. As on the desktop, there are no fillers ("one sec") in a group: one voice's "still with you"
// while another answers misleads (2026-12-21, Arjun).

// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1500;
// Ending by voice: the goodbye's turn and its speech each get this long at most.
const GOODBYE_MAX_MS = 12000;
// The mic can hear the tail of a voice this long after it stops; a turn already taken for echo gets longer.
const ECHO_TAIL_MS = 700;
const ECHO_TURN_MS = 1500;
// Half-heard words older than this are a turn that never finished (a lost socket), not talking.
const HALF_HEARD_MS = 4000;
// A turn left without a reply is picked up once it has been quiet this long.
const OWED_MS = 4000;
// A turn taken back by words that never became one needs no such patience.
const TAKEN_BACK_MS = 1500;
// How often the levels are read for the tiles.
const LEVEL_MS = 100;

const waitUntil = (ok: () => boolean, ms: number) => new Promise<void>((resolve) => {
  const until = Date.now() + ms;
  const tick = () => (ok() || Date.now() >= until ? resolve() : void setTimeout(tick, 50));
  tick();
});

type Agent = { id: string; name: string };
/** The reply being said: its parts, who says each, and which have begun to sound. */
type Reply = { turn: number; queued: string[]; by: string[]; started: string[]; since: number; done?: boolean };
const newReply = (turn: number): Reply => ({ turn, queued: [], by: [], started: [], since: Date.now() });
/** The parts of a reply that are on their way to being said. */
function queueParts(reply: Reply, parts: ReadonlyArray<{ speaker: Agent; text: string }>): void {
  for (const part of parts) {
    reply.queued.push(part.text);
    reply.by.push(part.speaker.id);
  }
  reply.done = false;
}

/** True when an agent's last line was a question, so what they say next is its answer. */
export function answersAgent(lines: readonly HuddleLine[]): boolean {
  const back = [...lines].reverse().findIndex((l) => l.who === 'agent');
  return back >= 0 && back <= 2 && lines[lines.length - 1 - back]!.text.trimEnd().endsWith('?');
}

export function useHuddleGroupCall(input: {
  client: SpacesClient;
  orgId: string;
  getToken: TokenGetter;
  websocketApiUrl: string;
  spaceId: string;
  /** The call as one: the group's id and its name, "Atlas, Nova and Sparta". */
  agent: Agent;
  /** Everyone's briefings in one (spaces-client's buildGroupBriefing). */
  briefing: string;
  /** The agents on the call (huddleGroupTeam). */
  team: readonly HuddleTeamMember[];
  keyterms?: readonly string[];
  onEnded: (ended: HuddleEnded) => void;
}) {
  const { client, getToken, spaceId, agent, briefing, team } = input;
  const spaces = useMemo(() => huddleSpacesOf(client), [client]);
  // The call's one thread in the Space (2026-12-23): posted when first needed, its recap at hang-up.
  const [card] = useState(() => new HuddleThread(spaces, spaceId, agent));
  const voices = useMemo(() => roomVoices(team), [team]);
  const onEndedRef = useRef(input.onEnded);
  useEffect(() => {
    onEndedRef.current = input.onEnded;
  });

  const [lines, setLines] = useState<HuddleLine[]>([]);
  const linesRef = useRef<HuddleLine[]>([]);
  const [interim, setInterim] = useState('');
  const interimRef = useRef('');
  const [thinking, setThinking] = useState(false);
  const thinkingRef = useRef(false);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const [started, setStarted] = useState(false);
  const [connected, setConnected] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  // Who they were last talking to: whoever spoke last, or the one they tapped.
  const [focus, setFocus] = useState<string | undefined>(team[0]?.id);
  const focusRef = useRef(focus);
  // Whose voice is sounding, for its tile.
  const [talking, setTalking] = useState<string | null>(null);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const audibleRef = useRef(false);
  const endedRef = useRef(false);
  const turnRef = useRef(0);
  const turnStopRef = useRef<AbortController | null>(null);
  const replyRef = useRef<Reply | null>(null);
  const quickRef = useRef('');
  const quickCountRef = useRef(0);
  const lastHeardRef = useRef(0);
  const lastSaidRef = useRef(0);
  const lastEchoRef = useRef(0);
  // A turn of theirs still without a reply: the talker stayed quiet, or a sound took it back.
  const owedRef = useRef<'silent' | 'taken-back' | null>(null);
  const talkerFailedRef = useRef(false);
  // Answers back from the agents, waiting for a pause.
  const answersRef = useRef<HuddleLine[]>([]);
  const endingRef = useRef(false);
  const hangUpRef = useRef<(error?: string) => void>(() => {});
  const levelRef = useRef({ mic: 0, out: 0 });

  const moveFocus = useCallback((id: string) => {
    focusRef.current = id;
    setFocus(id);
  }, []);
  const writeLines = useCallback((next: HuddleLine[]) => {
    linesRef.current = next;
    setLines(next);
  }, []);
  const setHeard = useCallback((text: string) => {
    interimRef.current = text;
    setInterim(text);
  }, []);
  const talkingNow = () => interimRef.current !== '' && Date.now() - lastHeardRef.current < HALF_HEARD_MS;

  const work = useHuddleWork({
    spaces, spaceId, card, agent, team, ...(focus ? { focus } : {}), linesRef, endedRef,
    onAnswer: (a) => {
      answersRef.current.push(answerLine(a));
    },
    onEndCall: () => {
      if (endingRef.current || endedRef.current) return;
      endingRef.current = true;
      void (async () => {
        await waitUntil(() => turnStopRef.current === null, GOODBYE_MAX_MS);
        await waitUntil(() => !speakingRef.current, GOODBYE_MAX_MS);
        hangUpRef.current();
      })();
    },
  });
  const { onToolEvent, turnState, checksRef, stopAll } = work;

  const setSpeakingNow = useCallback((on: boolean) => {
    if (speakingRef.current === on) return;
    speakingRef.current = on;
    setSpeaking(on);
  }, []);

  // The speaker and the ears are made when the call opens (the mount effect below), and reached through refs.
  const queueRef = useRef<SpeechQueue | null>(null);
  const listenerRef = useRef<HuddleListener | null>(null);
  const makeQueue = () => new SpeechQueue({
    make: (text, voice) => speakLine(getToken, text, voice),
    play: (id, audio) => huddleVoice.play(id, audio),
    clear: () => huddleVoice.clear(),
    onStart: (text) => {
      audibleRef.current = true;
      const reply = replyRef.current;
      if (reply && reply.queued[reply.started.length] === text) {
        quickRef.current = '';
        const speaker = team.find((m) => m.id === reply.by[reply.started.length]);
        if (speaker) {
          moveFocus(speaker.id);
          setTalking(speaker.id);
          writeLines(sayLine(linesRef.current, speaker, text));
        }
        reply.started.push(text);
        reply.since = Date.now();
      }
    },
    onIdle: () => {
      audibleRef.current = false;
      lastSaidRef.current = Date.now();
      setTalking(null);
      setSpeakingNow(false);
      // Said to the end; a later cut-in is not into this one.
      if (replyRef.current && !thinkingRef.current) replyRef.current.done = true;
    },
  });

  const speak = useCallback((text: string, who: string | undefined) => {
    setSpeakingNow(true);
    queueRef.current?.speak(text, who ? voices.get(who) : undefined);
  }, [voices, setSpeakingNow]);

  /** What the mic may be hearing back: what is being said about now, or was a moment ago. */
  const echoText = () => {
    const now = Date.now();
    if (!speakingRef.current && now - lastSaidRef.current > ECHO_TAIL_MS && now - lastEchoRef.current > ECHO_TURN_MS) return '';
    const reply = replyRef.current;
    // A whole back-and-forth has most words in it, so only what is sounding about now counts.
    const heard = reply ? reply.queued.slice(Math.max(0, reply.started.length - 2), reply.started.length + 1) : [];
    return [quickRef.current, ...heard].join(' ').trim();
  };

  /** Stops the turn being written: its reply is no longer wanted. */
  const stopTurn = useCallback(() => {
    turnRef.current++;
    turnStopRef.current?.abort();
    turnStopRef.current = null;
    thinkingRef.current = false;
    setThinking(false);
  }, []);

  const cutIn = useCallback(() => {
    queueRef.current?.cancel();
    stopTurn();
    const reply = replyRef.current;
    replyRef.current = null;
    const quick = quickRef.current;
    quickRef.current = '';
    if (!reply || reply.done) return;
    // Only what sounded is in the transcript: the sentence they cut off keeps the part it got out.
    const last = reply.started[reply.started.length - 1];
    if (last && !quick) writeLines(cutLine(linesRef.current, last, Date.now() - reply.since));
  }, [stopTurn, writeLines]);

  const sayReply = useCallback((turn: number, text: string) => {
    if (turn !== turnRef.current || endedRef.current) return;
    const reply = replyRef.current?.turn === turn ? replyRef.current : newReply(turn);
    const before = team.find((m) => m.id === (reply.by[reply.by.length - 1] ?? focusRef.current)) ?? team[0]!;
    const parts = roomParts(team, text, before);
    if (parts.length === 0) return;
    replyRef.current = reply;
    queueParts(reply, parts);
    for (const part of parts) speak(part.text, part.speaker.id);
  }, [team, speak]);

  /** One turn of the talker. `expect`: what it is told about the person waiting. */
  const takeTurn = useCallback(async (wants: boolean, expect?: 'reply' | 'waiting') => {
    stopTurn();
    owedRef.current = null;
    const turn = turnRef.current;
    const turnId = `${Date.now()}-${turn}`;
    const stop = new AbortController();
    turnStopRef.current = stop;
    thinkingRef.current = true;
    setThinking(true);
    try {
      const { reply, events } = await huddleTurn(getToken, {
        agentName: agent.name, briefing, lines: linesRef.current, turnId,
        ...(expect ? { expect } : {}),
        where: { orgId: input.orgId, spaceId, agentId: agent.id, ...(await card.root().then((threadRoot) => ({ threadRoot }), () => ({}))) },
        ...turnState(Date.now()),
      }, { client, signal: stop.signal, onEvent: onToolEvent });
      for (const event of events ?? []) onToolEvent(event);
      // They spoke again while it thought: that newer turn answers instead.
      if (turn !== turnRef.current || endedRef.current) return;
      if (reply) sayReply(turn, reply);
      // Once: a second silence is the talker's, not a lost turn.
      else if (!(events ?? []).length && expect !== 'waiting') owedRef.current = 'silent';
    } catch (err) {
      if (turn !== turnRef.current || endedRef.current) return;
      console.warn('[huddle] the talker failed:', err instanceof Error ? err.message : err);
      talkerFailedRef.current = true;
      if (wants && !speakingRef.current) {
        const text = QUICK_LINES.failed[quickCountRef.current++ % QUICK_LINES.failed.length]!;
        quickRef.current = text;
        setTalking(focusRef.current ?? null);
        speak(text, focusRef.current);
      }
    } finally {
      if (turn === turnRef.current) {
        turnStopRef.current = null;
        thinkingRef.current = false;
        setThinking(false);
      }
    }
  }, [stopTurn, getToken, agent, briefing, input.orgId, spaceId, turnState, client, onToolEvent, sayReply, speak]);
  const takeTurnRef = useRef(takeTurn);
  useEffect(() => {
    takeTurnRef.current = takeTurn;
  }, [takeTurn]);

  const onInterim = (text: string) => {
    const echo = echoText();
    if (echo && hearsEcho(text, echo)) {
      lastEchoRef.current = Date.now();
      return;
    }
    lastHeardRef.current = Date.now();
    if (speakingRef.current) {
      // Before the first sound there is nothing to talk over: any words of theirs come first.
      if (!(audibleRef.current ? isBargeIn(text, echo) : !isBackchannel(text))) return;
      cutIn();
      owedRef.current = 'taken-back';
    } else if (thinkingRef.current && !isBackchannel(text)) {
      // Not finished after all: their next full turn is answered instead.
      stopTurn();
      owedRef.current = 'taken-back';
    }
    setHeard(text);
  };

  const onUtterance = (text: string) => {
    setHeard('');
    const echo = echoText();
    if (echo && hearsEcho(text, echo)) return;
    lastHeardRef.current = Date.now();
    const followingAlong = isBackchannel(text) && (speakingRef.current || thinkingRef.current);
    const answering = answersAgent(linesRef.current);
    writeLines([...linesRef.current, { who: 'you', text }]);
    if (followingAlong) {
      // "Yeah" to the question one is just finishing is an answer; otherwise they carry on.
      const reply = replyRef.current;
      const asked = reply?.queued[reply.queued.length - 1]?.endsWith('?');
      if (thinkingRef.current || !asked) return;
    } else if (speakingRef.current) {
      cutIn();
    }
    const wants = !followingAlong && team.some((m) => wantsReply(text, m.name));
    void takeTurnRef.current(wants, wants || answering ? 'reply' : undefined);
  };
  const heardRef = useRef({ onInterim, onUtterance });
  useEffect(() => {
    heardRef.current = { onInterim, onUtterance };
  });

  const makeListener = () => new HuddleListener({
    websocketApiUrl: input.websocketApiUrl,
    getToken,
    keyterms: input.keyterms ?? [],
    handlers: {
      onInterim: (text) => heardRef.current.onInterim(text),
      onUtterance: (text) => heardRef.current.onUtterance(text),
      onConnected: (on) => {
        setConnected(on);
        if (on) setStarted(true);
      },
    },
  });

  const closeRef = useRef<(() => void) | null>(null);
  const hangUp = useCallback((error?: string) => {
    if (endedRef.current) return;
    // Words still being said when they hung up were said all the same.
    const last = interimRef.current.trim();
    endedRef.current = true;
    stopTurn();
    queueRef.current?.cancel();
    listenerRef.current?.stop();
    closeRef.current?.();
    closeRef.current = null;
    stopAll();
    // Answers that came back but weren't told yet still belong in the transcript.
    onEndedRef.current({
      card,
      lines: [...linesRef.current, ...(last ? [{ who: 'you' as const, text: last }] : []), ...answersRef.current],
      items: work.itemsRef.current,
      ...(error ? { error } : {}),
    });
  }, [stopTurn, stopAll, work.itemsRef]);
  useEffect(() => {
    hangUpRef.current = hangUp;
  }, [hangUp]);

  // Starts once, when the call opens; hangs up when the screen goes.
  useEffect(() => {
    warmBrain(getToken);
    let cancelled = false;
    const queue = makeQueue();
    const listener = makeListener();
    queueRef.current = queue;
    listenerRef.current = listener;
    startHuddleVoice({
      onMic: (audio, level) => {
        levelRef.current.mic = level;
        listener.audio(pcmFromBase64(audio));
      },
      onClip: (kind, id) => queue.clip(kind, id),
      onInterrupted: () => hangUpRef.current('The huddle ended: something else took the audio.'),
    }).then((close) => {
      if (cancelled || endedRef.current) return close();
      closeRef.current = close;
      listener.start();
    }, (err: unknown) => {
      if (cancelled || endedRef.current) return;
      endedRef.current = true;
      onEndedRef.current({ lines: [], error: err instanceof Error ? err.message : 'Couldn’t start the huddle.' });
    });
    return () => {
      cancelled = true;
      if (!endedRef.current) {
        endedRef.current = true;
        turnStopRef.current?.abort();
        queue.cancel();
        listener.stop();
        stopAll();
      }
      closeRef.current?.();
      closeRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // At a pause, the answers that came back are told; a turn of theirs left without a reply is picked up.
  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => {
      if (endedRef.current || speakingRef.current || thinkingRef.current || talkingNow()) return;
      const now = Date.now();
      if (answersRef.current.length > 0) {
        if (now - lastHeardRef.current < PAUSE_MS) return;
        writeLines([...linesRef.current, ...answersRef.current.splice(0)]);
        void takeTurnRef.current(false);
        return;
      }
      const owed = owedRef.current;
      if (!owed || checksRef.current.length > 0 || mutedRef.current || linesRef.current.length === 0) return;
      if (now - Math.max(lastHeardRef.current, lastSaidRef.current) < (owed === 'silent' ? OWED_MS : TAKEN_BACK_MS)) return;
      setHeard('');
      void takeTurnRef.current(false, 'waiting');
    }, 500);
    return () => clearInterval(timer);
  }, [started, writeLines, setHeard, checksRef]);

  // The 30-minute cap, counted down on screen.
  useEffect(() => {
    if (!started) return;
    const at = Date.now();
    const timer = setInterval(() => {
      const ms = Date.now() - at;
      setElapsed(ms);
      if (ms >= HUDDLE_MAX_MS) hangUpRef.current('Huddles end at 30 minutes.');
    }, 1000);
    return () => clearInterval(timer);
  }, [started]);

  // How loud the voices are, for the tile that is talking.
  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => {
      levelRef.current = huddleVoice.levels();
    }, LEVEL_MS);
    return () => clearInterval(timer);
  }, [started]);

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    huddleVoice.setMuted(next);
    listenerRef.current?.setMuted(next);
    if (next) setHeard('');
  }, [setHeard]);

  const status: HuddleStatus = !started || !connected ? 'starting' : speaking ? 'speaking' : thinking ? 'thinking' : 'listening';
  const left = Math.max(0, HUDDLE_MAX_MS - elapsed);
  const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
  // The tile that is talking moves with the voices; theirs with the mic.
  const getLevel = useCallback(() => Math.min(1, levelRef.current.out * 2), []);
  const getMicLevel = useCallback(() => (mutedRef.current ? 0 : Math.min(1, levelRef.current.mic * 2)), []);

  return {
    started, reconnecting: started && !connected, status, clock, muted,
    lines, interim, notes: work.notes, checks: work.checks, answered: work.answered, items: work.items,
    focus, talking, setFocus: moveFocus,
    getLevel, getMicLevel, toggleMute, hangUp: () => hangUp(), stopCheck: work.stopCheck,
  };
}
