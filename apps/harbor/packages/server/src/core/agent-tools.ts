import { BUILT_IN_CONNECTION, COMMAND_CONNECTIONS, isConnectionMember, type Invocation, type Member } from '@rowboat/spaces-protocol';
import type { Feed } from './feed.js';
import type { Invocations } from './invocations.js';
import type { ActorCtx, Kernel } from './kernel.js';
import type { Spaces } from './spaces.js';

// Whether an agent has reached the tools, and what happens to a turn when it
// has not (spec §8 Connectors, 2026-12-08, "harness matrix" in rowboat).
//
// Since 2026-12-03 an agent's words reach a thread only through post_message,
// on its own key. Where the owner wires the tools by hand (Agent37, Replicas,
// Conductor), an agent whose owner skipped that step ran its turn, said
// nothing, and its invocation still ended `done`: the person who asked saw a
// finished turn and no answer. Harbor serves the tools itself, so it knows
// which keys have ever reached them, on every host and without asking the
// platform. A turn that ends without a word from an agent none of whose keys
// ever did ends `failed` with the reason, and the agent tells its owner once.
//
// "Ever", not "during this turn": the endpoint is stateless, so a wired agent
// with nothing to say makes no request in a turn, and failing those would be
// wrong. An agent that was wired and lost its config is not caught here.

/**
 * Connections whose agent speaks without the tools endpoint: Harbor's own
 * agents call the tools in-process, a bot's connector posts its answer, and a
 * custom agent speaks the contract however it likes, the render face included.
 * Every other connection is held to the rule, so a new host is by default.
 */
const SPEAKS_WITHOUT_TOOLS: readonly string[] = [BUILT_IN_CONNECTION, 'contract', ...COMMAND_CONNECTIONS];

/** What the thread reads on a turn that ended unheard. */
export const NO_TOOLS_ERROR =
  'I finished this turn but could not reply: I have never connected to Rowboat’s tools. My owner needs to finish my setup in Agents.';

function speaksThroughTools(agent: Member): boolean {
  return agent.kind === 'agent' && !isConnectionMember(agent) && !!agent.agentConnection && !SPEAKS_WITHOUT_TOOLS.includes(agent.agentConnection);
}

export class AgentTools {
  /** Keys already stamped by this process, so a busy agent's requests write once. */
  private readonly stamped = new Set<string>();

  constructor(
    private readonly k: Kernel,
    private readonly invocations: Invocations,
    private readonly spaces: Spaces,
    private readonly feed: Feed,
  ) {}

  /** A request on the tools endpoint carried this agent key. */
  async reachedBy(keyId: string): Promise<void> {
    if (this.stamped.has(keyId)) return;
    await this.k.store.markAgentKeyReachedTools(keyId, this.k.now());
    this.stamped.add(keyId);
  }

  /** A connector's `done`: the turn ends done, or failed when it ended unheard for want of the tools. */
  async finish(ctx: ActorCtx, invocationId: string): Promise<Invocation> {
    const current = await this.invocations.ownInvocation(ctx, invocationId);
    if (!(await this.endedUnheard(current))) return this.invocations.update(ctx, invocationId, { state: 'done' });
    const failed = await this.invocations.update(ctx, invocationId, { state: 'failed', error: NO_TOOLS_ERROR });
    await this.tellOwner(ctx, failed);
    return failed;
  }

  private async endedUnheard(invocation: Invocation): Promise<boolean> {
    const agent = await this.k.store.getMember(invocation.agentId);
    if (!agent || !speaksThroughTools(agent)) return false;
    if (await this.k.store.agentReachedTools(agent.id)) return false;
    // It wrote here some other way (a plugin from before 2026-12-03 posted for its agent, and a
    // connector's own question is the agent's): the person heard from it, so the turn stands.
    const { spaceId, threadRootId } = invocation.conversation;
    const trigger = await this.k.store.getMessage(spaceId, invocation.trigger.messageId);
    const since = await this.k.store.listThread(spaceId, threadRootId, { afterOffset: trigger?.offset ?? 0 });
    return !since.some((m) => m.author.memberId === agent.id && !m.deletedAt);
  }

  /** Once, in their DM, as a rejected platform key is told (spec §8 Connectors, 2026-09-30); never the reason a turn's report fails. */
  private async tellOwner(ctx: ActorCtx, invocation: Invocation): Promise<void> {
    try {
      const agent = await this.k.store.getMember(invocation.agentId);
      if (!agent?.ownerId || !(await this.k.store.noteAgentToolsMissing(agent.id, this.k.now()))) return;
      const { space } = await this.spaces.openDirect(ctx, agent.ownerId);
      await this.feed.postMessage(ctx, space.id, {
        body:
          'I just finished a request without being able to reply. I speak only through Rowboat’s tools, and I have never connected to them. ' +
          'Until the Rowboat MCP server is set up where I run, on one of my keys, nothing I say reaches a thread. The steps are on my page in Agents.',
        actingMode: 'direct',
      });
    } catch (err) {
      console.warn('[harbor] could not tell an owner their agent has no tools:', (err as Error).message);
    }
  }
}
