import { useEffect, useMemo, useState } from 'react';
import type { Invocation, InvocationOption } from '@rowboat/spaces-protocol';

import type { SpacesClient } from '@/lib/spaces/client';

// An agent's options on the phone (2026-12-10, desktop #1507's phone
// follow-up #1508; Harbor spec §8 Invocation options). The options a
// connector declares open from a caret beside the agent's name: on the
// "Replying to" line, or on its chip when the draft mentions it. Picks belong
// to one message. A message with no picks runs on the thread's last settings,
// else the owner's defaults (Harbor since #1506), so the sheet shows those
// usual settings, and a pick equal to them is no pick.

export type OptionValues = Record<string, string | boolean>;
export type Offer = { options: InvocationOption[]; defaults: OptionValues };

/** The values that still fit what the connector declares (Harbor's applicableDefaults). */
export function fitting(options: readonly InvocationOption[], values: OptionValues): OptionValues {
  const out: OptionValues = {};
  for (const option of options) {
    const value = values[option.key];
    if (value === undefined) continue;
    if (option.type === 'toggle' ? typeof value === 'boolean' : typeof value === 'string' && option.choices.some((c) => c.id === value)) out[option.key] = value;
  }
  return out;
}

/** What the agent's latest turn in this thread ran with, which Harbor carries into the next. */
export function lastUsed(invocations: readonly Invocation[], agentId: string, threadRootId: string): OptionValues {
  const latest = invocations
    .filter((i) => i.agentId === agentId && i.conversation.threadRootId === threadRootId && i.options && !i.steers)
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
  return latest?.options ?? {};
}

/** The settings the next message runs on with no picks: the thread's last, over the owner's defaults. */
export function usualSettings(offer: Offer, last: OptionValues): OptionValues {
  return { ...fitting(offer.options, offer.defaults), ...fitting(offer.options, last) };
}

/** A change to one option: a value equal to the usual setting is no pick. */
export function withPick(picked: OptionValues, usual: OptionValues, key: string, value: string | boolean): OptionValues {
  const next = { ...picked };
  if (usual[key] === value) delete next[key];
  else next[key] = value;
  return next;
}

/** "Style: Shout", "Fast: on". */
export function describePick(option: InvocationOption, value: string | boolean): string {
  if (option.type === 'toggle') return `${option.label}: ${value ? 'on' : 'off'}`;
  return `${option.label}: ${option.choices.find((c) => c.id === value)?.label ?? String(value)}`;
}

/** The member ids a draft mentions with tokens. */
export function mentionedIds(draft: string): string[] {
  return [...new Set([...draft.matchAll(/\]\(#member:([^)\s]+)\)/g)].map((m) => m[1]!))];
}

/** Only the picks for agents this message reaches, and only those with something picked: Harbor's `agentOptions`. */
export function agentOptionsFor(picks: Record<string, OptionValues>, reached: readonly string[]): Record<string, OptionValues> | undefined {
  const out: Record<string, OptionValues> = {};
  for (const id of reached) if (picks[id] && Object.keys(picks[id]).length > 0) out[id] = picks[id];
  return Object.keys(out).length > 0 ? out : undefined;
}

// Cached a minute per agent, as on desktop: a local agent declares its options when it connects.
const TTL_MS = 60_000;
const offers = new Map<string, { at: number; offer: Offer }>();
const loading = new Set<string>();

/** The options each of these agents offers, for those whose connector declares any. */
export function useAgentOffers(client: SpacesClient, org: string, agentIds: readonly string[]): ReadonlyMap<string, Offer> {
  const [version, setVersion] = useState(0);
  const idsKey = agentIds.join('|');
  useEffect(() => {
    let alive = true;
    for (const id of agentIds) {
      const key = `${org}/${id}`;
      const cached = offers.get(key);
      if (loading.has(key) || (cached && Date.now() - cached.at < TTL_MS)) continue;
      loading.add(key);
      client
        .getAgentCapabilities(id)
        .then(({ capabilities, defaults }) => {
          offers.set(key, { at: Date.now(), offer: { options: capabilities.options, defaults } });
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
  return useMemo(() => {
    const out = new Map<string, Offer>();
    for (const id of agentIds) {
      const offer = offers.get(`${org}/${id}`)?.offer;
      if (offer && offer.options.length > 0) out.set(id, offer);
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- version marks an offer landing
  }, [org, idsKey, version]);
}
