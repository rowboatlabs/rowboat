import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import { convertFromMessages } from '@rowboat/agent-runtime/dist/ai/message-encoding.js';
import { normalizeStepStream } from '@rowboat/agent-runtime/dist/ai/step-stream.js';
import type { IModelRegistry, ModelStreamRequest } from '@rowboat/agent-runtime/dist/runtime/model-registry.js';
import type { JsonValue, ModelDescriptor } from '@rowboat/agent-runtime/dist/turns.js';
import type { Message } from '@rowboat/agent-runtime/dist/message.js';
import { isStepCount, jsonSchema, streamText, tool, type ModelMessage, type ToolSet } from 'ai';
import type { z } from 'zod';

// The space agent's model (spec §8 The space agent, 2026-12-02): Rowboat's LLM
// gateway, OpenAI-format, as the desktop app's signed-in model and a managed
// Hermes reach it. The desktop's provider for it is OpenRouter's, which keeps
// the reasoning details a model hands back between steps; this is the same.
// Each turn calls with the key its agent was given when its space turned it
// on, so the call settles to that admin's Rowboat account.

/** What a space agent's turns call: the model, and a registry for one agent's key. */
export interface SpaceAgentModels {
  descriptor: z.infer<typeof ModelDescriptor>;
  /** `key` is the agent's gateway key; absent where the deployment names a key of its own. */
  registry(key: string | undefined): IModelRegistry;
  /**
   * Web search on the agent's key, where the deployment bills (2026-12-17,
   * Arjun in rowboat: "reuse our exa key from the desktop app"): the backend's
   * Exa proxy the signed-in desktop's web-search calls, billed to the key's
   * owner like the agent's model calls. Absent on a deployment that names its
   * own model: there is no backend to search through.
   */
  search?(key: string | undefined, request: WebSearchRequest, signal: AbortSignal): Promise<WebSearchResult[]>;
  /**
   * The model's context window in tokens, where the deployment says it (2026-12-24): what a long thread's
   * compaction is measured against (compaction.ts). Absent, compaction's own default stands in.
   */
  contextWindow?: number;
}

export const WEB_SEARCH_CATEGORIES = ['general', 'company', 'research paper', 'news', 'tweet', 'personal site', 'financial report', 'people'] as const;

export interface WebSearchRequest {
  query: string;
  numResults?: number;
  category?: (typeof WEB_SEARCH_CATEGORIES)[number];
}

export interface WebSearchResult {
  title: string;
  url: string;
  publishedDate: string;
  author: string;
  highlights: string[];
  text: string;
}

/** The gateway's own choice of model, as for a managed Hermes and the desktop's "Auto" (hosting.ts GATEWAY_MODEL). */
export const SPACE_AGENT_MODEL = 'Auto';

export function gatewayModels(input: { baseUrl: string; apiKey?: string; model?: string; searchUrl?: string; contextWindow?: number; fetch?: typeof fetch }): SpaceAgentModels {
  const descriptor = { provider: 'rowboat', model: input.model ?? SPACE_AGENT_MODEL };
  const searchUrl = input.searchUrl;
  return {
    descriptor,
    ...(input.contextWindow ? { contextWindow: input.contextWindow } : {}),
    ...(searchUrl ? { search: (key: string | undefined, request: WebSearchRequest, signal: AbortSignal) => exaSearch(searchUrl, key ?? input.apiKey, request, signal, input.fetch ?? fetch) } : {}),
    registry(key) {
      return openAiFormatRegistry(input.baseUrl, key ?? input.apiKey);
    },
  };
}

/**
 * An org's own OpenRouter key (2026-12-20, core/model-key.ts): the same call
 * as the gateway's, which speaks OpenRouter's format, made to OpenRouter
 * itself on the org's key and the model its admin chose. Rowboat's gateway is
 * not called, so the turn bills to nobody's Rowboat account.
 */
export function ownKeyModels(input: { baseUrl: string; apiKey: string; model: string }): { descriptor: SpaceAgentModels['descriptor']; registry: IModelRegistry } {
  return { descriptor: { provider: 'openrouter', model: input.model }, registry: openAiFormatRegistry(input.baseUrl, input.apiKey) };
}

function openAiFormatRegistry(baseUrl: string, apiKey: string | undefined): IModelRegistry {
  return {
    async resolve(requested) {
      if (!apiKey) throw new Error('this space agent has no model key');
      const provider = createOpenRouter({ baseURL: baseUrl.replace(/\/+$/, ''), apiKey });
      const model = provider.languageModel(requested.model);
      return {
        descriptor: requested,
        encodeMessages: (messages) => convertFromMessages(messages as Array<z.infer<typeof Message>>) as unknown as JsonValue[],
        stream: (request: ModelStreamRequest) => {
          const result = streamText({
            model,
            instructions: request.systemPrompt,
            allowSystemInMessages: true,
            messages: request.messages as unknown as ModelMessage[],
            tools: declare(request.tools),
            abortSignal: request.signal,
            stopWhen: isStepCount(1),
            ...(typeof request.parameters.maxOutputTokens === 'number' ? { maxOutputTokens: request.parameters.maxOutputTokens } : {}),
          });
          return normalizeStepStream(result.stream, request.signal);
        },
      };
    },
  };
}

/** The desktop's web-search request (apps/x core runtime/tools/domains/web.ts), so both read the same results. */
async function exaSearch(url: string, key: string | undefined, request: WebSearchRequest, signal: AbortSignal, doFetch: typeof fetch): Promise<WebSearchResult[]> {
  if (!key) throw new Error('this space agent has no key to search with');
  const body = {
    query: request.query,
    numResults: Math.min(Math.max(request.numResults ?? 5, 1), 20),
    type: 'auto',
    contents: { text: { maxCharacters: 1000 }, highlights: true },
    ...(request.category && request.category !== 'general' ? { category: request.category } : {}),
  };
  const res = await doFetch(url, {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  if (res.status === 402) throw new Error('the Rowboat account this agent bills to is out of credits');
  if (!res.ok) throw new Error(`web search failed (${res.status})`);
  const data = (await res.json()) as { results?: Array<Partial<Record<keyof WebSearchResult, unknown>>> };
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  return (data.results ?? []).map((r) => ({
    title: str(r.title),
    url: str(r.url),
    publishedDate: str(r.publishedDate),
    author: str(r.author),
    highlights: Array.isArray(r.highlights) ? r.highlights.filter((h): h is string => typeof h === 'string') : [],
    text: str(r.text),
  }));
}

/** Tools are declared without execute: the loop runs them itself. */
function declare(descriptors: ModelStreamRequest['tools']): ToolSet {
  const tools: ToolSet = {};
  for (const d of descriptors) {
    tools[d.name] = tool({
      ...(d.description ? { description: d.description } : {}),
      inputSchema: jsonSchema((d.inputSchema ?? { type: 'object', properties: {} }) as Parameters<typeof jsonSchema>[0]),
    });
  }
  return tools;
}

/**
 * The deployment's space-agent model, or none: on a deployment that bills,
 * the gateway with each agent's own key, and web search on it; else HARBOR_SPACE_AGENT_MODEL_URL
 * and HARBOR_SPACE_AGENT_MODEL_KEY, an OpenAI-format endpoint the deployment
 * pays for, with HARBOR_SPACE_AGENT_MODEL naming its model and, since 2026-12-24,
 * HARBOR_SPACE_AGENT_MODEL_WINDOW its context window in tokens: Harbor cannot
 * ask an endpoint it knows nothing of, and a thread's compaction is measured against it.
 */
export function spaceAgentModelsFromEnv(billing: { gatewayUrl: string; searchUrl: string } | undefined): SpaceAgentModels | undefined {
  if (billing) return gatewayModels({ baseUrl: billing.gatewayUrl, searchUrl: billing.searchUrl });
  const url = process.env.HARBOR_SPACE_AGENT_MODEL_URL;
  const key = process.env.HARBOR_SPACE_AGENT_MODEL_KEY;
  if (!url || !key) return undefined;
  const window = Number(process.env.HARBOR_SPACE_AGENT_MODEL_WINDOW);
  return gatewayModels({
    baseUrl: url,
    apiKey: key,
    ...(process.env.HARBOR_SPACE_AGENT_MODEL ? { model: process.env.HARBOR_SPACE_AGENT_MODEL } : {}),
    ...(Number.isInteger(window) && window > 0 ? { contextWindow: window } : {}),
  });
}
