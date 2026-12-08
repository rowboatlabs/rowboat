import fs from 'fs';
import path from 'path';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgStore, pgliteDb, startHarbor, type RunningHarbor } from '@rowboat/harbor';
import { SpacesClient } from '@x/spaces-client';
import type { Invocation } from '@rowboat/spaces-protocol';
import type { RunPromptArgs } from '../code-mode/acp/manager.js';

// Local agents (Harbor spec §4 Agent members, 2026-10-28) against the REAL
// stub Harbor: this module is the agent's connector, so these drive it the
// way a person does (a mention in a thread) and check what lands in the
// thread. The engine is a stand-in for code mode's: it records the prompt
// and plays back a turn.

// Hoisted with the mocks: they run before the imports below.
const h = await vi.hoisted(async () => {
  const fs = await import('fs');
  const os = await import('os');
  const path = await import('path');
  return {
    workDir: fs.mkdtempSync(path.join(os.tmpdir(), 'local-agents-')),
    harborUrl: '',
    gagan: undefined as unknown,
    /** The stand-in engine: what the next turn does, and every prompt it was given. */
    prompts: [] as unknown[],
    turn: undefined as unknown as (args: unknown) => Promise<{ stopReason: string; sessionId: string }>,
  };
});
vi.mock('../config/config.js', () => ({ WorkDir: h.workDir }));
vi.mock('./orgs.js', () => ({
  flatServerRecord: () => ({ baseUrl: h.harborUrl }),
  listOrgs: () => [{ id: 'org-1', baseUrl: h.harborUrl, auth: { kind: 'session', memberId: 'gagan' } }],
  getOrg: (orgId: string) =>
    orgId === 'org-1'
      ? { id: 'org-1', baseUrl: h.harborUrl, address: 'localhost', auth: { memberId: 'gagan' } }
      : orgId === 'server'
        ? { id: 'server', baseUrl: 'https://spaces.x.rowboatlabs.com', address: 'spaces.x.rowboatlabs.com' }
        : undefined,
  getClient: () => h.gagan,
  onServerChanged: () => () => {},
}));
vi.mock('../di/lazy-resolve.js', () => ({
  lazyResolve: async (token: string) => {
    if (token !== 'codeModeManager') throw new Error(`unexpected ${token}`);
    return {
      // What code mode's picker would list for Claude Code (2026-10-29).
      listModelOptions: async () => ({
        models: [{ value: 'default', label: 'Default' }, { value: 'opus', label: 'Opus' }, { value: 'sonnet', label: 'Sonnet' }],
        efforts: [{ value: 'default', label: 'Default' }, { value: 'high', label: 'High' }],
      }),
      runPrompt: async (args: RunPromptArgs) => {
        if (typeof args.prompt === 'function') args = { ...args, prompt: await args.prompt('s1') };
        h.prompts.push(args);
        // An engine loads the MCP servers it is handed as its session starts. Harbor fails the turn of an
        // agent whose key never reached the tools and that said nothing (Harbor spec §8 Connectors,
        // 2026-12-08), so the stand-in does the same, with what the app handed it and nothing else.
        for (const server of args.mcpServers ?? []) {
          if (!('url' in server)) continue;
          await fetch(server.url, {
            method: 'POST',
            headers: { ...Object.fromEntries(server.headers.map((header) => [header.name, header.value])), 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
            body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'stand-in engine', version: '0' } } }),
          });
        }
        return h.turn(args);
      },
    };
  },
}));
const workDir = h.workDir;
const prompts = h.prompts as RunPromptArgs[];
let harbor: RunningHarbor;
let gagan: SpacesClient;
const setTurn = (fn: (args: RunPromptArgs) => Promise<{ stopReason: string; sessionId: string }>) => {
  h.turn = fn as typeof h.turn;
};

import { activityOf, addLocalAgent, adoptLegacyRecords, decisionFor, forgetLocalAgent, listLocalAgents, mayPostHuddleAnswer, optionsFor, sameServer, stopLocalAgents, updateLocalAgent } from './local-agents.js';

let spaceId: string;
let agentId: string;

async function startTestHarbor(): Promise<RunningHarbor> {
  const db = await pgliteDb();
  const store = new PgStore(db);
  await store.init();
  const started = await startHarbor({ store, orgName: 'Local Test Org', seedMembers: [{ id: 'gagan', displayName: 'Gagan' }, { id: 'harsh', displayName: 'Harsh' }] });
  return { ...started, close: async () => (await started.close(), await db.close()) };
}

const until = async (check: () => Promise<boolean> | boolean, label: string) => {
  const deadline = Date.now() + 8000;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error(`timed out waiting for ${label}`);
    await new Promise((r) => setTimeout(r, 50));
  }
};

const invocationsIn = (threadRootId: string) => gagan.listInvocations(spaceId, threadRootId);
const settled = async (threadRootId: string, state: Invocation['state']) =>
  until(async () => (await invocationsIn(threadRootId)).some((i) => i.state === state), `an invocation ${state}`);
const mention = (text: string) => `[@Gagan's Claude Code](#member:${agentId}) ${text}`;

beforeAll(async () => {
  harbor = await startTestHarbor();
  gagan = new SpacesClient({ baseUrl: harbor.url, token: 'dev-gagan' });
  h.harborUrl = harbor.url;
  h.gagan = gagan;
  spaceId = (await gagan.createSpace('Payments')).id;
  await gagan.addMembers(spaceId, ['harsh']);
  setTurn(async (args) => {
    args.onEvent({ type: 'message', role: 'agent', text: 'Let me look.' });
    args.onEvent({ type: 'tool_call', id: 't1', title: 'Read payments.ts', kind: 'read' });
    args.onEvent({ type: 'message', role: 'agent', text: 'The retry is missing.' });
    return { stopReason: 'end_turn', sessionId: 's1' };
  });
  const { agent } = await addLocalAgent({ orgId: 'org-1', displayName: "Gagan's Claude Code", kind: 'claude-code', cwd: workDir, policy: 'yolo' });
  agentId = agent.id;
  await gagan.addMembers(spaceId, [agentId]);
  await until(() => listLocalAgents()[0]?.status === 'online', 'the agent online');
});

afterAll(async () => {
  stopLocalAgents();
  await harbor.close();
  fs.rmSync(workDir, { recursive: true, force: true });
});

beforeEach(() => {
  prompts.length = 0;
});

describe('adding one', () => {
  it('makes a personal local agent and keeps its key on this computer only', async () => {
    const [listing] = await gagan.listAgents();
    expect(listing!.agent).toMatchObject({ agentKind: 'claude-code', agentConnection: 'local', personal: true, ownerId: 'gagan' });
    const saved = JSON.parse(fs.readFileSync(path.join(workDir, 'config', 'spaces_local_agents.json'), 'utf-8'));
    expect(saved.agents[0]).toMatchObject({ orgId: 'org-1', agentId, kind: 'claude-code', cwd: workDir, policy: 'yolo' });
    expect(saved.agents[0].key).toMatch(/^rbk_/);
    // What the app is shown has no key.
    expect(listLocalAgents()[0]).not.toHaveProperty('key');
    expect((fs.statSync(path.join(workDir, 'config', 'spaces_local_agents.json')).mode & 0o777).toString(8)).toBe('600');
  });

  it('is online on the roster while this computer runs it', async () => {
    expect((await gagan.orgRoster()).online).toEqual([agentId]);
  });

  it('offers Stop, and its engine’s models and efforts in the composer', async () => {
    await until(async () => (await gagan.getAgentCapabilities(agentId)).capabilities.options.length === 2, 'the options');
    const { capabilities } = await gagan.getAgentCapabilities(agentId);
    expect(capabilities.stop).toBe(true);
    expect(capabilities.options).toEqual([
      { type: 'select', key: 'model', label: 'Model', choices: [{ id: 'default', label: 'Default' }, { id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }] },
      { type: 'select', key: 'effort', label: 'Effort', choices: [{ id: 'default', label: 'Default' }, { id: 'high', label: 'High' }] },
    ]);
  });
});

describe('a mention', () => {
  it('runs the engine in its folder, as its own session for the thread, and keeps assistant text in that session', async () => {
    const { message } = await gagan.postMessage(spaceId, { body: mention('why do payments fail?'), actingMode: 'direct' });
    await settled(message.id, 'done');
    expect(prompts).toHaveLength(1);
    const args = prompts[0]!;
    expect(args).toMatchObject({ agent: 'claude', cwd: workDir, policy: 'yolo', runId: `spaces-local-${agentId}-${message.id}` });
    expect(args.prompt).toContain('why do payments fail?');
    expect(args.prompt).toContain(`[Spaces request ${message.id}]`);
    // The Spaces tools, on the agent's own key.
    expect(args.mcpServers).toEqual([{ type: 'http', name: 'rowboat-spaces', url: `${harbor.url}/mcp`, headers: [{ name: 'Authorization', value: expect.stringMatching(/^Bearer rbk_/) }] }]);
    const thread = await gagan.listThread(spaceId, message.id);
    expect(thread.messages.map((m) => [m.author.memberId, m.body])).toEqual([]);
  });

  it('runs the model and effort picked in the composer', async () => {
    const { message } = await gagan.postMessage(spaceId, { body: mention('think hard'), actingMode: 'direct', agentOptions: { [agentId]: { model: 'opus', effort: 'high' } } });
    await settled(message.id, 'done');
    expect(prompts[0]).toMatchObject({ model: 'opus', effort: 'high' });
  });

  it('hears what the thread said since it last spoke', async () => {
    const { message: root } = await gagan.postMessage(spaceId, { body: mention('look at checkout'), actingMode: 'direct' });
    await settled(root.id, 'done');
    // To the people only: a plain reply would follow up with the agent (Harbor #1250).
    await gagan.postMessage(spaceId, { threadRoot: root.id, body: 'it broke after the deploy', actingMode: 'direct', peopleOnly: true });
    await gagan.postMessage(spaceId, { threadRoot: root.id, body: mention('and now?'), actingMode: 'direct' });
    await until(async () => (await invocationsIn(root.id)).filter((i) => i.state === 'done').length === 2, 'the second turn');
    const second = prompts[1]!.prompt;
    expect(second).toContain('and now?');
    expect(prompts[0]!.prompt).toContain('Once per session');
    expect(second).not.toContain('Once per session');
    expect(second).toContain('it broke after the deploy');
    // Its own earlier reply is not repeated back to it.
    expect(second).not.toContain('The retry is missing.');
  });

  it('permits the huddle answer only in its source thread', async () => {
    const { message } = await gagan.postMessage(spaceId, { body: mention('does the pane throttle resizes?'), actingMode: 'direct', agentOptions: { [agentId]: { huddle: 'question' } } });
    await settled(message.id, 'done');
    const args = prompts[0]! as RunPromptArgs & { ask: (ask: unknown) => Promise<string> };
    expect(args.policy).toBe('auto-approve-reads');
    const ask = { title: 'post_message', isRead: false };
    const post = {
      toolCall: { toolCallId: 'p1', _meta: { claudeCode: { toolName: 'mcp__rowboat-spaces__post_message', mcpServer: { name: 'rowboat-spaces' } } },
        rawInput: { spaceId, threadRoot: message.id, body: 'Here is the answer.' } },
      sessionId: 's1', options: [{ optionId: 'once', name: 'Once', kind: 'allow_once' as const }],
    };
    expect(await args.ask(ask, post)).toBe('allow_once');
    expect(await args.ask(ask, { ...post, toolCall: { ...post.toolCall, _meta: {} } })).toBe('reject');
    expect(await args.ask(ask, { ...post, toolCall: { ...post.toolCall, rawInput: { ...post.toolCall.rawInput, threadRoot: 'another' } } })).toBe('reject');
    expect(await args.ask(ask, { ...post, options: [{ optionId: 'always', name: 'Always', kind: 'allow_always' }] })).toBe('reject');
    const meta = { codex_approval_kind: 'mcp_tool_call', tool_name: 'post_message', tool_params: post.toolCall.rawInput };
    const codexCall = { toolCallId: 'p2', rawInput: { server_name: 'rowboat-spaces', request: { _meta: meta } } };
    expect(mayPostHuddleAnswer('codex', { ...post, toolCall: codexCall }, spaceId, message.id)).toBe(true);
    expect(mayPostHuddleAnswer('codex', { ...post, toolCall: codexCall }, spaceId, 'another')).toBe(false);
    expect((await gagan.listThread(spaceId, message.id)).messages).toEqual([]);
    expect(await args.ask({ title: 'Edit file', kind: 'edit', isRead: false })).toBe('reject');
  });

  it('reads a changed folder and policy on the next turn', async () => {
    const other = fs.mkdtempSync(path.join(workDir, 'repo-'));
    updateLocalAgent({ orgId: 'org-1', agentId, cwd: other, policy: 'ask' });
    const { message } = await gagan.postMessage(spaceId, { body: mention('hi'), actingMode: 'direct' });
    await settled(message.id, 'done');
    expect(prompts[0]).toMatchObject({ cwd: other, policy: 'ask' });
    updateLocalAgent({ orgId: 'org-1', agentId, cwd: workDir, policy: 'yolo' });
  });

  it('gives Claude Code its owner’s instructions as its system prompt, not in the message (2026-10-29)', async () => {
    await gagan.setAgentProfile(agentId, { instructions: 'You are terse. Run the tests first.' });
    const { message } = await gagan.postMessage(spaceId, { body: mention('fix checkout'), actingMode: 'direct' });
    await settled(message.id, 'done');
    expect(prompts[0]!.systemPromptAppend).toContain('You are terse. Run the tests first.');
    expect(prompts[0]!.prompt).not.toContain('You are terse');
    await gagan.setAgentProfile(agentId, { instructions: '' });
  });

  it('asks its owner in the thread before a tool call, and goes on with the decision', async () => {
    let decision: string | undefined;
    setTurn(async (args) => {
      decision = await args.ask({ toolCallId: 'edit-1', title: 'Edit payments.ts', kind: 'edit', isRead: false });
      args.onEvent({ type: 'message', role: 'agent', text: 'Edited.' });
      return { stopReason: 'end_turn', sessionId: 's1' };
    });
    const { message } = await gagan.postMessage(spaceId, { body: mention('fix it'), actingMode: 'direct' });
    let card: Awaited<ReturnType<typeof gagan.listThread>>['messages'][number] | undefined;
    await until(async () => {
      card = (await gagan.listThread(spaceId, message.id)).messages.find((m) => m.approval);
      return Boolean(card);
    }, 'the approval card');
    expect(card!.approval).toMatchObject({ title: 'Edit payments.ts', choices: ['allow_once', 'allow_session', 'deny'], state: 'open' });
    await settled(message.id, 'waiting');
    await gagan.decideApproval(spaceId, card!.approval!.id, { decision: 'allow_session', actingMode: 'direct' });
    await settled(message.id, 'done');
    expect(decision).toBe('allow_always');
  });

  it('stops when its owner stops it', async () => {
    setTurn((args) =>
      new Promise((resolve) => {
        args.onEvent({ type: 'tool_call', id: 't1', title: 'Running tests', kind: 'execute' });
        args.signal!.addEventListener('abort', () => resolve({ stopReason: 'cancelled', sessionId: 's1' }));
      }),
    );
    const { message } = await gagan.postMessage(spaceId, { body: mention('run the suite'), actingMode: 'direct' });
    // Within two seconds of the last line: it goes out when the gap has passed.
    await until(async () => (await invocationsIn(message.id)).some((i) => i.activity === 'Running tests'), 'the activity line');
    const [running] = await invocationsIn(message.id);
    await gagan.cancelInvocation(running!.id);
    await settled(message.id, 'cancelled');
    expect((await gagan.listThread(spaceId, message.id)).messages).toEqual([]);
  });

  it('says why when the engine fails', async () => {
    setTurn(async () => {
      throw new Error('Claude Code is not enabled: turn it on in Settings → Code Mode');
    });
    const { message } = await gagan.postMessage(spaceId, { body: mention('hello'), actingMode: 'direct' });
    await settled(message.id, 'failed');
    expect((await invocationsIn(message.id))[0]!.error).toMatch(/Settings → Code Mode/);
  });
});

describe('forgetting it', () => {
  it('stops answering here and goes offline', async () => {
    forgetLocalAgent({ orgId: 'org-1', agentId });
    expect(listLocalAgents()).toEqual([]);
    // Harbor waits out its grace before saying offline; the connection itself is gone at once.
    await until(async () => (await gagan.orgRoster()).online !== undefined, 'the roster');
  });
});

describe('the pure parts', () => {
  it('reads the activity from tool calls and the plan', () => {
    expect(activityOf({ type: 'tool_call', id: 'a', title: 'Run npm test' })).toBe('Run npm test');
    expect(activityOf({ type: 'plan', entries: [{ content: 'Read', status: 'completed' }, { content: 'Fix the retry', status: 'in_progress' }] })).toBe('Fix the retry');
    expect(activityOf({ type: 'thought' })).toBeUndefined();
  });

  it('offers a list only when it has a choice beyond Default', () => {
    const only = [{ value: 'default', label: 'Default' }];
    // Codex: models, and effort folded into them.
    expect(optionsFor({ models: [...only, { value: 'gpt-5.5', label: 'GPT-5.5' }], efforts: [] }).map((o) => o.key)).toEqual(['model']);
    expect(optionsFor({ models: only, efforts: only })).toEqual([]);
  });

  it('maps a card’s choice onto the engine’s', () => {
    expect(decisionFor('allow_once')).toBe('allow_once');
    expect(decisionFor('allow_session')).toBe('allow_always');
    expect(decisionFor('allow_always')).toBe('allow_always');
    expect(decisionFor('deny')).toBe('reject');
  });
});

describe('records from before one server (2026-11-13)', () => {
  it('knows an old org on this server: the same host, or one of its org subdomains', () => {
    expect(sameServer('https://rowboat.spaces.x.rowboatlabs.com', 'https://spaces.x.rowboatlabs.com')).toBe(true);
    expect(sameServer('https://spaces.x.rowboatlabs.com/', 'https://spaces.x.rowboatlabs.com')).toBe(true);
    expect(sameServer('http://localhost:4272', 'https://spaces.x.rowboatlabs.com')).toBe(false);
    expect(sameServer('https://evilspaces.x.rowboatlabs.com', 'https://spaces.x.rowboatlabs.com')).toBe(false);
    expect(sameServer('not a url', 'https://spaces.x.rowboatlabs.com')).toBe(false);
  });

  it('moves verified local agents from the flat server into their owner’s org', async () => {
    const file = path.join(workDir, 'config', 'spaces_local_agents.json');
    const legacy = path.join(workDir, 'config', 'spaces_orgs.json');
    const before = fs.readFileSync(file, 'utf-8');
    const record = (orgId: string, agentId: string) => ({ orgId, agentId, kind: 'claude-code', key: `rbk_${agentId}`, cwd: workDir, policy: 'yolo' });
    try {
      fs.writeFileSync(
        legacy,
        JSON.stringify({
          version: 1,
          orgs: [
            { id: 'org-old', baseUrl: 'https://rowboat.spaces.x.rowboatlabs.com' },
            { id: 'org-dev', baseUrl: 'http://localhost:4272' },
          ],
        }),
      );
      fs.writeFileSync(
        file,
        JSON.stringify({ version: 1, agents: [record('org-old', 'a1'), record('org-dev', 'a2'), record('server', 'a3'), record('org-1', 'a3')], seen: { 'a1/t1': 4 } }),
      );
      const roster = vi.spyOn(gagan, 'orgRoster').mockResolvedValueOnce({ members: [{ id: 'a3', displayName: 'My agent', kind: 'agent', agentConnection: 'local', ownerId: 'gagan', role: 'member' }] });
      await adoptLegacyRecords();
      roster.mockRestore();
      const saved = JSON.parse(fs.readFileSync(file, 'utf-8'));
      expect(saved.agents.map((r: { orgId: string; agentId: string }) => `${r.orgId}/${r.agentId}`)).toEqual(['org-old/a1', 'org-dev/a2', 'org-1/a3']);
      expect(saved.seen).toEqual({ 'a1/t1': 4 });
    } finally {
      fs.writeFileSync(file, before);
      fs.rmSync(legacy, { force: true });
    }
  });
});
