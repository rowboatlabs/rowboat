import type { HostingEnvVar, HostingFileEntry, HostingLogLine, HostingSkill, HostingTrigger } from '@rowboat/spaces-protocol';
import { PlatformRefusal, type HostingOps, type HostingProvider, type ProvisionInput } from '../../core/hosting.js';
import { MARITIME_API, MaritimeError, maritimeApi, type CreateAgentInput, type Execution, type MaritimeApi } from './api.js';

// Managed Maritime agents (spec §8 Maritime, 2026-10-26): Rowboat's own
// account creates and owns the VM, so the app can offer "Create an agent"
// without a key from the person. Each Rowboat agent is one Maritime end user
// (`/docs/sdk/end-users`), named by a key Rowboat mints, so the end user's
// agent is created exactly once however often the call is repeated, the LLM
// cap applies per agent, and deleting the end user takes the agent with it.
// What each kind needs on Maritime is what was measured on 2026-10-26 (the
// plan's section 11): Hermes from Rowboat's own image as a Maritime "custom"
// container (2026-11-11, see runtimes.ts), the coding agents from Maritime's
// templates, Claude Code with the person's Anthropic key as the template requires.

import { HERMES_IMAGE } from './runtimes.js';

export { HERMES_IMAGE };

/** Where each provider's key goes and where its API is, for a runtime the platform had pointed at its own proxy. */
export const LLM_SETUP: Record<'openai' | 'anthropic' | 'openrouter', { keyVar: string; baseUrl: string }> = {
  openai: { keyVar: 'OPENAI_API_KEY', baseUrl: 'https://api.openai.com/v1' },
  anthropic: { keyVar: 'ANTHROPIC_API_KEY', baseUrl: 'https://api.anthropic.com' },
  openrouter: { keyVar: 'OPENROUTER_API_KEY', baseUrl: 'https://openrouter.ai/api/v1' },
};

// Machine sizes (2026-11-04): the range and the rate are Maritime's, read live (account limits,
// machine types). Two facts are only in its billing docs (maritime.sh/docs/billing, read
// 2026-11-04), not its API: an agent box's memory is billed in 2 GB blocks, rounded up, and its
// rate is per block; a month is 730 hours. They shape the options and the estimate only. What
// an owner pays is the platform's own per-agent cost (core/hosting.ts settle).
const MEM_BLOCK_MB = 2048;
const HOURS_PER_MONTH = 730;
const AGENT_BOX = 'persistent_sandbox';

/** What takes the platform's proxy token's place when the owner's key is for another provider, or the owner signed in to a plan: a value the proxy refuses. */
export const PROXY_TOKEN_DUD = 'disabled-by-rowboat-owner-key';

// Codex's sign-in (2026-10-30), kept by the template under /data/.codex: Codex's own word on whether one is there, and
// the two lines in the template's config that would send a signed-in Codex to the platform's proxy anyway, or ask the
// ChatGPT backend for a model it does not serve (seen 2026-10-30: "The 'gpt-5.5' model is not supported when using
// Codex with a ChatGPT account"). The template writes the provider line when no sign-in was there at boot and leaves
// it out when one was (its server.js, read 2026-10-30), so dropping it is what the template's next boot would do; the
// model line goes with it, so Codex falls to its own default for the account. The marker on the first line stays.
const CODEX_SIGN_IN_STATUS = 'CODEX_HOME=/data/.codex codex login status 2>&1';
const CODEX_SIGNED_IN = /Logged in using ChatGPT/;
const CODEX_CONFIG_OWN_PROVIDER = `f=/data/.codex/config.toml; if [ -f "$f" ] && head -n 1 "$f" | grep -q 'managed-by: maritime'; then sed -i '/^model_provider = /d; /^model = /d' "$f"; fi; true`;
const CODEX_SIGN_OUT = 'CODEX_HOME=/data/.codex codex logout 2>&1; true';
// One-click sign-in (2026-12-05): Codex's device login run on the VM, detached, its output in a file Harbor reads for
// the page and the code. A login already waiting is ended first, so pressing the button again starts afresh. The
// pattern is anchored at the end of the command line (2026-12-22): this script's own shell has `codex login
// --device-auth` in its command line too, followed by the redirect, and an unanchored pattern had pkill kill that shell
// before Codex ever ran (an empty log, "Codex did not give a sign-in code"). Codex's device codes last fifteen
// minutes, and so does the execution.
export const CODEX_LOGIN_LOG = '/data/rowboat/codex-login.log';
const DEVICE_SIGN_IN_S = 15 * 60;
export const CODEX_DEVICE_LOGIN = `mkdir -p /data/rowboat; pkill -f 'codex login --device-auth$' 2>/dev/null; : > ${CODEX_LOGIN_LOG}; CODEX_HOME=/data/.codex codex login --device-auth > ${CODEX_LOGIN_LOG} 2>&1`;
// Hermes's own ChatGPT sign-in (2026-12-22): its `openai-codex` provider, signed in by Hermes's device login
// (hermes_cli/auth_codex.py in Hermes 0.22.5), the same page and code as Codex's. Run as the hermes user with the
// gateway's home, so the auth store is the one the gateway reads; `-u` so the code reaches the log while the login
// waits. The marker ends Python's command line and only Python's, as the pattern above is anchored for Codex.
export const HERMES_LOGIN_LOG = '/data/rowboat/hermes-chatgpt-login.log';
const HERMES_LOGIN_MARK = 'rowboat-hermes-chatgpt-login';
const AS_HERMES = 'if [ "$(id -u)" = 0 ] && [ -x /command/s6-setuidgid ]; then run() { /command/s6-setuidgid hermes env HOME=/data HERMES_HOME=/data PATH="/opt/hermes/bin:/opt/hermes/.venv/bin:$PATH" "$@"; }; else run() { env HOME=/data HERMES_HOME=/data PATH="/opt/hermes/bin:/opt/hermes/.venv/bin:$PATH" "$@"; }; fi';
const HERMES_LOGIN_PY = `from hermes_cli.auth import _codex_device_code_login, _save_codex_tokens; c = _codex_device_code_login(); _save_codex_tokens(c["tokens"], c.get("last_refresh")); print("Login successful!")  # ${HERMES_LOGIN_MARK}`;
export const HERMES_DEVICE_LOGIN = `${AS_HERMES}; mkdir -p /data/rowboat; pkill -f '${HERMES_LOGIN_MARK}$' 2>/dev/null; : > ${HERMES_LOGIN_LOG}; run python -u -c '${HERMES_LOGIN_PY}' > ${HERMES_LOGIN_LOG} 2>&1`;
const HERMES_SIGN_IN_STATUS = `${AS_HERMES}; run hermes auth status openai-codex 2>&1`;
const HERMES_SIGNED_IN = /^openai-codex: logged in/m;
const HERMES_SIGN_OUT = `${AS_HERMES}; run hermes auth logout openai-codex 2>&1; true`;
/** The first image whose boot configuration knows a ChatGPT sign-in (managed.py, 2026-12-22). */
const HERMES_SIGN_IN_SINCE = [0, 22, 5, 9];
/** Whether a Hermes VM's image can run on a ChatGPT sign-in: Maritime does not move a VM to a newer image. */
export function hermesImageSignsIn(imageName: string | null | undefined): boolean {
  const tag = imageName?.split(':').at(-1);
  if (!tag || !/^\d+(\.\d+)*(-\d+)?$/.test(tag)) return false;
  const parts = tag.split(/[.-]/).map(Number);
  for (let i = 0; i < HERMES_SIGN_IN_SINCE.length; i++) {
    const a = parts[i] ?? 0;
    const b = HERMES_SIGN_IN_SINCE[i]!;
    if (a !== b) return a > b;
  }
  return true;
}
/** What an older Hermes says when asked to sign in. */
export const HERMES_IMAGE_TOO_OLD = 'This Hermes was created before ChatGPT sign-in; create a new Hermes to sign in with ChatGPT, or add an API key';

/** How long Harbor waits for Codex to print its code, and how often it looks. */
const DEVICE_CODE_WAIT_MS = 30_000;
const DEVICE_CODE_POLL_MS = 1_000;

/** The page and one-time code in Codex's device-login output, its colours stripped; nothing until both are there. */
export function readDeviceSignIn(output: string): { url: string; code: string } | undefined {
  // eslint-disable-next-line no-control-regex
  const text = output.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '');
  const url = text.match(/https:\/\/[^\s)\]>"']+/)?.[0]?.replace(/[.,;:]+$/, '');
  const code = text.match(/\b[A-Z0-9]{4,}-[A-Z0-9]{4,}\b/)?.[0];
  return url && code ? { url, code } : undefined;
}

/** A sign-in command is a process on the VM, not a model call: seconds, more when the VM has to wake first. */
const SIGN_IN_TIMEOUT_S = 60;

export interface MaritimeProvisionerOptions {
  /** Rowboat's `mk_` key for its Maritime account: deploy, secrets and manage scopes. */
  apiKey: string;
  base?: string;
  /** The monthly AI spend each managed agent may draw from Rowboat's credits, in cents; none = no cap set. */
  llmCapCents?: number;
  /** Seconds a VM stays awake after its last activity before Maritime snapshots it; none = Maritime's default. */
  idleSeconds?: number;
}

/** A Maritime refusal, as the rules want it: its sentence, and whether the thing is gone. */
async function refusing<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (err) {
    if (err instanceof MaritimeError) throw new PlatformRefusal(err.message, err.gone);
    throw err;
  }
}

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.length > 0 ? v : undefined);
const num = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) ? v : undefined);

/** Maritime's execution record as the page shows it. */
function shapeExecution(e: Execution) {
  return {
    id: e.executionId,
    status: e.status,
    ...(e.exitCode !== undefined ? { exitCode: e.exitCode } : {}),
    ...(e.stdout !== undefined ? { stdout: e.stdout } : {}),
    ...(e.stderr !== undefined ? { stderr: e.stderr } : {}),
  };
}

/** Maritime's file listing, whose shape its OpenAPI leaves open: a list, or an object holding one, of entries with a name and a type. */
export function shapeFiles(body: unknown, dir: string): HostingFileEntry[] {
  const rows: unknown[] = Array.isArray(body)
    ? body
    : body && typeof body === 'object'
      ? ((['entries', 'files', 'items', 'children'].map((k) => (body as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] | undefined) ?? [])
      : [];
  const base = dir.endsWith('/') ? dir : `${dir}/`;
  return rows.flatMap((r) => {
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    const path = str(o.path) ?? (str(o.name) ? `${base}${o.name}` : undefined);
    if (!path) return [];
    const name = str(o.name) ?? path.split('/').filter(Boolean).at(-1) ?? path;
    const type = str(o.type) ?? str(o.kind) ?? (o.isDirectory === true || o.is_dir === true || o.isDir === true ? 'dir' : o.isDirectory === false || o.is_dir === false || o.isDir === false ? 'file' : undefined);
    const kind: HostingFileEntry['kind'] = type === undefined ? 'other' : /^(dir|directory|folder)$/i.test(type) ? 'dir' : /^(file|regular)$/i.test(type) ? 'file' : 'other';
    const size = num(o.size) ?? num(o.bytes);
    const modified = str(o.modifiedAt) ?? str(o.modified) ?? str(o.mtime) ?? str(o.updatedAt);
    return [{ name, path, kind, ...(size !== undefined ? { size } : {}), ...(modified ? { modifiedAt: modified } : {}) }];
  });
}

/** Maritime's skill rows, installed or from its catalog. */
export function shapeSkills(body: unknown, installed: boolean): HostingSkill[] {
  const rows: unknown[] = Array.isArray(body)
    ? body
    : body && typeof body === 'object'
      ? ((['skills', 'results', 'items', 'installed'].map((k) => (body as Record<string, unknown>)[k]).find(Array.isArray) as unknown[] | undefined) ?? [])
      : [];
  return rows.flatMap((r) => {
    if (typeof r === 'string') return [{ name: r, installed }];
    if (!r || typeof r !== 'object') return [];
    const o = r as Record<string, unknown>;
    const name = str(o.name) ?? str(o.slug) ?? str(o.id);
    if (!name) return [];
    const description = str(o.description) ?? str(o.summary);
    const version = str(o.version);
    return [{ name, installed: typeof o.installed === 'boolean' ? o.installed : installed, ...(description ? { description: description.slice(0, 2000) } : {}), ...(version ? { version } : {}) }];
  });
}

function shapeTrigger(o: Record<string, unknown>): HostingTrigger {
  const config = o.config && typeof o.config === 'object' && !Array.isArray(o.config) ? (o.config as Record<string, unknown>) : {};
  return { id: String(o.id ?? ''), type: String(o.type ?? ''), enabled: o.enabled !== false, config };
}

function shapeLog(o: Record<string, unknown>): HostingLogLine {
  return {
    id: String(o.id ?? ''),
    level: String(o.level ?? 'info'),
    message: String(o.message ?? ''),
    timestamp: String(o.timestamp ?? ''),
    source: String(o.source ?? ''),
  };
}

function shapeEnv(rows: Array<{ key: string; value: string; isSecret: boolean; warning?: string }>): HostingEnvVar[] {
  // A secret's value stays with the platform: the page shows that there is one, never what it is.
  return rows.map((r) => ({ key: r.key, secret: r.isSecret, ...(r.isSecret ? {} : { value: r.value }), ...(r.warning ? { warning: r.warning } : {}) }));
}

/** Environment variables set or replaced, after one listing. */
async function environmentWriter(api: MaritimeApi, agentId: string) {
  const have = new Set((await api.listEnv(agentId)).map((v) => v.key));
  return async (key: string, value: string, isSecret: boolean) => {
    if (have.has(key)) await api.updateEnv(agentId, key, { value, isSecret });
    else {
      await api.createEnv(agentId, { key, value, isSecret });
      have.add(key);
    }
  };
}

/** The management calls on one Maritime agent, in the protocol's shapes. */
export function maritimeOps(api: MaritimeApi, agentId: string, externalUserId: string): HostingOps {
  const machine = async () => {
    const a = await api.agent(agentId);
    return { status: a.status, ...(a.tier ? { tier: a.tier } : {}) };
  };
  /** The gateway and the templates read the new environment without waiting for a restart; asleep, the next start reads it anyway. */
  const reload = async () => {
    try {
      await api.reloadEnv(agentId);
    } catch (err) {
      if (!(err instanceof MaritimeError)) throw err;
    }
  };
  return {
    machine: () => refusing(machine),
    env: () => refusing(async () => shapeEnv(await api.listEnv(agentId))),
    setEnv: (key, value, secret) =>
      refusing(async () => {
        const had = (await api.listEnv(agentId)).some((v) => v.key === key);
        if (had) await api.updateEnv(agentId, key, { value, isSecret: secret });
        else await api.createEnv(agentId, { key, value, isSecret: secret });
      }),
    deleteEnv: (key) => refusing(() => api.deleteEnv(agentId, key)),
    power: (action) =>
      refusing(async () => {
        if (action === 'wake') {
          // An awake VM refuses to start ("already running"): it is what was asked for.
          try {
            await api.start(agentId);
          } catch (err) {
            if (!(err instanceof MaritimeError && err.alreadyRunning)) throw err;
          }
          return machine();
        }
        const a = action === 'restart' ? await api.restart(agentId) : action === 'sleep' ? await api.sleep(agentId) : await api.reloadEnv(agentId);
        return { status: a.status, ...(a.tier ? { tier: a.tier } : {}) };
      }),
    run: (command, timeoutSeconds) => refusing(async () => shapeExecution(await api.exec(agentId, ['sh', '-c', command], { detached: true, timeoutSeconds }))),
    execution: (executionId) => refusing(async () => shapeExecution(await api.execution(agentId, executionId))),
    cancel: (executionId) => refusing(async () => shapeExecution(await api.cancelExecution(agentId, executionId))),
    console: (ttlSeconds) =>
      refusing(async () => {
        // The dashboard's own terminal is this socket with a session token; an end-user token
        // scoped `console` opens it the same way (`/docs/sdk/end-users`), for this one agent.
        const minted = await api.mintEndUserToken(externalUserId, { agentId, scopes: ['console'], ttlSeconds });
        return { url: `${api.base.replace(/^http/, 'ws')}/api/agents/${encodeURIComponent(agentId)}/terminal`, token: minted.token, expiresAt: minted.expiresAt };
      }),
    logs: (opts) =>
      refusing(async () => {
        const rows = await api.logs(agentId, opts);
        const logs = rows.map(shapeLog);
        const last = logs.at(-1);
        return { logs, ...(logs.length >= opts.limit && last ? { nextBefore: last.id || last.timestamp } : {}) };
      }),
    files: (path) => refusing(async () => shapeFiles(await api.listFiles(agentId, path), path)),
    readFile: (path) => refusing(() => api.readFile(agentId, path)),
    writeFile: (path, content) => refusing(() => api.writeFile(agentId, path, content)),
    mkdir: (path) => refusing(() => api.mkdir(agentId, path)),
    move: (from, to) => refusing(() => api.moveFile(agentId, from, to)),
    deleteFile: (path) => refusing(() => api.deleteFile(agentId, path)),
    skills: (q) =>
      refusing(async () => {
        const installed = shapeSkills(await api.listSkills(agentId), true);
        if (!q) return installed;
        const have = new Set(installed.map((s) => s.name));
        return shapeSkills(await api.searchSkills(agentId, q), false).map((s) => ({ ...s, installed: have.has(s.name) }));
      }),
    installSkill: (name) => refusing(async () => void (await api.installSkill(agentId, name))),
    removeSkill: (name) => refusing(() => api.removeSkill(agentId, name)),
    triggers: () => refusing(async () => (await api.listTriggers(agentId)).map(shapeTrigger)),
    createTrigger: (input) => refusing(async () => void (await api.createTrigger(agentId, input))),
    updateTrigger: (triggerId, input) => refusing(async () => void (await api.updateTrigger(agentId, triggerId, input))),
    deleteTrigger: (triggerId) => refusing(() => api.deleteTrigger(agentId, triggerId)),
    spend: () =>
      refusing(async () => {
        const s = await api.spendLimit(agentId);
        return { spentCents: s.spentThisMonthCents, ...(s.monthlyLimitCents !== undefined ? { limitCents: s.monthlyLimitCents } : {}), limitReached: s.limitReached, ...(s.periodEnd ? { periodEnd: s.periodEnd } : {}) };
      }),
    // The owner's key, the way each runtime finds it: the provider's own variable, the provider's address where the
    // platform had pointed the runtime at its proxy, and two of Rowboat's for the turn script (runtimes.ts) to put the
    // provider and model back into Hermes's config after the platform's boot rewrite. The platform's proxy token in
    // OPENAI_API_KEY goes too, replaced by the owner's key or by a dud, so the proxy refuses rather than bills; and the
    // agent's own cap is lifted, since the platform puts a capped agent to sleep and gates its wakes (its docs), which
    // would hold an agent on its owner's key down for the rest of the month. Then a reload, so the gateway and the
    // templates read the new environment without waiting for a restart.
    setLlm: ({ provider, apiKey, model }) =>
      refusing(async () => {
        if (provider === 'chatgpt') throw new MaritimeError(0, undefined, 'a ChatGPT plan takes no key');
        const put = await environmentWriter(api, agentId);
        const { keyVar, baseUrl } = LLM_SETUP[provider];
        await put(keyVar, apiKey, true);
        if (provider === 'openai') await put('OPENAI_BASE_URL', baseUrl, false);
        else await put('OPENAI_API_KEY', PROXY_TOKEN_DUD, true);
        await put('ROWBOAT_LLM_PROVIDER', provider, false);
        await put('ROWBOAT_LLM_MODEL', model ?? '', false);
        await api.setSpendLimit(agentId, null);
        await reload();
      }),
    // Rowboat's LLM gateway on the owner's Rowboat credits (2026-11-04): the gateway speaks OpenRouter's API, so
    // Hermes takes it as its OpenRouter provider at the gateway's address (the turn script, runtimes.ts), with the
    // key the gateway bills to the owner. The platform's proxy token goes as for an owner's key, so nothing is
    // billed to Rowboat's platform account, and the cap is lifted for the same reason as there.
    useGateway: ({ baseUrl, apiKey, model }) =>
      refusing(async () => {
        const put = await environmentWriter(api, agentId);
        await put('OPENROUTER_API_KEY', apiKey, true);
        await put('OPENAI_API_KEY', PROXY_TOKEN_DUD, true);
        await put('ROWBOAT_LLM_PROVIDER', 'rowboat', false);
        await put('ROWBOAT_LLM_BASE_URL', baseUrl, false);
        await put('ROWBOAT_LLM_MODEL', model ?? '', false);
        await api.setSpendLimit(agentId, null);
        await reload();
      }),
    useComposio: ({ url, apiKey }) =>
      refusing(async () => {
        const put = await environmentWriter(api, agentId);
        await put('ROWBOAT_COMPOSIO_MCP_URL', url, false);
        if (apiKey) await put('ROWBOAT_GATEWAY_KEY', apiKey, true);
        await reload();
      }),
    // An agent its owner funds (2026-11-04, Codex on a deployment that bills): no trial, so the platform's proxy
    // token is a dud from the start and the agent runs once its owner signs in or adds a key.
    withoutPlatformLlm: () =>
      refusing(async () => {
        const put = await environmentWriter(api, agentId);
        await put('OPENAI_API_KEY', PROXY_TOKEN_DUD, true);
        await api.setSpendLimit(agentId, null);
        await reload();
      }),
    size: () =>
      refusing(async () => {
        const [agent, limits, types] = await Promise.all([api.agent(agentId), api.accountLimits(), api.machineTypes().catch(() => [])]);
        const rate = types.find((t) => t.type === AGENT_BOX)?.centsPerHour;
        const blocks = (memMb: number) => Math.max(1, Math.ceil(memMb / MEM_BLOCK_MB));
        // A wallet account is never billed for a resize (Maritime's resize docs), so every size costs the base.
        const estimate = (memMb: number) => (rate === undefined ? undefined : rate * HOURS_PER_MONTH * (limits.billingModel === 'wallet' ? 1 : blocks(memMb)));
        const lo = blocks(limits.minMemMb ?? MEM_BLOCK_MB) * MEM_BLOCK_MB;
        const hi = Math.floor((limits.maxMemMb ?? agent.memMb ?? MEM_BLOCK_MB) / MEM_BLOCK_MB) * MEM_BLOCK_MB;
        const sizes = new Set<number>();
        for (let m = lo; m <= hi; m += MEM_BLOCK_MB) sizes.add(m);
        if (agent.memMb) sizes.add(agent.memMb);
        const memOptions = [...sizes].sort((a, b) => a - b).map((memMb) => {
          const cents = estimate(memMb);
          return { memMb, ...(cents !== undefined ? { centsPerMonth: Math.round(cents * 100) / 100 } : {}) };
        });
        return {
          ...(agent.memMb ? { memMb: agent.memMb } : {}),
          ...(agent.diskMb ? { diskGb: Math.round(agent.diskMb / 1024) } : {}),
          ...(agent.vcpus ? { vcpus: agent.vcpus } : {}),
          memOptions,
          ...(limits.maxDiskGb ? { maxDiskGb: limits.maxDiskGb } : {}),
        };
      }),
    resize: (input) =>
      refusing(async () => {
        await api.resize(agentId, input);
        await api.restart(agentId);
      }),
    stopFunding: () => refusing(() => api.setSpendLimit(agentId, 0)),
    liftCap: () => refusing(() => api.setSpendLimit(agentId, null)),
    // The owner's sign-in (2026-10-30): Codex says whether one is there; on it, the same setup as a key of another
    // provider's (the proxy token a dud, so nothing bills the trial, and the cap lifted), the provider for the turn
    // script, and the template's config pointed at Codex's own provider so the Terminal's Codex uses the sign-in too.
    signIn: (kind) =>
      refusing(async () => {
        const status = kind === 'codex' ? CODEX_SIGN_IN_STATUS : kind === 'hermes' ? HERMES_SIGN_IN_STATUS : undefined;
        if (!status) return undefined;
        const run = await api.exec(agentId, ['sh', '-c', status], { detached: false, timeoutSeconds: SIGN_IN_TIMEOUT_S });
        const said = `${run.stdout ?? ''}\n${run.stderr ?? ''}`;
        return (kind === 'codex' ? CODEX_SIGNED_IN : HERMES_SIGNED_IN).test(said) ? 'chatgpt' : undefined;
      }),
    startSignIn: (kind) =>
      refusing(async () => {
        if (kind !== 'codex' && kind !== 'hermes') throw new PlatformRefusal(`${kind} has no device sign-in`);
        if (kind === 'hermes' && !hermesImageSignsIn((await api.agent(agentId)).imageName)) throw new PlatformRefusal(HERMES_IMAGE_TOO_OLD);
        const [script, log, who] = kind === 'codex' ? [CODEX_DEVICE_LOGIN, CODEX_LOGIN_LOG, 'Codex'] : [HERMES_DEVICE_LOGIN, HERMES_LOGIN_LOG, 'Hermes'];
        const started = Date.now();
        const run = await api.exec(agentId, ['sh', '-c', script], { detached: true, timeoutSeconds: DEVICE_SIGN_IN_S });
        let output = '';
        for (;;) {
          output = (await api.readFile(agentId, log).catch(() => undefined)) ?? '';
          const found = readDeviceSignIn(output);
          if (found) return { ...found, expiresAt: new Date(started + DEVICE_SIGN_IN_S * 1000).toISOString() };
          const state = await api.execution(agentId, run.executionId).catch(() => undefined);
          if (state && state.status !== 'running') break;
          if (Date.now() - started > DEVICE_CODE_WAIT_MS) break;
          await new Promise((r) => setTimeout(r, DEVICE_CODE_POLL_MS));
        }
        const said = output.trim().split('\n').slice(-3).join(' ').slice(0, 300);
        throw new PlatformRefusal(`${who} did not give a sign-in code${said ? `: ${said}` : ''}`);
      }),
    useSignIn: ({ kind }) =>
      refusing(async () => {
        const put = await environmentWriter(api, agentId);
        await put('OPENAI_API_KEY', PROXY_TOKEN_DUD, true);
        await put('ROWBOAT_LLM_PROVIDER', 'chatgpt', false);
        await put('ROWBOAT_LLM_MODEL', '', false);
        if (kind === 'codex') await api.exec(agentId, ['sh', '-c', CODEX_CONFIG_OWN_PROVIDER], { detached: false, timeoutSeconds: SIGN_IN_TIMEOUT_S });
        await api.setSpendLimit(agentId, null);
        await reload();
      }),
    signOut: (kind) =>
      refusing(async () => {
        if (kind === 'codex') await api.exec(agentId, ['sh', '-c', CODEX_SIGN_OUT], { detached: false, timeoutSeconds: SIGN_IN_TIMEOUT_S });
        if (kind === 'hermes') await api.exec(agentId, ['sh', '-c', HERMES_SIGN_OUT], { detached: false, timeoutSeconds: SIGN_IN_TIMEOUT_S });
        const put = await environmentWriter(api, agentId);
        await put('ROWBOAT_LLM_PROVIDER', '', false);
        await reload();
      }),
  };
}

/** What Maritime is asked to create for each kind. */
export function creationFor(kind: string, input: { name: string; anthropicApiKey?: string; env: ProvisionInput['env']; idleSeconds?: number }): CreateAgentInput {
  const env = [...input.env];
  const idle = input.idleSeconds !== undefined ? { idleTtlSeconds: input.idleSeconds } : {};
  if (kind === 'hermes') {
    // Rowboat's own Hermes image as a Maritime "custom" container (2026-11-11): no web UI for Maritime to wait for,
    // and no PATH variable, since the image names its program by its full path. Maritime's proxy funds the trial as before.
    // 2026-11-27: only the member created after the VM can supply its gateway identity.
    const reserved = ['ROWBOAT_MANAGED_HERMES', 'ROWBOAT_URL', 'ROWBOAT_AGENT_KEY', 'ROWBOAT_HOME_CHANNEL'];
    const hermesEnv = env.filter(v => !reserved.includes(v.key));
    hermesEnv.push({ key: 'ROWBOAT_MANAGED_HERMES', value: '1', secret: false });
    return { name: input.name, framework: 'custom', imageName: HERMES_IMAGE, useMaritimeLlm: true, hasWebUi: false, env: hermesEnv, ...idle };
  }
  if (kind === 'codex') return { name: input.name, templateId: 'codex', env, ...idle };
  if (kind === 'claude-code') {
    return {
      name: input.name,
      templateId: 'claude_code',
      env: [...(input.anthropicApiKey ? [{ key: 'ANTHROPIC_API_KEY', value: input.anthropicApiKey, secret: true }] : []), { key: 'IS_SANDBOX', value: '1', secret: false }, ...env],
      ...idle,
    };
  }
  throw new MaritimeError(0, undefined, `Rowboat does not run ${kind} on Maritime`);
}

/** A Maritime agent name: unique per account, so the display name plus the hosting's own id. */
export function agentNameFor(displayName: string, hostingId: string): string {
  const slug = displayName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'agent';
  return `${slug}-${hostingId.slice(-8).toLowerCase()}`;
}

export function maritimeProvisioner(options: MaritimeProvisionerOptions): HostingProvider {
  const api: MaritimeApi = maritimeApi(options.apiKey, options.base ?? MARITIME_API);
  return {
    async provision(input) {
      await api.upsertEndUser(input.externalUserId, { displayName: input.displayName, tags: ['rowboat'] });
      const created = await api.createEndUserAgent(
        input.externalUserId,
        creationFor(input.kind, {
          name: agentNameFor(input.displayName, input.hostingId),
          ...(input.anthropicApiKey ? { anthropicApiKey: input.anthropicApiKey } : {}),
          env: input.env,
          ...(options.idleSeconds !== undefined && options.idleSeconds > 0 ? { idleSeconds: Math.round(options.idleSeconds) } : {}),
        }),
      );
      // The cap is the trial's (2026-10-27); an agent billed to its owner has none (2026-11-04).
      if (input.trial && options.llmCapCents !== undefined && options.llmCapCents > 0) {
        await api.setEndUserPolicy(input.externalUserId, { llm_spend_cap_cents_per_month: Math.round(options.llmCapCents) });
      }
      return { externalId: created.id };
    },
    async status(externalId) {
      let agent;
      try {
        agent = await api.agent(externalId);
      } catch (err) {
        if (err instanceof MaritimeError && err.gone) return 'gone';
        throw err;
      }
      if (agent.status === 'deploying') return 'deploying';
      if (agent.status === 'error') return 'error';
      return 'up';
    },
    async connectHermes(externalId, url, key, home) {
      const put = await environmentWriter(api, externalId);
      await put('ROWBOAT_URL', url, false);
      await put('ROWBOAT_HOME_CHANNEL', home, false);
      await put('ROWBOAT_AGENT_KEY', key, true);
      try {
        await api.start(externalId);
      } catch (err) {
        if (!(err instanceof MaritimeError && err.alreadyRunning)) throw err;
      }
      await api.reloadEnv(externalId);
    },
    async check(externalId) {
      try {
        const run = await api.exec(externalId, ['sh', '-c', 'echo rowboat-ready'], { detached: false, timeoutSeconds: 60 });
        return run.status !== 'running' && (run.exitCode ?? 1) === 0 && (run.stdout ?? '').includes('rowboat-ready');
      } catch (err) {
        if (err instanceof MaritimeError && err.rejectsKey) throw err;
        return false;
      }
    },
    async usage(externalUserId, from, to) {
      const u = await api.usage({ externalUserId, from, to });
      return { machineCents: u.hostingCostCents, llmCents: u.llmCostCents };
    },
    async deprovision(externalUserId) {
      await api.deleteEndUser(externalUserId);
    },
    credential() {
      return options.apiKey;
    },
    manage(externalId, externalUserId) {
      return maritimeOps(api, externalId, externalUserId);
    },
  };
}
