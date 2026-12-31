import type { IncomingMessage, ServerResponse } from 'node:http';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { CallToolRequestSchema, ListToolsRequestSchema } from '@modelcontextprotocol/sdk/types.js';
import { agentOnlyMcpToolNames, mcpTools, NewPoll, type AppDataScope, type AppPatch, type NewApp, type ActingMode, type ReadAssetResult, type ActivityItem, type ActivityKind, type SearchKind, type ReadFormat, relabelMentions, type Message, type Task, type NewTask, type TaskPatch, type TaskStatus, type ChartOp, type ChartTemplateId, type CalendarEntry, type CalendarEntryPatch, type Invocation, type InvocationUpdate, type NewCalendarEntry } from '@rowboat/spaces-protocol';
import { z } from 'zod';
import { authenticateRequest, wwwAuthenticate, type OrgAuth } from './auth.js';
import { HarborError } from './errors.js';
import { publicOriginOf } from './origin.js';
import type { ActorCtx, HarborService } from './service.js';
import type { CompleteSetupInput } from './core/super-agents.js';
import { searchText, streamText, threadText } from './mcp-text.js';

// The agent face (CONTRACT.md decision 5): the protocol tools served over
// MCP streamable HTTP at /mcp. Every call is attributed as the token's member;
// actingMode defaults to 'agent' ('scheduled' via the x-acting-mode header,
// display label via x-agent-name). Rowboat's own agent uses this exact
// endpoint — there is no privileged path. PARITY (2026-09-09): every member
// operation the render face has is projected here; an agent's vote, reaction,
// or edit is the member's act, attributed by mode.
//
// Stateless transport on purpose: each POST builds a per-request server bound
// to the caller's identity, handles the request, and tears down. Fine for the
// stub; the real Harbor may keep sessions for streaming.

interface Deps {
  service: HarborService;
  auth: OrgAuth;
}

/**
 * An agent's own MCP address (2026-12-09, Grok Bot as an agent): `/mcp/a/<key>`
 * carries the agent's key in the path, for apps whose connectors take a URL
 * and no header, as Zapier's MCP URLs do. Only an agent key is accepted
 * there, and a header, when one comes, wins.
 */
const KEYED_PATH = /^\/mcp\/a\/(rbk_[A-Za-z0-9_-]{20,})\/?(?:\?.*)?$/;
/** How much of each invocation's thread list_my_invocations brings (2026-12-17): the recent conversation, not all of it. */
const RECENT_THREAD_MESSAGES = 20;

export function isMcpPath(url: string | undefined): boolean {
  return url === '/mcp' || !!url?.startsWith('/mcp?') || KEYED_PATH.test(url ?? '');
}

export interface McpActor {
  memberId: string;
  actingMode: ActingMode;
  agentName?: string;
  /** An agent member on its own key (2026-09-29): acts as itself, so always direct. */
  agent?: boolean;
}

export async function handleMcpRequest(req: IncomingMessage, res: ServerResponse, deps: Deps): Promise<void> {
  let actor: McpActor;
  try {
    const keyed = KEYED_PATH.exec(req.url ?? '')?.[1];
    const { member } = await authenticateRequest(deps.auth, { authorization: req.headers.authorization ?? (keyed ? `Bearer ${keyed}` : undefined) });
    if (keyed && !req.headers.authorization && member.kind !== 'agent') throw new HarborError('unauthorized', 'only an agent key opens an agent’s address');
    actor = member.kind === 'agent'
      // An agent member on its own key is not a person's agent: no "via".
      ? { memberId: member.id, actingMode: 'direct', agent: true }
      : {
          memberId: member.id,
          actingMode: req.headers['x-acting-mode'] === 'scheduled' ? 'scheduled' : 'agent',
          ...(typeof req.headers['x-agent-name'] === 'string' ? { agentName: req.headers['x-agent-name'] } : {}),
        };
  } catch (err) {
    const e = err instanceof HarborError ? err : new HarborError('unauthorized', 'unauthorized');
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    // RFC 9728: MCP clients discover the OAuth dance from this header.
    if (e.code === 'unauthorized' && deps.auth.metadata()) headers['WWW-Authenticate'] = wwwAuthenticate(publicOriginOf(req));
    res.writeHead(e.status, headers).end(
      JSON.stringify({ jsonrpc: '2.0', error: { code: -32001, message: e.message }, id: null }),
    );
    return;
  }

  const server = buildMcpServer(deps.service, actor, publicOriginOf(req));
  const transport = new StreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });
  res.on('close', () => {
    void transport.close();
    void server.close();
  });
  try {
    await server.connect(transport);
    await transport.handleRequest(req, res);
  } catch (err) {
    console.error('[harbor] mcp transport error:', err);
    if (!res.headersSent) {
      res.writeHead(500, { 'content-type': 'application/json' }).end(
        JSON.stringify({ jsonrpc: '2.0', error: { code: -32603, message: 'internal error' }, id: null }),
      );
    }
  }
}

function buildMcpServer(service: HarborService, actor: McpActor, origin: string): Server {
  const server = new Server({ name: 'harbor-stub', version: '0.0.1' }, { capabilities: { tools: {} } });

  server.setRequestHandler(ListToolsRequestSchema, () => ({
    // A person's assistant never acts as a super agent (2026-11-02): it isn't shown those tools.
    tools: mcpTools.filter((t) => actor.agent || !agentOnlyMcpToolNames.has(t.name)).map((t) => ({
      name: t.name,
      description: t.description,
      inputSchema: z.toJSONSchema(t.input) as { type: 'object' },
    })),
  }));

  server.setRequestHandler(CallToolRequestSchema, (request) => runMcpTool(service, actor, origin, request.params.name, request.params.arguments));

  return server;
}

/**
 * One tool call as the agent face answers it: validated against the tool's
 * schema, dispatched as the actor, errors as results. Exported for the space
 * agent (connectors/space-agent/, 2026-12-02), which Harbor runs in-process
 * and which calls its tools through this exact path, so it can do nothing a
 * member on /mcp cannot (no privileged path).
 */
function isTextRead(result: unknown): result is { format: 'text'; text: string } {
  return typeof result === 'object' && result !== null && (result as { format?: unknown }).format === 'text'
    && typeof (result as { text?: unknown }).text === 'string';
}

export async function runMcpTool(
  service: HarborService,
  actor: McpActor,
  origin: string,
  name: string,
  rawArgs: unknown,
): Promise<{ content: Array<{ type: 'text'; text: string }>; structuredContent?: Record<string, unknown>; isError?: boolean }> {
  const def = mcpTools.find((t) => t.name === name);
  if (!def) return errorResult(`unknown tool: ${name}`);
  const parsed = def.input.safeParse(rawArgs ?? {});
  if (!parsed.success) {
    return errorResult(
      `invalid arguments: ${parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ')}`,
    );
  }
  try {
    const result = await dispatch(service, actor, name, parsed.data);
    // A text read (2026-12-15) is read as is: its lines, not a JSON string with escaped newlines.
    const text = isTextRead(result) ? result.text : JSON.stringify(result, null, 2);
    return {
      content: [{ type: 'text' as const, text }, ...binaryNote(origin, name, parsed.data, result)],
      structuredContent: result as Record<string, unknown>,
    };
  } catch (err) {
    if (err instanceof HarborError) {
      return errorResult(JSON.stringify({ code: err.code, message: err.message, retryable: err.retryable }));
    }
    console.error('[harbor] mcp tool error:', err);
    return errorResult(JSON.stringify({ code: 'internal', message: 'unexpected error', retryable: true }));
  }
}

function errorResult(text: string) {
  return { content: [{ type: 'text' as const, text }], isError: true };
}

// A binary file's bytes never pass through a tool (spec §8, Files); its read says where they are
// (2026-10-08). Told only that the bytes were "not readable over this face", Hermes answered that it
// could not read a PNG in its space (2026-10-06), when its own key could download it. The structured
// result is unchanged, so both faces still return the same object.
function binaryNote(origin: string, tool: string, args: unknown, result: unknown) {
  if (tool !== 'read_asset') return [];
  const { blob } = result as ReadAssetResult;
  if (!blob) return [];
  const { spaceId } = args as { spaceId: string };
  return [{
    type: 'text' as const,
    text: `This file is binary, so read_asset carries no bytes. Download them with the bearer you call this ` +
      `server with: GET ${origin}/v1/spaces/${spaceId}/blobs/${blob.hash}`,
  }];
}

/** A task write as a tool answers it: the task, and the id of the message Harbor posted about it, if any. */
function taskWritten(written: { task: Task; message?: Message; invocations: Invocation[] }) {
  return {
    task: written.task,
    ...(written.message ? { messageId: written.message.id } : {}),
    // A refused hand-off comes back to the agent whose task named it (spec §8).
    ...(written.invocations.length > 0
      ? { invocations: written.invocations.map((i) => ({ agentId: i.agentId, state: i.state, ...(i.refusal ? { refusal: i.refusal } : {}) })) }
      : {}),
  };
}

/** A calendar write as a tool answers it: the entry, and the id of the message Harbor posted about it, if any. */
function calendarWritten(written: { entry: CalendarEntry; message?: Message; invocations: Invocation[] }) {
  return {
    entry: written.entry,
    ...(written.message ? { messageId: written.message.id } : {}),
    // A refused hand-off comes back to the agent whose entry tagged it (spec §8).
    ...(written.invocations.length > 0
      ? { invocations: written.invocations.map((i) => ({ agentId: i.agentId, state: i.state, ...(i.refusal ? { refusal: i.refusal } : {}) })) }
      : {}),
  };
}

async function dispatch(
  service: HarborService,
  actor: McpActor,
  name: string,
  args: unknown,
): Promise<unknown> {
  const ctx = { memberId: actor.memberId, ...(actor.agent ? { agent: true } : {}) };
  // Every write is attributed as the token's member acting in the declared
  // mode (PARITY 2026-09-09: an agent's vote/reaction/edit is the member's act).
  const attribution = {
    actingMode: actor.actingMode,
    ...(actor.agentName ? { agentName: actor.agentName } : {}),
  };
  switch (name) {
    // --- identity & people --------------------------------------------------
    case 'whoami': {
      // The same row /v1/me serves.
      return { member: await service.me(ctx), org: { name: service.org.name, address: service.org.address } };
    }
    case 'update_profile':
      return { member: await service.updateProfile(ctx, args as { displayName?: string; title?: string }) };
    case 'list_members': {
      const a = args as { spaceId?: string };
      const members = a.spaceId !== undefined
        ? await service.listMembers(ctx, a.spaceId)
        : await service.listOrgMembers(ctx);
      return { members };
    }
    // --- spaces & membership --------------------------------------------------
    case 'open_direct': {
      const a = args as { memberId: string };
      return service.openDirect(ctx, a.memberId);
    }
    case 'list_assets': {
      const a = args as { spaceId: string; includeDeleted?: boolean };
      return { entries: await service.listAssets(ctx, a.spaceId, a.includeDeleted) };
    }
    case 'get_slack_profile': {
      const p = args as { spaceId: string; messageId: string };
      return service.getSlackProfile(ctx, p.spaceId, p.messageId);
    }
    case 'link_slack_profile': {
      const p = args as { spaceId: string; messageId: string; memberId: string | null };
      return service.linkSlackProfile(ctx, p.spaceId, p.messageId, p.memberId);
    }
    case 'preview_slack_people':
      return service.previewSlackPeople(ctx, args as import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string });
    case 'start_slack_import':
      return service.startSlackImport(ctx, args as import('@rowboat/spaces-protocol').SlackImportSelection & { bytes: string });
    case 'list_slack_suggestions': return service.listSlackSuggestions(ctx);
    case 'review_slack_suggestion': return service.reviewSlackSuggestion(ctx, args as import('@rowboat/spaces-protocol').ReviewSlackSuggestion);
    case 'list_slack_imports': return service.listSlackImports(ctx);
    case 'get_slack_import': return service.getSlackImport(ctx, (args as { jobId: string }).jobId);
    case 'retry_slack_import': return service.retrySlackImport(ctx, (args as { jobId: string }).jobId);
    case 'preview_slack_import':
      return service.previewSlackImport(ctx, Buffer.from((args as { bytes: string }).bytes, 'base64'));
    case 'browse_spaces':
      return { spaces: await service.browseSpaces(ctx) };
    case 'join_space':
      return service.joinSpace(ctx, (args as { spaceId: string }).spaceId);
    case 'create_space': {
      const a = args as { name: string; visibility?: 'private' | 'open'; autonomous?: { dri?: string; charter?: string } };
      return { space: await service.createSpace(ctx, a.name, a.visibility, a.autonomous ? { autonomous: a.autonomous, acting: attribution } : {}) };
    }
    case 'rename_space': {
      const a = args as { spaceId: string; name: string };
      return { space: await service.renameSpace(ctx, a.spaceId, { name: a.name, ...attribution }) };
    }
    case 'set_space_agent': {
      const a = args as { spaceId: string; enabled: boolean; name?: string; homeOnly?: boolean; proactive?: boolean };
      return { space: await service.setSpaceAgent(ctx, a.spaceId, { enabled: a.enabled, ...(a.name !== undefined ? { name: a.name } : {}), ...(a.homeOnly !== undefined ? { homeOnly: a.homeOnly } : {}), ...(a.proactive !== undefined ? { proactive: a.proactive } : {}), ...attribution }) };
    }
    case 'set_space_graph': {
      const a = args as { spaceId: string; enabled: boolean };
      return { space: await service.setSpaceGraph(ctx, a.spaceId, { enabled: a.enabled, ...attribution }) };
    }
    case 'read_graph': {
      const a = args as { spaceId: string; about?: string; limit?: number };
      // An agent reads this into its context: thirty threads unless it asks for more.
      return service.getSpaceGraph(ctx, a.spaceId, { ...(a.about !== undefined ? { about: a.about } : {}), limit: a.limit ?? 30 });
    }
    case 'list_connections':
      return service.listSpaceConnections(ctx, (args as { spaceId: string }).spaceId);
    case 'list_connection_apps':
      return service.listConnectionApps(ctx, args as { search?: string; limit?: number });
    case 'list_connection_tools': {
      const { spaceId, connectionId, ...opts } = args as { spaceId: string; connectionId: string; search?: string; limit?: number };
      return { tools: await service.listConnectionTools(ctx, spaceId, connectionId, opts) };
    }
    case 'call_connection_tool': {
      const { spaceId, connectionId, ...input } = args as { spaceId: string; connectionId: string; tool?: string; arguments?: Record<string, unknown>; threadRootId?: string; reason?: string; approvalId?: string };
      return service.callConnectionTool(ctx, spaceId, connectionId, input);
    }
    case 'list_connection_calls': {
      const a = args as { spaceId: string; connectionId: string; limit?: number };
      return { calls: await service.listConnectionCalls(ctx, a.spaceId, a.connectionId, { limit: a.limit ?? 30 }) };
    }
    case 'list_connection_triggers':
      return { triggers: await service.listConnectionTriggers(ctx, (args as { app: string }).app) };
    case 'create_connection': {
      const a = args as { spaceId: string; app: string; name?: string };
      return service.createSpaceConnection(ctx, a.spaceId, { app: a.app, ...(a.name !== undefined ? { name: a.name } : {}), ...attribution });
    }
    case 'authorize_connection': {
      const a = args as { spaceId: string; connectionId: string };
      return service.authorizeSpaceConnection(ctx, a.spaceId, a.connectionId, attribution);
    }
    case 'update_connection': {
      const { spaceId, connectionId, ...change } = args as { spaceId: string; connectionId: string; name?: string; triggers?: Array<{ slug: string; config: Record<string, unknown> }>; filter?: boolean; paused?: boolean; agentAccess?: 'off' | 'read' | 'write'; askBeforeChanges?: boolean };
      return { connection: await service.updateSpaceConnection(ctx, spaceId, connectionId, { ...change, ...attribution }) };
    }
    case 'delete_connection': {
      const a = args as { spaceId: string; connectionId: string };
      await service.deleteSpaceConnection(ctx, a.spaceId, a.connectionId);
      return {};
    }
    case 'get_slack_mirror':
      return service.getSlackMirror(ctx, (args as { spaceId: string }).spaceId);
    case 'list_slack_channels': {
      const a = args as { workspaceId: string; search?: string };
      return { channels: await service.listSlackChannels(ctx, a.workspaceId, a.search) };
    }
    case 'set_slack_mirror': {
      const a = args as { spaceId: string; workspaceId: string; channelId: string };
      return { mirror: await service.setSlackMirror(ctx, a.spaceId, { workspaceId: a.workspaceId, channelId: a.channelId, ...attribution }) };
    }
    case 'remove_slack_mirror':
      await service.removeSlackMirror(ctx, (args as { spaceId: string }).spaceId);
      return {};
    case 'list_connection_events': {
      const a = args as { spaceId: string; connectionId: string; outcome?: 'pending' | 'posted' | 'skipped' | 'failed'; limit?: number };
      return { events: await service.listConnectionEvents(ctx, a.spaceId, a.connectionId, { ...(a.outcome ? { outcome: a.outcome } : {}), limit: a.limit ?? 30 }) };
    }
    case 'archive_space':
      return { space: await service.archiveSpace(ctx, (args as { spaceId: string }).spaceId, attribution) };
    case 'delete_space':
      await service.deleteSpace(ctx, (args as { spaceId: string }).spaceId);
      return { deleted: true };
    case 'unarchive_space':
      return { space: await service.unarchiveSpace(ctx, (args as { spaceId: string }).spaceId, attribution) };
    case 'set_default_space': {
      const a = args as { spaceId: string; isDefault: boolean };
      return { space: await service.setDefaultSpace(ctx, a.spaceId, { isDefault: a.isDefault, ...attribution }) };
    }
    case 'set_space_visibility': {
      const a = args as { spaceId: string; visibility: 'private' | 'open' };
      return { space: await service.setSpaceVisibility(ctx, a.spaceId, { visibility: a.visibility, ...attribution }) };
    }
    case 'remove_member': {
      const a = args as { spaceId: string; memberId: string };
      return service.removeMember(ctx, a.spaceId, a.memberId, attribution);
    }
    case 'remove_org_member':
      return { member: await service.removeOrgMember(ctx, (args as { memberId: string }).memberId, attribution) };
    case 'set_member_role': {
      const a = args as { memberId: string; role: 'admin' | 'member' };
      return { member: await service.setMemberRole(ctx, a.memberId, { role: a.role, ...attribution }) };
    }
    case 'set_member_guest': {
      const a = args as { memberId: string; guest: boolean };
      return { member: await service.setMemberGuest(ctx, a.memberId, { guest: a.guest, ...attribution }) };
    }
    case 'list_apps':
      return { apps: await service.listApps(ctx) };
    case 'read_app': {
      const a = args as { appId: string; version?: number };
      return service.readApp(ctx, a.appId, a.version);
    }
    case 'create_app':
      return { app: await service.createApp(ctx, { ...(args as NewApp), ...attribution }) };
    case 'update_app': {
      const { appId, ...patch } = args as AppPatch & { appId: string };
      return { app: await service.updateApp(ctx, appId, { ...patch, ...attribution }) };
    }
    case 'delete_app':
      await service.deleteApp(ctx, (args as { appId: string }).appId);
      return {};
    case 'read_app_data': {
      const a = args as { appId: string; scope?: AppDataScope; key?: string };
      return { entries: await service.listAppData(ctx, a.appId, { scope: a.scope, key: a.key }) };
    }
    case 'write_app_data': {
      const a = args as { appId: string; key: string; value?: unknown; scope?: AppDataScope };
      // null removes the key, as the tool says: a stored null would be one more thing a page has to tell from absent.
      if (a.value === null || a.value === undefined) {
        await service.deleteAppData(ctx, a.appId, a.key, a.scope);
        return {};
      }
      return { entry: await service.setAppData(ctx, a.appId, a.key, { value: a.value, scope: a.scope }) };
    }
    case 'get_org_settings':
      return { settings: await service.getOrgSettings(ctx) };
    case 'set_invite_policy':
      return { settings: await service.updateOrgSettings(ctx, { invitePolicy: (args as { invitePolicy: 'members' | 'admins' }).invitePolicy }) };
    case 'add_members': {
      const a = args as { spaceId: string; memberIds: string[] };
      return { memberships: await service.addMembers(ctx, a.spaceId, { memberIds: a.memberIds, ...attribution }) };
    }
    case 'leave_space': {
      const a = args as { spaceId: string };
      await service.leaveSpace(ctx, a.spaceId);
      return { left: true };
    }
    case 'create_invite': {
      const a = args as { spaceIds?: string[]; spaceId?: string; expiresInHours?: number };
      return service.createInvite(ctx, a);
    }
    case 'list_spaces': {
      const a = args as { includeDirect?: boolean };
      const spaces = await service.listSpaces(ctx, { includeDirect: a.includeDirect ?? false });
      return {
        spaces: await Promise.all(
          spaces.map(async (space) => ({
            id: space.id,
            name: space.name,
            kind: space.kind,
            visibility: space.visibility,
            ...(space.participants ? { participants: space.participants, self: space.participants.length === 1 } : {}),
            memberCount: (await service.listMembers(ctx, space.id)).length,
            assets: await service.listAssets(ctx, space.id),
          })),
        ),
        groupChat: false,
      };
    }
    case 'read_stream': {
      const a = args as { spaceId: string; beforeOffset?: number; afterOffset?: number; aroundOffset?: number; limit?: number; includeReplies?: boolean; format?: ReadFormat };
      const { messages, topics, hasMore, hasMoreAfter } = await service.listStream(ctx, a.spaceId, {
        ...(a.includeReplies ? { replies: true } : {}),
        ...(a.beforeOffset !== undefined ? { beforeOffset: a.beforeOffset } : {}),
        ...(a.afterOffset !== undefined ? { afterOffset: a.afterOffset } : {}),
        ...(a.aroundOffset !== undefined ? { aroundOffset: a.aroundOffset } : {}),
        limit: a.limit ?? 50,
      });
      const names = await rosterNames(service, ctx, a.spaceId);
      const spaceNames = await spaceNamesFor(service, ctx);
      // Truncation is stated, never silent: the tool description tells the
      // agent to page back with beforeOffset before summarising.
      const relabelled = messages.map((m) => relabel(m, names, spaceNames));
      if (a.format === 'text') return { format: 'text', text: streamText(relabelled, topics, names, hasMore, hasMoreAfter), truncated: hasMore, truncatedAfter: hasMoreAfter };
      return { messages: relabelled, topics, truncated: hasMore, truncatedAfter: hasMoreAfter };
    }
    case 'read_thread': {
      const a = args as { spaceId: string; rootMessageId: string; beforeOffset?: number; afterOffset?: number; aroundOffset?: number; limit?: number; format?: ReadFormat };
      const { root, topic, messages, hasMore, hasMoreAfter } = await service.listThread(ctx, a.spaceId, a.rootMessageId, {
        ...(a.beforeOffset !== undefined ? { beforeOffset: a.beforeOffset } : {}),
        ...(a.afterOffset !== undefined ? { afterOffset: a.afterOffset } : {}),
        ...(a.aroundOffset !== undefined ? { aroundOffset: a.aroundOffset } : {}),
        limit: a.limit ?? 50,
      });
      const names = await rosterNames(service, ctx, a.spaceId);
      const spaceNames = await spaceNamesFor(service, ctx);
      if (a.format === 'text') {
        const text = threadText(relabel(root, names, spaceNames), topic, messages.map((m) => relabel(m, names, spaceNames)), names, hasMore, hasMoreAfter);
        return { format: 'text', text, truncated: hasMore, truncatedAfter: hasMoreAfter };
      }
      return { root: relabel(root, names, spaceNames), topic, messages: messages.map((m) => relabel(m, names, spaceNames)), truncated: hasMore, truncatedAfter: hasMoreAfter };
    }
    case 'read_activity': {
      const a = args as { kinds?: ActivityKind[]; spaceId?: string; unread?: boolean; cursor?: string; limit?: number };
      const page = await service.activity(ctx, {
        ...(a.kinds ? { kinds: a.kinds } : {}),
        ...(a.spaceId !== undefined ? { spaceId: a.spaceId } : {}),
        ...(a.unread !== undefined ? { unread: a.unread } : {}),
        ...(a.cursor !== undefined ? { cursor: a.cursor } : {}),
        limit: a.limit ?? 30,
      });
      // The page names everyone on it: every body relabelled, every actor
      // named, so the agent never looks up a name to say who wanted their person.
      const names = new Map(Object.entries(page.names));
      const spaceNames = await spaceNamesFor(service, ctx);
      return {
        items: page.items.map((item: ActivityItem) => ({
          ...item,
          message: relabel(item.message, names, spaceNames),
          actors: item.actors.map((actor) => ({ ...actor, displayName: names.get(actor.memberId) ?? actor.memberId })),
        })),
        truncated: page.nextCursor !== undefined,
        ...(page.nextCursor !== undefined ? { cursor: page.nextCursor } : {}),
      };
    }
    case 'mark_all_read': {
      const a = args as { spaceId?: string };
      return service.readAll(ctx, a.spaceId !== undefined ? { spaceId: a.spaceId } : {});
    }
    case 'read_asset': {
      const a = args as { spaceId: string; assetId: string; version?: number };
      return service.readAsset(ctx, a.spaceId, a.assetId, a.version);
    }
    case 'create_asset': {
      const a = args as { spaceId: string; path: string; newContent?: string; blob?: string; reason: string };
      // One-of lives here rather than in the JSON schema (kept plain on purpose).
      if ((a.newContent === undefined) === (a.blob === undefined)) {
        throw new HarborError('invalid_request', 'provide exactly one of newContent (text) or blob (an uploaded sha256)');
      }
      return service.createAsset(ctx, a.spaceId, {
        path: a.path,
        ...(a.blob !== undefined ? { blob: a.blob } : { newContent: a.newContent! }),
        reason: a.reason, // required on this face (CONTRACT.md decision 5)
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
    }
    case 'propose_change': {
      const a = args as {
        spaceId: string;
        assetId: string;
        baseVersion: number;
        newContent?: string;
        blob?: string;
        reason: string;
      };
      // One-of lives here rather than in the JSON schema (kept plain on purpose).
      if ((a.newContent === undefined) === (a.blob === undefined)) {
        throw new HarborError('invalid_request', 'provide exactly one of newContent (text) or blob (an uploaded sha256)');
      }
      return service.proposeChange(ctx, a.spaceId, {
        assetId: a.assetId,
        baseVersion: a.baseVersion,
        ...(a.blob !== undefined ? { blob: a.blob } : { newContent: a.newContent! }),
        reason: a.reason, // required on this face (CONTRACT.md decision 5)
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
    }
    case 'move_asset': {
      const a = args as { spaceId: string; assetId: string; toPath: string; baseVersion: number; reason: string };
      return service.moveAsset(ctx, a.spaceId, {
        assetId: a.assetId,
        toPath: a.toPath,
        baseVersion: a.baseVersion,
        reason: a.reason, // required on this face (CONTRACT.md decision 5)
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
    }
    case 'delete_asset': {
      const a = args as { spaceId: string; assetId: string; baseVersion: number; reason: string };
      return service.deleteAsset(ctx, a.spaceId, {
        assetId: a.assetId,
        baseVersion: a.baseVersion,
        reason: a.reason, // required on this face (CONTRACT.md decision 5)
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
    }
    case 'post_message': {
      const a = args as {
        spaceId: string;
        threadRoot?: string;
        calendarEntryId?: string;
        taskId?: string;
        body: string;
        summary?: string;
        poll?: z.infer<typeof NewPoll>;
        agentOptions?: Record<string, Record<string, string | boolean>>;
        session?: { title: string };
      };
      const { message, invocations } = await service.postMessage(ctx, a.spaceId, {
        ...(a.threadRoot ? { threadRoot: a.threadRoot } : {}),
        ...(a.calendarEntryId ? { calendarEntryId: a.calendarEntryId } : {}),
        ...(a.taskId ? { taskId: a.taskId } : {}),
        body: a.body,
        ...(a.summary ? { summary: a.summary } : {}),
        ...(a.poll !== undefined ? { poll: a.poll } : {}),
        ...(a.agentOptions ? { agentOptions: a.agentOptions } : {}),
        ...(a.session ? { session: a.session } : {}),
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
      return {
        messageId: message.id,
        ...(message.threadRoot !== undefined ? { threadRoot: message.threadRoot } : {}),
        // A refused hand-off comes back to the agent that posted it (spec §8).
        ...(invocations.length > 0
          ? { invocations: invocations.map((i) => ({ agentId: i.agentId, state: i.state, ...(i.refusal ? { refusal: i.refusal } : {}) })) }
          : {}),
      };
    }
    case 'get_invocations': {
      const a = args as { spaceId: string; threadRootId?: string };
      return { invocations: await service.listInvocations(ctx, a.spaceId, a.threadRootId) };
    }
    case 'list_my_invocations': {
      const invocations = await service.listAgentInvocations(ctx);
      // Reading its work answers a waiting signal test (2026-12-17, Muse).
      await service.agentReadWork(ctx);
      // Each with its recent conversation (2026-12-17, Muse): a woken agent answers from one call.
      const spaceNames = invocations.length > 0 ? await spaceNamesFor(service, ctx) : new Map<string, string>();
      return {
        invocations: await Promise.all(invocations.map(async (inv) => {
          try {
            const { spaceId, threadRootId } = inv.conversation;
            const { root, topic, messages, hasMore } = await service.listThread(ctx, spaceId, threadRootId, { limit: RECENT_THREAD_MESSAGES });
            const names = await rosterNames(service, ctx, spaceId);
            return { ...inv, thread: threadText(relabel(root, names, spaceNames), topic, messages.map((m) => relabel(m, names, spaceNames)), names, hasMore, false) };
          } catch {
            return inv; // a thread it can no longer read: the work still lists
          }
        })),
      };
    }
    case 'update_invocation': {
      const a = args as { invocationId: string; state: 'working' | 'waiting' | 'done' | 'failed'; activity?: string; error?: string; reply?: string };
      if (a.reply !== undefined && a.state !== 'done') throw new HarborError('invalid_request', 'a reply goes with state done');
      // A woken run claims its work by saying it started (2026-12-09): pending is acknowledged first, so one call does both.
      const claimed = await service.acknowledgeInvocation(ctx, a.invocationId);
      // Answer and finish in one call (2026-12-17, Muse): the reply is posted in the invocation's thread first.
      if (a.reply !== undefined) {
        await service.postMessage(ctx, claimed.conversation.spaceId, { threadRoot: claimed.conversation.threadRootId, body: a.reply, actingMode: actor.actingMode });
      }
      if (a.state === 'working' && !a.activity) return { invocation: claimed };
      if (a.state === 'waiting' && !a.activity) throw new HarborError('invalid_request', 'say what you are waiting for in activity');
      const update: InvocationUpdate = a.state === 'working' ? { state: 'working', activity: a.activity! }
        : a.state === 'waiting' ? { state: 'waiting', activity: a.activity! }
        : a.state === 'failed' ? { state: 'failed', ...(a.error ? { error: a.error } : {}) }
        : { state: 'done' };
      return { invocation: await service.updateInvocation(ctx, a.invocationId, update) };
    }
    case 'stop_invocation':
      return { invocation: await service.cancelInvocation(ctx, (args as { invocationId: string }).invocationId) };
    case 'edit_message': {
      const a = args as { spaceId: string; messageId: string; body: string; summary?: string | null };
      return {
        message: await service.editMessage(ctx, a.spaceId, a.messageId, {
          body: a.body,
          ...(a.summary !== undefined ? { summary: a.summary } : {}),
          ...attribution,
        }),
      };
    }
    case 'delete_message': {
      const a = args as { spaceId: string; messageId: string };
      return { message: await service.deleteMessage(ctx, a.spaceId, a.messageId, attribution) };
    }
    case 'react': {
      const a = args as { spaceId: string; messageId: string; emoji: string; action: 'add' | 'remove' };
      return {
        message: await service.reactToMessage(ctx, a.spaceId, a.messageId, {
          emoji: a.emoji,
          action: a.action,
          ...attribution,
        }),
      };
    }
    case 'vote_poll': {
      const a = args as { spaceId: string; messageId: string; answerId: number; action: 'add' | 'remove' };
      return {
        message: await service.votePoll(ctx, a.spaceId, a.messageId, {
          answerId: a.answerId,
          action: a.action,
          ...attribution,
        }),
      };
    }
    case 'end_poll': {
      const a = args as { spaceId: string; messageId: string };
      return { message: await service.endPoll(ctx, a.spaceId, a.messageId, attribution) };
    }
    // --- the space calendar (2026-11-28, "channel calendar" in rowboat) ----------
    case 'list_calendar_entries': {
      const a = args as { spaceId?: string; from?: string; to?: string };
      // With no range, the next thirty days: what an agent asking "what is planned" means.
      const from = a.from ?? service.now();
      const to = a.to ?? new Date(Date.parse(from) + 30 * 86_400_000).toISOString();
      return a.spaceId ? service.listCalendarEntries(ctx, a.spaceId, { from, to }) : service.allCalendarEntries(ctx, { from, to });
    }
    case 'create_calendar_entry': {
      const { spaceId, ...entry } = args as Omit<NewCalendarEntry, 'actingMode' | 'agentName'> & { spaceId: string };
      return calendarWritten(await service.createCalendarEntry(ctx, spaceId, { ...entry, ...attribution }));
    }
    case 'update_calendar_entry': {
      const { spaceId, entryId, ...patch } = args as Omit<CalendarEntryPatch, 'actingMode' | 'agentName'> & { spaceId: string; entryId: string };
      return calendarWritten(await service.updateCalendarEntry(ctx, spaceId, entryId, { ...patch, ...attribution }));
    }
    case 'delete_calendar_entry': {
      const a = args as { spaceId: string; entryId: string };
      return calendarWritten(await service.deleteCalendarEntry(ctx, a.spaceId, a.entryId, attribution));
    }
    // --- tasks (2026-12-01, "pods, org charts and tasks" in rowboat) --------------
    case 'list_tasks': {
      const a = args as { spaceId?: string; status?: TaskStatus[]; assignee?: string; finishedSince?: string };
      if (!a.spaceId) return service.allTasks(ctx, a.finishedSince ? { finishedSince: a.finishedSince } : {});
      return service.listTasks(ctx, a.spaceId, { ...(a.status ? { status: a.status } : {}), ...(a.assignee ? { assignee: a.assignee } : {}) });
    }
    case 'list_my_tasks':
      return service.myTasks(ctx);
    case 'read_task': {
      const a = args as { spaceId: string; taskId: string };
      return service.getTask(ctx, a.spaceId, a.taskId);
    }
    case 'create_task': {
      const { spaceId, ...task } = args as Omit<NewTask, 'actingMode' | 'agentName'> & { spaceId: string };
      return taskWritten(await service.createTask(ctx, spaceId, { ...task, ...attribution }));
    }
    case 'update_task': {
      const { spaceId, taskId, ...patch } = args as Omit<TaskPatch, 'actingMode' | 'agentName'> & { spaceId: string; taskId: string };
      return taskWritten(await service.updateTask(ctx, spaceId, taskId, { ...patch, ...attribution }));
    }
    case 'take_task': {
      const a = args as { spaceId: string; taskId: string };
      const taken = await service.takeTask(ctx, a.spaceId, a.taskId, attribution);
      return { ...taskWritten(taken), taken: taken.taken };
    }
    // --- autonomous spaces (2026-12-02, "autonomous channels") --------------------
    case 'set_autonomy': {
      const a = args as { spaceId: string; dri: string | null; charter?: string };
      return { space: await service.setAutonomy(ctx, a.spaceId, { dri: a.dri, ...(a.charter ? { charter: a.charter } : {}), ...attribution }) };
    }
    case 'set_reports_to': {
      const a = args as { spaceId: string; reportsTo: string | null; agent?: string };
      return { space: await service.setReportsTo(ctx, a.spaceId, { spaceId: a.reportsTo, ...(a.agent ? { agent: a.agent } : {}), ...attribution }) };
    }
    case 'read_reporting':
      return service.getReporting(ctx, (args as { spaceId: string }).spaceId);
    case 'read_chart':
      return service.getChart(ctx);
    case 'propose_chart': {
      const a = args as { spaceId: string; ops?: ChartOp[]; template?: ChartTemplateId; leads?: string; note?: string; threadRoot?: string };
      const { proposal, message, invocations } = await service.proposeChart(ctx, a.spaceId, {
        ...(a.ops ? { ops: a.ops } : {}),
        ...(a.template ? { template: a.template } : {}),
        ...(a.leads ? { leads: a.leads } : {}),
        ...(a.note ? { note: a.note } : {}),
        ...(a.threadRoot ? { threadRoot: a.threadRoot } : {}),
        ...attribution,
      });
      return {
        proposal,
        messageId: message.id,
        ...(invocations.length > 0 ? { invocations: invocations.map((i) => ({ agentId: i.agentId, state: i.state, ...(i.refusal ? { refusal: i.refusal } : {}) })) } : {}),
      };
    }
    case 'restore_asset': {
      const a = args as { spaceId: string; assetId: string; reason: string };
      return service.restoreAsset(ctx, a.spaceId, {
        assetId: a.assetId,
        reason: a.reason, // required on this face (CONTRACT.md decision 5)
        ...attribution,
      });
    }
    case 'pin_asset': {
      const a = args as { spaceId: string; assetId: string; pinned: boolean };
      return service.pinAsset(ctx, a.spaceId, { assetId: a.assetId, pinned: a.pinned, ...attribution });
    }
    case 'asset_history': {
      const a = args as { spaceId: string; assetId?: string; beforeOffset?: number; limit?: number };
      const changeSets = await service.assetHistory(ctx, a.spaceId, {
        ...(a.assetId !== undefined ? { assetId: a.assetId } : {}),
        ...(a.beforeOffset !== undefined ? { beforeOffset: a.beforeOffset } : {}),
        ...(a.limit !== undefined ? { limit: a.limit } : {}),
      });
      return { changeSets };
    }
    case 'diff': {
      const a = args as { spaceId: string; assetId: string; from: number; to: number };
      return { unified: await service.diff(ctx, a.spaceId, a.assetId, a.from, a.to) };
    }
    case 'list_topics': {
      const a = args as { spaceId: string; includeArchived?: boolean };
      return { topics: await service.listTopics(ctx, a.spaceId, a.includeArchived ?? false) };
    }
    case 'create_topic': {
      const a = args as { spaceId: string; rootMessageId?: string; title: string; body?: string; documentAssetId?: string };
      // One-of lives here rather than in the JSON schema (kept plain on purpose).
      if ((a.rootMessageId === undefined) === (a.body === undefined)) {
        throw new HarborError('invalid_request', 'provide exactly one of rootMessageId (promote a thread) or body (post + annotate)');
      }
      const { topic, rootMessage } = await service.createTopic(ctx, a.spaceId, {
        ...(a.rootMessageId !== undefined ? { rootMessageId: a.rootMessageId } : {}),
        title: a.title,
        ...(a.body !== undefined ? { body: a.body } : {}),
        ...(a.documentAssetId !== undefined ? { documentAssetId: a.documentAssetId } : {}),
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
      return { topic, rootMessageId: rootMessage.id };
    }
    case 'manage_topic': {
      const a = args as {
        spaceId: string;
        topicId: string;
        action: 'retitle' | 'archive' | 'unarchive' | 'remove' | 'attach_document' | 'detach_document';
        title?: string;
        assetId?: string;
      };
      const attribution = {
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      };
      let action: Parameters<HarborService['manageTopic']>[3];
      if (a.action === 'retitle') {
        if (!a.title) throw new HarborError('invalid_request', 'retitle needs a title');
        action = { action: 'retitle', title: a.title, ...attribution };
      } else if (a.action === 'attach_document') {
        if (!a.assetId) throw new HarborError('invalid_request', 'attach_document needs an assetId');
        action = { action: 'attach_document', assetId: a.assetId, ...attribution };
      } else {
        action = { action: a.action, ...attribution };
      }
      return { topic: await service.manageTopic(ctx, a.spaceId, a.topicId, action) };
    }
    case 'archive_thread': {
      const a = args as { spaceId: string; rootMessageId: string; archived?: boolean };
      const root = await service.archiveThread(ctx, a.spaceId, a.rootMessageId, {
        archived: a.archived ?? true,
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
      return { root };
    }
    case 'list_archived_threads': {
      const a = args as { spaceId: string };
      return { threads: await service.listArchivedThreads(ctx, a.spaceId) };
    }
    case 'set_session': {
      const a = args as { spaceId: string; rootMessageId: string; title: string | null };
      const root = await service.setSession(ctx, a.spaceId, a.rootMessageId, {
        session: a.title === null ? null : { title: a.title },
        actingMode: actor.actingMode,
        ...(actor.agentName ? { agentName: actor.agentName } : {}),
      });
      return { root };
    }
    case 'list_my_threads':
      return { threads: await service.myThreads(ctx, { archived: (args as { archived?: boolean }).archived === true }) };
    // --- super agents (spec §4 Agent members, 2026-11-02) ----------------------
    case 'create_agent':
      return service.superAgentCreate(ctx, args as { spaceId: string; threadRootId: string; displayName: string; kind: string; connection?: string; reason: string });
    case 'complete_agent_setup':
      return service.superAgentCompleteSetup(ctx, args as CompleteSetupInput);
    case 'delete_agent':
      return service.superAgentDelete(ctx, args as { spaceId: string; threadRootId: string; agentId: string; reason: string });
    case 'search_space': {
      const a = args as { spaceId?: string; query: string; kinds?: SearchKind[]; limit?: number; format?: ReadFormat };
      const found = await service.search(ctx, a.spaceId, a.query, {
        ...(a.kinds !== undefined ? { kinds: a.kinds } : {}),
        ...(a.limit !== undefined ? { limit: a.limit } : {}),
      });
      if (a.format !== 'text') return found;
      // A search spans spaces, so authors are named from the whole org.
      const names = new Map((await service.listOrgMembers(ctx)).map((m) => [m.id, m.displayName]));
      return { format: 'text', text: searchText(found, names, await spaceNamesFor(service, ctx)), truncated: found.truncated };
    }
    default:
      throw new HarborError('invalid_request', `unknown tool ${name}`);
  }
}

// The agent never trusts a mention token's label: every body it reads has
// its labels re-resolved from the roster's current names (protocol
// mentions.ts). Ids stay; a departed member keeps their last label.
async function rosterNames(service: HarborService, ctx: ActorCtx, spaceId: string): Promise<Map<string, string>> {
  return new Map((await service.listMembers(ctx, spaceId)).map((m) => [m.id, m.displayName]));
}

/**
 * Space tokens relabel from the caller's own listing; a space they are not in
 * keeps its label, and so does a DM — its stored name is a placeholder, the
 * person is the name, and only the client knows how to say that.
 */
async function spaceNamesFor(service: HarborService, ctx: ActorCtx): Promise<Map<string, string>> {
  return new Map((await service.listSpaces(ctx)).map((s) => [s.id, s.name]));
}

function relabel(message: Message, names: ReadonlyMap<string, string>, spaceNames?: ReadonlyMap<string, string>): Message {
  return {
    ...message,
    body: relabelMentions(message.body, names, spaceNames),
    ...(message.summary ? { summary: relabelMentions(message.summary, names, spaceNames) } : {}),
  };
}
