import { HUDDLE_ROOM_VOICE_MODEL } from '@x/shared/dist/huddle.js';

import { apiError, rowboatFetch, type TokenGetter } from './rowboat-api';

// A group huddle's voices on the phone (2026-12-22, #1798): the web's huddle-voice.ts. Each agent speaks
// in its own ElevenLabs voice (spaces-client's roomVoices) on v4 Turbo, as on the desktop. A line is
// made whole rather than streamed: the backend's streaming route doesn't take v4 Turbo yet (#1724), and
// React Native's fetch can't read a body as it comes anyway.

/** The usual huddle voice and model, the desktop's, for when an agent's own can't be had. */
const VOICE_ID = 's3TPKV1kjDlVtZbl4Ksh';
const MODEL = 'eleven_flash_v2_5';

async function request(getToken: TokenGetter, text: string, voice: string, model: string, signal?: AbortSignal): Promise<Response> {
  return rowboatFetch(getToken, `voice/text-to-speech/${voice}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, model_id: model, voice_settings: { stability: 0.5, similarity_boost: 0.75 } }),
    ...(signal ? { signal } : {}),
  });
}

/** Out of credits or signed out: no other voice would do better. */
const refused = (r: Response) => !r.ok && ![401, 402, 403, 429].includes(r.status);

/**
 * A line in an agent's voice, as an MP3 in base64. As the desktop's (2026-12-20): its voice on v4 Turbo,
 * then its voice on Flash, then the usual voice.
 */
export async function speakLine(getToken: TokenGetter, text: string, voiceId: string | undefined, signal?: AbortSignal): Promise<string> {
  let response = voiceId ? await request(getToken, text, voiceId, HUDDLE_ROOM_VOICE_MODEL, signal) : await request(getToken, text, VOICE_ID, MODEL, signal);
  if (voiceId && refused(response)) response = await request(getToken, text, voiceId, MODEL, signal);
  if (voiceId && refused(response)) response = await request(getToken, text, VOICE_ID, MODEL, signal);
  if (!response.ok) throw await apiError(response, 'Couldn’t speak');
  return base64Of(await response.blob());
}

/** The bytes as base64, read natively: React Native's arrayBuffer() goes through base64 itself. */
function base64Of(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^data:[^,]*,/, ''));
    reader.onerror = () => reject(new Error('Couldn’t read the voice'));
    reader.readAsDataURL(blob);
  });
}
