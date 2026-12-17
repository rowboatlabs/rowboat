import { mcpTools, mentionToken, preferTextReads, spaceWorkWithheldToolNames, relabelMentions, type Asset, type Message } from '@rowboat/spaces-protocol';
import type { ITurnRepo } from '@rowboat/agent-runtime/dist/runtime/repo.js';
import type { IToolRegistry, RuntimeTool, SyncRuntimeTool, ToolExecutionContext } from '@rowboat/agent-runtime/dist/runtime/tool-registry.js';
import { READ_TOOL_RESULT_DESCRIPTION, READ_TOOL_RESULT_TOOL_NAME, ReadToolResultInput, readToolResult } from '@rowboat/agent-runtime/dist/runtime/tool-results.js';
import type { JsonValue, ToolDescriptor } from '@rowboat/agent-runtime/dist/turns.js';
import { z } from 'zod';
import { HarborError } from '../../errors.js';
import { runMcpTool, type McpActor } from '../../mcp.js';
import type { ConnectorEnv } from '../platforms.js';

// What a space agent can do (spec §8 The space agent, 2026-12-02), as the
// loop's tool registry:
// - the agent face's tools, run through runMcpTool, the path /mcp takes, as
//   the agent on its own identity: it can do in Spaces exactly what any
//   agent member can, with no privileged path (AGENTS.md invariants). That
//   includes create_agent (it is a super agent its owner approves), the
//   space's connected apps, the calendar, threads and search;
// - the space's files as a file system (file_*): paths in, the same asset
//   operations underneath, so reports and task lists it keeps are ordinary
//   versioned files every member sees;
// - wait_for_reply, so it can hand work to another agent in the thread and
//   carry on with the answer in the same turn;
// - read_tool_result (2026-12-17, "rowboat harness" in rowboat): the loop
//   sends a long tool result as its head and tail and trims earlier turns' results,
//   and this reads the rest from the turn's own record. Having it is what
//   turns the cap on (agent-runtime's tool-results.ts).

type Descriptor = z.infer<typeof ToolDescriptor>;
type ToolResult = { output: JsonValue; isError: boolean };

// What it is not given is the protocol's spaceWorkWithheldToolNames, shared with
// the huddle's backend since 2026-12-10 so the two stay equal.

const MAX_WAIT_SECONDS = 900;
const WAIT_POLL_MS = 3_000;

// One read of a file (2026-12-17): 2,000 lines or 50,000 characters,
// whichever comes first, then `offset` to read on. The numbers are the ones
// pi, opencode, Hermes and Claude Code page a file read by, and the
// desktop's file-readText already reads 2,000 lines at a time. Characters
// are counted as the model is sent them, in JSON, so a full read stays under
// the loop's cap on a tool result and is not cut a second time.
const FILE_READ_LINES = 2_000;
const FILE_READ_CHARS = 50_000;

export interface SpaceAgentToolsInput {
  env: ConnectorEnv;
  spaceId: string;
  /** The space's turns, which read_tool_result reads a stored result from. */
  turnRepo: ITurnRepo;
  /** The thread the turn is in; none on a wake-up (2026-12-05), which no thread asked for. */
  threadRootId?: string;
  /** Called while a tool runs, for the invocation's activity line. */
  activity(line: string): void;
  /** For tests: how often wait_for_reply looks. */
  pollMs?: number;
}

export function spaceAgentTools(input: SpaceAgentToolsInput): { descriptors: Descriptor[]; registry: IToolRegistry } {
  const { env, spaceId, threadRootId } = input;
  const actor: McpActor = { memberId: env.agent.id, actingMode: 'direct', agent: true };
  const ctx = env.ctx;
  const tools = new Map<string, SyncRuntimeTool>();
  const add = (name: string, description: string, schema: z.ZodType, run: (args: never, c: ToolExecutionContext) => Promise<ToolResult>) => {
    const descriptor = { toolId: `space-agent:${name}`, name, description, // Round-tripped: toJSONSchema builds null-prototype objects, which the turn's JSON schema refuses.
    inputSchema: JSON.parse(JSON.stringify(z.toJSONSchema(schema))) as JsonValue, execution: 'sync' as const, requiresHuman: false };
    tools.set(name, {
      descriptor,
      execute: async (raw, c) => {
        const parsed = schema.safeParse(raw ?? {});
        if (!parsed.success) return { output: `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`, isError: true };
        try {
          return await run(parsed.data as never, c);
        } catch (err) {
          return { output: err instanceof HarborError ? `${err.code}: ${err.message}` : (err as Error).message, isError: true };
        }
      },
    });
  };

  // --- the agent face --------------------------------------------------------------
  for (const def of mcpTools) {
    if (spaceWorkWithheldToolNames.has(def.name)) continue;
    add(def.name, def.description, def.input, async (args) => {
      input.activity(def.name.replace(/_/g, ' '));
      const result = await runMcpTool(env.service, actor, env.orgUrl, def.name, preferTextReads(def.name, args as Record<string, unknown>));
      return { output: result.content.map((c) => c.text).join('\n\n'), isError: result.isError === true };
    });
  }

  // --- the space's files, as a file system --------------------------------------------
  const live = async (): Promise<Asset[]> => (await env.service.listAssets(ctx, spaceId)).filter((a) => a.state !== 'deleted');
  const byPath = async (path: string): Promise<Asset | undefined> => (await live()).find((a) => a.path === normalize(path));
  const attribution = { actingMode: 'direct' as const, ...(threadRootId ? { threadRootId } : {}) };

  add('file_list', 'List the files in this space, optionally under a folder (a path prefix such as "reports/"). Folders are just path prefixes.',
    z.object({ prefix: z.string().max(512).optional() }),
    async ({ prefix }: { prefix?: string }) => {
      const files = (await live()).filter((a) => !prefix || a.path.startsWith(normalize(prefix)));
      return { output: files.map((a) => ({ path: a.path, version: a.version, updatedAt: a.updatedAt, ...(a.blob ? { binary: true } : {}) })) as JsonValue, isError: false };
    });

  add('file_read',
    `Read a text file in this space by its path. A read returns up to ${FILE_READ_LINES} lines or ${FILE_READ_CHARS} characters, whichever comes first, from line \`offset\` (1 is the first). ` +
      'When the answer has `nextOffset`, the file goes on: read again with that offset. Binary files return no content.',
    z.object({ path: z.string().min(1).max(512), offset: z.number().int().min(1).optional(), limit: z.number().int().min(1).max(FILE_READ_LINES).optional() }),
    async ({ path, offset, limit }: { path: string; offset?: number; limit?: number }) => {
      const asset = await byPath(path);
      if (!asset) return { output: `no file at ${normalize(path)}`, isError: true };
      const read = await env.service.readAsset(ctx, spaceId, asset.id);
      if (read.blob) return { output: { path: read.path, version: read.version, binary: true, size: read.blob.size, mime: read.blob.mime } as JsonValue, isError: false };
      return { output: { path: read.path, version: read.version, ...pageOfLines(read.content, offset ?? 1, limit ?? FILE_READ_LINES) } as JsonValue, isError: false };
    });

  add('file_write', 'Write a whole text file in this space at a path: creates it, or replaces what is there. Every member sees it, with its history. Give a one-line reason.',
    z.object({ path: z.string().min(1).max(512), content: z.string().max(1_048_576), reason: z.string().min(1).max(1_000) }),
    async ({ path, content, reason }: { path: string; content: string; reason: string }) => {
      input.activity(`writing ${normalize(path)}`);
      const asset = await byPath(path);
      if (!asset) {
        const made = await env.service.createAsset(ctx, spaceId, { path: normalize(path), newContent: content, reason, ...attribution });
        return { output: { path: made.asset.path, version: made.asset.version, created: true } as JsonValue, isError: false };
      }
      // Replacing is the intent: proposed against the version there now, so it applies rather than merges.
      const result = await env.service.proposeChange(ctx, spaceId, { assetId: asset.id, baseVersion: asset.version, newContent: content, reason, ...attribution });
      if (result.outcome === 'conflict') return { output: 'the file changed while writing it; read it and try again', isError: true };
      return { output: { path: asset.path, version: result.version, outcome: result.outcome } as JsonValue, isError: false };
    });

  add('file_edit', 'Edit a text file in this space: replace one exact occurrence of oldText with newText. Read the file first. Give a one-line reason.',
    z.object({ path: z.string().min(1).max(512), oldText: z.string().min(1), newText: z.string(), reason: z.string().min(1).max(1_000) }),
    async ({ path, oldText, newText, reason }: { path: string; oldText: string; newText: string; reason: string }) => {
      input.activity(`editing ${normalize(path)}`);
      const asset = await byPath(path);
      if (!asset) return { output: `no file at ${normalize(path)}`, isError: true };
      const read = await env.service.readAsset(ctx, spaceId, asset.id);
      if (read.blob) return { output: 'this file is binary', isError: true };
      const at = read.content.indexOf(oldText);
      if (at < 0) return { output: 'oldText is not in the file; read it again', isError: true };
      if (read.content.indexOf(oldText, at + 1) >= 0) return { output: 'oldText appears more than once; include more of the surrounding text', isError: true };
      const next = read.content.slice(0, at) + newText + read.content.slice(at + oldText.length);
      // Against the version read: someone else's edit elsewhere in the file merges in, an overlapping one comes back as a conflict.
      const result = await env.service.proposeChange(ctx, spaceId, { assetId: asset.id, baseVersion: read.version, newContent: next, reason, ...attribution });
      if (result.outcome === 'conflict') return { output: 'someone changed the same lines meanwhile; read the file and edit again', isError: true };
      return { output: { path: read.path, version: result.version, outcome: result.outcome } as JsonValue, isError: false };
    });

  // --- its own earlier tool results ----------------------------------------------------
  add(READ_TOOL_RESULT_TOOL_NAME, READ_TOOL_RESULT_DESCRIPTION, ReadToolResultInput,
    async (args: z.infer<typeof ReadToolResultInput>, c) => readToolResult(input.turnRepo, c.turnId, args));

  // --- other agents -----------------------------------------------------------------
  add('wait_for_reply',
    'Wait in a thread for a reply, after you post a message that mentions another agent or a person. Returns the new messages, ' +
      'or timedOut. Pass memberId to wait for one member in particular. Waits at most 15 minutes. threadRoot is the thread to wait in: ' +
      'this one when left out, and required when you were not asked in a thread (a wake-up).',
    z.object({ memberId: z.string().max(64).optional(), timeoutSeconds: z.number().int().min(5).max(MAX_WAIT_SECONDS).optional(), threadRoot: z.string().max(64).optional() }),
    async ({ memberId, timeoutSeconds, threadRoot }: { memberId?: string; timeoutSeconds?: number; threadRoot?: string }, c) => {
      const threadRootId = threadRoot ?? input.threadRootId;
      if (!threadRootId) return { output: 'pass threadRoot: the id of the thread you posted in', isError: true };
      const page = await env.service.listThread(ctx, spaceId, threadRootId, { limit: 1 });
      let after = Math.max(page.root.offset, ...page.messages.map((m) => m.offset));
      const names = new Map<string, string>();
      const label = async (id: string) => {
        if (!names.size) for (const m of await env.service.listMembers(ctx, spaceId)) names.set(m.id, m.displayName);
        return mentionToken({ kind: 'member', id, label: names.get(id) ?? '' });
      };
      const waitingFor = memberId ? await label(memberId) : 'a reply';
      input.activity(`waiting for ${waitingFor.replace(/\]\(#member:[^)]*\)/, '').replace(/^\[/, '')}`);
      const deadline = Date.now() + (timeoutSeconds ?? 300) * 1000;
      while (Date.now() < deadline && !c.signal.aborted) {
        await sleep(input.pollMs ?? WAIT_POLL_MS, c.signal);
        const next = await env.service.listThread(ctx, spaceId, threadRootId, { afterOffset: after, limit: 50 });
        const fresh = next.messages.filter((m) => m.offset > after && !m.deletedAt);
        if (fresh.length > 0) after = Math.max(after, ...fresh.map((m) => m.offset));
        const replies = fresh.filter((m) => m.author.memberId !== env.agent.id && (!memberId || m.author.memberId === memberId));
        if (replies.length > 0) return { output: { messages: await Promise.all(replies.map(async (m) => ({ from: await label(m.author.memberId), body: await readable(m, label) }))) } as JsonValue, isError: false };
      }
      return { output: { timedOut: true } as JsonValue, isError: false };
    });

  return {
    descriptors: [...tools.values()].map((t) => t.descriptor),
    registry: {
      async resolve(descriptor): Promise<RuntimeTool> {
        const found = tools.get(descriptor.name);
        if (!found || found.descriptor.toolId !== descriptor.toolId) throw new Error(`no tool ${descriptor.name}`);
        return found;
      },
    },
  };
}

/**
 * One read of a file's text: the lines from `offset` (1 is the first), as many as fit in `limit` lines and
 * FILE_READ_CHARS characters. A whole file comes back as `content` alone, as it did before reads were paged;
 * a part says which lines it is, and `nextOffset` when the file goes on. A line too long for a read is cut.
 */
function pageOfLines(text: string, offset: number, limit: number): { content: string; lines?: string; nextOffset?: number; lineCut?: true } {
  const lines = text.split('\n');
  const from = offset - 1;
  if (from >= lines.length) return { content: '', lines: `none: the file has ${lines.length} lines` };
  let to = from;
  let chars = 0;
  // A line's JSON string is the line escaped plus two quotes, which stand in here for its escaped line break.
  const cost = (line: string) => JSON.stringify(line).length;
  while (to < lines.length && to - from < limit && chars + cost(lines[to]!) <= FILE_READ_CHARS) {
    chars += cost(lines[to]!);
    to += 1;
  }
  const next = (line: number) => (line < lines.length ? { nextOffset: line + 1 } : {});
  if (to === from) return { content: lines[from]!.slice(0, FILE_READ_CHARS), lines: `${from + 1}-${from + 1} of ${lines.length}`, lineCut: true, ...next(from + 1) };
  const content = lines.slice(from, to).join('\n');
  if (from === 0 && to === lines.length) return { content };
  return { content, lines: `${from + 1}-${to} of ${lines.length}`, ...next(to) };
}

function normalize(path: string): string {
  return path.trim().replace(/^\/+/, '');
}

async function readable(m: Message, label: (id: string) => Promise<string>): Promise<string> {
  const ids = [...m.body.matchAll(/\(#member:([^)]+)\)/g)].map((x) => x[1]!);
  const names = new Map<string, string>();
  for (const id of ids) names.set(id, (await label(id)).replace(/^\[@/, '').replace(/\]\(#member:[^)]*\)$/, ''));
  return relabelMentions(m.body, names);
}

function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (signal.aborted) return resolve();
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => (clearTimeout(timer), resolve()), { once: true });
  });
}
