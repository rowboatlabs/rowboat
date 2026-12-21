import type { Invocation } from '@rowboat/spaces-protocol';
import { HarborError } from '../../errors.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';

// The watch connector (2026-12-17, Muse as an agent): Muse can't be called,
// so it checks its agent's signal (core/agents.ts) and reads its work through
// /mcp on its own key. Harbor calls no one. This connector only keeps threads
// moving: work no check picks up, or that a check claimed and Muse never
// reported on, fails after PICKUP_MS, and work whose run
// went quiet fails after QUIET_MS, each with a line that says why. It has no
// presence: an agent Harbor runs a connector for shows neither online nor
// offline, and the agent's page says when it last checked instead.

const PICKUP_MS = 15 * 60 * 1000;
const QUIET_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;

/** The words a person reads after "Muse couldn't finish:" (written like the webhook connector's, 2026-12-15). */
export const WATCH_WORDS = {
  unclaimed: 'Muse didn’t pick this up. Check that it’s still connected: its page in Agents says when it last checked in.',
  quiet: 'Muse stopped reporting on this without finishing.',
} as const;

export function watchPlatform(opts: { tickMs?: number; pickupMs?: number; quietMs?: number } = {}): ConnectorPlatform {
  return {
    async verify() {
      throw new HarborError('invalid_request', 'A Muse needs no key from you: it signs in to Rowboat with its own.');
    },
    start: (env) => startSweeping(env, opts),
  };
}

function startSweeping(env: ConnectorEnv, opts: { tickMs?: number; pickupMs?: number; quietMs?: number }): RunningConnector {
  let stopped = false;
  let running: Promise<void> | undefined;
  const pickupMs = opts.pickupMs ?? PICKUP_MS;
  const quietMs = opts.quietMs ?? QUIET_MS;

  const sweep = async (): Promise<void> => {
    let invocations: Invocation[];
    try {
      invocations = await env.service.listAgentInvocations(env.ctx);
    } catch (err) {
      env.log('could not list invocations', err instanceof Error ? err.message : err);
      return;
    }
    const now = Date.parse(env.service.now());
    for (const invocation of invocations) {
      if (stopped) return;
      if (invocation.state === 'pending' && now - Date.parse(invocation.createdAt) > pickupMs) {
        await env.service.failPendingInvocation(env.ctx, invocation.id, WATCH_WORDS.unclaimed).catch(() => undefined);
      } else if (invocation.state === 'working' && !invocation.activity && now - Date.parse(invocation.updatedAt) > pickupMs) {
        // Claimed when the check saw it (2026-12-21) and never reported on since: Muse never woke for it.
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: WATCH_WORDS.unclaimed }).catch(() => undefined);
      } else if (invocation.state === 'working' && now - Date.parse(invocation.updatedAt) > quietMs) {
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: WATCH_WORDS.quiet }).catch(() => undefined);
      }
    }
  };

  const run = () => {
    if (stopped || running) return;
    running = sweep().finally(() => (running = undefined));
  };

  const timer = setInterval(run, opts.tickMs ?? TICK_MS);
  run();
  return {
    async stop() {
      stopped = true;
      clearInterval(timer);
      await running;
    },
  };
}
