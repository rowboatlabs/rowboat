import { describe, expect, it, vi } from 'vitest';
import { parseNote } from '@x/shared/dist/note-index.js';
import { MAX_SNIPPETS, findReferences, type ReferencesIO } from './note_references.js';

function brain(files: Record<string, string>) {
  const notes = Object.entries(files).map(([p, c], i) => parseNote(p, c, i));
  const read = vi.fn(async (p: string) => files[p] ?? null);
  const io: ReferencesIO = {
    read,
    filesContaining: vi.fn(async (term: string) =>
      Object.keys(files).filter((p) => files[p]!.toLowerCase().includes(term.toLowerCase()))),
  };
  return { notes, io, read };
}

const ADA = 'knowledge/People/Ada.md';

describe('findReferences', () => {
  it('lists notes linking by path, bare name and alias, newest first, with snippets', async () => {
    const { notes, io } = brain({
      [ADA]: '---\ntitle: Ada Lovelace\naliases: [Countess]\n---\n# Ada Lovelace\n',
      'knowledge/a.md': 'Met [[People/Ada]] today.',
      'knowledge/b.md': 'See [[Ada]].',
      'knowledge/c.md': 'The [[Countess]] wrote.',
      'knowledge/d.md': 'Nothing to see, [[Babbage]].',
    });
    const refs = await findReferences(notes, ADA, io);
    expect(refs.backlinks.map((s) => s.path)).toEqual(['knowledge/c.md', 'knowledge/b.md', 'knowledge/a.md']);
    expect(refs.backlinks[2]!.snippets[0]).toMatchObject({ line: 0, match: '[[People/Ada]]', text: 'Met [[People/Ada]] today.' });
  });

  it('lists unlinked mentions apart from links, and never the note itself', async () => {
    const { notes, io, read } = brain({
      [ADA]: '---\ntitle: Ada Lovelace\naliases: [Countess]\n---\n# Ada Lovelace\nAda Lovelace here.',
      'knowledge/linked.md': 'Met [[People/Ada|Ada Lovelace]] and later the countess.',
      'knowledge/prose.md': 'Ada Lovelace and Ada again.',
      'knowledge/adam.md': 'Adam is not her.',
      'knowledge/far.md': 'Unrelated.',
    });
    const refs = await findReferences(notes, ADA, io);
    expect(refs.mentions.map((s) => [s.path, s.snippets.map((x) => x.match)])).toEqual([
      ['knowledge/prose.md', ['Ada Lovelace', 'Ada']],
      ['knowledge/linked.md', ['countess']],
    ]);
    expect(refs.backlinks.map((s) => s.path)).toEqual(['knowledge/linked.md']);
    // Only notes holding a name, or linking, are opened.
    expect(read.mock.calls.map(([p]) => p).sort()).toEqual(['knowledge/adam.md', 'knowledge/linked.md', 'knowledge/prose.md']);
  });

  it('caps the snippets per note and counts the rest', async () => {
    const { notes, io } = brain({
      [ADA]: '# Ada\n',
      'knowledge/many.md': Array.from({ length: 5 }, () => 'Ada was here.').join('\n'),
    });
    const [many] = (await findReferences(notes, ADA, io)).mentions;
    expect(many!.snippets).toHaveLength(MAX_SNIPPETS);
    expect(many!.more).toBe(5 - MAX_SNIPPETS);
  });

  it('works for a note the index has not seen yet, by its file name', async () => {
    const { notes, io } = brain({ 'knowledge/x.md': 'Fresh Note and [[Fresh Note]]' });
    const refs = await findReferences(notes, 'knowledge/Fresh Note.md', io);
    expect(refs.backlinks.map((s) => s.path)).toEqual(['knowledge/x.md']);
    expect(refs.mentions[0]!.snippets.map((s) => s.match)).toEqual(['Fresh Note']);
  });
});
