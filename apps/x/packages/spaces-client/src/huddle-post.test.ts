import { describe, expect, it, vi } from 'vitest';
import { postHuddle } from './huddle-post.js';
import { huddleSpacesOf } from './huddle-spaces.js';

// The hand-off, shared by the desktop and the phone (2026-12-12): the summary
// starts a Session thread, and each agent's approved tasks are a reply in it.

const summary = { done: ['Shipped the fix'], broken: [], asked: ['Fix the Safari login bug'] };
const task = (title: string, agentId?: string) => ({ kind: 'pr' as const, title, detail: '', quote: '', asked: true, ...(agentId ? { agentId } : {}) });

describe('postHuddle', () => {
  it('posts the summary as a session root, then the tasks as a reply that mentions the agent, as the person', async () => {
    const posted: Array<[string, Record<string, unknown>]> = [];
    const client = {
      postMessage: vi.fn(async (spaceId: string, input: Record<string, unknown>) => {
        posted.push([spaceId, input]);
        return { message: { id: `m${posted.length}`, offset: posted.length }, invocations: [] };
      }),
    };
    const spaces = huddleSpacesOf(client as never);
    const out = await postHuddle(spaces, { spaceId: 'S1', agent: { id: 'A1', name: 'Atlas' }, summary, tasks: [task('Fix the Safari login bug')], at: new Date('2026-12-12T10:00:00Z') });
    expect(out.root.id).toBe('m1');
    expect(posted[0]![1]).toMatchObject({ actingMode: 'direct', body: '**Huddle with Atlas**\n\n**Done since last time**\n- Shipped the fix\n\n**Asked for**\n- Fix the Safari login bug' });
    expect((posted[0]![1].session as { title: string }).title).toMatch(/^Huddle with Atlas · /);
    expect(posted[1]![1]).toMatchObject({ actingMode: 'direct', threadRoot: 'm1' });
    expect(String(posted[1]![1].body)).toMatch(/^\[@Atlas\]\(#member:A1\) here are the tasks from our huddle, approved\./);
  });

  it('with the manager, gives each agent its own reply; with no tasks, posts the summary alone', async () => {
    const bodies: string[] = [];
    const spaces = { postMessage: async (_s: string, input: { body: string }) => { bodies.push(input.body); return { message: { id: `m${bodies.length}` } as never }; } };
    const team = [{ id: 'A1', name: 'Atlas', about: '' }, { id: 'B1', name: 'Bolt', about: '' }];
    await postHuddle(spaces, { spaceId: 'S1', agent: { id: 'huddle-manager', name: 'Rowboat' }, summary, tasks: [task('One', 'B1'), task('Two', 'A1'), task('Three', 'B1')], team });
    expect(bodies).toHaveLength(3);
    expect(bodies[1]).toContain('#member:B1');
    expect(bodies[1]).toContain('1. **PR:** One\n2. **PR:** Three');
    expect(bodies[2]).toContain('#member:A1');
    bodies.length = 0;
    await postHuddle(spaces, { spaceId: 'S1', agent: { id: 'A1', name: 'Atlas' }, summary, tasks: [] });
    expect(bodies).toHaveLength(1);
  });
});
