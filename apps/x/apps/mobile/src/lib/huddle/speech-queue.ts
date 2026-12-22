// A group huddle's lines on their way out (2026-12-22, #1798): the desktop's useVoiceTTS with `ahead: 2`.
// Each line is made in its agent's voice while the ones before it play, a few at a time, and handed
// to the speaker in order; the speaker (HuddleVoice.swift) says when each begins and ends. Cutting in
// drops what is sounding and everything after it.

/** Lines made at once, beyond the one sounding. */
const AHEAD = 2;

type Line = { id: string; text: string; voice: string | undefined; audio?: Promise<string | null> };

export class SpeechQueue {
  private lines: Line[] = [];
  private next = 0;
  private gen = 0;
  private chain: Promise<void> = Promise.resolve();
  private making = 0;

  constructor(private readonly io: {
    /** A line in a voice, as base64 audio. */
    make: (text: string, voice: string | undefined) => Promise<string>;
    play: (id: string, audio: string) => Promise<void> | void;
    clear: () => void;
    /** A line began to sound. */
    onStart: (text: string) => void;
    /** Nothing is waiting or sounding any more. */
    onIdle: () => void;
  }) {}

  get busy(): boolean {
    return this.lines.length > 0;
  }

  speak(text: string, voice?: string): void {
    const line: Line = { id: `s${this.gen}-${this.next++}`, text, voice };
    this.lines.push(line);
    this.fill();
    const gen = this.gen;
    this.chain = this.chain.then(async () => {
      const audio = await this.audioOf(line);
      if (gen !== this.gen) return;
      // One that couldn't be made is skipped: the rest still play.
      if (audio === null) return this.done(line.id);
      try {
        await this.io.play(line.id, audio);
      } catch {
        this.done(line.id);
      }
    });
  }

  /** From the speaker: a line began, or played to its end. */
  clip(kind: 'start' | 'end', id: string): void {
    const line = this.lines.find((l) => l.id === id);
    if (!line) return;
    if (kind === 'start') this.io.onStart(line.text);
    else this.done(id);
  }

  cancel(): void {
    const had = this.lines.length > 0;
    this.gen++;
    this.lines = [];
    this.making = 0;
    this.chain = Promise.resolve();
    this.io.clear();
    if (had) this.io.onIdle();
  }

  private done(id: string): void {
    const before = this.lines.length;
    this.lines = this.lines.filter((l) => l.id !== id);
    this.fill();
    if (before > 0 && this.lines.length === 0) this.io.onIdle();
  }

  private audioOf(line: Line): Promise<string | null> {
    line.audio ??= this.make(line);
    return line.audio;
  }

  /** Starts making the lines due next. */
  private fill(): void {
    for (const line of this.lines.slice(0, AHEAD + 1)) {
      if (this.making >= AHEAD + 1) return;
      if (!line.audio) line.audio = this.make(line);
    }
  }

  private make(line: Line): Promise<string | null> {
    const gen = this.gen;
    this.making++;
    return this.io.make(line.text, line.voice).then(
      (audio) => audio,
      (err: unknown) => {
        console.warn('[huddle] couldn’t speak a line:', err instanceof Error ? err.message : err);
        return null;
      },
    ).finally(() => {
      if (gen === this.gen) this.making--;
    });
  }
}
