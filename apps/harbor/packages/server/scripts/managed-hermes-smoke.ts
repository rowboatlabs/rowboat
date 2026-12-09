// 2026-11-27: exercise the shipped gateway and its native process watcher. A scripted model
// makes a model call after process completion observable independently of model choice or credits.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { startHarbor } from '../src/server.js';
import { maritimePlatform } from '../src/connectors/maritime/index.js';
import { maritimeProvisioner } from '../src/connectors/maritime/provisioning.js';
import { PLATFORMS } from '../src/connectors/platforms.js';
import { FakeMaritime, GOOD_KEY } from '../test/fake-maritime.js';
import { freshStore, restClient } from '../test/helpers.js';
import type { Message } from '@rowboat/spaces-protocol';

async function until<T>(read: () => Promise<T | undefined>, what: string): Promise<T> {
  const deadline = Date.now() + 120_000;
  while (Date.now() < deadline) {
    const result = await read();
    if (result !== undefined) return result;
    await delay(500);
  }
  throw new Error('Timed out waiting for ' + what);
}

const modelTurns: string[] = [];
const ack = 'The watcher is running.';
const steeringRequest = 'Test a mid-turn correction';
const correction = 'Use the existing fork';
const steeringReply = 'I will use the existing fork.';
const steeringCalls: string[] = [];
let releaseModel!: () => void;
const holdFirstResponse = new Promise<void>(resolve => { releaseModel = resolve; });
const model = createServer(async (req, res) => {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const body = JSON.parse(Buffer.concat(chunks).toString() || '{}');
  res.setHeader('Content-Type', 'application/json');
  if (!req.url?.endsWith('/chat/completions')) {
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'rowboat-test' }] }));
    return;
  }
  let content = 'Private runtime recap.';
  let name = 'terminal';
  let command: Record<string, unknown> | undefined;
  if (body.tools?.some((t: { function?: { name: string } }) => t.function?.name === 'terminal')) {
    const last = body.messages.at(-1);
    const history = JSON.stringify(body.messages);
    const lastCall = body.messages.findLast((m: { role: string }) => m.role === 'assistant')?.tool_calls?.at(-1);
    const toolNames: string[] = body.tools.map((t: { function: { name: string } }) => t.function.name);
    const postTool = toolNames.find((tool) => tool.endsWith('post_message')) ?? toolNames.find((tool) => tool === 'tool_call');
    const post = (text: string) => {
      // Use the destination Hermes actually gave the model, including when the process wakes it again (2026-12-04).
      const address = history.match(/spaceId ([0-9A-HJKMNP-TV-Z]{26}), threadRoot ([0-9A-HJKMNP-TV-Z]{26})/);
      if (!postTool) throw new Error('Hermes has no Rowboat send tool. Available tools: ' + toolNames.join(', '));
      const previous = body.messages.flatMap((m: { tool_calls?: { function: { name: string; arguments: string } }[] }) => m.tool_calls ?? [])
        .findLast((call: { function: { name: string } }) => call.function.name === postTool);
      const previousArgs = JSON.parse(previous?.function.arguments ?? '{}');
      const destination = address ? { spaceId: address[1], threadRoot: address[2] } : previousArgs.calls?.[0]?.arguments ?? previousArgs;
      if (!destination.spaceId || !destination.threadRoot) throw new Error('Hermes did not receive a Rowboat reply address');
      name = postTool;
      const args = { spaceId: destination.spaceId, threadRoot: destination.threadRoot, body: text };
      command = name === 'tool_call' ? { calls: [{ name: 'mcp__rowboat__post_message', arguments: args }] } : args;
    };
    if (last.role === 'tool' && lastCall?.function?.name === postTool) {
      content = 'I posted the answer.';
    } else if (history.includes(steeringRequest)) {
      if (!steeringCalls.length) {
        steeringCalls.push('before tool');
        await holdFirstResponse;
        command = { command: 'sleep 1 && echo TOOL_BOUNDARY' };
      } else {
        const afterTool = body.messages.some((m: { role: string; content: unknown }) =>
          m.role === 'tool' && JSON.stringify(m.content).includes('TOOL_BOUNDARY'));
        const corrected = JSON.stringify(body.messages).includes(correction);
        content = afterTool && corrected ? steeringReply : 'Correction missed the tool boundary.';
        steeringCalls.push(content);
        post(content);
      }
    } else if (modelTurns.length === 0) {
      command = { command: 'sleep 5 && echo WATCH_$$', background: true, notify: true };
      modelTurns.push('start watcher');
    } else if (last.role === 'tool') {
      post(ack);
      modelTurns.push('acknowledge');
    } else {
      const result = String(last.content).match(/Output:\s*(WATCH_\d+)/);
      content = result?.[1] ?? 'No process result';
      modelTurns.push(content);
      post(content);
    }
  }
  const fn = { name, arguments: JSON.stringify(command) };
  const tool = { type: 'function', id: 'call_' + randomUUID(), function: fn };
  const base = { id: 'chatcmpl-' + randomUUID(), created: Math.floor(Date.now() / 1000), model: body.model };
  const finish = command ? 'tool_calls' : 'stop';
  if (body.stream) {
    res.setHeader('Content-Type', 'text/event-stream');
    const chunk = (delta: object, reason: string | null) => 'data: ' + JSON.stringify({
      ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason: reason }],
    }) + '\n\n';
    res.end(chunk({ role: 'assistant', ...(command ? { tool_calls: [{ index: 0, ...tool }] } : { content }) }, null) + chunk({}, finish) + 'data: [DONE]\n\n');
  } else {
    res.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content, ...(command ? { tool_calls: [tool] } : {}) }, finish_reason: finish }] }));
  }
});

async function main() {
  await new Promise<void>(resolve => model.listen(0, resolve));
  const modelPort = (model.address() as AddressInfo).port;
  const vm = 'rowboat-hermes-test-' + randomUUID();
  const image = process.argv[2] ?? 'rowboat-hermes-managed:local';
  const db = await freshStore();
  const platform = await new FakeMaritime().start();
  platform.simulateAdapters = false;
  PLATFORMS.maritime = maritimePlatform(platform.url);
  process.env.HARBOR_INTEGRATION_KEY = 'a'.repeat(64);
  const provider = maritimeProvisioner({ apiKey: GOOD_KEY, base: platform.url });
  const provision = provider.provision.bind(provider);
  const configure = provider.connectHermes.bind(provider);
  let launched = false;
  provider.provision = async input => {
    const result = await provision(input);
    execFileSync('docker', ['run', '-d', '--name', vm, '--platform', 'linux/amd64', '--add-host', 'host.docker.internal:host-gateway',
      '-e', 'ROWBOAT_MANAGED_HERMES=1', image]);
    launched = true;
    return result;
  };
  provider.connectHermes = async (id, url, key, home) => {
    await configure(id, url, key, home);
    // The provider exports updated secrets into a root-owned bash file while PID 1 is running.
    const vars = Object.fromEntries([...platform.env.get(id)!].map(([k, v]) => [k, v.value]));
    Object.assign(vars, { ROWBOAT_URL: url.replace('localhost', 'host.docker.internal'), ROWBOAT_LLM_PROVIDER: 'rowboat',
      ROWBOAT_LLM_BASE_URL: 'http://host.docker.internal:' + modelPort + '/v1', OPENROUTER_API_KEY: 'local-stub',
      ROWBOAT_LLM_MODEL: 'rowboat-test' });
    const exports = Object.entries(vars).map(([k, v]) => "export " + k + "='" + v.replaceAll("'", "'\\''") + "'").join('\n');
    execFileSync('docker', ['exec', '-i', vm, 'sh', '-c', 'umask 077 && cat > /etc/maritime-env.new && mv /etc/maritime-env.new /etc/maritime-env'], { input: exports });
  };
  const harbor = await startHarbor({
    store: db.store,
    seedMembers: [{ id: 'owner', displayName: 'Owner' }, { id: 'teammate', displayName: 'Teammate' }],
    hosting: { provider, tickMs: 300 },
  });
  try {
    const api = restClient(harbor, 'dev-owner');
    const made = await api.post('/v1/agents/managed', { displayName: 'Watcher', kind: 'hermes' });
    assert.equal(made.status, 200);
    const agent = made.body.agent;
    assert.equal(agent.agentConnection, 'plugin');
    await until(async () => (await api.get('/v1/agents/' + agent.id + '/hosting')).body.hosting.status === 'ready' ? true : undefined, 'gateway readiness');
    const space = (await api.post('/v1/spaces', { name: 'Watcher check' })).body.space.id;
    await api.post('/v1/spaces/' + space + '/members', { memberIds: [agent.id, 'teammate'], actingMode: 'direct' });
    const request = await api.post('/v1/spaces/' + space + '/messages', {
      body: '[@Watcher](#member:' + agent.id + ') Start a watcher and report its result here.', actingMode: 'direct',
    });
    const thread = '/v1/spaces/' + space + '/threads/' + request.body.message.id;
    const replies = await until(async () => {
      const messages: Message[] = (await api.get(thread)).body.messages;
      const replies = messages.filter(m => m.author.memberId === agent.id).map(m => m.body);
      return replies.length >= 2 ? replies : undefined;
    }, 'watcher follow-up in the original thread');
    assert.match(replies[1]!, /^WATCH_\d+$/);
    assert.deepEqual(replies, [ack, replies[1]]);
    assert.deepEqual(modelTurns, ['start watcher', 'acknowledge', replies[1]]);
    const invocations = (await api.get('/v1/spaces/' + space + '/invocations')).body.invocations;
    assert.deepEqual(invocations.map((i: { state: string }) => i.state), ['done']);
    const asked = await api.post('/v1/spaces/' + space + '/messages', {
      body: '[@Watcher](#member:' + agent.id + ') ' + steeringRequest, actingMode: 'direct',
    });
    const root = asked.body.message.id;
    const turn = asked.body.invocations[0].id;
    await until(async () => steeringCalls.length ? true : undefined, 'Hermes entering the first model call');
    const teammate = restClient(harbor, 'dev-teammate');
    const amended = await teammate.post('/v1/spaces/' + space + '/messages', {
      body: '[@Watcher](#member:' + agent.id + ') ' + correction, threadRoot: root, actingMode: 'direct',
    });
    assert.equal(amended.status, 200);
    const steer = amended.body.invocations[0];
    assert.equal(steer.trigger.authorId, 'teammate');
    assert.equal(steer.steers, turn);
    const states = async () => (await api.get('/v1/spaces/' + space + '/invocations?threadRootId=' + root)).body.invocations;
    await until(async () => (await states()).some((i: { id: string; foldedAt?: string }) =>
      i.id === steer.id && i.foldedAt) ? true : undefined, 'Hermes accepting the correction');
    releaseModel();
    await until(async () => {
      const invocations = await states();
      return invocations.length === 2 && invocations.every((i: { state: string }) => i.state === 'done') ? true : undefined;
    }, 'steered turn finishing');
    const messages: Message[] = (await api.get('/v1/spaces/' + space + '/threads/' + root)).body.messages;
    assert.deepEqual(steeringCalls, ['before tool', steeringReply]);
    assert.deepEqual(messages.filter(m => m.author.memberId === agent.id).map(m => m.body), [steeringReply]);
    assert.equal(platform.submits().length, 0);
    console.log('Managed Hermes connected, acknowledged, and posted its native watcher result in the same thread.');
    console.log('A second team member’s follow-up reached the model at the next tool boundary and the thread received one answer.');
  } finally {
    releaseModel();
    if (launched) execFileSync('docker', ['rm', '-fv', vm], { stdio: 'ignore' });
    await harbor.close();
    await platform.close();
    await db.db.close();
    model.close();
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
