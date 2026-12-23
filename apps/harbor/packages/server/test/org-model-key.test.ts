import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { mentionToken, type Member, type Message, type OrgModel, type OrgModelKey, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import { openRouterApi, pickModel } from '../src/openrouter.js';
import type { RunningHarbor } from '../src/server.js';
import { restClient, startTestHarbor } from './helpers.js';

// An org's own OpenRouter key (spec §8 The space agent, 2026-12-20), over the
// wire against a stand-in for OpenRouter: an admin sets it and it is checked
// and sealed, a model is chosen from what the key reaches, and from then on
// the space agent's turns call OpenRouter on that key and not Rowboat's
// gateway, until the key is cleared.

const ISSUER = 'https://auth.example.com';
const GOOD = 'sk-or-v1-org-key-abcd';
const OPENAI_ONLY = 'sk-or-v1-openai-only-wxyz';
const BROKE = 'sk-or-v1-broke-0000';

const catalogue = [
  { id: 'anthropic/claude-sonnet-5.5', name: 'Anthropic: Claude Sonnet 5.5', supported_parameters: ['tools', 'temperature'] },
  { id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol', supported_parameters: ['tools'] },
  { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna', supported_parameters: ['tools'] },
  { id: 'some/no-tools', name: 'No tools', supported_parameters: ['temperature'] },
];

let openRouter: Server;
let openRouterUrl: string;
const listed: string[] = [];
const called: Array<{ auth: string | undefined; model: string }> = [];

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(_customer: string, input: { ref: string }) {
    return { key: `rbg_${input.ref}`, hint: 'abcd' };
  }
  async revokeGatewayKey() {}
}

/** Rowboat's gateway: every call it gets is kept, and each answers with nothing more to do. */
class GatewayModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: Array<{ key: string | undefined }> = [];
  registry(key: string | undefined): IModelRegistry {
    return { resolve: async (descriptor) => ({ descriptor, encodeMessages: (messages) => messages as never, stream: (request) => this.step(key, request) }) };
  }
  private async *step(key: string | undefined, _request: ModelStreamRequest): AsyncGenerator<LlmStreamEvent> {
    this.requests.push({ key });
    yield { type: 'completed', message: { role: 'assistant', content: [{ type: 'text', text: 'Done.' }] }, finishReason: 'stop', usage: {} };
  }
}

let harbor: RunningHarbor;
let gateway: GatewayModels;
let spaceId: string;
let agent: Member;
const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** Mention the space's agent and wait for the turn to end; answers how it ended. */
async function ask(text: string): Promise<{ state: string; error?: string }> {
  const me = mentionToken({ kind: 'member', id: agent.id, label: agent.displayName });
  const posted = ((await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `${me} ${text}`, actingMode: 'direct' })).body as { message: Message }).message;
  return until(async () => {
    const all = ((await gagan().get(`/v1/spaces/${spaceId}/invocations`)).body as { invocations: Array<{ trigger: { messageId: string }; state: string; error?: string }> }).invocations;
    const mine = all.find((i) => i.trigger.messageId === posted.id);
    return mine && ['done', 'failed', 'cancelled'].includes(mine.state) ? mine : undefined;
  }, 'the turn to end');
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'e'.repeat(64);
  openRouter = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      const auth = req.headers.authorization;
      if (req.url === '/api/v1/models/user') {
        listed.push(auth ?? '');
        if (![GOOD, OPENAI_ONLY, BROKE].some((k) => auth === `Bearer ${k}`)) return void res.writeHead(401).end('{"error":{"message":"No auth credentials found"}}');
        res.writeHead(200, { 'content-type': 'application/json' });
        return void res.end(JSON.stringify({ data: auth === `Bearer ${OPENAI_ONLY}` ? catalogue.filter((m) => !m.id.startsWith('anthropic/')) : catalogue }));
      }
      if (auth === `Bearer ${BROKE}`) return void res.writeHead(402, { 'content-type': 'application/json' }).end('{"error":{"message":"Insufficient credits","code":402}}');
      called.push({ auth, model: (JSON.parse(raw) as { model: string }).model });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      res.write(`data: ${JSON.stringify({ id: 'gen-1', model: 'x', created: 0, object: 'chat.completion.chunk', choices: [{ index: 0, delta: { role: 'assistant', content: 'Done.' }, finish_reason: null }] })}\n\n`);
      res.write(`data: ${JSON.stringify({ id: 'gen-1', model: 'x', created: 0, object: 'chat.completion.chunk', choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1, total_tokens: 4 } })}\n\n`);
      res.end('data: [DONE]\n\n');
    });
  });
  await new Promise<void>((r) => openRouter.listen(0, r));
  openRouterUrl = `http://localhost:${(openRouter.address() as AddressInfo).port}/api/v1`;

  gateway = new GatewayModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models: gateway, billing: new FakeBilling(), pollMs: 20 },
    openRouter: openRouterApi(openRouterUrl),
  });
  await harbor.store.putIdentity(ISSUER, '9b2f4c1e-0000-4000-8000-000000000001', 'ramnique');
  const space = ((await admin().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space;
  spaceId = space.id;
  await admin().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  agent = ((await admin().get(`/v1/spaces/${spaceId}/members`)).body as { members: Member[] }).members.find((m) => m.id === space.agentId)!;
});

afterAll(async () => {
  await harbor.close();
  await new Promise<void>((r) => openRouter.close(() => r()));
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('choosing a model for a key', () => {
  const m = (id: string): OrgModel => ({ id, name: id });
  it('takes the first preferred model the key reaches, else OpenRouter’s own router', () => {
    expect(pickModel([m('openai/gpt-6.2-sol'), m('anthropic/claude-sonnet-5.5')])).toBe('anthropic/claude-sonnet-5.5');
    expect(pickModel([m('openai/gpt-6-luna'), m('openai/gpt-6.2-sol')])).toBe('openai/gpt-6.2-sol');
    expect(pickModel([m('meta/llama')])).toBe('openrouter/auto');
    expect(pickModel([])).toBe('openrouter/auto');
  });
});

describe('the org’s own OpenRouter key', () => {
  it('is an admin’s: a member can’t read, set, list or clear it', async () => {
    expect((await gagan().get('/v1/org/model-key')).status).toBe(403);
    expect((await gagan().put('/v1/org/model-key', { key: GOOD })).status).toBe(403);
    expect((await gagan().get('/v1/org/model-key/models')).status).toBe(403);
    expect((await gagan().delete('/v1/org/model-key')).status).toBe(403);
    expect(listed).toEqual([]);
  });

  it('starts absent, and the agent’s turns go to Rowboat’s gateway on the agent’s key', async () => {
    expect((await admin().get('/v1/org/model-key')).body).toEqual({});
    expect((await admin().get('/v1/org/model-key/models')).status).toBe(400);
    expect((await admin().put('/v1/org/model-key', { model: 'openai/gpt-6.2-sol' })).status).toBe(400);
    expect((await ask('hello')).state).toBe('done');
    expect(gateway.requests).toEqual([{ key: `rbg_${agent.id}` }]);
    expect(called).toEqual([]);
  });

  it('refuses a key OpenRouter refuses, and keeps nothing', async () => {
    const res = await admin().put('/v1/org/model-key', { key: 'sk-or-v1-wrong' });
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).toContain('OpenRouter refused this key');
    expect((await admin().get('/v1/org/model-key')).body).toEqual({});
  });

  it('keeps a good key sealed, shows its last characters, and chooses a model the key reaches', async () => {
    const set = await admin().put('/v1/org/model-key', { key: OPENAI_ONLY });
    expect(set.status).toBe(200);
    const modelKey = (set.body as { modelKey: OrgModelKey }).modelKey;
    // No Anthropic on this key: the next in the list it does reach.
    expect(modelKey).toMatchObject({ provider: 'openrouter', keyHint: '…wxyz', model: 'openai/gpt-6.2-sol', setBy: 'ramnique' });
    expect(JSON.stringify(set.body)).not.toContain(OPENAI_ONLY);
    expect((await admin().get('/v1/org/model-key')).body).toEqual({ modelKey });
    const stored = await harbor.store.getOrgModelKey();
    expect(stored!.sealed).toMatch(/^v1\./);
    expect(stored!.sealed).not.toContain(OPENAI_ONLY);
  });

  it('lists the models the key reaches that can call tools', async () => {
    const models = ((await admin().get('/v1/org/model-key/models')).body as { models: OrgModel[] }).models;
    expect(models).toEqual([
      { id: 'openai/gpt-6.2-sol', name: 'OpenAI: GPT-6.2 Sol' },
      { id: 'openai/gpt-6-luna', name: 'OpenAI: GPT-6 Luna' },
    ]);
    expect(listed.at(-1)).toBe(`Bearer ${OPENAI_ONLY}`);
  });

  it('an admin changes the model to one the key reaches, and no other', async () => {
    expect((await admin().put('/v1/org/model-key', { model: 'anthropic/claude-sonnet-5.5' })).status).toBe(400);
    expect((await admin().put('/v1/org/model-key', { model: 'some/no-tools' })).status).toBe(400);
    const changed = ((await admin().put('/v1/org/model-key', { model: 'openai/gpt-6-luna' })).body as { modelKey: OrgModelKey }).modelKey;
    expect(changed).toMatchObject({ keyHint: '…wxyz', model: 'openai/gpt-6-luna' });
    // The same again writes nothing.
    const again = ((await admin().put('/v1/org/model-key', { model: 'openai/gpt-6-luna' })).body as { modelKey: OrgModelKey }).modelKey;
    expect(again.setAt).toBe(changed.setAt);
    expect(((await admin().put('/v1/org/model-key', { model: 'openrouter/auto' })).body as { modelKey: OrgModelKey }).modelKey.model).toBe('openrouter/auto');
  });

  it('a new key keeps the org’s model when it reaches it', async () => {
    await admin().put('/v1/org/model-key', { model: 'openai/gpt-6-luna' });
    const replaced = ((await admin().put('/v1/org/model-key', { key: GOOD })).body as { modelKey: OrgModelKey }).modelKey;
    expect(replaced).toMatchObject({ keyHint: '…abcd', model: 'openai/gpt-6-luna' });
  });

  it('with a key set, the agent’s turn calls OpenRouter on it and not the gateway', async () => {
    const before = gateway.requests.length;
    expect((await ask('hello again')).state).toBe('done');
    expect(called).toEqual([{ auth: `Bearer ${GOOD}`, model: 'openai/gpt-6-luna' }]);
    expect(gateway.requests.length).toBe(before);
  });

  it('says so when the org’s OpenRouter account is out of credits', async () => {
    await admin().put('/v1/org/model-key', { key: BROKE });
    const ended = await ask('and again');
    expect(ended.state).toBe('failed');
    expect(ended.error).toContain('this org’s OpenRouter account is out of credits');
  });

  it('cleared, the turns are the gateway’s again', async () => {
    expect((await admin().delete('/v1/org/model-key')).status).toBe(200);
    expect((await admin().delete('/v1/org/model-key')).status).toBe(200);
    expect((await admin().get('/v1/org/model-key')).body).toEqual({});
    const before = gateway.requests.length;
    expect((await ask('one more')).state).toBe('done');
    expect(gateway.requests.length).toBe(before + 1);
    expect(called.length).toBe(1);
  });
});
