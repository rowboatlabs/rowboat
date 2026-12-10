import type { ServerFrame } from '@rowboat/spaces-protocol';

// The org's notifications while the app is open (2026-12-10, desktop #1590's
// follow-up on the phone). Harbor sends no push to a member active on any
// connection, so a mention in another space was silent while the app was in
// front of you. The same `notify` frame the desktop shows as a card is a
// banner here, the way Slack's app shows one. Harbor has decided who hears and
// why; this decides only whether you are already looking at it.

export type NotifyFrame = Extract<ServerFrame, { kind: 'notify' }>;

/** What is on screen: an org address, its space, and the thread when one is open. */
export interface Viewing {
  org: string;
  space: string;
  thread?: string;
}

// Screens stack: a thread opened over its chat is on top until it is closed.
let views: { id: number; view: Viewing }[] = [];
let nextId = 0;

/** A screen says what it shows while mounted; returns its leave. */
export function enterView(view: Viewing): () => void {
  const id = nextId++;
  views = [...views, { id, view }];
  return () => {
    views = views.filter((v) => v.id !== id);
  };
}

/** The screen on top, or null when no space is open. */
export function currentView(): Viewing | null {
  return views[views.length - 1]?.view ?? null;
}

/** Is the message's own place already open? A reply is seen in its thread; a root in its space's stream. */
export function isViewing(view: Viewing | null, org: string, frame: NotifyFrame): boolean {
  if (!view || view.org !== org || view.space !== frame.spaceId) return false;
  return frame.threadRootId ? view.thread === frame.threadRootId : view.thread === undefined;
}

/** Show a banner: the app is in front (the background has the push), and the message isn't on screen. */
export function shouldBanner(view: Viewing | null, org: string, frame: NotifyFrame, appActive: boolean): boolean {
  return appActive && !isViewing(view, org, frame);
}

/** Harbor's excerpt is Markdown ("**Design crit** moved to …"); the banner is plain text. */
export function plainExcerpt(body: string): string {
  return body.replace(/\*\*|__|`/g, '');
}

/** Tests only. */
export function resetViews(): void {
  views = [];
}
