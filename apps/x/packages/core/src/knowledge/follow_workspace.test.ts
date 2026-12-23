import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { NoteIndex, diskNoteIndexIO } from './note_index.js';
import { followRelayedWorkspaceEvents, followWorkspaceChange, touchesKnowledge, type KnowledgeIndexes } from './follow_workspace.js';

// The child server's relayed watcher events keep main's note index current
// (2026-12-23): it was read once at launch and never moved on.

let root: string;
beforeEach(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'follow-ws-'));
  await fs.mkdir(path.join(root, 'knowledge/Notes'), { recursive: true });
  await fs.writeFile(path.join(root, 'knowledge/Notes/Plan.md'), '# Plan\n');
});
afterEach(() => fs.rm(root, { recursive: true, force: true }));

/** A server's events client, as far as the relay uses it. */
function relay() {
  const listeners = new Map<string, Set<(payload: unknown) => void>>();
  return {
    on(channel: string, listener: (payload: unknown) => void) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(listener);
      return () => listeners.get(channel)!.delete(listener);
    },
    emit(channel: string, payload: unknown) {
      for (const l of listeners.get(channel) ?? []) l(payload);
    },
  };
}

describe('followRelayedWorkspaceEvents', () => {
  it('moves the note index on with the relayed events: a new note, a move, a delete', async () => {
    const index = new NoteIndex(diskNoteIndexIO(root));
    expect((await index.read()).notes.map((n) => n.path)).toEqual(['knowledge/Notes/Plan.md']);
    const invalidate = vi.fn();
    const server = relay();
    const stop = followRelayedWorkspaceEvents(server.on, { invalidate, apply: (e) => index.apply(e) });

    await fs.writeFile(path.join(root, 'knowledge/Ada.md'), '# Ada\nSee [[Notes/Plan]].\n');
    server.emit('workspace:didChange', { type: 'created', path: 'knowledge/Ada.md', kind: 'file' });
    await vi.waitFor(async () => expect((await index.read()).notes.map((n) => n.path)).toContain('knowledge/Ada.md'));

    await fs.mkdir(path.join(root, 'knowledge/Projects'));
    await fs.rename(path.join(root, 'knowledge/Notes/Plan.md'), path.join(root, 'knowledge/Projects/Plan.md'));
    server.emit('workspace:didChange', { type: 'moved', from: 'knowledge/Notes/Plan.md', to: 'knowledge/Projects/Plan.md', kind: 'file' });
    await vi.waitFor(async () => {
      const paths = (await index.read()).notes.map((n) => n.path).sort();
      expect(paths).toEqual(['knowledge/Ada.md', 'knowledge/Projects/Plan.md']);
    });

    await fs.rm(path.join(root, 'knowledge/Ada.md'));
    server.emit('workspace:didChange', { type: 'bulkChanged', paths: ['knowledge/Ada.md'] });
    await vi.waitFor(async () => expect((await index.read()).notes.map((n) => n.path)).toEqual(['knowledge/Projects/Plan.md']));
    expect(invalidate).toHaveBeenCalledTimes(3);

    stop();
    await fs.writeFile(path.join(root, 'knowledge/Late.md'), '# Late\n');
    server.emit('workspace:didChange', { type: 'created', path: 'knowledge/Late.md', kind: 'file' });
    await new Promise((r) => setTimeout(r, 20));
    expect((await index.read()).notes.map((n) => n.path)).not.toContain('knowledge/Late.md');
  });

  it('drops a payload that is not a workspace event, and ignores other channels', () => {
    const indexes: KnowledgeIndexes = { invalidate: vi.fn(), apply: vi.fn(async () => {}) };
    const server = relay();
    followRelayedWorkspaceEvents(server.on, indexes);
    server.emit('workspace:didChange', { nope: true });
    server.emit('workspace:didChange', null);
    server.emit('knowledge:didCommit', { type: 'created', path: 'knowledge/a.md', kind: 'file' });
    expect(indexes.apply).not.toHaveBeenCalled();
  });
});

describe('followWorkspaceChange', () => {
  it('costs nothing for events outside knowledge/', async () => {
    const indexes: KnowledgeIndexes = { invalidate: vi.fn(), apply: vi.fn(async () => {}) };
    await followWorkspaceChange({ type: 'changed', path: 'gmail_sync/x.json' }, indexes);
    await followWorkspaceChange({ type: 'bulkChanged', paths: ['calendar_sync/a', 'bg-tasks/b'] }, indexes);
    expect(indexes.invalidate).not.toHaveBeenCalled();
    expect(indexes.apply).not.toHaveBeenCalled();
    expect(touchesKnowledge({ type: 'moved', from: 'inbox/a.md', to: 'knowledge/a.md', kind: 'file' })).toBe(true);
    expect(touchesKnowledge({ type: 'bulkChanged' })).toBe(true);
  });
});
