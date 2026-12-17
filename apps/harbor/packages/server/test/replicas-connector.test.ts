import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { routes, type Invocation, type Member, type Message } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { SILENT_TURN } from '../src/connectors/replicas/connector.js';
import { replicasPlatform } from '../src/connectors/replicas/index.js';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import { claudeTurn, codexTurn, FakeReplicas } from './fake-replicas.js';
import { agentClient, freshStore, restClient } from './helpers.js';

// The Replicas connector (spec §8 Connectors, 2026-09-30), end to end: a real
// Harbor running the connector against a stand-in Replicas built from its
// OpenAPI. What people see is Harbor's (invocation states, the answer, 👀);
// what Replicas gets is the fake's record of every call.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
const original = PLATFORMS.replicas;
let fake: FakeReplicas;

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/** A Harbor on a store that outlives it, with a space, two people, and helpers. */
class Org {
  harbor!: RunningHarbor;
  spaceId = '';
  constructor(private readonly store: Awaited<ReturnType<typeof freshStore>>) {}

  async start(): Promise<this> {
    this.harbor = await startHarbor({
      store: this.store.store,
      orgName: 'Rowboat Labs',
      // A second space: a one-space org is a group chat, where DMs are off (2026-10-07).
      seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
      seedMembers: [
        { id: 'ramnique', displayName: 'Ramnique' },
        { id: 'harsh', displayName: 'Harsh' },
      ],
      blobs: new MemoryBlobStore(),
    });
    harbors.add(this.harbor);
    return this;
  }
  as(token: string) {
    return restClient(this.harbor, token);
  }
  async space(): Promise<string> {
    this.spaceId = (await this.as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
    await this.as('dev-ramnique').post(`/v1/spaces/${this.spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
    return this.spaceId;
  }
  async agent(kind: string, name: string): Promise<Member> {
    const created = await this.as('dev-ramnique').post('/v1/agents', { displayName: name, kind, connection: 'replicas', credential: 'rpl_good' });
    expect(created.status).toBe(200);
    await this.as('dev-ramnique').post(`/v1/spaces/${this.spaceId}/members`, { memberIds: [created.body.agent.id], actingMode: 'direct' });
    return created.body.agent;
  }
  async post(body: string, extra: Record<string, unknown> = {}, token = 'dev-harsh', spaceId = this.spaceId) {
    const r = await this.as(token).post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct', ...extra });
    expect(r.status).toBe(200);
    return routes.postMessage.response.parse(r.body);
  }
  async invocation(id: string, spaceId = this.spaceId): Promise<Invocation | undefined> {
    return ((await this.as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).find((i) => i.id === id);
  }
  async ended(id: string, spaceId = this.spaceId): Promise<Invocation> {
    return until(async () => {
      const i = await this.invocation(id, spaceId);
      return i && ['done', 'failed', 'cancelled'].includes(i.state) ? i : undefined;
    }, `invocation ${id} to end`);
  }
  async thread(rootId: string, spaceId = this.spaceId): Promise<Message[]> {
    return (await this.as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${rootId}`)).body.messages;
  }
}

const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

/** Every Harbor running in this file: the fake agent posts its reply in whichever holds the space. */
const harbors = new Set<RunningHarbor>();

/**
 * The agent's reply, as a coding agent that follows its prompt posts it (2026-12-10: a turn that
 * posts nothing fails): with post_message, as the agent the prompt names, where it says to.
 */
async function reply(told: string): Promise<void> {
  const agentId = [...told.matchAll(/You are \[@[^\]]*\]\(#member:([^)]+)\)/g)].at(-1)?.[1];
  const where = [...told.matchAll(/Use post_message with spaceId (\S+) and threadRoot (\S+?)[ .,]/g)].at(-1);
  if (!agentId || !where) return;
  for (const harbor of harbors) {
    try {
      await harbor.service.postMessage({ memberId: agentId, agent: true }, where[1]!, { body: 'Answered.', threadRoot: where[2]!, actingMode: 'direct' });
      return;
    } catch {
      // Not this Harbor's space.
    }
  }
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'b'.repeat(64);
  fake = await new FakeReplicas().start();
  fake.speak = reply;
  // The chat re-check after silence, shortened from 20 seconds.
  PLATFORMS.replicas = replicasPlatform(fake.url, { quietMs: 300, tickMs: 100 });
});

afterAll(async () => {
  await fake.close();
  PLATFORMS.replicas = original!;
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('the Replicas connector', () => {
  let org: Org;
  let claude: Member;

  beforeAll(async () => {
    org = await new Org(await freshStore()).start();
    await org.space();
    claude = await org.agent('claude-code', 'Claude');
  });
  afterAll(async () => {
    await org.harbor.close();
  });

  it('refuses a key Replicas does not accept, creating nothing', async () => {
    const r = await org.as('dev-ramnique').post('/v1/agents', { displayName: 'Nope', kind: 'codex', connection: 'replicas', credential: 'rpl_bad' });
    expect(r).toMatchObject({ status: 400, body: { message: expect.stringMatching(/Replicas did not accept this key/) } });
  });

  it('declares what the composer offers: the model picker, Plan first, steering, and Stop', async () => {
    const caps = await until(async () => {
      const r = await org.as('dev-harsh').get(`/v1/agents/${claude.id}/capabilities`);
      return r.body.capabilities?.options?.length ? r.body.capabilities : undefined;
    }, 'capabilities');
    expect(caps).toEqual({
      stop: true,
      steer: true,
      options: [
        { type: 'select', key: 'model', label: 'Model', choices: [{ id: 'claude-opus-5-5', label: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' }] },
        {
          type: 'select',
          key: 'effort',
          label: 'Effort',
          choices: ['Low', 'Medium', 'High', 'Extra high', 'Max', 'Ultracode'].map((label) => ({ id: expect.any(String), label })),
        },
        { type: 'toggle', key: 'plan_first', label: 'Plan first' },
      ],
    });
  });

  it('a first mention creates the workspace and shows progress without posting its transcript or PR links', async () => {
    const reports = vi.spyOn(org.harbor.service, 'updateInvocation');
    fake.nextTurn = claudeTurn('Fixed the login bug.', { prUrls: ['https://github.com/acme/web/pull/42'] });
    const { message, invocations } = await org.post(`${mention(claude)} fix the login bug`);
    const done = await org.ended(invocations[0]!.id);
    expect(done.state).toBe('done');
    expect(reports.mock.calls.some(([, , update]) => 'link' in update && /^https:\/\/app\.replicas\.dev\/workspace\/ws-\d+$/.test(update.link ?? ''))).toBe(true);

    const create = fake.creates().at(-1)!.body!;
    expect(create).toMatchObject({ name: `spaces-${message.id}`, environment_id: 'env-web', coding_agent: 'claude', plan_mode: false });
    const prompt = String(create.message);
    expect(prompt.startsWith(`${mention(claude)} fix the login bug`)).toBe(true); // the person's words first, as written
    expect(prompt.endsWith(`[Spaces request ${message.id}]`)).toBe(true);
    expect(prompt).toContain('Requested by Harsh');

    expect(prompt).toContain('Only post_message sends your words to Rowboat chat.');
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
    const trigger = (await org.as('dev-harsh').get(`/v1/spaces/${org.spaceId}/threads/${message.id}`)).body.root as Message;
    expect(trigger.reactions).toEqual([expect.objectContaining({ emoji: '👀', memberIds: [claude.id] })]);
    const activities = reports.mock.calls.map(([, , update]) => ('activity' in update ? update.activity : undefined));
    expect(activities).toContain('is running `npm test`');
    reports.mockRestore();
  });

  it('a follow-up goes into the same workspace and chat, with only what it has not heard', async () => {
    const { message, invocations: first } = await org.post(`${mention(claude)} fix checkout`);
    const root = message.id;
    expect((await org.ended(first[0]!.id)).state).toBe('done');
    const creates = fake.creates().length;
    // Sent to people only: a reply that mentions nobody would follow up the agent itself (spec §8, 2026-10-27).
    await org.post("it's the session cookie", { threadRoot: root, peopleOnly: true });
    const { invocations } = await org.post(`${mention(claude)} also add a test`, { threadRoot: root });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates()).toHaveLength(creates);
    const send = fake.sends().at(-1)!;
    expect(send.body).toMatchObject({ chat_id: expect.stringMatching(/^chat-/) });
    const prompt = String(send.body!.message);
    expect(prompt.startsWith(`${mention(claude)} also add a test`)).toBe(true);
    expect(prompt).toContain("Earlier in this thread:\n[@Harsh](#member:harsh): it's the session cookie");
    expect(prompt).not.toContain('Once per session');
    expect(prompt).toContain(`spaceId ${org.spaceId} and threadRoot ${message.id}`);
    expect(prompt).toContain('post the PR link as soon as you open it');
    expect(prompt).not.toContain('fix checkout'); // the workspace heard that already
  });

  it('restores guidance and thread context when Replicas replaces the workspace', async () => {
    const first = await org.post(`${mention(claude)} original request`);
    await org.ended(first.invocations[0]!.id);
    const root = first.message.id;
    const workspace = [...fake.workspaces.values()].find((w) => w.name === `spaces-${root}`)!;
    for (const stream of workspace.streams) stream.end();
    fake.workspaces.delete(workspace.id);
    const next = await org.post(`${mention(claude)} follow-up`, { threadRoot: root });
    expect((await org.ended(next.invocations[0]!.id)).state).toBe('done');
    const prompt = String(fake.creates().at(-1)!.body!.message);
    expect(prompt).toContain('Once per session');
    expect(prompt).toContain('original request');
    expect(prompt).toContain(`spaceId ${org.spaceId} and threadRoot ${root}`);
  });

  it('delivers explicit posts during and after a turn, and keeps the recap in Replicas', async () => {
    const { message: root } = await org.post('Mac release');
    fake.nextTurn = { events: [], hold: true };
    const { invocations: [request] } = await org.post(`${mention(claude)} monitor the build`, { threadRoot: root.id });
    const workspace = await until(async () => [...fake.workspaces.values()].find((w) => w.name === `spaces-${root.id}`), 'the workspace');
    expect(fake.creates().at(-1)!.body!.message).toContain(`spaceId ${org.spaceId} and threadRoot ${root.id}`);
    const { body } = await org.as('dev-ramnique').post(`/v1/agents/${claude.id}/keys`);
    const client = await agentClient(org.harbor, body.key.secret);
    try {
      const thread = { spaceId: org.spaceId, threadRoot: root.id };
      const sent = await client.callTool({ name: 'post_message', arguments: { ...thread, body: 'Still watching.' } });
      expect(sent.structuredContent).toMatchObject({ threadRoot: root.id, messageId: expect.any(String) });
      const sends = fake.sends().length;
      await fake.play(workspace, { ...claudeTurn('I told the team I was watching.'), silent: true }); // it already spoke, above
      expect((await org.ended(request!.id)).state).toBe('done');
      expect(fake.sends()).toHaveLength(sends);
      const result = await client.callTool({ name: 'post_message', arguments: { ...thread, body: 'The build finished.' } });
      expect(result.structuredContent).toMatchObject({ threadRoot: root.id, messageId: expect.any(String) });
      expect((await org.thread(root.id)).filter(m => m.author.memberId === claude.id).map(m => m.body))
        .toEqual(['Still watching.', 'The build finished.']);
    } finally {
      await client.close();
    }
  });

  it('directs a Replicas voice huddle to post the answer in the originating DM', async () => {
    const owner = org.as('dev-ramnique');
    const dm = (await owner.post('/v1/direct', { memberId: claude.id })).body.space.id;
    const { message, invocations } = await org.post('A question from our huddle.', {
      agentOptions: { [claude.id]: { huddle: 'question' } },
    }, 'dev-ramnique', dm);
    expect((await org.ended(invocations[0]!.id, dm)).state).toBe('done');
    expect(fake.creates().at(-1)!.body!.message).toContain(`Use post_message with spaceId ${dm} and threadRoot ${message.id} once with the answer for the call`);
    expect((await owner.get(`/v1/spaces/${dm}/threads/${message.id}`)).body.messages.map((m: Message) => m.body)).toEqual(['Answered.']);
  });

  it('keeps mentions and writes authors as tokens, so the agent can mention anyone in the thread', async () => {
    const { message, invocations: first } = await org.post(`${mention(claude)} look at the cart`);
    expect((await org.ended(first[0]!.id)).state).toBe('done');
    await org.post('[@Harsh](#member:harsh) can you check the totals?', { threadRoot: message.id }, 'dev-ramnique');
    const { invocations } = await org.post(`${mention(claude)} /plan pair with [@Ramnique](#member:ramnique) on it`, { threadRoot: message.id });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    const prompt = String(fake.sends().at(-1)!.body!.message);
    expect(prompt.startsWith('/plan pair with [@Ramnique](#member:ramnique) on it')).toBe(true); // its mention goes only before a command, so Replicas runs it
    expect(prompt).toContain('Earlier in this thread:\n[@Ramnique](#member:ramnique): [@Harsh](#member:harsh) can you check the totals?');
    expect(prompt).toContain('[@Harsh](#member:harsh) in the space "Payments"');
    expect(prompt).not.toContain('Agents see only messages that mention them');
  });

  it('keeps a mention of the agent in mid-sentence, so the request has no blank in it', async () => {
    const { invocations } = await org.post(`[@Ramnique](#member:ramnique) and ${mention(claude)}, introduce yourselves`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    const prompt = String(fake.creates().at(-1)!.body!.message);
    expect(prompt.startsWith(`[@Ramnique](#member:ramnique) and ${mention(claude)}, introduce yourselves`)).toBe(true);
  });

  it('asks which environment when there are several, and the reply picks it', async () => {
    fake.environments = [
      { id: 'env-global', name: 'Global', is_global: true },
      { id: 'env-web', name: 'web-app' },
      { id: 'env-api', name: 'api' },
    ];
    const { message, invocations } = await org.post(`${mention(claude)} bump the deps`);
    await until(async () => (await org.invocation(invocations[0]!.id))?.state === 'waiting', 'the question');
    const question = (await org.thread(message.id)).find((m) => m.author.memberId === claude.id)!;
    expect(question.body).toMatch(/Which Replicas environment should I use\? Reply mentioning @Claude with one of: web-app, api\./);
    await org.post(`${mention(claude)} api`, { threadRoot: message.id });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates().at(-1)!.body).toMatchObject({ environment_id: 'env-api' });
  });

  it('passes the model and effort picked in the composer, and a follow-up keeps the model its thread used (2026-12-05)', async () => {
    const { message, invocations } = await org.post(`${mention(claude)} refactor it`, {
      agentOptions: { [claude.id]: { environment: 'env-api', model: 'claude-sonnet-5-5', effort: 'max' } },
    });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates().at(-1)!.body).toMatchObject({ model: 'claude-sonnet-5-5', thinking_level: 'max' });
    const next = await org.post(`${mention(claude)} now test it`, { threadRoot: message.id, agentOptions: { [claude.id]: { effort: 'low' } } });
    expect((await org.ended(next.invocations[0]!.id)).state).toBe('done');
    expect(fake.sends().at(-1)!.body).toMatchObject({ thinking_level: 'low', model: 'claude-sonnet-5-5' });
  });

  it('takes the environment and plan mode picked in the composer', async () => {
    const { invocations } = await org.post(`${mention(claude)} plan the migration`, {
      agentOptions: { [claude.id]: { environment: 'env-api', plan_first: true } },
    });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates().at(-1)!.body).toMatchObject({ environment_id: 'env-api', plan_mode: true });
    fake.environments = [
      { id: 'env-global', name: 'Global', is_global: true },
      { id: 'env-web', name: 'web-app' },
    ];
  });

  it('takes the environment the message names, as Replicas’s Slack bot does, and keeps the tag out of the request', async () => {
    fake.environments = [
      { id: 'env-global', name: 'Global', is_global: true },
      { id: 'env-web', name: 'web-app' },
      { id: 'env-api', name: 'api' },
    ];
    const { invocations } = await org.post(`${mention(claude)} [env:API] /plan the migration`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    const create = fake.creates().at(-1)!.body!;
    expect(create).toMatchObject({ environment_id: 'env-api' });
    expect(String(create.message).startsWith('/plan the migration')).toBe(true); // the tag goes, so the command leads
    expect(String(create.message)).not.toContain('[env:');
  });

  it('asks when the message names an environment it does not have', async () => {
    const { message, invocations } = await org.post(`${mention(claude)} [env:mobile] fix the build`);
    await until(async () => (await org.invocation(invocations[0]!.id))?.state === 'waiting', 'the question');
    const question = (await org.thread(message.id)).find((m) => m.author.memberId === claude.id)!;
    expect(question.body).toBe(
      'I don\'t see an environment called "mobile". Which Replicas environment should I use? Reply mentioning @Claude with one of: web-app, api. ' +
        'Next time, you can name it in your message: [env:api].',
    );
    await org.post(`${mention(claude)} web-app`, { threadRoot: message.id });
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates().at(-1)!.body).toMatchObject({ environment_id: 'env-web' });
    fake.environments = [
      { id: 'env-global', name: 'Global', is_global: true },
      { id: 'env-web', name: 'web-app' },
    ];
  });

  it('sends the invoking message’s images, and lists every attachment with its download address', async () => {
    const hash = createHash('sha256').update(PNG).digest('hex');
    await org.harbor.service.uploadBlob({ memberId: 'harsh' }, org.spaceId, PNG, { declaredSha256: hash, declaredMime: 'image/png' });
    const link = `${org.harbor.url}/s/${org.spaceId}/b/${hash}`;
    const { invocations } = await org.post(`${mention(claude)} why does this render wrong? ![shot](${link})`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    const create = fake.creates().at(-1)!.body!;
    expect(create.images).toEqual([{ type: 'image', source: { type: 'base64', media_type: 'image/png', data: PNG.toString('base64') } }]);
    expect(String(create.message)).toContain(`- shot (image/png, 70 B): ${org.harbor.url}/v1/spaces/${org.spaceId}/blobs/${hash}?name=shot`);
    expect(String(create.message).startsWith(`${mention(claude)} why does this render wrong? [attached: shot]`)).toBe(true); // no raw link for Replicas to render broken
  });

  it('keeps Codex’s native answer in Replicas too', async () => {
    const codex = await org.agent('codex', 'Codex');
    fake.nextTurn = codexTurn('Tests pass on main.');
    const { message, invocations } = await org.post(`${mention(codex)} run the tests`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect(fake.creates().at(-1)!.body).toMatchObject({ coding_agent: 'codex' });
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
  });

  it('completes an undocumented coding agent’s turn without generating a fallback message', async () => {
    const cursor = await org.agent('cursor', 'Cursor');
    fake.nextTurn = { events: [{ type: 'cursor-assistant', payload: { text: 'hello' } }], prUrls: ['https://github.com/acme/web/pull/7'] };
    const { message, invocations } = await org.post(`${mention(cursor)} tidy the README`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
  });

  it('ends a turn that posted its reply done, and one that posted nothing failed, saying what to check (2026-12-10)', async () => {
    const spoke = await org.post(`${mention(claude)} is the build green?`);
    expect((await org.ended(spoke.invocations[0]!.id)).state).toBe('done');

    // The environment's Spaces tools are missing, or act as another agent: the turn ran, and nothing reached Spaces.
    fake.nextTurn = { ...claudeTurn('Yes, it is green.'), silent: true };
    const { message, invocations } = await org.post(`${mention(claude)} and the deploy?`);
    expect(await org.ended(invocations[0]!.id)).toMatchObject({ state: 'failed', error: SILENT_TURN });
    expect(await org.thread(message.id)).toEqual([]);

    // A post anywhere in the space counts, not only in the thread: the agent answered where it judged best.
    fake.nextTurn = { events: [], hold: true };
    const asked = await org.post(`${mention(claude)} announce the release`);
    const workspace = await until(async () => [...fake.workspaces.values()].find((w) => w.name === `spaces-${asked.message.id}`), 'the workspace');
    await org.harbor.service.postMessage({ memberId: claude.id, agent: true }, org.spaceId, { body: 'Release 2.4 is out.', actingMode: 'direct' });
    await fake.play(workspace, { ...claudeTurn('Posted it in the channel.'), silent: true });
    expect((await org.ended(asked.invocations[0]!.id)).state).toBe('done');
  });

  it('fails a turn Replicas reports as failed, with Claude’s own reason', async () => {
    fake.nextTurn = {
      events: [
        ...claudeTurn('A partial answer in Replicas.').events.slice(0, -1),
        { type: 'claude-result', payload: { type: 'result', subtype: 'error_max_turns', is_error: true, errors: ['Reached the turn limit'] } },
      ],
    };
    const { message, invocations } = await org.post(`${mention(claude)} rewrite everything`);
    expect(await org.ended(invocations[0]!.id)).toMatchObject({ state: 'failed', error: 'Reached the turn limit' });
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
  });

  it('finishes a turn that ended before its stream connected, while Replicas talks about other things', async () => {
    // Live, 2026-10-01: a new workspace refused the stream while it booted, Claude answered in five
    // seconds, and the stream then carried only events about other things. Only this chat's events
    // count as news, so silence about it leads to checking the chat and its history directly.
    fake.refuseStreams = 2;
    fake.chatter = true;
    fake.nextTurn = claudeTurn('Hi Ramnique!', { early: true });
    const { message, invocations } = await org.post(`${mention(claude)} hi`);
    const ended = await org.ended(invocations[0]!.id);
    fake.chatter = false;
    expect(ended.state).toBe('done');
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
    const workspace = [...fake.workspaces.values()].find((w) => w.name === `spaces-${message.id}`);
    expect(workspace).toBeDefined();
    const creates = fake.creates().length;
    const { invocations: followUp } = await org.post(`${mention(claude)} thanks, one more thing`, { threadRoot: message.id });
    expect((await org.ended(followUp[0]!.id)).state).toBe('done');
    expect(fake.creates()).toHaveLength(creates);
    expect(fake.sends().at(-1)!.path).toBe(`/v1/replica/${workspace!.id}/messages`);
  });

  it('picks a dropped stream back up', async () => {
    fake.nextTurn = claudeTurn('Recovered.', { dropAfter: 1 });
    const { message, invocations } = await org.post(`${mention(claude)} flaky network please`);
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
  });

  it('fails a turn Replicas never starts, rather than show it working forever', async () => {
    const usual = PLATFORMS.replicas;
    PLATFORMS.replicas = replicasPlatform(fake.url, { quietMs: 100, tickMs: 50, startWithinMs: 500 });
    const impatient = await org.agent('claude-code', 'Impatient').finally(() => (PLATFORMS.replicas = usual!));
    fake.nextTurn = { events: [], hold: true };
    const { invocations } = await org.post(`${mention(impatient)} anyone there?`);
    expect(await org.ended(invocations[0]!.id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/didn't start on this/) });
  });

  it('fails at Replicas’s workspace limit with its reason', async () => {
    fake.refuse = { status: 429, error: 'Too many workspaces', paths: /^\/v1\/replica$/ };
    const { invocations } = await org.post(`${mention(claude)} one more thing`);
    const ended = await org.ended(invocations[0]!.id);
    fake.refuse = undefined;
    expect(ended).toMatchObject({ state: 'failed', error: expect.stringMatching(/limit of 100 active workspaces/) });
  });

  it('when Replicas rejects the key, fails fast and tells the owner once', async () => {
    fake.refuse = { status: 401, error: 'Invalid or missing API key' };
    const a = await org.post(`${mention(claude)} first try`);
    expect(await org.ended(a.invocations[0]!.id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/Replicas rejected this agent's API key/) });
    const b = await org.post(`${mention(claude)} second try`);
    expect((await org.ended(b.invocations[0]!.id)).state).toBe('failed');
    fake.refuse = undefined;

    const listed = (await org.as('dev-ramnique').get('/v1/agents')).body.agents.find((a: { agent: Member }) => a.agent.id === claude.id);
    expect(listed.credential).toMatchObject({ rejectedAt: expect.any(String) });
    const dm = (await org.as('dev-ramnique').post('/v1/direct', { memberId: claude.id })).body.space.id;
    const stream = (await org.as('dev-ramnique').get(`/v1/spaces/${dm}/stream`)).body.messages as Message[];
    expect(stream.filter((m) => m.author.memberId === claude.id && /Replicas rejected/.test(m.body))).toHaveLength(1);
  });
});

/** Wait until the agent's connector has declared steering. */
async function steering(org: Org, agent: Member): Promise<void> {
  await until(async () => (await org.as('dev-harsh').get(`/v1/agents/${agent.id}/capabilities`)).body.capabilities?.steer === true, 'steering to be declared');
}

/** A first mention whose turn stops mid-way in Replicas, still running, until `release`. */
async function heldTurn(org: Org, agent: Member, text: string) {
  let release!: () => void;
  fake.nextTurn = claudeTurn('Done.', { gate: { at: 2, until: new Promise<void>((r) => (release = r)) } });
  const { message, invocations } = await org.post(`${mention(agent)} ${text}`);
  const workspace = await until(async () => [...fake.workspaces.values()].find((w) => w.name === `spaces-${message.id}`), 'the workspace');
  await until(async () => fake.paused.has(workspace.id), 'the turn to be running');
  return { root: message, turn: invocations[0]!, workspace, release };
}

describe('steering a running Replicas turn (2026-12-05)', () => {
  let org: Org;
  let claude: Member;

  beforeAll(async () => {
    org = await new Org(await freshStore()).start();
    await org.space();
    claude = await org.agent('claude-code', 'Claude');
    await steering(org, claude);
  });
  afterAll(async () => {
    await org.harbor.close();
  });

  it('sends a follow-up into the running turn, where Replicas adds it, and both end with that turn', async () => {
    const { root, turn, workspace, release } = await heldTurn(org, claude, 'refactor the client');
    const turns = fake.turns;
    const { message: said, invocations: [correction] } = await org.post(`${mention(claude)} keep the public API`, { threadRoot: root.id });
    expect(correction).toMatchObject({ state: 'pending', steers: turn.id });
    await until(async () => (await org.invocation(correction!.id))?.foldedAt, 'the correction to fold');

    const send = fake.sends().at(-1)!;
    expect(send.path).toBe(`/v1/replica/${workspace.id}/messages`);
    expect(send.body).toMatchObject({ chat_id: workspace.chat.id });
    expect(send.body).not.toHaveProperty('plan_mode');
    const prompt = String(send.body!.message);
    expect(prompt.startsWith(`${mention(claude)} keep the public API`)).toBe(true); // the person's words first, as written
    expect(prompt).toContain('[@Harsh](#member:harsh) in the space "Payments"'); // who said it
    expect(prompt.endsWith(`[Spaces request ${said.id}]`)).toBe(true);

    release();
    expect((await org.ended(turn.id)).state).toBe('done');
    expect((await org.ended(correction!.id)).state).toBe('done');
    expect(fake.turns).toBe(turns); // no turn of its own
    expect(workspace.chat.history.some((e) => e.type === 'claude-user' && JSON.stringify(e.payload).includes('keep the public API'))).toBe(true);
  });

  it('asks Replicas to steer a message it only queued', async () => {
    fake.autoSteer = false;
    try {
      const { root, turn, workspace, release } = await heldTurn(org, claude, 'rename the module');
      const { invocations: [correction] } = await org.post(`${mention(claude)} and its tests`, { threadRoot: root.id });
      await until(async () => (await org.invocation(correction!.id))?.foldedAt, 'the correction to fold');
      expect(fake.received.some((r) => r.method === 'POST' && r.path.startsWith(`/v1/replica/${workspace.id}/chats/${workspace.chat.id}/queue/`) && r.path.endsWith('/steer'))).toBe(true);
      release();
      expect((await org.ended(turn.id)).state).toBe('done');
      expect((await org.ended(correction!.id)).state).toBe('done');
    } finally {
      fake.autoSteer = true;
    }
  });

  it('follows a correction as a turn of its own when Replicas had already finished the one it corrects', async () => {
    const first = await org.post(`${mention(claude)} look at the logs`);
    expect((await org.ended(first.invocations[0]!.id)).state).toBe('done');
    fake.nextTurn = { events: [], hold: true }; // Harbor's turn runs on; nothing runs in Replicas
    const { invocations: [turn] } = await org.post(`${mention(claude)} and the metrics`, { threadRoot: first.message.id });
    await until(async () => (await org.invocation(turn!.id))?.activity === 'Working in Replicas', 'the turn to be followed');
    // What the held turn said in Spaces before Replicas finished it: a turn that posts nothing fails (2026-12-10).
    await org.harbor.service.postMessage({ memberId: claude.id, agent: true }, org.spaceId, { body: 'Looking at the metrics.', threadRoot: first.message.id, actingMode: 'direct' });
    const turns = fake.turns;
    const { invocations: [correction] } = await org.post(`${mention(claude)} only the last hour`, { threadRoot: first.message.id });
    expect(correction).toMatchObject({ steers: turn!.id });
    const ended = await org.ended(correction!.id);
    expect(ended.state).toBe('done');
    expect(ended.foldedAt).toBeUndefined();
    expect(fake.turns).toBe(turns + 1);
    expect((await org.ended(turn!.id)).state).toBe('done');
  });

  it('declares steering and Stop only for the coding agents checked live', async () => {
    const cursor = await org.agent('cursor', 'Cursor');
    const caps = await until(async () => {
      const r = await org.as('dev-harsh').get(`/v1/agents/${cursor.id}/capabilities`);
      return r.body.capabilities?.options?.length ? r.body.capabilities : undefined;
    }, 'capabilities');
    expect(caps).toMatchObject({ steer: false, stop: false });
  });
});

describe('stopping a running Replicas turn (2026-12-05)', () => {
  let org: Org;
  let claude: Member;

  beforeAll(async () => {
    org = await new Org(await freshStore()).start();
    await org.space();
    claude = await org.agent('claude-code', 'Claude');
    await steering(org, claude);
  });
  afterAll(async () => {
    await org.harbor.close();
  });

  const interrupts = (workspace: { id: string; chat: { id: string } }) =>
    fake.received.filter((r) => r.method === 'POST' && r.path === `/v1/replica/${workspace.id}/chats/${workspace.chat.id}/interrupt`);

  it('interrupts the thread’s chat, and the turn ends cancelled', async () => {
    const { turn, workspace, release } = await heldTurn(org, claude, 'rewrite the tests');
    expect((await org.as('dev-harsh').post(`/v1/invocations/${turn.id}/cancel`)).status).toBe(200);
    expect((await org.ended(turn.id)).state).toBe('cancelled');
    expect(interrupts(workspace)).toHaveLength(1);
    expect(workspace.chat.busy).toBe(false);
    release();
  });

  it('reads Codex’s order too, where the interruption comes before the turn’s end', async () => {
    fake.interruptedFirst = true;
    try {
      const { turn, workspace, release } = await heldTurn(org, claude, 'rename everything');
      await org.as('dev-harsh').post(`/v1/invocations/${turn.id}/cancel`);
      expect((await org.ended(turn.id)).state).toBe('cancelled');
      expect(interrupts(workspace)).toHaveLength(1);
      release();
    } finally {
      fake.interruptedFirst = false;
    }
  });

  it('takes the corrections folded into the turn with it', async () => {
    const { root, turn, workspace, release } = await heldTurn(org, claude, 'migrate the schema');
    const { invocations: [correction] } = await org.post(`${mention(claude)} skip the archive table`, { threadRoot: root.id });
    await until(async () => (await org.invocation(correction!.id))?.foldedAt, 'the correction to fold');
    await org.as('dev-harsh').post(`/v1/invocations/${turn.id}/cancel`);
    expect((await org.ended(turn.id)).state).toBe('cancelled');
    expect((await org.ended(correction!.id)).state).toBe('cancelled');
    expect(workspace.chat.queue).toEqual([]); // Replicas dropped it with the turn
    release();
  });

  it('ends a turn waiting on which environment at once, with nothing to interrupt', async () => {
    fake.environments = [
      { id: 'env-global', name: 'Global', is_global: true },
      { id: 'env-web', name: 'web-app' },
      { id: 'env-api', name: 'api' },
    ];
    try {
      const { invocations: [turn] } = await org.post(`${mention(claude)} bump the deps`);
      await until(async () => (await org.invocation(turn!.id))?.state === 'waiting', 'the question');
      const calls = fake.received.length;
      await org.as('dev-harsh').post(`/v1/invocations/${turn!.id}/cancel`);
      expect((await org.ended(turn!.id)).state).toBe('cancelled');
      expect(fake.received.slice(calls).filter((r) => r.method === 'POST')).toEqual([]);
    } finally {
      fake.environments = [
        { id: 'env-global', name: 'Global', is_global: true },
        { id: 'env-web', name: 'web-app' },
      ];
    }
  });
});

describe('the Replicas connector starting up', () => {
  it('never sends again a turn it took on while it was still starting', async () => {
    const store = await freshStore();
    const org = await new Org(store).start();
    await org.space();
    const service = org.harbor.service;
    // Its first list returns only once a mention it took on live is working; that turn has not
    // sent anything yet (it is still building its prompt), as on a slow machine.
    const list = service.listAgentInvocations.bind(service);
    let releaseList!: () => void;
    const listHeld = new Promise<void>((r) => (releaseList = r));
    vi.spyOn(service, 'listAgentInvocations').mockImplementationOnce(async (...args) => (await listHeld, list(...args)));
    const members = service.listOrgMembers.bind(service);
    let releasePrompt!: () => void;
    const promptHeld = new Promise<void>((r) => (releasePrompt = r));
    let first = true;
    vi.spyOn(service, 'listOrgMembers').mockImplementation(async (...args) => {
      if (args[0].agent && first) {
        first = false;
        await promptHeld;
      }
      return members(...args);
    });
    const claude = await org.agent('claude-code', 'Claude');
    fake.nextTurn = { events: [], hold: true };
    const { message, invocations } = await org.post(`${mention(claude)} quick one`);
    await until(async () => (await org.invocation(invocations[0]!.id))?.state === 'working', 'its own turn to start');
    releaseList();
    await new Promise((r) => setTimeout(r, 300));
    releasePrompt();
    await until(async () => [...fake.workspaces.values()].some((w) => w.name === `spaces-${message.id}`), 'the workspace');
    await new Promise((r) => setTimeout(r, 300));
    expect(fake.creates().filter((c) => c.body?.name === `spaces-${message.id}`)).toHaveLength(1);
    vi.restoreAllMocks();
    await org.harbor.close();
    await store.db.close();
  });
});

describe('the Replicas connector after a restart', () => {
  it.each([false, true])('keeps a CI watcher working across a restart until its wake-up finishes (user checks in: %s)', async (checkIn) => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    const task = { task_id: 'ci', description: 'Wait for PR checks' };
    const system = (uuid: string, subtype: string, fields: object) => ({ type: 'claude-system', payload: { uuid, subtype, ...fields } });
    fake.nextTurn = { events: [
      system('snapshot', 'background_tasks_changed', { tasks: [task] }),
      system('start', 'task_started', { ...task, is_backgrounded: true }),
      { type: 'claude-result', payload: { uuid: 'first-result', subtype: 'success' } },
    ] };
    try {
      const { message, invocations: [invocation] } = await org.post(`${mention(claude)} open the PR and watch CI`);
      const workspace = await until(async () => [...fake.workspaces.values()].find(w => w.name === `spaces-${message.id}`), 'the workspace');
      const waiting = () => until(async () => (await org.invocation(invocation!.id))?.activity === task.description, 'the CI wait');
      await waiting();
      await org.harbor.close();
      fake.work(workspace, 750);
      org = new Org(store);
      org.spaceId = spaceId;
      await org.start();
      await until(async () => workspace.streams.size > 0, 'Harbor to reconnect');
      await waiting();
      expect((await org.invocation(invocation!.id))?.state).toBe('working');

      if (checkIn) {
        const { invocations: [ping] } = await org.post(`${mention(claude)} still there?`, { threadRoot: message.id });
        expect((await org.ended(ping!.id)).state).toBe('done');
        expect((await org.invocation(invocation!.id))?.state).toBe('working');
      }

      // The result is ready while the harness is still idle (Dec 10 CI watcher).
      workspace.chat.history.push(system('notification', 'task_notification', { ...task, status: 'completed' }),
        system('empty', 'background_tasks_changed', { tasks: [] }));
      await until(async () => (await org.invocation(invocation!.id))?.activity === 'Handling the background task result', 'the wake-up');
      expect((await org.invocation(invocation!.id))?.state).toBe('working');
      await fake.play(workspace, claudeTurn('CI passed.'));
      expect((await org.ended(invocation!.id)).state).toBe('done');
      expect(fake.sends().filter(r => r.path === `/v1/replica/${workspace.id}/messages`)).toHaveLength(checkIn ? 1 : 0);
    } finally {
      await org.harbor.close();
      await store.db.close();
    }
  });

  it('finishes a turn that ended while Harbor was down, without sending anything again', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    fake.nextTurn = { events: [], hold: true };
    const { message, invocations } = await org.post(`${mention(claude)} long job`);
    const workspace = await until(async () => [...fake.workspaces.values()].find((w) => w.name === `spaces-${message.id}`), 'the workspace');
    await until(async () => (await org.invocation(invocations[0]!.id))?.activity === 'Working in Replicas', 'the connector to follow');
    await org.harbor.close(); // Harbor goes down mid-turn

    await fake.play(workspace, claudeTurn('Done while you were away.')); // …and Replicas finishes meanwhile
    const calls = fake.received.length;
    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect((await org.thread(message.id)).map((m) => m.body)).toEqual(['Answered.']); // the agent's own post_message, nothing from the connector
    expect(fake.received.slice(calls).filter((r) => r.method === 'POST')).toEqual([]);
    await org.harbor.close();
    await store.db.close();
  });

  it('leaves a folded correction to its turn, sending nothing again', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    await steering(org, claude);
    const { root, turn, workspace, release } = await heldTurn(org, claude, 'refactor it');
    const { invocations: [correction] } = await org.post(`${mention(claude)} keep the API`, { threadRoot: root.id });
    await until(async () => (await org.invocation(correction!.id))?.foldedAt, 'the correction to fold');
    await org.harbor.close(); // Harbor goes down mid-turn…

    release(); // …and Replicas finishes the turn, correction and all
    await until(async () => !workspace.chat.busy, 'the turn to end');
    const calls = fake.received.length;
    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    expect((await org.ended(turn.id)).state).toBe('done');
    expect((await org.ended(correction!.id)).state).toBe('done');
    expect(fake.received.slice(calls).filter((r) => r.method === 'POST')).toEqual([]);
    await org.harbor.close();
    await store.db.close();
  });

  it('queues a correction that never reached Replicas, to run after its turn', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    await steering(org, claude);
    const { root, turn, release } = await heldTurn(org, claude, 'refactor it');
    fake.refuse = { status: 503, error: 'Service unavailable', paths: /\/messages$/ };
    const { message: said, invocations: [correction] } = await org.post(`${mention(claude)} keep the API`, { threadRoot: root.id });
    const carries = (r: { body?: Record<string, unknown> }) => String(r.body?.message ?? '').includes(`[Spaces request ${said.id}]`);
    await until(async () => fake.sends().some(carries), 'a refused send');
    await org.harbor.close(); // down while Replicas refuses it: the correction stays claimed
    fake.refuse = undefined;

    const refused = fake.sends().filter(carries).length;
    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    await until(async () => (await org.invocation(correction!.id))?.state === 'queued', 'the correction to queue');
    release();
    expect((await org.ended(turn.id)).state).toBe('done');
    const ended = await org.ended(correction!.id);
    expect(ended).toMatchObject({ state: 'done' });
    expect(ended.steers).toBeUndefined();
    expect(fake.sends().filter(carries)).toHaveLength(refused + 1);
    await org.harbor.close();
    await store.db.close();
  });

  it('stops a turn someone asked to stop while Harbor was down', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    await steering(org, claude);
    const { turn, workspace, release } = await heldTurn(org, claude, 'long job');
    await until(async () => workspace.streams.size > 0, 'the connector to follow');
    await org.harbor.close();
    // The stop was recorded; its frame never reached the connector.
    await store.store.putInvocation({ ...(await store.store.getInvocation(turn.id))!, stopRequested: true });

    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    expect((await org.ended(turn.id)).state).toBe('cancelled');
    expect(fake.received.filter((r) => r.method === 'POST' && r.path === `/v1/replica/${workspace.id}/chats/${workspace.chat.id}/interrupt`)).toHaveLength(1);
    release();
    await org.harbor.close();
    await store.db.close();
  });

  // Found live 2026-12-09: a 67-minute turn that a deploy restarted Harbor during. Its marker was no longer on
  // the history's newest page, so it read as never started: its end was ignored, Stop had nothing to interrupt
  // in a workspace gone to sleep, and the thread's next message waited behind it for good.
  describe('in a turn whose request is many pages back in the history', () => {
    /** Harbor goes down during a long turn; `meanwhile` happens; it comes back. */
    async function restarted(meanwhile: (held: Awaited<ReturnType<typeof heldTurn>>, store: Awaited<ReturnType<typeof freshStore>>, claude: Member) => Promise<void>) {
      const store = await freshStore();
      let org = await new Org(store).start();
      const spaceId = await org.space();
      const claude = await org.agent('claude-code', 'Claude');
      await steering(org, claude);
      const held = await heldTurn(org, claude, 'ok build this');
      await until(async () => held.workspace.streams.size > 0, 'the connector to follow');
      fake.work(held.workspace, 1_200);
      await org.harbor.close();
      await meanwhile(held, store, claude);
      org = new Org(store);
      org.spaceId = spaceId;
      await org.start();
      const close = async () => (await org.harbor.close(), await store.db.close());
      return { org, claude, ...held, close };
    }

    it('finishes when the turn does', async () => {
      const { org, turn, workspace, release, close } = await restarted(async () => {});
      await until(async () => workspace.streams.size > 0, 'the connector to follow again');
      release();
      expect((await org.ended(turn.id)).state).toBe('done');
      await close();
    });

    it('says why a turn that ended while Harbor was down failed', async () => {
      const { org, turn, close } = await restarted(async ({ workspace, release }) => {
        release();
        await until(async () => !workspace.chat.busy, 'the turn to end');
        workspace.chat.history.push({ type: 'claude-result', payload: { type: 'result', subtype: 'error_during_execution', is_error: true, errors: ['Credit balance is too low'] } });
      });
      expect(await org.ended(turn.id)).toMatchObject({ state: 'failed', error: 'Credit balance is too low' });
      await close();
    });

    it('lets go of one someone stopped, its workspace asleep, and the next message runs', async () => {
      const { org, claude, root, turn, close } = await restarted(async ({ turn, workspace, release }, store) => {
        release();
        await until(async () => !workspace.chat.busy, 'the turn to end');
        fake.sleep(workspace);
        await store.store.putInvocation({ ...(await store.store.getInvocation(turn.id))!, stopRequested: true });
      });
      expect((await org.ended(turn.id)).state).toBe('cancelled');
      const { invocations: [next] } = await org.post(`${mention(claude)} it has merge conflicts`, { threadRoot: root.id });
      expect((await org.ended(next!.id)).state).toBe('done');
      await close();
    });

    it('never sends it again when Harbor went down during the send', async () => {
      const { org, turn, workspace, release, close } = await restarted(async ({ turn, root }, store, claude) => {
        const at = [claude.id, turn.conversation.spaceId, root.id] as const;
        const record = (await store.store.getConnectionThread(...at)) as { turn: object };
        await store.store.putConnectionThread(...at, { ...record, turn: { ...record.turn, sending: true } }, new Date().toISOString());
      });
      const sends = fake.sends().length;
      await until(async () => workspace.streams.size > 0, 'the connector to follow again');
      release();
      expect((await org.ended(turn.id)).state).toBe('done');
      expect(fake.sends()).toHaveLength(sends);
      await close();
    });
  });

  it('sends a request that never reached Replicas, once it is back', async () => {
    const store = await freshStore();
    let org = await new Org(store).start();
    const spaceId = await org.space();
    const claude = await org.agent('claude-code', 'Claude');
    fake.refuse = { status: 503, error: 'Service unavailable', paths: /^\/v1\/replica$/ };
    const { message, invocations } = await org.post(`${mention(claude)} while replicas is down`);
    await until(async () => fake.received.some((r) => r.method === 'POST' && r.path === '/v1/replica' && String(r.body?.name) === `spaces-${message.id}`), 'a refused create');
    await org.harbor.close(); // down while Replicas is refusing: the invocation stays working
    expect((await store.store.getInvocation(invocations[0]!.id))?.state).toBe('working');

    fake.refuse = undefined;
    org = new Org(store);
    org.spaceId = spaceId;
    await org.start();
    expect((await org.ended(invocations[0]!.id)).state).toBe('done');
    expect([...fake.workspaces.values()].filter((w) => w.name === `spaces-${message.id}`)).toHaveLength(1);
    await org.harbor.close();
    await store.db.close();
  });
});
