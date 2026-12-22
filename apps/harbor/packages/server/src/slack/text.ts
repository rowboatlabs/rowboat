import { mapMentionTokens } from '@rowboat/spaces-protocol';

// What a message says, between Rowboat's Markdown and Slack's mrkdwn (spec §8
// Slack channels, 2026-12-10). Only what both sides draw is carried over:
// bold, strike, links and code; anything else reads as it was written. Code is
// left exactly as it is on both sides.
//
// From Rowboat: a mention of someone who connected their identity in that
// Slack workspace becomes a Slack mention; anyone else, @here, and a space
// become plain text, so a post can never ping a whole customer channel.
// From Slack: every mention becomes plain text (the spec: what arrives from
// Slack addresses no one in Rowboat), and any Rowboat mention token a Slack
// user typed is flattened too.

/** Longest text sent in one Slack message: Slack truncates past 40,000 characters. */
const SLACK_TEXT_MAX = 39_000;
const CODE = /(```[\s\S]*?(?:```|$)|`[^`\n]*`)/g;

const escapeSlack = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const unescapeSlack = (text: string) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** Runs `fn` over the text outside code spans and blocks, leaving code as is. */
function outsideCode(text: string, fn: (part: string) => string, code: (part: string) => string = (part) => part): string {
  return text.split(CODE).map((part, i) => (i % 2 === 1 ? code(part) : fn(part))).join('');
}

/**
 * Rowboat Markdown → Slack mrkdwn. `slackUserOf` answers the Slack user a
 * member is in the mirror's workspace, if they connected one.
 */
export function toSlack(markdown: string, slackUserOf: (memberId: string) => string | undefined): string {
  const held: string[] = [];
  const hold = (value: string) => `\u0000${held.push(value) - 1}\u0000`;
  // Mentions first, so their brackets are not read as links.
  let text = mapMentionTokens(markdown, (ref) => {
    if (ref.kind === 'member') {
      const user = slackUserOf(ref.id);
      return user ? hold(`<@${user}>`) : `@${ref.label}`;
    }
    if (ref.kind === 'space') return `#${ref.label}`;
    return `@${ref.kind}`;
  });
  text = outsideCode(text, (part) => {
    // An image's `!` goes with it: Slack draws no Markdown images, so it is a link like any other (2026-12-22).
    let out = part.replace(/!?\[([^\]\n]+)\]\((https?:\/\/[^)\s]+)\)/g, (_m, label: string, url: string) =>
      hold(label === url ? `<${url}>` : `<${url}|${escapeSlack(label).replace(/\|/g, '/')}>`),
    );
    out = escapeSlack(out);
    out = out.replace(/^#{1,6}\s+(.+)$/gm, '*$1*');
    out = out.replace(/\*\*([^*\n]+)\*\*/g, '*$1*').replace(/__([^_\n]+)__/g, '*$1*');
    out = out.replace(/~~([^~\n]+)~~/g, '~$1~');
    return out;
  }, escapeSlack); // Slack wants &, < and > escaped everywhere, code included.
  text = text.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => held[Number(i)] ?? '');
  return text.length > SLACK_TEXT_MAX ? `${text.slice(0, SLACK_TEXT_MAX - 1)}…` : text;
}

/**
 * Slack mrkdwn → Rowboat Markdown, with every mention as plain text.
 * `nameOf` answers a Slack user's name when it is known.
 */
export function fromSlack(mrkdwn: string, nameOf: (userId: string) => string | undefined): string {
  const text = outsideCode(mrkdwn, (part) => {
    let out = part.replace(/<([^<>\n]+)>/g, (_m, inner: string) => {
      const [target, label] = inner.split('|', 2) as [string, string | undefined];
      if (target.startsWith('@')) return `@${label ?? nameOf(target.slice(1)) ?? 'someone'}`;
      if (target.startsWith('#')) return `#${label ?? 'channel'}`;
      if (target.startsWith('!')) {
        const special = target.slice(1).split('^')[0]!;
        return ['here', 'channel', 'everyone'].includes(special) ? `@${special}` : (label ?? '');
      }
      if (/^(https?:|mailto:)/.test(target)) return label && label !== target ? `[${unescapeSlack(label)}](${target})` : target;
      return label ?? target;
    });
    out = unescapeSlack(out);
    out = out.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1**$2**');
    out = out.replace(/(^|[\s(])~([^~\n]+)~(?=[\s).,!?:;]|$)/g, '$1~~$2~~');
    return out;
  }, unescapeSlack);
  // A Rowboat token typed in Slack is text from outside the org: it addresses no one.
  return mapMentionTokens(text, (ref) => (ref.kind === 'member' || ref.kind === 'space' ? ref.label : ref.kind)).trim();
}
