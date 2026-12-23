import { describe, expect, it } from 'vitest';

import { coveredSpaces, spaceParams, whereOf } from './across';

// Activity's rows across spaces (2026-12-22, #1777, #1786).
describe('where a row across spaces is', () => {
  const me = 'mem_me';
  const ana = { id: 'mem_ana', displayName: 'Ana' };

  it('names a shared space with its hash, and says when it is archived', () => {
    expect(whereOf({ name: 'launch', kind: 'shared', archived: false }, undefined, me)).toEqual({ label: '#launch', title: 'launch', direct: false, archived: false });
    expect(whereOf({ name: 'old', kind: 'shared', archived: true }, undefined, me).archived).toBe(true);
  });

  it('names a DM for the other person, or you in your own', () => {
    const dm = { name: 'dm', kind: 'direct' as const, archived: false };
    expect(whereOf(dm, [{ id: me, displayName: 'Me' }, ana], me, (m) => `${m.displayName}!`)).toEqual({ label: 'Ana!', title: 'Ana!', direct: true, archived: false });
    expect(whereOf(dm, [{ id: me, displayName: 'Me' }], me).label).toBe('Me (you)');
    expect(whereOf(dm, undefined, me)).toEqual({ label: 'Direct message', direct: true, archived: false });
  });

  it('says "A space" for one Home has not listed yet', () => {
    expect(whereOf(undefined, undefined, me)).toEqual({ label: 'A space', direct: false, archived: false });
  });

  it('opens a row with the params a space’s screens take', () => {
    expect(spaceParams('acme.test', me, 'S1', { label: '#launch', title: 'launch', direct: false, archived: false })).toEqual({ org: 'acme.test', space: 'S1', me, title: 'launch' });
    expect(spaceParams('acme.test', me, 'D1', { label: 'Ana', title: 'Ana', direct: true, archived: false })).toEqual({ org: 'acme.test', space: 'D1', me, title: 'Ana', kind: 'direct' });
  });

  it('covers the spaces Harbor answers for: shared ones not archived, then DMs', () => {
    expect(
      coveredSpaces([
        { id: 'd', kind: 'direct', archived: false },
        { id: 'a', kind: 'shared', archived: false },
        { id: 'z', kind: 'shared', archived: true },
      ]),
    ).toEqual(['a', 'd']);
  });
});
