import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { mentionToken, type Invocation, type Member, type Message, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import type { RunningHarbor } from '../src/server.js';
import { restClient, startTestHarbor } from './helpers.js';

// Home (spec §8 Your Rowboat on the server, 2026-12-24), over the wire with a
// scripted model: a person's switch, their Home as the place their own agent
// hears everything they type (its own space beside their notes to self since
// 2026-12-25), and the look it owes them across their spaces a while after
// something is said. The quarter hour is 200ms here.

type Step = (request: ModelStreamRequest) => { text?: string; calls?: Array<{ name: string; args: unknown }> };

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
const LOOK_AFTER_MS = 200;

let harbor: RunningHarbor;
let models: ScriptedModels;
let engineering: Space;
let board: Space;
let notes: Space;
let home: Space;
const homeOf = async (client: ReturnType<typeof restClient>) => ((await client.get('/v1/spaces')).body as { spaces: Space[] }).spaces.find((s) => s.home);
const ramnique = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const harsh = () => restClient(harbor, 'dev-harsh');
const at = (id: string, label: string) => mentionToken({ kind: 'member', id, label });
const post = async (client: ReturnType<typeof restClient>, spaceId: string, body: string, threadRoot?: string): Promise<Message> =>
  ((await client.post(`/v1/spaces/${spaceId}/messages`, { body, ...(threadRoot ? { threadRoot } : {}), actingMode: 'direct' })).body as { message: Message }).message;
const setHome = (client: ReturnType<typeof restClient>, on: boolean) => client.put('/v1/me/own-agent', { home: on });
const invocationOf = async (spaceId: string, messageId: string) =>
  ((await ramnique().get(`/v1/spaces/${spaceId}/invocations`)).body as { invocations: Invocation[] }).invocations.filter((i) => i.trigger.messageId === messageId);
const said = async (spaceId: string) => (await harbor.store.listMessagesBySpace(spaceId)).filter((m) => !m.deletedAt);
/** What the agent posted in Home on its own: new messages there that its person did not type. */
const reports = async () => (await said(home.id)).filter((m) => m.threadRoot === undefined && m.author.actingMode === 'agent');

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}
const quiet = (ms = LOOK_AFTER_MS * 3) => new Promise((r) => setTimeout(r, ms));
/** No look owed and none running for this person. */
const settled = (memberId: string) => until(async () => { const look = await harbor.store.getLook(memberId); return !look || (!look.dueAt && !look.lockedAt); }, 'the look settled');

beforeAll(async () => {
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models, pollMs: 20, lookAfterMs: LOOK_AFTER_MS, lookTickMs: 25 },
  });
  // Engineering: Ramnique and Gagan. Board: private, Ramnique and Harsh. Notes: Ramnique's notes to self. Home is made as they turn it on.
  engineering = ((await ramnique().post('/v1/spaces', { name: 'Engineering' })).body as { space: Space }).space;
  await ramnique().post(`/v1/spaces/${engineering.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  board = ((await ramnique().post('/v1/spaces', { name: 'Board', visibility: 'private' })).body as { space: Space }).space;
  await ramnique().post(`/v1/spaces/${board.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  notes = ((await ramnique().post('/v1/direct', { memberId: 'ramnique' })).body as { space: Space }).space;
});

afterAll(async () => {
  await harbor.close();
});

describe('the Home switch', () => {
  it('is off for everyone: notes to self reach no agent, and nothing said makes a look due', async () => {
    expect(((await ramnique().get('/v1/me')).body as { member: Member }).member.home).toBeUndefined();
    expect(await homeOf(ramnique())).toBeUndefined();
    const note = await post(ramnique(), notes.id, 'buy milk');
    await post(gagan(), engineering.id, `${at('ramnique', 'Ramnique')} can you approve the budget?`);
    await quiet();
    expect(await invocationOf(notes.id, note.id)).toEqual([]);
    expect(await harbor.store.getLook('ramnique')).toBeUndefined();
    expect(models.requests).toHaveLength(0);
  });

  it('is the person’s own to turn on, beside the mention switch, which it leaves alone', async () => {
    const on = await setHome(ramnique(), true);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ member: { id: 'ramnique', home: true } });
    expect((on.body as { member: Member }).member.answersMentions).toBeUndefined();
    // Setting it again changes nothing, and an empty request is a no-op.
    expect((await setHome(ramnique(), true)).body).toMatchObject({ member: { home: true } });
    expect((await ramnique().put('/v1/me/own-agent', {})).body).toMatchObject({ member: { home: true } });
    // Their Home: a channel of theirs alone, and not their notes to self (2026-12-25; a channel since 2026-12-26).
    home = (await homeOf(ramnique()))!;
    expect(home).toMatchObject({ name: 'Home', kind: 'shared', visibility: 'private', home: 'ramnique' });
    expect(home.participants).toBeUndefined();
    expect(home.id).not.toBe(notes.id);
    expect(((await ramnique().get(`/v1/spaces/${home.id}/members`)).body as { members: Member[] }).members.map((m) => m.id)).toEqual(['ramnique']);
    // Their notes to self are the one direct space of theirs alone, as before.
    expect(((await ramnique().get('/v1/spaces?includeDirect=true')).body as { spaces: Space[] }).spaces.filter((s) => s.kind === 'direct').map((s) => s.id)).toEqual([notes.id]);
    expect(((await ramnique().post('/v1/direct', { memberId: 'ramnique' })).body as { space: Space; created: boolean })).toMatchObject({ space: { id: notes.id }, created: false });
    expect(((await ramnique().get('/v1/spaces?includeDirect=true')).body as { spaces: Space[] }).spaces.find((s) => s.id === notes.id)?.home).toBeUndefined();
  });

  it('makes their Home as it first turns on, and keeps that one: listed only while the agent is on, and found again', async () => {
    const own = async () => ((await harsh().get('/v1/spaces')).body as { spaces: Space[] }).spaces.filter((s) => s.home);
    expect(await own()).toEqual([]);
    expect((await setHome(harsh(), true)).status).toBe(200);
    const [made] = await own();
    expect(await own()).toEqual([expect.objectContaining({ kind: 'shared', home: 'harsh' })]);
    // Off, it is kept and listed to no client, old or new; on again, it is the same one.
    expect((await setHome(harsh(), false)).status).toBe(200);
    expect(await own()).toEqual([]);
    expect((await harbor.store.getHomeSpace('harsh'))?.id).toBe(made!.id);
    expect((await setHome(harsh(), true)).status).toBe(200);
    expect((await own()).map((s) => s.id)).toEqual([made!.id]);
    // Opening their notes to self makes a direct space, which is not their Home.
    const opened = ((await harsh().post('/v1/direct', { memberId: 'harsh' })).body as { space: Space; created: boolean });
    expect(opened).toMatchObject({ created: true, space: { kind: 'direct', participants: ['harsh'] } });
    expect(opened.space.id).not.toBe(made!.id);
    expect(opened.space.home).toBeUndefined();
    expect((await setHome(harsh(), false)).status).toBe(200);
  });

  it('is a channel that stays theirs alone: no second person, no rename, no end, and nobody else reads it', async () => {
    expect((await ramnique().post(`/v1/spaces/${home.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('nobody else can be added') });
    expect((await ramnique().post(`/v1/spaces/${home.id}/rename`, { name: 'Den', actingMode: 'direct' })).status).toBe(400);
    expect((await ramnique().delete(`/v1/spaces/${home.id}`)).status).toBe(400);
    expect((await ramnique().post(`/v1/spaces/${home.id}/leave`, { actingMode: 'direct' })).status).toBe(400);
    // Ramnique is the org's admin: an admin's acts on a channel are refused on a Home too, their own included.
    expect((await ramnique().post(`/v1/spaces/${home.id}/archive`, { actingMode: 'direct' })).status).toBe(400);
    expect((await ramnique().post(`/v1/spaces/${home.id}/agent`, { enabled: true, actingMode: 'direct' })).body).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('person’s own') });
    // Nobody else reads it, joins it, or finds it.
    expect((await gagan().get(`/v1/spaces/${home.id}/stream`)).status).toBe(403);
    expect((await gagan().post(`/v1/spaces/${home.id}/join`, {})).status).toBe(403);
    expect(await homeOf(gagan())).toBeUndefined();
  });
});

describe('in Home', () => {
  it('leaves their notes to self alone: what they jot there reaches no agent', async () => {
    const before = models.requests.length;
    const note = await post(ramnique(), notes.id, 'buy oat milk');
    await quiet();
    expect(await invocationOf(notes.id, note.id)).toEqual([]);
    expect(models.requests.length).toBe(before);
  });

  it('everything its person types reaches their agent, with no address', async () => {
    const before = models.requests.length;
    models.script = [(request) => ({ calls: [{ name: 'post_message', args: { spaceId: home.id, threadRoot: /Thread root id: ([0-9A-HJKMNP-TV-Z]{26})/.exec(told(request))![1], body: 'Nothing is on your plate.' } }] }), end];
    const asked = await post(ramnique(), home.id, 'what is on my plate?');
    const [invocation] = await invocationOf(home.id, asked.id);
    expect(invocation).toMatchObject({ agentId: 'ramnique', ownAgent: true, trigger: { authorId: 'ramnique' } });
    await until(async () => (await invocationOf(home.id, asked.id)).find((i) => i.state === 'done'), 'the turn ended');
    expect(told(models.requests[before]!)).toContain('You are asked in their Home');
    const reply = (await said(home.id)).find((m) => m.threadRoot === asked.id);
    expect(reply).toMatchObject({ body: 'Nothing is on your plate.', author: { memberId: 'ramnique', actingMode: 'agent', agentName: 'Rowboat' } });
    // Its own reply there asks nothing, and makes no look due: it is its person's.
    await quiet();
    expect(await invocationOf(home.id, reply!.id)).toEqual([]);
    expect(await harbor.store.getLook('ramnique')).toBeUndefined();
  });
});

describe('the look', () => {
  const setLook = (client: ReturnType<typeof restClient>, on: boolean) => client.put('/v1/me/own-agent', { proactive: on });

  it('is its own switch, off with the agent on: nothing said makes a look due until its person turns it on (2026-12-25)', async () => {
    const before = models.requests.length;
    expect(((await ramnique().get('/v1/me')).body as { member: Member }).member).toMatchObject({ home: true });
    expect(((await ramnique().get('/v1/me')).body as { member: Member }).member.proactive).toBeUndefined();
    await post(gagan(), engineering.id, 'standup moved to ten');
    await quiet();
    expect(await harbor.store.getLook('ramnique')).toBeUndefined();
    expect(models.requests.length).toBe(before);
    // It is part of the agent being on: Harsh, whose agent is off, is told to turn that on first.
    const refused = await setLook(harsh(), true);
    expect(refused.status).toBe(400);
    expect((refused.body as { message: string }).message).toContain('turn on your Rowboat first');
    const on = await setLook(ramnique(), true);
    expect(on.status).toBe(200);
    expect(on.body).toMatchObject({ member: { id: 'ramnique', home: true, proactive: true } });
    // What was said before it was on is not owed a look.
    expect(await harbor.store.getLook('ramnique')).toBeUndefined();
  });

  it('a while after something is said in its person’s spaces, it is handed what is new across them and reports in Home', async () => {
    const before = models.requests.length;
    models.script = [
      () => ({ calls: [{ name: 'post_message', args: { spaceId: home.id, body: 'Two things wait on you: the budget, and the board deck.' } }] }),
      end,
    ];
    // A burst across two spaces, and something its person said themselves.
    const budget = await post(gagan(), engineering.id, `${at('ramnique', 'Ramnique')} can you approve the budget?`);
    await post(ramnique(), engineering.id, 'looking at it later');
    const deck = await post(harsh(), board.id, 'The board deck needs your numbers by Friday.');
    expect((await harbor.store.getLook('ramnique'))?.dueAt).toBeDefined();

    const [report] = await until(async () => { const r = await reports(); return r.length > 0 && r; }, 'the report in Home');
    expect(report).toMatchObject({ body: 'Two things wait on you: the budget, and the board deck.', author: { memberId: 'ramnique', actingMode: 'agent', agentName: 'Rowboat' } });
    await settled('ramnique');
    // The report is theirs to read: Home shows it unread and Activity lists it, though the message is
    // authored as them. What they typed in Home themselves, earlier, is not unread.
    const unread = ((await ramnique().get('/v1/unread')).body as { spaces: Array<{ spaceId: string; unreadRoots: number }> }).spaces.find((s) => s.spaceId === home.id);
    expect(unread?.unreadRoots).toBe(1);
    const activity = ((await ramnique().get('/v1/activity?unread=true')).body as { items: Array<{ id: string; kind: string; spaceId: string }> }).items;
    expect(activity.filter((i) => i.spaceId === home.id)).toEqual([expect.objectContaining({ id: `m:${report!.id}`, kind: 'dm' })]);

    // One turn for the burst, told what is new by space, and never what its person said.
    expect(models.requests.length - before).toBe(2);
    const heard = told(models.requests[before]!);
    expect(heard).toContain('This is a look across Ramnique\'s spaces, not a request');
    expect(heard).toContain('In the space \\"Engineering\\"');
    expect(heard).toContain('can you approve the budget?');
    expect(heard).toContain(`message ${budget.id}, mentions Ramnique`);
    expect(heard).toContain(`/s/${engineering.id}/m/${budget.id}`);
    expect(heard).toContain('In the space \\"Board\\"');
    expect(heard).toContain(`message ${deck.id}`);
    expect(heard).not.toContain('looking at it later');
    expect(heard).toContain(`tell them in their Home (space id ${home.id})`);
    // Nobody asked: there is no invocation, and nothing shows as working in the spaces it read.
    expect(((await ramnique().get(`/v1/spaces/${engineering.id}/invocations`)).body as { invocations: Invocation[] }).invocations.filter((i) => i.ownAgent)).toEqual([]);
  });

  it('reads on from where it last read, and posts nothing when told nothing waits', async () => {
    const before = models.requests.length;
    const reported = (await reports()).length;
    models.script = [end];
    const later = await post(gagan(), engineering.id, 'Thanks all, shipping now.');
    await until(async () => models.requests.length > before, 'the next look');
    await settled('ramnique');
    const heard = told(models.requests[before]!);
    expect(heard).toContain(`message ${later.id}`);
    expect(heard).not.toContain('can you approve the budget?');
    expect((await reports()).length).toBe(reported);
  });

  it('is owed to no one for what only they said, and to nobody who has not turned it on', async () => {
    const before = models.requests.length;
    await post(ramnique(), engineering.id, 'a note from me alone');
    await quiet();
    expect((await harbor.store.getLook('ramnique'))?.dueAt).toBeUndefined();
    // Gagan read all of the above and has not turned their agent on.
    expect(await harbor.store.getLook('gagan')).toBeUndefined();
    expect(models.requests.length).toBe(before);
  });

  it('stops when it is turned off, with the agent left on', async () => {
    const before = models.requests.length;
    const off = await setLook(ramnique(), false);
    expect(off.body).toMatchObject({ member: { id: 'ramnique', home: true } });
    expect((off.body as { member: Member }).member.proactive).toBeUndefined();
    await post(gagan(), engineering.id, `${at('ramnique', 'Ramnique')} and another`);
    await quiet();
    expect((await harbor.store.getLook('ramnique'))?.dueAt).toBeUndefined();
    expect(models.requests.length).toBe(before);
    expect((await setLook(ramnique(), true)).body).toMatchObject({ member: { proactive: true } });
  });

  it('stops when the agent is turned off, which turns it off too', async () => {
    const before = models.requests.length;
    const off = await setHome(ramnique(), false);
    expect(off.body).toMatchObject({ member: { id: 'ramnique' } });
    expect((off.body as { member: Member }).member.home).toBeUndefined();
    expect((off.body as { member: Member }).member.proactive).toBeUndefined();
    await post(gagan(), engineering.id, `${at('ramnique', 'Ramnique')} one more thing`);
    const note = await post(ramnique(), home.id, 'back to plain notes');
    await quiet();
    expect((await harbor.store.getLook('ramnique'))?.dueAt).toBeUndefined();
    expect(await invocationOf(home.id, note.id)).toEqual([]);
    expect(models.requests.length).toBe(before);
  });
});
