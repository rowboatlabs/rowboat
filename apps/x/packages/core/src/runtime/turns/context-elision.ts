import fs from "fs";
import path from "path";
import { z } from "zod";
import {
    DEFAULT_ELISION_POLICY,
    ElidingContextResolver,
    type ElisionPolicy,
} from "@rowboat/agent-runtime/dist/runtime/context-elision.js";
import { WorkDir } from "../../config/config.js";
import type { IContextResolver } from "./context-resolver.js";
import { TurnRepoContextResolver } from "./context-resolver.js";
import type { ITurnRepo } from "./repo.js";

// The elision transforms and the decorator moved to @rowboat/agent-runtime
// (2026-12-17), which Harbor's space agent shares; this path stays so core's
// imports do. What is the desktop's own stays here: the policy read from
// config/context.json, and the one factory the app constructs its resolver
// through.
export * from "@rowboat/agent-runtime/dist/runtime/context-elision.js";

const ContextConfig = z.object({
    elideHistoricToolResults: z.boolean().optional(),
    elideHistoricToolResultsThresholdChars: z.number().int().min(0).optional(),
    elideHistoricImages: z.boolean().optional(),
    elideHistoricMiddlePaneContent: z.boolean().optional(),
});

const CONTEXT_CONFIG_PATH = path.join(WorkDir, "config", "context.json");

// Read the elision policy from config/context.json, falling back to defaults
// for missing keys or an unreadable file (a single malformed key discards the
// whole file — all-or-nothing by design, so a typo can't half-apply). Read
// per resolve so a config edit applies to the next turn without a restart.
export function loadElisionPolicy(
    configPath: string = CONTEXT_CONFIG_PATH,
): ElisionPolicy {
    try {
        if (!fs.existsSync(configPath)) {
            return DEFAULT_ELISION_POLICY;
        }
        const raw = fs.readFileSync(configPath, "utf-8");
        const parsed = ContextConfig.parse(JSON.parse(raw));
        return {
            toolResults:
                parsed.elideHistoricToolResults ??
                DEFAULT_ELISION_POLICY.toolResults,
            toolResultThresholdChars:
                parsed.elideHistoricToolResultsThresholdChars ??
                DEFAULT_ELISION_POLICY.toolResultThresholdChars,
            images:
                parsed.elideHistoricImages ?? DEFAULT_ELISION_POLICY.images,
            middlePaneContent:
                parsed.elideHistoricMiddlePaneContent ??
                DEFAULT_ELISION_POLICY.middlePaneContent,
        };
    } catch {
        return DEFAULT_ELISION_POLICY;
    }
}

// The one context resolver the app should construct (DI container and the
// inspect CLI both use this), so the debug view reproduces the same bytes
// the loop transmits.
export function createContextResolver({
    turnRepo,
    loadPolicy,
}: {
    turnRepo: ITurnRepo;
    // Injectable for tests; the app default reads config/context.json.
    loadPolicy?: () => ElisionPolicy;
}): IContextResolver {
    return new ElidingContextResolver({
        inner: new TurnRepoContextResolver({ turnRepo }),
        loadPolicy: loadPolicy ?? loadElisionPolicy,
    });
}
