import fs from 'fs/promises';
import chokidar, { type FSWatcher } from 'chokidar';
import { PrefixLogger } from '@x/shared/dist/prefix-logger.js';
import { isOwnTodoWrite, TODO_FILE_PATH } from './fileops.js';
import { todoBus } from './bus.js';

const log = new PrefixLogger('Todo:Watch');

// ---------------------------------------------------------------------------
// todo.md is the user's file too: an edit in another editor, a sync tool or
// git shows up in the open list without a reload (2026-12-21, sprint T2).
// Core's own writes are skipped — every mutation already publishes
// list_changed — so only a change from outside reaches the renderer.
// ---------------------------------------------------------------------------

let watcher: FSWatcher | null = null;

export async function onTodoFileChanged(): Promise<boolean> {
    const markdown = await fs.readFile(TODO_FILE_PATH, 'utf-8').catch(() => null);
    if (markdown === null || isOwnTodoWrite(markdown)) return false;
    log.log('todo.md changed outside the app — reloading the list');
    todoBus.publish({ type: 'list_changed' });
    return true;
}

export function startTodoFileWatcher(): void {
    if (watcher) return;
    watcher = chokidar.watch(TODO_FILE_PATH, {
        ignoreInitial: true,
        awaitWriteFinish: { stabilityThreshold: 150, pollInterval: 50 },
    });
    const changed = () => void onTodoFileChanged().catch(() => {});
    watcher.on('add', changed).on('change', changed).on('unlink', changed);
    watcher.on('error', (err: unknown) => log.log(`watch error: ${err instanceof Error ? err.message : String(err)}`));
}

export async function stopTodoFileWatcher(): Promise<void> {
    await watcher?.close();
    watcher = null;
}
