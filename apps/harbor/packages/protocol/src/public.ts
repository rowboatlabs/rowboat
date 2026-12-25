import { z } from 'zod';
import { MemberKind, PublicAccess, type Space } from './core.js';
import { MessageId, SpaceId, StreamOffset } from './ids.js';
import { MENTION_TOKEN_RE } from './mentions.js';

// Public spaces (2026-12-25, "public showcase" in rowboat): what someone who
// is not in the org is sent. These are their own shapes, not a Message with
// fields taken out, so a field added to Message or Member stays private
// until someone puts it here.

export const PUBLIC_MESSAGE_MAX = 4_000;

/** The switches as they are in force: posting needs reading, agents need posting and an agent, an archived space takes neither. */
export function publicAccessOf(space: Pick<Space, 'kind' | 'visibility' | 'archived' | 'agentId' | 'publicAccess'>): PublicAccess {
  const set = space.publicAccess;
  const read = space.kind === 'shared' && space.visibility === 'open' && set?.read === true;
  const post = read && set.post && !space.archived;
  return { read, post, agents: post && set.agents && space.agentId !== undefined };
}

export const PublicAuthor = z.object({
  name: z.string(),
  kind: MemberKind,
  /** Path of their picture on the org's host. */
  avatar: z.string().optional(),
  /** Not in the org: said wherever the name is, since visitors choose their own. */
  visitor: z.literal(true).optional(),
});
export type PublicAuthor = z.infer<typeof PublicAuthor>;

export const PublicMessage = z.object({
  id: MessageId,
  threadRoot: MessageId.optional(),
  author: PublicAuthor,
  /** Markdown, its mentions as plain names and its file links on the public face. Empty when deleted, or when `card` says what it was. */
  body: z.string(),
  postedAt: z.iso.datetime(),
  offset: StreamOffset,
  replyCount: z.number().int().nonnegative(),
  reactions: z.array(z.object({ emoji: z.string(), count: z.number().int().positive() })),
  edited: z.literal(true).optional(),
  deleted: z.literal(true).optional(),
  /** A card the public is not shown: it can say things about the org beyond this space. */
  card: z.enum(['approval', 'event', 'task', 'org chart', 'browser']).optional(),
});
export type PublicMessage = z.infer<typeof PublicMessage>;

export const PublicSpace = z.object({
  id: SpaceId,
  name: z.string(),
  orgName: z.string(),
  /** In force now. */
  access: PublicAccess,
  /** The agent a visitor may ask, when `access.agents`. */
  agentName: z.string().optional(),
});
export type PublicSpace = z.infer<typeof PublicSpace>;

export const PublicStream = z.object({ space: PublicSpace, messages: z.array(PublicMessage), hasMore: z.boolean() });
export type PublicStream = z.infer<typeof PublicStream>;

export const PublicThread = z.object({ space: PublicSpace, root: PublicMessage, messages: z.array(PublicMessage), hasMore: z.boolean() });
export type PublicThread = z.infer<typeof PublicThread>;

export const NewPublicMessage = z.object({
  body: z.string().trim().min(1).max(PUBLIC_MESSAGE_MAX),
  threadRoot: MessageId.optional(),
  /** Ask the space's agent to answer. */
  askAgent: z.boolean().optional(),
});
export type NewPublicMessage = z.infer<typeof NewPublicMessage>;

/**
 * Mention tokens as plain names, in code regions too, and repeated until none
 * is left, since taking one out can join the text around it into another. A
 * space's name is left out: the reader may not know that space exists. Used
 * both ways: on what the public reads, and on what a visitor posts, so a
 * visitor addresses no one.
 */
export function withoutMentions(body: string): string {
  for (let text = body; ; ) {
    const next = text.replace(MENTION_TOKEN_RE, (_raw, label?: string, id?: string, here?: string, rowboat?: string) =>
      id !== undefined ? `@${label}` : (here ?? rowboat) !== undefined ? `@${here ?? rowboat}` : '#space');
    if (next === text) return text;
    text = next;
  }
}

/** The link an admin shares: the org's host sends it to the web app's public page. */
export function publicSpaceUrl(orgAddress: string, spaceId: string): string {
  return `https://${orgAddress}/p/${spaceId}`;
}
