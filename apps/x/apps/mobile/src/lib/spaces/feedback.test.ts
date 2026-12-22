import { describe, expect, it } from 'vitest';
import { feedbackOf } from './feedback';

describe('/feedback', () => {
  it('reads the words after the command, over several lines', () => {
    expect(feedbackOf('/feedback search is slow\non my phone ')).toBe('search is slow\non my phone');
    expect(feedbackOf('/Feedback')).toBe('');
  });

  it('leaves any other message alone', () => {
    expect(feedbackOf('/feedbacks please')).toBeNull();
    expect(feedbackOf('send /feedback')).toBeNull();
  });
});
