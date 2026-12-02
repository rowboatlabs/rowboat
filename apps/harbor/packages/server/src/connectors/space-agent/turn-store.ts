import { TurnCreated, TurnEvent } from '@rowboat/agent-runtime/dist/turns.js';
import { KeyedMutex } from '@rowboat/agent-runtime/dist/runtime/keyed-mutex.js';
import type { ITurnRepo } from '@rowboat/agent-runtime/dist/runtime/repo.js';
import type { z } from 'zod';
import type { Store } from '../../store.js';

// The space agent's turns in Postgres (spec §8 The space agent, 2026-12-02):
// the loop's turn repository over `space_agent_turns`, in place of the
// desktop's JSONL files. Every event is validated on the way in and out, as
// the desktop's repository does, so a corrupt row fails the turn rather than
// replaying something the loop never wrote.

export class StoreTurnRepo implements ITurnRepo {
  private readonly mutex = new KeyedMutex();

  constructor(
    private readonly store: Store,
    private readonly spaceId: string,
  ) {}

  async create(event: z.infer<typeof TurnCreated>): Promise<void> {
    const parsed = TurnCreated.parse(event);
    if (!(await this.store.createAgentTurn(this.spaceId, parsed.turnId, parsed))) throw new Error(`turn ${parsed.turnId} already exists`);
  }

  async read(turnId: string): Promise<Array<z.infer<typeof TurnEvent>>> {
    const rows = await this.store.readAgentTurn(turnId);
    if (rows.length === 0) throw new Error(`turn ${turnId} not found`);
    return rows.map((row) => TurnEvent.parse(row));
  }

  async append(turnId: string, events: Array<z.infer<typeof TurnEvent>>): Promise<void> {
    const parsed = events.map((e) => TurnEvent.parse(e));
    if (!(await this.store.appendAgentTurn(turnId, parsed))) throw new Error(`turn ${turnId} not found`);
  }

  delete(turnId: string): Promise<void> {
    return this.store.deleteAgentTurn(turnId);
  }

  withLock<T>(turnId: string, fn: () => Promise<T>): Promise<T> {
    return this.mutex.run(turnId, fn);
  }
}
