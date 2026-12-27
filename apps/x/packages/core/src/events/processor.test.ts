import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RowboatEvent } from '@x/shared/dist/events.js';
import type { EventConsumer } from './consumer.js';

// The classifier call and the agent start are faked; files, processor, routing
// and the background-task consumer + runner are the real ones.
const generate = vi.hoisted(() => vi.fn());
const startAgent = vi.hoisted(() => vi.fn());

const MINUTE = 60_000;
const START = Date.parse('2026-01-01T00:00:00.000Z');

let root: string;

type Fire = EventConsumer['fireCandidate'];

/** Fresh module graph on the same folder: also what an app restart looks like. */
async function boot() {
    vi.resetModules();
    vi.doMock('../config/config.js', () => ({ WorkDir: root }));
    vi.doMock('../models/structured.js', () => ({ generateObjectSafe: generate }));
    vi.doMock('../runtime/assembly/headless-app.js', () => ({
        startHeadlessAgent: startAgent,
        startWhenPossible: startAgent,
    }));
    vi.doMock('../models/defaults.js', () => ({
        getBackgroundTaskAgentModel: async () => ({ model: 'm', provider: 'p' }),
        getDefaultModelAndProvider: async () => ({ model: 'm', provider: 'p' }),
        resolveProviderConfig: async () => ({}),
    }));
    vi.doMock('../models/models.js', () => ({ createLanguageModel: () => ({}) }));
    vi.doMock('../analytics/posthog.js', () => ({ capture: vi.fn() }));
    vi.doMock('../analytics/usage.js', () => ({ captureLlmUsage: vi.fn() }));
    const processor = await import('./processor.js');
    const { routeBatch } = await import('./routing.js');
    return { ...processor, routeBatch };
}

type App = Awaited<ReturnType<typeof boot>>;

function consumer(app: App, ids: string[], fire: Fire, name = 'test'): EventConsumer {
    return {
        name,
        listEligibleTargets: async () => ids.map(id => ({ id, instructions: id, eventMatchCriteria: 'any' })),
        findCandidates: (event, targets) => app.routeBatch(event, targets, {
            entitySingular: 'target',
            entityPlural: 'targets',
            useCase: 'background_task_agent',
            resolveModel: async () => ({ model: {}, modelId: 'm', providerName: 'p' }),
        } as unknown as Parameters<App['routeBatch']>[2]),
        fireCandidate: fire,
    };
}

async function addEvent(id: string, extra: Partial<RowboatEvent> = {}) {
    const event = { id, source: 'gmail', type: 'email.synced', createdAt: '2026-01-01T00:00:00.000Z', payload: `payload ${id}`, ...extra };
    await fs.mkdir(path.join(root, 'events', 'pending'), { recursive: true });
    await fs.writeFile(path.join(root, 'events', 'pending', `${id}.json`), JSON.stringify(event));
}

async function read(dir: 'pending' | 'done', id: string): Promise<RowboatEvent | null> {
    try {
        return JSON.parse(await fs.readFile(path.join(root, 'events', dir, `${id}.json`), 'utf-8'));
    } catch {
        return null;
    }
}

const later = (minutes: number) => vi.setSystemTime(Date.now() + minutes * MINUTE);
const offered = (prompt: string) => [...prompt.matchAll(/^\d+\. id: (\S+)$/gm)].map(m => m[1]);
const matchAll = async ({ prompt }: { prompt: string }) => ({ object: { ids: offered(prompt) } });
const rateLimited = async () => { throw new Error('429 rate limited'); };
const ok = () => vi.fn<Fire>(async (event, id) => ({ runId: `run-${event.id}-${id}` }));

// The first import compiles the module graph; keep that out of the first test's timeout.
beforeAll(async () => {
    root = os.tmpdir();
    await boot();
    await import('../background-tasks/event-consumer.js');
}, 60_000);

beforeEach(async () => {
    root = await fs.mkdtemp(path.join(os.tmpdir(), 'rowboat-events-'));
    // Date only: the code under test does real file I/O.
    vi.useFakeTimers({ toFake: ['Date'], now: START });
    generate.mockReset().mockImplementation(matchAll);
    startAgent.mockReset();
});

afterEach(async () => {
    vi.useRealTimers();
    vi.doUnmock('../config/config.js');
    await fs.rm(root, { recursive: true, force: true });
});

describe('processPendingEvents', () => {
    it('finishes an event in one pass when routing and firing work', async () => {
        const app = await boot();
        const fire = ok();
        app.registerConsumer(consumer(app, ['a', 'b'], fire));
        await addEvent('1');
        await app.processPendingEvents();

        expect(await read('pending', '1')).toBeNull();
        expect((await read('done', '1'))?.consumers).toEqual({ test: { candidateIds: ['a', 'b'], runIds: ['run-1-a', 'run-1-b'] } });
    });

    it('finishes an event that matches nothing in one pass', async () => {
        const app = await boot();
        const fire = ok();
        generate.mockResolvedValue({ object: { ids: [] } });
        app.registerConsumer(consumer(app, ['a'], fire));
        await addEvent('1');
        await app.processPendingEvents();

        expect(await read('done', '1')).toEqual({
            id: '1', source: 'gmail', type: 'email.synced', createdAt: '2026-01-01T00:00:00.000Z', payload: 'payload 1',
            processedAt: '2026-01-01T00:00:00.000Z', consumers: { test: { candidateIds: [], runIds: [] } },
        });
        expect(generate).toHaveBeenCalledTimes(1);
    });

    it('routes again after the classifier failed', async () => {
        const app = await boot();
        const fire = ok();
        app.registerConsumer(consumer(app, ['a'], fire));
        await addEvent('1');
        generate.mockImplementationOnce(rateLimited);
        await app.processPendingEvents();
        expect(await read('done', '1')).toBeNull();

        // Not before its time.
        await app.processPendingEvents();
        expect(generate).toHaveBeenCalledTimes(1);

        later(2);
        await app.processPendingEvents();
        await app.processPendingEvents();
        expect(fire).toHaveBeenCalledTimes(1);
        const done = await read('done', '1');
        expect(done?.consumers).toEqual({ test: { candidateIds: ['a'], runIds: ['run-1-a'] } });
        expect(done).not.toHaveProperty('attempts');
        expect(done).not.toHaveProperty('nextAttemptAt');
    });

    it('fires what the healthy batches matched and only routes the rest again', async () => {
        const app = await boot();
        const fire = ok();
        const ids = Array.from({ length: 21 }, (_, i) => `t${i}`);
        app.registerConsumer(consumer(app, ids, fire));
        await addEvent('1');
        generate.mockImplementationOnce(matchAll).mockImplementationOnce(rateLimited);
        await app.processPendingEvents();
        expect(fire).toHaveBeenCalledTimes(20);

        later(2);
        await app.processPendingEvents();
        expect(fire.mock.calls.map(c => c[1])).toEqual(ids);
        expect(offered(generate.mock.calls.at(-1)?.[0].prompt)).toEqual(['t20']);
    });

    it('does not run finished targets or consumers again, also across a restart', async () => {
        let app = await boot();
        let busy = true;
        const fireA = vi.fn<Fire>(async (_e, id) => id === 'b' && busy
            ? { runId: null, error: 'Already running', busy: true }
            : { runId: `run-${id}` });
        const fireB = ok();
        const register = () => {
            app.registerConsumer(consumer(app, ['a', 'b', 'c'], fireA, 'one'));
            app.registerConsumer(consumer(app, ['x'], fireB, 'two'));
        };
        register();
        await addEvent('1');
        await app.processPendingEvents();
        expect(fireA.mock.calls.map(c => c[1])).toEqual(['a', 'b', 'c']);

        app = await boot();
        register();
        busy = false;
        later(2);
        await app.processPendingEvents();
        expect(fireA.mock.calls.map(c => c[1])).toEqual(['a', 'b', 'c', 'b']);
        expect(fireB).toHaveBeenCalledTimes(1);
        expect(generate).toHaveBeenCalledTimes(2);
        expect((await read('done', '1'))?.consumers?.one).toEqual({ candidateIds: ['a', 'b', 'c'], runIds: ['run-a', 'run-c', 'run-b'] });
    });

    it('continues with the remaining targets when the app dies between two of them', async () => {
        let app = await boot();
        const never = vi.fn<Fire>((_e, id) => id === 'a' ? Promise.resolve({ runId: 'run-a' }) : new Promise(() => {}));
        app.registerConsumer(consumer(app, ['a', 'b'], never));
        await addEvent('1');
        void app.processPendingEvents();
        await vi.waitFor(() => expect(never).toHaveBeenCalledTimes(2));

        app = await boot();
        const fire = ok();
        app.registerConsumer(consumer(app, ['a', 'b'], fire));
        await app.processPendingEvents();
        expect(fire.mock.calls.map(c => c[1])).toEqual(['b']);
        expect((await read('done', '1'))?.consumers?.test).toEqual({ candidateIds: ['a', 'b'], runIds: ['run-a', 'run-1-b'] });
    });

    it('gives up after four tries, with the error in done/, and never holds up later events', async () => {
        const app = await boot();
        const fire = vi.fn<Fire>(async (event, id) => event.id === '2'
            ? { runId: null, error: 'Already running', busy: true }
            : { runId: `run-${event.id}-${id}` });
        app.registerConsumer(consumer(app, ['a'], fire));
        await addEvent('1');
        generate.mockImplementation(rateLimited);
        await app.processPendingEvents();
        generate.mockImplementation(matchAll);
        await addEvent('2', { target: { consumer: 'test', id: 'a' } });
        await addEvent('3');
        await app.processPendingEvents();
        expect(await read('done', '3')).not.toBeNull();
        expect(await read('pending', '1')).not.toBeNull();

        generate.mockImplementation(rateLimited);
        const before = generate.mock.calls.length;
        for (let i = 0; i < 6; i++) {
            later(31);
            await app.processPendingEvents();
        }
        // '1' has three tries left; '2' is routed already and only fires.
        expect(generate.mock.calls.length - before).toBe(3);
        expect((await read('done', '1'))?.consumers?.test.errors).toEqual(['routing failed after 4 tries: 429 rate limited']);
        expect((await read('done', '2'))?.consumers?.test.errors).toEqual(['a: Already running (gave up after 4 tries)']);
        expect(fire.mock.calls.filter(c => c[0].id === '2')).toHaveLength(4);
        expect(await fs.readdir(path.join(root, 'events', 'pending'))).toEqual([]);
    });

    it('ends an event whose progress cannot be saved instead of running its targets again', async () => {
        const app = await boot();
        const fire = vi.fn<Fire>(async (_e, id) => id === 'b'
            ? { runId: null, error: 'Already running', busy: true }
            : { runId: `run-${id}` });
        app.registerConsumer(consumer(app, ['a', 'b'], fire));
        await addEvent('1');
        // A folder in the way of the temporary file makes every save fail.
        await fs.mkdir(path.join(root, 'events', 'pending', '1.json.tmp'));
        await app.processPendingEvents();
        await app.processPendingEvents();
        expect(fire).toHaveBeenCalledTimes(2);
        expect((await read('done', '1'))?.consumers?.test).toEqual({ candidateIds: ['a', 'b'], runIds: ['run-a'], errors: ['b: not run'] });
    });

    it('drops a waiting target that is no longer eligible', async () => {
        const app = await boot();
        const ids = ['a'];
        const fire = vi.fn<Fire>(async () => ({ runId: null, error: 'Already running', busy: true }));
        app.registerConsumer(consumer(app, ids, fire));
        await addEvent('1');
        await app.processPendingEvents();
        ids.length = 0;
        later(2);
        await app.processPendingEvents();
        expect(fire).toHaveBeenCalledTimes(1);
        expect((await read('done', '1'))?.consumers?.test.errors).toEqual(['a: no longer eligible']);
    });

    it('does not repeat an agent run that started and failed', async () => {
        const app = await boot();
        const fire = vi.fn<Fire>(async () => ({ runId: 'run-a', error: 'model died' }));
        app.registerConsumer(consumer(app, ['a'], fire));
        await addEvent('1');
        await app.processPendingEvents();
        expect((await read('done', '1'))?.consumers?.test).toEqual({ candidateIds: ['a'], runIds: ['run-a'], errors: ['a: model died'] });
    });

    it('still moves malformed files to done', async () => {
        const app = await boot();
        app.registerConsumer(consumer(app, ['a'], ok()));
        await fs.mkdir(path.join(root, 'events', 'pending'), { recursive: true });
        await fs.writeFile(path.join(root, 'events', 'pending', '1.json'), '{"id":');
        await app.processPendingEvents();
        expect((await read('done', '1'))?.error).toContain('Failed to parse');
    });
});

describe('background task that is already running', () => {
    it('gets the event once the other run is over', async () => {
        const app = await boot();
        const { backgroundTaskEventConsumer } = await import('../background-tasks/event-consumer.js');
        const { runBackgroundTask } = await import('../background-tasks/runner.js');
        await fs.mkdir(path.join(root, 'bg-tasks', 'mail'), { recursive: true });
        await fs.writeFile(path.join(root, 'bg-tasks', 'mail', 'task.yaml'), [
            'name: Mail', 'instructions: note it', 'active: true', 'createdAt: "2026-01-01T00:00:00.000Z"',
            'triggers:', '  eventMatchCriteria: any mail', '',
        ].join('\n'));
        app.registerConsumer(backgroundTaskEventConsumer);
        generate.mockResolvedValue({ object: { ids: ['mail'] } });

        let finish!: (v: { summary: string }) => void;
        startAgent.mockResolvedValueOnce({ turnId: 'manual', done: new Promise(r => { finish = r; }) });
        startAgent.mockResolvedValue({ turnId: 'from-event', done: Promise.resolve({ summary: 'ok' }) });

        const manual = runBackgroundTask('mail', 'manual');
        await vi.waitFor(() => expect(startAgent).toHaveBeenCalledTimes(1));
        await addEvent('1');
        await app.processPendingEvents();
        finish({ summary: 'ok' });
        await manual;

        later(2);
        await app.processPendingEvents();
        expect(startAgent).toHaveBeenCalledTimes(2);
        expect(startAgent.mock.calls[1][0].message).toContain('payload 1');
        expect((await read('done', '1'))?.consumers?.['bg-task']).toEqual({ candidateIds: ['mail'], runIds: ['from-event'] });
    });
});
