import { afterEach, expect, it } from 'vitest';
import { executeCommandAbortable } from './command-executor.js';
import { InMemoryAbortRegistry } from '../../runtime/turns/abort-registry.js';

// command-executor.test.ts mocks spawn, so a real process tree needs this separate file.

const SCRIPT = "console.log('PID=' + process.pid);setInterval(() => {}, 1000)";
const COMMAND = `"${process.execPath}" -e "${SCRIPT}" && echo done`;
const TEST_TIMEOUT_MS = 20_000;
let childPid: number | undefined;

async function waitForPid(read: () => string, timeoutMs = 10_000): Promise<number> {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        const match = read().match(/PID=(\d+)/);
        if (match) return Number(match[1]);
        await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error('child never printed its pid');
}

async function waitForDeath(pid: number, timeoutMs = 5000): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    const alive = () => {
        try {
            process.kill(pid, 0);
            return true;
        } catch {
            return false;
        }
    };
    while (Date.now() < deadline) {
        if (!alive()) return true;
        await new Promise((resolve) => setTimeout(resolve, 100));
    }
    return !alive();
}

afterEach(() => {
    if (childPid === undefined) return;
    try {
        process.kill(childPid, 'SIGKILL');
    } catch {
        // already gone
    }
    childPid = undefined;
});

async function startThenStop(mode: 'abort' | 'forceAbort') {
    const registry = new InMemoryAbortRegistry();
    const runId = 'run-stop';
    const signal = registry.createForRun(runId);
    let output = '';
    const started = executeCommandAbortable(COMMAND, {
        signal,
        onData: (chunk) => { output += chunk; },
    });
    registry.registerProcess(runId, started.process);
    childPid = await waitForPid(() => output);
    registry[mode](runId);
    return started.promise;
}

it.each(['abort', 'forceAbort'] as const)(
    '%s kills the child the shell started',
    async (mode) => {
        const result = await startThenStop(mode);
        expect(result.wasAborted).toBe(true);
        expect(await waitForDeath(childPid as number)).toBe(true);
    },
    TEST_TIMEOUT_MS,
);

it('the timeout option kills the child the shell started', async () => {
    let output = '';
    const started = executeCommandAbortable(COMMAND, {
        timeout: 3000,
        onData: (chunk) => { output += chunk; },
    });
    childPid = await waitForPid(() => output);

    const result = await started.promise;

    expect(result.wasAborted).toBe(true);
    expect(await waitForDeath(childPid)).toBe(true);
}, TEST_TIMEOUT_MS);
