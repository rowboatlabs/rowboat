import type { Invocation } from '@rowboat/spaces-protocol';
import { HarborError } from '../../errors.js';
import type { ConnectorEnv, ConnectorPlatform, RunningConnector } from '../platforms.js';

// The schedule connector (2026-12-16, Muse as an agent): Meta runs Muse and
// gives no address to wake it on, but a Muse runs recurring tasks of its own.
// Its owner makes one that checks list_my_invocations through the agent's MCP
// address, so Harbor calls no one. All it does is keep threads moving: work no
// check picks up fails after PICKUP_MS, and work whose run went quiet fails
// after QUIET_MS, each with a line that says why.
//
// PICKUP_MS is longer than the webhook connector's twenty minutes: a check
// comes at the next tick of its owner's schedule (the setup suggests every
// fifteen minutes), and Muse's scheduled tasks are known to run late.

const PICKUP_MS = 2 * 60 * 60 * 1000;
const QUIET_MS = 60 * 60 * 1000;
const TICK_MS = 60 * 1000;

/** The words a person reads after "Muse couldn't finish:" (written like the webhook connector's, 2026-12-15). */
export const SCHEDULE_WORDS = {
  unclaimed: 'Muse didn’t check in for two hours. Check that its Rowboat task is still scheduled and the Rowboat connector is on.',
  quiet: 'Muse stopped reporting on this without finishing.',
} as const;

export function schedulePlatform(opts: { tickMs?: number; pickupMs?: number } = {}): ConnectorPlatform {
  return {
    async verify() {
      throw new HarborError('invalid_request', 'A Muse needs no key: it checks for its work on its own schedule.');
    },
    start: (env) => startSweeping(env, opts),
  };
}

function startSweeping(env: ConnectorEnv, opts: { tickMs?: number; pickupMs?: number }): RunningConnector {
  let stopped = false;
  let running: Promise<void> | undefined;
  const pickupMs = opts.pickupMs ?? PICKUP_MS;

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
        await env.service.failPendingInvocation(env.ctx, invocation.id, SCHEDULE_WORDS.unclaimed).catch(() => undefined);
      } else if (invocation.state === 'working' && now - Date.parse(invocation.updatedAt) > QUIET_MS) {
        await env.service.updateInvocation(env.ctx, invocation.id, { state: 'failed', error: SCHEDULE_WORDS.quiet }).catch(() => undefined);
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
