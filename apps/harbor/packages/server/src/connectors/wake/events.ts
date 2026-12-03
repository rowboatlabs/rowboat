import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { MCP_EVENTS_CONNECTION, type Invocation, type Member } from '@rowboat/spaces-protocol';
import { HarborError } from '../../errors.js';
import type { Store, StoredEventSubscription } from '../../store.js';
import { postJson, signedHeaders, validSigningSecret, WakeError } from './http.js';

// ChatGPT's side of waking (2026-12-03, chat apps as agents): OpenAI's MCP
// Events (developers.openai.com/plugins/build/mcp-events, a draft of the MCP
// events extension). A ChatGPT Work task subscribes to the agent's one event
// through the agent's own MCP address; Harbor proves the callback answers,
// keeps it, and POSTs a signed event there whenever the agent is asked for
// something. The event carries no instructions: the run reads its work with
// list_my_invocations, so what reaches ChatGPT as a request is what a member
// wrote, through the same tools every agent uses.

export const INVOCATION_EVENT = 'invocation.created';
/** How long a subscription lasts before ChatGPT must renew it. */
const LIFETIME_MS = 7 * 24 * 60 * 60 * 1000;
/** OpenAI names -32015; the draft has since renumbered it, so it lives here only. */
export const CALLBACK_ENDPOINT_ERROR = -32015;

export class CallbackEndpointError extends Error {
  constructor(message: string, readonly reason: 'challenge_failed' | 'timeout' | 'unreachable' | 'invalid_url') {
    super(message);
  }
}

export interface AgentEventsDeps {
  store: Store;
  now(): string;
  seal(secret: string, agentId: string): string;
  unseal(sealed: string, agentId: string): string;
}

/** The catalogue an agent's MCP address lists: one event, for ChatGPT's agents only. */
export function listEvents(agent: Member): { events: unknown[] } {
  if (agent.agentConnection !== MCP_EVENTS_CONNECTION) return { events: [] };
  return {
    events: [
      {
        name: INVOCATION_EVENT,
        description:
          `Someone in Rowboat asked ${agent.displayName} to do something: mentioned it in a thread or handed it a task. ` +
          'Subscribe to work on every request. On each event, call list_my_invocations with the Rowboat tools, ' +
          'claim each one with update_invocation (working), do the work, reply in its thread with post_message, ' +
          'then set it done.',
        delivery: ['webhook'],
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        payloadSchema: {
          type: 'object',
          properties: {
            invocationId: { type: 'string', description: 'Pass to update_invocation.' },
            space: { type: 'string', description: 'The space or direct message it was asked in.' },
            from: { type: 'string', description: 'The member id of who asked.' },
            url: { type: 'string', description: 'The thread in Rowboat.' },
          },
          required: ['invocationId', 'url'],
        },
      },
    ],
  };
}

interface SubscribeParams {
  name?: unknown;
  arguments?: unknown;
  delivery?: { mode?: unknown; url?: unknown; secret?: unknown };
}

function subscriptionId(agentId: string, url: string, name: string, args: Record<string, unknown>): string {
  const canonical = JSON.stringify(Object.keys(args).sort().map((k) => [k, args[k]]));
  return `sub_${createHash('sha256').update([agentId, url, name, canonical].join('\n')).digest('hex').slice(0, 32)}`;
}

function parse(agent: Member, params: SubscribeParams, needSecret: boolean): { name: string; url: string; secret?: string; args: Record<string, unknown> } {
  if (agent.agentConnection !== MCP_EVENTS_CONNECTION) throw new HarborError('invalid_request', `${agent.displayName} publishes no events`);
  if (params.name !== INVOCATION_EVENT) throw new HarborError('invalid_request', `no event named ${String(params.name)}`);
  const args = params.arguments === undefined || params.arguments === null ? {} : params.arguments;
  if (typeof args !== 'object' || Array.isArray(args) || Object.keys(args).length > 0) throw new HarborError('invalid_request', `${INVOCATION_EVENT} takes no arguments`);
  const delivery = params.delivery;
  if (!delivery || delivery.mode !== 'webhook' || typeof delivery.url !== 'string') throw new HarborError('invalid_request', 'delivery must be a webhook with a url');
  if (needSecret && !validSigningSecret(delivery.secret)) throw new HarborError('invalid_request', 'delivery.secret must be whsec_ and base64 of 24 to 64 bytes');
  return { name: params.name, url: delivery.url, args: args as Record<string, unknown>, ...(needSecret ? { secret: delivery.secret as string } : {}) };
}

export async function subscribe(deps: AgentEventsDeps, agent: Member, params: SubscribeParams): Promise<{ id: string; refreshBefore: string; cursor: null; truncated: false }> {
  const { name, url, secret, args } = parse(agent, params, true);
  const id = subscriptionId(agent.id, url, name, args);
  await verifyCallback(url, secret!, id);
  const refreshBefore = new Date(Date.parse(deps.now()) + LIFETIME_MS).toISOString();
  await deps.store.putEventSubscription({ id, agentId: agent.id, event: name, url, arguments: args, refreshBefore, sealed: deps.seal(secret!, sealScope(agent.id, id)), updatedAt: deps.now() });
  return { id, refreshBefore, cursor: null, truncated: false };
}

export async function unsubscribe(deps: AgentEventsDeps, agent: Member, params: SubscribeParams): Promise<Record<string, never>> {
  const { name, url, args } = parse(agent, params, false);
  await deps.store.deleteEventSubscription(agent.id, subscriptionId(agent.id, url, name, args));
  return {};
}

/** The callback proves it is the subscriber's before anything real is sent: it echoes a single-use challenge. */
async function verifyCallback(url: string, secret: string, subscriptionId: string): Promise<void> {
  const challenge = randomBytes(24).toString('base64url');
  const body = JSON.stringify({ type: 'verification', challenge });
  let text: string;
  try {
    ({ text } = await postJson(url, body, { ...signedHeaders(secret, body), 'x-mcp-subscription-id': subscriptionId }));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new CallbackEndpointError(message, /timeout|aborted/i.test(message) ? 'timeout' : err instanceof WakeError && err.gone ? 'invalid_url' : 'unreachable');
  }
  let echoed: unknown;
  try {
    echoed = (JSON.parse(text) as { challenge?: unknown }).challenge;
  } catch {
    echoed = undefined;
  }
  const ok = typeof echoed === 'string' && echoed.length === challenge.length && timingSafeEqual(Buffer.from(echoed), Buffer.from(challenge));
  if (!ok) throw new CallbackEndpointError('The callback did not echo the challenge.', 'challenge_failed');
}

/** Wake every live subscriber of the agent for one invocation; drops one the receiver says is gone. True when any took it. */
export async function deliverInvocation(deps: AgentEventsDeps, agentId: string, invocation: Invocation, threadUrl: string, log: (m: string) => void): Promise<boolean> {
  const subs = (await deps.store.listEventSubscriptions(agentId)).filter((s) => s.event === INVOCATION_EVENT);
  let delivered = false;
  for (const sub of subs) {
    if (Date.parse(sub.refreshBefore) < Date.parse(deps.now())) {
      await deps.store.deleteEventSubscription(agentId, sub.id);
      continue;
    }
    const body = JSON.stringify({
      eventId: invocation.id,
      name: INVOCATION_EVENT,
      timestamp: deps.now(),
      data: { invocationId: invocation.id, space: invocation.where.spaceName, from: invocation.trigger.authorId, url: threadUrl },
      cursor: null,
    });
    try {
      // The event's id is the invocation's: a retry is the same event, which the receiver deduplicates.
      await postJson(sub.url, body, { ...signedHeaders(secretOf(deps, sub), body, invocation.id), 'x-mcp-subscription-id': sub.id });
      delivered = true;
    } catch (err) {
      if (err instanceof WakeError && err.gone) await deps.store.deleteEventSubscription(agentId, sub.id);
      log(`event to ${new URL(sub.url).host} failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }
  return delivered;
}

export async function hasSubscribers(deps: AgentEventsDeps, agentId: string): Promise<boolean> {
  const now = Date.parse(deps.now());
  return (await deps.store.listEventSubscriptions(agentId)).some((s) => Date.parse(s.refreshBefore) >= now);
}

const sealScope = (agentId: string, subscriptionId: string) => `${agentId}#event:${subscriptionId}`;
const secretOf = (deps: AgentEventsDeps, sub: StoredEventSubscription) => deps.unseal(sub.sealed, sealScope(sub.agentId, sub.id));
