import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import type { Message, Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, callStructured, restClient, startTestHarbor } from './helpers.js';

// The space agent's check-ins (spec §8 The space agent, 2026-12-24), over the
// wire with a scripted model: the Proactive switch that turns them on for a
// space, and the look itself, a turn of the space's own agent some time after
// something is said there, handed what is new.

const ISSUER = 'https://auth.example.com';

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(_customer: string, input: { ref: string; name: string }) {
    return { key: `rbg_${input.ref}`, hint: input.ref.slice(-4) };
  }
  async revokeGatewayKey() {}
}

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** The model: each step answers from the script, and every request is kept to read what the agent was told. */
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: ModelStreamRequest[] = [];
  script: Step[] = [];
  registry(): IModelRegistry {
    return {
      resolve: async (descriptor) => ({
        descriptor,
        encodeMessages: (messages) => messages as never,
        stream: (request) => this.step(request),
      }),
    };
  }
  private async *step(request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push(request);
    const next = this.script.shift();
    if (!next) throw new Error('the script ran out');
    const { text, calls } = next(request);
    const content = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(calls ?? []).map((c, i) => ({ type: 'tool-call' as const, toolCallId: `call-${this.requests.length}-${i}`, toolName: c.name, arguments: c.args })),
    ];
    yield { type: 'completed', message: { role: 'assistant', content }, finishReason: calls?.length ? 'tool-calls' : 'stop', usage: {} };
  }
}

const end: Step = () => ({ text: 'Done.' });

let harbor: RunningHarbor;
let models: ScriptedModels;
let engineering: Space;
let design: Space;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const spaceOf = async (id: string, client = admin()): Promise<Space> => ((await client.get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.id === id)!;
const messagesIn = async (id: string) => (await harbor.store.listMessagesBySpace(id)).filter((m) => !m.deletedAt);
const post = (client: ReturnType<typeof restClient>, id: string, body: string, threadRoot?: string) =>
  client.post(`/v1/spaces/${id}/messages`, { body, ...(threadRoot ? { threadRoot } : {}), actingMode: 'direct' });
const setAgent = (client: ReturnType<typeof restClient>, id: string, input: { enabled: boolean; proactive?: boolean }) =>
  client.post(`/v1/spaces/${id}/agent`, { ...input, actingMode: 'direct' });
const settled = (id: string, upTo: number) =>
  until(async () => { const c = await harbor.store.getCheckIn(id); return c && !c.lockedAt && c.sinceOffset >= upTo && c; }, 'the check settled');

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const quiet = (ms = 400) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    // A check-in comes due 250ms after something is said, in place of the quarter hour.
    spaceAgent: { models, billing: new FakeBilling(), pollMs: 20, checkInTickMs: 30, checkInAfterMs: 250 },
  });
  await harbor.store.putIdentity(ISSUER, 'ramnique-sub', 'ramnique');
  // Each starts with its own agent, Ramnique's (2026-12-02).
  engineering = ((await admin().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space;
  design = ((await admin().post('/v1/spaces', { name: 'Design' })).body as { space: Space }).space;
  expect(engineering.agentId).toBeDefined();
  expect(design.agentId).toBeDefined();
  // Others are in each, so Ramnique is not alone there with its agent, which would hear his every message (2026-12-02).
  await admin().post(`/v1/spaces/${engineering.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  await admin().post(`/v1/spaces/${design.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
});

afterAll(async () => {
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

// Proactive (2026-12-24, Arjun: "add a toggle called proactive, use that to enable the 15 minute thing"): off by default.
describe('the Proactive switch', () => {
  it('is an org admin’s, on either face, and nothing is owed until it is on', async () => {
    expect(engineering.agentProactive).toBeUndefined();
    await post(admin(), engineering.id, 'Standup notes are in the doc.');
    expect(await harbor.store.getCheckIn(engineering.id)).toBeUndefined();
    // The agent's switch is an org admin's, and so is this.
    expect((await setAgent(gagan(), engineering.id, { enabled: true, proactive: true })).status).toBe(403);
    const events = (await harbor.store.listEventsAfter(engineering.id, 0)).length;
    const on = await setAgent(admin(), engineering.id, { enabled: true, proactive: true });
    expect(on.body.space).toMatchObject({ id: engineering.id, agentId: engineering.agentId, agentProactive: true });
    expect((await spaceOf(engineering.id, gagan())).agentProactive).toBe(true);
    expect(await harbor.store.listEventsAfter(engineering.id, 0)).toHaveLength(events + 1);
    // Unchanged is a no-op with no event, and the other face turns it off and on again.
    await setAgent(admin(), engineering.id, { enabled: true, proactive: true });
    expect(await harbor.store.listEventsAfter(engineering.id, 0)).toHaveLength(events + 1);
    const mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
    try {
      const off = await callStructured<{ space: Space }>(mcp, 'set_space_agent', { spaceId: engineering.id, enabled: true, proactive: false });
      expect(off.space.agentProactive).toBeUndefined();
      await post(admin(), engineering.id, 'Retro moved to Thursday.');
      expect(await harbor.store.getCheckIn(engineering.id)).toBeUndefined();
      engineering = (await callStructured<{ space: Space }>(mcp, 'set_space_agent', { spaceId: engineering.id, enabled: true, proactive: true })).space;
      expect(engineering.agentProactive).toBe(true);
    } finally {
      await mcp.close();
    }
    // Turning it on makes nothing due: only what is said next does.
    expect(await harbor.store.getCheckIn(engineering.id)).toBeUndefined();
    await quiet();
    expect(models.requests).toHaveLength(0);
  });

  it('goes with the agent: one turned off and on again is not proactive', async () => {
    await setAgent(admin(), design.id, { enabled: true, proactive: true });
    await setAgent(admin(), design.id, { enabled: false });
    design = ((await setAgent(admin(), design.id, { enabled: true })).body as { space: Space }).space;
    expect(design.agentId).toBeDefined();
    expect(design.agentProactive).toBeUndefined();
  });
});

describe('a check-in', () => {
  it('nothing is owed in a space whose agent is not proactive, or for what the agent itself says', async () => {
    await post(admin(), design.id, 'Shipping the new palette on Friday.');
    expect(await harbor.store.getCheckIn(design.id)).toBeUndefined();
    await harbor.service.postMessage({ memberId: engineering.agentId!, agent: true }, engineering.id, { body: 'Noted.', actingMode: 'direct' });
    expect(await harbor.store.getCheckIn(engineering.id)).toBeUndefined();
    await quiet();
    expect(models.requests).toHaveLength(0);
  });

  it('some time after something is said, the agent is handed what is new and does what it finds needs doing', async () => {
    const before = (await messagesIn(engineering.id)).length;
    let root = '';
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('This is a check-in on your space');
        expect(told).toContain('Who can regenerate the lockfile');
        expect(told).toContain('CI is red until someone does');
        // Each message by its id, and nothing of a thread to answer in: nobody asked.
        expect(told).toContain(`message ${root}`);
        expect(told).not.toContain('Thread root id');
        expect(told).toContain('Most check-ins find nothing');
        // At home it is its space's manager, as on any turn there.
        expect(req.systemPrompt).toContain(`the agent of the space "Engineering" (space id ${engineering.id})`);
        return { calls: [{ name: 'post_message', args: { spaceId: engineering.id, threadRoot: root, body: 'Nobody has picked this up, so I regenerated it.' } }] };
      },
      end,
    ];
    const first = (await post(admin(), engineering.id, 'Who can regenerate the lockfile?')).body.message as Message;
    root = first.id;
    const owed = await harbor.store.getCheckIn(engineering.id);
    expect(owed).toMatchObject({ sinceOffset: first.offset - 1 });
    // A second message in the burst keeps the time the first one set: one look for both.
    const second = (await post(gagan(), engineering.id, 'CI is red until someone does.', first.id)).body.message as Message;
    expect((await harbor.store.getCheckIn(engineering.id))!.dueAt).toBe(owed!.dueAt);

    const did = await until(async () => (await messagesIn(engineering.id)).find((m) => m.body.includes('I regenerated it')), 'what the agent did');
    expect(did).toMatchObject({ author: { memberId: engineering.agentId }, threadRoot: first.id });
    // It has read up to what it was handed, and its own post makes nothing more due.
    const after = await settled(engineering.id, second.offset);
    expect(after.dueAt).toBeUndefined();
    expect(await messagesIn(engineering.id)).toHaveLength(before + 3);
    await quiet();
    expect(models.requests).toHaveLength(2);
  });

  it('what is said next is the next check’s alone, and a check that finds nothing posts nothing', async () => {
    const before = (await messagesIn(engineering.id)).length;
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('Lunch is at one today');
        // What it read last time is not handed over again; what it posted since is, as its own.
        expect(told).not.toContain('CI is red until someone does');
        expect(told).toContain('you (message');
        expect(told).toContain('Nobody has picked this up, so I regenerated it');
        return { text: 'Nothing needs me.' };
      },
    ];
    const lunch = (await post(admin(), engineering.id, 'Lunch is at one today.')).body.message as Message;
    await settled(engineering.id, lunch.offset);
    expect(models.requests).toHaveLength(3);
    expect(await messagesIn(engineering.id)).toHaveLength(before + 1);
  });

  it('a check that fails moves nothing on: the next one reads from where it began', async () => {
    // No script: the model throws, and the turn fails.
    const missed = (await post(admin(), engineering.id, 'The deploy is blocked on the migration.')).body.message as Message;
    await until(async () => models.requests.length === 4, 'the failed check');
    const left = await until(async () => { const c = await harbor.store.getCheckIn(engineering.id); return c && !c.lockedAt && c; }, 'the failed check released');
    expect(left.sinceOffset).toBeLessThan(missed.offset);
    expect(left.dueAt).toBeUndefined();
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('The deploy is blocked on the migration');
        expect(told).toContain('Migration is fixed');
        return { text: 'Nothing needs me.' };
      },
    ];
    const fixed = (await post(admin(), engineering.id, 'Migration is fixed.')).body.message as Message;
    await until(async () => models.requests.length === 5, 'the next check');
    await settled(engineering.id, fixed.offset);
  });

  it('a look owed when the switch is turned off is dropped', async () => {
    const said = (await post(admin(), engineering.id, 'Offsite is in March.')).body.message as Message;
    expect((await harbor.store.getCheckIn(engineering.id))!.dueAt).toBeDefined();
    await setAgent(admin(), engineering.id, { enabled: true, proactive: false });
    // The look comes due and is settled as read, with no turn.
    await settled(engineering.id, said.offset);
    await quiet();
    expect(models.requests).toHaveLength(5);
  });
});
