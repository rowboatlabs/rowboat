import fs from 'fs';
import path from 'path';
import { messageUrl, type Member, type Message, type Space, type Topic } from '@rowboat/spaces-protocol';
import { WorkDir } from '../../config/config.js';
import { listOrgs, getClient, type OrgRecord } from '../../spaces/orgs.js';
import { serviceLogger } from '../../services/service_logger.js';
import { knowledgeSourcesRepo } from './repo.js';
import type { KnowledgeSourceConfig } from './types.js';

// Spaces → brain (2026-12-15, "spaces in brain"): an opt-in knowledge source
// that mirrors the threads of the shared spaces you are in as one markdown
// file per thread, which the graph builder then reads like any file source.
// A thread is the unit because a single chat line rarely means anything on
// its own; the file is rewritten whenever the thread gets a new message, and
// the graph builder's hash check re-reads it. DMs are left out: they are
// private conversations, not team knowledge.

const DEFAULT_SYNC_INTERVAL_MS = 5 * 60 * 1000;
/** Messages read the first time a space is seen — recent context, not the whole history. */
const DEFAULT_BACKFILL_MESSAGES = 100;
const PAGE_LIMIT = 200;
/** Pages read per space per sync; the rest waits for the next sync. */
const MAX_PAGES_PER_SPACE = 5;
const MAX_THREAD_MESSAGES = 200;
const MAX_BODY_CHARS = 4000;
const STATE_FILE = path.join(WorkDir, 'spaces_knowledge_sync_state.json');

export const SPACES_KNOWLEDGE_SOURCE_ID = 'spaces';

type SpacesSyncState = {
    lastSyncAt?: string;
    lastStatus?: 'ok' | 'error';
    lastError?: string;
    /** `<orgId>:<spaceId>` → highest stream offset already mirrored. */
    cursors: Record<string, number>;
};

function loadState(): SpacesSyncState {
    try {
        if (fs.existsSync(STATE_FILE)) {
            const parsed = JSON.parse(fs.readFileSync(STATE_FILE, 'utf-8')) as Partial<SpacesSyncState>;
            return { cursors: {}, ...parsed };
        }
    } catch (error) {
        console.error('[SpacesKnowledge] Failed to load state:', error);
    }
    return { cursors: {} };
}

function saveState(state: SpacesSyncState): void {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2), 'utf-8');
}

function isDue(source: KnowledgeSourceConfig, state: SpacesSyncState): boolean {
    if (!state.lastSyncAt) return true;
    const last = Date.parse(state.lastSyncAt);
    return !Number.isFinite(last) || Date.now() - last >= (source.intervalMs ?? DEFAULT_SYNC_INTERVAL_MS);
}

function safeSegment(value: string): string {
    return value.replace(/[\\/*?:"<>|#\s]+/g, '_').replace(/_+/g, '_').replace(/^_+|_+$/g, '').slice(0, 120) || 'unknown';
}

/** Mention and space tokens read as plain `@Name` / `#Space` — the ids mean nothing to the note writer. */
export function plainBody(body: string): string {
    const text = body
        .replace(/\[(@[^\]]+)\]\(#member:[^)]*\)/g, '$1')
        .replace(/\[@here\]\(#here\)/g, '@here')
        .replace(/\[(#[^\]]+)\]\(#space:[^)]*\)/g, '$1')
        .trim();
    return text.length > MAX_BODY_CHARS ? `${text.slice(0, MAX_BODY_CHARS)}…` : text;
}

function authorName(message: Message, names: Map<string, string>): string {
    const name = names.get(message.author.memberId) ?? message.author.memberId;
    return message.author.agentName && message.author.actingMode === 'agent' ? `${name} (via ${message.author.agentName})` : name;
}

/** One thread as the markdown the graph builder reads. Null when nothing in it is left to read. */
export function threadMarkdown(input: {
    org: Pick<OrgRecord, 'id' | 'name' | 'address'>;
    space: Pick<Space, 'id' | 'name'>;
    root: Message;
    topic: Pick<Topic, 'title'> | null;
    replies: Message[];
    names: Map<string, string>;
}): string | null {
    const { org, space, root, topic, replies, names } = input;
    const live = [root, ...replies].filter(m => m.body.trim().length > 0);
    if (live.length === 0) return null;
    const last = live[live.length - 1]!;
    const title = topic?.title ?? `Thread in #${space.name}`;
    // The org's https link, not a rowboat:// deep link (2026-12-15): the
    // desktop opens it in-app (main.ts openOrgLinkInApp), and it still works
    // from a browser or the phone when a note is read elsewhere.
    const url = messageUrl(org.address, space.id, root.id);
    const participants = [...new Set(live.map(m => authorName(m, names)))];

    const frontmatter = [
        '---',
        'source: spaces',
        `source_id: ${SPACES_KNOWLEDGE_SOURCE_ID}`,
        `external_id: ${JSON.stringify(`${org.id}:${space.id}:${root.id}`)}`,
        `version: ${JSON.stringify(String(last.offset))}`,
        `occurred_at: ${JSON.stringify(last.postedAt)}`,
        `url: ${JSON.stringify(url)}`,
        '---',
        '',
    ].join('\n');

    const lines = [
        `# ${title}`,
        '',
        `**Org:** ${org.name}`,
        `**Space:** #${space.name}`,
        `**Participants:** ${participants.join(', ')}`,
        `**Started:** ${root.postedAt}`,
        `**Last message:** ${last.postedAt}`,
        `**Link:** ${url}`,
        '',
        '## Messages',
        '',
    ];
    for (const message of live) {
        lines.push(`### ${authorName(message, names)} — ${message.postedAt}`, '', plainBody(message.body), '');
    }
    return `${frontmatter}${lines.join('\n')}`;
}

function writeIfChanged(filePath: string, content: string): boolean {
    try {
        if (fs.existsSync(filePath) && fs.readFileSync(filePath, 'utf-8') === content) return false;
    } catch {
        // Fall through and rewrite.
    }
    fs.mkdirSync(path.dirname(filePath), { recursive: true });
    fs.writeFileSync(filePath, content, 'utf-8');
    return true;
}

/** The thread roots that got a message since the cursor, and the new cursor. */
async function touchedThreads(
    org: OrgRecord,
    space: Space,
    cursor: number | undefined,
    backfill: number,
): Promise<{ roots: Set<string>; cursor: number }> {
    const client = getClient(org.id);
    const roots = new Set<string>();
    let next = cursor ?? 0;
    const note = (messages: Message[]) => {
        for (const m of messages) {
            roots.add(m.threadRoot ?? m.id);
            next = Math.max(next, m.offset);
        }
    };

    if (cursor === undefined) {
        // First sight of this space: the newest page only.
        const page = await client.listStream(space.id, { replies: true, limit: Math.min(Math.max(backfill, 1), PAGE_LIMIT) });
        note(page.messages);
        return { roots, cursor: next };
    }

    for (let i = 0; i < MAX_PAGES_PER_SPACE; i++) {
        const page = await client.listStream(space.id, { replies: true, afterOffset: next, limit: PAGE_LIMIT });
        note(page.messages);
        if (!page.hasMoreAfter || page.messages.length === 0) break;
    }
    return { roots, cursor: next };
}

async function syncOrg(org: OrgRecord, source: KnowledgeSourceConfig, state: SpacesSyncState): Promise<string[]> {
    const client = getClient(org.id);
    const spaces = (await client.listSpaces()).filter(space => space.kind !== 'direct' && !space.archived);
    if (spaces.length === 0) return [];

    const names = new Map((await client.listOrgMembers()).map((m: Member) => [m.id, m.displayName]));
    const backfill = Number(source.filters?.backfillMessages ?? DEFAULT_BACKFILL_MESSAGES);
    const artifactRoot = path.join(WorkDir, source.artifactDir || path.join('knowledge_sources', 'spaces'));
    const written: string[] = [];

    for (const space of spaces) {
        const key = `${org.id}:${space.id}`;
        const { roots, cursor } = await touchedThreads(org, space, state.cursors[key], backfill);
        for (const rootId of roots) {
            const thread = await client.listThread(space.id, rootId, { limit: MAX_THREAD_MESSAGES });
            const content = threadMarkdown({ org, space, root: thread.root, topic: thread.topic, replies: thread.messages, names });
            if (!content) continue;
            // Ids, not names, in the path: a renamed space keeps its files.
            const filePath = path.join(artifactRoot, safeSegment(org.id), safeSegment(space.id), `${safeSegment(thread.root.id)}.md`);
            if (writeIfChanged(filePath, content)) written.push(filePath);
        }
        // Advance per space, so a failure later in the org keeps this progress.
        state.cursors[key] = cursor;
    }
    return written;
}

function enabledSource(): KnowledgeSourceConfig | undefined {
    return knowledgeSourcesRepo
        .listEnabledSources()
        .find(source => source.id === SPACES_KNOWLEDGE_SOURCE_ID && source.provider === 'spaces');
}

/** Mirror every signed-in org's shared-space threads into artifact files. No-op unless the Spaces source is on. */
export async function syncSpacesKnowledgeSource(): Promise<string[]> {
    const source = enabledSource();
    if (!source) return [];
    const state = loadState();
    if (!isDue(source, state)) return [];
    const orgs = listOrgs();
    if (orgs.length === 0) return [];

    const run = await serviceLogger.startRun({ service: 'spaces', message: 'Syncing Spaces into knowledge', trigger: 'timer' });
    const written: string[] = [];
    const errors: string[] = [];

    for (const org of orgs) {
        try {
            written.push(...(await syncOrg(org, source, state)));
        } catch (error) {
            // One unreachable org must not stop the others.
            const message = error instanceof Error ? error.message : String(error);
            errors.push(`${org.name}: ${message}`);
            console.error(`[SpacesKnowledge] Sync failed for org ${org.name}:`, message);
        }
        saveState(state);
    }

    state.lastSyncAt = new Date().toISOString();
    state.lastStatus = errors.length > 0 ? 'error' : 'ok';
    state.lastError = errors.length > 0 ? errors.join('; ') : undefined;
    saveState(state);

    if (written.length > 0) {
        await serviceLogger.log({
            type: 'changes_identified',
            service: run.service,
            runId: run.runId,
            level: 'info',
            message: `Spaces updates: ${written.length} thread${written.length === 1 ? '' : 's'}`,
            counts: { threads: written.length },
            items: written.slice(0, 20).map(file => path.relative(WorkDir, file)),
            truncated: written.length > 20,
        });
    }
    await serviceLogger.log({
        type: 'run_complete',
        service: run.service,
        runId: run.runId,
        level: errors.length > 0 ? 'error' : 'info',
        message: errors.length > 0 ? `Spaces sync finished with errors: ${errors.join('; ')}` : 'Spaces sync complete',
        durationMs: Date.now() - run.startedAt,
        outcome: errors.length > 0 ? 'error' : written.length > 0 ? 'ok' : 'idle',
        summary: { threads: written.length },
    });
    return written;
}
