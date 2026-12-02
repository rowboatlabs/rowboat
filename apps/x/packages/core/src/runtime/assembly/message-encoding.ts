// Moved to @rowboat/agent-runtime (2026-12-02), which Harbor's space agent
// shares. That package names no AI SDK type (it is linked beside two copies
// of the SDK), so the cast to this app's ModelMessage happens here.
import type { ModelMessage } from "ai";
import type { z } from "zod";
import type { Message } from "@x/shared/dist/message.js";
import { convertFromMessages as encode } from "@rowboat/agent-runtime/dist/ai/message-encoding.js";

export function convertFromMessages(messages: z.infer<typeof Message>[]): ModelMessage[] {
    return encode(messages) as ModelMessage[];
}
