import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpTools, standingParagraph, type Invocation, type Member, type Message, type SlackMirror, type SlackStatus, type Space } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { fromSlack, toSlack } from '../src/slack/text.js';
import { blobHash } from '../src/blobs.js';
import { FakeSlack, sendSlackEvent } from './fake-slack.js';
import { agentClient, restClient, startTestHarbor } from './helpers.js';

// Slack channels (spec §8 Slack channels, 2026-12-10), over the wire against a
// stand-in Slack: people connect their own Slack identity, an admin installs
// the app and mirrors a channel to a space, and what is said on either side
// appears on the other, threads matched, each message carrying where it lives
// in Slack. Nothing from Slack can mention or invoke anyone.

const ACME = 'TACME';
const GENERAL = 'CGENERAL';
const CUSTOMER = 'CCUSTOMER';
const PRIVATE = 'CPRIVATE';
const RANDOM = 'CRANDOM';
const OTHER = 'TOTHER';

let harbor: RunningHarbor;
let slack: FakeSlack;
let spaceId: string;
let dmId: string;
let agent: Client;
const ramnique = () => restClient(harbor, 'dev-ramnique');
const gagan = () => restClient(harbor, 'dev-gagan');
const messages = async (id = spaceId): Promise<Message[]> => (await harbor.store.listMessagesBySpace(id)).filter((m) => !m.deletedAt);
/** What a reader gets: every message of the space as the wire carries it, Slack counterparts folded in. */
const read = async (id = spaceId): Promise<Message[]> => {
  const roots = ((await gagan().get(`/v1/spaces/${id}/stream?limit=200`)).body as { messages: Message[] }).messages;
  const replies: Message[] = [];
  for (const root of roots.filter((m) => m.replyCount > 0)) replies.push(...((await gagan().get(`/v1/spaces/${id}/threads/${root.id}`)).body as { messages: Message[] }).messages);
  return [...roots, ...replies];
};
const event = (e: Record<string, unknown>, team = ACME, eventId = `Ev${Math.random()}`) => ({ type: 'event_callback', team_id: team, api_app_id: 'AROWBOAT', event_id: eventId, event: e });

async function until<T>(check: () => Promise<T | undefined | false>, what: string, ms = 8_000): Promise<T> {
  const deadline = Date.now() + ms;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${what}`);
    await new Promise((r) => setTimeout(r, 20));
  }
}

/** A message from Slack, once the worker has posted it. */
const arrived = (ts: string) => until(async () => (await read()).find((m) => m.slackSource?.ts === ts), `Slack message ${ts}`);

async function call<T>(client: Client, name: string, args: Record<string, unknown>): Promise<T> {
  const result = await client.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`tool ${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`tool ${name} output failed its schema: ${parsed.error.message}`);
  return result.structuredContent as T;
}

/** The email each person signs in to Rowboat with (dev tokens carry none, so it is recorded as a sign-in would). */
const EMAILS: Record<string, string> = { ramnique: 'ram@rowboat.test', gagan: 'gagan@rowboat.test' };

/** A person goes through Slack's sign-in and lands on Harbor's callback. */
async function signIn(client: ReturnType<typeof restClient>, route: '/v1/slack/connect' | '/v1/slack/install', userId: string, opts: { bot: boolean; as: string; team?: string }) {
  const started = await client.post(route, {});
  expect(started.status).toBe(200);
  const state = new URL(started.body.authorizeUrl as string).searchParams.get('state')!;
  await harbor.store.recordProfileEmail(opts.as, EMAILS[opts.as]!);
  const code = slack.code(opts.team ?? ACME, userId, opts);
  const res = await fetch(`${harbor.url}/v1/slack/oauth/callback?code=${code}&state=${encodeURIComponent(state)}`);
  return { status: res.status, text: await res.text() };
}

beforeAll(async () => {
  process.env.HARBOR_INTEGRATION_KEY = 'd'.repeat(64);
  slack = new FakeSlack();
  slack.addWorkspace(ACME, 'Acme', 'acme.slack.com');
  slack.addChannel(ACME, { id: GENERAL, name: 'general', private: false, shared: false, member: false, archived: false });
  slack.addChannel(ACME, { id: CUSTOMER, name: 'ext-bigco', private: false, shared: true, member: true, archived: false });
  slack.addChannel(ACME, { id: PRIVATE, name: 'secret', private: true, shared: false, member: false, archived: false });
  slack.addChannel(ACME, { id: RANDOM, name: 'random', private: false, shared: false, member: true, archived: false });
  slack.addWorkspace(OTHER, 'Colleague Co', 'colleague.slack.com');
  slack.addPerson(OTHER, 'UCOLLEAGUE', { name: 'Colleague', email: 'colleague@elsewhere.test', bot: false });
  slack.addPerson(ACME, 'URAM', { name: 'Ramnique S', image: 'https://slack.test/ram.png', email: 'ram@rowboat.test', bot: false });
  slack.addPerson(ACME, 'UGAGAN', { name: 'Gagan', email: 'Gagan@Rowboat.test', bot: false });
  slack.addPerson(ACME, 'UCUST', { name: 'Dana from BigCo', bot: false });
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'gagan', displayName: 'Gagan' },
    ],
    seedSpaces: [{ name: 'Lobby', creator: 'ramnique' }],
    slack: { api: slack, tickMs: 20, shareWaitMs: 5 },
  });
  spaceId = ((await ramnique().post('/v1/spaces', { name: 'BigCo' })).body as { space: Space }).space.id;
  await ramnique().post(`/v1/spaces/${spaceId}/members`, { memberIds: ['gagan'], actingMode: 'direct' });
  dmId = ((await ramnique().post('/v1/direct', { memberId: 'gagan' })).body as { space: Space }).space.id;
  agent = await agentClient(harbor, 'dev-ramnique', { agentName: 'Claude' });
});

afterAll(async () => {
  await agent.close();
  await harbor.close();
  delete process.env.HARBOR_INTEGRATION_KEY;
});

describe('text between Rowboat and Slack', () => {
  it('turns Markdown into mrkdwn, a connected member into a Slack mention, and anyone else into text', () => {
    const users = new Map([['gagan', 'UGAGAN']]);
    expect(toSlack('**Ship it** [@Gagan](#member:gagan), [@Harsh](#member:harsh) and [@here](#here): see [the doc](https://x.test/d) in [#Design](#space:S1) & `a<b`', (id) => users.get(id)))
      .toBe('*Ship it* <@UGAGAN>, @Harsh and @here: see <https://x.test/d|the doc> in #Design &amp; `a&lt;b`');
  });

  it('turns mrkdwn into Markdown with every mention as text, Rowboat tokens typed in Slack included', () => {
    expect(fromSlack('*Hi* <@UGAGAN> and <!here> in <#C1|general>: <https://x.test|link> &amp; [@Ram](#member:ramnique) `a&lt;b`', (id) => (id === 'UGAGAN' ? 'Gagan' : undefined)))
      .toBe('**Hi** @Gagan and @here in #general: [link](https://x.test) & Ram `a<b`');
  });
});

describe('identities and installs', () => {
  it('says the app is available, with nothing connected yet', async () => {
    expect((await gagan().get('/v1/slack')).body).toEqual({ available: true, identities: [], installs: [] });
  });

  it('lets only an org admin install, which connects their identity too', async () => {
    expect((await gagan().post('/v1/slack/install', {})).body).toMatchObject({ code: 'forbidden' });
    const page = await signIn(ramnique(), '/v1/slack/install', 'URAM', { bot: true, as: 'ramnique' });
    expect(page.status).toBe(200);
    expect(page.text).toContain('Rowboat was added to Acme, and your Slack account is connected.');
    const status = (await ramnique().get('/v1/slack')).body as SlackStatus;
    expect(status.installs).toEqual([expect.objectContaining({ workspace: { id: ACME, name: 'Acme', domain: 'acme.slack.com' }, status: 'active', installedBy: 'ramnique' })]);
    expect(status.identities).toEqual([expect.objectContaining({ workspace: { id: ACME, name: 'Acme', domain: 'acme.slack.com' }, userId: 'URAM', name: 'Ramnique S', image: 'https://slack.test/ram.png', status: 'active' })]);
    // Nothing secret on the wire.
    expect(JSON.stringify(status)).not.toContain('xox');
  });

  it('connects only a Slack account whose email is the one the person signs in with', async () => {
    expect((await gagan().post('/v1/slack/connect', {})).status).toBe(200);
    // Gagan's sign-in link, opened by Ramnique: Ramnique's Slack account is not Gagan's email, so nothing is connected
    // (2026-12-10, "match on email"), and the token Slack just gave is handed back.
    const forwarded = await signIn(gagan(), '/v1/slack/connect', 'URAM', { bot: false, as: 'gagan' });
    expect(forwarded.status).toBe(400);
    expect(forwarded.text).toContain('is not gagan@rowboat.test, the one you sign in to Rowboat with');
    expect(slack.revoked).toHaveLength(1);
    // No email to match against: refused too.
    await harbor.store.recordProfileEmail('gagan', null);
    const started = await gagan().post('/v1/slack/connect', {});
    const noEmail = await fetch(`${harbor.url}/v1/slack/oauth/callback?code=${slack.code(ACME, 'UGAGAN', { bot: false })}&state=${encodeURIComponent(new URL(started.body.authorizeUrl).searchParams.get('state')!)}`);
    expect(noEmail.status).toBe(400);
    expect(await noEmail.text()).toContain('has no email to match');
    expect(((await gagan().get('/v1/slack')).body as SlackStatus).identities).toEqual([]);
    // A forged or stale state is refused.
    const forged = await fetch(`${harbor.url}/v1/slack/oauth/callback?code=${slack.code(ACME, 'UGAGAN', { bot: false })}&state=nope.nope`);
    expect(forged.status).toBe(400);
  });

  it('installs nothing from a forwarded install link: the installer\'s email must be the admin\'s', async () => {
    const revoked = slack.revoked.length;
    // Ramnique starts an install; a colleague at another company finishes it in their own workspace.
    const forwarded = await signIn(ramnique(), '/v1/slack/install', 'UCOLLEAGUE', { bot: true, as: 'ramnique', team: OTHER });
    expect(forwarded.status).toBe(400);
    expect(forwarded.text).toContain('is not ram@rowboat.test');
    expect(((await ramnique().get('/v1/slack')).body as SlackStatus).installs.map((i) => i.workspace.id)).toEqual([ACME]);
    // Both tokens Slack granted went back: the bot's and the colleague's.
    expect(slack.revoked.length).toBe(revoked + 2);
  });

  it('gives agents no tool to connect anyone\'s identity', async () => {
    expect(mcpTools.some((t) => t.name.includes('connect_slack'))).toBe(false);
  });
});

describe('mirroring a channel', () => {
  it('lists channels and mirrors only for an org admin, never in a DM', async () => {
    expect((await gagan().get(`/v1/slack/installs/${ACME}/channels`)).body).toMatchObject({ code: 'forbidden' });
    const channels = (await ramnique().get(`/v1/slack/installs/${ACME}/channels?search=ext`)).body as { channels: Array<{ id: string }> };
    expect(channels.channels).toEqual([{ id: CUSTOMER, name: 'ext-bigco', private: false, shared: true, member: true }]);
    const body = { workspaceId: ACME, channelId: CUSTOMER, actingMode: 'direct' };
    expect((await gagan().put(`/v1/spaces/${spaceId}/slack`, body)).body).toMatchObject({ code: 'forbidden' });
    expect((await ramnique().put(`/v1/spaces/${dmId}/slack`, body)).body).toMatchObject({ code: 'invalid_request', message: 'a direct message mirrors no Slack channel' });
    expect((await ramnique().put(`/v1/spaces/${spaceId}/slack`, { ...body, channelId: PRIVATE })).body).toMatchObject({ code: 'invalid_request', message: expect.stringContaining('/invite @Rowboat') });
    expect((await gagan().get(`/v1/spaces/${spaceId}/slack`)).body).toEqual({ mirror: null, available: true });
  });

  it('mirrors a shared channel: its member joins and says so, and that note stays in Rowboat', async () => {
    const res = await ramnique().put(`/v1/spaces/${spaceId}/slack`, { workspaceId: ACME, channelId: CUSTOMER, actingMode: 'direct' });
    expect(res.status).toBe(200);
    const mirror = res.body.mirror as SlackMirror;
    expect(mirror).toMatchObject({ spaceId, workspace: { id: ACME, name: 'Acme' }, channel: { id: CUSTOMER, name: 'ext-bigco', shared: true }, status: 'active', createdBy: 'ramnique' });
    const member = (await harbor.store.getMember(mirror.memberId)) as Member;
    expect(member).toMatchObject({ kind: 'agent', agentKind: 'connection', agentConnection: 'slack', displayName: '#ext-bigco' });
    expect(await harbor.store.getMembership(spaceId, mirror.memberId)).toBeTruthy();
    const note = (await messages()).find((m) => m.author.memberId === mirror.memberId)!;
    expect(note.body).toContain('a channel shared with another company');
    await new Promise((r) => setTimeout(r, 100));
    expect(slack.posts).toEqual([]);
    expect(await call(agent, 'get_slack_mirror', { spaceId })).toEqual({ mirror, available: true });
  });

  it('joins a public channel it is not in yet', async () => {
    const other = ((await ramnique().post('/v1/spaces', { name: 'General' })).body as { space: Space }).space.id;
    const res = await ramnique().put(`/v1/spaces/${other}/slack`, { workspaceId: ACME, channelId: GENERAL, actingMode: 'direct' });
    expect(res.status).toBe(200);
    expect(slack.joined).toEqual([GENERAL]);
    // A channel goes to one space.
    expect((await ramnique().put(`/v1/spaces/${other}/slack`, { workspaceId: ACME, channelId: CUSTOMER, actingMode: 'direct' })).body).toMatchObject({ message: '#ext-bigco is already mirrored to another space' });
    // Another channel is another member, so every open client sees where its messages now go.
    const before = (await ramnique().get(`/v1/spaces/${other}/slack`)).body.mirror as SlackMirror;
    const switched = (await ramnique().put(`/v1/spaces/${other}/slack`, { workspaceId: ACME, channelId: RANDOM, actingMode: 'direct' })).body.mirror as SlackMirror;
    expect(switched).toMatchObject({ channel: { id: RANDOM, name: 'random' }, status: 'active' });
    expect(switched.memberId).not.toBe(before.memberId);
    expect((await harbor.store.getMember(before.memberId))!.deactivatedAt).toBeTruthy();
    expect(await harbor.store.getMembership(other, switched.memberId)).toBeTruthy();
    const notes = (await messages(other)).map((m) => m.body);
    expect(notes).toContain('This space no longer mirrors #general.');
    expect(notes.some((b) => b.startsWith('This space now mirrors #random'))).toBe(true);
    expect((await ramnique().delete(`/v1/spaces/${other}/slack`)).status).toBe(200);
  });
});

describe('the space to Slack', () => {
  it('sends a connected person\'s message as them, and anyone else\'s as the bot under their name', async () => {
    const own = (await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'Hi **BigCo** team, cc [@Gagan](#member:gagan)', actingMode: 'direct' })).body.message as Message;
    const sent = await until(async () => slack.posts.find((p) => p.text.startsWith('Hi')), 'the post');
    expect(sent).toMatchObject({ channel: CUSTOMER, text: 'Hi *BigCo* team, cc @Gagan', as: { userId: 'URAM', bot: false } });
    expect(sent.username).toBeUndefined();
    const theirs = (await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: 'Thanks [@Ramnique](#member:ramnique)', threadRoot: own.id, actingMode: 'direct' })).body.message as Message;
    const reply = await until(async () => slack.posts.find((p) => p.text.startsWith('Thanks')), 'the reply');
    expect(reply).toMatchObject({ text: 'Thanks <@URAM>', threadTs: sent.ts, username: 'Gagan (via Rowboat)', as: { bot: true } });
    // Each carries where it lives in Slack, on every read.
    const page = (await gagan().get(`/v1/spaces/${spaceId}/threads/${own.id}`)).body as { root: Message; messages: Message[] };
    expect(page.root.slackSource).toEqual({ direction: 'out', workspace: { id: ACME, domain: 'acme.slack.com' }, channelId: CUSTOMER, ts: sent.ts, permalink: `https://acme.slack.com/archives/${CUSTOMER}/p${sent.ts.replace('.', '')}` });
    expect(page.messages.find((m) => m.id === theirs.id)!.slackSource).toMatchObject({ direction: 'out', ts: reply.ts, threadTs: sent.ts, permalink: expect.stringContaining(`?thread_ts=${sent.ts}`) });
  });

  it('keeps Rowboat\'s own workings: polls and secrets are not sent', async () => {
    const before = slack.posts.length;
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'Lunch?', poll: { question: 'Lunch?', answers: [{ text: 'Yes' }, { text: 'No' }] }, actingMode: 'direct' });
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'after the poll', actingMode: 'direct' });
    await until(async () => slack.posts.find((p) => p.text === 'after the poll'), 'the next post');
    expect(slack.posts.slice(before).map((p) => p.text)).toEqual(['after the poll']);
  });

  it('sends through the bot when the author\'s own account cannot post there, and keeps the mirror', async () => {
    slack.failPosts = ['not_in_channel'];
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'not in that channel myself', actingMode: 'direct' });
    const sent = await until(async () => slack.posts.find((p) => p.text === 'not in that channel myself'), 'the post');
    expect(sent).toMatchObject({ username: 'Ramnique (via Rowboat)', as: { bot: true } });
    expect(((await gagan().get(`/v1/spaces/${spaceId}/slack`)).body.mirror as SlackMirror).status).toBe('active');
  });

  it('waits out Slack\'s rate limit and sends the post after it', async () => {
    slack.failPosts = ['ratelimited'];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: 'after a wait', actingMode: 'direct' });
    await until(async () => slack.posts.find((p) => p.text === 'after a wait'), 'the retried post');
  });
});

describe('files to Slack', () => {
  // A 1×1 PNG: what an image attachment is, as the composer links it (2026-12-22, Harsh: "images are broken").
  const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  let image: string;
  beforeAll(async () => {
    const put = await fetch(`${harbor.url}/v1/spaces/${spaceId}/blobs`, {
      method: 'PUT',
      headers: { authorization: 'Bearer dev-ramnique', 'x-blob-sha256': blobHash(PNG), 'content-type': 'image/png' },
      body: PNG,
    });
    expect(put.status).toBe(200);
    image = `![chart.png](${harbor.url}/s/${spaceId}/b/${blobHash(PNG)}?name=chart.png&w=1&h=1)`;
  });
  const sentWith = (text: string) => until(async () => slack.uploads.find((u) => u.text.endsWith(text)), `the upload "${text}"`);

  it('uploads a person\'s image with their words as one Slack message from their own account, and links it', async () => {
    slack.onUpload = (u) => void sendSlackEvent(harbor.url, event({ type: 'message', subtype: 'file_share', channel: u.channel, user: u.as.userId, ts: u.ts, text: u.text, files: u.fileIds.map((id) => ({ id })) }));
    const posted = (await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: `look at this\n\n${image}`, actingMode: 'direct' })).body.message as Message;
    const up = await sentWith('look at this');
    expect(up).toMatchObject({ channel: CUSTOMER, text: 'look at this', as: { userId: 'URAM', bot: false } });
    expect(up.files).toEqual([{ name: 'chart.png', bytes: expect.anything() }]);
    expect(Buffer.from(up.files[0]!.bytes).equals(PNG)).toBe(true);
    // No link to Rowboat went with it, and no plain post either.
    expect(slack.posts.some((p) => p.text.includes('chart.png'))).toBe(false);
    const read = await until(async () => (await gagan().get(`/v1/spaces/${spaceId}/stream`)).body.messages.find((m: Message) => m.id === posted.id && m.slackSource), 'its Slack source');
    expect(read.slackSource).toMatchObject({ direction: 'out', ts: up.ts });
    // Slack's echo of the upload is the same message, not a new one.
    await new Promise((r) => setTimeout(r, 150));
    slack.onUpload = undefined;
    expect((await messages()).filter((m) => m.body.startsWith('look at this'))).toHaveLength(1);
  });

  it('says who wrote it when the bot uploads, since an upload carries no display name', async () => {
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: image, actingMode: 'direct' });
    const up = await sentWith('*Gagan (via Rowboat)*');
    expect(up).toMatchObject({ text: '*Gagan (via Rowboat)*', as: { bot: true } });
  });

  it('learns the message from its echo when Slack has not shared the file yet', async () => {
    slack.shareLate = true;
    const posted = (await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: `late share\n${image}`, actingMode: 'direct' })).body.message as Message;
    const up = await sentWith('late share');
    await new Promise((r) => setTimeout(r, 100));
    expect((await harbor.store.listSlackMirrorMessages(spaceId, [posted.id]))).toEqual([]);
    slack.shareLate = false;
    await sendSlackEvent(harbor.url, event({ type: 'message', subtype: 'file_share', channel: CUSTOMER, user: 'URAM', ts: up.ts, text: 'late share', files: up.fileIds.map((id) => ({ id })) }));
    await until(async () => (await harbor.store.listSlackMirrorMessages(spaceId, [posted.id]))[0]?.ts === up.ts, 'the echo to be recognised');
    expect((await messages()).filter((m) => m.body.startsWith('late share'))).toHaveLength(1);
  });

  it('goes through the bot when the person connected before Rowboat could post files as them', async () => {
    slack.failUploads = ['missing_scope'];
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: `scope check\n${image}`, actingMode: 'direct' });
    const up = await sentWith('scope check');
    expect(up).toMatchObject({ text: '*Ramnique (via Rowboat)*\nscope check', as: { bot: true } });
    expect(((await ramnique().get('/v1/slack')).body as SlackStatus).identities[0]!.status).toBe('active');
  });

  it('sends the words and names the file when the bot may not post files', async () => {
    slack.failUploads = ['missing_scope'];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `old install\n${image}`, actingMode: 'direct' });
    const post = await until(async () => slack.posts.find((p) => p.text.startsWith('old install')), 'the post');
    expect(post).toMatchObject({ text: 'old install\n📎 chart.png (in Rowboat)', username: 'Gagan (via Rowboat)', as: { bot: true } });
  });
});

describe('Slack to the space', () => {
  it('posts a customer\'s message as the mirror with their Slack name, and a reply in its thread', async () => {
    const ts = slack.nextTs();
    const res = await sendSlackEvent(harbor.url, event({ type: 'message', channel: CUSTOMER, user: 'UCUST', ts, text: 'Hello <@URAM>, is *this* live? [@Gagan](#member:gagan)' }));
    expect(res).toEqual({ status: 200, body: { ok: true } });
    const posted = await arrived(ts);
    const mirror = (await harbor.store.getSlackMirror(spaceId))!;
    expect(posted.author).toMatchObject({ memberId: mirror.memberId, slack: { workspace: 'acme.slack.com', channelId: CUSTOMER, userId: 'UCUST', name: 'Dana from BigCo', timestamp: ts } });
    expect(posted.body).toBe('Hello @Ramnique S, is **this** live? Gagan');
    // Nobody was addressed: no mention stamps, so no notification and no agent.
    expect(posted.mentions).toEqual([]);
    expect(posted.slackSource).toEqual({ direction: 'in', workspace: { id: ACME, domain: 'acme.slack.com' }, channelId: CUSTOMER, ts, permalink: `https://acme.slack.com/archives/${CUSTOMER}/p${ts.replace('.', '')}` });
    // A redelivery is the same message, whether Slack retries the event or sends the message twice.
    const retried = event({ type: 'message', channel: CUSTOMER, user: 'UCUST', ts: slack.nextTs(), text: 'retried' }, ACME, 'EvRetry');
    expect((await sendSlackEvent(harbor.url, retried)).status).toBe(200);
    expect((await sendSlackEvent(harbor.url, retried)).status).toBe(200);
    await sendSlackEvent(harbor.url, event({ type: 'message', channel: CUSTOMER, user: 'UCUST', ts, text: 'Hello again' }));
    // A reply in Slack lands in the Rowboat thread.
    const replyTs = slack.nextTs();
    await sendSlackEvent(harbor.url, event({ type: 'message', channel: CUSTOMER, user: 'UCUST', ts: replyTs, thread_ts: ts, text: 'following up' }));
    const reply = await arrived(replyTs);
    expect((await read()).filter((m) => m.slackSource?.ts === ts)).toHaveLength(1);
    expect((await read()).filter((m) => m.body === 'retried')).toHaveLength(1);
    expect(reply.threadRoot).toBe(posted.id);
    // Neither went back to Slack.
    await new Promise((r) => setTimeout(r, 100));
    expect(slack.posts.some((p) => p.text.includes('Hello') || p.text.includes('following up'))).toBe(false);
  });

  it('posts a connected member\'s Slack message as them', async () => {
    const ts = slack.nextTs();
    await sendSlackEvent(harbor.url, event({ type: 'message', channel: CUSTOMER, user: 'URAM', ts, text: 'from my phone' }));
    const posted = await arrived(ts);
    expect(posted.author.memberId).toBe('ramnique');
    expect(posted.author.slack).toBeUndefined();
  });

  it('recognises its own posts when Slack echoes them back', async () => {
    slack.onPost = (post) => {
      void sendSlackEvent(harbor.url, event({ type: 'message', channel: post.channel, user: post.as.userId, ts: post.ts, text: post.text, ...(post.threadTs ? { thread_ts: post.threadTs } : {}) }));
    };
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'echo test', actingMode: 'direct' });
    await until(async () => slack.posts.find((p) => p.text === 'echo test'), 'the post');
    await new Promise((r) => setTimeout(r, 200));
    slack.onPost = undefined;
    expect((await messages()).filter((m) => m.body === 'echo test')).toHaveLength(1);
  });

  it('refuses an unsigned request and answers Slack\'s address check', async () => {
    expect((await sendSlackEvent(harbor.url, event({ type: 'message' }), { secret: 'wrong' })).status).toBe(401);
    expect(await sendSlackEvent(harbor.url, { type: 'url_verification', challenge: 'abc' })).toEqual({ status: 200, body: { challenge: 'abc' } });
  });
});

describe('agents in a mirrored space', () => {
  it('are told that what they post leaves the org, and their posts go to Slack as the bot under their name', async () => {
    const added = await ramnique().post('/v1/agents', { displayName: 'Ada' });
    const ada = added.body.agent as Member;
    await ramnique().post(`/v1/spaces/${spaceId}/members`, { memberIds: [ada.id], actingMode: 'direct' });
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: `[@Ada](#member:${ada.id}) draft a reply to BigCo`, actingMode: 'direct' });
    const [turn] = ((await ramnique().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === ada.id);
    expect(turn!.where.slack).toEqual({ channelName: 'ext-bigco', shared: true });
    expect(standingParagraph({ invocation: turn!, agentId: ada.id, names: new Map(), orgAddress: 'x' }))
      .toContain('This space mirrors the Slack channel #ext-bigco, which is shared with another company: everything you post here also goes to that channel, outside Rowboat.');
    const tools = await agentClient(harbor, added.body.key.secret);
    await call(tools, 'post_message', { spaceId, body: 'Drafted: we ship Friday.' });
    await tools.close();
    expect(await until(async () => slack.posts.find((p) => p.text === 'Drafted: we ship Friday.'), 'the agent\'s post')).toMatchObject({ username: 'Ada (via Rowboat)', as: { bot: true } });
  });

  it('are not woken by a message from Slack, even a reply to a thread a person was having with one', async () => {
    const ada = (await harbor.store.listSpaceMembers(spaceId)).find((m) => m.displayName === 'Ada')!;
    const turns = async () => ((await ramnique().get(`/v1/spaces/${spaceId}/invocations`)).body.invocations as Invocation[]).filter((i) => i.agentId === ada.id);
    const root = (await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: `[@Ada](#member:${ada.id}) what did BigCo ask for?`, actingMode: 'direct' })).body.message as Message;
    const sent = await until(async () => slack.posts.find((p) => p.text.endsWith('what did BigCo ask for?')), 'the question in Slack');
    const asked = (await turns()).length;
    // Ramnique follows up from Slack, in that thread: in Rowboat the same reply would reach Ada.
    const ts = slack.nextTs();
    await sendSlackEvent(harbor.url, event({ type: 'message', channel: CUSTOMER, user: 'URAM', ts, thread_ts: sent.ts, text: 'and by when?' }));
    const reply = await arrived(ts);
    expect(reply).toMatchObject({ threadRoot: root.id, author: { memberId: 'ramnique' } });
    expect((await turns()).length).toBe(asked);
  });
});

describe('when Slack takes access away', () => {
  it('marks a revoked identity broken and sends that person\'s messages as the bot', async () => {
    await sendSlackEvent(harbor.url, event({ type: 'tokens_revoked', tokens: { oauth: ['URAM'] } }));
    await until(async () => ((await ramnique().get('/v1/slack')).body as SlackStatus).identities[0]!.status === 'broken', 'the identity to break');
    await ramnique().post(`/v1/spaces/${spaceId}/messages`, { body: 'after revoke', actingMode: 'direct' });
    const sent = await until(async () => slack.posts.find((p) => p.text === 'after revoke'), 'the post');
    expect(sent).toMatchObject({ username: 'Ramnique (via Rowboat)', as: { bot: true } });
  });

  it('marks the mirror failed and says so once when the bot loses the channel', async () => {
    slack.failPosts = ['not_in_channel'];
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: 'into the void', actingMode: 'direct' });
    const mirror = await until(async () => {
      const m = (await gagan().get(`/v1/spaces/${spaceId}/slack`)).body.mirror as SlackMirror;
      return m.status === 'failed' && m;
    }, 'the mirror to fail');
    expect(mirror.problem).toBe('Rowboat is no longer in the Slack channel.');
    expect((await messages()).filter((m) => m.author.memberId === mirror.memberId && m.body.startsWith('Messages here stopped'))).toHaveLength(1);
    // Mirroring the channel again repairs it.
    const again = await ramnique().put(`/v1/spaces/${spaceId}/slack`, { workspaceId: ACME, channelId: CUSTOMER, actingMode: 'direct' });
    expect(again.body.mirror).toMatchObject({ status: 'active', memberId: mirror.memberId });
  });
});

describe('imported history', () => {
  it('becomes a person\'s own when they connect that Slack account', async () => {
    const imported = ((await ramnique().post('/v1/spaces', { name: 'Old general' })).body as { space: Space }).space.id;
    await harbor.store.putSlackSource('ramnique', 'acme.slack.com', 'COLD', imported);
    await harbor.store.setSlackRoster(imported, ['UGAGAN']);
    const page = await signIn(gagan(), '/v1/slack/connect', 'UGAGAN', { bot: false, as: 'gagan' });
    expect(page.status).toBe(200);
    expect(await harbor.store.getSlackProfileLink(imported, 'acme.slack.com', 'UGAGAN')).toBe('gagan');
    expect(await harbor.store.getMembership(imported, 'gagan')).toBeTruthy();
  });
});

describe('stopping', () => {
  it('retires the mirror\'s member and sends nothing more', async () => {
    const mirror = (await harbor.store.getSlackMirror(spaceId))!;
    expect((await gagan().delete(`/v1/spaces/${spaceId}/slack`)).body).toMatchObject({ code: 'forbidden' });
    expect(await call(agent, 'remove_slack_mirror', { spaceId })).toEqual({});
    expect((await harbor.store.getMember(mirror.memberId))!.deactivatedAt).toBeTruthy();
    const before = slack.posts.length;
    await gagan().post(`/v1/spaces/${spaceId}/messages`, { body: 'not mirrored', actingMode: 'direct' });
    await new Promise((r) => setTimeout(r, 100));
    expect(slack.posts.length).toBe(before);
    // An install with no mirrors can go.
    expect((await ramnique().delete(`/v1/slack/installs/${ACME}`)).status).toBe(200);
    expect(((await ramnique().get('/v1/slack')).body as SlackStatus).installs).toEqual([]);
  });

  it('disconnects a person\'s identity and revokes it', async () => {
    const revoked = slack.revoked.length;
    expect((await gagan().delete(`/v1/slack/identities/${ACME}`)).status).toBe(200);
    expect(((await gagan().get('/v1/slack')).body as SlackStatus).identities).toEqual([]);
    expect(slack.revoked.length).toBe(revoked + 1);
  });
});
