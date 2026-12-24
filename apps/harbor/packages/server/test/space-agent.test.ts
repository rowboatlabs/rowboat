import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mentionToken, type CalendarEntry, type Member, type Message, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { blobHash } from '../src/blobs.js';
import { docx, pdf } from './document-fixtures.js';
import { agentClient, restClient, startTestHarbor } from './helpers.js';

// The space agent (spec §8 The space agent, 2026-12-02), over the wire with a
// scripted model: an org admin's switch on a shared space, the guards that
// keep the agent in its space, and a mention answered by a turn of the
// desktop's agent loop run inside Harbor, writing a space file with its tools
// and remembering the thread on the next mention.

const ISSUER = 'https://auth.example.com';
const RAMNIQUE = '9b2f4c1e-0000-4000-8000-000000000001';

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  readonly keys = new Map<string, { customer: string; key: string; revoked: boolean }>();
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(customer: string, input: { ref: string; name: string }) {
    const key = `rbg_${input.ref}`;
    this.keys.set(input.ref, { customer, key, revoked: false });
    return { key, hint: key.slice(-4) };
  }
  async revokeGatewayKey(_customer: string, ref: string) {
    const k = this.keys.get(ref);
    if (k) k.revoked = true;
  }
}

type StepAnswer = { text?: string; calls?: Array<{ name: string; args: unknown }>; usage?: { inputTokens?: number; cachedInputTokens?: number; outputTokens?: number }; finishReason?: string };
type Step = (request: ModelStreamRequest) => StepAnswer | Promise<StepAnswer>;

/** The model: each step answers from the script, and every request is kept to read what the agent was told. */
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: Array<{ key: string | undefined; request: ModelStreamRequest }> = [];
  /** The window the deployment names for its model, when a test sets one. */
  contextWindow?: number;
  readonly searches: Array<{ key: string | undefined; query: string }> = [];
  async search(key: string | undefined, request: { query: string }) {
    this.searches.push({ key, query: request.query });
    return [{ title: 'Nvidia misses its 10-Q deadline', url: 'https://example.com/nvda', publishedDate: '2026-12-04', author: '', highlights: [], text: '' }];
  }
  script: Step[] = [];
  registry(key: string | undefined): IModelRegistry {
    return {
      resolve: async (descriptor) => ({
        descriptor,
        encodeMessages: (messages) => messages as never,
        stream: (request) => this.step(key, request),
      }),
    };
  }
  private async *step(key: string | undefined, request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push({ key, request });
    const next = this.script.shift();
    if (!next) throw new Error('the script ran out');
    const { text, calls, usage, finishReason } = await next(request);
    const content = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...(calls ?? []).map((c, i) => ({ type: 'tool-call' as const, toolCallId: `call-${this.requests.length}-${i}`, toolName: c.name, arguments: c.args })),
    ];
    yield { type: 'completed', message: { role: 'assistant', content }, finishReason: finishReason ?? (calls?.length ? 'tool-calls' : 'stop'), usage: usage ?? {} };
  }
}

function say(req: ModelStreamRequest, body: string) {
  const spaceId = req.systemPrompt.match(/\(space id ([^)]+)\)/)![1];
  const threadRoot = [...JSON.stringify(req.messages).matchAll(/Thread root id: ([^.]+)\./g)].at(-1)![1];
  return { calls: [{ name: 'post_message', args: { spaceId, threadRoot, body } }] };
}

const end: Step = () => ({ text: 'Private runtime recap.' });

let harbor: RunningHarbor;
let billing: FakeBilling;
let models: ScriptedModels;
let spaceId: string;
let otherSpaceId: string;
let dmId: string;
let mcp: Client;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const turn = (enabled: boolean, client = admin(), id = spaceId) => client.post(`/v1/spaces/${id}/agent`, { enabled, actingMode: 'direct' });
const spaceOf = async (id = spaceId): Promise<Space> => ((await admin().get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.id === id)!;
// Events since the spaces were set up with their agents off (beforeAll).
let baseline = 0;
const eventsOf = async (type: string) => (await harbor.store.listEventsAfter(spaceId, baseline)).filter((e) => e.event.type === type);
const thread = async (root: string): Promise<Message[]> => {
  const page = (await gagan().get(`/v1/spaces/${spaceId}/threads/${root}`)).body as { root: Message; messages: Message[] };
  return [page.root, ...page.messages];
};

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  billing = new FakeBilling();
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models, billing, pollMs: 20, wakeMs: 30, wakeRetryMs: 50 },
  });
  await harbor.store.putIdentity(ISSUER, RAMNIQUE, 'ramnique');
  spaceId = ((await admin().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space.id;
  otherSpaceId = ((await admin().post('/v1/spaces', { name: 'Design' })).body as { space: Space }).space.id;
  await admin().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  // Every new space starts with its agent (2026-12-02); these start off, so the switch is tested from off.
  await turn(false);
  await turn(false, admin(), otherSpaceId);
  baseline = (await harbor.store.listEventsAfter(spaceId, 0)).at(-1)!.offset;
  dmId = ((await admin().post('/v1/direct', { memberId: 'gagan' })).body as { space: Space }).space.id;
  mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});

afterAll(async () => {
  await mcp.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

let agent: Member;

describe('the switch', () => {
  it('a new space starts with its agent, as the person who made it; one they can’t be billed for starts without', async () => {
    const made = ((await admin().post('/v1/spaces', { name: 'Fresh' })).body as { space: Space }).space;
    expect(made.agentId).toBeDefined();
    const roster = (await admin().get(`/v1/spaces/${made.id}/members`)).body as { members: Member[] };
    expect(roster.members.find((m) => m.id === made.agentId)).toMatchObject({ ownerId: 'ramnique', displayName: 'Fresh agent' });
    const said = (await harbor.store.listEventsAfter(made.id, 0)).map((e) => e.event).filter((e): e is { type: 'message'; message: Message } => e.type === 'message');
    expect(said.map((e) => e.message.author.memberId)).toEqual([made.agentId]);
    // Gagan is no admin, and still gets one, billed to him; without a Rowboat account the space starts without.
    expect(((await gagan().post('/v1/spaces', { name: 'Unbilled' })).body as { space: Space }).space.agentId).toBeUndefined();
    await harbor.store.putIdentity(ISSUER, 'gagan-sub', 'gagan');
    const his = ((await gagan().post('/v1/spaces', { name: 'Gagan’s' })).body as { space: Space }).space;
    expect(his.agentId).toBeDefined();
    expect(billing.keys.get(his.agentId!)).toMatchObject({ customer: 'gagan-sub' });
    // Turning it off is still an admin's.
    expect((await turn(false, gagan(), his.id)).status).toBe(403);
  });

  it('is off until an org admin turns it on; members and DMs are refused', async () => {
    expect((await spaceOf()).agentId).toBeUndefined();
    expect((await turn(true, gagan())).status).toBe(403);
    expect((await turn(true, admin(), dmId)).body).toMatchObject({ code: 'invalid_request' });
    expect(await eventsOf('space_agent_changed')).toHaveLength(0);
  });

  it('on: an agent the admin owns joins the space, a super agent, with a gateway key billed to them', async () => {
    const res = await turn(true);
    expect(res.status).toBe(200);
    const space = (res.body as { space: Space }).space;
    expect(space.agentId).toBeDefined();
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    agent = roster.members.find((m) => m.id === space.agentId)!;
    expect(agent).toMatchObject({ kind: 'agent', ownerId: 'ramnique', agentKind: 'rowboat', agentConnection: 'builtin', displayName: 'Engineering agent' });
    expect(agent.superAgent).toBeDefined();
    expect(agent.personal).toBeUndefined();
    expect(billing.keys.get(agent.id)).toMatchObject({ customer: RAMNIQUE, revoked: false });
    expect(await eventsOf('space_agent_changed')).toHaveLength(1);
    // It says hello as the space's manager; with Gagan here too, it says to mention it.
    const hello = (await eventsOf('message')).map((e) => (e.event as { message: Message }).message).filter((m) => m.author.memberId === agent.id);
    expect(hello).toHaveLength(1);
    expect(hello[0]!.body).toContain('the manager for #Engineering');
    expect(hello[0]!.body).toContain('Mention');
  });

  it('on again is a no-op: no event, the same agent', async () => {
    expect(((await turn(true)).body as { space: Space }).space.agentId).toBe(agent.id);
    expect(await eventsOf('space_agent_changed')).toHaveLength(1);
    expect((await eventsOf('message')).filter((e) => (e.event as { message: Message }).message.author.memberId === agent.id)).toHaveLength(1);
  });
});

describe('the agent stays in its space', () => {
  it('can’t be removed from it, deleted, DMed or made personal; it can be added to another space, and removed from that one (2026-12-19)', async () => {
    expect((await admin().post(`/v1/spaces/${spaceId}/members/${agent.id}/remove`, { actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request' });
    expect((await admin().delete(`/v1/agents/${agent.id}`)).body).toMatchObject({ code: 'invalid_request' });
    expect((await gagan().post('/v1/direct', { memberId: agent.id })).body).toMatchObject({ code: 'invalid_request' });
    // In another space it is a member from its own (test/reporting.test.ts), put there and taken out as any member is.
    const added = await admin().post(`/v1/spaces/${otherSpaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    expect(added.body).toMatchObject({ memberships: [{ spaceId: otherSpaceId, memberId: agent.id, visitingFrom: spaceId }] });
    expect((await admin().post(`/v1/spaces/${otherSpaceId}/members/${agent.id}/remove`, { actingMode: 'direct' })).body).toMatchObject({ removed: true });
    expect((await admin().put(`/v1/agents/${agent.id}/personal`, { personal: true })).body).toMatchObject({ code: 'invalid_request' });
  });
});

describe('a mention', () => {
  let root: string;

  it('runs a turn of the agent loop: tools act as the agent, and its answer is posted in the thread', async () => {
    models.script = [
      (req) => {
        // It was told the space and the request, with tokens to mention people by.
        expect(req.systemPrompt).toContain('the agent of the space "Engineering"');
        expect(req.systemPrompt).toContain(mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' }));
        expect(req.tools.map((t) => t.name)).toEqual(expect.arrayContaining(['post_message', 'read_thread', 'create_agent', 'file_write', 'wait_for_reply']));
        expect(req.tools.map((t) => t.name)).not.toContain('set_space_agent');
        return { calls: [{ name: 'file_write', args: { path: 'tasks.md', content: '- [ ] Ship the web login fix\n', reason: 'Gagan asked for a task list' } }] };
      },
      (req) => say(req, `Added it to tasks.md, ${mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' })}.`), end,
    ];
    const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} start a task list with the web login fix`;
    root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;

    const reply = await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');
    expect(reply.body).toContain('Added it to tasks.md');
    expect(models.requests[0]!.key).toBe(`rbg_${agent.id}`);

    const files = (await gagan().get(`/v1/spaces/${spaceId}/assets`)).body as { entries: Array<{ id: string; path: string }> };
    const tasks = files.entries.find((a) => a.path === 'tasks.md')!;
    expect(tasks).toBeDefined();
    const read = (await gagan().get(`/v1/spaces/${spaceId}/assets/${tasks.id}`)).body as { content: string; recentHistory: Array<{ attribution: { memberId: string }; threadRootId?: string }> };
    expect(read.content).toBe('- [ ] Ship the web login fix\n');
    expect(read.recentHistory[0]).toMatchObject({ attribution: { memberId: agent.id }, threadRootId: root });
  });

  // 2026-12-17: web search on the agent's own gateway key, so it bills like its model calls.
  it('searches the web on its own key and is told it can', async () => {
    let told = '';
    models.script = [
      (req) => {
        told = req.systemPrompt;
        expect(req.tools.map((t) => t.name)).toContain('web_search');
        return { calls: [{ name: 'web_search', args: { query: 'nvidia news', category: 'news' } }] };
      },
      (req) => {
        expect(JSON.stringify(req.messages)).toContain('Nvidia misses its 10-Q deadline');
        return say(req, 'Nvidia missed its 10-Q deadline: https://example.com/nvda');
      },
      end,
    ];
    const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} what's the latest on nvidia?`;
    const asked = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;
    const reply = await until(async () => (await thread(asked)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');
    expect(reply.body).toContain('https://example.com/nvda');
    expect(models.searches.at(-1)).toEqual({ key: `rbg_${agent.id}`, query: 'nvidia news' });
    expect(told).toContain('web_search');
  });

  it('remembers the thread on the next mention', async () => {
    const before = models.requests.length;
    models.script = [(req) => say(req, 'Still one task.'), end];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} how many tasks now?`, threadRoot: root, actingMode: 'direct' });
    await until(async () => (await thread(root)).filter((m) => m.author.memberId === agent.id).length === 2, 'the second reply');
    const told = JSON.stringify(models.requests[before]!.request.messages);
    expect(told).toContain('start a task list with the web login fix');
    expect(told).toContain('how many tasks now?');
  });

  it('a model failure fails the invocation with words, not silence', async () => {
    models.script = [];
    const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} anything`;
    const id = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;
    const failed = await until(async () => {
      const list = (await gagan().get(`/v1/spaces/${spaceId}/invocations?threadRootId=${id}`)).body as { invocations?: Array<{ state: string; error?: string }> };
      return list.invocations?.find((i) => i.state === 'failed');
    }, 'the failed invocation');
    expect(failed.error).toContain('script ran out');
  });
});

describe('what a turn cost (2026-12-17)', () => {
  it('each turn leaves one line in the log: model calls, the fullest call, what the cache served, the largest tool result', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      models.script = [
        () => ({ calls: [{ name: 'file_write', args: { path: 'notes/cost.md', content: 'x'.repeat(4_000), reason: 'a note' } }], usage: { inputTokens: 1_000, outputTokens: 40 } }),
        () => ({ calls: [{ name: 'file_read', args: { path: 'notes/cost.md' } }], usage: { inputTokens: 1_500, cachedInputTokens: 900, outputTokens: 10 } }),
        (req) => ({ ...say(req, 'Noted.'), usage: { inputTokens: 2_700, cachedInputTokens: 1_400, outputTokens: 10 } }),
        () => ({ text: 'Done.', usage: { inputTokens: 2_800, cachedInputTokens: 2_600, outputTokens: 5 } }),
      ];
      const body = `${mentionToken({ kind: 'member', id: agent.id, label: agent.displayName })} keep a note`;
      const root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;
      await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');
      const line = await until(async () => logged.mock.calls.find((args) => args[1] === 'turn'), 'the turn’s line in the log');
      expect(line[2]).toMatchObject({
        spaceId,
        status: 'completed',
        modelCalls: 4,
        peakInputTokens: 2_800,
        inputTokens: 8_000,
        cachedInputTokens: 4_900,
        outputTokens: 65,
        toolResults: 3,
        largestToolResult: { toolName: 'file_read' },
      });
      expect((line[2] as { largestToolResult: { chars: number } }).largestToolResult.chars).toBeGreaterThan(4_000);
      expect(line[2]).not.toHaveProperty('error');
    } finally {
      logged.mockRestore();
    }
  });
});

describe('tool results in context (2026-12-17)', () => {
  // 3,000 lines of 60 characters: more than one read of a file, and more than the loop sends of one result.
  const big = Array.from({ length: 3_000 }, (_, i) => `${String(i + 1).padStart(4, '0')} ${'x'.repeat(55)}`).join('\n');
  const mention = () => mentionToken({ kind: 'member', id: agent.id, label: agent.displayName });
  /** The last tool result the model was sent, as its text. */
  const lastResult = (req: ModelStreamRequest) => (req.messages as unknown as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').at(-1)!.content;
  let root: string;
  let bigId: string;
  let readAssetCall: string;

  it('a file is read a page at a time, a long result is sent as its head and tail, and read_tool_result reads the rest', async () => {
    bigId = ((await gagan().post(`/v1/spaces/${spaceId}/assets`, { path: 'big.md', newContent: big, actingMode: 'direct' })).body as { asset: { id: string } }).asset.id;
    const seen: string[] = [];
    models.script = [
      (req) => {
        expect(req.tools.map((t) => t.name)).toContain('read_tool_result');
        return { calls: [{ name: 'file_read', args: { path: 'big.md' } }] };
      },
      (req) => {
        seen.push(lastResult(req));
        return { calls: [{ name: 'file_read', args: { path: 'big.md', offset: 2_999 } }] };
      },
      (req) => {
        seen.push(lastResult(req));
        // The agent face's read_asset answers with the whole file: 180,000 characters in one result.
        return { calls: [{ name: 'read_asset', args: { spaceId, assetId: bigId } }] };
      },
      (req) => {
        seen.push(lastResult(req));
        const [, id, offset] = lastResult(req).match(/read them with read_tool_result \(toolCallId "([^"]+)", offset (\d+)\)/) ?? [];
        readAssetCall = id!;
        return { calls: [{ name: 'read_tool_result', args: { toolCallId: id, offset: Number(offset) } }] };
      },
      (req) => {
        seen.push(lastResult(req));
        return say(req, 'Read all of big.md.');
      },
      end,
    ];
    root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} read big.md`, actingMode: 'direct' })).body as { message: Message }).message.id;
    await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');

    // file_read: 806 lines of 60 characters fit in 50,000 as the model is sent them, and it says where to go on; the last lines end the file.
    const first = JSON.parse(seen[0]!) as { content: string; lines: string; nextOffset?: number };
    expect(first.lines).toBe('1-806 of 3000');
    expect(first.nextOffset).toBe(807);
    expect(first.content).toBe(big.split('\n').slice(0, 806).join('\n'));
    expect(JSON.parse(seen[1]!)).toMatchObject({ lines: '2999-3000 of 3000', content: big.split('\n').slice(2_998).join('\n') });
    expect(JSON.parse(seen[1]!)).not.toHaveProperty('nextOffset');

    // read_asset: JSON whose content is one long line, sent as its head and tail with a note between them.
    expect(seen[2]!.length).toBeLessThan(52_000);
    expect(seen[2]).toMatch(/\n\[\d+ of this result's \d+ characters are left out here to save context\./);
    expect(seen[2]).toContain('Do not call read_asset again to get them.]\n');
    expect(seen[2]!.trimEnd().endsWith('}')).toBe(true);

    // read_tool_result: the next page of the same stored result, from where the head stopped.
    expect(seen[3]!.startsWith('[read_asset result, characters 40960-90960 of ')).toBe(true);
    expect(seen[3]).toContain('Use offset=90960 to continue.]');
    expect(seen[2]!.slice(40_860, 40_960) + seen[3]!.split('\n')[1]!.slice(0, 100)).toMatch(/^[\dx \\n]+$/);
  });

  // Which earlier results are trimmed is opencode's rule (2026-12-18): the last two turns' stay as they were sent.
  it('the earlier result stays as it was for the next two mentions; after that it is a preview, and read_tool_result still reads it', async () => {
    const earlier = (req: ModelStreamRequest) => (req.messages as unknown as Array<{ role: string; content: string; toolName?: string }>).find((m) => m.role === 'tool' && m.toolName === 'read_asset')!.content;
    const ask = async (text: string, script: Step[], replies: number) => {
      models.script = script;
      await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} ${text}`, threadRoot: root, actingMode: 'direct' });
      await until(async () => (await thread(root)).filter((m) => m.author.memberId === agent.id).length === replies, `reply ${replies}`);
    };
    const seen: string[] = [];
    await ask('what did it start with?', [(req) => (seen.push(earlier(req)), say(req, 'The same.')), end], 2);
    await ask('and how did it end?', [(req) => (seen.push(earlier(req)), say(req, 'The same.')), end], 3);
    let page = '';
    await ask('read it once more', [
      (req) => {
        seen.push(earlier(req));
        return { calls: [{ name: 'read_tool_result', args: { toolCallId: readAssetCall } }] };
      },
      (req) => {
        page = lastResult(req);
        return say(req, 'Read it again.');
      },
      end,
    ], 4);

    // One and two turns on: the head and tail it was sent then, byte for byte.
    expect(seen[0]).toContain('are left out here to save context');
    expect(seen[1]).toBe(seen[0]);
    // Three turns on its turn is no longer one of the last two, and its results are more than the window keeps.
    expect(seen[2]!.length).toBeLessThan(1_000);
    expect(seen[2]).toContain(`Read it with read_tool_result (toolCallId "${readAssetCall}") if you need the full output now; do not call read_asset again to get it.]`);
    expect(page.startsWith('[read_asset result, characters 0-50000 of ')).toBe(true);
  });
});

describe('uploaded documents (2026-12-18)', () => {
  const mention = () => mentionToken({ kind: 'member', id: agent.id, label: agent.displayName });
  const lastResult = (req: ModelStreamRequest) => (req.messages as unknown as Array<{ role: string; content: string }>).filter((m) => m.role === 'tool').at(-1)!.content;
  const upload = async (bytes: Uint8Array, type: string, into = spaceId, as = 'gagan'): Promise<string> => {
    const res = await fetch(`${harbor.url}/v1/spaces/${into}/blobs`, { method: 'PUT', headers: { authorization: `Bearer dev-${as}`, 'content-type': type, 'x-blob-sha256': blobHash(bytes) }, body: bytes as unknown as BodyInit });
    return ((await res.json()) as { blob: { hash: string } }).blob.hash;
  };
  // Sixty pages of forty lines: more than one read.
  const report = pdf(Array.from({ length: 60 }, (_, p) => Array.from({ length: 40 }, (_, l) => `Page ${p + 1} line ${l + 1} of the quarterly report`)));

  it('reads a PDF in the space’s files a part at a time and from a page, and a Word file attached to a message by its link', async () => {
    await gagan().post(`/v1/spaces/${spaceId}/assets`, { path: 'reports/q3.pdf', blob: await upload(report, 'application/pdf'), actingMode: 'direct' });
    await gagan().post(`/v1/spaces/${spaceId}/assets`, { path: 'reports/numbers.xlsx', blob: await upload(Buffer.from('PK\u0003\u0004 a sheet'), 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'), actingMode: 'direct' });
    const memo = `https://${harbor.address}/s/${spaceId}/b/${await upload(docx(['Launch memo', 'We ship on Friday.']), 'application/octet-stream')}?name=${encodeURIComponent('Launch memo.docx')}`;
    const seen: string[] = [];
    const next = (call: { name: string; args: unknown }): Step => (req) => {
      seen.push(lastResult(req));
      return { calls: [call] };
    };
    models.script = [
      (req) => {
        expect(req.systemPrompt).toContain('use read_document');
        // What it could do before: see that the file is there, and nothing of what it says.
        return { calls: [{ name: 'file_read', args: { path: 'reports/q3.pdf' } }] };
      },
      next({ name: 'read_document', args: { path: 'reports/q3.pdf' } }),
      next({ name: 'read_document', args: { path: 'reports/q3.pdf', page: 59 } }),
      next({ name: 'read_document', args: { url: memo } }),
      next({ name: 'read_document', args: { path: 'reports/numbers.xlsx' } }),
      (req) => {
        seen.push(lastResult(req));
        return say(req, 'Read them.');
      },
      end,
    ];
    const body = `${mention()} what do the report and [Launch memo.docx](${memo}) say?`;
    const root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' })).body as { message: Message }).message.id;
    await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');

    expect(JSON.parse(seen[0]!)).toMatchObject({ binary: true, mime: 'application/pdf' });
    expect(JSON.parse(seen[0]!)).not.toHaveProperty('content');

    const first = JSON.parse(seen[1]!) as { name: string; format: string; pages: number; content: string; lines: string; nextOffset: number };
    expect(first).toMatchObject({ name: 'reports/q3.pdf', format: 'pdf', pages: 60 });
    expect(first.content.startsWith('[Page 1 of 60]\nPage 1 line 1 of the quarterly report\n')).toBe(true);
    expect(first.lines).toMatch(/^1-\d+ of 2519$/);
    expect(first.nextOffset).toBeGreaterThan(1_000);
    // A read stays under what the loop sends of one result, so it is not cut a second time.
    expect(seen[1]!.length).toBeLessThan(51_200);
    expect(seen[1]).not.toContain('left out here');

    const fromPage = JSON.parse(seen[2]!) as { content: string; lines: string };
    expect(fromPage.content.startsWith('[Page 59 of 60]\nPage 59 line 1 of')).toBe(true);
    expect(fromPage.content.endsWith('Page 60 line 40 of the quarterly report')).toBe(true);
    expect(fromPage.lines).toBe('2437-2519 of 2519');
    expect(fromPage).not.toHaveProperty('nextOffset');

    expect(JSON.parse(seen[3]!)).toEqual({ name: 'Launch memo.docx', format: 'docx', content: 'Launch memo\nWe ship on Friday.' });
    expect(seen[4]).toBe('Excel files can’t be read yet. Ask for the sheet as a CSV file, which can.');
  });

  it('refuses what it is not given clearly, and a file it may not read', async () => {
    const seen: string[] = [];
    const next = (args: unknown): Step => (req) => {
      seen.push(lastResult(req));
      return { calls: [{ name: 'read_document', args }] };
    };
    // A file uploaded to a private space the agent is not in.
    const privateId = ((await admin().post('/v1/spaces', { name: 'Board', visibility: 'private' })).body as { space: Space }).space.id;
    await turn(false, admin(), privateId);
    const secret = await upload(pdf([['Board only']]), 'application/pdf', privateId, 'ramnique');
    models.script = [
      () => ({ calls: [{ name: 'read_document', args: {} }] }),
      next({ path: 'reports/q3.pdf', url: 'https://x/s/y' }),
      next({ url: 'https://example.com/report.pdf' }),
      next({ path: 'reports/q3.pdf', page: 61 }),
      next({ path: 'tasks.md', page: 1 }),
      next({ path: 'nope.pdf' }),
      next({ url: `https://${harbor.address}/s/${privateId}/b/${secret}?name=board.pdf` }),
      (req) => {
        seen.push(lastResult(req));
        return say(req, 'Could not.');
      },
      end,
    ];
    const root = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} read these`, actingMode: 'direct' })).body as { message: Message }).message.id;
    await until(async () => (await thread(root)).find((m) => m.author.memberId === agent.id), 'the agent’s reply');
    expect(seen[0]).toContain('exactly one of path');
    expect(seen[1]).toContain('exactly one of path');
    expect(seen[2]).toContain('not an attachment’s link');
    expect(seen[3]).toBe('this PDF has 60 pages');
    expect(seen[4]).toBe('only a PDF has pages; read this document by offset');
    expect(seen[5]).toBe('no file at nope.pdf');
    expect(seen[6]).toMatch(/^(forbidden|not_found|not_a_member)/);
    expect(seen[6]).not.toContain('Board only');
  });
});

describe('a long thread is compacted, not forgotten (2026-12-23)', () => {
  const mention = () => mentionToken({ kind: 'member', id: agent.id, label: agent.displayName });
  const start = async (text: string): Promise<string> => ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} ${text}`, actingMode: 'direct' })).body as { message: Message }).message.id;
  const replies = async (root: string) => (await thread(root)).filter((m) => m.author.memberId === agent.id).length;
  /** One more mention in a thread, answered by the script, waited for to its reply. */
  const ask = async (root: string, text: string, script: Step[], n: number) => {
    models.script = script;
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} ${text}`, threadRoot: root, actingMode: 'direct' });
    await until(async () => (await replies(root)) === n, `reply ${n}`);
  };
  const first = async (text: string, script: Step[]): Promise<string> => {
    models.script = script;
    const root = await start(text);
    await until(async () => (await replies(root)) === 1, 'the first reply');
    return root;
  };
  const sent = (req: ModelStreamRequest) => req.messages as unknown as Array<{ role: string; content: unknown; toolName?: string }>;
  // Over pi's trigger for the window Harbor assumes: 200,000 less 16,384.
  const FULL = { inputTokens: 190_000, outputTokens: 50 };
  // A turn that writes a note of about 12,000 tokens and says so: three of them are more than the 20,000 kept.
  const writes = (n: number, last?: StepAnswer['usage']): Step[] => [
    () => ({ calls: [{ name: 'file_write', args: { path: `notes/long-${n}.md`, content: `${n}`.repeat(48_000), reason: 'a long note' } }] }),
    (req) => say(req, `Wrote note ${n}.`),
    () => ({ text: 'Done.', ...(last ? { usage: last } : {}) }),
  ];
  const isSummaryCall = (req: ModelStreamRequest) => req.tools.length === 0 && req.systemPrompt.includes('Do NOT continue the conversation');

  it('past the window, the older part becomes a summary once the reply is posted, and the next turn starts from it', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const root = await first('remember the launch word is HERON. Write note 1.', writes(1));
      await ask(root, 'write note 2', writes(2), 2);
      const summaries: string[] = [];
      await ask(root, 'write note 3', [
        ...writes(3, FULL),
        // The summary of what is older than the cut, then of the earlier part of the request the cut fell in: pi's two calls.
        (req) => {
          expect(isSummaryCall(req)).toBe(true);
          summaries.push(JSON.stringify(req.messages));
          return { text: '## Goal\nKeep three long notes. The launch word is HERON.' };
        },
        (req) => {
          expect(isSummaryCall(req)).toBe(true);
          summaries.push(JSON.stringify(req.messages));
          return { text: '## Original Request\nWrite note 2.' };
        },
      ], 3);
      // The reply was posted before either summary was asked for; the summaries follow it.
      const line = await until(async () => logged.mock.calls.find((args) => args[1] === 'compacted'), 'the compaction’s line in the log');
      expect(line[2]).toMatchObject({ spaceId, threadRootId: root, tokensBefore: 190_050, summarized: true });
      expect(summaries[0]).toContain('remember the launch word is HERON');
      expect(summaries[0]).toContain('<conversation>');
      expect(summaries[1]).toContain('write note 2');
      expect(summaries[1]).not.toContain('HERON');

      // The next turn: the summary, then the newest messages as they were, then the new request.
      let told: ReturnType<typeof sent> = [];
      let firstCall = '';
      await ask(root, 'what is the launch word?', [
        (req) => {
          told = sent(req);
          firstCall = JSON.stringify(models.requests.find((r) => JSON.stringify(r.request.messages).includes('notes/long-1.md'))!.request.messages).match(/"toolCallId":"([^"]+)"/)![1]!;
          // A result from before the compaction is still read by its id.
          return { calls: [{ name: 'read_tool_result', args: { toolCallId: firstCall } }] };
        },
        (req) => {
          expect(String(sent(req).at(-1)!.content)).toContain('notes/long-1.md');
          return say(req, 'HERON.');
        },
        end,
      ], 4);
      expect(told[0]).toMatchObject({ role: 'user' });
      expect(String(told[0]!.content)).toBe(
        'The conversation history before this point was compacted into the following summary:\n\n<summary>\n' +
          '## Goal\nKeep three long notes. The launch word is HERON.\n\n---\n\n**Turn Context (split turn):**\n\n## Original Request\nWrite note 2.' +
          '\n\n<modified-files>\nnotes/long-1.md\n</modified-files>\n</summary>',
      );
      const rest = JSON.stringify(told.slice(1));
      // Kept: note 2's write on, and all of note 3's turn. Gone from context: the first request and note 1.
      expect(told[1]).toMatchObject({ role: 'assistant' });
      expect(rest).toContain('notes/long-2.md');
      expect(rest).toContain('write note 3');
      expect(rest).toContain('what is the launch word?');
      expect(rest).not.toContain('remember the launch word');
      expect(rest).not.toContain('notes/long-1.md');
    } finally {
      logged.mockRestore();
    }
  });

  it('is measured against the window the deployment names for its model', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    models.contextWindow = 60_000;
    try {
      const root = await first('the tree is ELM. Write note 1.', writes(1));
      await ask(root, 'write note 2', writes(2), 2);
      // 50,000 tokens: far under the default window, over this one less pi's reserve.
      await ask(root, 'write note 3', [...writes(3, { inputTokens: 50_000 }), () => ({ text: '## Goal\nELM.' }), () => ({ text: '## Original Request\nNote 2.' })], 3);
      const line = await until(async () => logged.mock.calls.find((args) => args[1] === 'compacted'), 'the compaction’s line in the log');
      expect(line[2]).toMatchObject({ threadRootId: root, tokensBefore: 50_000, summarized: true });
    } finally {
      delete models.contextWindow;
      logged.mockRestore();
    }
  });

  it('after twenty turns the chain is ended, and the next turn starts from all of it with no summary', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const root = await first('the door code is 4471. Say ok.', [(req) => say(req, 'ok 1'), end]);
      for (let n = 2; n <= 20; n++) await ask(root, `say ok ${n}`, [(req) => say(req, `ok ${n}`), end], n);
      const line = await until(async () => logged.mock.calls.find((args) => args[1] === 'compacted'), 'the line in the log');
      expect(line[2]).toMatchObject({ threadRootId: root, summarized: false });
      // No model was asked for a summary: the script is spent by the turns alone.
      expect(models.script).toHaveLength(0);
      let told = '';
      await ask(root, 'what is the door code?', [(req) => ((told = JSON.stringify(req.messages)), say(req, '4471')), end], 21);
      // Until 2026-12-23 this turn began with nothing. It is told the first message still, word for word.
      expect(told).toContain('the door code is 4471');
      expect(told).toContain('say ok 20');
      expect(told).not.toContain('compacted into the following summary');
      // And the thread goes on from there.
      await ask(root, 'and again?', [(req) => ((told = JSON.stringify(req.messages)), say(req, '4471')), end], 22);
      expect(told).toContain('the door code is 4471');
      expect(told).toContain('what is the door code?');
    } finally {
      logged.mockRestore();
    }
  });

  it('a summary that fails leaves the thread as it was', async () => {
    const logged = vi.spyOn(console, 'log').mockImplementation(() => {});
    try {
      const root = await first('the colour is TEAL. Write note 1.', writes(1));
      await ask(root, 'write note 2', writes(2), 2);
      // The summary stops at the model's length limit: partial, so it is not kept.
      await ask(root, 'write note 3', [...writes(3, FULL), () => ({ text: '## Goal\nKeep thr', finishReason: 'length' })], 3);
      const line = await until(async () => logged.mock.calls.find((args) => args[1] === 'compaction failed'), 'the failure’s line in the log');
      expect(line[2]).toMatchObject({ threadRootId: root, error: expect.stringContaining('length limit') });
      let told = '';
      await ask(root, 'what colour?', [(req) => ((told = JSON.stringify(req.messages)), say(req, 'TEAL')), end], 4);
      expect(told).toContain('the colour is TEAL');
      expect(told).not.toContain('compacted into the following summary');
    } finally {
      logged.mockRestore();
    }
  });

  it('a message that arrives while the summary is being written does not wait for it, and the stale summary is dropped', async () => {
    const root = await first('the animal is OTTER. Write note 1.', writes(1));
    await ask(root, 'write note 2', writes(2), 2);
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    await ask(root, 'write note 3', [
      ...writes(3, FULL),
      async () => {
        asked = true;
        await held;
        return { text: '## Goal\nlate' };
      },
      () => ({ text: '## Original Request\nlate' }),
    ], 3);
    await until(async () => asked, 'the summary call');
    // The summary is still being written: the next mention is answered from the chain as it is.
    const waiting = models.script;
    let told = '';
    models.script = [(req) => ((told = JSON.stringify(req.messages)), say(req, 'OTTER')), end];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${mention()} which animal?`, threadRoot: root, actingMode: 'direct' });
    await until(async () => (await replies(root)) === 4, 'the reply, with the summary unfinished');
    expect(told).toContain('the animal is OTTER');
    // The summary finishes, for a chain that has moved on, and is dropped: the turn after starts from the chain.
    models.script = waiting;
    release();
    await new Promise((r) => setTimeout(r, 100));
    await ask(root, 'and again?', [(req) => ((told = JSON.stringify(req.messages)), say(req, 'OTTER')), end], 5);
    expect(told).toContain('the animal is OTTER');
    expect(told).toContain('which animal?');
    expect(told).not.toContain('compacted into the following summary');
  });
});

describe('a wake-up (2026-12-05)', () => {
  const soon = (ms: number) => new Date(Date.now() + ms).toISOString();
  const tool = async (name: string, args: Record<string, unknown>) => {
    const res = await mcp.callTool({ name, arguments: args });
    return { isError: res.isError === true, text: (res.content as Array<{ text: string }>).map((c) => c.text).join('\n') };
  };

  /** Harbor's own record of a wake-up: its next start and latest run. Never on the wire. */
  const read = async (id: string) => {
    const wakeUp = (await harbor.store.listWakeUpStates(spaceId, [id])).get(id);
    return wakeUp ? { wakeUp } : {};
  };
  const onCalendar = async (id: string): Promise<CalendarEntry | undefined> => {
    const body = (await gagan().get(`/v1/spaces/${spaceId}/calendar?from=${encodeURIComponent(soon(-3_600_000))}&to=${encodeURIComponent(soon(300 * 86_400_000))}`)).body as { entries: CalendarEntry[] };
    return body.entries.find((e) => e.id === id);
  };

  it('is a timed entry in a space that has an agent, on both faces; turned off, it is an ordinary entry again', async () => {
    const allDay = await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Digest', allDay: true, start: '2027-01-04', timeZone: 'UTC', wakesSpaceAgent: true, actingMode: 'direct' });
    expect(allDay.body).toMatchObject({ code: 'invalid_request' });
    // Design's agent is off: there is no one to wake.
    const none = await tool('create_calendar_entry', { spaceId: otherSpaceId, title: 'Digest', start: '2027-01-04T09:00:00Z', timeZone: 'UTC', wakesSpaceAgent: true });
    expect(none).toMatchObject({ isError: true });
    expect(none.text).toContain('no agent of its own');

    const made = await tool('create_calendar_entry', { spaceId, title: 'Far off', start: '2027-01-04T09:00:00Z', timeZone: 'UTC', wakesSpaceAgent: true });
    expect(made.isError).toBe(false);
    const entry = (JSON.parse(made.text) as { entry: { id: string; wakesSpaceAgent?: boolean } }).entry;
    expect(entry.wakesSpaceAgent).toBe(true);
    // Harbor keeps when it runs next; the calendar tells the entry and nothing of its runs (2026-12-09).
    expect((await read(entry.id)).wakeUp).toEqual({ nextRunAt: '2027-01-04T09:00:00.000Z' });
    expect(Object.keys((await onCalendar(entry.id))!).filter((k) => /wakeUp|nextRun|lastRun/.test(k))).toEqual([]);
    // Tagging someone posts its card, which says what it does in place of "nothing runs".
    const tagged = (await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Weekly report', start: '2027-01-04T09:00:00Z', timeZone: 'UTC', attendees: ['ramnique'], wakesSpaceAgent: true, actingMode: 'direct' })).body as { message: Message };
    expect(tagged.message.body).toContain('wakes the space’s agent');
    expect(tagged.message.body).not.toContain('nothing runs');
    const events = (await eventsOf('calendar_entry')).length;
    // Said again it changes nothing; made all-day it is refused; turned off the flag is gone.
    await gagan().post(`/v1/spaces/${spaceId}/calendar/${entry.id}`, { wakesSpaceAgent: true, actingMode: 'direct' });
    expect(await eventsOf('calendar_entry')).toHaveLength(events);
    expect((await gagan().post(`/v1/spaces/${spaceId}/calendar/${entry.id}`, { allDay: true, start: '2027-01-04', actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request' });
    const off = (await gagan().post(`/v1/spaces/${spaceId}/calendar/${entry.id}`, { wakesSpaceAgent: false, actingMode: 'direct' })).body as { entry: Record<string, unknown> };
    expect(off.entry).not.toHaveProperty('wakesSpaceAgent');
    expect(await read(entry.id)).not.toHaveProperty('wakeUp');
    expect(await eventsOf('calendar_entry')).toHaveLength(events + 1);
  });

  it('starts a turn when the entry starts: told the entry and no history, with nothing posted but what the agent posts', async () => {
    const before = models.requests.length;
    const messages = (await eventsOf('message')).length;
    models.script = [
      (req) => {
        const told = JSON.stringify(req.messages);
        expect(told).toContain('scheduled wake-up \\"Morning digest\\"');
        expect(told).toContain('Post what changed in tasks.md since yesterday.');
        expect(told).toContain(mentionToken({ kind: 'member', id: 'gagan', label: 'Gagan' }));
        // No thread, and nothing of the turns before it.
        expect(told).not.toContain('Thread root id');
        expect(told).not.toContain('start a task list with the web login fix');
        return { calls: [{ name: 'post_message', args: { spaceId, body: 'Digest: one open task, the web login fix.' } }] };
      },
      end,
    ];
    // With a length, so the entry is still going on at the next reads of the calendar: it must not start again.
    const made = await gagan().post(`/v1/spaces/${spaceId}/calendar`, {
      title: 'Morning digest', description: 'Post what changed in tasks.md since yesterday.', start: soon(300), end: soon(600_000), timeZone: 'UTC',
      recurrence: { freq: 'daily' }, wakesSpaceAgent: true, actingMode: 'direct',
    });
    expect(made.status).toBe(200);
    const id = (made.body as { entry: CalendarEntry }).entry.id;
    const first = (await read(id)).wakeUp!.nextRunAt!;
    // The entry tags no one, so making it posts nothing.
    expect(await eventsOf('message')).toHaveLength(messages);

    const posted = await until(async () => (await eventsOf('message')).map((e) => (e.event as { message: Message }).message).find((m) => m.body.startsWith('Digest:')), 'the digest');
    expect(posted).toMatchObject({ author: { memberId: agent.id } });
    expect(posted.threadRoot).toBeUndefined();
    await until(async () => models.requests.length === before + 2, 'the turn’s end');
    await new Promise((r) => setTimeout(r, 200));
    expect(models.requests).toHaveLength(before + 2);
    expect(await eventsOf('message')).toHaveLength(messages + 1);
    // Its run is on record, and the rule has moved on to tomorrow's start.
    const state = await until(async () => { const w = (await read(id)).wakeUp!; return w.lastRun?.status === 'completed' && w; }, 'the run’s record');
    expect(state.lastRun).toMatchObject({ scheduledFor: first, status: 'completed' });
    // A repeat keeps its wall-clock time to the second, so tomorrow's start is the day after, less the first one's milliseconds.
    expect(Math.abs(Date.parse(state.nextRunAt!) - Date.parse(first) - 86_400_000)).toBeLessThan(1_000);
  });

  it('a run that fails is tried again after a wait, and given up on after three tries, with its error told', async () => {
    const before = models.requests.length;
    // The model fails twice, then answers: the third try ends the run well.
    models.script = [() => { throw new Error('model down'); }, () => { throw new Error('model down'); }, end];
    const made = await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Flaky', start: soon(200), timeZone: 'UTC', wakesSpaceAgent: true, actingMode: 'direct' });
    const id = (made.body as { entry: CalendarEntry }).entry.id;
    const retried = await until(async () => { const r = (await read(id)).wakeUp!.lastRun; return r?.status === 'pending' && !!r.error && r; }, 'a run waiting to be retried');
    expect(retried.error).toContain('model down');
    const messages = (await eventsOf('message')).length;
    await until(async () => (await read(id)).wakeUp!.lastRun?.status === 'completed', 'the third try');
    expect(models.requests).toHaveLength(before + 3);
    // It recovered, so nobody is told anything.
    expect(await eventsOf('message')).toHaveLength(messages);
    // A one-off has no next run once its start has passed.
    expect((await read(id)).wakeUp).not.toHaveProperty('nextRunAt');

    // Three failures end it: failed for good, the error kept, and no fourth try.
    models.script = [];
    const doomed = ((await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Doomed', start: soon(200), timeZone: 'UTC', wakesSpaceAgent: true, actingMode: 'direct' })).body as { entry: CalendarEntry }).entry.id;
    const failed = await until(async () => { const r = (await read(doomed)).wakeUp!.lastRun; return r?.status === 'failed' && r; }, 'the run given up on');
    expect(failed.error).toContain('the script ran out');
    // Given up on, the agent says so in the space, once, as a new root, in fixed words.
    const said = await until(async () => (await eventsOf('message')).map((e) => (e.event as { message: Message }).message).filter((m) => m.body.includes('“Doomed”')), 'the agent saying it failed');
    expect(said).toHaveLength(1);
    expect(said[0]).toMatchObject({ author: { memberId: agent.id } });
    expect(said[0]!.threadRoot).toBeUndefined();
    expect(said[0]!.body).toContain('after 3 tries');
    expect(said[0]!.body).toContain('the script ran out');
    expect(models.requests).toHaveLength(before + 6);
    await new Promise((r) => setTimeout(r, 200));
    expect(models.requests).toHaveLength(before + 6);
  });

  it('a deleted wake-up, or one turned off, is owed nothing', async () => {
    const before = models.requests.length;
    models.script = [];
    const a = ((await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Gone', start: soon(250), timeZone: 'UTC', wakesSpaceAgent: true, actingMode: 'direct' })).body as { entry: CalendarEntry }).entry.id;
    const b = ((await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Off', start: soon(250), timeZone: 'UTC', wakesSpaceAgent: true, actingMode: 'direct' })).body as { entry: CalendarEntry }).entry.id;
    await gagan().post(`/v1/spaces/${spaceId}/calendar/${a}/delete`, { actingMode: 'direct' });
    await gagan().post(`/v1/spaces/${spaceId}/calendar/${b}`, { wakesSpaceAgent: false, actingMode: 'direct' });
    await new Promise((r) => setTimeout(r, 500));
    expect(models.requests).toHaveLength(before);
  });

  it('an entry that does not wake it starts nothing', async () => {
    const before = models.requests.length;
    models.script = [];
    await gagan().post(`/v1/spaces/${spaceId}/calendar`, { title: 'Standup', start: soon(100), timeZone: 'UTC', actingMode: 'direct' });
    await new Promise((r) => setTimeout(r, 300));
    expect(models.requests).toHaveLength(before);
  });
});

describe('its name', () => {
  const nameOf = async (id: string) => ((await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] }).members.find((m) => m.id === id)?.displayName;

  it('follows the space’s renames while it is the default, and stops once its owner names it', async () => {
    await admin().post(`/v1/spaces/${spaceId}/rename`, { name: 'Platform', actingMode: 'direct' });
    expect(await nameOf(agent.id)).toBe('Platform agent');
    expect((await admin().put(`/v1/agents/${agent.id}/name`, { displayName: 'Scout' })).status).toBe(200);
    await admin().post(`/v1/spaces/${spaceId}/rename`, { name: 'Engineering', actingMode: 'direct' });
    expect(await nameOf(agent.id)).toBe('Scout');
  });
});

describe('off', () => {
  it('deletes the agent over the agent face, and revokes its key', async () => {
    const result = await mcp.callTool({ name: 'set_space_agent', arguments: { spaceId, enabled: false } });
    expect(result.isError).toBeFalsy();
    expect((await spaceOf()).agentId).toBeUndefined();
    expect(billing.keys.get(agent.id)!.revoked).toBe(true);
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    expect(roster.members.find((m) => m.id === agent.id)).toBeUndefined();
    expect(await eventsOf('space_agent_changed')).toHaveLength(2);
  });

  it('on again with a name: the admin names the new agent', async () => {
    const space = ((await admin().post(`/v1/spaces/${spaceId}/agent`, { enabled: true, name: '  Ops   helper ', actingMode: 'direct' })).body as { space: Space }).space;
    const roster = (await gagan().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] };
    expect(roster.members.find((m) => m.id === space.agentId)!.displayName).toBe('Ops helper');
  });
});

describe('the space agent as an autonomous space’s DRI (2026-12-02)', () => {
  it('is the DRI when a person makes an autonomous space and names none, admin or not (2026-12-20)', async () => {
    const made = await admin().post('/v1/spaces', { name: 'Growth', autonomous: { charter: 'More of the right customers.' } });
    expect(made.body).toMatchObject({ space: { name: 'Growth' } });
    const space = (made.body as { space: Space }).space;
    expect(space.agentId).toBeDefined();
    expect(space).toMatchObject({ autonomous: true, dri: space.agentId });
    // A member who is no admin has it too: the agent is theirs, and bills to them (Arjun: "let anyone create one run by its own agent").
    const priya = restClient(harbor, 'dev-priya');
    await priya.get('/v1/me');
    await harbor.store.putIdentity(ISSUER, '9b2f4c1e-0000-4000-8000-000000000002', 'priya');
    const theirs = (await priya.post('/v1/spaces', { name: 'Ops', autonomous: {} })).body as { space: Space };
    expect(theirs.space).toMatchObject({ name: 'Ops', autonomous: true, dri: theirs.space.agentId });
    expect((await harbor.store.getMember(theirs.space.agentId!))!.ownerId).toBe('priya');
    // One Rowboat can't bill gets the space, regular, and is told why.
    const nobody = restClient(harbor, 'dev-unbilled');
    await nobody.get('/v1/me');
    const unbilled = await nobody.post('/v1/spaces', { name: 'Unbilled', autonomous: {} });
    expect(unbilled.status).toBe(400);
    expect((unbilled.body as { message: string }).message).toContain('was made as a regular space');
    const left = ((await nobody.get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((sp) => sp.name === 'Unbilled')!;
    expect(left.autonomous).toBeFalsy();
  });


  it('never runs another space: a space agent is the DRI of its own space only', async () => {
    const first = (await spaceOf()).agentId ?? ((await turn(true)).body as { space: Space }).space.agentId!;
    const r = await admin().put(`/v1/spaces/${otherSpaceId}/autonomy`, { dri: first, actingMode: 'direct' });
    expect(r.status).toBe(400);
    expect((r.body as { message: string }).message).toContain('works only in its space');
    expect((await admin().put(`/v1/spaces/${spaceId}/autonomy`, { dri: first, actingMode: 'direct' })).status).toBe(200);
  });
});

// Meeting it without a mention (2026-12-02, "agent onboarding" in rowboat):
// alone in a space with its own agent, a person's every message reaches it;
// a second person ends that. And a reply in a thread an agent started goes to
// that agent while its message is the thread's latest.
describe('without a mention', () => {
  let soloId: string;
  let solo: Member;
  const invocationsIn = async (id: string, root: string) =>
    ((await admin().get(`/v1/spaces/${id}/invocations?threadRootId=${root}`)).body as { invocations: Array<{ agentId: string; trigger: { authorId: string } }> }).invocations;
  const post = (client: ReturnType<typeof admin>, id: string, body: string, threadRoot?: string) =>
    client.post(`/v1/spaces/${id}/messages`, { body, actingMode: 'direct', ...(threadRoot ? { threadRoot } : {}) }).then((r) => (r.body as { message: Message }).message);

  it('alone with it: the hello says just to type, and a message in the stream reaches it', async () => {
    soloId = ((await admin().post('/v1/spaces', { name: 'Solo' })).body as { space: Space }).space.id;
    const space = ((await turn(true, admin(), soloId)).body as { space: Space }).space;
    solo = ((await admin().get(`/v1/spaces/${soloId}/members`)).body as { members: Member[] }).members.find((m) => m.id === space.agentId)!;
    const events = await harbor.store.listEventsAfter(soloId, 0);
    const hello = events.map((e) => e.event).filter((e): e is { type: 'message'; message: Message } => e.type === 'message').find((e) => e.message.author.memberId === solo.id)!;
    expect(hello.message.body).toContain('Just type here');

    models.script = [(req) => {
      expect(req.systemPrompt).toContain('every message they send reaches you');
      return say(req, 'Hi! What is it for?');
    }, end];
    const msg = await post(admin(), soloId, 'hello there');
    expect((await invocationsIn(soloId, msg.id)).map((i) => i.agentId)).toEqual([solo.id]);
    await until(async () => ((await admin().get(`/v1/spaces/${soloId}/threads/${msg.id}`)).body as { messages: Message[] }).messages.some((m) => m.author.memberId === solo.id), 'its answer');
  });

  it('sent to people only, it does not', async () => {
    const msg = (await admin().post(`/v1/spaces/${soloId}/messages`, { body: 'note to self', actingMode: 'direct', peopleOnly: true })).body as { message: Message };
    expect(await invocationsIn(soloId, msg.message.id)).toEqual([]);
  });

  it('a second person ends it: a message in the stream reaches no one', async () => {
    await admin().post(`/v1/spaces/${soloId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
    const msg = await post(admin(), soloId, 'welcome Gagan');
    expect(await invocationsIn(soloId, msg.id)).toEqual([]);
  });

  it('a reply in a thread the agent started reaches it while its message is the latest', async () => {
    // The agent's hello is a thread root it started.
    const hello = (await harbor.store.listEventsAfter(soloId, 0)).map((e) => e.event)
      .filter((e): e is { type: 'message'; message: Message } => e.type === 'message')
      .find((e) => e.message.author.memberId === solo.id && !e.message.threadRoot)!.message;
    models.script = [(req) => say(req, 'Noted.'), end];
    const reply = await post(gagan(), soloId, 'it is for the launch', hello.id);
    const invs = await invocationsIn(soloId, hello.id);
    expect(invs.filter((i) => i.trigger.authorId === 'gagan').map((i) => i.agentId)).toEqual([solo.id]);
    await until(async () => ((await admin().get(`/v1/spaces/${soloId}/threads/${hello.id}`)).body as { messages: Message[] }).messages.some((m) => m.author.memberId === solo.id && m.offset > reply.offset), 'its answer');
    // Once a person answers in between, a reply is to people.
    await post(admin(), soloId, 'yes, the launch', hello.id);
    const late = await post(gagan(), soloId, 'agreed', hello.id);
    expect((await invocationsIn(soloId, hello.id)).filter((i) => (i as { trigger: { messageId?: string } }).trigger.messageId === late.id)).toEqual([]);
  });
});
