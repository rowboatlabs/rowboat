import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AGENT_PAIRS, COMMAND_CONNECTIONS, HARBOR_RUN_CONNECTIONS, routes, standingParagraph, type Invocation, type Member } from '@rowboat/spaces-protocol';
import { MemoryBlobStore } from '../src/blobs.js';
import { agent37Platform } from '../src/connectors/agent37/index.js';
import { conductorPlatform } from '../src/connectors/conductor/index.js';
import { maritimePlatform } from '../src/connectors/maritime/index.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { replicasPlatform } from '../src/connectors/replicas/index.js';
import { NO_TOOLS_ERROR } from '../src/core/agent-tools.js';
import type { RunningHarbor } from '../src/server.js';
import { FakeAgent37, GOOD_KEY as AGENT37_KEY } from './fake-agent37.js';
import { FakeConductor, GOOD_KEY as CONDUCTOR_KEY } from './fake-conductor.js';
import { AGENT_ID, claudeTurn, codexTurn, FakeMaritime, GOOD_KEY as MARITIME_KEY, hermesTurn } from './fake-maritime.js';
import { FakeReplicas } from './fake-replicas.js';
import { restClient, startTestHarbor } from './helpers.js';

// Every agent on every host we offer, held to the same three things
// (2026-12-08, "harness matrix" in rowboat; Ramnique: each MUST be wired to
// our MCP server, have the rowboat-spaces skill, and be sent the same
// guidance). The hosts were built one at a time, each with its own connector
// and its own tests, and nothing compared them: on 2026-12-04 post_message
// became the only way an agent speaks, and the three hosts whose owner wires
// the tools by hand went on labelling that step optional.
//
// PAIRS below is the record: one row for each pair in AGENT_PAIRS, saying who
// provides each of the three today. The target is `harbor` in every cell. A
// cell that says otherwise is a gap we know about, not an accepted state.
//
// The test holds every row to what happens. It adds the agent with nothing
// done by an owner, mentions it, and lets the platform's stand-in run a turn
// that says nothing. The stand-ins load the tools only from what Harbor
// handed them, so the turn ends `done` exactly where Harbor wires the tools,
// and fails for want of them (core/agent-tools.ts) where it leaves that to
// the owner. A new pair without a row fails. So does a row that stops being
// true in either direction: closing a gap means changing its cell here.

/** Who provides it: Harbor (or the app holding the agent's key), the owner following setup steps, or no one. */
type By = 'harbor' | 'owner' | 'none';

interface Row {
  /** The Rowboat MCP server, on a key of the agent's own. */
  tools: By;
  /** The rowboat-spaces skill installed where the agent runs; `none` is an agent told only where to read it. */
  skill: By;
  /** The standing paragraph every connector Harbor runs writes (`standingParagraph`); `none` is a connector with its own words. */
  guidance: By;
  /** Where the row is proven when it is not in this file. */
  proof?: string;
}

const PAIRS: Record<string, Row> = {
  // Replicas: the environment's MCP settings, variables and skill registry are its owner's to fill in.
  'claude-code/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'codex/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'cursor/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'opencode/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'pi/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'muse-code/replicas': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  // Agent37: the harness's own config, from the instance's terminal.
  'hermes/agent37': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  'openclaw/agent37': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  // Conductor: Harbor sets the key on every workspace; `.mcp.json` and the skill are committed by the owner.
  'claude-code/conductor': { tools: 'owner', skill: 'owner', guidance: 'harbor' },
  // Maritime: every turn's script carries the server and the key. Only Hermes's script installs the skill.
  'hermes/maritime': { tools: 'harbor', skill: 'harbor', guidance: 'harbor' },
  'claude-code/maritime': { tools: 'harbor', skill: 'none', guidance: 'harbor' },
  'codex/maritime': { tools: 'harbor', skill: 'none', guidance: 'harbor' },
  // Connectors outside Harbor. It can install nothing there, and holds them to the tools by the same rule.
  'hermes/plugin': { tools: 'owner', skill: 'owner', guidance: 'none', proof: 'rowboatlabs/hermes-rowboat: SETUP.md wires both; its platform_hint is its own copy of the guidance' },
  'claude-code/local': { tools: 'harbor', skill: 'none', guidance: 'harbor', proof: 'apps/x/packages/core/src/spaces/local-agents.test.ts' },
  'codex/local': { tools: 'harbor', skill: 'none', guidance: 'harbor', proof: 'apps/x/packages/core/src/spaces/local-agents.test.ts' },
};

/** Pairs that are not agents someone sets up to talk to: a custom agent speaks the contract itself, and a bot answers commands. */
const NOT_HELD = new Set(['custom/contract', ...COMMAND_CONNECTIONS.map((c) => `${c}/${c}`)]);

const originals = { ...PLATFORMS };
let harbor: RunningHarbor;
let spaceId: string;
let replicas: FakeReplicas;
let agent37: FakeAgent37;
let conductor: FakeConductor;
let maritime: FakeMaritime;
const as = (token: string) => restClient(harbor, token);

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 15_000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value as T;
    if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 25));
  }
}

/**
 * For each host: what the Add flow sends, with the stand-in's key; the prompt
 * its last turn received; and everything Harbor has sent it so far, as text,
 * where an install of the skill would show (Maritime: Hermes's turn script
 * runs `hermes skills install`; elsewhere Harbor would call the platform's
 * exec or its skill registry, and nothing does yet).
 */
const HOSTS: Record<string, { add(kind: string): Record<string, unknown>; prompt(): string | undefined; sent(): string[] }> = {
  replicas: {
    add: () => ({ credential: 'rpl_good' }),
    prompt: () => replicas.creates().at(-1)?.body?.message as string | undefined,
    sent: () => replicas.received.map((r) => `${r.method} ${r.path}`),
  },
  agent37: {
    add: (kind) => ({ credential: AGENT37_KEY, instance: kind === 'openclaw' ? 'inst2' : 'inst1' }),
    prompt: () => agent37.responses().at(-1)?.body?.input as string | undefined,
    sent: () => agent37.received.map((r) => `${r.method} ${r.path}`),
  },
  conductor: {
    add: () => ({ credential: CONDUCTOR_KEY }),
    prompt: () => conductor.sends().at(-1)?.body?.message as string | undefined,
    sent: () => conductor.received.map((r) => `${r.method} ${r.path}`),
  },
  maritime: {
    add: () => ({ credential: MARITIME_KEY, instance: AGENT_ID }),
    prompt: () => maritime.lastPrompt(),
    sent: () => [...maritime.executions.values()].map((e) => e.script),
  },
};
/** An install of the skill among what a platform was sent: a harness's own command, an exec call, or a skill registry. */
const INSTALLS_SKILL = /skills (install|add) [^\n]*rowboat|\/exec$|skills-registries/;

/** The Maritime stand-in is one VM: it runs the kind the agent being added says it does. */
function maritimeRuns(kind: string): void {
  const template = kind === 'hermes' ? 'hermes' : kind === 'codex' ? 'codex' : 'claude_code';
  maritime.agent = { ...maritime.agent, framework: kind === 'hermes' ? 'hermes' : 'custom', templateId: template, status: 'active' };
  maritime.nextTurn = kind === 'hermes' ? hermesTurn('') : kind === 'codex' ? codexTurn('') : claudeTurn('');
}

async function mentionAndWait(agent: Member): Promise<Invocation> {
  const posted = await as('dev-harsh').post(`/v1/spaces/${spaceId}/messages`, { body: `[@${agent.displayName}](#member:${agent.id}) what changed?`, actingMode: 'direct' });
  const { invocations } = routes.postMessage.response.parse(posted.body);
  return until(async () => {
    const all = (await as('dev-ramnique').get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[];
    const found = all.find((i) => i.id === invocations[0]!.id);
    return found && ['done', 'failed', 'cancelled'].includes(found.state) ? found : undefined;
  }, `${agent.displayName}'s turn to end`);
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'e'.repeat(64);
  replicas = await new FakeReplicas().start();
  agent37 = await new FakeAgent37().start();
  conductor = await new FakeConductor().start();
  maritime = await new FakeMaritime().start();
  PLATFORMS.replicas = replicasPlatform(replicas.url, { quietMs: 300, tickMs: 100 });
  PLATFORMS.agent37 = agent37Platform(agent37.url, agent37.instanceUrl);
  PLATFORMS.conductor = conductorPlatform(conductor.url, { pollMs: 40 });
  PLATFORMS.maritime = maritimePlatform(maritime.url, { pollMs: 40 });
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    // A second space: a one-space org is a group chat, where DMs are off (2026-10-07).
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
    blobs: new MemoryBlobStore(),
  });
  spaceId = (await as('dev-ramnique').post('/v1/spaces', { name: 'Payments' })).body.space.id;
  await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
});

afterAll(async () => {
  await harbor.close();
  await Promise.all([replicas.close(), agent37.close(), conductor.close(), maritime.close()]);
  Object.assign(PLATFORMS, originals);
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('every pair we offer', () => {
  it('has a row, and no row is left over', () => {
    const offered = AGENT_PAIRS.map((p) => `${p.kind}/${p.connection}`).filter((p) => !NOT_HELD.has(p));
    expect(Object.keys(PAIRS).sort()).toEqual(offered.sort());
  });

  const harborRun = AGENT_PAIRS.filter((p) => HARBOR_RUN_CONNECTIONS.includes(p.connection) && !COMMAND_CONNECTIONS.includes(p.connection));

  it.each(harborRun.map((p) => [`${p.kind}/${p.connection}`, p] as const))('%s is handed what its row says, and nothing by an owner', async (name, pair) => {
    const row = PAIRS[name]!;
    const host = HOSTS[pair.connection]!;
    if (pair.connection === 'maritime') maritimeRuns(pair.kind);
    const before = host.sent().length;
    const created = await as('dev-ramnique').post('/v1/agents', { displayName: name.replace('/', ' on '), kind: pair.kind, connection: pair.connection, ...host.add(pair.kind) });
    expect(created.status).toBe(200);
    const agent = created.body.agent as Member;
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });

    const ended = await mentionAndWait(agent);

    // The tools: a turn with nothing to say ends done only where the agent's harness loaded them.
    if (row.tools === 'harbor') expect(ended).toMatchObject({ state: 'done' });
    else expect(ended).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });

    // The skill: installed by what Harbor sent the platform, or not.
    expect(host.sent().slice(before).some((sent) => INSTALLS_SKILL.test(sent))).toBe(row.skill === 'harbor');

    // The guidance: the standing paragraph as the protocol writes it for this request, word for word.
    const names = new Map(((await as('dev-ramnique').get('/v1/members')).body.members as Member[]).map((m) => [m.id, m.displayName]));
    const guidance = standingParagraph({ invocation: ended, agentId: agent.id, names, orgAddress: new URL(harbor.url).host, agentConnection: pair.connection });
    if (row.guidance === 'harbor') expect(host.prompt()).toContain(guidance);
    else expect(host.prompt()).not.toContain(guidance);
  });

  // A connector that holds the agent's own key (Hermes's plugin, the desktop app) is outside Harbor,
  // which can hand it nothing. The rule still holds it: unwired, it fails the same way.
  const outside = AGENT_PAIRS.filter((p) => PAIRS[`${p.kind}/${p.connection}`] && !HARBOR_RUN_CONNECTIONS.includes(p.connection));

  it.each(outside.map((p) => [`${p.kind}/${p.connection}`, p] as const))('%s runs outside Harbor, and is held to the tools all the same', async (name, pair) => {
    expect(PAIRS[name]!.proof).toBeTruthy();
    const created = await as('dev-ramnique').post('/v1/agents', { displayName: name.replace('/', ' on '), kind: pair.kind, connection: pair.connection });
    expect(created.status).toBe(200);
    const agent = created.body.agent as Member;
    const key = created.body.key.secret as string;
    // A local agent is personal: its owner mentions it, in a space both are in.
    await as('dev-ramnique').post(`/v1/spaces/${spaceId}/members`, { memberIds: [agent.id], actingMode: 'direct' });
    const posted = await as('dev-ramnique').post(`/v1/spaces/${spaceId}/messages`, { body: `[@${agent.displayName}](#member:${agent.id}) what changed?`, actingMode: 'direct' });
    const id = routes.postMessage.response.parse(posted.body).invocations[0]!.id;
    expect((await as(key).post(`/v1/agent/invocations/${id}/ack`)).status).toBe(200);
    const reported = await as(key).post(`/v1/agent/invocations/${id}/update`, { state: 'done' });
    expect(reported.body.invocation).toMatchObject({ state: 'failed', error: NO_TOOLS_ERROR });
  });
});
