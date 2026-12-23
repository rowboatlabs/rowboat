import type { OrgModel } from '@rowboat/spaces-protocol';
import { HarborError } from './errors.js';

// OpenRouter as an org's own model provider (spec §8 The space agent,
// 2026-12-20, Arjun: "each org can set its own OpenRouter key"). One read is
// made of it here: the models a key reaches. It answers both questions an
// admin's key raises, whether OpenRouter takes it (401 otherwise) and what
// the org's agents can run on, so the key is never checked a second way.
// The model calls themselves are connectors/space-agent/models.ts.

export const OPENROUTER_URL = 'https://openrouter.ai/api/v1';

/**
 * What a new key's agents run on when its admin names no model, in order:
 * the first one the key reaches (2026-12-20, Arjun: "if they have only
 * openai models, we find the model in the same tier"). One model per lab at
 * the tier Rowboat's own gateway serves, as OpenRouter named them that day.
 * A key that reaches none of them gets OpenRouter's own router, and the
 * admin's pick replaces either.
 */
export const PREFERRED_MODELS = ['anthropic/claude-sonnet-5.5', 'openai/gpt-6.2-sol', 'google/gemini-4-neon', 'x-ai/grok-4.7'] as const;
export const OPENROUTER_AUTO = 'openrouter/auto';

export function pickModel(models: readonly OrgModel[]): string {
  const reached = new Set(models.map((m) => m.id));
  return PREFERRED_MODELS.find((id) => reached.has(id)) ?? OPENROUTER_AUTO;
}

export interface OpenRouterApi {
  readonly baseUrl: string;
  /** The models this key reaches that can call tools, which a space agent's every turn does. `invalid_request` when OpenRouter refuses the key. */
  models(key: string): Promise<OrgModel[]>;
}

export function openRouterApi(baseUrl: string = OPENROUTER_URL, doFetch: typeof fetch = fetch): OpenRouterApi {
  const base = baseUrl.replace(/\/+$/, '');
  return {
    baseUrl: base,
    async models(key) {
      let res: Response;
      try {
        // The account's own list: OpenRouter leaves out what its privacy and provider settings rule out.
        res = await doFetch(`${base}/models/user`, { headers: { authorization: `Bearer ${key}` }, signal: AbortSignal.timeout(20_000) });
      } catch (err) {
        throw new HarborError('invalid_request', `OpenRouter could not be reached: ${(err as Error).message}`.slice(0, 300));
      }
      if (res.status === 401 || res.status === 403) throw new HarborError('invalid_request', 'OpenRouter refused this key. Check it and try again.');
      if (!res.ok) throw new HarborError('invalid_request', `OpenRouter could not list this key’s models (${res.status}).`);
      const data = (await res.json()) as { data?: Array<{ id?: unknown; name?: unknown; supported_parameters?: unknown }> };
      const models: OrgModel[] = [];
      for (const m of data.data ?? []) {
        if (typeof m.id !== 'string' || !Array.isArray(m.supported_parameters) || !m.supported_parameters.includes('tools')) continue;
        models.push({ id: m.id, name: typeof m.name === 'string' && m.name ? m.name : m.id });
      }
      return models;
    },
  };
}
