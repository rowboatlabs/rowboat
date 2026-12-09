import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Huddles' voice (2026-11-30): the streaming route with its fallback, and the
// short lines kept on disk.

const h = vi.hoisted(() => ({ dir: '' }));
vi.mock('../config/config.js', () => ({ get WorkDir() { return h.dir; } }));
vi.mock('../config/env.js', () => ({ API_URL: 'https://api.test' }));
vi.mock('../account/account.js', () => ({ isSignedIn: async () => true }));
vi.mock('../auth/tokens.js', () => ({ getAccessToken: async () => 'token' }));
vi.mock('../config/remote-config.js', () => ({ getRemoteConfig: async () => ({}) }));

let urls: string[] = [];
let missing = false;
let voice: typeof import('./voice.js');

beforeEach(async () => {
  h.dir = await fs.mkdtemp(path.join(os.tmpdir(), 'huddle-voice-'));
  urls = [];
  missing = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    urls.push(url.replace('https://api.test/v1/voice/text-to-speech/', ''));
    if (missing && url.endsWith('/stream')) return new Response('404 Not Found', { status: 404 });
    return new Response('sound');
  }));
  vi.resetModules();
  voice = await import('./voice.js');
});
afterEach(async () => {
  vi.unstubAllGlobals();
  await fs.rm(h.dir, { recursive: true, force: true });
});

const speak = async (opts?: { live?: boolean }) => {
  const chunks: string[] = [];
  await voice.synthesizeSpeechStream('Hi', (c) => chunks.push(c.toString()), undefined, opts);
  return chunks.join('');
};

describe('the streaming voice route', () => {
  it('is for live calls only', async () => {
    expect(await speak({ live: true })).toBe('sound');
    await speak();
    expect(urls).toEqual([expect.stringMatching(/^\w+\/stream$/), expect.stringMatching(/^\w+$/)]);
  });

  it('falls back once, for good, on a backend without it', async () => {
    missing = true;
    expect(await speak({ live: true })).toBe('sound');
    expect(await speak({ live: true })).toBe('sound');
    expect(urls.map((u) => u.endsWith('/stream'))).toEqual([true, false, false]);
  });
});

describe('synthesizeCachedClip', () => {
  it('makes a line once and then reads it from disk', async () => {
    const first = await voice.synthesizeCachedClip('One second.');
    expect(Buffer.from(first.audioBase64, 'base64').toString()).toBe('sound');
    expect(await voice.synthesizeCachedClip('One second.')).toEqual(first);
    expect(urls).toHaveLength(1);
    await voice.synthesizeCachedClip('Still looking.');
    expect(urls).toHaveLength(2);
    expect((await fs.readdir(path.join(h.dir, 'cache', 'huddle-clips'))).every((f) => f.endsWith('.mp3'))).toBe(true);
  });

  it('makes it again in another voice', async () => {
    await voice.synthesizeCachedClip('One second.');
    await fs.mkdir(path.join(h.dir, 'config'), { recursive: true });
    await fs.writeFile(path.join(h.dir, 'config', 'elevenlabs.json'), JSON.stringify({ apiKey: 'k', voiceId: 'other' }));
    await voice.synthesizeCachedClip('One second.');
    expect(urls).toHaveLength(2);
  });

  it('still speaks when the disk refuses', async () => {
    await fs.writeFile(path.join(h.dir, 'cache'), 'a file where the folder goes');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect((await voice.synthesizeCachedClip('One second.')).mimeType).toBe('audio/mpeg');
    expect(warn).toHaveBeenCalled();
  });
});
