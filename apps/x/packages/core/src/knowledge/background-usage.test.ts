import { mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../config/config.js', () => ({ get WorkDir() { return process.env.ROWBOAT_WORKDIR; } }));

let dir: string;
beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'rowboat-usage-'));
    vi.stubEnv('ROWBOAT_WORKDIR', dir);
    vi.useFakeTimers();
    vi.setSystemTime(new Date(2027, 0, 1, 23, 38));
});

afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
});

async function load() {
    vi.resetModules();
    return import('./background-usage.js');
}

describe('background usage', () => {
    it('leaves new profiles unlimited and never writes on a status read', async () => {
        const meter = await load();
        expect(meter.backgroundUsage({ type: 'status' })).toMatchObject({
            day: '2027-01-01', limit: 0, used: 0, extra: 0, paused: null,
        });
        expect(meter.canStartBackgroundJob()).toBe(true);
        expect(readdirSync(dir)).toEqual([]);
    });

    it('shares manual pauses and in-flight completions across workers and restarts', async () => {
        const worker = await load();
        const ui = await load();
        ui.backgroundUsage({ type: 'setLimit', limit: 500 });
        worker.recordBackgroundUsage('classifier', { inputTokens: 340, outputTokens: 160, totalTokens: 500 });
        expect(worker.canStartBackgroundJob()).toBe(false);
        expect(ui.backgroundUsage({ type: 'resume' }).paused).toBe('limit');
        ui.backgroundUsage({ type: 'pause' });
        worker.recordBackgroundUsage('graph', { inputTokens: 51, outputTokens: 49 });
        const { backgroundUsage, canStartBackgroundJob } = await load();
        expect(backgroundUsage({ type: 'extend' })).toMatchObject({
            paused: 'manual', limit: 500, extra: 0, used: 600,
            byKind: { classifier: { calls: 1, total: 500 }, graph: { calls: 1, total: 100 } },
        });
        expect(canStartBackgroundJob()).toBe(false);
        vi.setSystemTime(new Date(2027, 0, 2));
        expect(backgroundUsage({ type: 'status' })).toMatchObject({
            day: '2027-01-02', paused: 'manual', limit: 500, extra: 0, used: 0,
            byKind: { classifier: { calls: 0 }, graph: { calls: 0 } },
        });
        ui.backgroundUsage({ type: 'resume' });
        expect(worker.canStartBackgroundJob()).toBe(true);
    });

    it('only extends a reached cap, and resets at local midnight even after a restart', async () => {
        const { backgroundUsage: command, recordBackgroundUsage, canStartBackgroundJob } = await load();
        expect(command({ type: 'extend' }).extra).toBe(0);
        command({ type: 'setLimit', limit: 100 });
        expect(command({ type: 'extend' }).extra).toBe(0);
        recordBackgroundUsage('graph', { totalTokens: 100 });
        expect(command({ type: 'extend' })).toMatchObject({ paused: null, extra: 10_000 });
        expect(command({ type: 'extend' }).extra).toBe(10_000);
        recordBackgroundUsage('classifier', { totalTokens: 10_001 });
        expect(canStartBackgroundJob()).toBe(false);

        vi.setSystemTime(new Date(2027, 0, 2));
        expect(canStartBackgroundJob()).toBe(true);
        const restarted = await load();
        expect(restarted.backgroundUsage({ type: 'extend' })).toMatchObject({
            day: '2027-01-02', limit: 100, paused: null, used: 0, extra: 0,
        });
        recordBackgroundUsage('graph', { totalTokens: 100 });
        expect(restarted.canStartBackgroundJob()).toBe(false);
    });

    it('applies changed limits immediately without losing counts or carrying over extensions', async () => {
        const { backgroundUsage: command, recordBackgroundUsage } = await load();
        recordBackgroundUsage('graph', { totalTokens: 200 });
        command({ type: 'setLimit', limit: 100 });
        command({ type: 'extend' });
        expect(command({ type: 'setLimit', limit: 100 }).extra).toBe(10_000);
        expect(command({ type: 'setLimit', limit: 150 })).toMatchObject({ extra: 0, used: 200, paused: 'limit' });
        for (const limit of [-1, 2.5, 1_000_000_001, NaN]) {
            expect(() => command({ type: 'setLimit', limit })).toThrow();
        }
        expect(command({ type: 'status' }).limit).toBe(150);
        expect(command({ type: 'setLimit', limit: 0 }).paused).toBeNull();
    });

    it('counts known tokens once and distinguishes unavailable usage from a reported zero', async () => {
        const { recordBackgroundUsage, backgroundUsage } = await load();
        recordBackgroundUsage('graph', undefined);
        recordBackgroundUsage('graph', { totalTokens: 500 });
        recordBackgroundUsage('graph', { inputTokens: 10, totalTokens: 100 });
        recordBackgroundUsage('graph', { inputTokens: -1, outputTokens: 5 });
        recordBackgroundUsage('graph', { inputTokens: 0, outputTokens: 0 });
        recordBackgroundUsage('graph', { inputTokens: 1.5, outputTokens: NaN, totalTokens: Infinity });
        recordBackgroundUsage('graph', { inputTokens: 10, outputTokens: 5, totalTokens: 0 });
        expect(backgroundUsage({ type: 'status' })).toMatchObject({
            used: 620, byKind: { graph: { calls: 7, input: 20, output: 10, total: 620, unknown: 2 } },
        });
    });

    it('defers work while storage is unavailable and retries reports exactly once on recovery', async () => {
        const meter = await load();
        const log = vi.spyOn(console, 'error').mockImplementation(() => {});
        const file = path.join(dir, 'background-usage.sqlite');
        writeFileSync(file, 'unreadable database');
        meter.recordBackgroundUsage('graph', { totalTokens: 150 });
        vi.setSystemTime(new Date(2027, 0, 2));
        meter.recordBackgroundUsage('classifier', { totalTokens: 200 });
        expect(meter.canStartBackgroundJob()).toBe(false);
        expect(log).toHaveBeenCalled();
        rmSync(file);
        expect(meter.backgroundUsage({ type: 'setLimit', limit: 200 }).paused).toBe('limit');
        expect(meter.canStartBackgroundJob()).toBe(false);
        expect(meter.backgroundUsage({ type: 'status' })).toMatchObject({
            used: 200, byKind: { graph: { calls: 0 }, classifier: { calls: 1 } },
        });
    });
});
