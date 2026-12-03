import { MAX_HOSTING_UPLOAD_BYTES } from '@rowboat/spaces-protocol';

// The Maritime API, as its OpenAPI documents it (https://api.maritime.sh/openapi.json,
// read 2026-10-24) and as measured on 2026-10-26 (the plan's section 11), for
// the Maritime connector (spec §8 Connectors). Only what the connector calls:
// the agent record, wake, detached execution with its retrieval and cancel,
// and files on the agent's volume. The key is an account's `mk_` key, scoped
// to deploy, secrets and manage, or a person's for an agent they already run.
// Maritime's chat API is not used: for the coding templates it is a 30-second
// request with no handle, and for Hermes it runs one session per agent and
// returns an empty reply after two minutes.

export const MARITIME_API = 'https://api.maritime.sh';
const USER_AGENT = 'Rowboat-Harbor/1 (+https://rowboatlabs.com)';

/** A refusal from Maritime, classified by what the connector does about it. */
export class MaritimeError extends Error {
  constructor(
    /** HTTP status; 0 = no response (network, timeout). */
    readonly status: number,
    /** Maritime's stable `code` (`awake_limit_reached`, `wake_transient`, …), when it gave one. */
    readonly code: string | undefined,
    message: string,
    /** Maritime's retry hint, in seconds, when it gave one. */
    readonly retryAfterSeconds?: number,
  ) {
    super(message);
  }
  /** 401: the key is invalid or revoked; 403: it lacks the scope. The owner must act. */
  get rejectsKey(): boolean {
    return this.status === 401 || this.status === 403;
  }
  /** 404: the agent, or the execution, is gone. */
  get gone(): boolean {
    return this.status === 404;
  }
  /** The plan's number of machines are awake (429 `awake_limit_reached`), or a rate limit: wait, then try again. */
  get mustWait(): boolean {
    return this.status === 429;
  }
  /** 409 with Maritime's wording: the agent is in an error state and must be started to recover. */
  get errored(): boolean {
    return this.status === 409 && /error state/i.test(this.message);
  }
  /** `start` on an agent that is awake is refused with "is already running" (seen live 2026-10-26): the agent is up, which is what was asked. */
  get alreadyRunning(): boolean {
    return /already running/i.test(this.message);
  }
  /** Maritime, the host, or the network is having trouble: worth retrying. */
  get transient(): boolean {
    return (
      this.status === 0 ||
      this.status >= 500 ||
      this.code === 'wake_transient' ||
      this.code === 'capacity_unavailable' ||
      this.code === 'guest_command_unavailable' ||
      /could not wake/i.test(this.message)
    );
  }
}

export interface MaritimeAgent {
  id: string;
  name: string;
  /** `hermes`, `custom`, … */
  framework: string;
  /** `claude_code`, `codex`, `hermes`, …, or null for an agent made from an image. */
  templateId: string | null;
  /** The image the agent runs, when the record says: how Rowboat's own Hermes image is told apart (2026-11-11). */
  imageName?: string | null;
  /** `sleeping`, `active`, `deploying`, `error`, `stopped`. */
  status: string;
  /** Maritime's billing tier (`always_on`, …), when the record says. */
  tier?: string;
  /** The machine's size, when the record says (2026-11-04). */
  memMb?: number;
  diskMb?: number;
  vcpus?: number;
}

/** The account's plan and its per-agent size ceilings (`GET /api/v1/account/limits`, read 2026-11-04). */
export interface MaritimeLimits {
  plan?: string;
  billingModel?: string;
  minMemMb?: number;
  maxMemMb?: number;
  maxDiskGb?: number;
}

/** One machine type and its list rate (`GET /api/billing/machine-types`, read 2026-11-04). */
export interface MaritimeMachineType {
  type: string;
  label: string;
  available: boolean;
  centsPerHour?: number;
}

/** One execution (`POST /exec` with `detached`), as submitted, polled and cancelled. */
export interface Execution {
  executionId: string;
  /** `running`, `completed`, `cancelled`, `failed`, `timed_out`, `lost`. */
  status: string;
  exitCode?: number | null;
  stdout?: string;
  stderr?: string;
  reason?: string;
  signal?: string;
}

export interface MaritimeApi {
  agent(agentId: string): Promise<MaritimeAgent>;
  /** Wake or start the agent. A sleeping VM restores from its snapshot in about a second; an awake one is refused with `alreadyRunning`. */
  start(agentId: string): Promise<MaritimeAgent>;
  /** Submit a command. Detached: answers at once with the execution id; the command runs on. Wakes a sleeping agent. */
  exec(agentId: string, command: string[], opts: { detached: boolean; timeoutSeconds: number }): Promise<Execution>;
  /** A retained execution: `running` with no output yet, or its end state with exit code and output. */
  execution(agentId: string, executionId: string): Promise<Execution>;
  cancelExecution(agentId: string, executionId: string): Promise<Execution>;
  /** Upload raw bytes and return the actual in-container path (the platform may map the directory). */
  uploadFile(agentId: string, directory: string, name: string, bytes: Uint8Array): Promise<string>;
  /** Write a UTF-8 text file on the agent's volume, creating or replacing it. Wakes a sleeping agent. */
  writeFile(agentId: string, path: string, content: string): Promise<void>;
  /** Read a file on the agent as text; undefined when there is no such file. */
  downloadFile(agentId: string, path: string): Promise<Uint8Array | undefined>;
  readFile(agentId: string, path: string): Promise<string | undefined>;
  // --- managing a VM (the management area, 2026-10-27): the shapes are Maritime's, passed through lightly ---
  restart(agentId: string): Promise<MaritimeAgent>;
  sleep(agentId: string): Promise<MaritimeAgent>;
  /** Apply environment variables to the running VM without a reboot. */
  reloadEnv(agentId: string): Promise<MaritimeAgent>;
  listEnv(agentId: string): Promise<MaritimeEnvVar[]>;
  createEnv(agentId: string, input: { key: string; value: string; isSecret: boolean }): Promise<MaritimeEnvVar>;
  updateEnv(agentId: string, key: string, input: { value: string; isSecret: boolean }): Promise<MaritimeEnvVar>;
  deleteEnv(agentId: string, key: string): Promise<void>;
  logs(agentId: string, opts: { limit?: number; before?: string; level?: string }): Promise<Array<Record<string, unknown>>>;
  listFiles(agentId: string, path: string): Promise<unknown>;
  mkdir(agentId: string, path: string): Promise<void>;
  moveFile(agentId: string, from: string, to: string): Promise<void>;
  deleteFile(agentId: string, path: string): Promise<void>;
  listSkills(agentId: string): Promise<unknown>;
  searchSkills(agentId: string, q: string, limit?: number): Promise<unknown>;
  installSkill(agentId: string, name: string): Promise<unknown>;
  removeSkill(agentId: string, name: string): Promise<void>;
  listTriggers(agentId: string): Promise<Array<Record<string, unknown>>>;
  createTrigger(agentId: string, input: { type: string; config: Record<string, unknown>; enabled?: boolean }): Promise<Record<string, unknown>>;
  updateTrigger(agentId: string, triggerId: string, input: { config?: Record<string, unknown>; enabled?: boolean }): Promise<Record<string, unknown>>;
  deleteTrigger(agentId: string, triggerId: string): Promise<void>;
  /** Create or update an end user: the record Rowboat names a managed agent by (`/docs/sdk/end-users`). */
  upsertEndUser(externalId: string, input: { displayName?: string; metadata?: Record<string, unknown>; tags?: string[] }): Promise<void>;
  /** The end user's agent, created exactly once: a repeat call returns the one it has. */
  createEndUserAgent(externalId: string, input: CreateAgentInput): Promise<MaritimeAgent>;
  /** Replace the end user's policy (caps and sizing), applied to every agent it owns. */
  setEndUserPolicy(externalId: string, policy: Record<string, number>): Promise<void>;
  /** A short-lived token the end user's own client opens one of its agents with (`POST /api/v1/end-users/{id}/tokens`): `console` opens the terminal socket and `/exec`. */
  mintEndUserToken(externalId: string, input: { agentId: string; scopes: string[]; ttlSeconds: number }): Promise<MaritimeEndUserToken>;
  /** Where the API is, for the sockets that hang off it. */
  readonly base: string;
  /** The LLM cap that applies to the agent and what it spent this period (`/api/agents/{id}/llm-spend-limit`). */
  spendLimit(agentId: string): Promise<MaritimeSpendLimit>;
  /** The agent's own monthly cap, over the end user's: 0 is nothing, null is no cap of its own. */
  setSpendLimit(agentId: string, monthlyLimitCents: number | null): Promise<void>;
  /** Delete the end user with its agents; the platform finishes in the background. 404 counts as done. */
  deleteEndUser(externalId: string): Promise<void>;
  /**
   * What an end user's agents cost over a range (`GET /api/v1/usage`, read 2026-11-04): the machine, metered per
   * second or allocated from a seat plan as `hostingBasis` says, and the model calls the platform's proxy served.
   */
  usage(input: { externalUserId: string; from: string; to: string }): Promise<MaritimeUsage>;
  accountLimits(): Promise<MaritimeLimits>;
  machineTypes(): Promise<MaritimeMachineType[]>;
  /** A new size for the agent (`POST /api/agents/{id}/resize`); it applies on the next restart. */
  resize(agentId: string, input: { memMb: number; diskGb: number }): Promise<void>;
}

export interface MaritimeUsage {
  hostingCostCents: number;
  llmCostCents: number;
  hostingBasis?: string;
}

/** A minted end-user token, as `POST …/tokens` answers; `token` is shown once. */
export interface MaritimeEndUserToken {
  token: string;
  agentId: string;
  scopes: string[];
  expiresAt: string;
}

/** The agent's LLM cap and spend this period, as `GET …/llm-spend-limit` answers. */
export interface MaritimeSpendLimit {
  spentThisMonthCents: number;
  monthlyLimitCents?: number;
  limitReached: boolean;
  periodEnd?: string;
}

/** An environment variable as Maritime lists it; a secret's `value` is whatever Maritime chooses to show, never trusted as the secret. */
export interface MaritimeEnvVar {
  key: string;
  value: string;
  isSecret: boolean;
  warning?: string;
}

export interface CreateAgentInput {
  name: string;
  templateId?: string;
  framework?: string;
  imageName?: string;
  instructions?: string;
  useMaritimeLlm?: boolean;
  /** Whether Maritime should wait for a web UI from the container (its default); false for Rowboat's Hermes image, which has none. */
  hasWebUi?: boolean;
  env?: Array<{ key: string; value: string; secret?: boolean }>;
  /** Seconds idle before Maritime snapshots the VM; its default when unset. */
  idleTtlSeconds?: number;
}

export function maritimeApi(key: string, base = MARITIME_API): MaritimeApi {
  const headers = { authorization: `Bearer ${key}`, 'user-agent': USER_AGENT };

  async function call<T>(path: string, init: { method?: string; body?: unknown; form?: FormData; timeoutMs?: number; text?: boolean; binary?: boolean } = {}): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${base}${path}`, {
        method: init.method ?? 'GET',
        headers: { ...headers, ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}) },
        ...(init.form ? { body: init.form } : init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
        redirect: 'error',
        signal: AbortSignal.timeout(init.timeoutMs ?? 30_000),
      });
    } catch (err) {
      throw new MaritimeError(0, undefined, `Maritime could not be reached: ${(err as Error).message}`);
    }
    if (!res.ok) throw await refusal(res);
    if (init.binary) {
      const reader = res.body?.getReader();
      const chunks: Uint8Array[] = [];
      let size = 0;
      if (reader) try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > MAX_HOSTING_UPLOAD_BYTES) {
            await reader.cancel();
            throw new MaritimeError(413, 'payload_too_large', 'Files must be 100 MB or smaller');
          }
          chunks.push(value);
        }
      } finally { reader.releaseLock(); }
      return Buffer.concat(chunks, size) as T;
    }
    if (init.text) return (await res.text()) as T;
    if (res.status === 204) return undefined as T;
    return (await res.json()) as T;
  }

  const id = encodeURIComponent;
  const shape = (a: Record<string, unknown>): MaritimeAgent => ({
    id: String(a.id),
    name: String(a.name ?? ''),
    framework: String(a.framework ?? ''),
    templateId: typeof a.templateId === 'string' ? a.templateId : null,
    imageName: typeof a.imageName === 'string' ? a.imageName : null,
    status: String(a.status ?? ''),
    ...(typeof a.tier === 'string' ? { tier: a.tier } : {}),
    ...(typeof a.memMb === 'number' ? { memMb: a.memMb } : {}),
    ...(typeof a.diskMb === 'number' ? { diskMb: a.diskMb } : {}),
    ...(typeof a.vcpus === 'number' ? { vcpus: a.vcpus } : {}),
  });
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

  return {
    base,
    async agent(agentId) {
      return shape(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}`));
    },
    async start(agentId) {
      return shape(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/start`, { method: 'POST', timeoutMs: 60_000 }));
    },
    async exec(agentId, command, opts) {
      const body = await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/exec`, {
        method: 'POST',
        body: { command, detached: opts.detached, timeout: opts.timeoutSeconds },
        timeoutMs: opts.detached ? 60_000 : (opts.timeoutSeconds + 30) * 1000,
      });
      // A 200 whose body is only `detail` is Maritime saying it could not deliver the command (seen 2026-10-26: "Could not wake agent").
      if (typeof body.executionId !== 'string') throw new MaritimeError(0, undefined, detailOf(body) ?? 'Maritime accepted the command but named no execution');
      return execution(body);
    },
    async execution(agentId, executionId) {
      return execution(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/exec/${id(executionId)}`));
    },
    async cancelExecution(agentId, executionId) {
      return execution(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/exec/${id(executionId)}`, { method: 'DELETE' }));
    },
    async uploadFile(agentId, directory, name, bytes) {
      const form = new FormData();
      form.set('dest_dir', directory);
      form.set('file', new Blob([new Uint8Array(bytes)], { type: 'application/octet-stream' }), name);
      const result = await call<{ path: string }>(`/api/agents/${id(agentId)}/files/upload`, { method: 'POST', form, timeoutMs: 120_000 });
      if (typeof result.path !== 'string' || !result.path.startsWith('/') || result.path.includes('\0')) throw new MaritimeError(502, undefined, 'Maritime did not return the uploaded file path');
      return result.path;
    },
    async writeFile(agentId, path, content) {
      await call<unknown>(`/api/agents/${id(agentId)}/files/write`, { method: 'PUT', body: { path, content }, timeoutMs: 60_000 });
    },
    async downloadFile(agentId, path) {
      try {
        return await call<Uint8Array>(`/api/agents/${id(agentId)}/files/download?path=${id(path)}`, { binary: true, timeoutMs: 120_000 });
      } catch (err) {
        if (err instanceof MaritimeError && err.gone) return undefined;
        throw err;
      }
    },
    async readFile(agentId, path) {
      try {
        return await call<string>(`/api/agents/${id(agentId)}/files/download?path=${id(path)}`, { text: true, timeoutMs: 60_000 });
      } catch (err) {
        if (err instanceof MaritimeError && err.gone) return undefined;
        throw err;
      }
    },
    async restart(agentId) {
      return shape(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/restart`, { method: 'POST', timeoutMs: 120_000 }));
    },
    async sleep(agentId) {
      return shape(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/sleep`, { method: 'POST', timeoutMs: 60_000 }));
    },
    async reloadEnv(agentId) {
      return shape(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/reload-env`, { method: 'POST', timeoutMs: 60_000 }));
    },
    async listEnv(agentId) {
      const rows = await call<unknown>(`/api/agents/${id(agentId)}/env`);
      return (Array.isArray(rows) ? rows : []).map(envVar);
    },
    async createEnv(agentId, input) {
      return envVar(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/env`, { method: 'POST', body: input }));
    },
    async updateEnv(agentId, key, input) {
      return envVar(await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/env/${id(key)}`, { method: 'PUT', body: input }));
    },
    async deleteEnv(agentId, key) {
      await call<unknown>(`/api/agents/${id(agentId)}/env/${id(key)}`, { method: 'DELETE' });
    },
    async logs(agentId, opts) {
      const q = new URLSearchParams();
      if (opts.limit !== undefined) q.set('limit', String(opts.limit));
      if (opts.before !== undefined) q.set('before', opts.before);
      if (opts.level !== undefined) q.set('level', opts.level);
      const rows = await call<unknown>(`/api/agents/${id(agentId)}/logs${q.size ? `?${q}` : ''}`);
      return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
    },
    async listFiles(agentId, path) {
      return call<unknown>(`/api/agents/${id(agentId)}/files/list?path=${id(path)}`, { timeoutMs: 60_000 });
    },
    async mkdir(agentId, path) {
      await call<unknown>(`/api/agents/${id(agentId)}/files/mkdir`, { method: 'POST', body: { path }, timeoutMs: 60_000 });
    },
    async moveFile(agentId, from, to) {
      await call<unknown>(`/api/agents/${id(agentId)}/files/move`, { method: 'POST', body: { from, to, source: from, destination: to }, timeoutMs: 60_000 });
    },
    async deleteFile(agentId, path) {
      await call<unknown>(`/api/agents/${id(agentId)}/files/delete?path=${id(path)}`, { method: 'DELETE', timeoutMs: 60_000 });
    },
    async listSkills(agentId) {
      return call<unknown>(`/api/agents/${id(agentId)}/skills`, { timeoutMs: 60_000 });
    },
    async searchSkills(agentId, q, limit = 20) {
      return call<unknown>(`/api/agents/${id(agentId)}/skills/search?q=${id(q)}&limit=${limit}`, { timeoutMs: 60_000 });
    },
    async installSkill(agentId, name) {
      return call<unknown>(`/api/agents/${id(agentId)}/skills/install`, { method: 'POST', body: { name, slug: name }, timeoutMs: 120_000 });
    },
    async removeSkill(agentId, name) {
      await call<unknown>(`/api/agents/${id(agentId)}/skills/${id(name)}`, { method: 'DELETE', timeoutMs: 60_000 });
    },
    async listTriggers(agentId) {
      const rows = await call<unknown>(`/api/agents/${id(agentId)}/triggers`);
      return Array.isArray(rows) ? (rows as Array<Record<string, unknown>>) : [];
    },
    async createTrigger(agentId, input) {
      return call<Record<string, unknown>>(`/api/agents/${id(agentId)}/triggers`, { method: 'POST', body: input });
    },
    async updateTrigger(agentId, triggerId, input) {
      return call<Record<string, unknown>>(`/api/agents/${id(agentId)}/triggers/${id(triggerId)}`, { method: 'PUT', body: input });
    },
    async deleteTrigger(agentId, triggerId) {
      await call<unknown>(`/api/agents/${id(agentId)}/triggers/${id(triggerId)}`, { method: 'DELETE' });
    },
    async upsertEndUser(externalId, input) {
      await call<unknown>(`/api/v1/end-users/${id(externalId)}`, {
        method: 'PUT',
        body: {
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          ...(input.metadata !== undefined ? { metadata: input.metadata } : {}),
          ...(input.tags !== undefined ? { tags: input.tags } : {}),
        },
      });
    },
    async createEndUserAgent(externalId, input) {
      const body = await call<Record<string, unknown>>(`/api/v1/end-users/${id(externalId)}/agents`, {
        method: 'POST',
        timeoutMs: 120_000,
        body: {
          name: input.name,
          ...(input.templateId !== undefined ? { templateId: input.templateId } : {}),
          ...(input.framework !== undefined ? { framework: input.framework } : {}),
          ...(input.imageName !== undefined ? { imageName: input.imageName } : {}),
          ...(input.instructions !== undefined ? { instructions: input.instructions } : {}),
          ...(input.useMaritimeLlm !== undefined ? { useMaritimeLlm: input.useMaritimeLlm } : {}),
          ...(input.hasWebUi !== undefined ? { hasWebUi: input.hasWebUi } : {}),
          ...(input.idleTtlSeconds !== undefined ? { idleTtlSeconds: input.idleTtlSeconds } : {}),
          ...(input.env && input.env.length > 0 ? { initialEnvVars: input.env.map((e) => ({ key: e.key, value: e.value, isSecret: e.secret ?? true })) } : {}),
        },
      });
      return shape(body);
    },
    async setEndUserPolicy(externalId, policy) {
      await call<unknown>(`/api/v1/end-users/${id(externalId)}/policy`, { method: 'PUT', body: { policy } });
    },
    async mintEndUserToken(externalId, input) {
      const body = await call<Record<string, unknown>>(`/api/v1/end-users/${id(externalId)}/tokens`, {
        method: 'POST',
        body: { agentId: input.agentId, scopes: input.scopes, ttlSeconds: input.ttlSeconds },
      });
      if (typeof body.token !== 'string' || typeof body.expiresAt !== 'string') throw new MaritimeError(0, undefined, detailOf(body) ?? 'Maritime minted no token');
      return { token: body.token, agentId: String(body.agentId ?? input.agentId), scopes: Array.isArray(body.scopes) ? body.scopes.map(String) : input.scopes, expiresAt: body.expiresAt };
    },
    async spendLimit(agentId) {
      const body = await call<Record<string, unknown>>(`/api/agents/${id(agentId)}/llm-spend-limit`);
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);
      return {
        spentThisMonthCents: num(body.spentThisMonthCents) ?? 0,
        ...(num(body.monthlyLimitCents) !== undefined ? { monthlyLimitCents: num(body.monthlyLimitCents)! } : {}),
        limitReached: body.limitReached === true,
        ...(typeof body.periodEnd === 'string' ? { periodEnd: body.periodEnd } : {}),
      };
    },
    async setSpendLimit(agentId, monthlyLimitCents) {
      await call<unknown>(`/api/agents/${id(agentId)}/llm-spend-limit`, { method: 'PUT', body: { monthlyLimitCents } });
    },
    async accountLimits() {
      const b = await call<Record<string, unknown>>('/api/v1/account/limits');
      return {
        ...(typeof b.plan === 'string' ? { plan: b.plan } : {}),
        ...(typeof b.billingModel === 'string' ? { billingModel: b.billingModel } : {}),
        ...(num(b.minMemMb) !== undefined ? { minMemMb: num(b.minMemMb)! } : {}),
        ...(num(b.maxMemMb) !== undefined ? { maxMemMb: num(b.maxMemMb)! } : {}),
        ...(num(b.maxDiskGb) !== undefined ? { maxDiskGb: num(b.maxDiskGb)! } : {}),
      };
    },
    async machineTypes() {
      const rows = await call<unknown>('/api/billing/machine-types');
      return (Array.isArray(rows) ? rows : []).flatMap((r: Record<string, unknown>) =>
        typeof r?.type === 'string'
          ? [{ type: r.type, label: String(r.label ?? r.type), available: r.available !== false, ...(num(r.centsPerHour) !== undefined ? { centsPerHour: num(r.centsPerHour)! } : {}) }]
          : [],
      );
    },
    async resize(agentId, input) {
      await call<unknown>(`/api/agents/${id(agentId)}/resize`, { method: 'POST', body: { mem_mb: input.memMb, disk_gb: input.diskGb } });
    },
    async usage(input) {
      const q = new URLSearchParams({ from: input.from, to: input.to, externalUserId: input.externalUserId });
      const body = await call<Record<string, unknown>>(`/api/v1/usage?${q.toString()}`);
      const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
      return {
        hostingCostCents: num(body.hostingCostCents),
        llmCostCents: num(body.llmCostCents),
        ...(typeof body.hostingBasis === 'string' ? { hostingBasis: body.hostingBasis } : {}),
      };
    },
    async deleteEndUser(externalId) {
      try {
        await call<unknown>(`/api/v1/end-users/${id(externalId)}`, { method: 'DELETE' });
      } catch (err) {
        if (err instanceof MaritimeError && err.gone) return;
        throw err;
      }
    },
  };
}

function envVar(body: Record<string, unknown>): MaritimeEnvVar {
  return {
    key: String(body.key ?? ''),
    value: typeof body.value === 'string' ? body.value : '',
    isSecret: body.isSecret === true,
    ...(typeof body.warning === 'string' && body.warning ? { warning: body.warning } : {}),
  };
}

function execution(body: Record<string, unknown>): Execution {
  return {
    executionId: String(body.executionId),
    status: String(body.status ?? ''),
    ...(typeof body.exitCode === 'number' || body.exitCode === null ? { exitCode: body.exitCode as number | null } : {}),
    ...(typeof body.stdout === 'string' ? { stdout: body.stdout } : {}),
    ...(typeof body.stderr === 'string' ? { stderr: body.stderr } : {}),
    ...(typeof body.reason === 'string' ? { reason: body.reason } : {}),
    ...(typeof body.signal === 'string' ? { signal: body.signal } : {}),
  };
}

/** Maritime's error bodies: `{detail: "…"}`, `{detail: {code, …}}`, or `{error, code}`; a retry hint beside them. */
function detailOf(body: Record<string, unknown>): string | undefined {
  const detail = body.detail;
  if (typeof detail === 'string') return detail;
  if (detail && typeof detail === 'object') {
    const d = detail as Record<string, unknown>;
    const text = [d.message, d.detail, d.error, d.code].find((v) => typeof v === 'string' && v.length > 0);
    return typeof text === 'string' ? text : JSON.stringify(detail).slice(0, 300);
  }
  const text = [body.error, body.message].find((v) => typeof v === 'string' && v.length > 0);
  return typeof text === 'string' ? text : undefined;
}

function codeOf(body: Record<string, unknown>): string | undefined {
  const detail = body.detail;
  const code = detail && typeof detail === 'object' ? (detail as Record<string, unknown>).code : body.code;
  return typeof code === 'string' ? code : undefined;
}

async function refusal(res: Response): Promise<MaritimeError> {
  let body: Record<string, unknown> = {};
  try {
    body = (await res.json()) as Record<string, unknown>;
  } catch {
    // no JSON body: the status is the message
  }
  const retry = Number(res.headers.get('retry-after') ?? (typeof body.retryAfterSeconds === 'number' ? body.retryAfterSeconds : NaN));
  return new MaritimeError(res.status, codeOf(body), detailOf(body) ?? `Maritime answered ${res.status}`, Number.isFinite(retry) ? retry : undefined);
}
