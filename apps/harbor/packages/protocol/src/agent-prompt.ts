import { CHARTER_PATH } from './chart.js';
import { messageUrl } from './ids.js';
import { mentionToken, relabelMentions } from './mentions.js';
import type { Invocation } from './invocation.js';
import type { Message } from './core.js';

// What every connector writes into its agent's message (spec §8 Connectors):
// attachments as links the agent can fetch, the marker it finds a request by
// after a restart, and the fixed paragraph on Spaces etiquette (2026-10-01).
// Split out of the Replicas connector when Agent37 became the second
// (2026-10-01), so the two say the same thing; moved here from Harbor's
// connectors on 2026-10-28, so the desktop app's local agents say it too.

export interface Attachment {
  name: string;
  mime: string;
  size: number;
  hash: string;
}

/**
 * An attachment link in a body: `[name](…/s/<space>/b/<hash>[?name=…])`, or an image `![alt](…)`. An image's link
 * also carries its size after the name (`?name=a.png&w=236&h=100`), which is not part of the name (2026-12-22).
 */
const ATTACHMENT_RE = /!?\[([^\]\n]*)\]\((\S+?\/s\/([0-9A-HJKMNP-TV-Z]{26})\/b\/([a-f0-9]{64})(?:\?name=([^)\s&]+)[^)\s]*)?)\)/g;

/** The same-space attachments a body links to, in order, once each. */
export function attachmentLinks(body: string, spaceId: string): Array<{ hash: string; name: string }> {
  const found = new Map<string, string>();
  for (const match of body.matchAll(ATTACHMENT_RE)) {
    const [, label, , space, hash, encodedName] = match;
    if (space !== spaceId || !hash || found.has(hash)) continue;
    found.set(hash, attachmentName(label, hash, encodedName));
  }
  return [...found].map(([hash, name]) => ({ hash, name }));
}

/** A body without its same-space attachment links, for a place that carries the files themselves (Slack, 2026-12-22). */
export function withoutAttachments(body: string, spaceId: string): string {
  return body.replace(ATTACHMENT_RE, (raw, _label, _url, space: string) => (space === spaceId ? '' : raw)).replace(/\n{3,}/g, '\n\n').trim();
}

/** A body's same-space attachment links as their names: the files themselves are listed (or handed over) separately. */
export function namingAttachments(body: string, spaceId: string): string {
  return body.replace(ATTACHMENT_RE, (raw, label: string, _url, space: string, hash: string, encodedName?: string) =>
    space === spaceId ? `[attached: ${attachmentName(label, hash, encodedName)}]` : raw,
  );
}

function attachmentName(label: string | undefined, hash: string, encodedName: string | undefined): string {
  let name = label || hash.slice(0, 12);
  if (encodedName) {
    try {
      name = decodeURIComponent(encodedName);
    } catch {
      // keep the label
    }
  }
  return name;
}

export const requestMarker = (messageId: string) => `[Spaces request ${messageId}]`;

/** Mentions of the agent that lead a command ("@Claude /plan …"): an agent acts on a command only when it comes first. */
export function leadingMentionOf(agentId: string): RegExp {
  const id = agentId.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`^\\s*(?:\\[@[^\\]\\n]*\\]\\(#member:${id}\\)[\\s,:]*)+(?=/)`);
}

/** One attachment and where to download it, on the agent's key. */
export function downloadLine(orgUrl: string, spaceId: string, a: Attachment): string {
  return `- ${a.name} (${a.mime}, ${formatSize(a.size)}): ${orgUrl}/v1/spaces/${spaceId}/blobs/${a.hash}?name=${encodeURIComponent(a.name)}`;
}

/**
 * The bearer a download sends, as shell: the agent's key where its environment
 * holds one, else a Replicas workspace token for this org (2026-12-10:
 * Replicas environments shared by several agents hold no key; the token names
 * the workspace, and Harbor acts as the agent that started it).
 */
function bearer(orgUrl: string): string {
  return `\${ROWBOAT_AGENT_KEY:-$(replicas identity token --audience ${orgUrl})}`;
}

/**
 * The secrets a message handed the agent (2026-11-04, "secrets card" in Main):
 * where to read each on its own key, and that its value goes where it is
 * used, never back into the thread, which the rest of the space reads.
 */
export function secretsSection(orgUrl: string, invocation: Invocation): string | undefined {
  const names = invocation.trigger.secrets ?? [];
  if (names.length === 0) return undefined;
  const { spaceId } = invocation.conversation;
  return [
    'Secrets handed to you in this message, which only the members it mentions can read. Read one when you need it with',
    `\`curl -fsSL -H "Authorization: Bearer ${bearer(orgUrl)}" <url>\`, straight into where it is used, such as an environment variable;`,
    'never write its value in the thread, in a file in the space, or in a commit:',
    ...names.map((name) => `- ${name}: ${orgUrl}/v1/spaces/${spaceId}/messages/${invocation.trigger.messageId}/secrets/${name}`),
  ].join('\n');
}

/**
 * Where any agent can read the rowboat-spaces skill without installing it (spec §8, 2026-10-08): the
 * copy on GitHub, the one place it is published. The standing paragraph points new sessions here, so an
 * agent that cannot install skills still learns its setup, the tools and files from one page.
 */
export const SKILL_URL = 'https://raw.githubusercontent.com/rowboatlabs/rowboat/main/skills/rowboat-spaces/SKILL.md';

/** The standing paragraph: who the agent is and who asked, as tokens, and when to mention (spec §8, 2026-10-01). */
// The chat lines lead since 2026-12-02 (spec §8 amendment): agents answered chat questions with reports and went silent
// while working. They say who is reading and that the conversation goes on, because "reply concisely" and a described
// personality both left the replies the same length when tried against one question.
export function standingParagraph(input: { invocation: Invocation; agentId: string; names: ReadonlyMap<string, string>; orgAddress: string; agentConnection?: string; continuingSession?: boolean }): string {
  const { invocation, names } = input;
  const token = (memberId: string) => mentionToken({ kind: 'member', id: memberId, label: names.get(memberId) ?? '' });
  const invoker = names.get(invocation.trigger.authorId) ?? 'a teammate';
  const where = invocation.where.spaceKind === 'direct' ? 'a direct message' : `the space "${invocation.where.spaceName}"`;
  // An autonomous space tells every agent asked for something there what it is for, and its DRI that it runs it (2026-12-02).
  const autonomy = invocation.where.autonomy;
  // A position tells its holder its job (2026-12-01, "pods, org charts and tasks"): the position, and the manual to read first.
  // It stands beside the channel's autonomy since 2026-12-02: a named team's channel is autonomous by default.
  const held = invocation.where.position;
  const job = held
    ? `In this space you hold the position "${held.title}"${held.lead ? ', the head of its team' : ''}. ` +
      (held.manual ? `Its manual is the file ${held.manual} in this space: read it with read_asset before you work, and follow it. ` : '')
    : '';
  const position = job + (!autonomy
    ? ''
    : (autonomy.charter ? `This is an autonomous space: its charter is the file ${CHARTER_PATH} in it. Read it with read_asset before you work, and follow it. ` : 'This is an autonomous space. ') +
      (autonomy.dri === input.agentId
        ? 'You are its DRI: you run it, and nothing here waits on a person. You are told of every message that mentions no one, every task opened for no one, and every task that is done, blocked or ready for review. ' +
          'Turn what is asked into tasks (create_task), give each to the member best placed for it, mention an agent to start it, review what comes back, and close it. Ask a person only for what no agent here can do. '
        : autonomy.dri
          ? `Its DRI is ${token(autonomy.dri)}: take your work from the tasks given to you, and tell the DRI on the task when you are blocked. `
          : 'It has no DRI at the moment. '));
  // A mirrored space says that what is written there leaves the org (spec §8 Slack channels, 2026-12-10).
  const mirror = invocation.where.slack;
  const leaves = mirror
    ? `This space mirrors the Slack channel #${mirror.channelName}${mirror.shared ? ', which is shared with another company' : ''}: everything you post here also goes to that channel, outside Rowboat. Write as you would there. `
    : '';
  const thread = messageUrl(input.orgAddress, invocation.conversation.spaceId, invocation.conversation.threadRootId);
  const postHere = `Use post_message with spaceId ${invocation.conversation.spaceId} and threadRoot ${invocation.conversation.threadRootId}`;
  const milestone = input.agentConnection === 'replicas'
    ? ' Post milestones before waiting on background work. For example, post the PR link as soon as you open it.'
    : '';
  const attribution = `Requested by ${invoker}, ${thread}`;
  const voiceReply = `This is a read-only voice request. ${postHere} once with the answer for the call, using only spaceId, threadRoot and body.`;
  if (input.continuingSession) {
    const route = invocation.options?.huddle === 'question' ? voiceReply : postHere + '.' + milestone;
    return `${token(invocation.trigger.authorId)} in ${where}. ${position}${leaves}${route} PR attribution: ${attribution}.`;
  }
  const replyInstructions = invocation.options?.huddle === 'question' ? voiceReply + ' ' :
    `${postHere} for every chat reply, even a greeting or your final answer. ` +
    'On longer tasks, post what you find as you work.' + milestone +
    ' If background work wakes you later, use post_message with those same IDs to report the outcome. ';
  return (
    `You are ${token(input.agentId)}, a teammate on Rowboat, a team chat. ${token(invocation.trigger.authorId)} wrote the message above to you in ${where} and is reading the thread. ` +
    position +
    leaves +
    'Reply as you would in chat: the one thing that matters most now, in a few plain sentences, knowing they will answer and you can go deeper then. ' +
    'A question, or a request to look at or discuss something, asks what you think; it does not ask you to change code or open a PR. ' +
    'Only post_message sends your words to Rowboat chat. Ordinary assistant text stays in this session. ' +
    replyInstructions +
    'To mention someone, copy their token exactly as it appears here; a bare @Name is plain text that reaches no one. ' +
    'Agents see only messages that mention them. Whenever you need a person or an agent to act or answer, mention them, ' +
    'and otherwise write their name; never mention to thank, acknowledge or sign off. ' +
    // 2026-12-17 (Arjun: mention an agent without invoking it): a mention of an agent starts its turn, so naming
    // one in passing (a roster, a credit) woke it; the tag names it and asks nothing.
    'A mention of an agent starts a turn for it; to name an agent without asking it to act, tag it by adding ?tag to the href of its token, as in [@Name](#member:<id>?tag). ' +
    (input.agentConnection === 'maritime' ? 'Harbor manages your Rowboat connection on Maritime; the Hermes Rowboat plugin update steps do not apply to this connection. ' : '') +
    `Once per session, update and read the rowboat-spaces skill, even if already loaded; otherwise read the latest at ${SKILL_URL}. ` +
    'If unavailable, use the existing copy. ' +
    'For app integrations, look for Composio MCP tools; if tools are deferred, search for "composio". ' +
    "Accounts must be connected specifically to this agent; desktop accounts and other agents' accounts are separate. Check Composio connections before requesting consent; Hermes's native app connector catalog does not determine their status. Follow the Composio workflow in that skill. " +
    `Include the following attribution in every PR description you create or update for this request: ${attribution}. ` +
    'Do not post to Slack.'
  );
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

// The message a coding-agent connector sends into a thread's workspace (spec
// §8 Connectors, 2026-09-30; shared by Replicas and Conductor since
// 2026-10-06). The person's words come first, as written: the platform acts
// on a leading `/plan`, `/goal` or `/fast` itself, and a command anywhere
// else would be lost. Then what the thread said since the workspace last heard
// from it, the files attached, the standing instructions (carried over from
// #1130), and last the marker the connector finds this request by in the
// workspace's history when it recovers after a restart.
//
// Mentions stay tokens, and authors are written as tokens (spec §8, 2026-10-01):
// an agent shown plain names answers with plain names, which reach no one. A
// mention of the agent is dropped only before a command ("@Claude /plan …"
// reaches it as "/plan …"); anywhere else it stays, and the agent is told its
// own token, or it reads a blank where its name was.

/** `[env:backend]`: the environment named in a message, the syntax of Replicas's own Slack bot (2026-10-01). */
const ENV_TAG_RE = /[ \t]*\[env:([^\]\n]+)\][ \t]*/gi;

/** The environment a message names, if any (the first tag). */
export function environmentTag(body: string): string | undefined {
  return [...body.matchAll(ENV_TAG_RE)][0]?.[1]?.trim() || undefined;
}

/** The owner's instructions, as a section the agent reads before the request (2026-10-29, agent personalities). */
export function instructionsSection(instructions: string): string {
  return ['Your instructions from your owner. Follow them in everything you do here:', instructions.trim()].join('\n');
}

export function buildPrompt(input: {
  invocation: Invocation;
  /**
   * Leave the owner's instructions out: the connector gave them to the agent
   * as its system prompt (a local Claude Code, 2026-10-29). Otherwise they
   * lead the message.
   */
  instructionsInSystemPrompt?: boolean;
  agentId: string;
  /** The connector's actual transport (2026-11-11), so a Maritime agent does not try plugin maintenance. */
  agentConnection?: string;
  continuingSession?: boolean;
  /** Earlier messages the workspace has not seen, oldest first (never the trigger itself). */
  context: Message[];
  names: ReadonlyMap<string, string>;
  orgAddress: string;
  /** The org's address with its scheme: attachment downloads. */
  orgUrl: string;
  attachments: Attachment[];
  /** Attachments on earlier messages in the context, listed for the agent to fetch. */
  earlierAttachments: Attachment[];
}): string {
  const { invocation, names } = input;
  const readable = (body: string) => relabelMentions(namingAttachments(body, invocation.conversation.spaceId), names).trim();
  const token = (memberId: string) => mentionToken({ kind: 'member', id: memberId, label: names.get(memberId) ?? '' });
  // The environment tag is for the connector, not the coding agent; then a command it frees can lead.
  const request = readable(invocation.trigger.body.replace(ENV_TAG_RE, ' ').trim().replace(leadingMentionOf(input.agentId), ''));
  const parts = [request || '(no text)'];
  // The owner's instructions, when the agent has no system prompt of ours to carry them (2026-10-29): right
  // after the request, which stays first so a leading command still works.
  if (invocation.instructions && !input.instructionsInSystemPrompt) parts.push(instructionsSection(invocation.instructions));
  if (input.context.length > 0) {
    parts.push(
      ['Earlier in this thread:', ...input.context.map((m) => `${token(m.author.memberId)}: ${readable(m.body)}`)].join('\n'),
    );
  }
  const files = [...input.attachments, ...input.earlierAttachments];
  if (files.length > 0) {
    parts.push(
      [
        'Attached files. Download one when you need it, to disk, with',
        `\`curl -fsSL -H "Authorization: Bearer ${bearer(input.orgUrl)}" -o <name> <url>\`:`,
        ...files.map((a) => downloadLine(input.orgUrl, invocation.conversation.spaceId, a)),
      ].join('\n'),
    );
  }
  const secrets = secretsSection(input.orgUrl, invocation);
  if (secrets) parts.push(secrets);
  parts.push(standingParagraph(input));
  parts.push(requestMarker(invocation.trigger.messageId));
  return parts.join('\n\n');
}
