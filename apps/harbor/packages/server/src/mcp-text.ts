import type { Attribution, Message, SearchResults, Topic } from '@rowboat/spaces-protocol';

// The `text` answer of read_stream, read_thread and search_space (2026-12-15).
// The JSON answer is the object the apps render from: in a 100-message read
// only 22% of it was message text, the rest ids, flags, counts and import
// provenance. Agents read those reads as prose, so the text answer gives one
// line per message with who, when and what, plus the ids they need to go
// further (reply in a thread, react, read around a message).

const when = (iso: string) => `${iso.slice(0, 10)} ${iso.slice(11, 16)}`;

/**
 * Who wrote it, as a reader would say it. An imported message is the
 * importer's on record (2026-11-16) but was written by its Slack sender, so
 * the sender's name is the one that answers "who said this"; an agent acting
 * for its member says so.
 */
function who(author: Attribution, names: ReadonlyMap<string, string>): string {
  const name = author.slack?.name ?? names.get(author.memberId) ?? author.memberId;
  return author.actingMode === 'direct' ? name : `${name} (via ${author.agentName ?? 'agent'})`;
}

function reactions(m: Message): string {
  const all = [
    ...(m.author.slack?.reactions ?? []).map((r) => `:${r.name}: ${r.count}`),
    ...m.reactions.map((r) => `${r.emoji} ${r.memberIds.length}`),
  ];
  return all.length ? `  [${all.join(', ')}]` : '';
}

/** Continuation lines are indented so every message still starts a line of its own. */
const indent = (text: string) => text.replace(/\n/g, '\n    ');

function line(m: Message, names: ReadonlyMap<string, string>): string {
  const text = m.deletedAt ? '(deleted)' : indent(m.body);
  const where = m.threadRoot
    ? `reply in thread ${m.threadRoot}`
    : m.replyCount > 0 ? `thread, ${m.replyCount} ${m.replyCount === 1 ? 'reply' : 'replies'}` : '';
  return `[${m.offset}] ${when(m.postedAt)}  ${who(m.author, names)}: ${text}${reactions(m)}  (id ${m.id}${where ? `; ${where}` : ''})`;
}

const KEY = 'Each line: [offset] date time (UTC)  author: text  (message id; its thread). Read a thread with read_thread and its root id; read around a message with aroundOffset; pass format "json" for full objects.';

function paging(messages: Message[], truncated: boolean, truncatedAfter: boolean): string[] {
  return [
    truncated && messages.length ? `Older messages exist: page back with beforeOffset ${messages[0]!.offset}.` : '',
    truncatedAfter && messages.length ? `Newer messages exist: page forward with afterOffset ${messages.at(-1)!.offset}.` : '',
  ].filter(Boolean);
}

/** read_stream: the window oldest first, as the JSON answer orders it. */
export function streamText(messages: Message[], topics: Topic[], names: ReadonlyMap<string, string>, truncated: boolean, truncatedAfter: boolean): string {
  const titled = new Map(topics.map((t) => [t.rootMessageId, t.title]));
  return [
    `${messages.length} messages, oldest first. ${KEY}`,
    ...paging(messages, truncated, truncatedAfter),
    '',
    ...messages.map((m) => (titled.has(m.id) ? `Discussion "${titled.get(m.id)}":\n` : '') + line(m, names)),
  ].join('\n');
}

/** read_thread: the root, then its replies. */
export function threadText(root: Message, topic: Topic | null, messages: Message[], names: ReadonlyMap<string, string>, truncated: boolean, truncatedAfter: boolean): string {
  const replies = messages.filter((m) => m.id !== root.id);
  return [
    `${topic ? `Discussion "${topic.title}". ` : ''}A thread: its root and ${replies.length} ${replies.length === 1 ? 'reply' : 'replies'}, oldest first. ${KEY}`,
    ...paging(replies, truncated, truncatedAfter),
    '',
    line(root, names),
    ...replies.map((m) => line(m, names)),
  ].join('\n');
}

/** search_space: message hits with the space they are in, then discussions, threads and files. */
export function searchText(results: SearchResults, names: ReadonlyMap<string, string>, spaceNames: ReadonlyMap<string, string>): string {
  const space = (id: string) => `#${spaceNames.get(id) ?? id}`;
  const more = (k: keyof SearchResults['truncated']) => (results.truncated[k] ? ' (more exist: refine the query)' : '');
  const out = [
    `${results.messages.length} message hits${more('messages')}. Each line: date time (UTC)  #space  author: excerpt  (space id, offset, message id; its thread). Read the thread with read_thread, or around the hit with read_stream and aroundOffset.`,
    ...results.messages.map((h) =>
      `${when(h.postedAt)}  ${space(h.spaceId)}  ${who(h.author, names)}: ${indent(h.snippet)}  (space ${h.spaceId}, offset ${h.offset}, id ${h.messageId}${h.threadRootId !== h.messageId ? `; thread ${h.threadRootId}` : ''})`),
  ];
  if (results.topics.length) {
    out.push('', `Discussions${more('topics')}:`, ...results.topics.map(({ topic: t }) => `"${t.title}" in ${space(t.spaceId)}  (space ${t.spaceId}, thread ${t.rootMessageId}${t.archived ? ', archived' : ''})`));
  }
  if (results.threads.length) {
    out.push('', `Threads${more('threads')}:`, ...results.threads.map((t) =>
      `${when(t.at)}  ${space(t.spaceId)}  ${t.title ? `"${t.title}"` : indent(t.rootText ?? '(untitled)')}  (${t.matches} ${t.matches === 1 ? 'match' : 'matches'}, ${t.replyCount} ${t.replyCount === 1 ? 'reply' : 'replies'}; space ${t.spaceId}, thread ${t.threadRootId})`));
  }
  if (results.assets.length) {
    out.push('', `Files${more('assets')}:`, ...results.assets.map((a) =>
      `${a.path} in ${space(a.spaceId)}${a.snippet ? `: ${indent(a.snippet)}` : ''}  (space ${a.spaceId}, asset ${a.id}, read_asset to open)`));
  }
  return out.join('\n');
}
