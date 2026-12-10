import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { AgentEvent } from '../src/connectors/replicas/api.js';

// A stand-in for Replicas's API, built from its OpenAPI shapes
// (https://docs.replicas.dev/openapi.json): environments, create and send,
// the workspace list, chats, history, and the SSE event stream. Each turn
// plays a script: the test chooses what the coding agent does, and whether
// Replicas refuses, drops the stream, or never runs the turn.
//
// A message sent while a turn runs behaves as it did live on 2026-12-05: the
// send answers `steered` and the turn takes it at its next event, with
// Replicas's note appended, and still ends once (a steer that arrives after
// the last event still joins, with a second result). With `autoSteer` off it
// answers `queued` and waits for the steer call, else runs as its own turn.
// An interrupt ends the running turn at once and drops the queue; the turn
// still reports complete, and `chat.interrupted` comes after (Claude Code) or
// before (Codex, `interruptedFirst`).
//
// History comes as Replicas's does: the newest `limit` events, and a cursor
// for the page before them (2026-12-10: returning all of it hid that the
// connector read only one page).

export interface Turn {
  /** The coding agent's events, streamed as chat.turn.delta and kept in the chat's history. */
  events: AgentEvent[];
  prUrls?: string[];
  /** false = Replicas reports the turn interrupted. */
  complete?: boolean;
  /** Drop every open stream after this many deltas (the connector must reconnect and catch up). */
  dropAfter?: number;
  /** Don't run the turn at all: the message is recorded and nothing else happens. */
  hold?: boolean;
  /**
   * Play the moment the connector asks for the stream, before that stream is listening: the turn is
   * over, its events lost, in the gap between the connector's check and its stream connecting.
   */
  early?: boolean;
  /** Stop before event `at` until `until` resolves: the turn stays running while the test acts. */
  gate?: { at: number; until: Promise<void> };
  /** The agent posts nothing in Spaces this turn, as one without working Spaces tools does. */
  silent?: boolean;
}

interface Queued {
  id: string;
  message: string;
  queuedAt: string;
  steeredAt?: string;
}

interface Chat {
  id: string;
  processing: boolean;
  /** A turn is running or about to (set when a message is accepted, before the turn starts). */
  busy: boolean;
  /** Ends the running turn now (the interrupt endpoint). */
  interrupt?: () => void;
  queue: Queued[];
  history: AgentEvent[];
}

/** What Replicas appends to a message it steers into a running turn (live, 2026-12-05). */
export const STEERED_NOTE =
  '<replicas_instructions>\nYou received this message while working. The chat folds everything before your last message of this turn, so that message must answer it too, even if you already did earlier.\n</replicas_instructions>';

interface Workspace {
  id: string;
  name: string;
  environmentId: string;
  codingAgent: string;
  lifecyclePolicy: string;
  chat: Chat;
  streams: Set<ServerResponse>;
}

export interface Received {
  method: string;
  path: string;
  body: Record<string, unknown> | undefined;
}

/** The Replicas organization `rpl_good` belongs to. */
export const FAKE_REPLICAS_ORG = 'org-rowboat-replicas';

/** Every user text the chat holds, oldest first: what the coding agent has been told. */
function told(history: AgentEvent[]): string {
  const texts: string[] = [];
  for (const event of history) {
    if (event.type !== 'claude-user') continue;
    const content = (event.payload as { message?: { content?: Array<{ type: string; text?: string }> } }).message?.content ?? [];
    for (const part of content) if (part.type === 'text' && part.text) texts.push(part.text);
  }
  return texts.join('\n\n');
}

export class FakeReplicas {
  readonly received: Received[] = [];
  readonly workspaces = new Map<string, Workspace>();
  /** Replicas lists its "Global" layer among the environments (is_global); nothing runs in it. */
  environments: Array<{ id: string; name: string; is_global?: boolean; organization_id?: string }> = [
    { id: 'env-global', name: 'Global', is_global: true, organization_id: FAKE_REPLICAS_ORG },
    { id: 'env-web', name: 'web-app', organization_id: FAKE_REPLICAS_ORG },
  ];
  /** What the next turn does (a Claude answer by default). */
  nextTurn: Turn | undefined;
  /** Status to refuse every call with (401, 402, 429…), or undefined. */
  refuse: { status: number; error: string; paths?: RegExp } | undefined;
  /** Refuse this many stream connections, as a booting workspace does ("Workspace is not active"). */
  refuseStreams = 0;
  /** Keep every open stream busy with events about other things, as Replicas does. */
  chatter = false;
  /** Steer every message sent while a turn runs, as Replicas did live (2026-12-05); off, they queue. */
  autoSteer = true;
  /** Send `chat.interrupted` before the turn's completion, as Codex's turns do (live, 2026-12-05). */
  interruptedFirst = false;
  /** Workspaces gone to sleep, as idle ones do (live, 2026-12-09): no stream, nothing to interrupt, history still there. A message wakes one. */
  readonly asleep = new Set<string>();
  /** How many turns have run. */
  turns = 0;
  /**
   * The agent's reply in Spaces, as its post_message call: given everything the workspace's chat has
   * been told, as each turn that is not `silent` starts (2026-12-10: a turn that posts nothing fails).
   */
  speak: ((told: string) => Promise<void>) | undefined;
  /** Workspaces whose turn is stopped at its gate. */
  readonly paused = new Set<string>();
  private chatterTimer: NodeJS.Timeout | undefined;
  private readonly early = new Map<string, Turn>();
  private server!: Server;
  private sequence = 0;

  url = '';

  async start(): Promise<this> {
    this.server = createServer((req, res) => void this.handle(req, res));
    await new Promise<void>((resolve) => this.server.listen(0, resolve));
    this.url = `http://localhost:${(this.server.address() as AddressInfo).port}`;
    this.chatterTimer = setInterval(() => {
      if (!this.chatter) return;
      for (const w of this.workspaces.values()) this.emit(w, 'engine.status.changed', { status: { uptime: Date.now() } });
    }, 40);
    return this;
  }

  async close(): Promise<void> {
    clearInterval(this.chatterTimer);
    for (const w of this.workspaces.values()) for (const s of w.streams) s.end();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  creates(): Received[] {
    return this.received.filter((r) => r.method === 'POST' && r.path === '/v1/replica');
  }
  sends(): Received[] {
    return this.received.filter((r) => r.method === 'POST' && /\/messages$/.test(r.path));
  }

  /** Play a turn now for a workspace (a test's own timing, e.g. after a restart). */
  play(workspace: Workspace, turn: Turn): Promise<void> {
    return this.run(workspace, turn);
  }

  /** A long turn: `count` more events in the chat's history, as that many tool calls would leave. */
  work(workspace: Workspace, count: number): void {
    const event: AgentEvent = { timestamp: new Date().toISOString(), type: 'claude-user', payload: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } } };
    workspace.chat.history.push(...Array.from({ length: count }, () => event));
  }

  /** The workspace goes to sleep, closing its streams. */
  sleep(workspace: Workspace): void {
    this.asleep.add(workspace.id);
    for (const s of [...workspace.streams]) s.destroy();
  }

  private async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', this.url);
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk as Buffer);
    const body = chunks.length ? (JSON.parse(Buffer.concat(chunks).toString('utf8')) as Record<string, unknown>) : undefined;
    this.received.push({ method: req.method ?? 'GET', path: url.pathname, body });
    const json = (status: number, value: unknown): void => {
      res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(value));
    };
    if (req.headers.authorization !== 'Bearer rpl_good') return json(401, { error: 'Invalid or missing API key' });
    if (this.refuse && (!this.refuse.paths || this.refuse.paths.test(url.pathname))) return json(this.refuse.status, { error: this.refuse.error });

    const parts = url.pathname.split('/').filter(Boolean); // v1, replica, :id, …
    if (url.pathname === '/v1/environments') return json(200, { environments: this.environments });
    if (parts[0] === 'v1' && parts[1] === 'agents' && parts[3] === 'models' && req.method === 'GET') {
      const models = parts[2] === 'claude' ? [{ id: 'claude-opus-5-5', displayName: 'Opus 5.5' }, { id: 'claude-sonnet-5-5', displayName: 'Sonnet 5.5' }] : [];
      return json(200, { source: 'static', models, defaultModel: models[0]?.id ?? null, page: 1, total: models.length, limit: 100, totalPages: 1 });
    }
    if (url.pathname === '/v1/replica' && req.method === 'POST') {
      const id = `ws-${++this.sequence}`;
      const workspace: Workspace = {
        id,
        name: String(body!.name),
        environmentId: String(body!.environment_id),
        codingAgent: String(body!.coding_agent),
        lifecyclePolicy: String(body!.lifecycle_policy ?? 'delete_when_done'),
        chat: { id: `chat-${this.sequence}`, processing: false, busy: false, queue: [], history: [] },
        streams: new Set(),
      };
      this.workspaces.set(id, workspace);
      this.accept(workspace, String(body!.message));
      return json(201, { replica: { id, name: workspace.name, status: 'preparing', source: 'api', created_at: new Date().toISOString() } });
    }
    if (url.pathname === '/v1/replica' && req.method === 'GET') {
      return json(200, { replicas: [...this.workspaces.values()].reverse().map((w) => ({ id: w.id, name: w.name })), total: this.workspaces.size, page: 1, limit: 50, total_pages: 1 });
    }
    const workspace = parts[1] === 'replica' && parts[2] ? this.workspaces.get(parts[2]) : undefined;
    if (!workspace) return json(404, { error: 'Resource not found' });
    const rest = parts.slice(3).join('/');
    if (rest === 'messages' && req.method === 'POST') {
      const messageId = `msg-${++this.sequence}`;
      const chat = workspace.chat;
      this.asleep.delete(workspace.id);
      if (chat.busy) {
        const now = new Date().toISOString();
        chat.queue.push({ id: messageId, message: String(body!.message), queuedAt: now, ...(this.autoSteer ? { steeredAt: now } : {}) });
        this.emit(workspace, 'chat.turn.accepted', { chatId: chat.id, messageId, queued: true, position: chat.queue.length });
        return json(200, { status: this.autoSteer ? 'steered' : 'queued', message_id: messageId, position: chat.queue.length, chat_id: chat.id });
      }
      this.accept(workspace, String(body!.message), messageId);
      return json(200, { status: 'sent', message_id: messageId, position: null, chat_id: chat.id });
    }
    if (rest === `chats/${workspace.chat.id}/interrupt` && req.method === 'POST') {
      if (this.asleep.has(workspace.id)) return json(409, { error: 'Workspace is idle.' });
      const chat = workspace.chat;
      const dropped = chat.queue;
      chat.queue = [];
      const running = chat.interrupt;
      running?.();
      return json(200, { interrupted: Boolean(running), queue: dropped.map((q) => q.message), queueSenderUserIds: dropped.map(() => null), removedMessageIds: dropped.map((q) => q.id) });
    }
    const queue = /^chats\/([^/]+)\/queue(?:\/([^/]+)\/steer)?$/.exec(rest);
    if (queue && queue[1] === workspace.chat.id) {
      // Live, the queue's fields are camel case (2026-12-05), as here.
      const chat = workspace.chat;
      if (!queue[2] && req.method === 'GET') return json(200, { chatId: chat.id, processing: chat.processing, queue: chat.queue });
      if (queue[2] && req.method === 'POST') {
        const entry = chat.queue.find((q) => q.id === queue[2]);
        if (!entry) return json(404, { error: 'Queued message not found' });
        const changed = !entry.steeredAt;
        entry.steeredAt ??= new Date().toISOString();
        return json(200, { success: changed, queue: chat.queue });
      }
    }
    if (rest === 'chats') {
      // As live (2026-09-30): a new workspace also has a "Relay" chat beside the coding agent's.
      return json(200, {
        chats: [
          { id: `relay-${workspace.id}`, provider: 'relay', title: 'Relay', processing: false },
          // …and, live 2026-10-01, one chat per coding agent.
          ...['pi', 'opencode', 'muse', 'cursor', 'codex', 'claude']
            .filter((p) => p !== workspace.codingAgent)
            .map((p) => ({ id: `${p}-${workspace.id}`, provider: p, title: p, processing: false })),
          { id: workspace.chat.id, provider: workspace.codingAgent, title: 'Claude Code', processing: workspace.chat.processing },
        ],
      });
    }
    if (rest === 'history') {
      const all = workspace.chat.history;
      const end = Number(url.searchParams.get('before_cursor') ?? all.length);
      const start = Math.max(0, end - Number(url.searchParams.get('limit') ?? 100));
      return json(200, { events: all.slice(start, end), before_cursor: start > 0 ? String(start) : null, has_more: start > 0 });
    }
    if (rest === 'events') {
      if (this.refuseStreams > 0) {
        this.refuseStreams--;
        return json(409, { error: 'Workspace is not active' });
      }
      if (this.asleep.has(workspace.id)) return json(409, { error: 'Workspace is not active' });
      const early = this.early.get(workspace.id);
      if (early) {
        this.early.delete(workspace.id);
        await this.run(workspace, early);
        if (!this.workspaces.has(workspace.id)) return json(404, { error: 'Resource not found' });
      }
      res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
      res.write(': connected\n\n');
      workspace.streams.add(res);
      req.on('close', () => workspace.streams.delete(res));
      return;
    }
    return json(404, { error: 'Resource not found' });
  }

  /** A message arrives: recorded in the chat's history, then the next turn plays (unless held). */
  private accept(workspace: Workspace, text: string, messageId?: string): void {
    workspace.chat.history.push({ timestamp: new Date().toISOString(), type: 'claude-user', payload: { type: 'user', message: { content: [{ type: 'text', text }] } } });
    const turn = this.nextTurn ?? claudeTurn('Done.');
    this.nextTurn = undefined;
    if (turn.hold) return;
    if (turn.early) {
      this.early.set(workspace.id, turn);
      return;
    }
    workspace.chat.busy = true;
    setTimeout(() => void this.run(workspace, turn, messageId), 30);
  }

  private async run(workspace: Workspace, turn: Turn, messageId = `msg-${++this.sequence}`): Promise<void> {
    // Like the real stream, events go only to streams open when they happen; give the connector a moment to connect.
    for (let i = 0; !turn.early && i < 50 && workspace.streams.size === 0; i++) await new Promise((r) => setTimeout(r, 20));
    const chat = workspace.chat;
    const chatId = chat.id;
    this.turns++;
    chat.busy = chat.processing = true;
    this.emit(workspace, 'chat.turn.accepted', { chatId, messageId, queued: false, position: 0 });
    this.emit(workspace, 'chat.turn.started', { chatId, messageId });
    // The agent answers in Spaces while its turn runs, as a coding agent calls post_message before it ends.
    if (!turn.silent && this.speak) await this.speak(told(chat.history));
    const play = (event: AgentEvent): void => {
      chat.history.push({ timestamp: new Date().toISOString(), ...event });
      this.emit(workspace, 'chat.turn.delta', { chatId, messageId, event });
    };
    // Steered messages join the turn between its events, as Claude Code takes them at a tool call.
    const takeSteered = (): boolean => {
      const steered = chat.queue.filter((q) => q.steeredAt);
      chat.queue = chat.queue.filter((q) => !q.steeredAt);
      for (const q of steered) play({ type: 'claude-user', payload: { type: 'user', message: { content: [{ type: 'text', text: `${q.message}\n\n${STEERED_NOTE}` }] } } });
      return steered.length > 0;
    };
    let interrupted = false;
    const stopped = new Promise<void>((resolve) => (chat.interrupt = () => ((interrupted = true), resolve())));
    let sent = 0;
    for (const [i, event] of turn.events.entries()) {
      if (turn.gate?.at === i) {
        this.paused.add(workspace.id);
        await Promise.race([turn.gate.until, stopped]);
        this.paused.delete(workspace.id);
      }
      if (interrupted) break;
      if (i > 0) takeSteered();
      play(event);
      if (turn.dropAfter !== undefined && ++sent === turn.dropAfter) for (const s of [...workspace.streams]) s.destroy();
      await new Promise((r) => setTimeout(r, 5));
    }
    chat.interrupt = undefined;
    if (interrupted) {
      play({ type: 'claude-user', payload: { type: 'user', message: { content: [{ type: 'text', text: '[Request interrupted by user for tool use]' }] } } });
      chat.busy = chat.processing = false;
      const ends: Array<[string, Record<string, unknown>]> = [
        ['chat.turn.completed', { chatId, isComplete: true, processing: false }],
        ['chat.interrupted', { chatId, interrupted: true, queue: [] }],
      ];
      for (const [type, payload] of this.interruptedFirst ? ends.reverse() : ends) this.emit(workspace, type, payload);
      return;
    }
    // One steered after the last event still joins: the agent answers again, in the same turn (live, 2026-12-05).
    if (takeSteered()) play({ type: 'claude-result', payload: { type: 'result', subtype: 'success', is_error: false } });
    if (turn.prUrls?.length) this.emit(workspace, 'repo.status.changed', { repos: [{ name: 'web', prUrls: turn.prUrls }] });
    chat.busy = chat.processing = false;
    this.emit(workspace, 'chat.turn.completed', { chatId, isComplete: turn.complete !== false, processing: false });
    // A message still queued (never steered) is the chat's next turn.
    const next = chat.queue.shift();
    if (next) this.accept(workspace, next.message, next.id);
    // Replicas's API defaults to deleting a completed workspace (2026-10-26 OpenAPI).
    // Model that default so losing history before Harbor reads it is observable in tests.
    if (workspace.lifecyclePolicy === 'delete_when_done') {
      this.workspaces.delete(workspace.id);
      for (const stream of workspace.streams) stream.end();
    }
  }

  private emit(workspace: Workspace, type: string, payload: Record<string, unknown>): void {
    const frame = `data: ${JSON.stringify({ id: `ev-${++this.sequence}`, ts: new Date().toISOString(), type, payload })}\n\n`;
    for (const s of workspace.streams) s.write(frame);
  }
}

/** Claude Code running a command, then answering. */
export function claudeTurn(answer: string, extra: Partial<Turn> = {}): Turn {
  return {
    events: [
      { type: 'claude-assistant', payload: { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'npm test' } }] } } },
      { type: 'claude-user', payload: { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] } } },
      { type: 'claude-assistant', payload: { type: 'assistant', parent_tool_use_id: null, message: { content: [{ type: 'text', text: answer }] } } },
      { type: 'claude-result', payload: { type: 'result', subtype: 'success', is_error: false } },
    ],
    ...extra,
  };
}

/** Codex running a shell command, then answering. */
export function codexTurn(answer: string): Turn {
  return {
    events: [
      { type: 'response_item', payload: { type: 'function_call', call_id: 'c1', name: 'shell', arguments: JSON.stringify({ command: ['pnpm', 'test'] }) } },
      { type: 'response_item', payload: { type: 'message', role: 'assistant', content: [{ type: 'output_text', text: answer }] } },
    ],
  };
}
