import { describe, expect, it } from 'vitest';
import type { AgentListing } from '@rowboat/spaces-protocol';

import { freshSignIn, lastSignedIn, signalStatus } from './muse-agent.js';

// "Muse can talk to Rowboat" while the page is open (2026-12-22, #1811's
// simulator check): Muse first signs in while its owner watches the page, so
// the page reads its keys again with its signal and keeps the later time.
describe('Muse signing in', () => {
  const listing = (id: string, keys: Array<{ lastUsedAt?: string; revokedAt?: string }>) =>
    ({ agent: { id }, keys }) as unknown as AgentListing;

  it('is the latest use of a key not revoked', () => {
    expect(lastSignedIn([])).toBeUndefined();
    expect(lastSignedIn([
      { lastUsedAt: '2026-12-22T10:00:00Z' },
      { lastUsedAt: '2026-12-22T11:00:00Z', revokedAt: '2026-12-22T11:30:00Z' },
      { lastUsedAt: '2026-12-22T09:00:00Z' },
      {},
    ])).toBe('2026-12-22T10:00:00Z');
  });

  it('turns on when a fresh listing shows the first sign-in', () => {
    const now = Date.parse('2026-12-22T10:55:20Z');
    const opened = freshSignIn(undefined, null, 'muse');
    expect(signalStatus({ url: 'u' }, opened, now).talks.ok).toBe(false);
    const fresh = freshSignIn(undefined, [listing('other', [{ lastUsedAt: '2026-12-22T09:00:00Z' }]), listing('muse', [{}, { lastUsedAt: '2026-12-22T10:55:13Z' }])], 'muse');
    expect(fresh).toBe('2026-12-22T10:55:13Z');
    expect(signalStatus({ url: 'u' }, fresh, now).talks).toEqual({ ok: true, line: 'Muse can talk to Rowboat · last connected just now' });
  });

  it('keeps the later of what it knew and what the listing says', () => {
    expect(freshSignIn('2026-12-22T10:00:00Z', [listing('muse', [{ lastUsedAt: '2026-12-22T09:00:00Z' }])], 'muse')).toBe('2026-12-22T10:00:00Z');
    expect(freshSignIn('2026-12-22T10:00:00Z', [listing('muse', [{ lastUsedAt: '2026-12-22T11:00:00Z' }])], 'muse')).toBe('2026-12-22T11:00:00Z');
    // A listing that failed or lost the agent keeps what was known.
    expect(freshSignIn('2026-12-22T10:00:00Z', null, 'muse')).toBe('2026-12-22T10:00:00Z');
    expect(freshSignIn('2026-12-22T10:00:00Z', [], 'muse')).toBe('2026-12-22T10:00:00Z');
  });
});
