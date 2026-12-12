import type { ConnectionTrigger, ConnectionTriggerInput, ConnectionTriggerType, SpaceConnection } from '@rowboat/spaces-protocol';
import {
  agentAccessSummary,
  argumentText,
  configFields,
  configFromValues,
  configProblems,
  initialValues,
  type ConfigField,
  type ConfigValues,
} from '@x/spaces-client/dist/connection-display.js';

// A space's connections on the phone (spec §8 Space connections, 2026-12-12,
// #1465; the desktop's Connections panel is #1438 and #1538). The words and
// the trigger form's rules are spaces-client's (connection-display.ts), shared
// with the desktop; what is here is the phone's own: the list held per space
// for the session, a row's one line, the drafts of the "What it posts" screen,
// and watching an authorisation while the in-app browser is up. No React
// Native, so it is tested in Node.

export interface ListedConnections {
  connections: SpaceConnection[];
  /** False = this server connects no apps to spaces. */
  available: boolean;
  /** False = no Jev on this server, so nothing is filtered. */
  filterAvailable: boolean;
}

type ConnectionApp = SpaceConnection['app'];

// --- the list, per space, for the session -----------------------------------
// Harbor sends no live event for a connection, so screens read it on focus,
// after their own changes, and while one waits on a person. The stream reads
// it too, for a connection member's logo, which is why it is held here and
// not in one screen.

let lists: ReadonlyMap<string, ListedConnections> = new Map();
/** The app behind each connection member, by `org/member`: every avatar in the stream reads it. */
let apps: ReadonlyMap<string, ConnectionApp> = new Map();
const listeners = new Set<() => void>();
const key = (org: string, id: string) => `${org}/${id}`;

export function subscribeConnections(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function rememberConnections(org: string, space: string, listed: ListedConnections): void {
  lists = new Map(lists).set(key(org, space), listed);
  const next = new Map(apps);
  for (const connection of listed.connections) next.set(key(org, connection.memberId), connection.app);
  apps = next;
  for (const listener of listeners) listener();
}

/** One connection as it now stands (a change's answer), folded into its space's list. */
export function rememberConnection(org: string, connection: SpaceConnection): void {
  const listed = lists.get(key(org, connection.spaceId));
  if (!listed) return;
  const known = listed.connections.some((c) => c.id === connection.id);
  rememberConnections(org, connection.spaceId, {
    ...listed,
    connections: known ? listed.connections.map((c) => (c.id === connection.id ? connection : c)) : [...listed.connections, connection],
  });
}

export const peekConnections = (org: string, space: string): ListedConnections | undefined => lists.get(key(org, space));
export const connectionAppOf = (org: string, memberId: string): ConnectionApp | undefined => apps.get(key(org, memberId));
/** For useSyncExternalStore: changes whenever any list does. */
export const connectionsSnapshot = () => lists;
export const connectionAppsSnapshot = () => apps;

// --- what a row says --------------------------------------------------------

/**
 * An app that sends no events, connected for agents to use (tools,
 * 2026-12-01). Unknown (false) until the app's kinds of event are read: a
 * connection does not say whether its app has any.
 */
export function isEventless(connection: Pick<SpaceConnection, 'triggers'>, types: readonly ConnectionTriggerType[] | undefined): boolean {
  return connection.triggers.length === 0 && types?.length === 0;
}

/** What a connection does, in one line under its name: what it posts, and what agents may do with it. The desktop row's second line. */
export function connectionSummary(connection: SpaceConnection, types: readonly ConnectionTriggerType[] | undefined): string | undefined {
  const eventless = isEventless(connection, types);
  const posts = [...new Set(connection.triggers.map((t) => t.name))];
  const postsLine = posts.length > 0 ? `Posts ${posts.join(', ')}` : eventless || !types ? undefined : 'Posts nothing yet';
  const agents = agentAccessSummary(connection.agentAccess, connection.askBeforeChanges) ?? (eventless ? 'Agents can’t use it yet' : undefined);
  return [postsLine, agents].filter(Boolean).join(' · ') || undefined;
}

/** The step after authorising, when it is still to take: what it posts, or for an app with no events, what agents may do. */
export function nextStep(connection: SpaceConnection, types: readonly ConnectionTriggerType[] | undefined): 'posts' | 'agents' | undefined {
  if (connection.status !== 'active' || connection.triggers.length > 0 || !types) return undefined;
  if (types.length > 0) return 'posts';
  return connection.agentAccess === 'off' ? 'agents' : undefined;
}

// --- "What it posts": the kinds of event chosen, each with its settings ------

/** One trigger being edited: a kind of event with the settings typed for it. `saved` is the config it already has. */
export interface TriggerDraft {
  id: number;
  slug: string;
  saved?: Record<string, unknown>;
  values: ConfigValues;
}

export function fieldsByType(types: readonly ConnectionTriggerType[]): Map<string, ConfigField[]> {
  return new Map(types.map((t) => [t.slug, configFields(t.config)]));
}

/** Where the screen starts: the connection's triggers the app still offers, each from exactly what it holds. */
export function draftsFor(saved: readonly ConnectionTrigger[], fields: ReadonlyMap<string, ConfigField[]>): TriggerDraft[] {
  return saved.filter((t) => fields.has(t.slug)).map((t, id) => ({ id, slug: t.slug, saved: t.config, values: initialValues(fields.get(t.slug)!, t.config) }));
}

/** Choosing a kind of event adds one trigger with the schema's defaults; unchoosing drops every trigger of that kind. */
export function toggleDraft(drafts: readonly TriggerDraft[], slug: string, on: boolean, fields: ReadonlyMap<string, ConfigField[]>): TriggerDraft[] {
  if (!on) return drafts.filter((d) => d.slug !== slug);
  if (drafts.some((d) => d.slug === slug)) return [...drafts];
  return [...drafts, { id: Math.max(-1, ...drafts.map((d) => d.id)) + 1, slug, values: initialValues(fields.get(slug) ?? []) }];
}

/** The saved triggers the app no longer offers: Harbor checks each against its list, so saving drops them. */
export function withdrawnTriggers(saved: readonly ConnectionTrigger[], fields: ReadonlyMap<string, ConfigField[]>): ConnectionTrigger[] {
  return saved.filter((t) => !fields.has(t.slug));
}

export function draftProblems(draft: TriggerDraft, fields: ReadonlyMap<string, ConfigField[]>): Record<string, string> {
  return configProblems(fields.get(draft.slug) ?? [], draft.values);
}

/** The whole set, as Harbor takes it: what is left out stops being listened for. */
export function triggersToSave(drafts: readonly TriggerDraft[], fields: ReadonlyMap<string, ConfigField[]>): ConnectionTriggerInput[] {
  return drafts.map((d) => ({ slug: d.slug, config: configFromValues(fields.get(d.slug) ?? [], d.values, d.saved) }));
}

// --- authorising in the in-app browser --------------------------------------

/** How often a connection waiting on a person is read again: the read is what moves `pending` to `active` (the desktop's rate). */
export const AUTHORISE_POLL_MS = 2_000;

/**
 * Authorise an app in the in-app browser and come back when it is done.
 * Composio's hosted page ends on its own page and redirects nowhere (the
 * control plane passes it no return address), so the browser cannot close
 * itself. Instead the connection is read while it is up, and the moment Harbor
 * reads it as no longer `pending` the browser is dismissed: the person lands
 * back on the connection without hunting for a button. Closing it by hand
 * returns the same way. Answers the connection as Harbor last read it, or
 * undefined when it could not be read or is gone.
 */
export async function authoriseInBrowser(deps: {
  /** Presents the page; resolves when the browser closes, by hand or by `dismiss`. */
  open: () => Promise<unknown>;
  dismiss: () => void;
  read: () => Promise<SpaceConnection | undefined>;
  every?: number;
  wait?: (ms: number) => Promise<void>;
}): Promise<SpaceConnection | undefined> {
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let up = true;
  let landed: SpaceConnection | undefined;
  // Not awaited once the browser closes: a read in flight then counts for nothing, and the read after it answers.
  void (async () => {
    while (up) {
      await wait(deps.every ?? AUTHORISE_POLL_MS);
      if (!up) return;
      const connection = await deps.read().catch(() => undefined);
      if (up && connection && connection.status !== 'pending') {
        landed = connection;
        up = false;
        deps.dismiss();
      }
    }
  })();
  try {
    await deps.open();
  } finally {
    up = false;
  }
  return landed ?? (await deps.read().catch(() => undefined));
}

// --- an approval card's arguments (desktop approval-card.tsx ToolArguments) --

/** How many of an action's arguments, and how much of each value, a card shows before it is asked for the rest. */
export const ARGUMENTS_SHOWN = 8;
export const VALUE_SHOWN = 160;

/**
 * What a connection's action will run with, as the card lists it: every
 * argument by name, cut to keep the card a card. `more` is how many are left
 * out; `cut` says a value shown was shortened.
 */
export function shownArguments(args: Record<string, unknown>, all: boolean): { rows: [string, string][]; more: number; cut: boolean } {
  const entries = Object.entries(args).map(([name, value]) => [name, argumentText(value)] as [string, string]);
  const head = entries.slice(0, ARGUMENTS_SHOWN);
  const cut = head.some(([, text]) => text.length > VALUE_SHOWN);
  const rows = (all ? entries : head).map(([name, text]) => [name, all || text.length <= VALUE_SHOWN ? text : `${text.slice(0, VALUE_SHOWN)}…`] as [string, string]);
  return { rows, more: Math.max(0, entries.length - ARGUMENTS_SHOWN), cut };
}
