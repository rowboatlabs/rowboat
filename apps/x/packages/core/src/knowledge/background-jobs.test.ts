import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import type { EmailThreadSnapshot } from './email/store.js';

const fixture = vi.hoisted(() => ({
    root: '', allowed: true, record: vi.fn(), run: vi.fn(), sync: vi.fn(),
    distill: vi.fn(), generate: vi.fn(), defer: vi.fn(), graphFetch: vi.fn(),
}));
vi.mock('../config/config.js', () => ({ WorkDir: fixture.root }));
vi.mock('../config/user_config.js', () => ({ loadUserConfig: () => null }));
vi.mock('./background-usage.js', () => ({
    canStartBackgroundJob: () => fixture.allowed,
    recordBackgroundUsage: fixture.record,
}));
vi.mock('../di/container.js', () => ({ default: { resolve: () => ({ run: fixture.run }) } }));
vi.mock('../models/defaults.js', () => ({
    shouldDeferBackgroundTasks: fixture.defer,
    getKgModel: async () => ({ provider: 'fake', model: 'fake' }),
    asRunModelOptions: () => ({}),
    resolveProviderConfig: async () => ({ flavor: 'fake' }),
}));
vi.mock('../models/models.js', () => ({
    createLanguageModel: () => ({
        specificationVersion: 'v4', provider: 'fake', modelId: 'fake', supportedUrls: {},
        doGenerate: fixture.generate,
    }),
}));
vi.mock('../models/reasoning.js', () => ({ directCallReasoningOptions: () => ({}) }));
vi.mock('../analytics/usage.js', () => ({ captureLlmUsage: vi.fn() }));
vi.mock('../services/service_logger.js', () => ({
    serviceLogger: { startRun: async () => ({ startedAt: 0 }), log: async () => {} },
}));
vi.mock('./sources/repo.js', () => ({ knowledgeSourcesRepo: { listEnabledSources: () => [] } }));
vi.mock('./sources/sync_slack.js', () => ({ syncSlackKnowledgeSources: fixture.sync }));
vi.mock('./sources/sync_spaces.js', () => ({ syncSpacesKnowledgeSource: fixture.sync }));
vi.mock('./version_history.js', () => ({ commitAll: vi.fn() }));
vi.mock('./google-client-factory.js', () => ({ GoogleClientFactory: {} }));
vi.mock('./outlook-client-factory.js', () => ({
    OutlookClientFactory: { graphFetch: fixture.graphFetch, getAccessToken: async () => null },
    GraphError: class extends Error {},
}));
vi.mock('../events/producer.js', () => ({ createEvent: vi.fn() }));
vi.mock('./email_importance_feedback.js', () => ({
    maybeDistillImportanceRules: fixture.distill, formatImportanceFeedbackForPrompt: () => '',
}));
vi.mock('./email_category_feedback.js', () => ({ formatCategoryFeedbackForPrompt: () => '' }));
vi.mock('./email_instructions.js', () => ({ formatEmailInstructionsForPrompt: () => '' }));
vi.mock('./email_labels.js', () => ({ getEmailLabels: () => [{ id: 'correspondence' }] }));

fixture.root = fs.mkdtempSync(path.join(os.tmpdir(), 'rowboat-jobs-'));
const { buildGraph, processAllSources, curateNotes } = await import('./build_graph.js');
const { loadState } = await import('./graph_state.js');
const { classifyInboxSnapshot } = await import('./classify_thread.js');
const { readCachedSnapshot, writeCachedSnapshot, saveSnapshotClassification, emailMarkdownPath } = await import('./email/store.js');
const { RealUsageReporter } = await import('../runtime/turns/bridges/real-usage-reporter.js');

const thread = (): EmailThreadSnapshot => ({
    threadId: 'pending', threadUrl: '', messages: [{ from: 'sender@example.test', body: 'Hello' }],
});
const response = (text: string) => ({
    content: [{ type: 'text', text }], finishReason: { unified: 'stop', raw: 'stop' }, warnings: [],
    usage: { inputTokens: { total: 5 }, outputTokens: { total: 2 } },
});
const valid = JSON.stringify({
    category: 'correspondence', importance: 'important', knowledge: 'extract',
    summary: 'Hello', draftResponse: 'Hi',
});

beforeEach(() => {
    fixture.allowed = true;
    fixture.sync.mockResolvedValue([]);
    fixture.defer.mockResolvedValue(false);
    fixture.run.mockResolvedValue({ turnId: 'test', state: { toolCalls: [] } });
    fixture.generate.mockResolvedValue(response(valid));
    vi.spyOn(console, 'log').mockImplementation(() => {});
});
afterAll(() => fs.rmSync(fixture.root, { recursive: true, force: true }));

it('keeps mirroring sources while paused and resumes a full classification from disk', async () => {
    fixture.allowed = false;
    const mail = thread();
    const resolveEmail = vi.fn();
    await classifyInboxSnapshot(mail, resolveEmail);
    await processAllSources();
    await curateNotes();
    expect(mail.classificationPending).toBe(true);
    expect(mail.knowledge).toBeUndefined();
    expect(loadState().lastCurationTime).toBeUndefined();
    expect(fixture.sync).toHaveBeenCalledTimes(2);
    for (const spy of [resolveEmail, fixture.run, fixture.generate, fixture.distill, fixture.record]) {
        expect(spy).not.toHaveBeenCalled();
    }

    fixture.allowed = true;
    writeCachedSnapshot(mail.threadId, '1', mail, 'gmail');
    const resumed = readCachedSnapshot(mail.threadId)!;
    await classifyInboxSnapshot(resumed.snapshot, async () => null);
    expect(resumed.snapshot).toMatchObject({ draft_response: 'Hi', knowledge: 'extract' });
    // A user edited the visible cached thread while inference was in flight.
    writeCachedSnapshot(mail.threadId, '1', {
        ...mail, importanceSource: 'user', importance: 'other', categorySource: 'user', category: 'work', gmail_draft: 'Mine',
    }, 'gmail');
    saveSnapshotClassification(resumed);
    const saved = readCachedSnapshot(mail.threadId)!.snapshot;
    expect(saved).toMatchObject({ knowledge: 'extract', summary: 'Hello', importance: 'other', category: 'work', gmail_draft: 'Mine' });
    expect(saved.draft_response).toBeUndefined();
    expect(saved.classificationPending).toBeUndefined();
    expect(fixture.record).toHaveBeenCalledTimes(1);
});

it('counts a malformed output and its retry once each, but never double counts salvaged JSON', async () => {
    fixture.generate.mockResolvedValueOnce(response('invalid')).mockResolvedValueOnce(response('Result: ' + valid));
    expect(await classifyInboxSnapshot(thread(), async () => null)).toBe('classified');
    expect(fixture.generate).toHaveBeenCalledTimes(2);
    expect(fixture.record).toHaveBeenCalledTimes(2);
    expect(fixture.record).toHaveBeenCalledWith('classifier', expect.objectContaining({ totalTokens: 7 }));
});

it('keeps previous importance and leaves drafts alone on legacy cache enrichment', async () => {
    const mail = thread();
    mail.importance = 'other';
    expect(await classifyInboxSnapshot(mail, async () => null, 'enrich')).toBe('classified');
    expect(mail.importance).toBe('other');
    expect(mail.knowledge).toBe('extract');
    expect(mail.draft_response).toBeUndefined();
});

it('charges rule distillation before deciding whether to classify the same email', async () => {
    const feedback = await vi.importActual<typeof import('./email_importance_feedback.js')>('./email_importance_feedback.js');
    feedback.recordImportanceCorrection({
        threadId: 'corrected', subject: 'Invoice', from: 'sender@example.test',
        agentVerdict: 'other', userVerdict: 'important', at: new Date().toISOString(),
    });
    fixture.distill.mockImplementationOnce(feedback.maybeDistillImportanceRules);
    fixture.generate.mockResolvedValueOnce(response('{"rules":["Prioritize invoices"]}'));
    fixture.record.mockImplementationOnce(() => { fixture.allowed = false; });
    expect(await classifyInboxSnapshot(thread(), async () => null)).toBe('deferred');
    expect(fixture.generate).toHaveBeenCalledTimes(1);
    expect(fixture.record).toHaveBeenCalledWith('classifier', expect.objectContaining({ totalTokens: 7 }));
    expect(feedback.loadImportanceFeedback().distilledThrough).toBe(1);
});

it('defers the retry if the first response exhausted the budget', async () => {
    fixture.generate.mockResolvedValueOnce(response('invalid'));
    fixture.record.mockImplementationOnce(() => { fixture.allowed = false; });
    const mail = thread();
    expect(await classifyInboxSnapshot(mail, async () => null)).toBe('deferred');
    expect(mail.classificationPending).toBe(true);
    expect(fixture.generate).toHaveBeenCalledTimes(1);
    expect(fixture.record).toHaveBeenCalledTimes(1);
});

it('rechecks after waiting for chat and between files, leaving only completed files marked', async () => {
    const dir = path.join(fixture.root, 'input');
    fs.mkdirSync(dir);
    for (const name of ['one', 'two']) fs.writeFileSync(path.join(dir, name + '.md'), name);
    fixture.defer.mockImplementationOnce(async () => { fixture.allowed = false; return false; });
    await buildGraph(dir);
    expect(fixture.run).not.toHaveBeenCalled();
    expect(Object.keys(loadState().processedFiles)).toHaveLength(0);
    expect(loadState().lastBuildTime).toBe(new Date(0).toISOString());

    fixture.allowed = true;
    fixture.run.mockImplementationOnce(async () => {
        fixture.allowed = false;
        return { turnId: 'test', state: { toolCalls: [] } };
    });
    await buildGraph(dir);
    expect(Object.keys(loadState().processedFiles)).toHaveLength(1);
    fixture.allowed = true;
    await buildGraph(dir);
    expect(Object.keys(loadState().processedFiles)).toHaveLength(2);
    expect(fixture.run).toHaveBeenCalledTimes(2);
    expect(fixture.record).not.toHaveBeenCalled();
});

it('uses actual per-call graph reports and ignores interactive chat and other knowledge agents', () => {
    const reporter = new RealUsageReporter();
    const report = {
        agentId: 'note_creation', model: { provider: 'fake', model: 'fake' }, usage: { totalTokens: 19 },
    };
    reporter.reportModelUsage({ ...report, analytics: { useCase: 'copilot_chat', subUseCase: 'build_graph' } });
    reporter.reportModelUsage({ ...report, analytics: { useCase: 'knowledge_sync', subUseCase: 'other' } });
    expect(fixture.record).not.toHaveBeenCalled();
    for (const subUseCase of ['build_graph', 'curation']) {
        reporter.reportModelUsage({ ...report, analytics: { useCase: 'knowledge_sync', subUseCase } });
    }
    expect(fixture.record).toHaveBeenCalledTimes(2);
    expect(fixture.record).toHaveBeenCalledWith('graph', report.usage);
});

it('leaves curation due if paused while waiting for a running chat', async () => {
    const dir = path.join(fixture.root, 'knowledge', 'People');
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, 'Someone.md'), '- **2026-10-01** Activity\n'.repeat(8));
    fixture.defer.mockImplementationOnce(async () => { fixture.allowed = false; return false; });
    await curateNotes();
    expect(fixture.run).not.toHaveBeenCalled();
    expect(loadState().lastCurationTime).toBeUndefined();

    fixture.allowed = true;
    await curateNotes();
    await curateNotes();
    expect(fixture.run).toHaveBeenCalledTimes(1);
    expect(fixture.run).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'note_curation' }));
    expect(loadState().lastCurationTime).toBeDefined();
});

it('resumes Outlook inbox and auto-filed conversations across restarts without restoring archived mail to the inbox', async () => {
    const inbox = 'inside';
    const archived = 'filed/+=';
    let hasInbox = true;
    const messages = [inbox, archived].map(conversationId => ({
        id: conversationId, conversationId, from: { emailAddress: { address: 'sender@example.test' } },
        body: { contentType: 'text', content: 'Hello' },
    }));
    fixture.graphFetch.mockImplementation(async (url: string) => {
        if (url.includes('/delta')) return { value: [], '@odata.deltaLink': '/delta' };
        if (url.startsWith('/me/mailFolders/inbox/messages?')) return { value: hasInbox ? [messages[0]] : [] };
        if (url.startsWith('/me/mailFolders/')) return { id: url.split('/')[3].split('?')[0] };
        const filter = new URL(url, 'https://graph.test').searchParams.get('$filter');
        if (filter?.startsWith('conversationId')) {
            return { value: messages.filter(m => filter === `conversationId eq '${m.conversationId}'`) };
        }
        return { value: messages };
    });

    fixture.allowed = false;
    await (await import('./sync_outlook.js')).performSync();
    expect(readCachedSnapshot(inbox)?.snapshot.classificationPending).toBe(true);
    expect(readCachedSnapshot(archived)).toBeNull();
    expect(fs.readFileSync(emailMarkdownPath(archived), 'utf8')).toContain('Hello');
    expect(fixture.generate).not.toHaveBeenCalled();

    vi.resetModules();
    fixture.allowed = true;
    fixture.record.mockImplementationOnce(() => { fixture.allowed = false; });
    const { performSync } = await import('./sync_outlook.js');
    await performSync();
    expect(readCachedSnapshot(inbox)?.snapshot.draft_response).toBe('Hi');
    expect(fs.readFileSync(emailMarkdownPath(archived), 'utf8')).not.toContain('knowledge:');

    // An empty inbox after pruning should not restart the full import.
    hasInbox = false;
    fixture.allowed = true;
    const store = await import('./email/store.js');
    vi.spyOn(store, 'stampClassificationFrontmatter').mockReturnValueOnce(false);
    await performSync();
    expect(fs.readFileSync(emailMarkdownPath(archived), 'utf8')).not.toContain('knowledge:');
    expect(fixture.generate).toHaveBeenCalledTimes(2);
    await performSync();
    await performSync();
    expect(fs.readFileSync(emailMarkdownPath(archived), 'utf8')).toContain('knowledge: extract');
    expect(readCachedSnapshot(archived)).toBeNull();
    expect(fixture.graphFetch.mock.calls.filter(([url]) => url.startsWith('/me/messages?$top='))).toHaveLength(1);
    expect(fixture.generate).toHaveBeenCalledTimes(2);
});
