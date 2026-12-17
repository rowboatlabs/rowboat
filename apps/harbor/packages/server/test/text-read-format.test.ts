import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { mcpTools } from '@rowboat/spaces-protocol';
import type { RunningHarbor } from '../src/server.js';
import { agentClient, restClient, startTestHarbor } from './helpers.js';

// The `text` answer of read_stream, read_thread and search_space (2026-12-15):
// one line per message instead of the objects the apps render from. Spoken
// through a real MCP client, with each answer checked against the tool's own
// output schema, as the parity suite does.

let harbor: RunningHarbor;
let agent: Client;
let spaceId: string;
let rootId: string;
let replyId: string;

async function call(name: string, args: Record<string, unknown>) {
  const result = await agent.callTool({ name, arguments: args });
  if (result.isError) throw new Error(`${name} errored: ${JSON.stringify(result.content)}`);
  const parsed = mcpTools.find((t) => t.name === name)!.output.safeParse(result.structuredContent);
  if (!parsed.success) throw new Error(`${name} output failed its schema: ${parsed.error.message}`);
  return {
    structured: result.structuredContent as Record<string, unknown>,
    text: (result.content as Array<{ type: string; text: string }>)[0]!.text,
  };
}

beforeAll(async () => {
  harbor = await startTestHarbor({
    orgName: 'Rowboat Labs',
    seedMembers: [
      { id: 'ramnique', displayName: 'Ramnique' },
      { id: 'harsh', displayName: 'Harsh' },
    ],
  });
  const ramnique = restClient(harbor, 'dev-ramnique');
  const harsh = restClient(harbor, 'dev-harsh');
  spaceId = (await ramnique.post('/v1/spaces', { name: 'Launch' })).body.space.id;
  const invite = await ramnique.post('/v1/invites', { spaceId });
  await harsh.post('/v1/invites/accept', { token: invite.body.token });
  rootId = (await ramnique.post(`/v1/spaces/${spaceId}/messages`, { body: 'Ship date is Friday.\nChangelog is in the roadmap file.', actingMode: 'direct' })).body.message.id;
  replyId = (await harsh.post(`/v1/spaces/${spaceId}/messages`, { body: 'Friday works for the deploy.', threadRoot: rootId, actingMode: 'direct' })).body.message.id;
  await ramnique.post(`/v1/spaces/${spaceId}/messages`, { body: 'Standup moved to 10.', actingMode: 'agent', agentName: 'Rowboat' });
  agent = await agentClient(harbor, 'dev-ramnique', { agentName: 'Rowboat' });
});

afterAll(async () => {
  await agent.close();
  await harbor.close();
});

describe('text read format', () => {
  it('leaves the JSON answer as the default', async () => {
    const { structured } = await call('read_stream', { spaceId });
    expect(structured.format).toBeUndefined();
    expect(Array.isArray(structured.messages)).toBe(true);
  });

  it('read_stream answers one line per message, named, with ids and the thread', async () => {
    const { structured, text } = await call('read_stream', { spaceId, format: 'text' });
    expect(structured).toMatchObject({ format: 'text', truncated: false, truncatedAfter: false });
    // The MCP content is the lines themselves, not a JSON string of them.
    expect(text).toBe(structured.text);
    const lines = text.split('\n');
    const ship = lines.find((l) => l.includes('Ship date is Friday.'))!;
    expect(ship).toMatch(/^\[\d+\] \d{4}-\d{2}-\d{2} \d{2}:\d{2} {2}Ramnique: Ship date is Friday\./);
    // A second line of the body is indented, so every message still starts a line; the ids close the message.
    const next = lines[lines.indexOf(ship) + 1]!;
    expect(next).toMatch(/^ {4}Changelog is in the roadmap file\./);
    expect(next).toContain(`id ${rootId}; thread, 1 reply`);
    expect(text).toContain('Ramnique (via Rowboat): Standup moved to 10.');
    // None of the render objects' fields: no member ids, flags or counts.
    expect(text).not.toMatch(/memberId|mentionsHere|replyAuthors|actingMode/);
  });

  it('read_thread answers the root and its replies', async () => {
    const { structured, text } = await call('read_thread', { spaceId, rootMessageId: rootId, format: 'text' });
    expect(structured.format).toBe('text');
    expect(text).toContain('its root and 1 reply');
    expect(text).toContain(`Harsh: Friday works for the deploy.  (id ${replyId}; reply in thread ${rootId})`);
    expect(text.indexOf('Ship date is Friday.')).toBeLessThan(text.indexOf('Friday works for the deploy.'));
  });

  it('search_space answers each hit with its space, author and ids', async () => {
    const { structured, text } = await call('search_space', { query: 'Friday', format: 'text' });
    expect(structured.format).toBe('text');
    expect(text).toMatch(/^2 message hits\./);
    expect(text).toContain('#Launch  Harsh: ');
    expect(text).toContain(`space ${spaceId}`);
    expect(text).toContain(`id ${replyId}; thread ${rootId}`);
    const json = await call('search_space', { query: 'Friday' });
    expect(Array.isArray(json.structured.messages)).toBe(true);
  });
});
