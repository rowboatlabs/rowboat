import fs from "node:fs/promises";
import path from "node:path";
import z from "zod";
import { WorkDir } from "../config/config.js";

const CACHE_PATH = path.join(WorkDir, "config", "models.dev.json");
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/*
 "claude-opus-4-6": {
    "id": "claude-opus-4-6",
    "name": "Claude Opus 4.6",
    "family": "claude-opus",
    "attachment": true,
    "reasoning": true,
    "tool_call": true,
    "temperature": true,
    "knowledge": "2025-05",
    "release_date": "2026-02-05",
    "last_updated": "2026-03-13",
    "modalities": {
      "input": [
        "text",
        "image",
        "pdf"
      ],
      "output": [
        "text"
      ]
    },
    "open_weights": false,
    "cost": {
      "input": 5,
      "output": 25,
      "cache_read": 0.5,
      "cache_write": 6.25
    },
    "limit": {
      "context": 1000000,
      "output": 128000
    },
    "experimental": {
      "modes": {
        "fast": {
          "cost": {
            "input": 30,
            "output": 150,
            "cache_read": 3,
            "cache_write": 37.5
          },
          "provider": {
            "body": {
              "speed": "fast"
            },
            "headers": {
              "anthropic-beta": "fast-mode-2026-02-01"
            }
          }
        }
      }
    }
  }
*/
// What a model takes in and puts out ("text", "image", "pdf", …). Only
// `output` is read today (image-model discovery), but both are parsed so
// the shape is documented where it's used. Every level catches back to
// undefined = unknown: a model whose `modalities` is missing or oddly
// shaped must still parse, or one bad entry upstream would fail the whole
// catalog parse and blank every chat list too.
const ModelsDevModalities = z.object({
  input: z.array(z.string()).optional().catch(undefined),
  output: z.array(z.string()).optional().catch(undefined),
}).passthrough();

const ModelsDevModel = z.object({
  id: z.string().optional(),
  name: z.string().optional(),
  release_date: z.string().optional(),
  tool_call: z.boolean().optional(),
  reasoning: z.boolean().optional(),
  status: z.enum(["alpha", "beta", "deprecated"]).optional(),
  modalities: ModelsDevModalities.optional().catch(undefined),
  // Only `context` is read (the tool-result budget, 2026-12-14); like
  // modalities, an odd shape reads as unknown rather than failing the parse.
  limit: z.object({ context: z.number().optional().catch(undefined) }).passthrough().optional().catch(undefined),
}).passthrough();

const ModelsDevProvider = z.object({
  id: z.string().optional(),
  name: z.string(),
  models: z.record(z.string(), ModelsDevModel),
}).passthrough();

/** Exported for tests — the defensive parse is part of the contract. */
export const ModelsDevResponse = z.record(z.string(), ModelsDevProvider);

type ProviderSummary = {
  id: string;
  name: string;
  models: Array<{
    id: string;
    name?: string;
    release_date?: string;
    // Supports reasoning/extended thinking per models.dev; absent = unknown.
    reasoning?: boolean;
  }>;
};

type CacheFile = {
  fetchedAt: string;
  data: unknown;
};

async function readCache(): Promise<CacheFile | null> {
  try {
    const raw = await fs.readFile(CACHE_PATH, "utf8");
    return JSON.parse(raw) as CacheFile;
  } catch {
    return null;
  }
}

async function writeCache(data: unknown): Promise<void> {
  const payload: CacheFile = {
    fetchedAt: new Date().toISOString(),
    data,
  };
  await fs.writeFile(CACHE_PATH, JSON.stringify(payload, null, 2));
}

async function fetchModelsDev(): Promise<unknown> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10_000);
  try {
    const response = await fetch("https://models.dev/api.json", {
      headers: { "User-Agent": "Rowboat" },
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`models.dev fetch failed: ${response.status}`);
    }
    return await response.json();
  } finally {
    clearTimeout(timeout);
  }
}

function isCacheFresh(fetchedAt: string): boolean {
  const age = Date.now() - new Date(fetchedAt).getTime();
  return age < CACHE_TTL_MS;
}

// ---------------------------------------------------------------------------
// Single-writer refresh. The ONLY code path that touches the network. Main
// calls startModelsDevRefresh() once at app start; everything else in the
// process reads the on-disk cache. Failures are logged and swallowed — a
// stale or absent cache degrades capability-derived UI (reasoning chip,
// catalog listings), never chat.
// ---------------------------------------------------------------------------

let initialRefresh: Promise<void> | null = null;
let refreshTimer: ReturnType<typeof setInterval> | null = null;

async function refreshCache(force: boolean): Promise<void> {
  try {
    if (!force) {
      const cached = await readCache();
      if (cached?.fetchedAt && isCacheFresh(cached.fetchedAt)) return;
    }
    const fresh = await fetchModelsDev();
    const parsed = ModelsDevResponse.parse(fresh);
    await writeCache(parsed);
  } catch (error) {
    console.warn(
      "[models.dev] refresh failed (existing cache, if any, stays in use):",
      error instanceof Error ? error.message : String(error),
    );
  }
}

/**
 * Kick off the best-effort cache warm-up: refresh now if the cache is
 * missing or older than the TTL, then again every TTL while the app runs.
 * Never throws, never blocks boot. Catalog-shaped readers await the first
 * attempt (so a fresh install's first `models:list` sees the fetched data);
 * the turn-start path never waits.
 */
export function startModelsDevRefresh(): void {
  if (initialRefresh) return;
  initialRefresh = refreshCache(false);
  refreshTimer = setInterval(() => {
    void refreshCache(true);
  }, CACHE_TTL_MS);
  refreshTimer.unref?.();
}

async function awaitInitialRefresh(): Promise<void> {
  if (initialRefresh) await initialRefresh;
}

/**
 * Cache-only read of the catalog. Waits for the startup refresh's first
 * attempt (bounded by its 10s fetch timeout) so first-run consumers see the
 * warmed cache; after that attempt settles the wait is free. Returns null
 * when no usable cache exists.
 */
async function getModelsDevData(): Promise<{ data: z.infer<typeof ModelsDevResponse>; fetchedAt?: string } | null> {
  await awaitInitialRefresh();
  const cached = await readCache();
  if (!cached) return null;
  const parsed = ModelsDevResponse.safeParse(cached.data);
  if (!parsed.success) return null;
  return { data: parsed.data, fetchedAt: cached.fetchedAt };
}

function scoreProvider(flavor: string, id: string, name: string): number {
  const normalizedId = id.toLowerCase();
  const normalizedName = name.toLowerCase();
  let score = 0;
  if (normalizedId === flavor) score += 100;
  if (normalizedName.includes(flavor)) score += 20;
  if (flavor === "google") {
    if (normalizedName.includes("gemini")) score += 10;
    if (normalizedName.includes("vertex")) score -= 5;
  }
  return score;
}

function pickProvider(
  data: z.infer<typeof ModelsDevResponse>,
  flavor: "openai" | "anthropic" | "google",
): z.infer<typeof ModelsDevProvider> | null {
  if (data[flavor]) return data[flavor];
  let best: { score: number; provider: z.infer<typeof ModelsDevProvider> } | null = null;
  for (const [id, provider] of Object.entries(data)) {
    const s = scoreProvider(flavor, id, provider.name);
    if (s <= 0) continue;
    if (!best || s > best.score) {
      best = { score: s, provider };
    }
  }
  return best?.provider ?? null;
}

function isStableModel(model: z.infer<typeof ModelsDevModel>): boolean {
  if (model.status && ["alpha", "beta", "deprecated"].includes(model.status)) return false;
  return true;
}

function supportsToolCall(model: z.infer<typeof ModelsDevModel>): boolean {
  return model.tool_call === true;
}

function normalizeModels(models: Record<string, z.infer<typeof ModelsDevModel>>): ProviderSummary["models"] {
  const list = Object.entries(models)
    .map(([id, model]) => ({
      id: model.id ?? id,
      name: model.name,
      release_date: model.release_date,
      tool_call: model.tool_call,
      reasoning: model.reasoning,
      status: model.status,
    }))
    .filter((model) => isStableModel(model) && supportsToolCall(model))
    .map(({ id, name, release_date, reasoning }) => ({ id, name, release_date, reasoning }));

  list.sort((a, b) => {
    const aDate = a.release_date ? Date.parse(a.release_date) : 0;
    const bDate = b.release_date ? Date.parse(b.release_date) : 0;
    return bDate - aDate;
  });
  return list;
}

export async function listOnboardingModels(): Promise<{ providers: ProviderSummary[]; lastUpdated?: string }> {
  const catalog = await getModelsDevData();
  if (!catalog) {
    // No cache yet (fresh install, models.dev unreachable): an empty catalog,
    // not an error — the renderer falls back to models saved in config.
    return { providers: [] };
  }
  const { data, fetchedAt } = catalog;
  const providers: ProviderSummary[] = [];
  const flavors: Array<"openai" | "anthropic" | "google"> = ["openai", "anthropic", "google"];

  for (const flavor of flavors) {
    const provider = pickProvider(data, flavor);
    if (!provider) continue;
    providers.push({
      id: flavor,
      name: provider.name,
      models: normalizeModels(provider.models),
    });
  }

  return { providers, lastUpdated: fetchedAt };
}

// Gateways spell model ids differently from models.dev: OpenRouter-style ids
// use dots in versions ("claude-opus-4.8") where models.dev uses dashes
// ("claude-opus-4-8"), and the rowboat gateway serves OpenAI models with no
// vendor prefix at all ("gpt-5.4"). Ids are joined case-insensitively with
// dots folded to dashes.
function normalizeModelId(id: string): string {
  return id.toLowerCase().replace(/\./g, "-");
}

const REASONING_VENDORS = ["openai", "anthropic", "google"] as const;

/**
 * Pure index of one per-model fact over a parsed models.dev catalog.
 * Keys: `${vendor}/${normalizedId}` always; bare `normalizedId` too, unless
 * two vendors disagree on the fact for the same bare id (then ambiguous ids
 * are dropped rather than guessed).
 */
function indexModels<T>(
  data: z.infer<typeof ModelsDevResponse>,
  read: (model: z.infer<typeof ModelsDevModel>) => T | undefined,
): Map<string, T> {
  const index = new Map<string, T>();
  const ambiguous = new Set<string>();
  for (const vendor of REASONING_VENDORS) {
    const provider = pickProvider(data, vendor);
    if (!provider) continue;
    for (const [key, model] of Object.entries(provider.models)) {
      const fact = read(model);
      if (fact === undefined) continue;
      const norm = normalizeModelId(model.id ?? key);
      index.set(`${vendor}/${norm}`, fact);
      if (ambiguous.has(norm)) continue;
      const bare = index.get(norm);
      if (bare === undefined) {
        index.set(norm, fact);
      } else if (bare !== fact) {
        index.delete(norm);
        ambiguous.add(norm);
      }
    }
  }
  return index;
}

/** Pure lookup against indexModels. undefined = unknown. */
function lookupModel<T>(
  index: Map<string, T>,
  flavor: string,
  modelId: string,
): T | undefined {
  const slash = modelId.indexOf("/");
  if (slash > 0) {
    const vendor = modelId.slice(0, slash).toLowerCase();
    if ((REASONING_VENDORS as readonly string[]).includes(vendor)) {
      return index.get(`${vendor}/${normalizeModelId(modelId.slice(slash + 1))}`);
    }
    return undefined;
  }
  if ((REASONING_VENDORS as readonly string[]).includes(flavor)) {
    return index.get(`${flavor}/${normalizeModelId(modelId)}`);
  }
  // Unprefixed id on a gateway-ish flavor (rowboat serves "gpt-5.4" bare):
  // match by bare id across vendors.
  return index.get(normalizeModelId(modelId));
}

/** Pure reasoning-capability index over a parsed models.dev catalog. */
export function buildReasoningIndex(
  data: z.infer<typeof ModelsDevResponse>,
): Map<string, boolean> {
  return indexModels(data, (model) => (typeof model.reasoning === "boolean" ? model.reasoning : undefined));
}

/** Pure lookup against buildReasoningIndex. undefined = unknown. */
export function lookupReasoningFlag(
  index: Map<string, boolean>,
  flavor: string,
  modelId: string,
): boolean | undefined {
  return lookupModel(index, flavor, modelId);
}

/** Pure context-window index (tokens) over a parsed models.dev catalog. */
export function buildContextWindowIndex(
  data: z.infer<typeof ModelsDevResponse>,
): Map<string, number> {
  return indexModels(data, (model) => {
    const context = model.limit?.context;
    return typeof context === "number" && Number.isInteger(context) && context > 0 ? context : undefined;
  });
}

/** Pure lookup against buildContextWindowIndex. undefined = unknown. */
export function lookupContextWindow(
  index: Map<string, number>,
  flavor: string,
  modelId: string,
): number | undefined {
  return lookupModel(index, flavor, modelId);
}

/**
 * A model's context window in tokens, per the models.dev catalog. Like
 * isReasoningModel it reads ONLY the on-disk cache: it sits on the
 * turn-creation path and must never block on the network. undefined when the
 * model is unknown or no cache exists; the tool-result budget then assumes a
 * small window (@rowboat/agent-runtime context-budget.ts, 2026-12-14).
 */
export async function contextWindowOf(
  flavor: string,
  modelId: string,
): Promise<number | undefined> {
  try {
    const cached = await readCache();
    if (!cached) return undefined;
    const parsed = ModelsDevResponse.safeParse(cached.data);
    if (!parsed.success) return undefined;
    return lookupContextWindow(buildContextWindowIndex(parsed.data), flavor, modelId);
  } catch {
    return undefined;
  }
}

async function readReasoningIndex(): Promise<Map<string, boolean> | null> {
  try {
    const cached = await readCache();
    if (!cached) return null;
    const parsed = ModelsDevResponse.safeParse(cached.data);
    if (!parsed.success) return null;
    return buildReasoningIndex(parsed.data);
  } catch {
    return null;
  }
}

/**
 * Whether a model supports reasoning/extended thinking, per the models.dev
 * catalog. Reads ONLY the on-disk cache (stale is fine) — this sits on the
 * turn-start path and must never block on the network. Returns undefined
 * when the model or provider is unknown or no cache exists; callers treat
 * unknown as "don't send reasoning parameters" (fail closed).
 */
export async function isReasoningModel(
  flavor: string,
  modelId: string,
): Promise<boolean | undefined> {
  const index = await readReasoningIndex();
  if (!index) return undefined;
  return lookupReasoningFlag(index, flavor, modelId);
}

/**
 * Annotate gateway model ids ("vendor/model" or bare) with the models.dev
 * reasoning flag. Reads the cache once for the whole batch; unknown ids keep
 * `reasoning` absent (= unknown). Waits for the startup warm-up's first
 * attempt (catalog-shaped path, unlike isReasoningModel on the turn path).
 */
export async function annotateReasoningFlags<T extends { id: string }>(
  models: T[],
): Promise<Array<T & { reasoning?: boolean }>> {
  await awaitInitialRefresh();
  const index = await readReasoningIndex();
  if (!index) return models;
  return models.map((model) => {
    const reasoning = lookupReasoningFlag(index, "rowboat", model.id);
    return reasoning === undefined ? model : { ...model, reasoning };
  });
}

export async function getChatModelIds(
  flavor: "openai" | "anthropic" | "google",
): Promise<Set<string>> {
  try {
    const catalog = await getModelsDevData();
    if (!catalog) return new Set();
    const provider = pickProvider(catalog.data, flavor);
    if (!provider) return new Set();
    const ids = new Set<string>();
    for (const [id, model] of Object.entries(provider.models)) {
      if (isStableModel(model) && supportsToolCall(model)) {
        ids.add(model.id ?? id);
      }
    }
    return ids;
  } catch {
    return new Set();
  }
}

// A model whose output modalities include "image" generates images
// (gpt-image-*, gemini-*-image). Case-folded; anything else — absent,
// non-array, unparsed — reads as "not an image model".
function producesImages(model: z.infer<typeof ModelsDevModel>): boolean {
  const output = model.modalities?.output;
  return Array.isArray(output) && output.some((m) => m.toLowerCase() === "image");
}

/**
 * Image-generating model ids for a vendor, newest first. Pure — takes a
 * parsed catalog. Deprecated/alpha/beta entries are dropped, but tool
 * calling is NOT required (image models don't call tools), which is why
 * this can't reuse the chat filter. null = the vendor isn't in this
 * catalog at all, as distinct from [] = it lists no image models.
 */
export function pickImageModelIds(
  data: z.infer<typeof ModelsDevResponse>,
  flavor: "openai" | "google",
): string[] | null {
  const provider = pickProvider(data, flavor);
  if (!provider) return null;
  return Object.entries(provider.models)
    .filter(([, model]) => isStableModel(model) && producesImages(model))
    .map(([key, model]) => ({ id: model.id ?? key, release_date: model.release_date }))
    .sort((a, b) => {
      const aDate = a.release_date ? Date.parse(a.release_date) : 0;
      const bDate = b.release_date ? Date.parse(b.release_date) : 0;
      return bDate - aDate;
    })
    .map(({ id }) => id);
}

/**
 * Image-generating model ids for a vendor, from the on-disk models.dev
 * cache — the image picker's list for the openai/google flavors, whose own
 * /models endpoints carry no image-capability signal. null = no usable
 * catalog (fresh install, models.dev unreachable): the caller reports that
 * as a retryable error rather than as "this provider has no image models".
 */
export async function getImageModelIds(
  flavor: "openai" | "google",
): Promise<string[] | null> {
  try {
    const catalog = await getModelsDevData();
    if (!catalog) return null;
    return pickImageModelIds(catalog.data, flavor);
  } catch {
    return null;
  }
}
