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
}

/** The gateway's own choice of model, as for a managed Hermes and the desktop's "Auto" (hosting.ts GATEWAY_MODEL). */
export const SPACE_AGENT_MODEL = 'Auto';

export function gatewayModels(input: { baseUrl: string; apiKey?: string; model?: string }): SpaceAgentModels {
  const descriptor = { provider: 'rowboat', model: input.model ?? SPACE_AGENT_MODEL };
  return {
    descriptor,
    registry(key) {
      const apiKey = key ?? input.apiKey;
      return {
        async resolve(requested) {
          if (!apiKey) throw new Error('this space agent has no model key');
          const provider = createOpenRouter({ baseURL: input.baseUrl.replace(/\/+$/, ''), apiKey });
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
    },
  };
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
 * the gateway with each agent's own key; else HARBOR_SPACE_AGENT_MODEL_URL
 * and HARBOR_SPACE_AGENT_MODEL_KEY, an OpenAI-format endpoint the deployment
 * pays for, with HARBOR_SPACE_AGENT_MODEL naming its model.
 */
export function spaceAgentModelsFromEnv(gatewayUrl: string | undefined): SpaceAgentModels | undefined {
  if (gatewayUrl) return gatewayModels({ baseUrl: gatewayUrl });
  const url = process.env.HARBOR_SPACE_AGENT_MODEL_URL;
  const key = process.env.HARBOR_SPACE_AGENT_MODEL_KEY;
  if (!url || !key) return undefined;
  return gatewayModels({ baseUrl: url, apiKey: key, ...(process.env.HARBOR_SPACE_AGENT_MODEL ? { model: process.env.HARBOR_SPACE_AGENT_MODEL } : {}) });
}
