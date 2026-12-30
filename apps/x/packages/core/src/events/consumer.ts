import type { RowboatEvent } from '@x/shared/dist/events.js';

/**
 * A target (live note, bg-task, …) that a consumer might fire on an event.
 * The `id` is consumer-defined — a workspace-relative path for live-note, a
 * slug for bg-task. The processor never interprets it.
 */
export interface EventConsumerTarget {
    id: string;
    instructions: string;
    eventMatchCriteria: string;
}

export interface EventConsumerFireResult {
    runId: string | null;
    error?: string;
    /** The target was already running, so this event did not reach it. The
     *  processor keeps the event and fires this target again later. */
    busy?: boolean;
}

/**
 * Pass-1 could not be completed. Thrown rather than returned as "no match", so
 * the processor can tell the two apart and route again later. `candidateIds`
 * holds what the batches that did succeed matched; those still fire now.
 */
export class RoutingError extends Error {
    constructor(message: string, readonly candidateIds: string[]) {
        super(message);
        this.name = 'RoutingError';
    }
}

/**
 * An event consumer registers itself with the event processor in `init.ts`.
 * On each pending event, the processor runs all consumers' `findCandidates`
 * concurrently (Pass-1 routing), then fires each consumer's candidates
 * sequentially (preserves per-target FIFO) while consumers run in parallel.
 */
export interface EventConsumer {
    /** Stable identifier for logging and the enriched event `consumers` map. */
    name: string;

    /** All eligible candidates this consumer would consider routing into. */
    listEligibleTargets(): Promise<EventConsumerTarget[]>;

    /**
     * Pass-1 routing. The implementation usually short-circuits when
     * `event.target?.consumer === this.name`, otherwise delegates to
     * `routeBatch` from `./routing.js`.
     */
    findCandidates(event: RowboatEvent, targets: EventConsumerTarget[]): Promise<string[]>;

    /** Fire the consumer's agent on a single candidate id. */
    fireCandidate(event: RowboatEvent, id: string): Promise<EventConsumerFireResult>;
}
