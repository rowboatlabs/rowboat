import { statSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import {
    BackgroundUsageSchema, DAILY_EXTENSION, UsageCommandSchema,
    type BackgroundUsage, type UsageCommand, type UsageKind,
} from '@x/shared/dist/background-usage.js';
import type { LlmUsageInput } from '../analytics/usage.js';
import { WorkDir } from '../config/config.js';

const file = path.join(WorkDir, 'background-usage.sqlite');
const LedgerSchema = BackgroundUsageSchema.omit({ paused: true }).extend({ manual: z.boolean() });
type Ledger = z.infer<typeof LedgerSchema>;

// 2027-01-01 — The daily limit follows local midnight, including on DST changes.
function today(): string {
    const date = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function freshDay(day: string, { limit = 0, manual = false } = {}): Ledger {
    const empty = () => ({ calls: 0, input: 0, output: 0, total: 0, unknown: 0 });
    return { day, limit, manual, extra: 0, used: 0, byKind: { classifier: empty(), graph: empty() } };
}

function pauseReason(state: Ledger): BackgroundUsage['paused'] {
    if (state.manual) return 'manual';
    return state.limit > 0 && state.used >= state.limit + state.extra ? 'limit' : null;
}

function apply(state: Ledger, command: UsageCommand): void {
    switch (command.type) {
        case 'pause': state.manual = true; break;
        case 'resume': state.manual = false; break;
        case 'extend':
            // 2027-01-01 — Recheck under the lock in case a second window or midnight intervened.
            if (pauseReason(state) === 'limit') state.extra += DAILY_EXTENSION;
            break;
        case 'setLimit':
            if (command.limit !== state.limit) state.extra = 0;
            state.limit = command.limit;
            break;
    }
}

function tokens(n: number | undefined): number | undefined {
    return n !== undefined && Number.isSafeInteger(n) && n >= 0 ? n : undefined;
}

function add(a: number, b: number): number {
    return Math.min(Number.MAX_SAFE_INTEGER, a + b);
}

function account(state: Ledger, kind: UsageKind, usage: LlmUsageInput | undefined): void {
    const counter = state.byKind[kind];
    const input = tokens(usage?.inputTokens);
    const output = tokens(usage?.outputTokens);
    const total = tokens(usage?.totalTokens);
    // 2027-01-01 — Charge total-only reports without inventing a split or charging the same tokens twice.
    const charged = Math.max(add(input ?? 0, output ?? 0), total ?? 0);
    counter.total = add(counter.total, charged);
    if (input === undefined || output === undefined) counter.incompleteSplit = true;
    counter.calls++;
    counter.input = add(counter.input, input ?? 0);
    counter.output = add(counter.output, output ?? 0);
    if (input === undefined && output === undefined && total === undefined) counter.unknown++;
    state.used = add(state.used, charged);
}

// 2027-01-01 — A failed local write must not retry a paid request. Retain its
// counts in this worker and retry on the next read or write before allowing work.
const pending: { day: string; kind: UsageKind; usage?: LlmUsageInput }[] = [];

// 2027-01-01 — Older standalone servers can still run existing jobs without
// metering. Never bypass a limit set by a newer runtime in the same workspace.
function sqlite() {
    const module = process.getBuiltinModule?.('node:sqlite');
    if (!module) throw new Error('Background usage needs Node 22.13+ with node:sqlite enabled.');
    return module;
}

function ledger(command: UsageCommand = { type: 'status' }): Ledger {
    const write = command.type !== 'status' || pending.length > 0;
    if (!write && !statSync(file, { throwIfNoEntry: false })) return freshDay(today());
    const { DatabaseSync } = sqlite();
    const db = new DatabaseSync(file, { readOnly: !write });
    try {
        // 2027-01-01 — Electron and the sync worker share this row. Lock before
        // reading it so concurrent completions cannot overwrite a pause or each other.
        db.exec('PRAGMA busy_timeout = 250');
        if (write) {
            db.exec('BEGIN IMMEDIATE; CREATE TABLE IF NOT EXISTS usage (id INTEGER PRIMARY KEY, state TEXT NOT NULL)');
        } else if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'usage'").get()) {
            return freshDay(today());
        }
        const row = db.prepare('SELECT state FROM usage WHERE id = 1').get();
        const saved = row && LedgerSchema.parse(JSON.parse(String(row.state)));
        const day = today();
        const state = saved?.day === day ? saved : freshDay(day, saved);
        if (write) {
            for (const report of pending) {
                if (report.day === day) account(state, report.kind, report.usage);
            }
            apply(state, command);
            db.prepare('INSERT OR REPLACE INTO usage VALUES (1, ?)').run(JSON.stringify(state));
            db.exec('COMMIT');
            pending.length = 0;
        }
        return state;
    } finally {
        db.close();
    }
}

export function canStartBackgroundJob(): boolean {
    try {
        return pauseReason(ledger()) === null;
    } catch (error) {
        console.error('[BackgroundUsage] Cannot check limit, deferring work', error);
        return false;
    }
}

export function recordBackgroundUsage(kind: UsageKind, usage: LlmUsageInput | undefined): void {
    if (!process.getBuiltinModule?.('node:sqlite')) return;
    pending.push({ day: today(), kind, usage });
    try {
        ledger();
    } catch (error) {
        console.error('[BackgroundUsage] Could not persist usage, will retry', error);
    }
}

export function backgroundUsage(command: UsageCommand): BackgroundUsage {
    sqlite();
    const state = ledger(UsageCommandSchema.parse(command));
    const { day, limit, extra, used, byKind } = state;
    return { day, limit, extra, used, byKind, paused: pauseReason(state) };
}
