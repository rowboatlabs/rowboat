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

export function webhookPlatform(opts: { tickMs?: number } = {}): ConnectorPlatform {
  return {
    async verify(secret) {
      const { url } = parseWebhookCredential(secret);
      const problem = await unsafeAddress(url);
      if (problem) throw new HarborError('invalid_request', `the URL ${problem}`);
    },
    start: (env) => startWaking(env, opts),
  };
}

function startWaking(env: ConnectorEnv, opts: { tickMs?: number }): RunningConnector {
  const noun = 'the Grok Bot routine';
  const wakes = new Map<string, number>();
  let stopped = false;
  let running: Promise<void> | undefined;

  /** True when delivered; false when there is nowhere to deliver yet. */
  const wake = async (invocation: Invocation): Promise<boolean> => {
    let secret: string;
    try {
      secret = await env.credential();
    } catch {
      return false; // Not set up yet: its owner adds the URL once the routine exists.
    }
    const { url, token } = parseWebhookCredential(secret);
    await postJson(url, { text: wakeText(env, invocation), invocationId: invocation.id, url: threadLink(env, invocation) }, { authorization: `Bearer ${token}` });
    return true;
  };

  const wakeOne = async (invocation: Invocation): Promise<void> => {
    const count = wakes.get(invocation.id) ?? 0;
    if (count >= MAX_WAKES) return;
    wakes.set(invocation.id, count + 1);
    try {
      if (!(await wake(invocation))) wakes.set(invocation.id, count);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      env.log(`wake failed: ${message}`);
      if (err instanceof WakeError && (err.refused || err.gone)) {
        if (err.refused) await env.rejectCredential(message).catch(() => false);
        await env.service.failPendingInvocation(env.ctx, invocation.id, `Couldn’t wake ${noun}: ${message}`).catch(() => undefined);
      }
    }
  };

  const unclaimed = async (): Promise<string> =>
    (await env.credential().then(() => true, () => false))
      ? 'The Grok Bot routine ran but didn’t pick this up. Check its prompt and its Rowboat connector.'
      : `${env.agent.displayName} has no wake URL yet: add it on its page.`;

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
          await env.service.failPendingInvocation(env.ctx, invocation.id, await unclaimed()).catch(() => undefined);
          continue;
        }
        await wakeOne(invocation);
      } else if (invocation.state === 'working' && now - Date.parse(invocation.updatedAt) > QUIET_MS) {
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: `${noun} stopped reporting on this without finishing it.` }).catch(() => undefined);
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
