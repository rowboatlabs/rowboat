import { describe, expect, it } from 'vitest';

import { startedCount, startedWhat } from './started';

describe('startedCount', () => {
  it('says nothing is started, then how many', () => {
    expect(startedCount(0)).toBe('Nothing started yet');
    expect(startedCount(1)).toBe('1 started');
    expect(startedCount(3)).toBe('3 started');
  });
});

describe('startedWhat', () => {
  it('names a task and who has it', () => {
    expect(startedWhat({ kind: 'task', to: 'Coder' })).toBe('Task · assigned to Coder');
    expect(startedWhat({ kind: 'task' })).toBe('Task · not assigned');
  });
  it('names a thread and who it is for', () => {
    expect(startedWhat({ kind: 'thread', to: 'Coder' })).toBe('Thread · for Coder');
    expect(startedWhat({ kind: 'thread' })).toBe('Thread');
  });
});
