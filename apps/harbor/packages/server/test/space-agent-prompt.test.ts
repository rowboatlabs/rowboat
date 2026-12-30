import type { Member, Space, SpaceConnection } from '@rowboat/spaces-protocol';
import { describe, expect, it } from 'vitest';
import { systemPrompt } from '../src/connectors/space-agent/prompt.js';

// The space agent's standing prompt, for what it says of the space's apps.
const agent = { id: 'agent', kind: 'agent', displayName: 'Engineering agent' } as Member;
const space = { id: 'space', name: 'Engineering' } as Space;
const machine = (extra: Partial<SpaceConnection> = {}) =>
  ({ id: 'c1', name: 'Machine', app: { slug: 'rowboat_machine', name: 'Machine' }, status: 'active', agentAccess: 'write', askBeforeChanges: false, ...extra }) as SpaceConnection;
const prompt = (connections: SpaceConnection[]) => systemPrompt({ agent, space, orgName: 'Acme', members: [agent], connections });

describe('the space agent\'s prompt', () => {
  it('tells it the space has a machine to run code on, shared and kept, while it may use it (2026-12-17)', () => {
    expect(prompt([machine()])).toContain('Machine is this space\'s Linux machine');
    expect(prompt([machine()])).toContain('work in a folder named for the task');
    expect(prompt([machine({ agentAccess: 'off' })])).not.toContain('Linux machine');
    expect(prompt([machine({ status: 'failed' })])).not.toContain('Linux machine');
    expect(prompt([])).not.toContain('Linux machine');
  });
});
