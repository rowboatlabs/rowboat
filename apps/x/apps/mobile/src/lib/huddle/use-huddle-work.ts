import { useCallback, useEffect, useRef, useState, type MutableRefObject } from 'react';
import type { HuddleLine, HuddleTeamMember, HuddleToolEvent, HuddleTurnRequest } from '@x/shared/dist/huddle.js';
import type { HuddleThread } from '@x/spaces-client/dist/huddle-thread.js';
import { postHuddleQuestion, stopHuddleQuestion, waitForHuddleAnswer, type HuddleQuestionThread } from '@x/spaces-client/dist/huddle-ask.js';
import type { HuddleAnswer } from '@x/spaces-client/dist/huddle-live-tasks.js';
import type { HuddleSpaces } from '@x/spaces-client/dist/huddle-spaces.js';
import { isEcho } from '@x/spaces-client/dist/huddle-voice.js';

import type { StartedItem } from './started';

// A huddle's work on the phone: the questions out with the agents, what the call did in the Space and
// what it started, whichever voice the call is on. Out of use-huddle-call.ts on 2026-12-22 (#1798) so a
// group's call (use-huddle-group-call.ts) shares it, as the desktop's GPT-Live and own-voice calls share
// hooks/use-huddle-work.ts. The rules for each are spaces-client's.

// What the talker is told it must not bring back: the latest few.
const TOLD_BACK = 10;

export type HuddleNote = { id: string; at: number; kind: 'lookup' | 'did' | 'stopped'; text: string };
export type HuddleCheckView = { id: string; question: string; askedAt: number; doing?: string; agentName?: string };
export type HuddleAnswered = { id: string; question: string; state: 'answered' | 'failed' | 'stopped'; text: string; agentName?: string };

type Agent = { id: string; name: string };
export type HuddleCheck = { id: string; question: string; agent: Agent; askedAt: number; nudges: number; doing?: string; stop: AbortController; posted?: { thread: HuddleQuestionThread; messageId: string } };

export function useHuddleWork(input: {
  spaces: HuddleSpaces;
  spaceId: string;
  /** The huddle's card (2026-12-23, Gagan: everything "under a single huddle card"): questions reply under it. */
  card?: HuddleThread;
  agent: Agent;
  /** The manager's team, or a group's agents: questions go to the agent each names. */
  team?: readonly HuddleTeamMember[];
  /** A group (2026-12-22, #1798): the agent they last talked to, who gets a question that names no one. */
  focus?: string;
  linesRef: MutableRefObject<HuddleLine[]>;
  endedRef: MutableRefObject<boolean>;
  /** An answer came back from an agent. */
  onAnswer: (answer: HuddleAnswer) => void;
  /** An agent says what it is doing on a question. */
  onDoing?: (check: HuddleCheck, doing: string) => void;
  /** They said yes to ending the call. */
  onEndCall: () => void;
}) {
  const { spaces, spaceId, agent, team, linesRef, endedRef } = input;
  const managed = !!team && team.length > 0;
  const handlersRef = useRef(input);
  const focusRef = useRef(input.focus);
  useEffect(() => {
    handlersRef.current = input;
    focusRef.current = input.focus;
  });

  // What was done is told back each turn, so a request handed over twice is done once (2026-12-19).
  const doneRef = useRef<NonNullable<HuddleTurnRequest['done']>>([]);
  // 2026-12-20 (Gagan): the call lists what it started, read-only; the tasks and threads are real already.
  const [items, setItems] = useState<StartedItem[]>([]);
  const itemsRef = useRef<StartedItem[]>([]);
  const [notes, setNotes] = useState<HuddleNote[]>([]);
  const seenEventsRef = useRef(new Set<string>());
  const [checks, setChecks] = useState<HuddleCheckView[]>([]);
  const checksRef = useRef<HuddleCheck[]>([]);
  const checkIdRef = useRef(0);
  const stoppedRef = useRef<string[]>([]);
  const [answered, setAnswered] = useState<HuddleAnswered[]>([]);
  const threadsRef = useRef(new Map<string, Promise<HuddleQuestionThread> | null>());

  const agentFor = useCallback((id?: string, name?: string): Agent => {
    const member = team?.find((m) => m.id === id) ?? team?.find((m) => m.id === focusRef.current) ?? team?.[0];
    if (member) return { id: member.id, name: member.name };
    // Another agent in the Space, named in a call with one agent (2026-12-20).
    return id && name ? { id, name } : agent;
  }, [team, agent]);

  const showChecks = useCallback((next: HuddleCheck[]) => {
    checksRef.current = next;
    setChecks(next.map((c) => ({ id: c.id, question: c.question, askedAt: c.askedAt, ...(managed ? { agentName: c.agent.name } : {}), ...(c.doing ? { doing: c.doing } : {}) })));
  }, [managed]);

  const ask = useCallback((question: string, askId?: string, askName?: string) => {
    if (endedRef.current) return;
    const who = agentFor(askId, askName);
    // The talker can ask the same thing twice in a row; one check answers both (2026-11-25).
    if (checksRef.current.some((c) => c.agent.id === who.id && isEcho(question, c.question))) return;
    const check: HuddleCheck = { id: `q${++checkIdRef.current}`, question, agent: who, askedAt: Date.now(), nudges: 0, stop: new AbortController() };
    showChecks([...checksRef.current, check]);
    const done = (state: 'answered' | 'failed', text: string) => {
      if (!checksRef.current.includes(check)) return;
      showChecks(checksRef.current.filter((c) => c !== check));
      if (endedRef.current) return;
      handlersRef.current.onAnswer({ id: check.id, question, state, text, ...(managed ? { from: who.name } : {}) });
      setAnswered((all) => [...all, { id: check.id, question, state, text, ...(managed ? { agentName: who.name } : {}) }]);
    };
    const signal = check.stop.signal;
    // One thread for the whole huddle, so one agent session (2026-11-25): in the call's Space, the same
    // thread for every agent asked (2026-12-20).
    const card = input.card;
    const prior = card
      ? card.root().then((rootMessageId) => ({ spaceId: card.spaceId, rootMessageId }))
      : threadsRef.current.get('') ?? null;
    const posted = (async () => {
      const thread = (await prior?.catch(() => undefined)) ?? undefined;
      if (signal.aborted) throw new Error('Stopped');
      return postHuddleQuestion({ spaces, agent: who, question, lines: linesRef.current, spaceId, ...(thread ? { thread } : {}) });
    })();
    const mine = posted.then((p) => p.thread, (err: unknown) => prior ?? Promise.reject(err));
    threadsRef.current.set('', mine);
    mine.catch(() => {
      if (threadsRef.current.get('') === mine) threadsRef.current.set('', null);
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
            handlersRef.current.onDoing?.(check, doing);
          },
        });
      })
      .then((answer) => done('answered', answer))
      .catch((err: unknown) => done('failed', err instanceof Error ? err.message : 'no answer'));
  }, [agentFor, showChecks, spaces, spaceId, managed, linesRef, endedRef]);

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

  /** Something the talker did: once, however often it arrives. */
  const onToolEvent = useCallback((event: HuddleToolEvent) => {
    if (endedRef.current || seenEventsRef.current.has(event.id)) return;
    seenEventsRef.current.add(event.id);
    const note = (kind: HuddleNote['kind'], text: string) => setNotes((n) => [...n, { id: event.id, at: linesRef.current.length, kind, text }]);
    if (event.type === 'asked') return ask(event.question, event.agentId, event.agentName);
    if (event.type === 'lookup') return note('lookup', event.label);
    if (event.type === 'did') {
      doneRef.current.push({ tool: event.tool, label: event.label, quote: event.quote });
      const { item } = event;
      if (item) {
        itemsRef.current = [...itemsRef.current, { ...item, id: event.id }];
        setItems(itemsRef.current);
      }
      return note('did', event.label);
    }
    if (event.type === 'end_call') return handlersRef.current.onEndCall();
    // The phone's call has no whiteboard (2026-12-24), so nothing is drawn from it.
    if (event.type === 'draw') return;
    const question = cancelCheck(event.questionId);
    if (question) note('stopped', `Stopped checking: ${question}`);
  }, [ask, cancelCheck, linesRef, endedRef]);

  /** What was done, the questions out and those stopped, and in a group who they last talked to, as a turn is told them. */
  const turnState = useCallback((now: number): Pick<HuddleTurnRequest, 'done' | 'stopped' | 'checks' | 'team' | 'focus'> => ({
    ...(doneRef.current.length > 0 ? { done: doneRef.current.slice(-TOLD_BACK) } : {}),
    ...(team && team.length > 0 ? { team: [...team] } : {}),
    ...(focusRef.current && team?.some((m) => m.id === focusRef.current) ? { focus: focusRef.current } : {}),
    ...(stoppedRef.current.length > 0 ? { stopped: stoppedRef.current.slice(-TOLD_BACK) } : {}),
    ...(checksRef.current.length > 0 ? { checks: checksRef.current.map((c) => ({ id: c.id, question: c.question, seconds: Math.round((now - c.askedAt) / 1000), ...(c.doing ? { doing: c.doing } : {}), ...(team?.length ? { agent: c.agent.name } : {}) })) } : {}),
  }), [team]);

  const stopCheck = useCallback((id: string) => {
    const question = cancelCheck(id);
    if (question) setNotes((n) => [...n, { id: `stop-${id}`, at: linesRef.current.length, kind: 'stopped', text: `You stopped: ${question}` }]);
  }, [cancelCheck, linesRef]);

  /** The call is over: nothing out is waited on. */
  const stopAll = useCallback(() => {
    for (const c of checksRef.current) c.stop.abort();
  }, []);

  return { items, itemsRef, notes, checks, checksRef, answered, onToolEvent, turnState, stopCheck, stopAll };
}
