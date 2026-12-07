import { messageUrl, type Invocation } from '@rowboat/spaces-protocol';
import { HarborError } from '../../errors.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';
import { deliverInvocation, hasSubscribers, type AgentEventsDeps } from './events.js';
import { postJson, unsafeAddress, WakeError } from './http.js';

// The wake connector (2026-12-03, chat apps as agents): for an agent that
// runs on a vendor's cloud and reaches Spaces only through its MCP address,
// Harbor's whole job is to say "you have work". The run then reads its
// invocations, claims each (working), replies in the thread and reports done,
// through the tools. One loop serves both ways of waking: a signed MCP event
// to ChatGPT's subscription, or a POST to the URL a Claude scheduled task or
// a Grok Bot routine gave its owner.
//
// A wake can be lost (ChatGPT batches events, a routine hits its hourly cap)
// and a run can forget to report. Harbor keeps the thread moving: work no run
// claims fails after PICKUP_MS, and work whose run went quiet fails after
// QUIET_MS, each with a line that says why, so the thread's queue goes on.

const PICKUP_MS = 20 * 60 * 1000;
const QUIET_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;
/** Each pending invocation is woken this many times at most (once, then on two later ticks). */
const MAX_WAKES = 3;

interface Waker {
  /** A label for errors people read: "ChatGPT", "the scheduled task". */
  noun(env: ConnectorEnv): string;
  /** True when it was delivered; false when there is nowhere to deliver yet. Throws WakeError. */
  wake(env: ConnectorEnv, invocation: Invocation): Promise<boolean>;
  /** Why work went unclaimed, for the failed line. */
  unclaimed(env: ConnectorEnv): Promise<string>;
}

export function threadLink(env: ConnectorEnv, invocation: Invocation): string {
  return messageUrl(env.service.org.address, invocation.conversation.spaceId, invocation.conversation.threadRootId);
}

function startWaking(env: ConnectorEnv, waker: Waker, opts: { tickMs?: number } = {}): RunningConnector {
  const wakes = new Map<string, number>();
  let stopped = false;
  let running: Promise<void> | undefined;

  const wakeOne = async (invocation: Invocation): Promise<void> => {
    const count = wakes.get(invocation.id) ?? 0;
    if (count >= MAX_WAKES) return;
    wakes.set(invocation.id, count + 1);
    try {
      if (!(await waker.wake(env, invocation))) wakes.set(invocation.id, count);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      env.log(`wake failed: ${message}`);
      if (err instanceof WakeError && (err.refused || err.gone)) {
        if (err.refused) await env.rejectCredential(message).catch(() => false);
        await env.service.failPendingInvocation(env.ctx, invocation.id, `Couldn’t wake ${waker.noun(env)}: ${message}`).catch(() => undefined);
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
          await env.service.failPendingInvocation(env.ctx, invocation.id, await waker.unclaimed(env)).catch(() => undefined);
          continue;
        }
        await wakeOne(invocation);
      } else if ((invocation.state === 'working') && now - Date.parse(invocation.updatedAt) > QUIET_MS) {
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: `${waker.noun(env)} stopped reporting on this without finishing it.` }).catch(() => undefined);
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

// --- ChatGPT: MCP Events -------------------------------------------------------

export function mcpEventsPlatform(events: () => AgentEventsDeps | undefined, opts: { tickMs?: number } = {}): ConnectorPlatform {
  const deps = (): AgentEventsDeps => {
    const d = events();
    if (!d) throw new HarborError('invalid_request', 'this Harbor cannot keep event subscriptions (no HARBOR_INTEGRATION_KEY)');
    return d;
  };
  return {
    async verify() {
      throw new HarborError('invalid_request', 'ChatGPT takes no key: it subscribes through its Rowboat connector');
    },
    start: (env) =>
      startWaking(env, {
        noun: () => 'ChatGPT',
        wake: async (env, invocation) => {
          const d = deps();
          if (!(await hasSubscribers(d, env.agent.id))) return false;
          return deliverInvocation(d, env.agent.id, invocation, threadLink(env, invocation), (m) => env.log(m));
        },
        unclaimed: async (env) =>
          (await hasSubscribers(deps(), env.agent.id).catch(() => false))
            ? 'ChatGPT didn’t pick this up. Check that its Rowboat task is still on in ChatGPT.'
            : 'ChatGPT isn’t listening yet: in ChatGPT, ask it to watch for Rowboat requests (see this agent’s setup).',
      }, opts),
  };
}

// --- Claude and Grok Bot: a URL and a bearer token ----------------------------

/** A webhook agent's credential: the address to POST to, a space, and the token (like PostHog's self-hosted form). */
export function parseWebhookCredential(secret: string): { url: string; token: string } {
  const [url, token, ...rest] = secret.trim().split(/\s+/);
  if (!url || !token || rest.length > 0) throw new HarborError('invalid_request', 'paste the URL, a space, then the token');
  return { url, token };
}

const CLAUDE_FIRE = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/[A-Za-z0-9_-]+\/fire$/;

export function webhookPlatform(opts: { tickMs?: number } = {}): ConnectorPlatform {
  return {
    async verify(secret, target) {
      const { url } = parseWebhookCredential(secret);
      // Claude's Fire URL has one shape (code.claude.com/docs/en/routines, 2026-12-03): catching a pasted Session URL here saves a silent miss.
      if (target.kind === 'claude' && !CLAUDE_FIRE.test(url)) {
        throw new HarborError('invalid_request', 'that isn’t a scheduled task’s Fire URL: it looks like https://api.anthropic.com/v1/claude_code/routines/trig_…/fire');
      }
      const problem = await unsafeAddress(url);
      if (problem) throw new HarborError('invalid_request', `the URL ${problem}`);
    },
    start: (env) =>
      startWaking(env, {
        noun: (env) => (env.agent.agentKind === 'claude' ? 'the Claude scheduled task' : 'the Grok Bot routine'),
        wake: async (env, invocation) => {
          let secret: string;
          try {
            secret = await env.credential();
          } catch {
            return false; // Not set up yet: its owner adds the URL once the task exists.
          }
          const { url, token } = parseWebhookCredential(secret);
          const text = wakeText(env, invocation);
          const headers: Record<string, string> = { authorization: `Bearer ${token}` };
          // The /fire endpoint's beta header (2026-12-03): a newer one ships alongside, and the two before it keep working.
          if (env.agent.agentKind === 'claude') Object.assign(headers, { 'anthropic-beta': 'experimental-cc-routine-2026-04-01', 'anthropic-version': '2023-06-01' });
          const { text: reply } = await postJson(url, { text }, headers);
          const link = sessionLink(reply);
          if (link) await env.service.updateInvocation(env.ctx, invocation.id, { state: 'working', link }).catch(() => undefined);
          return true;
        },
        unclaimed: async (env) =>
          (await env.credential().then(() => true, () => false))
            ? `${env.agent.agentKind === 'claude' ? 'The Claude scheduled task' : 'The Grok Bot routine'} ran but didn’t pick this up. Check its prompt and its Rowboat connector.`
            : `${env.agent.displayName} has no wake URL yet: add it on its page.`,
      }, opts),
  };
}

/**
 * What a fire carries (2026-12-03): a pointer, never the request. Claude
 * wraps fire text as untrusted data, and anyone with the token could send
 * some, so the saved prompt tells the run to read its work from Rowboat.
 */
export function wakeText(env: ConnectorEnv, invocation: Invocation): string {
  return `Rowboat: ${env.agent.displayName} has new work (invocation ${invocation.id}) in ${invocation.where.spaceName}: ${threadLink(env, invocation)}. ` +
    'Read it with list_my_invocations on the Rowboat connector.';
}

/** Claude's fire answers with the run's session: shown as the invocation's link. A Grok answer has none we know of. */
function sessionLink(reply: string): string | undefined {
  try {
    const url = (JSON.parse(reply) as { claude_code_session_url?: unknown }).claude_code_session_url;
    return typeof url === 'string' && url.startsWith('https://') ? url : undefined;
  } catch {
    return undefined;
  }
}

