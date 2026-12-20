import { previewUrls, type LinkPreview, type Message } from '@rowboat/spaces-protocol';
import type { LinkPreviews } from '../link-previews.js';
import type { Kernel } from './kernel.js';

// Link cards on reads (2026-12-20). Each client used to ask for a message's
// cards after the row rendered, so rows grew after they were shown and the
// list jumped. Now Harbor fetches them once the post commits, keeps them
// beside the message (migration 091), folds them into every page read, and
// tells open clients with a `link_previews` frame when they land.
//
// Persisted rather than read from the process cache: that cache keeps 500
// links for 30 minutes and empties on every deploy, so the cold open of a
// chat (exactly when a jump shows) would usually find nothing. A row per
// card is also the same answer on every instance once there is more than one.

/** How many messages one read may start fetching cards for: the newest on the page, which are on screen first. */
const BACKFILL_PER_READ = 12;
/** A message read again within this long is not fetched for again, so a link with no card isn't asked for on every read. */
const BACKFILL_RETRY_MS = 60 * 60 * 1000;

export class LinkCards {
  /** When a read last started fetching a message's missing cards, by message id. */
  private readonly backfilled = new Map<string, number>();

  constructor(
    private readonly k: Kernel,
    private readonly previews: LinkPreviews,
  ) {}

  /** The links in a body that get a card: the clients' rule, with this org's own address as a hand-off page. */
  private urlsOf(message: Pick<Message, 'body' | 'deletedAt'>): string[] {
    return message.deletedAt ? [] : previewUrls(message.body, [this.k.org.address]);
  }

  /**
   * The stored cards for a page, by message id, in each body's order. Only the
   * body's current links count, so an edit that drops a link drops its card,
   * and a deleted message (its body redacted) carries none.
   */
  async forMessages(spaceId: string, messages: readonly Message[], options: { backfill?: boolean } = {}): Promise<Map<string, LinkPreview[]>> {
    const linked = messages.map((m) => ({ id: m.id, urls: this.urlsOf(m) })).filter((m) => m.urls.length > 0);
    const out = new Map<string, LinkPreview[]>();
    if (linked.length === 0) return out;
    const stored = new Map<string, Map<string, LinkPreview>>();
    for (const { messageId, preview } of await this.k.store.listLinkPreviewsForMessages(spaceId, linked.map((m) => m.id))) {
      const byUrl = stored.get(messageId) ?? new Map<string, LinkPreview>();
      byUrl.set(preview.url, preview);
      stored.set(messageId, byUrl);
    }
    for (const { id, urls } of linked) {
      const cards = urls.flatMap((url) => stored.get(id)?.get(url) ?? []);
      if (cards.length > 0) out.set(id, cards);
    }
    // Messages posted before cards were kept (2026-12-20, the day #1803
    // shipped), or whose fetch failed, have none: a read fetches them, and the
    // `link_previews` frame brings them to whoever has the chat open. Without
    // this every existing chat stayed on the client's late fetch. Page reads
    // only: a write's own answer is read inside its transaction, and its
    // message is fetched for after the commit anyway (Feed.settle).
    if (!options.backfill) return out;
    const missing = linked.filter(({ id, urls }) => urls.some((url) => !stored.get(id)?.has(url)));
    this.backfill(messages.filter((m) => missing.some((x) => x.id === m.id)));
    return out;
  }

  private backfill(messages: readonly Message[]): void {
    const now = Date.now();
    const due = messages.filter((m) => now - (this.backfilled.get(m.id) ?? 0) > BACKFILL_RETRY_MS).slice(-BACKFILL_PER_READ);
    if (due.length === 0) return;
    for (const m of due) this.backfilled.set(m.id, now);
    // Bounded: entries older than the retry window are dropped as new ones come.
    if (this.backfilled.size > 10_000) {
      for (const [id, at] of this.backfilled) if (now - at > BACKFILL_RETRY_MS) this.backfilled.delete(id);
    }
    this.warm(due);
  }

  /**
   * Fetch the cards for messages just posted or edited, after their
   * transaction committed. Fire and forget: a card is decoration, so nothing
   * here blocks or fails the post, and a failure is only logged.
   */
  warm(messages: readonly Message[]): void {
    for (const message of messages) {
      if (this.urlsOf(message).length === 0) continue;
      void this.warmOne(message).catch((err) => console.warn(`[harbor] link cards for message ${message.id} failed:`, err));
    }
  }

  private async warmOne(posted: Message): Promise<void> {
    const urls = this.urlsOf(posted);
    // The cache is keyed by the normalized address; a card carries the link as
    // the body wrote it, which is what every client looks it up by.
    const found = await Promise.all(urls.map(async (url) => {
      const preview = await this.previews.read(url);
      return preview ? { ...preview, url } : null;
    }));
    const previews = found.filter((p): p is LinkPreview => p !== null);
    if (previews.length === 0) return;
    // A fetch takes seconds: a message deleted or edited meanwhile is
    // answered by the edit's own fetch, or by nothing.
    const current = await this.k.store.getMessage(posted.spaceId, posted.id);
    if (!current || current.deletedAt || current.body !== posted.body) return;
    const at = this.k.now();
    await this.k.store.putLinkPreviews(posted.spaceId, posted.id, previews, at);
    this.k.hub.publish(posted.spaceId, {
      kind: 'link_previews',
      spaceId: posted.spaceId,
      messageId: posted.id,
      ...(posted.threadRoot !== undefined ? { threadRootId: posted.threadRoot } : {}),
      previews,
      at,
    });
  }
}
