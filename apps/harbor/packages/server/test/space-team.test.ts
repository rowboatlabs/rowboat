import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { routes, type Member, type SpaceTeam } from '@rowboat/spaces-protocol';
import { startHarbor, type RunningHarbor } from '../src/server.js';
import type { SqlDb } from '../src/sql.js';
import { freshStore, restClient } from './helpers.js';

// A space's team (getSpaceTeam, 2026-12-09): who asked which agent for work
// there, counted from the invocations that happened. The harbor is started
// over a store the test keeps, so one invocation can be dated back past the
// span.

let harbor: RunningHarbor;
let db: SqlDb;
let spaceId: string;
let hermes: Member;
let codex: { agent: Member; key: string };
const as = (token: string) => restClient(harbor, token);
const mention = (agent: Member) => `[@${agent.displayName}](#member:${agent.id})`;

async function addAgent(owner: string, name: string, personal = false): Promise<{ agent: Member; key: string }> {
  const created = await as(`dev-${owner}`).post('/v1/agents', { displayName: name, personal });
  const agent = created.body.agent as Member;
  await as(`dev-${owner}`).post(`/v1/spaces/${spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
  return { agent, key: created.body.key.secret };
}

async function post(token: string, body: string) {
  const r = await as(token).post(`/v1/spaces/${spaceId}/messages`, { body, actingMode: 'direct' });
  expect(r.status).toBe(200);
  return routes.postMessage.response.parse(r.body);
}

async function team(token: string, query = ''): Promise<SpaceTeam> {
  const r = await as(token).get(`/v1/spaces/${spaceId}/team${query}`);
  expect(r.status).toBe(200);
  return routes.getSpaceTeam.response.parse(r.body);
}

beforeAll(async () => {
  const fresh = await freshStore();
  db = fresh.db;
  harbor = await startHarbor({
    store: fresh.store,
    orgName: 'Rowboat Labs',
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'harsh', displayName: 'Harsh' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
  hermes = (await addAgent('ramnique', 'Hermes')).agent;
  codex = await addAgent('ramnique', 'Codex');
});

afterAll(async () => {
  await harbor.close();
  await db.close();
});

describe('a space\'s team', () => {
  it('is empty before anyone has asked an agent for anything', async () => {
    const { since, links } = await team('dev-harsh');
    expect(links).toEqual([]);
    // Thirty days back when no span is asked for.
    const days = (Date.now() - Date.parse(since)) / 86_400_000;
    expect(days).toBeGreaterThan(29.9);
    expect(days).toBeLessThan(30.1);
  });

  it('counts who asked which agent, people and agents alike, most asked first', async () => {
    await post('dev-harsh', `${mention(hermes)} summarise the thread`);
    await post('dev-harsh', `${mention(hermes)} and the one before`);
    await post('dev-ramnique', `${mention(hermes)} what is left?`);
    // An agent asks another: a hand-off is a link like any other.
    const handOff = await post(codex.key, `${mention(hermes)} review my branch`);
    expect(handOff.invocations[0]).toMatchObject({ agentId: hermes.id, depth: 1 });
    // One message that asks two agents is one request to each.
    await post('dev-harsh', `${mention(hermes)} ${mention(codex.agent)} pair on this`);

    const { links } = await team('dev-ramnique');
    expect(links.map(({ fromId, agentId, count }) => ({ fromId, agentId, count }))).toEqual([
      { fromId: 'harsh', agentId: hermes.id, count: 3 },
      { fromId: codex.agent.id, agentId: hermes.id, count: 1 },
      { fromId: 'harsh', agentId: codex.agent.id, count: 1 },
      { fromId: 'ramnique', agentId: hermes.id, count: 1 },
    ]);
    const last = links[0]!;
    expect(Date.now() - Date.parse(last.lastAt)).toBeLessThan(60_000);
  });

  it('leaves out a refused invocation: it asked no one for anything', async () => {
    const mine = await addAgent('harsh', 'Personal Hermes', true);
    const refused = (await post('dev-ramnique', `${mention(mine.agent)} do this`)).invocations[0]!;
    expect(refused.state).toBe('refused');
    expect((await team('dev-harsh')).links.some((l) => l.agentId === mine.agent.id)).toBe(false);
    await post('dev-harsh', `${mention(mine.agent)} do this`);
    expect((await team('dev-harsh')).links.find((l) => l.agentId === mine.agent.id)).toMatchObject({ fromId: 'harsh', count: 1 });
  });

  it('goes back only as far as asked', async () => {
    const old = (await post('dev-ramnique', `${mention(codex.agent)} an old request`)).invocations[0]!;
    const before = (await team('dev-harsh')).links.find((l) => l.fromId === 'ramnique' && l.agentId === codex.agent.id);
    expect(before?.count).toBe(1);
    await db.query(`update invocations set created_at = $1 where id = $2`, [new Date(Date.now() - 10 * 86_400_000).toISOString(), old.id]);
    expect((await team('dev-harsh', '?days=7')).links.some((l) => l.fromId === 'ramnique' && l.agentId === codex.agent.id)).toBe(false);
    expect((await team('dev-harsh', '?days=30')).links.some((l) => l.fromId === 'ramnique' && l.agentId === codex.agent.id)).toBe(true);
    expect((await as('dev-harsh').get(`/v1/spaces/${spaceId}/team?days=0`)).status).toBe(400);
    expect((await as('dev-harsh').get(`/v1/spaces/${spaceId}/team?days=366`)).status).toBe(400);
  });

  it('is for whoever may read the space', async () => {
    expect((await as('dev-gagan').get(`/v1/spaces/${spaceId}/team`)).status).toBe(403);
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
    expect((await team('dev-gagan')).links.length).toBeGreaterThan(0);
  });
});
