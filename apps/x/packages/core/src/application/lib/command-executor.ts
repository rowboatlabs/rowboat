import { exec, execSync, spawn, ChildProcess } from 'child_process';
import { promisify } from 'util';
import { getSecurityAllowList } from '../../config/security.js';
import { getExecutionShell } from '../../runtime/assembly/copilot/runtime-context.js';
import { killProcessTree as killProcessTreeWindows } from '../../terminal/kill-tree.js';

const execPromise = promisify(exec);

// Order matters: longer separators (`||`, `&&`) must precede their single-char
// prefixes (`|`, `&`) so the leftmost-longest match consumes the right token.
// Missing `&` here let `echo hi & rm -rf $HOME` slip past isBlocked() — the
// parser saw only `echo`, but the shell ran both commands.
const COMMAND_SPLIT_REGEX = /(?:\|\||&&|&|;|\||\n|`|\$\(|\(|\))/;
const ENV_ASSIGNMENT_REGEX = /^[A-Za-z_][A-Za-z0-9_]*=.*/;
const WRAPPER_COMMANDS = new Set(['sudo', 'env', 'time', 'command']);

function sanitizeToken(token: string): string {
  return token.trim().replace(/^['"()]+|['"()]+$/g, '');
}

export function extractCommandNames(command: string): string[] {
  const discovered = new Set<string>();
  const segments = command.split(COMMAND_SPLIT_REGEX);

  for (const segment of segments) {
    const tokens = segment.trim().split(/\s+/).filter(Boolean);
    if (!tokens.length) continue;

    let index = 0;
    while (index < tokens.length && ENV_ASSIGNMENT_REGEX.test(tokens[index])) {
      index++;
    }

    if (index >= tokens.length) continue;

    const primary = sanitizeToken(tokens[index]).toLowerCase();
    if (!primary) continue;

    discovered.add(primary);

    if (WRAPPER_COMMANDS.has(primary) && index + 1 < tokens.length) {
      const wrapped = sanitizeToken(tokens[index + 1]).toLowerCase();
      if (wrapped) {
        discovered.add(wrapped);
      }
    }
  }

  return Array.from(discovered);
}

function findBlockedCommands(command: string, sessionAllowedCommands?: Set<string>): string[] {
  const invoked = extractCommandNames(command);
  if (!invoked.length) return [];

  const allowList = getSecurityAllowList();
  if (!allowList.length && (!sessionAllowedCommands || sessionAllowedCommands.size === 0)) return invoked;

  const allowSet = new Set(allowList);
  if (allowSet.has('*')) return [];

  return invoked.filter((cmd) => !allowSet.has(cmd) && !sessionAllowedCommands?.has(cmd));
}

export function isBlocked(command: string, sessionAllowedCommands?: Set<string>): boolean {
  const blocked = findBlockedCommands(command, sessionAllowedCommands);
  return blocked.length > 0;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  exitCode: number;
}

/**
 * Executes an arbitrary shell command
 * @param command - The command to execute (e.g., "cat abc.txt | grep 'abc@gmail.com'")
 * @param options - Optional execution options
 * @returns Promise with stdout, stderr, and exit code
 */
export async function executeCommand(
  command: string,
  options?: {
    cwd?: string;
    timeout?: number; // timeout in milliseconds
    maxBuffer?: number; // max buffer size in bytes
    env?: NodeJS.ProcessEnv; // override environment
  }
): Promise<CommandResult> {
  try {
    const shell = getExecutionShell();
    const { stdout, stderr } = await execPromise(command, {
      cwd: options?.cwd,
      timeout: options?.timeout,
      maxBuffer: options?.maxBuffer || 1024 * 1024, // default 1MB
      shell,
      env: options?.env,
    });

    return {
      stdout: stdout.trim(),
      stderr: stderr.trim(),
      exitCode: 0,
    };
  } catch (error: unknown) {
    // exec throws an error if the command fails or times out
    const e = error as { stdout?: string; stderr?: string; code?: number; message?: string };
    return {
      stdout: e.stdout?.trim() || '',
      stderr: e.stderr?.trim() || e.message || '',
      exitCode: e.code || 1,
    };
  }
}

export interface AbortableCommandResult extends CommandResult {
  wasAborted: boolean;
}

const SIGKILL_GRACE_MS = 200;
const STDIO_DRAIN_GRACE_MS = 1000;

/**
 * Kill a process tree using negative PID (process group kill on Unix).
 * Falls back to direct kill if group kill fails.
 */
function killProcessTree(proc: ChildProcess, signal: NodeJS.Signals): void {
  if (!proc.pid || proc.killed) return;
  if (process.platform === 'win32') {
    // taskkill /T fells the tree; a gone shell is skipped so a delayed kill cannot hit a reused pid.
    if (proc.exitCode !== null || proc.signalCode !== null) return;
    killProcessTreeWindows(proc.pid);
    return;
  }
  try {
    // Negative PID kills the entire process group (Unix)
    process.kill(-proc.pid, signal);
  } catch {
    try {
      proc.kill(signal);
    } catch {
      // Process may already be dead
    }
  }
}

/**
 * Executes a shell command with abort support.
 * Uses spawn with detached=true to create a process group for proper tree killing.
 * Returns both the promise and the child process handle.
 */
export function executeCommandAbortable(
  command: string,
  options?: {
    cwd?: string;
    timeout?: number;
    maxBuffer?: number;
    signal?: AbortSignal;
    onData?: (chunk: string) => void;
    env?: NodeJS.ProcessEnv;
  }
): { promise: Promise<AbortableCommandResult>; process: ChildProcess } {
  // Check if already aborted before spawning
  if (options?.signal?.aborted) {
    // Return a dummy process and a resolved result
    const dummyProc = spawn(process.execPath, ['-e', 'process.exit(0)']);
    dummyProc.kill();
    return {
      process: dummyProc,
      promise: Promise.resolve({
        stdout: '',
        stderr: '',
        exitCode: 130,
        wasAborted: true,
      }),
    };
  }

  const shell = getExecutionShell();
  const proc = spawn(command, [], {
    shell,
    cwd: options?.cwd,
    env: options?.env,
    detached: process.platform !== 'win32', // Create process group on Unix
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  const promise = new Promise<AbortableCommandResult>((resolve) => {
    let stdout = '';
    let stderr = '';
    let wasAborted = false;
    let exited = false;

    // Collect output
    proc.stdout?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      const maxBuffer = options?.maxBuffer || 1024 * 1024;
      if (stdout.length < maxBuffer) {
        stdout += text;
      }
      options?.onData?.(text);
    });
    proc.stderr?.on('data', (chunk: Buffer) => {
      const text = chunk.toString();
      const maxBuffer = options?.maxBuffer || 1024 * 1024;
      if (stderr.length < maxBuffer) {
        stderr += text;
      }
      options?.onData?.(text);
    });

    // Abort handler
    const abortHandler = () => {
      wasAborted = true;
      killProcessTree(proc, 'SIGTERM');
      // Force kill after grace period
      setTimeout(() => {
        if (!exited) {
          killProcessTree(proc, 'SIGKILL');
        }
      }, SIGKILL_GRACE_MS);
    };

    if (options?.signal) {
      options.signal.addEventListener('abort', abortHandler, { once: true });
    }

    // Timeout handler
    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    if (options?.timeout) {
      timeoutId = setTimeout(() => {
        wasAborted = true;
        killProcessTree(proc, 'SIGTERM');
        setTimeout(() => {
          if (!exited) {
            killProcessTree(proc, 'SIGKILL');
          }
        }, SIGKILL_GRACE_MS);
      }, options.timeout);
    }

    let drainTimer: ReturnType<typeof setTimeout> | undefined;
    const cleanup = () => {
      exited = true;
      options?.signal?.removeEventListener('abort', abortHandler);
      clearTimeout(timeoutId);
      clearTimeout(drainTimer);
    };

    const finish = (code: number | null) => {
      cleanup();
      resolve({
        stdout: (wasAborted ? stdout + '\n\n(Command was aborted)' : stdout).trim(),
        stderr: stderr.trim(),
        exitCode: code ?? 1,
        wasAborted,
      });
    };

    proc.once('exit', (code) => {
      cleanup();
      // 2026-11-28: exit can precede the last bytes on the pipes. Wait for
      // close, but bound the wait in case descendants keep the pipes open.
      drainTimer = setTimeout(() => {
        proc.stdout?.destroy();
        proc.stderr?.destroy();
        finish(code);
      }, STDIO_DRAIN_GRACE_MS);
    });
    proc.once('close', finish);

    proc.once('error', (err) => {
      cleanup();
      resolve({
        stdout: '',
        stderr: err.message,
        exitCode: 1,
        wasAborted,
      });
    });
  });

  return { promise, process: proc };
}

/**
 * Executes a command synchronously (blocking)
 * Use with caution - prefer executeCommand for async execution
 */
export function executeCommandSync(
  command: string,
  options?: {
    cwd?: string;
    timeout?: number;
  }
): CommandResult {
  try {
    const shell = getExecutionShell();
    const stdout = execSync(command, {
      cwd: options?.cwd,
      timeout: options?.timeout,
      encoding: 'utf-8',
      shell,
    });

    return {
      stdout: stdout.trim(),
      stderr: '',
      exitCode: 0,
    };
  } catch (error: unknown) {
    const e = error as { stdout?: string; stderr?: string; status?: number; message?: string };
    return {
      stdout: e.stdout?.toString().trim() || '',
      stderr: e.stderr?.toString().trim() || e.message || '',
      exitCode: e.status || 1,
    };
  }
}
