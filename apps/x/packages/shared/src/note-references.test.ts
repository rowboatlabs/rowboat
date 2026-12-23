import { describe, expect, it } from 'vitest';
import {
  findLinkSnippets,
  findMentionSnippets,
  linkMentionIn,
  linkResolvesTo,
  mentionLink,
  mentionTerms,
} from './note-references.js';

const ada = { path: 'knowledge/People/Ada.md', title: 'Ada Lovelace', aliases: ['Countess', 'AL'] };

describe('linkResolvesTo', () => {
  const ctx = (existing: string[] = [], counts: Record<string, number> = { ada: 1 }) => ({
    exists: (p: string) => existing.includes(p),
    basenameCount: (n: string) => counts[n] ?? 0,
  });

  it('takes the exact path, in any case', () => {
    expect(linkResolvesTo('knowledge/People/Ada.md', ada, ctx())).toBe(true);
    expect(linkResolvesTo('knowledge/people/ada.md', ada, ctx())).toBe(true);
  });

  it('takes a bare name when it is the one note by that name and no note sits at the bare path', () => {
    expect(linkResolvesTo('knowledge/Ada.md', ada, ctx())).toBe(true);
    expect(linkResolvesTo('knowledge/Ada.md', ada, ctx(['knowledge/Ada.md']))).toBe(false);
    expect(linkResolvesTo('knowledge/Ada.md', ada, ctx([], { ada: 2 }))).toBe(false);
  });

  it('takes a bare alias, but not a folder path that only looks like one', () => {
    expect(linkResolvesTo('knowledge/countess.md', ada, ctx())).toBe(true);
    expect(linkResolvesTo('knowledge/Other/Countess.md', ada, ctx())).toBe(false);
    expect(linkResolvesTo('knowledge/Babbage.md', ada, ctx())).toBe(false);
  });
});

describe('mentionTerms', () => {
  it('lists title, file name and aliases once each, longest first, dropping short ones', () => {
    expect(mentionTerms(ada)).toEqual(['Ada Lovelace', 'Countess', 'Ada']);
    expect(mentionTerms({ path: 'knowledge/x.md', title: 'x', aliases: [] })).toEqual([]);
  });
});

describe('findLinkSnippets', () => {
  it('finds each resolving link with its line and a window to highlight, skipping frontmatter and fences', () => {
    const content = [
      '---',
      'related: "[[People/Ada]]"',
      '---',
      'We met [[People/Ada|Ada]] and [[Babbage]] today.',
      '```',
      '[[People/Ada]]',
      '```',
      '- ![[People/Ada]]',
    ].join('\n');
    const snippets = findLinkSnippets(content, (l) => l === 'knowledge/People/Ada.md');
    expect(snippets.map((s) => [s.line, s.col, s.match])).toEqual([
      [3, 7, '[[People/Ada|Ada]]'],
      [7, 2, '![[People/Ada]]'],
    ]);
    const [first] = snippets;
    expect(first!.text.slice(first!.start, first!.end)).toBe('[[People/Ada|Ada]]');
  });

  it('cuts a long line to a window around the link', () => {
    const line = `${'word '.repeat(60)}[[People/Ada]]${' more'.repeat(60)}`;
    const [s] = findLinkSnippets(line, () => true);
    expect(s!.text.startsWith('…')).toBe(true);
    expect(s!.text.endsWith('…')).toBe(true);
    expect(s!.text.length).toBeLessThan(220);
    expect(s!.text.slice(s!.start, s!.end)).toBe('[[People/Ada]]');
  });
});

describe('findMentionSnippets', () => {
  const terms = mentionTerms(ada);

  it('finds whole-word mentions in any case and keeps the spelling as written', () => {
    const snippets = findMentionSnippets('ada lovelace wrote notes. The countess, again: Ada.', terms);
    expect(snippets.map((s) => s.match)).toEqual(['ada lovelace', 'countess', 'Ada']);
  });

  it('prefers the longest name at a spot', () => {
    expect(findMentionSnippets('Ada Lovelace', terms).map((s) => s.match)).toEqual(['Ada Lovelace']);
  });

  it('skips words that only contain a name, and names inside links, code, URLs and tags', () => {
    const content = [
      'Adam and Canada and Adalbert.',
      '[[People/Ada]] and [[x|Ada]] and [Ada](https://ada.dev) and `Ada` and https://ada.example/Ada and <a title="Ada">',
      '```',
      'Ada in a fence',
      '```',
    ].join('\n');
    expect(findMentionSnippets(content, terms)).toEqual([]);
  });

  it('ignores frontmatter and works with unicode word edges', () => {
    const content = '---\ntitle: Ada Lovelace\n---\nÉcrit par Ada, pas Adaé.';
    expect(findMentionSnippets(content, terms).map((s) => [s.line, s.match])).toEqual([[3, 'Ada']]);
  });

  it('finds nothing for no terms', () => {
    expect(findMentionSnippets('Ada', [])).toEqual([]);
  });
});

describe('converting a mention', () => {
  it('links the file name as written bare, and anything else with the text as its label', () => {
    expect(mentionLink('knowledge/People/Ada.md', 'Ada')).toBe('[[People/Ada.md]]');
    expect(mentionLink('knowledge/People/Ada.md', 'ada')).toBe('[[People/Ada.md|ada]]');
    expect(mentionLink('knowledge/People/Ada.md', 'Countess')).toBe('[[People/Ada.md|Countess]]');
  });

  it('rewrites only that spot, and refuses when the text moved', () => {
    const content = 'x\nThe Countess and the Countess.\ny';
    const [, second] = findMentionSnippets(content, ['Countess']);
    expect(linkMentionIn(content, second!, ada.path)).toBe('x\nThe Countess and the [[People/Ada.md|Countess]].\ny');
    expect(linkMentionIn('x\nchanged line\ny', second!, ada.path)).toBeNull();
    expect(linkMentionIn('x', second!, ada.path)).toBeNull();
  });
});
