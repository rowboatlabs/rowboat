import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { NO_TOOLS_ERROR } from '../src/core/agent-tools.js';
import type { RunningHarbor } from '../src/server.js';
import { loadTools, restClient, startTestHarbor } from './helpers.js';

// An agent's reach to the tools (spec §8 Connectors, 2026-12-08): a turn that
// ends without a word from an agent whose keys never reached /mcp ends failed,
// with the reason where the person who asked is looking, and its owner is told
// once. Driven the way a connector outside Harbor drives the contract (Hermes's
// plugin): the agent's key acknowledges and reports, and what the harness has
// in its config decides whether it ever loads the tools.

let harbor: RunningHarbor;
let spaceId: string;
const as = (token: string) => restClient(harbor, token);
const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

async function addAgent(name: string, pair: { kind?: string; connection?: string } = { kind: 'hermes', connection: 'plugin' }): Promise<{ agent: Member; key: string }> {
  const created = await as('dev-ramnique').post('/v1/agents', { displayName: name, ...pair });
  expect(created.status).toBe(200);
  const agent = created.body.agent as Member;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
  return { agent, key: created.body.key.secret };
}

/** One turn as its connector runs it: mentioned, acknowledged, `between` (what the agent does), then reported done. */
async function turn(agent: Member, key: string, between: (root: Message) => Promise<void> = async () => {}): Promise<Invocation> {
  const posted = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `${mention(agent)} what changed?`, actingMode: 'direct' });
  const { message, invocations } = routes.postMessage.response.parse(posted.body);
  const id = invocations[0]!.id;
  expect((await as(key).post(`/v1/agent/invocations/${id}/ack`)).status).toBe(200);
  await between(message);
  const reported = await as(key).post(`/v1/agent/invocations/${id}/update`, { state: 'done' });
  expect(reported.status).toBe(200);
  return reported.body.invocation;
}

/** What the agent has written to its owner in their DM. */
async function toldOwner(agent: Member): Promise<string[]> {
  const dm = (await as('dev-ramnique').post('/v1/direct', { memberId: agent.id })).body.space.id;
  const stream = (await as('dev-ramnique').get(`/v1/spaces/${dm}/stream`)).body.messages as Message[];
  return stream.filter((m) => m.author.memberId === agent.id).map((m) => m.body);
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    // A second space: a one-space org is a group chat, where DMs are off (2026-10-07).
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
});

afterAll(async () => {
  await harbor.close();
});

describe('an agent that never reached the tools', () => {
  it('fails a turn that ends without a word, with the reason, and tells its owner once', async () => {
    const { agent, key } = await addAgent('Mute');
    expect(await turn(agent, key)).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });
    expect(await toldOwner(agent)).toEqual([expect.stringMatching(/never connected.*Rowboat MCP server.*Agents/s)]);

    // The next one fails the same way, and the owner is not told again.
    expect(await turn(agent, key)).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });
    expect(await toldOwner(agent)).toHaveLength(1);
  });

  it('ends done once its key has reached the tools, with or without something to say', async () => {
    const { agent, key } = await addAgent('Wired');
    expect(await loadTools(harbor.url, key)).toContain('post_message');
    expect(await turn(agent, key)).toMatchObject({ state: 'done' });
    expect(await toldOwner(agent)).toEqual([]);
  });

  it('ends done when the harness loads the tools during its first turn', async () => {
    const { agent, key } = await addAgent('First');
    expect(await turn(agent, key, async () => void (await loadTools(harbor.url, key)))).toMatchObject({ state: 'done' });
  });

  it('does not count a key that no longer works, and tells the owner again when the tools are lost', async () => {
    const { agent, key } = await addAgent('Rotated');
    expect(await turn(agent, key)).toMatchObject({ state: 'failed' });
    expect(await toldOwner(agent)).toHaveLength(1);

    // The owner wires it on a second key: it speaks, and the telling is over.
    const second = (await as('dev-ramnique').post(`/v1/agents/${agent.id}/keys`)).body.key;
    await loadTools(harbor.url, second.secret);
    expect(await turn(agent, key)).toMatchObject({ state: 'done' });

    // That key is revoked and nothing replaces it on the platform: the agent is cut off again.
    expect((await as('dev-ramnique').post(`/v1/agents/${agent.id}/keys/${second.id}/revoke`)).status).toBe(200);
    expect(await turn(agent, key)).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });
    expect(await toldOwner(agent)).toHaveLength(2);
  });

  it('leaves a turn alone when the agent wrote in the thread some other way', async () => {
    // A plugin from before 2026-12-03 posted its agent's answer on the render face, on the agent's key.
    const { agent, key } = await addAgent('Older');
    const ended = await turn(agent, key, async (root) => {
      const reply = await as(key).post(`/v1/spaces/${spaceId}/messages`, { body: 'Two files changed.', threadRoot: root.id, actingMode: 'direct' });
      expect(reply.status).toBe(200);
    });
    expect(ended).toMatchObject({ state: 'done' });
    expect(await toldOwner(agent)).toEqual([]);
  });

  it('does not hold a custom agent to it: one that speaks the contract itself may have nothing to say', async () => {
    const { agent, key } = await addAgent('Custom', {});
    expect(agent).toMatchObject({ agentKind: 'custom', agentConnection: 'contract' });
    expect(await turn(agent, key)).toMatchObject({ state: 'done' });
  });

  it('does not count a person’s assistant on the tools as the agent’s reach', async () => {
    const { agent, key } = await addAgent('Watched');
    // The owner's own assistant lists the tools on the owner's token: that is not the agent's key.
    expect(await loadTools(harbor.url, 'dev-ramnique')).toContain('post_message');
    expect(await turn(agent, key)).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });
  });
});
