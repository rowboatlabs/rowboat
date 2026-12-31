import { z } from 'zod';
import { Attribution } from './core.js';
import { MemberId, Ulid } from './ids.js';

// Server apps (spec §8 Server apps, 2026-12-26, "extending" in rowboat): pages
// an org's own members and agents write, that every member can open beside
// the spaces. An app is one self-contained HTML document and the list of
// agent-face tools it may call. It runs in a sealed frame in the client and
// reaches the org only by asking the client to call one of those tools as the
// person looking at it. Every change is a new version; an admin turns one
// version on for everyone.

export const AppId = Ulid;
export type AppId = z.infer<typeof AppId>;

/** 512 KiB of HTML: an app has no network, so its script and styles are inline; this is the abuse ceiling. */
export const APP_HTML_MAX_BYTES = 512 * 1024;
/** How many apps an org keeps, drafts included. */
export const APPS_MAX = 200;
/** How many keys one app keeps in one store (the shared one, or one member's own). */
export const APP_DATA_MAX_KEYS = 500;
/** 64 KiB of JSON a key. */
export const APP_DATA_MAX_VALUE_BYTES = 64 * 1024;

export const AppDataKey = z.string().min(1).max(128).regex(/^[A-Za-z0-9._:-]+$/, 'letters, digits and . _ : - only');
export type AppDataKey = z.infer<typeof AppDataKey>;

/** `shared` is one store for everyone who uses the app; `mine` is the caller's own. */
export const AppDataScope = z.enum(['shared', 'mine']);
export type AppDataScope = z.infer<typeof AppDataScope>;

/** What a version of an app is, without its document. */
export const AppVersion = z.object({
  version: z.number().int().positive(),
  name: z.string().min(1).max(64),
  description: z.string().max(500),
  /** One emoji or a short mark, drawn beside the name. */
  icon: z.string().min(1).max(16).optional(),
  /** The agent-face tools (mcp.ts) this version may call as the person using it. */
  tools: z.array(z.string().min(1).max(64)).max(64),
  by: Attribution,
  at: z.iso.datetime(),
});
export type AppVersion = z.infer<typeof AppVersion>;

export const App = z.object({
  id: AppId,
  createdBy: MemberId,
  createdAt: z.iso.datetime(),
  /** The newest version: a draft until an admin turns it on. */
  latest: AppVersion,
  /** The version every member is shown, with who turned it on and when. Absent: the app is a draft, or was turned off. */
  enabled: AppVersion.extend({ enabledBy: MemberId, enabledAt: z.iso.datetime() }).optional(),
});
export type App = z.infer<typeof App>;

/** What a member or an agent sends to make an app, or its next version. */
export const NewApp = z.object({
  name: AppVersion.shape.name,
  description: AppVersion.shape.description.optional(),
  icon: AppVersion.shape.icon,
  tools: AppVersion.shape.tools.optional(),
  html: z.string().min(1),
});
export type NewApp = z.infer<typeof NewApp>;

/** A change to an app: what is left out stays as the newest version has it. An empty icon removes it. */
export const AppPatch = z.object({
  name: AppVersion.shape.name.optional(),
  description: AppVersion.shape.description.optional(),
  icon: z.string().max(16).optional(),
  tools: AppVersion.shape.tools.optional(),
  html: z.string().min(1).optional(),
});
export type AppPatch = z.infer<typeof AppPatch>;

export const AppDataEntry = z.object({
  key: AppDataKey,
  value: z.unknown(),
  updatedBy: MemberId,
  updatedAt: z.iso.datetime(),
});
export type AppDataEntry = z.infer<typeof AppDataEntry>;

/**
 * How an app is written, as the tools that make one tell an agent. One copy,
 * so `create_app` and `update_app` cannot disagree with the frame the clients
 * run an app in (apps/x renderer `app-frame.html`).
 */
export const APP_AUTHORING_GUIDE =
  'An app is ONE self-contained HTML document. Inline its CSS and JavaScript: it runs in a sealed frame with no ' +
  'network, so a CDN script, a remote stylesheet, a remote image, fetch and XMLHttpRequest all fail, and so do ' +
  'links out, popups, cookies and localStorage (use `rowboat.data`). Use plain ' +
  'HTML, CSS and JavaScript; images as data: URLs or inline SVG. It fills the pane it is shown in, so lay it out ' +
  'responsively and support light and dark. ' +
  'The page reaches Rowboat only through `window.rowboat`, which is there before its scripts run: ' +
  '`rowboat.context` is `{ app: { id, name, version }, me: { id, displayName, role }, theme: "light" | "dark" }`; ' +
  '`rowboat.onTheme(fn)` calls fn with the theme when it changes, and the frame keeps `data-theme` ("light" or ' +
  '"dark") and `color-scheme` on `<html>` current, so `[data-theme="dark"]` in CSS is enough; ' +
  '`await rowboat.call(tool, args)` runs one agent-face tool as the person using the app, with the same name and ' +
  'arguments you would use yourself (for example `rowboat.call("list_spaces", {})`, ' +
  '`rowboat.call("post_message", { spaceId, body })`), and resolves to its result, or rejects with an Error whose ' +
  'message says why. Only the tools listed in the app\'s `tools` can be called, so list every one the page uses and ' +
  'no more: the admin who turns the app on is shown that list. ' +
  '`rowboat.data` is the app\'s own storage, JSON values under string keys, with no tool to list: ' +
  '`await rowboat.data.get(key)`, `.set(key, value)`, `.delete(key)`, `.list()` (an array of `{ key, value, ' +
  'updatedBy, updatedAt }`). That store is shared by everyone who uses the app; pass `{ mine: true }` as the last ' +
  'argument for a store only the person using it sees. The last write wins. ' +
  'What the person sees and can do is exactly what they could do themselves: the app never has more access than ' +
  'its user.';
