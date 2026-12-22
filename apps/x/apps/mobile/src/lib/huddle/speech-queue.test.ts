import { describe, expect, it } from 'vitest';

import { SpeechQueue } from './speech-queue';

// A group's lines on their way out (2026-12-22, #1798): made a few ahead in each agent's voice, played
// in order, and all dropped when the person cuts in.

function queue() {
  const made: Array<{ text: string; voice?: string; resolve: (audio: string) => void; reject: (err: Error) => void }> = [];
  const played: string[] = [];
  const events: string[] = [];
  let cleared = 0;
  const q: SpeechQueue = new SpeechQueue({
    make: (text, voice) => new Promise((resolve, reject) => made.push({ text, ...(voice ? { voice } : {}), resolve, reject })),
    play: (id) => {
      played.push(id);
    },
    clear: () => {
      cleared++;
    },
    onStart: (text) => events.push(`start ${text}`),
    onIdle: () => events.push('idle'),
  });
  return { q, made, played, events, cleared: () => cleared };
}

const settle = () => new Promise((r) => setTimeout(r, 0));

describe('SpeechQueue', () => {
  it('makes a few lines ahead, in each one’s voice, and plays them in order', async () => {
    const { q, made, played, events } = queue();
    for (const [text, voice] of [['One.', 'a'], ['Two.', 'b'], ['Three.', 'a'], ['Four.', 'b']] as const) q.speak(text, voice);
    // The one sounding and two ahead.
    expect(made.map((m) => [m.text, m.voice])).toEqual([['One.', 'a'], ['Two.', 'b'], ['Three.', 'a']]);
    // The second is ready first, but waits for the first.
    made[1]!.resolve('B');
    await settle();
    expect(played).toEqual([]);
    made[0]!.resolve('A');
    await settle();
    expect(played).toEqual(['s0-0', 's0-1']);
    q.clip('start', 's0-0');
    q.clip('end', 's0-0');
    // One played out: the next one along is made.
    expect(made.map((m) => m.text)).toContain('Four.');
    q.clip('start', 's0-1');
    expect(events).toEqual(['start One.', 'start Two.']);
    expect(q.busy).toBe(true);
  });

  it('skips a line that couldn’t be made, and says when all is said', async () => {
    const { q, made, played, events } = queue();
    q.speak('One.', 'a');
    q.speak('Two.', 'b');
    made[0]!.reject(new Error('402'));
    made[1]!.resolve('B');
    await settle();
    expect(played).toEqual(['s0-1']);
    q.clip('start', 's0-1');
    q.clip('end', 's0-1');
    expect(events).toEqual(['start Two.', 'idle']);
    expect(q.busy).toBe(false);
  });

  it('drops everything when they cut in, and a line made late never plays', async () => {
    const { q, made, played, events, cleared } = queue();
    q.speak('One.', 'a');
    q.speak('Two.', 'b');
    q.cancel();
    expect(cleared()).toBe(1);
    expect(events).toEqual(['idle']);
    made[0]!.resolve('A');
    made[1]!.resolve('B');
    await settle();
    expect(played).toEqual([]);
    // A clip from before says nothing.
    q.clip('start', 's0-0');
    expect(events).toEqual(['idle']);
    q.speak('Three.', 'a');
    made[2]!.resolve('C');
    await settle();
    expect(played).toEqual(['s1-2']);
  });
});
