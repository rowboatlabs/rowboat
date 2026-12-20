import { describe, expect, it, vi } from 'vitest';
import { postHuddle } from './huddle-post.js';
import { huddleSpacesOf } from './huddle-spaces.js';

// What a huddle leaves in the Space, shared by the desktop and the phone
// (2026-12-12): its recap starts a Session thread. Nothing else is posted
// since 2026-12-19: no tasks reply for the agent, since work is started in
// threads of its own during the call.

const summary = { done: ['Shipped the fix'], broken: [], asked: ['Fix the Safari login bug'] };

describe('postHuddle', () => {
  it('posts the recap as a session root, as the person, and nothing else', async () => {
    const posted: Array<[string, Record<string, unknown>]> = [];
    const client = {
      postMessage: vi.fn(async (spaceId: string, input: Record<string, unknown>) => {
        posted.push([spaceId, input]);
        return { message: { id: `m${posted.length}`, offset: posted.length }, invocations: [] };
      }),
    };
    const spaces = huddleSpacesOf(client as never);
    const root = await postHuddle(spaces, { spaceId: 'S1', agent: { id: 'A1', name: 'Atlas' }, summary, at: new Date('2026-12-12T10:00:00Z') });
    expect(root.id).toBe('m1');
    expect(posted).toHaveLength(1);
    expect(posted[0]![0]).toBe('S1');
    expect(posted[0]![1]).toMatchObject({ actingMode: 'direct', body: '**Huddle with Atlas**\n\n**Done since last time**\n- Shipped the fix\n\n**Asked for**\n- Fix the Safari login bug' });
    expect((posted[0]![1].session as { title: string }).title).toMatch(/^Huddle with Atlas · /);
    // No mention: the recap hands nothing to anyone.
    expect(String(posted[0]![1].body)).not.toContain('#member:');
  });
});
