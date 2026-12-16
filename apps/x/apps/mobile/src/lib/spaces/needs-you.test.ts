import { describe, expect, it } from 'vitest';
import type { ThreadListing } from '@rowboat/spaces-protocol';

import { needsYouThreads } from './needs-you';

const t = (id: string, status: string, at: string) => ({ root: { id }, status, lastActivityAt: at }) as unknown as ThreadListing;

describe('needsYouThreads', () => {
  it('keeps the threads that need you, newest first', () => {
    const list = [t('a', 'idle', '2026-12-16T03:00:00Z'), t('b', 'needs_you', '2026-12-16T01:00:00Z'), t('c', 'needs_you', '2026-12-16T02:00:00Z'), t('d', 'working', '2026-12-16T04:00:00Z')];
    expect(needsYouThreads(list).map((x) => x.root.id)).toEqual(['c', 'b']);
  });

  it('shows a few', () => {
    const list = Array.from({ length: 8 }, (_, i) => t(`x${i}`, 'needs_you', `2026-12-16T0${i}:00:00Z`));
    expect(needsYouThreads(list, 5)).toHaveLength(5);
  });
});
