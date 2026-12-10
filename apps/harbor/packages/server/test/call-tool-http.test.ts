import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { RunningHarbor } from '../src/server.js';
import { startTestHarbor } from './helpers.js';

// One agent-face tool over the render face (2026-12-10): what the huddle's
// backend uses to get the space agent's tools from the desktop or the browser.

let harbor: RunningHarbor;
let spaceId: string;

beforeAll(async () => {
  harbor = await startTestHarbor({
    seedMembers: [{ id: 'harsh', displayName: 'Harsh' }],
    seedSpaces: [{ name: 'Huddle Space', creator: 'harsh' }],
  });
  spaceId = (await harbor.service.listSpaces({ memberId: 'harsh' }))[0]!.id;
});

afterAll(async () => {
  await harbor.close();
});

async function call(name: string, body: unknown, token = 'dev-harsh') {
  const res = await fetch(`${harbor.url}/v1/tools/${name}`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return { status: res.status, body: (await res.json()) as any };
}

describe('POST /v1/tools/:name', () => {
  it('runs a write as the person, through their agent', async () => {
    const { status, body } = await call('post_message', { arguments: { spaceId, body: 'From the huddle' }, agentName: 'Huddle' });
    expect(status).toBe(200);
    expect(body.isError).toBe(false);
    const { messageId } = JSON.parse(body.text);
    const stream = await fetch(`${harbor.url}/v1/spaces/${spaceId}/stream`, { headers: { authorization: 'Bearer dev-harsh' } }).then((r) => r.json() as Promise<{ messages: any[] }>);
    const message = stream.messages.find((m) => m.id === messageId);
    expect(message.body).toBe('From the huddle');
    expect(message.author).toMatchObject({ memberId: 'harsh', actingMode: 'agent', agentName: 'Huddle' });
  });

  it('runs a read', async () => {
    const { body } = await call('read_stream', { arguments: { spaceId } });
    expect(body.isError).toBe(false);
    expect(body.text).toContain('From the huddle');
  });

  it("answers a tool's own failure as isError", async () => {
    expect((await call('no_such_tool', {})).body).toMatchObject({ isError: true, text: expect.stringContaining('unknown tool') });
    expect((await call('post_message', { arguments: { spaceId } })).body).toMatchObject({ isError: true, text: expect.stringContaining('invalid arguments') });
  });

  it('never hands a person an agent-only tool', async () => {
    const { status, body } = await call('create_agent', { arguments: {} });
    expect(status).toBe(403);
    expect(body.code).toBe('forbidden');
  });

  it('needs a member', async () => {
    const res = await fetch(`${harbor.url}/v1/tools/read_stream`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ arguments: { spaceId } }) });
    expect(res.status).toBe(401);
  });
});
