import fs from 'fs';
import path from 'path';
import { events, PrefixLogger } from '@x/shared';
import type { RowboatEvent, ConsumerResult } from '@x/shared/dist/events.js';
import { RoutingError, type EventConsumer } from './consumer.js';
import { PENDING_DIR, DONE_DIR, ensureEventDirs } from './producer.js';

const log = new PrefixLogger('Events:Processor');

/**
 * Waits before the 2nd, 3rd and 4th try of an event whose routing failed or
 * whose target was busy; after the 4th it goes to `done/` with the error.
 * 2026-12: before this, one failed try dropped the event for good. Few tries,
 * because each failed routing try costs several model requests and holds the
 * queue while they fail; spread out, so a rate limit or a long agent run has
 * time to clear.
 */
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000];

let registeredConsumers: EventConsumer[] = [];

export function registerConsumer(consumer: EventConsumer): void {
    registeredConsumers.push(consumer);
    log.log(`registered consumer: ${consumer.name}`);
}

/** @internal — for tests. */
export function _resetConsumersForTests(): void {
    registeredConsumers = [];
}

function moveEventToDone(filename: string, enriched: RowboatEvent): void {
    const donePath = path.join(DONE_DIR, filename);
    const pendingPath = path.join(PENDING_DIR, filename);
    fs.writeFileSync(donePath, JSON.stringify(enriched, null, 2), 'utf-8');
    try {
        fs.unlinkSync(pendingPath);
    } catch (err) {
        log.log(`failed to remove pending event ${filename}: ${err instanceof Error ? err.message : String(err)}`);
    }
}

/**
 * Record progress in the pending file, so neither a retry nor an app restart
 * runs a target twice. Write + rename: a half-written file would be taken for
 * a malformed event and dropped.
 */
function savePending(filename: string, event: RowboatEvent): boolean {
    const pendingPath = path.join(PENDING_DIR, filename);
    try {
        fs.writeFileSync(`${pendingPath}.tmp`, JSON.stringify(event, null, 2), 'utf-8');
        fs.renameSync(`${pendingPath}.tmp`, pendingPath);
        return true;
    } catch (err) {
        log.log(`event:${event.id} — failed to save progress: ${err instanceof Error ? err.message : String(err)}`);
        return false;
    }
}

/**
 * Materialize the legacy `targetFilePath` field — events written by the
 * pre-rename code carry the flat field; the new processor reads it as a
 * live-note targeted re-run.
 */
function migrateLegacyTarget(event: RowboatEvent): RowboatEvent {
    if (event.target || !event.targetFilePath) return event;
    return { ...event, target: { consumer: 'live-note', id: event.targetFilePath } };
}

async function processOneEvent(filename: string): Promise<void> {
    const pendingPath = path.join(PENDING_DIR, filename);

    let event: RowboatEvent;
    try {
        const raw = fs.readFileSync(pendingPath, 'utf-8');
        const parsed = JSON.parse(raw);
        event = events.RowboatEventSchema.parse(parsed);
        event = migrateLegacyTarget(event);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        log.log(`event:${filename} — malformed, moving to done with error: ${msg}`);
        const stub: RowboatEvent = {
            id: filename.replace(/\.json$/, ''),
            source: 'unknown',
            type: 'unknown',
            createdAt: new Date().toISOString(),
            payload: '',
            processedAt: new Date().toISOString(),
            error: `Failed to parse: ${msg}`,
        };
        moveEventToDone(filename, stub);
        return;
    }

    if (event.nextAttemptAt && Date.parse(event.nextAttemptAt) > Date.now()) return;

    log.log(`event:${event.id} — received source=${event.source} type=${event.type}`);

    if (registeredConsumers.length === 0) {
        // No consumers — drop with a note in `done/` so the dir doesn't fill.
        const enriched: RowboatEvent = {
            ...event,
            processedAt: new Date().toISOString(),
            consumers: {},
        };
        moveEventToDone(filename, enriched);
        return;
    }

    const attempt = (event.attempts ?? 0) + 1;
    const lastTry = attempt > RETRY_DELAYS_MS.length;
    const consumers: Record<string, ConsumerResult> = { ...event.consumers };
    const save = () => savePending(filename, { ...event, consumers });

    // Pass-1: run all consumers' routing concurrently. Each consumer is
    // responsible for short-circuiting when `event.target?.consumer === this.name`.
    const passOne = await Promise.all(registeredConsumers.map(async (consumer) => {
        const result = consumers[consumer.name] ??= { candidateIds: [], runIds: [], needsRouting: true };
        const waiting = result.pendingIds ?? [];
        let toFire: string[] = [];
        let error: string | undefined;
        if (!result.needsRouting && waiting.length === 0) return { consumer, result, toFire, error };

        try {
            const targets = await consumer.listEligibleTargets();
            // Left over from an earlier try: the user may have paused or
            // deleted the target since.
            for (const id of waiting) {
                if (targets.some(t => t.id === id)) toFire.push(id);
                else (result.errors ??= []).push(`${id}: no longer eligible`);
            }
            result.pendingIds = toFire;
            if (result.needsRouting) {
                const known = new Set(result.candidateIds);
                let found: string[];
                try {
                    found = await consumer.findCandidates(event, targets.filter(t => !known.has(t.id)));
                    result.needsRouting = false;
                } catch (err) {
                    if (!(err instanceof RoutingError)) throw err;
                    error = err.message;
                    found = err.candidateIds;
                }
                result.candidateIds = [...result.candidateIds, ...found];
                toFire = [...toFire, ...found];
                result.pendingIds = toFire;
            }
        } catch (err) {
            error = err instanceof Error ? err.message : String(err);
        }
        if (error !== undefined) {
            log.log(`event:${event.id} — consumer ${consumer.name} Pass-1 failed (try ${attempt}): ${error}`);
        }
        return { consumer, result, toFire, error };
    }));

    if (passOne.some(({ toFire }) => toFire.length > 0)) save();

    // Firing: each consumer fires its candidates sequentially (preserves
    // per-target FIFO). Consumers run in parallel via Promise.all.
    await Promise.all(passOne.map(async ({ consumer, result, toFire }) => {
        const errors = result.errors ?? [];

        for (const id of toFire) {
            try {
                const r = await consumer.fireCandidate(event, id);
                if (r.busy && !lastTry) {
                    log.log(`event:${event.id} — consumer ${consumer.name} candidate ${id} busy (try ${attempt})`);
                    continue;
                }
                if (r.runId) result.runIds.push(r.runId);
                if (r.error) {
                    errors.push(`${id}: ${r.error}${r.busy ? ` (gave up after ${attempt} tries)` : ''}`);
                }
            } catch (err) {
                const msg = err instanceof Error ? err.message : String(err);
                log.log(`event:${event.id} — consumer ${consumer.name} candidate ${id} threw: ${msg}`);
                errors.push(`${id}: ${msg}`);
            }
            result.pendingIds = result.pendingIds?.filter(p => p !== id);
            if (errors.length > 0) result.errors = errors;
            save();
        }

        if (toFire.length > 0) {
            log.log(`event:${event.id} — ${consumer.name} processed ok=${result.runIds.length} errors=${errors.length} waiting=${result.pendingIds?.length ?? 0}`);
        }
    }));

    const workLeft = Object.values(consumers).some(c => c.needsRouting || c.pendingIds?.length);
    if (workLeft && !lastTry) {
        const delayMs = RETRY_DELAYS_MS[attempt - 1];
        event = { ...event, attempts: attempt, nextAttemptAt: new Date(Date.now() + delayMs).toISOString() };
        if (save()) {
            log.log(`event:${event.id} — try ${attempt} left work over, next try in ${delayMs / 1000}s`);
            return;
        }
        // Without the saved state every tick would start over and run the
        // finished targets again, so give up now instead.
    }

    for (const { result, error } of passOne) {
        const errors = result.errors ?? [];
        if (error !== undefined) errors.push(`routing failed after ${attempt} tries: ${error}`);
        for (const id of result.pendingIds ?? []) errors.push(`${id}: not run`);
        if (errors.length > 0) result.errors = errors;
    }

    // Retry state stays out of done/.
    const enriched: RowboatEvent = { ...event, processedAt: new Date().toISOString(), consumers: {} };
    delete enriched.attempts;
    delete enriched.nextAttemptAt;
    for (const [name, { candidateIds, runIds, errors }] of Object.entries(consumers)) {
        enriched.consumers![name] = { candidateIds, runIds, ...(errors ? { errors } : {}) };
    }

    moveEventToDone(filename, enriched);
}

export async function processPendingEvents(): Promise<void> {
    ensureEventDirs();

    let filenames: string[];
    try {
        filenames = fs.readdirSync(PENDING_DIR).filter(f => f.endsWith('.json'));
    } catch (err) {
        log.log(`failed to read pending dir: ${err instanceof Error ? err.message : String(err)}`);
        return;
    }

    if (filenames.length === 0) return;

    // FIFO: monotonic IDs are lexicographically sortable
    filenames.sort();

    if (filenames.length > 1) {
        log.log(`tick — ${filenames.length} pending events`);
    }

    for (const filename of filenames) {
        try {
            await processOneEvent(filename);
        } catch (err) {
            log.log(`event:${filename} — unhandled error: ${err instanceof Error ? err.message : String(err)}`);
            // Keep the loop alive — don't move file, will retry on next tick
        }
    }
}
