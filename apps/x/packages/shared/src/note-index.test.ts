import { describe, expect, it } from 'vitest';
import { isIndexedNote, parseNote, wikiTargetPath } from './note-index.js';

const P = 'knowledge/Projects/Alpha.md';

describe('wikiTargetPath', () => {
  it.each([
    ['Ada', 'knowledge/Ada.md'],
    ['People/Ada', 'knowledge/People/Ada.md'],
    ['People/Ada.md', 'knowledge/People/Ada.md'],
    ['People/Ada|the boss', 'knowledge/People/Ada.md'],
    ['People/Ada#Contact', 'knowledge/People/Ada.md'],
    ['People/Ada#Contact|reach her', 'knowledge/People/Ada.md'],
    ['People/Ada\\|alias', 'knowledge/People/Ada.md'],
    ['  /knowledge/People/Ada  ', 'knowledge/People/Ada.md'],
    ['./Ada', 'knowledge/Ada.md'],
    ['Budget.xlsx', 'knowledge/Budget.xlsx'],
    ['v1.2 notes', 'knowledge/v1.2 notes.md'],
    ['Dr. Ada', 'knowledge/Dr. Ada.md'],
  ])('%s → %s', (inner, want) => {
    expect(wikiTargetPath(inner)).toBe(want);
  });

  it.each(['#Heading', '../secrets', 'folder/', '', '   ', '|alias only'])('%j links to no file', (inner) => {
    expect(wikiTargetPath(inner)).toBeNull();
  });
});

describe('parseNote', () => {
  it('takes the title from frontmatter, then the first H1, then the file name', () => {
    expect(parseNote(P, '---\ntitle: "Project Alpha"\n---\n# Heading\n', 1).title).toBe('Project Alpha');
    expect(parseNote(P, '## Sub\n# The Alpha Plan\n', 1).title).toBe('The Alpha Plan');
    expect(parseNote(P, 'just text\n', 1).title).toBe('Alpha');
  });

  it('reads aliases and tags from frontmatter in either list form', () => {
    const block = parseNote(P, '---\naliases:\n  - A\n  - "Alpha One"\ntags:\n  - work\n  - "#q4"\n---\n', 1);
    expect(block.aliases).toEqual(['A', 'Alpha One']);
    expect(block.tags).toEqual(['work', 'q4']);
    const inline = parseNote(P, '---\naliases: [A, B]\ntags: work, q4\n---\n', 1);
    expect(inline.aliases).toEqual(['A', 'B']);
    expect(inline.tags).toEqual(['work', 'q4']);
  });

  it('collects inline #tags once each, nested ones included, and skips numbers, C# and URLs', () => {
    const note = parseNote(P, 'Hi #work and #Work, #project/alpha. Issue #12, C#, https://x.io/#frag\n#idea\n', 1);
    expect(note.tags).toEqual(['work', 'project/alpha', 'idea']);
  });

  it('lists headings and links outside code, deduped, without self-links', () => {
    const note = parseNote(P, [
      '# Alpha',
      'See [[People/Ada]] and [[People/Ada|Ada again]] and [[Projects/Alpha]].',
      '## Notes with [[Beta|the beta]]',
      '`[[Inline/Code]]` ![[Diagram.png]]',
      '```',
      '# not a heading [[In/Fence]] #nottag',
      '```',
      '~~~md',
      '[[Also/Fenced]]',
      '~~~',
      '[[Gamma#Part]] [[#Local]] [[../Escape]]',
    ].join('\n'), 7);
    expect(note.headings).toEqual(['Alpha', 'Notes with the beta']);
    expect(note.links).toEqual([
      'knowledge/People/Ada.md',
      'knowledge/Beta.md',
      'knowledge/Diagram.png',
      'knowledge/Gamma.md',
    ]);
    expect(note.tags).toEqual([]);
    expect(note.mtimeMs).toBe(7);
  });

  it('keeps a fence open until a matching or longer marker closes it', () => {
    const note = parseNote(P, '````\n```\n[[Hidden]]\n````\n[[Shown]]\n', 1);
    expect(note.links).toEqual(['knowledge/Shown.md']);
  });

  it('survives an unclosed frontmatter block and an empty file', () => {
    expect(parseNote(P, '---\ntitle: x\n# Real\n', 1).title).toBe('Real');
    expect(parseNote(P, '', 1)).toMatchObject({ title: 'Alpha', links: [], headings: [], tags: [] });
  });
});

describe('isIndexedNote', () => {
  it('holds markdown under knowledge/ only', () => {
    expect(isIndexedNote('knowledge/a.md')).toBe(true);
    expect(isIndexedNote('knowledge/a.MD')).toBe(true);
    expect(isIndexedNote('knowledge/a.xlsx')).toBe(false);
    expect(isIndexedNote('inbox_lists/a.md')).toBe(false);
  });
});
