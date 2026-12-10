import { beforeEach, describe, expect, it } from 'vitest';

import { currentView, enterView, plainExcerpt, resetViews, shouldBanner, type NotifyFrame } from './notify-banner';

const frame = (extra: Partial<NotifyFrame> = {}): NotifyFrame =>
  ({ kind: 'notify', spaceId: 'S', messageId: 'm', reason: 'mention', author: { memberId: 'harsh' }, title: 'Harsh mentioned you · design', body: 'hi', at: '2026-12-10T00:00:00Z', ...extra }) as NotifyFrame;

describe('shouldBanner', () => {
  beforeEach(() => resetViews());

  it('shows a mention elsewhere while the app is open, and nothing in the background', () => {
    expect(shouldBanner(null, 'org', frame(), true)).toBe(true);
    expect(shouldBanner(null, 'org', frame(), false)).toBe(false);
  });

  it('stays quiet for the stream or thread already on screen', () => {
    const leaveChat = enterView({ org: 'org', space: 'S' });
    expect(shouldBanner(currentView(), 'org', frame(), true)).toBe(false);
    expect(shouldBanner(currentView(), 'org', frame({ threadRootId: 'r' }), true)).toBe(true);
    const leaveThread = enterView({ org: 'org', space: 'S', thread: 'r' });
    expect(shouldBanner(currentView(), 'org', frame({ threadRootId: 'r' }), true)).toBe(false);
    expect(shouldBanner(currentView(), 'org', frame(), true)).toBe(true);
    leaveThread();
    expect(shouldBanner(currentView(), 'org', frame(), true)).toBe(false);
    leaveChat();
    expect(currentView()).toBeNull();
    expect(shouldBanner(currentView(), 'other-org', frame(), true)).toBe(true);
  });
});

describe('plainExcerpt', () => {
  it('drops Markdown emphasis from Harbor\'s excerpt', () => {
    expect(plainExcerpt('**Design crit** moved to `Wed`')).toBe('Design crit moved to Wed');
  });
});
