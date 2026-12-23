import { spawn, spawnSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { CODEX_DEVICE_LOGIN, readDeviceSignIn } from '../src/connectors/maritime/provisioning.js';

// The device-login script run for real in `sh -c`, as Maritime runs it, with a stand-in `codex` on the PATH and the
// VM's /data under a temporary directory. The earlier script's pkill matched its own shell and killed it before Codex
// ran (2026-12-22); the Maritime stand-in in fake-maritime.ts never runs the script, so only a real shell shows that.
const root = mkdtempSync(join(tmpdir(), 'codex-login-'));
const bin = join(root, 'bin');
const log = join(root, 'data/rowboat/codex-login.log');
const script = CODEX_DEVICE_LOGIN.replaceAll('/data/', `${root}/data/`);
spawnSync('mkdir', ['-p', bin]);
// Like Codex's npm launcher, a script whose command line ends in the arguments it was given. Each run prints its own
// code, so the test can tell a fresh login from the one before it.
writeFileSync(
  join(bin, 'codex'),
  `#!/bin/sh\nn=$(date +%s%N | tail -c 5)\necho "Open https://auth.openai.com/codex/device in your browser"\necho "Enter this one-time code: ABCD-$n"\nsleep 30\n`,
);
chmodSync(join(bin, 'codex'), 0o755);
const env = { ...process.env, PATH: `${bin}:${process.env.PATH}` };

const children: ReturnType<typeof spawn>[] = [];
function start() {
  const child = spawn('sh', ['-c', script], { env, stdio: 'ignore' });
  children.push(child);
  const exited = new Promise<number | string | null>((r) => child.on('exit', (code, signal) => r(signal ?? code)));
  return { child, exited };
}
function readLog(): string {
  try {
    return readFileSync(log, 'utf8');
  } catch {
    return '';
  }
}
// `other`: a code to wait past. The waiting login is killed before the new shell empties the log, so for a moment the
// log still holds the old code (seen under the full suite's load, 2026-12-22).
async function codeInLog(other?: string): Promise<string> {
  for (let i = 0; i < 100; i++) {
    const found = readDeviceSignIn(readLog());
    if (found && found.code !== other) return found.code;
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`no code in the log: ${JSON.stringify(readLog())}`);
}

afterAll(() => {
  for (const c of children) c.kill('SIGKILL');
  spawnSync('pkill', ['-f', `${bin}/codex login --device-auth$`]);
  rmSync(root, { recursive: true, force: true });
});

describe('the Codex device-login script in a real shell', () => {
  it('survives its own pkill and leaves the code in the log', async () => {
    const first = start();
    const code = await codeInLog();
    expect(code).toMatch(/^ABCD-/);
    expect(first.child.exitCode).toBeNull();
    expect(first.child.signalCode).toBeNull();
  });

  it('ends a login already waiting and starts a fresh one', async () => {
    const before = await codeInLog();
    const waiting = children[0]!;
    const waitingExit = new Promise((r) => (waiting.exitCode !== null || waiting.signalCode !== null ? r(null) : waiting.on('exit', r)));
    await new Promise((r) => setTimeout(r, 20));
    const second = start();
    await waitingExit;
    const after = await codeInLog(before);
    expect(after).not.toBe(before);
    expect(second.child.exitCode).toBeNull();
    expect(second.child.signalCode).toBeNull();
  });
});
