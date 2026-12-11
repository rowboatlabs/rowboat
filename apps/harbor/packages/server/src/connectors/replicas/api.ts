import type { AgentEvent } from '../common/agent-events.js';

// The Replicas API, as its OpenAPI documents it (https://docs.replicas.dev/openapi.json,
// "Replica API 2.0.0", read 2026-09-30; the chat queue, steer and interrupt,
// 2026-12-05), for the Replicas connector (spec §8 Connectors). Only what the
// connector calls. The key is an organization bearer key; creation pins the
// dated API version so it returns at once with a `preparing` workspace instead
// of blocking until it boots.

export const REPLICAS_API = 'https://api.replicas.dev';
const API_VERSION = '2026-05-17';

/** A refusal from Replicas, classified by what the connector does about it. */
export class ReplicasError extends Error {
  constructor(
    /** HTTP status; 0 = no response (network, timeout). */
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
  /** 401: the key is invalid or revoked; 402: the trial or the minutes ran out. The owner must act. */
  get rejectsKey(): boolean {
    return this.status === 401 || this.status === 402;
  }
  /** 429 on create: the org's 100 active API workspaces. */
  get atCapacity(): boolean {
    return this.status === 429;
  }
  /** 404: the workspace is gone (Replicas deletes idle ones after 30 days). */
  get gone(): boolean {
    return this.status === 404;
  }
  /** Replicas or the network is having trouble: worth retrying. */
  get transient(): boolean {
    return this.status === 0 || this.status >= 500;
  }
}

export interface ReplicasEnvironment {
  id: string;
  name: string;
}

/** An image for the coding agent: a URL Replicas fetches, or the bytes. */
export type ReplicasImage =
  | { type: 'image'; source: { type: 'url'; url: string } }
  | { type: 'image'; source: { type: 'base64'; media_type: 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp'; data: string } };

export type { AgentEvent };

/** Replicas's `coding_agent` for each kind it runs. */
export const CODING_AGENTS: Record<string, string> = {
  'claude-code': 'claude',
  codex: 'codex',
  cursor: 'cursor',
  opencode: 'opencode',
  pi: 'pi',
  'muse-code': 'muse',
};

/** One event from a workspace's stream (EngineEvent): `type` discriminates `payload`. */
export interface EngineEvent {
  id?: string;
  ts?: string;
  type: string;
  payload?: Record<string, unknown>;
}

export interface ReplicasChat {
  id: string;
  provider?: string;
  processing?: boolean;
}

/** A message in a chat's queue. `steered`: Replicas is adding it to the running turn rather than holding it for the next. */
export interface ReplicasQueued {
  id: string;
  message: string;
  steered: boolean;
}

/** Replicas's `thinking_level` values (its OpenAPI, read 2026-10-08). */
export const THINKING_LEVELS = ['low', 'medium', 'high', 'xhigh', 'max', 'ultra', 'ultracode'] as const;

export interface ReplicasApi {
  environments(): Promise<ReplicasEnvironment[]>;
  /** The Replicas organization this key belongs to, read off its environments (each carries `organization_id`); undefined when it has none. */
  organization(): Promise<string | undefined>;
  /** A coding agent's models on the account's inference provider, and its default (null: one must be picked). */
  models(codingAgent: string): Promise<{ models: Array<{ id: string; name: string }>; defaultModel: string | null }>;
  create(input: {
    name: string;
    environmentId: string;
    codingAgent: string;
    message: string;
    planMode: boolean;
    model?: string;
    thinkingLevel?: string;
    images: ReplicasImage[];
  }): Promise<{ id: string }>;
  /**
   * `status` is `sent` (a turn starts), `queued` (behind the running turn), `waking`, or `steered`: added to
   * the running turn. Replicas answers `steered` to any message sent while its turn runs (live 2026-12-05),
   * though the OpenAPI lists only the other three.
   */
  send(
    workspaceId: string,
    input: { chatId?: string; message: string; planMode?: boolean; model?: string; thinkingLevel?: string; images: ReplicasImage[] },
  ): Promise<{ status: string; messageId: string | null; chatId: string | null }>;
  /** Add a queued message to the chat's running turn: true when it is in that turn (now, or already). */
  steer(workspaceId: string, chatId: string, messageId: string): Promise<boolean>;
  /** The messages waiting in a chat's queue, steered into the running turn or behind it. */
  queue(workspaceId: string, chatId: string): Promise<ReplicasQueued[]>;
  /** Stop the chat's running turn, dropping what waits in its queue (steered or not): false when nothing was running. */
  interrupt(workspaceId: string, chatId: string): Promise<boolean>;
  /** Workspaces this key created through the API, newest first. */
  recent(limit: number): Promise<Array<{ id: string; name: string }>>;
  chats(workspaceId: string): Promise<ReplicasChat[]>;
  /** A page of a chat's history, oldest event first: its newest `limit`, or those before `cursor`. `before` is the cursor of the page before it, null at the start. */
  history(workspaceId: string, chatId: string, limit: number, cursor?: string): Promise<{ events: AgentEvent[]; before: string | null }>;
  /** The workspace's event stream until `signal` aborts or the stream ends. */
  events(workspaceId: string, signal: AbortSignal): AsyncGenerator<EngineEvent>;
}

export function replicasApi(key: string, base = REPLICAS_API): ReplicasApi {
  const headers = { authorization: `Bearer ${key}`, 'x-replicas-api-version': API_VERSION };

  async function call<T>(path: string, init: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: { ...headers, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
      });
    } catch (err) {
      throw new ReplicasError(0, `Replicas could not be reached: ${(err as Error).message}`);
    }
    if (!res.ok) throw new ReplicasError(res.status, await errorText(res));
    return (await res.json()) as T;
  }

  return {
    async environments() {
      // "Global" (is_global) is the layer merged under every environment, not one to work in.
      const body = await call<{ environments?: Array<{ id: string; name: string; is_global?: boolean }> }>('/v1/environments');
      return (body.environments ?? []).filter((e) => e.is_global !== true).map(({ id, name }) => ({ id, name }));
    },
    async organization() {
      // The Global layer counts here: every key's org has one, even before its first environment.
      const body = await call<{ environments?: Array<{ organization_id?: string }> }>('/v1/environments');
      return body.environments?.find((e) => typeof e.organization_id === 'string')?.organization_id;
    },
    async models(codingAgent) {
      const body = await call<{ models?: Array<{ id: string; displayName?: string }>; defaultModel?: string | null }>(
        `/v1/agents/${encodeURIComponent(codingAgent)}/models?limit=100`,
      );
      return { models: (body.models ?? []).map((m) => ({ id: m.id, name: m.displayName || m.id })), defaultModel: body.defaultModel ?? null };
    },
    async create(input) {
      const body = await call<{ replica: { id: string } }>('/v1/replica', {
        method: 'POST',
        body: {
          name: input.name,
          environment_id: input.environmentId,
          coding_agent: input.codingAgent,
          // Keep thread history and follow-ups: the API now defaults to delete_when_done (2026-10-26 OpenAPI).
          lifecycle_policy: 'default',
          message: input.message,
          plan_mode: input.planMode,
          ...(input.model ? { model: input.model } : {}),
          ...(input.thinkingLevel ? { thinking_level: input.thinkingLevel } : {}),
          ...(input.images.length > 0 ? { images: input.images } : {}),
        },
      });
      return { id: body.replica.id };
    },
    async send(workspaceId, input) {
      const body = await call<{ status?: string; message_id: string | null; chat_id: string | null }>(`/v1/replica/${encodeURIComponent(workspaceId)}/messages`, {
        method: 'POST',
        body: {
          message: input.message,
          ...(input.planMode !== undefined ? { plan_mode: input.planMode } : {}),
          ...(input.model ? { model: input.model } : {}),
          ...(input.thinkingLevel ? { thinking_level: input.thinkingLevel } : {}),
          ...(input.chatId ? { chat_id: input.chatId } : {}),
          ...(input.images.length > 0 ? { images: input.images } : {}),
        },
      });
      return { status: body.status ?? 'sent', messageId: body.message_id ?? null, chatId: body.chat_id ?? null };
    },
    async steer(workspaceId, chatId, messageId) {
      const body = await call<{ success?: boolean; queue?: QueuedWire[] }>(
        `/v1/replica/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(chatId)}/queue/${encodeURIComponent(messageId)}/steer`,
        { method: 'POST' },
      );
      // `success` is false for one already steered (live 2026-12-05): it is in the turn all the same.
      return body.success === true || (body.queue ?? []).some((q) => q.id === messageId && steeredAt(q));
    },
    async queue(workspaceId, chatId) {
      const body = await call<{ queue?: QueuedWire[] }>(`/v1/replica/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(chatId)}/queue`);
      return (body.queue ?? []).map((q) => ({ id: q.id, message: q.message ?? '', steered: steeredAt(q) }));
    },
    async interrupt(workspaceId, chatId) {
      const body = await call<{ interrupted?: boolean }>(`/v1/replica/${encodeURIComponent(workspaceId)}/chats/${encodeURIComponent(chatId)}/interrupt`, { method: 'POST' });
      return body.interrupted === true;
    },
    async recent(limit) {
      const body = await call<{ replicas?: Array<{ id: string; name: string }> }>(`/v1/replica?source=api&limit=${limit}`);
      return (body.replicas ?? []).map(({ id, name }) => ({ id, name }));
    },
    async chats(workspaceId) {
      const body = await call<{ chats?: ReplicasChat[] }>(`/v1/replica/${encodeURIComponent(workspaceId)}/chats`);
      return body.chats ?? [];
    },
    async history(workspaceId, chatId, limit, cursor) {
      // The OpenAPI spells the cursor in snake case, where the live API has used camel case for the queue (below): take either.
      const body = await call<{ events?: AgentEvent[]; before_cursor?: string | null; beforeCursor?: string | null }>(
        `/v1/replica/${encodeURIComponent(workspaceId)}/history?chat_id=${encodeURIComponent(chatId)}&limit=${limit}${cursor ? `&before_cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      return { events: body.events ?? [], before: body.before_cursor ?? body.beforeCursor ?? null };
    },
    async *events(workspaceId, signal) {
      let res: Response;
      try {
        res = await fetch(`${base}/v1/replica/${encodeURIComponent(workspaceId)}/events`, {
          headers: { ...headers, accept: 'text/event-stream' },
          redirect: 'error',
          signal,
        });
      } catch (err) {
        if (signal.aborted) return;
        throw new ReplicasError(0, `Replicas's event stream could not be reached: ${(err as Error).message}`);
      }
      if (!res.ok || !res.body) throw new ReplicasError(res.status, await errorText(res));
      yield* parseServerSentEvents(res.body, signal);
    },
  };
}

/** A queued message as Replicas sends it: the OpenAPI spells its fields in snake case, the live API in camel case (2026-12-05). */
interface QueuedWire {
  id: string;
  message?: string;
  steeredAt?: string | null;
  steered_at?: string | null;
}
const steeredAt = (q: QueuedWire): boolean => Boolean(q.steeredAt ?? q.steered_at);

/** `data: <JSON>\n\n` frames (a 15-second ping keeps the stream open; comments and other fields are skipped). */
export async function* parseServerSentEvents(body: ReadableStream<Uint8Array>, signal: AbortSignal): AsyncGenerator<EngineEvent> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  // Ends a read in progress. Fetch's own link from the signal to the body can be garbage collected, leaving the
  // read waiting for whatever Replicas sends next (2026-12-10).
  const onAbort = (): void => void reader.cancel().catch(() => {});
  signal.addEventListener('abort', onAbort, { once: true });
  let buffer = '';
  try {
    while (!signal.aborted) {
      const { value, done } = await reader.read();
      if (done) return;
      buffer += decoder.decode(value, { stream: true });
      let end: number;
      while ((end = buffer.indexOf('\n\n')) >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        const data = frame
          .split('\n')
          .filter((line) => line.startsWith('data:'))
          .map((line) => line.slice(5).trimStart())
          .join('\n');
        if (!data) continue;
        try {
          const event = JSON.parse(data) as EngineEvent;
          if (event && typeof event.type === 'string') yield event;
        } catch {
          // Not JSON (a ping or a malformed frame): skip it.
        }
      }
    }
  } catch (err) {
    if (signal.aborted) return;
    throw new ReplicasError(0, `Replicas's event stream broke: ${(err as Error).message}`);
  } finally {
    signal.removeEventListener('abort', onAbort);
    reader.releaseLock();
  }
}

async function errorText(res: Response): Promise<string> {
  try {
    const body = (await res.json()) as { error?: string; details?: string | null };
    return [body.error, body.details].filter(Boolean).join(': ') || `Replicas answered ${res.status}`;
  } catch {
    return `Replicas answered ${res.status}`;
  }
}
