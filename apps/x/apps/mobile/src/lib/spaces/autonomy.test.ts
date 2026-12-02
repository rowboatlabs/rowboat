import { describe, expect, it } from 'vitest';
import { autonomyLine, canBeDri, chartMemberIds, chartSpaceLine, driChoices, inHand } from './autonomy';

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

describe('the chart', () => {
  it('says what a member has in hand', () => {
    expect(inHand({ liveTasks: 0 })).toEqual({ text: 'Idle' });
    expect(inHand({ liveTasks: 1, current: { taskId: 't', title: 'Ship it', status: 'in_progress' } })).toEqual({ text: 'Ship it', status: 'in_progress' });
    expect(inHand({ liveTasks: 3, current: { taskId: 't', title: 'Ship it', status: 'blocked' } }).text).toBe('Ship it · +2 more');
  });

  it('says how much a space has live and whether it has a charter', () => {
    expect(chartSpaceLine({ liveTasks: 0, charter: false })).toBe('No live tasks · No charter yet');
    expect(chartSpaceLine({ liveTasks: 1, charter: true })).toBe('1 live task · Charter');
    expect(chartSpaceLine({ liveTasks: 4, charter: true })).toBe('4 live tasks · Charter');
  });

  it('lists everyone it names, DRI first', () => {
    expect(chartMemberIds([{ dri: { memberId: 'a', liveTasks: 0 }, members: [{ memberId: 'b', liveTasks: 0 }] }, { members: [{ memberId: 'c', liveTasks: 1 }] }])).toEqual(['a', 'b', 'c']);
  });
});
