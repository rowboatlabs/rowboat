import { messageUrl, type Invocation } from '@rowboat/spaces-protocol';
import { HarborError } from '../../errors.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';
import { postJson, unsafeAddress, WakeError } from './http.js';

// The wake connector (2026-12-09, Grok Bot as an agent): for an agent that
// runs on its vendor's cloud and reaches Spaces only through its MCP address,
// Harbor's whole job is to say "you have work". A Grok Bot routine's webhook
// trigger gives its owner a URL and a key; Harbor POSTs there, and the run
// reads its invocations, claims each (working), replies in the thread and
// reports done, through the tools.
//
// A wake can be lost (a routine hits its hourly cap) and a run can forget to
// report. Harbor keeps the thread moving: work no run claims fails after
// PICKUP_MS, and work whose run went quiet fails after QUIET_MS, each with a
// line that says why, so the thread's queue goes on.

const PICKUP_MS = 20 * 60 * 1000;
const QUIET_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
/** Each pending invocation is woken this many times at most (once, then on two later ticks). */
const MAX_WAKES = 3;

export function threadLink(env: ConnectorEnv, invocation: Invocation): string {
  return messageUrl(env.service.org.address, invocation.conversation.spaceId, invocation.conversation.threadRootId);
}

/** The credential: the address to POST to, a space, and the key (like PostHog's self-hosted form). */
export function parseWebhookCredential(secret: string): { url: string; token: string } {
  const [url, token, ...rest] = secret.trim().split(/\s+/);
  if (!url || !token || rest.length > 0) throw new HarborError('invalid_request', 'paste the URL, a space, then the key');
  return { url, token };
}

/**
 * What a wake carries (2026-12-09): a pointer, never the request. Anyone with
 * the routine's key could send a webhook, so the routine's saved prompt tells
 * the run to read its work from Rowboat, never from the wake's text.
 */
export function wakeText(env: ConnectorEnv, invocation: Invocation): string {
  return `Rowboat: ${env.agent.displayName} has new work (invocation ${invocation.id}) in ${invocation.where.spaceName}: ${threadLink(env, invocation)}. ` +
    'Read it with list_my_invocations on the Rowboat connector.';
}

/**
 * What its owner sees of the saved credential (2026-12-15, Harshvardhan: the
 * key's last characters said nothing): the webhook URL's host, which fits the
 * hint's 16 characters, or its end when it doesn't.
 */
export function webhookHint(secret: string): string {
  try {
    const host = new URL(parseWebhookCredential(secret).url).host;
    return host.length <= 16 ? host : `…${host.slice(-15)}`;
  } catch {
    return '…';
  }
}

/**
 * The words a person reads after "Grok Bot couldn't finish:" (2026-12-15,
 * Harshvardhan: "errors read like logs"): what went wrong and what to do
 * next, never a status code or a URL.
 */
export const WAKE_WORDS = {
  notSetUp: 'it isn’t set up yet. Its owner can add the Grok webhook URL and key on its page in Agents.',
  refused: 'Grok rejected the webhook key. Its owner can paste the key again on its page in Agents.',
  gone: 'the Grok webhook URL doesn’t work. Its owner can copy it again from the Grok routine and paste it on its page in Agents.',
  unreachable: 'Grok’s webhook didn’t answer. Try again in a minute; if it keeps happening, check the webhook URL on its page.',
  unclaimed: 'the Grok routine didn’t pick this up. Check that the routine has the Rowboat prompt and its Rowboat connector is on.',
  quiet: 'Grok stopped reporting on this without finishing.',
} as const;

/** A wake failure in a person's words, for errors that reach the thread or the agent's page. */
function wakeWords(err: unknown): string {
  if (err instanceof WakeError) return err.refused ? WAKE_WORDS.refused : err.gone ? WAKE_WORDS.gone : WAKE_WORDS.unreachable;
  return WAKE_WORDS.unreachable;
}

export function webhookPlatform(opts: { tickMs?: number } = {}): ConnectorPlatform {
  return {
    async verify(secret) {
      const { url } = parseWebhookCredential(secret);
      const problem = await unsafeAddress(url);
      if (problem) throw new HarborError('invalid_request', `The webhook URL ${problem}.`);
    },
    hint: webhookHint,
    // Send test (2026-12-15): a wake that names no work, so the routine runs, finds nothing and stops.
    async test(env) {
      let secret: string;
      try {
        secret = await env.credential();
      } catch {
        throw new HarborError('invalid_request', 'Add the Grok webhook URL and key first.');
      }
      const { url, token } = parseWebhookCredential(secret);
      try {
        await postJson(url, { text: `Rowboat: a test from ${env.agent.displayName}'s setup. There is no work; check list_my_invocations and stop.`, test: true }, { authorization: `Bearer ${token}` });
      } catch (err) {
        if (err instanceof WakeError && err.refused) await env.rejectCredential(err.message).catch(() => false);
        throw new HarborError('invalid_request', capitalised(wakeWords(err)));
      }
    },
    start: (env) => startWaking(env, opts),
  };
}

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

function startWaking(env: ConnectorEnv, opts: { tickMs?: number }): RunningConnector {
  const wakes = new Map<string, number>();
  let stopped = false;
  let running: Promise<void> | undefined;

  const fail = (invocation: Invocation, words: string) =>
    env.service.failPendingInvocation(env.ctx, invocation.id, words).catch(() => undefined);

  const wakeOne = async (invocation: Invocation): Promise<void> => {
    const count = wakes.get(invocation.id) ?? 0;
    if (count >= MAX_WAKES) return;
    wakes.set(invocation.id, count + 1);
    let secret: string;
    try {
      secret = await env.credential();
    } catch {
      // Not set up (2026-12-15, Harshvardhan: it said "starting" for twenty minutes): say so at once.
      await fail(invocation, WAKE_WORDS.notSetUp);
      return;
    }
    try {
      const { url, token } = parseWebhookCredential(secret);
      await postJson(url, { text: wakeText(env, invocation), invocationId: invocation.id, url: threadLink(env, invocation) }, { authorization: `Bearer ${token}` });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      env.log(`wake failed: ${message}`);
      if (err instanceof WakeError && (err.refused || err.gone)) {
        if (err.refused) await env.rejectCredential(message).catch(() => false);
        await fail(invocation, wakeWords(err));
      }
    }
  };

  const sweep = async (): Promise<void> => {
    let invocations: Invocation[];
    try {
      invocations = await env.service.listAgentInvocations(env.ctx);
    } catch (err) {
      env.log('could not list invocations', err instanceof Error ? err.message : err);
      return;
    }
    const now = Date.parse(env.service.now());
    const live = new Set(invocations.map((i) => i.id));
    for (const id of wakes.keys()) if (!live.has(id)) wakes.delete(id);
    for (const invocation of invocations) {
      if (stopped) return;
      if (invocation.state === 'pending') {
        if (now - Date.parse(invocation.createdAt) > PICKUP_MS) {
          await fail(invocation, WAKE_WORDS.unclaimed);
          continue;
        }
        await wakeOne(invocation);
      } else if (invocation.state === 'working' && now - Date.parse(invocation.updatedAt) > QUIET_MS) {
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: WAKE_WORDS.quiet }).catch(() => undefined);
      }
    }
  };

  const run = () => {
    if (stopped || running) return;
    running = sweep().finally(() => (running = undefined));
  };

  const unsubscribe = env.subscribe((frame) => {
    if (frame.kind === 'invocation' && frame.invocation.state === 'pending') void wakeOne(frame.invocation);
  });
  const timer = setInterval(run, opts.tickMs ?? TICK_MS);
  run();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      unsubscribe();
      await running;
    },
  };
}
