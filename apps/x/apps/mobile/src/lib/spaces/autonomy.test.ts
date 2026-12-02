import { describe, expect, it } from 'vitest';
import { autonomyLine, canBeDri, driChoices } from './autonomy';

// Autonomous spaces on the phone (2026-12-02): who is offered as DRI, and the words the screens show.

const agent = (id: string, displayName: string, extra: Record<string, unknown> = {}) => ({ id, displayName, kind: 'agent' as const, ...extra });

describe('canBeDri', () => {
  it('takes a team agent and nothing else', () => {
    expect(canBeDri(agent('a', 'Ada'))).toBe(true);
    expect(canBeDri({ kind: 'human' })).toBe(false);
    expect(canBeDri(agent('p', 'Mine', { personal: true }))).toBe(false);
    expect(canBeDri(agent('c', 'Linear', { agentKind: 'connection' }))).toBe(false);
    expect(canBeDri(agent('d', 'Gone', { deactivatedAt: '2026-12-01T00:00:00.000Z' }))).toBe(false);
    expect(canBeDri(agent('r', 'Removed', { removedAt: '2026-12-01T00:00:00.000Z' }))).toBe(false);
  });

  it('offers the team agents by name', () => {
    const people = [agent('b', 'Zed'), { id: 'h', displayName: 'Hal', kind: 'human' as const }, agent('a', 'Ada')];
    expect(driChoices(people).map((m) => m.id)).toEqual(['a', 'b']);
  });
});

describe('autonomyLine', () => {
  const nameOf = (id: string) => (id === 'a' ? 'Ada' : 'Unknown member');
  it('names the DRI, or says there is none, or that the space is regular', () => {
    expect(autonomyLine({ autonomous: true, dri: 'a' }, nameOf)).toBe('Autonomous · DRI: Ada');
    expect(autonomyLine({ autonomous: true }, nameOf)).toBe('Autonomous · no DRI');
    expect(autonomyLine({}, nameOf)).toBe('Regular');
    expect(autonomyLine({ autonomous: false, dri: 'a' }, nameOf)).toBe('Regular');
  });
});
