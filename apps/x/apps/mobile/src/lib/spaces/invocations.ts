import { useEffect, useMemo, useState } from 'react';
import type { Invocation, InvocationActivity } from '@rowboat/spaces-protocol';

import type { SpacesClient } from '@/lib/spaces/client';
import { keepList } from '@/lib/spaces/keep';

// Agent invocations on the phone (Harbor spec §8; mobile parity 2026-11-13):
// what the line under a message says an agent is doing. The screens seed a
// list from listInvocations, fold every `invocation_state` frame into it, and
// read it again on each resubscribe, since those frames are never replayed.
// The fold is the desktop's (renderer use-space-invocations.ts), kept here as
// state the screen owns rather than a module store.

const FINISHED: readonly Invocation['state'][] = ['done', 'failed', 'cancelled', 'refused'];

/** Fold invocations in, keeping whichever copy of each is newer: a slow snapshot must not undo a live frame. */
export function foldInvocations(prev: readonly Invocation[], incoming: readonly Invocation[]): Invocation[] {
  if (incoming.length === 0) return prev as Invocation[];
  const next = new Map(prev.map((i) => [i.id, i]));
  for (const invocation of incoming) {
    const old = next.get(invocation.id);
    const current = old && (FINISHED.includes(old.state) || old.updatedAt > invocation.updatedAt) ? old : invocation;
    if (current.state !== 'working' && current.state !== 'waiting') {
      const { activityHistory: _finished, ...rest } = current;
      next.set(current.id, rest);
      continue;
    }
    // History entries merge by Harbor's monotonic ids, so a late snapshot fills earlier lines without duplicating any.
    const entries = new Map([...(old?.activityHistory ?? []), ...(invocation.activityHistory ?? [])].map((e) => [e.id, e]));
    next.set(current.id, { ...current, activityHistory: [...entries.values()].sort((a, b) => a.id.localeCompare(b.id)) });
  }
  // Harbor's list on every (re)subscribe is mostly what is here already: kept as it is, no row redraws (2026-12-14).
  return keepList(prev, [...next.values()]);
}

/** The live frame as an invocation: its one new activity line rides as a one-entry history. */
export function frameInvocation(frame: { invocation: Invocation; activityEntry?: InvocationActivity }): Invocation {
  return { ...frame.invocation, ...(frame.activityEntry ? { activityHistory: [frame.activityEntry] } : {}) };
}

/** A space's invocations grouped by the message that invoked them, for the rows' lines. */
export function invocationsByMessage(list: readonly Invocation[]): ReadonlyMap<string, Invocation[]> {
  const out = new Map<string, Invocation[]>();
  for (const invocation of list) {
    const group = out.get(invocation.trigger.messageId) ?? [];
    group.push(invocation);
    out.set(invocation.trigger.messageId, group);
  }
  return out;
}

// --- At the end of a thread (2026-12-07, desktop #1518; phone #1518 parity) ---------
// The agent at work has one row at the end of the thread, where its reply will
// land, with its activity in plain words. Under a message the phone says only
// what needs a person or went wrong: waiting, failed, refused.

/** The states a line under a message still shows. */
export const UNDER_MESSAGE: readonly Invocation['state'][] = ['waiting', 'failed', 'refused'];

const RANK: Partial<Record<Invocation['state'], number>> = { working: 0, pending: 1, queued: 2 };

/** Each agent at work in a thread, once: its working turn, else the turn it starts next. Folded follow-ups ride their turn. */
export function atWork(list: readonly Invocation[], threadRootId: string): Invocation[] {
  const byAgent = new Map<string, Invocation>();
  for (const invocation of list) {
    const rank = RANK[invocation.state];
    if (rank === undefined || invocation.steers || invocation.conversation.threadRootId !== threadRootId) continue;
    const held = byAgent.get(invocation.agentId);
    if (!held || rank < RANK[held.state]! || (rank === RANK[held.state] && invocation.createdAt < held.createdAt)) byAgent.set(invocation.agentId, invocation);
  }
  return [...byAgent.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** A connector's line as a sentence of its own: "is running tests" reads "Running tests". */
export function sentence(activity: string | undefined): string {
  const said = (activity ?? '').trim().replace(/^is\s+/, '');
  return said.charAt(0).toUpperCase() + said.slice(1);
}

/** The activity in plain words: a command reads "Running a command", a path its file name. The sheet keeps the detail. */
export function plainActivity(activity: string | undefined): string {
  let said = sentence(activity);
  const code = said.indexOf('`');
  if (code >= 0) {
    said = said.slice(0, code).replace(/[\s:·-]+$/, '');
    if (/^running$/i.test(said)) said = 'Running a command';
  }
  said = said.replace(/(?:[^\s/]*\/)+([^\s/]+)/g, '$1');
  return said || 'Working';
}

// --- Stop: whether an agent's connector declared it can stop ---------------------

// Cached a minute per agent, as on desktop: a local agent declares more
// seconds after it connects, so a stale "can't stop" must not stick.
const CAPABILITIES_TTL_MS = 60_000;
const canStop = new Map<string, { at: number; stop: boolean }>();
const loading = new Set<string>();

/** Which of these agents can be stopped mid-run. Unknown (still loading, or the fetch failed) reads as no. */
export function useAgentsCanStop(client: SpacesClient, org: string, agentIds: readonly string[]): ReadonlySet<string> {
  const [version, setVersion] = useState(0);
  const idsKey = agentIds.join('|');
  useEffect(() => {
    let alive = true;
    for (const id of agentIds) {
      const key = `${org}/${id}`;
      const cached = canStop.get(key);
      if (loading.has(key) || (cached && Date.now() - cached.at < CAPABILITIES_TTL_MS)) continue;
      loading.add(key);
      client
        .getAgentCapabilities(id)
        .then(({ capabilities }) => {
          canStop.set(key, { at: Date.now(), stop: capabilities.stop === true });
          if (alive) setVersion((v) => v + 1);
        })
        .catch(() => {})
        .finally(() => loading.delete(key));
    }
    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps -- idsKey stands for agentIds
  }, [client, org, idsKey]);
  return useMemo(
    () => new Set(agentIds.filter((id) => canStop.get(`${org}/${id}`)?.stop === true)),
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version marks a capability landing
    [org, idsKey, version],
  );
}
