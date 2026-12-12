import { describe, expect, it } from 'vitest';
import type { ConnectionTriggerType, SpaceConnection } from '@rowboat/spaces-protocol';

import {
  authoriseInBrowser,
  connectionAppOf,
  connectionSummary,
  draftProblems,
  draftsFor,
  fieldsByType,
  nextStep,
  peekConnections,
  rememberConnection,
  rememberConnections,
  shownArguments,
  toggleDraft,
  triggersToSave,
  withdrawnTriggers,
} from './connections';

// A space's connections on the phone (2026-12-12, #1465): what a row says,
// the "What it posts" drafts, and coming back from the in-app browser.

const connection = (extra: Partial<SpaceConnection> = {}): SpaceConnection => ({
  id: '01CONN', spaceId: 'S', memberId: 'M-linear', app: { slug: 'linear', name: 'Linear' }, name: 'Linear', status: 'active',
  triggers: [], filter: true, paused: false, agentAccess: 'off', askBeforeChanges: true, createdBy: 'gagan', createdAt: '2026-12-12T00:00:00Z',
  posted: 0, skipped: 0, ...extra,
});

const types: ConnectionTriggerType[] = [
  { slug: 'ISSUE_CREATED', name: 'Issue created', description: '', config: { properties: { team_id: { type: 'string', title: 'Team' } }, required: ['team_id'] } },
  { slug: 'COMMENT_ADDED', name: 'Comment added', description: '', config: {} },
];

describe('the list held per space', () => {
  it('keeps each space’s list and the app behind each connection member, and folds one change in', () => {
    rememberConnections('org', 'S', { connections: [connection()], available: true, filterAvailable: true });
    expect(connectionAppOf('org', 'M-linear')?.name).toBe('Linear');
    rememberConnection('org', connection({ paused: true }));
    expect(peekConnections('org', 'S')?.connections[0]?.paused).toBe(true);
    rememberConnection('org', connection({ id: '01NEW', memberId: 'M-gh', app: { slug: 'github', name: 'GitHub' } }));
    expect(peekConnections('org', 'S')?.connections.map((c) => c.id)).toEqual(['01CONN', '01NEW']);
    expect(connectionAppOf('org', 'M-gh')?.slug).toBe('github');
  });
});

describe('what a row says', () => {
  it('names what it posts and what agents may do', () => {
    const posting = connection({ triggers: [{ slug: 'ISSUE_CREATED', name: 'Issue created', config: {} }], agentAccess: 'write' });
    expect(connectionSummary(posting, types)).toBe('Posts Issue created · Agents can read and, with approval, change it');
    expect(connectionSummary(connection({ agentAccess: 'write', askBeforeChanges: false }), types)).toBe('Posts nothing yet · Agents can read and change it without asking');
    // Until the app's events are known, nothing is said of posts.
    expect(connectionSummary(connection({ agentAccess: 'read' }), undefined)).toBe('Agents can read it');
    // An app with no events is connected for agents alone.
    expect(connectionSummary(connection(), [])).toBe('Agents can’t use it yet');
  });

  it('offers the step after authorising only while it is still to take', () => {
    expect(nextStep(connection(), types)).toBe('posts');
    expect(nextStep(connection(), [])).toBe('agents');
    expect(nextStep(connection({ agentAccess: 'read' }), [])).toBeUndefined();
    expect(nextStep(connection({ status: 'pending' }), types)).toBeUndefined();
    expect(nextStep(connection({ triggers: [{ slug: 'COMMENT_ADDED', name: 'Comment added', config: {} }] }), types)).toBeUndefined();
    expect(nextStep(connection(), undefined)).toBeUndefined();
  });
});

describe('what it posts', () => {
  const fields = fieldsByType(types);

  it('starts from the saved triggers, adds one with defaults, and drops a kind as a whole', () => {
    const saved = [{ slug: 'ISSUE_CREATED', name: 'Issue created', config: { team_id: 'ENG' } }, { slug: 'GONE', name: 'Gone', config: {} }];
    const drafts = draftsFor(saved, fields);
    expect(drafts).toEqual([{ id: 0, slug: 'ISSUE_CREATED', saved: { team_id: 'ENG' }, values: { team_id: 'ENG' } }]);
    expect(withdrawnTriggers(saved, fields).map((t) => t.slug)).toEqual(['GONE']);
    const more = toggleDraft(drafts, 'COMMENT_ADDED', true, fields);
    expect(more.map((d) => [d.id, d.slug])).toEqual([[0, 'ISSUE_CREATED'], [1, 'COMMENT_ADDED']]);
    expect(toggleDraft(more, 'COMMENT_ADDED', true, fields)).toHaveLength(2);
    expect(toggleDraft(more, 'ISSUE_CREATED', false, fields).map((d) => d.slug)).toEqual(['COMMENT_ADDED']);
  });

  it('blocks a required setting left empty, and sends back an untouched trigger as it was', () => {
    const fresh = toggleDraft([], 'ISSUE_CREATED', true, fields)[0]!;
    expect(draftProblems(fresh, fields)).toEqual({ team_id: 'Team is required' });
    const saved = draftsFor([{ slug: 'ISSUE_CREATED', name: 'Issue created', config: { team_id: 'ENG', extra: 1 } }], fields);
    expect(triggersToSave(saved, fields)).toEqual([{ slug: 'ISSUE_CREATED', config: { team_id: 'ENG', extra: 1 } }]);
  });
});

describe('authoriseInBrowser', () => {
  it('closes the browser itself once Harbor reads the connection as authorised', async () => {
    let close!: () => void;
    let reads = 0;
    let dismissed = 0;
    const result = await authoriseInBrowser({
      open: () => new Promise<void>((resolve) => { close = resolve; }),
      dismiss: () => { dismissed++; close(); },
      read: async () => connection({ status: ++reads < 3 ? 'pending' : 'active' }),
      wait: () => Promise.resolve(),
    });
    expect(result?.status).toBe('active');
    expect(dismissed).toBe(1);
    expect(reads).toBe(3);
  });

  it('reads it once more when the person closes the browser first', async () => {
    let reads = 0;
    const result = await authoriseInBrowser({
      open: async () => undefined,
      dismiss: () => { throw new Error('not dismissed'); },
      read: async () => { reads++; return connection({ status: 'pending' }); },
      wait: () => new Promise(() => {}),
    });
    expect(result?.status).toBe('pending');
    expect(reads).toBe(1);
  });

  it('answers nothing when the connection cannot be read', async () => {
    const result = await authoriseInBrowser({ open: async () => undefined, dismiss: () => {}, read: () => Promise.reject(new Error('offline')), wait: () => new Promise(() => {}) });
    expect(result).toBeUndefined();
  });
});

describe('shownArguments', () => {
  it('lists every argument by name, cuts long values and long lists, and shows all when asked', () => {
    const args = Object.fromEntries(Array.from({ length: 10 }, (_, i) => [`a${i}`, i === 0 ? 'x'.repeat(200) : i === 1 ? { n: 1 } : 'v']));
    const shown = shownArguments(args, false);
    expect(shown.rows).toHaveLength(8);
    expect(shown.rows[0]![1]).toHaveLength(161);
    expect(shown.rows[1]).toEqual(['a1', '{"n":1}']);
    expect(shown.more).toBe(2);
    expect(shown.cut).toBe(true);
    const all = shownArguments(args, true);
    expect(all.rows).toHaveLength(10);
    expect(all.rows[0]![1]).toHaveLength(200);
    expect(shownArguments({}, false)).toEqual({ rows: [], more: 0, cut: false });
  });
});
