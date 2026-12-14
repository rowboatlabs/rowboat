// The composer's mentions, "@Name" text → wire tokens. Pure text, tested in
// Node (mention-tokens.test.ts); the picker that fills `picked` is
// space-composer.tsx.
//
// No `#rowboat` from the phone (2026-12-12, desktop #1614's phone half): that
// token is the author's own Rowboat on their computer, and the desktop that
// posts it is the one that runs it, right after the post (renderer
// lib/spaces-rowboat.ts, behind LOCAL_RUNTIME). Harbor starts nothing for it,
// so from a phone it would reach no one and only stop the reply following up
// the thread's agent. The web app leaves it out for the same reason. A typed
// "@rowboat" now stays prose, or is the member of that name when picked.

import { mentionToken } from '@rowboat/spaces-protocol';

export interface MentionPick {
  label: string;
  /** A member id, or 'here'. */
  id: string;
}

/** The addresses that are not people: only @here on the phone. */
export const FIXED_MENTIONS: readonly MentionPick[] = [{ label: 'here', id: 'here' }];

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** "@Name" text → wire tokens, for the labels the composer knows about. */
export function tokenizeMentions(text: string, picked: ReadonlyMap<string, MentionPick>): string {
  // A 'rowboat' pick can come back from a draft saved before 2026-12-12; it stays prose.
  const labels = [...picked.keys()].filter((label) => picked.get(label)!.id !== 'rowboat').sort((a, b) => b.length - a.length);
  let out = text;
  for (const label of labels) {
    const pick = picked.get(label)!;
    const token = pick.id === 'here' ? mentionToken({ kind: 'here' }) : mentionToken({ kind: 'member', id: pick.id, label: pick.label });
    out = out.replace(new RegExp(`(^|[\\s([{])@${escapeRe(label)}(?![\\w])(?!\\]\\(#)`, 'g'), `$1${token}`);
  }
  // @here typed by hand still counts — it is deliberate. The lookahead skips
  // an "@here" that is already a token's label.
  out = out.replace(/(^|[\s([{])@here(?![\w])(?!\]\(#)/g, (_m, pre: string) => `${pre}${mentionToken({ kind: 'here' })}`);
  return out;
}
