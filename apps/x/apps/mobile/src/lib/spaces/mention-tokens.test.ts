import { describe, expect, it } from 'vitest';

import { FIXED_MENTIONS, tokenizeMentions, type MentionPick } from './mention-tokens';

// 2026-12-12 (desktop #1614's phone half): the phone has no Rowboat of its
// own, so it never writes the `#rowboat` token.

const picks = (...p: MentionPick[]) => new Map(p.map((x) => [x.label, x]));

describe('tokenizeMentions', () => {
  it('turns picked people and @here into tokens', () => {
    expect(tokenizeMentions('@Ana and @here', picks({ label: 'Ana', id: 'mem_ana' }))).toBe('[@Ana](#member:mem_ana) and [@here](#here)');
  });

  it('leaves a typed @rowboat as prose', () => {
    expect(tokenizeMentions('@rowboat summarize this', picks())).toBe('@rowboat summarize this');
    expect(tokenizeMentions('ask @rowboat-local', picks())).toBe('ask @rowboat-local');
  });

  it('leaves a rowboat pick from an old saved draft as prose', () => {
    expect(tokenizeMentions('@rowboat hi', picks({ label: 'rowboat', id: 'rowboat' }))).toBe('@rowboat hi');
  });

  it('makes a picked member called rowboat that member', () => {
    expect(tokenizeMentions('@rowboat hi', picks({ label: 'rowboat', id: 'mem_rb' }))).toBe('[@rowboat](#member:mem_rb) hi');
  });

  it('keeps a token already in the body', () => {
    expect(tokenizeMentions('[@rowboat](#rowboat) and [@here](#here)', picks())).toBe('[@rowboat](#rowboat) and [@here](#here)');
  });

  it('offers only @here besides people', () => {
    expect(FIXED_MENTIONS.map((f) => f.id)).toEqual(['here']);
  });
});
