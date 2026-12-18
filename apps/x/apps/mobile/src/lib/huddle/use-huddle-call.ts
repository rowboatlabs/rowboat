import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { sameTask, type HuddleLine, type HuddleLiveTask, type HuddleTeamMember, type HuddleToolEvent, type HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import { postHuddleQuestion, stopHuddleQuestion, waitForHuddleAnswer, warmHuddleAgent, type HuddleQuestionThread } from '@x/spaces-client/dist/huddle-ask.js';
import { liveHistory, liveInstructions, liveOpener, withNames } from '@x/spaces-client/dist/huddle-live.js';
import { DEFAULT_VOICE, gatewayErrorText, isBuiltInVoice } from '@x/spaces-client/dist/huddle-live-gateway.js';
import { LiveTranscript } from '@x/spaces-client/dist/huddle-live-lines.js';
import { asksSomething, quickResult } from '@x/spaces-client/dist/huddle-live-results.js';
import { answerLine, applyTaskEvent, named, type HuddleAnswer } from '@x/spaces-client/dist/huddle-live-tasks.js';
import { dueNudge, NUDGE_QUIET_MS } from '@x/spaces-client/dist/huddle-quick.js';
import { huddleSpacesOf } from '@x/spaces-client/dist/huddle-spaces.js';
import { callState } from '@x/spaces-client/dist/huddle-tools.js';
import { HUDDLE_MAX_MS, isEcho } from '@x/spaces-client/dist/huddle-voice.js';
import type { SpacesClient } from '@/lib/spaces/client';

import { huddleTurn, warmBrain } from './brain';
import { connectLive, getMic, liveKey, MicDeniedError, takePrestarted, type GatewayEndReason, type LiveConnection, type LiveServerEvent } from './live-connection';
import type { TokenGetter } from './rowboat-api';

// A huddle's call on the phone (2026-12-12, docs/huddles.md "On the phone"):
// the desktop's huddle-live-call.tsx, use-huddle-live.ts and use-huddle-work.ts
// in one hook, with the screens apart. GPT-Live is the voice and does the
// turn-taking; when it hands work over, the backend turn (brain.ts) does it
// with the shared tools and its result is told back. The task list, the
// questions out with the agent and what was said are kept here; the rules for
// each are spaces-client's, the same as the desktop's.

// GPT-Live takes at most 500 tokens per message; this many characters stays under that.
const MAX_SEND_CHARS = 1800;
// The person's words can arrive a moment after the handover: wait this long at most for them.
const WORDS_WAIT_MS = 700;
// Quiet this long, with nobody speaking, counts as a pause to tell an answer in.
const PAUSE_MS = 1200;
// A voice quiet this long has stopped speaking; shorter is a gap between words.
const VOICE_GAP_MS = 500;
// WebRTC's audioLevel (0–1) is quieter than the desktop's RMS: speech sits around 0.05–0.3.
const VOICE_LOUD = 0.02;
// The list and the questions out are told to it this long after they settle.
const STATE_SETTLE_MS = 1500;
// What the agent is doing on a question is told at most this often.
const DOING_EVERY_MS = 8000;
// Ending by voice (2026-12-10): the goodbye starts within this long, and is over after this much quiet.
const GOODBYE_START_MS = 5000;
const GOODBYE_QUIET_MS = 900;
const GOODBYE_MAX_MS = 12000;
// A dropped call is started again this many times in a row, waiting a little longer each time.
const MAX_TRIES = 3;
const RETRY_MS = 1000;
// A dropped call's new timeline starts after the old one, so lines keep their order.
const NEW_CALL_GAP_MS = 2000;
// How often the levels are read for the orb and for who is talking.
const LEVEL_MS = 100;
// The manager warms up this many of the person's own agents at most: each warm-up is a run.
const MAX_WARM = 3;
// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10;

const clip = (text: string) => (text.length > MAX_SEND_CHARS ? `${text.slice(0, MAX_SEND_CHARS - 1)}…` : text);
const waitUntil = (ok: () => boolean, ms: number) => new Promise<void>((resolve) => {
  const until = Date.now() + ms;
  const tick = () => (ok() || Date.now() >= until ? resolve() : void setTimeout(tick, 50));
  tick();
});

export type HuddleStep = 'mic' | 'calling' | 'joining' | 'starting';
export type HuddleStatus = 'starting' | 'listening' | 'thinking' | 'speaking';
export type HuddleNote = { id: string; at: number; kind: 'added' | 'edited' | 'removed' | 'lookup' | 'stopped'; text: string };
export type HuddleCheckView = { id: string; question: string; askedAt: number; doing?: string; agentName?: string };
export type HuddleAnswered = { id: string; question: string; state: 'answered' | 'failed' | 'stopped'; text: string; agentName?: string };
export type HuddleDropped = HuddleLiveTask & { said: number };
/** How the call ended, for the screen: `error` says why when it ended on its own. */
export type HuddleEnded = { lines: HuddleLine[]; tasks: HuddleLiveTask[]; dropped: string[]; error?: string };

type Agent = { id: string; name: string };
type Check = { id: string; question: string; agent: Agent; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } };

export function useHuddleCall(input: {
  client: SpacesClient;
  orgId: string;
  getToken: TokenGetter;
  websocketApiUrl: string;
  spaceId: string;
  agent: Agent;
  briefing: string;
  keyterms?: readonly string[];
  voice?: string;
  /** A call with the manager: the agents it asks and hands work to. */
  team?: readonly HuddleTeamMember[];
  /** False for someone else's agent: it isn't woken when the call starts. */
  warm?: boolean;
  onEnded: (ended: HuddleEnded) => void;
  /** Something to tell the person in a line, such as the call reconnecting. */
  onNotice?: (text: string) => void;
}) {
  const { client, getToken, websocketApiUrl, spaceId, agent, briefing, keyterms, team } = input;
  const spaces = useMemo(() => huddleSpacesOf(client), [client]);
  const voice = isBuiltInVoice(input.voice) ? input.voice : DEFAULT_VOICE;
  const managed = !!team && team.length > 0;
  const instructions = useMemo(() => liveInstructions(agent.name, briefing, keyterms, managed), [agent.name, briefing, keyterms, managed]);
  const backendBriefing = useMemo(() => withNames(briefing, keyterms), [briefing, keyterms]);
  const onEndedRef = useRef(input.onEnded);
  const onNoticeRef = useRef(input.onNotice);
  useEffect(() => {
    onEndedRef.current = input.onEnded;
    onNoticeRef.current = input.onNotice;
  });

  const transcriptRef = useRef(new LiveTranscript());
  const [lines, setLines] = useState<HuddleLine[]>([]);
  const linesRef = useRef<HuddleLine[]>([]);
  const endedRef = useRef(false);
  const [step, setStep] = useState<HuddleStep>('mic');
  const [started, setStarted] = useState(false);
  const [connected, setConnected] = useState(false);
  const [reconnecting, setReconnecting] = useState(false);
  const [muted, setMuted] = useState(false);
  const mutedRef = useRef(false);
  const [elapsed, setElapsed] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  const [working, setWorking] = useState(0);
  const levelRef = useRef(0);

  const connRef = useRef<LiveConnection | null>(null);
  const genRef = useRef(0);
  const runRef = useRef(0);
  const baseMsRef = useRef(0);
  const triesRef = useRef(0);
  const heardToMsRef = useRef(0);
  const timelineMsRef = useRef(0);
  const lastHeardRef = useRef(0);
  const lastSaidRef = useRef(0);
  const openedRef = useRef(false);
  const heldRef = useRef<Array<{ kind: 'thinking' | 'commentary'; content: string }>>([]);
  const queueRef = useRef<Promise<void>>(Promise.resolve());
  const turnsRef = useRef(new Map<string, AbortController>());
  const activeRef = useRef(new Map<string, { handover: { id: string; gen: number }; told: boolean }>());
  const answersRef = useRef<HuddleAnswer[]>([]);
  const doingSentRef = useRef(new Map<string, number>());
  const failedRef = useRef(false);

  // The work: the task list, what came off it, and the questions out.
  const [tasks, setTasks] = useState<HuddleLiveTask[]>([]);
  const tasksRef = useRef<HuddleLiveTask[]>([]);
  const [dropped, setDropped] = useState<HuddleDropped[]>([]);
  const droppedRef = useRef<HuddleDropped[]>([]);
  const byHandRef = useRef(0);
  const [notes, setNotes] = useState<HuddleNote[]>([]);
  const seenEventsRef = useRef(new Set<string>());
  const [checks, setChecks] = useState<HuddleCheckView[]>([]);
  const checksRef = useRef<Check[]>([]);
  const checkIdRef = useRef(0);
  const stoppedRef = useRef<string[]>([]);
  const [answered, setAnswered] = useState<HuddleAnswered[]>([]);
  const threadsRef = useRef(new Map<string, Promise<HuddleQuestionThread> | null>());

  const syncLines = useCallback(() => {
    const next = transcriptRef.current.lines;
    linesRef.current = next;
    setLines(next);
  }, []);

  /** Something for GPT-Live to know (thinking) or to say (commentary); held while the call is down. */
  const tell = useCallback((kind: 'thinking' | 'commentary', content: string, handover?: { id: string; gen: number }) => {
    if (endedRef.current) return;
    const current = handover !== undefined && handover.gen === genRef.current;
    const earlier = clip(`Before the connection dropped they asked for something; here is what came of it: ${content}`);
    const sent = connRef.current?.send({ type: `session.${kind}.append`, delegation_id: current ? handover.id : null, content: handover && !current ? earlier : clip(content) });
    if (!sent) heldRef.current.push({ kind, content: handover ? earlier : clip(content) });
  }, []);

  const agentFor = useCallback((id?: string): Agent => {
    const member = team?.find((m) => m.id === id) ?? team?.[0];
    return member ? { id: member.id, name: member.name } : agent;
  }, [team, agent]);

  const showChecks = useCallback((next: Check[]) => {
    checksRef.current = next;
    setChecks(next.map((c) => ({ id: c.id, question: c.question, askedAt: c.askedAt, ...(managed ? { agentName: c.agent.name } : {}), ...(c.doing ? { doing: c.doing } : {}) })));
  }, [managed]);

  const onAnswer = useCallback((a: HuddleAnswer) => {
    if (endedRef.current) return;
    // Known to the voice at once and kept in the transcript (2026-12-03); said out loud at the next pause.
    transcriptRef.current.addAnswer(answerLine(a).text, timelineMsRef.current);
    syncLines();
    tell('thinking', a.state === 'failed'
      ? `${a.from ?? 'The full agent'} couldn't check "${a.question}": ${a.text}. It is no longer working on it. You'll be asked to tell them at a pause; if they ask before then, tell them.`
      : `${a.from ?? 'The full agent'} has answered "${a.question}": ${a.text}\nIt is no longer working on it. You'll be asked to tell them at a pause; if they ask before then, tell them this.`);
    answersRef.current.push(a);
  }, [syncLines, tell]);

  const ask = useCallback((question: string, askId?: string) => {
    if (endedRef.current) return;
    const who = agentFor(askId);
    // The talker can ask the same thing twice in a row; one check answers both (2026-11-25).
    if (checksRef.current.some((c) => c.agent.id === who.id && isEcho(question, c.question))) return;
    const check: Check = { id: `q${++checkIdRef.current}`, question, agent: who, askedAt: Date.now(), nudges: 0, stop: new AbortController() };
    showChecks([...checksRef.current, check]);
    const done = (state: 'answered' | 'failed', text: string) => {
      if (!checksRef.current.includes(check)) return;
      showChecks(checksRef.current.filter((c) => c !== check));
      if (endedRef.current) return;
      onAnswer({ id: check.id, question, state, text, ...(managed ? { from: who.name } : {}) });
      setAnswered((all) => [...all, { id: check.id, question, state, text, ...(managed ? { agentName: who.name } : {}) }]);
    };
    const signal = check.stop.signal;
    // One thread in the DM for the whole huddle, so one agent session (2026-11-25).
    const prior = threadsRef.current.get(who.id) ?? null;
    const posted = (async () => {
      const thread = (await prior?.catch(() => undefined)) ?? undefined;
      if (signal.aborted) throw new Error('Stopped');
      return postHuddleQuestion({ spaces, agent: who, question, lines: linesRef.current, ...(thread ? { thread } : {}) });
    })();
    const mine = posted.then((p) => p.thread, (err: unknown) => prior ?? Promise.reject(err));
    threadsRef.current.set(who.id, mine);
    mine.catch(() => {
      if (threadsRef.current.get(who.id) === mine) threadsRef.current.set(who.id, null);
    });
    void posted
      .then((p) => {
        check.posted = { thread: p.thread, messageId: p.messageId };
        if (signal.aborted) void stopHuddleQuestion({ spaces, agent: who, ...check.posted }).catch(() => {});
        return waitForHuddleAnswer({
          spaces, agent: who, thread: p.thread, after: p.offset, messageId: p.messageId, signal,
          onDoing: (doing) => {
            check.doing = doing;
            showChecks(checksRef.current);
            const now = Date.now();
            if (now - (doingSentRef.current.get(check.id) ?? 0) < DOING_EVERY_MS) return;
            doingSentRef.current.set(check.id, now);
            tell('thinking', `${managed ? who.name : 'The full agent'} is still checking "${question}" (${Math.round((now - check.askedAt) / 1000)}s so far); right now: ${doing}.`);
          },
        });
      })
      .then((answer) => done('answered', answer))
      .catch((err: unknown) => done('failed', err instanceof Error ? err.message : 'no answer'));
  }, [agentFor, showChecks, spaces, managed, onAnswer, tell]);

  const cancelCheck = useCallback((id: string): string | null => {
    const check = checksRef.current.find((c) => c.id === id);
    if (!check) return null;
    showChecks(checksRef.current.filter((c) => c !== check));
    check.stop.abort();
    stoppedRef.current.push(check.question);
    setAnswered((all) => [...all, { id, question: check.question, state: 'stopped', text: 'Stopped before it answered.', ...(managed ? { agentName: check.agent.name } : {}) }]);
    if (check.posted) void stopHuddleQuestion({ spaces, agent: check.agent, ...check.posted }).catch(() => {});
    return check.question;
  }, [showChecks, spaces, managed]);

  const writeTasks = useCallback((next: HuddleLiveTask[]) => {
    tasksRef.current = next;
    setTasks(next);
    // One asked for again is no longer dropped.
    const off = droppedRef.current.filter((d) => !next.some((t) => sameTask(t.title, d.title)));
    if (off.length === droppedRef.current.length) return;
    droppedRef.current = off;
    setDropped(off);
  }, []);

  const dropTask = useCallback((id: string) => {
    const task = tasksRef.current.find((t) => t.id === id);
    if (!task) return;
    writeTasks(tasksRef.current.filter((t) => t !== task));
    if (!task.title.trim()) return;
    droppedRef.current = [...droppedRef.current, { ...task, id: `d${++byHandRef.current}`, said: linesRef.current.filter((l) => l.who === 'you').length }];
    setDropped(droppedRef.current);
  }, [writeTasks]);

  const goodbyeRef = useRef(false);
  const hangUpRef = useRef<(error?: string) => void>(() => {});
  const onEndCall = useCallback(() => {
    if (goodbyeRef.current || endedRef.current) return;
    goodbyeRef.current = true;
    const at = Date.now();
    void (async () => {
      await waitUntil(() => lastSaidRef.current > at, GOODBYE_START_MS);
      await waitUntil(() => Date.now() - lastSaidRef.current >= GOODBYE_QUIET_MS, GOODBYE_MAX_MS - (Date.now() - at));
      hangUpRef.current();
    })();
  }, []);

  /** Something the talker did: once, however often it arrives. */
  const onToolEvent = useCallback((event: HuddleToolEvent) => {
    if (endedRef.current || seenEventsRef.current.has(event.id)) return;
    seenEventsRef.current.add(event.id);
    const note = (kind: HuddleNote['kind'], text: string) => setNotes((n) => [...n, { id: event.id, at: linesRef.current.length, kind, text }]);
    if (event.type === 'asked') return ask(event.question, event.agentId);
    if (event.type === 'lookup') return note('lookup', event.label);
    if (event.type === 'end_call') return onEndCall();
    if (event.type === 'cancelled') {
      const question = cancelCheck(event.questionId);
      if (question) note('stopped', `Stopped checking: ${question}`);
      return;
    }
    const before = tasksRef.current;
    const next = applyTaskEvent(before, event);
    if (event.type === 'task_removed') dropTask(event.taskId);
    else writeTasks(next);
    if (event.type === 'task_added') {
      if (next.length > before.length) note('added', `Added: ${event.task.title}`);
    } else {
      const task = before.find((t) => t.id === event.taskId);
      if (!task) return;
      if (event.type === 'task_removed') note('removed', `Removed: ${task.title}`);
      else note('edited', `Changed: ${next.find((t) => t.id === event.taskId)?.title ?? task.title}`);
    }
  }, [ask, cancelCheck, dropTask, writeTasks, onEndCall]);

  const turnState = useCallback((now: number): Pick<HuddleTurnRequest, 'tasks' | 'dropped' | 'stopped' | 'checks' | 'team'> => ({
    ...(team && team.length > 0 ? { team: [...team] } : {}),
    ...(named(tasksRef.current).length > 0 ? { tasks: named(tasksRef.current) } : {}),
    ...(droppedRef.current.length > 0 ? { dropped: droppedRef.current.slice(-TOLD_BACK).map(({ title, said }) => ({ title, said })) } : {}),
    ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
    ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}), ...(team?.length ? { agent: c.agent.name } : {}) })) } : {}),
  }), [team]);

  /** A handover: work out what was asked, do it, and send back what to say. One at a time. */
  const handOver = useCallback(async (id: string, offsetMs: number) => {
    if (endedRef.current) return;
    const handover = { id, gen: genRef.current };
    setWorking((n) => n + 1);
    const turnId = `live-${id}`;
    const stop = new AbortController();
    turnsRef.current.set(turnId, stop);
    const active = { handover, told: false };
    activeRef.current.set(turnId, active);
    const before = queueRef.current;
    let release = () => {};
    queueRef.current = new Promise((resolve) => {
      release = resolve;
    });
    try {
      await Promise.all([before, waitUntil(() => heardToMsRef.current >= offsetMs - 200 || endedRef.current, WORDS_WAIT_MS)]);
      if (endedRef.current) return;
      const { reply, events } = await huddleTurn(getToken, {
        agentName: agent.name, briefing: backendBriefing, turnId, backend: true,
        lines: transcriptRef.current.final(),
        where: { orgId: input.orgId, spaceId, agentId: agent.id },
        ...turnState(Date.now()),
      }, {
        client,
        signal: stop.signal,
        // What a tool did, told the moment it is done rather than after the turn puts it into words.
        onEvent: (event) => {
          onToolEvent(event);
          const line = quickResult(event, (who) => team?.find((m) => m.id === who)?.name);
          if (!line || endedRef.current) return;
          active.told = true;
          tell('commentary', line, handover);
        },
      });
      for (const event of events ?? []) onToolEvent(event);
      if (endedRef.current) return;
      const words = reply.trim();
      if (!active.told) tell('commentary', words || 'Done.', handover);
      else if (words) tell(asksSomething(words) ? 'commentary' : 'thinking', words, handover);
    } catch (err) {
      if (endedRef.current) return;
      const why = err instanceof Error ? err.message : 'it failed';
      tell('commentary', `That didn't work: ${why}. Say so in a few words; don't guess.`, handover);
      if (!failedRef.current) onNoticeRef.current?.(why);
      failedRef.current = true;
    } finally {
      release();
      activeRef.current.delete(turnId);
      turnsRef.current.delete(turnId);
      setWorking((n) => n - 1);
    }
  }, [getToken, agent, backendBriefing, client, input.orgId, spaceId, turnState, onToolEvent, tell, team]);
  const handOverRef = useRef(handOver);
  useEffect(() => {
    handOverRef.current = handOver;
  }, [handOver]);

  const reconnectRef = useRef<(why: string) => void>(() => {});

  const onEvent = useCallback((event: LiveServerEvent) => {
    if (endedRef.current) return;
    // On our own timeline, which goes on across a dropped connection.
    const at = (key: string) => (typeof event[key] === 'number' ? (event[key] as number) : 0) + baseMsRef.current;
    switch (event.type) {
      case 'session.started': {
        // The first call opens the standup (2026-12-03); one after a dropped connection goes on where it was.
        if (!openedRef.current) {
          openedRef.current = true;
          connRef.current?.send({ type: 'session.commentary.append', delegation_id: null, content: liveOpener() });
        }
        if (mutedRef.current) connRef.current?.send({ type: 'session.input_audio.mute' });
        setStarted(true);
        setConnected(true);
        setReconnecting(false);
        triesRef.current = 0;
        for (const held of heldRef.current.splice(0)) connRef.current?.send({ type: `session.${held.kind}.append`, delegation_id: null, content: held.content });
        return;
      }
      case 'session.input_transcript.delta':
      case 'session.output_transcript.delta': {
        const who = event.type === 'session.input_transcript.delta' ? 'you' : 'agent';
        const end = at('end_ms');
        timelineMsRef.current = Math.max(timelineMsRef.current, end);
        if (who === 'you') {
          heardToMsRef.current = Math.max(heardToMsRef.current, end);
          lastHeardRef.current = Date.now();
        }
        if (transcriptRef.current.add(who, String(event.delta ?? ''), at('start_ms'), end)) syncLines();
        return;
      }
      case 'session.delegation.created': {
        const delegation = event.delegation as { id?: string } | undefined;
        if (delegation?.id) void handOverRef.current(delegation.id, at('offset_ms'));
        return;
      }
      case 'session.closed': {
        const reason = String(event.reason ?? '');
        if (reason === 'connection_lost') return reconnectRef.current('the voice connection was lost');
        hangUpRef.current(reason === 'expired' ? 'The huddle reached its time limit.' : reason === 'content' ? 'A safety filter ended the huddle.' : undefined);
        return;
      }
      case 'error': {
        const error = event.error as { code?: string; message?: string } | undefined;
        console.warn(`[huddle] GPT-Live error ${error?.code ?? ''}: ${error?.message ?? ''}`);
        return;
      }
    }
  }, [syncLines]);

  /** Starts a call: the first, or again after a drop with the conversation so far. */
  const connect = useCallback(async (history?: ReturnType<typeof liveHistory>) => {
    const run = ++runRef.current;
    setStep('mic');
    setConnected(false);
    const gen = genRef.current;
    const mine = () => run === runRef.current && !endedRef.current;
    // The call the start screen made, if it is this one (2026-12-12, docs/huddles.md "Connecting");
    // a reconnect makes its own.
    const ahead = history ? null : takePrestarted(liveKey(agent.id, voice, instructions));
    const letAheadGo = () => void ahead?.then((c) => c?.close());
    let mic: Awaited<ReturnType<typeof getMic>>;
    try {
      mic = await getMic();
    } catch (err) {
      letAheadGo();
      throw err;
    }
    if (!mine()) {
      mic.getTracks().forEach((t) => t.stop());
      letAheadGo();
      return;
    }
    setStep('calling');
    let conn = ahead ? await ahead : null;
    if (conn) {
      if (mine()) setStep('joining');
      // Start only gets the mic: the call is up, and its empty sender takes it.
      await conn.useMic(mic);
      console.info(`[huddle] took the call made ahead, ${conn.sessionId}`);
    } else {
      const token = await getToken();
      conn = await connectLive({
        websocketApiUrl, token, instructions, voice, mic, ...(history ? { history } : {}),
        wanted: mine,
        mark: (s) => {
          if (!mine()) return;
          if (s === 'answer') setStep('joining');
          else setStep('starting');
        },
      });
    }
    if (!conn) return;
    if (!mine()) {
      conn.close();
      return;
    }
    if (conn.connected()) setStep('starting');
    connRef.current = conn;
    mic.getAudioTracks().forEach((t) => {
      t.enabled = !mutedRef.current;
    });
    conn.listen({
      onEvent: (e) => {
        if (gen === genRef.current) onEvent(e);
      },
      onLost: () => {
        if (gen === genRef.current && !endedRef.current) reconnectRef.current('the voice connection was lost');
      },
      onGatewayEnd: (reason: GatewayEndReason, final: boolean) => {
        if (gen !== genRef.current || endedRef.current) return;
        if (reason === 'credits') hangUpRef.current('You’re out of Rowboat credits, so the huddle ended. Add credits to keep going.');
        else if (reason === 'time_limit') hangUpRef.current('Huddles end at 30 minutes.');
        else if (reason === 'restart' || (reason === 'connection_lost' && final)) reconnectRef.current(reason === 'restart' ? 'Rowboat’s voice service is restarting' : 'Rowboat’s voice service lost the call');
      },
    });
  }, [getToken, websocketApiUrl, instructions, voice, onEvent, agent.id]);

  const reconnect = useCallback((why: string) => {
    if (endedRef.current) return;
    if (triesRef.current >= MAX_TRIES) {
      hangUpRef.current(`The huddle ended: ${why}.`);
      return;
    }
    const tries = ++triesRef.current;
    connRef.current?.close();
    connRef.current = null;
    genRef.current++;
    baseMsRef.current = timelineMsRef.current + NEW_CALL_GAP_MS;
    heardToMsRef.current = baseMsRef.current;
    setReconnecting(true);
    setConnected(false);
    console.info(`[huddle] GPT-Live reconnecting (try ${tries}): ${why}`);
    setTimeout(() => {
      if (endedRef.current) return;
      const history = liveHistory(transcriptRef.current.final(), callState(turnState(Date.now())));
      connect(history).catch((err: unknown) => {
        if (err instanceof MicDeniedError) hangUpRef.current('The huddle ended: the microphone was turned off.');
        else reconnectRef.current(err instanceof Error ? err.message : String(err));
      });
    }, RETRY_MS * tries);
  }, [connect, turnState]);
  useEffect(() => {
    reconnectRef.current = reconnect;
  }, [reconnect]);

  const hangUp = useCallback((error?: string) => {
    if (endedRef.current) return;
    endedRef.current = true;
    runRef.current++;
    for (const stop of turnsRef.current.values()) stop.abort();
    for (const c of checksRef.current) c.stop.abort();
    connRef.current?.close();
    connRef.current = null;
    setConnected(false);
    onEndedRef.current({ lines: transcriptRef.current.final(), tasks: named(tasksRef.current), dropped: droppedRef.current.map((d) => d.title), ...(error ? { error } : {}) });
  }, []);
  useEffect(() => {
    hangUpRef.current = hangUp;
  }, [hangUp]);

  // Starts once, when the call opens; hangs up when the screen goes.
  useEffect(() => {
    warmBrain(getToken);
    connect().catch((err: unknown) => {
      if (endedRef.current) return;
      endedRef.current = true;
      const why = err instanceof MicDeniedError ? err.message : err instanceof Error && /voice|credits|Rowboat/.test(err.message) ? err.message : gatewayErrorText(undefined);
      onEndedRef.current({ lines: [], tasks: [], dropped: [], error: why });
    });
    return () => {
      if (!endedRef.current) {
        endedRef.current = true;
        runRef.current++;
        for (const c of checksRef.current) c.stop.abort();
        connRef.current?.close();
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The agent is woken when the call starts (2026-12-07), so its machine starts during the hellos.
  useEffect(() => {
    if (threadsRef.current.size > 0 || input.warm === false) return;
    const woken = managed ? (team ?? []).filter((m) => m.mine).slice(0, MAX_WARM) : [agent];
    for (const who of woken) {
      const startedThread = warmHuddleAgent({ spaces, agent: { id: who.id, name: who.name } }).then((w) => w.thread);
      threadsRef.current.set(who.id, startedThread);
      startedThread.catch(() => {
        if (threadsRef.current.get(who.id) === startedThread) threadsRef.current.set(who.id, null);
      });
    }
    // Once per call.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Who is talking, from WebRTC's levels, and the orb's level.
  useEffect(() => {
    if (!started) return;
    let busy = false;
    const timer = setInterval(() => {
      const conn = connRef.current;
      if (!conn || busy) return;
      busy = true;
      void conn.levels().then(({ mic, voice: said }) => {
        busy = false;
        const now = Date.now();
        if (said >= VOICE_LOUD) lastSaidRef.current = now;
        const on = now - lastSaidRef.current < VOICE_GAP_MS;
        if (on !== speakingRef.current) {
          speakingRef.current = on;
          setSpeaking(on);
        }
        levelRef.current = Math.min(1, (on ? said : mutedRef.current ? 0 : mic) * 4);
      });
    }, LEVEL_MS);
    return () => clearInterval(timer);
  }, [started]);

  // At a pause, say an answer that came back; when a check runs long and the room is quiet, say it's still on it.
  useEffect(() => {
    if (!started) return;
    const timer = setInterval(() => {
      if (endedRef.current || !connRef.current?.connected()) return;
      const now = Date.now();
      const quiet = now - Math.max(lastHeardRef.current, lastSaidRef.current);
      if (answersRef.current.length > 0) {
        if (speakingRef.current || quiet < PAUSE_MS) return;
        for (const a of answersRef.current.splice(0)) {
          tell('commentary', a.state === 'failed'
            ? `${a.from ?? 'The full agent'} couldn't check "${a.question}": ${a.text}. Tell them in a sentence, unless you just did.`
            : `Answer from ${a.from ?? 'the full agent'} to "${a.question}": ${a.text}\nTell them the gist in a sentence or two, unless you just did.`);
        }
        return;
      }
      const check = checksRef.current[0];
      if (!check || speakingRef.current || quiet < NUDGE_QUIET_MS) return;
      if (!dueNudge(check.askedAt, check.nudges, now)) return;
      check.nudges++;
      tell('commentary', `${managed ? check.agent.name : 'The full agent'} is still checking "${check.question}" (${Math.round((now - check.askedAt) / 1000)}s so far)${check.doing ? `; right now: ${check.doing}` : ''}. Tell them in a few words that it's still on it.`);
    }, 250);
    return () => clearInterval(timer);
  }, [started, tell, managed]);

  // The list and what is out, as they stand, so it can answer "what's on the list?" without a handover.
  const stateTold = useRef('');
  useEffect(() => {
    if (!started) return;
    const timer = setTimeout(() => {
      const state = callState(turnState(Date.now())) || 'The task list is empty and no questions are out.';
      if (state === stateTold.current) return;
      stateTold.current = state;
      tell('thinking', `Call state now: ${state}`);
    }, STATE_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [started, tasks, dropped, checks, turnState, tell]);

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

  const toggleMute = useCallback(() => {
    const next = !mutedRef.current;
    mutedRef.current = next;
    setMuted(next);
    // The track carries silence while muted, and GPT-Live is told so it doesn't wait on it.
    connRef.current?.mic?.getAudioTracks().forEach((t) => {
      t.enabled = !next;
    });
    connRef.current?.send({ type: next ? 'session.input_audio.mute' : 'session.input_audio.unmute' });
  }, []);

  const stopCheck = useCallback((id: string) => {
    const question = cancelCheck(id);
    if (question) setNotes((n) => [...n, { id: `stop-${id}`, at: linesRef.current.length, kind: 'stopped', text: `You stopped: ${question}` }]);
  }, [cancelCheck]);

  const taskActions = useMemo(() => ({
    edit: (id: string, patch: Partial<HuddleLiveTask>) => writeTasks(tasksRef.current.map((t) => (t.id === id ? { ...t, ...patch } : t))),
    remove: dropTask,
    add: (title: string) => writeTasks([...tasksRef.current, { id: `m${++byHandRef.current}`, kind: 'pr', title, detail: '', quote: '', asked: true }]),
  }), [writeTasks, dropTask]);

  const status: HuddleStatus = !started || !connected ? 'starting' : speaking ? 'speaking' : working > 0 ? 'thinking' : 'listening';
  const left = Math.max(0, HUDDLE_MAX_MS - elapsed);
  const clock = `${String(Math.floor(left / 60000)).padStart(2, '0')}:${String(Math.floor(left / 1000) % 60).padStart(2, '0')}`;
  const getLevel = useCallback(() => levelRef.current, []);

  return {
    step, started, reconnecting, status, clock, muted,
    lines, notes, tasks, dropped, checks, answered,
    getLevel, toggleMute, hangUp: () => hangUp(), stopCheck, taskActions,
  };
}
