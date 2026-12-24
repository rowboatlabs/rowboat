import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { routes, type Invocation, type Member, type ServerFrame } from '@rowboat/spaces-protocol';
import { AGENT_HOP_LIMIT } from '../src/policy.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, liveClient, restClient, startTestHarbor, type LiveClient } from './helpers.js';

// Invoking agent members (spec §8, 2026-09-30), end to end against a
// reference connector: the smallest thing that honors the contract — it
// listens on its agent's key, acknowledges what Harbor delivers, reports
// state, and acts through the ordinary routes.

let harbor: RunningHarbor;
let spaceId: string;
const as = (token: string) => restClient(harbor, token);
const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;
const tag = (agent: Member) => `[@${agent.displayName}](#member:${agent.id}?tag)`;

/** The reference connector: one agent's key, its live connection, and the connector operations. */
class Connector {
  readonly rest;
  private constructor(
    readonly agent: Member,
    readonly key: string,
    readonly live: LiveClient,
  ) {
    this.rest = restClient(harbor, key);
  }
  static async start(agent: Member, key: string): Promise<Connector> {
    return new Connector(agent, key, await liveClient(harbor, key));
  }
  delivered(): Invocation[] {
    return this.live.frames.flatMap((f) => (f.kind === 'invocation' ? [f.invocation] : []));
  }
  async next(after = 0): Promise<Invocation> {
    await this.live.until(() => this.delivered().length > after, `invocation #${after + 1} for ${this.agent.displayName}`);
    return this.delivered()[after]!;
  }
  ack(id: string) {
    return this.rest.post(`/v1/agent/invocations/${id}/ack`);
  }
  report(id: string, update: Record<string, unknown>) {
    return this.rest.post(`/v1/agent/invocations/${id}/update`, update);
  }
  close() {
    this.live.close();
  }
}

async function addAgent(owner: string, name: string, personal = false): Promise<{ agent: Member; key: string }> {
  const created = await as(`dev-${owner}`).post('/v1/agents', { displayName: name, personal });
  const agent = created.body.agent as Member;
  await as(`dev-${owner}`).post(`/v1/spaces/${spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
  return { agent, key: created.body.key.secret };
}

async function post(token: string, body: string, extra: Record<string, unknown> = {}) {
  const r = await as(token).post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct', ...extra });
  expect(r.status).toBe(200);
  return routes.postMessage.response.parse(r.body);
}

let hermes: Connector;

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    silentCheckMs: 50,
    // A second space: a one-space org is a group chat, where DMs are off (2026-10-07).
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'harsh', displayName: 'Harsh' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
  });
  const ram = (await harbor.store.getMember('ramnique'))!;
  await harbor.store.putMember({ ...ram, role: 'admin' });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  const h = await addAgent('ramnique', 'Hermes');
  hermes = await Connector.start(h.agent, h.key);
});

afterAll(async () => {
  hermes.close();
  await harbor.close();
});

describe('the trigger', () => {
  it('a mention invokes: pending, delivered live, listed for a reconnecting connector', async () => {
    const before = hermes.delivered().length;
    const { message, invocations } = await post('dev-harsh', `${mention(hermes.agent)} summarise the thread`);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      agentId: hermes.agent.id,
      state: 'pending',
      depth: 0,
      conversation: { spaceId, threadRootId: message.id },
      trigger: { messageId: message.id, authorId: 'harsh' },
      where: { spaceKind: 'shared', spaceName: 'Payments' },
    });
    expect((await hermes.next(before)).id).toBe(invocations[0]!.id);
    const listed = (await hermes.rest.get('/v1/agent/invocations')).body.invocations as Invocation[];
    expect(listed.map((i) => i.id)).toContain(invocations[0]!.id);
    await hermes.ack(invocations[0]!.id);
    await hermes.report(invocations[0]!.id, { state: 'done' });
  });

  it('no mention, no invocation; an agent’s own post never invokes itself', async () => {
    expect((await post('dev-harsh', 'just chatting')).invocations).toEqual([]);
    expect((await post(hermes.key, `note to ${mention(hermes.agent)}`)).invocations).toEqual([]);
  });
});

// A tag names an agent without asking it (2026-12-17, Arjun: "a way to mention an agent in a chat without invoking it").
describe('a tag', () => {
  it('stamps the agent like a mention and invokes no one; a plain token beside it still asks', async () => {
    const tagged = await post('dev-harsh', `${tag(hermes.agent)} wrote the parser, have a look`);
    expect(tagged.invocations).toEqual([]);
    expect(tagged.message.mentions).toEqual([hermes.agent.id]);
    const asked = await post('dev-harsh', `${tag(hermes.agent)} wrote it; ${mention(hermes.agent)} fix it`);
    expect(asked.invocations.map((i) => i.agentId)).toEqual([hermes.agent.id]);
    await hermes.report(asked.invocations[0]!.id, { state: 'done' });
  });

  it('from an agent, names another agent without handing it work', async () => {
    const other = await addAgent('ramnique', 'Scout');
    const started = await post('dev-harsh', `${mention(hermes.agent)} who reviews this?`);
    const answer = await post(hermes.key, `${tag(other.agent)} does; I'll leave it to them`, { threadRoot: started.message.id });
    expect(answer.invocations).toEqual([]);
    expect(answer.message.mentions).toEqual([other.agent.id]);
    await hermes.report(started.invocations[0]!.id, { state: 'done' });
  });

  it('counts as naming someone, so a reply that tags the agent is not a follow-up to it', async () => {
    const asked = await post('dev-harsh', `${mention(hermes.agent)} look at the logs`);
    await hermes.report(asked.invocations[0]!.id, { state: 'done' });
    const root = asked.message.id;
    await post(hermes.key, 'two errors', { threadRoot: root });
    expect((await post('dev-harsh', `thanks ${tag(hermes.agent)}`, { threadRoot: root })).invocations).toEqual([]);
  });

  it('in a DM the agent is still invoked: the DM asks, not the token', async () => {
    const dm = (await as('dev-ramnique').post('/v1/direct', { memberId: hermes.agent.id })).body.space.id;
    const r = await as('dev-ramnique').post(`/v1/spaces/${dm}/messages`, { body: `hi ${tag(hermes.agent)}`, actingMode: 'direct' });
    expect(r.body.invocations.map((i: Invocation) => i.agentId)).toEqual([hermes.agent.id]);
    await hermes.report(r.body.invocations[0].id, { state: 'done' });
  });
});

describe('progress', () => {
  it('pending → working → done, with an activity line, and the space sees every state', async () => {
    const watcher = await liveClient(harbor, 'dev-ramnique');
    try {
      watcher.send({ kind: 'subscribe', spaceId });
      await watcher.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'subscribed');
      const { invocations } = await post('dev-harsh', `${mention(hermes.agent)} run the tests`);
      const id = invocations[0]!.id;
      expect((await hermes.ack(id)).body.invocation.state).toBe('working');
      const lateWake = await harbor.service.failPendingInvocation({ memberId: hermes.agent.id, agent: true }, id, 'VM start timed out');
      expect(lateWake.state).toBe('working');
      expect((await hermes.report(id, { state: 'working', activity: 'Running tests' })).body.invocation.activity).toBe('Running tests');
      expect((await hermes.report(id, { state: 'done' })).body.invocation).toMatchObject({ state: 'done' });
      const states = () =>
        watcher.frames
          .filter((f): f is Extract<ServerFrame, { kind: 'invocation_state' }> => f.kind === 'invocation_state' && f.invocation.id === id)
          .map((f) => [f.invocation.state, f.invocation.activity ?? null]);
      await watcher.until(() => states().length === 4, 'four states');
      expect(states()).toEqual([['pending', null], ['working', null], ['working', 'Running tests'], ['done', null]]);
      // A finished invocation takes no more reports.
      expect((await hermes.report(id, { state: 'working' })).status).toBe(400);
    } finally {
      watcher.close();
    }
  });
});

describe('in-memory turn activity', () => {
  async function listed(id: string) {
    const response = await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`);
    expect(response.status).toBe(200);
    return (response.body.invocations as Invocation[]).find((i) => i.id === id)!;
  }

  it('snapshots all reported lines for a late viewer, streams only new lines, and never persists history', async () => {
    const watcher = await liveClient(harbor, 'dev-ramnique');
    try {
      watcher.send({ kind: 'subscribe', spaceId });
      await watcher.until((fs) => fs.some((f) => f.kind === 'subscribed'), 'subscribed');
      const { invocations } = await post('dev-harsh', `${mention(hermes.agent)} activity history`);
      const id = invocations[0]!.id;
      await hermes.ack(id);
      for (const activity of ['Reading files', 'Reading files', 'Running tests', 'Reading files']) {
        expect((await hermes.report(id, { state: 'working', activity })).status).toBe(200);
      }
      await hermes.report(id, { state: 'waiting', activity: 'Which branch?' });
      const snapshot = await listed(id);
      expect(snapshot.activityHistory?.map((e) => e.activity)).toEqual(['Reading files', 'Running tests', 'Reading files', 'Which branch?']);
      expect(snapshot.activityHistory?.at(-1)?.state).toBe('waiting');
      const entries = () => watcher.frames.flatMap((f) => f.kind === 'invocation_state' && f.invocation.id === id && f.activityEntry ? [f.activityEntry] : []);
      await watcher.until(() => entries().length === 4, 'four activity entries');
      expect(entries()).toEqual(snapshot.activityHistory);
      expect(new Set(entries().map((e) => e.id)).size).toBe(4);
      expect((await harbor.store.getInvocation(id))?.activityHistory).toBeUndefined();
      expect(watcher.frames.filter((f) => f.kind === 'invocation_state' && f.invocation.id === id).every((f) => f.kind !== 'invocation_state' || f.invocation.activityHistory === undefined)).toBe(true);
      expect((await listed(id)).activityHistory).toEqual(snapshot.activityHistory);
      expect((await as('dev-gagan').get(`/v1/spaces/${spaceId}/invocations`)).status).toBe(403);
      await hermes.report(id, { state: 'done' });
      expect((await listed(id)).activityHistory).toBeUndefined();
    } finally {
      watcher.close();
    }
  });

  it.each(['done', 'failed', 'cancelled'] as const)('clears history on %s and isolates simultaneous turns', async (state) => {
    const first = (await post('dev-harsh', `${mention(hermes.agent)} first`)).invocations[0]!;
    const second = (await post('dev-harsh', `${mention(hermes.agent)} second`)).invocations[0]!;
    await hermes.report(first.id, { state: 'working', activity: 'First task' });
    await hermes.report(second.id, { state: 'working', activity: 'Second task' });
    await hermes.report(first.id, { state });
    expect((await listed(first.id)).activityHistory).toBeUndefined();
    expect((await listed(second.id)).activityHistory?.map((e) => e.activity)).toEqual(['Second task']);
    await hermes.report(second.id, { state: 'done' });
  });

  it('does not record a report whose transaction rolls back', async () => {
    const id = (await post('dev-harsh', `${mention(hermes.agent)} rollback`)).invocations[0]!.id;
    await hermes.report(id, { state: 'working', activity: 'Committed' });
    const lock = harbor.store.withSpaceLock.bind(harbor.store);
    const failCommit = vi.spyOn(harbor.store, 'withSpaceLock').mockImplementationOnce((space, fn) => lock(space, async () => {
      await fn();
      throw new Error('simulated rollback');
    }));
    try {
      expect((await hermes.report(id, { state: 'working', activity: 'Never committed' })).status).toBe(500);
    } finally {
      failCommit.mockRestore();
    }
    expect((await listed(id)).activityHistory?.map((e) => e.activity)).toEqual(['Committed']);
    await hermes.report(id, { state: 'done' });
  });
});

describe('the queue', () => {
  it('holds a second mention in the same thread until the first finishes; another thread runs at once', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} task one`);
    const root = first.message.id;
    const second = await post('dev-ramnique', `${mention(hermes.agent)} and this too`, { threadRoot: root });
    expect(second.invocations[0]!.state).toBe('queued');
    const elsewhere = await post('dev-ramnique', `${mention(hermes.agent)} unrelated`);
    expect(elsewhere.invocations[0]!.state).toBe('pending');
    const seen = hermes.delivered().length;
    await hermes.ack(first.invocations[0]!.id);
    await hermes.report(first.invocations[0]!.id, { state: 'done' });
    // Done frees the thread: the queued one is delivered.
    const next = await hermes.next(seen);
    expect(next.id).toBe(second.invocations[0]!.id);
    expect(next.state).toBe('pending');
    for (const i of [next.id, elsewhere.invocations[0]!.id]) await hermes.report(i, { state: 'done' });
  });

  it('runs queued turns in the order their messages were posted, whatever the clocks say', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} one`);
    const root = first.message.id;
    const second = (await post('dev-harsh', `${mention(hermes.agent)} two`, { threadRoot: root })).invocations[0]!;
    const third = (await post('dev-harsh', `${mention(hermes.agent)} three`, { threadRoot: root })).invocations[0]!;
    // Another Harbor instance with a clock running behind stamped the later one earlier.
    const skewed = (await harbor.store.getInvocation(third.id))!;
    await harbor.store.putInvocation({ ...skewed, createdAt: new Date(Date.parse(second.createdAt) - 60_000).toISOString() });
    const seen = hermes.delivered().length;
    await hermes.report(first.invocations[0]!.id, { state: 'done' });
    expect((await hermes.next(seen)).id).toBe(second.id);
    await hermes.report(second.id, { state: 'done' });
    expect((await hermes.next(seen + 1)).id).toBe(third.id);
    await hermes.report(third.id, { state: 'done' });
  });

  it('delivers a mention at once as the answer to a turn waiting on a person', async () => {
    const asked = await post('dev-harsh', `${mention(hermes.agent)} deploy it`);
    const id = asked.invocations[0]!.id;
    await hermes.ack(id);
    const waiting = await hermes.report(id, { state: 'waiting', activity: 'Approve the migration?' });
    expect(waiting.body.invocation).toMatchObject({ state: 'waiting', activity: 'Approve the migration?' });
    const answer = await post('dev-harsh', `${mention(hermes.agent)} approved`, { threadRoot: asked.message.id });
    expect(answer.invocations[0]).toMatchObject({ state: 'pending', answers: id });
    await hermes.report(answer.invocations[0]!.id, { state: 'done' });
    await hermes.report(id, { state: 'working' });
    await hermes.report(id, { state: 'done' });
  });

  it('fails a working turn silent for 30 minutes when its thread next needs the turn', async () => {
    const stuck = await post('dev-harsh', `${mention(hermes.agent)} long job`);
    const id = stuck.invocations[0]!.id;
    await hermes.ack(id);
    const current = (await harbor.store.getInvocation(id))!;
    await harbor.store.putInvocation({ ...current, updatedAt: new Date(Date.now() - 31 * 60 * 1000).toISOString() });
    const again = await post('dev-harsh', `${mention(hermes.agent)} still there?`, { threadRoot: stuck.message.id });
    expect(again.invocations[0]!.state).toBe('pending');
    expect((await harbor.store.getInvocation(id))).toMatchObject({ state: 'failed', error: expect.stringMatching(/30 minutes/) });
    await hermes.report(again.invocations[0]!.id, { state: 'done' });
  });

  it('fails one that goes silent with a message already waiting, and delivers that message (2026-12-10)', async () => {
    const stuck = await post('dev-harsh', `${mention(hermes.agent)} long job`);
    const id = stuck.invocations[0]!.id;
    await hermes.ack(id);
    const waiting = (await post('dev-harsh', `${mention(hermes.agent)} and this`, { threadRoot: stuck.message.id })).invocations[0]!;
    // Silent as long, but nothing waits behind it: its connector may yet come back to it.
    const alone = (await post('dev-harsh', `${mention(hermes.agent)} another long job`)).invocations[0]!;
    await hermes.ack(alone.id);
    await new Promise((r) => setTimeout(r, 200));
    expect((await harbor.store.getInvocation(waiting.id))!.state).toBe('queued'); // heard from just now: not silent
    const seen = hermes.delivered().length;
    const longAgo = new Date(Date.now() - 31 * 60 * 1000).toISOString();
    for (const silent of [alone.id, id]) await harbor.store.putInvocation({ ...(await harbor.store.getInvocation(silent))!, updatedAt: longAgo });
    expect((await hermes.next(seen)).id).toBe(waiting.id);
    expect(await harbor.store.getInvocation(id)).toMatchObject({ state: 'failed', error: expect.stringMatching(/30 minutes/) });
    expect((await harbor.store.getInvocation(alone.id))!.state).toBe('working');
    for (const left of [waiting.id, alone.id]) await hermes.report(left, { state: 'done' });
  });
});

describe('thread follow-ups without a mention (2026-10-27)', () => {
  /** A thread where Harsh asked Hermes something, with that turn finished. */
  async function askedHermes() {
    const asked = await post('dev-harsh', `${mention(hermes.agent)} look at the logs`);
    await hermes.report(asked.invocations[0]!.id, { state: 'done' });
    return asked.message.id;
  }
  const reply = (token: string, body: string, root: string, extra: Record<string, unknown> = {}) =>
    post(token, body, { threadRoot: root, ...extra });

  it('a reply that mentions nobody continues its author’s conversation with the agent', async () => {
    const root = await askedHermes();
    const seen = hermes.delivered().length;
    const { message, invocations } = await reply('dev-harsh', 'and the ones from yesterday?', root);
    expect(invocations).toHaveLength(1);
    expect(invocations[0]).toMatchObject({
      agentId: hermes.agent.id,
      state: 'pending',
      depth: 0,
      conversation: { spaceId, threadRootId: root },
      trigger: { messageId: message.id, authorId: 'harsh' },
    });
    expect((await hermes.next(seen)).id).toBe(invocations[0]!.id);
    // A follow-up while the turn still runs queues behind it, like a mention.
    expect((await reply('dev-harsh', 'also the errors', root)).invocations[0]!.state).toBe('queued');
    await hermes.report(invocations[0]!.id, { state: 'done' });
    const queued = await hermes.next(seen + 1);
    await hermes.report(queued.id, { state: 'done' });
  });

  it('only for the person who invoked it: someone else’s reply in the thread invokes nobody', async () => {
    const root = await askedHermes();
    expect((await reply('dev-ramnique', 'I can take this one', root)).invocations).toEqual([]);
  });

  it('not when the reply mentions anyone, is sent to people only, or is not a person acting directly', async () => {
    const root = await askedHermes();
    const ram = (await harbor.store.getMember('ramnique'))!;
    expect((await reply('dev-harsh', `[@Ramnique](#member:${ram.id}) can you check?`, root)).invocations).toEqual([]);
    const toPeople = await reply('dev-harsh', 'thanks, team', root, { peopleOnly: true });
    expect(toPeople.invocations).toEqual([]);
    expect(toPeople.message.peopleOnly).toBe(true);
    const listed = await as('dev-harsh').get(`/v1/spaces/${spaceId}/threads/${root}`);
    const stored = (listed.body.messages as Array<{ id: string; peopleOnly?: boolean }>).find((m) => m.id === toPeople.message.id);
    expect(stored?.peopleOnly).toBe(true);
    expect((await reply('dev-harsh', 'drafted by my assistant', root, { actingMode: 'agent', agentName: 'Rowboat' })).invocations).toEqual([]);
    expect((await post(hermes.key, 'a note from Hermes', { threadRoot: root })).invocations).toEqual([]);
  });

  it('only while the conversation is the thread’s latest (2026-11-05): after the agent’s answer, not after someone else', async () => {
    const root = await askedHermes();
    await post(hermes.key, 'found two errors', { threadRoot: root });
    const answered = await reply('dev-harsh', 'which one first?', root);
    expect(answered.invocations.map((i) => i.agentId)).toEqual([hermes.agent.id]);
    await hermes.report(answered.invocations[0]!.id, { state: 'done' });
    await reply('dev-ramnique', 'I saw those too', root);
    expect((await reply('dev-harsh', 'nice, thanks', root)).invocations).toEqual([]);
    // Nor after the author's own reply to people: the conversation moved on.
    expect((await reply('dev-harsh', 'one more for the team', root)).invocations).toEqual([]);
  });

  it('not on a new message in the stream, which starts a conversation of its own', async () => {
    await askedHermes();
    expect((await post('dev-harsh', 'unrelated news')).invocations).toEqual([]);
  });

  it('goes to the agent its author invoked last in the thread, and no other', async () => {
    const created = await as('dev-ramnique').post('/v1/agents', { displayName: 'Codex' });
    const codex = created.body.agent as Member;
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [codex.id], actingMode: 'direct' });
    const codexKey = created.body.key.secret as string;
    const root = await askedHermes();
    const handed = await reply('dev-harsh', `${mention(codex)} fix what Hermes found`, root);
    await restClient(harbor, codexKey).post(`/v1/agent/invocations/${handed.invocations[0]!.id}/update`, { state: 'done' });
    const { invocations } = await reply('dev-harsh', 'and add a test', root);
    expect(invocations.map((i) => i.agentId)).toEqual([codex.id]);
    await restClient(harbor, codexKey).post(`/v1/agent/invocations/${invocations[0]!.id}/update`, { state: 'done' });
  });

  it('follows the agent’s rules: once it is personal, its owner’s follow-ups only', async () => {
    const root = await askedHermes();
    expect((await as('dev-ramnique').put(`/v1/agents/${hermes.agent.id}/personal`, { personal: true })).status).toBe(200);
    try {
      const refused = (await reply('dev-harsh', 'one more thing', root)).invocations;
      expect(refused).toHaveLength(1);
      expect(refused[0]).toMatchObject({ agentId: hermes.agent.id, state: 'refused' });
      // A refused one never reached the agent: the next reply finds Harsh's earlier turn and is refused again, no work done.
      expect((await reply('dev-harsh', 'hello?', root)).invocations[0]!.state).toBe('refused');
    } finally {
      await as('dev-ramnique').put(`/v1/agents/${hermes.agent.id}/personal`, { personal: false });
    }
  });
});

describe('who may invoke', () => {
  it('refuses a DM alone, and allows it once the person shares a space with the agent', async () => {
    const dm = (await as('dev-gagan').post('/v1/direct', { memberId: hermes.agent.id })).body.space.id;
    const inDm = (body: string) => as('dev-gagan').post(`/v1/spaces/${dm}/messages`, { body, actingMode: 'direct' });
    const refused = (await inDm(`${mention(hermes.agent)} hi`)).body.invocations[0];
    expect(refused).toMatchObject({ state: 'refused', refusal: { reason: 'not_permitted' } });
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
    const allowed = (await inDm(`${mention(hermes.agent)} hi again`)).body.invocations[0];
    expect(allowed).toMatchObject({ state: 'pending', where: { spaceKind: 'direct' } });
    await hermes.report(allowed.id, { state: 'done' });
  });

  it('lets agents hand work on up to the hop limit, then refuses the next', async () => {
    const chain = await Promise.all(Array.from({ length: AGENT_HOP_LIMIT + 2 }, async (_, n) => {
      const { agent, key } = await addAgent('harsh', `Agent ${n}`);
      return Connector.start(agent, key);
    }));
    try {
      const start = await post('dev-harsh', `${mention(chain[0]!.agent)} start`);
      const root = start.message.id;
      let invocation = start.invocations[0]!;
      for (let hop = 0; hop <= AGENT_HOP_LIMIT; hop += 1) {
        await chain[hop]!.ack(invocation.id);
        const handOff = await post(chain[hop]!.key, `${mention(chain[hop + 1]!.agent)} over to you`, { threadRoot: root });
        invocation = handOff.invocations[0]!;
        expect(invocation.depth).toBe(hop + 1);
      }
      expect(invocation).toMatchObject({ state: 'refused', refusal: { reason: 'hop_limit' } });
    } finally {
      for (const c of chain) c.close();
    }
  });
});

describe('cancel and stop', () => {
  it('lets the invoker cancel a queued invocation, and nobody else', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} one`);
    const queued = (await post('dev-harsh', `${mention(hermes.agent)} two`, { threadRoot: first.message.id })).invocations[0]!;
    expect((await as('dev-ramnique').post(`/v1/invocations/${queued.id}/cancel`)).status).toBe(403);
    expect((await as('dev-harsh').post(`/v1/invocations/${queued.id}/cancel`)).body.invocation.state).toBe('cancelled');
    await hermes.report(first.invocations[0]!.id, { state: 'done' });
  });

  it('stops a running one only when the connector can: it gets invocation_stop and reports cancelled', async () => {
    const running = (await post('dev-harsh', `${mention(hermes.agent)} long`)).invocations[0]!;
    await hermes.ack(running.id);
    const refused = await as('dev-harsh').post(`/v1/invocations/${running.id}/cancel`);
    expect(refused.status).toBe(400);
    await hermes.rest.post('/v1/agent/capabilities', { stop: true });
    expect((await as('dev-gagan').post(`/v1/invocations/${running.id}/cancel`)).status).toBe(403);
    // The admin may stop it, not only the invoker.
    const stopped = await as('dev-ramnique').post(`/v1/invocations/${running.id}/cancel`);
    expect(stopped.body.invocation).toMatchObject({ state: 'working', stopRequested: true });
    await hermes.live.until((fs) => fs.some((f) => f.kind === 'invocation_stop' && f.invocationId === running.id), 'invocation_stop');
    expect((await hermes.report(running.id, { state: 'cancelled' })).body.invocation.state).toBe('cancelled');
    await hermes.rest.post('/v1/agent/capabilities', { stop: false });
  });
});

describe('steering a working turn (2026-11-05)', () => {
  beforeEach(async () => {
    await hermes.rest.post('/v1/agent/capabilities', { stop: true, steer: true });
  });
  afterEach(async () => {
    await hermes.rest.post('/v1/agent/capabilities', { stop: false });
  });
  it('folds a mention into a working turn when the connector declared steer: delivered at once, marked steers, finished with it', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} refactor the parser`);
    const turn = first.invocations[0]!;
    // Delivered but not acknowledged: nothing is running yet, so a second message queues as before.
    const early = (await post('dev-harsh', `${mention(hermes.agent)} and the lexer`, { threadRoot: first.message.id })).invocations[0]!;
    expect(early.state).toBe('queued');
    await hermes.ack(turn.id);
    const seen = hermes.delivered().length;
    const steer = (await post('dev-harsh', `${mention(hermes.agent)} keep the public API`, { threadRoot: first.message.id })).invocations[0]!;
    expect(steer).toMatchObject({ state: 'pending', steers: turn.id });
    expect((await hermes.next(seen)).id).toBe(steer.id);
    await hermes.ack(steer.id);
    expect((await hermes.report(steer.id, { state: 'working', folded: true })).body.invocation.foldedAt).toBeTruthy();
    // A folded steer is stopped with its turn, never on its own.
    expect((await as('dev-harsh').post(`/v1/invocations/${steer.id}/cancel`)).status).toBe(400);
    // Its listing shows both; the space's shows the steer as a working one that is not the turn.
    const listed = (await hermes.rest.get('/v1/agent/invocations')).body.invocations as Invocation[];
    expect(listed.map((i) => i.id).sort()).toEqual([turn.id, steer.id].sort());
    // The turn ends: the steer went with it, and the one that queued before the steer is delivered next.
    await hermes.report(steer.id, { state: 'done' });
    await hermes.report(turn.id, { state: 'done' });
    expect(await hermes.next(seen + 1)).toMatchObject({ id: early.id, state: 'pending' });
    await hermes.report(early.id, { state: 'done' });
  });

  it('a steer still being folded in does not hold the queue: the turn’s end promotes the next, and a pending steer can be cancelled', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} one`);
    const turn = first.invocations[0]!;
    await hermes.ack(turn.id);
    const seen = hermes.delivered().length;
    const steer = (await post('dev-harsh', `${mention(hermes.agent)} two`, { threadRoot: first.message.id })).invocations[0]!;
    expect(steer).toMatchObject({ state: 'pending', steers: turn.id });
    await hermes.ack(steer.id);
    expect((await hermes.report(steer.id, { state: 'working', folded: true })).body.invocation.foldedAt).toBeTruthy();
    const later = (await post('dev-harsh', `${mention(hermes.agent)} three`, { threadRoot: first.message.id })).invocations[0]!;
    expect(later).toMatchObject({ state: 'pending', steers: turn.id });
    // Not yet acknowledged, so its invoker cancels it as any pending one.
    expect((await as('dev-harsh').post(`/v1/invocations/${later.id}/cancel`)).body.invocation.state).toBe('cancelled');
    await hermes.report(turn.id, { state: 'done' });
    expect((await harbor.store.getInvocation(steer.id))!.state).toBe('done');
    const fresh = (await post('dev-harsh', `${mention(hermes.agent)} four`, { threadRoot: first.message.id })).invocations[0]!;
    expect(fresh).toMatchObject({ state: 'pending' });
    expect(fresh.steers).toBeUndefined();
    expect(hermes.delivered().slice(seen).map((i) => i.id)).toContain(fresh.id);
    await hermes.report(fresh.id, { state: 'done' });
  });

  it('preserves posting order when a claimed or unclaimed correction misses its turn', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`);
    const root = first.message.id;
    const turn = first.invocations[0]!;
    await hermes.ack(turn.id);
    const follow = async (body: string) => (await post('dev-harsh', `${mention(hermes.agent)} ${body}`, { threadRoot: root })).invocations[0]!;
    const missed = await follow('first correction');
    const declined = await follow('second correction');
    expect((await hermes.rest.post(`/v1/agent/invocations/${declined.id}/ack?steers=${turn.id}`)).status).toBe(200);
    expect((await hermes.report(declined.id, { state: 'queued', steers: turn.id })).body.invocation.state).toBe('queued');
    await hermes.report(turn.id, { state: 'done' });
    expect(await harbor.store.getInvocation(missed.id)).toMatchObject({ state: 'pending' });
    expect((await harbor.store.getInvocation(missed.id))!.steers).toBeUndefined();
    // 2026-11-29: an old frame cannot claim or requeue the independent turn it has become.
    expect((await hermes.rest.post(`/v1/agent/invocations/${missed.id}/ack?steers=${turn.id}`)).status).toBe(400);
    expect((await hermes.report(missed.id, { state: 'queued', steers: turn.id })).status).toBe(400);
    expect((await harbor.store.getInvocation(declined.id))!.state).toBe('queued');
    await hermes.ack(missed.id);
    await hermes.report(missed.id, { state: 'done' });
    expect((await harbor.store.getInvocation(declined.id))!.state).toBe('pending');
    await hermes.report(declined.id, { state: 'done' });
  });

  it('can confirm or return a claimed correction after its parent ends', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`);
    const turn = first.invocations[0]!;
    await hermes.ack(turn.id);
    const follow = async (body: string) => (await post('dev-harsh', body, { threadRoot: first.message.id })).invocations[0]!;
    const accepted = await follow('this reached Hermes');
    const missed = await follow('this missed the live run');
    await hermes.ack(accepted.id);
    await hermes.ack(missed.id);
    await hermes.report(turn.id, { state: 'done' });
    expect((await harbor.store.getInvocation(accepted.id))!.state).toBe('working');
    const confirmed = await hermes.report(accepted.id, { state: 'working', folded: true });
    expect(confirmed.body.invocation).toMatchObject({ state: 'done', foldedAt: expect.any(String) });
    expect((await hermes.report(accepted.id, { state: 'working', folded: true })).body.invocation).toEqual(confirmed.body.invocation);
    expect((await hermes.report(missed.id, { state: 'queued', steers: turn.id })).body.invocation.state).toBe('pending');
    await hermes.ack(missed.id);
    // 2026-11-29: an old snapshot cannot fail the independent turn during restart reconciliation.
    await hermes.report(missed.id, { state: 'failed', steers: turn.id, error: 'stale claim' });
    expect((await harbor.store.getInvocation(missed.id))!.state).toBe('working');
    await hermes.report(missed.id, { state: 'done' });
  });

  it('allows other team members, including agents, to steer the same working turn', async () => {
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
    const codex = await addAgent('ramnique', 'Codex');
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`);
    const turn = first.invocations[0]!;
    const thread = { threadRoot: first.message.id };
    await hermes.ack(turn.id);
    const other = (await post('dev-gagan', `${mention(hermes.agent)} use the fork`, thread)).invocations[0]!;
    const handOff = (await post(codex.key, `${mention(hermes.agent)} use the existing branch`, thread)).invocations[0]!;
    const onBehalf = (await post('dev-gagan', `${mention(hermes.agent)} preserve the README`, {
      ...thread, actingMode: 'agent', agentName: 'Assistant',
    })).invocations[0]!;
    expect(handOff.depth).toBe(1);
    for (const correction of [other, handOff, onBehalf]) {
      expect(correction).toMatchObject({ state: 'pending', steers: turn.id });
      await hermes.ack(correction.id);
      await hermes.report(correction.id, { state: 'working', folded: true });
    }
    await hermes.report(turn.id, { state: 'done' });
    for (const correction of [other, handOff, onBehalf]) {
      expect((await harbor.store.getInvocation(correction.id))!.state).toBe('done');
    }
  });

  it('allows only the owner to steer a personal agent, even when another sender is an admin', async () => {
    const mine = await addAgent('harsh', 'Personal Hermes', true);
    const agent = as(mine.key);
    await agent.post('/v1/agent/capabilities', { steer: true });
    const first = await post('dev-harsh', `${mention(mine.agent)} start`);
    const turn = first.invocations[0]!;
    await agent.post(`/v1/agent/invocations/${turn.id}/ack`);
    const thread = { threadRoot: first.message.id };
    const denied = (await post('dev-ramnique', `${mention(mine.agent)} change the plan`, thread)).invocations[0]!;
    expect(denied).toMatchObject({ state: 'refused', refusal: { reason: 'not_permitted' } });
    expect(denied.steers).toBeUndefined();
    const owner = (await post('dev-harsh', `${mention(mine.agent)} use the fork`, thread)).invocations[0]!;
    expect(owner).toMatchObject({ state: 'pending', steers: turn.id });
  });

  const picks = (options: Record<string, string>) => ({ agentOptions: { [hermes.agent.id]: options } });

  it('steers a follow-up whose picks the running turn already has, and runs one that picks differently as its own turn (2026-12-05)', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`, picks({ model: 'opus', effort: 'medium' }));
    const turn = first.invocations[0]!;
    const thread = { threadRoot: first.message.id };
    await hermes.ack(turn.id);
    // The composer's sticky picks, all or some of them, steer.
    const same = (await post('dev-harsh', 'and the lexer', { ...thread, ...picks({ model: 'opus', effort: 'medium' }) })).invocations[0]!;
    const some = (await post('dev-harsh', 'and the docs', { ...thread, ...picks({ effort: 'medium' }) })).invocations[0]!;
    for (const correction of [same, some]) {
      expect(correction).toMatchObject({ state: 'pending', steers: turn.id });
      await hermes.ack(correction.id);
      await hermes.report(correction.id, { state: 'working', folded: true });
    }
    // Effort raised mid-turn: a turn of its own after this one, at that effort.
    const higher = (await post('dev-harsh', 'think harder about the API', { ...thread, ...picks({ model: 'opus', effort: 'high' }) })).invocations[0]!;
    expect(higher.state).toBe('queued');
    expect(higher.steers).toBeUndefined();
    await hermes.report(turn.id, { state: 'done' });
    expect(await harbor.store.getInvocation(higher.id)).toMatchObject({ state: 'pending', options: { model: 'opus', effort: 'high' } });
    await hermes.report(higher.id, { state: 'done' });
  });

  it('gives a follow-up with no picks the options its thread last ran with (2026-12-05)', async () => {
    await hermes.rest.post('/v1/agent/capabilities', {
      stop: true,
      steer: true,
      options: [
        { type: 'select', key: 'model', label: 'Model', choices: [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }] },
        { type: 'select', key: 'effort', label: 'Effort', choices: [{ id: 'high', label: 'High' }, { id: 'low', label: 'Low' }] },
      ],
    });
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`, picks({ model: 'sonnet', effort: 'low', retired: 'x' }));
    await hermes.report(first.invocations[0]!.id, { state: 'done' });
    const thread = { threadRoot: first.message.id };
    // What the phone sends: no picks. The thread's settings carry, less what the connector no longer offers.
    const bare = (await post('dev-harsh', `${mention(hermes.agent)} again`, thread)).invocations[0]!;
    expect(bare.options).toEqual({ model: 'sonnet', effort: 'low' });
    await hermes.report(bare.id, { state: 'done' });
    // A pick is laid over them.
    const picked = (await post('dev-harsh', `${mention(hermes.agent)} quicker`, { ...thread, ...picks({ effort: 'high' }) })).invocations[0]!;
    expect(picked.options).toEqual({ model: 'sonnet', effort: 'high' });
    await hermes.report(picked.id, { state: 'done' });
    // Another thread starts from the owner's defaults alone (none here).
    const elsewhere = (await post('dev-harsh', `${mention(hermes.agent)} elsewhere`)).invocations[0]!;
    expect(elsewhere.options).toBeUndefined();
    await hermes.report(elsewhere.id, { state: 'done' });
  });

  it('queues follow-ups after Stop and rejects a steering claim that races with it', async () => {
    const first = await post('dev-harsh', `${mention(hermes.agent)} start`);
    const turn = first.invocations[0]!;
    const thread = { threadRoot: first.message.id };
    await hermes.ack(turn.id);
    const folded = (await post('dev-harsh', 'use the fork', thread)).invocations[0]!;
    await hermes.ack(folded.id);
    await hermes.report(folded.id, { state: 'working', folded: true });
    const inFlight = (await post('dev-harsh', 'update the README', thread)).invocations[0]!;
    await as('dev-harsh').post(`/v1/invocations/${turn.id}/cancel`);
    expect((await hermes.rest.post(`/v1/agent/invocations/${inFlight.id}/ack?steers=${turn.id}`)).status).toBe(400);
    const afterStop = (await post('dev-harsh', 'wait', thread)).invocations[0]!;
    expect(afterStop.state).toBe('queued');
    await hermes.report(turn.id, { state: 'cancelled' });
    expect((await harbor.store.getInvocation(folded.id))!.state).toBe('cancelled');
    for (const id of [inFlight.id, afterStop.id]) {
      expect((await harbor.store.getInvocation(id))!.state).toBe('pending');
      await hermes.report(id, { state: 'done' });
    }
  });
});

describe('options and capabilities', () => {
  it('carries the picked options to the invocation, and lets any member read what the connector declared', async () => {
    await hermes.rest.post('/v1/agent/capabilities', {
      options: [{ type: 'select', key: 'environment', label: 'Environment', choices: [{ id: 'env-api', label: 'payments-api' }] }],
    });
    const caps = await as('dev-gagan').get(`/v1/agents/${hermes.agent.id}/capabilities`);
    expect(caps.body.capabilities).toEqual({
      stop: false,
      steer: false,
      options: [{ type: 'select', key: 'environment', label: 'Environment', choices: [{ id: 'env-api', label: 'payments-api' }] }],
    });
    const { invocations } = await post('dev-harsh', `${mention(hermes.agent)} fix the bug`, {
      agentOptions: { [hermes.agent.id]: { environment: 'env-api' }, 'not-mentioned': { environment: 'x' } },
    });
    expect(invocations[0]!.options).toEqual({ environment: 'env-api' });
    await hermes.report(invocations[0]!.id, { state: 'done' });
  });
});

describe('the connector’s routes', () => {
  it('refuse a person, and another agent’s invocation', async () => {
    const other = await addAgent('ramnique', 'Other');
    const mine = (await post('dev-harsh', `${mention(hermes.agent)} ping`)).invocations[0]!;
    expect((await as('dev-harsh').get('/v1/agent/invocations')).status).toBe(403);
    expect((await as('dev-harsh').post(`/v1/agent/invocations/${mine.id}/ack`)).status).toBe(403);
    expect((await as(other.key).post(`/v1/agent/invocations/${mine.id}/ack`)).status).toBe(404);
    await hermes.report(mine.id, { state: 'done' });
  });
});

describe('the agent face', () => {
  it('get_invocations lists them, and post_message returns what a mention invoked', async () => {
    const mcp = await agentClient(harbor, 'dev-harsh', { agentName: 'Rowboat' });
    try {
      const posted = await mcp.callTool({ name: 'post_message', arguments: { spaceId, body: `${mention(hermes.agent)} from the agent face` } });
      const out = posted.structuredContent as { invocations: Array<{ agentId: string; state: string }> };
      expect(out.invocations).toEqual([{ agentId: hermes.agent.id, state: 'pending' }]);
      const listed = await mcp.callTool({ name: 'get_invocations', arguments: { spaceId } });
      const invocations = (listed.structuredContent as { invocations: Invocation[] }).invocations;
      expect(invocations[0]!.trigger.authorId).toBe('harsh');
      const stopped = await mcp.callTool({ name: 'stop_invocation', arguments: { invocationId: invocations[0]!.id } });
      expect((stopped.structuredContent as { invocation: Invocation }).invocation.state).toBe('cancelled');
    } finally {
      await mcp.close();
    }
  });
});
