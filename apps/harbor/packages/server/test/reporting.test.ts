import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mentionToken, type Invocation, type Member, type Membership, type Message, type Reporting, type Space } from '@rowboat/spaces-protocol';
import type { IModelRegistry, LlmStreamEvent, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { BillingAccounts } from '../src/billing.js';
import type { SpaceAgentModels } from '../src/connectors/space-agent/models.js';
import { HarborError } from '../src/errors.js';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, restClient, startTestHarbor } from './helpers.js';

// Spaces that report to spaces (spec §5, 2026-12-18, "channel agents joining
// other channels" in rowboat), over the wire: an admin says Socials reports
// to Engineering, Socials' own agent becomes a visitor in Engineering and
// nothing joins Socials, a visitor may do what any member may, and a
// visiting agent's turn is told why it is there and keeps its own files at
// home.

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
const threadRootOf = (req: ModelStreamRequest) => [...JSON.stringify(req.messages).matchAll(/Thread root id: ([^.]+)\./g)].at(-1)![1]!;

let harbor: RunningHarbor;
let models: ScriptedModels;
let mcp: Client;
let eng: Space;
let socials: Space;
let design: Space;
let engAgent: string;
let socialsAgent: string;
let ada: Member;
let mine: Member;

const admin = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const priya = () => restClient(harbor, 'dev-priya');
const spaceOf = async (id: string): Promise<Space> => (await harbor.store.getSpace(id))!;
const reportsTo = (id: string, to: string | null, agent?: string, client = admin()) =>
  client.put(`/v1/spaces/${id}/reports-to`, { spaceId: to, ...(agent ? { agent } : {}), actingMode: 'direct' });
const visitors = async (id: string): Promise<Membership[]> => (await harbor.store.listMemberships(id)).filter((m) => m.visitingFrom !== undefined);
const eventsOf = async (id: string, type: string, after = 0) => (await harbor.store.listEventsAfter(id, after)).filter((e) => e.event.type === type);
const head = async (id: string) => (await harbor.store.listEventsAfter(id, 0)).at(-1)!.offset;
const as = (memberId: string) => ({ memberId, agent: true });
const refusal = async (act: Promise<unknown>): Promise<HarborError> => {
  const err = await act.then(() => undefined, (e: unknown) => e);
  expect(err).toBeInstanceOf(HarborError);
  return err as HarborError;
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
  models = new ScriptedModels();
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
      { id: 'priya', displayName: 'Priya' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    spaceAgent: { models, billing: new FakeBilling(), pollMs: 20 },
  });
  await harbor.store.putIdentity(ISSUER, '9b2f4c1e-0000-4000-8000-000000000001', 'ramnique');
  // A second admin, in none of the spaces below.
  await harbor.store.putMember({ ...(await harbor.store.getMember('priya'))!, role: 'admin' });
  const make = async (name: string) => ((await admin().post('/v1/spaces', { name })).body as { space: Space }).space;
  // Every new space starts with its own agent, as the admin who made it.
  eng = await make('Engineering');
  socials = await make('Socials');
  design = await make('Design');
  engAgent = eng.agentId!;
  socialsAgent = socials.agentId!;
  expect(engAgent && socialsAgent && design.agentId).toBeTruthy();
  for (const s of [eng, socials]) await admin().post(`/v1/spaces/${s.id}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  ada = (await admin().post('/v1/agents', { displayName: 'Ada' })).body.agent;
  mine = (await admin().post('/v1/agents', { displayName: 'Ramnique’s Claude', personal: true })).body.agent;
  await admin().post(`/v1/spaces/${eng.id}/members`, { memberIds: [ada.id, mine.id], actingMode: 'direct' });
  mcp = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});

afterAll(async () => {
  await mcp.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('saying which space a space reports to', () => {
  it('is an org admin’s, a person in both spaces; a DM, the space itself and a loop are refused', async () => {
    const member = await reportsTo(socials.id, eng.id, undefined, gagan());
    expect(member.status).toBe(403);
    expect(member.body.message).toContain('only an org admin');
    // An admin who is in neither space is not a member of the one being set.
    expect((await reportsTo(socials.id, eng.id, undefined, priya())).status).toBe(403);
    await admin().post(`/v1/spaces/${socials.id}/members`, { memberIds: ['priya'], actingMode: 'direct' });
    const outside = await reportsTo(socials.id, eng.id, undefined, priya());
    expect(outside.status).toBe(403);
    expect(outside.body.message).toContain('not a member of the space to report to');

    const self = await reportsTo(socials.id, socials.id);
    expect(self.status).toBe(400);
    const dm = ((await admin().post('/v1/direct', { memberId: 'gagan' })).body as { space: Space }).space;
    expect((await reportsTo(socials.id, dm.id)).status).toBe(400);
    expect((await reportsTo(dm.id, eng.id)).status).toBe(400);
    expect((await reportsTo(socials.id, null, ada.id)).status).toBe(400);
    expect(await visitors(eng.id)).toEqual([]);
  });

  it('set: the space says so on its log, and its own agent is a visitor in the space it reports to; nothing joins it', async () => {
    const before = { socials: await head(socials.id), eng: await head(eng.id) };
    const r = await reportsTo(socials.id, eng.id);
    expect(r.status).toBe(200);
    expect(r.body.space).toMatchObject({ id: socials.id, reportsTo: { spaceId: eng.id } });
    expect((await spaceOf(socials.id)).reportsTo).toEqual({ spaceId: eng.id });

    const changed = await eventsOf(socials.id, 'space_reports_to_changed', before.socials);
    expect(changed).toHaveLength(1);
    expect(changed[0]!.event).toMatchObject({ space: { reportsTo: { spaceId: eng.id } }, by: { memberId: 'ramnique' } });

    expect(await visitors(eng.id)).toMatchObject([{ memberId: socialsAgent, visitingFrom: socials.id }]);
    // The visit goes up only: Engineering's agent is not in Socials.
    expect(await visitors(socials.id)).toEqual([]);
    expect(await harbor.store.getMembership(socials.id, engAgent)).toBeUndefined();
    const joined = await eventsOf(eng.id, 'membership', before.eng);
    expect(joined.map((e) => e.event)).toMatchObject([{ action: 'joined', membership: { memberId: socialsAgent, visitingFrom: socials.id }, by: { memberId: 'ramnique' } }]);
    // Each agent is still a full member at home.
    expect((await harbor.store.getMembership(socials.id, socialsAgent))!.visitingFrom).toBeUndefined();
  });

  it('set again is a no-op: no event, no new visit', async () => {
    const before = { socials: await head(socials.id), eng: await head(eng.id) };
    expect((await reportsTo(socials.id, eng.id)).status).toBe(200);
    expect(await head(socials.id)).toBe(before.socials);
    expect(await head(eng.id)).toBe(before.eng);
  });

  it('a space cannot report to one that reports to it, directly or through another', async () => {
    const direct = await reportsTo(eng.id, socials.id);
    expect(direct.status).toBe(400);
    expect(direct.body.message).toContain('already reports to this space');
    expect((await reportsTo(design.id, socials.id)).status).toBe(200);
    expect((await reportsTo(eng.id, design.id)).status).toBe(400);
    // One level only: Design's agent visits Socials, the space it reports to, and not Engineering above that.
    expect((await visitors(eng.id)).map((m) => m.memberId)).toEqual([socialsAgent]);
    expect((await visitors(socials.id)).map((m) => m.memberId)).toEqual([design.agentId!]);
    expect((await reportsTo(design.id, null)).status).toBe(200);
    expect(await visitors(socials.id)).toEqual([]);
    expect(await visitors(design.id)).toEqual([]);
  });

  it('reads the same on both faces: who it reports to, the agent reports go to, and who reports to it', async () => {
    const up = (await gagan().get(`/v1/spaces/${socials.id}/reporting`)).body as Reporting;
    expect(up).toEqual({ reportsTo: { spaceId: eng.id, name: 'Engineering', agent: engAgent, to: engAgent, picked: false }, reports: [] });
    const down = (await gagan().get(`/v1/spaces/${eng.id}/reporting`)).body as Reporting;
    expect(down).toEqual({ reports: [{ spaceId: socials.id, name: 'Socials', agent: socialsAgent }] });
    const tool = await mcp.callTool({ name: 'read_reporting', arguments: { spaceId: socials.id } });
    expect(tool.structuredContent).toEqual(up);
    // Priya is in Socials and not in Engineering, which is private: she is told its id and not its name.
    const hidden = (await priya().get(`/v1/spaces/${socials.id}/reporting`)).body as Reporting;
    expect(hidden.reportsTo).toMatchObject({ spaceId: eng.id });
    expect(hidden.reportsTo!.name).toBeUndefined();
  });

  it('the agent face sets it as the person it acts for', async () => {
    const before = await head(design.id);
    const set = await mcp.callTool({ name: 'set_reports_to', arguments: { spaceId: design.id, reportsTo: eng.id } });
    expect(set.isError).toBeFalsy();
    expect((set.structuredContent as { space: Space }).space.reportsTo).toEqual({ spaceId: eng.id });
    expect((await eventsOf(design.id, 'space_reports_to_changed', before))[0]!.event).toMatchObject({ by: { memberId: 'ramnique', actingMode: 'agent', agentName: 'Claude' } });
    expect((await mcp.callTool({ name: 'set_reports_to', arguments: { spaceId: design.id, reportsTo: null } })).isError).toBeFalsy();
    expect((await spaceOf(design.id)).reportsTo).toBeUndefined();
  });
});

describe('the agent reports go to', () => {
  it('is the space’s own agent unless one is picked: a team agent that is a member there', async () => {
    const personal = await reportsTo(socials.id, eng.id, mine.id);
    expect(personal.status).toBe(400);
    expect(personal.body.message).toContain('personal agent');
    expect((await reportsTo(socials.id, eng.id, 'gagan')).body.message).toContain('is a person');
    expect((await reportsTo(socials.id, eng.id, socialsAgent)).body.message).toContain('this space’s own agent');
    const grace = (await admin().post('/v1/agents', { displayName: 'Grace' })).body.agent as Member;
    expect((await reportsTo(socials.id, eng.id, grace.id)).body.message).toContain('not a member of the space to report to');

    const picked = await reportsTo(socials.id, eng.id, ada.id);
    expect(picked.status).toBe(200);
    expect(picked.body.space.reportsTo).toEqual({ spaceId: eng.id, agent: ada.id });
    expect(((await gagan().get(`/v1/spaces/${socials.id}/reporting`)).body as Reporting).reportsTo).toMatchObject({ agent: engAgent, to: ada.id, picked: true });
    // Picking an agent changes who hears the reports, not who visits.
    expect((await visitors(eng.id)).map((m) => m.memberId)).toEqual([socialsAgent]);
    expect(await visitors(socials.id)).toEqual([]);
  });

  it('falls back to the space’s own agent when the one picked leaves that space', async () => {
    await harbor.service.removeMember({ memberId: 'ramnique' }, eng.id, ada.id, { actingMode: 'direct' });
    expect(((await gagan().get(`/v1/spaces/${socials.id}/reporting`)).body as Reporting).reportsTo).toMatchObject({ to: engAgent, picked: false });
    expect((await reportsTo(socials.id, eng.id)).status).toBe(200);
    expect((await spaceOf(socials.id)).reportsTo).toEqual({ spaceId: eng.id });
  });
});

describe('a visitor', () => {
  const visitor = () => as(socialsAgent);

  it('reads the space and talks in it: a post, a reply, a reaction, an edit of its own', async () => {
    const svc = harbor.service;
    expect((await svc.listStream(visitor(), eng.id, {})).messages).toBeDefined();
    expect(await svc.listAssets(visitor(), eng.id)).toBeDefined();
    const { message } = await svc.postMessage(visitor(), eng.id, { body: 'Socials shipped the launch thread.', actingMode: 'direct' });
    expect(message.author.memberId).toBe(socialsAgent);
    await svc.postMessage(visitor(), eng.id, { body: 'Numbers tomorrow.', threadRoot: message.id, actingMode: 'direct' });
    await svc.reactToMessage(visitor(), eng.id, message.id, { emoji: '🚀', action: 'add', actingMode: 'direct' });
    const edited = await svc.editMessage(visitor(), eng.id, message.id, { body: 'Socials shipped the launch thread today.', actingMode: 'direct' });
    expect(edited.body).toContain('today');
  });

  // Visiting is what the agent is told, not a limit (Arjun, 2026-12-19: "an visiting agent can act like actual agent if it wants to - its just instructed not to").
  it('may do what any member may: asked for a report here, it puts one in this space’s files, and takes a task', async () => {
    const svc = harbor.service;
    const made = await svc.createAsset(visitor(), eng.id, { path: 'reports/socials-week.md', newContent: '# Socials, this week\n', reason: 'Engineering asked for the report here', actingMode: 'direct' });
    expect(made.asset.path).toBe('reports/socials-week.md');
    const task = await admin().post(`/v1/spaces/${eng.id}/tasks`, { title: 'Write the weekly report', assignee: socialsAgent, actingMode: 'direct' });
    expect(task.status).toBe(200);
    await expect(svc.createCalendarEntry(visitor(), eng.id, { title: 'Report due', start: '2027-01-04T09:00:00.000Z', timeZone: 'UTC', actingMode: 'direct' })).resolves.toBeDefined();
  });

  it('is never the DRI of a space that is not its own', async () => {
    expect((await admin().put(`/v1/spaces/${eng.id}/autonomy`, { dri: socialsAgent, actingMode: 'direct' })).status).toBe(400);
  });
});

// Arjun, 2026-12-19: "you should be able to do both"; "the user is free to use a channel agent of
// channel A as a regular member in channel B"; "the reporting wording is added only if 'reporting' is set".
describe('a space’s agent added to another space by hand', () => {
  const token = (id: string, label: string) => mentionToken({ kind: 'member', id, label });

  it('joins as a member from its own space, works there as one, and is removed like one', async () => {
    const before = await head(design.id);
    const added = await admin().post(`/v1/spaces/${design.id}/members`, { memberIds: [socialsAgent], actingMode: 'direct' });
    expect(added.status).toBe(200);
    expect(added.body.memberships).toMatchObject([{ memberId: socialsAgent, visitingFrom: socials.id }]);
    expect((await eventsOf(design.id, 'membership', before)).map((e) => e.event)).toMatchObject([{ action: 'joined', membership: { visitingFrom: socials.id }, by: { memberId: 'ramnique' } }]);

    // Asked there: nothing of reporting is said, and its file tools are that space's.
    models.requests.length = 0;
    models.script = [
      (req) => ({ calls: [{ name: 'file_write', args: { path: 'brief.md', content: 'Brief\n', reason: 'asked for a brief' } }] }),
      (req) => ({ calls: [{ name: 'post_message', args: { spaceId: design.id, threadRoot: threadRootOf(req), body: 'Wrote brief.md.' } }] }),
      end,
    ];
    const asked = (await admin().post(`/v1/spaces/${design.id}/messages`, { body: `${token(socialsAgent, 'Socials agent')} write a brief`, actingMode: 'direct' })).body as { message: Message; invocations: Invocation[] };
    expect(asked.invocations[0]!.where.visiting).toEqual({ home: { spaceId: socials.id, name: 'Socials' }, reports: false });
    await until(async () => ((await admin().get(`/v1/spaces/${design.id}/threads/${asked.message.id}`)).body as { messages: Message[] }).messages.find((m) => m.author.memberId === socialsAgent), 'the reply in Design');
    const prompt = models.requests[0]!.systemPrompt;
    expect(prompt).toContain(`You are asked in the space "Design" (space id ${design.id}), which you were added to as a member`);
    expect(prompt).not.toContain('report');
    expect(prompt).not.toContain('You manage this space');
    expect(models.requests[0]!.tools.find((t) => t.name === 'file_write')!.description).toContain('in this space');
    const paths = ((await admin().get(`/v1/spaces/${design.id}/assets`)).body as { entries: Array<{ path: string }> }).entries.map((a) => a.path);
    expect(paths).toContain('brief.md');

    expect((await admin().post(`/v1/spaces/${design.id}/members/${socialsAgent}/remove`, { actingMode: 'direct' })).body).toMatchObject({ removed: true });
    expect(await harbor.store.getMembership(design.id, socialsAgent)).toBeUndefined();
    // It takes no DM, and nobody removes it from its own space.
    expect((await admin().post('/v1/direct', { memberId: socialsAgent })).status).toBe(400);
    expect((await admin().post(`/v1/spaces/${socials.id}/members/${socialsAgent}/remove`, { actingMode: 'direct' })).status).toBe(400);
  });

  it('removed by hand from the space it reports to, it stays out until it is added again; the setting stands', async () => {
    expect((await admin().post(`/v1/spaces/${eng.id}/members/${socialsAgent}/remove`, { actingMode: 'direct' })).body).toMatchObject({ removed: true });
    expect(await visitors(eng.id)).toEqual([]);
    expect((await spaceOf(socials.id)).reportsTo).toEqual({ spaceId: eng.id });
    expect((await admin().post(`/v1/spaces/${eng.id}/members`, { memberIds: [socialsAgent], actingMode: 'direct' })).status).toBe(200);
    expect(await visitors(eng.id)).toMatchObject([{ memberId: socialsAgent, visitingFrom: socials.id }]);
  });

  it('a deleted space’s agent is in no other space', async () => {
    const temp = ((await admin().post('/v1/spaces', { name: 'Temp' })).body as { space: Space }).space;
    await admin().post(`/v1/spaces/${design.id}/members`, { memberIds: [temp.agentId!], actingMode: 'direct' });
    expect((await visitors(design.id)).map((m) => m.memberId)).toEqual([temp.agentId]);
    expect((await admin().delete(`/v1/spaces/${temp.id}`)).status).toBe(200);
    expect(await visitors(design.id)).toEqual([]);
  });
});

describe('a visiting agent’s turn', () => {
  const token = (id: string, label: string) => mentionToken({ kind: 'member', id, label });
  const threadIn = async (spaceId: string, root: string): Promise<Message[]> => {
    const page = (await gagan().get(`/v1/spaces/${spaceId}/threads/${root}`)).body as { root: Message; messages: Message[] };
    return [page.root, ...page.messages];
  };

  it('asked in the space above: it is told it is a visitor and who hears its reports; its own file tools are its own space’s, and a file asked for here goes here', async () => {
    models.requests.length = 0;
    models.script = [
      (req) => {
        expect(req.systemPrompt).toContain(`the agent of the space "Socials" (space id ${socials.id})`);
        expect(req.systemPrompt).toContain(`You are asked in the space "Engineering" (space id ${eng.id}), which your space reports to. You are a visitor here`);
        expect(req.systemPrompt).toContain('Your reports go to [@Engineering agent]');
        expect(req.systemPrompt).toContain('Put something in this space only when you are asked for it here');
        expect(req.systemPrompt).not.toContain('You manage this space');
        expect(req.tools.find((t) => t.name === 'file_write')!.description).toContain('in your own space');
        return { calls: [{ name: 'file_write', args: { path: 'launch.md', content: 'Launch notes\n', reason: 'Gagan asked for the launch notes' } }] };
      },
      // The copy asked for here: the agent face's file tool, which names the space.
      () => ({ calls: [{ name: 'create_asset', args: { spaceId: eng.id, path: 'reports/launch.md', newContent: 'Launch notes\n', reason: 'Gagan asked for the notes in Engineering' } }] }),
      (req) => ({ calls: [{ name: 'post_message', args: { spaceId: eng.id, threadRoot: threadRootOf(req), body: 'The notes are in reports/launch.md here, and I keep launch.md in Socials.' } }] }),
      end,
    ];
    const asked = (await gagan().post(`/v1/spaces/${eng.id}/messages`, { body: `${token(socialsAgent, 'Socials agent')} put the launch notes in a file here`, actingMode: 'direct' })).body as { message: Message; invocations: Invocation[] };
    expect(asked.invocations[0]!.where).toMatchObject({ spaceName: 'Engineering', visiting: { home: { spaceId: socials.id, name: 'Socials' }, reports: true, reportsTo: engAgent } });

    const reply = await until(async () => (await threadIn(eng.id, asked.message.id)).find((m) => m.author.memberId === socialsAgent), 'the visitor’s reply');
    expect(reply.body).toContain('reports/launch.md');
    const paths = async (id: string) => ((await gagan().get(`/v1/spaces/${id}/assets`)).body as { entries: Array<{ path: string }> }).entries.map((a) => a.path);
    expect(await paths(socials.id)).toContain('launch.md');
    expect(await paths(eng.id)).toContain('reports/launch.md');
    expect(await paths(eng.id)).not.toContain('launch.md');
  });

  it('asked at home: it is told the space it reports to and when to mention the agent there', async () => {
    models.requests.length = 0;
    models.script = [(req) => ({ calls: [{ name: 'post_message', args: { spaceId: socials.id, threadRoot: threadRootOf(req), body: 'On it.' } }] }), end];
    const asked = (await gagan().post(`/v1/spaces/${socials.id}/messages`, { body: `${token(socialsAgent, 'Socials agent')} plan the week`, actingMode: 'direct' })).body as { message: Message; invocations: Invocation[] };
    expect(asked.invocations[0]!.where.visiting).toBeUndefined();
    await until(async () => (await threadIn(socials.id, asked.message.id)).find((m) => m.author.memberId === socialsAgent), 'the reply at home');
    const prompt = models.requests[0]!.systemPrompt;
    expect(prompt).toContain('You manage this space');
    expect(prompt).toContain(`This space reports to the space "Engineering" (space id ${eng.id}). You are in that space as a visitor`);
    expect(prompt).toContain(`Mention ${token(engAgent, 'Engineering agent')} only when you need something from it`);
    expect(models.requests[0]!.tools.find((t) => t.name === 'file_write')!.description).toContain('in this space');
  });

  it('the agent of the space above: at home it is told who reports to it, and it is not in the space below', async () => {
    models.requests.length = 0;
    models.script = [(req) => ({ calls: [{ name: 'post_message', args: { spaceId: eng.id, threadRoot: threadRootOf(req), body: 'Asking its agent.' } }] }), end];
    const home = (await gagan().post(`/v1/spaces/${eng.id}/messages`, { body: `${token(engAgent, 'Engineering agent')} what did socials do?`, actingMode: 'direct' })).body as { message: Message };
    await until(async () => (await threadIn(eng.id, home.message.id)).find((m) => m.author.memberId === engAgent), 'the reply above');
    const prompt = models.requests[0]!.systemPrompt;
    expect(prompt).toContain(`These spaces report to this one: "Socials" (space id ${socials.id}), its agent ${token(socialsAgent, 'Socials agent')}`);
    expect(prompt).toContain('You are not in those spaces and cannot read them');
    // Harbor says the same: it is no member of Socials.
    expect((await refusal(harbor.service.listStream(as(engAgent), socials.id, {}))).code).toBe('forbidden');
    expect((await refusal(harbor.service.postMessage(as(engAgent), socials.id, { body: 'hello', actingMode: 'direct' }))).code).toBe('forbidden');
  });
});

// Arjun, 2026-12-19: "only the owner or members of the home channel can invoke it if that flag is set".
describe('an agent that keeps to its own people outside its space', () => {
  const token = (id: string, label: string) => mentionToken({ kind: 'member', id, label });
  const harsh = () => restClient(harbor, 'dev-harsh');
  const ask = async (client: ReturnType<typeof restClient>, spaceId: string) =>
    ((await client.post(`/v1/spaces/${spaceId}/messages`, { body: `${token(socialsAgent, 'Socials agent')} a question`, actingMode: 'direct' })).body as { invocations: Invocation[] }).invocations[0]!;
  const settle = async () => {
    models.script = [(req) => ({ calls: [{ name: 'post_message', args: { spaceId: req.systemPrompt.match(/You are asked in the space "[^"]+" \(space id ([^)]+)\)/)?.[1] ?? socials.id, threadRoot: threadRootOf(req), body: 'Yes.' } }] }), end];
  };
  const homeOnly = (on: boolean, client = admin()) => client.post(`/v1/spaces/${socials.id}/agent`, { enabled: true, homeOnly: on, actingMode: 'direct' });

  it('is an admin’s setting with the agent’s switch, off until set; set again is a no-op', async () => {
    await harsh().get('/v1/me');
    await admin().post(`/v1/spaces/${eng.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
    expect((await spaceOf(socials.id)).agentHomeOnly).toBeUndefined();
    expect((await homeOnly(true, gagan())).status).toBe(403);
    const before = await head(socials.id);
    const on = await homeOnly(true);
    expect(on.body.space).toMatchObject({ agentId: socialsAgent, agentHomeOnly: true });
    expect((await eventsOf(socials.id, 'space_agent_changed', before)).map((e) => e.event)).toMatchObject([{ space: { agentHomeOnly: true }, by: { memberId: 'ramnique' } }]);
    const after = await head(socials.id);
    await homeOnly(true);
    expect(await head(socials.id)).toBe(after);
  });

  it('outside its space it answers its owner, the members of its space and the agent it reports to; anyone else is refused', async () => {
    // Harsh is in Engineering and not in Socials.
    expect(await ask(harsh(), eng.id)).toMatchObject({ state: 'refused', refusal: { reason: 'not_permitted', message: expect.stringContaining('only its owner and the members of Socials') } });
    // Gagan is in Socials; Ramnique owns it.
    await settle();
    expect((await ask(gagan(), eng.id)).refusal).toBeUndefined();
    await until(async () => models.script.length === 0, 'the turn for Gagan');
    await settle();
    expect((await ask(admin(), eng.id)).refusal).toBeUndefined();
    await until(async () => models.script.length === 0, 'the turn for its owner');
    // The agent it reports to asks it for work in the space above.
    await settle();
    const { invocations } = await harbor.service.postMessage(as(engAgent), eng.id, { body: `${token(socialsAgent, 'Socials agent')} what is left?`, actingMode: 'direct' });
    expect(invocations[0]!.refusal).toBeUndefined();
    await until(async () => models.script.length === 0, 'the turn for the agent above');
  });

  it('in its own space anyone there asks it, and with the flag off anyone anywhere', async () => {
    await admin().post(`/v1/spaces/${socials.id}/members`, { memberIds: ['harsh'], actingMode: 'direct' });
    await settle();
    expect((await ask(harsh(), socials.id)).refusal).toBeUndefined();
    await until(async () => models.script.length === 0, 'the turn at home');
    await admin().post(`/v1/spaces/${socials.id}/members/harsh/remove`, { actingMode: 'direct' });
    expect((await homeOnly(false)).body.space.agentHomeOnly).toBeUndefined();
    await settle();
    expect((await ask(harsh(), eng.id)).refusal).toBeUndefined();
    await until(async () => models.script.length === 0, 'the turn with the flag off');
  });
});

describe('a visit ends and begins with what it rests on', () => {
  it('the space’s agent turned off leaves the spaces it visited; turned on again, the new one visits', async () => {
    expect((await admin().post(`/v1/spaces/${socials.id}/agent`, { enabled: false, actingMode: 'direct' })).status).toBe(200);
    expect(await visitors(eng.id)).toEqual([]);
    // The report stands with no one to send.
    expect((await spaceOf(socials.id)).reportsTo).toEqual({ spaceId: eng.id });
    const on = (await admin().post(`/v1/spaces/${socials.id}/agent`, { enabled: true, actingMode: 'direct' })).body as { space: Space };
    socialsAgent = on.space.agentId!;
    expect(await visitors(eng.id)).toMatchObject([{ memberId: socialsAgent, visitingFrom: socials.id }]);
  });

  it('reporting to none ends the visit, said on the log of the space visited; the messages stay', async () => {
    const before = { socials: await head(socials.id), eng: await head(eng.id) };
    const r = await reportsTo(socials.id, null);
    expect(r.status).toBe(200);
    expect(r.body.space.reportsTo).toBeUndefined();
    expect(await visitors(eng.id)).toEqual([]);
    expect(await visitors(socials.id)).toEqual([]);
    expect((await eventsOf(eng.id, 'membership', before.eng)).map((e) => e.event)).toMatchObject([{ action: 'removed', membership: { memberId: socialsAgent } }]);
    expect(await eventsOf(socials.id, 'membership', before.socials)).toEqual([]);
    const stream = await harbor.service.listStream({ memberId: 'gagan' }, eng.id, {});
    expect(stream.messages.some((m) => m.body.includes('Socials shipped the launch thread'))).toBe(true);
    // Out of the space, it is refused there as anyone who is not a member.
    expect((await refusal(harbor.service.postMessage(as(socialsAgent), eng.id, { body: 'hello?', actingMode: 'direct' }))).code).toBe('forbidden');
  });

  it('a deleted space is reported to by none: each space that reported to it says so, and its agent’s visits end', async () => {
    await reportsTo(socials.id, eng.id);
    await reportsTo(design.id, eng.id);
    const before = await head(socials.id);
    expect((await admin().delete(`/v1/spaces/${eng.id}`)).status).toBe(200);
    expect((await spaceOf(socials.id)).reportsTo).toBeUndefined();
    expect((await spaceOf(design.id)).reportsTo).toBeUndefined();
    const said = await eventsOf(socials.id, 'space_reports_to_changed', before);
    expect(said).toHaveLength(1);
    expect((said[0]!.event as { by?: unknown }).by).toBeUndefined();
    expect(await visitors(socials.id)).toEqual([]);
    expect(await visitors(design.id)).toEqual([]);
  });
});
