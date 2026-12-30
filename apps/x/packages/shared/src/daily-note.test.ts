import { describe, expect, it } from 'vitest';
import {
  appendCapture,
  captureTime,
  dailyNoteDate,
  dailyNotePath,
  dailyNoteSeed,
  dailyNoteTitle,
  isDailyNoteDate,
} from './daily-note.js';

describe('daily note (B5)', () => {
  it('names the local day and time', () => {
    const late = new Date(2026, 11, 23, 23, 59);
    expect(dailyNoteDate(late)).toBe('2026-12-23');
    expect(captureTime(new Date(2026, 0, 2, 9, 5))).toBe('09:05');
    expect(dailyNoteDate(new Date(2027, 0, 1, 0, 0))).toBe('2027-01-01');
  });

  it('puts the note under Notes/Daily, refusing anything that is not a day', () => {
    expect(dailyNotePath('2026-12-23')).toBe('knowledge/Notes/Daily/2026-12-23.md');
    for (const bad of ['2026-13-01', '2026-02-30', '../etc', '2026-12-23/../../x', '26-12-23']) {
      expect(isDailyNoteDate(bad)).toBe(false);
      expect(() => dailyNotePath(bad)).toThrow();
    }
    expect(isDailyNoteDate('2028-02-29')).toBe(true);
  });

  it('heads a new note with the long date, in English everywhere', () => {
    expect(dailyNoteTitle('2026-12-23')).toBe('Wednesday, December 23, 2026');
    expect(dailyNoteTitle('2027-01-01')).toBe('Friday, January 1, 2027');
    expect(dailyNoteSeed('2026-12-23')).toBe('# Wednesday, December 23, 2026\n\n');
  });

  describe('appendCapture', () => {
    const seed = dailyNoteSeed('2026-12-23');

    it('adds a stamped bullet under the heading, then keeps one list', () => {
      const one = appendCapture(seed, 'call Sam', '09:05');
      expect(one).toBe('# Wednesday, December 23, 2026\n\n- 09:05 call Sam\n');
      const two = appendCapture(one, 'idea: daily notes', '09:07');
      expect(two).toBe('# Wednesday, December 23, 2026\n\n- 09:05 call Sam\n- 09:07 idea: daily notes\n');
    });

    it('leaves a blank line after a paragraph, so the bullet starts a list', () => {
      expect(appendCapture('# Day\n\nSome thoughts.', 'x', '10:00')).toBe('# Day\n\nSome thoughts.\n\n- 10:00 x\n');
    });

    it('works without a time, and on an empty note', () => {
      expect(appendCapture('', 'first')).toBe('- first\n');
      expect(appendCapture('   \n', 'first')).toBe('- first\n');
    });

    it('keeps a multi-line clip as one item, indented', () => {
      const out = appendCapture(seed, '\nQuote from the call:\n"ship it"\n\nthen lunch\n\n', '11:30');
      expect(out).toBe('# Wednesday, December 23, 2026\n\n- 11:30 Quote from the call:\n  "ship it"\n\n  then lunch\n');
      // The next capture joins the same list after the indented tail.
      expect(appendCapture(out, 'next', '11:31').endsWith('  then lunch\n- 11:31 next\n')).toBe(true);
    });

    it('ignores blank text and normalizes CRLF', () => {
      expect(appendCapture(seed, '  \n\n ', '09:00')).toBe(seed);
      expect(appendCapture('- a\r\n', 'b\r\nc', '09:00')).toBe('- a\n- 09:00 b\n  c\n');
    });

    it('trails an existing list item, numbered or bulleted', () => {
      expect(appendCapture('1. one\n\n\n', 'two')).toBe('1. one\n- two\n');
      expect(appendCapture('* one', 'two')).toBe('* one\n- two\n');
    });
  });
});
