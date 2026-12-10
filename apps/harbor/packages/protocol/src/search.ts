import { z } from 'zod';
import { Asset } from './changeset.js';
import { Attribution, Topic } from './core.js';
import { MessageId, SpaceId, StreamOffset } from './ids.js';

// Space search (2026-09-02): one contract, served identically on both faces
// (GET /v1/spaces/:spaceId/search and the search_space MCP tool). Results come
// back CATEGORIZED — three independently-ranked lists, not one interleaved
// page — because that is what both consumers want: the command palette renders
// vertical categories, and agents pick the category they were asked about.
//
// v0 posture: top-N per category with a truncated flag, no cursors. A person
// refines their query; an agent is told to do the same. Ordering per category:
// messages newest-first (chat convention), topics and assets by relevance.
//
// Query semantics (documented, not configurable): terms are AND-ed words;
// every term matches as a prefix (2026-11-06: "deploy fail" finds "deployment
// failed"; before, only the final term did); a term that
// equals a space member's name also matches mentions of that member
// (query-time expansion — the index stores ids, names resolve fresh so
// renames never stale it). Snippets are RAW message/asset text: mention
// tokens ("@<memberId>") arrive unresolved, and clients render them through
// the same mention resolution as message bodies.
//
// Filters (2026-11-06, "search" in Main): `from:<name>`, `mentions:<name>`
// (`me` is the searcher), `in:<thread title>` and `has:link|image|file` narrow
// message hits on the server, AND-ed with the words and each other. A query of
// filters alone is a search, newest first. A filtered query returns messages
// only: discussions and files have no author, mention, thread or link.
//
// The org's search (2026-12-10, the "search" thread in rowboat): the same
// query over every space and DM the caller is a member of in this org,
// archived ones included and open spaces they have not joined left out
// (GET /v1/search, and search_space without a spaceId). Every hit names its
// space. Names in the query resolve against the org's roster instead of one
// space's. Messages from several spaces order by postedAt: offsets only
// compare within one space.

export const SearchKind = z.enum(['messages', 'topics', 'assets']);
export type SearchKind = z.infer<typeof SearchKind>;

/** A body match. Navigate: open the thread at `threadRootId`, land on `messageId`. */
export const MessageSearchHit = z.object({
  /** The space the hit lives in (2026-12-10): the org's search runs over every space you are in. */
  spaceId: SpaceId,
  messageId: MessageId,
  /** The thread the hit lives in: its root's id (the hit's own id when it IS a root). */
  threadRootId: MessageId,
  /** The topic annotating that thread, when one exists. */
  topicTitle: z.string().optional(),
  author: Attribution,
  /** Raw body excerpt around the first matched term — resolve mentions client-side. */
  snippet: z.string(),
  postedAt: z.iso.datetime(),
  offset: StreamOffset,
});
export type MessageSearchHit = z.infer<typeof MessageSearchHit>;

/** A topic-title match — the whole annotation row rides along (title, root, archived). */
export const TopicSearchHit = z.object({ topic: Topic });
export type TopicSearchHit = z.infer<typeof TopicSearchHit>;

/** A file match: by extracted content (snippet present) or by path (snippet absent). Live files only. */
export const AssetSearchHit = Asset.omit({ state: true }).extend({
  /** The space the file lives in (2026-12-10). */
  spaceId: SpaceId,
  /** Excerpt of the extracted searchable text around the first matched term. */
  snippet: z.string().optional(),
});
export type AssetSearchHit = z.infer<typeof AssetSearchHit>;

export const SearchResults = z.object({
  messages: z.array(MessageSearchHit),
  topics: z.array(TopicSearchHit),
  assets: z.array(AssetSearchHit),
  /** Per category: more hits existed than `limit` — refine the query. */
  truncated: z.object({
    messages: z.boolean(),
    topics: z.boolean(),
    assets: z.boolean(),
  }),
});
export type SearchResults = z.infer<typeof SearchResults>;

export const SearchLimit = z.number().int().positive().max(50);
