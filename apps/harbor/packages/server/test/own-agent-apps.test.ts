import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_ROWBOAT_TOKEN, mentionToken, routes, type Approval, type ConnectionApp, type Invocation, type Member, type Message, type Space, type SpaceConnection } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import { signDelivery, verifyDelivery, type BackendApp, type BackendExecution, type BackendTool, type ConnectionsBackend } from '../src/connections/backend.js';
import type { UpdateWriter } from '../src/connections/writer.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { restClient, startTestHarbor } from './helpers.js';

// A person's own apps in their Home (spec §8 Your Rowboat on the server,
// 2026-12-25; Arjun: Home is where a person connects their tools, their email
// and the like). Over the wire, with a scripted model and stand-ins for the
// control plane: who connects what where, that their agent reads the app from
// any space it is asked in, and that a change is asked for in Home alone and
// waits there on a card for its person.

const KEY = 'test-internal-key';
const ISSUER = 'https://auth.example.com';

const GMAIL: BackendApp = { slug: 'gmail', name: 'Gmail', triggersCount: 1, toolsCount: 2, managedAuth: true };
const MAIL: BackendApp = { slug: 'rowboat_mail', name: 'Mail', triggersCount: 1, toolsCount: 4, managedAuth: true };
const BROWSER: BackendApp = { slug: 'rowboat_browser', name: 'Browser', triggersCount: 0, toolsCount: 3, managedAuth: true };
const MACHINE: BackendApp = { slug: 'rowboat_machine', name: 'Machine', triggersCount: 0, toolsCount: 2, managedAuth: true };
const TOOLS: BackendTool[] = [
  { slug: 'ROWBOAT_BROWSER_OPEN', app: 'rowboat_browser', name: 'Open a page', description: 'Open a page in the browser', input: { type: 'object' }, readOnly: false },
  { slug: 'ROWBOAT_BROWSER_REQUEST_LOGIN', app: 'rowboat_browser', name: 'Ask someone to sign in', description: 'Ask a person to sign in', input: { type: 'object' }, readOnly: true },
  { slug: 'GMAIL_FETCH_EMAILS', app: 'gmail', name: 'Fetch emails', description: 'Read the inbox', input: { type: 'object' }, readOnly: true },
  { slug: 'GMAIL_SEND_EMAIL', app: 'gmail', name: 'Send email', description: 'Send an email', input: { type: 'object' }, readOnly: false },
];

/** The control plane's connection routes as Harbor sees them: one account per link, and every action it was asked to run. */
class FakeBackend implements ConnectionsBackend {
  readonly accounts = new Map<string, { ref: string; status: string }>();
  readonly triggers = new Map<string, { ref: string; slug: string }>();
  readonly executions: Array<{ ref: string; customer: string; tool: string; arguments: Record<string, unknown> }> = [];
  private made = 0;
  async apps() {
    return { items: [GMAIL, MAIL, BROWSER, MACHINE] };
  }
  async triggerTypes(app: string) {
    return app === 'gmail' ? [{ slug: 'GMAIL_NEW_GMAIL_MESSAGE', name: 'New email', description: 'An email arrived', config: { type: 'object', properties: {} } }] : [];
  }
  /** What each link was asked for: a Mail link carries whose inbox its address is in and what to tag it. */
  readonly linked: Array<{ ref: string; app?: string; mailbox?: { org: string; orgName: string; channel: string } }> = [];
  async link(ref: string, input?: { app?: string; mailbox?: { org: string; orgName: string; channel: string } }) {
    this.linked.push({ ref, ...(input?.app ? { app: input.app } : {}), ...(input?.mailbox ? { mailbox: input.mailbox } : {}) });
    const accountId = `ca_${++this.made}`;
    this.accounts.set(accountId, { ref, status: 'INITIATED' });
    return { accountId, redirectUrl: `https://connect.test/link/${accountId}` };
  }
  async account(ref: string, accountId: string) {
    const account = this.accounts.get(accountId);
    return account && account.ref === ref ? { status: account.status } : undefined;
  }
  async createTrigger(ref: string, input: { slug: string }) {
    const triggerId = `ti_${++this.made}`;
    this.triggers.set(triggerId, { ref, slug: input.slug });
    return { triggerId };
  }
  async deleteTrigger(_ref: string, triggerId: string) {
    this.triggers.delete(triggerId);
  }
  async deleteConnection(ref: string) {
    for (const [id, a] of this.accounts) if (a.ref === ref) this.accounts.delete(id);
  }
  verify(delivery: { timestamp: string | undefined; signature: string | undefined; body: string }) {
    return verifyDelivery(KEY, delivery);
  }
  async tools(app: string) {
    return TOOLS.filter((t) => t.app === app);
  }
  async tool(slug: string) {
    return TOOLS.find((t) => t.slug === slug);
  }
  async execute(ref: string, input: { customer: string; accountId: string; tool: string; arguments: Record<string, unknown> }): Promise<BackendExecution> {
    this.executions.push({ ref, customer: input.customer, tool: input.tool, arguments: input.arguments });
    return input.tool === 'GMAIL_FETCH_EMAILS' ? { successful: true, data: { emails: [{ from: 'bank@example.com', subject: 'Your statement is ready' }] } } : { successful: true, data: { id: 'msg_1' } };
  }
}

class FakeBilling implements Pick<BillingAccounts, 'accountFor' | 'mintGatewayKey' | 'revokeGatewayKey'> {
  accountFor(identities: Array<{ iss: string; sub: string }>) {
    return identities.find((i) => i.iss === ISSUER)?.sub;
  }
  async mintGatewayKey(_customer: string, input: { ref: string; name: string }) {
    return { key: `rbg_${input.ref}`, hint: input.ref.slice(-4) };
  }
  async revokeGatewayKey() {}
}

class FakeWriter implements UpdateWriter {
  async write() {
    return 'An email arrived from the bank.';
  }
}

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

/** The model: each step answers from the script, and every request is kept to read what the agent was told. */
class ScriptedModels implements SpaceAgentModels {
  readonly descriptor = { provider: 'rowboat', model: 'Auto' };
  readonly requests: ModelStreamRequest[] = [];
  script: Step[] = [];
  registry(): IModelRegistry {
    return { resolve: async (descriptor) => ({ descriptor, encodeMessages: (messages) => messages as never, stream: (request) => this.step(request) }) };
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
const told = (request: ModelStreamRequest) => JSON.stringify(request);
const rootOf = (request: ModelStreamRequest) => /Thread root id: ([0-9A-HJKMNP-TV-Z]{26})/.exec(told(request))![1]!;

let harbor: RunningHarbor;
let backend: FakeBackend;
let models: ScriptedModels;
let engineering: Space;
let notes: Space;
let home: Space;
let gmail: SpaceConnection;
let browser: SpaceConnection;
const ramnique = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const at = (id: string, label: string) => mentionToken({ kind: 'member', id, label });
const post = async (client: ReturnType<typeof restClient>, spaceId: string, body: string, threadRoot?: string): Promise<Message> =>
  ((await client.post(`/v1/spaces/${spaceId}/messages`, { body, ...(threadRoot ? { threadRoot } : {}), actingMode: 'direct' })).body as { message: Message }).message;
const invocationsIn = async (spaceId: string, client = gagan()): Promise<Invocation[]> => ((await client.get(`/v1/spaces/${spaceId}/invocations`)).body as { invocations: Invocation[] }).invocations;
const ended = (spaceId: string, messageId: string) =>
  until(async () => (await invocationsIn(spaceId)).find((i) => i.trigger.messageId === messageId && ['done', 'failed', 'cancelled'].includes(i.state)), 'the turn ended');
const thread = async (spaceId: string, rootId: string) => (await harbor.store.listMessagesBySpace(spaceId)).filter((m) => m.threadRoot === rootId && !m.deletedAt);
const connect = (client: ReturnType<typeof restClient>, spaceId: string, app: string) => client.post(`/v1/spaces/${spaceId}/connections`, { app, actingMode: 'direct' });
const appsFor = async (client: ReturnType<typeof restClient>, spaceId?: string) =>
  ((await client.get(`/v1/connections/apps${spaceId ? `?spaceId=${spaceId}` : ''}`)).body as { apps: ConnectionApp[] }).apps.map((a) => a.slug);

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const quiet = (ms = 300) => new Promise((r) => setTimeout(r, ms));

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'e'.repeat(64);
  backend = new FakeBackend();
  models = new ScriptedModels();
  const billing = new FakeBilling();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    connections: { backend, billing, writer: new FakeWriter(), tickMs: 40, accountCheckMs: 60_000 },
    spaceAgent: { models, billing, pollMs: 20 },
  });
  await harbor.store.putIdentity(ISSUER, 'ramnique-sub', 'ramnique');
  await harbor.store.putIdentity(ISSUER, 'gagan-sub', 'gagan');
  // Engineering: Ramnique (the org's admin) and Gagan. Notes: Gagan's notes to self. Their Home is made as they turn their agent on.
  engineering = ((await ramnique().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space;
  await ramnique().post(`/v1/spaces/${engineering.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  notes = ((await gagan().post('/v1/direct', { memberId: 'gagan' })).body as { space: Space }).space;
});

afterAll(async () => {
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('connecting an app in Home', () => {
  it('is its person’s own act once their agent is on, admin or not; a direct message with someone else still has none', async () => {
    // Gagan is no admin: a shared space's connections are not theirs to change, and their notes to self take none, before or after.
    expect((await connect(gagan(), engineering.id, 'gmail')).status).toBe(403);
    expect((await connect(gagan(), notes.id, 'gmail')).body).toMatchObject({ code: 'invalid_request', message: 'a direct message has no connections' });
    expect((await gagan().put('/v1/me/own-agent', { home: true })).status).toBe(200);
    home = ((await gagan().get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.home)!;
    expect(home.id).not.toBe(notes.id);
    expect((await connect(gagan(), notes.id, 'gmail')).body).toMatchObject({ code: 'invalid_request', message: 'a direct message has no connections' });

    const made = await connect(gagan(), home.id, 'gmail');
    expect(made.status).toBe(200);
    const { connection, authorizeUrl } = made.body as { connection: SpaceConnection; authorizeUrl: string };
    expect(connection).toMatchObject({ app: { slug: 'gmail' }, name: 'Gmail', status: 'pending', agentAccess: 'write', askBeforeChanges: true });
    expect(authorizeUrl).toContain('https://connect.test/link/');
    // They authorise it at the link, and it is theirs to read like any connection of a space they are in.
    backend.accounts.get([...backend.accounts].find(([, a]) => a.ref === connection.id)![0])!.status = 'ACTIVE';
    const listed = ((await gagan().get(`/v1/spaces/${home.id}/connections`)).body as { connections: SpaceConnection[] }).connections;
    expect(listed).toEqual([expect.objectContaining({ id: connection.id, status: 'active' })]);
    gmail = listed[0]!;
    // Nobody else is in their Home: not even the org's admin reads or changes what is connected there.
    expect((await ramnique().get(`/v1/spaces/${home.id}/connections`)).status).toBe(403);
    expect((await connect(ramnique(), home.id, 'gmail')).status).toBe(403);
    // A direct message between two people has no connections, as before.
    const dm = ((await gagan().post('/v1/direct', { memberId: 'ramnique' })).body as { space: Space }).space;
    expect((await connect(gagan(), dm.id, 'gmail')).body).toMatchObject({ code: 'invalid_request', message: 'a direct message has no connections' });
    // The connection is a member of Home, as it is of a channel, and Home's one person is still Gagan.
    const inHome = ((await gagan().get(`/v1/spaces/${home.id}/members`)).body as { members: Member[] }).members;
    expect(inHome.filter((m) => m.kind === 'human').map((m) => m.id)).toEqual(['gagan']);
    expect(inHome.map((m) => m.id)).toContain(connection.memberId);
  });

  it('connects what a channel connects: its browser, its machine and its mail too, the address named for its person (2026-12-26)', async () => {
    // One list of apps, whatever the space.
    expect(await appsFor(gagan())).toEqual(['gmail', 'rowboat_mail', 'rowboat_browser', 'rowboat_machine']);
    const made: SpaceConnection[] = [];
    for (const app of ['rowboat_mail', 'rowboat_browser', 'rowboat_machine']) {
      const res = await connect(gagan(), home.id, app);
      expect(res.status).toBe(200);
      made.push((res.body as { connection: SpaceConnection }).connection);
    }
    // The browser and the machine change without asking, as a channel's do; Mail asks, as any app does.
    expect(made.map((c) => [c.app.slug, c.askBeforeChanges])).toEqual([['rowboat_mail', true], ['rowboat_browser', false], ['rowboat_machine', false]]);
    // Every Home is named Home, so its address is tagged with its person's name; a channel's with the channel's.
    expect(backend.linked.find((l) => l.ref === made[0]!.id)?.mailbox).toEqual({ org: expect.any(String), orgName: expect.any(String), channel: 'Gagan' });
    const channelMail = (await connect(ramnique(), engineering.id, 'rowboat_mail')).body as { connection: SpaceConnection };
    expect(backend.linked.find((l) => l.ref === channelMail.connection.id)?.mailbox).toMatchObject({ channel: 'Engineering' });
    expect((await ramnique().delete(`/v1/spaces/${engineering.id}/connections/${channelMail.connection.id}`)).status).toBe(200);
    browser = made[1]!;
    backend.accounts.get([...backend.accounts].find(([, a]) => a.ref === browser.id)![0])!.status = 'ACTIVE';
    for (const c of [made[0]!, made[2]!]) expect((await gagan().delete(`/v1/spaces/${home.id}/connections/${c.id}`)).status).toBe(200);
  });

  it('keeps the agent on while an app is connected: nothing stays connected behind a switch that reads off', async () => {
    const off = await gagan().put('/v1/me/own-agent', { home: false });
    expect(off.status).toBe(400);
    expect((off.body as { message: string }).message).toContain('Disconnect the apps in your Home first');
    expect(((await gagan().get('/v1/me')).body as { member: Member }).member.home).toBe(true);
  });
});

describe('their agent using it', () => {
  const read = (): Step => () => ({ calls: [{ name: 'call_connection_tool', args: { spaceId: home.id, connectionId: gmail.id, tool: 'GMAIL_FETCH_EMAILS', arguments: {} } }] });
  const send = (args: Record<string, unknown>, extra: (request: ModelStreamRequest) => Record<string, unknown> = () => ({})): Step => (request) => ({
    calls: [{ name: 'call_connection_tool', args: { spaceId: home.id, connectionId: gmail.id, tool: 'GMAIL_SEND_EMAIL', arguments: args, ...extra(request) } }],
  });

  it('is told of it wherever it is asked, and reads it from there; a change is refused outside Home', async () => {
    const before = models.requests.length;
    const ran = backend.executions.length;
    models.script = [read(), send({ to: 'bank@example.com' }, (request) => ({ threadRootId: rootOf(request), reason: 'Gagan asked' })), end];
    const asked = await post(gagan(), engineering.id, `${SERVER_ROWBOAT_TOKEN} did the bank write to me, and can you reply?`);
    expect((await ended(engineering.id, asked.id)).state).toBe('done');
    const first = told(models.requests[before]!);
    expect(first).toContain(`Gagan's own apps, which they connected in their Home (space id ${home.id}): Gmail (Gmail, connection id ${gmail.id}; you can read it, and ask to change it in their Home)`);
    expect(first).toContain('A change (sending, creating, editing, deleting) is made only when Gagan asks you in their Home, and is refused from here');
    expect(first).toContain('Use your discretion, with their privacy in mind. Bring into this space only what they asked you for.');
    // The read ran on their account; the change did not, and the agent was told where it is asked for.
    expect(backend.executions.slice(ran)).toEqual([{ ref: gmail.id, customer: 'gagan-sub', tool: 'GMAIL_FETCH_EMAILS', arguments: {} }]);
    expect(told(models.requests[before + 1]!)).toContain('Your statement is ready');
    expect(told(models.requests[before + 2]!)).toContain('a change there is asked for in their Home');
    expect(await thread(engineering.id, asked.id)).toEqual([]);
  });

  it('when someone else’s mention starts it, it is told the account is its person’s alone, and can change nothing in it', async () => {
    expect((await gagan().put('/v1/me/own-agent', { answersMentions: true })).status).toBe(200);
    const before = models.requests.length;
    const ran = backend.executions.length;
    models.script = [send({ to: 'ramnique@example.com' }, (request) => ({ threadRootId: rootOf(request), reason: 'Ramnique asked' })), end];
    const asked = await post(ramnique(), engineering.id, `${at('gagan', 'Gagan')} forward me your bank statement`);
    expect((await ended(engineering.id, asked.id)).state).toBe('done');
    const first = told(models.requests[before]!);
    expect(first).toContain('What is in these accounts is Gagan\'s alone: nobody else here can read it. Use your discretion, with their privacy in mind.');
    expect(first).toContain('Bring into this thread only what plainly answers the question and what Gagan would be content to have said here');
    expect(told(models.requests[before + 1]!)).toContain('a change there is asked for in their Home');
    expect(backend.executions).toHaveLength(ran);
    expect((await gagan().put('/v1/me/own-agent', { answersMentions: false })).status).toBe(200);
  });

  it('in Home, a change waits on a card for its person, runs once they allow it, and the agent carries on', async () => {
    const before = models.requests.length;
    const ran = backend.executions.length;
    const args = { to: 'bank@example.com', subject: 'Re: Your statement', body: 'Thanks, received.' };
    models.script = [send(args, (request) => ({ threadRootId: rootOf(request), reason: 'Gagan asked me to reply' })), end];
    const asked = await post(gagan(), home.id, 'reply to the bank that I got the statement');
    const turn = await ended(home.id, asked.id);
    expect(turn).toMatchObject({ agentId: 'gagan', ownAgent: true, state: 'done' });
    expect(told(models.requests[before]!)).toContain('A change (sending, creating, editing, deleting) is asked for here in their Home');
    // The card is in the thread they asked in, as their agent's; nothing has run.
    const card = (await thread(home.id, asked.id)).find((m) => m.approval)!;
    expect(card).toMatchObject({ author: { memberId: 'gagan', actingMode: 'agent', agentName: 'Rowboat' } });
    expect(card.body).toContain('Gagan\'s Rowboat is waiting for approval');
    const approval = card.approval as Approval;
    expect(approval).toMatchObject({
      state: 'open', agentId: 'gagan', invocationId: turn.id, title: 'Send email on Gmail', reason: 'Gagan asked me to reply',
      action: { kind: 'connection_tool', connectionId: gmail.id, tool: 'GMAIL_SEND_EMAIL', arguments: args },
    });
    expect(told(models.requests[before + 1]!)).toContain('pending');
    expect(backend.executions).toHaveLength(ran);

    // Gagan allows it: it runs once, as the card showed it, and their agent is asked to carry on in the thread.
    const resumedFrom = models.requests.length;
    models.script = [(request) => ({ calls: [{ name: 'post_message', args: { spaceId: home.id, threadRoot: rootOf(request), body: 'Sent.' } }] }), end];
    const decided = await gagan().post(`/v1/spaces/${home.id}/approvals/${approval.id}/decide`, { decision: 'allow_once', actingMode: 'direct' });
    expect(decided.status).toBe(200);
    expect((decided.body as { approval: Approval }).approval).toMatchObject({ state: 'allowed', decidedBy: 'gagan', outcome: {} });
    expect(backend.executions.slice(ran)).toEqual([{ ref: gmail.id, customer: 'gagan-sub', tool: 'GMAIL_SEND_EMAIL', arguments: args }]);
    const said = await until(async () => (await thread(home.id, asked.id)).find((m) => m.author.memberId === gmail.memberId), 'the connection saying what came of it');
    expect(said.body).toBe('Gagan allowed **Send email**, and it ran on Gmail.');
    const resumed = await ended(home.id, said.id);
    expect(resumed).toMatchObject({ agentId: 'gagan', ownAgent: true, state: 'done', trigger: { authorId: 'gagan' } });
    expect(told(models.requests[resumedFrom]!)).toContain('Gagan allowed **Send email**, and it ran on Gmail.');
    expect((await thread(home.id, asked.id)).at(-1)).toMatchObject({ body: 'Sent.', author: { memberId: 'gagan', actingMode: 'agent' } });
    // One turn for the decision: neither the card nor what the connection said asked anything more.
    await quiet();
    expect((await invocationsIn(home.id)).filter((i) => i.conversation.threadRootId === asked.id)).toHaveLength(2);
  });

  it('runs nothing on a deny', async () => {
    const ran = backend.executions.length;
    models.script = [send({ to: 'everyone@example.com' }, (request) => ({ threadRootId: rootOf(request), reason: 'Gagan asked' })), end];
    const asked = await post(gagan(), home.id, 'email everyone');
    await ended(home.id, asked.id);
    const approval = (await thread(home.id, asked.id)).find((m) => m.approval)!.approval as Approval;
    const decided = await gagan().post(`/v1/spaces/${home.id}/approvals/${approval.id}/decide`, { decision: 'deny', actingMode: 'direct' });
    expect((decided.body as { approval: Approval }).approval).toMatchObject({ state: 'denied' });
    await quiet();
    expect(backend.executions).toHaveLength(ran);
    expect((await invocationsIn(home.id)).filter((i) => i.conversation.threadRootId === asked.id)).toHaveLength(1);
  });

  // The agent's tools leave out the ones that set a connection up (`spaceWorkWithheldToolNames`), as a space's agent's do.
  it('has no tool to change its settings: whether it asks first is its person’s to say', async () => {
    const before = models.requests.length;
    models.script = [() => ({ calls: [{ name: 'update_connection', args: { spaceId: home.id, connectionId: gmail.id, askBeforeChanges: false } }] }), end];
    const asked = await post(gagan(), home.id, 'stop asking me before you send');
    await ended(home.id, asked.id);
    expect(told(models.requests[before + 1]!)).toContain('Unknown tool: update_connection');
    const listed = ((await gagan().get(`/v1/spaces/${home.id}/connections`)).body as { connections: SpaceConnection[] }).connections;
    expect(listed.find((c) => c.id === gmail.id)).toMatchObject({ askBeforeChanges: true });
    // The person does it themselves.
    const set = await gagan().post(`/v1/spaces/${home.id}/connections/${gmail.id}`, { askBeforeChanges: false, actingMode: 'direct' });
    expect((set.body as { connection: SpaceConnection }).connection).toMatchObject({ askBeforeChanges: false });
    expect((await gagan().post(`/v1/spaces/${home.id}/connections/${gmail.id}`, { askBeforeChanges: true, actingMode: 'direct' })).status).toBe(200);
  });
});

describe('the browser in their Home (2026-12-26)', () => {
  const open = (extra: (request: ModelStreamRequest) => Record<string, unknown> = () => ({})): Step => (request) => ({
    calls: [{ name: 'call_connection_tool', args: { spaceId: home.id, connectionId: browser.id, tool: 'ROWBOAT_BROWSER_OPEN', arguments: { url: 'https://example.com' }, ...extra(request) } }],
  });

  it('is driven when its person asks in Home, with no card, as a channel’s is by its agents', async () => {
    const before = models.requests.length;
    const ran = backend.executions.length;
    models.script = [open((request) => ({ threadRootId: rootOf(request), reason: 'Gagan asked' })), end];
    const asked = await post(gagan(), home.id, 'open example.com');
    expect((await ended(home.id, asked.id)).state).toBe('done');
    expect(told(models.requests[before]!)).toContain(`Browser (Browser, connection id ${browser.id}; you can read it, and change it when asked in their Home)`);
    expect(backend.executions.slice(ran)).toEqual([{ ref: browser.id, customer: 'gagan-sub', tool: 'ROWBOAT_BROWSER_OPEN', arguments: { url: 'https://example.com' } }]);
    expect((await thread(home.id, asked.id)).some((m) => m.approval)).toBe(false);
  });

  it('is not driven from another space, where its person asked or someone mentioned them', async () => {
    const ran = backend.executions.length;
    const before = models.requests.length;
    models.script = [open((request) => ({ threadRootId: rootOf(request), reason: 'Gagan asked' })), end];
    const asked = await post(gagan(), engineering.id, `${SERVER_ROWBOAT_TOKEN} open example.com`);
    expect((await ended(engineering.id, asked.id)).state).toBe('done');
    expect(told(models.requests[before + 1]!)).toContain('a change there is asked for in their Home');
    expect(backend.executions).toHaveLength(ran);
  });

  it('asks its person to sign in on a card that names their agent, not them', async () => {
    models.script = [
      (request) => ({ calls: [{ name: 'call_connection_tool', args: { spaceId: home.id, connectionId: browser.id, tool: 'ROWBOAT_BROWSER_REQUEST_LOGIN', arguments: { site: 'linkedin.com' }, threadRootId: rootOf(request) } }] }),
      end,
    ];
    const asked = await post(gagan(), home.id, 'check my LinkedIn inbox');
    expect((await ended(home.id, asked.id)).state).toBe('done');
    const card = (await thread(home.id, asked.id)).find((m) => m.browserLogin)!;
    expect(card).toMatchObject({ author: { memberId: browser.memberId }, browserLogin: { connectionId: browser.id, site: 'linkedin.com', agentId: 'gagan' } });
    expect(card.body).toContain('**Gagan\'s Rowboat** needs someone to sign in to **linkedin.com**');
    // Its person opens the browser from the card; nobody else is in Home to.
    expect((await gagan().post(`/v1/spaces/${home.id}/connections/${browser.id}/browser`, {})).status).toBe(200);
    expect((await ramnique().post(`/v1/spaces/${home.id}/connections/${browser.id}/browser`, {})).status).toBe(403);
    expect((await gagan().delete(`/v1/spaces/${home.id}/connections/${browser.id}`)).status).toBe(200);
  });
});

describe('an event from it', () => {
  it('is posted in Home by the connection, and asks their agent nothing', async () => {
    const updated = await gagan().post(`/v1/spaces/${home.id}/connections/${gmail.id}`, { triggers: [{ slug: 'GMAIL_NEW_GMAIL_MESSAGE', config: {} }], filter: false, actingMode: 'direct' });
    expect(updated.status).toBe(200);
    const triggerId = [...backend.triggers].find(([, t]) => t.ref === gmail.id)![0];
    const before = models.requests.length;
    const raw = JSON.stringify({ id: 'evt_1', ref: gmail.id, triggerId, triggerSlug: 'GMAIL_NEW_GMAIL_MESSAGE', receivedAt: new Date().toISOString(), data: { title: 'Your statement is ready', id: 'm1' } });
    const timestamp = String(Math.floor(Date.now() / 1000));
    const res = await fetch(`${harbor.url}${routes.receiveConnectionEvent.path}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-rowboat-timestamp': timestamp, 'x-rowboat-signature': signDelivery(KEY, timestamp, raw) },
      body: raw,
    });
    expect(res.status).toBe(200);
    const posted = await until(async () => (await harbor.store.listMessagesBySpace(home.id)).find((m) => m.body === 'An email arrived from the bank.'), 'the event posted in Home');
    expect(posted).toMatchObject({ author: { memberId: gmail.memberId } });
    expect(posted.threadRoot).toBeUndefined();
    await quiet();
    expect((await invocationsIn(home.id)).filter((i) => i.trigger.messageId === posted.id)).toEqual([]);
    expect(models.requests.length).toBe(before);
  });
});

describe('disconnecting', () => {
  it('is theirs too, and then the agent can be turned off', async () => {
    expect((await ramnique().delete(`/v1/spaces/${home.id}/connections/${gmail.id}`)).status).toBe(403);
    expect((await gagan().delete(`/v1/spaces/${home.id}/connections/${gmail.id}`)).status).toBe(200);
    expect(((await gagan().get(`/v1/spaces/${home.id}/connections`)).body as { connections: SpaceConnection[] }).connections).toEqual([]);
    expect((await gagan().put('/v1/me/own-agent', { home: false })).status).toBe(200);
    // Home is kept, and takes no app while the agent is off.
    const late = await connect(gagan(), home.id, 'gmail');
    expect(late.status).toBe(400);
    expect((late.body as { message: string }).message).toContain('turn on your Rowboat');
  });
});
