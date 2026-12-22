import { describe, expect, it } from 'vitest';

import { draftImages, indexAfterRemove } from './draft-gallery';

describe('draft gallery', () => {
  it('pages through still images only, in the composer’s order', () => {
    const draft = [
      { key: 'a', video: false },
      { key: 'v', video: true },
      { key: 'f', video: false, file: 'notes.pdf' },
      { key: 'b', video: false },
    ];
    expect(draftImages(draft).map((a) => a.key)).toEqual(['a', 'b']);
  });

  it('stays on the image that slides into the removed one’s place', () => {
    expect(indexAfterRemove(3, 0)).toBe(0);
    expect(indexAfterRemove(3, 1)).toBe(1);
  });

  it('steps back when the last image goes', () => {
    expect(indexAfterRemove(3, 2)).toBe(1);
  });

  it('closes when the only image goes', () => {
    expect(indexAfterRemove(1, 0)).toBeNull();
  });
});
