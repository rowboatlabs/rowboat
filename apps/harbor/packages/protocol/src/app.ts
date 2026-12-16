import { z } from 'zod';

// Space apps (spec §5 Space apps, 2026-12-15): an app is a folder of files in
// the space, `apps/<folder>/`, in the shape of a desktop Rowboat App, so one
// format and one agent skill serve both. This file is the folder's grammar,
// the manifest, and the messages an app's frame exchanges with the client
// around it. The client and Harbor both read it, so neither can drift.

export const APPS_DIR = 'apps';
export const APP_MANIFEST_FILE = 'rowboat-app.json';
/** The script Harbor serves at an app's root in place of any file of that name: the bridge below, as `window.rowboat`. */
export const APP_SDK_FILE = 'rowboat.js';

/** An app's folder under `apps/`: lowercase words joined by hyphens, as the desktop's app folders are. */
export const AppFolder = z.string().min(1).max(64).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/);
export type AppFolder = z.infer<typeof AppFolder>;

/**
 * `apps/<folder>/rowboat-app.json`. The fields a space reads; the desktop's
 * manifest has more (agents, capabilities), which pass through untouched.
 */
export const SpaceAppManifest = z.looseObject({
  schemaVersion: z.literal(1),
  /** The package name, as on the desktop. */
  name: z.string().min(1).max(64),
  /** What people see. Absent: the name. */
  title: z.string().min(1).max(80).optional(),
  description: z.string().max(500).default(''),
  /** The page the frame opens, relative to `dist/`. */
  entry: z.string().min(1).max(256).default('index.html')
    .refine((p) => !p.startsWith('/') && p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'), 'entry is a relative path inside dist/'),
});
export type SpaceAppManifest = z.infer<typeof SpaceAppManifest>;

export function appManifestPath(folder: string): string {
  return `${APPS_DIR}/${folder}/${APP_MANIFEST_FILE}`;
}

/** The folder of the app whose manifest is at `path`, else null. */
export function appFolderOfManifest(path: string): string | null {
  const parts = path.split('/');
  if (parts.length !== 3 || parts[0] !== APPS_DIR || parts[2] !== APP_MANIFEST_FILE) return null;
  return AppFolder.safeParse(parts[1]).success ? parts[1]! : null;
}

/** Where an app's page files live: the only files its frame is served. */
export function appDistPrefix(folder: string): string {
  return `${APPS_DIR}/${folder}/dist/`;
}

/** Where an app's data lives: the only files its bridge reads. */
export function appDataPrefix(folder: string): string {
  return `${APPS_DIR}/${folder}/data/`;
}

export const OpenAppFrameResult = z.object({
  /** The address the client frames. It carries a token that reads this app's `dist/` and nothing else. */
  url: z.string(),
  /** When the address stops serving. The client opens the app again for a new one. */
  expiresAt: z.iso.datetime(),
  manifest: SpaceAppManifest,
});
export type OpenAppFrameResult = z.infer<typeof OpenAppFrameResult>;

// --- the bridge ------------------------------------------------------------
// The frame is sandboxed and has no network, so it asks the client by
// postMessage and the client answers as the member who is looking. Paths are
// relative to the app's `data/`.

const DataPath = z.string().min(1).max(400)
  .refine((p) => !p.startsWith('/') && p.split('/').every((seg) => seg !== '' && seg !== '.' && seg !== '..'), 'a path inside data/');

export const AppBridgeRequest = z.discriminatedUnion('method', [
  z.object({ rowboat: z.literal(1), id: z.number().int().positive(), method: z.literal('app') }),
  z.object({ rowboat: z.literal(1), id: z.number().int().positive(), method: z.literal('me') }),
  z.object({ rowboat: z.literal(1), id: z.number().int().positive(), method: z.literal('data.list') }),
  z.object({ rowboat: z.literal(1), id: z.number().int().positive(), method: z.literal('data.read'), params: z.object({ path: DataPath }) }),
]);
export type AppBridgeRequest = z.infer<typeof AppBridgeRequest>;

export type AppTheme = 'light' | 'dark';

/** What each method answers. */
export interface AppBridgeResults {
  app: { name: string; title: string; description: string; theme: AppTheme; space: { id: string; name: string } };
  me: { id: string; name: string };
  'data.list': { files: { path: string; version: number; updatedAt: string }[] };
  'data.read': { path: string; content: string; version: number; updatedAt: string };
}

export type AppBridgeResponse =
  | { rowboat: 1; id: number; ok: true; result: AppBridgeResults[keyof AppBridgeResults] }
  | { rowboat: 1; id: number; ok: false; error: string };

/** What the client tells the frame unasked: a data file changed (or went: `deleted`), or the theme did. */
export type AppBridgeEvent =
  | { rowboat: 1; event: 'data.changed'; path: string; deleted?: true }
  | { rowboat: 1; event: 'theme'; theme: AppTheme };

/**
 * The frame's side of the bridge, served as `rowboat.js`. Plain script, no
 * build: an app includes it with `<script src="rowboat.js"></script>` and
 * calls `window.rowboat`. It also keeps `data-theme` on <html> current, so an
 * app's stylesheet follows the client's theme with no code.
 */
export const APP_SDK_SOURCE = `(() => {
  'use strict';
  const host = window.parent;
  const pending = new Map();
  const listeners = { 'data.changed': new Set(), theme: new Set() };
  let seq = 0;
  const call = (method, params) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    host.postMessage(params === undefined ? { rowboat: 1, id, method } : { rowboat: 1, id, method, params }, '*');
  });
  const setTheme = (theme) => {
    document.documentElement.dataset.theme = theme;
    document.documentElement.style.colorScheme = theme;
  };
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== host || !m || m.rowboat !== 1) return;
    if (typeof m.id === 'number') {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.result); else p.reject(new Error(m.error || 'failed'));
      return;
    }
    if (m.event === 'theme') setTheme(m.theme);
    const set = listeners[m.event];
    if (set) for (const fn of set) { try { fn(m); } catch (err) { console.error(err); } }
  });
  const on = (event, fn) => { listeners[event].add(fn); return () => listeners[event].delete(fn); };
  const read = (path) => call('data.read', { path });
  window.rowboat = {
    app: () => call('app').then((a) => { setTheme(a.theme); return a; }),
    me: () => call('me'),
    data: {
      list: () => call('data.list').then((r) => r.files),
      read,
      readText: (path) => read(path).then((r) => r.content),
      readJSON: (path) => read(path).then((r) => JSON.parse(r.content)),
      onChange: (fn) => on('data.changed', fn),
    },
    onTheme: (fn) => on('theme', (m) => fn(m.theme)),
  };
  call('app').then((a) => setTheme(a.theme), () => {});
})();
`;
