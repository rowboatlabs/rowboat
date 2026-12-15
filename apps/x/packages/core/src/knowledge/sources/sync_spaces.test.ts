import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { KnowledgeSourceConfig } from './types.js';

// WorkDir resolves when config.js loads, so the override comes first and the
// module under test is imported dynamically (as in sync_slack.test.ts).
const tmpWorkDir = fs.mkdtempSync(path.join(os.tmpdir(), 'spaces-sync-test-'));
process.env.ROWBOAT_WORKDIR = tmpWorkDir;

const source: KnowledgeSourceConfig = {
    id: 'spaces',
    provider: 'spaces',
    enabled: true,
    artifactDir: 'knowledge_sources/spaces',
    syncMode: 'poll',
    intervalMs: 5 * 60 * 1000,
    scopes: [],
};
let sources: KnowledgeSourceConfig[] = [source];

vi.mock('./repo.js', () => ({
    knowledgeSourcesRepo: { listEnabledSources: vi.fn(() => sources) },
}));

vi.mock('../../services/service_logger.js', () => ({
    serviceLogger: {
        startRun: vi.fn(async () => ({ service: 'spaces', runId: 'test-run', startedAt: Date.now() })),
        log: vi.fn(async () => { }),
    },
}));

type Msg = { id: string; spaceId: string; threadRoot?: string; body: string; postedAt: string; offset: number; author: { memberId: string; actingMode: 'direct' | 'agent'; agentName?: string } };
const msg = (id: string, offset: number, body: string, threadRoot?: string, memberId = 'm-ana'): Msg => ({
    id, spaceId: 'sp-eng', body, offset, postedAt: `2026-12-15T10:00:0${offset % 10}.000Z`, author: { memberId, actingMode: 'direct' }, ...(threadRoot ? { threadRoot } : {}),
});

let conversation: Msg[] = [];
const client = {
    listSpaces: vi.fn(async () => [
        { id: 'sp-eng', name: 'eng', kind: 'shared', archived: false },
        { id: 'sp-dm', name: 'dm', kind: 'direct', archived: false },
        { id: 'sp-old', name: 'old', kind: 'shared', archived: true },
    ]),
    listOrgMembers: vi.fn(async () => [{ id: 'm-ana', displayName: 'Ana' }, { id: 'm-bo', displayName: 'Bo' }]),
    listStream: vi.fn(async (spaceId: string, opts: { afterOffset?: number; limit?: number }) => {
        const rows = conversation.filter(m => m.spaceId === spaceId && (opts.afterOffset === undefined || m.offset > opts.afterOffset));
        const limit = opts.limit ?? 50;
        const page = opts.afterOffset === undefined ? rows.slice(-limit) : rows.slice(0, limit);
        return { messages: page, topics: [], hasMore: false, hasMoreAfter: opts.afterOffset !== undefined && rows.length > limit, readOffset: 0, events: [] };
    }),
    listThread: vi.fn(async (_spaceId: string, rootId: string) => ({
        root: conversation.find(m => m.id === rootId)!,
        topic: rootId === 'r1' ? { title: 'Decide: launch cut' } : null,
        messages: conversation.filter(m => m.threadRoot === rootId),
        hasMore: false,
        readOffset: null,
        following: false,
    })),
};

vi.mock('../../spaces/orgs.js', () => ({
    listOrgs: vi.fn(() => [{ id: 'org-1', name: 'Acme', address: 'acme.rowboat.space' }]),
    getClient: vi.fn(() => client),
}));

let mod: typeof import('./sync_spaces.js');
const stateFile = path.join(tmpWorkDir, 'spaces_knowledge_sync_state.json');
const threadFile = (root: string) => path.join(tmpWorkDir, 'knowledge_sources', 'spaces', 'org-1', 'sp-eng', `${root}.md`);

beforeAll(async () => {
    mod = await import('./sync_spaces.js');
});

afterAll(() => {
    fs.rmSync(tmpWorkDir, { recursive: true, force: true });
});

beforeEach(() => {
    sources = [source];
    conversation = [
        msg('r1', 1, 'Ship on Friday? cc [@Bo](#member:m-bo)'),
        msg('a1', 2, 'Friday works for me', 'r1', 'm-bo'),
        msg('r2', 3, 'Lunch?'),
    ];
    fs.rmSync(path.join(tmpWorkDir, 'knowledge_sources'), { recursive: true, force: true });
    fs.rmSync(stateFile, { force: true });
    vi.clearAllMocks();
});

describe('syncSpacesKnowledgeSource', () => {
    it('does nothing while the source is off', async () => {
        sources = [];
        expect(await mod.syncSpacesKnowledgeSource()).toEqual([]);
        expect(client.listSpaces).not.toHaveBeenCalled();
    });

    it('writes one file per thread of the shared, live spaces only', async () => {
        const written = await mod.syncSpacesKnowledgeSource();
        expect(written.sort()).toEqual([threadFile('r1'), threadFile('r2')].sort());
        expect(client.listStream).toHaveBeenCalledTimes(1);
        expect(client.listStream).toHaveBeenCalledWith('sp-eng', expect.objectContaining({ replies: true }));

        const content = fs.readFileSync(threadFile('r1'), 'utf-8');
        expect(content).toContain('source: spaces');
        expect(content).toContain('# Decide: launch cut');
        expect(content).toContain('**Participants:** Ana, Bo');
        expect(content).toContain('Ship on Friday? cc @Bo');
        expect(content).not.toContain('#member:');
        expect(content).toContain('Friday works for me');
        expect(content).toContain('**Link:** https://acme.rowboat.space/s/sp-eng/m/r1');
        expect(JSON.parse(fs.readFileSync(stateFile, 'utf-8')).cursors['org-1:sp-eng']).toBe(3);
    });

    it('waits for the interval, then rewrites only threads with new messages', async () => {
        await mod.syncSpacesKnowledgeSource();
        expect(await mod.syncSpacesKnowledgeSource()).toEqual([]); // not due yet

        const state = JSON.parse(fs.readFileSync(stateFile, 'utf-8'));
        state.lastSyncAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
        fs.writeFileSync(stateFile, JSON.stringify(state));
        conversation.push(msg('a2', 4, 'Agreed, Friday.', 'r1'));

        expect(await mod.syncSpacesKnowledgeSource()).toEqual([threadFile('r1')]);
        expect(client.listStream).toHaveBeenLastCalledWith('sp-eng', expect.objectContaining({ afterOffset: 3 }));
        expect(fs.readFileSync(threadFile('r1'), 'utf-8')).toContain('Agreed, Friday.');
    });
});

describe('threadMarkdown', () => {
    it('is null when every message in the thread is deleted', () => {
        const root = { ...msg('r9', 9, ''), replyCount: 0 } as never;
        expect(mod.threadMarkdown({ org: { id: 'o', name: 'O', address: 'o.test' }, space: { id: 's', name: 'eng' }, root, topic: null, replies: [], names: new Map() })).toBeNull();
    });

    it('names an agent acting for a person', () => {
        const root = { ...msg('r9', 9, 'Summary posted'), author: { memberId: 'm-ana', actingMode: 'agent', agentName: 'Rowboat' } } as never;
        const out = mod.threadMarkdown({ org: { id: 'o', name: 'O', address: 'o.test' }, space: { id: 's', name: 'eng' }, root, topic: null, replies: [], names: new Map([['m-ana', 'Ana']]) });
        expect(out).toContain('### Ana (via Rowboat)');
        expect(out).toContain('# Thread in #eng');
    });
});
