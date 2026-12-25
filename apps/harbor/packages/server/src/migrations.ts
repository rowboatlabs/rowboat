import { ulid } from 'ulid';
import type { SqlDb } from './sql.js';

// Versioned schema migrations, in code (no files, no CLI — Harbor stays a
// single artifact). Each entry is an ordered list of single statements
// (PGlite's query path is single-statement). Applied entries are recorded in
// schema_migrations and never rerun; application takes a transaction-scoped
// advisory lock so concurrently booting nodes can't race.
//
// Rules for new migrations: append only, never edit an applied entry; one
// concern per migration; keep statements idempotent where cheap (belt), but
// ordering + recording is the real contract. 001 is the pre-migration-era
// bootstrap verbatim — fully idempotent, so an existing database adopts the
// ladder by simply no-opping through it.

export interface Migration {
  id: string;
  statements: string[];
  finish?: (db: Pick<SqlDb, 'query'>) => Promise<void>;
}

export const MIGRATIONS: Migration[] = [
  {
    id: '001-init',
    statements: [
      `create table if not exists members (
        id text primary key,
        display_name text not null,
        avatar_url text
      )`,
      `create table if not exists member_identities (
        iss text not null,
        sub text not null,
        member_id text not null,
        primary key (iss, sub)
      )`,
      `create table if not exists spaces (
        id text primary key,
        name text not null,
        created_at text not null
      )`,
      `create table if not exists memberships (
        space_id text not null,
        member_id text not null,
        joined_at text not null,
        primary key (space_id, member_id)
      )`,
      `create table if not exists assets (
        space_id text not null,
        path text not null,
        version int not null,
        updated_at text not null,
        primary key (space_id, path)
      )`,
      `create table if not exists asset_versions (
        space_id text not null,
        path text not null,
        version int not null,
        content text not null,
        primary key (space_id, path, version)
      )`,
      `create table if not exists change_sets (
        id text primary key,
        space_id text not null,
        asset_path text not null,
        base_version int not null,
        result_version int not null,
        attribution jsonb not null,
        reason text,
        committed_at text not null,
        stream_offset int not null
      )`,
      `create index if not exists change_sets_space_offset on change_sets (space_id, stream_offset desc)`,
      `create table if not exists topics (
        id text primary key,
        space_id text not null,
        title text not null,
        created_by jsonb not null,
        created_at text not null,
        archived boolean not null,
        anchor_change_set_id text,
        last_activity_at text not null,
        message_count int not null
      )`,
      `create index if not exists topics_space on topics (space_id, last_activity_at desc)`,
      `create table if not exists messages (
        id text primary key,
        space_id text not null,
        topic_id text not null,
        author jsonb not null,
        body text not null,
        posted_at text not null,
        stream_offset int not null
      )`,
      `create index if not exists messages_topic on messages (space_id, topic_id, stream_offset)`,
      `create table if not exists invites (
        token text primary key,
        space_id text not null,
        created_by text not null,
        created_at text not null,
        expires_at text,
        revoked boolean not null default false
      )`,
      `create table if not exists events (
        space_id text not null,
        stream_offset int not null,
        at text not null,
        event jsonb not null,
        primary key (space_id, stream_offset)
      )`,
    ],
  },
  {
    id: '002-member-role',
    statements: [
      // The org-level admin bit (spec §4, 2026-08-19 amendment). Data first;
      // enforcement routes arrive with org management.
      `alter table members add column if not exists role text not null default 'member'`,
    ],
  },
  {
    id: '003-multi-org',
    statements: [
      // Spec §4 "Deployment and tenancy": one deployment serves 1..N orgs,
      // resolved from the Host header. Org-scoped tables gain org_id;
      // space-scoped tables (assets, topics, messages, events, change_sets)
      // key off globally-unique ULIDs and need nothing. Existing single-org
      // data adopts the default org id.
      `create table if not exists orgs (
        id text primary key,
        name text not null,
        created_at text not null,
        issuer text,
        allowed_email_domains jsonb
      )`,
      `create table if not exists org_domains (
        domain text primary key,
        org_id text not null
      )`,
      `alter table members add column if not exists org_id text not null default 'org-default'`,
      `alter table members drop constraint members_pkey`,
      `alter table members add primary key (org_id, id)`,
      `alter table spaces add column if not exists org_id text not null default 'org-default'`,
      `create index if not exists spaces_org on spaces (org_id)`,
      // The same (iss, sub) is legitimately a DIFFERENT member in each org.
      `alter table member_identities add column if not exists org_id text not null default 'org-default'`,
      `alter table member_identities drop constraint member_identities_pkey`,
      `alter table member_identities add primary key (org_id, iss, sub)`,
      // Invites need no org_id: resolution goes token → space, and the space
      // lookup is org-scoped, so a foreign org's token is already not_found.
    ],
  },
  {
    id: '004-topic-contract',
    statements: [
      // Promote the chat-first client conventions (apps/x spaces-conventions.ts)
      // into the contract: Topic.kind, Topic.anchorMessageId, ChangeSet.topicId.
      // The backfills below parse the exact legacy shapes those conventions
      // wrote, so pre-004 data reads identically through the new fields.
      `alter table topics add column if not exists kind text not null default 'discussion'`,
      `alter table topics add column if not exists anchor_message_id text`,
      `alter table change_sets add column if not exists topic_id text`,
      // The stream: the oldest open topic titled "messages" (legacy "general")
      // per space — same tie-break as the client's findGeneralTopic.
      `update topics set kind = 'general' where id in (
        select distinct on (space_id) id from topics
        where lower(btrim(title)) in ('messages', 'general') and archived = false
        order by space_id, created_at asc, id asc
      )`,
      // Thread parentage: the "<!-- rowboat:topic parent=msg:<id> … -->" marker
      // in each topic's first message. Oldest claimant wins a contested parent
      // (same rule the client's thread index applies).
      `update topics set anchor_message_id = claims.parent from (
        select distinct on (parent) topic_id, parent from (
          select distinct on (topic_id) topic_id, posted_at,
            substring(body from '<!--\\s*rowboat:(?:topic|thread)\\s+parent=msg:([0-9A-Za-z_-]+)') as parent
          from messages
          order by topic_id, stream_offset asc
        ) firsts
        where parent is not null
        order by parent, posted_at asc, topic_id asc
      ) claims
      where topics.id = claims.topic_id and topics.anchor_message_id is null`,
      // Artifact provenance: the "· topic:<id>" reason suffix (legacy "thread:",
      // or a bare "topic:<id>" reason).
      `update change_sets set topic_id = coalesce(
        substring(reason from '·\\s*(?:topic|thread):([0-9A-Za-z_-]+)\\s*$'),
        substring(reason from '^(?:topic|thread):([0-9A-Za-z_-]+)$')
      ) where reason is not null and topic_id is null`,
      // What the conventions could never have: invariants. Exactly one stream
      // per space; at most one topic grown from any message.
      `create unique index if not exists topics_one_general_per_space on topics (space_id) where kind = 'general'`,
      `create unique index if not exists topics_anchor_message on topics (anchor_message_id) where anchor_message_id is not null`,
    ],
  },
  {
    id: '005-reactions',
    statements: [
      // Slack-style reactions: one row per (message, emoji, member) — the
      // primary key IS the toggle invariant. `attribution` mirrors the
      // change_sets column (jsonb Attribution); topic membership is derived
      // through messages so merge_into needs no backfill here.
      `create table if not exists reactions (
        space_id text not null,
        message_id text not null,
        emoji text not null,
        member_id text not null,
        attribution jsonb not null,
        at text not null,
        primary key (space_id, message_id, emoji, member_id)
      )`,
      `create index if not exists reactions_space_message on reactions (space_id, message_id)`,
    ],
  },
  {
    id: '006-blobs',
    statements: [
      // Spec §6 binary assets: bytes live in the content-addressed BlobStore;
      // the database carries {hash, size, mime} as jsonb (the attribution
      // pattern). A version is text (content) XOR binary (blob) — one
      // namespace, one log, only the populated column differs.
      `alter table asset_versions alter column content drop not null`,
      `alter table asset_versions add column if not exists blob jsonb`,
      `alter table change_sets add column if not exists blob jsonb`,
      // The space-level read gate for uploads: bytes dedup per org underneath,
      // but a blob is referencable/servable only in spaces it was uploaded to.
      `create table if not exists space_blobs (
        space_id text not null,
        hash text not null,
        size bigint not null,
        mime text not null,
        uploaded_by text not null,
        uploaded_at text not null,
        primary key (space_id, hash)
      )`,
    ],
  },
  {
    id: '007-asset-ids',
    statements: [
      // The inode model (decision 2026-08-26): the PATH stays the product's
      // identity — every wire surface is unchanged — but STORAGE keys on an
      // internal per-asset id, so move/delete/restore are property updates
      // and version rows never relocate. The backfill joins by path, which is
      // unambiguous precisely because no move has ever happened before 007.
      `alter table assets add column if not exists id text`,
      `alter table assets add column if not exists state text not null default 'live'`,
      `update assets set id = gen_random_uuid()::text where id is null`,
      `alter table assets alter column id set not null`,
      `alter table asset_versions add column if not exists asset_id text`,
      `update asset_versions v set asset_id = a.id from assets a
        where v.space_id = a.space_id and v.path = a.path and v.asset_id is null`,
      `alter table asset_versions alter column asset_id set not null`,
      `alter table change_sets add column if not exists asset_id text`,
      `update change_sets c set asset_id = a.id from assets a
        where c.space_id = a.space_id and c.asset_path = a.path and c.asset_id is null`,
      // Identity swap: assets key on id; the path is a mutable property,
      // unique only among the living (the trash never blocks a name).
      `alter table assets drop constraint assets_pkey`,
      `alter table assets add primary key (space_id, id)`,
      `create unique index if not exists assets_live_path on assets (space_id, path) where state = 'live'`,
      `alter table asset_versions drop constraint asset_versions_pkey`,
      `alter table asset_versions add primary key (space_id, asset_id, version)`,
      // The path column on versions is now derivable and would only go stale.
      `alter table asset_versions drop column path`,
      // Namespace op columns on the log (op: move|delete|restore; moved_from on moves).
      `alter table change_sets add column if not exists op text`,
      `alter table change_sets add column if not exists moved_from text`,
      // Old paths forward to their asset — reads follow, proposes refuse-with-pointer.
      `create table if not exists asset_redirects (
        space_id text not null,
        path text not null,
        asset_id text not null,
        moved_at text not null,
        primary key (space_id, path)
      )`,
    ],
  },
  {
    id: '008-message-deletion',
    statements: [
      // Author-only tombstones: deleted_at is the marker; the body is redacted
      // in place — in the messages row AND the stored message event, the one
      // log rewrite the design allows (replay must never resurrect a deleted
      // body). No backfill: nothing was deletable before this.
      `alter table messages add column if not exists deleted_at text`,
    ],
  },
  {
    id: '009-blob-dimensions',
    statements: [
      // Pixel dimensions for sniffed images, parsed at upload (BlobInfo doc).
      // Display hint only — no backfill: blobs uploaded before this simply
      // have no dimensions, and clients fall back to unreserved rendering.
      `alter table space_blobs add column if not exists width int`,
      `alter table space_blobs add column if not exists height int`,
    ],
  },
  {
    id: '010-message-editing',
    statements: [
      // Author-only body rewrites: edited_at is the marker; the body column
      // and the stored message event are rewritten in place (see editMessage).
      `alter table messages add column if not exists edited_at text`,
    ],
  },
  {
    id: '011-annotation-model',
    statements: [
      // The annotation model (spec §7, decided 2026-09-01): one stream per
      // space; a reply is a write-once thread_root pointer on the message; a
      // topic is one row pointing at a root (title + archived), holding no
      // messages. This migration REINTERPRETS the old container world — the
      // event log is untouched (old-shape events go inert; projections and
      // contract change).
      //
      // Conversion map:
      //   general topic            → gone; its messages are the stream's roots
      //   anchored thread topics   → replies re-point at the anchor message
      //     (pre-004 threads' machine copy of the parent is dropped)
      //   other discussion topics  → oldest message becomes the root
      //   explicitly-retitled ones → survive as annotation rows (title kept)
      //   first-line-titled ones   → plain threads; the rail empties of accidents
      `alter table messages add column if not exists thread_root text`,
      `alter table messages add column if not exists reply_count int not null default 0`,
      `alter table messages add column if not exists last_reply_at text`,
      `alter table messages add column if not exists anchor_change_set_id text`,
      // Anchored threads ("reply became a thread"): every message in the topic
      // is a reply to the anchor, which lives in the stream already.
      `update messages m set thread_root = t.anchor_message_id
        from topics t
        where m.topic_id = t.id and t.kind = 'discussion' and t.anchor_message_id is not null
          and m.id <> t.anchor_message_id`,
      // Pre-004 threads opened with a machine COPY of the parent (marker
      // comment) as their first message. The original stays in the stream —
      // the copy would render as a stray first reply, so it goes. Its stored
      // message event stays in the log, inert.
      `delete from messages where thread_root is not null
        and body ~ '<!--\\s*rowboat:(topic|thread)\\s+parent=msg:'`,
      // Un-anchored topics (standalone, or anchored to a change-set): the
      // oldest message becomes the thread root and joins the stream at its
      // existing offset; the rest become its replies.
      `update messages m set thread_root = f.first_id
        from topics t,
          (select distinct on (topic_id) topic_id, id as first_id
            from messages order by topic_id, stream_offset asc) f
        where m.topic_id = t.id and t.kind = 'discussion' and t.anchor_message_id is null
          and f.topic_id = m.topic_id and m.id <> f.first_id`,
      // Change-set-anchored topics: the anchor rides the new root as message
      // provenance (reply-to-activity-row).
      `update messages m set anchor_change_set_id = t.anchor_change_set_id
        from topics t
        where m.topic_id = t.id and t.kind = 'discussion'
          and t.anchor_change_set_id is not null and t.anchor_message_id is null
          and m.thread_root is null`,
      // Flatten: a topic could anchor on a message that is itself a reply
      // (thread grown from inside a thread). thread_root must always name a
      // ROOT — two passes cover any depth real data can have.
      `update messages m set thread_root = r.thread_root
        from messages r
        where m.thread_root = r.id and r.thread_root is not null`,
      `update messages m set thread_root = r.thread_root
        from messages r
        where m.thread_root = r.id and r.thread_root is not null`,
      // Reply denorm on roots: live replies + newest reply stamp.
      `update messages r set reply_count = s.cnt, last_reply_at = s.last_at
        from (select thread_root, count(*) filter (where deleted_at is null) as cnt,
                     max(posted_at) as last_at
              from messages where thread_root is not null group by thread_root) s
        where r.id = s.thread_root`,
      // The topics table becomes the annotation table: one row per DELIBERATE
      // topic, pointing at its thread root. A topic is deliberate when its
      // title is not just the root's first line (i.e. someone retitled it) —
      // everything else was an accident of the reply gesture and dissolves
      // into a plain thread. Root resolution mirrors the message backfills,
      // flattened the same way.
      `alter table topics add column if not exists root_message_id text`,
      `update topics t set root_message_id = roots.root_id
        from (select t2.id as topic_id,
                coalesce(
                  (select coalesce(a.thread_root, a.id) from messages a where a.id = t2.anchor_message_id),
                  (select m.id from messages m where m.topic_id = t2.id and m.thread_root is null
                    order by m.stream_offset asc limit 1))
                as root_id
              from topics t2 where t2.kind = 'discussion') roots
        where t.id = roots.topic_id`,
      // Change-set provenance maps through EVERY old topic (dissolved ones
      // included — their threads survive even though their rows don't), so
      // this runs before the trim. General-topic provenance had no thread —
      // it nulls out.
      `alter table change_sets add column if not exists thread_root_id text`,
      `update change_sets c set thread_root_id = t.root_message_id
        from topics t where c.topic_id = t.id and t.root_message_id is not null`,
      `alter table change_sets drop column if exists topic_id`,
      `delete from topics t
        where t.kind <> 'discussion' or t.root_message_id is null
          or exists (select 1 from messages r where r.id = t.root_message_id
                      and position(lower(left(t.title, 64)) in lower(left(coalesce(r.body, ''), 512))) > 0)`,
      // Two annotations can resolve to one root only via pathological legacy
      // data; keep the oldest, the invariant is one topic per thread.
      `delete from topics t using topics other
        where t.root_message_id = other.root_message_id and t.id > other.id`,
      `alter table topics alter column root_message_id set not null`,
      `alter table topics drop column if exists kind`,
      `alter table topics drop column if exists anchor_change_set_id`,
      `alter table topics drop column if exists anchor_message_id`,
      `alter table topics drop column if exists last_activity_at`,
      `alter table topics drop column if exists message_count`,
      `drop index if exists topics_one_general_per_space`,
      `drop index if exists topics_anchor_message`,
      `drop index if exists topics_space`,
      `create unique index if not exists topics_root on topics (root_message_id)`,
      `create index if not exists topics_space_archived on topics (space_id, archived)`,
      // The stream's and threads' read paths, then the container key retires.
      `create index if not exists messages_stream on messages (space_id, stream_offset) where thread_root is null`,
      `create index if not exists messages_thread on messages (space_id, thread_root, stream_offset) where thread_root is not null`,
      `drop index if exists messages_topic`,
      `alter table messages drop column if exists topic_id`,
    ],
  },
  {
    id: '012-search',
    statements: [
      // Space search (search.ts). Messages and topics index via GENERATED
      // columns — a formula cell, not a hook: Postgres recomputes the tsvector
      // whenever the source column changes, in the same transaction, so the
      // tombstone (body blanked) and edit (body rewritten) semantics apply to
      // search with zero code and zero drift. Adding a STORED generated column
      // rewrites the table, so every EXISTING row is indexed right here — the
      // message/topic backfill IS this migration. 'simple' config on purpose:
      // no stemming, language-neutral, predictable for names/code/ids; the
      // query side compensates with last-term prefix matching. Mention ids
      // ("@<ulid>") tokenize to the bare id, which is what makes query-time
      // mention expansion (search.ts) an index no-op.
      `alter table messages add column if not exists body_tsv tsvector
        generated always as (to_tsvector('simple', coalesce(body, ''))) stored`,
      `create index if not exists messages_search on messages using gin (body_tsv)`,
      `alter table topics add column if not exists title_tsv tsvector
        generated always as (to_tsvector('simple', title)) stored`,
      `create index if not exists topics_search on topics using gin (title_tsv)`,
      // Assets need a side table because what's searchable is an EXTRACTION
      // (an Excalidraw board is geometry JSON wrapping the words on it) and
      // extraction is TypeScript, which a generated column can't call. The
      // TS-maintained part is only `extracted` (upserted in the same
      // transaction as each version write); tsv still derives in-database.
      // One row per live head per asset — keyed by asset_id (the inode
      // model), so moves/renames never touch it; deletion is filtered at
      // query time via assets.state. No SQL backfill (extraction is code):
      // PgStore.init() fills missing rows on boot, idempotently — which is
      // also the standing repair path.
      `create table if not exists asset_search (
        space_id text not null,
        asset_id text not null,
        extracted text not null,
        tsv tsvector generated always as (to_tsvector('simple', extracted)) stored,
        updated_at text not null,
        primary key (space_id, asset_id)
      )`,
      `create index if not exists asset_search_gin on asset_search using gin (tsv)`,
    ],
  },
  {
    // Runs AFTER the annotation model (011) and search (012) by necessity, not preference:
    // that migration deletes the pre-004 machine parent-copies and re-points
    // thread_root, so anything keyed on message ids must land once the ids
    // have settled. Polls never shipped before this, so there is nothing to
    // backfill and nothing 011 can orphan.
    id: '013-polls',
    statements: [
      // Discord-model polls: the poll definition (question, answers, expiry,
      // multiselect, endedAt) rides the message row as jsonb — immutable
      // content except endedAt. Votes mirror reactions: one row per
      // (message, answer, member) — the primary key IS the toggle invariant.
      `alter table messages add column if not exists poll jsonb`,
      `create table if not exists poll_votes (
        space_id text not null,
        message_id text not null,
        answer_id int not null,
        member_id text not null,
        attribution jsonb not null,
        at text not null,
        primary key (space_id, message_id, answer_id, member_id)
      )`,
      `create index if not exists poll_votes_space_message on poll_votes (space_id, message_id)`,
    ],
  },
  {
    // Direct messages: a DM is a space of kind 'direct' whose identity is its
    // sorted participant set (direct_key = JSON of the sorted member ids).
    // The partial unique index IS the get-or-create race guard: two members
    // opening the same DM at once both pass the lookup, one insert wins, the
    // other re-reads. Membership rows are the access truth as for any space;
    // the key only answers "which space is the DM between these two".
    id: '014-direct-spaces',
    statements: [
      `alter table spaces add column if not exists kind text not null default 'shared'`,
      `alter table spaces add column if not exists direct_key text`,
      `create unique index if not exists spaces_direct_key on spaces (org_id, direct_key) where kind = 'direct'`,
    ],
  },
  {
    // Push notifications (CONTRACT.md, the push bullet): device tokens + member levels.
    id: '015-push',
    statements: [
      `create table if not exists push_tokens (
        org_id text not null,
        token text not null,
        member_id text not null,
        updated_at text not null,
        primary key (org_id, token)
      )`,
      `create index if not exists push_tokens_member on push_tokens (org_id, member_id)`,
      `create table if not exists push_prefs (
        org_id text not null,
        member_id text not null,
        level text not null,
        primary key (org_id, member_id)
      )`,
    ],
  },
  {
    id: '016-read-marks',
    statements: [
      // Read state (2026-09-09): per-member cursors the org owns. The unit is
      // the space's event offset — `int`, like stream_offset everywhere (the
      // 2.1B-per-space ceiling is a recorded decision, CONTRACT.md).
      `create table if not exists space_read_marks (
        space_id text not null,
        member_id text not null,
        read_offset int not null default 0,
        updated_at text not null,
        primary key (space_id, member_id)
      )`,
      // Followed threads only (v1): the row IS the follow. `following` false
      // keeps the cursor across an unfollow so re-following never floods.
      `create table if not exists thread_read_marks (
        space_id text not null,
        root_message_id text not null,
        member_id text not null,
        following boolean not null default true,
        read_offset int not null default 0,
        updated_at text not null,
        primary key (space_id, root_message_id, member_id)
      )`,
      `create index if not exists thread_read_marks_following on thread_read_marks (member_id, space_id) where following`,
      // The reply denorm gains the newest LIVE reply's offset beside
      // last_reply_at (which counts tombstones): "thread has unread" is one
      // comparison against the member's mark.
      `alter table messages add column if not exists last_reply_offset int`,
      `update messages r set last_reply_offset = s.o
        from (select space_id, thread_root, max(stream_offset) as o
              from messages where thread_root is not null and deleted_at is null
              group by space_id, thread_root) s
        where r.space_id = s.space_id and r.id = s.thread_root`,
    ],
  },
  {
    id: '017-mentions',
    statements: [
      // Mentions (2026-09-10, protocol mentions.ts): the org stamps who a
      // message addresses, from its mention tokens alone. Stamps are derived
      // columns on the projection row (and mirrored into the stored message
      // event on write); the boot pass (service.migrateMentions) fills them.
      `alter table messages add column if not exists mentions jsonb not null default '[]'::jsonb`,
      `alter table messages add column if not exists mentions_here boolean not null default false`,
      `alter table messages add column if not exists mentions_rowboat boolean not null default false`,
      `create index if not exists messages_mentions on messages using gin (mentions)`,
      // The search index moves off the raw body onto app-computed text
      // (search.ts searchTextFor): tokens collapse to their key so labels and
      // the word "member" never index. NOT NULL, no coalesce fallback — a
      // write path that forgets it fails loudly. Legacy rows take the body
      // verbatim (the pre-token spelling already tokenized to the bare id).
      `alter table messages add column if not exists search_text text`,
      `update messages set search_text = body where search_text is null`,
      `alter table messages alter column search_text set not null`,
      `alter table messages drop column if exists body_tsv`,
      `alter table messages add column body_tsv tsvector
        generated always as (to_tsvector('simple', coalesce(search_text, ''))) stored`,
      `create index if not exists messages_search on messages using gin (body_tsv)`,
      `alter table topics add column if not exists search_text text`,
      `update topics set search_text = title where search_text is null`,
      `alter table topics alter column search_text set not null`,
      `alter table topics drop column if exists title_tsv`,
      `alter table topics add column title_tsv tsvector
        generated always as (to_tsvector('simple', search_text)) stored`,
      `create index if not exists topics_search on topics using gin (title_tsv)`,
    ],
  },
  {
    id: '018-activity',
    statements: [
      // Activity (2026-09-10, layer 3 of the unread arc): a time-ordered,
      // cross-space query over existing facts, so it needs what no per-space
      // pager did — messages by time within a space, @here reachable without
      // a scan, reactions by time — plus the one new fact: the member's
      // activity-seen mark (reactions have no cursor of their own).
      `create index if not exists messages_space_posted on messages (space_id, posted_at desc)`,
      `create index if not exists messages_here on messages (space_id, posted_at desc) where mentions_here`,
      `create index if not exists reactions_space_at on reactions (space_id, at desc)`,
      `create table if not exists activity_seen (
        member_id text primary key,
        seen_at text not null
      )`,
    ],
  },
  {
    id: '019-topic-document',
    statements: [
      // The discussion's one file (2026-09-11): a nullable pointer on the
      // annotation row to the asset's INTERNAL id (the inode model, 007), so
      // a rename never breaks the link. Reads project the asset's current
      // live path onto the wire; a trashed file simply projects nothing
      // until restored — no cascade, no cleanup. The partial index answers
      // "which discussions are about this file" from the file's side.
      `alter table topics add column if not exists document_asset_id text`,
      `create index if not exists topics_document on topics (space_id, document_asset_id) where document_asset_id is not null`,
    ],
  },
  {
    id: '020-asset-ids-canonical',
    statements: [
      // Asset ids on the wire (2026-09-14): the id every operation addresses
      // is the one 007 minted; the path is a display property. Redirects
      // existed only because paths were addresses — a moved file kept
      // answering at its old name. By id a move changes nothing an address
      // depends on, so the table goes. The change log's lineage column is
      // now a wire field (ChangeSet.assetId), so it binds NOT NULL, and the
      // stored `change` events on the log gain it too (replay must parse).
      `drop table if exists asset_redirects`,
      // 007 filled asset_id by joining paths; a change-set whose path never
      // matched an asset row (none are expected, but a bind must not fail a
      // deploy) gets one minted lineage id per (space, path) so history stays
      // coherent and the column can bind.
      `update change_sets c set asset_id = o.id
        from (select space_id, asset_path, gen_random_uuid()::text as id
              from change_sets where asset_id is null group by space_id, asset_path) o
        where c.space_id = o.space_id and c.asset_path = o.asset_path and c.asset_id is null`,
      `alter table change_sets alter column asset_id set not null`,
      `update events e set event = jsonb_set(e.event, '{changeSet,assetId}', to_jsonb(c.asset_id))
        from change_sets c
        where e.space_id = c.space_id
          and e.event->>'type' = 'change'
          and e.event->'changeSet'->>'id' = c.id
          and e.event->'changeSet'->>'assetId' is null`,
    ],
  },
  {
    id: '021-reaction-read-offsets',
    statements: [
      `alter table reactions add column if not exists stream_offset int not null default 0`,
      // Recover existing reactions' positions from their durable add events.
      `update reactions r set stream_offset = e.last_offset from (
        select space_id, event->'reaction'->>'messageId' as message_id,
          event->'reaction'->>'emoji' as emoji, event->'reaction'->'by'->>'memberId' as member_id,
          max(stream_offset) as last_offset
        from events where event->>'type' = 'reaction' and event->>'action' = 'added'
        group by space_id, event->'reaction'->>'messageId', event->'reaction'->>'emoji', event->'reaction'->'by'->>'memberId'
      ) e where r.space_id = e.space_id and r.message_id = e.message_id and r.emoji = e.emoji and r.member_id = e.member_id`,
    ],
  },
  {
    id: '022-hygiene',
    statements: [
      // The five enum-shaped text columns get the database's own guard. Zod
      // covers the wire, but migrations and backfills write SQL straight past
      // it. Existing rows are validated as each constraint lands — a bad
      // legacy row fails the deploy loudly instead of surfacing later as a
      // row nothing knows how to render.
      `alter table members add constraint members_role_check check (role in ('admin', 'member'))`,
      `alter table spaces add constraint spaces_kind_check check (kind in ('shared', 'direct'))`,
      `alter table assets add constraint assets_state_check check (state in ('live', 'deleted'))`,
      `alter table change_sets add constraint change_sets_op_check check (op is null or op in ('move', 'delete', 'restore'))`,
      `alter table push_prefs add constraint push_prefs_level_check check (level in ('off', 'mentions', 'dms', 'all'))`,
      // The author as a column. Seven hot queries filtered on
      // author->>'memberId' — a per-row jsonb extraction with no index and no
      // statistics. A stored generated column (the body_tsv technique) is
      // computed by Postgres for every existing row right here and on every
      // later write, so no code path can forget it, and it indexes.
      // Attribution.memberId is required, so NOT NULL holds.
      `alter table messages add column if not exists author_member_id text generated always as (author->>'memberId') stored not null`,
      `create index if not exists messages_space_author on messages (space_id, author_member_id)`,
      // The one member-keyed table without an org (015 gave push its own):
      // member ids are org-scoped, and the schema now says so.
      `alter table activity_seen add column if not exists org_id text not null default 'org-default'`,
      `alter table activity_seen drop constraint activity_seen_pkey`,
      `alter table activity_seen add primary key (org_id, member_id)`,
    ],
  },
  {
    id: '023-open-spaces',
    statements: [
      `alter table spaces add column visibility text not null default 'private'`,
      `alter table spaces add constraint spaces_visibility_check check (visibility in ('private', 'open'))`,
      `alter table spaces add constraint spaces_direct_private_check check (kind <> 'direct' or visibility = 'private')`,
    ],
  },
  {
    id: '024-agent-members',
    statements: [
      // Agent members (spec §4, 2026-09-29). Every existing row is a person.
      `alter table members add column kind text not null default 'human'`,
      `alter table members add constraint members_kind_check check (kind in ('human', 'agent'))`,
      // Admin powers are membership and policy; an agent holding them could
      // add itself to spaces past the people who invoke it. Held here, not
      // only in code, because seeds and backfills write SQL directly.
      `alter table members add constraint members_agent_not_admin_check check (kind = 'human' or role = 'member')`,
    ],
  },
  {
    // 025 was reserved for PR #1130's replicas-threads, which the 2026-09-30
    // redesign on the agent contract replaced (028); the gap stays.
    id: '026-agent-keys',
    statements: [
      // An agent's owner (spec §4 Agent members, 2026-09-29): the person who
      // added it. Null for people. (Replicas was to be org-owned; the
      // 2026-09-30 redesign gave every agent an owner.)
      `alter table members add column owner_id text`,
      `alter table members add constraint members_owner_agent_check check (owner_id is null or kind = 'agent')`,
      // Keys stored as a SHA-256 of the secret, never the secret: a 256-bit
      // random token needs no slow hash, and a leaked table grants nothing.
      `create table agent_keys (
        org_id text not null,
        id text not null,
        agent_id text not null,
        hash text not null,
        created_by text not null,
        created_at text not null,
        last_used_at text,
        revoked_at text,
        primary key (org_id, id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
      `create unique index agent_keys_hash on agent_keys (hash)`,
      `create index agent_keys_agent on agent_keys (org_id, agent_id)`,
    ],
  },
  {
    // Agent invocations (spec §8 Invoking agent members, 2026-09-30). The
    // object lives in `data` (protocol Invocation); the columns are what the
    // queue and the listings query on. One invocation per (message, agent):
    // the unique index makes a replayed post a no-op. The queue runs in the
    // order the messages were posted — `message_offset`, the space's log
    // order, allocated under the space lock — never by a machine's clock,
    // which can disagree across Harbor instances.
    id: '027-invocations',
    statements: [
      `create table invocations (
        org_id text not null,
        id text not null,
        agent_id text not null,
        space_id text not null,
        thread_root_id text not null,
        message_id text not null,
        message_offset int not null,
        state text not null,
        created_at text not null,
        data jsonb not null,
        primary key (org_id, id)
      )`,
      `alter table invocations add constraint invocations_state_check
        check (state in ('queued', 'pending', 'working', 'waiting', 'done', 'failed', 'cancelled', 'refused'))`,
      `create unique index invocations_message_agent on invocations (org_id, message_id, agent_id)`,
      `create index invocations_agent_state on invocations (org_id, agent_id, state)`,
      `create index invocations_conversation on invocations (space_id, thread_root_id, message_offset)`,
      `create table agent_capabilities (
        org_id text not null,
        agent_id text not null,
        data jsonb not null,
        updated_at text not null,
        primary key (org_id, agent_id)
      )`,
    ],
  },
  {
    // What an agent is and how Harbor reaches it, and what a connector Harbor
    // runs keeps (spec §4 Agent members and §8 Connectors, 2026-09-30: the
    // Replicas redesign on the agent contract). Open strings: which pairs are
    // valid is AGENT_PAIRS in the protocol, so a new pair needs no migration.
    id: '028-agent-connections',
    statements: [
      `alter table members add column agent_kind text`,
      `alter table members add column agent_connection text`,
      `update members set agent_kind = 'custom', agent_connection = 'contract' where kind = 'agent'`,
      `alter table members add constraint members_agent_connection_check check (
        (kind = 'agent' and agent_kind is not null and agent_connection is not null)
        or (kind = 'human' and agent_kind is null and agent_connection is null)
      )`,
      // A platform's key, which Harbor presents, so sealed rather than hashed
      // (sealing.ts), unlike agent_keys. One per agent; replacing it clears a rejection.
      `create table agent_connection_credentials (
        org_id text not null,
        agent_id text not null,
        sealed text not null,
        hint text not null,
        set_by text not null,
        set_at text not null,
        rejected_at text,
        rejected_reason text,
        primary key (org_id, agent_id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
      // A connector's record per thread (its platform session, how far
      // delivery reached, what is in flight), for follow-ups and restart
      // recovery. `data` is the connector's own shape.
      `create table agent_connection_threads (
        org_id text not null,
        agent_id text not null,
        space_id text not null,
        thread_root_id text not null,
        data jsonb not null,
        updated_at text not null,
        primary key (org_id, agent_id, space_id, thread_root_id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
    ],
  },
  {
    // Approvals (spec §8 part 4, 2026-10-01): an agent's request for a
    // person's OK, its own record on an invocation. `data` is the whole
    // Approval; the columns are what the queries need. One per request key
    // per invocation, so a connector raising it again gets the first back.
    id: '029-approvals',
    statements: [
      `create table approvals (
        org_id text not null,
        id text not null,
        invocation_id text not null,
        agent_id text not null,
        space_id text not null,
        message_id text not null,
        request_key text not null,
        state text not null,
        applied boolean not null default false,
        created_at text not null,
        data jsonb not null,
        primary key (org_id, id)
      )`,
      `alter table approvals add constraint approvals_state_check
        check (state in ('open', 'allowed', 'denied', 'expired', 'cancelled'))`,
      `create unique index approvals_request on approvals (org_id, invocation_id, request_key)`,
      `create index approvals_agent_state on approvals (org_id, agent_id, state)`,
      `create index approvals_message on approvals (space_id, message_id)`,
      // The card's approval as raised rides its message row, as a poll does.
      `alter table messages add column approval jsonb`,
    ],
  },
  {
    // An agent's option defaults, set by its owner (spec §8 Invocation
    // options, 2026-10-01): kept apart from agent_capabilities, which its
    // connector rewrites whenever it declares, so a reconnect never loses them.
    id: '030-agent-option-defaults',
    statements: [
      `create table agent_option_defaults (
        org_id text not null,
        agent_id text not null,
        data jsonb not null,
        set_by text not null,
        set_at text not null,
        primary key (org_id, agent_id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
    ],
  },
  {
    // Profile images (2026-10-02): the hashes this org serves to all of its
    // members (avatars, the logo) — the org-wide counterpart of space_blobs —
    // and the one logo an org has. An avatar's URL rides members.avatar_url.
    id: '031-profile-images',
    statements: [
      `create table org_images (
        org_id text not null,
        hash text not null,
        size bigint not null,
        mime text not null,
        width integer,
        height integer,
        uploaded_by text not null,
        uploaded_at text not null,
        primary key (org_id, hash)
      )`,
      `create table org_logos (
        org_id text primary key,
        hash text not null,
        set_by text not null,
        set_at text not null
      )`,
    ],
  },
  {
    // The platform instance an agent is (spec §8 Connectors, Agent37,
    // 2026-10-05): set at creation for a connection in INSTANCE_CONNECTIONS,
    // null for every other agent and for people.
    id: '032-agent-instance',
    statements: [
      `alter table members add column agent_instance text`,
      `alter table members add constraint members_agent_instance_check check (kind = 'agent' or agent_instance is null)`,
    ],
  },
  {
    // How many agent hand-offs led to a message (spec §8 Jev, 2026-10-07):
    // the depth an agent it mentions is invoked at, recorded when an agent
    // posts, because by the time Jev tags someone for the message the turn
    // that posted it may have finished. A person's message is depth 0 and
    // has no row.
    id: '033-message-hops',
    statements: [
      `create table message_hops (
        space_id text not null,
        message_id text not null,
        depth integer not null,
        primary key (space_id, message_id)
      )`,
    ],
  },
  {
    // The key a connector Harbor runs hands its agent's workspaces, so the
    // coding agent there can call Spaces as its agent (spec §8 Connectors,
    // 2026-10-06: Conductor passes it as a workspace variable). An ordinary
    // agent key (its hash in agent_keys, revocable by the owner), whose secret
    // Harbor must present again, so it is also kept sealed here. One per agent.
    id: '034-agent-connector-keys',
    statements: [
      `create table agent_connector_keys (
        org_id text not null,
        agent_id text not null,
        key_id text not null,
        sealed text not null,
        created_at text not null,
        primary key (org_id, agent_id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
    ],
  },
  {
    // Agent37's Effort option is keyed `effort` (2026-10-08), as the composer's
    // model picker expects of every agent; it was `reasoning`. Owners' defaults
    // move with it, or Harbor would skip them as an option no longer declared.
    id: '035-agent37-effort-key',
    statements: [
      `update agent_option_defaults d
         set data = (d.data - 'reasoning') || jsonb_build_object('effort', d.data -> 'reasoning')
         from members m
        where m.org_id = d.org_id and m.id = d.agent_id
          and m.agent_connection = 'agent37' and d.data ? 'reasoning'`,
    ],
  },
  {
    // A platform agent's alert hook (spec §8 Alerts, 2026-10-03): the hash of
    // the secret in its address, like agent_keys, and the space its alerts
    // land in. One per agent; setting it again replaces the secret.
    id: '036-agent-hooks',
    statements: [
      `create table agent_hooks (
        org_id text not null,
        agent_id text not null,
        token_hash text not null,
        space_id text not null,
        set_by text not null,
        set_at text not null,
        primary key (org_id, agent_id),
        foreign key (org_id, agent_id) references members(org_id, id)
      )`,
    ],
  },
  {
    // Account deletion, minimal v1 (2026-10-08, App Store 5.1.1(v), revised
    // 2026-10-13 after review): the member row stays — name and attribution
    // intact — and this marks it. Null = an active member.
    id: '037-member-deactivated-at',
    statements: [`alter table members add column if not exists deactivated_at text`],
  },
  {
    // Archive is a space state (spec §6, 2026-09-22; built 2026-10-13): a
    // flag on the row, nothing else in storage. Every existing space is live.
    id: '038-archive-spaces',
    statements: [`alter table spaces add column if not exists archived boolean not null default false`],
  },
  {
    // Every space-keyed table hangs off its space (spec §6, the deletion
    // doctrine, decided 2026-09-22; built 2026-10-13): a foreign key with
    // cascade, so deleting a space is one statement and a new table cannot
    // silently escape it (test/space-cascade.test.ts holds every table with
    // a space_id to this). Nothing has ever deleted a space, so orphans can
    // only come from hand surgery; they are unreachable, and are dropped
    // first so the constraint can be added. Plain constraints, not NOT VALID
    // + VALIDATE: this entry runs in one transaction, where the two-step
    // buys nothing. invites and agent_connection_threads get the space_id
    // index the cascade's lookup needs; every other table already leads an
    // index with it.
    id: '039-space-cascade-fks',
    statements: [
      ...[
        'memberships',
        'assets',
        'asset_versions',
        'asset_search',
        'change_sets',
        'events',
        'topics',
        'messages',
        'reactions',
        'poll_votes',
        'space_blobs',
        'invites',
        'space_read_marks',
        'thread_read_marks',
        'invocations',
        'approvals',
        'agent_connection_threads',
        'message_hops',
        'agent_hooks',
      ].flatMap((table) => [
        `delete from ${table} t where not exists (select 1 from spaces s where s.id = t.space_id)`,
        `alter table ${table} add constraint ${table}_space_fk foreign key (space_id) references spaces(id) on delete cascade`,
      ]),
      `create index if not exists invites_space on invites (space_id)`,
      `create index if not exists agent_connection_threads_space on agent_connection_threads (space_id)`,
    ],
  },
  {
    // A member's title (spec §4 Member profile, v1 = name, title, avatar;
    // built 2026-10-19). Null = none.
    id: '040-member-title',
    statements: [`alter table members add column if not exists title text`],
  },
  {
    // Default spaces (spec §5 answer 3, built 2026-10-19): a flag on the
    // space row. The CHECK keeps the rule in the schema as 023 does for DMs:
    // only a shared open space can be a default, so an invite to the org is
    // never a back door into a private space. No backfill: every org's first
    // space was created private, and turning a private space open is not a
    // migration's call — an admin marks the defaults.
    id: '041-default-spaces',
    statements: [
      `alter table spaces add column if not exists is_default boolean not null default false`,
      `alter table spaces add constraint spaces_default_open_check check (not is_default or (kind = 'shared' and visibility = 'open'))`,
      `create index if not exists spaces_default on spaces (org_id) where is_default`,
    ],
  },
  {
    // An invite is to the org with an optional list of spaces (spec §4
    // Invites, amended 2026-09-22; built 2026-10-19). The list moves to its
    // own table, cascading from both ends: deleting a listed space drops it
    // from the list and the invite still admits to the org; deleting the
    // invite drops its list. invites gains org_id, because an invite that
    // lists nothing no longer reaches its org through a space. invites.space_id
    // stays, null on every new invite and read by nothing: 039 names it, and
    // an applied migration is never edited.
    id: '042-org-invites',
    statements: [
      `alter table invites add column if not exists org_id text`,
      `update invites i set org_id = s.org_id from spaces s where s.id = i.space_id`,
      `delete from invites where org_id is null`,
      `alter table invites alter column org_id set not null`,
      `alter table invites alter column space_id drop not null`,
      `create table invite_spaces (
        token text not null,
        space_id text not null,
        position int not null,
        primary key (token, space_id),
        constraint invite_spaces_token_fk foreign key (token) references invites(token) on delete cascade,
        constraint invite_spaces_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index invite_spaces_space on invite_spaces (space_id)`,
      `insert into invite_spaces (token, space_id, position) select token, space_id, 0 from invites where space_id is not null`,
      `update invites set space_id = null`,
    ],
  },
  {
    // Admin controls (spec §4 Roles, built 2026-10-19). An admin removes a
    // member from the org: the row stays, stamped, so attribution reads and
    // an invite accepted by the same identity reactivates it. Null = active.
    id: '043-member-removed-at',
    statements: [`alter table members add column if not exists removed_at text`],
  },
  {
    // The org's settings an admin sets (spec §4 Roles, 2026-10-19): who may
    // invite. One row per org once set; no row = members may.
    id: '044-org-settings',
    statements: [
      `create table org_settings (
        org_id text primary key,
        invite_policy text not null default 'members' check (invite_policy in ('members', 'admins')),
        set_by text not null,
        set_at text not null
      )`,
    ],
  },
  {
    // A message's summary (2026-10-25): the author's short version of a long
    // body, shown first with "Show more". Content, so deletion blanks it.
    id: '045-message-summary',
    statements: [`alter table messages add column if not exists summary text`],
  },
  {
    // Who has replied, on roots (2026-10-25, "managing sessions" in Main):
    // the Threads view shows and filters by a thread's participants. Same
    // recompute as reply_count; the backfill is refreshReplyStats over all.
    id: '046-reply-authors',
    statements: [
      `alter table messages add column if not exists reply_authors jsonb not null default '[]'::jsonb`,
      `update messages r set reply_authors = s.authors
        from (select thread_root, jsonb_agg(author_member_id order by first_offset) as authors
              from (select thread_root, author_member_id, min(stream_offset) as first_offset
                    from messages where thread_root is not null and deleted_at is null
                    group by thread_root, author_member_id) a
              group by thread_root) s
        where r.id = s.thread_root`,
    ],
  },
  {
    // Managed agents (spec §8 Maritime, 2026-10-26): the hosting Rowboat's own account runs for an agent.
    // One row per managed agent, written before the platform is asked (so an interrupted creation is found),
    // bound to its member once the member exists. The platform's agent id and the end-user key Rowboat named it by.
    id: '047-agent-hosting',
    statements: [
      `create table agent_hosting (
        org_id text not null,
        id text not null,
        agent_id text,
        provider text not null,
        status text not null,
        external_id text,
        external_user_id text not null,
        kind text not null,
        display_name text not null,
        error text,
        created_by text not null,
        created_at text not null,
        updated_at text not null,
        primary key (org_id, id)
      )`,
      `create unique index agent_hosting_agent on agent_hosting (org_id, agent_id) where agent_id is not null`,
      `create index agent_hosting_status on agent_hosting (org_id, status)`,
    ],
  },
  {
    // Personal agents (spec §4 Agent members, 2026-10-26): only the owner may
    // invoke one, add it to a space or DM it. Written once at creation, like
    // the kind and connection; every existing agent is a channel agent.
    id: '048-agent-personal',
    statements: [
      `alter table members add column if not exists personal boolean not null default false`,
      `alter table members add constraint members_personal_check check (kind = 'agent' or not personal)`,
    ],
  },
  {
    // Trial credit, then the owner's key (spec §8 Maritime, 2026-10-27): who pays for a managed agent's model calls.
    // Rows so far: Claude Code already runs on its owner's Anthropic key; the rest are on Rowboat's credit, with a
    // trial that ends thirty days after creation unless something closes it first.
    id: '049-agent-hosting-funding',
    statements: [
      `alter table agent_hosting add column funding text not null default 'trial'`,
      `alter table agent_hosting add column trial_ends_at text`,
      `alter table agent_hosting add column trial_closed_at text`,
      `alter table agent_hosting add column trial_closed_reason text`,
      `alter table agent_hosting add column llm_provider text`,
      `alter table agent_hosting add column llm_key_hint text`,
      `alter table agent_hosting add column llm_model text`,
      `alter table agent_hosting add column llm_set_by text`,
      `alter table agent_hosting add column llm_set_at text`,
      `update agent_hosting set funding = 'own', llm_provider = 'anthropic', llm_key_hint = '', llm_set_by = created_by, llm_set_at = created_at where kind = 'claude-code'`,
      `update agent_hosting set trial_ends_at = to_char((created_at::timestamptz + interval '30 days') at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') where funding = 'trial'`,
    ],
  },
  {
    // The inline view (2026-10-25): the stream read with replies pages every
    // message of a space by offset, which the roots-only index cannot serve.
    id: '050-messages-space-offset',
    statements: [`create index if not exists messages_space_offset on messages (space_id, stream_offset)`],
  },
  {
    // Thread follow-ups (spec §8, 2026-10-27): a reply that mentions nobody
    // invokes the agent its author last invoked there, unless its author sent
    // it to people only. Kept so Ro, reading the message later, tags no agent.
    id: '051-message-people-only',
    statements: [`alter table messages add column if not exists people_only boolean not null default false`],
  },
  {
    // Agent personalities (spec §4 Agent members, 2026-10-29): an agent's
    // instructions from its owner, which its connector gives it with every
    // invocation. Agents only; none until an owner writes some.
    id: '052-agent-instructions',
    statements: [
      `alter table members add column if not exists instructions text`,
      `alter table members add constraint members_instructions_check check (kind = 'agent' or instructions is null)`,
    ],
  },
  {
    // Ro's switch (spec §8 Jev, 2026-10-30): an admin turns it off for the
    // org. On until then, as every org has had it.
    id: '053-org-settings-jev-enabled',
    statements: [`alter table org_settings add column if not exists jev_enabled boolean not null default true`],
  },
  {
    // Super agents (spec §4 Agent members, 2026-11-02): what an admin lets an
    // agent do about other agents; null = an ordinary agent.
    id: '054-agent-super',
    statements: [
      `alter table members add column if not exists super_agent jsonb`,
      `alter table members add constraint members_super_agent_check check (kind = 'agent' or super_agent is null)`,
    ],
  },
  {
    // The super agent that asked for a managed agent (2026-11-02): what lets it delete only its own.
    id: '055-agent-hosting-requested-by',
    statements: [`alter table agent_hosting add column if not exists requested_by text`],
  },
  {
    // Ro off by default (spec §8 Jev, 2026-11-03, Arjun's call): every org
    // starts without it, and an admin turns it on. Orgs that had it on from
    // 053's default are switched off once, since the column cannot tell that
    // default from an admin's choice.
    id: '056-org-settings-jev-off',
    statements: [
      `alter table org_settings alter column jev_enabled set default false`,
      `update org_settings set jev_enabled = false where jev_enabled`,
    ],
  },
  {
    // Archiving a plain thread (2026-11-03, "archive threads" in Main): the
    // flag sits on its root, so every read of the root carries it and naming
    // the thread is not needed to archive it. The partial index serves the
    // Archived list.
    id: '057-message-archived',
    statements: [
      `alter table messages add column if not exists archived boolean not null default false`,
      `create index if not exists messages_archived_idx on messages (space_id) where archived`,
    ],
  },
  {
    // Billing for managed agents (2026-11-04): the Rowboat account (the
    // owner's subject at the deployment's issuer) an agent bills to, kept on
    // the row at creation so the worker and the connector never resolve it
    // again; null on a deployment that does not bill, and on older rows.
    id: '058-agent-hosting-billing',
    statements: [`alter table agent_hosting add column if not exists billing_customer text`],
  },
  {
    // Secrets in a thread (2026-11-04, "secrets card" in Main): the message
    // keeps the names and its readers, the card everyone sees; the values are
    // sealed (sealing.ts) in their own table, outside the message row and the
    // log, so no read of either can carry one. Deleting the message deletes
    // its rows.
    id: '059-message-secrets',
    statements: [
      `alter table messages add column if not exists secrets jsonb`,
      `create table if not exists message_secrets (
        space_id text not null,
        message_id text not null,
        name text not null,
        sealed text not null,
        primary key (space_id, message_id, name),
        constraint message_secrets_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
    ],
  },
  {
    // Sessions (2026-11-05, "coding session: threads" in Main): the mark and
    // its title sit on the root, like the archive flag, so every read of the
    // root carries them. The partial index serves each member's open sessions.
    id: '060-message-session',
    statements: [
      `alter table messages add column if not exists session_title text`,
      `create index if not exists messages_session_idx on messages (space_id) where session_title is not null`,
    ],
  },
  { id: '061-member-availability', statements: ["alter table members add column if not exists availability jsonb not null default '{}'::jsonb"] },
  {
    // One server (spec §4, 2026-11-09): orgs are dissolved. A person is one
    // member row keyed by (iss, sub); nothing carries an org_id. Existing
    // deployments carried many orgs, so first the data is folded — a person
    // who was a member in several orgs keeps their most active row (most
    // messages, then earliest joined, then the smaller id), their other rows'
    // access-bearing state (memberships, agent ownership, read marks, push)
    // is re-pointed to it, and those rows stay as departed members so every
    // message they wrote keeps its author; no event in any log is touched.
    // Then the org tables and columns go. org_settings stays until 063 drops
    // the knobs it held; members.role until roles move to the membership row.
    // Blob bytes were stored under a per-org prefix: scripts/flatten-blobs.ts
    // moves them once, before the build that carries this entry starts.
    id: '062-one-server',
    statements: [
      // People an admin had removed from an org are people again: there is no
      // org to be removed from, and their memberships were already dropped.
      `update members set removed_at = null where kind = 'human' and removed_at is not null and deactivated_at is null`,
      // The merge map: every (iss, sub) with more than one member, its winner and its losers.
      `create table no_orgs_merge as
         with ranked as (
           select mi.iss, mi.sub, mi.member_id,
                  row_number() over (
                    partition by mi.iss, mi.sub
                    order by (select count(*) from messages x where x.author_member_id = mi.member_id) desc,
                             (select min(ms.joined_at) from memberships ms where ms.member_id = mi.member_id) asc nulls last,
                             mi.member_id asc) as rn
           from member_identities mi)
         select l.iss, l.sub, l.member_id as loser_id, w.member_id as winner_id
         from ranked l join ranked w on w.iss = l.iss and w.sub = l.sub and w.rn = 1
         where l.rn > 1`,
      // Access-bearing rows follow the winner; a winner's own row wins a collision.
      `delete from memberships ms using no_orgs_merge m where ms.member_id = m.loser_id
         and exists (select 1 from memberships w where w.space_id = ms.space_id and w.member_id = m.winner_id)`,
      `update memberships ms set member_id = m.winner_id from no_orgs_merge m where ms.member_id = m.loser_id`,
      `update members mem set owner_id = m.winner_id from no_orgs_merge m where mem.owner_id = m.loser_id`,
      `delete from space_read_marks r using no_orgs_merge m where r.member_id = m.loser_id
         and exists (select 1 from space_read_marks w where w.space_id = r.space_id and w.member_id = m.winner_id)`,
      `update space_read_marks r set member_id = m.winner_id from no_orgs_merge m where r.member_id = m.loser_id`,
      `delete from thread_read_marks r using no_orgs_merge m where r.member_id = m.loser_id
         and exists (select 1 from thread_read_marks w where w.space_id = r.space_id and w.root_message_id = r.root_message_id and w.member_id = m.winner_id)`,
      `update thread_read_marks r set member_id = m.winner_id from no_orgs_merge m where r.member_id = m.loser_id`,
      `update push_tokens p set member_id = m.winner_id from no_orgs_merge m where p.member_id = m.loser_id`,
      `delete from push_prefs p using no_orgs_merge m where p.member_id = m.loser_id`,
      `delete from activity_seen a using no_orgs_merge m where a.member_id = m.loser_id`,
      // Rows from the single-org era name a member under an org it was never in (found in the
      // 2026-11-09 rehearsal on a production copy): they would collide once the key is the member
      // alone. A row is dropped when its member is not in that org; of what remains, the newest stays.
      `delete from activity_seen a where not exists (select 1 from members m where m.id = a.member_id and m.org_id = a.org_id)`,
      `delete from activity_seen a where exists (select 1 from activity_seen b where b.member_id = a.member_id
         and (b.seen_at > a.seen_at or (b.seen_at = a.seen_at and b.org_id > a.org_id)))`,
      `delete from push_prefs p where not exists (select 1 from members m where m.id = p.member_id and m.org_id = p.org_id)`,
      `delete from push_prefs p where exists (select 1 from push_prefs q where q.member_id = p.member_id and q.org_id > p.org_id)`,
      // The losers stay, departed; the identity now names the winner alone.
      `update members mem set removed_at = coalesce(mem.removed_at, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'))
         from no_orgs_merge m where mem.id = m.loser_id`,
      `delete from member_identities mi using no_orgs_merge m where mi.member_id = m.loser_id`,
      `drop table no_orgs_merge`,
      // One row per device token (the same phone registered in two orgs twice): the latest wins.
      `delete from push_tokens p where exists (select 1 from push_tokens q where q.token = p.token
         and (q.updated_at > p.updated_at or (q.updated_at = p.updated_at and q.org_id > p.org_id)))`,
      // The agent tables reference members(org_id, id): let go before members is re-keyed.
      `alter table agent_keys drop constraint agent_keys_org_id_agent_id_fkey`,
      `alter table agent_connection_credentials drop constraint agent_connection_credentials_org_id_agent_id_fkey`,
      `alter table agent_connection_threads drop constraint agent_connection_threads_org_id_agent_id_fkey`,
      `alter table agent_option_defaults drop constraint agent_option_defaults_org_id_agent_id_fkey`,
      `alter table agent_connector_keys drop constraint agent_connector_keys_org_id_agent_id_fkey`,
      `alter table agent_hooks drop constraint agent_hooks_org_id_agent_id_fkey`,
      // Members: one row per id on the server (ids are ULIDs; a collision here is a loud stop).
      `alter table members drop constraint members_pkey`,
      `alter table members add primary key (id)`,
      `alter table members drop column org_id`,
      // Identity: (iss, sub) → one member.
      `alter table member_identities drop constraint member_identities_pkey`,
      `alter table member_identities drop column org_id`,
      `alter table member_identities add primary key (iss, sub)`,
      // Spaces: the DM key is a pair of server-wide ids now; where the same two people had a DM
      // in two orgs, the older stays the DM and the newer becomes an ordinary two-person space —
      // unless nothing was ever said in it (notes to self opened in several orgs, found in the
      // 2026-11-09 rehearsal): an empty duplicate is deleted, its memberships and marks with it.
      `drop index if exists spaces_org`,
      `drop index if exists spaces_default`,
      `drop index if exists spaces_direct_key`,
      `update spaces s set direct_key = (select '[' || string_agg('"' || ms.member_id || '"', ',' order by ms.member_id) || ']' from memberships ms where ms.space_id = s.id)
         where s.kind = 'direct'`,
      `delete from spaces s where s.kind = 'direct' and not exists (select 1 from messages x where x.space_id = s.id)
         and exists (select 1 from spaces o where o.kind = 'direct' and o.direct_key = s.direct_key
           and (o.created_at < s.created_at or (o.created_at = s.created_at and o.id < s.id)))`,
      `update spaces s set kind = 'shared', direct_key = null,
         name = coalesce((select string_agg(m.display_name, ' & ' order by m.display_name) from memberships ms join members m on m.id = ms.member_id where ms.space_id = s.id), s.name)
         where s.kind = 'direct' and exists (select 1 from spaces o where o.kind = 'direct' and o.direct_key = s.direct_key
           and (o.created_at < s.created_at or (o.created_at = s.created_at and o.id < s.id)))`,
      `create unique index spaces_direct_key on spaces (direct_key) where kind = 'direct'`,
      `create index if not exists spaces_default on spaces (id) where is_default`,
      `alter table spaces drop column org_id`,
      // Invites: resolution goes token → space; the column was only ever the org's.
      `alter table invites drop column org_id`,
      // Per-member state, keyed by the member alone.
      `alter table push_tokens drop constraint push_tokens_pkey`,
      `drop index if exists push_tokens_member`,
      `alter table push_tokens drop column org_id`,
      `alter table push_tokens add primary key (token)`,
      `create index push_tokens_member on push_tokens (member_id)`,
      `alter table push_prefs drop constraint push_prefs_pkey`,
      `alter table push_prefs drop column org_id`,
      `alter table push_prefs add primary key (member_id)`,
      `alter table activity_seen drop constraint activity_seen_pkey`,
      `alter table activity_seen drop column org_id`,
      `alter table activity_seen add primary key (member_id)`,
      // Agent tables: re-keyed on the agent, referencing members(id) again.
      `alter table agent_keys drop constraint agent_keys_pkey`,
      `drop index if exists agent_keys_agent`,
      `alter table agent_keys drop column org_id`,
      `alter table agent_keys add primary key (id)`,
      `create index agent_keys_agent on agent_keys (agent_id)`,
      `alter table agent_keys add constraint agent_keys_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table invocations drop constraint invocations_pkey`,
      `drop index if exists invocations_message_agent`,
      `drop index if exists invocations_agent_state`,
      `alter table invocations drop column org_id`,
      `alter table invocations add primary key (id)`,
      `create unique index invocations_message_agent on invocations (message_id, agent_id)`,
      `create index invocations_agent_state on invocations (agent_id, state)`,
      `alter table agent_capabilities drop constraint agent_capabilities_pkey`,
      `alter table agent_capabilities drop column org_id`,
      `alter table agent_capabilities add primary key (agent_id)`,
      // Sealed values keep the scope they were sealed under (sealing.ts): the org's id for every row from before today.
      `alter table agent_connection_credentials add column sealed_scope text not null default 'server'`,
      `update agent_connection_credentials set sealed_scope = org_id`,
      `alter table agent_connection_credentials drop constraint agent_connection_credentials_pkey`,
      `alter table agent_connection_credentials drop column org_id`,
      `alter table agent_connection_credentials add primary key (agent_id)`,
      `alter table agent_connection_credentials add constraint agent_connection_credentials_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table agent_connection_threads drop constraint agent_connection_threads_pkey`,
      `alter table agent_connection_threads drop column org_id`,
      `alter table agent_connection_threads add primary key (agent_id, space_id, thread_root_id)`,
      `alter table agent_connection_threads add constraint agent_connection_threads_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table approvals drop constraint approvals_pkey`,
      `drop index if exists approvals_request`,
      `drop index if exists approvals_agent_state`,
      `alter table approvals drop column org_id`,
      `alter table approvals add primary key (id)`,
      `create unique index approvals_request on approvals (invocation_id, request_key)`,
      `create index approvals_agent_state on approvals (agent_id, state)`,
      `alter table agent_option_defaults drop constraint agent_option_defaults_pkey`,
      `alter table agent_option_defaults drop column org_id`,
      `alter table agent_option_defaults add primary key (agent_id)`,
      `alter table agent_option_defaults add constraint agent_option_defaults_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table agent_connector_keys add column sealed_scope text not null default 'server'`,
      `update agent_connector_keys set sealed_scope = org_id`,
      `alter table agent_connector_keys drop constraint agent_connector_keys_pkey`,
      `alter table agent_connector_keys drop column org_id`,
      `alter table agent_connector_keys add primary key (agent_id)`,
      `alter table agent_connector_keys add constraint agent_connector_keys_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table agent_hooks drop constraint agent_hooks_pkey`,
      `alter table agent_hooks drop column org_id`,
      `alter table agent_hooks add primary key (agent_id)`,
      `alter table agent_hooks add constraint agent_hooks_agent_id_fkey foreign key (agent_id) references members(id)`,
      `alter table agent_hosting drop constraint agent_hosting_pkey`,
      `drop index if exists agent_hosting_agent`,
      `drop index if exists agent_hosting_status`,
      `alter table agent_hosting drop column org_id`,
      `alter table agent_hosting add primary key (id)`,
      `create unique index agent_hosting_agent on agent_hosting (agent_id) where agent_id is not null`,
      `create index agent_hosting_status on agent_hosting (status)`,
      // Profile images: the server's one registry. The org logo is gone (spec §4 Member profile, 2026-11-09).
      `alter table org_images drop constraint org_images_pkey`,
      `delete from org_images a where exists (select 1 from org_images b where b.hash = a.hash and b.uploaded_at < a.uploaded_at)`,
      `delete from org_images a where exists (select 1 from org_images b where b.hash = a.hash and b.uploaded_at = a.uploaded_at and b.org_id < a.org_id)`,
      `alter table org_images drop column org_id`,
      `alter table org_images add primary key (hash)`,
      `alter table org_images rename to images`,
      `drop table org_logos`,
      // The knobs org_settings held die in 062; until then one row, keyed by a constant.
      `delete from org_settings where org_id <> (select min(org_id) from org_settings)`,
      `update org_settings set org_id = 'server'`,
      `alter table org_settings alter column org_id set default 'server'`,
      // The backfill ledger was one row per org; one row now.
      `insert into schema_migrations (id, applied_at)
         select distinct on (regexp_replace(id, ':[^:]+$', '')) regexp_replace(id, ':[^:]+$', ''), applied_at
         from schema_migrations where id like 'backfill:%' and id ~ ':[^:]+:[^:]+$'
         order by regexp_replace(id, ':[^:]+$', ''), applied_at
         on conflict (id) do nothing`,
      // The tenancy itself.
      `drop table org_domains`,
      `drop table orgs`,
    ],
  },
  {
    // Roles on the space (spec §4 Roles, rewritten 2026-11-09): the admin bit
    // moves from the member (admin of the org) to the membership row (admin
    // of this space). Every existing shared space gets its earliest-joined
    // active human as admin, and every former org admin who is in it. Open
    // spaces, default spaces and the org's knobs (invite policy, Ro's switch)
    // go with the org; Ro itself leaves every space and stays as a departed
    // row so its old tag replies keep an author.
    id: '063-space-roles',
    statements: [
      `alter table memberships add column role text not null default 'member'`,
      `alter table memberships add constraint memberships_role_check check (role in ('admin', 'member'))`,
      `update memberships ms set role = 'admin'
         from members m, spaces s
         where m.id = ms.member_id and s.id = ms.space_id and s.kind = 'shared'
           and m.kind = 'human' and m.role = 'admin' and m.removed_at is null and m.deactivated_at is null`,
      `update memberships ms set role = 'admin'
         where (ms.space_id, ms.member_id) in (
           select distinct on (x.space_id) x.space_id, x.member_id
           from memberships x
           join members m on m.id = x.member_id
           join spaces s on s.id = x.space_id
           where s.kind = 'shared' and m.kind = 'human' and m.removed_at is null and m.deactivated_at is null
           order by x.space_id, x.joined_at, x.member_id)`,
      `create index memberships_admins on memberships (space_id) where role = 'admin'`,
      `alter table members drop constraint members_agent_not_admin_check`,
      `alter table members drop constraint members_role_check`,
      `alter table members drop column role`,
      // Open spaces retired: nothing is found by anyone but its members.
      `alter table spaces drop constraint spaces_direct_private_check`,
      `alter table spaces drop constraint spaces_visibility_check`,
      `alter table spaces drop constraint spaces_default_open_check`,
      `drop index if exists spaces_default`,
      `alter table spaces drop column visibility`,
      `alter table spaces drop column is_default`,
      // The org's knobs: anyone in a space invites to it; Ro has no switch because Ro is gone.
      `drop table org_settings`,
      `delete from memberships where member_id in (select id from members where agent_kind = 'jev')`,
      `update members set removed_at = coalesce(removed_at, to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) where agent_kind = 'jev'`,
    ],
  },
  {
    // Invites are to one space, or they are a person's link (spec §4 Invites,
    // 2026-11-09). The org-era list of spaces goes, and so does every invite
    // made before today: their links lived on hosts that no longer resolve.
    id: '064-invites-one-target',
    statements: [
      `delete from invite_spaces`,
      `delete from invites`,
      `drop table invite_spaces`,
      `alter table invites add column direct boolean not null default false`,
      `alter table invites add constraint invites_one_target_check check ((space_id is null) = direct)`,
    ],
  },
  {
    // An agent's seat (spec §4 Agent members, 2026-11-09): who may ask it in
    // a space lives on its membership row — everyone there, or its owner
    // only. It replaces the agent-wide personal flag: a personal agent was
    // owner-only in every space, a local agent always is, and an agent in a
    // DM answers the one person there.
    id: '065-agent-seats',
    statements: [
      `alter table memberships add column invocable_by text`,
      `alter table memberships add constraint memberships_invocable_by_check check (invocable_by is null or invocable_by in ('owner', 'members'))`,
      `update memberships ms set invocable_by = case
         when m.personal or m.agent_connection = 'local' or s.kind = 'direct' then 'owner' else 'members' end
         from members m, spaces s
         where m.id = ms.member_id and s.id = ms.space_id and m.kind = 'agent'`,
      `alter table members drop constraint members_personal_check`,
      `alter table members drop column personal`,
    ],
  },
  {
    // The space graph (spec §8 Space graph, 2026-11-12): an admin's switch on
    // the space, and what Harbor derives while it is on. A thread's row is
    // Jev's judgment of it and its edges with their events; no weight is
    // stored, and no message text. Topics are the space's vocabulary, with
    // the candidates Jev refused kept so they are not asked about twice.
    id: '066-space-graph',
    statements: [
      `alter table spaces add column graph boolean not null default false`,
      `create table graph_threads (
        space_id text not null,
        root_message_id text not null,
        fingerprint text not null,
        last_offset bigint not null,
        judged_at text not null,
        judgment jsonb not null,
        primary key (space_id, root_message_id),
        constraint graph_threads_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create table graph_topics (
        space_id text not null,
        key text not null,
        label text not null,
        category text not null,
        real double precision not null,
        threads integer not null,
        alias_of text,
        primary key (space_id, key),
        constraint graph_topics_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create table graph_vocabulary (
        space_id text primary key,
        messages integer not null,
        judged_at text not null,
        constraint graph_vocabulary_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
    ],
  },
  {
    id: '067-slack-prepare-org-members',
    statements: [
      'alter table if exists slack_import_jobs drop constraint if exists slack_import_jobs_owner_id_fkey',
      'alter table if exists slack_import_sources drop constraint if exists slack_import_sources_owner_id_fkey',
      'alter table if exists slack_profile_links drop constraint if exists slack_profile_links_member_id_fkey',
    ],
  },
  {
    // Orgs return (2026-11-24). Adopt flat data in one org so self-hosters can
    // upgrade without a snapshot. Rowboat splits its orgs after this transaction.
    id: '067-orgs-return',
    statements: [
      `create table if not exists orgs (
        id text primary key,
        name text not null,
        created_at text not null,
        issuer text,
        allowed_email_domains jsonb
      )`,
      `create table if not exists org_domains (
        domain text primary key,
        org_id text not null
      )`,
      `create table if not exists org_settings (
        org_id text primary key,
        invite_policy text not null default 'members' check (invite_policy in ('members', 'admins')),
        set_by text not null,
        set_at text not null
      )`,
      `create table if not exists org_logos (
        org_id text primary key,
        hash text not null,
        set_by text not null,
        set_at text not null
      )`,
      `create table if not exists invite_spaces (
        token text not null,
        space_id text not null,
        position int not null,
        primary key (token, space_id),
        constraint invite_spaces_token_fk foreign key (token) references invites(token) on delete cascade,
        constraint invite_spaces_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `alter table images rename to org_images`,
      `alter table org_images drop constraint if exists org_images_pkey`,
      `alter table org_images drop constraint if exists images_pkey`,
      `alter table agent_keys drop constraint if exists agent_keys_agent_id_fkey`,
      `alter table agent_connection_credentials drop constraint if exists agent_connection_credentials_agent_id_fkey`,
      `alter table agent_connection_threads drop constraint if exists agent_connection_threads_agent_id_fkey`,
      `alter table agent_option_defaults drop constraint if exists agent_option_defaults_agent_id_fkey`,
      `alter table agent_connector_keys drop constraint if exists agent_connector_keys_agent_id_fkey`,
      `alter table agent_hooks drop constraint if exists agent_hooks_agent_id_fkey`,
      `alter table members add column if not exists org_id text not null default 'org-default'`,
      `alter table member_identities add column if not exists org_id text not null default 'org-default'`,
      `alter table push_tokens add column if not exists org_id text not null default 'org-default'`,
      `alter table push_prefs add column if not exists org_id text not null default 'org-default'`,
      `alter table activity_seen add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_keys add column if not exists org_id text not null default 'org-default'`,
      `alter table invocations add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_capabilities add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_connection_credentials add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_connection_threads add column if not exists org_id text not null default 'org-default'`,
      `alter table approvals add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_option_defaults add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_connector_keys add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_hooks add column if not exists org_id text not null default 'org-default'`,
      `alter table agent_hosting add column if not exists org_id text not null default 'org-default'`,
      `alter table org_images add column if not exists org_id text not null default 'org-default'`,
      `alter table spaces add column if not exists org_id text not null default 'org-default'`,
      `alter table invites add column if not exists org_id text not null default 'org-default'`,
      `alter table members drop constraint if exists members_pkey`,
      `alter table members add primary key (org_id, id)`,
      `alter table member_identities drop constraint if exists member_identities_pkey`,
      `alter table member_identities add primary key (org_id, iss, sub)`,
      `alter table push_tokens drop constraint if exists push_tokens_pkey`,
      `alter table push_tokens add primary key (org_id, token)`,
      `alter table push_prefs drop constraint if exists push_prefs_pkey`,
      `alter table push_prefs add primary key (org_id, member_id)`,
      `alter table activity_seen drop constraint if exists activity_seen_pkey`,
      `alter table activity_seen add primary key (org_id, member_id)`,
      `alter table agent_keys drop constraint if exists agent_keys_pkey`,
      `alter table agent_keys add primary key (org_id, id)`,
      `alter table invocations drop constraint if exists invocations_pkey`,
      `alter table invocations add primary key (org_id, id)`,
      `alter table agent_capabilities drop constraint if exists agent_capabilities_pkey`,
      `alter table agent_capabilities add primary key (org_id, agent_id)`,
      `alter table agent_connection_credentials drop constraint if exists agent_connection_credentials_pkey`,
      `alter table agent_connection_credentials add primary key (org_id, agent_id)`,
      `alter table agent_connection_threads drop constraint if exists agent_connection_threads_pkey`,
      `alter table agent_connection_threads add primary key (org_id, agent_id, space_id, thread_root_id)`,
      `alter table approvals drop constraint if exists approvals_pkey`,
      `alter table approvals add primary key (org_id, id)`,
      `alter table agent_option_defaults drop constraint if exists agent_option_defaults_pkey`,
      `alter table agent_option_defaults add primary key (org_id, agent_id)`,
      `alter table agent_connector_keys drop constraint if exists agent_connector_keys_pkey`,
      `alter table agent_connector_keys add primary key (org_id, agent_id)`,
      `alter table agent_hooks drop constraint if exists agent_hooks_pkey`,
      `alter table agent_hooks add primary key (org_id, agent_id)`,
      `alter table agent_hosting drop constraint if exists agent_hosting_pkey`,
      `alter table agent_hosting add primary key (org_id, id)`,
      `alter table org_images add primary key (org_id, hash)`,
      `alter table agent_keys add foreign key (org_id, agent_id) references members(org_id, id)`,
      `alter table agent_connection_credentials add foreign key (org_id, agent_id) references members(org_id, id)`,
      `alter table agent_connection_threads add foreign key (org_id, agent_id) references members(org_id, id)`,
      `alter table agent_option_defaults add foreign key (org_id, agent_id) references members(org_id, id)`,
      `alter table agent_connector_keys add foreign key (org_id, agent_id) references members(org_id, id)`,
      `alter table agent_hooks add foreign key (org_id, agent_id) references members(org_id, id)`,
      `drop index if exists spaces_direct_key`,
      `create unique index if not exists spaces_direct_key on spaces (org_id, direct_key) where kind = 'direct'`,
      `drop index if exists push_tokens_member`,
      `create index if not exists push_tokens_member on push_tokens (org_id, member_id)`,
      `drop index if exists agent_keys_agent`,
      `create index agent_keys_agent on agent_keys (org_id, agent_id)`,
      `drop index if exists invocations_message_agent`,
      `create unique index invocations_message_agent on invocations (org_id, message_id, agent_id)`,
      `drop index if exists invocations_agent_state`,
      `create index invocations_agent_state on invocations (org_id, agent_id, state)`,
      `drop index if exists approvals_request`,
      `create unique index approvals_request on approvals (org_id, invocation_id, request_key)`,
      `drop index if exists approvals_agent_state`,
      `create index approvals_agent_state on approvals (org_id, agent_id, state)`,
      `drop index if exists agent_hosting_agent`,
      `create unique index agent_hosting_agent on agent_hosting (org_id, agent_id) where agent_id is not null`,
      `drop index if exists agent_hosting_status`,
      `create index agent_hosting_status on agent_hosting (org_id, status)`,
      `drop index if exists spaces_org`,
      `create index if not exists spaces_org on spaces (org_id)`,
      `drop index if exists invite_spaces_space`,
      `create index invite_spaces_space on invite_spaces (space_id)`,
      `alter table members add column if not exists role text not null default 'member' check (role in ('member','admin'))`,
      `alter table members add constraint members_agent_not_admin_check check (kind <> 'agent' or role <> 'admin')`,
      `update members set role = 'admin' where id = (select id from members where kind = 'human' and deactivated_at is null and removed_at is null order by id limit 1)`,
      `alter table members add column if not exists personal boolean not null default false check (kind = 'agent' or not personal)`,
      `update members m set personal = true where m.kind = 'agent' and (m.agent_connection = 'local' or
        (exists (select 1 from memberships ms where ms.member_id = m.id) and
         not exists (select 1 from memberships ms where ms.member_id = m.id and ms.invocable_by is distinct from 'owner')))`,
      `alter table memberships drop column if exists invocable_by`,
      `alter table memberships drop column if exists role`,
      `alter table spaces add column if not exists visibility text not null default 'private' check (visibility in ('private','open'))`,
      `alter table spaces add constraint spaces_direct_private_check check (kind <> 'direct' or visibility = 'private')`,
      `alter table spaces add column if not exists is_default boolean not null default false`,
      `alter table spaces add constraint spaces_default_general_check check (not is_default or (kind = 'shared' and name = 'general' and visibility = 'open' and not archived))`,
      `create unique index if not exists spaces_default on spaces (org_id) where is_default`,
      `update spaces set visibility = 'open', is_default = true where id = (
         select id from spaces where kind = 'shared' and name = 'general' and not archived order by created_at, id limit 1)`,
      `delete from invites where direct`,
      `alter table invites drop column if exists direct`,
      `insert into invite_spaces (token, space_id, position) select token, space_id, 0 from invites where space_id is not null on conflict do nothing`,
      `update invites set space_id = null`,
      `update schema_migrations set id = id || ':org-default' where id ~ '^backfill:[^:]+$'`,
    ],
    async finish(tx) {
      const now = new Date().toISOString();
      // Read deployment settings at migration time, including the outgoing flat host.
      await tx.query("insert into orgs (id, name, created_at, issuer) values ('org-default', $1, $2, $3)", [
        process.env.HARBOR_NAME || 'Rowboat Spaces', now, process.env.AUTH_ISSUER || null,
      ]);
      const host = process.env.APEX_DOMAIN || process.env.HARBOR_ADDRESS;
      if (host) await tx.query("insert into org_domains (domain, org_id) values ($1, 'org-default')", [host.toLowerCase()]);
      await tx.query(`insert into spaces (org_id, id, name, created_at, kind, visibility, is_default)
        select 'org-default', $1, 'general', $2, 'shared', 'open', true
        where not exists (select 1 from spaces where org_id = 'org-default' and is_default)`, [ulid(), now]);
    },
  },
  {
    // The space calendar (2026-11-28, "channel calendar" in rowboat): one row
    // per entry, the entry itself in `data`. The columns beside it are what a
    // range read filters on before occurrences are computed: where the entry
    // starts and ends as stored, whether it repeats and until when. They are
    // dates or UTC instants as text, compared bytewise so a date sorts before
    // every instant on it. An entry's card keeps the entry as posted on its
    // message row, as an approval's card does.
    id: '068-calendar-entries',
    statements: [
      `create table if not exists calendar_entries (
        space_id text not null,
        id text not null,
        starts text collate "C" not null,
        ends text collate "C" not null,
        repeats boolean not null default false,
        repeats_until text collate "C",
        deleted boolean not null default false,
        data jsonb not null,
        primary key (space_id, id),
        constraint calendar_entries_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index if not exists calendar_entries_range on calendar_entries (space_id, starts) where not deleted`,
      `alter table messages add column if not exists calendar_entry jsonb`,
    ],
  },
  {
    // Space connections (spec §8 Space connections, 2026-11-28): an app an
    // admin connected to a space, and the events it sent. `sealed_key` is the
    // connection's gateway key for the model that words its posts, sealed
    // like a platform credential. An event keeps its payload only until it is
    // decided, then what it was about. Both cascade from the space.
    id: '069-space-connections',
    statements: [
      `create table space_connections (
        id text primary key,
        space_id text not null,
        member_id text not null,
        app_slug text not null,
        app_name text not null,
        app_logo text,
        name text not null,
        status text not null check (status in ('pending','active','failed')),
        problem text,
        account_id text,
        triggers jsonb not null default '[]',
        filter boolean not null default true,
        paused boolean not null default false,
        customer text not null,
        sealed_key text,
        created_by text not null,
        created_at text not null,
        constraint space_connections_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index space_connections_space on space_connections (space_id)`,
      `create table space_connection_events (
        connection_id text not null,
        space_id text not null,
        event_id text not null,
        trigger_slug text not null,
        received_at text not null,
        outcome text not null check (outcome in ('pending','posted','skipped','failed')),
        score double precision,
        title text,
        url text,
        subject text,
        message_id text,
        root_message_id text,
        payload jsonb,
        attempts integer not null default 0,
        primary key (connection_id, event_id),
        constraint space_connection_events_connection_fk foreign key (connection_id) references space_connections(id) on delete cascade,
        constraint space_connection_events_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index space_connection_events_recent on space_connection_events (connection_id, received_at desc)`,
      `create index space_connection_events_pending on space_connection_events (received_at) where outcome = 'pending'`,
    ],
  },
  {
    // A space connection's tools (spec §8 Space connections, tools,
    // 2026-12-01): whether the space's members may use the connected app, and
    // each use. A call keeps who and which action; a write also keeps its
    // result until the agent that asked has had time to read it.
    id: '070-connection-tools',
    statements: [
      `alter table space_connections add column agent_access text not null default 'off' check (agent_access in ('off','read','write'))`,
      `create table space_connection_calls (
        id text primary key,
        connection_id text not null,
        space_id text not null,
        tool text not null,
        tool_name text,
        read_only boolean not null,
        called_by text not null,
        asked_by text,
        decided_by text,
        approval_id text,
        status text not null check (status in ('done','pending','denied')),
        successful boolean,
        result jsonb,
        at text not null,
        constraint space_connection_calls_connection_fk foreign key (connection_id) references space_connections(id) on delete cascade,
        constraint space_connection_calls_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index space_connection_calls_recent on space_connection_calls (connection_id, at desc)`,
      `create unique index space_connection_calls_approval on space_connection_calls (approval_id) where approval_id is not null`,
    ],
  },
  {
    // The space agent (spec §8 The space agent, 2026-12-02): which member a
    // space's own agent is, and the turns Harbor runs for it. A turn is the
    // agent loop's append-only event list (@rowboat/agent-runtime), one row
    // per event in order; a thread's next turn reads the one before it, which
    // is how the agent remembers a conversation. The agent's own working
    // record, never part of the space's log, and gone with the space.
    id: '071-space-agent',
    statements: [
      `alter table spaces add column agent_id text`,
      `create table space_agent_turns (
        org_id text not null,
        space_id text not null,
        turn_id text not null,
        seq integer not null,
        event jsonb not null,
        primary key (org_id, turn_id, seq),
        constraint space_agent_turns_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
    ],
  },
  {
    // Tasks (2026-12-01, "pods, org charts and tasks" in rowboat): one row per
    // task, the task itself in `data`. The columns beside it are what the
    // reads filter on: a space's tasks by status and assignee, a member's own
    // across spaces, and the tasks that name one as their parent, which may
    // sit in another space. A task's card keeps the task as posted on its
    // message row, as a calendar entry's card does.
    id: '072-tasks',
    statements: [
      `create table if not exists tasks (
        space_id text not null,
        id text not null,
        status text not null,
        assignee text,
        reviewer text,
        parent_space text,
        parent_id text,
        data jsonb not null,
        primary key (space_id, id),
        constraint tasks_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index if not exists tasks_assignee on tasks (assignee) where assignee is not null and status not in ('done', 'cancelled')`,
      `create index if not exists tasks_reviewer on tasks (reviewer) where reviewer is not null and status = 'in_review'`,
      `create index if not exists tasks_parent on tasks (parent_space, parent_id) where parent_id is not null`,
      `alter table messages add column if not exists task jsonb`,
    ],
  },
  {
    // Autonomous spaces (2026-12-02, "autonomous channels" in rowboat): a
    // space its DRI, an agent, runs. Two columns on the space: whether it is
    // autonomous, and its DRI, which is empty while the space has none (the
    // DRI left). The charter is a file in the space, CHARTER.md, so nothing
    // is stored for it. This replaced an org chart of pods and positions
    // built the day before and never released.
    id: '073-autonomous-spaces',
    statements: [
      `alter table spaces add column if not exists autonomous boolean not null default false`,
      `alter table spaces add column if not exists dri text`,
      `alter table spaces add constraint spaces_autonomous_shared_check check (not autonomous or kind = 'shared')`,
    ],
  },
  {
    // The org chart (2026-12-01, "pods, org charts and tasks" in rowboat),
    // as one tree of positions with named teams (2026-12-02, Arjun: "a team
    // is a named collection of positions … not every position is part of a
    // named team"). Unreleased: it was pods for part of the day, and this
    // entry replaced that one before any deployment ran it.
    //
    // A position is org-scoped and keyed by its own id; whom it reports to
    // is a column, set null when that position is deleted (the chart moves
    // its reports up first, so this is a backstop). Its holder is a column
    // for the reads by member. A team is a name on one position, its head
    // (unique, and gone with it), and points at its channel, which deletes
    // it with the space: its positions then fall to the next team up. A
    // position's channel is worked out from the teams, never stored, so the
    // org's default space can change under it. A task records the position
    // it follows, and a proposal's card keeps the proposal as posted on its
    // message row, as a task's card does.
    id: '074-org-chart',
    statements: [
      `create table if not exists positions (
        id text primary key,
        org_id text not null,
        reports_to text,
        holder text,
        data jsonb not null,
        constraint positions_reports_to_fk foreign key (reports_to) references positions(id) on delete set null
      )`,
      `create index if not exists positions_org on positions (org_id)`,
      `create index if not exists positions_reports_to on positions (reports_to) where reports_to is not null`,
      `create index if not exists positions_holder on positions (org_id, holder) where holder is not null`,
      `create table if not exists teams (
        id text primary key,
        head_id text not null,
        space_id text not null,
        data jsonb not null,
        constraint teams_head_fk foreign key (head_id) references positions(id) on delete cascade,
        constraint teams_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create unique index if not exists teams_head on teams (head_id)`,
      `create index if not exists teams_space on teams (space_id)`,
      `create table if not exists chart_proposals (
        space_id text not null,
        id text not null,
        data jsonb not null,
        primary key (space_id, id),
        constraint chart_proposals_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `alter table tasks add column if not exists position text`,
      `create index if not exists tasks_position on tasks (space_id, position) where position is not null`,
      `alter table messages add column if not exists chart_proposal jsonb`,
    ],
  },
  {
    // Follow and notify (2026-12-07, "follow and notify" in rowboat): a thread
    // a member unfollowed is out of their world. `following` stays the bell;
    // `unfollowed` rides the same row, so the follow and the bell change in one
    // write and an unfollowed thread is never also belled (the core keeps it so).
    id: '075-thread-unfollowed',
    statements: [
      `alter table thread_read_marks add column if not exists unfollowed boolean not null default false`,
      `create index if not exists thread_read_marks_unfollowed on thread_read_marks (member_id, space_id) where unfollowed`,
    ],
  },
  {
    // Whether a connection's writes wait on a person's OK (spec §8 Space
    // connections, 2026-12-07): true, as every connection behaved before.
    id: '076-connection-ask-before-changes',
    statements: [`alter table space_connections add column ask_before_changes boolean not null default true`],
  },
  {
    // The space's browser asking someone to sign in (2026-12-07): the card's
    // static facts ride the message row, as a chart proposal's do.
    id: '077-message-browser-login',
    statements: [`alter table messages add column if not exists browser_login jsonb`],
  },
  {
    // The space agent's wake-ups (2026-12-05, "space agent schedule" in
    // rowboat; rebuilt 2026-12-07 on the job rules of the old web app,
    // apps/rowboat PR #199, Ramnique: "the underlying machinery should have
    // the reliability of apps/rowboat"). Two tables, as there: the rule, one
    // row per calendar entry that wakes its space's agent, with the next
    // start it is owed, indexed so a tick reads only what is due; and the
    // run, one row per start that came due, which is what is carried out,
    // retried and shown. A run is unique per entry and start, so a start is
    // never run twice however many workers see it.
    id: '078-space-agent-wake-ups',
    statements: [
      `create table if not exists space_agent_wake_ups (
        org_id text not null,
        space_id text not null,
        entry_id text not null,
        next_run_at text,
        updated_at text not null,
        primary key (space_id, entry_id),
        constraint space_agent_wake_ups_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index if not exists space_agent_wake_ups_due on space_agent_wake_ups (org_id, next_run_at) where next_run_at is not null`,
      `create table if not exists space_agent_wake_runs (
        id text primary key,
        org_id text not null,
        space_id text not null,
        entry_id text not null,
        scheduled_for text not null,
        status text not null check (status in ('pending','running','completed','failed','cancelled')),
        attempts integer not null default 0,
        not_before text not null,
        worker_id text,
        locked_at text,
        turn_id text,
        error text,
        created_at text not null,
        updated_at text not null,
        unique (space_id, entry_id, scheduled_for),
        constraint space_agent_wake_runs_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index if not exists space_agent_wake_runs_open on space_agent_wake_runs (org_id, not_before) where status in ('pending','running')`,
    ],
  },
  {
    id: '079-org-slack-imports',
    statements: [
      `create table if not exists slack_import_jobs (id text primary key, owner_id text not null, dedupe_key text not null, job jsonb not null, payload jsonb)`,
      `create table if not exists slack_import_sources (owner_id text not null, workspace text not null, channel_id text not null, space_id text not null references spaces(id) on delete cascade, primary key(owner_id, workspace, channel_id))`,
      `create table if not exists slack_profile_links (space_id text not null references spaces(id) on delete cascade, workspace text not null, user_id text not null, member_id text not null, primary key(space_id,workspace,user_id))`,
      `alter table slack_import_jobs add column org_id text not null default 'org-default'`,
      `alter table slack_import_jobs add foreign key (org_id,owner_id) references members(org_id,id) on delete cascade`,
      `alter table slack_import_sources add column org_id text not null default 'org-default'`,
      `alter table slack_import_sources add foreign key (org_id,owner_id) references members(org_id,id) on delete cascade`,
      `alter table slack_profile_links add column org_id text not null default 'org-default'`,
      `alter table slack_profile_links add foreign key (org_id,member_id) references members(org_id,id) on delete cascade`,
      `alter table slack_import_jobs drop constraint if exists slack_import_jobs_dedupe_key_key`,
      `create unique index slack_import_jobs_org_key on slack_import_jobs(org_id,dedupe_key)`,
      `create index if not exists slack_import_jobs_owner on slack_import_jobs(org_id,owner_id)`,
      `alter table slack_import_sources drop constraint slack_import_sources_pkey`,
      `alter table slack_import_sources add primary key(org_id,owner_id,workspace,channel_id)`,
    ],
  },
  {
    id: '080-verified-profile-email',
    statements: [`create table verified_profile_emails (
      org_id text not null, member_id text not null, email text, issued_at bigint not null,
      primary key (org_id, member_id), foreign key (org_id, member_id) references members(org_id,id) on delete cascade
    )`],
  },
  {
    id: '081-slack-email-links',
    statements: [
      `create table slack_email_links (
        org_id text not null, space_id text not null references spaces(id) on delete cascade,
        workspace text not null, user_id text not null, approved_by text not null,
        email_hash text, notify_on_match boolean not null, notice_id text unique, primary key(space_id,workspace,user_id),
        foreign key(org_id,approved_by) references members(org_id,id) on delete cascade
      )`,
      `create index slack_email_links_pending on slack_email_links(org_id,email_hash) where email_hash is not null`,
    ],
  },
  {
    id: '082-slack-suggestion-review',
    statements: [
      'alter table verified_profile_emails rename to profile_emails',
      'alter table profile_emails drop column issued_at',
      `alter table slack_import_sources add column member_ids jsonb not null default '[]'`,
      `update slack_import_sources s set member_ids=coalesce((
        select c->'source'->'memberIds' from slack_import_jobs j,
          lateral jsonb_array_elements(j.job->'channels') c
        where j.org_id=s.org_id and j.owner_id=s.owner_id and c->>'spaceId'=s.space_id and c->>'status'='imported'
        order by j.job->>'updatedAt' desc limit 1), '[]'::jsonb)`,
      'alter table slack_email_links rename to slack_suggestions',
      `alter table slack_suggestions drop column approved_by, drop column notify_on_match, drop column notice_id,
        add column name text, add column deactivated boolean, add column dismissed_match jsonb`,
    ],
  },
  {
    // Replicas workspace identity (2026-12-10): a workspace's token names the
    // workspace, and Harbor finds the agent whose connector made it by the
    // workspaceId in that connector's thread records. Indexed so each request
    // a workspace makes is one lookup, not a scan of every thread record.
    id: '083-connection-thread-workspace',
    statements: [
      `create index if not exists agent_connection_threads_workspace on agent_connection_threads (org_id, (data->>'workspaceId')) where data ? 'workspaceId'`,
    ],
  },
  {
    // The org's search (2026-12-10) scopes every query to the caller's
    // memberships, and the only index on memberships led with space_id, so
    // finding one member's spaces scanned the table. listSpacesFor gains too.
    id: '084-memberships-by-member',
    statements: [`create index if not exists memberships_member on memberships (member_id, space_id)`],
  },
  {
    // Threads in search (2026-12-11): a session is found by its title, which
    // lives on its root message. An expression index, not a generated column,
    // so the messages table is not rewritten to add it.
    id: '085-session-title-search',
    statements: [
      `create index if not exists messages_session_search on messages using gin (to_tsvector('simple', session_title)) where session_title is not null`,
    ],
  },
  {
    // Files view's "Last edited by" (2026-12-17): the listing looks up each
    // file's head change-set by (asset, version), and the only index on
    // change_sets led with the stream offset, so every row scanned the log.
    id: '086-change-sets-by-asset-version',
    statements: [`create index if not exists change_sets_asset_version on change_sets (space_id, asset_id, result_version)`],
  },
  {
    // Guests (spec §4 Guests, built 2026-12-10): the flag on a member, and on
    // the invite that makes one. An admin is never a guest and an agent is
    // never one; the checks keep a stray write from making either.
    id: '087-guests',
    statements: [
      `alter table members add column guest boolean not null default false`,
      `alter table members add constraint members_guest_check check (not guest or (kind = 'human' and role = 'member'))`,
      `alter table invites add column guest boolean not null default false`,
    ],  },
  {
    // Spaces that report to spaces (2026-12-18, "channel agents joining other
    // channels" in rowboat): the space a space reports to, the agent in it
    // picked to hear its reports, and on a membership the space a visitor is
    // the agent of. Harbor clears a report and ends its visits before the
    // space reported to is deleted (core/reporting.ts), so each space's log
    // says so; the foreign keys are what holds if a delete ever skips that.
    id: '088-reports-to',
    statements: [
      `alter table spaces add column reports_to text references spaces(id) on delete set null`,
      `alter table spaces add column reports_to_agent text`,
      `create index spaces_reports_to on spaces (org_id, reports_to) where reports_to is not null`,
      `alter table memberships add column visiting_from text references spaces(id) on delete cascade`,
    ],
  },
  {
    // Who may ask a space's own agent in a space that is not its own (2026-12-19, Space.agentHomeOnly).
    id: '089-space-agent-home-only',
    statements: [`alter table spaces add column agent_home_only boolean not null default false`],
  },
  {
    // The org's own OpenRouter key (2026-12-20, OrgModelKey): one row per org while a key is set, the key sealed (sealing.ts).
    id: '090-org-model-key',
    statements: [
      `create table org_model_keys (
        org_id text primary key,
        provider text not null check (provider in ('openrouter')),
        sealed text not null,
        hint text not null,
        model text not null,
        set_by text not null,
        set_at text not null
      )`,
    ],
  },
  {
    // Link cards on reads (2026-12-20): the cards Harbor fetched for a
    // message's links once it was posted, one row per link that has one.
    // Kept apart from the message so the log stays as written; persisted, not
    // the process cache, so a message read after a deploy or a day later still
    // carries its card. Cascades from its space like every space-keyed table.
    id: '091-message-link-previews',
    statements: [
      `create table message_link_previews (
        space_id text not null,
        message_id text not null,
        url text not null,
        preview jsonb not null,
        fetched_at text not null,
        primary key (space_id, message_id, url),
        constraint message_link_previews_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
    ],
  },
  {
    // An agent's signal (2026-12-17, Muse as an agent): the public address it
    // checks for work. The token is kept as it is, unlike a key's hash: its
    // owner copies the address again from the agent's page, and all it opens
    // is whether work waits and since when. Replacing it is the remedy for a leak.
    id: '092-agent-signals',
    statements: [
      `create table agent_signals (
        org_id text not null,
        agent_id text not null,
        token text not null unique,
        created_at text not null,
        polled_at text,
        tested_at text,
        test_answered_at text,
        primary key (org_id, agent_id)
      )`,
    ],
  },
  {
    // Pinned files (2026-12-21, the Files redesign): a property of the file
    // like its path, so it rides on the asset row and a delete and restore
    // keep it. Who pinned it is an attribution, as everywhere.
    id: '093-asset-pins',
    statements: [`alter table assets add column pinned_at text, add column pinned_by jsonb`],
  },
  {
    // A Mail connection's address (2026-12-10, spec §8 The space's email address).
    id: '094-connection-address',
    statements: [`alter table space_connections add column address text`],
  },
  {
    // Slack channels (spec §8 Slack channels, 2026-12-10): Rowboat's own Slack app. Its id keeps the number it had
    // on its branch, which a test deployment may have applied before main's 083–094 merged: ids are names, so
    // renaming it would run it again there, and order is the array's. A member's
    // identity is its own table, never columns on members, which are read everywhere while the
    // token must never be. A Slack user belongs to one member of an org. A mirror is one space and
    // one channel across the deployment: Slack sends every channel's events to one address, which finds the org here.
    id: '083-slack-channels',
    statements: [
      `create table slack_installs (
        org_id text not null, team_id text not null, team_name text not null, domain text not null,
        bot_user_id text not null, sealed_bot_token text not null,
        status text not null check (status in ('active','broken')),
        installed_by text not null, installed_at text not null,
        primary key (org_id, team_id)
      )`,
      `create table slack_identities (
        org_id text not null, member_id text not null, team_id text not null, team_name text not null, domain text not null,
        user_id text not null, name text not null, image text, sealed_token text not null,
        status text not null check (status in ('active','broken')), connected_at text not null,
        primary key (org_id, member_id, team_id),
        unique (org_id, team_id, user_id),
        foreign key (org_id, member_id) references members(org_id, id) on delete cascade
      )`,
      `create table slack_mirrors (
        space_id text primary key references spaces(id) on delete cascade,
        org_id text not null, team_id text not null, channel_id text not null, channel_name text not null, shared boolean not null,
        member_id text not null, status text not null check (status in ('active','failed')), problem text,
        created_by text not null, created_at text not null,
        unique (team_id, channel_id)
      )`,
      // Each mirrored message's Slack counterpart, both ways (Ramnique: "store the source of truth, both for the
      // incoming messages and for the messages we sent out"): what links it, matches threads, and recognises an echo.
      `create table slack_mirror_messages (
        space_id text not null references spaces(id) on delete cascade,
        message_id text not null, root_id text, direction text not null check (direction in ('in','out')),
        team_id text not null, domain text not null, channel_id text not null, ts text not null, thread_ts text, permalink text,
        primary key (space_id, message_id), unique (space_id, ts)
      )`,
      `create index slack_mirror_messages_thread on slack_mirror_messages (space_id, thread_ts) where thread_ts is not null`,
      `create index slack_mirror_messages_root on slack_mirror_messages (space_id, root_id) where root_id is not null`,
      // via_bot: the author's own token could not post there (they are not in the channel), so the bot sends it.
      `create table slack_outbox (
        space_id text not null references spaces(id) on delete cascade,
        message_id text not null, queued_at text not null, attempts integer not null default 0, next_at text not null,
        via_bot boolean not null default false,
        primary key (space_id, message_id)
      )`,
      `create index slack_outbox_due on slack_outbox (next_at)`,
      // Slack's events, taken and answered at once, then posted by the worker (Ramnique's review: Slack waits three seconds).
      `create table slack_inbox (
        seq bigserial, org_id text not null, event_id text not null, received_at text not null, envelope jsonb not null, attempts integer not null default 0,
        primary key (org_id, event_id)
      )`,
    ],
  },
  {
    // A session's kind (2026-12-24, "my sessions" in rowboat): a huddle's thread says so on its mark
    // instead of in its title. The huddles already there are the sessions titled "Huddle with …".
    id: '095-session-kind',
    statements: [
      `alter table messages add column session_kind text`,
      `update messages set session_kind = 'huddle' where session_title like 'Huddle with %'`,
    ],
  },
  {
    // The space agents' check-ins (2026-12-24, "Home" in rowboat; connectors/space-agent/check-ins.ts). `agent_proactive`
    // is the switch (Space.agentProactive): whether a space's own agent looks in after something is said, off until an
    // admin turns it on. The table has one row per space whose agent has something new to look at, or has looked
    // before. `due_at` is when it looks next, null when nothing new has been said since it last did; `since_offset`
    // is how far it has read; `locked_at` is set while a check runs, so a space never has two.
    id: '096-space-agent-check-ins',
    statements: [
      `alter table spaces add column agent_proactive boolean not null default false`,
      `create table space_agent_check_ins (
        org_id text not null,
        space_id text primary key,
        due_at text,
        since_offset bigint not null,
        locked_at text,
        updated_at text not null,
        constraint space_agent_check_ins_space_fk foreign key (space_id) references spaces(id) on delete cascade
      )`,
      `create index space_agent_check_ins_due on space_agent_check_ins (org_id, due_at) where due_at is not null`,
    ],
  },
  {
    // A person's switch for their own agent on the server (2026-12-24, spec
    // §8 Your Rowboat on the server): whether it answers a message that
    // mentions them. A column like `guest`, off for everyone, and never an
    // agent's: an agent member is mentioned to invoke it, not answered for.
    id: '097-own-agent-answers-mentions',
    statements: [
      `alter table members add column answers_mentions boolean not null default false`,
      `alter table members add constraint members_answers_mentions_check check (not answers_mentions or kind = 'human')`,
    ],
  },
  {
    // Home (2026-12-24, spec §8 Your Rowboat on the server; connectors/own-agent/looks.ts). `home` is a person's
    // switch (Member.home), off for everyone. The table has one row per person whose agent has something new to look
    // at across their spaces, or has looked before: `due_at` is when it looks next, null when nothing new has been
    // said since it last did; `since_at` is the time it has read up to; `locked_at` is set while a look runs, so a
    // person never has two. Keyed by member, so it carries the org and no space.
    id: '098-own-agent-home',
    statements: [
      `alter table members add column home boolean not null default false`,
      `alter table members add constraint members_home_check check (not home or kind = 'human')`,
      `create table own_agent_looks (
        org_id text not null,
        member_id text not null,
        due_at text,
        since_at text not null,
        locked_at text,
        updated_at text not null,
        primary key (org_id, member_id)
      )`,
      `create index own_agent_looks_due on own_agent_looks (org_id, due_at) where due_at is not null`,
    ],
  },
  {
    // The look is its own switch (2026-12-25, spec §8 Your Rowboat on the server): `home` now turns a person's agent
    // on as a whole, and whether it looks at their spaces unasked is `proactive` (Member.proactive), off for everyone.
    // A look owed from before is taken and finds the switch off (OwnAgents.look).
    id: '099-own-agent-proactive',
    statements: [
      `alter table members add column proactive boolean not null default false`,
      `alter table members add constraint members_proactive_check check (not proactive or kind = 'human')`,
    ],
  },
  {
    // Answering mentions needs the agent on (2026-12-25): `answers_mentions` is on only while `home` is, which
    // setOwnAgent keeps from here on. A person who turned it on before the one switch has it off until they turn
    // their Rowboat on, so nothing answers for them behind a switch that reads off.
    id: '100-own-agent-answers-need-home',
    statements: [`update members set answers_mentions = false where answers_mentions and not home`],
  },
  {
    // A person's Home is its own space (2026-12-25, spec §8 Your Rowboat on the server; Arjun: keep both, Home
    // beside notes to self, so notes nothing reads stay possible). It has the shape of their notes to self, a
    // direct space of one, so it has that space's key: the one-per-key guard now leaves Homes out and a second
    // guard holds one Home per person. Nothing is moved: no deployment had 097's switch before this.
    id: '101-home-space',
    statements: [
      `alter table spaces add column home boolean not null default false`,
      `alter table spaces add constraint spaces_home_check check (not home or kind = 'direct')`,
      `drop index if exists spaces_direct_key`,
      `create unique index spaces_direct_key on spaces (org_id, direct_key) where kind = 'direct' and not home`,
      `create unique index spaces_home on spaces (org_id, direct_key) where kind = 'direct' and home`,
    ],
  },
];

/**
 * Apply the ladder. `upTo` (tests only) stops after the named entry, so a
 * migration test can seed rows in the shape the next entry expects.
 */
export async function migrate(db: SqlDb, opts: { upTo?: string } = {}): Promise<void> {
  await db.exec(
    'create table if not exists schema_migrations (id text primary key, applied_at text not null)',
  );
  for (const m of MIGRATIONS) {
    await db.withTransaction(async (tx) => {
      await tx.query('select pg_advisory_xact_lock(hashtext($1))', ['harbor-schema-migrations']);
      const done = await tx.query('select id from schema_migrations where id = $1', [m.id]);
      if (done.length > 0) return;
      for (const statement of m.statements) await tx.query(statement);
      await m.finish?.(tx);
      await tx.query('insert into schema_migrations (id, applied_at) values ($1, $2)', [
        m.id,
        new Date().toISOString(),
      ]);
    });
    if (m.id === opts.upTo) return;
  }
}
